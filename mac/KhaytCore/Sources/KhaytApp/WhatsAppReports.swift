import AppKit
import Foundation
import KhaytCore
import SwiftUI

/// WhatsApp delivery reports, by way of Khayt Cloud.
///
/// Meta tells a public HTTPS address what happened to each message the shop
/// sent — sent, delivered, read, failed — and the Mac's LAN server is not one.
/// So the cloud takes Meta's webhook and the Mac polls it
/// (khayt-cloud docs/api-contract.md, "WhatsApp delivery reports"). The cloud
/// sends nothing: every message leaves from this Mac, with the shop's token.
///
/// Setup, once: the owner or a manager hands the cloud the Meta app's secret
/// and is given a `url` and a `verifyToken` to paste into Meta (WhatsApp →
/// Configuration → Webhook, subscribed to `messages`).
///
/// Polled every two minutes while a hook is configured. Each report moves the
/// commLog line carrying its `messageId` forward (`lib/whatsapp-status.js`).
/// Where to read from next (`seq`) is this Mac's own memory, per shop.
@MainActor
enum WhatsAppReports {
    struct Hook: Decodable, Equatable, Sendable {
        let configured: Bool
        let url: String?
        let verifyToken: String?
        let lastReportAt: String?
    }

    struct Page: Decodable, Sendable {
        let items: [JSONValue]
        let nextSince: JSONValue?
    }

    enum Failure: Error, LocalizedError, Equatable {
        case unauthorised, notAllowed, notOffered, badSecret
        case http(Int, String)

        var errorDescription: String? {
            switch self {
            case .unauthorised: "Khayt Cloud did not accept this shop's token."
            case .notAllowed: "Only the shop's owner or a manager can set this up."
            case .notOffered: "Khayt Cloud does not take WhatsApp reports yet."
            case .badSecret: "That is not a Meta app secret (16 to 128 letters and digits)."
            case .http(let code, let body): "Khayt Cloud answered \(code)" + (body.isEmpty ? "" : ": \(body)")
            }
        }

        /// The same, in the shop's words.
        @MainActor func said(_ words: Words) -> String {
            switch self {
            case .unauthorised: words.callIt("mac.wa_err_unauthorised")
            case .notAllowed: words.callIt("mac.wa_hook_owner_only")
            case .notOffered: words.callIt("mac.wa_err_not_offered")
            case .badSecret: words.callIt("mac.wa_err_bad_secret")
            case .http(let code, _): words.callIt("mac.cloud_err_http", ["code": .string(String(code))])
            }
        }
    }

    /// A failure as the pane says it: ours in the shop's words, the
    /// system's (offline, timed out) as the system says it.
    @MainActor static func said(_ error: Error, _ words: Words) -> String {
        (error as? Failure)?.said(words) ?? error.localizedDescription
    }

    static let every: Duration = .seconds(120)

    /// An ISO instant the cloud wrote, with or without its milliseconds.
    nonisolated static func instant(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// What the cloud's app-secret rule accepts, checked before sending so a
    /// typo is said here and not as a 400.
    static func plausibleSecret(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        return (16...128).contains(t.count) && t.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    /// GET, PUT `{appSecret}` or DELETE the shop's hook.
    static func hook(_ connection: CloudReader.Connection, token: String, method: String,
                     appSecret: String? = nil,
                     fetch: (URLRequest) async throws -> (Data, URLResponse)) async throws -> Hook {
        var request = try CloudReader.request(connection, token: token, method: method, tail: "/whatsapp-webhook")
        if let appSecret {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["appSecret": appSecret.trimmingCharacters(in: .whitespaces)])
        }
        let (data, response) = try await fetch(request)
        try check(data, response)
        if method == "DELETE" { return Hook(configured: false, url: nil, verifyToken: nil, lastReportAt: nil) }
        return try JSONDecoder().decode(Hook.self, from: data)
    }

    /// One page of reports after `since`.
    static func statuses(_ connection: CloudReader.Connection, token: String, since: Int?,
                         fetch: (URLRequest) async throws -> (Data, URLResponse)) async throws -> Page {
        let tail = "/whatsapp-statuses" + (since.map { "?since=\($0)" } ?? "")
        let request = try CloudReader.request(connection, token: token, method: "GET", tail: tail)
        let (data, response) = try await fetch(request)
        // A 400 here is the cursor, not the secret.
        try check(data, response, badRequest: .http(400, ""))
        return try JSONDecoder().decode(Page.self, from: data)
    }

    private static func check(_ data: Data, _ response: URLResponse,
                              badRequest: Failure = .badSecret) throws {
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200, 204: return
        case 400: throw badRequest
        case 401: throw Failure.unauthorised
        case 403: throw Failure.notAllowed
        case 404, 405: throw Failure.notOffered
        case let code: throw Failure.http(code, String(decoding: data.prefix(200), as: UTF8.self))
        }
    }

    /// `nextSince` as a number, whichever way the cloud spelt it.
    static func seq(_ v: JSONValue?) -> Int? {
        switch v {
        // `exactly`: a fraction or a 1e300 is not a place in the stream, and
        // `Int(1e300)` traps.
        case .number(let n)?: return Int(exactly: n)
        case .string(let s)?: return Int(s)
        default: return nil
        }
    }

    // MARK: - This Mac's place in the stream

    static func key(_ shopId: String) -> String { "khayt.whatsappReports.since." + shopId }

    static func since(_ shopId: String, _ defaults: UserDefaults = .standard) -> Int? {
        defaults.object(forKey: key(shopId)) as? Int
    }

    static func remember(_ since: Int?, _ shopId: String, _ defaults: UserDefaults = .standard) {
        if let since { defaults.set(since, forKey: key(shopId)) } else { defaults.removeObject(forKey: key(shopId)) }
    }

    /// Everything this Mac holds for a shop's reports: its place and what it
    /// kept. When the hook comes down or the Mac signs out of the cloud.
    static func forget(_ shopId: String, _ defaults: UserDefaults = .standard) {
        remember(nil, shopId, defaults)
        defaults.removeObject(forKey: keptKey(shopId))
    }

    // MARK: - What this Mac has been told
    //
    // ── A DELIVERY REPORT IS NOT AN EDIT ─────────────────────────────────
    //
    // A report moves a line in a customer's communication log, and the book
    // syncs whole records, last write wins. Written as an edit (stamped), a
    // "read" arriving here could beat the shop's own change to that customer
    // on another device — a new phone number, lost to a tick (Oct 2026
    // review). So reports are written UNSTAMPED: they never win a merge.
    // What a merge brings back is then the other copy, without them — so
    // every report this Mac applied is kept here, the latest per message, and
    // laid over the book again on every poll (`lib/whatsapp-status.js` only
    // moves forward, so laying it twice changes nothing).

    static let keptMax = 5000
    static let rank = ["sent": 1, "delivered": 2, "read": 3, "failed": 4]

    static func keptKey(_ shopId: String) -> String { "khayt.whatsappReports.kept." + shopId }

    static func kept(_ shopId: String, _ defaults: UserDefaults = .standard) -> [JSONValue] {
        guard let data = defaults.data(forKey: keptKey(shopId)),
              let items = try? JSONDecoder().decode([JSONValue].self, from: data) else { return [] }
        return items
    }

    /// `items` folded into what is kept: the highest report per message, the
    /// newest `keptMax` messages.
    static func keep(_ items: [JSONValue], _ shopId: String, _ defaults: UserDefaults = .standard) {
        guard !items.isEmpty else { return }
        func field(_ v: JSONValue, _ k: String) -> String {
            if case .object(let o) = v, case .string(let s)? = o[k] { return s }
            return ""
        }
        // Only what `lib/whatsapp-status.js apply` reads, the title capped as
        // it caps it: whatever else the cloud sends (a recipient's number,
        // say) is never written to this Mac's preferences (alpha.85 review).
        func slim(_ v: JSONValue) -> JSONValue? {
            guard case .object(let o) = v else { return nil }
            var out: [String: JSONValue] = [:]
            for k in ["messageId", "status", "at"] { if case .string(let s)? = o[k] { out[k] = .string(s) } }
            if case .number(let n)? = o["errorCode"] { out["errorCode"] = .number(n) }
            if case .string(let t)? = o["errorTitle"] { out["errorTitle"] = .string(String(t.prefix(200))) }
            return .object(out)
        }
        var latest: [String: JSONValue] = [:]
        for item in (kept(shopId, defaults) + items).compactMap(slim) {
            let id = field(item, "messageId")
            guard !id.isEmpty, let r = rank[field(item, "status")] else { continue }
            if let had = latest[id], (rank[field(had, "status")] ?? 0) >= r { continue }
            latest[id] = item
        }
        let newest = latest.values.sorted { field($0, "at") > field($1, "at") }.prefix(keptMax)
        if let data = try? JSONEncoder().encode(Array(newest)) { defaults.set(data, forKey: keptKey(shopId)) }
    }
}

extension Shop {
    private func cloudToken() async throws -> (CloudReader.Connection, String) {
        guard let build = source.build else { throw CloudReader.Failure.notConnected }
        let connection = try CloudReader.connection(settingsDict)
        let token = try await Secrets.open(connection.storedToken, for: build)
        guard !token.isEmpty else { throw CloudReader.Failure.unauthorised }
        return (connection, token)
    }

    /// Ask the cloud whether this shop's hook is set up. Quiet when there is
    /// no cloud: most shops have none.
    ///
    /// `whatsAppHookFor` is set only once the cloud has answered for that
    /// shop, so a Mac that opened offline, or hit a cloud error, asks again
    /// on the next poll instead of never polling that session; and a book
    /// switched to another shop is asked about afresh.
    func refreshWhatsAppHook() async {
        let connection: CloudReader.Connection
        let token: String
        do {
            (connection, token) = try await cloudToken()
        } catch CloudReader.Failure.notConnected {
            whatsAppHook = nil
            whatsAppHookFor = nil
            whatsAppReportsAsStaff = false
            return
        } catch {
            // A locked keychain or a token gone: said, and the hook as last
            // known stays on screen.
            whatsAppHookFor = nil
            whatsAppHookProblem = WhatsAppReports.said(error, words)
            return
        }
        do {
            let session = CloudReader.session
            whatsAppHook = try await WhatsAppReports.hook(connection, token: token, method: "GET") {
                try await session.data(for: $0)
            }
            whatsAppHookProblem = nil
            whatsAppReportsAsStaff = false
            whatsAppHookFor = connection.shopId
        } catch WhatsAppReports.Failure.notAllowed {
            // A staff sign-in: the pane says who can set it up, not that it
            // failed — and it still reads the reports, which staff may.
            whatsAppHook = nil
            whatsAppHookProblem = words.callIt("mac.wa_hook_owner_only")
            whatsAppReportsAsStaff = true
            whatsAppHookFor = connection.shopId
        } catch {
            whatsAppHookFor = nil
            whatsAppHookProblem = WhatsAppReports.said(error, words)
        }
    }

    /// Hand the cloud the Meta app secret, or take the hook down with nil.
    func setWhatsAppHook(appSecret: String?) async {
        guard lockAllows("settings", "edit") else {
            whatsAppHookProblem = words.callIt(needsSignIn ? "mac.lock_sign_in_first" : "mac.lock_not_allowed")
            return
        }
        do {
            let (connection, token) = try await cloudToken()
            let session = CloudReader.session
            whatsAppHook = try await WhatsAppReports.hook(
                connection, token: token, method: appSecret == nil ? "DELETE" : "PUT", appSecret: appSecret
            ) { try await session.data(for: $0) }
            if appSecret == nil { WhatsAppReports.forget(connection.shopId) }
            whatsAppHookProblem = nil
            whatsAppHookFor = connection.shopId
            startPollingWhatsAppReports()
        } catch {
            whatsAppHookProblem = WhatsAppReports.said(error, words)
        }
    }

    func startPollingWhatsAppReports() {
        guard whatsAppReportsTask == nil else { return }
        whatsAppReportsTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.pollWhatsAppReports()
                try? await Task.sleep(for: WhatsAppReports.every)
            }
        }
    }

    func stopPollingWhatsAppReports() {
        whatsAppReportsTask?.cancel()
        whatsAppReportsTask = nil
    }

    /// Read every report after this Mac's place and move the lines they name.
    func pollWhatsAppReports() async {
        // lock: system — Meta's own delivery reports, moving lines this shop already sent; no person acts here.
        guard let engine, let build = source.build else { return }
        do {
            let (connection, token) = try await cloudToken()
            if whatsAppHookFor != connection.shopId { await refreshWhatsAppHook() }
            guard whatsAppHook?.configured == true || whatsAppReportsAsStaff else { return }
            let session = CloudReader.session
            var since = WhatsAppReports.since(connection.shopId)
            // Pages of up to 500; a Mac back from a week away reads them all.
            for _ in 0..<20 {
                let page = try await WhatsAppReports.statuses(connection, token: token, since: since) {
                    try await session.data(for: $0)
                }
                WhatsAppReports.keep(page.items, connection.shopId)
                let next = WhatsAppReports.seq(page.nextSince)
                if let next { WhatsAppReports.remember(next, connection.shopId) }
                guard let next, next != since, page.items.count >= 500 else { break }
                since = next
            }
            // Everything this Mac was told, laid over the book: the new
            // reports, and any a merge took back off (see `keep`). Tried on
            // the book in memory first, so a poll that moves nothing — most of
            // them — does not rewrite the book.
            let items = WhatsAppReports.kept(connection.shopId)
            if !items.isEmpty,
               try await engine.applyWhatsAppStatuses(clients: clientRows, items: items).changed > 0 {
                var moved = 0
                // UNSTAMPED (`recordingDeletes: false` leaves revs alone): a
                // report must never win a merge over a person's edit.
                try await StoreWriter.update(
                    storeURL: build.storeURL,
                    owns: { StoreLock.weOwnIt(build) },
                    whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
                    recordingDeletes: false
                ) { root in
                    guard case .array(let clients)? = root["clients"] else { return }
                    let applied = try await engine.applyWhatsAppStatuses(clients: clients, items: items)
                    moved = applied.changed
                    if applied.changed > 0 { root["clients"] = .array(applied.clients) }
                }
                if moved > 0 { await load(source) }
            }
            if !whatsAppReportsAsStaff { whatsAppHookProblem = nil }
        } catch CloudReader.Failure.notConnected {
            return
        } catch WhatsAppReports.Failure.notAllowed {
            // A viewer: not theirs to read. Asked again only on another book.
            whatsAppReportsAsStaff = false
        } catch {
            whatsAppHookProblem = WhatsAppReports.said(error, words)
        }
    }
}

/// The Online pane's WhatsApp delivery reports: the app secret in, the two
/// values for Meta out.
struct WhatsAppReportsSection: View {
    let shop: Shop
    @State private var secret = ""
    @State private var busy = false
    /// Asked before the hook goes (UI review DX1); the value is only a marker.
    @State private var removingHook: String?

    var body: some View {
        Section(shop.words.callIt("mac.wa_hook_title")) {
            Text(shop.words.callIt("mac.wa_hook_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if !Shop.cloudConnected(shop.settingsDict) {
                Label(shop.words.callIt("mac.cr_needs_cloud"), systemImage: "icloud.slash")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            } else {
                LabeledContent(shop.words.callIt("mac.wa_app_secret")) {
                    HStack {
                        SecureField(shop.whatsAppHook?.configured == true
                                    ? shop.words.callIt("common.secret_unchanged") : "", text: $secret)
                            .textFieldStyle(.roundedBorder)
                            .frame(maxWidth: 220)
                        Button(shop.words.callIt("mac.wa_hook_connect")) {
                            busy = true
                            Task { await shop.setWhatsAppHook(appSecret: secret); secret = ""; busy = false }
                        }
                        .disabled(busy || !WhatsAppReports.plausibleSecret(secret))
                    }
                }
                if let hook = shop.whatsAppHook, hook.configured {
                    if let url = hook.url { copyRow("mac.wa_hook_url", url) }
                    if let verify = hook.verifyToken { copyRow("mac.wa_hook_verify", verify) }
                    HStack {
                        Text(hook.lastReportAt.flatMap(WhatsAppReports.instant).map {
                            shop.words.callIt("mac.wa_hook_last", ["at": .string(
                                shop.words.say($0, Date.FormatStyle(date: .abbreviated, time: .shortened)))])
                        } ?? shop.words.callIt("mac.wa_hook_none_yet"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                        Spacer()
                        Button(shop.words.callIt("mac.wa_hook_remove"), role: .destructive) {
                            removingHook = "whatsapp"
                        }
                        .disabled(busy)
                    }
                    .askFirst($removingHook,
                              title: { _ in shop.words.callIt("mac.wa_hook_remove_q") },
                              message: { _ in shop.words.callIt("mac.wa_hook_remove_msg") },
                              confirm: shop.words.callIt("mac.wa_hook_remove"),
                              cancel: shop.words.callIt("common.cancel")) { _ in
                        busy = true
                        Task { await shop.setWhatsAppHook(appSecret: nil); busy = false }
                    }
                }
                if let problem = shop.whatsAppHookProblem {
                    Text(problem).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func copyRow(_ key: String, _ value: String) -> some View {
        LabeledContent(shop.words.callIt(key)) {
            HStack {
                Text(value).font(TypeScale.caption().monospaced()).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(value, forType: .string)
                } label: { Image(systemName: "doc.on.doc") }
                .buttonStyle(.borderless)
                .help(shop.words.callIt("mac.ik_copy"))
                .accessibilityLabel(shop.words.callIt("mac.ik_copy"))
            }
        }
    }
}

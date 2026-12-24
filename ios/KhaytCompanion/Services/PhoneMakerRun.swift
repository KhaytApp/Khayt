import Foundation
import Security
import KhaytCore

// ── MAKERRUN ON THE PHONE (iPhone parity phase 7b) ────────────────────────
//
// The phone-sized form of the Mac's MakerRun tab (`MakerRunBrowser.swift`),
// signed off by Turki in Figma (frame 294:3), on the shared KhaytCore client
// (`MakerRunClient`, the transport of `lib/makerrun-*.js`) and the shared
// terms (`lib/makerrun-terms.js` through the engine). Browsing needs no
// account. Saving a design's files needs this phone's own MakerRun link,
// made the Mac's way: a code from makerrun.com/app-link, exchanged at once.
// Publishing stays on the Mac.
//
// The client asks the shop's internet switch itself
// (`OutboundGate.require(.makerrun)`); a refusal is said in the phone's words.
//
// ── THE TOKEN ─────────────────────────────────────────────────────────────
//
// A refresh token, rotated on every exchange. It lives in this phone's
// Keychain (`PhoneMakerRunKeychain`, this device only, never synced), is
// never logged and never shown; `MakerRunClient` single-flights its refresh.

/// This phone's MakerRun link, in the Keychain: this device only.
struct PhoneMakerRunKeychain: MakerRunTokenStore {
    static let service = "Khayt MakerRun Link"
    let account: String
    init(account: String = "makerrun.com") { self.account = account }

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account,
         kSecAttrSynchronizable as String: false]
    }
    private static let queue = DispatchQueue(label: "khayt.makerrun.keychain", qos: .userInitiated)
    private func onQueue<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { done in Self.queue.async { done.resume(returning: work()) } }
    }

    func load() async -> MakerRunTokens? {
        let account = self.account
        let data: Data? = await onQueue {
            var read = Self.query(account)
            read[kSecReturnData as String] = true
            read[kSecMatchLimit as String] = kSecMatchLimitOne
            var out: CFTypeRef?
            guard SecItemCopyMatching(read as CFDictionary, &out) == errSecSuccess else { return nil }
            return out as? Data
        }
        guard let data else { return nil }
        return try? JSONDecoder().decode(MakerRunTokens.self, from: data)
    }

    func save(_ tokens: MakerRunTokens) async {
        guard let data = try? JSONEncoder().encode(tokens) else { return }
        let account = self.account
        await onQueue {
            let q = Self.query(account)
            if SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecItemNotFound {
                var add = q
                add[kSecValueData as String] = data
                add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                _ = SecItemAdd(add as CFDictionary, nil)
            }
        }
    }

    func clear(onlyIf refresh: String?) async {
        if let refresh, let current = await load(), current.refresh != refresh { return }
        let account = self.account
        await onQueue { _ = SecItemDelete(Self.query(account) as CFDictionary) }
    }
}

/// The shared terms, read once: categories with their labels, materials,
/// which licences allow selling prints, and the shared catalogue's MakerRun
/// words (`mr.*`, the desktop's and the Mac's own, in every language).
struct PhoneMakerRunTerms {
    let categories: [KhaytEngine.MakerRunTerms.Category]
    let materials: [String]
    let licences: [String]
    /// Licence code → may the shop sell prints of it (nil: the rule cannot say).
    let commercial: [String: Bool]
    let words: [String: String]

    /// A catalogue word, `{name}` placeholders filled.
    func word(_ key: String, _ params: [String: String] = [:]) -> String {
        var w = words[key] ?? key
        for (k, v) in params { w = w.replacingOccurrences(of: "{\(k)}", with: v) }
        return w
    }
}

enum PhoneMakerRun {
    /// One client for the app: its refresh is single-flighted, so there must be one.
    static let client = MakerRunClient(store: PhoneMakerRunKeychain())

    /// An engine for the terms: the shared one when the phone holds a book,
    /// else one of its own (the terms need no book).
    static func terms(engine: KhaytEngine?, language: String) async -> PhoneMakerRunTerms? {
        guard let engine = engine ?? (try? KhaytEngine()),
              let t = try? await engine.makerRunTerms() else { return nil }
        var commercial: [String: Bool] = [:]
        for l in t.licences { if let c = try? await engine.commercialUse(l) { commercial[l] = c } }
        await client.setTerms(categories: t.categories.map(\.value), materials: t.materials, licences: t.licences)
        let all = (try? await engine.translations(language: language)) ?? [:]
        let english = language == "en" ? all : ((try? await engine.translations(language: "en")) ?? [:])
        var words: [String: String] = [:]
        for (k, v) in english where k.hasPrefix("mr.") { words[k] = all[k] ?? v }
        return PhoneMakerRunTerms(categories: t.categories, materials: t.materials, licences: t.licences,
                                  commercial: commercial, words: words)
    }

    /// The line under a design: for sale, or what its licence allows.
    static func useLine(_ design: MakerRun.Design, terms: PhoneMakerRunTerms) -> (text: String, commercial: Bool?) {
        if let sale = design.sale, let price = sale.price, price > 0 {
            return (terms.word("mr.for_sale_price", ["price": price.formatted(.number.locale(L10n.locale)),
                                                     "currency": sale.currency ?? ""]), nil)
        }
        guard let licence = design.license, !licence.isEmpty else { return (terms.word("mr.lic_check"), nil) }
        switch terms.commercial[licence] {
        case true?: return (terms.word("mr.lic_commercial"), true)
        case false?: return (terms.word("mr.lic_noncommercial"), false)
        case nil: return (terms.word("mr.lic_check"), nil)
        }
    }

    /// MakerRun's answers in the shared words, branched on its code as the Mac
    /// does (`Shop.saidMakerRun`); the shop's internet switch in the phone's.
    static func words(_ error: Error, terms: PhoneMakerRunTerms?, downloading: Bool = false) -> String {
        if let blocked = error as? OutboundBlocked { return PhoneOutbound.words(purpose: blocked.purpose, reason: blocked.reason) }
        guard let terms else { return L10n.tr("makerrun.err.other") }
        guard let f = error as? MakerRun.Failure else { return terms.word("mr.err_network") }
        switch f.code {
        case "not_linked", "relink", "auth", "unauthorized": return terms.word("mr.err_relink")
        case "mfa_required": return terms.word("mr.err_mfa")
        case "age_required": return terms.word("mr.err_age")
        case "maintenance":
            let mins = max(1, Int(held: (Double(f.retryAfter ?? 60) / 60).rounded()))
            return terms.word("mr.err_maintenance", ["mins": mins.formatted(.number.locale(L10n.locale))])
        case "rate_limited": return terms.word("mr.err_rate", ["secs": (f.retryAfter ?? 60).formatted(.number.locale(L10n.locale))])
        case "forbidden", "rejected": return terms.word(downloading ? "mr.err_forbidden_download" : "mr.err_forbidden")
        case "not_found": return terms.word("mr.err_not_found")
        case "network", "timeout": return terms.word("mr.err_network")
        case "unavailable": return terms.word("mr.err_unavailable")
        case "bad_response": return terms.word("mr.err_bad_response")
        case "invalid": return L10n.tr("makerrun.code.invalid")
        default: return terms.word("mr.err_generic")
        }
    }

    /// The files for this phone, in a folder of their own for the share sheet.
    static func save(slug: String, files: [MakerRun.File], title: String) async throws -> [URL] {
        let dir = FileManager.default.temporaryDirectory.appending(path: "makerrun-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var out: [URL] = []
        do {
            for f in files where f.hosted {
                out.append(try await client.download(slug: slug, filename: f.filename, title: title, into: dir))
            }
        } catch {
            try? FileManager.default.removeItem(at: dir)
            throw error
        }
        return out
    }
}

extension KhaytAPIClient {
    /// The book's engine, when the phone holds one (nil otherwise).
    func bookEngine() async throws -> KhaytEngine? {
        guard let reader, holdsBookOnDisk else { return nil }
        return try await reader.sharedEngine()
    }
}

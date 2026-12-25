import CryptoKit
import Foundation
import KhaytCore

/**
 * Connectors (plugins v1) on the phone.
 *
 * A connector is a manifest the shop approved on its Mac — pure data, kept in
 * the book at `settings.plugins[]` — plus the developer's own https service.
 * The phone runs nothing it downloaded (App Review 2.5.2): every button and
 * field is drawn by Khayt, every request is built by the shared rule
 * (`lib/plugin-payload.js`, through `KhaytEngine.pluginPayload`), its
 * headers and host check by the Mac's own code (`KhaytCore.Connectors`:
 * auth, X-Khayt-Signature/-Timestamp/-Signature-V2, X-Khayt-Delivery), and
 * this file only opens the keys the tap needs from its Keychain and sends it.
 *
 * ── WHAT THE PHONE DOES NOT DO ────────────────────────────────────────────
 *
 * - Approve, add or update a connector: that is the Mac's, for the whole book.
 * - Send on an event (`{event: …}` triggers), in the background, or by
 *   itself: only a person tapping a connector's button sends anything.
 * - Open a link inside the app: an "open" button goes to Safari, https only.
 *
 * ── THE CONNECTOR'S OWN FIELDS ARE WRITTEN, ONLY FOR AN ACTIVE ONE ────────
 *
 * A connector's own fields (`plugins.<id>.<key>` on a job or a customer) are
 * written on the phone: typed in on the card (`ConnectorRules.canEditFields`:
 * an active connector, on a phone that may edit), and a 2xx reply's mapped
 * fields (`pluginApplyResponse`, which maps nothing without fields.write) are
 * saved on the record the button was pressed on, as well as shown. Both go
 * through `BookWriter.setConnectorValues`, which keeps every other key and
 * every other connector's values and never drops `plugins`. The Mac takes
 * them (`lib/plugin-host.js` `phoneRecord`) only for a connector that is on
 * there and whose signature verifies there, only for the fields it declares
 * for that record, each checked by `coerceField` — the phone runs the same
 * `coerceField` first (`ConnectorRules.coerce`). A reply that cannot be saved still
 * counts as sent, and says so.
 *
 * ── TWO CONSENTS ──────────────────────────────────────────────────────────
 *
 * The book's: `settings.plugins[].granted`, decided on the Mac. A manifest
 * that asks for more than the grant (`pluginCheckEntry(...).paused`) is not
 * run: an update asking for more waits on the Mac as `pendingVersion`, and the
 * version the shop agreed to keeps running until the Mac agrees to the new one
 * (`lib/plugin-update.js`). Only an entry whose own grant is narrower than its
 * own manifest shows PAUSED here, and sends nothing.
 *
 * This phone's: before the first send from this iPhone, the person sees what
 * goes where (`pluginConsentRows`) and agrees once. Remembered per connector
 * against a fingerprint of the grant, so a new grant asks again. Unpair
 * forgets both the keys and these confirmations.
 */
struct Connector: Identifiable, Equatable, Sendable {
    /// Strongest first: an unreadable manifest, one turned off on the Mac,
    /// one not reviewed by Khayt, one waiting for the shop to agree to more.
    enum Status: Equatable, Sendable { case active, paused, notReviewed, off, invalid, revoked }

    struct Secret: Equatable, Sendable {
        let name: String
        let label: String
        let kind: String
    }

    struct Field: Equatable, Sendable {
        let key: String
        let label: String
        let type: String
        let attach: String
        /// `value → label`, for an enum.
        let options: [String: String]
    }

    /// One of the shop's settings for the connector (`settings[]`): typed
    /// on the Mac, kept in the book at `entry.config`, read-only here.
    struct Setting: Equatable, Sendable {
        let key: String
        let label: String
        let type: String
        let required: Bool
    }

    struct Action: Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let placement: String
        let kind: String
        let url: String
    }

    let id: String
    let name: String
    let publisher: String
    let version: String
    let manifest: JSONValue
    let granted: JSONValue?
    /// The stored `settings.plugins[]` entry, as the book has it: what
    /// `pluginApplyResponse` checks its fields.write grant against.
    let entry: JSONValue
    var status: Status
    /// Khayt's signature over the manifest verifies (`Connectors.reviewedBy`, shared with the Mac).
    let reviewed: Bool
    let secrets: [Secret]
    let fields: [Field]
    let actions: [Action]
    let domains: [String]
    var settings: [Setting] = []
    /// The book's `entry.config`: the settings' values, as the Mac saved them.
    var config: [String: JSONValue] = [:]
    /// The newer version the book holds that this build cannot read (its
    /// manifest needs a newer app, or the shared check refuses it): the
    /// phone runs the entry's `previous` instead. Nil when running the
    /// book's own version.
    var unreadableVersion: String? = nil
    /// Khayt withdrew the book's version (`connectorUpdates…revoked`): why,
    /// in Khayt's words. The connector never runs.
    var revokedReason: String? = nil
    /// A newer version waiting for the shop's agreement on the Mac.
    var pendingVersion: String? = nil
    /// The last automatic update (`updatedAt`, ISO) and the version it
    /// replaced, for the one-time "updated to" note.
    var updatedAt: String? = nil
    var updatedFrom: String? = nil

    /// Whether its buttons work: active, and nothing else. Every send checks it.
    var isActive: Bool { status == .active }
}

/// Whether connectors have launched on the phone.
enum ConnectorLaunch {
    /// THE LAUNCH-DAY SWITCH. False until khaytapp.com/privacy describes
    /// connectors (website #147 live): until then a release build's sample
    /// shop holds no connector (`SampleShop.shippedSampleConnectors`) and no
    /// build shows the "set them up on your Mac" hint, so no TestFlight or App
    /// Store build shows the feature early. On launch day this one line
    /// becomes `true` in the build that goes to App Review, and the sample
    /// shop is how a reviewer, who has no Mac, sees a connector: Settings ▸
    /// Connectors, the Lamha button on a job, its consent sheet and a
    /// simulated reply (`SampleShop.simulatedReply`). DEBUG builds (tests,
    /// screenshots) always hold the sample connectors.
    static let launched = false

    /// Whether connectors exist on this phone at all: no list, no Settings
    /// row, no button, no field and no send before launch. Every way in
    /// (`KhaytAPIClient.connectors()`, `runConnector`, `setConnectorFields`)
    /// asks this first, so a connector the Mac puts in the book before launch
    /// day reaches no screen and no network from a release build.
    /// DEBUG builds are open, for the tests and screenshots, unless a test
    /// closes them (`debugClosed`) to see the release behaviour.
    static var isOpen: Bool {
        #if DEBUG
        return launched || !debugClosed
        #else
        return launched
        #endif
    }

    #if DEBUG
    /// Tests only: behave as a release build before launch.
    nonisolated(unsafe) static var debugClosed = false
    #endif

    /// Settings' one line where the connectors would be, for a phone that
    /// reads its book from Khayt Cloud and has never read the Mac's settings
    /// (`KhaytAPIClient.macSettingsAt`). Khayt Cloud does hold the shop's
    /// settings, connectors' config and consent included, sealed with the
    /// shop's key and with every key stripped, but no device ever takes
    /// settings down from it (`lib/cloud-inbox.js`), so a connector set up on
    /// the Mac reaches this phone only from the Mac.
    /// Never before launch, never over a connector list, never without a book.
    static func showsMacHint(launched: Bool = launched, cloud: Bool, macSettingsAt: Date?,
                             connectorsEmpty: Bool, holdsBook: Bool) -> Bool {
        launched && cloud && macSettingsAt == nil && connectorsEmpty && holdsBook
    }
}

/// The phone's rules for connectors, apart from any screen — so they can be
/// tested without a book, a network or a Keychain.
enum ConnectorRules {

    // MARK: Reading the book

    /// The connectors in a book's settings, with their status worked out.
    /// `check` is `engine.pluginCheckEntry(entry)`: `{ok, errors, paused}`.
    ///
    /// An entry is `{id, version, enabled, manifest, granted, config}`, with
    /// the full signed manifest under `manifest`. The shared check refuses any
    /// other key (a `reviewed` or `devMode` flag among them), a manifest that
    /// does not validate, an id or version that is not the manifest's, and a
    /// grant wider than the manifest declares: each is `.invalid`. Its
    /// `paused` is the manifest asking for more than the grant.
    ///
    /// `reviewed` is `Connectors.reviewedBy(...) != nil`, worked out by the
    /// caller (the canonical bytes come from the engine), and is a separate
    /// requirement: a valid, granted connector Khayt has not signed still sends
    /// nothing.
    static func connector(entry: [String: JSONValue], check: JSONValue?,
                          reviewed: Bool = false) -> Connector? {
        guard case .object(let m)? = entry["manifest"] else { return nil }
        let id = text(m["id"]) ?? text(entry["id"]) ?? ""
        guard !id.isEmpty else { return nil }
        let granted: JSONValue? = {
            if case .object? = entry["granted"] { return entry["granted"] }
            return nil
        }()
        var ok = false, paused = true
        if case .object(let c)? = check {
            ok = c["ok"] == .bool(true)
            paused = c["paused"] != .bool(false)
        }
        let status: Connector.Status
        if !ok { status = .invalid }
        else if entry["enabled"] == .bool(false) { status = .off }
        else if !reviewed { status = .notReviewed }
        else { status = paused ? .paused : .active }

        let secrets: [Connector.Secret] = list(m["secrets"]).compactMap {
            guard let n = text($0["name"]) else { return nil }
            return .init(name: n, label: label($0["label"]) ?? n, kind: text($0["kind"]) ?? "")
        }
        let fields: [Connector.Field] = list(m["fields"]).compactMap {
            guard let k = text($0["key"]) else { return nil }
            var options: [String: String] = [:]
            for o in list($0["options"]) { if let v = text(o["value"]) { options[v] = label(o["label"]) ?? v } }
            return .init(key: k, label: label($0["label"]) ?? k, type: text($0["type"]) ?? "text",
                         attach: text($0["attach"]) ?? "", options: options)
        }
        let actions: [Connector.Action] = list(m["actions"]).compactMap {
            guard let a = text($0["id"]) else { return nil }
            return .init(id: a, label: label($0["label"]) ?? a, placement: text($0["placement"]) ?? "",
                         kind: text($0["kind"]) ?? "", url: text($0["url"]) ?? "")
        }
        let settings: [Connector.Setting] = list(m["settings"]).compactMap {
            guard let k = text($0["key"]) else { return nil }
            return .init(key: k, label: label($0["label"]) ?? k, type: text($0["type"]) ?? "text",
                         required: $0["required"] == .bool(true))
        }
        var config: [String: JSONValue] = [:]
        if case .object(let o)? = entry["config"] { config = o }
        var domains: [String] = []
        if case .array(let d)? = m["domains"] { domains = d.compactMap { if case .string(let s) = $0 { s } else { nil } } }
        return Connector(id: id, name: label(m["name"]) ?? id, publisher: text(m["publisher"]) ?? "",
                         version: text(m["version"]) ?? "", manifest: .object(m), granted: granted,
                         entry: .object(entry),
                         status: status, reviewed: reviewed,
                         secrets: secrets, fields: fields, actions: actions, domains: domains,
                         settings: settings, config: config)
    }

    /// One book entry as the connector the phone runs, by the shared rule
    /// (`lib/plugin-update.js runnable`, through the engine): the book's own
    /// version; or, when this build cannot read it, the version before it
    /// that the Mac kept in `settings.connectorUpdates`; or nothing, for a
    /// version Khayt withdrew. Never a manifest that fails the shared check.
    /// The phone never checks for updates and never writes that record.
    static func resolve(_ e: [String: JSONValue], settings: [String: JSONValue], engine: KhaytEngine,
                        keys: [JSONValue]) async -> Connector? {
        let id = text(e["id"]) ?? ""
        let state = updateState(settings: settings, id: id)
        let verdict = try? await engine.pluginRunnable(entry: .object(e), settings: .object(settings))
        var r: [String: JSONValue] = [:]
        if case .object(let o)? = verdict { r = o }

        var entry = e
        var unreadable: String?
        if r["which"] == .string("previous"), let older = previousEntry(e, previous: .object([
            "manifest": r["manifest"] ?? .null, "granted": r["granted"] ?? .null])) {
            entry = older
            unreadable = text(e["version"])
        }
        guard let m = entry["manifest"] else { return nil }
        let check = try? await engine.pluginCheckEntry(.object(entry))
        var reviewed = false
        if let canonical = try? await engine.pluginCanonicalJSON(m) {
            reviewed = Connectors.reviewedBy(manifest: m, canonical: canonical, keys: keys) != nil
        }
        guard var c = connector(entry: entry, check: check, reviewed: reviewed) else { return nil }
        c.unreadableVersion = unreadable
        if r["why"] == .string("revoked") {
            c.status = .revoked
            c.revokedReason = text(r["reason"]) ?? ""
        }
        if case .object(let p)? = state["pending"] { c.pendingVersion = text(p["version"]) }
        if unreadable == nil, let at = text(state["updatedAt"]), let from = text(state["updatedFrom"]) {
            c.updatedAt = at
            c.updatedFrom = from
        }
        return c
    }

    /// `settings.connectorUpdates.connectors[id]`, the update record the Mac
    /// keeps beside a book entry (never inside it: older builds refuse an
    /// entry with keys they do not know).
    static func updateState(settings: [String: JSONValue], id: String) -> [String: JSONValue] {
        guard case .object(let u)? = settings["connectorUpdates"], case .object(let all)? = u["connectors"],
              case .object(let one)? = all[id] else { return [:] }
        return one
    }

    /// The notes a connector's row carries about its updates, in this order:
    /// a version this build cannot read, one waiting on the Mac, and the
    /// last automatic update (only when `showUpdated`: once per update).
    static func updateNotes(_ c: Connector, showUpdated: Bool) -> [String] {
        var out: [String] = []
        if let v = c.unreadableVersion { out.append(L10n.format("plg.update_needs_app", c.name, v)) }
        if let v = c.pendingVersion { out.append(L10n.format("plg.update_pending", c.name, v)) }
        if showUpdated, c.updatedAt != nil, c.status != .revoked {
            out.append(L10n.format("plg.update_updated", c.name, c.version))
        }
        return out
    }

    /// The one badge a connector's row wears about its updates (frame
    /// 21:729), most pressing first: paused by Khayt, waiting for the shop's
    /// OK on the Mac, a version this build cannot read, then the last
    /// automatic update (only when `showUpdated`: once per update).
    enum BadgeTone: Equatable, Sendable { case attention, pending, neutral, done }
    static func updateBadge(_ c: Connector, showUpdated: Bool) -> (label: String, tone: BadgeTone)? {
        if c.status == .revoked { return (L10n.tr("connectors.status.revoked"), .attention) }
        if c.pendingVersion != nil { return (L10n.tr("connectors.badge.pending"), .pending) }
        if c.unreadableVersion != nil { return (L10n.tr("connectors.badge.needs_app"), .neutral) }
        if showUpdated, c.updatedAt != nil { return (L10n.format("connectors.badge.updated", c.version), .done) }
        return nil
    }

    /// How many connectors wait for the shop's OK on the Mac: the read-only
    /// count above the list. The phone never asks for that OK itself.
    static func waitingOnMac(_ list: [Connector]) -> Int {
        list.filter { $0.pendingVersion != nil && $0.status != .revoked }.count
    }

    /// The entry's `previous` version as an entry of its own, for a build
    /// that cannot read the current one: its manifest and grant, the shop's
    /// switch and keys, and only the settings that version has.
    static func previousEntry(_ e: [String: JSONValue], previous: JSONValue? = nil) -> [String: JSONValue]? {
        guard case .object(let p)? = previous ?? e["previous"], case .object(let m)? = p["manifest"] else { return nil }
        var out: [String: JSONValue] = ["id": m["id"] ?? e["id"] ?? .null,
                                        "version": m["version"] ?? p["version"] ?? .null,
                                        "manifest": .object(m)]
        if let on = e["enabled"] { out["enabled"] = on }
        if case .object? = p["granted"] { out["granted"] = p["granted"] }
        if let secrets = e["secrets"] { out["secrets"] = secrets }
        if case .object(let config)? = e["config"] {
            let known = Set(list(m["settings"]).compactMap { text($0["key"]) })
            out["config"] = .object(config.filter { known.contains($0.key) })
        }
        return out
    }

    /// Khayt's connector signing keys: `[{id, key}]`, `key` base64 of the
    /// raw 32-byte ed25519 public key (`lib/plugin-manifest.js`
    /// SIGNING_KEYS, through the engine). The one place the phone reads them;
    /// whether a manifest verifies is `Connectors.reviewedBy`, shared with the Mac.
    static func signingKeys(_ engine: KhaytEngine) async -> [JSONValue] {
        (try? await engine.pluginSigningKeys()) ?? []
    }

    /// What the engine is given for one tap: the records, the shop's settings
    /// for the connector (`entry.config`, as `ctx.config`; `{}` when it has
    /// none — the lib then refuses a required one by name), and (for a POST
    /// only) the secrets its URL fills in. An "open" link never gets a
    /// secret, whatever its URL says; the lib refuses one too, and this is
    /// the phone's own lock. `secret` reads this phone's Keychain; a missing
    /// one is returned by name.
    ///
    /// `settings` is the book's settings: without them the shared code
    /// refuses `order.amountDue`, which would otherwise read an exclusive
    /// shop's bill as its pre-tax price. `nowMs` is the clock behind
    /// `{now.epochMs}` and `{now.plusDays.N.epochMs}`; the caller reads it
    /// on every attempt, never once for a retry.
    static func context(action: Connector.Action, order: [String: JSONValue]?, customer: [String: JSONValue]?,
                        config: [String: JSONValue] = [:],
                        settings: [String: JSONValue]? = nil, nowMs: Int64? = nil,
                        secret: (String) -> String?) -> (context: JSONValue, missing: String?) {
        var ctx: [String: JSONValue] = ["config": .object(config)]
        // The engine's context, never the store: a copy handed to the shared
        // code for this one payload (MacSettingsReadTests guards store writes).
        if let settings { ctx.merge(["settings": .object(settings)]) { $1 } }
        if let nowMs { ctx["nowMs"] = .number(Double(nowMs)) }
        if let order { ctx["order"] = .object(order) }
        if let customer { ctx["customer"] = .object(customer) }
        guard action.kind == "post" else { return (.object(ctx), nil) }
        var urlSecrets: [String: JSONValue] = [:]
        for name in secretsInURL(action.url) {
            guard let v = secret(name) else { return (.object(ctx), name) }
            urlSecrets[name] = .string(v)
        }
        if !urlSecrets.isEmpty { ctx["secrets"] = .object(urlSecrets) }
        return (.object(ctx), nil)
    }

    /// The clock for `{now…}`, in epoch milliseconds.
    static func nowMs(_ date: Date = Date()) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded(.down)) }

    /// A status in one word or two, for a list row or a badge.
    static func statusName(_ s: Connector.Status) -> String {
        switch s {
        case .active: return L10n.tr("connectors.status.active")
        case .paused: return L10n.tr("connectors.status.paused")
        case .notReviewed: return L10n.tr("connectors.status.not_reviewed")
        case .off: return L10n.tr("connectors.status.off")
        case .invalid: return L10n.tr("connectors.status.invalid")
        case .revoked: return L10n.tr("connectors.status.revoked")
        }
    }

    /// Whether a connector's own fields can be typed in on this phone: an
    /// active connector (`isActive`), on a phone that may edit the shop
    /// (`KhaytAPIClient.canWrite`). Otherwise they are shown read-only.
    static func canEditFields(_ c: Connector, canWrite: Bool) -> Bool {
        c.isActive && canWrite
    }

    /// Why a connector's buttons are off, or nil when they work.
    static func disabledReason(_ c: Connector) -> String? {
        switch c.status {
        case .active: return nil
        case .paused: return L10n.tr("connectors.paused")
        case .notReviewed: return L10n.tr("connectors.not_reviewed")
        case .off: return L10n.tr("connectors.off")
        case .invalid: return L10n.tr("connectors.error.build")
        // The desktop's sentence (`plg.upd_revoked`), then Khayt's reason.
        case .revoked:
            return [L10n.format("plg.update_revoked", c.version), c.revokedReason ?? ""]
                .filter { !$0.isEmpty }.joined(separator: " ")
        }
    }

    /// The entries in `settings.plugins`, each an object.
    static func entries(settings: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let rows)? = settings["plugins"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    /// A plugin's own field value on a record: `plugins.<id>.<key>`.
    static func fieldValue(_ record: [String: JSONValue]?, pluginId: String, key: String) -> JSONValue? {
        guard case .object(let p)? = record?["plugins"], case .object(let mine)? = p[pluginId],
              let v = mine[key], v != .null else { return nil }
        return v
    }

    /// The secret names an action's URL fills in (`{secret.x}`).
    static func secretsInURL(_ url: String) -> [String] {
        let re = try! NSRegularExpression(pattern: #"\{secret\.([a-zA-Z0-9_]+)\}"#)
        return re.matches(in: url, range: NSRange(url.startIndex..., in: url)).compactMap {
            Range($0.range(at: 1), in: url).map { String(url[$0]) }
        }
    }

    // MARK: Before anything leaves

    /// Every secret one tap needs, by name: for a POST, those its URL fills
    /// in, its `auth.secret` and its `signWith`, read from the manifest's own
    /// action. An "open" link needs none. Only these are read from the Keychain.
    static func secretNames(for action: Connector.Action, manifest: JSONValue) -> [String] {
        guard action.kind == "post" else { return [] }
        var names = secretsInURL(action.url)
        if case .object(let m) = manifest, case .array(let actions)? = m["actions"] {
            for case .object(let a) in actions where a["id"] == .string(action.id) {
                if case .object(let auth)? = a["auth"], let n = text(auth["secret"]) { names.append(n) }
                if let n = text(a["signWith"]) { names.append(n) }
            }
        }
        var seen = Set<String>()
        return names.filter { seen.insert($0).inserted }
    }

    /// What one tap comes to, once the shared code has checked it.
    enum Prepared: Equatable {
        case open(URL)
        case post(Connectors.Post)
    }

    /// The request a built payload makes, through the shared code
    /// (`KhaytCore.Connectors`): `link` for an "open" button, `post` for a
    /// POST, with the auth and signature headers the Mac sends too. `event`
    /// is the action's id, as the Mac names a press. Both re-check https, the
    /// exact declared host, no user or password and no port but 443 — all in
    /// the shared `Connectors.checkHost`; the phone adds no check of its own.
    static func prepare(payload: JSONValue, manifest: JSONValue, action: Connector.Action,
                        secrets: [String: String], delivery: String, now: Date) throws -> Prepared {
        if case .object(let p) = payload, p["method"] == .string("OPEN") {
            return .open(try Connectors.link(from: payload, manifest: manifest))
        }
        return .post(try Connectors.post(from: payload, manifest: manifest, event: action.id,
                                         secrets: secrets, delivery: delivery, now: now))
    }

    /// The Keychain item a connector's secret lives in, on this phone only.
    static func keychainName(pluginId: String, secret: String) -> String {
        "plugin.\(pluginId).\(secret)"
    }

    // MARK: This phone's confirmation

    static let consentPrefix = "plugin.consent."

    static func consentKey(pluginId: String) -> String { consentPrefix + pluginId }

    /// The grant, reduced to what the phone asks again for: its version, the
    /// fields, the domains and the scopes, each sorted.
    static func grantFingerprint(_ granted: JSONValue?) -> String {
        guard case .object(let g)? = granted else { return "" }
        func sorted(_ k: String) -> String {
            list(g[k], strings: true).sorted().joined(separator: ",")
        }
        let canonical = "v=\(text(g["version"]) ?? "")|f=\(sorted("fields"))|d=\(sorted("domains"))|s=\(sorted("scopes"))"
        return SHA256.hash(data: Data(canonical.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func isConfirmed(_ c: Connector, defaults: UserDefaults = .standard) -> Bool {
        guard c.granted != nil else { return false }
        return defaults.string(forKey: consentKey(pluginId: c.id)) == grantFingerprint(c.granted)
    }

    static func confirm(_ c: Connector, defaults: UserDefaults = .standard) {
        defaults.set(grantFingerprint(c.granted), forKey: consentKey(pluginId: c.id))
        ConnectorTraces.record(consentKey(pluginId: c.id), defaults: defaults)
    }

    /// The ids of the connectors a book's settings hold, or nil when the
    /// settings do not say: `plugins` missing is not "none" (a whole pull
    /// from the cloud brings settings without it), only an array is.
    static func liveIds(settings: [String: JSONValue]) -> Set<String>? {
        guard case .array(let rows)? = settings["plugins"] else { return nil }
        var ids: Set<String> = []
        for case .object(let e) in rows {
            if let id = text(e["id"]) { ids.insert(id) }
            if case .object(let m)? = e["manifest"], let id = text(m["id"]) { ids.insert(id) }
        }
        return ids
    }

    /// The connector a Keychain item is a key of: `plugin.<id>.<secret>`,
    /// where a secret's name has no dot (`lib/plugin-manifest.js` KEY_RE) and
    /// an id does. Nil for any other name.
    static func keyOwner(_ account: String) -> String? {
        guard account.hasPrefix("plugin.") else { return nil }
        let rest = account.dropFirst("plugin.".count)
        guard let dot = rest.lastIndex(of: "."), dot > rest.startIndex else { return nil }
        return String(rest[..<dot])
    }

    /// Every confirmation on this phone — Unpair.
    static func forgetConfirmations(defaults: UserDefaults = .standard) {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(consentPrefix) {
            defaults.removeObject(forKey: key)
        }
    }

    // MARK: Plain words

    /// A label from a manifest `{en, ar, …}`, in the app's language, else English.
    static func label(_ v: JSONValue?, language: String? = nil) -> String? {
        guard case .object(let o)? = v else { return nil }
        let lang = language ?? L10n.currentLanguage.bundleCode
            ?? Locale.current.language.languageCode?.identifier ?? "en"
        if case .string(let s)? = o[lang], !s.isEmpty { return s }
        let short = String(lang.prefix(2))
        if case .string(let s)? = o[short], !s.isEmpty { return s }
        if case .string(let s)? = o["en"] { return s }
        return nil
    }

    /// A field reference (`order.number`, `field.tracking`, `config.sender`) in plain words.
    static func fieldName(_ ref: String, in c: Connector?) -> String {
        if ref.hasPrefix("field.") {
            let key = String(ref.dropFirst(6))
            return c?.fields.first(where: { $0.key == key })?.label ?? key
        }
        if ref.hasPrefix("config.") {
            let key = String(ref.dropFirst(7))
            return c?.settings.first(where: { $0.key == key })?.label ?? key
        }
        let k = "connectors.data." + ref.lowercased()
        let t = L10n.tr(k)
        return t == k ? ref : t
    }

    // MARK: Helpers

    static func text(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v, !s.isEmpty { return s }
        return nil
    }

    private static func list(_ v: JSONValue?) -> [[String: JSONValue]] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    private static func list(_ v: JSONValue?, strings: Bool) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { s } else { nil } }
    }

    /// A setting's value from `entry.config` as text, or nil when it is not
    /// set (missing, null or empty — what the lib counts as unset).
    static func settingValue(_ s: Connector.Setting, in c: Connector) -> String? {
        switch c.config[s.key] {
        case .string(let v)?: return v.isEmpty ? nil : v
        case .number(let n)?: return n.formatted(.number.locale(L10n.locale))
        case .bool(let b)?: return L10n.tr(b ? "connectors.yes" : "connectors.no")
        default: return nil
        }
    }

    /// The required settings the Mac has not filled in, by label: a button
    /// that uses one is refused by the shared rule until they are.
    static func missingSettings(_ c: Connector) -> [String] {
        c.settings.filter { $0.required && settingValue($0, in: c) == nil }.map(\.label)
    }

    /// The setting key in the lib's "setting <key> is not set", else nil.
    static func unsetSetting(_ error: String) -> String? {
        guard error.hasPrefix("setting "), error.hasSuffix(" is not set") else { return nil }
        let key = error.dropFirst(8).dropLast(11)
        return key.isEmpty ? nil : String(key)
    }

    /// The manifest's own `fields[]` entry for a field, as lib reads it.
    static func manifestField(_ field: Connector.Field, in c: Connector) -> JSONValue? {
        guard case .object(let m) = c.manifest, case .array(let fs)? = m["fields"] else { return nil }
        return fs.first {
            if case .object(let f) = $0 { return f["key"] == .string(field.key) && f["attach"] == .string(field.attach) }
            return false
        }
    }

    /// A value for one of a connector's own fields, checked against its type
    /// by lib's own `coerceField` (`lib/plugin-host.js`, through
    /// `KhaytEngine.pluginCoerceField`) — the rule the Mac's `phoneRecord`
    /// runs on everything a phone sends under `plugins`. The ONE place the
    /// phone coerces. nil means "no value": the key is removed. A field the
    /// manifest does not hold, or an engine that cannot answer, is nil too.
    static func coerce(_ field: Connector.Field, _ raw: JSONValue?, in c: Connector,
                       engine: KhaytEngine) async -> JSONValue? {
        guard let raw, let f = manifestField(field, in: c),
              let v = try? await engine.pluginCoerceField(f, raw: raw), v != .null else { return nil }
        return v
    }

    /// A field value as text, for a read-only row.
    static func display(_ v: JSONValue, field: Connector.Field) -> String {
        switch v {
        case .string(let s): return field.type == "enum" ? (field.options[s] ?? s) : s
        case .number(let n): return n.formatted(.number.locale(L10n.locale))
        case .bool(let b): return L10n.tr(b ? "connectors.yes" : "connectors.no")
        default: return ""
        }
    }
}

/// A connector's keys, in this iPhone's Keychain. Never synced, never shown
/// back in full.
enum ConnectorKeys {
    static func get(_ pluginId: String, _ name: String) -> String? {
        KeychainHelper.get(ConnectorRules.keychainName(pluginId: pluginId, secret: name)).flatMap { $0.isEmpty ? nil : $0 }
    }

    static func set(_ pluginId: String, _ name: String, _ value: String) {
        let account = ConnectorRules.keychainName(pluginId: pluginId, secret: name)
        KeychainHelper.set(value, for: account)
        ConnectorTraces.record(account)
    }

    static func delete(_ pluginId: String, _ name: String) {
        KeychainHelper.delete(ConnectorRules.keychainName(pluginId: pluginId, secret: name))
    }

    static func isSet(_ pluginId: String, _ name: String) -> Bool { get(pluginId, name) != nil }

    /// Every connector key on this phone, whatever connector it was for —
    /// Unpair. Returns how many went.
    @discardableResult
    static func forgetAll() -> Int {
        KeychainHelper.deleteAll(prefix: "plugin.")
    }
}

/// Unpair's share: the keys and this phone's confirmations.
enum ConnectorTraces {
    static func forget(defaults: UserDefaults = .standard) {
        ConnectorKeys.forgetAll()
        ConnectorRules.forgetConfirmations(defaults: defaults)
        defaults.removeObject(forKey: shopsKey)
        defaults.removeObject(forKey: absentKey)
    }

    /// A connector removed on the Mac takes its keys and this phone's
    /// confirmation with it, but not at once. The settings come over the
    /// shop's Wi-Fi in plain, unsigned HTTP, so anyone there could answer
    /// with `plugins: []`; a faked book is put right by the next real pull,
    /// a deleted key is not. A connector missing from a read is marked
    /// absent; its traces go only once it has been missing from at least
    /// `absentReads` reads spanning at least `absentDays` days, and any read
    /// that lists it again clears the mark (#2995 read, D1).
    ///
    /// Only the traces of `shop` (the paired Mac's identity) are touched, so
    /// pairing with another Mac never deletes the first shop's keys. A trace
    /// with no shop recorded (made before shops were recorded, or while no
    /// Mac was pinned) is adopted by the shop that reads first (D2).
    ///
    /// Nothing happens when the settings do not say (`liveIds` nil) or no
    /// shop is known. Returns how many traces went.
    static let absentReads = 3
    static let absentDays = 7.0
    static let shopsKey = "khayt.connector.traceShop"
    static let absentKey = "khayt.connector.absent"

    @discardableResult
    static func prune(settings: [String: JSONValue], shop: String, now: Date = Date(),
                      defaults: UserDefaults = .standard) -> Int {
        guard !shop.isEmpty, let live = ConnectorRules.liveIds(settings: settings) else { return 0 }
        let prefix = ConnectorRules.consentPrefix
        // Every trace on this phone, by name: the Keychain items and the
        // confirmation marks, each with the connector it belongs to.
        var traces: [(name: String, owner: String, keychain: Bool)] = []
        for account in KeychainHelper.accounts(prefix: "plugin.") {
            if let owner = ConnectorRules.keyOwner(account) { traces.append((account, owner, true)) }
        }
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            traces.append((key, String(key.dropFirst(prefix.count)), false))
        }
        var shops = defaults.dictionary(forKey: shopsKey) as? [String: String] ?? [:]
        for t in traces where shops[t.name] == nil { shops[t.name] = shop }
        let mine = traces.filter { shops[$0.name] == shop }

        var absent = defaults.dictionary(forKey: absentKey) as? [String: [String: Double]] ?? [:]
        func mark(_ id: String) -> String { shop + "\n" + id }
        var gone: Set<String> = []
        for id in Set(mine.map(\.owner)) {
            if live.contains(id) { absent[mark(id)] = nil; continue }
            var m = absent[mark(id)] ?? ["since": now.timeIntervalSince1970, "reads": 0]
            m["reads", default: 0] += 1
            let days = (now.timeIntervalSince1970 - (m["since"] ?? now.timeIntervalSince1970)) / 86_400
            if Int(held: m["reads"] ?? 0) >= absentReads, days >= absentDays {
                gone.insert(id)
                absent[mark(id)] = nil
            } else {
                absent[mark(id)] = m
            }
        }
        // A mark whose connector this shop no longer has any trace of.
        let held = Set(mine.map(\.owner))
        for k in absent.keys where k.hasPrefix(shop + "\n") && !held.contains(String(k.dropFirst(shop.count + 1))) {
            absent[k] = nil
        }
        var removed = 0
        for t in mine where gone.contains(t.owner) {
            if t.keychain { KeychainHelper.delete(t.name) } else { defaults.removeObject(forKey: t.name) }
            shops[t.name] = nil
            removed += 1
        }
        // Names that no longer exist need no shop.
        let names = Set(traces.map(\.name))
        for k in shops.keys where !names.contains(k) { shops[k] = nil }
        defaults.set(shops, forKey: shopsKey)
        defaults.set(absent, forKey: absentKey)
        return removed
    }

    /// The shop a new trace belongs to: the paired Mac's pinned identity
    /// (`ConnectionSettings.macIdentityKey`), or empty when none is pinned.
    static var currentShop: String {
        UserDefaults.standard.string(forKey: "khayt.macIdentity") ?? ""
    }

    /// Note which shop a trace was made for, when one is known.
    static func record(_ name: String, defaults: UserDefaults = .standard) {
        let shop = currentShop
        guard !shop.isEmpty else { return }
        var shops = defaults.dictionary(forKey: shopsKey) as? [String: String] ?? [:]
        shops[name] = shop
        defaults.set(shops, forKey: shopsKey)
    }
}

extension KhaytAPIClient {

    /// Where a connector button sits, and the record it acts on.
    enum ConnectorPlace: Equatable {
        case order(String)
        case customer(String)

        var placement: String {
            switch self { case .order: "order"; case .customer: "customer" }
        }

        /// The job's or the customer's id.
        var recordId: String {
            switch self { case .order(let id), .customer(let id): id }
        }
    }

    /// What a tap came to.
    enum ConnectorOutcome: Equatable {
        /// Open this https link in Safari.
        case open(URL)
        /// Sent. `reply` is the connector's fields as the reply filled them,
        /// by label. `saved` is false when they could not be written on the
        /// record (the send still happened).
        case sent(reply: [String], saved: Bool = true)
        /// The sample shop: nothing was sent. `hosts` are where a real shop's
        /// tap would go; `reply` is the sample reply's fields, written on the
        /// sample record.
        case simulated(hosts: [String], reply: [String])
        case failed(String)
        /// Nothing was sent: the store knows more of this job's payment, so
        /// this is asked first (`StoreMarks`).
        case ask(String)
    }

    /// The book's connectors, with their status. Empty without a book.
    func connectors() async -> [Connector] {
        guard ConnectorLaunch.isOpen else { return [] }
        guard let book, book.exists, let reader, let store = try? book.read(),
              case .object(let settings)? = store["settings"] else { return [] }
        let entries = ConnectorRules.entries(settings: settings)
        guard !entries.isEmpty, let engine = try? await reader.sharedEngine() else { return [] }
        let keys = await ConnectorRules.signingKeys(engine)
        var out: [Connector] = []
        for e in entries {
            if let c = await ConnectorRules.resolve(e, settings: settings, engine: engine, keys: keys) { out.append(c) }
        }
        return out
    }

    /// The records a connector reads at a place: the job and its customer,
    /// or the customer alone.
    func connectorRecords(_ place: ConnectorPlace) -> (order: [String: JSONValue]?, customer: [String: JSONValue]?) {
        guard let book, book.exists, let store = try? book.read() else { return (nil, nil) }
        func row(_ collection: String, _ id: String) -> [String: JSONValue]? {
            guard case .array(let rows)? = store[collection] else { return nil }
            for case .object(let o) in rows where o["id"] == .string(id) { return o }
            return nil
        }
        switch place {
        case .order(let id):
            let order = row("printLog", id)
            let customer = ConnectorRules.text(order?["clientId"]).flatMap { row("clients", $0) }
            return (order, customer)
        case .customer(let id):
            return (nil, row("clients", id))
        }
    }

    /// The book's settings, for the connector context (currency and VAT
    /// mode behind `order.amountDue`). Nil without a book.
    func connectorSettings() -> [String: JSONValue]? {
        guard let book, book.exists, let store = try? book.read(),
              case .object(let settings)? = store["settings"] else { return nil }
        return settings
    }

    /// The consent rows for the confirmation and the Settings page.
    func connectorConsentRows(_ c: Connector) async -> [(host: String, fields: [String])] {
        guard let reader, let engine = try? await reader.sharedEngine(),
              let rows = try? await engine.pluginConsentRows(c.manifest) else { return [] }
        return rows.compactMap { row in
            guard case .object(let r) = row, let host = ConnectorRules.text(r["host"]) else { return nil }
            var fields: [String] = []
            if case .array(let fs)? = r["fields"] {
                for case .object(let f) in fs { if let k = ConnectorRules.text(f["key"]) { fields.append(k) } }
            }
            return (host, fields)
        }
    }

    /// Run one button. The caller has already had this phone's confirmation.
    func runConnector(_ c: Connector, action: Connector.Action, at place: ConnectorPlace,
                      asked: Bool = false) async -> ConnectorOutcome {
        guard ConnectorLaunch.isOpen else { return .failed(L10n.tr("connectors.error.build")) }
        if let why = ConnectorRules.disabledReason(c) { return .failed(why) }
        guard action.placement == place.placement else { return .failed(L10n.tr("connectors.error.build")) }
        guard let reader, let engine = try? await reader.sharedEngine() else { return .failed(L10n.tr("connectors.error.build")) }
        // The sample shop promises nothing leaves the phone: not a request,
        // and not a link carrying its made-up records either. A POST is
        // walked through instead (how App Review sees a connector, having no
        // Mac): built by the shared code, so a missing setting is refused as
        // in a real shop, then answered by `SampleShop.simulatedReply`.
        if isSampleShop {
            guard action.kind == "post" else { return .failed(L10n.tr("connectors.sample")) }
            return await simulateSampleConnector(c, action: action, at: place, engine: engine)
        }

        let records = connectorRecords(place)
        // A payment service must not be told 0 for a price nobody has set.
        if let order = records.order, PriceToSet.isNeeded(order), PriceToSet.readsAmount(c.manifest) {
            return .failed(L10n.tr("job.price_not_set"))
        }
        if case .order(let id) = place, PriceToSet.readsAmount(c.manifest) {
            switch await storeGate(orderId: id, act: .webhook) {
            case .allow: break
            case .refuse(let why): return .failed(why)
            case .ask(let text): if !asked { return .ask(text) }
            }
        }
        // A job with no customer would send the customer's details empty,
        // and the service can only refuse that (ORD-00005B, Nov 10).
        if records.customer == nil, await ConnectorReply.needsCustomer(action: action, connector: c, engine: engine) {
            return .failed(L10n.format("connectors.error.no_customer", c.name))
        }
        // Only the secrets this tap needs are read from the Keychain; none
        // for a link. The URL's go into the engine, the rest stay in Swift.
        var secrets: [String: String] = [:]
        for name in ConnectorRules.secretNames(for: action, manifest: c.manifest) {
            guard let v = ConnectorKeys.get(c.id, name) else {
                return .failed(L10n.format("connectors.error.key_missing", secretLabel(c, name)))
            }
            secrets[name] = v
        }
        let made = ConnectorRules.context(action: action, order: records.order, customer: records.customer,
                                          config: c.config, settings: connectorSettings(),
                                          nowMs: ConnectorRules.nowMs()) { secrets[$0] }

        guard let payload = try? await engine.pluginPayload(
                c.manifest, trigger: .object(["action": .string(action.id)]), context: made.context) else {
            return .failed(L10n.tr("connectors.error.build"))
        }
        let prepared: ConnectorRules.Prepared
        do {
            prepared = try ConnectorRules.prepare(payload: payload, manifest: c.manifest, action: action,
                                                  secrets: secrets, delivery: Connectors.newDeliveryId(), now: Date())
        } catch let refusal as Connectors.Refusal {
            switch refusal {
            case .notBuilt(let why):
                // A required setting the Mac has not filled in, by its label.
                if let key = ConnectorRules.unsetSetting(why) {
                    let name = c.settings.first(where: { $0.key == key })?.label ?? key
                    return .failed(L10n.format("connectors.error.setting", name))
                }
                return .failed(L10n.tr("connectors.error.build"))
            case .undeclaredHost(let h) where h.isEmpty: return .failed(L10n.tr("connectors.error.scheme"))
            case .undeclaredHost(let h): return .failed(L10n.format("connectors.error.host", h))
            case .missingSecret(let n): return .failed(L10n.format("connectors.error.key_missing", secretLabel(c, n)))
            }
        } catch {
            return .failed(L10n.tr("connectors.error.build"))
        }

        let post: Connectors.Post
        switch prepared {
        case .open(let url): return .open(url)
        case .post(let p): post = p
        }
        var request = URLRequest(url: post.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.httpBody = post.body
        request.httpShouldHandleCookies = false
        for h in post.headers { request.setValue(h.value, forHTTPHeaderField: h.name) }

        // A connector posts to a service the shop chose (P8, `webhooks`); one
        // on the shop's own network is `lan` and still works while offline.
        // Refused, it says what any refused button says ("can't be used right
        // now, nothing was sent"); words naming the switch wait for the
        // signed-off frame.
        guard (try? OutboundGate.shared.require(.webhooks, orLan: post.url)) != nil else {
            return .failed(L10n.tr("connectors.error.build"))
        }
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let data: Data, response: URLResponse
        do {
            // No redirect is followed (`NoRedirects`): a 307 would carry the
            // body and the key to a host the shop never agreed to.
            (data, response) = try await session.data(for: request, delegate: NoRedirects())
        } catch {
            ConnectorReplyNote.record(ConnectorReplyNote(status: 0, body: nil))
            return .failed(L10n.format("connectors.error.network", post.url.host() ?? ""))
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        // Diagnostics keeps the status and the body's top-level keys, never a value.
        ConnectorReplyNote.record(ConnectorReplyNote(status: status, body: data))
        guard (200..<300).contains(status) else {
            return .failed(L10n.format("connectors.error.server", status))
        }
        // The reply, mapped by the shared rule into the connector's own
        // fields, then written on the record and shown. The shared rule maps
        // nothing unless the stored entry grants fields.write and is not paused.
        let reply = data.isEmpty ? nil : try? JSONValue.parse(data)
        var mapped: JSONValue?
        if let reply {
            mapped = try? await engine.pluginApplyResponse(c.manifest, actionId: action.id, reply: reply, entry: c.entry)
        }
        // A 2xx is not a yes on its own: `success: false`, or a reply that
        // fills none of the fields it should carry, is not "Sent." Nothing
        // is written for it.
        if let why = await ConnectorReply.judge(reply: reply, mapped: mapped, action: action, connector: c,
                                                engine: engine).failure(connector: c) {
            return .failed(why)
        }
        let lines = Self.replyLines(mapped, connector: c)
        var saved = lines.isEmpty
        // Into the book only where this phone writes it (sync H1); the reply
        // is still shown.
        if let book = writableBook, book.exists {
            saved = await Self.saveReply(mapped, connector: c, at: place, book: book, engine: engine)
        }
        if saved, !lines.isEmpty {
            await refreshPendingCount()
            await deliverPending()
        }
        return .sent(reply: lines, saved: saved)
    }

    /// The sample shop's tap: no key is read and no request is made. The
    /// payload is still built, so the flow refuses what a real one would.
    private func simulateSampleConnector(_ c: Connector, action: Connector.Action, at place: ConnectorPlace,
                                         engine: KhaytEngine) async -> ConnectorOutcome {
        let records = connectorRecords(place)
        let made = ConnectorRules.context(action: action, order: records.order, customer: records.customer,
                                          config: c.config, settings: connectorSettings(),
                                          nowMs: ConnectorRules.nowMs()) { _ in nil }
        guard let payload = try? await engine.pluginPayload(
                c.manifest, trigger: .object(["action": .string(action.id)]), context: made.context) else {
            return .failed(L10n.tr("connectors.error.build"))
        }
        // The whole shared check, with stand-in keys (none is read from the
        // Keychain); the request it builds is dropped, never sent.
        var standIns: [String: String] = [:]
        for name in ConnectorRules.secretNames(for: action, manifest: c.manifest) { standIns[name] = "sample" }
        do {
            _ = try ConnectorRules.prepare(payload: payload, manifest: c.manifest, action: action,
                                           secrets: standIns, delivery: Connectors.newDeliveryId(), now: Date())
        } catch Connectors.Refusal.notBuilt(let why) {
            if let key = ConnectorRules.unsetSetting(why) {
                let name = c.settings.first(where: { $0.key == key })?.label ?? key
                return .failed(L10n.format("connectors.error.setting", name))
            }
            return .failed(L10n.tr("connectors.error.build"))
        } catch {
            return .failed(L10n.tr("connectors.error.build"))
        }
        var mapped: JSONValue?
        if let reply = SampleShop.simulatedReply(connectorId: c.id, actionId: action.id) {
            mapped = try? await engine.pluginApplyResponse(c.manifest, actionId: action.id, reply: reply, entry: c.entry)
        }
        if let book, book.exists {
            _ = await Self.saveReply(mapped, connector: c, at: place, book: book, engine: engine)
        }
        return .simulated(hosts: c.domains, reply: Self.replyLines(mapped, connector: c))
    }

    /// A reply's mapped fields as "Label: value" lines, by key.
    nonisolated static func replyLines(_ mapped: JSONValue?, connector c: Connector) -> [String] {
        guard case .object(let m)? = mapped else { return [] }
        return m.keys.sorted().compactMap { key in
            guard let field = c.fields.first(where: { $0.key == key }), let v = m[key] else { return nil }
            return "\(field.label): \(ConnectorRules.display(v, field: field))"
        }
    }

    /// Write a reply's mapped fields (`pluginApplyResponse`'s answer) on the
    /// record the button was pressed on. Nothing mapped is nothing to write,
    /// and counts as saved. False when the write failed — the send happened
    /// all the same.
    nonisolated static func saveReply(_ mapped: JSONValue?, connector c: Connector, at place: ConnectorPlace,
                          book: CompanionBook, engine: KhaytEngine) async -> Bool {
        guard case .object(let values)? = mapped, !values.isEmpty else { return true }
        do {
            try await BookWriter(book: book).setConnectorValues(values, connector: c, attach: place.placement,
                                                                recordId: place.recordId, engine: engine)
            return true
        } catch {
            return false
        }
    }

    /// Type a connector's own field values on a job or a customer
    /// (`BookWriter.setConnectorValues`), and send them on with the phone's
    /// other edits. Only an active connector's, on a phone that may edit.
    func setConnectorFields(_ c: Connector, at place: ConnectorPlace, values: [String: JSONValue]) async throws {
        guard ConnectorLaunch.isOpen else { throw KhaytAPIError.server(L10n.tr("connectors.error.build")) }
        guard ConnectorRules.canEditFields(c, canWrite: canWrite) else {
            throw KhaytAPIError.server(ConnectorRules.disabledReason(c) ?? L10n.tr("connectors.error.build"))
        }
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw BookWriter.Refusal.noSuchRecord }
        let engine = try await reader.sharedEngine()
        let changed = try await BookWriter(book: book).setConnectorValues(values, connector: c, attach: place.placement,
                                                                          recordId: place.recordId, engine: engine)
        guard changed else { return }
        await refreshPendingCount()
        await deliverPending()
    }

    /// `ConnectorRules.coerce` with this book's engine, for a sheet that
    /// greys out Save on a value the field would not take.
    func coerceConnectorField(_ field: Connector.Field, _ raw: JSONValue, in c: Connector) async -> JSONValue? {
        guard let reader, let engine = try? await reader.sharedEngine() else { return nil }
        return await ConnectorRules.coerce(field, raw, in: c, engine: engine)
    }

    private func secretLabel(_ c: Connector, _ name: String) -> String {
        c.secrets.first(where: { $0.name == name })?.label ?? name
    }
}

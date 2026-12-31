import Foundation
import KhaytCore

/// The LAN REST API on this Mac: `/api/orders`, `/api/clients`,
/// `/api/inventory`, `/api/waste`, `/api/waiting-list`, `/api/machines` and
/// the printer webhook — the routes `lib/lan-server.js` serves the Windows
/// and Linux app's phones and scripts, which this server answered 404.
///
/// ── THE RULES ARE NOT HERE ────────────────────────────────────────────────
///
/// What each route reads and writes is `lib/lan-rest.js`, run in
/// JavaScriptCore — the same function the Node server calls — so a record a
/// script makes here is the record it would have made there, field for field.
/// This file is the plumbing: the gate, the body, and the write.
///
/// ── THE GATE IS THE NODE SERVER'S ─────────────────────────────────────────
///
/// Every route is behind the owner PIN (`pinGate`: the header only, the host
/// check, the lockouts) OR a scoped API token (`apiTokenGate`): a token
/// stands in for the PIN only where the route is in the scope model and the
/// token holds the scope it needs (`lib/api-token-scopes.js requiredScope`). A
/// wrong token is 401 and counted in its own bucket, ten to a lockout; a
/// token without the scope is 403 and the route never runs. `/api/waste` is
/// in no scope, so only the PIN opens it — as on the desktop. The printer
/// webhook has its own token, compared in constant time, its own lockout
/// channel, and nothing else.
///
/// ── THE WRITE IS THE BOOK'S ───────────────────────────────────────────────
///
/// A write is decided twice: once on the book the server holds, so a refusal
/// costs no write, and again INSIDE the write (`Shop.lanRestWrite` through
/// `StoreWriter.update`) on the book as it is then, and that answer is sent.
/// Bodies are capped at `maxBody` (413 before the route runs) and nested at
/// most `maxBodyDepth`.
extension LanServer {

    /// Routes the Node server answers without the PIN or a token — where a
    /// bearer means nothing and is not judged (`isAlwaysPublic` there).
    nonisolated static func isAlwaysPublic(path: String, method: String) -> Bool {
        if path == "/api/status" || path == "/manifest.json" || path == "/sw.js" { return true }
        if path == "/icon-192.png" || path == "/icon-512.png" || path == "/icon-maskable-512.png" { return true }
        if path == "/api/proof" && method == "GET" { return true }
        if path.hasPrefix("/order/") && (method == "GET" || method == "HEAD" || method == "POST") { return true }
        if path.hasPrefix(storefrontHookPath) { return true }
        return false
    }

    /// The `/v1` form of a path, which the scope rule reads — the Node
    /// server's `pathname.replace('/api', '/v1')`.
    nonisolated static func v1Path(_ path: String) -> String {
        path.hasPrefix("/api") ? "/v1" + path.dropFirst(4) : path
    }

    /// Judge a presented API token. Nil lets the request on (with
    /// `tokenScoped` set when the token holds this route's scope); otherwise
    /// the refusal: 429 locked out, 401 unknown or revoked, 403 not this scope.
    func apiTokenGate(_ request: inout Request, bearer: String, path: String) async -> Response? {
        await lockCounters()
        defer { unlockCounters() }
        let now = Date(timeIntervalSince1970: host.lockoutClock())
        let key = Self.guessKey(request.remote) + ":apitok"
        let record = tokenFailures[key]
        // The token FIRST (review item 2): with guesses counted per /64, one
        // device's wrong guesses would otherwise lock every IPv6 client on the
        // Wi-Fi out. A right token (32 random bytes, compared in constant
        // time) passes whatever the lockout says; only a wrong one meets it.
        var settings: [String: JSONValue]?
        if case .object(let s)? = host.store()["settings"] { settings = s }
        guard let token = ApiTokens.verify(bearer, against: ApiTokens.records(in: settings)) else {
            if (try? await host.engine.lanIsLockedOut(record, now: now)) == true {
                return .open(429, #"{"error":"Too many attempts — try again in 1 minute"}"#)
            }
            if let bumped = try? await host.engine.lanBumpFailure(record, now: now) { tokenFailures[key] = bumped }
            sweep(&tokenFailures, now: now)
            return .open(401, #"{"error":"invalid_token"}"#)
        }
        let asked = try? await host.engine.apiTokenScope(path: Self.v1Path(path), method: request.method)
        guard let need = asked ?? nil else { return nil }
        guard ApiTokens.hasScope(token, need) else {
            let body = (try? JSONEncoder().encode(["error": "insufficient_scope", "required": need])) ?? Data()
            return Response(status: 403, headers: ["Content-Type": "application/json", "Access-Control-Allow-Origin": "*"],
                            body: body)
        }
        request.tokenScoped = true
        // The token's id (stable, never secret) and its label, as the owner named it.
        let id: String? = { if case .string(let s)? = token["id"], !s.isEmpty { return s }; return nil }()
        let label: String? = { if case .string(let s)? = token["label"], !s.isEmpty { return s }; return nil }()
        let named = [id, label.map { "(" + $0 + ")" }].compactMap { $0 }.joined(separator: " ")
        request.tokenName = named.isEmpty ? nil : named
        return nil
    }

    /// The id after `prefix` and what follows it: `/api/orders/A1/approve` →
    /// (`A1`, `approve`). The path is already percent-decoded.
    nonisolated static func restSegment(_ path: String, under prefix: String) -> (id: String, rest: String)? {
        guard path.hasPrefix(prefix) else { return nil }
        let tail = path.dropFirst(prefix.count)
        let parts = tail.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        guard let first = parts.first, !first.isEmpty else { return nil }
        return (String(first), parts.count > 1 ? String(parts[1]) : "")
    }

    /// The REST route this request is for, answered; nil when it is not one.
    func restRoute(_ request: Request, path: String, isGet: Bool) async -> Response? {
        let m = request.method
        switch path {
        case "/api/orders" where isGet:
            let q: JSONValue = .object(["limit": request.query["limit"].map { .string($0) } ?? .null,
                                        "status": request.query["status"].map { .string($0) } ?? .null])
            return await restRead(request, "ordersList", [q])
        case "/api/orders" where m == "POST":
            // With the job's tokens, as the desktop's server hands them: a job
            // taken over the LAN gets a tracking link (`lib/order-new.js`).
            return await restWrite(request, "orderCreate") { [$0, self.restContext(withTokens: true)] }
        case "/api/machines" where isGet:
            return await restRead(request, "machinesList", [])
        case "/api/inventory" where isGet:
            return await restRead(request, "inventoryList", [])
        case "/api/inventory" where m == "POST":
            return await restWrite(request, "inventoryCreate") { [$0, self.restContext()] }
        case "/api/waiting-list" where isGet:
            return await restRead(request, "waitingList", [])
        case "/api/clients" where isGet:
            return await restRead(request, "clientsList", [])
        case "/api/quote" where m == "POST":
            // The phone's "ask the Mac" calculator. A read: nothing is written.
            guard let part = Self.body(request.body) else {
                if let refused = await pinGate(request) { return refused }
                return .json(400, Self.errorBody("Invalid part payload"))
            }
            return await restRead(request, "quotePart", [part, self.restContext()])
        case "/api/waste" where m == "POST":
            // Not JSON, or empty, is the rule's own "Invalid waste payload".
            return await restWrite(request, "wasteCreate", empty: .null) { [$0, self.restContext()] }
        default:
            break
        }
        if let (id, rest) = Self.restSegment(path, under: "/api/orders/") {
            if rest.isEmpty && m == "PATCH" {
                // `viaToken`: the shared rule refuses a token's move into or
                // out of quote (pricing, an invoice number) — #3154 review.
                let viaToken = request.tokenScoped
                // The caller's cancel scope, for the rule to judge again on the job inside the write
                // (#3409 review): a Decline racing the customer's yes must not cancel the order.
                let mayCancel = await restMayCancel(request)
                return await restWrite(request, "orderPatch", signed: true) { [.string(id), $0, self.restContext(viaToken: viaToken, mayCancel: mayCancel)] }
            }
            // ── THE MANAGER PHONE'S ROUTES (manager-routes-contract.md) ──
            // Gated by `lib/device-roles.js` in `pinGate`, decided by
            // `lib/lan-rest.js`. The actor is the verified device, for the
            // payment's audit line; never anything the body says.
            if m == "POST" {
                // A token is refused these by scope before it gets here
                // (`orders:manage`, which no token can hold — #3154); and as
                // the bed-clear route does, a route for signed phones refuses
                // a token itself too, so a later scope change cannot open it.
                if ["payment", "shared", "ship", "shipped", "delivered"].contains(rest), request.tokenScoped {
                    return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
                }
                switch rest {
                case "payment":
                    let actor = await restActor(request)
                    return await restWrite(request, "orderPayment") { [.string(id), $0, self.restContext(actor: actor)] }
                case "shared":
                    return await restWrite(request, "orderQuoteShared") { _ in [.string(id), self.restContext()] }
                case "ship":
                    return await restWrite(request, "orderShip") { [.string(id), $0, self.restContext()] }
                case "shipped":
                    return await restWrite(request, "orderShipped") { _ in [.string(id), self.restContext()] }
                // Handed over (J11 B2): deliveredAt on a finished job, orders:write.
                case "delivered":
                    return await restWrite(request, "orderDelivered", signed: true) { _ in [.string(id), self.restContext()] }
                default:
                    break
                }
            }
            if rest == "quote-url" && isGet {
                let base = "http://" + (request.headers["host"] ?? "localhost")
                return await restRead(request, "orderQuoteUrl", [.string(id), .string(base), restContext()])
            }
            if rest == "approve" && m == "POST" {
                return await restWrite(request, "orderApprove") { _ in [.string(id), self.restContext()] }
            }
        }
        if let (id, rest) = Self.restSegment(path, under: "/api/inventory/"), rest.isEmpty {
            if m == "PATCH" { return await restWrite(request, "inventoryPatch") { [.string(id), $0, self.restContext()] } }
            if m == "DELETE" { return await restWrite(request, "inventoryDelete") { _ in [.string(id)] } }
        }
        if let (id, rest) = Self.restSegment(path, under: "/api/waiting-list/"), rest.isEmpty, m == "PATCH" {
            return await restWrite(request, "waitingListPatch") { [.string(id), $0, self.restContext()] }
        }
        if let (id, rest) = Self.restSegment(path, under: "/api/waiting-list/"), rest == "take", m == "POST" {
            // The job and the request leaving the list, in one write; a
            // request already taken is 409, so two phones make one job.
            return await restWrite(request, "waitingTake") { _ in [.string(id), self.restContext(withTokens: true)] }
        }
        if let (taskId, action) = Self.restSegment(path, under: "/api/machines/care/"), m == "POST",
           action == "done" || action == "defer" {
            return await restWrite(request, "careTask") { _ in [.string(taskId), .string(action), self.restContext()] }
        }
        if path == "/api/suppliers" && m == "POST" {
            return await restWrite(request, "supplierCreate") { [$0, self.restContext()] }
        }
        if let (id, _) = Self.restSegment(path, under: "/api/webhook/printer/"), m == "POST" {
            return await printerHook(request, machineId: id)
        }
        return nil
    }

    /// The moment, the shop's day and two random bytes — built ONCE per
    /// request, so the record decided on the held book and the one written
    /// inside the write carry the same id.
    ///
    /// `withTokens` adds a new job's random bytes, in the shape the desktop's
    /// server passes (`lib/lan-server.js`, `POST /api/orders`): 16 for the
    /// tracking link, 16 for the quote approval and 4 for the id tag. With
    /// `tokens.id` present, `orderCreate` tags the id from those bytes rather
    /// than from `rand`, as it does on the desktop.
    func restContext(withTokens: Bool = false, actor: JSONValue? = nil, viaToken: Bool = false, mayCancel: Bool = false) -> JSONValue {
        let now = host.now()
        var ctx: [String: JSONValue] = [
            "nowMs": .number((now.timeIntervalSince1970 * 1000).rounded()),
            "nowIso": .string(StoreWriter.iso(now)),
            "today": .string(Self.localDay(now)),
            "rand": .string(host.randomHex()),
        ]
        if withTokens {
            let bytes = { (n: Int) in JSONValue.array(self.host.randomBytes(n).map { .number(Double($0)) }) }
            ctx["tokens"] = .object(["tracking": bytes(16), "quoteApproval": bytes(16), "id": bytes(4)])
        }
        if let actor { ctx["actor"] = actor }
        if viaToken { ctx["viaToken"] = .bool(true) }
        if mayCancel { ctx["mayCancel"] = .bool(true) }
        return .object(ctx)
    }

    /// `ctx.mayCancel` for `lib/lan-rest.js` orderPatch: the PIN is the owner; a phone holds
    /// orders:cancel by its own record here (its role's scopes and its grants); a token never.
    /// The owner's role carries it; any other role only by a grant (`KhaytEngine.heldGrants`, held
    /// to the cancel vectors). The role is `restActor`'s, so this asks the engine nothing new.
    func restMayCancel(_ request: Request) async -> Bool {
        if request.tokenScoped { return false }
        guard let id = request.headers["x-khayt-device"] else { return true }
        guard let stored = host.devices.rulesRecord(id) else { return false }
        guard case .object(let who) = await restActor(request), case .string(let role)? = who["role"] else { return false }
        if role == "owner" { return true }
        return KhaytEngine.heldGrants(KhaytEngine.deviceRecord(stored: stored), role: role).contains("orders:cancel")
    }

    /// Who made this request, as the gate verified it: a signed phone's
    /// device id and its role from this Mac's own device record, the owner
    /// for the PIN, a token for an API token. Read only after `pinGate`
    /// passed (the route's closure runs after it). Never from the body.
    func restActor(_ request: Request) async -> JSONValue {
        // A token request FIRST (LAN audit, Dec 6): the device header is not
        // verified on a bearer request, so it never names who did this. The
        // actor is the token itself, by its own name.
        if request.tokenScoped {
            let who = String(("api-token:" + (request.tokenName ?? "unnamed")).prefix(128))
            return .object(["device": .string(who), "role": .string("token")])
        }
        if let id = request.headers["x-khayt-device"], let stored = host.devices.rulesRecord(id) {
            let device = KhaytEngine.deviceRecord(stored: stored)
            let role = (try? await host.engine.deviceRole(device)) ?? "viewer"
            return .object(["device": .string(id), "role": .string(role)])
        }
        return .object(["device": .string("pin"), "role": .string("owner")])
    }
}

extension JSONValue {
    /// For `restActor`'s answer: true when the verified requester is the owner.
    var ownerRole: Bool? {
        guard case .object(let o) = self, case .string(let role)? = o["role"] else { return nil }
        return role == "owner"
    }
}

extension LanServer {

    private var restBookNow: JSONValue { .object(host.restBook?() ?? host.store()) }

    private func restRead(_ request: Request, _ op: String, _ args: [JSONValue]) async -> Response {
        if let refused = await pinGate(request) { return refused }
        guard let out = try? await host.engine.lanRest(op, store: restBookNow, args: args) else {
            return .json(500, Self.errorBody("The book could not be read"))
        }
        return Self.restResponse(out)
    }

    /// A write route: the gate, the body, the rule on the held book, then the
    /// rule again inside the write. `args` builds the rule's arguments after
    /// the book from the parsed body. With no `restWrite` wired, the route is
    /// not here at all.
    private func restWrite(_ request: Request, _ op: String, empty: JSONValue = .object([:]), signed: Bool = false,
                           args: (JSONValue) -> [JSONValue]) async -> Response? {
        guard let write = host.restWrite else { return nil }
        if let refused = await pinGate(request) { return refused }
        // After the gate: a repeat with the same Idempotency-Key replays
        // the first answer (`LanServer+Idempotency`).
        let answer = await once(request, path: Self.routePath(request.path)) {
            await restWriteAfterGate(request, empty: empty, args: args, write: write, op: op)
        }
        // SIGNED BACK (#3409 review): a phone acts on the cancel and the Delivered, so their
        // answers, refusals and replays included, are signed to the phone that signed the request,
        // as the desktop signs them. Only after the gate verified that signature; never a token's.
        return signed && !request.tokenScoped && LanDevices.isSigned(request.headers) ? signedForPhone(answer, request) : answer
    }

    private func restWriteAfterGate(_ request: Request, empty: JSONValue, args: (JSONValue) -> [JSONValue],
                                    write: @escaping (_ op: String, _ args: [JSONValue]) async throws -> KhaytEngine.LanRestOutcome,
                                    op: String) async -> Response {
        let body: JSONValue
        if request.body.allSatisfy({ $0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 }) {
            body = empty
        } else if let parsed = Self.body(request.body) {
            body = parsed
        } else {
            return .json(400, #"{"error":"Invalid JSON"}"#)
        }
        let built = args(body)
        return await commit(op, built, write: write)
    }

    /// Decide on the held book; only a change goes to the write.
    private func commit(_ op: String, _ args: [JSONValue],
                        write: (_ op: String, _ args: [JSONValue]) async throws -> KhaytEngine.LanRestOutcome) async -> Response {
        guard let probe = try? await host.engine.lanRest(op, store: restBookNow, args: args) else {
            return .json(500, Self.errorBody("The book could not be read"))
        }
        guard probe.changed != nil else { return Self.restResponse(probe) }
        do {
            return Self.restResponse(try await write(op, args))
        } catch {
            // OUR failure, not the caller's: the book could not be written.
            return .json(500, Self.errorBody("The book could not be written"))
        }
    }

    // ── PRINTED OUTSIDE KHAYT, FROM A PHONE (page 29, frame 6) ───────────
    //
    // The phone cannot reach a printer, so this Mac reads the printer's own
    // history for it: `GET /api/machines/:id/history` and `POST
    // /api/orders/:id/printed-outside`, as `lib/lan-server.js` serves them.
    // The rules are `lib/lan-rest.js` historyTarget / historyBody /
    // printedOutside; the two GETs are this Mac's (`Shop.outsideReads`), and
    // the phone never hands over a path or a URL: it names a machine, a print
    // and a job, and the time-lapse is matched HERE from a fresh read.

    nonisolated static func historyPath(_ path: String) -> String? {
        guard let (id, rest) = restSegment(path, under: "/api/machines/"), rest == "history", !id.isEmpty else { return nil }
        return id
    }

    /// `/api/machines/{id}/camera/awake` → the machine's id.
    nonisolated static func cameraAwakePath(_ path: String) -> String? {
        guard let (id, rest) = restSegment(path, under: "/api/machines/"), rest == "camera/awake", !id.isEmpty else { return nil }
        return id
    }

    /// A printer webhook token at least this long passes a lockout when right.
    nonisolated static let webhookTokenPassesLockout = 16

    nonisolated static func printedOutsidePath(_ path: String) -> String? {
        guard let (id, rest) = restSegment(path, under: "/api/orders/"), rest == "printed-outside", !id.isEmpty else { return nil }
        return id
    }

    /// The printer could not be read. The sentence is fixed: the printer's
    /// own error text (addresses, paths, firmware strings) is never sent to
    /// the phone (LAN audit, Dec 6, item 6).
    static func unreadable(_ error: Error) -> Response {
        _ = error
        return .json(502, jsonText(["error": .string("Could not read the printer's history."),
                                    "code": .string("printer-unreadable")]))
    }

    /// The printer's recent prints, by size only, for a signed phone.
    func printedOutsideHistory(_ machineId: String) async -> Response {
        guard let read = host.printedOutsideReads else { return .json(404, Self.errorBody("Not found")) }
        guard let target = try? await host.engine.lanRest("historyTarget", store: restBookNow,
                                                          args: [.string(machineId)]) else {
            return .json(500, Self.errorBody("The book could not be read"))
        }
        // `{ machine }` is "go ahead"; anything else is the refusal itself.
        guard target.status == 200, case .object(let o) = target.body, o["machine"] != nil else {
            return Self.restResponse(target)
        }
        do {
            let prints = try await read(machineId)
            return Self.restResponse(try await host.engine.lanHistoryBody(prints: prints))
        } catch {
            return Self.unreadable(error)
        }
    }

    /// Keep a print from the printer's history with a job, for a signed phone.
    /// Every refusal is decided BEFORE the printer is asked anything: the rule
    /// with no prints can only fail on the print itself ("not in history")
    /// when everything else is fine.
    func printedOutsideKeep(_ request: Request, orderId: String) async -> Response {
        guard let write = host.restWrite, let read = host.printedOutsideReads else {
            return .json(404, Self.errorBody("Not found"))
        }
        guard let body = Self.body(request.body) else { return .json(400, #"{"error":"Invalid JSON"}"#) }
        func ctx(_ prints: JSONValue) -> JSONValue {
            guard case .object(var c) = restContext() else { return .object(["prints": prints]) }
            c["prints"] = prints
            return .object(c)
        }
        guard let pre = try? await host.engine.lanRest("printedOutside", store: restBookNow,
                                                       args: [.string(orderId), body, ctx(.array([]))]) else {
            return .json(500, Self.errorBody("The book could not be read"))
        }
        let notInHistory: Bool = {
            guard pre.status == 409, case .object(let b) = pre.body else { return false }
            return b["code"] == .string("not-in-history")
        }()
        guard notInHistory, case .object(let o) = body, case .string(let machineId)? = o["machineId"] else {
            return Self.restResponse(pre)
        }
        let prints: JSONValue
        do { prints = try await read(machineId) } catch { return Self.unreadable(error) }
        return await commit("printedOutside", [.string(orderId), body, ctx(prints)], write: write)
    }

    nonisolated static func restResponse(_ out: KhaytEngine.LanRestOutcome) -> Response {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = (try? encoder.encode(out.body)) ?? Data("null".utf8)
        return Response(status: out.status, headers: ["Content-Type": "application/json"], body: data)
    }

    /// `POST /api/webhook/printer/:machineId` — a printer (or its plugin)
    /// saying a print started, finished or was cancelled. Its own token, sent
    /// as `x-khayt-webhook-token` and never in the address; its own lockout
    /// channel, so a misconfigured printer cannot lock the owner out.
    private func printerHook(_ request: Request, machineId: String) async -> Response {
        guard let write = host.restWrite else {
            return .json(404, (try? await host.engine.lanNotFoundBody(endpoints: Self.endpoints)) ?? #"{"error":"Not found"}"#)
        }
        let now = host.now()
        let key = Self.guessKey(request.remote) + ":wh:printer"
        let record = webhookFailures[key]
        let lockedOut = (try? await host.engine.lanIsLockedOut(record, now: now)) == true
        let provided = request.headers["x-khayt-webhook-token"] ?? ""
        let token = host.printerWebhookToken
        // The token FIRST (review item 2), but only a token long enough not to
        // be worth guessing passes a lockout: the owner types this one, and a
        // short one stays behind the lockout as before.
        let right = !token.isEmpty && Self.constantTimeEqual(provided, token)
        if lockedOut && !(right && token.count >= Self.webhookTokenPassesLockout) {
            return .json(429, #"{"error":"Too many attempts — try again in 1 minute"}"#)
        }
        guard right else {
            if let bumped = try? await host.engine.lanBumpFailure(record, now: now) { webhookFailures[key] = bumped }
            sweepWebhookFailures(now: now)
            return .json(401, #"{"error":"Unauthorized — set webhook token in Khayt LAN settings"}"#)
        }
        let body: JSONValue
        if request.body.isEmpty { body = .object([:]) } else if let parsed = Self.body(request.body) { body = parsed } else {
            return .json(400, #"{"error":"Invalid JSON"}"#)
        }
        return await commit("printerEvent", [.string(machineId), body, restContext()], write: write)
    }
}

extension Shop {
    /// The collections the REST rules read and write: the phone's book plus
    /// the clients, the shelf, the waste log and the declined requests.
    nonisolated static let lanRestKeys = ["printLog", "waitingList", "waitingListHistory", "settings",
                                          "machines", "clients", "inventory", "wasteLog",
                                          // The manager phone's routes (Dec 3): printer care and suppliers.
                                          "machMaintTasks", "machMaintLog", "suppliers"]

    nonisolated static func lanRestBook(from root: [String: JSONValue]) -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for key in lanRestKeys { out[key] = root[key] ?? (key == "settings" ? .object([:]) : .array([])) }
        return out
    }

    /// The mutation `lanRestWrite` runs inside the write — separate so a test
    /// runs exactly it on a real book. Only the collections the rule handed
    /// back are put into the book; everything else (the library, the logs) is
    /// the book's own, never round-tripped through JavaScript.
    nonisolated static func applyLanRest(into root: inout [String: JSONValue], engine: KhaytEngine,
                                         op: String, args: [JSONValue]) async throws -> KhaytEngine.LanRestOutcome {
        let out = try await engine.lanRest(op, store: .object(lanRestBook(from: root)), args: args)
        if let next = out.changed {
            for key in lanRestKeys { if let v = next[key] { root[key] = v } }
        }
        return out
    }

    /// A LAN REST write — a script, or a phone on the desktop's API — into
    /// the book, decided INSIDE the write on the book as it is then. The
    /// write chain tombstones what the rule removed (a declined request
    /// leaving `waitingList`, a deleted spool) and stamps what it changed, so
    /// both sync. Throws when the book cannot be written; answers the rule's
    /// refusal, without writing, when the book moved underneath.
    func lanRestWrite(_ op: String, args: [JSONValue]) async throws -> KhaytEngine.LanRestOutcome {
        guard let build = source.build, let engine else { throw CocoaError(.fileWriteNoPermission) }
        var outcome: KhaytEngine.LanRestOutcome?
        var moved: LanRestMove?
        var approved: JSONValue?
        var owed: LanOwed?
        do {
            // lock: system — a LAN REST write; the LAN server gated it with the owner LAN PIN or a scoped API token.
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let done = try await Self.applyLanRestWrite(into: &root, engine: engine, words: self.words,
                                                            op: op, args: args)
                outcome = done.outcome
                moved = done.move
                approved = done.approved
                owed = done.owed
                // Refused on the book as it is now: nothing to write.
                if done.outcome.changed == nil { throw LanRestUnchanged() }
            }
        } catch is LanRestUnchanged {
            if let outcome { return outcome }
        }
        await load(source)
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        // Only once the write has committed, as after a move on the board:
        // the messages and webhooks the move owes, and after an approval what
        // the customer's own approval sends — AFTER the phone has its answer
        // (`sendLanOutward`).
        if let moved {
            let o = moved.outcome
            sendLanOutward { shop in
                await shop.deliverMove(telegram: o.telegram, email: o.email, portal: o.portal, webhooks: o.webhooks,
                                       before: moved.before, jobId: moved.jobId)
            }
        }
        if approved != nil { sendLanOutward { shop in await shop.afterLanApproval(approved) } }
        // A payment or a parcel from a phone: the owner path's sends (#2941 D1).
        if let owed { sendLanOutward { shop in await shop.deliverLanOwed(owed) } }
        return outcome
    }

    /// What a LAN write owes the outside world — WhatsApp, Telegram, email,
    /// the portal, webhooks — sent after the reply rather than before it.
    ///
    /// The reply waited for all of them in turn, and each may take up to 10 s
    /// to give up (`Telegram`, `EmailClient`, `WebhookClient`), while the
    /// phone gives up after 15 (`KhaytAPIClient`). A status move from the
    /// phone with a slow mail server or a dead webhook was written, and the
    /// phone was told it had failed. The write has committed and the book is
    /// reloaded before the reply; only the messages wait. In order, one LAN
    /// write's after another's, as they were sent before.
    func sendLanOutward(_ work: @escaping @MainActor (Shop) async -> Void) {
        let before = lanOutward
        lanOutward = Task { [weak self] in
            await before?.value
            guard let self else { return }
            await work(self)
        }
    }

    /// Wait for every LAN write's messages so far (tests).
    func settleLanOutward() async {
        while let task = lanOutward {
            await task.value
            if lanOutward == task { lanOutward = nil }
        }
    }

    /// A status move made over the LAN by `applyLanRestWrite`: what it owes
    /// outward, and the job as the write found it (for the WhatsApp milestone).
    struct LanRestMove {
        let jobId: String
        let before: JSONValue?
        let outcome: MoveOutcome
    }

    /// What `applyLanRestWrite` did: the answer, and what the host owes once
    /// the write commits (a move's deliveries, or an approval's webhook).
    struct LanRestApplied {
        let outcome: KhaytEngine.LanRestOutcome
        var move: LanRestMove? = nil
        var approved: JSONValue? = nil
        var owed: LanOwed? = nil
    }

    /// What a payment or a parcel recorded from a phone owes outward (#2941's
    /// read, D1) — the owner path's own sends (`recordPayment`, `ship`,
    /// `markShipped`): built INSIDE the write from the job as recorded, sent
    /// after it commits. Built only when the write changed the book, so a
    /// refused or repeated request owes nothing, and a retried one (the same
    /// Idempotency-Key) is replayed without reaching here: once per payment
    /// (`paymentId`) or parcel.
    struct LanOwed {
        let jobId: String
        var paymentId: String? = nil
        var webhooks: [KhaytEngine.WebhookDelivery] = []
        var mail: OrderEmail? = nil
        /// The job before the write, for the WhatsApp milestone a parcel owes.
        var before: JSONValue? = nil
        var whatsApp = false
        var accounting = false
        var portal = false
    }

    /// The owed sends, in the owner path's order. Run by `sendLanOutward`.
    func deliverLanOwed(_ owed: LanOwed) async {
        if let mail = owed.mail { _ = await post(mail) }
        if owed.whatsApp { _ = await sendOwedWhatsApp(before: owed.before, jobId: owed.jobId) }
        if !owed.webhooks.isEmpty { await fire(owed.webhooks) }
        if owed.accounting { await pushAccountingIfOwed(owed.jobId) }
        if owed.portal { await republishPortalIfPublished(owed.jobId) }
    }

    /// `POST /api/orders/:id/payment`, `/ship` and `/shipped` inside the write.
    ///
    /// The rule is `lib/lan-rest.js`'s (the limits, the audit, the live
    /// balance). Around it, what the owner path does: a payment that owes a
    /// channel this Mac cannot carry is refused (`channelsThisAppCannotSend`),
    /// and what it owes — the payment's webhooks and receipt email, a parcel's
    /// `order_shipped` on the edge into shipped, its WhatsApp milestone, the
    /// accounting push and the customer's page — is built here and sent after.
    static func applyLanOwedWrite(into root: inout [String: JSONValue], engine: KhaytEngine, words: Words,
                                  op: String, args: [JSONValue]) async throws -> LanRestApplied {
        guard case .string(let id)? = args.first,
              let before = rows(root, "printLog").first(where: { recordId($0) == id }) else {
            return LanRestApplied(outcome: try await applyLanRest(into: &root, engine: engine, op: op, args: args))
        }
        let settings = Self.settings(root)
        let clients = rows(root, "clients")
        if op == "orderPayment" {
            let reaches = (try? await engine.paymentOutbound(order: before, settings: settings, clients: clients)) ?? []
            let cannot = await channelsThisAppCannotSend(reaches, settings: settings, engine: engine)
            if !cannot.isEmpty {
                let body: JSONValue = .object(["error": .string(words.outboundRefusal(cannot)),
                                               "code": .string("cannot_send")])
                return LanRestApplied(outcome: KhaytEngine.LanRestOutcome(status: 409, body: body, store: nil))
            }
        }
        let out = try await applyLanRest(into: &root, engine: engine, op: op, args: args)
        guard out.changed != nil, var after = rows(root, "printLog").first(where: { recordId($0) == id }) else {
            return LanRestApplied(outcome: out)
        }
        var reply = out
        if op == "orderPayment", let filed = try await filedOverWifi(before: before, after: after, args: args,
                                                                     settings: settings, root: &root, engine: engine) {
            after = filed
            reply = Self.said(out, of: filed)
        }
        var owed = LanOwed(jobId: id)
        switch op {
        case "orderPayment":
            if case .object(let b) = out.body, case .string(let pid)? = b["paymentId"] { owed.paymentId = pid }
            // The shared rule's own answer for THIS payment, on the job as it
            // was, at the total now recorded: what the owner path builds its
            // webhooks and receipt from (`Shop.recordPayment`).
            let (done, hooks) = try await paymentOwed(before: before, after: after, args: args, day: localDay(),
                                                       root: root, engine: engine)
            owed.webhooks = hooks
            owed.mail = await paymentEmail(after: done, settings: settings, clients: clients, engine: engine,
                                           statusLabel: words.callIt("mac.payment_received_label"))
            owed.accounting = true
            owed.portal = true
        case "orderShip", "orderShipped":
            owed.webhooks = await shippedDeliveries(before: before, after: after, root: root, engine: engine)
            owed.before = before
            owed.whatsApp = true
            owed.portal = op == "orderShip"
        case "orderDelivered":
            // As Shop.markDelivered (#3409 review): the same activity line, and the WhatsApp
            // milestone a status move would send but a stamp never reaches on its own.
            appendActivity(&root, text: "\(id) → delivered", ref: id, root: root, actor: nil)
            owed.before = before
            owed.whatsApp = true
        default:
            break
        }
        return LanRestApplied(outcome: reply, owed: owed)
    }

    /// A STORE ORDER THIS PAYMENT MADE A JOB (lib/lan-rest.js numbers it itself, as the desktop may). Here only
    /// the one door gives a number, and a phone's payment is nobody at this Mac: in a shop that syncs it waits
    /// its turn. So the job is written again from the payment alone, with the counter as it was, and asks there.
    /// Nil for any other payment.
    ///
    /// When the payment made here doesn't file it as well, what the phone's request wrote stands, but NOT its
    /// number: that one the door never gave. It is taken out again with the counter, and the job asks the door.
    ///
    /// Of what `lib/lan-rest.js` writes on the job, only `paymentAudit` isn't written by the payment here:
    /// a field it writes from now on has to be carried over too (`StorePaidJobTests` compares the two).
    static func filedOverWifi(before: JSONValue, after: JSONValue, args: [JSONValue], settings: [String: JSONValue],
                              root: inout [String: JSONValue], engine: KhaytEngine) async throws -> JSONValue? {
        guard let was = asObject(before), let given = asObject(after),
              plainString(was["status"]) == "quote", plainString(given["status"]) == "pending" else { return nil }
        let now = Date()
        var log = rows(root, "printLog")
        guard let at = log.firstIndex(where: { recordId($0) == recordId(before) }) else { return nil }
        var total = 0.0, method = ""
        if case .number(let n)? = given["paidAmount"] { total = n }
        if args.count > 1, case .object(let b) = args[1], case .string(let m)? = b["method"] { method = m }
        log[at] = before
        let done = try await engine.recordPayment(
            order: before, amount: total, method: method, paidAt: keptDay(given) ?? localDay(), today: localDay(),
            settings: settings, orders: log, clients: rows(root, "clients"), now: now, computer: linkedComputerId())
        var job = given
        if done.filed == true, case .object(let filed) = done.order {
            job = filed
            job["paymentAudit"] = given["paymentAudit"]
        } else if !InvoiceNumberOwed.hasNumber(was) {
            for k in InvoiceNumberOwed.numberingWrites where k != "rev" && k != "updatedAt" { job[k] = was[k] }
            NumberWait.mark(&job, at: StoreWriter.iso(now), computer: linkedComputerId())
        }
        // The counter alone goes back: anything else the request changed in Settings stays.
        var counted = Self.settings(root)
        for k in ["invNumNext", "invNumYear"] { counted[k] = settings[k] }
        if counted != Self.settings(root) { root["settings"] = .object(counted) }
        log[at] = .object(job)
        root["printLog"] = .array(log)
        let numbered = await numberFiled(.movedOverWifi, .object(job), in: root, engine: engine, now: now)
        log[at] = numbered.order
        root["printLog"] = .array(log)
        if let moved = numbered.settings { root["settings"] = moved }
        return numbered.order
    }

    /// The reply, with the number the job was really given, or none yet.
    nonisolated static func said(_ out: KhaytEngine.LanRestOutcome, of job: JSONValue) -> KhaytEngine.LanRestOutcome {
        guard case .object(var body) = out.body, case .object(var order)? = body["order"], let o = asObject(job) else { return out }
        order["invoiceNumber"] = plainString(o["invoiceNumber"]).map(JSONValue.string) ?? .null
        body["order"] = .object(order)
        return KhaytEngine.LanRestOutcome(status: out.status, body: .object(body), store: out.store)
    }

    /// The shared rule's own answer for a payment just added, on the job as it
    /// was, at the total now recorded, dated `day`: what the owner path builds
    /// its webhooks and receipt from (`Shop.recordPayment`). The phone's
    /// payment route and an import's payment (`Shop+ImportSteps`) both ask it.
    nonisolated static func paymentOwed(before: JSONValue, after: JSONValue, args: [JSONValue], day: String,
                                        root: [String: JSONValue], engine: KhaytEngine) async throws
        -> (PaymentRecorded, [KhaytEngine.WebhookDelivery]) {
        let settings = Self.settings(root)
        var total = 0.0
        if case .object(let o) = after, case .number(let n)? = o["paidAmount"] { total = n }
        var method = ""
        if args.count > 1, case .object(let b) = args[1], case .string(let m)? = b["method"] { method = m }
        var done = try await engine.recordPayment(order: before, amount: total, method: method,
                                                  paidAt: day, today: day, settings: settings,
                                                  orders: rows(root, "printLog"), clients: rows(root, "clients"))
        // A store order it made a job: the receipt names the number the job was given.
        if done.filed == true { done.order = after }
        guard let asked = done.webhookEffects, !asked.isEmpty else { return (done, []) }
        let clientName = await emailClientName(for: asObject(after) ?? [:], in: rows(root, "clients"))
        let currency = PortalPaymentQuestion.jobCurrency(after, settings: settings, clients: rows(root, "clients"))
        let hooks = (try? await engine.webhookDeliveries(
            order: after, effects: asked, settings: DevConnectors.withDev(settings),
            shopName: plainString(settings["bizEn"]) ?? plainString(settings["bizAr"]) ?? "Khayt",
            clientName: clientName, currency: currency,
            at: ISO8601DateFormatter().string(from: Date()),
            nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
        return (done, hooks)
    }

    /// A LAN REST write, as `lanRestWrite` runs it inside the write.
    ///
    /// ── A STATUS MOVE IS THE BOARD'S MOVE ─────────────────────────────────
    ///
    /// `PATCH /api/orders/:id` with a new `status` is a move, and on this Mac a
    /// move is `applyMove`: the shared rules' gate and `apply`, the filament
    /// and packaging taken off the shelf (and given back when a finished job is
    /// reopened), the invoice number a quote earns when it is accepted, the
    /// activity log, and what it owes the customer and the webhooks. The rule
    /// in `lib/lan-rest.js` makes the same move without any of that: its
    /// effects travel in `emit`, which only the desktop window runs.
    ///
    /// So the request is first decided by `orderPatch` on the book as it is
    /// now (a bad status or machine is its 400, a missing job its 404, a
    /// refusal its 409), and that answer is discarded when it is a yes. The
    /// move is made by `applyMove` alone, then `orderPatch` runs again on the
    /// moved book. The job already has the status at that point, so it changes
    /// only the machine and builds the reply. The status is applied once: the
    /// JavaScript rule never applies it to the book this writes.
    ///
    /// A move `applyMove` refuses (the rules, or a channel this Mac cannot
    /// send) is the 409 the desktop sends, `{ error: 'Move refused', code,
    /// params }`, and nothing is written.
    ///
    /// The invoice number a quote earns is given ONCE. `orderPatch` numbers a
    /// quote leaving `quote` too (#2264), but its first pass only decides and
    /// is discarded whole (its `store`, and the counter in it, never reach
    /// `root`), and its second pass sees a job that is no longer a quote.
    ///
    /// ── AN APPROVAL IS THE CUSTOMER'S APPROVAL ────────────────────────────
    ///
    /// `POST /api/orders/:id/approve` is decided by `orderApprove` (404, 410,
    /// 409) and then made by `applyQuoteApproval`, the write the customer's
    /// own approval page makes: Pending with its trail, the invoice number,
    /// Print next cleared. `lanRestWrite` then sends what that page sends.
    static func applyLanRestWrite(into root: inout [String: JSONValue], engine: KhaytEngine, words: Words,
                                  op: String, args: [JSONValue]) async throws -> LanRestApplied {
        if op == "orderApprove" { return try await applyLanRestApproval(into: &root, engine: engine, args: args) }
        if op == "orderPayment" || op == "orderShip" || op == "orderShipped" || op == "orderDelivered" {
            return try await applyLanOwedWrite(into: &root, engine: engine, words: words, op: op, args: args)
        }
        if op == "printedOutside" {
            return try await applyLanPrintedOutside(into: &root, engine: engine, words: words, args: args)
        }
        guard op == "orderPatch", let (id, stage) = lanStatusMove(in: root, args: args) else {
            return LanRestApplied(outcome: try await applyLanRest(into: &root, engine: engine, op: op, args: args))
        }
        // Decides only: its book, settings counter and all, is never written.
        let check = try await engine.lanRest(op, store: .object(lanRestBook(from: root)), args: args)
        guard check.changed != nil else { return LanRestApplied(outcome: check) }
        let before = rows(root, "printLog").first { recordId($0) == id }
        var moved = root
        let move: MoveOutcome
        do {
            move = try await applyMove(to: &moved, id: id, stage: stage, engine: engine, words: words,
                                           // Over the LAN: nobody at this Mac did this.
                                           actor: nil, numberFor: .movedOverWifi)
        } catch let refused as MoveRefused {
            let body: JSONValue = .object(["error": .string("Move refused"),
                                           "code": .string(refused.code ?? "refused"),
                                           "params": .object(refused.params)])
            return LanRestApplied(outcome: KhaytEngine.LanRestOutcome(status: 409, body: body, store: nil))
        }
        // A quote accepted into a job takes its models off Print next, as a
        // move on the board does.
        clearPrintNext(&moved, acceptedFrom: before,
                       now: rows(moved, "printLog").first { recordId($0) == id })
        root = moved
        var out = try await applyLanRest(into: &root, engine: engine, op: op, args: args)
        // The MOVE changed the book even when the second pass has nothing to add: a cancel finds
        // the job already cancelled and answers "nothing written" (J11 B2's repeat-is-safe rule),
        // which read as unchanged and threw the cancel away (#3409 review, found by its Mac test).
        if out.changed == nil, (200..<300).contains(out.status) {
            out = KhaytEngine.LanRestOutcome(status: out.status, body: out.body, store: .object(lanRestBook(from: root)))
        }
        return LanRestApplied(outcome: out, move: LanRestMove(jobId: id, before: before, outcome: move))
    }

    /// `POST /api/orders/:id/printed-outside` inside the write (page 29,
    /// frame 6). The rule decides on the book as it is now; with `finish`, the
    /// move to Completed is THIS Mac's move (`applyMove`: the filament off the
    /// shelf, the log, and what the move owes once the write commits), as
    /// `orderPatch`'s status is above. Then the rule runs again on the moved
    /// book, where the job is finished, so it sets only the printer and the
    /// time-lapse.
    static func applyLanPrintedOutside(into root: inout [String: JSONValue], engine: KhaytEngine, words: Words,
                                       args: [JSONValue]) async throws -> LanRestApplied {
        let op = "printedOutside"
        let check = try await engine.lanRest(op, store: .object(lanRestBook(from: root)), args: args)
        guard check.changed != nil, args.count >= 2, case .string(let id) = args[0],
              case .object(let body) = args[1], body["finish"] == .bool(true),
              let before = rows(root, "printLog").first(where: { recordId($0) == id }),
              case .object(let job) = before, case .string(let status)? = job["status"],
              !Shop.finishedStatuses.contains(status) else {
            return LanRestApplied(outcome: try await applyLanRest(into: &root, engine: engine, op: op, args: args))
        }
        var moved = root
        let move: MoveOutcome
        do {
            move = try await applyMove(to: &moved, id: id, stage: .completed, engine: engine, words: words, actor: nil,
                                       numberFor: .movedOverWifi)
        } catch let refused as MoveRefused {
            let body: JSONValue = .object(["error": .string("Move refused"),
                                           "code": .string(refused.code ?? "refused"),
                                           "params": .object(refused.params)])
            return LanRestApplied(outcome: KhaytEngine.LanRestOutcome(status: 409, body: body, store: nil))
        }
        root = moved
        let out = try await applyLanRest(into: &root, engine: engine, op: op, args: args)
        return LanRestApplied(outcome: out, move: LanRestMove(jobId: id, before: before, outcome: move))
    }

    /// `POST /api/orders/:id/approve` on this Mac — see `applyLanRestWrite`.
    nonisolated static func applyLanRestApproval(into root: inout [String: JSONValue], engine: KhaytEngine,
                                                 args: [JSONValue]) async throws -> LanRestApplied {
        let check = try await engine.lanRest("orderApprove", store: .object(lanRestBook(from: root)), args: args)
        guard check.changed != nil, case .string(let id)? = args.first else { return LanRestApplied(outcome: check) }
        var nowIso = StoreWriter.iso(Date())
        if args.count > 1, case .object(let ctx) = args[1], case .string(let s)? = ctx["nowIso"] { nowIso = s }
        var approving = root
        guard case .object(let job)? = try await applyQuoteApproval(into: &approving, engine: engine,
                                                                     jobId: id, nowIso: nowIso) else {
            // The rule said yes a moment ago on this same book; say what it says now.
            return LanRestApplied(outcome: KhaytEngine.LanRestOutcome(
                status: 409, body: .object(["error": .string("Quote cannot be approved in its current state")]), store: nil))
        }
        root = approving
        // The body `orderApprove` answers.
        let body: JSONValue = .object(["ok": .bool(true), "order": .object([
            "id": job["id"] ?? .string(id), "status": job["status"] ?? .null,
            "quoteAcceptedAt": job["quoteAcceptedAt"] ?? .null,
            "invoiceNumber": job["invoiceNumber"] ?? job["invoiceNum"] ?? .null,
        ])])
        return LanRestApplied(outcome: KhaytEngine.LanRestOutcome(status: 200, body: body,
                                                                  store: .object(lanRestBook(from: root))),
                              approved: .object(job))
    }

    /// The job and the stage when `orderPatch`'s arguments ask to move a job
    /// that is in the book to a status it does not already have. Nil for
    /// anything else: no status, the same status, an unknown one, or a job
    /// that is not there. `orderPatch` answers each of those itself.
    nonisolated static func lanStatusMove(in root: [String: JSONValue], args: [JSONValue]) -> (String, Stage)? {
        guard args.count >= 2, case .string(let id) = args[0], case .object(let body) = args[1],
              case .string(let status)? = body["status"], let stage = Stage(rawValue: status),
              let job = rows(root, "printLog").first(where: { recordId($0) == id }),
              case .object(let o) = job, o["status"] != .string(status) else { return nil }
        return (id, stage)
    }
}

/// Thrown out of the write to leave the book untouched.
private struct LanRestUnchanged: Error {}

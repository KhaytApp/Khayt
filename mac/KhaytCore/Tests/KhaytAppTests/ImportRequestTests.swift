import CryptoKit
import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Import once" (item 12) on the Mac: the sidecar's rules, the routes as a
/// phone reaches them, the sheet's ticks, and Apply on a real book.
/// The rules themselves are `ImportOnceVectorTests` / `ImportStepsTests`.
struct ImportRequestRuleTests {

    static func body(_ id: String, digest: String = "d1") -> Data {
        Data(#"{"requestId":"\#(id)","deltas":[{"collection":"printLog","record":{"id":"J1","notes":"new"}}],"tombstones":[],"names":{},"digests":{"printLog:J1":"\#(digest)"}}"#.utf8)
    }

    @Test("a request is kept and answered 202; the same one again is the same answer, kept once")
    func acceptAndReplay() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let a = ImportRequests.accept(.init(), device: "D1", body: Self.body("r1"), now: now)
        #expect(a.status == 202 && a.body.contains(#""status":"waiting""#))
        #expect(a.file.entries.count == 1)
        let b = ImportRequests.accept(a.file, device: "D1", body: Self.body("r1"), now: now)
        #expect(b.status == 202 && b.file == a.file)
        // The same id with other edits is not the same request.
        let c = ImportRequests.accept(a.file, device: "D1", body: Self.body("r1", digest: "d2"), now: now)
        #expect(c.status == 409 && c.body.contains("request_changed") && c.file == a.file)
        // Another device's same id is its own.
        let d = ImportRequests.accept(a.file, device: "D2", body: Self.body("r1"), now: now)
        #expect(d.status == 202 && d.file.entries.count == 2)
    }

    @Test("nonsense is 400, a bad id is 400, and the twenty-first waiting request is 413")
    func refusals() {
        let now = Date()
        #expect(ImportRequests.accept(.init(), device: "D1", body: Data("{}".utf8), now: now).status == 400)
        #expect(ImportRequests.accept(.init(), device: "D1", body: Self.body("../x"), now: now).status == 400)
        var file = ImportRequests.File()
        for i in 0..<ImportRequests.maxPerDevice {
            file = ImportRequests.accept(file, device: "D1", body: Self.body("r\(i)"), now: now).file
        }
        let over = ImportRequests.accept(file, device: "D1", body: Self.body("r-last"), now: now)
        #expect(over.status == 413 && over.body.contains("too_many"))
        #expect(ImportRequests.accept(file, device: "D2", body: Self.body("r-last"), now: now).status == 202)
    }

    @Test("only the device that sent a request reads it; cleared only once decided; then 410")
    func decisionAndCleared() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var file = ImportRequests.accept(.init(), device: "D1", body: Self.body("r1"), now: now).file
        #expect(ImportRequests.decision(file, device: "D2", id: "r1").status == 404)
        #expect(ImportRequests.decision(file, device: "D1", id: "r1").body.contains("waiting"))
        #expect(ImportRequests.cleared(file, device: "D1", id: "r1").status == 409)
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")],
                                   outcome: ["taken": ["printLog:J1"]], stamp: nil, now: 1_800_000_000_000)
        file = ImportRequests.decided(file, requestId: "r1", device: "D1", stub: stub, losses: [], note: "ok\u{202E}")!
        // Decided once: a second decision is refused, never an overwrite (#3052 review 2).
        #expect(ImportRequests.decided(file, requestId: "r1", device: "D1", stub: stub, losses: [], note: nil) == nil)
        let read = ImportRequests.decision(file, device: "D1", id: "r1")
        #expect(read.status == 200 && read.body.contains(#""taken":["printLog:J1"]"#))
        #expect(!read.body.contains("\u{202E}"), "a bidi control reached the phone's note")
        #expect(ImportRequests.cleared(file, device: "D2", id: "r1").status == 404)
        let gone = ImportRequests.cleared(file, device: "D1", id: "r1")
        #expect(gone.status == 204)
        #expect(ImportRequests.decision(gone.file, device: "D1", id: "r1").status == 410)
    }

    @Test("the decision path is the request id, and nothing else is")
    func paths() {
        #expect(LanServer.importDecisionId("/api/store/import-request/r-1_A") == "r-1_A")
        for bad in ["/api/store/import-request", "/api/store/import-request/", "/api/store/import-request/a/b",
                    "/api/store/import-requests/r1", "/api/store/import-request/../x"] {
            #expect(LanServer.importDecisionId(bad) == nil, "\(bad)")
        }
        #expect(LanServer.isImportRequest(method: "POST", target: "/api/store/import-request?x=1"))
        #expect(!LanServer.isImportRequest(method: "GET", target: "/api/store/import-request"))
    }

    @Test("an imported move's customer messages are struck in the write; the portal and deductions stay owed")
    func silenced() {
        let before: [String: JSONValue] = ["settings": .object(["lanOwed": .array([
            .object(["id": .string("OLD:t"), "effects": .array([.object(["type": .string("email")])])]),
        ])])]
        var after = before
        after["settings"] = .object(["lanOwed": .array([
            .object(["id": .string("OLD:t"), "effects": .array([.object(["type": .string("email")])])]),
            .object(["id": .string("J1:printing"), "effects": .array([
                .object(["type": .string("email")]), .object(["type": .string("telegram")]),
                .object(["type": .string("customer_update")]), .object(["type": .string("republish_portal")]),
                .object(["type": .string("deduct_filament")]),
            ])]),
            .object(["id": .string("J2:done"), "effects": .array([.object(["type": .string("customer_update")])])]),
        ])])
        let out = Shop.silencingNewOwed(after, before: Shop.owedIds(before))
        guard case .object(let s)? = out["settings"], case .array(let list)? = s["lanOwed"] else {
            Issue.record("no lanOwed"); return
        }
        #expect(list.count == 2, "an entry left owing nothing stayed")
        #expect(list.first == .object(["id": .string("OLD:t"), "effects": .array([.object(["type": .string("email")])])]),
                "another move's owed message was struck")
        guard case .object(let e) = list[1], case .array(let effects)? = e["effects"] else { Issue.record("shape"); return }
        let kinds = effects.compactMap { v -> String? in if case .object(let o) = v, case .string(let t)? = o["type"] { return t }; return nil }
        #expect(kinds == ["republish_portal", "deduct_filament"])
    }

    @Test("not taken becomes a Sync loss that is never put back from the losses sheet")
    func losses() {
        let l = Shop.importLosses([.object(["key": .string("clients:C1"), "collection": .string("clients"),
                                            "id": .string("C1"), "reason": .string("declined"),
                                            "phone": .object(["name": .string("Nora")]), "title": .string("Nora")])])
        #expect(l.count == 1)
        #expect(l.first?.kind == .notImported && l.first?.collection == "clients" && l.first?.recordId == "C1")
        #expect(l.first?.title == "Nora")
    }
}

/// `test/fixtures/import-request-wire.json`, replayed through the Mac's own
/// rules: the file the iPhone lane tests its side against.
struct ImportRequestWireTests {
    @Test("every step of the wire fixture is what this Mac answers")
    func wire() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/import-request-wire.json")
        guard case .object(let f) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let steps)? = f["steps"] else { Issue.record("no steps"); return }
        #expect(steps.count >= 12)
        var file = ImportRequests.File()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        for case .object(let s) in steps {
            let why = ImportSheetModel.str(s["why"]) ?? ""
            let device = ImportSheetModel.str(s["device"]) ?? ""
            let id = ImportSheetModel.str(s["id"]) ?? ""
            var status = 0, body = ""
            switch ImportSheetModel.str(s["route"]) {
            case "POST":
                let out = ImportRequests.accept(file, device: device, body: try enc.encode(s["body"] ?? .null), now: now)
                file = out.file; status = out.status; body = out.body
            case "GET":
                (status, body) = ImportRequests.decision(file, device: device, id: id)
            case "DELETE":
                let out = ImportRequests.cleared(file, device: device, id: id)
                file = out.file; status = out.status; body = out.body
            default:
                var outcome: [String: [String]] = [:]
                if case .object(let o)? = s["outcome"] {
                    for (k, v) in o { if case .array(let a) = v { outcome[k] = a.compactMap(ImportSheetModel.str) } }
                }
                let stub = ImportOnce.stub(request: ["requestId": .string(id)], outcome: outcome, stamp: nil,
                                           now: now.timeIntervalSince1970 * 1000)
                file = ImportRequests.decided(file, requestId: id, device: device, stub: stub, losses: [],
                                              note: ImportSheetModel.str(s["note"])) ?? file
                continue
            }
            guard case .object(let e)? = s["expect"] else { continue }
            #expect(Double(status) == ImportSheetModel.num(e["status"]), "\(why): \(status) \(body)")
            if let want = e["body"] {
                let got = try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8))
                #expect(got == want, "\(why): \(body)")
            }
            if case .array(let has)? = e["has"] {
                for case .string(let h) in has { #expect(body.contains(h), "\(why): \(body) lacks \(h)") }
            }
        }
    }
}

/// The sheet's ticks: what Apply is handed.
struct ImportSheetModelTests {

    static let plan: JSONValue = .object(["requestId": .string("r1"), "rows": .array([
        .object(["key": .string("printLog:J1"), "collection": .string("printLog"), "id": .string("J1"),
                 "kind": .string("edit"), "title": .string("Bracket"), "macRev": .number(3), "stale": .bool(true),
                 "fields": .array([
                    .object(["path": .string("notes"), "mac": .string("a"), "phone": .string("b"), "money": .bool(false),
                             "takeable": .bool(true)]),
                    .object(["path": .string("price"), "mac": .number(100), "phone": .number(90), "money": .bool(true),
                             "takeable": .bool(true)]),
                    .object(["path": .string("paidAmount"), "mac": .number(0), "phone": .number(40), "money": .bool(true),
                             "takeable": .bool(false), "block": .string("not_importable")]),
                 ]),
                 "status": .object(["mac": .string("pending"), "phone": .string("printing")]),
                 "payment": .object(["phonePaid": .number(40), "macPaid": .number(0), "suggested": .number(40),
                                     "day": .string("2026-12-01"), "entries": .array([])]),
                 "stock": .array([]), "defaultTick": .bool(false)]),
        .object(["key": .string("clients:C9"), "collection": .string("clients"), "id": .string("C9"), "kind": .string("new"),
                 "title": .string("Acme"), "fields": .array([]), "stock": .array([]), "defaultTick": .bool(true)]),
        .object(["key": .string("clients:C2"), "collection": .string("clients"), "id": .string("C2"), "kind": .string("delete"),
                 "title": .string("Old Co"), "fields": .array([]), "stock": .array([]), "untakeable": .string("has_jobs"),
                 "defaultTick": .bool(false)]),
    ])])

    @Test("nothing is ticked but a new plain record; an untakeable row offers nothing")
    func defaults() {
        let m = ImportSheetModel(plan: Self.plan)
        #expect(m.rows.count == 3)
        #expect(m.ticksJSON == ["clients:C9": .object(["create": .bool(true), "planRev": .null])])
        #expect(m.ticks["clients:C2"] == nil)
    }

    @Test("the shortcut ticks plain fields only: no money, no status, no payment, no removal")
    func plainShortcut() {
        var m = ImportSheetModel(plan: Self.plan)
        m.tickPlainFields("printLog:J1")
        #expect(m.ticksJSON["printLog:J1"] == .object(["fields": .array([.string("notes")]), "planRev": .number(3)]))
        m.tickPlainFields("clients:C2")
        #expect(m.ticksJSON["clients:C2"] == nil)
    }

    @Test("a payment goes only with an amount above zero and a real day; until then Apply waits")
    func payment() {
        var m = ImportSheetModel(plan: Self.plan)
        var t = m.ticks["printLog:J1"]!
        #expect(t.day.map(ImportSheetModel.day) == "2026-12-01", "the phone's day is offered to confirm")
        t.pay = true
        m.ticks["printLog:J1"] = t
        #expect(!m.paymentsReady)
        #expect(m.ticksJSON["printLog:J1"] == nil)
        t.amount = 1234.5
        m.ticks["printLog:J1"] = t
        #expect(m.paymentsReady)
        #expect(m.ticksJSON["printLog:J1"] == .object([
            "payment": .object(["amount": .number(1234.5), "day": .string("2026-12-01")]), "planRev": .number(3)]))
        // A day after today is not ready.
        #expect(!m.paymentReady("printLog:J1", today: ImportSheetModel.date("2026-11-30")!))
        t.amount = 0
        m.ticks["printLog:J1"] = t
        #expect(!m.paymentsReady)
    }

    @Test("a payment's day is a real calendar day, and Apply refuses one after today (#3052 review 4)")
    func paymentDay() {
        #expect(ImportSheetModel.realDay("2028-02-29"))
        for bad in ["2026-13-45", "2026-02-30", "2027-02-29", "2026-00-10", "2026-12-1", "26-12-01"] {
            #expect(!ImportSheetModel.realDay(bad), "\(bad)")
            #expect(ImportSheetModel.date(bad) == nil, "\(bad)")
        }
        let ok: [String: JSONValue] = ["printLog:J1": .object(["payment": .object(["amount": .number(1), "day": .string("2026-12-01")])])]
        #expect(Shop.importPaymentDayRefusal(ok, today: "2026-12-05") == nil)
        #expect(Shop.importPaymentDayRefusal(ok, today: "2026-11-30") == "import.payment_day_bad")
        let impossible: [String: JSONValue] = ["printLog:J1": .object(["payment": .object(["amount": .number(1), "day": .string("2026-13-45")])])]
        #expect(Shop.importPaymentDayRefusal(impossible, today: "2027-01-01") == "import.payment_day_bad")
    }
}

/// The routes as a phone reaches them: signed, enrolled, keyed.
@MainActor
@Suite(.serialized)
struct ImportRequestRouteTests {

    @Test("a signed phone hands a request over (202), replays it, reads it back; the PIN alone is refused")
    func routes() async throws {
        let identity = Curve25519.Signing.PrivateKey()
        let bench = try await LanServerTests.Bench(identity: identity)
        defer { bench.stop() }
        let body = ImportRequestRuleTests.body("req-1")
        let pinOnly = try await bench.send("POST", LanServer.importRequestPath, body: body,
                                           headers: ["x-khayt-pin": LanDeviceKeysTests.pin, "content-type": "application/json"])
        #expect(pinOnly.status == 403 && pinOnly.text.contains("device-key-required"))
        #expect(bench.imports.posts == 0)

        let phone = Curve25519.KeyAgreement.PrivateKey()
        bench.pairing.open()
        let reply = try await bench.post("/api/devices",
                                         json: #"{"publicKey":"\#(phone.publicKey.rawRepresentation.base64EncodedString())","name":"Sara"}"#,
                                         headers: ["x-khayt-pin": LanDeviceKeysTests.pin])
        #expect(reply.status == 200)
        let enrolled = try #require(try JSONSerialization.jsonObject(with: reply.body) as? [String: String])
        let id = try #require(enrolled["deviceId"]), serverPublic = try #require(enrolled["publicKey"])
        let key = try #require(LanDevices.derive(
            phone, try Curve25519.KeyAgreement.PublicKey(rawRepresentation: LanDeviceKeysTests.d(serverPublic)), deviceId: id))
        let now = Int(LanServerTests.Bench.start.timeIntervalSince1970)
        var n = 0
        func signed(_ method: String, _ target: String, _ payload: Data, extra: [String: String] = [:]) -> [String: String] {
            n += 1
            let nonce = String(format: "%032x", n)
            let c = LanDevices.canonical(method: method, target: target, time: String(now), nonce: nonce, body: payload)
            return LanDeviceKeysTests.signed(id, mac: LanDevices.mac(key: key, canonical: c).base64EncodedString(),
                                             nonce: nonce, time: now).merging(extra) { $1 }
        }
        let json = ["content-type": "application/json", "idempotency-key": "req-1"]
        let first = try await bench.send("POST", LanServer.importRequestPath, body: body,
                                         headers: signed("POST", LanServer.importRequestPath, body, extra: json))
        #expect(first.status == 202 && first.text.contains("waiting"), "\(first.status) \(first.text)")
        let again = try await bench.send("POST", LanServer.importRequestPath, body: body,
                                         headers: signed("POST", LanServer.importRequestPath, body, extra: json))
        #expect(again.status == 202)
        #expect(bench.imports.file.entries.count == 1)
        #expect(bench.imports.file.entries.first?.device == id, "kept under another device's id")

        let path = LanServer.importRequestPath + "/req-1"
        let read = try await bench.send("GET", path, headers: signed("GET", path, Data()))
        #expect(read.status == 200 && read.text.contains("waiting"))
        let early = try await bench.send("DELETE", path, headers: signed("DELETE", path, Data()))
        #expect(early.status == 409)
        let unknown = LanServer.importRequestPath + "/nope"
        #expect(try await bench.send("GET", unknown, headers: signed("GET", unknown, Data())).status == 404)
    }
}

/// Apply on a real book: one write, the steps the Mac already uses, the
/// decision from what the write did, the rest kept as Sync losses.
extension LibraryEditPerfTests {

    static let importJob: JSONValue = .object([
        "id": .string("J1"), "status": .string("pending"), "project": .string("Bracket"), "notes": .string("old"),
        "price": .number(100), "paidAmount": .number(0), "rev": .number(3), "createdAt": .string("2026-11-20T10:00:00.000Z"),
    ])

    static func importBook() -> [String: JSONValue] {
        ["printFiles": .array([]), "printLog": .array([importJob]),
         "clients": .array([.object(["id": .string("C1"), "name": .string("Nora"), "rev": .number(1)])]),
         "settings": .object(["currency": .string("SAR")])]
    }

    static func importRequest(_ url: URL, device: String = "D1") throws {
        var phoneJob: [String: JSONValue] = [:]
        if case .object(let o) = importJob { phoneJob = o }
        phoneJob["notes"] = .string("new")
        phoneJob["paidAmount"] = .number(40)
        phoneJob["paidAt"] = .string("2026-12-01")
        phoneJob["paymentAudit"] = .array([.object(["id": .string("pp1"), "added": .number(40), "at": .string("2026-12-01T09:00:00Z")])])
        let request: JSONValue = .object([
            "requestId": .string("req-1"),
            "deltas": .array([
                .object(["collection": .string("printLog"), "record": .object(phoneJob), "baseRev": .number(3)]),
                .object(["collection": .string("clients"), "record": .object(["id": .string("C1"), "name": .string("Noura"), "rev": .number(2)])]),
            ]),
            "tombstones": .array([]), "names": .object([:]), "digests": .object(["printLog:J1": .string("a"), "clients:C1": .string("b")]),
        ])
        let body = try JSONEncoder().encode(request)
        let out = ImportRequests.accept(try ImportRequests.load(beside: url), device: device, body: body, now: Date())
        #expect(out.status == 202)
        try ImportRequests.save(out.file, beside: url)
    }

    @Test("Apply takes the ticked field and the typed payment in one write; the rest is declined and kept")
    @MainActor func importApplyFlow() async throws {
        try await withPerfBook(Self.importBook()) { shop, url in
            try Self.importRequest(url)
            shop.refreshImportRequests()
            #expect(shop.importWaitingCount == 2)
            let ref = ImportRequests.Ref(device: "D1", requestId: "req-1")
            let plan = await shop.importPlan(ref)
            var m = ImportSheetModel(plan: plan)
            #expect(m.rows.count == 2)
            m.tickPlainFields("printLog:J1")
            var t = m.ticks["printLog:J1"]!
            t.pay = true; t.amount = 40
            m.ticks["printLog:J1"] = t
            let done = await shop.applyImport(ref, ticks: m.ticksJSON, notifyApps: false, note: "thanks")
            #expect(shop.importOnceProblem == nil, "\(shop.importOnceProblem ?? "")")
            #expect(done == Shop.ImportApplied(taken: 1, declined: 1, stale: 0, couldNotApply: 0))

            let (_, root) = try StoreWriter.readBook(url)
            guard case .array(let jobs)? = root["printLog"], case .object(let j)? = jobs.first else { Issue.record("no job"); return }
            #expect(j["notes"] == .string("new"))
            #expect(j["paidAmount"] == .number(40), "the payment was not added to the live total")
            #expect(j["status"] == .string("pending"), "a status nobody ticked moved")
            guard case .array(let clients)? = root["clients"], case .object(let c)? = clients.first else { Issue.record("no client"); return }
            #expect(c["name"] == .string("Nora"), "an unticked change was taken")

            let read = ImportRequests.decision(try ImportRequests.load(beside: url), device: "D1", id: "req-1")
            #expect(read.status == 200 && read.body.contains(#""taken":["printLog:J1"]"#) && read.body.contains("clients:C1"))
            #expect(shop.importWaiting.isEmpty)
            // Not taken is kept in the sidecar, shown until dismissed (#3052 review 1).
            #expect(shop.importKeptCount == 1)
            let kept = Shop.importLosses(shop.importKept.flatMap(\.keptLosses))
            #expect(kept.map(\.recordId) == ["C1"])
            shop.dismissImportLosses(ImportRequests.Ref(device: "D1", requestId: "req-1"))
            #expect(shop.importKeptCount == 0)
        }
    }

    @Test("a record that moved after the sheet was drawn is not applied (planRev), and nothing of it is written")
    @MainActor func importApplyMoved() async throws {
        try await withPerfBook(Self.importBook()) { shop, url in
            try Self.importRequest(url)
            shop.refreshImportRequests()
            let ref = ImportRequests.Ref(device: "D1", requestId: "req-1")
            var m = ImportSheetModel(plan: await shop.importPlan(ref))
            m.tickPlainFields("printLog:J1")
            // The job changes on this Mac after the sheet is drawn.
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
                guard case .array(var jobs)? = root["printLog"], case .object(var j)? = jobs.first else { return }
                j["project"] = .string("Bracket v2")
                StoreWriter.stamp(&j)
                jobs[0] = .object(j)
                root["printLog"] = .array(jobs)
            }
            let done = await shop.applyImport(ref, ticks: m.ticksJSON, notifyApps: false, note: nil)
            #expect(done?.couldNotApply == 1 && done?.taken == 0)
            let (_, root) = try StoreWriter.readBook(url)
            guard case .array(let jobs)? = root["printLog"], case .object(let j)? = jobs.first else { Issue.record("no job"); return }
            #expect(j["notes"] == .string("old"))
        }
    }

    @Test("Take None declines every key and leaves the book alone")
    @MainActor func importDecline() async throws {
        try await withPerfBook(Self.importBook()) { shop, url in
            try Self.importRequest(url)
            shop.refreshImportRequests()
            let (before, _) = try StoreWriter.readBook(url)
            await shop.declineImport(ImportRequests.Ref(device: "D1", requestId: "req-1"), note: nil)
            #expect(shop.importOnceProblem == nil)
            let (after, _) = try StoreWriter.readBook(url)
            #expect(before == after, "declining wrote the book")
            let read = ImportRequests.decision(try ImportRequests.load(beside: url), device: "D1", id: "req-1")
            #expect(read.body.contains(#""taken":[]"#))
            #expect(shop.importWaiting.isEmpty)
        }
    }
}


/// #3052 review: decisions are kept before the book, settled after a crash,
/// never decided twice, and an unreadable sidecar is never written over.
struct ImportDecisionSafetyTests {

    static func waiting() -> (ImportRequests.File, ImportRequests.Ref) {
        let f = ImportRequests.accept(.init(), device: "D1", body: ImportRequestRuleTests.body("r1"), now: Date()).file
        return (f, ImportRequests.Ref(device: "D1", requestId: "r1"))
    }

    static let loss: JSONValue = .object(["key": .string("clients:C1"), "collection": .string("clients"), "id": .string("C1"),
                                          "reason": .string("declined"), "phone": .null, "title": .string("Nora")])

    @Test("a pending decision is one run's; another run cannot write over it; settle makes it final or drops it")
    func pending() {
        let (f, ref) = Self.waiting()
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["declined": ["clients:C1"]], stamp: nil, now: 1)
        let p = ImportRequests.pendingDecided(f, ref: ref, run: "A", stub: stub, losses: [Self.loss], note: nil)!
        #expect(p.entries[0].waiting, "a pending decision is not the phone's answer yet")
        #expect(ImportRequests.decision(p, device: "D1", id: "r1").body.contains("waiting"))
        // The same run again (the book's write reran): fine. Another run: refused.
        #expect(ImportRequests.pendingDecided(p, ref: ref, run: "A", stub: stub, losses: [Self.loss], note: nil) != nil)
        #expect(ImportRequests.pendingDecided(p, ref: ref, run: "B", stub: stub, losses: [], note: nil) == nil)
        #expect(ImportRequests.decided(p, requestId: "r1", device: "D1", stub: stub, losses: [], note: nil) == nil,
                "a decline raced a pending Apply")
        let dropped = ImportRequests.settle(p, ref: ref, run: "A", keep: false)!
        #expect(dropped.entries[0].pending == nil && dropped.entries[0].waiting)
        let final = ImportRequests.settle(p, ref: ref, run: "A", keep: true)!
        #expect(!final.entries[0].waiting && final.entries[0].keptLosses.count == 1)
        #expect(ImportRequests.settle(p, ref: ref, run: "B", keep: true) == nil)
    }

    /// A book whose audit log carries (or not) one Apply's mark.
    static func book(_ records: [JSONValue], mark: String?) -> [String: JSONValue] {
        var b: [String: JSONValue] = ["printLog": .array(records)]
        if let mark { b["auditLog"] = .array([.object(["id": .string("AL1"), "ref": .string(mark), "action": .string("import")])]) }
        return b
    }

    @Test("after a crash, a pending decision is final ONLY when the book carries that Apply's own mark")
    func crashSettles() {
        let (f, ref) = Self.waiting()
        let now = Date().timeIntervalSince1970 * 1000
        let job: JSONValue = .object(["id": .string("J1"), "rev": .number(5), "notes": .string("new")])
        let stamp = ImportOnce.bookStamp(root: ["printLog": .array([job])], taken: ["printLog:J1"])
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["taken": ["printLog:J1"]], stamp: stamp, now: now)
        let p = ImportRequests.pendingDecided(f, ref: ref, run: "A", stub: stub, losses: [], note: nil)!
        let mark = ImportRequests.runMark(requestId: "r1", run: "A")
        // The book carries the mark: final.
        let landed = ImportRequests.pruned(p, root: Self.book([job], mark: mark), now: now).file
        #expect(!landed.entries[0].waiting && landed.entries[0].pending == nil)
        // Even holding the very record, no mark means the write is not proven: dropped, still waiting.
        let unproven = ImportRequests.pruned(p, root: Self.book([job], mark: nil), now: now).file
        #expect(unproven.entries[0].waiting && unproven.entries[0].pending == nil)
        // Another run's mark is not this one's.
        let other = ImportRequests.pruned(p, root: Self.book([job], mark: ImportRequests.runMark(requestId: "r1", run: "B")), now: now).file
        #expect(other.entries[0].waiting)
    }

    @Test("a crash before the swap on an Apply that only CREATES records is dropped, never read as taken (#3052 re-review B)")
    func crashBeforeSwapNewOnly() {
        let (f, ref) = Self.waiting()
        let now = Date().timeIntervalSince1970 * 1000
        let created: JSONValue = .object(["id": .string("C9"), "rev": .number(1), "name": .string("Acme")])
        let stamp = ImportOnce.bookStamp(root: ["clients": .array([created])], taken: ["clients:C9"])
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["taken": ["clients:C9"]], stamp: stamp, now: now)
        let p = ImportRequests.pendingDecided(f, ref: ref, run: "A", stub: stub, losses: [], note: nil)!
        // The book as it was before the swap: no C9, no mark. Absence is not landing.
        let out = ImportRequests.pruned(p, root: ["clients": .array([])], now: now).file
        #expect(out.entries[0].waiting && out.entries[0].pending == nil,
                "a create the Mac never made was finalised as taken")
    }

    @Test("a prune racing an Apply in flight leaves its request alone, both ways (#3052 re-review A)")
    func pruneSkipsDeciding() {
        let (f, ref) = Self.waiting()
        let now = Date().timeIntervalSince1970 * 1000
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["taken": ["printLog:J1"]], stamp: nil, now: now)
        let p = ImportRequests.pendingDecided(f, ref: ref, run: "A", stub: stub, losses: [], note: nil)!
        // The OLD book (before the swap), with or without the record: untouched while deciding.
        for old in [Self.book([], mark: nil), Self.book([.object(["id": .string("J1"), "rev": .number(3)])], mark: nil)] {
            let out = ImportRequests.pruned(p, root: old, now: now, deciding: [ref.id]).file
            #expect(out == p, "a prune settled a decision still in flight")
        }
        // Once the Apply is done (not deciding), the committed book's mark settles it.
        let done = ImportRequests.pruned(p, root: Self.book([], mark: ImportRequests.runMark(requestId: "r1", run: "A")), now: now).file
        #expect(!done.entries[0].waiting)
    }

    @Test("a set-aside sidecar is listed until the owner has looked; looking keeps the file")
    func asideListed() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "import-aside-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = dir.appending(path: "khayt-store.json")
        try Data(#"{"entries":[{"x":1},{"x":2}],"#.utf8).write(to: ImportRequests.url(beside: book))
        #expect(throws: ImportRequests.Unreadable.self) { try ImportRequests.load(beside: book) }
        let aside = ImportRequests.setAside(beside: book)
        #expect(aside.count == 1)
        try ImportRequests.markAsideSeen(aside[0])
        #expect(ImportRequests.setAside(beside: book).isEmpty)
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(left.contains { $0.hasPrefix("import-requests.set-aside-") }, "the set-aside file was not kept")
    }

    @Test("a restore that lost what a CLEARED request took lists the keys as lost, and does not reopen it (#3052 review 3)")
    func keysOnlyLost() {
        let (f, ref) = Self.waiting()
        let book: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J1"), "rev": .number(5), "notes": .string("new")])])]
        let stamp = ImportOnce.bookStamp(root: book, taken: ["printLog:J1"])
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["taken": ["printLog:J1"]], stamp: stamp,
                                   now: Date().timeIntervalSince1970 * 1000)
        var decided = ImportRequests.decided(f, requestId: "r1", device: "D1", stub: stub, losses: [], note: nil)!
        decided = ImportRequests.cleared(decided, device: "D1", id: ref.requestId).file
        let restored: [String: JSONValue] = ["printLog": .array([.object(["id": .string("J1"), "rev": .number(3), "notes": .string("old")])])]
        let out = ImportRequests.pruned(decided, root: restored, now: Date().timeIntervalSince1970 * 1000)
        #expect(out.reopened.isEmpty)
        let e = out.file.entries[0]
        #expect(!e.waiting, "a request with nothing left to decide reopened")
        #expect(e.keptLosses.count == 1)
        if case .object(let l)? = e.keptLosses.first { #expect(l["reason"] == .string("lost_in_restore")) }
        // And it does not reopen again on the next prune.
        let again = ImportRequests.pruned(out.file, root: restored, now: Date().timeIntervalSince1970 * 1000)
        #expect(again.reopened.isEmpty && !again.file.entries[0].waiting)
        #expect(again.file.entries[0].keptLosses.count == 1, "the lost keys were listed twice")
    }

    @Test("not-taken changes outlive the stub's year until the owner dismisses them (#3052 review 1)")
    func keptOutlivesTheStub() {
        let (f, ref) = Self.waiting()
        let old = Date().timeIntervalSince1970 * 1000 - 400 * 86_400_000
        let stub = ImportOnce.stub(request: ["requestId": .string("r1")], outcome: ["declined": ["clients:C1"]], stamp: nil, now: old)
        let decided = ImportRequests.decided(f, requestId: "r1", device: "D1", stub: stub, losses: [Self.loss], note: nil)!
        let now = Date().timeIntervalSince1970 * 1000
        #expect(ImportRequests.pruned(decided, root: [:], now: now).file.entries.count == 1)
        let seen = ImportRequests.dismissedLosses(decided, ref: ref)
        #expect(ImportRequests.pruned(seen, root: [:], now: now).file.entries.isEmpty)
    }

    @Test("an unreadable sidecar is moved aside and refused, never read as empty (#3052 review 6)")
    func unreadable() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "import-unreadable-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = dir.appending(path: "khayt-store.json")
        try Data("not json".utf8).write(to: ImportRequests.url(beside: book))
        #expect(throws: ImportRequests.Unreadable.self) { try ImportRequests.load(beside: book) }
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(left.contains { $0.hasPrefix("import-requests.unreadable-") }, "the bad file was not kept")
        #expect(!left.contains(ImportRequests.fileName))
        // No file at all is simply empty.
        #expect(try ImportRequests.load(beside: book) == ImportRequests.File())
    }
}

extension LibraryEditPerfTests {
    @Test("a second Apply of the same request is 'already decided', and the first decision stands (#3052 review 2)")
    @MainActor func importApplyTwice() async throws {
        try await withPerfBook(Self.importBook()) { shop, url in
            try Self.importRequest(url)
            shop.refreshImportRequests()
            let ref = ImportRequests.Ref(device: "D1", requestId: "req-1")
            var m = ImportSheetModel(plan: await shop.importPlan(ref))
            m.tickPlainFields("printLog:J1")
            async let first = shop.applyImport(ref, ticks: m.ticksJSON, notifyApps: false, note: nil)
            async let second = shop.applyImport(ref, ticks: [:], notifyApps: false, note: nil)
            let (a, b) = await (first, second)
            #expect([a, b].compactMap { $0 }.count == 1, "both Applies decided the request")
            let read = ImportRequests.decision(try ImportRequests.load(beside: url), device: "D1", id: "req-1")
            #expect(read.body.contains(#""taken":["printLog:J1"]"#) || read.body.contains(#""taken":[]"#))
            let again = await shop.applyImport(ref, ticks: m.ticksJSON, notifyApps: false, note: nil)
            #expect(again == nil && shop.importOnceProblem == shop.words.callIt("import.already_decided"))
        }
    }
}

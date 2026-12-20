import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `POST /api/orders/{id}/qc-fail` on this Mac, as `lib/lan-server.js` serves
/// it (Dev Hub, Dec 19): a phone paired here was greying out Fail QC, because
/// this Mac neither served the route nor said "qc-fail" in its signed `can`.
/// The rule is `QcFailureBook.plan` (held to the shared vectors in
/// `QcFailPlanVectorTests`); the write is this Mac's own Fail QC.
@MainActor
@Suite(.serialized)
struct LanQcFailTests {

    static let key = ["Idempotency-Key": "qc-fail-test-0001"]

    @Test("the path names one job and nothing else")
    func paths() {
        #expect(LanServer.qcFailPath("/api/orders/J-1/qc-fail") == "J-1")
        #expect(LanServer.qcFailPath("/api/orders/A1B2C3/qc-fail") == "A1B2C3")
        for bad in ["/api/orders//qc-fail", "/api/orders/J-1/qc-fail/x", "/api/orders/J-1",
                    "/api/order/J-1/qc-fail", "/api/orders/J-1/qc-pass", "api/orders/J-1/qc-fail"] {
            #expect(LanServer.qcFailPath(bad) == nil, "\(bad)")
        }
        #expect(LanServer.keyedActionPath("/api/orders/J-1/qc-fail"), "a retry replays, never fails the job twice")
    }

    @Test("the PIN alone is refused, and so is nothing at all")
    func pinIsNotEnough() async throws {
        let bench = try await LanServerTests.Bench()
        defer { bench.stop() }
        var headers = Self.key
        headers["x-khayt-pin"] = LanDeviceKeysTests.pin
        let withPin = try await bench.post("/api/orders/J-1/qc-fail", json: "{}", headers: headers)
        #expect(withPin.status == 403 && withPin.text.contains("device-key-required"))
        #expect(try await bench.post("/api/orders/J-1/qc-fail", json: "{}").status == 401)
        #expect(bench.qcFailCalls.calls.isEmpty)
    }

    @Test("whoever moves jobs may fail one (orders:write); a viewer is refused with the scope it lacks")
    func roles() async throws {
        for (role, want) in [("viewer", 403), ("operator", 200), ("manager", 200), ("owner", 200)] {
            let bench = try await PhoneRolesTests.bench()
            defer { bench.stop() }
            let phone = try PhoneRolesTests.codePaired(bench.devices, role: role, name: role)
            let reply = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-1/qc-fail",
                                                              body: Data("{}".utf8), extra: Self.key)
            #expect(reply.status == want, Comment(rawValue: "\(role): \(reply.status)"))
            #expect(bench.qcFailCalls.calls.count == (want == 200 ? 1 : 0), Comment(rawValue: role))
        }
    }

    @Test("no Idempotency-Key: refused before anything is written")
    func keyRequired() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let reply = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-1/qc-fail",
                                                          body: Data("{}".utf8))
        #expect(reply.status == 400)
        #expect(reply.json["code"] as? String == "idempotency_key_required")
        #expect(bench.qcFailCalls.calls.isEmpty)
    }

    @Test("a retry with the same key replays the first answer; a refusal is not kept, so a retry is judged again")
    func retries() async throws {
        let bench = try await PhoneRolesTests.bench()
        defer { bench.stop() }
        let phone = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let body = Data(#"{"outcome":"scrap"}"#.utf8)
        let first = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-1/qc-fail", body: body, extra: Self.key)
        let again = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-1/qc-fail", body: body, extra: Self.key)
        #expect(first.status == 200 && again.status == 200)
        #expect(bench.qcFailCalls.calls.count == 1, "the job is failed once")

        let refusedKey = ["Idempotency-Key": "qc-fail-test-0002"]
        let asks = Data(#"{"outcome":"requeue"}"#.utf8)
        let no1 = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-2/qc-fail", body: asks, extra: refusedKey)
        let no2 = try await LanConnectorRoutesTests.call(bench, phone, "POST", "/api/orders/J-2/qc-fail", body: asks, extra: refusedKey)
        #expect(no1.status == 409 && no2.status == 409)
        #expect(bench.qcFailCalls.calls.count == 3, "the refusal was asked again, not replayed")
    }

    @Test("the signed `can` says qc-fail to whoever may move jobs, and not to a viewer")
    func canSaysIt() async throws {
        for (role, want) in [("viewer", false), ("operator", true), ("owner", true)] {
            let bench = try await PhoneRolesTests.bench()
            defer { bench.stop() }
            let phone = try PhoneRolesTests.codePaired(bench.devices, role: role, name: role)
            let (status, json) = try await PhoneRolesTests.status(bench, phone, "GET", "/api/devices/self")
            #expect(status == 200, Comment(rawValue: role))
            let can = (json["can"] as? [String]) ?? []
            #expect(can.contains("qc-fail") == want, Comment(rawValue: "\(role): \(can)"))
        }
    }

    @Test("the rule names the scope, in the bundled copy the server asks")
    func rule() async throws {
        let engine = OperatorLockTests.sharedEngine
        let viewer = try await engine.deviceAllows(.object(["role": .string("viewer"), "rolesVersion": .number(1)]),
                                                   path: "/api/orders/J-1/qc-fail", method: "POST")
        #expect(!viewer.ok && viewer.required == "orders:write")
        let op = try await engine.deviceAllows(.object(["role": .string("operator"), "rolesVersion": .number(1)]),
                                               path: "/api/orders/J-1/qc-fail", method: "POST")
        #expect(op.ok)
    }

    @Test("before the book is read: busy, never a 404")
    func busy() async {
        let starting = Shop()
        if starting.engine == nil {
            let (status, body) = await starting.phoneQcFail("J-1", body: Data("{}".utf8))
            #expect(status == 503 && body.contains("busy"))
        }
    }

    @Test("the real server's route is this function")
    func wired() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let server = try String(contentsOf: app.appending(path: "LanServer.swift"), encoding: .utf8)
        #expect(server.contains("await self?.phoneQcFail(id, body: body)"))
    }
}

/// On a real book, as the app runs it (store-backed: in the serialized
/// `LibraryEditPerfTests`, which owns the support folder).
extension LibraryEditPerfTests {

    /// J1 in QC with a 200 g part on S1; J2 printing.
    static func qcBook(qcOn: Bool, hook: Bool = false) -> [String: JSONValue] {
        var settings: [String: JSONValue] = ["autoDeduct": .bool(true), "qc": .object(["enabled": .bool(qcOn)])]
        if hook {
            settings["webhooks"] = .object([
                "enabled": .bool(true),
                "subscriptions": .array([.object([
                    "id": .string("W1"), "url": .string("https://example.test/hook"),
                    "events": .array([.string("qc_failed")]), "enabled": .bool(true),
                ])]),
            ])
        }
        return [
            "printLog": .array([
                .object(["id": .string("J1"), "project": .string("Bracket"), "status": .string("qc"),
                         "material": .string("PLA"), "price": .number(400), "rev": .number(2),
                         "parts": .array([.object(["id": .string("P1"), "filamentId": .string("S1"), "printWeight": .number(200),
                                                   "qty": .number(1), "baseCost": .number(30)])])]),
                .object(["id": .string("J2"), "project": .string("Lamp"), "status": .string("printing"),
                         "material": .string("PLA"), "price": .number(90), "rev": .number(1)]),
            ]),
            "inventory": .array([.object(["id": .string("S1"), "material": .string("PLA"),
                                          "weight": .number(1000), "cost": .number(90), "rev": .number(4)])]),
            "consumables": .array([]), "machines": .array([]), "clients": .array([]),
            "wasteLog": .array([]),
            "operators": .array([.object(["id": .string("OP1"), "name": .string("Sara")]),
                                 .object(["id": .string("OP2"), "name": .string("Left"), "active": .bool(false)])]),
            "settings": .object(settings),
        ]
    }

    static func answer(_ text: String) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
    }

    @Test("phone Fail QC, QC on: kept as a scrapped record, the waste row and the grams in one write; a repeat is 409 scrapped")
    @MainActor func phoneQcFailScraps() async throws {
        try await withPerfBook(Self.qcBook(qcOn: true, hook: true)) { shop, url in
            Self.offline(shop)
            let (status, text) = await shop.phoneQcFail("J1", body: Data(#"{"severity":"minor","failureType":"warping","weight":80,"reason":" Lifted ","inspector":"OP1"}"#.utf8))
            #expect(status == 200, Comment(rawValue: text))
            let body = Self.answer(text)
            #expect(body["ending"] as? String == "scrap")
            let order = body["order"] as? [String: Any] ?? [:]
            #expect(order["status"] as? String == "qc" && order["scrapped"] as? Bool == true)
            #expect(order["qcStatus"] as? String == "fail")
            #expect((body["deducted"] as? Double) == 80)
            #expect((body["waste"] as? [String: Any])?["failureType"] as? String == "warping")

            let book = try MoveJobOnDiskTests.read(url)
            #expect(Shop.rows(book, "wasteLog").count == 1)
            #expect(MoveJobTests.number(MoveJobTests.row(book, "inventory", "S1")?["weight"]) == 920)
            #expect(MoveJobTests.row(book, "printLog", "J1")?["status"] == .string("qc"), "never cancelled")
            await shop.settleLanOutward()
            #expect(try Self.queuedEvents(url) == ["qc_failed"])

            // The same job again: already scrapped, nothing more written.
            let (again, said) = await shop.phoneQcFail("J1", body: Data(#"{"severity":"major"}"#.utf8))
            #expect(again == 409 && Self.answer(said)["code"] as? String == "scrapped")
            #expect(Shop.rows(try MoveJobOnDiskTests.read(url), "wasteLog").count == 1)
        }
    }

    @Test("phone Fail QC, QC off: back to Pending in the same write; a repeat is 409 not_in_qc")
    @MainActor func phoneQcFailRequeues() async throws {
        try await withPerfBook(Self.qcBook(qcOn: false)) { shop, url in
            Self.offline(shop)
            let (status, text) = await shop.phoneQcFail("J1", body: Data(#"{"outcome":"requeue","weight":"50","severity":"major"}"#.utf8))
            #expect(status == 200, Comment(rawValue: text))
            #expect(Self.answer(text)["ending"] as? String == "requeue")
            let book = try MoveJobOnDiskTests.read(url)
            let job = try #require(MoveJobTests.row(book, "printLog", "J1"))
            #expect(job["status"] == .string("pending"))
            #expect(job["qcStatus"] == .string("fail"))
            #expect(Shop.rows(book, "wasteLog").count == 1)
            await shop.settleLanOutward()

            let (again, said) = await shop.phoneQcFail("J1", body: Data(#"{"severity":"major"}"#.utf8))
            #expect(again == 409 && Self.answer(said)["code"] as? String == "not_in_qc")
        }
    }

    @Test("phone Fail QC refusals write nothing: unknown job, not in QC, the other ending, a bad body, a weight past the cap")
    @MainActor func phoneQcFailRefusals() async throws {
        try await withPerfBook(Self.qcBook(qcOn: true)) { shop, url in
            // Byte for byte. The book's part carries an id (`qcBook`): one
            // without makes the load start `writeMissingPartIds` in the
            // background, which stamped printLog under this comparison on CI
            // (#3462, Dec 19). A probe showed each refusal leaves bytes and
            // mtime alone; the stamp came 0–2 s after load with no call made.
            let before = try Data(contentsOf: url)
            let cases: [(String, String, Int, String)] = [
                ("nope", "{}", 404, "gone"),
                ("J2", #"{"severity":"major"}"#, 409, "not_in_qc"),
                ("J1", #"{"outcome":"requeue","severity":"major"}"#, 409, "outcome_changed"),
                ("J1", #"{"outcome":"cancel"}"#, 400, "cancel_not_an_outcome"),
                ("J1", "[1]", 400, "bad_body"),
                ("J1", "{not json", 400, "bad_body"),
                ("J1", #"{"weight":401}"#, 400, "bad_weight"),
                ("J1", #"{"inspector":"Ghost","severity":"major"}"#, 400, "unknown_inspector"),
                ("J1", #"{"inspector":"OP2","severity":"major"}"#, 400, "unknown_inspector"),
                // Never filed as major on the phone's silence (Dev Hub, Dec 20).
                ("J1", "{}", 400, "severity_required"),
                ("J1", #"{"severity":null,"weight":5}"#, 400, "severity_required"),
                ("J1", #"{"severity":""}"#, 400, "severity_required"),
                ("J1", #"{"severity":"critical"}"#, 400, "bad_severity"),
            ]
            for (id, json, want, code) in cases {
                let (status, text) = await shop.phoneQcFail(id, body: Data(json.utf8))
                #expect(status == want, Comment(rawValue: "\(id) \(json): \(text)"))
                #expect(Self.answer(text)["code"] as? String == code, Comment(rawValue: "\(id) \(json): \(text)"))
            }
            let (_, capped) = await shop.phoneQcFail("J1", body: Data(#"{"weight":401}"#.utf8))
            #expect((Self.answer(capped)["params"] as? [String: Any])?["max"] as? Double == 400)
            #expect(try Data(contentsOf: url) == before, "the book is byte for byte as it was")
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The manager phone's routes (manager-routes-contract.md, Dec 3), through the
/// real server: a code-paired phone, signed, its role checked by
/// `lib/device-roles.js` in `pinGate`, the edit decided by `lib/lan-rest.js`
/// and written into the bench's book. Sample data only.
@MainActor
@Suite(.serialized)
struct LanManagerRoutesTests {
    typealias Peer = LanConnectorRoutesTests.Peer

    /// A bench whose book holds the records each route needs, by known ids.
    static func bench() async throws -> LanServerTests.Bench {
        let bench = try await PhoneRolesTests.bench()
        var root = bench.book.value
        func add(_ key: String, _ rows: [JSONValue]) {
            var had: [JSONValue] = []
            if case .array(let a)? = root[key] { had = a }
            root[key] = .array(rows + had)
        }
        func s(_ v: String) -> JSONValue { .string(v) }
        func n(_ v: Double) -> JSONValue { .number(v) }
        add("printLog", [
            .object(["id": s("PAY1"), "project": s("Bracket"), "status": s("completed"), "price": n(100),
                     "paidAmount": n(20), "paymentStatus": s("partial")]),
            .object(["id": s("SHIP1"), "project": s("Lamp"), "status": s("completed"), "price": n(50)]),
            .object(["id": s("Q1"), "project": s("Ask"), "status": s("quote"), "price": n(30)]),
        ])
        add("waitingList", [.object(["id": s("W1"), "project": s("Vase"), "clientName": s("Ali"),
                                     "estValue": n(40), "status": s("active")])])
        add("machMaintTasks", [.object(["id": s("T1"), "machineId": s("M1"), "name": s("Clean the nozzle"),
                                        "intervalHours": n(50)])])
        add("suppliers", [])
        bench.book.value = root
        return bench
    }

    static func send(_ bench: LanServerTests.Bench, _ peer: Peer, _ path: String, _ json: String,
                     key: String? = nil) async throws -> LanServerTests.Bench.Reply {
        let body = Data(json.utf8)
        return try await LanConnectorRoutesTests.call(bench, peer, "POST", path, body: body,
                                                     extra: key.map { ["Idempotency-Key": $0] } ?? [:])
    }

    static func row(_ bench: LanServerTests.Bench, _ key: String, _ id: String) -> [String: JSONValue]? {
        guard case .array(let rows)? = bench.book.value[key] else { return nil }
        for r in rows { if case .object(let o) = r, o["id"] == .string(id) { return o } }
        return nil
    }

    // MARK: - Payment

    @Test("a manager records a payment; the book says who, from the verified device, not the body")
    func managerPays() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let r = try await Self.send(bench, manager, "/api/orders/PAY1/payment",
                                    #"{"amount":50,"method":"cash","device":"forged","role":"owner"}"#)
        #expect(r.status == 200, Comment(rawValue: r.text))
        let job = try #require(Self.row(bench, "printLog", "PAY1"))
        #expect(job["paidAmount"] == .number(70))
        guard case .array(let audit)? = job["paymentAudit"], case .object(let line)? = audit.first else {
            Issue.record("no audit line"); return
        }
        #expect(line["device"] == .string(manager.id))
        #expect(line["role"] == .string("manager"))
        #expect(line["added"] == .number(50))
    }

    @Test("an operator may not record money: 403 with the scope it lacked, and nothing written")
    func operatorCannotPay() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let r = try await Self.send(bench, op, "/api/orders/PAY1/payment", #"{"amount":50,"method":"cash"}"#)
        #expect(r.status == 403)
        #expect(r.json["required"] as? String == "invoicing:write")
        #expect(Self.row(bench, "printLog", "PAY1")?["paidAmount"] == .number(20))
    }

    @Test("a refund-shaped or over-the-balance payment is refused with its code; nothing written")
    func paymentLimits() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let lower = try await Self.send(bench, manager, "/api/orders/PAY1/payment", #"{"amount":0,"method":"cash"}"#)
        #expect(lower.status == 400 && lower.json["code"] as? String == "positive_only")
        let over = try await Self.send(bench, manager, "/api/orders/PAY1/payment", #"{"amount":130,"method":"cash"}"#)
        #expect(over.status == 409 && over.json["code"] as? String == "over_balance")
        #expect(over.json["balance"] as? Double == 80)
        #expect(Self.row(bench, "printLog", "PAY1")?["paidAmount"] == .number(20))
    }

    @Test("a retried payment with the same Idempotency-Key is recorded once and replays the first answer")
    func paymentOnce() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let body = #"{"amount":50,"method":"cash"}"#
        let first = try await Self.send(bench, manager, "/api/orders/PAY1/payment", body, key: "pay-0001")
        let again = try await Self.send(bench, manager, "/api/orders/PAY1/payment", body, key: "pay-0001")
        #expect(first.status == 200 && again.status == 200)
        #expect(again.headers["idempotency-replayed"] == "true")
        guard case .array(let audit)? = Self.row(bench, "printLog", "PAY1")?["paymentAudit"] else {
            Issue.record("no audit"); return
        }
        #expect(audit.count == 1, "the retry paid twice")
    }

    /// #2941's read, D2: the amount ADDED, decided on the live book, so two
    /// phones that both last saw 20 paid lose nothing.
    @Test("two phones each recording money both count; the old absolute total is refused")
    func twoPhonesBothCount() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let a = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "A")
        let b = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "B")
        let ra = try await Self.send(bench, a, "/api/orders/PAY1/payment", #"{"amount":30,"method":"cash"}"#)
        let rb = try await Self.send(bench, b, "/api/orders/PAY1/payment", #"{"amount":40,"method":"card"}"#)
        #expect(ra.status == 200 && rb.status == 200, Comment(rawValue: rb.text))
        #expect(Self.row(bench, "printLog", "PAY1")?["paidAmount"] == .number(90), "20 + 30 + 40")
        let old = try await Self.send(bench, a, "/api/orders/PAY1/payment", #"{"totalPaid":95,"method":"cash"}"#)
        #expect(old.status == 400 && old.json["code"] as? String == "amount_required")
        #expect(Self.row(bench, "printLog", "PAY1")?["paidAmount"] == .number(90))
    }

    /// #2941's read, D3.
    @Test("marking a job shipped twice stamps it once")
    func shippedOnce() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        #expect(try await Self.send(bench, op, "/api/orders/SHIP1/shipped", "{}").status == 200)
        let first = Self.row(bench, "printLog", "SHIP1")
        let again = try await Self.send(bench, op, "/api/orders/SHIP1/shipped", "{}")
        #expect(again.status == 200 && again.json["unchanged"] as? Bool == true)
        #expect(Self.row(bench, "printLog", "SHIP1") == first, "a second shipped changed the job")
    }

    // MARK: - Take from the waiting list

    @Test("a manager takes a request: the job and the request leaving the list in one write; a second take is 409")
    func take() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        #expect(try await Self.send(bench, op, "/api/waiting-list/W1/take", "{}").status == 403)
        let r = try await Self.send(bench, manager, "/api/waiting-list/W1/take", "{}")
        #expect(r.status == 201, Comment(rawValue: r.text))
        #expect(Self.row(bench, "waitingList", "W1") == nil)
        #expect(Self.row(bench, "waitingListHistory", "W1")?["status"] == .string("converted"))
        guard case .array(let jobs)? = bench.book.value["printLog"] else { Issue.record("no jobs"); return }
        #expect(jobs.contains { if case .object(let o) = $0 { return o["project"] == .string("Vase") } else { return false } })
        let again = try await Self.send(bench, manager, "/api/waiting-list/W1/take", "{}")
        #expect(again.status == 409 && again.json["code"] as? String == "already")
    }

    // MARK: - Printer care, suppliers, shipping, quotes

    @Test("an operator does printer care: done logs the service; a viewer is refused")
    func care() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let viewer = try PhoneRolesTests.codePaired(bench.devices, role: "viewer", name: "V")
        #expect(try await Self.send(bench, viewer, "/api/machines/care/T1/done", "{}").status == 403)
        let r = try await Self.send(bench, op, "/api/machines/care/T1/done", "{}")
        #expect(r.status == 200, Comment(rawValue: r.text))
        #expect(Self.row(bench, "machMaintTasks", "T1")?["lastDoneAt"] != nil)
        guard case .array(let log)? = bench.book.value["machMaintLog"], case .object(let entry)? = log.first else {
            Issue.record("no service logged"); return
        }
        #expect(entry["note"] == .string("Clean the nozzle") && entry["machineId"] == .string("M1"))
    }

    @Test("a manager adds a supplier; a VAT number already held is 409; an operator is refused")
    func supplier() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let body = #"{"name":"Acme","vatNumber":"311111111100003"}"#
        #expect(try await Self.send(bench, op, "/api/suppliers", body).status == 403)
        #expect(try await Self.send(bench, manager, "/api/suppliers", body).status == 201)
        let dup = try await Self.send(bench, manager, "/api/suppliers", body)
        #expect(dup.status == 409 && dup.json["code"] as? String == "already")
    }

    @Test("an operator ships and marks shipped; marking a quote shared is a manager's")
    func shippingAndQuotes() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let op = try PhoneRolesTests.codePaired(bench.devices, role: "operator", name: "O")
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let ship = try await Self.send(bench, op, "/api/orders/SHIP1/ship", #"{"carrier":"smsa","tracking":"T123"}"#)
        #expect(ship.status == 200, Comment(rawValue: ship.text))
        #expect(Self.row(bench, "printLog", "SHIP1")?["trackingNumber"] == .string("T123"))
        #expect(try await Self.send(bench, op, "/api/orders/PAY1/shipped", "{}").status == 200)
        #expect(Self.row(bench, "printLog", "PAY1")?["shippedAt"] != nil)
        let shared = try await Self.send(bench, op, "/api/orders/Q1/shared", "{}")
        #expect(shared.status == 403 && shared.json["required"] as? String == "quote:write")
        #expect(try await Self.send(bench, manager, "/api/orders/Q1/shared", "{}").status == 200)
        #expect(Self.row(bench, "printLog", "Q1")?["quoteSharedAt"] != nil)
    }

    // MARK: - The whole book is the owner's

    /// #2934's read (Dec 3): `?scope=whole` sent the time log — staff hours
    /// and pay — to any device holding `book:read`, a manager included.
    @Test("a manager asking for the whole book is refused; its working-set cut and the owner's whole book are not")
    func wholeBookIsTheOwners() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        var root = bench.book.value
        root["timeEntries"] = .array([.object(["id": .string("TE1"), "hours": .number(8), "rate": .number(50)])])
        bench.book.value = root
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let owner = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "W")
        let refused = try await LanConnectorRoutesTests.call(bench, manager, "GET", "/api/store?scope=whole")
        #expect(refused.status == 403 && refused.json["required"] as? String == "owner")
        #expect(!refused.text.contains("TE1"))
        let cut = try await LanConnectorRoutesTests.call(bench, manager, "GET", "/api/store")
        #expect(cut.status == 200 && !cut.text.contains("TE1"), "the working set carries no staff hours")
        let whole = try await LanConnectorRoutesTests.call(bench, owner, "GET", "/api/store?scope=whole")
        #expect(whole.status == 200 && whole.text.contains("TE1"))
    }

    // MARK: - Idempotency covers them (and printed-outside)

    /// `lib/lan-idempotency.js applies`, the same paths and methods (#2940 read).
    @Test("every manager route, printed-outside and a job's PATCH honour a key on any write method; reads and other paths do not")
    func keyedPaths() {
        for p in ["/api/orders/A", "/api/orders/A/payment", "/api/orders/A/shared", "/api/orders/A/ship",
                  "/api/orders/A/shipped", "/api/orders/A/printed-outside", "/api/orders/A/edit", "/api/orders/A/revise",
                  "/api/waiting-list/W/take", "/api/machines/care/T/done", "/api/machines/care/T/defer", "/api/suppliers"] {
            for m in ["POST", "PATCH", "PUT", "DELETE"] {
                #expect(LanServer.appliesKey(method: m, path: p), Comment(rawValue: "\(m) \(p)"))
            }
            #expect(!LanServer.appliesKey(method: "GET", path: p), Comment(rawValue: "GET \(p)"))
        }
        for p in ["/api/orders/A/approve", "/api/waiting-list/W", "/api/machines/care/T/other",
                  "/api/machines/care//done", "/api/orders//payment", "/api/orders/A/quote-url"] {
            #expect(!LanServer.appliesKey(method: "POST", path: p), Comment(rawValue: p))
        }
        // The create routes stay POST only, as before.
        #expect(LanServer.appliesKey(method: "POST", path: "/api/orders"))
        #expect(!LanServer.appliesKey(method: "PATCH", path: "/api/orders"))
        // The method is in the key.
        #expect(LanServer.idempotencyKeyOf("PATCH", "/api/orders/A", "k") != LanServer.idempotencyKeyOf("POST", "/api/orders/A", "k"))
    }

    @Test("a resent payment with the same key but another amount is refused, not replayed")
    func paymentKeyOtherBody() async throws {
        let bench = try await Self.bench()
        defer { bench.stop() }
        let manager = try PhoneRolesTests.codePaired(bench.devices, role: "manager", name: "M")
        let first = try await Self.send(bench, manager, "/api/orders/PAY1/payment", #"{"amount":50,"method":"cash"}"#, key: "pay-0002")
        #expect(first.status == 200)
        let other = try await Self.send(bench, manager, "/api/orders/PAY1/payment", #"{"amount":70,"method":"cash"}"#, key: "pay-0002")
        #expect(other.status == 422 && other.text.contains("idempotency_key_reused"))
        #expect(Self.row(bench, "printLog", "PAY1")?["paidAmount"] == .number(70))
    }
}

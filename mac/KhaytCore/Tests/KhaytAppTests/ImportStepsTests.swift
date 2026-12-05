import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// "Import once" through THIS Mac's own steps (`Shop.importSteps`), on a real
/// book in memory: a phone's finished job comes in at a pre-production stage
/// and its stage is the Mac's real move — the filament comes off the shelf
/// inside the write, once — and a key that fails after its move is put back
/// whole: the shelf untouched and nothing owed (#3038 money review, B5/B6).
@MainActor
struct ImportStepsTests {

    static let now = Date(timeIntervalSince1970: 1_796_461_200).timeIntervalSince1970 * 1000

    static func book() -> [String: JSONValue] {
        [
            "settings": .object(["autoDeduct": .bool(true), "bookId": .string("00000000-0000-4000-8000-000000000001")]),
            "inventory": .array([.object(["id": .string("S1"), "material": .string("PLA"), "weight": .number(1000), "rev": .number(1)])]),
            "printLog": .array([]),
            "clients": .array([.object(["id": .string("c1"), "name": .string("Nora"), "rev": .number(2)])]),
            "machines": .array([]),
        ]
    }

    static func phoneJob(paid: Double) -> JSONValue {
        .object([
            "id": .string("n1"), "project": .string("Bracket"), "status": .string("completed"), "clientId": .string("c1"),
            "price": .number(1000), "paidAmount": .number(paid), "materialDeducted": .bool(true), "rev": .number(1),
            "parts": .array([.object(["id": .string("PRT-1"), "filamentId": .string("S1"), "printWeight": .number(150),
                                      "supportWeight": .number(10), "qty": .number(1)])]),
        ])
    }

    static func request(paid: Double) -> [String: JSONValue] {
        ["requestId": .string("r1"),
         "deltas": .array([.object(["collection": .string("printLog"), "record": phoneJob(paid: paid)])]),
         "tombstones": .array([])]
    }

    static func weight(_ root: [String: JSONValue]) -> JSONValue? {
        guard case .array(let a)? = root["inventory"], case .object(let s)? = a.first else { return nil }
        return s["weight"]
    }

    static func job(_ root: [String: JSONValue]) -> [String: JSONValue]? {
        guard case .array(let a)? = root["printLog"] else { return nil }
        for case .object(let o) in a where o["id"] == .string("n1") { return o }
        return nil
    }

    static func steps() async throws -> ImportOnce.Steps<Shop.ImportOwed> {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        return Shop.importSteps(engine: engine, words: words)
    }

    @Test("a new finished job: created pending, then the Mac's real move deducts the filament ONCE, in the write")
    func realMoveDeductsOnce() async throws {
        let steps = try await Self.steps()
        let ticks: [String: JSONValue] = ["printLog:n1": .object(["create": .bool(true), "status": .bool(true),
            "payment": .object(["amount": .number(300), "day": .string("2026-12-01")])])]
        let r = try await ImportOnce.apply(root: Self.book(), request: Self.request(paid: 300), ticks: ticks,
                                           now: Self.now, today: "2026-12-05", device: "phone-1",
                                           hostDevice: "mac-1", approvedBy: "owner-1", steps: steps)
        #expect(r.outcome["taken"] == ["printLog:n1"])
        let job = try #require(Self.job(r.root))
        #expect(job["status"] == .string("completed"))
        #expect(job["materialDeducted"] == .bool(true))
        #expect(job["paidAmount"] == .number(300))
        #expect(job["invoiceNum"] != nil, "numbered when it was created")
        #expect(Self.weight(r.root) == .number(840), "160 g off the spool by the move, once")
        let owed = try #require(r.effects.first { $0.key == "printLog:n1" })
        #expect(owed.effects.filter { $0.move != nil }.count == 1, "the move is owed once, for the host after commit")
        #expect(owed.effects.contains { $0.op == "orderPayment" && $0.paymentId != nil })
    }

    @Test("a key whose payment fails after its move is put back whole: the shelf untouched, nothing owed")
    func rollbackDropsTheMoveAndItsOwed() async throws {
        let steps = try await Self.steps()
        // The phone holds 5,000 paid on a 1,000 job: within what it holds, but more than is owed.
        let ticks: [String: JSONValue] = ["printLog:n1": .object(["create": .bool(true), "status": .bool(true),
            "payment": .object(["amount": .number(4000), "day": .string("2026-12-01")])])]
        let start = Self.book()
        let r = try await ImportOnce.apply(root: start, request: Self.request(paid: 5000), ticks: ticks,
                                           now: Self.now, today: "2026-12-05", device: "phone-1",
                                           hostDevice: "mac-1", approvedBy: "owner-1", steps: steps)
        #expect(r.outcome["couldNotApply"] == ["printLog:n1"])
        #expect(r.losses.first.flatMap { if case .object(let l) = $0 { return l["reason"] }; return nil } == .string("over_balance"))
        #expect(r.root == start, "the job, its number and its deduction all went back")
        #expect(Self.weight(r.root) == .number(1000))
        #expect(r.effects.isEmpty, "a key put back owes nothing")
    }

    @Test("a price below what was paid is refused through the job sheet's own rule")
    func jobSheetRuleRefuses() async throws {
        let steps = try await Self.steps()
        var root = Self.book()
        let mac: JSONValue = .object(["id": .string("o1"), "project": .string("Arm"), "status": .string("printing"),
                                      "price": .number(1000), "paidAmount": .number(700), "rev": .number(5)])
        root["printLog"] = .array([mac])
        guard case .object(var phone) = mac else { return }
        phone["price"] = .number(500)
        let request: [String: JSONValue] = ["requestId": .string("r2"), "tombstones": .array([]),
            "deltas": .array([.object(["collection": .string("printLog"), "record": .object(phone), "baseRev": .number(5)])])]
        let r = try await ImportOnce.apply(root: root, request: request,
                                           ticks: ["printLog:o1": .object(["fields": .array([.string("price")]), "planRev": .number(5)])],
                                           now: Self.now, today: "2026-12-05", device: "phone-1",
                                           hostDevice: "mac-1", approvedBy: "owner-1", steps: steps)
        #expect(r.outcome["couldNotApply"] == ["printLog:o1"])
        #expect(r.losses.first.flatMap { if case .object(let l) = $0 { return l["reason"] }; return nil } == .string("paid_exceeds_price"),
                "the job sheet rule's own reason, not a bare refusal")
        #expect(r.root == root)
    }
}

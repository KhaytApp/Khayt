import Foundation
import Testing
@testable import KhaytCore

/// `PastPaymentDate` against `test/fixtures/overdue-invoices-vectors.json`
/// (`scripts/overdue-invoices-vectors.js`, from lib/receivables.js pastPaymentDate): every case, its
/// answer lib's. The file is app-neutral, so the desktop's and the phone's counts can be held to it too.
struct PastPaymentDateTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    static let vectors = block("vectors")
    /// Paid or reserved at the store, not answered yet: a block of its own in the same file.
    static let storeWaits = block("storeWaits")

    static func block(_ name: String) -> [[String: JSONValue]] {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/overdue-invoices-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return .nan }

    @Test("every vector: past its payment date exactly when lib says")
    func vectors() {
        #expect(Self.vectors.count >= 30, "the fixture is read")
        var past = 0
        for v in Self.vectors {
            guard case .object(let order)? = v["order"] else { Issue.record("no order: \(Self.str(v["name"]))"); continue }
            var client: [String: JSONValue]?
            if case .object(let c)? = v["client"] { client = c }
            let mine = PastPaymentDate.isPast(order, owed: Self.num(v["owed"]), client: client,
                                              today: Self.str(v["today"]), places: Int(Self.num(v["places"])))
            #expect(.bool(mine) == v["expect"], "\(Self.str(v["name"]))")
            if mine { past += 1 }
        }
        #expect(past >= 10 && past <= Self.vectors.count - 10, "both answers are exercised")
    }

    @Test("every job with a store's mark: past exactly when lib says")
    func storeWaitsVectors() {
        #expect(Self.storeWaits.count >= 8, "the block is read")
        for v in Self.storeWaits {
            guard case .object(let order)? = v["order"] else { Issue.record("no order: \(Self.str(v["name"]))"); continue }
            var client: [String: JSONValue]?
            if case .object(let c)? = v["client"] { client = c }
            let mine = PastPaymentDate.isPast(order, owed: Self.num(v["owed"]), client: client,
                                              today: Self.str(v["today"]), places: Int(Self.num(v["places"])))
            #expect(.bool(mine) == v["expect"], "\(Self.str(v["name"]))")
        }
    }

    @Test("due today is not past; a bad day is never past")
    func edges() {
        let order: [String: JSONValue] = ["status": .string("delivered"), "date": .string("2026-12-14")]
        #expect(!PastPaymentDate.isPast(order, owed: 10, client: nil, today: "2026-12-14", places: 2))
        #expect(PastPaymentDate.isPast(order, owed: 10, client: nil, today: "2026-12-15", places: 2))
        #expect(!PastPaymentDate.isPast(order, owed: .nan, client: nil, today: "2026-12-15", places: 2))
        #expect(!PastPaymentDate.isPast(order, owed: 10, client: nil, today: "not a day", places: 2))
    }

    @Test("paid or reserved at the store and not answered yet: never past, on a plan either; answered, it is again")
    func storePaidWaits() {
        let plain: [String: JSONValue] = ["id": .string("J1"), "status": .string("completed"), "date": .string("2026-11-01")]
        let row: JSONValue = .object(["amount": .number(10), "dueDate": .string("2026-11-10")])
        for job in [plain, plain.merging(["instalments": .array([row]), "instalmentBase": .number(0)]) { $1 }] {
            func past(_ o: [String: JSONValue]) -> Bool {
                PastPaymentDate.isPast(o, owed: 10, client: nil, today: "2026-12-24", places: 2)
            }
            #expect(past(job))
            for reserved in [true, false] {
                let marked = job.merging(["storePaidUnknown": .bool(true), "storePaidReserved": .bool(reserved)]) { $1 }
                #expect(!past(marked))
                #expect(past(StorePaymentAnswer.notPaid(marked)))
                #expect(past(marked.merging(["paidAmount": .number(5)]) { $1 }), "part of it recorded: the rest is late again")
            }
        }
    }
}

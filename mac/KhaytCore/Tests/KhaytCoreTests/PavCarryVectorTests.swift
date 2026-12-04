import Foundation
import Testing
@testable import KhaytCore

/// Money after a void — owed back, refunds and carries (#2981) — read from the
/// shared vectors (`test/fixtures/pav-carry-vectors.json`), which the desktop's
/// `test/pav-carry.test.js` reads too. Each case goes through the ONE pass the
/// Mac makes at load (`carryFacts`, the whole book) and through Fix's
/// `carriesToUndo`, so the two apps cannot drift on what is owed back.
struct PavCarryVectorTests {
    struct Case: Decodable {
        let name: String
        let jobs: [JSONValue]
        let actions: [Action]?
        let expect: Expect
    }
    /// Run IN ORDER before the expectations. `clearPayment` with `refused`:
    /// the rule refuses it with that reason and the job is unchanged.
    struct Action: Decodable {
        let clearPayment: String?
        let refused: String?
        /// Take the carry off this job, dated `now` — or, with no `now`,
        /// nothing moves (an undated removal cannot be placed in the books).
        let removeCarry: String?
        let now: String?
    }
    struct Month: Decodable { let collected: Double; let paidOut: Double }
    struct Expect: Decodable {
        let owedBack: [String: Double]?
        let excess: [String: Double]?
        let carriedIn: [String: Double]?
        let undo: [String: [String]]?
        /// The cash flow of these jobs alone, by month (lib/cash-flow.js).
        let cashFlow: [String: Month]?
        /// Each job's `carriesRemoved` log after the actions, exactly.
        let carriesRemoved: [String: [JSONValue]]?
        /// Why the delete rule refuses each job (`canDeleteOrder(...).reason`), or null.
        let deleteReason: [String: String?]?
    }
    struct File: Decodable { let cases: [Case] }

    static func cases() throws -> [Case] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/pav-carry-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
    }

    @Test("every shared case: owed back, excess, carried in and Fix's undo agree with the desktop")
    func sharedVectors() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let all = try Self.cases()
        #expect(all.count >= 8, "the shared vectors went missing")
        for c in all {
            var book = c.jobs
            func index(_ id: String) -> Int? {
                book.firstIndex { if case .object(let o) = $0 { return o["id"] == .string(id) }; return false }
            }
            for action in c.actions ?? [] {
                if let id = action.removeCarry {
                    guard let i = index(id) else { Issue.record("\(c.name): no job \(id)"); continue }
                    let out = try await engine.removeCarry(book[i], settings: settings, orders: book, now: action.now ?? "")
                    book[i] = out.order
                    if action.now == nil {
                        #expect(out.removed == nil && out.error == "no_time", Comment(rawValue: "\(c.name): an undated removal moved"))
                    }
                    continue
                }
                guard let id = action.clearPayment else { continue }
                guard let row = c.jobs.first(where: { if case .object(let o) = $0 { return o["id"] == .string(id) }; return false }) else {
                    Issue.record("\(c.name): no job \(id)"); continue
                }
                let out = try await engine.clearPayment(order: row)
                #expect(out.refused == action.refused, Comment(rawValue: "\(c.name): clearPayment \(id) \(out.refused ?? "nil")"))
                if action.refused != nil { #expect(out.order == row, Comment(rawValue: "\(c.name): a refused clear changed the job")) }
            }
            for (month, want) in c.expect.cashFlow ?? [:] {
                let flow = try await engine.cashFlow(orders: book, expenses: [], endMonth: month, months: 1,
                                                     settings: settings, clients: [])
                let row = flow.rows.first { $0.month == month }
                #expect(abs((row?.collected ?? -1) - want.collected) < 0.005,
                        Comment(rawValue: "\(c.name): collected \(month) \(row?.collected ?? -1)"))
                #expect(abs((row?.paidOut ?? -1) - want.paidOut) < 0.005,
                        Comment(rawValue: "\(c.name): paidOut \(month) \(row?.paidOut ?? -1)"))
            }
            let facts = try await engine.carryFacts(book, settings: settings, clients: [])
            for (id, want) in c.expect.owedBack ?? [:] {
                #expect(abs((facts[id]?.owedBack ?? 0) - want) < 0.005, Comment(rawValue: "\(c.name): owedBack \(id)"))
            }
            for (id, want) in c.expect.excess ?? [:] {
                #expect(abs((facts[id]?.excess ?? 0) - want) < 0.005, Comment(rawValue: "\(c.name): excess \(id)"))
            }
            for (id, want) in c.expect.carriedIn ?? [:] {
                #expect(abs((facts[id]?.carriedIn ?? 0) - want) < 0.005, Comment(rawValue: "\(c.name): carriedIn \(id)"))
            }
            for (id, want) in c.expect.undo ?? [:] {
                guard let row = c.jobs.first(where: { if case .object(let o) = $0 { return o["id"] == .string(id) }; return false }) else {
                    Issue.record("\(c.name): no job \(id)"); continue
                }
                let undo = try await engine.carriesToUndo(row, orders: c.jobs)
                #expect(undo == want, Comment(rawValue: "\(c.name): undo \(id) \(undo)"))
            }
            for (id, want) in c.expect.carriesRemoved ?? [:] {
                guard let i = index(id), case .object(let o) = book[i] else { Issue.record("\(c.name): no job \(id)"); continue }
                let got: [JSONValue] = { if case .array(let a)? = o["carriesRemoved"] { return a }; return [] }()
                #expect(got == want, Comment(rawValue: "\(c.name): carriesRemoved \(id)"))
            }
            for (id, want) in c.expect.deleteReason ?? [:] {
                guard let i = index(id) else { Issue.record("\(c.name): no job \(id)"); continue }
                let got = try await engine.deleteReason(order: book[i])
                #expect(got == want, Comment(rawValue: "\(c.name): deleteReason \(id) \(got ?? "nil")"))
            }
        }
    }

    @Test("a carry writes only the job carried onto; a second onto the same job is refused")
    func carryWritesOneFact() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let voided: JSONValue = .object(["id": .string("V"), "status": .string("completed"), "price": .number(300),
                                         "currency": .string("SAR"), "voidedAt": .string("2026-11-02"),
                                         "paidAmount": .number(300),
                                         "paidAfterVoid": .object(["amount": .number(300), "refunded": .number(0)])])
        let fresh: JSONValue = .object(["id": .string("N"), "status": .string("pending"), "price": .number(500),
                                        "currency": .string("SAR"), "paidAmount": .number(0)])
        let book = [voided, fresh]
        let done = try await engine.carryAfterVoid(from: voided, to: fresh, id: "carry-1", amount: 300, at: "2026-11-05",
                                                   orders: book, settings: settings, clients: [])
        #expect(done.refused == nil)
        #expect(done.carried == 300)
        guard case .object(let n) = done.order, case .object(let cf)? = n["carriedFrom"] else {
            Issue.record("no carriedFrom on the new job"); return
        }
        #expect(cf["jobId"] == .string("V") && cf["amount"] == .number(300))
        #expect(n["paidAmount"] == .number(0), "a carry is not cash: paidAmount moved")
        // Nothing owed back once the new job holds it.
        let after = try await engine.carryFacts([voided, done.order], settings: settings, clients: [])
        #expect(after["V"]?.owedBack == 0)
        #expect(after["N"]?.carriedIn == 300 && after["N"]?.carriedFrom == "V")
        // The same job twice: refused, with the rule's own key.
        let again = try await engine.carryAfterVoid(from: voided, to: done.order, id: "carry-2", amount: 10,
                                                    at: "2026-11-06", orders: [voided, done.order],
                                                    settings: settings, clients: [])
        #expect(again.refused == "already_carries" && again.refusedKey == "pav.carry_already")
        // Undated: nothing moves, and it says why.
        let undated = try await engine.removeCarry(done.order, settings: settings, now: "")
        #expect(undated.removed == nil && undated.error == "no_time")
        // Removing it returns the money to owed back, and the removal is
        // appended to the job's log with its moment — never rewritten.
        let removed = try await engine.removeCarry(done.order, settings: settings, now: "2026-11-25T10:00:00Z")
        #expect(removed.removed != nil)
        if case .object(let o) = removed.order, case .array(let log)? = o["carriesRemoved"],
           case .object(let entry)? = log.first {
            #expect(log.count == 1 && entry["removedAt"] == .string("2026-11-25T10:00:00Z") && entry["jobId"] == .string("V"))
        } else { Issue.record("no carriesRemoved entry") }
        let back = try await engine.carryFacts([voided, removed.order], settings: settings, clients: [])
        #expect(back["V"]?.owedBack == 300)
    }

    // MARK: - #2981 second read

    static let voidedV: JSONValue = .object([
        "id": .string("V"), "status": .string("completed"), "price": .number(300), "currency": .string("SAR"),
        "voidedAt": .string("2026-11-02"), "paidAmount": .number(300),
        "paidAfterVoid": .object(["amount": .number(300), "refunded": .number(0)])])

    @Test("a carry above what the picked job still owes is refused (over_due) with its room")
    func overDue() async throws {
        let engine = try KhaytEngine()
        let small: JSONValue = .object(["id": .string("N"), "status": .string("pending"), "price": .number(100),
                                        "currency": .string("SAR"), "paidAmount": .number(0)])
        let done = try await engine.carryAfterVoid(from: Self.voidedV, to: small, id: "c", amount: 300, at: "2026-11-05",
                                                   orders: [Self.voidedV, small], settings: ["currency": .string("SAR")],
                                                   clients: [])
        #expect(done.refused == "over_due" && done.refusedKey == "pav.carry_over_due")
        #expect(done.room == 100)
    }

    @Test("a carry whose voided invoice left the book counts nothing, and says why")
    func problemFacts() async throws {
        let engine = try KhaytEngine()
        let carried: JSONValue = .object([
            "id": .string("N"), "status": .string("completed"), "price": .number(500), "currency": .string("SAR"),
            "carriedFrom": .object(["jobId": .string("V"), "amount": .number(300), "currency": .string("SAR"),
                                    "id": .string("c1"), "at": .string("2026-11-05")])])
        let gone = try await engine.carryFacts([carried], settings: ["currency": .string("SAR")], clients: [])
        #expect(gone["N"]?.carriedIn == 0)
        #expect(gone["N"]?.problem == "old_missing")
        #expect(gone["N"]?.carriedAmount == 300)
        let fine = try await engine.carryFacts([Self.voidedV, carried], settings: ["currency": .string("SAR")], clients: [])
        #expect(fine["N"]?.carriedIn == 300 && fine["N"]?.problem == nil)
    }

    @Test("cash due nets the carry ONLY when the book is handed in")
    func cashDueNetsTheCarry() async throws {
        let engine = try KhaytEngine()
        let carried: JSONValue = .object([
            "id": .string("N"), "status": .string("pending"), "price": .number(500), "currency": .string("SAR"),
            "paidAmount": .number(0),
            "carriedFrom": .object(["jobId": .string("V"), "amount": .number(300), "currency": .string("SAR"),
                                    "id": .string("c1"), "at": .string("2026-11-05")])])
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let withBook = try await engine.cashDue(order: carried, settings: settings, orders: [Self.voidedV, carried])
        #expect(withBook.cash == 200, "the carry was not netted: \(withBook.cash)")
        // No book: the carry counts 0 — the job over-asks, it never under-asks.
        let without = try await engine.cashDue(order: carried, settings: settings)
        #expect(without.cash == 500)
        let owed = try await engine.owedByOrder([carried], settings: settings, clients: [], currencies: [:],
                                                orders: [Self.voidedV, carried])
        #expect(owed["N"] == 200)
    }

    /// #2981 second read: KPI_SCRIPT's ctx had no book, so the dashboard's
    /// outstanding counted a carried job's whole price.
    @Test("the dashboard's outstanding nets a carry onto a job")
    func kpiOutstandingNetsTheCarry() async throws {
        let engine = try KhaytEngine()
        let carried: JSONValue = .object([
            "id": .string("N"), "status": .string("completed"), "price": .number(500), "currency": .string("SAR"),
            "paidAmount": .number(0), "date": .string("2026-12-02"),
            "carriedFrom": .object(["jobId": .string("V"), "amount": .number(300), "currency": .string("SAR"),
                                    "id": .string("c1"), "at": .string("2026-12-03")])])
        let k = try await engine.kpis(orders: [Self.voidedV, carried], clients: [],
                                      settings: ["currency": .string("SAR")], range: "all", language: "en")
        #expect(abs(k.outstanding - 200) < 0.005, "outstanding \(k.outstanding): the carry was not netted")
        #expect(try await engine.paymentStatus(of: carried, orders: [Self.voidedV, carried]) == "partial")
        #expect(try await engine.paymentStatus(of: carried) == "unpaid", "with no book a carry counts 0")
    }

    @Test("a job a carry stamped paid does not read as owing")
    func bookScopeCarryIsPaid() {
        let carried: JSONValue = .object([
            "id": .string("N"), "status": .string("completed"), "price": .number(500), "paidAmount": .number(200),
            "paymentStatus": .string("paid"),
            "carriedFrom": .object(["jobId": .string("V"), "amount": .number(300)])])
        #expect(!BookScope.mayOwe(carried))
        guard case .object(var short) = carried else { return }
        short["carriedFrom"] = .object(["jobId": .string("V"), "amount": .number(100)])
        #expect(BookScope.mayOwe(.object(short)), "a 'paid' its own figures contradict must still travel")
    }

    @Test("a carry onto a job in another currency is refused and names both")
    func carryCurrency() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        let voided: JSONValue = .object(["id": .string("V"), "status": .string("completed"), "price": .number(100),
                                         "currency": .string("USD"), "voidedAt": .string("2026-11-02"),
                                         "paidAfterVoid": .object(["amount": .number(100)])])
        let sar: JSONValue = .object(["id": .string("N"), "status": .string("pending"), "price": .number(500),
                                      "currency": .string("SAR")])
        let done = try await engine.carryAfterVoid(from: voided, to: sar, id: "c", amount: 100, at: "2026-11-05",
                                                   orders: [voided, sar], settings: settings, clients: [])
        #expect(done.refused == "currency" && done.from == "USD" && done.to == "SAR")
    }
}

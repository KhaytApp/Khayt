import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The filed-period rule where the Mac ADDS an expense: the owner's own add
/// (`Shop.addExpense`) and a phone's capture (`POST /api/expense`,
/// `Shop.phoneAddExpense`). Neither may land inside a VAT return already
/// filed, nor on a date that is not a day (`ExpenseRefusals.add`, the native
/// twin of lib/expense-book.js addRefusal). The rule's own cases are
/// `ExpenseRefusalVectorTests`.
///
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: store-backed shops.
extension LibraryEditPerfTests {

    // The ZATCA switch is said: a VAT book without one gets it written at load (`writeZatcaSwitch`), and that
    // write would land in the middle of a test that counts writes.
    static let filedQ3: JSONValue = .object(["enableVat": .bool(true), "enableZatca": .bool(true), "vatFilingFrequency": .string("quarterly"),
                                             "vatFiledPeriods": .array([.object(["period": .string("2026-Q3")])])])

    static func expenseRows(_ url: URL) throws -> [JSONValue] {
        let (_, root) = try StoreWriter.readBook(url)
        if case .array(let a)? = root["expenses"] { return a }
        return []
    }

    @Test("the owner's own add: a day in a filed quarter is refused, in the desktop's words, and nothing is written")
    @MainActor func ownerAddIntoFiledQuarter() async throws {
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "settings": Self.filedQ3]) { shop, url in
            await shop.addExpense(["amount": .number(50), "category": .string("filament"), "date": .string("2026-08-10")])
            #expect(shop.spendProblem == shop.words.callIt("exp.add_filed", ["period": .string("2026-Q3")]))
            let none = try Self.expenseRows(url)
            #expect(none.isEmpty, "an expense landed inside a filed VAT return")
            // A day after the quarter goes in.
            await shop.addExpense(["amount": .number(50), "category": .string("filament"), "date": .string("2026-10-05")])
            #expect(shop.spendProblem == nil)
            let one = try Self.expenseRows(url)
            #expect(one.count == 1)
        }
    }

    @Test("the owner's own add: a date that is not a day is refused as one")
    @MainActor func ownerAddBadDate() async throws {
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "settings": Self.filedQ3]) { shop, url in
            await shop.addExpense(["amount": .number(50), "date": .string("2026-02-31")])
            #expect(shop.spendProblem == shop.words.callIt("exp.bad_date"))
            let none = try Self.expenseRows(url)
            #expect(none.isEmpty)
        }
    }

    @Test("a phone's capture into a filed quarter: the desktop's 409, the receipt not left behind, nothing written")
    @MainActor func phoneCaptureIntoFiledQuarter() async throws {
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "settings": Self.filedQ3]) { shop, url in
            let receipt = Data([0xFF, 0xD8, 0xFF, 0xE0] + [UInt8](repeating: 0, count: 64)).base64EncodedString()
            let body = Data(#"{"amount":40,"date":"2026-09-30","receiptBase64":"\#(receipt)"}"#.utf8)
            let (status, text) = await shop.phoneAddExpense(body)
            #expect(status == 409)
            let answer = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
            #expect(answer == .object(["error": .string("expense_refused"), "reason": .string("filed_period"),
                                       "period": .string("2026-Q3")]))
            let none = try Self.expenseRows(url)
            #expect(none.isEmpty)
            let receipts = ExpenseReceipt.folder(for: url)
            let left = (try? FileManager.default.contentsOfDirectory(atPath: receipts.path)) ?? []
            #expect(left.isEmpty, "the refused capture's receipt was left on disk")

            let (bad, badText) = await shop.phoneAddExpense(Data(#"{"amount":40,"date":"2026-13-10"}"#.utf8))
            #expect(bad == 409)
            #expect(badText.contains(#""reason":"bad_date""#))

            let (ok, _) = await shop.phoneAddExpense(Data(#"{"amount":40,"date":"2026-10-02"}"#.utf8))
            #expect(ok == 201)
            let one = try Self.expenseRows(url)
            #expect(one.count == 1)
        }
    }
}

extension LibraryEditPerfTests {
    @Test("a capture refused on the first pass and written on the rerun answers 201, with its receipt kept")
    @MainActor func phoneCaptureRerunAfterRefusal() async throws {
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "settings": Self.filedQ3]) { shop, url in
            // After the first pass has refused, the return is un-filed on disk:
            // the book moved, so StoreWriter works the change out again.
            var once = false
            StoreWriter.afterMutateForTests = { at in
                guard !once else { return }
                once = true
                guard var (_, root) = try? StoreWriter.readBook(at) else { return }
                root["settings"] = .object(["enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
                                            "vatFiledPeriods": .array([])])
                try? JSONValue.encode(root).write(to: at)
            }
            defer { StoreWriter.afterMutateForTests = nil }
            let receipt = Data([0xFF, 0xD8, 0xFF, 0xE0] + [UInt8](repeating: 0, count: 64)).base64EncodedString()
            let body = Data(#"{"amount":40,"date":"2026-09-30","receiptBase64":"\#(receipt)"}"#.utf8)
            let (status, text) = await shop.phoneAddExpense(body)
            #expect(once, "the rerun was never forced")
            #expect(status == 201, "a stale refusal answered a write that landed: \(text)")
            let rows = try Self.expenseRows(url)
            #expect(rows.count == 1)
            let left = (try? FileManager.default.contentsOfDirectory(atPath: ExpenseReceipt.folder(for: url).path)) ?? []
            #expect(left.count == 1, "the written expense's receipt was deleted")
        }
    }
}

/// The three add paths that book an expense on the side, each dated by the
/// shop's own day — so each runs against a filed return covering TODAY.
extension LibraryEditPerfTests {

    /// The quarter the shop's today is in, as filed.
    static func filedToday() -> (settings: JSONValue, period: String) {
        let today = Shop.today()
        let month = Int(today.dropFirst(5).prefix(2)) ?? 1
        let period = "\(today.prefix(4))-Q\((month - 1) / 3 + 1)"
        return (.object(["enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
                         "vatFiledPeriods": .array([.object(["period": .string(period)])])]), period)
    }

    @Test("a repair also booked as an expense, inside a filed return: neither the service nor the expense is written")
    @MainActor func repairExpenseIntoFiledQuarter() async throws {
        let (filed, period) = Self.filedToday()
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "settings": filed]) { shop, url in
            await shop.addServiceEntry(machineId: "M1", date: Date(), note: "New nozzle", cost: 60, alsoAnExpense: true)
            #expect(shop.writeProblem == shop.words.callIt("maint.add_filed", ["period": .string(period)]))
            let (_, root) = try StoreWriter.readBook(url)
            if case .array(let log)? = root[ServiceLogEdit.collection] { #expect(log.isEmpty, "the service was logged") }
            let none = try Self.expenseRows(url)
            #expect(none.isEmpty)
            // Without the expense the work is logged, as the desktop's sentence says.
            await shop.addServiceEntry(machineId: "M1", date: Date(), note: "New nozzle", cost: 60, alsoAnExpense: false)
            #expect(shop.writeProblem == nil)
            let (_, after) = try StoreWriter.readBook(url)
            guard case .array(let logged)? = after[ServiceLogEdit.collection] else { Issue.record("no service log"); return }
            #expect(logged.count == 1)
        }
    }

    @Test("a delivery received inside a filed return: refused whole, nothing received, nothing booked")
    @MainActor func receiveIntoFiledQuarter() async throws {
        let (filed, period) = Self.filedToday()
        let po = PurchaseOrderTests.order("PO-1", qty: 1000)
        let spool: JSONValue = .object(["id": .string("sp-1"), "weight": .number(200), "usageHistory": .array([])])
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([]), "purchaseOrders": .array([po]),
                                "inventory": .array([spool]), "settings": filed]) { shop, url in
            let said = await shop.receiveGoods("PO-1", quantity: 1000, notes: "box")
            #expect(said == shop.words.callIt("po.receive_filed", ["period": .string(period)]))
            let (_, root) = try StoreWriter.readBook(url)
            #expect(root["purchaseOrders"] == .array([po]), "the order moved")
            #expect(root["inventory"] == .array([spool]), "the spool was restocked")
            let none = try Self.expenseRows(url)
            #expect(none.isEmpty)
        }
    }

    @Test("a recurring expense's Add inside a filed return is refused; Skip still moves it on")
    @MainActor func recurringAddIntoFiledQuarter() async throws {
        let (filed, period) = Self.filedToday()
        let rent: JSONValue = .object(["id": .string("EXP-R"), "date": .string("2025-01-05"), "amount": .number(900),
                                       "category": .string("rent"), "recurring": .string("monthly"),
                                       "nextDue": .string("2025-02-05")])
        try await withPerfBook(["printFiles": .array([]), "expenses": .array([rent]), "settings": filed]) { shop, url in
            await shop.answerRecurring("EXP-R", add: true)
            #expect(shop.spendProblem == shop.words.callIt("exp.add_filed", ["period": .string(period)]))
            let held = try Self.expenseRows(url)
            #expect(held == [rent], "the copy landed, or the original moved")
            await shop.answerRecurring("EXP-R", add: false)
            #expect(shop.spendProblem == nil)
            let skipped = try Self.expenseRows(url)
            #expect(skipped.count == 1, "a skip adds nothing")
            #expect(skipped != [rent], "the skip did not move the cycle on")
        }
    }
}

/// The Mac has no expense editor and no expense delete. The one write that
/// touches an expense row besides adding one — a job's delete — only unlinks
/// it (`orderId` cleared), which moves no money, so a filed return does not
/// stop it (lib/expense-book.js editExpense refuses only date, amount, VAT
/// or category).
@MainActor
struct ExpenseFiledJobDeleteTests {
    @Test("deleting a job whose expense is in a filed return still unlinks it, and the money stays")
    func unlinkInsideFiled() async throws {
        var book = DeleteJobsAndCustomersTests.book()
        let filed: JSONValue = .object(["enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
                                        "vatFiledPeriods": .array([.object(["period": .string("2026-Q3")])])])
        book["settings"] = filed
        book["expenses"] = .array([.object(["id": .string("E1"), "orderId": .string("QUO-2026-0001"),
                                            "amount": .number(25), "date": .string("2026-08-10")])])
        let url = try DeleteJobsAndCustomersTests.scratch(book)
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let out = try await DeleteJobsAndCustomersTests.deleteJobs(["QUO-2026-0001"], at: url)
        #expect(out.deletedIds == ["QUO-2026-0001"])
        let after = try DeleteJobsAndCustomersTests.onDisk(url)
        let e1 = try #require(MoveJobTests.row(after, "expenses", "E1"))
        #expect(e1["orderId"] == .null)
        #expect(e1["amount"] == .number(25))
        #expect(e1["date"] == .string("2026-08-10"))
        // And the rule agrees: that edit moves no money.
        let before: JSONValue = .object(["id": .string("E1"), "orderId": .string("QUO-2026-0001"), "category": .string("materials"),
                                         "amount": .number(25), "date": .string("2026-08-10")])
        let unlinked = ExpenseRefusals.edit(expense: before,
                                            input: .object(["amount": .number(25), "date": .string("2026-08-10"),
                                                            "category": .string("materials"), "orderId": .string("")]),
                                            settings: filed, settingsLoaded: nil, expenses: [before])
        #expect(unlinked == nil, "the rule refuses an unlink: \(String(describing: unlinked))")
    }
}

/// A refusal is not kept against the Idempotency-Key: the phone keeps its key,
/// and a kept 409 would answer the same draft for 48 h after the owner fixed
/// the cause (the desktop's `idempotencyDontKeep`, #3006 read).
@MainActor
struct ExpenseRefusalNotKeptTests {
    typealias Bench = LanServerTests.Bench

    static func keyed(_ key: String) -> LanServer.Request {
        LanServer.Request(method: "POST", path: "/api/expense", query: [:],
                          headers: ["idempotency-key": key, "x-khayt-pin": "1"], body: Data(#"{"amount":1}"#.utf8),
                          remote: "127.0.0.1")
    }

    @Test("a refusal the route marks is asked again on the retry; an ordinary answer is replayed")
    func notKept() async throws {
        let bench = try await Bench(rest: true)
        defer { bench.stop() }
        var runs = 0
        let refusal = { () async -> LanServer.Response in
            runs += 1
            var r = LanServer.Response.json(409, #"{"error":"expense_refused","reason":"filed_period"}"#)
            r.headers[LanServer.notKeptHeader] = "1"
            return r
        }
        let first = await bench.server.once(Self.keyed("exp-0001"), path: "/api/expense", refusal)
        let again = await bench.server.once(Self.keyed("exp-0001"), path: "/api/expense", refusal)
        #expect(runs == 2, "the refusal was replayed from the key instead of asked again")
        #expect(first.headers[LanServer.notKeptHeader] == nil, "the marker left the server")
        #expect(again.headers["Idempotency-Replayed"] == nil)

        var plain = 0
        let conflict = { () async -> LanServer.Response in
            plain += 1
            return LanServer.Response.json(409, #"{"error":"other"}"#)
        }
        _ = await bench.server.once(Self.keyed("exp-0002"), path: "/api/expense", conflict)
        let replayed = await bench.server.once(Self.keyed("exp-0002"), path: "/api/expense", conflict)
        #expect(plain == 1, "an unmarked answer is kept, as before")
        #expect(replayed.headers["Idempotency-Replayed"] == "true")

        // No key at all: nothing to keep, and the marker still never leaves.
        let bare = LanServer.Request(method: "POST", path: "/api/expense", query: [:], headers: ["x-khayt-pin": "1"],
                                     body: Data(#"{"amount":1}"#.utf8), remote: "127.0.0.1")
        let unkeyed = await bench.server.once(bare, path: "/api/expense", refusal)
        #expect(unkeyed.status == 409)
        #expect(unkeyed.headers[LanServer.notKeptHeader] == nil, "the marker left the server without a key")
    }
}

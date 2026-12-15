import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Money carried from a voided invoice onto another job (#2981) counts only
/// when the shared rule is handed the whole book (`ctx.orders`). Without it
/// the carry counts 0 and the job over-asks. Every place the phone reads or
/// takes money passes the book: Who owes, a customer's page, Home's Owed, the
/// payment sheet, and recording a payment.
final class CarryBookTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "carry-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        CompanionBook.editsRefused = nil
        // V was voided after 30 was paid; N, the new invoice for the same
        // customer, carries those 30. N bills 100, so 70 is left in cash.
        let voided: JSONValue = .object([
            "id": .string("V"), "status": .string("delivered"), "date": .string("2026-09-10"), "project": .string("V"),
            "price": .number(100), "paidAmount": .number(30), "priority": .bool(false), "currency": .string("SAR"),
            "clientId": .string("C-1"), "client": .string("Noura"), "voidedAt": .string("2026-09-12T10:00:00.000Z"),
        ])
        let carrying: JSONValue = .object([
            "id": .string("N"), "status": .string("pending"), "date": .string("2026-09-12"), "project": .string("N"),
            "price": .number(100), "paidAmount": .number(0), "priority": .bool(false), "currency": .string("SAR"),
            "clientId": .string("C-1"), "client": .string("Noura"),
            "carriedFrom": .object(["jobId": .string("V"), "amount": .number(30), "currency": .string("SAR"),
                                    "id": .string("c-1"), "at": .string("2026-09-12T10:05:00.000Z")]),
        ])
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([voided, carrying]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Noura")])]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    /// Who owes hands the rule only the jobs that can owe; the voided job the
    /// carry points at is not one of them, so the book must come separately.
    func testWhoOwesCountsTheCarry() async throws {
        let owing = try await BookReader(book: book).owing()
        XCTAssertEqual(owing.map(\.id), ["N"])
        XCTAssertEqual(owing.first?.owed ?? 0, 70, accuracy: 0.001)
    }

    func testTheCustomersPageCountsTheCarry() async throws {
        let page = try await BookReader(book: book).customer(id: "C-1")
        let job = try XCTUnwrap(page?.openJobs.first { $0.id == "N" })
        XCTAssertEqual(job.owed, 70, accuracy: 0.001)
    }

    func testHomesOwedCountsTheCarry() async throws {
        let pulse = try await BookReader(book: book).pulse(now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!)
        XCTAssertEqual(pulse.owed, 70, accuracy: 0.001)
    }

    @MainActor
    func testThePaymentSheetAsksForWhatIsLeftInCash() async throws {
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        let read = await api.paymentState(orderId: "N")
        let state = try XCTUnwrap(read)
        XCTAssertEqual(state.cashDue, 70, accuracy: 0.001)
        XCTAssertEqual(state.owed, 70, accuracy: 0.001)
    }

    /// Paying the 70 in hand settles the job: without the book the rule saw
    /// 100 due and filed it as part-paid.
    func testPayingWhatIsLeftSettlesTheJob() async throws {
        let reader = BookReader(book: book)
        let engine = try await reader.sharedEngine()
        try await BookWriter(book: book).recordPayment(orderId: "N", totalPaid: 70, method: "cash", engine: engine,
                                                       now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!)
        guard case .array(let rows)? = try book.read()["printLog"],
              case .object(let n)? = rows.first(where: { if case .object(let o) = $0 { return o["id"] == .string("N") }; return false })
        else { return XCTFail("N is gone") }
        XCTAssertEqual(n["paymentStatus"], .string("paid"), "\(String(describing: n["paymentStatus"]))")
    }

    /// #2981 read: a 500 job a carry already covers by 300 pre-fills 200, and
    /// recording that 200 settles it and leaves the carry where it was —
    /// before, the sheet asked for 500 and recording it took the money twice.
    @MainActor
    func testAJobThreeHundredCarriedPreFillsAndRecordsTwoHundred() async throws {
        try book.edit(.test) { store in
            guard case .array(var rows)? = store["printLog"] else { return }
            for i in rows.indices {
                guard case .object(var o) = rows[i] else { continue }
                if o["id"] == .string("V") { o["paidAmount"] = .number(300); o["price"] = .number(500) }
                if o["id"] == .string("N") {
                    o["price"] = .number(500)
                    o["carriedFrom"] = .object(["jobId": .string("V"), "amount": .number(300), "currency": .string("SAR"),
                                                "id": .string("c-1"), "at": .string("2026-09-12T10:05:00.000Z")])
                }
                rows[i] = .object(o)
            }
            store["printLog"] = .array(rows)
        }
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        let before = await api.paymentState(orderId: "N")
        let state = try XCTUnwrap(before)
        XCTAssertEqual(state.cashDue, 200, accuracy: 0.001, "what the sheet pre-fills")

        // A client with no Mac and no cloud sign-in marks the book read-only
        // (`CompanionBook.editsRefused`); this test records as the owner.
        CompanionBook.editsRefused = nil
        let engine = try await BookReader(book: book).sharedEngine()
        try await BookWriter(book: book).recordPayment(orderId: "N", totalPaid: state.cashDue, method: "cash", engine: engine,
                                                       now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!)
        guard case .array(let rows)? = try book.read()["printLog"],
              case .object(let n)? = rows.first(where: { if case .object(let o) = $0 { return o["id"] == .string("N") }; return false })
        else { return XCTFail("N is gone") }
        XCTAssertEqual(n["paymentStatus"], .string("paid"))
        XCTAssertEqual(n["paidAmount"], .number(200), "the cash taken, not the carry again")
        guard case .object(let carry)? = n["carriedFrom"] else { return XCTFail("recording undid the carry") }
        XCTAssertEqual(carry["amount"], .number(300))
        let read = await api.paymentState(orderId: "N")
        let after = try XCTUnwrap(read)
        XCTAssertEqual(after.owed, 0, accuracy: 0.001)
    }

    /// A void keeps what was paid before it (`paidAtVoid`, #2981): the phone
    /// rewrites jobs as their whole raw record, so a key it does not know
    /// survives every write. Dropping it would lose money owed back.
    func testAPaidAtVoidSurvivesThePhonesWrites() async throws {
        let kept: JSONValue = .number(30)
        // And the carry log (`carriesRemoved`, journal-append-only): every
        // carry taken off, appended and never rewritten. The phone writes
        // none, and must keep the Mac's through its own writes.
        let removedLog: JSONValue = .array([.object([
            "jobId": .string("V"), "amount": .number(10), "currency": .string("SAR"), "id": .string("CR-1"),
            "at": .string("2026-09-10T09:00:00.000Z"), "removedAt": .string("2026-09-12T09:00:00.000Z"),
        ])])
        try book.edit(.test) { store in
            guard case .array(var rows)? = store["printLog"] else { return }
            for i in rows.indices {
                guard case .object(var o) = rows[i] else { continue }
                o["paidAtVoid"] = kept   // V as a void writes it; N to prove a rewrite keeps it
                o["carriesRemoved"] = removedLog
                rows[i] = .object(o)
            }
            store["printLog"] = .array(rows)
        }
        let engine = try await BookReader(book: book).sharedEngine()
        let writer = BookWriter(book: book)
        let now = ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!
        try await writer.recordPayment(orderId: "N", totalPaid: 20, method: "cash", engine: engine, now: now)
        _ = try await writer.setOrderStatus(orderId: "N", to: "printing", engine: engine, now: now)
        try writer.assignMachine(orderId: "N", machineId: nil, machines: [])

        guard case .array(let rows)? = try book.read()["printLog"] else { return XCTFail("no printLog") }
        for case .object(let o) in rows {
            XCTAssertEqual(o["paidAtVoid"], kept, "\(String(describing: o["id"])) lost paidAtVoid")
            XCTAssertEqual(o["carriesRemoved"], removedLog, "\(String(describing: o["id"])) lost carriesRemoved")
        }
        guard case .object(let n)? = rows.first(where: { if case .object(let o) = $0 { return o["id"] == .string("N") }; return false })
        else { return XCTFail("N is gone") }
        XCTAssertEqual(n["status"], .string("printing"), "the move happened")
        XCTAssertEqual(n["paidAmount"], .number(20), "the payment happened")
    }
}

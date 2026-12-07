import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job worked to the fils (#3122: `moneyDigits: 3`, a BHD/KWD/OMR job) is
/// invoiced and credited at three digits on the phone: the invoice's figures,
/// and a credit note for the whole of it, which leaves nothing owing.
final class ThreeDigitPaperTests: XCTestCase {
    private static let sharedEngine = Result { try KhaytEngine() }

    private func bhdJob(_ extra: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var o: [String: JSONValue] = ["id": .string("B-1"), "status": .string("completed"), "project": .string("Bracket"),
                                      "date": .string("2026-12-01"), "price": .number(12.345), "currency": .string("BHD"),
                                      "moneyDigits": .number(3), "invoiceNumber": .string("INV-2026-0007"), "rev": .number(1)]
        for (k, v) in extra { o[k] = v }
        return o
    }

    func testTheJobsDigits() {
        XCTAssertEqual(BookReader.orderDigits(bhdJob()), 3)
        XCTAssertEqual(BookReader.orderDigits(["moneyDigits": .number(2)]), 2)
        XCTAssertEqual(BookReader.orderDigits([:]), 2)
        XCTAssertEqual(BookReader.orderDigits(["invoiceTax": .object(["digits": .number(3)])]), 3)
        XCTAssertEqual(BookReader.amount(12.345, digits: 3), "12.345")
        XCTAssertEqual(BookReader.amount(12.345), "12.35", "two, as before, by default")
    }

    func testAThreeDigitInvoiceStatesItsFils() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "bhd-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["bizEn": .string("Ward"), "currency": .string("BHD"),
                                                     "enableVat": .bool(true), "vatRate": .number(10)]),
                                "printLog": .array([.object(bhdJob())]), "clients": .array([])], scope: nil)
        switch try await BookReader(book: book).invoice(orderId: "B-1", language: "en") {
        case .paper(let doc, _):
            XCTAssertTrue(doc.html.contains("12.345"), "the total to the fils")
            XCTAssertFalse(doc.html.contains("12.35<") || doc.html.contains("12.35 "), "not rounded to two")
        case .refused(let why):
            XCTFail("refused: \(why)")
        }
    }

    /// Fable's #3136 finding: a BHD 12.345 job credited in full made a 12.35
    /// note (A/R −0.005). With the job's digits the note is 12.345, and
    /// nothing is left to credit.
    func testAFullCreditAtThreeDigitsLeavesNothing() async throws {
        let engine = try Self.sharedEngine.get()
        let job: JSONValue = .object(bhdJob())
        XCTAssertEqual(try await engine.creditRoom(job, digits: 3), 12.345)
        let out = try await engine.creditNote(job, amount: 12.345, reason: "", now: Date(), id: "CN-1",
                                              year: 2026, digits: 3)
        XCTAssertTrue(out.ok)
        guard case .object(let n)? = out.note else { return XCTFail("no note") }
        XCTAssertEqual(n["amount"], .number(12.345))
        XCTAssertNotNil(out.number, "numbered: a fils of room is room")
        XCTAssertEqual(try await engine.creditRoom(out.order, digits: 3), 0)
        // Without digits, as before: two.
        XCTAssertEqual(try await engine.creditRoom(job), 12.35)
    }
}

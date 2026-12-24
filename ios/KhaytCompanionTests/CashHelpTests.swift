import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The cash lines on Record payment: a counting help. The sums are KhaytCore's `CashChange`
/// (`test/fixtures/cash-change-vectors.json`); here is what the sheet does with them.
final class CashHelpTests: XCTestCase {

    private func state(owed: Double = 60, paid: Double = 60, places: Int = 2) -> BookWriter.PaymentState {
        BookWriter.PaymentState(billed: owed + paid, cashDue: owed + paid, paid: paid, places: places)
    }

    private func help(_ received: String, _ payment: Double?, _ state: BookWriter.PaymentState? = nil,
                      manager: Bool = false) -> RecordPaymentSheet.CashHelp {
        RecordPaymentSheet.cashHelp(received: received, payment: payment, state: state ?? self.state(), receivedNow: manager)
    }

    func testTheChange() {
        XCTAssertEqual(help("50", 40), .change(10))
        XCTAssertEqual(help("40", 40), .change(0), "exact cash is said, not left empty")
        XCTAssertEqual(help("٥٠", 40), .change(10), "Arabic digits")
        XCTAssertEqual(help("30", 40), .short(10))
        XCTAssertEqual(help("0", 40), .short(40), "a typed zero is not an empty box")
    }

    func testNothingIsSaidUntilBothAreTyped() {
        XCTAssertEqual(help("", 40), .nothing)
        XCTAssertEqual(help("  ", 40), .nothing)
        XCTAssertEqual(help("50", nil), .nothing)
    }

    func testAFigureThatCannotBeUsedIsSaid() {
        XCTAssertEqual(help("5o", 40), .unreadable)
        XCTAssertEqual(help("-5", 40), .unreadable)
        XCTAssertEqual(help("1000000000000000", 40), .unreadable, "too large is said, never cut off")
    }

    /// Above what is owed, the owner's Save is off and says why: no change beside it. A manager's
    /// payment goes to the computer, which decides, so the change is still counted.
    func testAboveWhatIsOwed() {
        XCTAssertEqual(help("100", 80), .nothing)
        XCTAssertEqual(help("100", 80, manager: true), .change(20))
    }

    func testTheCurrencysOwnDigits() {
        XCTAssertEqual(help("1", 0.875, state(owed: 0.875, paid: 0, places: 3)), .change(0.125))
        XCTAssertEqual(help("5000", 2000, state(owed: 2151, paid: 0, places: 0)), .change(3000))
    }

    func testAPaymentTooSmallToSaveHasNoChange() {
        XCTAssertEqual(help("50", 0.0004), .nothing)
        XCTAssertEqual(help("50", 0.0004, manager: true), .nothing)
    }

    func testADecimalCommaIsRead() {
        XCTAssertEqual(help("50,5", 40), .change(10.5))
    }

    /// The sheet says what is left on Save's own grid (`owedAfter`). For payments in whole minor
    /// units that is the shared rule's figure; `CashChange` counts coins, so below them it rounds.
    func testWhatIsLeftIsTheSharedRules() {
        for (places, unit) in [(0, 1.0), (2, 0.01), (3, 0.001)] {
            for owed in stride(from: 0, through: 2000, by: 137) {
                for paying in stride(from: 1, through: 2100, by: 89) {
                    let s = state(owed: Double(owed) * unit, paid: 0, places: places)
                    let payment = Double(paying) * unit
                    guard let shared = CashChange.of(owed: s.owed, payment: payment, received: nil, places: places) else {
                        return XCTFail("no answer for \(owed) \(paying)")
                    }
                    XCTAssertEqual(max(0, s.owedAfter(payment)), shared.left, accuracy: 1e-9, "\(places): \(owed) - \(paying)")
                    XCTAssertEqual(max(0, -s.owedAfter(payment)), shared.over, accuracy: 1e-9, "\(places): \(owed) - \(paying)")
                }
            }
        }
    }

    /// Received and change never reach a write: the sheet's saving code does not name them.
    func testReceivedIsNeverSaved() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/RecordPaymentSheet.swift")
        let code = try String(contentsOf: url, encoding: .utf8)
        let from = try XCTUnwrap(code.range(of: "    private func save() async {")).lowerBound
        let to = try XCTUnwrap(code.range(of: "    private func sheetLink(")).lowerBound
        let writes = code[from..<to]
        XCTAssertNil(writes.range(of: #"\breceived\b"#, options: .regularExpression))
        XCTAssertFalse(writes.contains("cashHelp"))
        let guarded = try XCTUnwrap(code.split(separator: "\n").first { $0.contains(".guardsUnsavedChanges(") })
        XCTAssertFalse(guarded.contains("received"))
    }
}

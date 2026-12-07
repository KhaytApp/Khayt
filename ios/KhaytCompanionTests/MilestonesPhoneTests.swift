import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Milestones on the phone (parity 5a, frame 397:2): written to the book by
/// KhaytCore's rules, kept as edits for the Mac, and each asked for with its
/// own proforma, stamped first.
@MainActor
final class MilestonesPhoneTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var saved: (String, String, Bool, Bool, Bool, String?)?
    private var settings: ConnectionSettings!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "ms-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["shopName": .string("Ward Signs"), "currency": .string("SAR")]),
            "printLog": .array([.object([
                "id": .string("J-1"), "status": .string("printing"), "project": .string("Signage set"),
                "client": .string("Acme"), "date": .string("2026-12-01"), "price": .number(2400), "rev": .number(3),
            ])]),
            "clients": .array([]),
        ], scope: nil)
        try book.markSynced(try book.read())
        let s = ConnectionSettings()
        saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = true; s.pairedByCode = false; s.deviceRole = nil
        settings = s
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient { KhaytAPIClient(settings: settings, book: book) }

    func testAddDueStampAndRemoveAreEditsForTheMac() async throws {
        let api = client()
        XCTAssertTrue(api.mayEditMilestones(settings))
        let added = await api.addMilestone(orderId: "J-1", label: "Deposit", percentage: 30, amount: 720)
        XCTAssertTrue(added)
        let blank = await api.addMilestone(orderId: "J-1", label: "  ", percentage: 30, amount: 720)
        XCTAssertFalse(blank, "a label is needed")
        var now = api.milestones(orderId: "J-1")
        XCTAssertEqual(now.price, 2400)
        XCTAssertEqual(now.rows.map(\.label), ["Deposit"])
        XCTAssertEqual(now.rows.first?.amount, 720)
        let id = try XCTUnwrap(now.rows.first?.id)
        let due = try XCTUnwrap(BookDayText.date("2026-12-15"))
        let dated = await api.setMilestoneDue(orderId: "J-1", milestone: id, day: due)
        XCTAssertTrue(dated)
        XCTAssertEqual(api.milestones(orderId: "J-1").rows.first?.dueDate, "2026-12-15")
        // Asked for: stamped first, then the paper at the part's amount.
        guard case .paper(let doc, let filename) = await api.milestoneProforma(orderId: "J-1", milestone: id) else {
            return XCTFail("no paper")
        }
        XCTAssertTrue(filename.hasSuffix("-Deposit.pdf"), filename)
        XCTAssertTrue(doc.html.contains("720"), "the part's amount")
        now = api.milestones(orderId: "J-1")
        XCTAssertEqual(now.rows.first?.issuedAt, BookWriter.localDay(Date()))
        // Removing a part that was asked for warns, naming the day.
        let row = try XCTUnwrap(now.rows.first)
        XCTAssertEqual(MilestoneDetail.removeWarning(row),
                       L10n.format("milestones.remove.warn", BookDayText.shown(row.issuedAt ?? "")))
        let removed = await api.removeMilestone(orderId: "J-1", milestone: id)
        XCTAssertTrue(removed)
        XCTAssertTrue(api.milestones(orderId: "J-1").rows.isEmpty)
        // Every change is a stamped edit waiting for the Mac.
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let job) = rows[0],
              case .number(let rev)? = job["rev"] else { return XCTFail() }
        XCTAssertGreaterThan(rev, 3)
        let pending = try await BookReader(book: book).pendingChanges()
        XCTAssertEqual(pending?.count, 1)
    }

    func testANewPartNeverAskedForHasNoWarning() {
        let row = Milestone(id: "MS-a", label: "Deposit", percentage: 30, amount: 720)
        XCTAssertNil(MilestoneDetail.removeWarning(row))
        XCTAssertEqual(MilestonesSheet.sub(row), MilestonesSheet.percent(30) + " · " + L10n.tr("milestones.not_asked"))
    }

    func testAProformaForAnUnknownMilestoneIsRefused() async throws {
        let reader = BookReader(book: book)
        guard case .refused = try await reader.invoice(orderId: "J-1", language: "en", proforma: true, milestone: "MS-none") else {
            return XCTFail("an unknown milestone has no paper")
        }
    }

    func testBookDaysShowGregorian() {
        let shown = BookDayText.shown("2026-12-15")
        XCTAssertTrue(shown.contains("2026"), shown)
        XCTAssertEqual(BookDayText.shown("not a day"), "not a day")
    }
}

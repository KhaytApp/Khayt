import XCTest
import KhaytCore
@testable import KhaytCompanion

/// "Not licensed for sale" on a job's page: the Mac's `ModelLicence.saleProblems`,
/// on the job's parts and the phone's library copy.
final class LicenceNoteTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!
    private let now = ISO8601DateFormatter().date(from: "2026-10-30T09:00:00Z")!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "licence-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: SampleShop.book(now: now), scope: SampleShop.scope(now: now))
        try book.replaceLibrary(SampleShop.library())
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    func testTheCopyKeepsAModelsLicence() throws {
        let row = JSONValue.object(["id": .string("PF-1"), "name": .string("Dragon"), "licence": .string("cc-by-nc"),
                                    "licenceExpires": .string("2027-01-01"), "thumbnail": .string("x")])
        guard case .object(let o)? = LibraryCopy.slim(row) else { return XCTFail("kept nothing") }
        XCTAssertEqual(o["licence"], .string("cc-by-nc"))
        XCTAssertEqual(o["licenceExpires"], .string("2027-01-01"))
    }

    func testAJobFromModelsThatMayNotBeSoldSaysWhichAndWhy() async {
        let problems = await LibraryCopy.saleProblems(orderId: "S-1045", book: book, now: now)
        XCTAssertEqual(problems.map(\.id), ["PF-sample-terrain", "PF-sample-tile-base"], "in the job's own order")
        XCTAssertEqual(problems.map(\.reason), ["not-commercial", "expired"])
        XCTAssertEqual(problems.last?.until, "2025-12-31")
        XCTAssertEqual(problems.first?.name, "Dungeon terrain tiles")
    }

    /// In an Arabic sentence a bare 2025-12-31 is drawn as 31-12-2025.
    func testTheNameAndTheDateKeepTheirOwnOrder() {
        let p = ModelLicence.SaleProblem(id: "a", name: "قاعدة", licence: "x", reason: "expired", until: "2025-12-31")
        XCTAssertTrue(LicenceNote.line(p).contains("\u{2066}2025-12-31\u{2069}"))
        XCTAssertTrue(LicenceNote.line(p).contains("\u{2068}قاعدة\u{2069}"))
    }

    /// The held job's new due date is said as a day, never as the book's text.
    func testAnExtendedDueDateIsSaidAsADay() throws {
        let notice = try JSONDecoder().decode(Notice.self, from: Data(#"{"code":"due_extended","params":{"days":3,"date":"2025-12-31"}}"#.utf8))
        let said = BookWriter.sentence(for: notice)
        XCTAssertFalse(said.contains("2025-12-31"), said)
        XCTAssertTrue(said.contains("2025"), said)
    }

    private func nothing(_ orderId: String, _ why: String = "", line: UInt = #line) async {
        let problems = await LibraryCopy.saleProblems(orderId: orderId, book: book, now: now)
        XCTAssertTrue(problems.isEmpty, why, line: line)
    }

    func testUnknownIsNotNo() async throws {
        await nothing("S-1044",
                      "a job with no model behind it")
        await nothing("nope")
        try FileManager.default.removeItem(at: book.libraryURL)
        await nothing("S-1045",
                      "no library copy (Wi-Fi only): nothing is known, so nothing is said")
    }

    func testABoughtLicenceIsGoodUntilItsLastDay() async {
        let day = ISO8601DateFormatter().date(from: "2025-12-31T09:00:00Z")!
        let left = await LibraryCopy.saleProblems(orderId: "S-1045", book: book, now: day)
        XCTAssertEqual(left.map(\.reason),
                       ["not-commercial"])
    }

    /// A copy cut before it kept licences would never learn them from changes
    /// alone: under the old name it does not count, so the next pull is whole.
    func testACopyFromBeforeLicencesIsTakenAgain() throws {
        try FileManager.default.removeItem(at: book.libraryURL)
        let old = dir.appending(path: "library.json")
        try Data("[]".utf8).write(to: old)
        XCTAssertFalse(book.hasLibrary, "the old copy does not hold licences")
        try book.replaceLibrary(SampleShop.library())
        XCTAssertTrue(book.hasLibrary)
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path), "and is cleared when the new one is written")
    }
}

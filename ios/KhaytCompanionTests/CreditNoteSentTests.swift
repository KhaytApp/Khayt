import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A credit note shared as a PDF has left the shop: stamped `sentAt`, once,
/// so it is never renumbered (#3075's rule, as the Mac and the desktop).
@MainActor
final class CreditNoteSentTests: XCTestCase {
    func testSharingACreditNoteStampsItSentOnce() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "cn-sent-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object([:]), "printLog": .array([.object([
            "id": .string("J-1"), "rev": .number(1),
            "creditNotes": .array([.object(["id": .string("CN-a"), "number": .string("CN-2026-0001")])]),
        ])])], scope: nil)
        let s = ConnectionSettings()
        let saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        defer { (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved }
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = true; s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, book: book)
        let t = ISO8601DateFormatter().date(from: "2026-12-06T10:00:00Z")!
        api.markCreditNoteSent(orderId: "J-1", noteId: "CN-a", now: t)
        api.markCreditNoteSent(orderId: "J-1", noteId: "CN-a", now: t.addingTimeInterval(3600))
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let job) = rows[0],
              case .array(let notes)? = job["creditNotes"], case .object(let note) = notes[0] else { return XCTFail() }
        XCTAssertEqual(note["sentAt"], .string(StoreWriter.iso(t)), "the first share, kept")
        XCTAssertEqual(note["number"], .string("CN-2026-0001"))
    }

    /// Opening a credit note's paper is not sending it (release review Dec 7):
    /// the PDF is made as the page opens, so stamping there marked every note
    /// only looked at as sent, and the #3086 duplicate rule could never give
    /// an offline-numbered note a new number. Only a share the sheet reports
    /// completed stamps it.
    func testOnlyACompletedShareStampsTheNote() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Views/InvoicePage.swift"), encoding: .utf8)
        // makeFile's body: up to the next declaration in the file.
        let start = try XCTUnwrap(src.range(of: "private func makeFile()")).upperBound
        let end = src.range(of: "\n/// ", range: start..<src.endIndex)?.lowerBound ?? src.endIndex
        let body = String(src[start..<end])
        XCTAssertTrue(body.contains("pdfFile()"), "the slice is makeFile's body")
        XCTAssertFalse(body.contains("onShare"), "making the PDF does not mark the note sent")
        XCTAssertEqual(src.components(separatedBy: "onShare?()").count - 1, 1, "one caller only")
        let caller = try XCTUnwrap(src.range(of: "onShare?()")).lowerBound
        let before = src.index(caller, offsetBy: -40, limitedBy: src.startIndex) ?? src.startIndex
        XCTAssertTrue(src[before..<caller].contains("completed"),
                      "and that caller is the share sheet's completed answer")
    }
}


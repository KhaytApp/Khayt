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
}

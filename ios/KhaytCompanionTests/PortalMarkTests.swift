import XCTest
import KhaytCore
@testable import KhaytCompanion

/// An edit on the phone tells the computer to publish a customer's page again:
/// through Khayt Cloud nothing else did, and the page went on asking for a
/// balance that was paid (Dec 24).
@MainActor
final class PortalMarkTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "portal-mark-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private static let page: [String: JSONValue] = ["cloudPublished": .bool(true), "trackingToken": .string("tok1")]

    private func book(_ extra: [String: JSONValue]) throws -> CompanionBook {
        let job: [String: JSONValue] = ["id": .string("J"), "project": .string("Lantern"), "status": .string("pending"), "price": .number(100),
                                        "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "date": .string("2026-12-20")]
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]),
                                "printLog": .array([.object(job.merging(extra) { $1 }),
                                                    .object(["id": .string("K")].merging(Self.page) { $1 })])], scope: nil)
        return book
    }

    private func row(_ book: CompanionBook, _ id: String = "J") throws -> [String: JSONValue] {
        try XCTUnwrap(ImportHold.row(try book.read(), "printLog/" + id))
    }

    private func edit(_ book: CompanionBook, _ kind: BookEdit.Kind, _ fields: [String: JSONValue]) throws {
        try book.updateRecord(BookEdit(kind, "J"), collection: "printLog", id: "J") { $0.merge(fields) { $1 } }
    }

    func testWhatThePageShowsOwesIt() throws {
        let edits: [(BookEdit.Kind, [String: JSONValue])] = [
            (.payment, ["paidAmount": .number(100), "paymentStatus": .string("paid")]),
            (.payment, ["paidAmount": .number(40), "paymentStatus": .string("partial")]),
            (.moveJob, ["status": .string("printing")]), (.editJob, ["price": .number(120)]),
            (.editJob, ["dueDate": .string("2026-12-31")]), (.ship, ["carrier": .string("SMSA")]),
        ]
        for (kind, fields) in edits {
            let book = try book(Self.page.merging(["portalRepublishTries": .number(2)]) { $1 })
            try edit(book, kind, fields)
            let after = try row(book)
            XCTAssertEqual(after["portalRepublishOwed"], .bool(true), "\(fields)")
            XCTAssertEqual(after["portalRepublishTries"], .number(2), "the computer's own field")
            XCTAssertNil(try row(book, "K")["portalRepublishOwed"], "another published job is left alone")
        }
    }

    /// A note for the shop alone, a job with no page, and an edit that changed nothing.
    func testWhatThePageDoesNotShowOwesNothing() throws {
        var book = try book(Self.page)
        try edit(book, .editJob, ["notes": .string("call first"), "priority": .string("rush")])
        try edit(book, .assignMachine, ["machineId": .string("M-1"), "machine": .string("X1C")])
        XCTAssertNil(try row(book)["portalRepublishOwed"])
        let before = try row(book)
        try edit(book, .editJob, ["price": .number(100)])
        XCTAssertEqual(try row(book), before)
        for none in [["trackingToken": JSONValue.string("tok1")], ["cloudPublished": .bool(false), "trackingToken": .string("tok1")],
                     ["cloudPublished": .bool(true), "trackingToken": .string("")]] {
            book = try self.book(none)
            try edit(book, .payment, ["paidAmount": .number(100)])
            XCTAssertNil(try row(book)["portalRepublishOwed"], "\(none)")
        }
    }

    /// An edit written as a swap (a void put back, a failed inspection) is marked too; a pull is not a person's edit.
    func testASwapIsMarkedAndAPullIsNot() throws {
        for persons in [true, false] {
            let book = try book(Self.page)
            let local = try book.read()
            var next = local
            guard case .array(var rows)? = next["printLog"], case .object(var job) = rows[0] else { return XCTFail("a job") }
            job["status"] = .string("cancelled"); rows[0] = .object(job); next["printLog"] = .array(rows)
            let done = try persons ? book.swap(from: local, to: next, as: BookEdit(.voidUndone, "J")) : book.swap(from: local, to: next)
            XCTAssertTrue(done)
            XCTAssertEqual(try row(book)["portalRepublishOwed"], persons ? .bool(true) : nil)
        }
    }

    func testItWasntPaidOwesThePage() async throws {
        let book = try book(Self.page.merging(["storePaidUnknown": .bool(true)]) { $1 })
        try await KhaytAPIClient(settings: ConnectionSettings(), book: book).storeNotPaid(orderId: "J")
        let after = try row(book)
        XCTAssertNil(after["storePaidUnknown"])
        XCTAssertEqual(after["portalRepublishOwed"], .bool(true))
    }
}

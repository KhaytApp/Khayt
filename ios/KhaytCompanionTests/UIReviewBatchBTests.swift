import XCTest
@testable import KhaytCompanion

/// UI review Dec 13, batch (b): a move waits under Undo, a jump is asked, a
/// failed first copy is said, and the words exist in every language.
@MainActor
final class UIReviewBatchBTests: XCTestCase {
    private let p = DeferredMove.Pending(orderId: "O-1", reference: "J-1042", to: "printing")

    func testAMoveIsNotWrittenUntilTheToastGoes() async throws {
        let moves = DeferredMove()
        moves.delay = .milliseconds(300)
        var written = 0
        await moves.start(p) { written += 1 }
        XCTAssertEqual(moves.pending, p)
        XCTAssertEqual(written, 0, "nothing written while Undo is offered")
        try await Task.sleep(for: .milliseconds(900))
        XCTAssertEqual(written, 1)
        XCTAssertNil(moves.pending)
    }

    func testUndoWritesNothingEver() async throws {
        let moves = DeferredMove()
        moves.delay = .milliseconds(200)
        var written = 0
        await moves.start(p) { written += 1 }
        moves.undo()
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(written, 0)
        XCTAssertNil(moves.pending)
        await moves.send()
        XCTAssertEqual(written, 0, "an undone move is not sent on leaving either")
    }

    func testLeavingSendsAtOnceAndOnlyOnce() async throws {
        let moves = DeferredMove()
        moves.delay = .milliseconds(300)
        var written = 0
        await moves.start(p) { written += 1 }
        await moves.send()
        XCTAssertEqual(written, 1)
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(written, 1, "the timer does not send it again")
    }

    func testASecondMoveSendsTheFirst() async throws {
        let moves = DeferredMove()
        moves.delay = .seconds(30)
        var log: [String] = []
        await moves.start(p) { log.append("first") }
        let q = DeferredMove.Pending(orderId: "O-2", reference: "J-1043", to: "post")
        await moves.start(q) { log.append("second") }
        XCTAssertEqual(log, ["first"])
        XCTAssertEqual(moves.pending, q)
        moves.undo()
    }

    func testTheGate() {
        XCTAssertEqual(DeferredMove.gate(from: "pending", to: "printing"), .undo)
        XCTAssertEqual(DeferredMove.gate(from: "qc", to: "completed"), .undo)
        XCTAssertEqual(DeferredMove.gate(from: "printing", to: "pending"), .ask, "backwards")
        XCTAssertEqual(DeferredMove.gate(from: "pending", to: "completed"), .ask, "a jump")
        XCTAssertEqual(DeferredMove.gate(from: "printing", to: "on_hold"), .ask, "off the track")
        XCTAssertTrue(OrderDetailPage.isBack(from: "printing", to: "pending"))
        XCTAssertFalse(OrderDetailPage.isBack(from: "pending", to: "qc"))
    }

    func testACopyFailureIsSaidButNoBookServedIsNot() {
        XCTAssertNil(PairingView.copyFailureReason(KhaytAPIClient.BookNotServed()), "the Electron desktop serves no book")
        XCTAssertNil(PairingView.copyFailureReason(KhaytAPIError.notConfigured), "a floor phone keeps none")
        XCTAssertEqual(PairingView.copyFailureReason(KhaytAPIError.server("The Mac didn’t answer")), "The Mac didn’t answer")
        XCTAssertEqual(KhaytAPIClient.BookNotServed().localizedDescription,
                       L10n.format("api.request_failed", 404), "said in the old words where it is said")
    }

    func testEveryLanguageHasTheWords() throws {
        let keys = ["move.undo_toast", "move.undo", "move.back_ask", "move.jump_ask", "move.confirm_back", "move.confirm",
                    "pair.not.choose_mac", "pair.copy_failed.title", "pair.copy_failed.body", "pair.copy_failed.retry",
                    "pair.copy_failed.continue", "pulse.swipe_hint"]
        let res = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Resources")
        for loc in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let table = try XCTUnwrap(NSDictionary(contentsOf: res.appending(path: "\(loc).lproj/Localizable.strings"))
                as? [String: String], loc)
            for k in keys {
                let v = try XCTUnwrap(table[k], "\(loc) \(k)")
                if k.contains("_ask") || k == "move.undo_toast" {
                    XCTAssertTrue(v.contains("%1$@") && v.contains("%2$@"), "\(loc) \(k): \(v)")
                }
            }
        }
    }
}

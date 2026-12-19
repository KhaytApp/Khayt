import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The beta.47 pre-release review (Dec 19): two small things found in the
/// Mac's changes since beta.46, held here.
@MainActor
struct Beta47ReviewTests {

    @Test("QC off: the move back to Pending is noted 'QC failed', as the desktop notes it, and one Undo still takes it all back")
    func requeueIsNoted() async throws {
        let engine = try KhaytEngine()
        var root = QcFailOneWriteTests.book()
        let wrote = try await Shop.recordQcFailure(
            in: &root, id: "J1",
            failure: .init(failureType: "warping", severity: "major", reason: "Lifted", weight: 80, inspector: nil),
            next: nil, engine: engine, words: Words(), actor: nil, lastEnds: [:], attempt: nil)
        let job = try #require(MoveJobTests.row(root, "printLog", "J1"))
        #expect(job["status"] == .string("pending"))
        guard case .array(let history)? = job["statusHistory"], case .object(let last)? = history.last else {
            Issue.record("no history line"); return
        }
        #expect(last["status"] == .string("pending"))
        #expect(last["note"] == .string("QC failed"))

        _ = Shop.undoing(wrote.undo, in: &root)
        #expect(MoveJobTests.row(root, "printLog", "J1")?["status"] == .string("qc"), "Undo is not blocked by the note")
    }

    @Test("the note touches only a last line that is the move to Pending")
    func noteOnlyThatLine() {
        var root: [String: JSONValue] = ["printLog": .array([.object([
            "id": .string("J1"), "status": .string("qc"),
            "statusHistory": .array([.object(["status": .string("qc"), "at": .string("2026-12-19T08:00:00Z")])]),
        ])])]
        let before = root
        Shop.noteQcFailedMove(&root, id: "J1")
        #expect(root == before)
        Shop.noteQcFailedMove(&root, id: "nope")
        #expect(root == before)
    }

    @Test("a camera is asked again timed from its answer, not from the ask")
    func timedFromTheAnswer() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let camera = try String(contentsOf: app.appending(path: "Camera.swift"), encoding: .utf8)
        #expect(camera.contains("self.nextAsk[id] = Date().addingTimeInterval("))
        #expect(!camera.contains("self.nextAsk[id] = now.addingTimeInterval("))
    }
}

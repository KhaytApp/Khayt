import Foundation
import Testing
@testable import KhaytApp

/// A camera is asked at the printer's own rate where somebody is looking: 1 s in the live view, 2 s on a
/// card, 5 s when nobody is, a minute when it is paused. A Snapmaker U1 on stock firmware rewrites its
/// still about every 2 s (0.47 fps, measured Dec 18), which is the most any poller can show of it.
@Suite @MainActor
struct CameraRateTests {
    let still = Camera.Frame.picture(Data([1, 2, 3]))

    @Test("live 1 s, on a card 2 s, unseen 5 s, paused a minute")
    func rates() {
        #expect(Camera.interval(after: still, shown: true, live: true) == 1)
        #expect(Camera.interval(after: still, shown: false, live: true) == 1)
        #expect(Camera.interval(after: still, shown: true, live: false) == 2)
        #expect(Camera.interval(after: still, shown: false, live: false) == 5)
        #expect(Camera.interval(after: .waiting, shown: true, live: false) == 2)
        #expect(Camera.interval(after: .failed("unreachable"), shown: true, live: false) == 2)
        #expect(Camera.interval(after: .paused(Data([1])), shown: true, live: true) == 60,
                "a paused camera is not asked faster for being watched; waking it asks at once")
        // The scheduler's tick must keep the live view's second.
        #expect(Camera.tick <= .seconds(Camera.liveEvery) / 2)
    }

    @Test("the live view's count opens and closes, and a second view does not close the first")
    func liveCount() {
        let camera = Camera()
        camera.openLive("m1"); camera.openLive("m1")
        #expect(camera.live["m1"] == 2)
        camera.closeLive("m1")
        #expect(camera.live["m1"] == 1)
        camera.closeLive("m1")
        #expect(camera.live["m1"] == nil)
        camera.closeLive("m1")
        #expect(camera.live["m1"] == nil, "closing a view that is not open changes nothing")
    }

    @Test("a tile going away lowers the on-screen count even when the camera needed no waking")
    func shownCount() {
        let camera = Camera()
        camera.shown["m1"] = 2
        camera.unwatch("m1")
        #expect(camera.shown["m1"] == 1)
        // A camera that needs no waking gives up `watchers` at once; `shown` must not depend on it.
        camera.watchers["m1"] = nil
        camera.unwatch("m1")
        #expect(camera.shown["m1"] == nil)
    }

    @Test("an unchanged still is not set again, and one slow printer holds up nobody else (source)")
    func sweepRules() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/Camera.swift"), encoding: .utf8)
        #expect(src.contains("if self.frames[id] != frame { self.frames[id] = frame }"))
        #expect(src.contains("if inFlight[id] != nil { continue }"))
        #expect(!src.contains("static let every: Duration = .seconds(5)"))
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// What one engine costs to make, on whatever thread makes it (hang plan E: at
/// launch the Mac made TWO, both holding the main thread — `Words.preload`
/// through a semaphore, then `Shop.load`).
struct EngineMakeCostTests {
    @Test("making an engine, timed")
    func makeEngine() throws {
        _ = try KhaytEngine()          // the first pays for loading the bundle from disk
        var times: [Double] = []
        for _ in 0..<3 {
            let t = ContinuousClock.now
            _ = try KhaytEngine()
            let d = ContinuousClock.now - t
            times.append(Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15)
        }
        FileHandle.standardError.write(Data(String(format: "engine: made in %.0f / %.0f / %.0f ms\n",
                                                   times[0], times[1], times[2]).utf8))
    }
}

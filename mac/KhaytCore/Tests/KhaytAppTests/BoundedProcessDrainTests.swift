import Foundation
import Testing
@testable import KhaytApp

/// What a program wrote before it exited is kept, however late the reader is
/// (CI, run 46277413874: bsdtar refused a locked zip and its stderr arrived
/// EMPTY on a loaded runner, past the grace the reader waited for).
/// `@Suite(.serialized)`: one test sets `BoundedProcess.afterChunkForTests`.
@Suite(.serialized)
struct BoundedProcessDrainTests {
    @Test("a read that has the last words in hand when the drain finishes is waited for, not lost")
    func readInFlightIsKept() throws {
        // The window CI hit (run 46396353675), held open: every read pauses
        // between taking its bytes out of the pipe and keeping them, longer
        // than the program takes to exit. Without the wait in `finish`, the
        // stderr came back EMPTY every time.
        BoundedProcess.afterChunkForTests = { usleep(300_000) }
        defer { BoundedProcess.afterChunkForTests = nil }
        for i in 0..<3 {
            let said = try BoundedProcess.run("/bin/sh", ["-c", "printf 'a.stl: Incorrect passphrase' >&2; exit 1"],
                                              timeout: 30, endGrace: 0)
            #expect(said.status == 1)
            #expect(String(decoding: said.stderr, as: UTF8.self) == "a.stl: Incorrect passphrase", "run \(i)")
        }
    }

    @Test("a program's last words are kept even with no grace to wait for them")
    func stderrKeptWithoutGrace() throws {
        for i in 0..<100 {
            let said = try BoundedProcess.run("/bin/sh", ["-c", "printf 'a.stl: Incorrect passphrase' >&2; exit 1"],
                                              timeout: 30, endGrace: 0)
            #expect(said.status == 1)
            #expect(String(decoding: said.stderr, as: UTF8.self) == "a.stl: Incorrect passphrase", "run \(i)")
        }
    }

    @Test("a grandchild holding the pipe open does not hold the run up")
    func grandchildCannotHold() throws {
        let start = ContinuousClock.now
        // The child exits at once; its background grandchild keeps stderr for 20 s.
        let said = try BoundedProcess.run("/bin/sh", ["-c", "printf 'said' >&2; (sleep 20) 2>&2 & exit 0"],
                                          timeout: 30, endGrace: 0)
        #expect(ContinuousClock.now - start < .seconds(10), "the drain waited for the grandchild")
        #expect(String(decoding: said.stderr, as: UTF8.self) == "said")
    }
}

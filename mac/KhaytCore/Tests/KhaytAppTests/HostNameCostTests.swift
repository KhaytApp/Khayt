import Foundation
import Testing
@testable import KhaytApp

/// What asking this Mac's name costs (hang plan E: `whoElseHasIt`, on the main
/// thread at every load, held it 63 samples in the Nov 29 capture).
struct HostNameCostTests {
    static func ms(_ t: ContinuousClock.Instant) -> Double {
        let d = ContinuousClock.now - t
        return Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
    }

    @Test("ProcessInfo.hostName against gethostname, timed, and what each says")
    func hostNames() {
        var t = ContinuousClock.now
        let info = ProcessInfo.processInfo.hostName
        let first = Self.ms(t)
        t = ContinuousClock.now
        _ = ProcessInfo.processInfo.hostName
        let again = Self.ms(t)
        t = ContinuousClock.now
        var buf = [CChar](repeating: 0, count: 256)
        gethostname(&buf, buf.count)
        let posix = String(cString: buf)
        let fast = Self.ms(t)
        FileHandle.standardError.write(Data(String(format: "host: ProcessInfo.hostName %.1f ms (again %.1f ms); gethostname %.3f ms; same name after sameHost: %@\n",
                                                   first, again, fast, StoreLock.sameHost(info, posix) ? "yes" : "no").utf8))
    }
}

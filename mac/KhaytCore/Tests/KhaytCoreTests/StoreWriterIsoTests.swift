import Foundation
import Testing
@testable import KhaytCore

/// `StoreWriter.iso` writes what `new Date(ms).toISOString()` writes: floored to the millisecond,
/// never rounded up past the moment it records (a stamp in the last half-millisecond of a year was
/// written as the next year's).
@Suite struct StoreWriterIsoTests {

    /// Each `out` is node's `new Date(ms).toISOString()` for that `ms` (node 22, Dec 11 2026):
    /// `node -e 'console.log(new Date(1798761599999.6).toISOString())'`.
    static let fromNode: [(ms: Double, out: String)] = [
        (1798761599999.6, "2026-12-31T23:59:59.999Z"),   // 0.4 ms before the year turns
        (1798761599999.4, "2026-12-31T23:59:59.999Z"),
        (1798761599999.0, "2026-12-31T23:59:59.999Z"),
        (1765497599999.9, "2025-12-11T23:59:59.999Z"),   // 0.1 ms before midnight
        (1765454400500.7, "2025-12-11T12:00:00.500Z"),
        (1765454400000.0, "2025-12-11T12:00:00.000Z"),
        (1700000000123.999, "2023-11-14T22:13:20.123Z"),
        (951782399999.5, "2000-02-28T23:59:59.999Z"),    // the eve of a leap day
    ]

    @Test("the Mac's stamp is node's toISOString, instant for instant")
    func agreesWithNode() {
        for c in Self.fromNode {
            #expect(StoreWriter.iso(Date(timeIntervalSince1970: c.ms / 1000)) == c.out, "ms \(c.ms)")
        }
    }

    @Test("…59.9996 stays on its second: …59.999Z, never the next second")
    func lastHalfMillisecond() throws {
        let iso = ISO8601DateFormatter()
        let second = try #require(iso.date(from: "2026-12-11T10:15:59Z"))
        #expect(StoreWriter.iso(second.addingTimeInterval(0.9996)) == "2026-12-11T10:15:59.999Z")
    }

    @Test("at the year's end the stamp stays in its year, its month and its day")
    func yearEnd() throws {
        let iso = ISO8601DateFormatter()
        let newYear = try #require(iso.date(from: "2027-01-01T00:00:00Z"))
        let stamp = StoreWriter.iso(newYear.addingTimeInterval(-0.0004))
        #expect(stamp == "2026-12-31T23:59:59.999Z")
        #expect(StoreWriter.iso(newYear) == "2027-01-01T00:00:00.000Z")
    }
}

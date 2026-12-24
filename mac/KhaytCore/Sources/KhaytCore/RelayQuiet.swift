import Foundation

/// When a computer answers a phone's relayed command. A computer that has not heard the
/// printer lately must not speak before one that stands beside it. The desktop's
/// `whenToAnswer` and `failureWait` (lib/main/cloud-printer-relay.js), held to the same file:
/// test/fixtures/relay-quiet-vectors.json. The command itself is always run at once.
public enum RelayQuiet {
    /// `later`: a failure another computer may have done better. `never`: another's to give.
    public enum When: String, Sendable { case now, later, never }
    public enum Kind: String, Sendable { case control, files, send, status }

    /// The live printers' own line (lib/live-snapshot.js FRESH_MS).
    static let fresh = 180.0

    /// `heardAgo`: seconds since the printer last answered THIS computer, nil when it never
    /// did. `unsure`: refused without a current reading of the printer.
    public static func when(_ kind: Kind, ok: Bool, heardAgo: Double?, unsure: Bool = false) -> When {
        if unsure, !ok { return .later }
        if let heardAgo, heardAgo.isFinite, heardAgo <= fresh { return .now }
        if kind == .files { return .never }
        return kind == .control && !ok ? .later : .now
    }

    /// How long a failure is held, `saidAgo` seconds after the command was said: every
    /// computer asks every 15 s, so by then each has seen it. The phone gives up after 45 s.
    public static func failureWait(saidAgo: Double?) -> Double {
        let ago = saidAgo.flatMap { $0.isFinite ? max(0, $0) : nil } ?? 0
        return max(5, 20 - ago)
    }
}

import Foundation

/// What Meta said happened to a WhatsApp message (lib/whatsapp-status.js), on a line of a customer's log.
///
/// Written without raising the customer's version, so a report never wins over a person's change. A merge then
/// takes the reports off again, told as "replaced", and the next poll lays them back: every two minutes.
/// So they stay through a merge, and a difference in nothing else is no loss.
public enum DeliveryReports {
    public typealias Record = [String: JSONValue]

    /// The four a report writes. Only on a line that carries Meta's `messageId`, which no person types.
    static let fields = ["status", "statusAt", "errorCode", "errorTitle"]
    static let rank = ["sent": 1, "delivered": 2, "read": 3, "failed": 4]

    /// Do two copies of a customer differ in nothing but these?
    public static func only(_ a: Record, _ b: Record) -> Bool { bare(a) == bare(b) }

    /// The copy a merge left, with the later report for each message.
    public static func kept(_ mine: Record, on merged: Record) -> Record {
        guard case .array(let had)? = mine["commLog"], case .array(var log)? = merged["commLog"], had != log else { return merged }
        var known: [String: Record] = [:]
        for case .object(let line) in had { if let id = message(line) { known[id] = line } }
        for (i, row) in log.enumerated() {
            guard case .object(var line) = row, let id = message(line), let m = known[id], place(m) > place(line) else { continue }
            for f in fields { line[f] = m[f] }
            log[i] = .object(line)
        }
        var out = merged
        out["commLog"] = .array(log)
        return out
    }

    private static func bare(_ r: Record) -> Record {
        var out = r.filter { $0.key != "rev" && $0.key != "updatedAt" }
        if case .array(let log)? = r["commLog"] {
            out["commLog"] = .array(log.map { row in
                guard case .object(let line) = row, message(line) != nil else { return row }
                return .object(line.filter { !fields.contains($0.key) })
            })
        }
        return out
    }
    private static func message(_ line: Record) -> String? {
        if case .string(let id)? = line["messageId"], !id.isEmpty { return id }
        return nil
    }
    private static func place(_ line: Record) -> Int {
        if case .string(let s)? = line["status"] { return rank[s] ?? 0 }
        return 0
    }
}

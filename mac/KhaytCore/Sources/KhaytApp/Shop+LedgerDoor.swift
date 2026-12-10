import Foundation
import KhaytCore

/// What the doors left out of a cloud merge (Mac audit M3), said to the shop: one line, once per record
/// per session, as the desktop says sync.ledger_skipped. A row the cloud still holds is judged again on
/// every pull (every quarter of an hour): without the memory the same line would come back each time.
extension Shop {
    func noteLedgerSkipped(_ refused: [LedgerDoor.Refused], idRefused: [JSONValue]?) {
        var all = refused
        for v in idRefused ?? [] {
            guard case .object(let o) = v else { continue }
            let c: String = { if case .string(let s)? = o["collection"] { return s }; return "" }()
            let id: String? = { if case .string(let s)? = o["id"] { return s }; return nil }()
            let why: String = { if case .string(let s)? = o["reason"] { return s }; return "unsafe_id" }()
            all.append(.init(collection: c, id: id, reason: why))
        }
        let fresh = Self.newlySkipped(all, seen: &ledgerSkippedSeen)
        guard fresh > 0 else { return }
        ledgerSkippedNote = words.callIt("sync.ledger_skipped", ["n": .string(String(fresh))])
    }

    /// How many of `refused` have not been said this session; remembers them. Pure, for tests.
    nonisolated static func newlySkipped(_ refused: [LedgerDoor.Refused], seen: inout Set<String>) -> Int {
        var fresh = 0
        for r in refused where seen.insert("\(r.collection)|\(r.id ?? "")|\(r.reason)").inserted { fresh += 1 }
        return fresh
    }
}

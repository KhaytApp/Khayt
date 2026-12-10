import Foundation
import KhaytCore

/// What the doors left out of a cloud merge (Mac audit M3), said to the shop: one line per kind, once
/// per record — not per launch. A row the cloud still holds is judged again on every pull and every
/// launch, so the records already said are remembered on this Mac (#3237 review MED 4), per shop,
/// keyed by collection, id and reason.
extension Shop {
    static let ledgerSeenKey = "khayt.sync.doorRefusalsSeen"
    /// How many records no longer refused are still remembered. Every record refused in the current
    /// pull is always kept, however many (the door bounds them), so a refusal that is still live is
    /// never forgotten and said again (#3237 re-check).
    nonisolated static let ledgerSeenMax = 5000

    func noteLedgerSkipped(_ refused: [LedgerDoor.Refused], idRefused: [JSONValue]?, shop: String) {
        var unsafe: [LedgerDoor.Refused] = []
        for v in idRefused ?? [] {
            guard case .object(let o) = v else { continue }
            let c: String = { if case .string(let s)? = o["collection"] { return s }; return "" }()
            let id: String? = { if case .string(let s)? = o["id"] { return s }; return nil }()
            let why: String = { if case .string(let s)? = o["reason"] { return s }; return "unsafe_id" }()
            unsafe.append(.init(collection: c, id: id, reason: why))
        }
        let key = Self.ledgerSeenKey + "." + shop
        let before = ledgerSkippedDefaults.stringArray(forKey: key) ?? []
        let (ledger, ids, after) = Self.remember(ledger: refused, ids: unsafe, before: before)
        ledgerSkippedDefaults.set(after, forKey: key)
        // Stock records and records with an unsafe id are different things: each has its own words.
        var lines: [String] = []
        if ledger > 0 { lines.append(words.callIt("sync.ledger_skipped", ["n": .string(String(ledger))])) }
        if ids > 0 { lines.append(words.callIt("mac.ids_skipped", ["n": .string(String(ids))])) }
        guard !lines.isEmpty else { return }
        ledgerSkippedNote = lines.joined(separator: " ")
    }

    /// One pull against what was remembered (`before`, most recent first). Returns how many of each
    /// kind are new, and the list to keep: this pull's keys first, all of them, then the most recent
    /// of the rest up to `ledgerSeenMax`. Pure, for tests.
    nonisolated static func remember(ledger: [LedgerDoor.Refused], ids: [LedgerDoor.Refused], before: [String],
                                     cap: Int = ledgerSeenMax) -> (ledger: Int, ids: Int, after: [String]) {
        let seen = Set(before)
        let ledgerKeys = keys(ledger), idKeys = keys(ids)
        var now: [String] = []
        var inNow = Set<String>()
        for k in ledgerKeys + idKeys where inNow.insert(k).inserted { now.append(k) }
        let newLedger = Set(ledgerKeys).subtracting(seen).count
        let newIds = Set(idKeys).subtracting(seen).subtracting(ledgerKeys).count
        let rest = before.filter { !inNow.contains($0) }.prefix(cap)
        return (newLedger, newIds, now + rest)
    }

    /// How many of `refused` have not been said; remembers them. Pure, for tests.
    nonisolated static func newlySkipped(_ refused: [LedgerDoor.Refused], seen: inout Set<String>) -> Int {
        var fresh = 0
        for k in keys(refused) where seen.insert(k).inserted { fresh += 1 }
        return fresh
    }

    /// The remembered key of each record. A record with no id is keyed by its place among the id-less
    /// ones of its collection and reason, so two of them are two, not one (#3237 review LOW).
    nonisolated static func keys(_ refused: [LedgerDoor.Refused]) -> [String] {
        var idless: [String: Int] = [:]
        return refused.map { r in
            let id: String
            if let given = r.id {
                id = "=" + given
            } else {
                let group = r.collection + "|" + r.reason
                let n = idless[group, default: 0]
                idless[group] = n + 1
                id = "#" + String(n)
            }
            return "\(r.collection)|\(id)|\(r.reason)"
        }
    }
}

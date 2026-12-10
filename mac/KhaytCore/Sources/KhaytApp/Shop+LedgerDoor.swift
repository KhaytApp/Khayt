import Foundation
import KhaytCore

/// What the doors left out of a cloud merge (Mac audit M3), said to the shop: one line per kind, once
/// per record — not per launch. A row the cloud still holds is judged again on every pull and every
/// launch, so the records already said are remembered on this Mac (#3237 review MED 4), keyed by
/// collection, id and reason.
extension Shop {
    static let ledgerSeenKey = "khayt.sync.doorRefusalsSeen"
    /// The most remembered: a book with more refused rows than this says some of them again, never
    /// none of them.
    static let ledgerSeenMax = 5000

    func noteLedgerSkipped(_ refused: [LedgerDoor.Refused], idRefused: [JSONValue]?) {
        var unsafe: [LedgerDoor.Refused] = []
        for v in idRefused ?? [] {
            guard case .object(let o) = v else { continue }
            let c: String = { if case .string(let s)? = o["collection"] { return s }; return "" }()
            let id: String? = { if case .string(let s)? = o["id"] { return s }; return nil }()
            let why: String = { if case .string(let s)? = o["reason"] { return s }; return "unsafe_id" }()
            unsafe.append(.init(collection: c, id: id, reason: why))
        }
        var seen = Set(ledgerSkippedDefaults.stringArray(forKey: Self.ledgerSeenKey) ?? [])
        let ledger = Self.newlySkipped(refused, seen: &seen)
        let ids = Self.newlySkipped(unsafe, seen: &seen)
        var kept = Array(seen)
        if kept.count > Self.ledgerSeenMax { kept = Array(kept.sorted().suffix(Self.ledgerSeenMax)) }
        ledgerSkippedDefaults.set(kept, forKey: Self.ledgerSeenKey)
        // Stock records and records with an unsafe id are different things: each has its own words.
        var lines: [String] = []
        if ledger > 0 { lines.append(words.callIt("sync.ledger_skipped", ["n": .string(String(ledger))])) }
        if ids > 0 { lines.append(words.callIt("mac.ids_skipped", ["n": .string(String(ids))])) }
        guard !lines.isEmpty else { return }
        ledgerSkippedNote = lines.joined(separator: " ")
    }

    /// How many of `refused` have not been said; remembers them. Pure, for tests. A record with no id
    /// is counted by its place among the id-less ones of its collection and reason, so two of them are
    /// two, not one (#3237 review LOW).
    nonisolated static func newlySkipped(_ refused: [LedgerDoor.Refused], seen: inout Set<String>) -> Int {
        var fresh = 0
        var idless: [String: Int] = [:]
        for r in refused {
            let id: String
            if let given = r.id {
                id = "=" + given
            } else {
                let group = r.collection + "|" + r.reason
                let n = idless[group, default: 0]
                idless[group] = n + 1
                id = "#" + String(n)
            }
            if seen.insert("\(r.collection)|\(id)|\(r.reason)").inserted { fresh += 1 }
        }
        return fresh
    }
}

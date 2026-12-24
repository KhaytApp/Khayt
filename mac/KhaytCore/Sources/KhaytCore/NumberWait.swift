import Foundation

/// A JOB THAT WAITS FOR ITS INVOICE NUMBER, and whose turn it is to ask: `numberTurn`,
/// `claimNumber`, `numbersStuck`, `heldWaits` and `keepWaits` of lib/order-new.js, held to
/// test/fixtures/store-paid-job-vectors.json (asks, claims, elsewhere, stuck, meets).
///
/// The mark syncs, and two computers asking at once give one job two numbers. So the computer
/// that marked a job asks; a mark that names nobody, or that was left for a day, is CLAIMED
/// first (this computer's name written on it), and asked for only once a sync that started
/// after the claim has gone through and the claim still stands.
public enum NumberWait {
    /// Whether this shop syncs, and when the last completed sync of this computer STARTED.
    public struct Sync: Sendable, Equatable {
        public let on: Bool
        public let syncedAt: String?
        public init(on: Bool, syncedAt: String?) { self.on = on; self.syncedAt = syncedAt }
    }

    public enum Turn: String, Sendable {
        /// Ask now.
        case ask
        /// Write this computer's name on it first (`claim`).
        case claim
        /// The mark is dated in the future (another clock): date it now, so it holds a day at most.
        case date
        /// Not this computer's turn (yet).
        case none = ""
    }

    static let dayMs = 86_400_000.0
    static let stuckMs = 3_600_000.0
    static let fields = ["pendingNumberBy", "pendingNumberAt", "pendingNumberClaim", "pendingNumberSeen"]

    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v, !s.isEmpty { return s }; return nil }
    /// `Date.parse`, NaN when unreadable, so every comparison with it is false.
    static func ms(_ s: String?) -> Double { s.flatMap { JSDate.parse($0) } ?? .nan }
    static func waits(_ o: [String: JSONValue]) -> Bool {
        o["pendingNumber"] == .bool(true) && !InvoiceNumberOwed.hasNumber(o)
    }
    static func isClaim(_ o: [String: JSONValue]) -> Bool {
        if case .string? = o["pendingNumberClaim"] { return true }
        return false
    }
    static func key(_ o: [String: JSONValue]) -> String {
        (text(o["pendingNumberBy"]) ?? "") + "|" + (text(o["pendingNumberAt"]) ?? "")
    }

    /// Mark a job as waiting, once: a later mark changes nothing.
    @discardableResult
    public static func mark(_ o: inout [String: JSONValue], at iso: String, computer: String?) -> Bool {
        guard o["pendingNumber"] != .bool(true) else { return false }
        o["pendingNumber"] = .bool(true)
        o["pendingNumberAt"] = .string(iso)
        if let computer, InvoiceNumberOwed.isComputerId(computer) { o["pendingNumberBy"] = .string(computer) }
        else { o.removeValue(forKey: "pendingNumberBy") }
        return true
    }

    /// Numbered, or owed none: every trace of the wait goes.
    public static func clear(_ o: inout [String: JSONValue]) {
        for k in ["pendingNumber"] + fields { o.removeValue(forKey: k) }
    }

    public static func turn(_ order: JSONValue, computer: String?, nowMs: Double, sync: Sync) -> Turn {
        guard case .object(let o) = order, waits(o) else { return .none }
        let me = computer.flatMap { InvoiceNumberOwed.isComputerId($0) ? $0 : nil }
        let at = ms(text(o["pendingNumberAt"])), by = text(o["pendingNumberBy"])
        let ahead = at > nowMs
        let old = !at.isFinite || nowMs - at >= dayMs
        if let by, by != me, !old { return ahead ? .date : .none }
        if by != nil, by == me, !old, !isClaim(o) { return .ask }
        guard sync.on else { return .ask }
        guard let me else { return .none }
        if by == me, !old, !ahead {
            // The sync it had seen when it claimed confirms nothing: that time may be a wrong clock's.
            let synced = sync.syncedAt == text(o["pendingNumberSeen"]) ? .nan : ms(sync.syncedAt)
            return synced >= at && synced <= nowMs ? .ask : .none
        }
        return .claim
    }

    /// Write this computer's name on a waiting job.
    public static func claim(_ o: inout [String: JSONValue], computer: String, at iso: String, syncedAt: String?) {
        let was = key(o)
        o["pendingNumberBy"] = .string(computer)
        o["pendingNumberAt"] = .string(iso)
        o["pendingNumberClaim"] = .string(was)
        if let syncedAt, !syncedAt.isEmpty { o["pendingNumberSeen"] = .string(syncedAt) }
        else { o.removeValue(forKey: "pendingNumberSeen") }
    }

    /// Another computer's name is on this waiting job, for less than a day (or by a clock that runs
    /// ahead): nothing here numbers it by itself. A person who asks for the invoice gets a number.
    public static func heldElsewhere(_ order: JSONValue, computer: String?, nowMs: Double) -> Bool {
        guard case .object(let o) = order, waits(o),
              let by = text(o["pendingNumberBy"]), by != computer else { return false }
        return nowMs - ms(text(o["pendingNumberAt"])) < dayMs
    }

    /// The jobs that have waited over an hour for a number while this computer's syncing isn't
    /// going through: said where sync trouble is said. A claim counts from the mark it took over.
    public static func stuck(_ log: [JSONValue], settings: [String: JSONValue], nowMs: Double, sync: Sync) -> [JSONValue] {
        guard sync.on, !(nowMs - ms(sync.syncedAt) < stuckMs) else { return [] }
        return log.filter { row in
            guard case .object(let o) = row, o["pendingNumber"] == .bool(true),
                  InvoiceNumberOwed.owed(row, settings: settings) else { return false }
            let parts = (text(o["pendingNumberClaim"]) ?? "").split(separator: "|", omittingEmptySubsequences: false)
            let since = [ms(text(o["pendingNumberAt"])), parts.count > 1 ? ms(String(parts[1])) : .nan].filter(\.isFinite)
            guard let first = since.min() else { return true }
            return nowMs - first >= stuckMs
        }
    }

    // MARK: - After a merge from the cloud

    /// `o` has its number and the cloud's copy has none.
    public static func numberMissing(in theirs: [String: JSONValue], of o: [String: JSONValue]) -> Bool {
        InvoiceNumberOwed.hasNumber(o) && !InvoiceNumberOwed.hasNumber(theirs)
    }

    /// `o` waits, and the cloud's copy doesn't carry the same mark (or claim).
    public static func markMissing(in theirs: [String: JSONValue], of o: [String: JSONValue]) -> Bool {
        waits(o) && (!waits(theirs) || key(theirs) != key(o) || theirs["pendingNumberClaim"] != o["pendingNumberClaim"])
    }

    /// Of two marks on one waiting job, this book's and the cloud's: true when this book's stands.
    static func oursStands(_ ours: [String: JSONValue], _ theirs: [String: JSONValue]) -> Bool {
        if text(theirs["pendingNumberBy"]) == nil { return text(ours["pendingNumberBy"]) != nil }
        if text(ours["pendingNumberBy"]) == nil { return false }
        if isClaim(ours) != isClaim(theirs) { return isClaim(ours) }   // a claim is never undone by the mark before it
        return isClaim(ours) && ours["pendingNumberClaim"] == .string(key(theirs))
    }

    /// The waiting jobs as this book had them, before the merge.
    public static func held(_ log: [JSONValue]) -> [JSONValue] {
        log.filter { if case .object(let o) = $0 { return InvoiceNumberOwed.idKey(o) != nil && waits(o) }; return false }
    }

    /// Owed a number by what the job itself says (`owedByItself`): a phone's, or a quote accepted.
    static func owedByItself(_ o: [String: JSONValue]) -> Bool {
        o["status"] != .string("cancelled") && !InvoiceNumberOwed.awaitingApproval(o)
            && (InvoiceNumberOwed.owedTo(o) != nil || JSSemantics.truthy(o["quoteAcceptedAt"])
                || JSSemantics.truthy(o["clientApprovedAt"]))
    }

    public struct Kept: Sendable, Equatable {
        /// Jobs that took the number the cloud's copy carried.
        public var numbered: [String] = []
        /// Jobs whose mark was put right.
        public var marks: [String] = []
        public init() {}
    }

    /// A waiting job's number and claim don't go by revision: a number the cloud's copy carries is
    /// taken whichever copy stood, and of two claims the one the cloud had first stands. In `log`,
    /// in place; the ids changed differ from the cloud's copy, so the host stamps them.
    public static func keep(_ log: inout [JSONValue], held: [JSONValue], incoming: [JSONValue]) -> Kept {
        var out = Kept()
        guard !held.isEmpty else { return out }
        func byId(_ rows: [JSONValue]) -> [String: [String: JSONValue]] {
            var m: [String: [String: JSONValue]] = [:]
            for case .object(let o) in rows { if let id = InvoiceNumberOwed.idKey(o) { m[id] = o } }
            return m
        }
        let ours = byId(held), theirs = byId(incoming)
        for i in log.indices {
            guard case .object(let o) = log[i], let id = InvoiceNumberOwed.idKey(o), !InvoiceNumberOwed.hasNumber(o),
                  let h = ours[id], let r = theirs[id] else { continue }
            if InvoiceNumberOwed.hasNumber(r) {
                var next = InvoiceNumberOwed.keepIssued(o, from: r)
                clear(&next)
                log[i] = .object(next)
                out.numbered.append(id)
                continue
            }
            // A copy without the mark (an older phone's) removes it only from a job owed no number: asked of
            // the job alone, never of a computer's settings, or two computers would undo each other.
            let dropped = o["pendingNumber"] != .bool(true) && r["pendingNumber"] != .bool(true)
            if dropped ? !owedByItself(o)
                : (o["pendingNumber"] != .bool(true) || r["pendingNumber"] != .bool(true)) { continue }
            let stands = dropped || oursStands(h, r) ? h : r
            if !dropped, fields.allSatisfy({ o[$0] == stands[$0] }) { continue }
            var next = o
            next["pendingNumber"] = .bool(true)
            for k in fields { next[k] = stands[k] }
            log[i] = .object(next)
            out.marks.append(id)
        }
        return out
    }
}

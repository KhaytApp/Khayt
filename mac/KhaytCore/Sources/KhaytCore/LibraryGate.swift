import Foundation

/// May this shop's files be joined into models? `lib/library-gate.js`, in Swift, held to
/// `test/fixtures/library-gate-vectors.json`.
///
/// An app that doesn't know the rule (`ModelParts`) can delete a file a model needs, so nothing writes a joined model
/// while one is still in use. Every writer asks in the same press; closed means it isn't done at all. Mending or undoing
/// a model never asks.
///
/// Every moment is written `YYYY-MM-DDTHH:MM:SSZ` and no other way. Anything else can't be read, and counts as a use just
/// now without the information.
public enum LibraryGate {
    public typealias Record = [String: JSONValue]
    public static let rule = "library-parts"
    public static let windowDays = 97.0
    static let day = 86_400_000.0, hour = 3_600_000.0

    /// Why joining is closed; the first that counts.
    public enum Why: String, Sendable, CaseIterable {
        case signedOut = "signed-out", offline, noList = "no-list"
        /// This computer's date looks wrong.
        case clock
        /// An app that says who it is and doesn't know the rule.
        case devices
        /// Only the owner can say it: "All computers of this shop are updated".
        case confirm
    }

    public struct Answer: Sendable, Equatable {
        public let why: Why?
        /// What still has to be updated, or ended with "No longer used", as it came.
        public let waiting: [Record]
        /// The owner's word would answer something here.
        public let mayConfirm: Bool
        public var open: Bool { why == nil }
        /// For whoever writes a join.
        public var gate: ModelParts.Gate { .init(open: open, why: why?.rawValue) }
    }

    /// What is known at this moment.
    public struct State: Sendable {
        /// This computer's own clock.
        public var now: String?
        /// False only when this book has NEVER synced with a shop. Signed out is not "no cloud", and signed in is "cloud"
        /// whatever the book says: it may be a backup from before its first sync.
        public var cloud: Bool
        public var signedIn: Bool
        /// The cloud answered this very question just now.
        public var online: Bool
        /// That answer: `at`, `devices`, `without`, `confirmedAt`.
        public var list: Record
        /// Kept with this BOOK, never with the computer: `confirmedAt` (counts only without the cloud), and the `phones`
        /// paired over Wi-Fi.
        public var book: Record
        public init(now: String?, cloud: Bool, signedIn: Bool, online: Bool, list: Record, book: Record) {
            self.now = now; self.cloud = cloud; self.signedIn = signedIn; self.online = online; self.list = list; self.book = book
        }
    }

    static func rows(_ v: JSONValue?) -> [Record] { ModelParts.array(v).compactMap(ModelParts.object) }
    static func moment(_ v: JSONValue?) -> Double? {
        guard case .string(let s)? = v, s.utf8.count == 20, s.utf8.last == UInt8(ascii: "Z"), !s.utf8.contains(UInt8(ascii: "."))
        else { return nil }
        let ms = ModelParts.time(v)
        return ms.isFinite ? ms : nil
    }
    static func knows(_ d: Record) -> Bool {
        moment(d["last"]) != nil && ModelParts.array(d["rules"]).contains(.string(rule))
    }

    public static func openFor(_ s: State) -> Answer {
        func no(_ why: Why?, _ waiting: [Record] = [], _ mayConfirm: Bool = false) -> Answer { Answer(why: why, waiting: waiting, mayConfirm: mayConfirm) }
        let now = moment(s.now.map(JSONValue.string)), cloud = s.cloud || s.signedIn, listAt = moment(s.list["at"])
        if cloud {
            if !s.signedIn { return no(.signedOut) }
            if !s.online { return no(.offline) }
            // This app is in its own list: an empty one is no answer.
            guard let listAt, !rows(s.list["devices"]).isEmpty else { return no(.noList) }
            // The answer is a moment old: this computer is ahead.
            guard let now, now - listAt <= hour else { return no(.clock) }
        }
        guard let now else { return no(.clock) }
        let at = cloud ? listAt ?? now : now
        func recent(_ r: Record) -> Bool { moment(r["last"]).map { at - $0 <= windowDays * day } ?? true }
        func ended(_ r: Record) -> Bool { r["ended"] == .bool(true) }
        func holds(_ d: Record) -> Bool { !ended(d) && recent(d) && !knows(d) }

        let listed = cloud ? rows(s.list["devices"]) : []
        var waiting = listed.filter(holds)
        // A phone only this book knows is never forgotten by counting days, only by the owner.
        for p in rows(s.book["phones"]) where !ended(p) && !knows(p) {
            // The cloud knows it too: an older note here says nothing against a later word there.
            if let id = ModelParts.said(p["id"]),
               let same = listed.first(where: { ModelParts.said($0["id"]).map { ModelParts.same($0, id) } ?? false }) {
                if holds(same) { continue }
                if let here = moment(p["last"]), let there = moment(same["last"]), here <= there { continue }
            }
            waiting.append(p)
        }
        // The word covers every use before it, on any sign-in and the shared key; one at that moment or later closes again.
        let word = moment((cloud ? s.list : s.book)["confirmedAt"]).flatMap { $0 <= at ? $0 : nil }
        let unsaid = !cloud ? [] : rows(s.list["without"]).filter { w in
            guard !ended(w) || w["shared"] == .bool(true), recent(w) else { return false }
            guard let word, let last = moment(w["last"]) else { return true }
            return last >= word
        }
        let confirm = cloud ? !unsaid.isEmpty : word == nil
        return no(!waiting.isEmpty ? .devices : confirm ? .confirm : nil, waiting + unsaid, confirm)
    }
}

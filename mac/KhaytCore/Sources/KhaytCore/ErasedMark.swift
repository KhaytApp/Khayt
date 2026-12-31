import Foundation

/// THE MARK AN ERASE LEAVES ON THE CUSTOMER'S OWN DELETION (Dec 25 2026): `erased: { at, full }` on the
/// `clients` tombstone, and never a name.
///
/// An erase and a plain delete left the same tombstone. What told them apart was `clientErasedAt` on a living job,
/// so a customer without one (no jobs, or all of them deleted since) came back whole from an older backup.
/// `at` is when, `full` whether the name went too or the jobs were only unlinked. Undo writes nothing here: it puts
/// the customer back under the next id (`StoreWriter.revivedId`), and that one living is what says so.
///
/// The shared merge copies a tombstone's four fields and nothing else, so the mark is carried beside it here
/// (`carry`). An app that doesn't know it drops it, and the restore names the customer and asks instead.
/// The shape is on ~/Khayt-proposals/erased-customer-stays-erased.md.
public enum ErasedMark {

    public static let key = "erased"

    public struct Mark: Equatable, Sendable {
        public let at: String
        public let full: Bool
        public init(at: String, full: Bool) { self.at = at; self.full = full }
    }

    /// The marks of a book, or of a change sent to it, by customer id.
    public static func marks(_ book: [String: JSONValue]) -> [String: Mark] {
        guard case .array(let tombs)? = book["tombstones"] else { return [:] }
        var out: [String: Mark] = [:]
        for case .object(let t) in tombs {
            guard t["collection"] == .string("clients"), case .string(let id)? = t["id"], let mark = read(t) else { continue }
            out[id] = stronger(out[id], mark)
        }
        return out
    }

    /// The customer's deletion, with its mark. `rev` is the version that was deleted.
    public static func write(_ mark: Mark, id: String, rev: Double, into book: inout [String: JSONValue]) {
        var tombs: [JSONValue] = []
        if case .array(let held)? = book["tombstones"] { tombs = held }
        if let i = tombs.firstIndex(where: { isDeletion($0, of: id) }), case .object(var t) = tombs[i] {
            t[key] = value(stronger(read(t), mark))
            tombs[i] = .object(t)
        } else {
            tombs.append(.object(["id": .string(id), "collection": .string("clients"), "rev": .number(rev),
                                  "deletedAt": .string(mark.at), key: value(mark)]))
        }
        book["tombstones"] = .array(tombs)
    }

    /// The marks of `sources` put on the same deletions in `book`, where a merge left them off.
    public static func carry(from sources: [[String: JSONValue]], into book: inout [String: JSONValue]) {
        var marks: [String: Mark] = [:]
        for source in sources { marks.merge(Self.marks(source)) { stronger($0, $1) } }
        guard !marks.isEmpty, case .array(var tombs)? = book["tombstones"] else { return }
        var changed = false
        for i in tombs.indices {
            guard case .object(var t) = tombs[i], t["collection"] == .string("clients"),
                  case .string(let id)? = t["id"], let mark = marks[id] else { continue }
            let next = stronger(read(t), mark)
            guard next != read(t) else { continue }
            t[key] = value(next)
            tombs[i] = .object(t)
            changed = true
        }
        if changed { book["tombstones"] = .array(tombs) }
    }

    private static func isDeletion(_ row: JSONValue, of id: String) -> Bool {
        guard case .object(let t) = row else { return false }
        return t["collection"] == .string("clients") && t["id"] == .string(id)
    }

    /// Only the two fields, whatever else came with them. A mark with no readable time is still an erase.
    private static func read(_ tombstone: [String: JSONValue]) -> Mark? {
        guard case .object(let m)? = tombstone[key] else { return nil }
        var at = ""
        if case .string(let s)? = m["at"], s.utf8.count <= 40 { at = s }
        return Mark(at: at, full: m["full"] == .bool(true))
    }

    private static func value(_ mark: Mark) -> JSONValue {
        .object(["at": .string(mark.at), "full": .bool(mark.full)])
    }

    /// Two of one customer: the one that took the name off, else the one already there.
    private static func stronger(_ a: Mark?, _ b: Mark) -> Mark {
        guard let a else { return b }
        return b.full && !a.full ? b : a
    }
}

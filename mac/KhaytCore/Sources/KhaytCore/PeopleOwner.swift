import Foundation

/// WHAT ONLY AN OWNER MAY CHANGE ABOUT THE PEOPLE, when a whole book comes back: lib/operators.js `ownerOnly`,
/// `ownerOnlyInBook` and `copyUnlocks`, and lib/main/printer-permission.js `restorePeople`.
///
/// The people travel to every device of the shop, the locked ones too. A backup from before an owner changed
/// their PIN, or made by somebody who was an owner then, would bring the old one back everywhere. So the PINs,
/// the levels, the owners, the recovery code and a lock that is on change through a copy only with the PIN of an
/// owner of the book this Mac holds NOW, the lock on or off. Without it everything else is restored and the
/// people stay as they are. A book where no owner has a PIN has nobody to ask.
/// Cases: test/fixtures/people-owner-vectors.json.
public enum PeopleOwner {

    public typealias Book = [String: JSONValue]
    typealias Person = [String: JSONValue]

    /// `what`: pin, level, owner, person or code. `id` is empty for the recovery code.
    public struct Change: Equatable, Sendable {
        public let id: String
        public let what: String
        public init(id: String, what: String) { self.id = id; self.what = what }
    }

    public struct Restored: Sendable {
        public let book: Book
        /// People, lock and recovery code are those of this Mac: no owner's PIN was given.
        public let kept: Bool
        /// An owner's PIN is needed for the people of the copy.
        public let asks: Bool
    }

    static let mask = "__KHAYT_MASKED__"
    /// The codes that stand for an owner's PIN.
    static let codes = ["recoveryCodeHash", "adminPinHash"]

    // MARK: - The rule

    /// `me`: who is signed in under the lock; their own PIN is theirs to change, unless they are an owner.
    public static func changes(from before: JSONValue?, to after: JSONValue?, me: String? = nil) -> [Change] {
        changes(people(before), people(after), me: me ?? "", levelOf: level)
    }

    /// The same of two whole books: the people, and the codes that stand for an owner's PIN.
    public static func changes(book before: Book, to after: Book) -> [Change] {
        inBook(people(before["operators"]), settings(before), after, levelOf: level)
    }

    /// The PINs an owner of this book can give, and whose each is.
    public static func ownerPins(_ book: Book) -> [(id: String, hash: String)] {
        owners(withOwner(book)).filter { !leftOut($0) }.map { (key($0), JSSemantics.text($0["pinHash"])) }
    }

    /// `copy` takes the place of `here`. Nobody is signed in through it.
    public static func restore(_ copy: Book, over here: Book?, proven: Bool) -> Restored {
        guard case .object(let copied)? = copy["settings"] else { return Restored(book: copy, kept: false, asks: false) }
        guard let here, case .object(let mine)? = here["settings"] else {
            return Restored(book: seated(copy, [:]), kept: false, asks: false)
        }
        var store = copy
        // An export leaves the PINs out: those of here.
        let known = Dictionary(people(here["operators"]).map { (key($0), $0) }, uniquingKeysWith: { $1 })
        if case .array(let rows)? = copy["operators"] {
            store["operators"] = .array(rows.map { row in
                guard case .object(var o) = row, leftOut(o), let held = known[key(o)] else { return row }
                o["pinHash"] = JSSemantics.truthy(held["pinHash"]) ? held["pinHash"] : .string("")
                return .object(o)
            })
        }
        if copied["recoveryCodeHash"] == .string(mask) {
            var s = copied
            s["recoveryCodeHash"] = JSSemantics.truthy(mine["recoveryCodeHash"]) ? mine["recoveryCodeHash"] : .string("")
            store["settings"] = .object(s)
        }

        let was = withOwner(here)
        let byId = Dictionary(was.map { (key($0), $0) }, uniquingKeysWith: { $1 })
        // The same words are the same level, also for the owner an old book has by title alone.
        let levelOf: (Person) -> String = { o in
            guard let d = byId[key(o)], d["role"] == o["role"], !JSSemantics.truthy(o["roleKey"]) else { return level(o) }
            return level(d)
        }
        let found = inBook(was, mine, store, levelOf: levelOf)
        let unlocks = JSSemantics.truthy(mine["operatorLockEnabled"])
            && !JSSemantics.truthy(settings(store)["operatorLockEnabled"]) && canAsk(was, levelOf: level)
        let asks = !found.isEmpty || unlocks
        if proven || !asks { return Restored(book: seated(openable(store), mine), kept: false, asks: asks) }

        var kept = settings(store)
        if !found.isEmpty {
            for code in codes { kept[code] = mine[code] }
            store["operators"] = .array(people(here["operators"]).map(JSONValue.object))
            store["tombstones"] = .array(tombs(store, ofPeople: false) + tombs(here, ofPeople: true))
        }
        kept["operatorLockEnabled"] = .bool(JSSemantics.truthy(mine["operatorLockEnabled"]))
        kept["activeOperatorId"] = JSSemantics.truthy(mine["activeOperatorId"]) ? mine["activeOperatorId"] : .null
        store["settings"] = .object(kept)
        return Restored(book: seated(store, mine), kept: true, asks: asks)
    }

    // MARK: - Its parts

    private static func changes(_ was: [Person], _ now: [Person], me: String, levelOf: (Person) -> String) -> [Change] {
        guard canAsk(was, levelOf: levelOf) else { return [] }
        var out: [Change] = []
        let left = Set(was.map(key))
        // One id on two rows is a list nobody can read one way, unless it was so before.
        var seen = Set<String>(), twice = Set<String>()
        for id in now.map(key) where !seen.insert(id).inserted && !twice.contains(id) {
            guard was.filter({ key($0) == id }) != now.filter({ key($0) == id }) else { continue }
            twice.insert(id)
            out.append(Change(id: id, what: "person"))
        }
        for o in was where !twice.contains(key(o)) {
            let id = key(o)
            guard let n = now.first(where: { key($0) == id }) else {
                if hasPin(o) { out.append(Change(id: id, what: "person")) }
                continue
            }
            if JSSemantics.text(n["pinHash"]) != JSSemantics.text(o["pinHash"]), id != me || levelOf(o) == "owner" {
                out.append(Change(id: id, what: "pin"))
            }
            if n["roleKey"] != o["roleKey"] || n["role"] != o["role"], levelOf(n) != levelOf(o) {
                out.append(Change(id: id, what: "level"))
            }
            if isOn(n) != isOn(o), hasPin(o) || hasPin(n) { out.append(Change(id: id, what: "person")) }
        }
        for n in now where !left.contains(key(n)) && !twice.contains(key(n)) {
            if levelOf(n) == "owner" { out.append(Change(id: key(n), what: "owner")) }
            else if hasPin(n) { out.append(Change(id: key(n), what: "pin")) }
            else if levelOf(n) == "manager" { out.append(Change(id: key(n), what: "level")) }
        }
        return out
    }

    private static func inBook(_ was: [Person], _ mine: Person, _ after: Book, levelOf: (Person) -> String) -> [Change] {
        var out = changes(was, people(after["operators"]), me: "", levelOf: levelOf)
        let theirs = settings(after)
        if canAsk(was, levelOf: levelOf),
           codes.contains(where: { JSSemantics.text(mine[$0]) != JSSemantics.text(theirs[$0]) }) {
            out.append(Change(id: "", what: "code"))
        }
        return out
    }

    /// Whoever is signed in here stays, if the copy has them; a lock the copy brings on starts at the PIN screen.
    private static func seated(_ store: Book, _ mine: Person) -> Book {
        var s = settings(store)
        let stays = JSSemantics.truthy(mine["operatorLockEnabled"]) || !JSSemantics.truthy(s["operatorLockEnabled"])
        let id = JSSemantics.text(mine["activeOperatorId"])
        let there = people(store["operators"]).contains { key($0) == id && isOn($0) }
        let who: JSONValue = stays && !id.isEmpty && there ? mine["activeOperatorId"] ?? .null : .null
        if (JSSemantics.truthy(s["activeOperatorId"]) ? s["activeOperatorId"] : .null) == who { return store }
        s["activeOperatorId"] = who
        var out = store
        out["settings"] = .object(s)
        return out
    }

    /// Every owner's PIN was left out of the copy: nobody could open the lock, so it comes off.
    private static func openable(_ store: Book) -> Book {
        var s = settings(store)
        let owners = people(store["operators"]).filter { isOn($0) && level($0) == "owner" }
        guard JSSemantics.truthy(s["operatorLockEnabled"]), !owners.isEmpty, owners.allSatisfy(leftOut) else { return store }
        s["operatorLockEnabled"] = .bool(false)
        s["activeOperatorId"] = .null
        var out = store
        out["settings"] = .object(s)
        return out
    }

    /// The access level. A record from before levels is read by its title, with the lock on (lib/rbac.js roleFromLegacy).
    static func level(_ o: Person) -> String {
        if JSSemantics.truthy(o["roleKey"]) { return JSSemantics.text(o["roleKey"]) }
        let title = (JSSemantics.truthy(o["role"]) ? JSSemantics.text(o["role"]) : "")
            .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if title.contains("admin") { return "owner" }
        if title.contains("manager") { return "manager" }
        if title.contains("sales") || title.contains("tech") { return "operator" }
        if title.contains("view") || title.contains("read") { return "viewer" }
        return "operator"
    }

    /// The lock's own admin was once given a translated title and no level: `ADMIN_TITLES`, the same list.
    static let adminTitles: Set<String> = ["admin", "مدير", "administrator", "administrador", "administrateur", "yönetici", "管理者", "管理员"]

    /// The people of a book, an old one's owner by title with the level written down (`migrateLegacyOwner`).
    private static func withOwner(_ book: Book) -> [Person] {
        let all = people(book["operators"])
        if all.contains(where: { JSSemantics.truthy($0["roleKey"]) || level($0) == "owner" }) { return all }
        let real = all.filter { JSSemantics.truthy($0["id"]) }
        var pick = real.filter {
            adminTitles.contains(JSSemantics.text($0["role"]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
        }
        if pick.count != 1 { pick = real.count == 1 ? real : [] }
        guard pick.count == 1, let id = pick[0]["id"] else { return all }
        return all.map { o in
            guard o["id"] == id else { return o }
            var up = o
            up["roleKey"] = .string("owner")
            return up
        }
    }

    private static func canAsk(_ list: [Person], levelOf: (Person) -> String) -> Bool {
        list.contains { isOn($0) && hasPin($0) && !leftOut($0) && levelOf($0) == "owner" }
    }
    private static func owners(_ list: [Person]) -> [Person] { list.filter { isOn($0) && hasPin($0) && level($0) == "owner" } }
    private static func hasPin(_ o: Person) -> Bool { JSSemantics.truthy(o["pinHash"]) }
    private static func leftOut(_ o: Person) -> Bool { o["pinHash"] == .string(mask) }
    private static func isOn(_ o: Person) -> Bool { o["active"] != .bool(false) }
    private static func key(_ o: Person) -> String { JSSemantics.text(o["id"]) }
    private static func settings(_ book: Book) -> Person {
        if case .object(let s)? = book["settings"] { return s }
        return [:]
    }
    private static func people(_ value: JSONValue?) -> [Person] {
        guard case .array(let rows)? = value else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    private static func tombs(_ book: Book, ofPeople: Bool) -> [JSONValue] {
        people(book["tombstones"]).filter { ($0["collection"] == .string("operators")) == ofPeople }.map(JSONValue.object)
    }
}

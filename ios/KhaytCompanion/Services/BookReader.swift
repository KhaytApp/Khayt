import Foundation
import KhaytCore

/**
 * Reading the shop's own records, on the phone, with nothing to ask.
 *
 * ── WHY THIS IS NOT AN OPTIMISATION ───────────────────────────────────────
 *
 * The native Mac app serves four routes: `/api/status`, `/api/queue`,
 * `/api/store` and the customer-facing intake. It does NOT serve `/api/orders`,
 * `/api/inventory`, `/api/clients`, `/api/machines` or `/api/waiting-list` —
 * those exist only in `lib/lan-server.js`, which is the Electron desktop. So a
 * companion paired to the native Mac does not have slow screens, it has five
 * screens that cannot load at all.
 *
 * This is how they load. The records are already on the phone, in the book.
 *
 * ── THE ONE RULE THAT IS NOT A FIELD READ ─────────────────────────────────
 *
 * Four of these models decode a raw store record unchanged — proven, by
 * decoding the sample shop's actual records with the shipping structs. The
 * desktop's projections for them are pass-throughs.
 *
 * The queue is NOT, and finding that out by accident is the whole argument for
 * doing it this way: `priority` is a BOOLEAN in the store and a STRING on the
 * wire, so a hand-written queue projection would have compiled, run, and thrown
 * a decode error on the first shop that flagged a job as urgent. So the queue
 * goes through `KhaytEngine.lanQueueBody` — the same rule the Mac serves, run
 * locally — which decides which orders are in the queue AND normalises them.
 * The phone does not get its own opinion about either.
 */
actor BookReader {

    private let book: CompanionBook
    private var engineHandle: KhaytEngine?

    init(book: CompanionBook) {
        self.book = book
    }

    /// One engine, kept.
    ///
    /// Starting it loads the shop's business rules into JavaScriptCore, which
    /// costs about a fifth of a second. That is nothing once and everything on
    /// every scroll, and a screen that re-read the queue would pay it each time.
    /// The same engine, for work that belongs to the book but not the reader
    /// — a cloud sync folds with it.
    func sharedEngine() throws -> KhaytEngine { try engine() }

    private func engine() throws -> KhaytEngine {
        if let engineHandle { return engineHandle }
        let made = try Self.appEngine.get()
        engineHandle = made
        return made
    }

    /// One engine for the whole app, not one per reader. A cloud sync, a Siri
    /// or Shortcuts lookup and a widget each open a reader of their own, and
    /// each used to start the rules again (about a fifth of a second), plus,
    /// since the engine runs on a thread of its own (#1867), a thread. The
    /// engine keeps nothing about a shop between calls, so sharing it is safe.
    /// `static let` is made once, on first use, under the runtime's lock.
    private static let appEngine = Result<KhaytEngine, any Error> { try KhaytEngine() }

    /// The app's one engine, for a screen that needs a shared rule and holds
    /// no book (a colour's name on the spool tags, read from the Mac).
    static func appWideEngine() throws -> KhaytEngine { try appEngine.get() }

    /// A roll, as the shop's own rule would book it in — built here, written
    /// by `BookWriter.addSpool`. See `BookWriter.spoolRecord` for the rule.
    func newSpool(from draft: SpoolDraft, now: Date = Date()) async throws -> [String: JSONValue] {
        try await newSpools(from: draft, count: 1, now: now)[0]
    }

    /// `count` identical rolls, each its own record with its own id.
    func newSpools(from draft: SpoolDraft, count: Int, now: Date = Date()) async throws -> [[String: JSONValue]] {
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = try book.read()["settings"] { settings = s }
        let engine = try engine()
        var records: [[String: JSONValue]] = []
        for id in BookWriter.newSpoolIds(max(1, count), now: now) {
            records.append(try await BookWriter.spoolRecord(from: draft, engine: engine, settings: settings,
                                                            id: id, now: now))
        }
        return records
    }

    /// The book as it sits on the phone, for the readers that work it out with
    /// the engine themselves — the calculator and the receipt scanner
    /// (`PhoneCalculator.swift`, `ReceiptScan.swift`).
    func wholeBook() throws -> [String: JSONValue] { try book.read() }

    /// The shop's currency code from its settings, or nil when it has none.
    func shopCurrency() throws -> String? {
        guard case .object(let settings)? = try book.read()["settings"],
              case .string(let code)? = settings["currency"],
              !code.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return code
    }

    /// The currency an order's money is in — the shared rule
    /// (`lib/order-money.js` `orderCurrency`): the order's own, then its
    /// customer's, then the shop's. Nil only when none of them says.
    func orderCurrency(orderId: String) throws -> String? {
        let store = try book.read()
        func text(_ v: JSONValue?) -> String? {
            if case .string(let s)? = v, !s.trimmingCharacters(in: .whitespaces).isEmpty { return s }
            return nil
        }
        var order: [String: JSONValue]?
        if case .array(let rows)? = store["printLog"] {
            for case .object(let o) in rows where o["id"] == .string(orderId) { order = o; break }
        }
        if let code = text(order?["currency"]) { return code }
        if let clientId = text(order?["clientId"]), case .array(let rows)? = store["clients"] {
            for case .object(let c) in rows where c["id"] == .string(clientId) {
                if let code = text(c["currency"]) { return code }
                break
            }
        }
        if case .object(let settings)? = store["settings"] { return text(settings["currency"]) }
        return nil
    }

    /// Take a book from upstream — the Mac's `/api/store` or the cloud — without
    /// losing what was changed here and not sent yet.
    ///
    /// ── WHY THIS IS NOT JUST `replace` ──────────────────────────────────
    ///
    /// A pull that simply replaced the book took every unsent edit with it,
    /// and the pending count with them: edit a job offline, walk back into
    /// range, open any screen, and the refresh that screen triggers wiped the
    /// edit without a word. So the outbox is measured BEFORE the swap, folded
    /// onto the incoming book by the shop's own rule (a newer rev from
    /// upstream still wins), and the baseline is set to upstream's copy alone
    /// — which keeps exactly those edits pending.
    ///
    /// ── A BOOK IS REPLACED ONLY WHEN THERE IS NO BOOK ───────────────────
    ///
    /// It used to be replaced whenever the baseline did not come back, and a
    /// locked phone could not read its baseline: a background pull took the
    /// book away with every offline edit in it. Now an unreadable baseline
    /// stops the pull (`baselineUnreadable`; the next one tries again), and a
    /// book with NO baseline — an older build's, or a pull whose baseline
    /// write failed — is measured against an empty one. Every record on the
    /// phone then counts as possibly unsent and is folded onto upstream by
    /// rev, so a newer upstream copy still wins and a deleted record stays
    /// deleted, but nothing only this phone holds is thrown away. The cost is
    /// re-sending records upstream already has, which it skips.
    ///
    /// Returns which of this phone's unsent edits (`collection/id`) upstream's
    /// copy outranked and does not carry (`notKeptKeys`): the fold keeps upstream's copy, so those
    /// edits are gone from the phone, and the caller says so.
    /// A pull brought ANOTHER shop's book (its `settings.bookId` differs)
    /// while this phone still holds edits of its own shop's: they are never
    /// folded into it, and never sent to it (sync audit P1b).
    struct OtherShopEdits: Error {}

    nonisolated static func bookId(_ store: [String: JSONValue]) -> String? {
        guard case .object(let s)? = store["settings"], case .string(let id)? = s["bookId"], !id.isEmpty else { return nil }
        return id
    }

    @discardableResult
    func adopt(_ upstream: [String: JSONValue], scope: BookScope.Taken?) async throws -> Set<String> {
        try await adoptNamingMoney(upstream, scope: scope).lost
    }

    /// `adopt`, and the payments and refunds that waited here as the book was
    /// swapped: the swap prunes the journal, so nobody can read them after it
    /// (Fable, #3597 F1).
    func adoptNamingMoney(_ upstream: [String: JSONValue],
                          scope: BookScope.Taken?) async throws -> (lost: Set<String>, money: MoneyWaiting) {
        guard book.exists else {
            try book.replace(with: upstream, scope: scope)
            return ([], MoneyWaiting())
        }
        try await healSyncNotes()
        let baseline: [String: JSONValue]
        switch book.readBaseline() {
        case .held(let held): baseline = held
        case .unreadable: throw CompanionBook.Failure.baselineUnreadable
        case .absent: baseline = [:]
        }
        // Measured and folded from a snapshot, then swapped in only if nothing
        // was written here meanwhile — an edit made during the await would
        // otherwise be missing from `merged`, and gone. See `CompanionBook.swap`.
        for _ in 1...3 {
            let local = try book.read()
            let held = try ImportHold.read(book)
            var merged = upstream
            let outbox = try await Self.outbox(engine(), local: local, server: baseline)
            if let mine = Self.bookId(local), let theirs = Self.bookId(upstream), mine != theirs,
               !outbox.isEmpty || !ImportHold.heldKeys(held).isEmpty {
                throw OtherShopEdits()
            }
            if !outbox.isEmpty {
                merged = try await engine().foldDeltas(base: upstream, deltas: [outbox.wire]).store
            }
            // An edit handed to the owner stays as this phone has it, whatever
            // the Mac's copy now says, until the owner's decision clears it.
            merged = ImportHold.keep(merged, local: local, held: held)
            let gaveWay = Self.qrGivesWay(Self.sentKeys(of: outbox), local: local, baseline: baseline,
                                          upstream: upstream, held: ImportHold.heldKeys(held))
            merged = ImportHold.overlay(merged, from: upstream, keys: gaveWay)
            // An unsent edit the fold kept over a DIFFERENT incoming copy at
            // the same rev stays pending (sync audit P1a).
            merged = Self.keepConflicts(merged, upstream: upstream, local: local, edited: Self.sentKeys(of: outbox))
            // Noted against the baseline these edits were made from, before
            // it moves up to upstream's copy below.
            var revs = Self.baseRevs(of: outbox, baseline: baseline, held: try book.baseRevs())
                .filter { !gaveWay.contains($0.key) }
            // The computer only published the page meanwhile: no conflict.
            let page = Self.pageOnly(Self.sentKeys(of: outbox).subtracting(gaveWay), local: local, baseline: baseline,
                                     upstream: upstream, held: ImportHold.heldKeys(held), noted: try book.baseRevs())
            merged = page.onto(merged)
            revs.merge(page.bases) { $1 }
            // With no baseline every record looks edited: only the records
            // this phone noted as edited are counted (#2914 N1).
            let only = Self.countable(baseline: baseline, held: try book.baseRevs())
            let lost: Set<String> = only?.isEmpty == true ? []
                : Self.notKeptKeys(outbox, baseline: baseline, result: merged, only: only).subtracting(page.bases.keys)
            // A handover while the engine folded changes what must be kept:
            // measured again from the start (Fable review #4).
            guard try ImportHold.read(book) == held else { continue }
            // The notes and the baseline FIRST, then the book (sync audit
            // P2-4), kill-safe: put back if the swap does not land, and at the
            // next sync if the process dies between (`swapWithBaseline`).
            // The money is read just before: anything written after `local`
            // was read fails the swap, so these are all of `local`'s.
            let money = MoneyWaiting.read(book, baseline: baseline)
            if try book.swapWithBaseline(from: local, to: merged, baseline: upstream, notes: revs) {
                book.writeScope(scope)
                return (lost, money)
            }
        }
        throw CompanionBook.Failure.busy
    }

    /// An unsent edit of this phone's, against an incoming copy that changed
    /// too (sync audit P1a, rule agreed with the desktop lane, Dec 6).
    ///
    /// The fold settles an equal rev by its tie-break, and may keep the phone's
    /// copy. Then the baseline moves up to the incoming rev, `changesToSend`
    /// (a rev above the baseline's) no longer sees the edit, and it sits here
    /// unsent and unsaid, while the Mac's change (a payment) is not shown;
    /// worse, a later edit noted from that rev would pass the Mac's stale check
    /// and replace the payment. The phone is never the authority: its copy
    /// takes the rev just above the incoming one, so it stays pending, and its
    /// base-rev note stays at the rev it was made from (`baseRevs(of:)`, from
    /// the old baseline). Sent, the Mac refuses it stale and the phone names
    /// the loss; through the cloud it is withheld or named
    /// (`CloudSync.staleEdits`). The rev is outside the fingerprint.
    nonisolated static func keepConflicts(_ merged: [String: JSONValue], upstream: [String: JSONValue],
                                          local: [String: JSONValue], edited: Set<String>) -> [String: JSONValue] {
        var out = merged
        for key in edited.sorted() {
            guard var mine = ImportHold.row(out, key), let theirs = ImportHold.row(upstream, key),
                  mine == ImportHold.row(local, key),
                  ImportOnce.fingerprint(mine) != ImportOnce.fingerprint(theirs),
                  case .number(let up)? = theirs["rev"], let (collection, _) = Self.split(key) else { continue }
            var rev = 0.0
            if case .number(let r)? = mine["rev"] { rev = r }
            guard rev <= up else { continue }
            mine["rev"] = .number(up + 1)
            out = ImportHold.overlay(out, from: [collection: .array([.object(mine)])], keys: [key])
        }
        return out
    }

    /// The phone's whole change to a job is the tax QR it kept: no person
    /// made it, so when the computer's copy stands instead nothing is said.
    nonisolated static func onlyTaxQr(_ mine: [String: JSONValue], from was: [String: JSONValue]) -> Bool {
        func bare(_ r: [String: JSONValue]) -> [String: JSONValue] {
            var o = r
            for k in ["rev", "updatedAt", "invoiceQr"] { o[k] = nil }
            return o
        }
        return mine["invoiceQr"] != was["invoiceQr"] && bare(mine) == bare(was)
    }

    /// The jobs waiting here with only a kept tax QR, whose incoming copy
    /// changed too: that copy is taken, before `keepConflicts` would hold the
    /// phone's and have it refused. The next paper shared keeps its QR again.
    nonisolated static func qrGivesWay(_ edited: Set<String>, local: [String: JSONValue],
                                       baseline: [String: JSONValue], upstream: [String: JSONValue],
                                       held: Set<String>) -> Set<String> {
        edited.subtracting(held).filter { key in
            guard let mine = ImportHold.row(local, key), let was = ImportHold.row(baseline, key),
                  onlyTaxQr(mine, from: was), let theirs = ImportHold.row(upstream, key) else { return false }
            func content(_ r: [String: JSONValue]) -> [String: JSONValue] { var o = r; o["rev"] = nil; o["updatedAt"] = nil; return o }
            return content(theirs) != content(was)
        }
    }

    /// Edits waiting here on jobs whose incoming copy changed only in what a
    /// computer notes when it publishes the customer's page, or in its rev.
    struct PageOnly: Sendable {
        /// Each job as it waits now: this phone's edit on the incoming copy.
        var rows: [String: [String: JSONValue]] = [:]
        /// The rev each edit now starts from: the incoming copy's.
        var bases: [String: Double] = [:]

        func onto(_ store: [String: JSONValue]) -> [String: JSONValue] {
            rows.sorted { $0.key < $1.key }.reduce(store) { out, row in
                guard let (collection, _) = BookReader.split(row.key) else { return out }
                return ImportHold.overlay(out, from: [collection: .array([.object(row.value)])], keys: [row.key])
            }
        }
    }

    /// Publishing the page takes `portalRepublishOwed` off the job and raises
    /// its rev. A person's next edit, made before this phone pulled that (the
    /// last payment, then Hand over), was refused as stale over nothing they
    /// did. It moves onto the incoming copy instead: that copy's page fields,
    /// owed again if the edit moves the page (what was published does not show
    /// it), and that copy's rev as its base.
    ///
    /// Only an edit made from the baseline's own copy (`noted`): one already
    /// waiting on a real conflict has an older base, and stays refused however
    /// often the page is published after it.
    nonisolated static func pageOnly(_ edited: Set<String>, local: [String: JSONValue], baseline: [String: JSONValue],
                                     upstream: [String: JSONValue], held: Set<String>, noted: [String: Double]) -> PageOnly {
        var out = PageOnly()
        for key in edited.subtracting(held) where key.hasPrefix("printLog/") {
            guard let mine = ImportHold.row(local, key), let was = ImportHold.row(baseline, key),
                  let theirs = ImportHold.row(upstream, key), rev(theirs) > rev(was), noted[key] ?? rev(was) == rev(was),
                  PortalMark.same(theirs, was) else { continue }
            out.rows[key] = onto(theirs, mine)
            out.bases[key] = rev(theirs)
        }
        return out
    }

    /// This phone's waiting edit moved onto the incoming copy.
    nonisolated static func onto(_ theirs: [String: JSONValue], _ mine: [String: JSONValue]) -> [String: JSONValue] {
        var row = PortalMark.takingPage(mine, from: theirs)
        row["rev"] = .number(max(rev(mine), rev(theirs) + 1))
        return row
    }

    /// A record's rev, 0 without one (`lib/sync.js revOf`).
    nonisolated static func rev(_ record: [String: JSONValue]) -> Double {
        if case .number(let n)? = record["rev"], n.isFinite, n > 0 { return n }
        return 0
    }

    nonisolated static func split(_ key: String) -> (String, String)? {
        guard let slash = key.firstIndex(of: "/") else { return nil }
        return (String(key[..<slash]), String(key[key.index(after: slash)...]))
    }

    /// Edits in `outbox` that did not survive a fold onto upstream's copy:
    /// `result` is the book the fold made, so whichever side won is in it.
    ///
    /// The rev alone cannot tell (audit Dec 2, #2914 D2): the Mac skips a
    /// record it holds at an EQUAL rev, which is also what a resend looks like
    /// after a lost reply, or the absent-baseline resend, or the next send
    /// after a partial skip — the edit is there. So only the fields this
    /// phone changed (against the baseline; every field for a record the
    /// baseline lacks) are compared, `rev` and `updatedAt` aside.
    ///
    /// Not kept (#2914 N1): an edit whose fields the result does not hold;
    /// an edit to a record the result no longer has (deleted upstream); a
    /// delete here whose record the result still has (edited upstream later,
    /// so it came back). `only`, when given, limits the count to those
    /// `collection/id` keys: with no baseline, the records this phone is
    /// known to have edited (`CompanionBook.baseRevs`).
    nonisolated static func notKept(_ outbox: KhaytEngine.Outbox, baseline: [String: JSONValue],
                                    result: [String: JSONValue], only: Set<String>? = nil) -> Int {
        notKeptKeys(outbox, baseline: baseline, result: result, only: only).count
    }

    /// `notKept`, as the `collection/id` of each edit not kept, so a loss
    /// already said for a record is not said again by a second comparison
    /// (#2933 follow-up).
    nonisolated static func notKeptKeys(_ outbox: KhaytEngine.Outbox, baseline: [String: JSONValue],
                                        result: [String: JSONValue], only: Set<String>? = nil) -> Set<String> {
        func row(_ store: [String: JSONValue], _ collection: String, _ id: String) -> [String: JSONValue]? {
            guard case .array(let rows)? = store[collection] else { return nil }
            for case .object(let o) in rows where o["id"] == .string(id) { return o }
            return nil
        }
        // A tax QR the phone kept is no edit a person made (`onlyTaxQr`).
        // Nor is what a computer notes about the customer's page (`isPageNote`):
        // it takes the phone's mark off once it has published.
        let stamps: Set<String> = ["rev", "updatedAt", "invoiceQr"]
        func aside(_ field: String) -> Bool { stamps.contains(field) || PortalMark.isPageNote(field) }
        var lost: Set<String> = []
        for case .object(let d) in outbox.deltas {
            guard case .string(let collection)? = d["collection"], case .object(let sent)? = d["record"],
                  case .string(let id)? = sent["id"] else { continue }
            let key = collection + "/" + id
            if let only, !only.contains(key) { continue }
            let before = row(baseline, collection, id) ?? [:]
            if onlyTaxQr(sent, from: before) { continue }
            guard let kept = row(result, collection, id) else { lost.insert(key); continue }
            let changed = sent.keys.filter { !aside($0) && sent[$0] != before[$0] }
                + before.keys.filter { !aside($0) && sent[$0] == nil }
            if changed.contains(where: { sent[$0] != kept[$0] }) { lost.insert(key) }
        }
        for case .object(let t) in outbox.tombstones {
            guard case .string(let collection)? = t["collection"], case .string(let id)? = t["id"] else { continue }
            let key = collection + "/" + id
            if let only, !only.contains(key) { continue }
            if row(result, collection, id) != nil { lost.insert(key) }
        }
        return lost
    }

    /// Which edits `notKept` may count: all of them against a baseline; with
    /// none, only the records this phone noted a base rev for (it edited
    /// them), since every record would otherwise look edited. Nil = all; an
    /// empty set = none known.
    nonisolated static func countable(baseline: [String: JSONValue], held: [String: Double]) -> Set<String>? {
        baseline.isEmpty ? Set(held.keys) : nil
    }

    /// The jobs behind Home's Owed figure, most owed first: the same jobs
    /// and the same shared rule (`owedByOrder`), so the list adds up to the
    /// figure it was opened from.
    func owing() async throws -> [OwedLine] {
        let store = try book.read()
        let orders: [JSONValue] = { if case .array(let r)? = store["printLog"] { return r }; return [] }()
        let clients: [JSONValue] = { if case .array(let r)? = store["clients"] { return r }; return [] }()
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try engine()
        let currencies: [String: JSONValue] = ((try? await engine.currencies()) ?? [:]).mapValues {
            .object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }
        let open: [[String: JSONValue]] = orders.compactMap { row in
            guard case .object(let o) = row, PaymentTerms.owesAtAll(o) else { return nil }
            return o
        }
        let owedBy = try await engine.owedByOrder(open.map(JSONValue.object), settings: settings,
                                                  clients: clients, currencies: currencies, orders: orders)
        let today = Calendar.book.dayString(Date())
        func text(_ v: JSONValue?) -> String {
            if case .string(let s)? = v { return s }
            return ""
        }
        return open.compactMap { o -> OwedLine? in
            let id = text(o["id"])
            guard let owed = owedBy[id], owed > 0.005 else { return nil }
            let due = text(o["dueDate"])
            return OwedLine(id: id, reference: JobReference.of(o), project: text(o["project"]),
                            client: text(o["client"]), owed: owed, dueDate: due.isEmpty ? nil : due,
                            overdue: Self.owedLineOverdue(o, owedInShopCurrency: owed, settings: settings,
                                                          clients: clients, today: today),
                            store: StoreSaid(o))
        }.sorted { $0.owed > $1.owed }
    }

    /// Owed's amber (C1 · D): `PastPaymentDate`, which reads the job's OWN
    /// currency. `owedByOrder` is the shop's; it only gates "owes at all" for
    /// an ordinary job, but a plan's rows are capped by it, so a plan billed
    /// in another currency is not judged from the converted figure.
    nonisolated static func owedLineOverdue(_ o: [String: JSONValue], owedInShopCurrency owed: Double,
                                            settings: [String: JSONValue], clients: [JSONValue], today: String) -> Bool {
        if case .array(let rows)? = o["instalments"], !rows.isEmpty {
            let own = BookWriter.jobCurrency(order: o, settings: settings, clients: clients)
            let shop: String? = { if case .string(let c)? = settings["currency"] { return c }; return nil }()
            guard own == shop else { return false }
        }
        return BookWriter.pastPaymentDate(order: o, owed: owed, settings: settings, clients: clients, today: today)
    }

    /// Today's End of Day figures, by the Mac's own `EndOfDay.report` and the
    /// shared per-order facts (`endOfDayFacts`): the same day (the shop's
    /// local Gregorian day), the same revenue rule.
    func endOfDay(now: Date = Date()) async throws -> DayReport {
        let store = try book.read()
        func rows(_ key: String) -> [JSONValue]? {
            if case .array(let r)? = store[key] { return r }
            return nil
        }
        let orders = rows("printLog") ?? []
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let facts = try await engine().endOfDayFacts(orders: orders, settings: settings, clients: rows("clients") ?? [])
        let report = EndOfDay.report(day: Calendar.book.dayString(now), orders: orders, facts: facts,
                                     waste: rows("wasteLog") ?? [], time: rows("timeEntries") ?? [],
                                     dayOf: { Calendar.localDay(ofInstant: $0) })
        // Held means held WHOLE, by the scope. The waste log is not in the
        // working set: a phone has it only as the lines it logged itself and
        // the ones a cloud change brought, and a total of those read as the
        // day's waste when it was a part of it.
        return DayReport(report: report, holdsWaste: book.holdsAll("wasteLog"), holdsTime: book.holdsAll("timeEntries"))
    }

    /// One customer's page. Their jobs are those linked by `clientId`, and
    /// unlinked ones under exactly their name — the desktop's own match.
    /// Owed is the shared `owedByOrder` on every job that can owe.
    func customer(id: String) async throws -> CustomerSummary? {
        let store = try book.read()
        func rows(_ key: String) -> [JSONValue] {
            if case .array(let r)? = store[key] { return r }
            return []
        }
        func text(_ v: JSONValue?) -> String {
            if case .string(let s)? = v { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
            return ""
        }
        func number(_ v: JSONValue?) -> Double {
            switch v {
            case .number(let n)?: return n.isFinite ? n : 0
            case .string(let s)?: return Double(s) ?? 0
            default: return 0
            }
        }
        let clients = rows("clients")
        guard case .object(let client)? = clients.first(where: {
            if case .object(let o) = $0, o["id"] == .string(id) { return true }
            return false
        }) else { return nil }
        let names = Set(["name", "nameEn", "nameAr"].map { text(client[$0]).lowercased() }.filter { !$0.isEmpty })
        let theirs: [[String: JSONValue]] = rows("printLog").compactMap { row in
            guard case .object(let o) = row else { return nil }
            let cid = text(o["clientId"])
            if cid == id { return o }
            if cid.isEmpty, names.contains(text(o["client"]).lowercased()) { return o }
            return nil
        }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try engine()
        let currencies: [String: JSONValue] = ((try? await engine.currencies()) ?? [:]).mapValues {
            .object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }
        let canOwe = theirs.filter { !["quote", "cancelled"].contains(text($0["status"])) }
        let owedBy = try await engine.owedByOrder(canOwe.map(JSONValue.object), settings: settings,
                                                  clients: clients, currencies: currencies,
                                                  orders: rows("printLog"))
        let finished: Set<String> = ["completed", "delivered", "shipped", "cancelled"]
        func job(_ o: [String: JSONValue]) -> CustomerSummary.Job {
            let jid = text(o["id"])
            let due = text(o["dueDate"])
            return .init(id: jid, title: text(o["project"]).isEmpty ? jid : text(o["project"]),
                         status: text(o["status"]), dueDate: due.isEmpty ? nil : due,
                         owed: max(0, owedBy[jid] ?? 0))
        }
        let open = theirs.filter { !finished.contains(text($0["status"])) && text($0["status"]) != "quote" }
            .map(job).sorted { ($0.dueDate ?? "9999") < ($1.dueDate ?? "9999") }
        let done = theirs.filter { finished.contains(text($0["status"])) }
            .sorted { text($0["date"]) > text($1["date"]) }.prefix(15).map(job)
        let agreements: [CustomerSummary.Agreement] = {
            guard case .array(let list)? = client["priceList"] else { return [] }
            return list.compactMap { row in
                guard case .object(let a) = row else { return nil }
                return .init(product: text(a["product"]), price: number(a["price"]), note: text(a["note"]))
            }
        }()
        let messages: [CustomerSummary.Message] = {
            guard case .array(let log)? = client["commLog"] else { return [] }
            return log.enumerated().compactMap { i, row -> CustomerSummary.Message? in
                guard case .object(let m) = row else { return nil }
                let note = text(m["note"]).isEmpty ? text(m["text"]) : text(m["note"])
                let at = text(m["at"]).isEmpty ? text(m["date"]) : text(m["at"])
                let mid = text(m["id"])
                let order = text(m["orderId"])
                return .init(id: mid.isEmpty ? "\(i)-\(at)" : mid, kind: text(m["type"]), note: note, at: at,
                             orderId: order.isEmpty ? nil : order)
            }.sorted { $0.at > $1.at }.prefix(30).map { $0 }
        }()
        let terms = Int(number(client["paymentTermsDays"]))
        // Owed is `owedByOrder`'s, in the shop's currency.
        let code = text(settings["currency"])
        return CustomerSummary(
            id: id,
            owed: owedBy.values.filter { $0 > 0.005 }.reduce(0, +),
            creditLimit: max(0, number(client["creditLimit"])),
            paymentTermsDays: max(0, terms),
            currency: code.isEmpty ? nil : code,
            openJobs: open, finishedJobs: Array(done), agreements: agreements, messages: messages,
            historyWindowed: !book.holdsAll("printLog"))
    }

    /// Home's figures, as `design/ios-v2/` Shop Pulse draws them.
    ///
    /// ── THE ONE RULE ────────────────────────────────────────────────────
    ///
    /// The design's: a figure bounded by recency is answerable only when the
    /// book's window reaches PAST the period's start. The phone holds every
    /// unfinished order, every finished one that may still owe
    /// (`BookScope.mayOwe`) and the newest of the rest, so "owed" is always
    /// answerable, and "this month" only if the cut left nothing behind from
    /// the 1st on. The cut says where it was made (`Held.keptAfter`), so this
    /// is read from the scope, never assumed — and an unanswerable figure is nil,
    /// which the screen draws as an em-dash captioned "On the Mac". Never a
    /// zero: a zero is an answer.
    ///
    /// The money is the shop's own rules: `owedByOrder` (credit notes, gift
    /// cards and foreign currency taken into account) and `pnlByPeriod`, the
    /// P&L's month rows — not arithmetic done here.
    ///
    /// ── THE BOOK'S CALENDAR IS GREGORIAN, WHATEVER THE PHONE'S IS ───────
    ///
    /// `pnlByPeriod` keys its rows "2026-09". A phone set to Saudi Arabia runs
    /// Umm al-Qura, so `Calendar.current` made this month "1448-04" and this
    /// year "1448-", matched no row, and every Saudi shop read 0 and 0. Only
    /// the caller's time zone is taken; the calendar is always Gregorian —
    /// the Mac's `Calendar.book` rule (#1568).
    func pulse(now: Date = Date(), calendar callers: Calendar = .current) async throws -> ShopPulse {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = callers.timeZone
        let store = try book.read()
        let status = try await status(today: Self.today())
        let orders: [JSONValue] = { if case .array(let r)? = store["printLog"] { return r }; return [] }()
        let clients: [JSONValue] = { if case .array(let r)? = store["clients"] { return r }; return [] }()
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try engine()
        let currencies: [String: JSONValue] = ((try? await engine.currencies()) ?? [:]).mapValues {
            .object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }

        // Every job that can owe, finished or not — `lib/dashboard-facts.js`
        // and the Mac's `Order.owesAtAll`: a delivered job nobody has paid
        // for is owed. Open work only made Home's Owed short by every unpaid
        // finished job.
        let canOwe = orders.filter {
            if case .object(let o) = $0 { return PaymentTerms.owesAtAll(o) }
            return false
        }
        let owedBy = try await engine.owedByOrder(canOwe, settings: settings, clients: clients, currencies: currencies,
                                                  orders: orders)
        let owing = owedBy.values.filter { $0 > 0.005 }

        // How far back the book reaches: from the SCOPE, not from the oldest
        // finished job it happens to hold. A cut book also holds old jobs
        // that still owe, and one old job folded in by a cloud change, and
        // either read as "this year is complete" when it was not. Every job
        // the cut left behind is no newer than `keptAfter` by any of its
        // stamps, so a period starting after that day is held in full. A day
        // of margin keeps a UTC timestamp from straddling a local midnight.
        // A scope from an older Mac has no cut day: only a whole book answers.
        let scope = book.scope()
        let whole = scope?.isWhole("printLog") ?? false
        let cutDay = scope?.collections["printLog"]?.keptAfter.map { String($0.prefix(10)) }
        let dayFormat = DateFormatter()
        dayFormat.calendar = Calendar(identifier: .gregorian)
        dayFormat.locale = Locale(identifier: "en_US_POSIX")
        dayFormat.timeZone = calendar.timeZone
        dayFormat.dateFormat = "yyyy-MM-dd"
        func reaches(_ start: Date) -> Bool {
            if whole { return true }
            guard let cutDay, let dayBefore = calendar.date(byAdding: .day, value: -1, to: start) else { return false }
            return cutDay < dayFormat.string(from: dayBefore)
        }

        let monthStart = calendar.date(from: calendar.dateComponents([.year, .month], from: now)) ?? now
        let yearStart = calendar.date(from: calendar.dateComponents([.year], from: now)) ?? now
        let rows = try await engine.pnlByPeriod(orders: orders, expenses: [], settings: settings,
                                                clients: clients, currencies: currencies, now: now,
                                                granularity: "month")
        let monthKey = String(format: "%04d-%02d", calendar.component(.year, from: now), calendar.component(.month, from: now))
        let yearPrefix = String(format: "%04d-", calendar.component(.year, from: now))
        let month = rows.first { $0.period == monthKey }?.revenue ?? 0
        let year = rows.filter { $0.period.hasPrefix(yearPrefix) }.reduce(0) { $0 + $1.revenue }

        var currency: String?
        if case .string(let code)? = settings["currency"], !code.isEmpty { currency = code }

        return ShopPulse(inQueue: status.pending, printing: status.printing, post: status.post, qc: status.qc,
                         doneToday: status.completedToday,
                         owed: owing.reduce(0, +), unpaid: owing.count,
                         thisMonth: reaches(monthStart) ? month : nil,
                         thisYear: reaches(yearStart) ? year : nil,
                         currency: currency)
    }

    /// What the design's order page and rows show that the queue does not
    /// carry: the filament and the quantity, keyed by order id.
    ///
    /// From the book, not the wire. `/api/queue` is a contract three products
    /// share (`lib/lan-server.js`, `LanServer.swift`, this app), and widening it
    /// for one screen is a change to all three; the book already holds the
    /// record. A phone with no book simply has no facts, and the screens leave
    /// those lines out rather than inventing them.
    ///
    /// `material` is `lib/order-new.js`'s joined string, which can carry a
    /// dangling ", " for a part with no filament chosen — tidied for display
    /// only. Quantity is the sum of the parts' `qty`, as the cart priced it; a
    /// record from before carts has a top-level `qty` instead.
    func orderFacts() throws -> [String: OrderFacts] {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"] else { return [:] }
        var out: [String: OrderFacts] = [:]
        for row in rows {
            guard case .object(let o) = row, case .string(let id)? = o["id"] else { continue }
            var material: String?
            if case .string(let m)? = o["material"] {
                let parts = m.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                if !parts.isEmpty { material = parts.joined(separator: " · ") }
            }
            func number(_ v: JSONValue?) -> Int? {
                switch v {
                case .number(let n)? where n > 0: return Int(n.rounded())
                case .string(let t)?: return Int(t).flatMap { $0 > 0 ? $0 : nil }
                default: return nil
                }
            }
            var quantity: Int?
            if case .array(let parts)? = o["parts"], !parts.isEmpty {
                quantity = parts.reduce(0) { sum, part in
                    guard case .object(let p) = part else { return sum }
                    return sum + (number(p["qty"]) ?? 1)
                }
            } else {
                quantity = number(o["qty"])
            }
            out[id] = OrderFacts(material: material, quantity: quantity)
        }
        return out
    }

    /// What landed, for pairing's last step — the design's "copying the
    /// shop's book" list. Counted from the book as it now sits on the phone,
    /// so it says what the phone HAS, not what the Mac said it sent.
    func pairingSummary() throws -> PairingSummary {
        let store = try book.read()
        func rows(_ key: String) -> [JSONValue] {
            if case .array(let r)? = store[key] { return r }
            return []
        }
        let finished: Set<String> = ["completed", "delivered", "shipped", "cancelled"]
        let orders = rows("printLog")
        let done = orders.filter { row in
            if case .object(let o) = row, case .string(let st)? = o["status"] { return finished.contains(st) }
            return false
        }.count
        return PairingSummary(settings: store["settings"] != nil,
                              openOrders: orders.count - done,
                              newestFinished: done,
                              finishedWindowed: !book.holdsAll("printLog"),
                              clients: rows("clients").count,
                              inventory: rows("inventory").count,
                              machines: rows("machines").count,
                              omittedAnything: !(book.scope()?.omitted.isEmpty ?? true))
    }

    /// Is there a book on this phone at all?
    ///
    /// `nonisolated` so a read path can ask without hopping onto the actor just
    /// to find out there is nothing to read.
    nonisolated var holdsAnyBook: Bool { book.exists }

    /// What the book on this phone holds of each collection, and what it was
    /// not given — for Settings' "What this phone holds".
    nonisolated func scope() -> BookScope.Taken? { book.scope() }

    /// What this phone was told it is missing, for a screen about to show a total.
    nonisolated func holdsAll(_ collection: String) -> Bool { book.holdsAll(collection) }

    // MARK: - The queue, through the shared rule

    func queue() async throws -> [QueueOrder] {
        let store = try book.read()
        let json = try await engine().lanQueueBody(store: .object(store))
        let orders = try JSONDecoder().decode([QueueOrder].self, from: Data(json.utf8))
        // The book holds the machines as well as the jobs, so the printer can be
        // named here rather than left as an id the screens cannot render. Done
        // once, at the point the two are together, instead of threading the
        // machine list through every row that wants to draw a printer.
        let machines = (try? self.machinesUnsafe(from: store)) ?? []
        return orders.map { $0.namingMachine(from: machines) }
    }

    /// The open jobs in the one order every app works them in, those on hold included
    /// (`JobOrder`). Straight from the records: the queue's own answer has no priority word, no day
    /// it was made and no held job.
    func openJobs(now: Date = Date(), zone: TimeZone = .current) throws -> OpenJobs {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"] else { return OpenJobs(printLog: [], machines: [], now: now, zone: zone) }
        return OpenJobs(printLog: rows, machines: (try? machinesUnsafe(from: store)) ?? [], now: now, zone: zone)
    }

    /// What the shop says is on a printer (the machine's own `loaded` rows, kept clean by
    /// `lib/machine-edit.js`), each colour by its everyday name. Not a reading of the printer.
    func loadedFilament(machineId: String, lang: String) async throws -> [LoadedFilament] {
        guard case .array(let machines)? = try book.read()["machines"] else { return [] }
        let row = machines.lazy.compactMap { v -> [String: JSONValue]? in
            guard case .object(let o) = v, o["id"] == .string(machineId) else { return nil }
            return o
        }.first
        guard case .array(let loaded)? = row?["loaded"] else { return [] }
        var out: [LoadedFilament] = []
        for case .object(let o) in loaded {
            func text(_ key: String) -> String {
                if case .string(let s)? = o[key] { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
                return ""
            }
            let hex = PrinterTray.isPlainHex(text("hex").uppercased()) ? text("hex").uppercased() : nil
            guard hex != nil || !text("material").isEmpty else { continue }
            var name: String?
            if let hex { name = try? await engine().colourName(hex: hex, lang: lang) }
            out.append(LoadedFilament(id: out.count, hex: hex, name: [text("material"), name ?? ""].filter { !$0.isEmpty }.joined(separator: " ")))
        }
        return out
    }

    /// The machines out of an already-read store, so `queue()` does not read the
    /// book from disk twice for one screen.
    private func machinesUnsafe(from store: [String: JSONValue]) throws -> [MachineInfo] {
        guard case .array(let rows)? = store["machines"] else { return [] }
        let data = try JSONEncoder().encode(JSONValue.array(rows))
        return try JSONDecoder().decode([MachineInfo].self, from: data)
    }

    /// The masthead figures, also the Mac's own rule rather than a second count.
    func status(today: String = BookReader.today()) async throws -> ShopStatus {
        let store = try book.read()
        let json = try await engine().lanStatusBody(store: .object(store), today: today)
        return try JSONDecoder().decode(ShopStatus.self, from: Data(json.utf8))
    }

    /// The shop's own day, not UTC — `completedToday` means today where the shop is.
    /// From the calendar's fields, as the Mac's `Shop.localDay`: those
    /// truncate, where a DateFormatter rounds to the millisecond first and
    /// writes 23:59:59.9996 as the next day (#3256).
    nonisolated static func today(_ now: Date = Date()) -> String {
        BookWriter.localDay(now)
    }

    // MARK: - What this phone has changed and the Mac has not seen

    /// The edits made on this phone since the Mac last handed over the book.
    ///
    /// ── IT IS THE SHOP'S OWN RULE, NOT A SECOND ONE ──────────────────────
    ///
    /// `KhaytCloudOutbox.changesToSend` is what the desktop already uses to
    /// decide what to push, and it is what runs here — over the book and the
    /// baseline. The phone does not get a private theory about what counts as a
    /// change, which matters because the answer has to survive a round trip: the
    /// Mac folds this with `KhaytSync.applyDeltas`, the same pair of rules that
    /// have been moving records between devices since before the phone existed.
    ///
    /// ── WHY A PARTIAL BOOK CANNOT DELETE A SHOP'S HISTORY ────────────────
    ///
    /// The phone holds a working set — 200 finished orders out of a possible
    /// 3,140. Handing that to a rule that diffs two stores sounds alarming: the
    /// 2,940 it does not have look, at a glance, like records it deleted.
    ///
    /// They are not, and this is a property of the rule rather than caution
    /// here: `changesToSend` emits a delta only for a record PRESENT locally at
    /// a higher rev, and takes tombstones only from the store's own
    /// `tombstones` collection. Absence says nothing. Verified against the rule
    /// directly, not assumed.
    ///
    /// The consequence is that a deletion made on the phone has to be SAID:
    /// removing a row is not enough on its own. `StoreWriter.update` says it,
    /// recording a tombstone for every record a write removes — which is how
    /// a spool deleted or a request declined here reaches the Mac.
    ///
    /// Returns nil when there is no baseline: a phone that has never been given
    /// the book has not changed anything, and has nothing to say.
    /// Before any sync reads the notes or the baseline (Dev Hub review of
    /// #3089): a pull a kill cut short is settled, and a corrupt notes file
    /// is put right with every pending edit judged stale, never sent as fresh
    /// (`CompanionBook.replaceCorruptBaseRevs`). Returns how many edits were
    /// handed to the Mac to check, nil when the notes were fine.
    @discardableResult
    func healSyncNotes(now: Date = Date()) async throws -> Int? {
        // No book: nothing to settle or put right (and the gate would refuse).
        guard book.exists else { return nil }
        try book.settleInterruptedSwap()
        guard book.baseRevsState == .corrupt else { return nil }
        let baseline: [String: JSONValue]
        switch book.readBaseline() {
        case .held(let held): baseline = held
        case .unreadable: throw CompanionBook.Failure.baselineUnreadable
        case .absent: baseline = [:]
        }
        // Every pending edit goes to the owner (import once, item 12): held
        // from this moment, never sent as fresh and never folded over, and
        // the owner applies or declines each on the Mac, whose plan checks
        // each base. Not dropped: one broken sidecar file is no reason to
        // lose the shop's work (Dev Hub review of #3089). The base each
        // request names is the baseline's rev, the last copy this phone saw
        // of the Mac's; the true one is what was lost.
        let mine = try book.read(), held = try ImportHold.read(book)
        let local = ImportHold.sendable(mine, baseline: baseline, held: held)
        let outbox = try await Self.outbox(engine(), local: local, server: baseline)
        let revs = Self.baseRevs(of: outbox, baseline: baseline, held: [:])
        let bodies = ImportHold.requests(outbox: outbox, baseRevs: revs, local: local, measuredAt: now,
                                         newId: { UUID().uuidString.lowercased() })
        var keys: Set<String> = []
        if !bodies.isEmpty {
            // The Mac this book came from: where the owner decides.
            let mac = UserDefaults.standard.string(forKey: "khayt.bookMacIdentity").flatMap { $0.isEmpty ? nil : $0 }
            var all = held.filter { !$0.isReleased }
            for body in bodies {
                guard case .string(let id)? = body["requestId"] else { continue }
                let request = ImportHold.Request(requestId: id, body: .object(body), macIdentityKey: mac, sentAt: now,
                                                 accepted: false, decision: nil, clearedHere: false)
                keys.formUnion(request.keys)
                all.append(request)
            }
            // Held FIRST: a kill before the notes are replaced heals again,
            // and finds these already held.
            try ImportHold.write(all, to: book)
        }
        return try book.replaceCorruptBaseRevs(with: revs, handedOver: keys.count, now: now)
    }

    func pendingChanges() async throws -> KhaytEngine.Outbox? {
        try await pendingSnapshot()?.outbox
    }

    /// The outbox AND the book it was measured from. A sender hands `book`
    /// to `CompanionBook.markSynced` once upstream has taken the outbox, so
    /// anything written here while the send was in flight stays pending.
    /// `withholding`: keys held out of this send only (an expense the Mac
    /// could not judge yet), measured at the baseline like a held one.
    func pendingSnapshot(withholding: Set<String> = []) async throws -> (outbox: KhaytEngine.Outbox, book: [String: JSONValue],
                                                                         baseRevs: [String: Double])? {
        try await healSyncNotes()
        guard let baseline = book.baseline() else { return nil }
        // Held for the owner (item 12): measured as the baseline has them, so
        // they are never sent and `markSynced` never moves past them.
        let mine = try book.read(), held = try ImportHold.read(book)
        let local = ImportHold.overlay(ImportHold.sendable(mine, baseline: baseline, held: held), from: baseline, keys: withholding)
        let outbox = try await Self.outbox(engine(), local: local, server: baseline)
        let revs = Self.baseRevs(of: outbox, baseline: baseline, held: try book.baseRevs())
        // A held key's note is kept: it is not sent, but it is still this
        // phone's edit, made from that rev.
        try book.writeBaseRevs(ImportHold.withHeldRevs(revs, noted: try book.baseRevs(),
                                                   frozen: ImportHold.frozen(mine, held: held).union(withholding)))
        return (outbox, local, revs)
    }

    /// The rev each delta's record started from: the one already noted, else
    /// the baseline's copy (this is the edit's first measurement, so the
    /// baseline is still the copy it was made from). None for a record the
    /// baseline does not hold: this phone created it. Only records still in
    /// the outbox are kept, so a note for an edit upstream outranked or that
    /// went another way does not linger.
    /// The Mac refused a send as STALE (409, `lib/sync.js staleDeltas`): these
    /// records changed there since this phone's base. Each takes the Mac's
    /// copy as it came down (`upstream`, just adopted), or leaves the phone
    /// when the Mac no longer has it, so this phone's edit to it is dropped,
    /// never re-sent over the Mac's change. No field is merged: a record is
    /// whole, and a money field derived from another (a void's `paidAtVoid`)
    /// would be wrong on the Mac's copy. Returns the records an edit was
    /// really dropped from, with what the person would call them, so the
    /// loss is said by name. Only keys with a held or baseline rev are taken:
    /// a record this phone created is never stale, and never dropped here.
    struct Dropped: Equatable, Sendable {
        let key: String
        let name: String
        let deleted: Bool
    }

    /// The book as it was before the pull that came first: what this phone
    /// had edited, and the base it was edited from. The pull's own fold may
    /// already have taken the Mac's copy of a record; its edit is named too.
    struct BeforePull: Sendable {
        let local: [String: JSONValue]
        let baseline: [String: JSONValue]
        let held: [String: Double]
    }

    func beforePull() throws -> BeforePull {
        BeforePull(local: try book.read(), baseline: book.baseline() ?? [:], held: try book.baseRevs())
    }

    /// `stale` is what the Mac named: each `collection/id`, and whether the
    /// Mac no longer has it (its `rev` null). Only keys this phone SENT in the
    /// refused batch are taken (`sent`): a name the phone never sent drops or
    /// names nothing. Absence from the pull is NOT absence from the Mac: the
    /// pull is the scope's working set (open jobs, the newest finished), so a
    /// job the Mac changed and finished may be left out of it while still
    /// there. Only `gone` says the Mac deleted it.
    ///
    /// `landed`: what this phone had is on the Mac's copy, so no job is named;
    /// a payment never sent from here may still be a second, equal one
    /// (`sayMoneyNotKept` tells them apart).
    func takeUpstream(_ stale: [String: Bool], sent: Set<String>, from upstream: [String: JSONValue],
                      before: BeforePull) throws -> (dropped: [Dropped], landed: Set<String>) {
        let held = before.held, baseline = before.baseline
        let keys = Set(stale.keys).intersection(sent)
        for _ in 1...3 {
            let local = try book.read()
            let noted = try book.baseRevs()
            var next = local
            var dropped: [Dropped] = [], landed: Set<String> = []
            var resolved: Set<String> = []
            for key in keys.sorted() {
                guard let slash = key.firstIndex(of: "/") else { continue }
                let collection = String(key[..<slash]), id = String(key[key.index(after: slash)...])
                func row(_ store: [String: JSONValue]) -> [String: JSONValue]? {
                    guard case .array(let rows)? = store[collection] else { return nil }
                    for case .object(let r) in rows where r["id"] == .string(id) { return r }
                    return nil
                }
                // Created here, never on the Mac: not this phone's edit OF a Mac record.
                guard held[key] != nil || row(baseline) != nil else { continue }
                let gone = stale[key] ?? false
                let mine = row(before.local), now = row(local), pulled = row(upstream)
                // The pull moved this edit onto the Mac's copy (`pageOnly`): it
                // is not stale any more, and goes with the resend.
                if let now, let pulled, let was = row(baseline), now != pulled, noted[key] == Self.rev(pulled),
                   PortalMark.same(pulled, was) { continue }
                resolved.insert(key)
                // On the Mac, newer, but outside what the pull brought: this
                // phone's edit or delete of it is dropped all the same, and the
                // record leaves the phone (it is outside the working set; the
                // baseline does not hold it either, so leaving is not a delete).
                let outOfScope = pulled == nil && !gone
                // What this phone had is what the Mac has: no edit was lost.
                if !outOfScope, mine.map(JSONValue.object) == pulled.map(JSONValue.object) { continue }
                // The same, and the computer has published the page since (a send
                // whose reply was lost): its copy is taken and the job not named.
                // An edit made while the copy came down moves onto it.
                if collection == "printLog", let mine, let pulled, PortalMark.same(mine, pulled) {
                    if let now, now != pulled {
                        let row = PortalMark.same(now, pulled) ? pulled : Self.onto(pulled, now)
                        next = ImportHold.overlay(next, from: [collection: .array([.object(row)])], keys: [key])
                    }
                    landed.insert(key)
                    continue
                }
                if now.map(JSONValue.object) != pulled.map(JSONValue.object) {
                    guard case .array(var rows) = next[collection] ?? .array([]) else { continue }
                    let at = rows.firstIndex { if case .object(let r) = $0 { return r["id"] == .string(id) }; return false }
                    switch (at, pulled) {
                    case (let at?, let theirs?): rows[at] = .object(theirs)
                    case (let at?, nil): rows.remove(at: at)
                    case (nil, let theirs?): rows.append(.object(theirs))
                    case (nil, nil): break
                    }
                    next[collection] = .array(rows)
                }
                // A delete of it waiting here goes too, unless the Mac deleted
                // it as well: the Mac's copy stands (a stale delete is a stale
                // edit, review Dec 4; out of the pull is not deleted, #3013).
                if !gone, case .array(let stones)? = next["tombstones"] {
                    next["tombstones"] = .array(stones.filter {
                        guard case .object(let t) = $0 else { return true }
                        return !(t["collection"] == .string(collection) && t["id"] == .string(id))
                    })
                }
                // Quiet only when the copy replaced, as it is NOW, holds nothing
                // of a person's either: a payment recorded while the book was
                // coming down is not in `mine` (Fable, #3595 T1).
                if let mine, let was = row(baseline), Self.onlyTaxQr(mine, from: was),
                   now == pulled || now.map({ Self.onlyTaxQr($0, from: was) }) == true { continue }
                dropped.append(Dropped(key: key, name: Self.recordName(collection, mine ?? pulled ?? row(baseline), id: id),
                                       deleted: gone))
            }
            let unchanged = next == local
            if try unchanged || book.swap(from: local, to: next) {
                // From the revs AS THE PULL LEFT THEM, not the snapshot: the
                // pull noted every other edit's base, and only the records
                // resolved here lose theirs (their copy is the Mac's now, so a
                // later edit is based on the Mac's rev). Review Dec 4, #3014;
                // a key not resolved keeps its base (#3013 review).
                var revs = try book.baseRevs()
                for key in resolved { revs[key] = nil }
                try book.writeBaseRevs(revs)
                return (dropped, landed)
            }
        }
        throw CompanionBook.Failure.busy
    }

    /// What a person calls a record: a job by its project and customer, a
    /// customer by name, anything else by its name or id.
    nonisolated static func recordName(_ collection: String, _ record: [String: JSONValue]?, id: String) -> String {
        func text(_ k: String) -> String? {
            if case .string(let s)? = record?[k] { let t = s.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? nil : t }
            return nil
        }
        let named: [String?]
        switch collection {
        case "printLog": named = [text("project") ?? text("title"), text("client")]
        case "clients": named = [text("name")]
        // An expense has no name: what it was for, and its day.
        case "expenses": named = [text("note") ?? text("category"), text("date")]
        default: named = [text("name") ?? text("title") ?? text("material")]
        }
        let parts = named.compactMap { $0 }.map { String($0.prefix(60)) }
        return parts.isEmpty ? id : parts.joined(separator: " · ")
    }

    /// The rev each edit started from: noted before, else the baseline's. None for a record the
    /// baseline never had: this phone made it.
    nonisolated static func baseRevs(of outbox: KhaytEngine.Outbox, baseline: [String: JSONValue],
                                     held: [String: Double]) -> [String: Double] {
        var out: [String: Double] = [:]
        for key in sentKeys(of: outbox).sorted() {
            guard let slash = key.firstIndex(of: "/") else { continue }
            let collection = String(key[..<slash]), id = String(key[key.index(after: slash)...])
            if let rev = held[key] { out[key] = rev; continue }
            guard case .array(let rows)? = baseline[collection] else { continue }
            for case .object(let row) in rows where row["id"] == .string(id) {
                // A record saved before records had a rev is at 0, as `lib/sync.js revOf` reads it. Left
                // unnoted, its edit took the base from the copy the next pull brought, looked made
                // from it, and replaced it (a payment the computer took).
                if case .number(let rev)? = row["rev"], rev.isFinite, rev > 0 { out[key] = rev } else { out[key] = 0 }
                break
            }
        }
        return out
    }

    /// Every `collection/id` an outbox carries: an edit's record, and a
    /// delete's tombstone — both judged against the base they were made from
    /// (the Mac checks tombstones too).
    nonisolated static func sentKeys(of outbox: KhaytEngine.Outbox) -> Set<String> {
        let edited: [(String, String)] = outbox.deltas.compactMap {
            guard case .object(let d) = $0, case .string(let c)? = d["collection"], case .object(let r)? = d["record"],
                  case .string(let id)? = r["id"] else { return nil }
            return (c, id)
        } + outbox.tombstones.compactMap {
            guard case .object(let t) = $0, case .string(let c)? = t["collection"], case .string(let id)? = t["id"] else { return nil }
            return (c, id)
        }
        return Set(edited.map { $0.0 + "/" + $0.1 })
    }

    /// The outbox with `baseRev` on each delta of a record this phone edited
    /// (on the delta, not in the record), for both ways home: `POST
    /// /api/store/deltas` and the cloud chain. A reader that predates the
    /// field ignores it.
    nonisolated static func annotated(_ outbox: KhaytEngine.Outbox, baseRevs: [String: Double]) -> KhaytEngine.Outbox {
        let deltas: [JSONValue] = outbox.deltas.map { delta in
            guard case .object(var d) = delta, case .string(let collection)? = d["collection"],
                  case .object(let r)? = d["record"], case .string(let id)? = r["id"],
                  let rev = baseRevs[collection + "/" + id] else { return delta }
            d["baseRev"] = .number(rev)
            return .object(d)
        }
        let tombstones: [JSONValue] = outbox.tombstones.map { stone in
            guard case .object(var t) = stone, case .string(let collection)? = t["collection"],
                  case .string(let id)? = t["id"], let rev = baseRevs[collection + "/" + id] else { return stone }
            t["baseRev"] = .number(rev)
            return .object(t)
        }
        return KhaytEngine.Outbox(deltas: deltas, tombstones: tombstones,
                                  cursor: outbox.cursor, settingsDiffer: outbox.settingsDiffer)
    }

    /// `annotated(…).wire`: what the Mac's delta route is sent.
    nonisolated static func wire(_ outbox: KhaytEngine.Outbox, baseRevs: [String: Double]) -> [String: JSONValue] {
        annotated(outbox, baseRevs: baseRevs).wire
    }

    /// Collections the phone READS and never sends. The catalogue reaches
    /// the phone without the Mac's file paths and documents (`BookScope.trimmed`),
    /// and sync replaces whole records: a product sent back from here would
    /// wipe them on the Mac. So they are left out of every outbox, whatever
    /// happened to them on the phone.
    nonisolated static let neverSent: Set<String> = ["products"]

    /// What this phone sends: `changesToSend` over everything but `neverSent`.
    /// Every outbox on the phone is built here.
    nonisolated static func outbox(_ engine: KhaytEngine, local: [String: JSONValue],
                                   server: [String: JSONValue]) async throws -> KhaytEngine.Outbox {
        func without(_ store: [String: JSONValue]) -> [String: JSONValue] {
            var out = store
            for c in neverSent { out.removeValue(forKey: c) }
            // A removal travels as a tombstone in its own list: one naming a
            // never-sent collection stays behind too, or a product deleted
            // here would delete it on the Mac.
            if case .array(let stones)? = out["tombstones"] {
                out["tombstones"] = .array(stones.filter { stone in
                    guard case .object(let o) = stone, case .string(let c)? = o["collection"] else { return true }
                    return !neverSent.contains(c)
                })
            }
            return out
        }
        return try await engine.changesToSend(local: without(local), server: without(server))
    }

    /// Has this phone got anything to send?
    ///
    /// Separate from `pendingChanges` so a screen can ask the cheap question —
    /// a badge, a "waiting to sync" line — without the engine crossing.
    func hasPendingChanges() async -> Bool {
        guard let outbox = try? await pendingChanges() else { return false }
        return !outbox.isEmpty
    }

    // MARK: - The collections that are records as they stand

    func recentOrders(limit: Int = 40, status: String? = nil) throws -> [OrderLogEntry] {
        var store = try book.read()
        // `priceToSet` as the shared rule reads it, and no 0 beside it.
        if case .array(let jobs)? = store["printLog"] {
            store["printLog"] = .array(jobs.map { row in
                guard case .object(var o) = row, o["priceToSet"] != nil else { return row }
                let needed = PriceToSet.isNeeded(o)
                o["priceToSet"] = needed ? .bool(true) : nil
                if needed { o["price"] = .null }
                return .object(o)
            })
        }
        var rows: [OrderLogEntry] = try decode("printLog", from: store)
        if let status, !status.isEmpty {
            rows = rows.filter { $0.status == status }
        }
        // Newest first, which is what the screen shows and what `limit` means.
        rows.sort { ($0.date ?? "") > ($1.date ?? "") }
        return Array(rows.prefix(max(0, limit)))
    }

    /// How much of the order history this phone holds, when it holds only part.
    ///
    /// `nil` when it has all of it — and also when it has no idea, because a
    /// phone that cannot say what it is missing must not claim to be complete.
    /// The screen shows nothing in either case; the difference only matters if
    /// something ever starts totalling history, which is what `holdsAll` is for.
    nonisolated func orderHistoryWindow() -> HeldWindow? {
        guard let held = book.scope()?.collections["printLog"],
              !held.whole, let available = held.available else { return nil }
        return HeldWindow(sent: held.sent, available: available)
    }

    /// Each spool with the shop's low-stock threshold beside it, so "low"
    /// is the shared rule's (`InventorySpool.isLowStock`).
    func inventory() throws -> [InventorySpool] {
        let store = try book.read()
        var spools: [InventorySpool] = try decode("inventory", from: store)
        if case .object(let s)? = store["settings"], let t = ReorderRules.unitNum(s["lowStockThreshold"]) {
            for i in spools.indices { spools[i].shopLowThreshold = t }
        }
        return spools
    }
    /// The shop's clients, each under the name the shop actually calls them.
    ///
    /// The store holds `nameEn`, `nameAr`, `nameTr` — whatever the shop writes
    /// in — and the choice between them is `lib/content-languages.js`'s, not
    /// this app's. `/api/clients` applies that rule before it sends a name; a
    /// device reading the book has to apply it itself, or fall through to
    /// showing the customer's id.
    func clients() async throws -> [Client] {
        let store = try book.read()
        var clients: [Client] = try decode("clients", from: store)
        guard case .array(let rows)? = store["clients"], rows.count == clients.count else {
            return clients
        }
        let records = rows.compactMap { row -> [String: JSONValue]? in
            guard case .object(let o) = row else { return nil }
            return o
        }
        guard records.count == clients.count else { return clients }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        let language = Locale.current.language.languageCode?.identifier ?? "en"
        guard let names = try? await engine().clientNames(records, settings: settings,
                                                          language: language) else {
            return clients
        }
        for i in clients.indices where i < names.count {
            let resolved = names[i].trimmingCharacters(in: .whitespacesAndNewlines)
            if !resolved.isEmpty { clients[i].name = resolved }
        }
        return clients
    }
    func machines() throws -> [MachineInfo] { try decode("machines") }

    func waitingList() throws -> [WaitingListItem] {
        // The desktop drops declined requests before sending them, so a phone
        // reading the records itself has to drop them too or it shows a triage
        // list somebody already finished with. One line, and it is the only
        // piece of `lib/lan-server.js`'s projection repeated here — worth
        // knowing if that rule ever grows.
        try decode("waitingList").filter { $0.status != "declined" }
    }

    /// Decode one collection straight out of the book.
    ///
    /// Through `JSONValue` and back rather than by hand: the models already know
    /// how to read a record — `InventorySpool` has a custom decoder for
    /// `weightRemaining` precisely because that is the store's spelling — and
    /// writing a second mapping here would be the thing this whole arrangement
    /// exists to avoid.
    private func decode<T: Decodable>(_ collection: String) throws -> [T] {
        try decode(collection, from: book.read())
    }

    private func decode<T: Decodable>(_ collection: String,
                                      from store: [String: JSONValue]) throws -> [T] {
        guard case .array(let rows)? = store[collection] else { return [] }
        let data = try JSONEncoder().encode(JSONValue.array(rows))
        return try JSONDecoder().decode([T].self, from: data)
    }
}

/// What Shop Pulse shows. A money figure the book cannot answer is nil — the
/// screen's em-dash, "On the Mac" — and never a zero.
/// See `BookReader.pairingSummary()`.
struct PairingSummary: Equatable, Sendable {
    var settings: Bool
    var openOrders: Int
    var newestFinished: Int
    /// Whether the finished orders are the newest few rather than all of them —
    /// the design marks that row in amber.
    var finishedWindowed: Bool
    var clients: Int
    var inventory: Int
    var machines: Int
    var omittedAnything: Bool
}

/// See `BookReader.loadedFilament(machineId:lang:)`: "PETG Black" and its colour.
struct LoadedFilament: Identifiable, Equatable, Sendable {
    let id: Int
    let hex: String?
    let name: String
}

/// See `BookReader.orderFacts()`.
struct OrderFacts: Equatable, Sendable {
    var material: String?
    var quantity: Int?
}

/// Today, closed — the Mac's End of Day Report (`EndOfDay` in KhaytCore),
/// with whether the phone holds ALL of the waste log and the time entries
/// (`CompanionBook.holdsAll`; a phone normally does not, and those figures
/// are the Mac's).
struct DayReport: Sendable {
    let report: EndOfDay
    let holdsWaste: Bool
    let holdsTime: Bool
}

/// One customer, as the phone's book has them: what they owe, their terms,
/// their jobs, what they have agreed to pay, and the messages sent them.
struct CustomerSummary: Sendable {
    struct Job: Identifiable, Sendable, Equatable {
        let id: String
        let title: String
        let status: String
        let dueDate: String?
        let owed: Double
    }
    struct Agreement: Sendable, Equatable {
        let product: String
        let price: Double
        let note: String
    }
    struct Message: Identifiable, Sendable, Equatable {
        let id: String
        let kind: String
        let note: String
        let at: String
        let orderId: String?
    }
    let id: String
    let owed: Double
    let creditLimit: Double
    let paymentTermsDays: Int
    let currency: String?
    let openJobs: [Job]
    let finishedJobs: [Job]
    let agreements: [Agreement]
    let messages: [Message]
    /// The phone holds the newest finished jobs, not all: the history and
    /// any figure over it may be short.
    let historyWindowed: Bool

    var isOverLimit: Bool { creditLimit > 0 && owed > creditLimit + 0.005 }
}

struct ShopPulse: Equatable, Sendable {
    var inQueue: Int
    var printing: Int
    var post: Int
    var qc: Int
    var doneToday: Int
    var owed: Double
    var unpaid: Int
    var thisMonth: Double?
    var thisYear: Double?
    var currency: String?
}

/// One open job with money still owed on it — a line of "Who owes".
struct OwedLine: Identifiable, Equatable, Sendable {
    let id: String
    /// What a person reads for the job (`JobReference`); `id` stays the key.
    var reference: String = ""
    let project: String
    let client: String
    /// In the shop's currency, by the shared rule (`owedByOrder`).
    let owed: Double
    let dueDate: String?
    /// Past its payment date (`PastPaymentDate`, C1 · D): the figure is amber.
    var overdue = false
    /// What only the online store knows of its payment (`StoreMarks`).
    var store: StoreSaid? = nil
}

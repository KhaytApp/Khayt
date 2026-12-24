import Foundation
import KhaytCore

/// A payment or refund recorded on this phone, as the shared rule wrote it on
/// the job: one dated row of `paymentLog`, `overpaid.refunds` or
/// `paidAfterVoid.refunds`. Read off the job, never worked out here.
///
/// ── WHY ──────────────────────────────────────────────────────────────────
///
/// A job goes to the shop's computer whole. When the job changed there first,
/// the computer's copy stands and the phone's edit to it is dropped: right for
/// the book, but a dropped PAYMENT is money in the drawer that no book holds.
/// Naming the job was not enough (Dev Hub, Dec 24): the strip says how much,
/// when and how, until the person dismisses it or records it again. It is
/// never put back on its own: the desk may have entered the same cash, and
/// money counted twice without a question is worse.
struct MoneyMade: Codable, Equatable, Sendable, Identifiable {
    let id: String
    /// `printLog/<id>`.
    let key: String
    let refund: Bool
    /// Which list of the job the row is in, and its place there.
    let list: String
    let index: Int
    let amount: Double
    let currency: String?
    let places: Int
    let day: String?
    let method: String?
    let project: String?
    let number: String

    private static let lists = ["paymentLog", "overpaid.refunds", "paidAfterVoid.refunds"]

    private static func rows(_ order: [String: JSONValue], _ list: String) -> [JSONValue] {
        let path = list.split(separator: ".").map(String.init)
        var at = order
        for step in path.dropLast() {
            guard case .object(let o)? = at[step] else { return [] }
            at = o
        }
        guard case .array(let rows)? = at[path[path.count - 1]] else { return [] }
        return rows
    }

    /// The rows one write added to a job. A correction downwards is no money
    /// taken, and `combined` is money the job held before it had a log.
    static func added(_ key: String, from before: [String: JSONValue], to after: [String: JSONValue],
                      in root: [String: JSONValue]) -> [MoneyMade] {
        var out: [MoneyMade] = []
        for list in lists {
            let had = rows(before, list), has = rows(after, list)
            guard has.count > had.count else { continue }
            let refund = list != "paymentLog"
            for i in had.count..<has.count {
                guard case .object(let row) = has[i], row["combined"] != .bool(true), row["undated"] != .bool(true),
                      case .number(let amount)? = row["amount"], amount.isFinite, amount > 0.0005 else { continue }
                func text(_ v: JSONValue?) -> String? {
                    guard case .string(let s)? = v else { return nil }
                    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    return t.isEmpty ? nil : t
                }
                var settings: [String: JSONValue] = [:]
                if case .object(let s)? = root["settings"] { settings = s }
                var clients: [JSONValue] = []
                if case .array(let c)? = root["clients"] { clients = c }
                out.append(MoneyMade(id: UUID().uuidString.lowercased(), key: key, refund: refund, list: list, index: i,
                                     amount: amount,
                                     currency: BookWriter.jobCurrency(order: after, settings: settings, clients: clients),
                                     places: BookWriter.moneyPlaces(order: after, settings: settings, clients: clients),
                                     day: text(row["at"]), method: text(row["method"]), project: text(after["project"]),
                                     number: BookReader.reference(after)))
            }
        }
        return out
    }

    /// The job already holds this very row: it was sent, and the edit that is
    /// lost now is a later one.
    func isOn(_ order: [String: JSONValue]?) -> Bool {
        guard let order else { return false }
        let rows = Self.rows(order, list)
        guard rows.indices.contains(index), case .object(let row) = rows[index],
              case .number(let n)? = row["amount"], abs(n - amount) < 0.0005 else { return false }
        func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v, !s.isEmpty { return s }; return nil }
        return text(row["at"]) == day && text(row["method"]) == method
    }

    /// The same money recorded again: the line has done its work. The same
    /// place in the list too, or the next equal instalment would clear the
    /// line of one never entered again (Fable, #3597 F3).
    func isAgain(_ other: MoneyMade) -> Bool {
        key == other.key && list == other.list && index == other.index && abs(amount - other.amount) < 0.0005
    }

    /// "65.00 SAR (Cash, 24 Dec 2026)", then the job.
    @MainActor var line: String { say(refund ? "pay.refund_not_kept" : "pay.payment_not_kept") }
    /// An equal row stands already, from another device.
    @MainActor var softLine: String { say(refund ? "pay.refund_maybe_twice" : "pay.payment_maybe_twice") }

    @MainActor private func say(_ words: String) -> String {
        var how: [String] = []
        if let method { how.append(BookWriter.paymentMethods.contains(method) ? L10n.tr("pay.method.\(method)") : method) }
        if let day { how.append(DueDateParser.display(day) ?? day) }
        let money = Money.text(amount, currency, places: places) + (how.isEmpty ? "" : " (" + how.joined(separator: " · ") + ")")
        let job = [project, number].compactMap { $0 }.map(ImportOnce.stripBidi).joined(separator: " · ")
        return L10n.format(words, money, job)
    }
}

/// What this phone recorded that the last known shop's copy does not hold yet.
/// Taken before the book moves: the fold takes a replaced edit's journal
/// entry with it.
struct MoneyWaiting: Sendable {
    struct Row: Sendable {
        let made: MoneyMade
        /// An earlier send carried it, and its outcome is not known.
        var carried: Bool
    }
    var rows: [Row] = []

    static func read(_ book: CompanionBook, baseline: [String: JSONValue]) -> MoneyWaiting {
        MoneyWaiting(rows: EditJournal.read(book).flatMap { entry in
            (entry.made ?? []).filter { !$0.isOn(ImportHold.row(baseline, $0.key)) }
                .map { Row(made: $0, carried: entry.carried == true) }
        })
    }

    /// Both readings, each row once.
    func with(_ other: MoneyWaiting) -> MoneyWaiting {
        var out = rows
        for r in other.rows {
            if let at = out.firstIndex(where: { $0.made.id == r.made.id }) {
                out[at].carried = out[at].carried || r.carried
            } else { out.append(r) }
        }
        return MoneyWaiting(rows: out)
    }

    func carried() -> MoneyWaiting { MoneyWaiting(rows: rows.map { Row(made: $0.made, carried: true) }) }
}

extension KhaytAPIClient {

    func moneyWaiting() -> MoneyWaiting {
        guard let book else { return MoneyWaiting() }
        return .read(book, baseline: book.baseline() ?? [:])
    }

    /// `keys` lost this phone's edit to the shop's copy: any payment or refund
    /// among them is said with its figure. `before` was read before the book
    /// moved; one recorded since is read from the journal. Called once the
    /// copy that stands is in the book.
    ///
    /// The row has no id, so an equal row there (place, amount, day, method)
    /// is this payment only if a send may have landed it: then nothing is
    /// said. Never sent, it is somebody else's, and perhaps a second payment:
    /// said softly (Fable, #3597 F2). One written since `before` and ON the
    /// copy that stands was written onto that copy: it is not lost, and
    /// waits to be sent (D2).
    func sayMoneyNotKept(_ keys: Set<String>, before: MoneyWaiting) {
        guard !keys.isEmpty, let book else { return }
        let now = (try? book.read()) ?? [:]
        var lines: [NotSaved] = []
        let known = Set(before.rows.map(\.made.id))
        for row in before.with(moneyWaiting()).rows where keys.contains(row.made.key) && !moneySaid.contains(row.made.id) {
            let there = row.made.isOn(ImportHold.row(now, row.made.key))
            if there, row.carried || !known.contains(row.made.id) { continue }
            moneySaid.insert(row.made.id)
            lines.append(NotSaved(line: there ? row.made.softLine : row.made.line, record: nil,
                                  shop: settings.macIdentityKey, money: row.made))
        }
        if !lines.isEmpty { addNotSaved(lines) }
    }

    /// Record money on a job (`body` is the write alone, never the send after
    /// it). While the computer's copy of a refused job is being taken over
    /// this phone's, a payment written into it would go with the old copy: it
    /// waits, and is refused if the job came back different, so the sheet
    /// shows the new figures first. The engine is loaded inside `body`: a copy
    /// that lands while it loads would otherwise go unnoticed.
    func recordingMoney<T>(_ orderId: String, changed: Error = BookWriter.Refusal.paymentRefused("changed", L10n.tr("above.changed")),
                           _ body: () async throws -> T) async throws -> T {
        if takingTheComputersCopy > 0 {
            let shown = jobContent(orderId)
            checkingTheJob = true
            defer { checkingTheJob = false }
            let clock = ContinuousClock(), until = clock.now.advanced(by: moneyWait)
            while takingTheComputersCopy > 0 {
                guard clock.now < until else { throw KhaytAPIError.server(L10n.tr("pay.checking_slow")) }
                try await Task.sleep(for: .milliseconds(50))
            }
            guard jobContent(orderId) == shown else { throw changed }
        }
        moneyBeingRecorded += 1
        defer { moneyBeingRecorded -= 1 }
        let upTo = book.flatMap { EditJournal.read($0).last?.seq } ?? 0
        let done = try await body()
        forgetMoneyRecordedAgain(orderId, since: upTo)
        return done
    }

    /// A payment already being written lands before the computer's copy is
    /// taken, so it is in what the sync looks at. A moment, and never forever.
    func moneyIsWritten() async {
        let clock = ContinuousClock(), until = clock.now.advanced(by: moneyWait)
        while moneyBeingRecorded > 0, clock.now < until {
            do { try await Task.sleep(for: .milliseconds(20)) } catch { return }
        }
    }

    private func jobContent(_ orderId: String) -> String? {
        guard let store = try? book?.read(), let row = ImportHold.row(store, "printLog/" + orderId) else { return nil }
        return EditJournal.content(.object(row))
    }

    /// Only what this write recorded (`since`): the lost payment's own entry
    /// may still be in the journal, and must not clear its own line.
    private func forgetMoneyRecordedAgain(_ orderId: String, since upTo: Int) {
        let key = "printLog/" + orderId
        guard notSaved.contains(where: { $0.money?.key == key }), let book else { return }
        for m in EditJournal.read(book).filter({ $0.seq > upTo }).flatMap({ $0.made ?? [] }) where m.key == key {
            dropNotSaved(money: m)
        }
    }
}

#if DEBUG
extension KhaytAPIClient {
    /// `-KhaytNotSavedShot YES`: the strip, on two of the sample shop's jobs.
    func seedMoneyNotKeptShot() {
        guard let store = try? book?.read(), case .array(let rows)? = store["printLog"] else { return }
        let jobs = rows.compactMap { row -> [String: JSONValue]? in
            guard case .object(let o) = row, o["status"] != .string("quote") else { return nil }
            return o
        }
        for (job, refund) in zip(jobs.prefix(2), [false, true]) {
            guard case .string(let id)? = job["id"] else { continue }
            let row = JSONValue.object(["at": .string(BookWriter.localDay(Date())), "amount": .number(refund ? 20 : 65),
                                        "method": .string(refund ? "transfer" : "cash")])
            var after = job, before = job
            if refund {
                before["overpaid"] = nil
                after["overpaid"] = .object(["refunds": .array([row])])
            } else {
                before["paymentLog"] = nil
                after["paymentLog"] = .array([row])
            }
            addNotSaved(MoneyMade.added("printLog/" + id, from: before, to: after, in: store)
                .map { NotSaved(line: $0.line, record: nil, shop: settings.macIdentityKey, money: $0) })
        }
    }
}
#endif

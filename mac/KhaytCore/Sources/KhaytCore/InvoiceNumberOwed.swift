import Foundation

/// PHONE JOBS NUMBERED ON ARRIVAL (Dev Hub, Dec 18; PR B of three, the Mac's half).
///
/// A job a phone makes offline carries `numberOwed: "<computer id>"`, the id of
/// the computer the phone is paired with (the desktop's linked-folders
/// `computerId`, this Mac's `linkedComputerId`). Only that computer numbers it,
/// from its own counter, the first time it sees the job: a phone's changes
/// folded here, or the cloud's book merged. Every other computer keeps the
/// number once it arrives, and no fold or merge ever drops or changes a number
/// the book already holds (write-once).
///
/// `lib/order-new.js` `invoiceNumberOwed`, `owedTo`, `numberOnArrival`,
/// `keepNumbers` and `dropAddedMarkers`, natively, held to the same file:
/// test/fixtures/invoice-number-owed-vectors.json. Giving the number itself
/// (the counter and the invoice's issue stamp) stays the one rule the desktop
/// uses, `KhaytOrderNew.ensureInvoiceNumber`: money and VAT port last.
public enum InvoiceNumberOwed {

    /// A computer's own id (`lib/order-new.js` COMPUTER_ID_RE).
    public static func isComputerId(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 64 && s.unicodeScalars.allSatisfy {
            ("A"..."Z").contains($0) || ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" || $0 == "-"
        }
    }

    /// The computer this job's number is owed BY, or nil for a job with no such mark.
    public static func owedTo(_ order: [String: JSONValue]) -> String? {
        guard case .string(let v)? = order["numberOwed"], isComputerId(v) else { return nil }
        return v
    }

    /// Either spelling of the job's invoice number, as JavaScript reads it (truthy).
    public static func hasNumber(_ order: [String: JSONValue]) -> Bool {
        JSSemantics.truthy(order["invoiceNumber"]) || JSSemantics.truthy(order["invoiceNum"])
    }

    /// A quote still waiting for the customer (`awaitingApproval`).
    static func awaitingApproval(_ o: [String: JSONValue]) -> Bool {
        if o["status"] == .string("quote") { return true }
        return o["status"] == .string("on_hold") && JSSemantics.truthy(o["hasQuote"])
            && !JSSemantics.truthy(o["quoteAcceptedAt"]) && !JSSemantics.truthy(o["clientApprovedAt"])
    }

    /// The job began as a quote (`beganAsQuote`): a yes is recorded, or its id has the quote prefix.
    static func beganAsQuote(_ o: [String: JSONValue], settings: [String: JSONValue]) -> Bool {
        if JSSemantics.truthy(o["quoteAcceptedAt"]) || JSSemantics.truthy(o["clientApprovedAt"]) { return true }
        var prefix = "QUO"
        if case .string(let p)? = settings["quotePrefix"], !p.isEmpty { prefix = p }
        guard case .string(let id)? = o["id"] else { return false }
        return id.hasPrefix(prefix + "-")
    }

    /// Whether this job is owed an invoice number it does not have (`invoiceNumberOwed`):
    /// not cancelled, not a quote still waiting, no number, and either marked by a phone
    /// or begun as a quote. Any other job's id IS its invoice number, never renumbered.
    public static func owed(_ order: JSONValue, settings: [String: JSONValue]) -> Bool {
        guard case .object(let o) = order else { return false }
        if o["status"] == .string("cancelled") || awaitingApproval(o) { return false }
        if hasNumber(o) { return false }
        return owedTo(o) != nil || beganAsQuote(o, settings: settings)
    }

    /// Whether the accounts must not get this job yet: a quote still waiting, or a job whose
    /// invoice has no number. Sent now, it would arrive under the quote's number.
    public static func accountsWait(_ order: JSONValue, settings: [String: JSONValue]) -> Bool {
        guard case .object(let o) = order else { return false }
        return (awaitingApproval(o) && !hasNumber(o)) || owed(order, settings: settings)
    }

    /// A job cancelled, or split into parts, before it had an invoice number: one that began as a
    /// quote or on a phone, or whose own id is no invoice number. It has no invoice, so the
    /// accounts never get it: neither waiting nor sent. An older job whose id IS its number still
    /// goes. The desktop's `noInvoice` (lib/accounting-push.js).
    public static func hasNoInvoiceForAccounts(_ order: JSONValue, settings: [String: JSONValue]) -> Bool {
        guard case .object(let o) = order, !hasNumber(o) else { return false }
        var split = false
        if o["status"] == .string("split"), case .array(let parts)? = o["splitInto"] { split = !parts.isEmpty }
        guard split || o["status"] == .string("cancelled") else { return false }
        if owedTo(o) != nil || beganAsQuote(o, settings: settings) { return true }
        let own = JSSemantics.truthy(o["jobNumber"]) ? o["jobNumber"] : o["id"]
        return JSSemantics.text(own).firstMatch(of: /^.+-[0-9]{4}-[0-9]+/) == nil
    }

    // MARK: - On arrival

    /// What gives one job its number: `KhaytOrderNew.ensureInvoiceNumber` with this
    /// computer's id (KhaytEngine.ensureInvoiceNumber). Injected so the order and the
    /// counter's walk are this file's, and the money stays the one rule.
    public typealias Numberer = (_ order: JSONValue, _ settings: [String: JSONValue], _ year: Int,
                                 _ orders: [JSONValue], _ clients: [JSONValue]) async throws -> KhaytEngine.InvoiceNumbered

    /// Number every marked, owed job THIS computer is named for, oldest first (the log
    /// is newest first), so the numbers follow the order the jobs were made in. Run
    /// INSIDE the write, on the newest book: `book["settings"]` is advanced and each
    /// numbered job replaced. Returns the ids numbered, in that order.
    ///
    /// ONE JOB THAT CANNOT BE NUMBERED STOPS NOTHING ELSE: a throw from `number` leaves
    /// that job marked and unnumbered for the next pass, says its id to `failed`, and
    /// the walk goes on. The fold or pull it runs inside still lands.
    public static func numberOnArrival(_ book: inout [String: JSONValue], year: Int, computer: String,
                                       only: Set<String>? = nil,
                                       failed: (String) -> Void = { _ in },
                                       number: Numberer) async -> [String] {
        guard isComputerId(computer), case .array(var log)? = book["printLog"],
              case .object(var settings)? = book["settings"] else { return [] }
        let clients: [JSONValue] = { if case .array(let c)? = book["clients"] { return c }; return [] }()
        var given: [String] = []
        for i in log.indices.reversed() {
            guard case .object(let o) = log[i], owedTo(o) == computer,
                  owed(log[i], settings: settings) else { continue }
            // `opts.only`: the ids this write brought in, as JavaScript's `String(o.id)`.
            if let only, !only.contains(idKey(o) ?? "") { continue }
            let out: KhaytEngine.InvoiceNumbered
            do {
                out = try await number(log[i], settings, year, log, clients)
            } catch {
                failed(idKey(o) ?? "")
                continue
            }
            guard out.number != nil, case .object(let next) = out.order,
                  case .object(let s) = out.settings, case .string(let id)? = next["id"] else { continue }
            log[i] = .object(next)
            settings = s
            given.append(id)
        }
        if !given.isEmpty {
            book["printLog"] = .array(log)
            book["settings"] = .object(settings)
        }
        return given
    }

    // MARK: - Across sync

    /// The id as JavaScript's `String(o.id)` reads it, for a record that has one.
    public static func idKey(_ o: [String: JSONValue]) -> String? {
        switch o["id"] {
        case .string(let s)?: return s
        case .number(let n)?: return JSSemantics.string(n)
        case .bool(let b)?: return b ? "true" : "false"
        default: return nil
        }
    }

    /// A MARKER IS HONOURED ONLY ON A JOB NEW TO THE BOOK, OR ONE ALREADY MARKED
    /// (`dropAddedMarkers`). An edit that adds `numberOwed` to a job the book held
    /// unmarked (an older job, whose invoice may have gone out under its id) has the
    /// marker dropped. `held`: the log before the edit was taken in. Returns the ids unmarked.
    @discardableResult
    public static func dropAddedMarkers(_ log: inout [JSONValue], held: [JSONValue]) -> [String] {
        var was: [String: [String: JSONValue]] = [:]
        for case .object(let o) in held { if let k = idKey(o), was[k] == nil { was[k] = o } }
        var dropped: [String] = []
        for i in log.indices {
            guard case .object(var o) = log[i], let k = idKey(o), o.keys.contains("numberOwed"),
                  let w = was[k], owedTo(w) == nil else { continue }
            o.removeValue(forKey: "numberOwed")
            log[i] = .object(o)
            dropped.append(k)
        }
        return dropped
    }

    /// What a job carries about its invoice's issue (`ISSUE_STAMP_FIELDS`).
    static let issueStampFields = ["invoiceBuyer", "invoiceTax", "invoiceType", "invoiceTaxHeld", "invoiceQr"]
    /// What a late number carries about its issue: the day, the moment, the computer (`ISSUE_DATE_FIELDS`).
    static let issueDateFields = ["issueDate", "issuedAt", "numberedBy"]
    /// EVERYTHING numbering writes on a job: the number, its issue stamp and dates, the marks of a job that
    /// waits, the accounts' own "no number yet", and a save's stamp. The one list: a field numbering writes
    /// and this leaves out makes a number look like a person's edit (`numberWrites`), and a payment taken
    /// on another computer then loses to it. `NumberWritesTests` runs the numbering and looks.
    public static let numberingWrites = Set(["invoiceNumber", "invoiceNum", "numberOwed", "numberedOnArrival",
                                             "pendingNumber", "accountingPushFailedAt", "accountingPushError",
                                             "rev", "updatedAt"]
                                            + issueStampFields + issueDateFields + NumberWait.fields)

    /// THE NUMBER IS WRITE-ONCE ACROSS SYNC (`keepNumbers`, lib/order-new.js). A copy of a job
    /// WITHOUT a number, taken in over one the book held WITH a number, keeps the book's number and
    /// its issue stamp whole (`keepIssuedFromDisk`), marked or not, and drops the marker.
    ///
    /// TWO NUMBERS FOR ONE PHONE JOB (Dev Hub for Turki, Dec 21; Fable on #3520). Both copies
    /// numbered on arrival with different numbers: one stands on every computer, whichever copy
    /// arrives first (`settleTwoNumbers`), and the other is written down on the job, VOIDED
    /// (`voidedNumbers`), never given again. Not settled (`twoNumbers`): one copy is the other
    /// renumbered, or one computer's own two numbers (the same `issuedAt` and `numberedBy`); those
    /// are taken by rev, and the number that does not stand is still written down (`record`).
    /// A VOIDED NUMBER NEVER COMES BACK, on any path (Fable L10).
    ///
    /// `incoming`: the records the write brought, as they came: a copy that LOST on rev is still
    /// compared (Fable L9). `settled`: the ids a number was newly voided on, for the notice.
    /// `held`: the log before the copy was taken in. Returns the ids kept.
    @discardableResult
    public static func keepNumbers(_ log: inout [JSONValue], held: [JSONValue], incoming: [JSONValue] = []) -> [String] {
        var settled: [String] = []
        return keepNumbers(&log, held: held, incoming: incoming, settled: &settled)
    }

    @discardableResult
    public static func keepNumbers(_ log: inout [JSONValue], held: [JSONValue], incoming: [JSONValue] = [],
                                   settled: inout [String]) -> [String] {
        let brought: [[String: JSONValue]] = incoming.compactMap {
            if case .object(let o) = $0, idKey(o) != nil { return o }
            return nil
        }
        var was: [String: [String: JSONValue]] = [:]
        var wasOrder: [String] = []
        for case .object(let o) in held where hasNumber(o) {
            if let k = idKey(o), was[k] == nil { was[k] = o; wasOrder.append(k) }
        }
        // A job never numbered can have been sent or credited too (an older job, invoiced under its id).
        var bare: [String: [String: JSONValue]] = [:]
        for case .object(let o) in held where !hasNumber(o) {
            if let k = idKey(o), bare[k] == nil { bare[k] = o }
        }
        var kept: [String] = []
        func keep(_ k: String) { if !kept.contains(k) { kept.append(k) } }
        func proof(_ i: Int, _ other: [String: JSONValue]) {
            guard case .object(let cur) = log[i], let k = idKey(cur) else { return }
            var next = cur
            if carryProof(&next, cur, other) { log[i] = .object(next); keep(k) }
        }
        // Reported only when a number is voided that neither copy had voided yet.
        func settle(_ i: Int, _ other: [String: JSONValue]) {
            guard case .object(let cur) = log[i], let k = idKey(cur) else { return }
            let had = Set(mergeVoided(cur["voidedNumbers"], other["voidedNumbers"]).compactMap(voidedNumber))
            let next = settleTwoNumbers(cur, other)
            log[i] = .object(next)
            keep(k)
            let fresh = list(next["voidedNumbers"]).contains { v in !had.contains(voidedNumber(v) ?? "") }
            if fresh, !settled.contains(k) { settled.append(k) }
        }
        // TWO NUMBERS NOT SETTLED (a renumber and the copy it came from, or one computer's own change)
        // are taken by rev, except that a renumber stands over the copy it came from (`renumberOf`).
        // The one that does not stand is written down, as `renumberedFrom` or voided.
        func record(_ i: Int, _ from: [String: JSONValue]) {
            guard case .object(var cur) = log[i], let k = idKey(cur) else { return }
            guard hasNumber(cur), hasNumber(from), numberOf(cur) != numberOf(from) else { return }
            var other = from
            if renumberOf(from, cur) {
                // A NUMBER THE SHOP CHANGED IS NOT CHANGED BACK by an edit made on a copy from before
                // (Dev Hub, Dec 24): the paper with the new number may be with the customer, and the
                // old one is mostly another job's too.
                other = cur
                cur = withNumberOf(other, from)
                log[i] = .object(cur)
                keep(k)
            }
            // Sent under either number: the job was sent, whichever copy is kept.
            var sent = cur
            if carryProof(&sent, cur, other) { log[i] = .object(sent); keep(k) }
            if renumberedFrom(cur) == numberOf(other) { return }
            var row: [String: JSONValue] = ["number": .string(numberOf(other)), "reason": .string("renumbered")]
            if case .string(let by)? = other["numberedBy"] { row["by"] = .string(by) }
            if case .string(let at)? = other["issuedAt"] { row["issuedAt"] = .string(at) }
            markUsed(&row, other)
            // The number IT replaced is written down with it, as a settled one's is.
            if case .string(let r)? = other["renumberedFrom"], !r.isEmpty, r != numberOf(cur) { row["replaced"] = .string(r) }
            // RESET ON PURPOSE: the standing number came from the renumber tool and the other copy is
            // the job from before it. Not a second number: written down, with nothing to check.
            let reset = !bothArrived(cur, other) && JSSemantics.truthy(cur["renumberedFrom"])
                && (!JSSemantics.truthy(other["renumberedFrom"]) || oneIssue(cur, other))
            if reset { row["ok"] = .bool(true) }
            let had = Set(mergeVoided(cur["voidedNumbers"], other["voidedNumbers"]).compactMap(voidedNumber))
            guard case .object(var next) = log[i] else { return }
            next["voidedNumbers"] = .array(mergeVoided(cur["voidedNumbers"], .array([.object(row)])))
            log[i] = .object(next)
            keep(k)
            if !reset, !had.contains(numberOf(other)), !settled.contains(k) { settled.append(k) }
        }
        for i in log.indices {
            guard case .object(let o) = log[i], let k = idKey(o) else { continue }
            guard let w = was[k] else {
                if let b = bare[k] { proof(i, b) }
                continue
            }
            if hasNumber(o), numberOf(o) != numberOf(w) {
                if toSettle(o, w) { settle(i, w) } else { record(i, w) }
                continue
            }
            if hasNumber(o) {
                // THE SAME NUMBER WITHOUT THE FLAG OR THE ISSUE FIELDS (an older device's copy): they
                // come back (Fable L8, #3493). Both with an issue moment, and different: the first's.
                var next: [String: JSONValue]?
                if w["numberedOnArrival"] == .bool(true), o["numberedOnArrival"] != .bool(true) {
                    var n = o
                    n["numberedOnArrival"] = .bool(true)
                    next = n
                }
                let both = nonEmptyString(o["issuedAt"]) && nonEmptyString(w["issuedAt"]) && o["issuedAt"] != w["issuedAt"]
                let from: [String: JSONValue]? = both && issueOrder(w, o) < 0 ? w : nil
                for f in issueDateFields {
                    let cur = next ?? o
                    if let from {
                        if from[f] != cur[f] {
                            var n = cur
                            if let v = from[f] { n[f] = v } else { n.removeValue(forKey: f) }
                            next = n
                        }
                    } else if cur[f] == nil, case .string(let s)? = w[f], !s.isEmpty {
                        var n = cur
                        n[f] = .string(s)
                        next = n
                    }
                }
                // And what says the number was used: a copy edited elsewhere since doesn't undo a send.
                var proved = next ?? o
                if carryProof(&proved, o, w) { next = proved }
                if let next { log[i] = .object(next); keep(k) }
                continue
            }
            log[i] = .object(keepIssued(o, from: w))
            keep(k)
            proof(i, w)
        }
        // THE COPY THAT LOST ON REV (Fable L9): compared all the same, so its number is voided here.
        var at: [String: Int] = [:]
        for i in log.indices { if case .object(let o) = log[i], let k = idKey(o), at[k] == nil { at[k] = i } }
        for r in brought {
            guard let k = idKey(r), let i = at[k], case .object(let cur) = log[i] else { continue }
            if toSettle(cur, r) { settle(i, r) }
            else if !hasNumber(cur) || !hasNumber(r) || numberOf(cur) == numberOf(r) { proof(i, r) }
            else { record(i, r) }
        }
        // A voided number written down on any copy stays written down; no row is ever dropped.
        var voidedFrom: [String: [JSONValue]] = [:]
        for k in wasOrder {
            if let v = was[k]?["voidedNumbers"], case .array(let a) = v, !a.isEmpty { voidedFrom[k] = [v] }
        }
        for r in brought {
            guard let v = r["voidedNumbers"], case .array(let a) = v, !a.isEmpty, let k = idKey(r) else { continue }
            voidedFrom[k, default: []].append(v)
        }
        for i in log.indices {
            guard case .object(var o) = log[i], let k = idKey(o), hasNumber(o), let lists = voidedFrom[k] else { continue }
            let had: JSONValue = JSSemantics.truthy(o["voidedNumbers"]) ? o["voidedNumbers"]! : .array([])
            var both = had
            for l in lists { both = .array(mergeVoided(both, l)) }
            if both == had { continue }
            o["voidedNumbers"] = both
            log[i] = .object(o)
            keep(k)
        }
        return kept
    }

    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func nonEmptyString(_ v: JSONValue?) -> Bool { if case .string(let s)? = v { return !s.isEmpty }; return false }
    /// A voided row's number, when it is one (a non-empty string).
    static func voidedNumber(_ v: JSONValue) -> String? {
        guard case .object(let o) = v, case .string(let n)? = o["number"], !n.isEmpty else { return nil }
        return n
    }

    /// A job's invoice number, either spelling, as text ("" for none): `numberOf`.
    static func numberOf(_ o: [String: JSONValue]) -> String {
        if JSSemantics.truthy(o["invoiceNumber"]) { return JSSemantics.text(o["invoiceNumber"]) }
        if JSSemantics.truthy(o["invoiceNum"]) { return JSSemantics.text(o["invoiceNum"]) }
        return ""
    }

    /// `String(o.renumberedFrom || '')`.
    static func renumberedFrom(_ o: [String: JSONValue]) -> String {
        JSSemantics.truthy(o["renumberedFrom"]) ? JSSemantics.text(o["renumberedFrom"]) : ""
    }

    /// JavaScript's `<` on two strings: UTF-16 code units, in order.
    static func jsLess(_ a: String, _ b: String) -> Bool {
        a.utf16.lexicographicallyPrecedes(b.utf16)
    }

    static func bothArrived(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        a["numberedOnArrival"] == .bool(true) && b["numberedOnArrival"] == .bool(true)
    }

    /// One computer's own change: the same `issuedAt` and `numberedBy` (`oneIssue`).
    static func oneIssue(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        func by(_ o: [String: JSONValue]) -> String {
            JSSemantics.truthy(o["numberedBy"]) ? JSSemantics.text(o["numberedBy"]) : ""
        }
        return nonEmptyString(a["issuedAt"]) && a["issuedAt"] == b["issuedAt"] && by(a) == by(b)
    }

    /// Two copies of ANY job, numbered by two computers with different numbers (`twoNumbers`): not
    /// when one is the other renumbered, nor one computer's own change. A job not numbered on
    /// arrival may have its number from before the moment was kept; a copy the renumber tool changed
    /// is then settled only when both say when they were numbered.
    static func twoNumbers(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        guard hasNumber(a), hasNumber(b), numberOf(a) != numberOf(b) else { return false }
        let renumbered = JSSemantics.truthy(a["renumberedFrom"]) || JSSemantics.truthy(b["renumberedFrom"])
        if !bothArrived(a, b), renumbered,
           !(JSSemantics.truthy(a["issuedAt"]) && JSSemantics.truthy(b["issuedAt"])) { return false }
        if renumberedFrom(a) == numberOf(b) || renumberedFrom(b) == numberOf(a) { return false }
        return !oneIssue(a, b)
    }

    /// Two different numbers to settle: `twoNumbers`, or either is voided on either copy (`toSettle`).
    static func toSettle(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        guard hasNumber(a), hasNumber(b), numberOf(a) != numberOf(b) else { return false }
        if twoNumbers(a, b) { return true }
        let voided = Set(mergeVoided(a["voidedNumbers"], b["voidedNumbers"]).compactMap(voidedNumber))
        return voided.contains(numberOf(a)) || voided.contains(numberOf(b))
    }

    /// Is `a` the job of `b` after the renumber tool changed its number, `b` a copy from before it
    /// (`renumberOf`)? An undone renumber leaves the withdrawn number voided, which `toSettle` answers
    /// first. Two that each claim the other came first answer nothing: rev decides, or they would swap
    /// for ever.
    static func renumberOf(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        if renumberedFrom(b) == numberOf(a) { return false }
        return renumberedFrom(a) == numberOf(b)
            || (JSSemantics.truthy(a["renumberedFrom"]) && !JSSemantics.truthy(b["renumberedFrom"]) && oneIssue(a, b))
    }

    /// `job` with the number of `from`, another copy of it, and all that goes with it (`withNumberOf`).
    static func withNumberOf(_ job: [String: JSONValue], _ from: [String: JSONValue]) -> [String: JSONValue] {
        var next = job
        next["invoiceNumber"] = JSSemantics.truthy(from["invoiceNumber"]) ? from["invoiceNumber"] : from["invoiceNum"]
        next["invoiceNum"] = JSSemantics.truthy(from["invoiceNum"]) ? from["invoiceNum"] : from["invoiceNumber"]
        for k in ["jobNumber", "numberedOnArrival"] + issueDateFields + ["renumberedFrom"] {
            if let v = from[k] { next[k] = v }
        }
        takeIssueStamp(&next, from: from)
        return next
    }

    /// A number already on paper (`numberUsed`): accepted by ZATCA, credited, sent to the shop's
    /// accounts, or printed or shared with its tax QR. A printed invoice without a QR leaves no trace.
    static func numberUsed(_ o: [String: JSONValue]) -> Bool {
        let u = usedIn(o)
        if u.accounts || u.zatca || u.notes { return true }
        switch o["invoiceQr"] {
        case .object?, .array?: return true
        default: return false
        }
    }

    static func zatcaAccepted(_ o: [String: JSONValue]) -> Bool {
        if case .object(let z)? = o["zatcaSubmission"] { return z["status"] == .string("accepted") }
        return false
    }

    /// Where this job's OWN number was used (`usedIn`). A proof brought over from a voided number says
    /// whose it is (`accountingPushedFor`, `zatcaSubmittedFor`, a note's `forInvoice`): the job was
    /// sent and must not be sent again, but the number that stands was not.
    static func usedIn(_ o: [String: JSONValue]) -> (accounts: Bool, zatca: Bool, notes: Bool) {
        let own = numberOf(o)
        func mine(_ n: JSONValue?) -> Bool { !JSSemantics.truthy(n) || n == .string(own) }
        return (JSSemantics.truthy(o["accountingPushedAt"]) && mine(o["accountingPushedFor"]),
                zatcaAccepted(o) && mine(o["zatcaSubmittedFor"]),
                list(o["creditNotes"]).contains { n in
                    if case .object(let x) = n { return JSSemantics.truthy(x["issuedAt"]) && mine(x["forInvoice"]) }
                    return false
                } || CreditNotesUndone.rows(o[CreditNotesUndone.key]).contains { JSSemantics.truthy($0["number"]) })
    }

    /// On a voided number's own row: was it on paper, and where it was sent (`markUsed`).
    static func markUsed(_ row: inout [String: JSONValue], _ o: [String: JSONValue]) {
        guard numberUsed(o) else { return }
        row["used"] = .bool(true)
        let u = usedIn(o)
        if u.accounts { row["accounts"] = .bool(true) }
        if u.zatca { row["zatca"] = .bool(true) }
    }

    /// THE PROOF THAT A NUMBER WAS USED TRAVELS WITH IT (`carryProof`; Fable F1, Dec 24): what either
    /// copy says of the accounts and ZATCA goes on `next`, whichever copy the merge kept, so a job
    /// already sent is never sent again and the used number still stands when a third computer's copy
    /// arrives. Of two proofs: the one of the number that stands, then the earlier. Both copies' credit
    /// notes are joined: one missing from a copy is a copy made before it. A note TAKEN BACK is in the
    /// job's second list (`CreditNotesUndone`), joined first, and no note in it comes back.
    /// True when `next` changed.
    @discardableResult
    static func carryProof(_ next: inout [String: JSONValue], _ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
        let was = next
        let stands = numberOf(next)
        // No number yet: the one the job has now.
        func ofCopy(_ o: [String: JSONValue], _ named: JSONValue?) -> String {
            if JSSemantics.truthy(named) { return JSSemantics.text(named) }
            let n = numberOf(o)
            return n.isEmpty ? stands : n
        }
        struct Proof { let of: String; let at: String; let copy: [String: JSONValue] }
        func best(_ rows: [Proof]) -> Proof? {
            rows.enumerated().min { x, y in
                let (p, q) = (x.element, y.element)
                if (p.of == stands) != (q.of == stands) { return p.of == stands }
                if p.at != q.at { return jsLess(p.at, q.at) }
                if p.of != q.of { return jsLess(p.of, q.of) }
                return x.offset < y.offset
            }?.element
        }
        func said(_ v: JSONValue?) -> String { JSSemantics.truthy(v) ? JSSemantics.text(v) : "" }
        if let sent = best([a, b].filter { JSSemantics.truthy($0["accountingPushedAt"]) }.map {
            Proof(of: ofCopy($0, $0["accountingPushedFor"]), at: said($0["accountingPushedAt"]), copy: $0)
        }) {
            next["accountingPushedAt"] = sent.copy["accountingPushedAt"]
            next["accountingPushedFor"] = sent.of == stands ? nil : .string(sent.of)
            next.removeValue(forKey: "accountingPushFailedAt")
            next.removeValue(forKey: "accountingPushError")
        }
        if let reported = best([a, b].filter(zatcaAccepted).map { o in
            var at: JSONValue?
            if case .object(let z)? = o["zatcaSubmission"] { at = z["at"] }
            return Proof(of: ofCopy(o, o["zatcaSubmittedFor"]), at: said(at), copy: o)
        }) {
            next["zatcaSubmission"] = reported.copy["zatcaSubmission"]
            if JSSemantics.truthy(reported.copy["zatcaUuid"]) { next["zatcaUuid"] = reported.copy["zatcaUuid"] }
            next["zatcaSubmittedFor"] = reported.of == stands ? nil : .string(reported.of)
        }
        let undone = CreditNotesUndone.join(a[CreditNotesUndone.key], b[CreditNotesUndone.key])
        if !undone.isEmpty { next[CreditNotesUndone.key] = .array(undone.map(JSONValue.object)) }
        func notes(_ o: [String: JSONValue]) -> [[String: JSONValue]] {
            CreditNotesUndone.rows(o["creditNotes"]).filter { n in !undone.contains { CreditNotesUndone.same($0, n) } }
        }
        func id(_ n: [String: JSONValue]) -> JSONValue? { n["id"].flatMap { $0 == .null ? nil : $0 } }
        func key(_ n: [String: JSONValue]) -> String {
            if let id = id(n) { return JSSemantics.text(id) }
            if JSSemantics.truthy(n["number"]) { return JSSemantics.text(n["number"]) }
            // `JSON.stringify([n.issuedAt, n.amount])`: only ever compared with another of its kind.
            func json(_ v: JSONValue?) -> String {
                if case .string(let s)? = v { return "\"" + s + "\"" }
                return v.map { JSSemantics.text($0) } ?? "null"
            }
            return "[" + json(n["issuedAt"]) + "," + json(n["amount"]) + "]"
        }
        var all: [(note: [String: JSONValue], of: String, met: Bool)] = []
        for o in [a, b] {
            let before = all.count   // only the other copy's: two notes of one copy are two, unless one id says otherwise
            for n in notes(o) {
                let of = ofCopy(o, n["forInvoice"])
                let at = all.indices.first { $0 < before && !all[$0].met && CreditNotesUndone.same(all[$0].note, n) }
                    ?? all.indices.first { id(n) != nil && id(all[$0].note) == id(n) }
                guard let at else { all.append((n, of, false)); continue }
                all[at].met = true
                if jsLess(of, all[at].of) { all[at].of = of }
                if id(all[at].note) == nil, id(n) != nil { all[at].note = n }   // the copy that knows its id
            }
        }
        // In the order they were issued, the same on every computer: a note's figures count the ones before it.
        if all.count > notes(a).count {
            func day(_ n: [String: JSONValue]) -> String {
                JSSemantics.truthy(n["issuedAt"]) ? JSSemantics.text(n["issuedAt"]) : said(n["at"])
            }
            all = all.enumerated().sorted { x, y in
                let (p, q) = (day(x.element.note), day(y.element.note))
                if p != q { return jsLess(p, q) }
                let (r, s) = (key(x.element.note), key(y.element.note))
                return r == s ? x.offset < y.offset : jsLess(r, s)
            }.map(\.element)
            // Credited in full on the other copy: the day of it comes with the note.
            let full = [a, b].compactMap { o -> String? in
                if case .string(let s)? = o["creditedAt"], !s.isEmpty { return s }
                return nil
            }.sorted(by: jsLess).first
            if let full { next["creditedAt"] = .string(full) }
        }
        var hadList = false
        if case .array? = next["creditNotes"] { hadList = true }
        if !all.isEmpty || (!undone.isEmpty && hadList) {
            next["creditNotes"] = .array(all.map { row in
                var n = row.note
                n["forInvoice"] = row.of == stands ? nil : .string(row.of)
                return .object(n)
            })
        }
        if !undone.isEmpty {
            CreditNotesUndone.takeBack(&next, undone)
            CreditNotesUndone.creditedMoney(&next, a, b, undone)
        }
        return next != was
    }

    /// Which of two numbered copies of one job was issued first, < 0 for `a` (`issueOrder`): the
    /// earlier `issuedAt`, a copy without one (or not a time) FIRST, an older build's number;
    /// then the lower `numberedBy` (none last); then the lower number.
    static func issueOrder(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Int {
        func t(_ x: [String: JSONValue]) -> Double {
            guard case .string(let s)? = x["issuedAt"], let d = Calendar.instant(s) else { return -.infinity }
            return (d.timeIntervalSince1970 * 1000).rounded()
        }
        let ta = t(a), tb = t(b)
        if ta != tb { return ta < tb ? -1 : 1 }
        func c(_ x: [String: JSONValue]) -> String {
            if case .string(let s)? = x["numberedBy"] { return s }
            return "\u{FFFF}"
        }
        let ca = c(a), cb = c(b)
        if ca != cb { return jsLess(ca, cb) ? -1 : 1 }
        let na = numberOf(a), nb = numberOf(b)
        return na == nb ? 0 : (jsLess(na, nb) ? -1 : 1)
    }

    /// Voided numbers from two lists, once each by number; an OK, or a note that the number was
    /// used on paper, given on either is kept. Sorted by number (`mergeVoided`).
    static func mergeVoided(_ a: JSONValue?, _ b: JSONValue?) -> [JSONValue] {
        var order: [String] = []
        var by: [String: [String: JSONValue]] = [:]
        for source in [a, b] {
            for case .object(let v) in list(source) {
                guard case .string(let n)? = v["number"], !n.isEmpty else { continue }
                if var had = by[n] {
                    if v["ok"] == .bool(true) { had["ok"] = .bool(true) }
                    for k in ["used", "accounts", "zatca"] where v[k] == .bool(true) { had[k] = .bool(true) }
                    if !JSSemantics.truthy(had["replaced"]), nonEmptyString(v["replaced"]) { had["replaced"] = v["replaced"] }
                    by[n] = had
                } else {
                    by[n] = v
                    order.append(n)
                }
            }
        }
        return order.sorted(by: jsLess).map { .object(by[$0]!) }
    }

    /// `base` (the copy the merge kept) and `other`, each numbered with its own number: which stands,
    /// on `base` as it otherwise is (`settleTwoNumbers`). A number voided on either copy never comes
    /// back; one on paper stands over one that is not; otherwise the first issued.
    static func settleTwoNumbers(_ base: [String: JSONValue], _ other: [String: JSONValue]) -> [String: JSONValue] {
        let voided = Set(mergeVoided(base["voidedNumbers"], other["voidedNumbers"]).compactMap(voidedNumber))
        let nb = numberOf(base), no = numberOf(other)
        let baseFirst: Bool
        if voided.contains(no) && !voided.contains(nb) { baseFirst = true }
        else if voided.contains(nb) && !voided.contains(no) { baseFirst = false }
        else if numberUsed(base) != numberUsed(other) { baseFirst = numberUsed(base) }
        else { baseFirst = issueOrder(base, other) <= 0 }
        let first = baseFirst ? base : other
        let loser = baseFirst ? other : base
        var next = base
        func or(_ x: JSONValue?, _ y: JSONValue?) -> JSONValue? { JSSemantics.truthy(x) ? x : y }
        if let v = or(first["invoiceNumber"], first["invoiceNum"]) { next["invoiceNumber"] = v } else { next.removeValue(forKey: "invoiceNumber") }
        if let v = or(first["invoiceNum"], first["invoiceNumber"]) { next["invoiceNum"] = v } else { next.removeValue(forKey: "invoiceNum") }
        // Every field of the number from the one that stands (Fable L11).
        for k in ["numberedOnArrival"] + issueDateFields + ["renumberedFrom"] {
            if let v = first[k] { next[k] = v } else { next.removeValue(forKey: k) }
        }
        takeIssueStamp(&next, from: first)
        carryProof(&next, base, other)
        let kept = numberOf(next)
        var row: [String: JSONValue] = ["number": .string(numberOf(loser)), "reason": .string("duplicate")]
        if case .string(let by)? = loser["numberedBy"] { row["by"] = .string(by) }
        if case .string(let at)? = loser["issuedAt"] { row["issuedAt"] = .string(at) }
        markUsed(&row, loser)
        // A voided number that was itself a renumber keeps the number IT replaced.
        if case .string(let r)? = loser["renumberedFrom"], !r.isEmpty, r != numberOf(first) { row["replaced"] = .string(r) }
        let both = mergeVoided(base["voidedNumbers"], other["voidedNumbers"])
        next["voidedNumbers"] = .array(mergeVoided(.array(both), .array([.object(row)])).filter { voidedNumber($0) != kept })
        return next
    }

    /// `takeIssueStamp`: the source's issue stamp WHOLE (a field it lacks is dropped), and its
    /// issue day, moment and computer when it has them, never taken away by a source without.
    static func takeIssueStamp(_ order: inout [String: JSONValue], from f: [String: JSONValue]) {
        for k in issueStampFields {
            if let v = f[k], v != .null { order[k] = v } else { order.removeValue(forKey: k) }
        }
        for k in issueDateFields {
            if case .string(let s)? = f[k], !s.isEmpty { order[k] = .string(s) }
        }
    }

    /// A number voided as a duplicate that still waits for the owner's OK (`voidedToCheck`).
    public struct VoidedToCheck: Equatable, Sendable {
        public let id: String
        public let kept: String
        public let number: String
        public let by: String?
        /// The voided number was already on paper: the owner has a document to deal with.
        public let used: Bool
        /// It was sent to the shop's accounts, or reported to ZATCA: to be put right there.
        public let accounts: Bool
        public let zatca: Bool
        public init(id: String, kept: String, number: String, by: String?, used: Bool = false,
                    accounts: Bool = false, zatca: Bool = false) {
            self.id = id; self.kept = kept; self.number = number; self.by = by; self.used = used
            self.accounts = accounts; self.zatca = zatca
        }
    }

    /// Every voided number without the owner's OK, newest job first, as the log is.
    public static func voidedToCheck(_ log: [JSONValue]) -> [VoidedToCheck] {
        var out: [VoidedToCheck] = []
        for case .object(let o) in log {
            guard let id = idKey(o), case .array(let vs)? = o["voidedNumbers"] else { continue }
            for case .object(let v) in vs {
                guard case .string(let n)? = v["number"], v["ok"] != .bool(true) else { continue }
                var by: String?
                if case .string(let b)? = v["by"] { by = b }
                out.append(.init(id: id, kept: numberOf(o), number: n, by: by, used: v["used"] == .bool(true),
                                 accounts: v["accounts"] == .bool(true), zatca: v["zatca"] == .bool(true)))
            }
        }
        return out
    }

    /// One number voided in the book, for the reports (`voidedNumbersIn`).
    public struct VoidedNumber: Equatable, Sendable {
        public let number: String
        public let id: String
        public let kept: String
        public let ok: Bool
        public let used: Bool
        public init(number: String, id: String, kept: String, ok: Bool, used: Bool) {
            self.number = number; self.id = id; self.kept = kept; self.ok = ok; self.used = used
        }
    }

    /// Every number voided in the book, sorted by number.
    public static func voidedNumbersIn(_ log: [JSONValue]) -> [VoidedNumber] {
        var out: [VoidedNumber] = []
        for case .object(let o) in log {
            guard let id = idKey(o), case .array(let vs)? = o["voidedNumbers"] else { continue }
            for case .object(let v) in vs {
                guard case .string(let n)? = v["number"], !n.isEmpty else { continue }
                out.append(.init(number: n, id: id, kept: numberOf(o), ok: v["ok"] == .bool(true), used: v["used"] == .bool(true)))
            }
        }
        return out.enumerated().sorted { x, y in
            x.element.number == y.element.number ? x.offset < y.offset : jsLess(x.element.number, y.element.number)
        }.map(\.element)
    }

    /// The owner has seen voided `number` on `order`: marked OK (`okVoided`). True when it changed.
    @discardableResult
    public static func okVoided(_ order: inout [String: JSONValue], number: String) -> Bool {
        guard case .array(let vs)? = order["voidedNumbers"] else { return false }
        var changed = false
        let next: [JSONValue] = vs.map { v in
            guard case .object(var e) = v, e["number"] == .string(number), e["ok"] != .bool(true) else { return v }
            changed = true
            e["ok"] = .bool(true)
            return .object(e)
        }
        if changed { order["voidedNumbers"] = .array(next) }
        return changed
    }

    /// What a phone may never carry about a number (`PHONE_NEVER`, lib/lan-store-deltas.js).
    public static let phoneNever = ["invoiceNumber", "invoiceNum", "numberedOnArrival", "issueDate", "issuedAt",
                                    "numberedBy", "renumberedFrom", "voidedNumbers",
                                    // Whose turn it is to number the job (`NumberWait`): a stale copy never undoes a claim.
                                    "pendingNumber", "pendingNumberBy", "pendingNumberAt", "pendingNumberClaim",
                                    "pendingNumberSeen",
                                    // Where it was sent: a phone's older copy never makes a sent job unsent.
                                    "accountingPushedAt", "accountingPushedFor", "accountingPushFailedAt",
                                    "accountingPushError", "zatcaSubmission", "zatcaSubmittedFor", "zatcaUuid"]
    /// Put back like those, and no reason to stamp the job: it is no edit (`PagePublisher`).
    public static let notStamped = [PagePublisher.key]

    /// A PHONE NEVER NUMBERS (Fable L7, `phoneNeverNumbers`): each `printLog` delta's record carries
    /// the book's number fields for that job, or none for a job new to the book. `numberOwed` is
    /// left alone. Applied to a phone's payload BEFORE it is folded.
    ///
    /// Returns the ids it changed: the phone holds a copy the book does not, so the fold STAMPS
    /// them (a rev above the phone's) and the phone reads the book's back (Dev Hub for Turki,
    /// Dec 21: as before #3520, when keepNumbers restored the number after the apply).
    @discardableResult
    public static func phoneNeverNumbers(_ payload: inout [String: JSONValue], before: [JSONValue]) -> [String] {
        var held: [String: [String: JSONValue]] = [:]
        for case .object(let x) in before { if let k = idKey(x), held[k] == nil { held[k] = x } }
        guard case .array(var deltas)? = payload["deltas"] else { return [] }
        var changed = false
        var restored: [String] = []
        for i in deltas.indices {
            guard case .object(var d) = deltas[i], d["collection"] == .string("printLog"),
                  case .object(var rec)? = d["record"] else { continue }
            let h = idKey(rec).flatMap { held[$0] }
            var touched = false, edited = false
            for k in phoneNever + notStamped {
                let want = h?[k]
                if rec[k] == want { continue }
                if let want { rec[k] = want } else { rec.removeValue(forKey: k) }
                touched = true
                if !notStamped.contains(k) { edited = true }
            }
            if touched {
                d["record"] = .object(rec)
                deltas[i] = .object(d)
                changed = true
                if edited, let k = idKey(rec), !restored.contains(k) { restored.append(k) }
            }
        }
        if changed { payload["deltas"] = .array(deltas) }
        return restored
    }

    /// The number as JavaScript's `String(o.invoiceNumber || o.invoiceNum)` reads it.
    static func numberText(_ o: [String: JSONValue]) -> String {
        JSSemantics.text(JSSemantics.truthy(o["invoiceNumber"]) ? o["invoiceNumber"] : o["invoiceNum"])
    }

    /// `keepIssuedFromDisk` as lib/order-new.js asks it: a copy WITHOUT a number, put over a job of the book
    /// that has one, keeps the book's; any other copy is left as it is. An undo is such a copy.
    /// test/fixtures/issue-stamp-vectors.json, op "disk".
    public static func keepIssuedFromDisk(_ job: [String: JSONValue], disk: [String: JSONValue]) -> [String: JSONValue] {
        hasNumber(job) || !hasNumber(disk) ? job : keepIssued(job, from: disk)
    }

    /// `keepIssuedFromDisk`: the copy with the book's number, both spellings, and the
    /// book's issue stamp WHOLE (a field the book does not have is dropped).
    static func keepIssued(_ job: [String: JSONValue], from disk: [String: JSONValue]) -> [String: JSONValue] {
        var next = job
        func pick(_ a: String, _ b: String) -> JSONValue {
            JSSemantics.truthy(disk[a]) ? disk[a]! : (disk[b] ?? .null)
        }
        next["invoiceNumber"] = pick("invoiceNumber", "invoiceNum")
        next["invoiceNum"] = pick("invoiceNum", "invoiceNumber")
        next.removeValue(forKey: "numberOwed")
        NumberWait.clear(&next)   // nor waiting for one
        // Numbered on arrival: the flag the paper prints by comes back with the number.
        if disk["numberedOnArrival"] == .bool(true) { next["numberedOnArrival"] = .bool(true) }
        if case .array(let dv)? = disk["voidedNumbers"], !dv.isEmpty {
            next["voidedNumbers"] = .array(mergeVoided(next["voidedNumbers"], disk["voidedNumbers"]))
        }
        takeIssueStamp(&next, from: disk)
        return next
    }

    /// A "replaced" loss whose only difference from the job now in the book is the number
    /// kept back (a retried push of a phone's copy) is no loss: nothing of the book's was
    /// replaced (`lib/lan-store-deltas.js` fold). Compared whole, nested values included.
    public static func onlyTheNumberDiffers(_ a: JSONValue, _ b: JSONValue) -> Bool {
        guard case .object(var x) = a, case .object(var y) = b else { return false }
        for k in ["rev", "updatedAt", "numberOwed"] + phoneNever + notStamped {
            x.removeValue(forKey: k); y.removeValue(forKey: k)
        }
        return x == y
    }
}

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
                                       failed: (String) -> Void = { _ in },
                                       number: Numberer) async -> [String] {
        guard isComputerId(computer), case .array(var log)? = book["printLog"],
              case .object(var settings)? = book["settings"] else { return [] }
        let clients: [JSONValue] = { if case .array(let c)? = book["clients"] { return c }; return [] }()
        var given: [String] = []
        for i in log.indices.reversed() {
            guard case .object(let o) = log[i], owedTo(o) == computer,
                  owed(log[i], settings: settings) else { continue }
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
    static let issueStampFields = ["invoiceBuyer", "invoiceTax", "invoiceType", "invoiceTaxHeld"]

    /// THE NUMBER IS WRITE-ONCE ACROSS SYNC (`keepNumbers`). A copy of a job WITHOUT a
    /// number, taken in over one the book held WITH a number, keeps the book's number and
    /// its issue stamp whole (`keepIssuedFromDisk`), marked or not, and drops the marker.
    /// A number that arrives (another computer's renumber) is taken as it comes.
    /// `held`: the log before the copy was taken in. Returns the ids kept.
    @discardableResult
    public static func keepNumbers(_ log: inout [JSONValue], held: [JSONValue]) -> [String] {
        var was: [String: [String: JSONValue]] = [:]
        for case .object(let o) in held where hasNumber(o) { if let k = idKey(o), was[k] == nil { was[k] = o } }
        guard !was.isEmpty else { return [] }
        var kept: [String] = []
        for i in log.indices {
            guard case .object(var o) = log[i], let k = idKey(o), let w = was[k] else { continue }
            if hasNumber(o) {
                // The same number without the flag: the flag comes back (Fable, #3493). A
                // different number is the renumber tool's, taken as it comes.
                if w["numberedOnArrival"] == .bool(true), o["numberedOnArrival"] != .bool(true),
                   numberText(o) == numberText(w) {
                    o["numberedOnArrival"] = .bool(true)
                    log[i] = .object(o)
                    kept.append(k)
                }
                continue
            }
            log[i] = .object(keepIssued(o, from: w))
            kept.append(k)
        }
        return kept
    }

    /// The number as JavaScript's `String(o.invoiceNumber || o.invoiceNum)` reads it.
    static func numberText(_ o: [String: JSONValue]) -> String {
        JSSemantics.text(JSSemantics.truthy(o["invoiceNumber"]) ? o["invoiceNumber"] : o["invoiceNum"])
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
        // Numbered on arrival: the flag the paper prints by comes back with the number.
        if disk["numberedOnArrival"] == .bool(true) { next["numberedOnArrival"] = .bool(true) }
        for k in issueStampFields {
            if let v = disk[k], v != .null { next[k] = v } else { next.removeValue(forKey: k) }
        }
        return next
    }

    /// A "replaced" loss whose only difference from the job now in the book is the number
    /// kept back (a retried push of a phone's copy) is no loss: nothing of the book's was
    /// replaced (`lib/lan-store-deltas.js` fold). Compared whole, nested values included.
    public static func onlyTheNumberDiffers(_ a: JSONValue, _ b: JSONValue) -> Bool {
        guard case .object(var x) = a, case .object(var y) = b else { return false }
        for k in ["rev", "updatedAt", "numberOwed", "numberedOnArrival", "invoiceNumber", "invoiceNum"] {
            x.removeValue(forKey: k); y.removeValue(forKey: k)
        }
        return x == y
    }
}

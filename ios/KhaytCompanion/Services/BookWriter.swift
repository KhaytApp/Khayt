import Foundation
import KhaytCore

/**
 * Changing the shop's records on the phone, with the Mac switched off.
 *
 * ── A STATUS MOVE RUNS THE SHOP'S RULE; EVERY OTHER WRITE IS A FIELD SET ──
 *
 * Most of these set fields on one record and stamp it. Moving a job is the
 * exception: `setOrderStatus` runs the shop's own status rule — `gate` and
 * `apply` from `lib/order-status.js`, and the deductions in
 * `lib/order-deduction.js` — through the engine, the same expression the Mac
 * runs (`KhaytEngine.moveJob`).
 *
 * It used to be a plain field set, for parity with `lib/lan-server.js`'s
 * `PATCH /api/orders/:id`. That was superseded on 2026-10-30 (Turki): a job
 * finished on the phone kept its filament on the shelf and had no
 * `completedAt`, so the stock was wrong and the job was missing from every
 * figure that counts finished work by the day it was finished. Moving it on
 * the Mac did both. So the phone now moves a job as the Mac does — the stage,
 * `statusHistory`, `completedAt`, the quote and cancel days, the grams off the
 * spools and the packaging off the consumables — and writes the job, the
 * spools and the consumables in ONE write, so the shelf and the job can never
 * disagree about whether it was finished.
 *
 * WHAT IT STILL DOES NOT DO is reach anybody. The rule asks for a webhook, a
 * Telegram message, an email and a portal refresh on every move; this phone
 * sends none of them, exactly as before. Nor does it number an invoice (see
 * `Invoice.swift`), write the activity log, or take a model off Print next —
 * those stay with the Mac and the PC.
 *
 * The no-book path — a LAN PATCH to an older desktop — is unchanged: the
 * desktop decides what that move does.
 *
 * ── WHY EVERY WRITE GOES THROUGH `updateRecord` ───────────────────────────
 *
 * It stamps `rev` and `updatedAt`. That stamp is the entire reason an edit made
 * here can ever reach the Mac: `changesToSend` compares revisions, and the Mac's
 * fold keeps the higher one. An unstamped edit is invisible to the first and
 * loses to the second — it would sit on the phone looking saved and never
 * arrive.
 *
 * A status move is the one write that does not: it changes rows in three
 * collections at once, so it stamps each row it changed itself (`putBack`, the
 * Mac's `Shop.write`) and swaps the whole book in one `CompanionBook.update`.
 */
struct BookWriter {

    let book: CompanionBook

    /// Collections this phone writes that are NOT in `BookScope.workingSet`:
    /// the service log and the waiting list's history (the waste log travels
    /// since Dec 2026, for Profit). A cloud
    /// change to one of them is still folded in (`CloudSync.pull`), so the
    /// phone's own rows and the shop's agree; every other collection outside
    /// the working set is left on the Mac. A writer here to a new collection
    /// outside the working set is added to this list.
    static let writesOutsideWorkingSet: Set<String> = ["machMaintLog", "waitingListHistory"]

    /// Advance or set a job's stage, by the shop's own status rule.
    ///
    /// `KhaytEngine.moveJob` is the Mac's expression: `gate`, then `apply`,
    /// then the deductions `apply` asks for, on the spools and consumables it
    /// is handed. Everything it decides comes from the rule, so it matches the
    /// Mac by construction: a quote leaving the Quote column is stamped
    /// accepted on the LOCAL day (once, not for a cancellation); a cancel is
    /// dated and a job brought back loses the date; a completion stamps
    /// `completedAt`, appends `statusHistory` and takes its filament and
    /// packaging off the shelf; a finished job moved back gives back what its
    /// completion took (`returnMaterial`, as the Mac asks), except into
    /// Cancelled, where the piece was made and the filament is gone.
    ///
    /// Worked out against the book as read, and written only if the book is
    /// still that book — otherwise worked out again. The engine is async and
    /// a write is not, so this is the compare-and-swap the Mac's async
    /// `StoreWriter.update` does: a change computed from a stale copy would
    /// put the stale copy back.
    ///
    /// A move the rule refuses throws `MoveRefused`, NOT a `Refusal`: a
    /// `Refusal` falls through to the desktop, and a move the shop's rule
    /// refuses must not be made by another route. Returns the rule's notices
    /// (filament taken, a spool running low), by code.
    @discardableResult
    func setOrderStatus(orderId: String, to status: String,
                        engine: KhaytEngine, now: Date = Date()) async throws -> [Notice] {
        struct Moved: Error {}
        for _ in 0..<5 {
            let store = try book.read()
            var next = store
            let notices = try await Self.move(&next, orderId: orderId, to: status, engine: engine, now: now)
            // Nothing changed — a job moved to where it already is. No write,
            // no stamp: a stamp would outrank a real edit made on the Mac.
            guard next != store else { return notices }
            do {
                try book.edit(BookEdit(.moveJob, orderId)) { root in
                    guard root == store else { throw Moved() }
                    root = next
                }
                return notices
            } catch is Moved {
                continue
            }
        }
        throw StoreWriter.Refusal.unreadable("the book kept changing while this change was being made; try again")
    }

    /// The move itself, on a book in memory: the shop's status rule
    /// (`engine.moveJob`: its gate, then its stock), written onto `root`. A
    /// move the rule refuses throws `MoveRefused` and leaves `root` as it was.
    /// `setOrderStatus` writes what this leaves; a QC failure with reprints
    /// off runs it inside its own single swap (`QcFailureBook.record`'s
    /// `thenPending`), so the failure and the move land together or not at all.
    static func move(_ root: inout [String: JSONValue], orderId: String, to status: String,
                                 engine: KhaytEngine, now: Date) async throws -> [Notice] {
        let orders = rows(root, "printLog")
        guard let order = orders.first(where: { rowId($0) == orderId }) else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = root["settings"] { settings = s }
        let move = try await engine.moveJob(
            order: order, to: status, orders: orders, settings: settings,
            inventory: rows(root, "inventory"), consumables: rows(root, "consumables"),
            machines: rows(root, "machines"),
            now: now, today: localDay(now))
        guard move.ok else { throw MoveRefused(gate: move.gate) }
        guard case .object(var moved)? = move.order else { throw Refusal.noSuchOrder }
        // A completion asks for a survey token, minted by the host because
        // a pure module has no random source. The format is the shared one.
        if move.performed?.contains("ensure_survey_token") == true, moved["surveyToken"] == nil {
            moved["surveyToken"] = .string(surveyToken())
        }
        // Everything else the move asked for — the webhooks, the Telegram
        // message, the email, the portal refresh, the activity log, the
        // redraws — is not done here. See the top of this file.
        putBack(&root, "printLog", changed: [.object(moved)])
        putBack(&root, "inventory", changed: move.inventory ?? [])
        putBack(&root, "consumables", changed: move.consumables ?? [])
        return move.notices ?? []
    }

    /// What `setOrderStatus` would do, worked out and NOT written (H3 step A).
    ///
    /// `deducts`: the move takes stock (filament off a spool, a consumable
    /// used). Such a move is the Mac's to make while it answers: two phones
    /// each writing the same spool's new weight as a delta is how a shop's
    /// filament came off twice. A move the rule refuses throws its sentence,
    /// exactly as `setOrderStatus` does, so the refusal stays on the phone.
    struct MovePlan: Equatable {
        let notices: [Notice]
        let deducts: Bool
        /// `collection/id` of every record the move would change: the job,
        /// and the spools and consumables it takes from.
        var touches: Set<String> = []
    }

    func planOrderStatus(orderId: String, to status: String,
                         engine: KhaytEngine, now: Date = Date()) async throws -> MovePlan {
        let store = try book.read()
        let orders = Self.rows(store, "printLog")
        guard let order = orders.first(where: { Self.rowId($0) == orderId }) else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        let move = try await engine.moveJob(
            order: order, to: status, orders: orders, settings: settings,
            inventory: Self.rows(store, "inventory"), consumables: Self.rows(store, "consumables"),
            machines: Self.rows(store, "machines"),
            now: now, today: Self.localDay(now))
        guard move.ok else { throw MoveRefused(gate: move.gate) }
        var next = store
        Self.putBack(&next, "inventory", changed: move.inventory ?? [])
        Self.putBack(&next, "consumables", changed: move.consumables ?? [])
        let deducts = next["inventory"] != store["inventory"] || next["consumables"] != store["consumables"]
        var touches: Set<String> = ["printLog/" + orderId]
        for collection in ["inventory", "consumables"] {
            let before = Self.rows(store, collection), after = Self.rows(next, collection)
            for (old, new) in zip(before, after) where old != new {
                if let id = Self.rowId(new) { touches.insert(collection + "/" + id) }
            }
        }
        return MovePlan(notices: move.notices ?? [], deducts: deducts, touches: touches)
    }

    // MARK: - Quotes: revisions and follow-ups

    /// Revise a quote: keep what it says now as a revision and move it on a
    /// version (`lib/quote-revision.js` `revise` — `quoteRevisions[]`,
    /// `quoteVersion`), then make the change (`lib/order-edit.js`
    /// `applyJobEdit`: the price as a typed total, the notes), in ONE write.
    ///
    /// The Mac keeps the revision and then opens its editor; the phone's sheet
    /// has the change already in hand, so the two land together, and a
    /// revision is never kept for a sheet opened and closed. Returns false,
    /// writing nothing, when the fields change nothing.
    ///
    /// Only a quote is revised. A job the customer has accepted throws
    /// `Refusal.notAQuote`: it is changed by an edit, not a new version.
    @discardableResult
    func reviseQuote(orderId: String, fields: [String: JSONValue], priceSeenOk: Bool = false,
                     engine: KhaytEngine, now: Date = Date()) async throws -> Bool {
        try await rewriteOrder(orderId, as: BookEdit(.reviseQuote, orderId)) { row, settings in
            guard case .object(let o) = row, o["status"] == .string("quote") else { throw Refusal.notAQuote }
            let editId = Self.lanId("edit", now: now)
            let priceId = Self.lanId("price", now: now)
            // The quote's customer is read from these: one they were messaged
            // about is not a draft (`quoteIsDraft`, #2528).
            let clients = Self.rows(try book.read(), "clients")
            // Asked of the quote as it is first: a revision kept for a change
            // that changes nothing is a version nobody made, and one the rule
            // refuses (a price below a deposit already paid) keeps nothing.
            let trial = try await engine.applyJobEdit(order: row, fields: fields, clients: clients, settings: settings,
                                                      priceSeenOk: priceSeenOk,
                                                      now: now, editId: editId, priceId: priceId)
            guard trial.ok else { throw JobEditRefused(reason: trial.reason, step: trial.step) }
            guard trial.changed else { return nil }
            let revised = try await engine.reviseQuote(order: row, now: now)
            let edited = try await engine.applyJobEdit(order: revised, fields: fields, clients: clients, settings: settings,
                                                       priceSeenOk: priceSeenOk,
                                                       now: now, editId: editId, priceId: priceId)
            guard edited.ok else { throw JobEditRefused(reason: edited.reason, step: edited.step) }
            return edited.order
        }
    }

    /// An edit the shared rule refused (`lib/order-edit.js applyJobEdit`),
    /// in the Mac's words (the same keys). Nothing was written.
    struct JobEditRefused: Error, LocalizedError, Equatable {
        let reason: String?
        /// The rule that refused: 'customer' | 'parts' | 'markup' | 'price'.
        var step: String? = nil

        /// The customer has seen the price and a new markup would move it:
        /// asked (`mac.js_markup_q`), then saved again with `priceSeenOk`.
        var needsAsking: Bool { reason == "ask_price" }
        /// A refusal about the markup, shown under the Markup row.
        var isMarkup: Bool { step == "markup" }

        var errorDescription: String? {
            switch reason {
            case "paid_exceeds_price": return L10n.tr("mac.parts_paid_exceeds")
            case "price_fixed": return L10n.tr("mac.js_markup_fixed")
            case "bad_markup": return L10n.tr("mac.js_markup_bad")
            case "ask_price": return L10n.tr("mac.js_markup_q")
            default: return L10n.tr("move.refused")
            }
        }
    }

    /// The margin a job was priced at (`marginOf`): nil when it cannot be
    /// said, shown as "—" (Turki, Q9) — never a figure worked backwards from
    /// a typed total.
    struct JobMargin: Equatable {
        let percent: Double?

        /// Western digits, whole where it is whole: "38%", "12.5%", "—".
        var text: String {
            guard let p = percent, p.isFinite else { return "—" }
            let rounded = (p * 10).rounded() / 10
            let figure = rounded == rounded.rounded()
                ? String(Int(held: rounded))
                : String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), rounded)
            return figure + "%"
        }
    }

    /// Record a follow-up on a quote (`lib/quote-followup.js`
    /// `markFollowUpPatch`: `followUpSentAt`, `followUpCount`), which is what
    /// the cooldown and the cap read on every computer.
    ///
    /// Written BEFORE WhatsApp opens, inside the write on the book as it is
    /// then, so a count another device moved a moment ago is moved on from,
    /// not overwritten. Only a quote is followed up.
    func recordFollowUp(orderId: String, engine: KhaytEngine, now: Date = Date()) async throws {
        try await rewriteOrder(orderId, as: BookEdit(.quoteFollowUp, orderId)) { row, _ in
            guard case .object(let o) = row, o["status"] == .string("quote") else { throw Refusal.notAQuote }
            let marked = try await engine.markFollowUp(order: row, now: now)
            // The follow-up message carries the quote's total to the customer,
            // so it is a send: stamped `quoteSharedAt` (the first one kept), or
            // the shared rule (`quoteIsDraft`, #2524) would still take it for
            // a draft whose price may follow a parts change unasked.
            guard case .object(var after) = marked else { return marked }
            if after["quoteSharedAt"] == nil || after["quoteSharedAt"] == .null {
                after["quoteSharedAt"] = .string(StoreWriter.iso(now))
            }
            return .object(after)
        }
    }

    /// A quote shared with its customer: `quoteSharedAt`, the stamp the shared
    /// next-step rule counts as "sent" (`quoteSentAt` is written on every
    /// quote at creation, so it says nothing). The first share is kept.
    func markQuoteShared(orderId: String, now: Date = Date()) async throws {
        // As every stamp in the book: milliseconds, floored (#3256), never
        // rounded into the next second, day or year.
        let at = StoreWriter.iso(now)
        try await rewriteOrder(orderId, as: BookEdit(.quoteShared, orderId)) { row, _ in
            guard case .object(var o) = row, o["status"] == .string("quote") else { throw Refusal.notAQuote }
            if let had = o["quoteSharedAt"], had != .null { return nil }
            o["quoteSharedAt"] = .string(at)
            return .object(o)
        }
    }

    /// One job worked out by the engine and written back — the compare-and-
    /// swap `setOrderStatus` does: worked out against the book as read, and
    /// written only if the book is still that book, otherwise worked out
    /// again. `change` returns nil for "nothing to write". Returns whether
    /// anything was written.
    @discardableResult
    private func rewriteOrder(_ orderId: String, as edit: BookEdit,
                              _ change: (JSONValue, [String: JSONValue]) async throws -> JSONValue?) async throws -> Bool {
        struct Moved: Error {}
        for _ in 0..<5 {
            let store = try book.read()
            guard let order = Self.rows(store, "printLog").first(where: { Self.rowId($0) == orderId }) else {
                throw Refusal.noSuchOrder
            }
            var settings: [String: JSONValue] = [:]
            if case .object(let s)? = store["settings"] { settings = s }
            guard let changed = try await change(order, settings) else { return false }
            var next = store
            Self.putBack(&next, "printLog", changed: [changed])
            guard next != store else { return false }
            do {
                try book.edit(edit) { root in
                    guard root == store else { throw Moved() }
                    root = next
                }
                return true
            } catch is Moved {
                continue
            }
        }
        throw StoreWriter.Refusal.unreadable("the book kept changing while this change was being made; try again")
    }

    /// A move the shop's status rule refused (`order-status.gate`), said in
    /// the person's language. The code is the rule's; the sentence is ours.
    struct MoveRefused: Error, LocalizedError, Equatable {
        let code: String?
        let params: [String: JSONValue]

        init(gate: StatusGate) {
            code = gate.block?.code
            params = gate.block?.params ?? [:]
        }

        init(code: String?, params: [String: JSONValue]) {
            self.code = code
            self.params = params
        }

        /// The shop's own refusal over the wire: `PATCH /api/orders/:id`
        /// answers a move its rule refuses with 409 `{ error, code, params }`
        /// (`lib/lan-rest.js`, docs/LAN_API.md). Said in the same words as a
        /// refusal from this phone's own book; nil for anything else.
        static func fromWire(status: Int, body: Data) -> MoveRefused? {
            guard status == 409,
                  case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
                  case .string(let code)? = o["code"], !code.isEmpty else { return nil }
            var params: [String: JSONValue] = [:]
            if case .object(let p)? = o["params"] { params = p }
            return MoveRefused(code: code, params: params)
        }

        var errorDescription: String? {
            switch code {
            case "production_paused":
                return L10n.tr("move.refused.production_paused")
            case "wip_blocked":
                let col: String = { if case .string(let c)? = params["col"] { return c } else { return "" } }()
                let n: Int = { if case .number(let v)? = params["n"] { return Int(held: v) } else { return 0 } }()
                let named = L10n.tr("status." + col)
                return L10n.format("move.refused.wip_blocked", named == "status." + col ? col : named, n)
            case "assembly_not_assembled":
                return L10n.tr("move.refused.assembly_not_assembled")
            case "assembly_parts":
                let parts: String = { if case .string(let p)? = params["parts"] { return p } else { return "" } }()
                return L10n.format("move.refused.assembly_parts", parts)
            case "stage_not_a_status":
                return L10n.tr("move.refused.stage_not_a_status")
            case "price_to_set":
                return L10n.tr("job.blocked.price_to_set")
            default:
                return L10n.tr("move.refused")
            }
        }
    }

    /// What a move's notice says, in the person's language — the Mac's
    /// `Words.sentence(for:)`. The codes come from `lib/order-status.js` and
    /// `lib/order-deduction.js`. A code with no sentence here is shown as the
    /// code: it reads as wrong, which is the point — a notice that renders as
    /// nothing was never delivered.
    static func sentence(for notice: Notice) -> String {
        let p = notice.params
        func int(_ k: String) -> Int { if case .number(let v)? = p[k] { return Int(held: v) } else { return 0 } }
        func text(_ k: String) -> String { if case .string(let v)? = p[k] { return v } else { return "" } }
        switch notice.code {
        case "due_extended":
            return L10n.format("move.note.due_extended", int("days"), DueDateParser.display(text("date")) ?? "")
        case "filament_deducted":
            return L10n.format("move.note.filament_deducted", L10n.grams(int("weight")), int("spools"))
        case "filament_deducted_low":
            return L10n.format("move.note.filament_deducted_low", L10n.grams(int("weight")), int("spools"), int("low"))
        case "filament_returned":
            return L10n.format("move.note.filament_returned", L10n.grams(int("weight")))
        case "packaging_deducted":
            return L10n.tr("move.note.packaging_deducted")
        case "consumable_low", "packaging_low":
            return L10n.format("move.note.low", text("name"))
        default:
            return notice.code
        }
    }

    /// Put moved rows back where they were, stamping only the ones that
    /// changed — the Mac's `Shop.write`. A row stamped without a change is an
    /// edit nobody made, and on a phone a sync behind it would win.
    private static func putBack(_ root: inout [String: JSONValue], _ collection: String,
                                changed: [JSONValue]) {
        guard !changed.isEmpty, case .array(var rows)? = root[collection] else { return }
        var byId: [String: JSONValue] = [:]
        for row in changed { if let id = rowId(row) { byId[id] = row } }
        var touched = false
        for i in rows.indices {
            guard let id = rowId(rows[i]), let next = byId[id], next != rows[i],
                  case .object(var now) = next else { continue }
            StoreWriter.stamp(&now)
            rows[i] = .object(now)
            touched = true
        }
        if touched { root[collection] = .array(rows) }
    }

    private static func rows(_ store: [String: JSONValue], _ collection: String) -> [JSONValue] {
        if case .array(let r)? = store[collection] { return r }
        return []
    }

    private static func rowId(_ row: JSONValue) -> String? {
        if case .object(let o) = row, case .string(let id)? = o["id"] { return id }
        return nil
    }

    /// `srv-` and twelve random bytes in hex — the format `lib/order-status.js`
    /// defines and the Mac's `Shop.surveyToken` mints.
    static func surveyToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 12)
        for i in bytes.indices { bytes[i] = UInt8.random(in: 0...255) }
        return "srv-" + bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// Put a job on a printer, or take it off one.
    ///
    /// Writes the NAME as well as the id, because that is what the server does
    /// — it looks the machine up and stores both — and a record carrying only
    /// the id reads as "Unassigned" on every screen that has not been handed a
    /// machine list.
    func assignMachine(orderId: String, machineId: String?, machines: [MachineInfo],
                       onlyWhilePrinting: Bool = false) throws {
        if onlyWhilePrinting {
            try setPrintingOn(orderId: orderId, machineId: machineId, machines: machines)
            return
        }
        // Taking a job off a printer clears both fields — a name left behind
        // outlives the assignment and reads as a job still on that machine.
        guard let machineId, !machineId.isEmpty else {
            try book.updateRecord(BookEdit(.assignMachine, orderId), collection: "printLog", id: orderId) { record in
                record["machineId"] = .null
                record["machine"] = .null
            }
            return
        }
        // The endpoint answers 404 for a machine the shop does not have, and so
        // does this: writing an id nothing resolves puts a job on a printer
        // that is not there, and the row would read as unassigned for ever
        // after because no name can be found for it.
        guard let machine = machines.first(where: { $0.id == machineId }) else {
            throw Refusal.noSuchMachine
        }
        try book.updateRecord(BookEdit(.assignMachine, orderId), collection: "printLog", id: orderId) { record in
            record["machineId"] = .string(machineId)
            if let name = machine.name, !name.isEmpty { record["machine"] = .string(name) }
        }
    }

    /// "Printing on" (Mac #2745): the printer a job that is ALREADY printing
    /// is on, for a print started on the printer itself, which Khayt did not
    /// send and so has no `machineId`. `print-finish-photo.jobFor` matches a
    /// finished print to its job by machine; without one the finish photo and
    /// the time-lapse have no job to go to.
    ///
    /// It sets `machineId` (and the name) and nothing else: no `printRuns`
    /// entry, because choosing a printer is not a send. The status is checked
    /// INSIDE the write, on the book as it is now: a job that stopped printing
    /// since the page was drawn is left alone and says so. That refusal is
    /// not a `Refusal`, so the caller does not fall through to the desktop's
    /// `PATCH`, which does not check the status.
    func setPrintingOn(orderId: String, machineId: String?, machines: [MachineInfo]) throws {
        guard let machineId, !machineId.isEmpty else { throw NotPrinting() }
        guard let machine = machines.first(where: { $0.id == machineId }) else {
            throw Refusal.noSuchMachine
        }
        var printing = false
        try book.updateRecord(BookEdit(.printingOn, orderId), collection: "printLog", id: orderId) { record in
            guard case .string(OrderStatus.printing.rawValue)? = record["status"] else { return }
            printing = true
            record["machineId"] = .string(machineId)
            if let name = machine.name, !name.isEmpty { record["machine"] = .string(name) }
        }
        guard printing else { throw NotPrinting() }
    }

    /// The job is no longer printing, so "Printing on" was not written.
    struct NotPrinting: Error, LocalizedError, Equatable {
        var errorDescription: String? { L10n.tr("order.detail.no_longer_printing") }
    }

    enum Refusal: Error, LocalizedError, Equatable {
        case noSuchMachine
        /// A new record the shop's rule would not make — a spool with no
        /// material, which no job can ever be matched to.
        case noMaterial
        /// An order with no project name, which the endpoint answers 400.
        case noProject
        case recordHasNoId
        case idTaken
        /// A spool this book does not hold — gone already, or never sent.
        case noSuchSpool
        case noSuchOrder
        /// Recording it would owe a webhook or an email this phone cannot send.
        case paymentWouldReach([String])
        /// The shop's payment rule refused it (`KhaytOrderPayment.recordPayment`
        /// `refused`, e.g. `plan_recorded`: a total below what the job's payment
        /// plan records as paid), in the rule's own words. Nothing was written.
        case paymentRefused(String, String)
        /// An expense of nothing, which the endpoint answers 400.
        case noAmount
        /// A revision or a follow-up for a job that is no longer a quote.
        case notAQuote
        /// A care task this book does not hold — deleted on the Mac, or never sent.
        case noSuchCareTask
        /// The machine's hours are not known on this phone (`CareBook`), so a
        /// completion would record a meter the Mac does not share.
        case careHoursUnknown
        /// A job or customer this book does not hold, for a connector's field.
        case noSuchRecord
        /// A waiting-list request already taken or declined.
        case notWaiting

        var errorDescription: String? {
            switch self {
            case .notWaiting: return L10n.tr("intake.take.already")
            case .noSuchMachine:
                return L10n.tr("error.no_such_machine")
            case .noMaterial:
                return L10n.tr("error.material_required")
            case .noProject:
                return L10n.tr("error.project_required")
            case .recordHasNoId, .idTaken:
                return L10n.tr("error.record_not_added")
            case .noSuchSpool:
                return L10n.tr("error.no_such_spool")
            case .noSuchOrder:
                return L10n.tr("alert.print.no_order")
            case .paymentWouldReach(let channels):
                let names = Set(channels.map { $0 == "email" ? L10n.tr("pay.reach.email") : L10n.tr("pay.reach.webhook") })
                return L10n.format("pay.refused", ListFormatter.localizedString(byJoining: names.sorted()))
            case .paymentRefused(_, let words):
                return words
            case .noAmount:
                return L10n.tr("error.amount_required")
            case .notAQuote:
                return L10n.tr("quote.not_a_quote")
            case .noSuchCareTask:
                return L10n.tr("care.error.no_task")
            case .careHoursUnknown:
                return L10n.tr("care.hours_unknown")
            case .noSuchRecord:
                return L10n.tr("connectors.error.no_record")
            }
        }
    }

    // MARK: - Printer care

    /// A care task done: `KhaytMaintenance.markDone`'s two fields on the task
    /// (`lastDoneHours`, the machine's meter now, and `lastDoneAt`), and a
    /// line in the service log, in ONE write — as the Mac's
    /// `Shop.markMaintenanceDone` and the desktop's Done button both write.
    ///
    /// Nothing else on the task moves. A deferral left on it ("not needed")
    /// is superseded by the newer `lastDoneAt` (`activeDeferral`), so it is
    /// not cleared, exactly as on the Mac.
    ///
    /// The log line is the Mac's `ServiceLogEdit.entry`: `{ id, machineId,
    /// date, note, cost }`, the task's name, cost 0 (what it cost is typed
    /// into the entry afterwards on the computer), newest first.
    /// `machMaintLog` is not in the phone's working set; like `wasteLog`, a
    /// row made here is sent because the baseline has never seen it, and the
    /// Mac folds it in by collection name.
    func markCareTaskDone(taskId: String, now: Date = Date()) throws {
        let nowIso = CareRules.iso(ms: CareRules.ms(now))
        let baseline = book.baseline()
        let scope = book.scope()
        try book.edit(BookEdit(.careDone, taskId)) { root in
            guard case .array(var tasks)? = root["machMaintTasks"],
                  let at = tasks.firstIndex(where: { Self.rowId($0) == taskId }),
                  case .object(var task) = tasks[at] else { throw Refusal.noSuchCareTask }
            let machineId = CareRules.idText(task["machineId"])
            guard let meter = CareBook.meter(machineId: machineId, store: root, baseline: baseline, scope: scope)
            else { throw Refusal.careHoursUnknown }
            for (key, value) in CareRules.markDone(machineHours: meter, nowIso: nowIso) { task[key] = value }
            StoreWriter.stamp(&task)
            tasks[at] = .object(task)
            root["machMaintTasks"] = .array(tasks)

            var entry: [String: JSONValue] = [
                "id": .string(Self.maintId(now: now)),
                "machineId": .string(machineId),
                "date": .string(Self.localDay(now)),
                "cost": .number(0),
                "note": .string(CareRules.str(task["name"])),
            ]
            StoreWriter.stamp(&entry)
            var log: [JSONValue] = []
            if case .array(let had)? = root["machMaintLog"] { log = had }
            log.insert(.object(entry), at: 0)
            root["machMaintLog"] = .array(log)
        }
    }

    /// "Inspected, not needed": `KhaytMaintenance.deferTask`'s patch
    /// (`inspectedAt`, `inspectedHours`, `deferUntilHours`, `deferUntilAt`)
    /// on the task, and nothing of `markDone`'s. No service is logged —
    /// nothing was serviced, which is the Mac's `deferMaintenanceTask` too.
    func deferCareTask(taskId: String, now: Date = Date()) throws {
        let nowIso = CareRules.iso(ms: CareRules.ms(now))
        let baseline = book.baseline()
        let scope = book.scope()
        try book.edit(BookEdit(.careDeferred, taskId)) { root in
            guard case .array(var tasks)? = root["machMaintTasks"],
                  let at = tasks.firstIndex(where: { Self.rowId($0) == taskId }),
                  case .object(var task) = tasks[at] else { throw Refusal.noSuchCareTask }
            let machineId = CareRules.idText(task["machineId"])
            guard let meter = CareBook.meter(machineId: machineId, store: root, baseline: baseline, scope: scope)
            else { throw Refusal.careHoursUnknown }
            for (key, value) in CareRules.deferTask(task, machineHours: meter, nowIso: nowIso) { task[key] = value }
            StoreWriter.stamp(&task)
            tasks[at] = .object(task)
            root["machMaintTasks"] = .array(tasks)
        }
    }

    /// The Mac's `Shop.uid("MAINT")`: the prefix, the time in base 36 and
    /// three random characters — the id the Mac gives a service-log line.
    static func maintId(now: Date = Date()) -> String {
        let ms = Int(now.timeIntervalSince1970 * 1000)
        let alphabet = Array("0123456789abcdefghijklmnopqrstuvwxyz")
        let tail = String((0..<3).map { _ in alphabet.randomElement()! }).uppercased()
        return "MAINT-" + String(ms, radix: 36) + tail
    }

    /// Correct what is left on a spool.
    ///
    /// ── ALL THREE NAMES, BECAUSE THE SHOP HAS THREE ──────────────────────
    ///
    /// What is left lives under `weight` in the store, `remaining` in the
    /// companion's vocabulary, and `weightRemaining` on the wire.
    /// `PATCH /api/inventory/:id` writes every one of them, and its own comment
    /// says why it has to: it used to write `remaining` alone, so "a shop that
    /// weighed a part-used roll at the shelf saw its correction on the shelf
    /// and nowhere else. The next print deducted from the figure it had just
    /// replaced."
    ///
    /// Writing fewer of them here would put that back, quietly, for any reader
    /// that still takes `remaining` or `weightRemaining` first (an older phone,
    /// the desktop's filament totals). `InventorySpool` reads `weight` first.
    ///
    /// The clamp is the endpoint's, to the gram: a correction of half a tonne
    /// is a typo, and a negative one is not a spool.
    func setSpoolRemaining(spoolId: String, grams: Int) throws {
        let clamped = Double(min(50_000, max(0, grams)))
        try book.updateRecord(BookEdit(.spoolRemaining, spoolId), collection: "inventory", id: spoolId) { record in
            record["weight"] = .number(clamped)
            record["remaining"] = .number(clamped)
            record["weightRemaining"] = .number(clamped)
        }
    }

    /// The ± buttons: `delta` on what the spool holds in the book NOW, never
    /// on the figure the page was opened with. A finished job may have taken
    /// filament since, and a total worked out from the old figure put it back.
    /// Kept on the spool as the page shows it (`SpoolWeightEdit.clamped`).
    /// Returns what the spool holds after.
    func adjustSpool(spoolId: String, by delta: Int, held: Int = 0) throws -> Int {
        var left: Int?
        try book.updateRecord(BookEdit(.spoolRemaining, spoolId), collection: "inventory", id: spoolId) { record in
            left = SpoolWeightEdit.adjusted(record, by: delta, held: held)
            guard let left else { return }
            let grams = JSONValue.number(Double(left))
            record["weight"] = grams
            record["remaining"] = grams
            record["weightRemaining"] = grams
        }
        guard let left else { throw StoreWriter.Refusal.unreadable("this spool's weight can't be read") }
        return left
    }

    /// Triage a walk-in request.
    ///
    /// ── DECLINING IS A MOVE, AND THE PHONE CAN MAKE IT ───────────────────
    ///
    /// `PATCH /api/waiting-list/:id` treats `declined` differently from the
    /// rest: the request goes into `waitingListHistory` (same id, `status:
    /// "declined"`, a `declinedAt`) and OUT of `waitingList`. A move between
    /// collections, whose second half is a deletion.
    ///
    /// This used to be refused, on the grounds that the phone could not
    /// express a deletion — and without one, the Mac would fold the declined
    /// record straight back into the queue. It can: a deletion travels as a
    /// TOMBSTONE, which `changesToSend` sends and `applyDeltas` on the Mac (and
    /// every other device) removes the record by, reporting a conflict if the
    /// record had been edited there since. So the three writes the endpoint
    /// makes are made here, in one write: the history entry, the removal, and
    /// the tombstone that carries the removal home — carrying the rev the
    /// phone saw, which is what the conflict check measures against.
    ///
    /// `converted` is the same move with the other word — what the desktop's
    /// `promoteWaitingItem` writes when a request becomes an order.
    ///
    /// `reminderDate` (yyyy-MM-dd) goes with `reminded`: the day the desktop's
    /// waiting list says "Reminder due".
    func setWaitingStatus(id: String, to status: String, reminderDate: String? = nil, now: Date = Date()) throws {
        guard status == "declined" || status == "converted" else {
            try book.updateRecord(BookEdit(.waitingStatus, id), collection: "waitingList", id: id) { record in
                record["status"] = .string(status)
                if let reminderDate { record["reminderDate"] = .string(reminderDate) }
            }
            return
        }
        try book.edit(BookEdit(.waitingStatus, id)) { root in _ = Self.moveOutOfWaiting(&root, id: id, status: status, now: now) }
    }

    /// The request off the waiting list and into its history as `status`
    /// (declined or converted), with the tombstone that carries it home.
    /// False when it is no longer waiting.
    @discardableResult
    static func moveOutOfWaiting(_ root: inout [String: JSONValue], id: String, status: String, now: Date) -> Bool {
            guard case .array(var queue)? = root["waitingList"],
                  let at = queue.firstIndex(where: {
                      if case .object(let o) = $0, o["id"] == .string(id) { return true }
                      return false
                  }),
                  case .object(let item) = queue[at] else { return false }   // gone already: nothing to decline
            let when = StoreWriter.iso(now)

            var entry = item
            entry["status"] = .string(status)
            entry[status == "declined" ? "declinedAt" : "convertedAt"] = .string(when)
            // A new record in its own collection, so it starts its own history.
            entry["rev"] = nil
            StoreWriter.stamp(&entry)
            var history: [JSONValue] = []
            if case .array(let had)? = root["waitingListHistory"] { history = had }
            history.append(.object(entry))
            root["waitingListHistory"] = .array(history)

            queue.remove(at: at)
            root["waitingList"] = .array(queue)

            var rev = 0.0
            if case .number(let n)? = item["rev"] { rev = n }
            var tombs: [JSONValue] = []
            if case .array(let had)? = root["tombstones"] { tombs = had }
            tombs.append(.object(["id": .string(id), "collection": .string("waitingList"),
                                  "rev": .number(rev), "deletedAt": .string(when)]))
            root["tombstones"] = .array(tombs)
        return true
    }

    /// Take a request off the waiting list as a job: the job written and the
    /// request converted in ONE write, refused if it is no longer waiting
    /// (review Dec 2, L12). Two writes left a job whose request still read
    /// as waiting when the second failed, and a second Take made a second job.
    @discardableResult
    func takeWaiting(id: String, draft: NewOrderDraft, machines: [MachineInfo], owner: String? = nil,
                     now: Date = Date()) throws -> [String: JSONValue] {
        struct NotWaiting: Error {}
        var made: [String: JSONValue] = [:]
        do {
            try book.edit(BookEdit(.takeWaiting, id)) { root in
                guard case .array(let queue)? = root["waitingList"],
                      case .object(let request)? = queue.first(where: {
                          if case .object(let o) = $0 { return o["id"] == .string(id) }
                          return false
                      })
                else { throw NotWaiting() }
                var settings: [String: JSONValue] = [:]
                if case .object(let st)? = root["settings"] { settings = st }
                var rows: [JSONValue] = []
                if case .array(let r)? = root["printLog"] { rows = r }
                // It names the computer that numbers it, as any job made here
                // does: without it, the job never got an invoice number.
                // No customers: the job keeps the name as text and no link,
                // as the shared rule does (`lib/lan-rest.js` waitingTake).
                var order = InvoiceOwner.mark(try Self.orderRecord(from: draft, settings: settings, machines: machines,
                                                                   existing: rows, clients: [], now: now),
                                              owner: owner)
                if let contact = Self.contactNote(request) { order["internalNotes"] = .string(contact) }
                StoreWriter.stamp(&order)
                made = order
                rows.insert(.object(order), at: 0)
                root["printLog"] = .array(rows)
                Self.moveOutOfWaiting(&root, id: id, status: "converted", now: now)
            }
        } catch is NotWaiting {
            throw Refusal.notWaiting
        }
        return made
    }

    /// The phone and email a request came with, as typed, under the word for
    /// requests; nil when it gave neither. For `internalNotes`, the shop's own
    /// (the job label prints them): `notes` is on the customer's packing slip.
    static func contactNote(_ request: [String: JSONValue]) -> String? {
        let given = ["phone", "email"].compactMap { key -> String? in
            guard case .string(let s)? = request[key], !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return s
        }
        return given.isEmpty ? nil : (["↳ " + L10n.tr("intake.title")] + given).joined(separator: "\n")
    }

    // MARK: - Taking a roll off the shelf

    /// Delete a spool, as `DELETE /api/inventory/:id` does.
    ///
    /// ── THE TOMBSTONE IS WRITTEN FOR US, AND THAT IS THE POINT ───────────
    ///
    /// `StoreWriter.update` records a tombstone for every record a write
    /// removes (#1609), carrying the rev the phone last saw. So removing the
    /// row is the whole of it: `changesToSend` sends the tombstone, and the
    /// Mac's `applyDeltas` takes the spool off — or, if someone edited it
    /// there since, keeps the edit and reports the conflict.
    ///
    /// This used to be a network call only, and the native Mac serves no
    /// `DELETE /api/inventory` at all — so for a shop on the Mac app the
    /// button answered 404 every time.
    ///
    /// A spool that is not in the book is not "deleted": nothing is written,
    /// and the caller is told, rather than a tombstone being minted for a
    /// record this phone has never seen.
    func deleteSpool(id: String) throws {
        var found = false
        try book.edit(BookEdit(.deleteSpool, id)) { root in
            guard case .array(var rows)? = root["inventory"],
                  let at = rows.firstIndex(where: {
                      if case .object(let o) = $0, o["id"] == .string(id) { return true }
                      return false
                  }) else { return }
            rows.remove(at: at)
            root["inventory"] = .array(rows)
            found = true
        }
        if !found { throw Refusal.noSuchSpool }
    }

    // MARK: - Waste and expenses

    /// Log a failed print, as `POST /api/waste` does — the record, the shop's
    /// calendar day, and the optional deduction, in ONE write.
    ///
    /// ── THE DEDUCTION IS THE ENDPOINT'S, PLUS THE OTHER TWO NAMES ────────
    ///
    /// The endpoint takes the grams off the FIRST spool of that material, from
    /// `weight`, floored at zero. Same here, inside the same write as the
    /// entry, so the two cannot land apart. What it does not do is write
    /// `remaining` and `weightRemaining` — and on this phone `InventorySpool`
    /// reads those first, so a deduction written to `weight` alone would show
    /// the old figure on the shelf. All three are set, as
    /// `setSpoolRemaining` sets them.
    ///
    /// `wasteLog` is not part of the phone's working set. That does not matter
    /// for sending — `changesToSend` sends any record the baseline has never
    /// seen, and the Mac's fold accepts a collection by name — and once the
    /// Mac has it, the next pull simply does not bring it back.
    @discardableResult
    func logWaste(_ entry: WasteEntry, now: Date = Date()) throws -> (entry: [String: JSONValue], deducted: String?) {
        let material = String(entry.material.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        guard !material.isEmpty else { throw Refusal.noMaterial }
        func text(_ s: String, _ max: Int = 500) -> String {
            String(s.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))
        }
        func pos(_ v: Double) -> Double { v.isFinite ? max(0, v) : 0 }
        let failure = FailureType.canonical(text(entry.failureType, 60))
        let machine = text(entry.machineId ?? "", 128)
        let record: [String: JSONValue] = [
            "id": .string(Self.lanId("w", now: now)),
            "date": .string(Self.localDay(now)),
            "material": .string(material),
            "failureType": .string(failure),
            "weight": .number(pos(entry.weight)),
            "cost": .number(pos(entry.cost)),
            "reason": .string(text(entry.reason)),
            "notes": .string(text(entry.notes)),
            "orderId": .null,
            "machineId": machine.isEmpty ? .null : .string(machine),
        ]
        let grams = pos(entry.weight)
        var deducted: String?
        try book.edit(BookEdit(.logWaste)) { root in
            var log: [JSONValue] = []
            if case .array(let had)? = root["wasteLog"] { log = had }
            var stamped = record
            StoreWriter.stamp(&stamped)
            log.insert(.object(stamped), at: 0)
            root["wasteLog"] = .array(log)

            guard entry.deduct, grams > 0 else { return }
            deducted = Self.takeOffShelf(&root, material: material, grams: grams)
        }
        return (record, deducted)
    }

    /// The logged waste's grams off the first spool of that material; its id.
    /// `stamp`: when it is not written by `CompanionBook.edit`, which stamps.
    @discardableResult
    static func takeOffShelf(_ root: inout [String: JSONValue], material: String, grams: Double, stamp: Bool = false) -> String? {
        guard case .array(var shelf)? = root["inventory"],
              let at = shelf.firstIndex(where: {
                  if case .object(let o) = $0, o["material"] == .string(material) { return true }
                  return false
              }),
              case .object(var spool) = shelf[at] else { return nil }
        var had = 0.0
        if case .number(let w)? = spool["weight"] { had = w }
        let left = JSONValue.number(max(0, had - grams))
        spool["weight"] = left
        spool["remaining"] = left
        spool["weightRemaining"] = left
        if stamp { StoreWriter.stamp(&spool) }
        shelf[at] = .object(spool)
        root["inventory"] = .array(shelf)
        if case .string(let sid)? = spool["id"] { return sid }
        return nil
    }

    /// File an expense, as `POST /api/expense` does — WITHOUT a receipt.
    ///
    /// A receipt is a file on the desk's disk, named by the desk, and the
    /// record points at it by path. Nothing the phone could write would be a
    /// path that exists there, so an expense with a photo still goes over the
    /// wire (and needs a desktop that serves `/api/expense`). One without is
    /// just a record, and is written here like any other.
    /// The day an expense is filed under: today when none was read; a
    /// receipt's own day when it is a real calendar day (the shared
    /// `ExpenseRefusals.isExpenseDay`), a future one taken as today.
    ///
    /// NIL for a day that is not a real one (`2026-02-31`): it is never
    /// quietly replaced with today, which would file last quarter's receipt
    /// into the open period, the very thing `bad_date` fails closed on
    /// (#3047). The sheet asks for the receipt's real date instead.
    ///
    /// NIL too for a day after today (a mistyped 2027): it is not quietly
    /// made today either, which can cross a period boundary (Dev Hub, Dec 5).
    /// Only no date at all is today.
    nonisolated static func expenseDay(_ date: String?, now: Date = Date()) -> String? {
        guard let d = date else { return localDay(now) }
        return dayProblem(d, now: now) == nil ? d : nil
    }

    enum DayProblem: Equatable { case notReal, future }

    /// What is wrong with a receipt's date, if anything.
    nonisolated static func dayProblem(_ date: String?, now: Date = Date()) -> DayProblem? {
        guard let d = date else { return nil }
        guard d.count == 10, ExpenseRefusals.isExpenseDay(.string(d)) else { return .notReal }
        return d > localDay(now) ? .future : nil
    }

    /// Whether a receipt's date needs the person to pick the real one.
    nonisolated static func needsRealDay(_ date: String?, now: Date = Date()) -> Bool { dayProblem(date, now: now) != nil }

    /// The refusal for a receipt date the write cannot take.
    nonisolated static func dayRefusal(_ date: String?, now: Date = Date()) -> KhaytAPIError {
        dayProblem(date, now: now) == .future ? .server(L10n.tr("expense.refused.future_date"))
            : KhaytAPIClient.expenseRefused(reason: "bad_date", period: nil)
    }

    /// Throws the refusal, in this app's words, when the shared rule refuses
    /// an expense dated `day` in this book.
    nonisolated static func refuseExpense(day: String, store: [String: JSONValue]) throws {
        if let refused = ExpenseRefusals.add(day: .string(day), settings: store["settings"]) {
            throw KhaytAPIClient.expenseRefused(reason: refused.refused, period: refused.period)
        }
    }

    @discardableResult
    func addExpense(_ draft: ExpenseDraft, now: Date = Date()) throws -> [String: JSONValue] {
        let amount = draft.amount.isFinite ? max(0, draft.amount) : 0
        guard amount > 0 else { throw Refusal.noAmount }
        let category = String(draft.category.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        guard let day = Self.expenseDay(draft.date, now: now) else { throw Self.dayRefusal(draft.date, now: now) }
        var record: [String: JSONValue] = [
            "id": .string(Self.lanId("EXP", now: now)),
            "date": .string(day),
            "category": .string(category.isEmpty ? "other" : category),
            "amount": .number(amount),
            "note": .string(String(draft.note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))),
            "orderId": .null,
            "receiptPath": .null,
            "recurring": .null,
            "nextDue": .null,
            "locationId": .string(""),
        ]
        // As the Mac's sheet writes them: never more VAT than was paid, never
        // negative, and the receipt's identity for the duplicate check.
        if let vat = draft.vatAmount, vat.isFinite {
            record["vatAmount"] = .number(min(max(0, vat), amount))
        }
        if let ref = draft.receiptRef?.trimmingCharacters(in: .whitespacesAndNewlines), !ref.isEmpty {
            record["receiptRef"] = .string(String(ref.prefix(300)))
        }
        // Checked inside the same write as the insert, as the Mac does: the
        // shared rule (`ExpenseRefusals.add`) on the book the record lands in.
        // A day inside a filed VAT return, or a book whose settings were lost,
        // is refused here with nothing saved, rather than queued and refused later.
        try book.insertRecord(BookEdit(.expense), collection: "expenses", atFront: true,
                              check: { try Self.refuseExpense(day: day, store: $0) }) { _ in record }
        return record
    }

    // MARK: - Suppliers

    /// Keep a receipt's seller as a supplier: the row the Mac's "Add as
    /// supplier" writes (`Shop.saveSupplier`) and the other app's
    /// (`renderer/expenses.js`). The number goes in `vat`, the field
    /// `lib/zatca-qr.js` matches on, so the next receipt from this seller
    /// names it. `purchases` is written empty rather than left out, because
    /// every reader of it walks the array unchecked.
    ///
    /// A number the book already holds is not added again. Two rows for one
    /// seller would split its purchases between them. That case returns nil.
    @discardableResult
    func addSupplier(name: String, vatNumber: String, now: Date = Date()) throws -> [String: JSONValue]? {
        let vat = vatNumber.filter(\.isNumber).map { $0.wholeNumberValue.map(String.init) ?? "" }.joined()
        let named = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        struct AlreadyHeld: Error {}
        var added: [String: JSONValue]?
        do {
            try book.insertRecord(BookEdit(.supplier), collection: "suppliers", atFront: false) { rows in
                // Inside the write, so two taps cannot both find no such row.
                let held = rows.contains {
                    guard !vat.isEmpty, case .object(let o) = $0, case .string(let v)? = o["vat"] else { return false }
                    return v == vat
                }
                if held { throw AlreadyHeld() }
                let record: [String: JSONValue] = [
                    "id": .string(Self.lanId("sup", now: now)),
                    "name": .string(named.isEmpty ? vat : named),
                    "vat": .string(vat),
                    "category": .string("other"),
                    "phone": .string(""),
                    "website": .string(""),
                    "notes": .string(""),
                    "priceList": .array([]),
                    "leadDays": .null,
                    "purchases": .array([]),
                ]
                added = record
                return record
            }
        } catch is AlreadyHeld {
            return nil
        }
        return added
    }

    /// `uniqueLanId(prefix)` in `lib/lan-server.js`: prefix, milliseconds, four
    /// random hex digits — so a record reads the same wherever it was made.
    static func lanId(_ prefix: String, now: Date = Date()) -> String {
        let ms = Int(now.timeIntervalSince1970 * 1000)
        return "\(prefix)-\(ms)-\(String(format: "%04x", UInt16.random(in: .min ... .max)))"
    }

    // MARK: - Money received

    /// Where an order stands, from the shop's own `cashDue` — computed WITH the
    /// settings, so a shop that adds tax on top is judged against price + tax.
    /// (`KhaytEngine.paymentStatus(of:)` takes no settings and would judge the
    /// same order against the bare price.) Paid in full is the comparison
    /// `statusOf` makes: what was paid reaches what is left for cash.
    struct PaymentState: Equatable {
        let billed: Double
        let cashDue: Double
        let paid: Double
        /// The job's currency's minor digits (a dinar's fils are 3, a yen has none).
        var places: Int = 2
        /// `manualCap(order).cap` (#3055): the most a typed total may be,
        /// held in thousandths whatever the currency. Nil from a bridge that
        /// did not say.
        var cap: Double? = nil
        /// lib's own `statusOf` (`CashDue.status`), the answer the book keeps.
        /// Nil from a bridge that did not say.
        var libStatus: String? = nil
        /// Paid above the price now, unanswered (`CashDue.aboveBill`, item
        /// 80 B): the money card offers Record payment for it, whose Save asks.
        var aboveBill: Double = 0
        /// The question a price cut from ANOTHER device left (#120, item 105),
        /// when the job page says it: `AboveQuestion.of`.
        var question: AboveQuestion? = nil
        /// Money the job keeps owed back now (lib `owedBackOf`): with `paid`,
        /// what the "This payment" sheet says was paid so far (Dec 13).
        var held: Double = 0
        /// Past its PAYMENT date (`KhaytCore.PastPaymentDate`, lib
        /// `receivables.pastPaymentDate`): owing, and today after the invoice
        /// date plus the customer's terms (a plan's open row past its own
        /// date). What turns the job page's Owing red. Not the delivery date.
        var pastPaymentDate: Bool = false
        /// Whole days past the payment date (the invoice date plus the
        /// customer's terms), for "Overdue by 9d". Nil when not past, or on a
        /// plan (its rows have their own dates).
        var daysPastPayment: Int? = nil
        /// The job's tax (lib `invoiceSummary`'s `taxTotal`), when the shop
        /// is registered: the money block's indented "VAT 15%" line (C1).
        var vat: Double = 0
        /// "VAT 15%": the shop's tax name and rate. Nil when it charges none.
        var vatLabel: String? = nil

        /// "Paid so far" on the This payment sheet: paid, and the money kept
        /// owed back that the job still holds (what lib's sheet opens at).
        var paidSoFar: Double { Self.milli(paid + held) }

        /// lib's owedNow grid (`underHalfUnit`'s): thousandths for SAR and
        /// JPY, ten-thousandths for KWD. "This payment" is added on it on every
        /// app (Dev Hub, Dec 13), so Paid in full is exactly what the rule takes.
        var grid: Double { pow(10.0, Double(max(3, max(0, places) + 1))) }

        /// The total the owner's phone sends for `thisPayment` (Dec 13): what
        /// is paid now plus this payment, on lib's owedNow grid (a yen job
        /// owing 111.6 after 100 paid is paid in full at 211.6, not 212).
        ///
        /// PAID + d, NOT OPENING + d: the phone's door is lib's FIGURE rule
        /// (`refuseOverCap` without `overpaidWrites`: no keep-excess on the
        /// phone until item 80 B phase 2), which sets paidAmount to the figure.
        /// Adding the money kept owed back would move it into paid. With
        /// keep-excess the sheet would send opening + d and lib's delta rule
        /// would read the change; that is phase 2, not this.
        func total(thisPayment d: Double) -> Double {
            let g = grid
            return ((paid + (d * g).rounded() / g) * g).rounded() / g
        }

        /// This payment, on the grid, is above nothing: Save stays off
        /// (empty, 0 or below).
        func isPayment(_ d: Double?) -> Bool {
            guard let d, d.isFinite else { return false }
            return (d * grid).rounded() >= 1
        }

        /// What is owed after this payment; below 0, the job would be above
        /// the bill by that much. On the grid, so Paid in full leaves 0.
        func owedAfter(_ d: Double) -> Double {
            let g = grid
            let rest = ((owed - (d * g).rounded() / g) * g).rounded() / g
            return abs(rest) < 0.5 / g ? 0 : rest
        }

        private static func milli(_ n: Double) -> Double { (n * 1000).rounded() / 1000 }

        /// What is owed now beyond what is paid: `manualCap`'s `owedNow`, the
        /// figure the rule refuses above. `cashDue` is rounded to cents, so a
        /// dinar job read 0.005 owed after a full payment (#3142 Fable).
        /// Shown as 0 once the job reads paid: a yen job due 3412.05 and paid
        /// the 3412 shown owes nothing anyone can pay (#3145).
        var owed: Double { isPaid ? 0 : shortBy }
        private var shortBy: Double {
            if let cap, cap.isFinite { return max(0, Self.milli(cap - paid)) }
            return max(0, Self.milli(cashDue - paid))
        }
        /// lib's `statusOf` (#3145): paid when what is left is STRICTLY under
        /// half a minor unit of the job's currency (SAR 0.005, KWD 0.0005,
        /// JPY 0.5). Exactly half short is still partial.
        /// Lib's answer when the bridge gave it; else the same rule on the
        /// figures held here.
        private var isPaid: Bool {
            if let libStatus { return libStatus == "paid" }
            let short = max(0, (cap.flatMap { $0.isFinite ? $0 : nil } ?? cashDue) - paid)
            return Self.underHalfUnit(short, places: places)
        }
        /// lib `KhaytOrderMoney.underHalfUnit` (#3156): what is short, rounded
        /// to a grid finer than the currency (thousandths for SAR and JPY,
        /// ten-thousandths for KWD), against half a unit. 0.0046 riyal rounds
        /// to exactly half and is owed; 0.49 yen is not.
        static func underHalfUnit(_ amount: Double, places: Int) -> Bool {
            let d = max(0, places)
            let grid = pow(10.0, Double(max(3, d + 1)))
            return ((amount.isFinite ? amount : 0) * grid).rounded() < 0.5 * grid / pow(10.0, Double(d))
        }
        /// lib's paid / partial / unpaid.
        var status: String { isPaid ? "paid" : libStatus ?? (paid > 0 ? "partial" : "unpaid") }
        /// What the job is due in all, as the sheet bills it: the cap, which is
        /// what was paid plus what is owed now, else the cent figure.
        var due: Double { cap.map { $0.isFinite ? $0 : cashDue } ?? cashDue }
        /// "Paid in full", the sheet's opening figure: EXACTLY the cap, the
        /// Mac's `PaymentSheet.paidInFull` keeping the exact Double. Never
        /// rounded to the currency's digits: a yen job owing 211.6 opened on
        /// 212 and a SAR job owing 149.935 on 149.94, both above the cap and
        /// refused (#3142 Fable).
        var paidInFull: Double { max(0, due) }
        /// A figure as the sheet's box takes it: Western digits, at least the
        /// currency's own places and as many more (up to the thousandths the
        /// cap is held in) as it takes to write it exactly, so the box never
        /// says more than the figure.
        func typed(_ n: Double) -> String {
            String(format: "%.\(shownPlaces(n))f", locale: Locale(identifier: "en_US_POSIX"), n.isFinite ? n : 0)
        }
        /// The places that write `n` exactly to the thousandth, never fewer
        /// than the currency's own: 10.345 KWD, 211.6 JPY, 100.00 SAR.
        func shownPlaces(_ n: Double) -> Int {
            let exact = Self.milli(n.isFinite ? n : 0)
            var p = max(0, min(places, 3))
            while p < 3, abs((exact * pow(10.0, Double(p))).rounded() / pow(10.0, Double(p)) - exact) > 1e-9 { p += 1 }
            return p
        }
        /// A figure on screen, written as exactly as the box writes it.
        func shown(_ n: Double, _ currency: String?) -> String {
            Money.text(n, currency, places: shownPlaces(n))
        }
    }

    /// The job's currency (else the shop's) minor digits, as
    /// `lib/order-payment.js minorDigitsOf` reads them.
    static func moneyPlaces(order: [String: JSONValue], settings: [String: JSONValue],
                            clients: [JSONValue] = []) -> Int {
        CurrencyDigits.minor(jobCurrency(order: order, settings: settings, clients: clients) ?? "")
    }

    /// The job's currency as lib `orderCurrency` picks it: the job's own,
    /// then its customer's (matched by id, a number or a string, as lib's
    /// `===` on the book's own values), then the shop's. Only an empty code
    /// is none: lib takes any other (" " included) as the code, at 2 places.
    nonisolated static func jobCurrency(order: [String: JSONValue], settings: [String: JSONValue],
                                        clients: [JSONValue]) -> String? {
        func text(_ v: JSONValue?) -> String? {
            if case .string(let s)? = v, !s.isEmpty { return s }
            return nil
        }
        if let c = text(order["currency"]) { return c }
        if let id = order["clientId"], id != .null,
           case .object(let client)? = clients.first(where: {
               if case .object(let x) = $0, x["id"] == id { return true }
               return false
           }),
           let c = text(client["currency"]) { return c }
        return text(settings["currency"])
    }

    /// The job page's line for `order.aboveBillAsk` (#120, item 105), as the
    /// desktop's job page decides it (renderer/job-page.js): which words, and
    /// the amount they say. Nothing here moves money: Keep and Refund go to
    /// lib's `answerAboveBill` (`BookWriter.answerAboveBill`).
    struct AboveQuestion: Equatable {
        enum Kind: Equatable { case asked, again, plan }
        let kind: Kind
        /// What the line and its buttons say: a plan's whole excess now; an
        /// ordinary question at most what is owed back; a repeated one whole.
        let amount: Double
        let at: String?
        /// The question's key: "Not now" folds a plan's buttons for this one.
        let key: String

        static func of(_ ask: KhaytEngine.AboveBillAsk?, aboveNow: Double?, owedBack: Double?) -> AboveQuestion? {
            guard let ask, ask.amount > 0 else { return nil }
            let above = max(0, aboveNow ?? 0)
            let owed = max(0, owedBack ?? 0)
            if ask.planHeld == true {
                // Said while the job is still above its bill: a stale mark (the
                // rows corrected since) is not. The amount is what is above the
                // bill NOW, which is what keepFromPlan keeps (#3275 review MED 1:
                // a second cut synced before a settle raised it past the mark).
                guard above > 0 else { return nil }
                return AboveQuestion(kind: .plan, amount: above, at: ask.at, key: ask.key)
            }
            if ask.repeated == true {
                // Answering first keeps what is above the bill NOW
                // (keepRepeatedAsk); with nothing above it any more, at most what
                // is still owed back. Settled elsewhere already: nothing to ask.
                let amount = above > 0 ? above : min(ask.amount, owed)
                guard amount > 0 else { return nil }
                return AboveQuestion(kind: .again, amount: amount, at: ask.at, key: ask.key)
            }
            guard owed > 0 else { return nil }
            return AboveQuestion(kind: .asked, amount: min(ask.amount, owed), at: ask.at, key: ask.key)
        }
    }

    /// Is the job past its payment date today, by the shared rule
    /// (`PastPaymentDate.isPast`, held to test/fixtures/overdue-invoices-vectors.json):
    /// `owed` in the job's own currency, its customer from `clients`, a plan's
    /// rows at the job currency's digits. The Mac's Today count asks the same.
    nonisolated static func pastPaymentDate(order: [String: JSONValue], owed: Double, settings: [String: JSONValue],
                                            clients: [JSONValue], today: String) -> Bool {
        var client: [String: JSONValue]?
        if let who = order["clientId"], who != .null {
            for case .object(let c) in clients where c["id"] == who { client = c; break }
        }
        let places = PaymentPlanRules.digitsFor(order, settings: settings, clients: clients)
        return PastPaymentDate.isPast(order, owed: owed, client: client, today: today, places: places)
    }

    /// "VAT 15%": the tax profile's name and its total rate, in the app's
    /// numbers ("ضريبة 15٪" reads in Arabic digits where the app does).
    nonisolated static func vatLabel(name: String, percent: Double) -> String {
        let rate = (percent / 100).formatted(.percent.precision(.fractionLength(0...2)).locale(L10n.locale))
        let tax = name.trimmingCharacters(in: .whitespaces)
        return tax.isEmpty ? rate : tax + " " + rate
    }

    /// How many days past its payment date a job is (`PaymentTerms.dueDate`
    /// to `today`), when it is past and not on a plan; else nil.
    nonisolated static func daysPastPayment(order: [String: JSONValue], clients: [JSONValue], today: String) -> Int? {
        if case .array(let rows)? = order["instalments"], !rows.isEmpty { return nil }
        var client: [String: JSONValue]?
        if let who = order["clientId"], who != .null {
            for case .object(let c) in clients where c["id"] == who { client = c; break }
        }
        guard let days = PaymentTerms.daysBetween(PaymentTerms.dueDate(order: order, customer: client), today),
              days > 0 else { return nil }
        return days
    }

    /// `gross`, `cash` and `cap` are `KhaytEngine.CashDue`'s figures.
    static func paymentState(order: [String: JSONValue], gross: Double, cash: Double,
                             cap: Double? = nil, places: Int = 2, status: String? = nil,
                             aboveBill: Double? = nil, question: AboveQuestion? = nil,
                             owedBack: Double? = nil) -> PaymentState? {
        // A voided or credited job is not collected, and a free one never was.
        if order["voidedAt"].map({ $0 != .null }) == true || order["creditedAt"].map({ $0 != .null }) == true { return nil }
        // Nothing is billed while the price is still to be set, shipping included.
        guard gross > 0, !PriceToSet.isNeeded(order) else { return nil }
        var paid = 0.0
        if case .number(let n)? = order["paidAmount"] { paid = n }
        return PaymentState(billed: gross, cashDue: cash, paid: paid, places: places, cap: cap, libStatus: status,
                            aboveBill: max(0, aboveBill ?? 0), question: question, held: max(0, owedBack ?? 0))
    }

    /// Record what a customer has paid, by the shop's own rule
    /// (`KhaytOrderPayment.recordPayment`).
    ///
    /// ── THE TOTAL, NOT THE INSTALMENT ────────────────────────────────────
    ///
    /// The rule sets `paidAmount` to the figure it is given, capped at what the
    /// order bills. So `totalPaid` is everything the customer has paid on this
    /// job, as on the Mac's sheet; the caller adds the money in hand to what was
    /// already paid.
    ///
    /// ── A PAYMENT THAT WOULD REACH SOMEBODY IS REFUSED HERE ──────────────
    ///
    /// The rule can owe a `payment_received` webhook, a `paid` order webhook and
    /// a receipt email. This phone sends none of them, and the Mac's fold of the
    /// phone's change sends none either — so recording it here would be a
    /// payment the customer and the shop's integrations never hear about. The
    /// Mac refuses a payment it cannot announce; so does this, and says where.
    /// What a save came to. `asked`: the job's price is now below what was
    /// paid (item 80 B, `ask: paid_above_bill`) and NOTHING was written; the
    /// sheet asks Refund now or Keep as owed back and saves again with the
    /// answer. `kept`: the answer was worked (the job at its bill, `amount`
    /// owed back), with `refund` to record when the answer was Refund now.
    enum PaymentOutcome: Equatable {
        case saved
        case asked(PriceCutQuestion)
        case kept(amount: Double, refund: Double?)
        /// The same answer again: nothing changed.
        case repeated
    }

    /// The question, with its figures and the shared catalogue's words for
    /// them (`pay.price_below_*`), at the job's digits.
    struct PriceCutQuestion: Equatable {
        let paid: Double
        let bill: Double
        let excess: Double
        let head: String
        let sub: String
        let keep: String
        let refund: String
    }

    func recordPayment(orderId: String, totalPaid: Double, method: String,
                       engine: KhaytEngine, now: Date = Date()) async throws {
        _ = try await recordPayment(orderId: orderId, totalPaid: totalPaid, method: method, engine: engine,
                                    now: now, sheetKey: nil, answer: nil)
    }

    /// `sheetKey`: the open sheet's own key (`manual:<uuid>`, as the desktop's
    /// sheet makes one), so an answer is worked once and the same figure saved
    /// twice keeps once. `answer`: the shop's answer to an `asked` save.
    func recordPayment(orderId: String, totalPaid: Double, method: String,
                       engine: KhaytEngine, now: Date = Date(), sheetKey: String?,
                       answer: KhaytEngine.PriceCutAnswer?) async throws -> PaymentOutcome {
        try await recordPayment(orderId: orderId, totalPaid: totalPaid, method: method, engine: engine, now: now,
                                sheetKey: sheetKey, answer: answer, store: try book.read())
    }

    /// The same, on a copy of the book already read (`recordThisPayment`'s:
    /// the copy its guard checked is the copy the rule reads and the write is
    /// held to, so nothing can land between them, #3293 Fable MED).
    func recordPayment(orderId: String, totalPaid: Double, method: String,
                       engine: KhaytEngine, now: Date = Date(), sheetKey: String?,
                       answer: KhaytEngine.PriceCutAnswer?, store: [String: JSONValue],
                       askOnly: Bool = false, paidAt: String? = nil) async throws -> PaymentOutcome {
        guard case .array(let rows)? = store["printLog"],
              let order = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }

        let reaches = try await engine.paymentOutbound(order: order, settings: settings, clients: clients)
        if !reaches.isEmpty { throw Refusal.paymentWouldReach(reaches.map(\.channel)) }

        let day = Self.localDay(now)
        let total = max(0, totalPaid)
        let done = try await engine.recordPayment(order: order, amount: total, method: method,
                                                  paidAt: paidAt ?? day, today: day, settings: settings,
                                                  orders: rows,
                                                  // Typed by hand on the sheet, as on the Mac's: above
                                                  // what is owed is refused (#3055), and a price cut
                                                  // below what was paid never drops money (#3138).
                                                  refuseOverCap: true,
                                                  // The customer's currency decides the job's
                                                  // digits, so the status saved is the card's.
                                                  clients: clients,
                                                  // Item 80 B: a price cut below what was paid is
                                                  // ASKED, not refused, when the sheet can ask (it has
                                                  // a key). Keep-excess (overpaidWrites) is phase 2.
                                                  askOverCap: sheetKey != nil,
                                                  paymentKey: sheetKey.map { "\($0):\(Self.keyFigure(total))" },
                                                  answer: answer)
        if done.ask == "paid_above_bill", let paid = done.paid, let bill = done.bill, let excess = done.excess {
            let words = (try? await engine.translations(language: L10n.engineLanguage)) ?? [:]
            let english = (try? await engine.translations(language: "en")) ?? [:]
            func say(_ key: String) -> String {
                Self.refusalSentence(words[key] ?? english[key] ?? key, done, settings: settings, clients: clients)
            }
            return .asked(PriceCutQuestion(paid: paid, bill: bill, excess: excess,
                                           head: say("pay.price_below_paid_head"), sub: say("pay.price_below_paid_sub"),
                                           keep: say("pay.price_below_keep"), refund: say("pay.price_below_refund")))
        }
        // Asking only (`priceCutQuestion`): no question, nothing written, ever.
        if askOnly { return .repeated }
        // REFUSED: nothing written, and never "saved". Today the rule refuses a
        // total below what the job's payment plan records as paid
        // (`plan_recorded`, #2572); the sheet shows the rule's words, read
        // from the shared catalogue in the app's language.
        if let code = done.refused {
            var key = done.refusedKey ?? "pay.\(code)"
            // The full over_owed sentence tells the shop to "keep the rest as
            // owed back", which this phone cannot do: its first sentence only,
            // the cap named (#3142 Fable).
            if key == "pay.over_owed" { key = "pay.over_owed_head" }
            let words = try? await engine.translations(language: L10n.engineLanguage)
            let english = words?[key] == nil ? try? await engine.translations(language: "en") : nil
            // An answer the rule has no question for any more (the job
            // changed since the sheet asked): said in the phone's words.
            let sentence = code == "no_question" ? L10n.tr("pay.price_below_gone") : (words?[key] ?? english?[key] ?? key)
            throw Refusal.paymentRefused(code, Self.refusalSentence(sentence, done, settings: settings, clients: clients))
        }
        if done.repeat == true { return .repeated }
        guard case .object(let paid) = done.order, case .object(let before) = order else { throw Refusal.noSuchOrder }
        // Written only over the copy the rule read (Dec 13, as the cloud-pull
        // settle in #3278): a pull or another write that moved the payment in
        // between is never overwritten by a total worked out from the old one.
        switch try Self.writeChanges(from: before, to: paid, orderId: orderId, book: book, as: BookEdit(.payment, orderId), onlyIfUnchanged: true) {
        case .written: break
        case .moved: throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
        case .gone: throw Refusal.noSuchOrder
        }
        if let kept = done.kept { return .kept(amount: kept, refund: done.refund) }
        return .saved
    }

    /// EVERY field the rule changed, as the Mac writes the job: the payment
    /// itself, its `paymentLog` row (the phone used to copy five named fields
    /// and dropped it), and money kept owed back (`overpaid`). A field the
    /// rule took away is taken away.
    ///
    /// `onlyIfUnchanged`: the record must still be, rev and updatedAt aside,
    /// the one `before` was read as (a credit note, a void or a payment pulled
    /// in between is never written over, #3293 Fable LOW); checked inside the
    /// write. The result says whether it was written, moved, or is gone.
    enum Written: Equatable { case written, moved, gone }

    @discardableResult
    nonisolated static func writeChanges(from before: [String: JSONValue], to after: [String: JSONValue],
                                         orderId: String, book: CompanionBook, as edit: BookEdit,
                                         onlyIfUnchanged: Bool = false) throws -> Written {
        let content = { (r: [String: JSONValue]) in r.filter { $0.key != "rev" && $0.key != "updatedAt" } }
        var result = Written.gone
        do {
            try book.updateRecord(edit, collection: "printLog", id: orderId) { record in
                if onlyIfUnchanged, content(record) != content(before) { result = .moved; return }
                result = .written
                for (key, value) in after where before[key] != value { record[key] = value }
                for key in before.keys where after[key] == nil { record[key] = nil }
            }
        } catch is CompanionBook.RecordGone {
            return .gone
        }
        return result
    }

    /// "This payment" (Turki, Dec 13): the owner's sheet takes the money in
    /// hand today, and the total is worked out HERE, from the book as it is
    /// at Save (`PaymentState.total(thisPayment:)`: paid + d).
    ///
    /// BOUND TO WHAT THE SHEET SHOWED: `shown` is the state the sheet's
    /// "Paid so far" and "Owed after this" were read from. If the job's paid,
    /// its money kept owed back or what it is due moved since (a pull landed,
    /// another write), nothing is written and `changed` is thrown, so the
    /// sheet reads again and the shop sees the new figures before saving:
    /// two devices taking the same money is noticed, never counted twice.
    /// A payment another device made that this phone has not pulled yet is
    /// the sync's (whole records, higher rev wins, the loss reported), not
    /// this door's.
    func recordThisPayment(orderId: String, thisPayment d: Double, shown: PaymentState, method: String,
                           engine: KhaytEngine, now: Date = Date(), sheetKey: String,
                           answer: KhaytEngine.PriceCutAnswer?, askOnly: Bool = false) async throws -> PaymentOutcome {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"],
              case .object(let order)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        let due = try await engine.cashDue(order: .object(order), settings: settings, orders: rows, clients: clients)
        guard let now0 = Self.paymentState(order: order, gross: due.gross, cash: due.cash, cap: due.cap,
                                           places: Self.moneyPlaces(order: order, settings: settings, clients: clients),
                                           status: due.status, aboveBill: due.aboveBill, owedBack: due.owedBack)
        else { throw Refusal.noSuchOrder }
        let half = 0.5 / pow(10.0, Double(max(0, now0.places)))
        let same = { (a: Double, b: Double) in abs(a - b) < half }
        guard same(now0.paid, shown.paid), same(now0.held, shown.held), same(now0.due, shown.due) else {
            throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
        }
        // An answer with no new money (#3328 Fable MED 2): the job keeps its
        // own method and payment day, as the desktop's sheet opens on them
        // (order-flows.js openPaymentModal) and the Mac's; cash and today
        // only when it has none.
        let answersOnly = d == 0 && answer != nil
        return try await recordPayment(orderId: orderId, totalPaid: now0.total(thisPayment: d),
                                       method: answersOnly ? Self.keptMethod(order, else: method) : method,
                                       engine: engine, now: now, sheetKey: sheetKey, answer: answer, store: store,
                                       askOnly: askOnly, paidAt: answersOnly ? Self.keptDay(order) : nil)
    }

    /// The job's own payment method, or `fallback` when it has none.
    nonisolated static func keptMethod(_ order: [String: JSONValue], else fallback: String) -> String {
        if case .string(let m)? = order["paymentMethod"], !m.isEmpty { return m }
        return fallback
    }

    /// The job's own payment day, or nil (today) when it has none.
    nonisolated static func keptDay(_ order: [String: JSONValue]) -> String? {
        if case .string(let d)? = order["paidAt"], !d.isEmpty { return d }
        return nil
    }

    /// The price-cut question for a job paid above its price now, asked of
    /// the rule on the copy `shown` was read from, and NEVER written (#3293
    /// Fable re-check: opening a sheet must not write). nil when the rule asks
    /// nothing, or the job moved since `shown`. The answer goes through
    /// `recordThisPayment(thisPayment: 0, shown:, answer:)`, guarded the same way.
    func priceCutQuestion(orderId: String, shown: PaymentState, method: String, engine: KhaytEngine,
                          now: Date = Date(), sheetKey: String) async throws -> PriceCutQuestion? {
        do {
            if case .asked(let q) = try await recordThisPayment(orderId: orderId, thisPayment: 0, shown: shown,
                                                                method: method, engine: engine, now: now,
                                                                sheetKey: sheetKey, answer: nil, askOnly: true) {
                return q
            }
        } catch Refusal.paymentRefused {}
        return nil
    }

    /// The money card's Refund… / Keep for a cut made on this phone (UI review
    /// item 6, Figma 448:3): the question asked again on `fresh` (the book as
    /// read NOW, never the page's copy), then answered through the same guarded
    /// write as the sheet's answer (`recordThisPayment` this payment 0, held to
    /// `fresh`). Nil, nothing written, when there is no question any more (the
    /// cut was answered or undone elsewhere). A refusal (`changed`, a payment
    /// that would reach the customer) throws, with the rule's words.
    func answerPriceCut(orderId: String, fresh: PaymentState, shown: Double? = nil,
                        choice: KhaytEngine.PriceCutAnswer.Choice,
                        method: String, engine: KhaytEngine, now: Date = Date(),
                        sheetKey: String) async throws -> PaymentOutcome? {
        guard fresh.aboveBill > 0,
              case .asked(let q) = try await recordThisPayment(orderId: orderId, thisPayment: 0, shown: fresh,
                                                              method: method, engine: engine, now: now,
                                                              sheetKey: sheetKey, answer: nil, askOnly: true)
        else { return nil }
        return try await recordThisPayment(orderId: orderId, thisPayment: 0, shown: fresh, method: method,
                                           engine: engine, now: now, sheetKey: sheetKey,
                                           // Bound to the figure the card SHOWED (#3328 LOW 1, #3275):
                                           // a different excess now is refused `changed` by the rule.
                                           answer: KhaytEngine.PriceCutAnswer(choice: choice, excess: Self.shownExcess(shown ?? fresh.aboveBill, places: fresh.places, asked: q)))
    }

    /// The excess the answer is bound to: the figure on screen (`shown`),
    /// unless it is the rule's within half a minor unit (the same money,
    /// written as the rule writes it). A different figure is sent as shown,
    /// and the rule refuses it as `changed`.
    nonisolated static func shownExcess(_ shown: Double, places: Int, asked q: PriceCutQuestion) -> Double {
        abs(shown - q.excess) < 0.5 / pow(10.0, Double(max(0, places))) ? q.excess : shown
    }

    /// The figure in the sheet's key, as the desktop writes `${sheetKey}:${amount}`:
    /// no trailing ".0" on a whole figure.
    nonisolated static func keyFigure(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
    }

    /// RECORD a refund the shop has made of money this job keeps owed back
    /// (lib `recordRefund`: `order.overpaid.refunds`, or a voided job's own
    /// room). It never moves money. Refused, nothing written, with the rule's
    /// words: nothing owed back, or more than is.
    /// The shop's answer to the question a price cut from another device left
    /// (#120; a payment plan's, item 105): lib's `answerAboveBill`, through
    /// the engine, written as any edit. "keep" keeps it owed back (a plan's:
    /// its newest recorded rows collected short); "refund" records the refund
    /// `method`, today. Refused: nothing is written, said in the desktop's words.
    ///
    /// BOUND TO WHAT THE SHOP SAW (#3275 review MED 1): `shown` is the
    /// question's key and the amount its line and button said. If the book's
    /// question is another one now, or the rule would keep or refund a
    /// different amount (a second cut synced in since the page read it),
    /// nothing is written and `changed` is thrown, so the page reads again.
    ///
    /// `settles`: whether a refused answer settles the job again here (#3285
    /// follow-up), the cloud pull's gate (`KhaytAPIClient.settlesAboveBill`).
    func answerAboveBill(orderId: String, answer: String, method: String? = nil,
                         shown: (key: String, amount: Double), engine: KhaytEngine,
                         now: Date = Date(), settles: Bool = true) async throws {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"],
              let order = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let before) = order else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        // Answered already (another device, or a second tap): a Keep has
        // nothing left to do. A Refund recorded nothing, so it is not said as
        // saved (#3275 re-check LOW): the sheet says it changed.
        guard case .object(let ask)? = before["aboveBillAsk"] else {
            if answer == "refund" { throw Refusal.paymentRefused("changed", L10n.tr("above.changed")) }
            return
        }
        if ask["key"] != .string(shown.key) { throw Refusal.paymentRefused("changed", L10n.tr("above.changed")) }
        let done = try await engine.answerAboveBill(order: order, answer: answer, orders: rows, settings: settings,
                                                    clients: clients, today: Self.localDay(now), method: method)
        if !done.ok {
            let code = done.refused ?? "not_kept"
            if code == "no_question" {
                if answer == "refund" { throw Refusal.paymentRefused("changed", L10n.tr("above.changed")) }
                return
            }
            // A stale question (#3285): Keep is refused 'changed' and nothing
            // is written. Settled now for this one job, as the next pull would,
            // so the page shows the question as it is (a repeated one at what
            // is above the bill now), never "not kept" until a pull.
            if code == "changed" {
                if settles { await resettle(orderId: orderId, engine: engine, now: now) }
                throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
            }
            throw Refusal.paymentRefused(code, L10n.tr(Self.aboveRefusalKey(code, answer: answer)))
        }
        guard case .object(let after) = done.order else { throw Refusal.noSuchOrder }
        if answer == "refund", done.refunded == nil || (done.refunded ?? 0) <= 0 {
            // Nothing owed back to refund any more (#3285): lib cleared the
            // question and asked again at what is above the bill now. That is
            // written (the question only; no money moved), settled for this
            // job, and said as changed: nothing was refunded.
            if done.refunded != nil, Self.onlyTheQuestion(before, after) {
                Self.writeIfUnchanged(from: before, to: after, orderId: orderId, book: book, as: BookEdit(.aboveBill, orderId))
                if settles { await resettle(orderId: orderId, engine: engine, now: now) }
            }
            throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
        }
        // What the rule acted on is what was shown, to the thousandth.
        if let moved = done.refunded ?? done.kept, abs(moved - shown.amount) >= 0.0005 {
            throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
        }
        // Only over the copy the rule read: a payment or refund pulled in
        // while the rule ran is never written over (release review, Dec 18).
        try Self.writeOrRefuse(from: before, to: after, orderId: orderId, book: book, as: BookEdit(.aboveBill, orderId))
    }

    /// `writeChanges(onlyIfUnchanged: true)`, its answer said as the payment
    /// door says it: moved = `changed` (the sheet reads again), gone = no order.
    nonisolated static func writeOrRefuse(from before: [String: JSONValue], to after: [String: JSONValue],
                                          orderId: String, book: CompanionBook, as edit: BookEdit) throws {
        switch try writeChanges(from: before, to: after, orderId: orderId, book: book, as: edit, onlyIfUnchanged: true) {
        case .written: return
        case .moved: throw Refusal.paymentRefused("changed", L10n.tr("above.changed"))
        case .gone: throw Refusal.noSuchOrder
        }
    }

    /// The rule changed nothing but the job's question (`aboveBillAsk`).
    nonisolated static func onlyTheQuestion(_ before: [String: JSONValue], _ after: [String: JSONValue]) -> Bool {
        let keys = Set(before.keys).union(after.keys).subtracting(["aboveBillAsk", "rev", "updatedAt"])
        return keys.allSatisfy { before[$0] == after[$0] }
    }

    /// Written only over the record the rule read (rev and updatedAt aside):
    /// a pull or another write in between wins, and this is left for the
    /// next settle. False when nothing was written.
    @discardableResult
    nonisolated static func writeIfUnchanged(from before: [String: JSONValue], to after: [String: JSONValue],
                                             orderId: String, book: CompanionBook, as edit: BookEdit) -> Bool {
        let content = { (r: [String: JSONValue]) in r.filter { $0.key != "rev" && $0.key != "updatedAt" } }
        var wrote = false
        try? book.updateRecord(edit, collection: "printLog", id: orderId) { record in
            guard content(record) == content(before) else { return }
            for (key, value) in after where before[key] != value { record[key] = value }
            for key in before.keys where after[key] == nil { record[key] = nil }
            wrote = true
        }
        return wrote
    }

    /// lib `settleAboveBill` for ONE job, through the engine, written if it
    /// changed the job: what a merge or pull would settle, done now, so a
    /// refused answer shows the question as it is (#3285 follow-up). Best
    /// effort: the next pull settles it anyway.
    func resettle(orderId: String, engine: KhaytEngine, now: Date) async {
        guard let store = try? book.read(), case .array(let rows)? = store["printLog"],
              case .object(let before)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { return }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        guard let settled = try? await engine.settleAboveBill(orders: rows, ids: [orderId], settings: settings,
                                                              clients: clients, today: Self.localDay(now)),
              case .object(let after)? = settled.changed.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { return }
        Self.writeIfUnchanged(from: before, to: after, orderId: orderId, book: book, as: BookEdit(.settle, orderId))
    }

    /// The desktop's toast for a refused answer (renderer/job-page.js).
    static func aboveRefusalKey(_ code: String, answer: String) -> String {
        switch code {
        case "plan_recorded": return "above.plan_recorded"
        case "base_above_bill": return "above.plan_base"
        default: return answer == "refund" && code != "not_kept" ? "pay.refund_refused" : "above.not_kept"
        }
    }

    func recordRefund(orderId: String, amount: Double, method: String, engine: KhaytEngine,
                      now: Date = Date()) async throws {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"],
              let order = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let before) = order else { throw Refusal.noSuchOrder }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        let done = try await engine.recordRefundAfterVoid(order: order, amount: amount, at: Self.localDay(now),
                                                          method: method, orders: rows, settings: settings,
                                                          clients: clients)
        if let code = done.refused {
            let key = code == "nothing_owed_back" ? "pav.nothing_owed" : "pav.\(code)"
            let words = try? await engine.translations(language: L10n.engineLanguage)
            let owed = done.owed.map { Money.text($0, Self.jobCurrency(order: before, settings: settings, clients: clients)) } ?? ""
            throw Refusal.paymentRefused(code, (words?[key] ?? L10n.tr("pay.refund_refused"))
                .replacingOccurrences(of: "{amount}", with: owed))
        }
        guard case .object(let after) = done.order else { throw Refusal.noSuchOrder }
        try Self.writeOrRefuse(from: before, to: after, orderId: orderId, book: book, as: BookEdit(.refund, orderId))
    }

    /// The rule's refusal sentence with its figures filled in, as the Mac's
    /// `throwIfRefused` fills them: {cap} (`over_owed`), {amount} (a plan's
    /// floor), and {paid}, {bill}, {excess} (`paid_above_bill`, #3138). In the
    /// JOB's currency at its minor digits (`lib/order-payment.js
    /// minorDigitsOf`: the job's currency, its customer's, else the shop's),
    /// so a dinar job reads 0.345, never 0.35.
    nonisolated static func refusalSentence(_ sentence: String, _ done: PaymentRecorded,
                                            settings: [String: JSONValue], clients: [JSONValue] = []) -> String {
        var order: [String: JSONValue] = [:]
        if case .object(let o) = done.order { order = o }
        let currency = jobCurrency(order: order, settings: settings, clients: clients)
        let places = CurrencyDigits.minor(currency ?? "")
        var out = sentence
        for (name, value) in [("cap", done.cap), ("amount", done.floor), ("paid", done.paid),
                              ("bill", done.bill), ("excess", done.excess)] {
            guard let value else { continue }
            // Written exactly (never rounded up to the currency's places): a
            // yen cap of 211.6 named as 212 is a figure Save refuses again.
            let exact = PaymentState(billed: 0, cashDue: 0, paid: 0, places: places).shown(value, currency)
            out = out.replacingOccurrences(of: "{\(name)}", with: exact)
        }
        return out
    }

    /// The Mac's list and order (`Shop.paymentMethods`, from
    /// `renderer/order-flows.js`), so the two apps offer one set of choices.
    static let paymentMethods = ["cash", "mada", "transfer", "stcpay", "applepay", "visa", "other"]

    // MARK: - The customer's log

    /// Append a line to a customer's communications log (`commLog`), stamped
    /// so it travels. The entry is built by the shared rule — see
    /// `KhaytAPIClient.logWhatsApp`.
    func addCommEntry(clientId: String, entry: JSONValue) throws {
        try book.updateRecord(BookEdit(.customerNote, clientId), collection: "clients", id: clientId) { record in
            var log: [JSONValue] = []
            if case .array(let had)? = record["commLog"] { log = had }
            log.append(entry)
            record["commLog"] = .array(log)
        }
    }

    // MARK: - A connector's own fields

    /// The collection a connector field's `attach` lives in: a job's are on
    /// its `printLog` record, a customer's on its `clients` record.
    static let connectorCollections: [String: String] = ["order": "printLog", "customer": "clients"]

    /// Set one connector's own field values on a job (`attach` "order") or a
    /// customer ("customer"): `record.plugins[<connector id>][<key>]`, what
    /// the Mac's `lib/plugin-host.js` `phoneRecord` takes from a phone.
    ///
    /// `values` is by field key, each checked by lib's own `coerceField`
    /// (`ConnectorRules.coerce`, through the engine) before anything is
    /// written; a value it makes nothing of (empty, `.null`, a choice that is
    /// not offered, a number that is not one) REMOVES the key. A key the
    /// connector does not declare for `attach` is ignored, as the Mac ignores
    /// it. Every other key on the record, and every other connector's values,
    /// stay as they are. Returns whether anything changed.
    ///
    /// `plugins` is never dropped once the record has it: a record sent with
    /// no `plugins` key tells the Mac "this phone does not know about these",
    /// and it keeps its own values — so a value cleared here would come back.
    /// Clearing a connector's last value leaves `"plugins": {}` (the id gone),
    /// which the Mac reads as "clear it".
    @discardableResult
    func setConnectorValues(_ values: [String: JSONValue], connector: Connector, attach: String,
                            recordId: String, engine: KhaytEngine) async throws -> Bool {
        var checked: [String: JSONValue] = [:]
        for field in connector.fields where field.attach == attach {
            guard let raw = values[field.key] else { continue }
            checked[field.key] = await ConnectorRules.coerce(field, raw, in: connector, engine: engine) ?? .null
        }
        guard let collection = Self.connectorCollections[attach],
              Self.rows(try book.read(), collection).contains(where: { Self.rowId($0) == recordId }) else {
            throw Refusal.noSuchRecord
        }
        var changed = false
        try book.updateRecord(BookEdit(.connectorValues, recordId), collection: collection, id: recordId) { record in
            let next = Self.withConnectorValues(record, connectorId: connector.id, values: checked)
            changed = next != record
            record = next
        }
        return changed
    }

    /// The record with already-checked `values` merged into
    /// `plugins[<connectorId>]`, `.null` removing a key — the pure half of
    /// `setConnectorValues`, the phone's copy of lib's `withFieldValues`
    /// except that `plugins` is kept even when it empties.
    static func withConnectorValues(_ record: [String: JSONValue], connectorId: String,
                                    values: [String: JSONValue]) -> [String: JSONValue] {
        var all: [String: JSONValue] = [:]
        if case .object(let p)? = record["plugins"] { all = p }
        var mine: [String: JSONValue] = [:]
        if case .object(let m)? = all[connectorId] { mine = m }
        for (key, v) in values {
            if v == .null { mine.removeValue(forKey: key) } else { mine[key] = v }
        }
        if mine.isEmpty { all.removeValue(forKey: connectorId) } else { all[connectorId] = .object(mine) }
        var out = record
        // Nothing to keep and nothing there before: leave the record as it was.
        if all.isEmpty && record["plugins"] == nil { return out }
        out["plugins"] = .object(all)
        return out
    }

    // MARK: - Booking a roll in

    /// Put a roll on the shelf.
    func addSpool(_ record: [String: JSONValue]) throws {
        try book.appendRecord(BookEdit(.addSpools), collection: "inventory", record: record)
    }

    /// Several identical rolls, in one write.
    func addSpools(_ records: [[String: JSONValue]]) throws {
        try book.appendRecords(BookEdit(.addSpools), collection: "inventory", records: records)
    }

    /// The id the desk's own endpoint would have given it — `uniqueLanId`'s
    /// shape, so a roll reads the same wherever it was booked in.
    static func newSpoolId(now: Date = Date()) -> String {
        let ms = Int(now.timeIntervalSince1970 * 1000)
        return "spool-\(ms)-\(String(format: "%04x", UInt16.random(in: .min ... .max)))"
    }

    /// `count` ids, all different. Minted in the same millisecond, so the
    /// random tail is all that separates them — and 1 in 65,536 is too often
    /// to leave to chance when a shop books in fifty boxes.
    static func newSpoolIds(_ count: Int, now: Date = Date()) -> [String] {
        var ids: [String] = []
        var seen = Set<String>()
        while ids.count < count {
            let id = newSpoolId(now: now)
            if seen.insert(id).inserted { ids.append(id) }
        }
        return ids
    }

    /// A roll, built the way `POST /api/inventory` builds one.
    ///
    /// ── THE SAME TWO RULES, IN THE SAME ORDER ────────────────────────────
    ///
    /// `KhaytSpoolEdit.newSpool` makes the record from what it arrived as,
    /// then `applyEdit` sets what is left and the numbers off the label. Both
    /// run in KhaytCore here, as they do in the endpoint, so a roll booked in
    /// on a phone in a car park is the record the desk would have written —
    /// what follows `applyEdit` is the endpoint's own field work, copied line
    /// for line. `SpoolBookingTests` pins the record that comes out; if the
    /// endpoint's field work changes, this has to change with it.
    ///
    /// ── TWO THINGS THAT ARE THE SHOP'S, NOT THE PHONE'S ─────────────────
    ///
    /// The DAY is the local calendar day. The endpoint's comment is about
    /// exactly this phone: it once dated rolls with `ISO8601DateFormatter`,
    /// which is UTC, and "a roll booked in at 02:00 in Riyadh was shelved
    /// under yesterday". The phone is in the shop's time zone for the same
    /// reason the shop is.
    ///
    /// The BRANCH is the one the book's settings say the desk is showing,
    /// which is what the endpoint uses when a caller names none.
    ///
    /// ── AND ONE THING DELIBERATELY NOT DONE ──────────────────────────────
    ///
    /// The colour library is not taught. That lives in `settings`, and the fold
    /// on the Mac carries records and tombstones, never settings — a variant
    /// learned here would vanish on the way. The endpoint hands `applyEdit` a
    /// scratch settings object too, and nothing on this phone names a variant.
    static func spoolRecord(from draft: SpoolDraft, engine: KhaytEngine,
                            settings: [String: JSONValue], id: String,
                            now: Date = Date()) async throws -> [String: JSONValue] {
        let material = draft.material.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !material.isEmpty else { throw Refusal.noMaterial }
        let grams = Double(min(50_000, max(1, draft.weightGrams)))
        let today = localDay(now)

        var input: [String: JSONValue] = [
            "material": .string(InputLimits.clamp(material, max: InputLimits.maxMaterial)),
            "weight": .number(grams),
            "color": .string(InputLimits.clamp(draft.colorHex.isEmpty ? "#888888" : draft.colorHex, max: 32)),
            "materialType": .string("fdm"),
        ]
        if let cost = draft.costValue { input["cost"] = .number(cost) }
        let lot = InputLimits.clamp(draft.lot.trimmingCharacters(in: .whitespacesAndNewlines))
        if !lot.isEmpty { input["lot"] = .string(lot) }
        if case .string(let branch)? = settings["activeLocationId"], !branch.isEmpty {
            input["locationId"] = .string(branch)
        }

        let made = try await engine.newSpool(input, id: id, today: today)
        guard case .object? = made.spool, let spool = made.spool else { throw Refusal.noMaterial }

        var edit: [String: JSONValue] = ["weight": .number(grams)]
        if let p = PhoneCalculator.wholeNumber(draft.printTemp), p > 0 { edit["printTemp"] = .number(Double(p)) }
        if let b = PhoneCalculator.wholeNumber(draft.bedTemp), b > 0 { edit["bedTemp"] = .number(Double(b)) }
        let edited = try await engine.editSpool(spool, input: edit, settings: [:], today: today)
        guard case .object(var record) = edited.spool else { throw Refusal.noMaterial }

        // The record's own fields, which the shelf's rule has never owned.
        let brand = InputLimits.clamp(draft.brand.trimmingCharacters(in: .whitespacesAndNewlines))
        if !brand.isEmpty { record["brand"] = .string(brand) }
        let sku = InputLimits.clamp(draft.sku.trimmingCharacters(in: .whitespacesAndNewlines))
        if !sku.isEmpty { record["sku"] = .string(sku) }
        if let code = ProductBarcode.normalize(draft.barcode) { record["barcode"] = .string(code) }

        // All three names for what is left, as the endpoint writes them.
        let left = record["weight"] ?? .number(grams)
        record["remaining"] = left
        record["weightRemaining"] = left
        if case .number(let w) = left, case .number(let arrived)? = record["spoolWeight"], w > arrived {
            record["spoolWeight"] = .number(w)
        }
        record["weightTotal"] = record["spoolWeight"]
        record["addedAt"] = .string(StoreWriter.iso(now))
        return record
    }

    /// `localDay()` in `lib/lan-server.js`: the calendar day where the shop is.
    /// Built from the calendar's fields, as the Mac's `Shop.localDay` and
    /// `BookCalendar`: they truncate, where a DateFormatter rounds to the
    /// millisecond first and writes 23:59:59.9996 as the next day (#3256).
    nonisolated static func localDay(_ date: Date, in zone: TimeZone = .current) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        let c = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    // MARK: - Raising an order

    /// Raise an order or a quote, as `POST /api/orders` would.
    ///
    /// ── NOTHING HERE NEEDS THE MAC ───────────────────────────────────────
    ///
    /// The endpoint takes no number from a shop counter. Its id is the shop's
    /// prefix, the year, the time and four random hex digits — nothing two
    /// devices could hand out twice — and every other field is copied or
    /// defaulted. So the record built here is the one the endpoint writes, and
    /// the Mac folds it in like any other new row. The native Mac serves no
    /// `POST /api/orders` at all, so for a shop on it this is the only way an
    /// order raised on the phone reaches the queue.
    ///
    /// Written at the FRONT of `printLog`, as the endpoint does. The fold on
    /// the Mac appends a record it has not seen, so there it lands at the end;
    /// screens order by date and `queuePos`, not by position in the array.
    ///
    /// `owner`: the computer that numbers it (InvoiceOwner), named on the job
    /// unless it is a quote. Nil marks nothing: its id stays its number.
    func addOrder(_ draft: NewOrderDraft, machines: [MachineInfo], owner: String? = nil,
                  now: Date = Date()) throws -> [String: JSONValue] {
        var made: [String: JSONValue] = [:]
        var settings: [String: JSONValue] = [:]
        var clients: [JSONValue] = []
        let store = try book.read()
        if case .object(let s)? = store["settings"] { settings = s }
        if case .array(let c)? = store["clients"] { clients = c }
        try book.insertRecord(BookEdit(.newJob), collection: "printLog", atFront: true) { rows in
            made = InvoiceOwner.mark(try Self.orderRecord(from: draft, settings: settings, machines: machines,
                                                          existing: rows, clients: clients, now: now),
                                     owner: owner)
            return made
        }
        return made
    }

    /// The saved customer an order is for: the one picked, if the book still
    /// has it; else the one whose name was typed exactly, when only one has
    /// it. Returns its id and its own currency, if it keeps one.
    static func savedClient(for draft: NewOrderDraft, named name: String,
                            in clients: [JSONValue]) -> (String?, String?) {
        func text(_ v: JSONValue?) -> String? {
            if case .string(let s)? = v {
                let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
                return t.isEmpty ? nil : t
            }
            return nil
        }
        let rows = clients.compactMap { row -> [String: JSONValue]? in
            if case .object(let o) = row, text(o["id"]) != nil { return o }
            return nil
        }
        if let wanted = draft.clientId, let c = rows.first(where: { text($0["id"]) == wanted }) {
            return (wanted, text(c["currency"]))
        }
        guard !name.isEmpty else { return (nil, nil) }
        let key = name.lowercased()
        let named = rows.filter { c in
            ["name", "nameEn", "nameAr"].contains { text(c[$0])?.lowercased() == key }
        }
        guard named.count == 1 else { return (nil, nil) }
        return (text(named[0]["id"]), text(named[0]["currency"]))
    }

    static func orderRecord(from draft: NewOrderDraft, settings: [String: JSONValue],
                            machines: [MachineInfo], existing: [JSONValue], clients: [JSONValue] = [],
                            now: Date = Date(), zone: TimeZone = .current) throws -> [String: JSONValue] {
        let project = String(draft.project.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        guard !project.isEmpty else { throw Refusal.noProject }

        let asQuote = draft.isQuote
        let status = asQuote ? "quote" : "pending"
        func setting(_ key: String) -> String? {
            if case .string(let v)? = settings[key], !v.isEmpty { return v }
            return nil
        }
        // The desk's own prefix — `invPrefix`, not an `orderPrefix` that never
        // existed; the endpoint's comment is about exactly that mistake.
        let prefix = asQuote ? (setting("quotePrefix") ?? "QUO") : (setting("invPrefix") ?? "INV")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let year = calendar.component(.year, from: now)
        let ms = Int(now.timeIntervalSince1970 * 1000)
        let id = "\(prefix)-\(year)-\(ms)-\(String(format: "%04x", UInt16.random(in: .min ... .max)))"

        // A machine the shop does not have is refused, as the endpoint's 404.
        var machineId: JSONValue = .null
        var machineName: JSONValue = .null
        if let wanted = draft.machineId, !wanted.isEmpty {
            guard let machine = machines.first(where: { $0.id == wanted }) else { throw Refusal.noSuchMachine }
            machineId = .string(wanted)
            machineName = machine.name.map(JSONValue.string) ?? .null
        }

        let client = String(draft.client.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        let (linked, linkedCurrency) = Self.savedClient(for: draft, named: client, in: clients)
        let shopCurrency = setting("currency") ?? "SAR"
        let material = String(draft.material.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        let typedPrice = PriceToSet.typed(draft.price)
        let price = ((typedPrice ?? 0) * 100).rounded() / 100
        let pending = existing.filter {
            if case .object(let o) = $0, o["status"] == .string("pending") { return true }
            return false
        }.count
        let day = localDay(now, in: zone)
        let stamp = StoreWriter.iso(now)

        var order: [String: JSONValue] = [
            "id": .string(id),
            "date": .string(day),
            "timestamp": .string(stamp),
            "project": .string(project),
            "client": client.isEmpty ? .null : .string(client),
            "clientId": linked.map(JSONValue.string) ?? .null,
            "material": material.isEmpty ? .null : .string(material),
            "price": .number(price),
            "status": .string(status),
            "statusHistory": .array([.object(["status": .string(status), "at": .string(stamp)])]),
            "queuePos": .number(Double(pending + 1)),
            "machineId": machineId,
            "machine": machineName,
            "notes": .string(""),
            "dueDate": draft.dueDate.isEmpty ? .null : .string(draft.dueDate),
            "paymentStatus": .string("unpaid"),
            "parts": .array([]),
        ]
        // Left empty is not 0: the price is still to be set (`PriceToSet`).
        if typedPrice == nil { order["priceToSet"] = .bool(true) }
        // The price was typed in the shop's currency (the sheet says so). For
        // a customer kept in another one, the shared rule (`lib/order-new.js`
        // `jobCurrency`, Turki's "convert at save"): with a rate in Settings
        // the price is converted and the job stamped with their currency; with
        // none it is stamped with the shop's — an honest SAR price beats a SAR
        // number wearing EUR.
        if let code = linkedCurrency, code != shopCurrency {
            var rate = 0.0
            if case .object(let rates)? = settings["exchangeRates"] {
                switch rates[code] {
                case .number(let r)?: rate = r.isFinite ? r : 0
                case .string(let r)?: rate = Double(r.trimmingCharacters(in: .whitespaces)) ?? 0
                default: break
                }
            }
            if rate > 0 {
                order["price"] = .number((price / rate * 100).rounded() / 100)
                order["currency"] = .string(code)
                // The rate the price was converted at, as `lib/order-new.js`
                // keeps it: a document that states the amount in the shop's
                // currency (the ZATCA QR's riyals) uses the rate the customer
                // was quoted at, not whatever Settings holds on reprint day.
                order["fxRate"] = .number(rate)
            } else {
                order["currency"] = .string(shopCurrency)
            }
        }
        if asQuote {
            var days = 7.0
            if case .number(let n)? = settings["quoteValidityDays"], n > 0 { days = n }
            order["quoteSentAt"] = .string(day)
            order["quoteExpiresAt"] = .string(localDay(now.addingTimeInterval(days * 86_400), in: zone))
            order["quoteVersion"] = .number(1)
            // "The app that made this quote stamps `quoteSharedAt` when it is
            // sent" — this phone does (`markQuoteShared`). Without it the
            // shared rule cannot tell a draft from a quote an older app sent,
            // so it asks before every re-price (`lib/order-edit.js`
            // quoteIsDraft, `newOrder` writes the same, #2524).
            order["quoteShareStamped"] = .bool(true)
        }
        return order
    }
}

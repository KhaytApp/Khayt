import Foundation
import KhaytCore

// ── FAIL QC, ON THE PHONE THAT HOLDS THE BOOK ──────────────────────────────
//
// The sheet of Figma 531:3 (QF·1–QF·6, Turki, Dec 16). A job in QC is only
// ever failed, never cancelled. The rule and the write are KhaytCore's, the
// Mac's own (`QcFailureBook.record`): the gate on the book's copy of the job,
// the costing, the shared rule (the job's fields, the defect, the waste row,
// the shelf), then the scrap, the reprint, or — QC reprints off — the move
// back to Pending through this phone's own move (`BookWriter.move`). All of
// it on a COPY of the book, swapped in only whole: any throw discards the
// copy, and a book that changed meanwhile is read and done again.
//
// No money logic here: what the sheet shows as the true cost is the same
// `record` run on a throwaway copy, so the preview is the row it will write.

/// What the QC-fail sheet reads off the book, and asks of the shop's settings.
enum QcFailPhone {
    /// The inspector this phone named was taken off the team after it read
    /// the roster (`400 unknown_inspector`). The sheet takes the roster
    /// again from the pulled book and asks for someone else.
    struct InspectorGone: LocalizedError, Equatable {
        var errorDescription: String? { L10n.tr("qcfail.inspector_gone") }
    }

    /// The failure as typed on the sheet.
    struct Form: Hashable {
        var failureType = "other"
        /// Unset until chosen: nothing is written without one (Fable on
        /// #3433, M1; the Mac's sheet takes the same rule).
        var severity = ""
        var reason = ""
        var grams: Double = 0
        /// An operator's id, or empty for nobody.
        var inspector = ""

        var failure: QcFailureBook.Failure {
            .init(failureType: failureType, severity: severity,
                  reason: reason.trimmingCharacters(in: .whitespacesAndNewlines),
                  weight: max(0, grams), inspector: inspector.isEmpty ? nil : inspector)
        }
    }

    struct Inspector: Identifiable, Hashable {
        let id: String
        let name: String
        let role: String
        var label: String { role.isEmpty ? name : name + " · " + role }
    }

    /// What a written failure did: the reprint made, and what the move to
    /// Pending said (QC reprints off), for the job page to show.
    struct Done: Equatable {
        var reprintId: String?
        var notes: [String]
        /// The failure is saved and the reprint asked for was not made: these
        /// parts have no cost to price it from. The sheet asks first
        /// (`reprintUncosted`), so only when it could not foresee it.
        var uncosted: [String] = []

        /// What to say about it, or nil. It stays until read, unlike `notes`.
        var unmade: String? {
            uncosted.isEmpty ? nil : L10n.format("qcfail.saved_no_reprint", QcFailPhone.list(uncosted))
        }
    }

    /// Part names in a sentence, in the app's language.
    static func list(_ names: [String]) -> String {
        names.map(PrintedOutside.isolated).formatted(.list(type: .and).locale(L10n.locale))
    }

    /// The true cost of the failure, as the waste row will carry it.
    struct Cost: Equatable {
        var full: Double
        var material: Double
        var machine: Double
        var power: Double
    }

    /// What the sheet opens on.
    struct State: Equatable, Identifiable {
        let id = UUID()
        /// QC switched on: Scrap or Reprint (QF·1). Off: back to Pending (QF·2).
        var reprintFlow: Bool
        var inspectors: [Inspector]
        var requireInspector: Bool
        var currency: String?
        /// The job's price, for the subject line ("Acme · S-1042 · 164.04 SAR").
        var price: Double?
        /// What `price` is in: the job's own currency. The true cost is the shop's.
        var priceCurrency: String?
        var pricePlaces = 2
        /// Sent to the computer that holds the book (`POST /api/orders/:id/qc-fail`,
        /// QF·7): with QC on, Scrap only, since a reprint is a new priced job
        /// that the computer makes.
        var byRoute = false

        /// Reprint is offered only where the book is written here.
        var offersReprint: Bool { reprintFlow && !byRoute }

        /// The inspector row is shown when QC is on and the shop has staff, as
        /// on the Mac (`QcInspector.asks`).
        var asksInspector: Bool { reprintFlow && !inspectors.isEmpty }

        /// Nothing is written without an inspector the shop requires (QF·3).
        func inspectorMissing(_ chosen: String) -> Bool {
            asksInspector && requireInspector && chosen.isEmpty
        }
    }

    static func state(_ store: [String: JSONValue], orderId: String) -> State {
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        var qc: [String: JSONValue] = [:]
        if case .object(let q)? = settings["qc"] { qc = q }
        var people: [Inspector] = []
        if case .array(let rows)? = store["operators"] {
            for case .object(let o) in rows {
                // Absent means active, as the Mac and the desktop read it.
                if o["active"] == .bool(false) { continue }
                guard case .string(let id)? = o["id"], !id.isEmpty else { continue }
                let name: String = { if case .string(let n)? = o["name"] { return n }; return id }()
                let role: String = { if case .string(let r)? = o["role"] { return r }; return "" }()
                people.append(Inspector(id: id, name: name, role: role))
            }
        }
        let currency: String? = { if case .string(let c)? = settings["currency"], !c.isEmpty { return c }; return nil }()
        var price: Double?
        var priceCurrency = currency, pricePlaces = 2
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        if case .array(let jobs)? = store["printLog"] {
            for case .object(let o) in jobs where o["id"] == .string(orderId) {
                if case .number(let p)? = o["price"], p.isFinite, !PriceToSet.isNeeded(o) { price = p }
                priceCurrency = BookWriter.jobCurrency(order: o, settings: settings, clients: clients)
                pricePlaces = BookWriter.moneyPlaces(order: o, settings: settings, clients: clients)
            }
        }
        return State(reprintFlow: qc["enabled"] == .bool(true), inspectors: people,
                     requireInspector: qc["requireInspector"] == .bool(true), currency: currency, price: price,
                     priceCurrency: priceCurrency, pricePlaces: pricePlaces)
    }

    /// Why this failure may not be written on `store`, as a string key; nil
    /// when it may. Read off the book being WRITTEN, never the sheet's copy
    /// from when it opened (Fable on #3433, M2): the job's own gate, a
    /// severity chosen, the shop's QC setting still the one the sheet offered
    /// (`next` is nil exactly when reprints are off), and an inspector the
    /// shop requires.
    static func writeRefusal(_ store: [String: JSONValue], orderId: String, form: Form,
                             next: QcFailureBook.Next?) -> String? {
        if case .array(let jobs)? = store["printLog"] {
            for case .object(let o) in jobs where o["id"] == .string(orderId) {
                if let refused = QcFailureBook.check(o) { return refusalKey(refused) }
            }
        }
        guard ["major", "minor"].contains(form.severity) else { return "qcfail.severity_required" }
        let now = state(store, orderId: orderId)
        if now.reprintFlow != (next != nil) { return "qcfail.settings_changed" }
        if now.inspectorMissing(form.inspector) { return "qcfail.inspector_required" }
        return nil
    }

    /// The job's own gate, for the page: why Fail QC is not offered on it.
    static func gateRefusal(_ store: [String: JSONValue], orderId: String) -> String? {
        guard case .array(let jobs)? = store["printLog"] else { return "alert.print.no_order" }
        for case .object(let o) in jobs where o["id"] == .string(orderId) {
            return QcFailureBook.check(o).map(refusalKey)
        }
        return "alert.print.no_order"
    }

    /// The gate's refusal in the shop's words.
    static func refusalKey(_ refused: QcFailureBook.Refusal) -> String {
        switch refused {
        case .gone: return "alert.print.no_order"
        case .scrapped: return "qcfail.scrapped"
        case .alreadyFailed: return "qcfail.already_failed"
        case .notInQc: return "qcfail.not_in_qc"
        }
    }

    /// The waste row's cost fields, read back.
    static func cost(of waste: JSONValue?) -> Cost? {
        guard case .object(let w)? = waste else { return nil }
        func n(_ k: String) -> Double { if case .number(let v)? = w[k], v.isFinite { return v }; return 0 }
        guard w["costFull"] != nil else { return nil }
        return Cost(full: n("costFull"), material: n("costMaterial"), machine: n("costMachine"), power: n("costPower"))
    }
}

extension KhaytAPIClient {
    #if DEBUG
    /// `-KhaytQcFailShot on|off|required|route|uncosted` with the sample shop: QC switched on
    /// or off (or an inspector required, or QF·7's Scrap only by the route), Sara on the staff, and the QC job's
    /// page opens the sheet filled as the frames are (531:3), for the
    /// screenshots. Debug builds only.
    nonisolated(unsafe) static var debugQcFailShot: String?
    /// The mode, kept for the sheet after the page has taken the shot.
    nonisolated(unsafe) static var debugQcFailShotMode: String?

    private static var debugArabic: Bool { Locale.preferredLanguages.first?.hasPrefix("ar") == true }

    /// The frames' sample: Layer shift, 38 g, Sara — nobody when required (QF·3).
    static func debugQcFailForm(_ mode: String) -> QcFailPhone.Form {
        var f = QcFailPhone.Form()
        f.failureType = "layer_shift"; f.severity = "major"; f.grams = 38
        f.reason = debugArabic ? "انزاحت عند الطبقة 112، الغطاء غير صالح" : "Shifted at layer 112, lid unusable"
        f.inspector = mode == "required" ? "" : "OP-SARA"
        return f
    }

    func seedQcFailShot(_ mode: String) {
        guard let book = writableBook else { return }
        Self.debugQcFailShotMode = mode
        try? book.edit(BookEdit(.sampleShop)) { root in
            root["operators"] = .array([.object(["id": .string("OP-SARA"), "name": .string(Self.debugArabic ? "سارة" : "Sara")])])
        }
    }
    #endif

    /// May this phone fail a job's QC? With the book it may write, itself;
    /// otherwise by the route, when the computer said, signed, that it takes
    /// it from this phone (`can` lists `qc-fail`, QF·7). Else a greyed row
    /// that sends the person to the computer (QF·6).
    var mayFailQc: Bool { (writableBook?.exists ?? false) || failsQcByRoute }

    /// The failure goes to the computer by `POST /api/orders/:id/qc-fail`:
    /// no book written here, and the computer lists `qc-fail` for this phone.
    /// It needs the copy of the book this phone pulled, for the shop's QC
    /// setting the sheet offers (the route checks it again, `outcome`).
    var failsQcByRoute: Bool {
        guard !(writableBook?.exists ?? false), !settings.isSampleShop, settings.device != nil,
              macCan.contains(RouteGrant.qcFail) else { return false }
        return book?.exists ?? false
    }

    /// The book the sheet reads: the one written here, or the pulled copy.
    private var qcFailBook: CompanionBook? {
        if let book = writableBook, book.exists { return book }
        return failsQcByRoute ? book : nil
    }

    /// What the sheet opens on; nil without a book to read, or for a job the
    /// gate refuses (scrapped, no longer in QC: Fable on #3433, L2).
    func qcFailState(orderId: String) -> QcFailPhone.State? {
        guard mayFailQc, let book = qcFailBook, let store = try? book.read(),
              QcFailPhone.gateRefusal(store, orderId: orderId) == nil else { return nil }
        var state = QcFailPhone.state(store, orderId: orderId)
        state.byRoute = !(writableBook?.exists ?? false)
        #if DEBUG
        // The screenshots' QC setting, without writing the sample shop's
        // settings (the phone never writes settings).
        if let mode = Self.debugQcFailShotMode {
            state.reprintFlow = mode != "off"
            state.requireInspector = mode == "required"
            // `route`: QF·7, as a phone without the book shows it.
            if mode == "route" { state.byRoute = true }
        }
        #endif
        return state
    }

    /// Why the sheet does not open for this job, in the shop's words.
    func qcFailRefusal(orderId: String) -> String {
        guard mayFailQc, let book = qcFailBook, let store = try? book.read() else { return L10n.tr("qcfail.on_mac.why") }
        return QcFailPhone.gateRefusal(store, orderId: orderId).map(L10n.tr) ?? L10n.tr("qcfail.on_mac.why")
    }

    /// The true cost the failure would book, from the same `record` run on a
    /// copy of the book that is then thrown away. Nil when the gate refuses or
    /// nothing could be worked out.
    func previewQcFailure(orderId: String, form: QcFailPhone.Form, now: Date = Date()) async -> QcFailPhone.Cost? {
        guard mayFailQc, let book = qcFailBook, let reader, let store = try? book.read(),
              let engine = try? await reader.sharedEngine() else { return nil }
        var copy = store
        let wasteId = "preview"
        guard (try? await QcFailureBook.record(
            // A preview on a copy thrown away: the cost only, so no move.
            &copy, jobId: orderId, failure: form.failure, then: .toPending({ _ in }), engine: engine, now: now,
            today: BookWriter.localDay(now), wasteId: wasteId, defaultReason: L10n.tr("qcfail.title"),
            tokens: (tracking: [], quoteApproval: []), partIdBase: "preview")) != nil,
              case .array(let log)? = copy["wasteLog"] else { return nil }
        let row = log.first { if case .object(let o) = $0 { return o["id"] == .string(wasteId) }; return false }
        return QcFailPhone.cost(of: row)
    }

    /// The parts a reprint the customer pays for has no cost for, by name, asked
    /// of the shared rule before anything is written. None: it can be priced.
    func reprintUncosted(orderId: String) async -> [String] {
        #if DEBUG
        if Self.debugQcFailShotMode == "uncosted" { return [Self.debugArabic ? "الخطّاف" : "Hook"] }
        #endif
        guard let book = writableBook, let reader, let store = try? book.read(),
              case .array(let jobs)? = store["printLog"],
              let job = jobs.first(where: { if case .object(let o) = $0 { return o["id"] == .string(orderId) }; return false }),
              let engine = try? await reader.sharedEngine() else { return [] }
        func rows(_ key: String) -> [JSONValue] { if case .array(let r)? = store[key] { return r }; return [] }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        return (try? await engine.reprintUncosted(job, settings: settings, inventory: rows("inventory"),
                                                  consumables: rows("consumables"))) ?? []
    }

    /// Record the failure. `next`: `.scrap` or `.reprint(cost:)` with QC on;
    /// nil with QC off, when the job goes back to Pending in the same write.
    /// Returns the reprint's id when one was made, and what the move said.
    ///
    /// A reprint made here takes no invoice number and moves no counter: this
    /// phone's settings travel no outbox (`offlineIdTag`, as every job the
    /// phone makes). It names the computer that numbers it (InvoiceOwner).
    @discardableResult
    func recordQcFailure(orderId: String, form: QcFailPhone.Form, next: QcFailureBook.Next?,
                         now: Date = Date()) async throws -> QcFailPhone.Done {
        if failsQcByRoute { return try await failQcByRoute(orderId: orderId, form: form, next: next) }
        guard mayFailQc, let book = writableBook, let reader else {
            throw KhaytAPIError.server(L10n.tr("qcfail.on_mac.why"))
        }
        let engine = try await reader.sharedEngine()
        for _ in 0..<Self.stampTries {
            let store = try book.read()
            if let refused = QcFailPhone.writeRefusal(store, orderId: orderId, form: form, next: next) {
                throw KhaytAPIError.server(L10n.tr(refused))
            }
            var copy = store
            var notices: [Notice] = []
            let made: QcFailureBook.Recorded
            do {
                made = try await QcFailureBook.record(
                    &copy, jobId: orderId, failure: form.failure,
                    then: next.map { .next($0) } ?? .toPending({ root in
                        notices = try await BookWriter.move(&root, orderId: orderId, to: "pending", engine: engine, now: now)
                    }),
                    engine: engine, now: now,
                    today: BookWriter.localDay(now), wasteId: BookWriter.lanId("WASTE", now: now),
                    defaultReason: L10n.tr("qcfail.title"),
                    tokens: (tracking: BookWriter.randomBytes(16), quoteApproval: BookWriter.randomBytes(16)),
                    partIdBase: BookWriter.lanId("PRT", now: now), offlineIdTag: BookWriter.randomBytes(4))
            } catch let refused as QcFailureBook.Refusal {
                throw KhaytAPIError.server(L10n.tr(QcFailPhone.refusalKey(refused)))
            }
            // The reprint is a new job this phone made: the computer that owns
            // the counter numbers it on arrival (InvoiceOwner).
            if let reprint = made.reprintId { InvoiceOwner.mark(&copy, id: reprint, owner: invoiceNumberOwner) }
            // Only the whole copy, and only over the book it was read from.
            if try book.swap(from: store, to: copy, as: BookEdit(.qcFailure, orderId)) {
                await refreshPendingCount()
                await deliverPending()
                return QcFailPhone.Done(reprintId: made.reprintId, notes: notices.map(BookWriter.sentence(for:)),
                                        uncosted: made.reprintUncosted)
            }
        }
        throw StoreWriter.Refusal.unreadable("the book kept changing while this change was being made; try again")
    }

    // MARK: - By the route (QF·7)

    /// The request body: the sheet's fields, and the ending it showed as
    /// `outcome` (checked by the computer, never obeyed). Nil for a Reprint,
    /// which the computer does not make from a phone.
    nonisolated static func qcFailRouteBody(_ form: QcFailPhone.Form,
                                            next: QcFailureBook.Next?) -> [String: JSONValue]? {
        let outcome: String
        switch next {
        case nil: outcome = "requeue"
        case .scrap?: outcome = "scrap"
        default: return nil
        }
        let f = form.failure
        var body: [String: JSONValue] = [
            "failureType": .string(f.failureType), "severity": .string(f.severity),
            "reason": .string(f.reason), "weight": .number(f.weight), "outcome": .string(outcome),
        ]
        if let inspector = f.inspector, !inspector.isEmpty { body["inspector"] = .string(inspector) }
        return body
    }

    /// The route's refusals in the sheet's words; nil for the rest
    /// (`managerRefusal`, then the computer's own sentence).
    nonisolated static func qcFailRouteRefusal(status: Int, body: Data) -> KhaytAPIError? {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let code)? = o["code"] else { return nil }
        switch (status, code) {
        case (409, "not_in_qc"): return .server(L10n.tr("qcfail.not_in_qc"))
        case (409, "scrapped"): return .server(L10n.tr("qcfail.scrapped"))
        case (409, "already_failed"): return .server(L10n.tr("qcfail.already_failed"))
        case (409, "outcome_changed"): return .server(L10n.tr("qcfail.settings_changed"))
        case (409, "inspector_required"): return .server(L10n.tr("qcfail.inspector_required"))
        case (400, "bad_severity"), (400, "severity_required"): return .server(L10n.tr("qcfail.severity_required"))
        case (400, "unknown_inspector"): return .server(L10n.tr("qcfail.inspector_gone"))
        case (400, "bad_weight"):
            var cap = 0.0
            if case .object(let p)? = o["params"], case .number(let m)? = p["max"], m.isFinite { cap = m }
            return .server(L10n.format("qcfail.too_heavy", String(format: "%g", cap)))
        default:
            // QC off: the move back to Pending refused by the status rule.
            if let refused = BookWriter.MoveRefused.fromWire(status: status, body: body) {
                return .server(refused.errorDescription ?? L10n.tr("error.record_not_added"))
            }
            return nil
        }
    }

    /// Whether the pulled book shows the failure recorded on `orderId`.
    func qcFailLanded(_ orderId: String) -> Bool {
        guard let book, book.exists, case .array(let rows)? = try? book.read()["printLog"] else { return false }
        for case .object(let o) in rows where o["id"] == .string(orderId) {
            return o["qcStatus"] == .string("fail")
        }
        return false
    }

    /// `POST /api/orders/:id/qc-fail`: one keyed write on the computer, the
    /// key kept until a definitive answer, only a signed answer believed; the
    /// book is pulled after. Nothing is written on this phone.
    private func failQcByRoute(orderId: String, form: QcFailPhone.Form,
                               next: QcFailureBook.Next?) async throws -> QcFailPhone.Done {
        guard let body = Self.qcFailRouteBody(form, next: next) else {
            throw KhaytAPIError.server(L10n.tr("qcfail.reprint_on_computer"))
        }
        guard ["major", "minor"].contains(form.severity) else {
            throw KhaytAPIError.server(L10n.tr("qcfail.severity_required"))
        }
        do {
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/qc-fail", body: body,
                                   form: "qcfail:\(orderId)", notFound: L10n.tr("route.order_gone"),
                                   signedReply: true, landed: { [weak self] in self?.qcFailLanded(orderId) == true },
                                   refusal: Self.qcFailRouteRefusal)
        } catch KhaytAPIError.server(let said) where said == L10n.tr("qcfail.inspector_gone") {
            // The roster moved under the sheet: take it again before asking
            // for someone else. A pull that fails leaves the sheet's own list.
            if let book, book.exists {
                do { try await pullBook(into: book) } catch { savedNotShown = true }
            }
            throw QcFailPhone.InspectorGone()
        }
        return QcFailPhone.Done(reprintId: nil, notes: [])
    }
}

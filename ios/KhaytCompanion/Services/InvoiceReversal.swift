import Foundation
import KhaytCore

// ── VOID AN INVOICE, ISSUE A CREDIT NOTE (iPhone parity phase 1) ─────────
//
// The phone-sized form of the Mac's Void Invoice and Credit Note
// (`ReversalSheets.swift`, `Shop+OrderTools.swift`), on the same shared rules
// (`lib/invoice-reversal.js`, through `KhaytEngine`) and writing the same
// records on the job: `voidedAt`/`voidedReason`/`paymentStatus: voided` and a
// `statusHistory` entry for a void (plus, when asked, a waste row at the top
// of `wasteLog`), and a note pushed onto `creditNotes` (with `creditedAt` once
// the whole price is credited) for a credit note. There is no refund record
// anywhere: a credit note is the reversal.
//
// Written into the phone's book and sent on like any other edit
// (`POST /api/store/deltas`); `printLog` and `wasteLog` are both collections
// the Mac takes from a phone (`LanServer.phoneWritable`). The book is written
// back only by its owner (`book:write`), so the page offers these to a phone
// that may write the book, and says why to one that holds no book.

/// What the order page shows about a job's invoice being taken back.
struct InvoiceReversalState: Equatable {
    struct Credit: Equatable, Identifiable {
        let id: String
        let amount: Double
        let reason: String
        /// `issuedAt`, ISO.
        let issuedAt: String?
    }
    /// The job has an invoice to take back (the Mac's `Shop.hasInvoice`).
    let hasInvoice: Bool
    let voidedAt: String?
    let voidedReason: String
    let credits: [Credit]
    /// Credited in full (`creditedAt`).
    let fullyCredited: Bool
    /// The most a new credit note can be for (`creditRoom`).
    let room: Double

    var voided: Bool { voidedAt != nil }
    /// A credit note may be issued: an invoice, not voided, something left.
    var mayCredit: Bool { hasInvoice && !voided && !fullyCredited && room >= 0.01 }
    var mayVoid: Bool { hasInvoice && !voided }

    /// The Mac's `Shop.hasInvoice`: not a quote, not cancelled, priced.
    nonisolated static func hasInvoice(_ order: [String: JSONValue]) -> Bool {
        let status: String = { if case .string(let s)? = order["status"] { return s } else { return "" } }()
        var price = 0.0
        if case .number(let n)? = order["price"] { price = n }
        return status != "quote" && status != "cancelled" && price > 0
    }

    /// Read off the job as the book holds it; `room` is the rule's.
    nonisolated static func read(_ order: [String: JSONValue], room: Double) -> InvoiceReversalState {
        func text(_ v: JSONValue?) -> String? {
            if case .string(let s)? = v, !s.isEmpty { return s }
            return nil
        }
        var credits: [Credit] = []
        if case .array(let notes)? = order["creditNotes"] {
            for (i, note) in notes.enumerated() {
                guard case .object(let n) = note else { continue }
                var amount = 0.0
                if case .number(let a)? = n["amount"] { amount = a }
                credits.append(Credit(id: text(n["id"]) ?? "CN-\(i)", amount: amount,
                                      reason: text(n["reason"]) ?? "", issuedAt: text(n["issuedAt"])))
            }
        }
        let voidedAt: String? = {
            switch order["voidedAt"] {
            case .string(let s)? where !s.isEmpty: return s
            case nil, .null?: return nil
            default: return ""   // present in some other shape: still voided
            }
        }()
        let credited: Bool = { if let v = order["creditedAt"], v != .null { return true } else { return false } }()
        return InvoiceReversalState(hasInvoice: hasInvoice(order), voidedAt: voidedAt,
                                    voidedReason: text(order["voidedReason"]) ?? "", credits: credits,
                                    fullyCredited: credited, room: room)
    }
}

extension BookWriter {

    /// The rule refused: already voided, or nothing left to credit. Said in
    /// the shared catalogue's words, the Mac's sentence for each.
    struct ReversalRefused: Error, LocalizedError, Equatable {
        let sentence: String
        var errorDescription: String? { sentence }
    }

    /// Void the job's invoice, and put its filament on the waste log when
    /// asked (`lib/invoice-reversal.js voidInvoice`). The job keeps its
    /// status: a void is about the invoice, not where the work is.
    func voidInvoice(orderId: String, reason: String, logWaste: Bool, engine: KhaytEngine,
                     wasteNote: String, refused: String, now: Date = Date()) async throws {
        try await reverse(orderId) { order in
            let out = try await engine.voidInvoice(order, reason: reason, now: now, logWaste: logWaste,
                                                   wasteId: Self.lanId("W", now: now), today: Self.localDay(now),
                                                   wasteNote: wasteNote)
            guard out.ok else { throw ReversalRefused(sentence: refused) }
            return (out.order, out.waste)
        }
    }

    /// Issue a credit note (`lib/invoice-reversal.js creditNote`): no more
    /// than what is left uncredited. Returns the note, for its paper.
    @discardableResult
    func issueCreditNote(orderId: String, amount: Double, reason: String, engine: KhaytEngine,
                         nothingLeft: String, now: Date = Date()) async throws -> JSONValue? {
        var issued: JSONValue?
        try await reverse(orderId) { order in
            let out = try await engine.creditNote(order, amount: amount, reason: reason, now: now,
                                                  id: Self.creditNoteId(now))
            guard out.ok else { throw ReversalRefused(sentence: nothingLeft) }
            issued = out.note
            return (out.order, nil)
        }
        return issued
    }

    /// `'CN-' + Date.now().toString(36)`, the id the desktop and the Mac give a note.
    nonisolated static func creditNoteId(_ now: Date = Date()) -> String {
        "CN-" + String(Int(now.timeIntervalSince1970 * 1000), radix: 36)
    }

    /// The job worked out by the rule and written back, with a waste row at
    /// the top of `wasteLog` when the rule gives one — written only if the
    /// book is still the book the rule read (the compare-and-swap of
    /// `setOrderStatus`), otherwise worked out again.
    private func reverse(_ orderId: String,
                         _ change: (JSONValue) async throws -> (order: JSONValue, waste: JSONValue?)) async throws {
        struct Moved: Error {}
        for _ in 0..<5 {
            let store = try book.read()
            guard case .array(var rows)? = store["printLog"],
                  let at = rows.firstIndex(where: { if case .object(let o) = $0, o["id"] == .string(orderId) { return true }; return false })
            else { throw Refusal.noSuchOrder }
            let (changed, waste) = try await change(rows[at])
            guard case .object(var job) = changed, changed != rows[at] else { return }
            StoreWriter.stamp(&job)
            rows[at] = .object(job)
            var next = store
            next["printLog"] = .array(rows)
            if case .object(var row)? = waste {
                StoreWriter.stamp(&row)
                var log: [JSONValue] = []
                if case .array(let had)? = next["wasteLog"] { log = had }
                log.insert(.object(row), at: 0)
                next["wasteLog"] = .array(log)
            }
            do {
                try book.update { root in
                    guard root == store else { throw Moved() }
                    root = next
                }
                return
            } catch is Moved {
                continue
            }
        }
        throw StoreWriter.Refusal.unreadable("the book kept changing while this change was being made; try again")
    }
}

extension BookReader {

    /// The job's invoice and what has been taken back from it, with the
    /// rule's room for another credit note. Nil when the job is not in the book.
    func reversalState(orderId: String) async throws -> InvoiceReversalState? {
        guard let row = Self.orderRow(try wholeBook(), orderId), case .object(let order) = row else { return nil }
        let room = (try? await sharedEngine().creditRoom(row)) ?? 0
        return InvoiceReversalState.read(order, room: room)
    }

    /// What a void would put on the waste log: the parts' weight and material.
    func voidMaterial(orderId: String) async throws -> VoidMaterial? {
        guard let row = Self.orderRow(try wholeBook(), orderId) else { return nil }
        return try await sharedEngine().voidMaterial(row)
    }

    /// A credit note's paper: the desktop's document (`creditNoteHtml`), in
    /// the shop's language, drawn on the phone as the invoice is. The client
    /// line is the customer, named as on the invoice.
    func creditNotePaper(orderId: String, noteId: String, language: String) async throws -> InvoiceBuild {
        let store = try wholeBook()
        guard let row = Self.orderRow(store, orderId), case .object(let order) = row,
              case .array(let notes)? = order["creditNotes"],
              let note = notes.first(where: { if case .object(let n) = $0, n["id"] == .string(noteId) { return true }; return false })
        else { return .refused(.missing) }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let engine = try sharedEngine()
        var invoiceNumber = Self.text(order["jobNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? orderId
        if (try? await engine.invoiceNumberOwed(order: row, settings: settings)) == false,
           let n = try? await engine.documentNumber(order: row, settings: settings) {
            invoiceNumber = n
        }
        let code = Self.text(order["currency"]).flatMap { $0.isEmpty ? nil : $0 }
            ?? Self.text(settings["currency"]) ?? ""
        let symbol = ((try? await engine.currencies()) ?? [:])[code]?.symbol ?? code
        var name = Self.text(order["client"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var sub = ""
        if let cid = Self.text(order["clientId"]), case .array(let clients)? = store["clients"],
           case .object(let client)? = clients.first(where: { if case .object(let c) = $0, c["id"] == .string(cid) { return true }; return false }) {
            if name.isEmpty { name = Self.text(client["name"]) ?? "" }
            sub = [Self.text(client["phone"]), Self.text(client["email"])].compactMap { $0 }.filter { !$0.isEmpty }
                .joined(separator: " · ")
        }
        if name.isEmpty {
            name = (try? await engine.translations(language: language))?["inv.walk_in"] ?? L10n.tr("reversal.walk_in")
        }
        let jobRef = Self.text(order["jobNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? orderId
        guard let doc = try? await engine.creditNoteHtml(
            order: row, note: note, settings: settings, language: language,
            shopName: await Self.shopName(settings, engine: engine, language: language),
            currencySymbol: symbol, invoiceNumber: invoiceNumber, jobRef: jobRef,
            clientName: name, clientSub: sub, today: BookWriter.localDay(Date())) else {
            return .refused(.failed)
        }
        return .paper(doc, filename: Self.invoiceFilename(number: "CN-" + jobRef, project: Self.text(order["project"])))
    }

    nonisolated static func orderRow(_ store: [String: JSONValue], _ id: String) -> JSONValue? {
        guard case .array(let rows)? = store["printLog"] else { return nil }
        return rows.first { if case .object(let o) = $0, o["id"] == .string(id) { return true }; return false }
    }
}

extension KhaytAPIClient {

    /// Whether this phone may take an invoice back: one that writes the
    /// shop's book (the owner's, `book:write`), never a floor phone.
    func mayReverseInvoices(_ settings: ConnectionSettings) -> Bool {
        canWrite && !settings.isFloorPhone && (settings.isSampleShop || settings.can("book:write"))
    }

    func reversalState(orderId: String) async -> InvoiceReversalState? {
        guard let reader, holdsBookOnDisk else { return nil }
        return try? await reader.reversalState(orderId: orderId)
    }

    func voidMaterial(orderId: String) async -> VoidMaterial? {
        guard let reader, holdsBookOnDisk else { return nil }
        return try? await reader.voidMaterial(orderId: orderId)
    }

    /// Void the invoice in the phone's book, then send it to the Mac.
    func voidInvoice(orderId: String, reason: String, logWaste: Bool) async throws {
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        let engine = try await reader.sharedEngine()
        try await BookWriter(book: book).voidInvoice(orderId: orderId, reason: reason, logWaste: logWaste, engine: engine,
                                                     wasteNote: L10n.tr("reversal.void.waste_note"),
                                                     refused: L10n.tr("reversal.void.already"))
        await refreshPendingCount()
        await deliverPending()
    }

    /// Issue a credit note in the phone's book, send it, and return its id.
    func issueCreditNote(orderId: String, amount: Double, reason: String) async throws -> String? {
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        let engine = try await reader.sharedEngine()
        let note = try await BookWriter(book: book).issueCreditNote(orderId: orderId, amount: amount, reason: reason,
                                                                    engine: engine, nothingLeft: L10n.tr("reversal.credit.nothing_left"))
        await refreshPendingCount()
        await deliverPending()
        if case .object(let n)? = note, case .string(let id)? = n["id"] { return id }
        return nil
    }

    func creditNotePaper(orderId: String, noteId: String) async -> InvoiceBuild {
        guard let reader, holdsBookOnDisk else { return .refused(.missing) }
        return (try? await reader.creditNotePaper(orderId: orderId, noteId: noteId, language: L10n.contentLanguage))
            ?? .refused(.failed)
    }
}

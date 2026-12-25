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
    /// The job's price: the invoice total a credit note references (not
    /// room + credits, which overstates a legacy over-credited job).
    var price: Double = 0
    /// A gift card paid part of the job (`giftCardDiscount` > 0). Its void or
    /// credit note must give the card's money back, which the host does
    /// (Dev Hub, Dec 9, #3211): until the Mac and the desktop do it for a
    /// phone's write, both are done on the Mac.
    var giftCardPaid: Bool = false

    var voided: Bool { voidedAt != nil }
    /// A credit note may be issued: an invoice, not voided, something left.
    /// A phone job still owed its number: no invoice is issued yet, so none is voided or
    /// credited (Fable, #3493 PR C MED 7).
    var owesNumber: Bool = false
    /// The places a note on this job is typed and shown at (`creditPlaces`,
    /// the desktop's `creditAmountPlaces`): a KWD job's fils, JPY's yen.
    var places: Int = 2
    /// One unit at those places: the least a note can be for.
    var unit: Double { Self.unit(places) }
    nonisolated static func unit(_ places: Int) -> Double { pow(10, -Double(places)) }
    var mayCredit: Bool { hasInvoice && !owesNumber && !voided && !fullyCredited && room >= unit - 1e-9 }
    var mayVoid: Bool { hasInvoice && !owesNumber && !voided }

    /// The Mac's `Shop.hasInvoice`: not a quote, not cancelled, priced.
    nonisolated static func hasInvoice(_ order: [String: JSONValue]) -> Bool {
        let status: String = { if case .string(let s)? = order["status"] { return s } else { return "" } }()
        var price = 0.0
        if case .number(let n)? = order["price"] { price = n }
        return status != "quote" && status != "cancelled" && price > 0
    }

    nonisolated static func paidByGiftCard(_ order: [String: JSONValue]) -> Bool {
        let n = JSSemantics.number(order["giftCardDiscount"])
        return n.isFinite && n > 0.005
    }

    /// Read off the job as the book holds it; `room` is the rule's.
    nonisolated static func read(_ order: [String: JSONValue], room: Double, places: Int = 2) -> InvoiceReversalState {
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
        var price = 0.0
        if case .number(let n)? = order["price"], n.isFinite { price = n }
        return InvoiceReversalState(hasInvoice: hasInvoice(order), voidedAt: voidedAt,
                                    voidedReason: text(order["voidedReason"]) ?? "", credits: credits,
                                    fullyCredited: credited, room: room, price: price,
                                    giftCardPaid: paidByGiftCard(order), owesNumber: InvoiceOwner.owesNumber(order),
                                    places: places)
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
    @discardableResult
    func voidInvoice(orderId: String, reason: String, logWaste: Bool, engine: KhaytEngine,
                     wasteNote: String, refused: String, now: Date = Date()) async throws -> Reversed? {
        try await reverse(orderId, as: BookEdit(.voidInvoice, orderId)) { order, _ in
            if case .object(let o) = order, InvoiceReversalState.paidByGiftCard(o) {
                throw ReversalRefused(sentence: L10n.tr("reversal.gift_card_on_mac"))
            }
            if case .object(let o) = order, InvoiceOwner.owesNumber(o) {
                throw ReversalRefused(sentence: L10n.tr("invoice.refused.not_numbered"))
            }
            let out = try await engine.voidInvoice(order, reason: reason, now: now, logWaste: logWaste,
                                                   wasteId: Self.lanId("W", now: now), today: Self.localDay(now),
                                                   wasteNote: wasteNote)
            guard out.ok else { throw ReversalRefused(sentence: refused) }
            return (out.order, out.waste)
        }
    }

    /// The job is not what the sheet showed (review Dec 4, #2854 item 3):
    /// voided meanwhile (the rule's `creditNote` does not refuse one), or
    /// what is left to credit moved (a note the Mac took, a lost reply's
    /// note included). Nothing is issued; the sheet shows the job again.
    enum CreditChanged: Error, Equatable {
        case voided
        case room(Double)
        /// Cancelled, turned back into a quote, or no longer priced: no
        /// invoice left to credit (the Mac's `Shop.hasInvoice`).
        case noInvoice
    }

    /// Issue a credit note (`lib/invoice-reversal.js creditNote`): no more
    /// than what is left uncredited. Returns the note, for its paper.
    ///
    /// `full`: credit what is left, asked for by name (#3292). Otherwise the
    /// amount is required: below a cent the rule refuses (`no_amount`) and
    /// nothing is written, said as `noAmount`.
    ///
    /// `seenRoom`: what was left to credit when the amount was typed. Judged
    /// against the job as it is now (after the Mac's copy came down), so a
    /// typed 40 is never silently issued as 30, nor issued twice.
    func issueCreditNote(orderId: String, amount: Double, reason: String, engine: KhaytEngine,
                         nothingLeft: String, noAmount: String = L10n.tr("cn.no_amount"),
                         full: Bool = false, seenRoom: Double? = nil, seenPlaces: Int? = nil,
                         language: String = "en", now: Date = Date()) async throws -> (note: JSONValue?, written: Reversed?) {
        var issued: JSONValue?
        let written = try await reverse(orderId, as: BookEdit(.creditNote, orderId)) { order, store in
            if case .object(let o) = order, InvoiceReversalState.paidByGiftCard(o) {
                throw ReversalRefused(sentence: L10n.tr("reversal.gift_card_on_mac"))
            }
            if case .object(let o) = order, InvoiceOwner.owesNumber(o) {
                throw ReversalRefused(sentence: L10n.tr("invoice.refused.not_numbered"))
            }
            if case .object(let o) = order {
                if let v = o["voidedAt"], v != .null { throw CreditChanged.voided }
                guard InvoiceReversalState.hasInvoice(o) else { throw CreditChanged.noInvoice }
            }
            // The shop's settings and customers (Dec 21, after #3513): a job with
            // no currency of its own is credited in its customer's or the shop's
            // places, as the desktop credits it, never read at the cent.
            var live: [String: JSONValue] = [:]
            if case .object(let st)? = store["settings"] { live = st }
            var clients: [JSONValue] = []
            if case .array(let c)? = store["clients"] { clients = c }
            if let seenRoom {
                let room = try await engine.creditRoom(order, settings: live, clients: clients)
                // A sheet that showed the job's places is judged at them, exactly:
                // any move of one unit (`seenRoomMoved` with `exact`). One from
                // before places, at the cent, as it always was.
                let moved = seenPlaces.map { abs(room - seenRoom) >= 0.5 * InvoiceReversalState.unit($0) - 1e-9 }
                    ?? (abs(room - seenRoom) > 0.005)
                if moved { throw CreditChanged.room(room) }
            }
            // Numbered as the desktop and the Mac number it (#3075, #3086):
            // the next CN-{year}-{seq4} past every number in the book. The
            // shop's counter is read from settings but not written there:
            // settings are the Mac's on this phone (a pull replaces them
            // whole, nothing here writes under them), so the number lives on
            // the note itself, which syncs, and the next allocation, here or
            // on the Mac, moves past it. Two shared numbers are found and the
            // unprinted one renumbered (`renumberCreditNote`).
            var counter: [String: JSONValue] = [:]
            if case .object(let s)? = store["settings"] {
                for k in ["cnNumNext", "cnNumYear"] { if let v = s[k] { counter[k] = v } }
            }
            var orders: [JSONValue] = []
            if case .array(let rows)? = store["printLog"] { orders = rows }
            // AS ISSUED (#2977, #3119): what the paper says about whom and
            // what, and the seller and VAT of the invoice it reverses, kept on
            // the note so a reprint is this paper; and what it reverses split
            // in the invoice's own tax (`issuedSettings`), stamped on the note.
            let context = await BookReader.creditNoteContext(store: store, row: order, engine: engine, language: language)
            // The tax is worked out only from settings that are the shop's
            // (`lib/invoice-document.js invoiceTaxOf`'s rule): from none, or
            // from the numbering counters alone, a note would be stamped at
            // 0% for good. Such a note is issued unstamped, as before. A
            // bridge failure refuses the note rather than leave it unstamped.
            // An invoice STAMPED at issue carries its own tax: that is used
            // whatever today's settings are (lost ones included). Only an
            // unstamped invoice reads today's, and only real ones.
            var tax: TaxProfile?
            if let context, context.fromStamp || BookReader.settingsLoaded(live) {
                tax = try await engine.taxProfile(settings: context.settings)
            }
            // A note issued without a tax keeps no seller VAT number or
            // address: its paper is the total alone, and stays so.
            let snapshot = context?.snapshot(withSeller: tax != nil)
            // With the code only when its invoice has one (`ZatcaPaper`).
            let zatca = ZatcaPaper.prints(order: order, settings: live)
            let out = try await engine.creditNote(order, amount: amount, reason: reason, now: now,
                                                  id: Self.creditNoteId(now), issued: snapshot,
                                                  settings: ZatcaPaper.settings(live, for: order),
                                                  language: language, counter: counter,
                                                  year: Self.bookYear(now), book: orders, tax: tax,
                                                  stampInvoice: true, full: full, seenRoom: seenRoom,
                                                  clients: clients, seenPlaces: seenPlaces)
            guard out.ok else {
                // What is left moved under the note (the rule's `changed`): said with
                // what is left now, as the desktop's cn.room_changed (#3330 follow-up).
                if out.error == "changed" {
                    throw CreditChanged.room(try await engine.creditRoom(order, settings: live, clients: clients))
                }
                throw ReversalRefused(sentence: out.error == "no_amount" ? noAmount : nothingLeft)
            }
            // Whether the paper was issued with its ZATCA QR, kept on the
            // snapshot, so a reprint follows the paper given and not today's
            // switch (`zatcaQr`, "1" or "0"). Only from the shop's own
            // settings: with them lost, the switch is unknown, and a "0" would
            // keep the QR off this note for good (#3137 review). Unmarked, its
            // reprint follows the shop's switch, as a note from before the mark.
            var written = out.order
            var note = out.note
            // Its decimals (`digits`) and its currency's code (`currency`) are
            // kept with it too, for the same reason.
            if let context, snapshot != nil,
               case .object(var job) = out.order, case .array(var list)? = job["creditNotes"],
               case .object(var made)? = list.last, case .object(var kept)? = made["issued"] {
                kept["digits"] = .string(String(context.places))
                if !context.code.isEmpty { kept["currency"] = .string(context.code) }
                if BookReader.settingsLoaded(live) { kept["zatcaQr"] = .string(zatca && tax != nil ? "1" : "0") }
                made["issued"] = .object(kept)
                list[list.count - 1] = .object(made)
                job["creditNotes"] = .array(list)
                written = .object(job)
                note = .object(made)
            }
            issued = note
            // An invoice issued before stamps was stamped in the same call
            // (`stampInvoice`), with the tax this note was worked out in, so
            // every later note and what is owed read one tax. A stamp without
            // `untaxed` is a ZATCA paper from then on, so one that was a plain
            // invoice, no VAT charged, says so, in the desktop's word.
            if !zatca, JSSemantics.truthy(live["enableZatca"]), ZatcaPaper.chargesNoTax(live),
               case .object(let was) = order, was["invoiceTax"] == nil || was["invoiceTax"] == .null,
               case .object(var job) = written, case .object(var stamp)? = job["invoiceTax"] {
                stamp["untaxed"] = .bool(true)
                job["invoiceTax"] = .object(stamp)
                written = .object(job)
            }
            return (written, nil)
        }
        return (issued, written)
    }

    /// What a void or credit wrote: the job before and after, and the waste
    /// row it added, so it can be taken back if the Mac does not take it.
    struct Reversed: Equatable, Sendable {
        let orderId: String
        let before: JSONValue
        let after: JSONValue
        let wasteId: String?
    }

    /// Put the job back as it was, and drop the waste row, when the Mac did
    /// not take the change — only if the row is still the one written (a
    /// pull since has its own say). Nothing is then left pending to land
    /// later, over an edit the Mac made meanwhile (review Dec 2, #2854 MED-2).
    struct NotPutBack: Error {}

    func undo(_ w: Reversed) throws {
        // A swap, not an edit: an edit would stamp the old row as newer than
        // the Mac's and record the waste row's removal as a delete, both of
        // which would then sync — the very thing being undone.
        for _ in 0..<5 {
            let store = try book.read()
            guard case .array(var rows)? = store["printLog"],
                  let at = rows.firstIndex(where: { if case .object(let o) = $0, o["id"] == .string(w.orderId) { return true }; return false }),
                  rows[at] == w.after else { throw NotPutBack() }
            var next = store
            rows[at] = w.before
            next["printLog"] = .array(rows)
            if let wid = w.wasteId, case .array(var log)? = next["wasteLog"] {
                log.removeAll { if case .object(let o) = $0, o["id"] == .string(wid) { return true }; return false }
                next["wasteLog"] = .array(log)
            }
            if try book.swap(from: store, to: next, as: BookEdit(.voidUndone, w.orderId)) { return }
        }
        throw NotPutBack()
    }


    /// The book's year for a note issued now: the shop's day, as every
    /// other date the phone writes.
    nonisolated static func bookYear(_ now: Date = Date()) -> Int { Int(BookWriter.localDay(now).prefix(4)) ?? 1970 }

    /// `'CN-' + Date.now().toString(36)`, the id the desktop and the Mac give a note.
    nonisolated static func creditNoteId(_ now: Date = Date()) -> String {
        "CN-" + String(Int(now.timeIntervalSince1970 * 1000), radix: 36)
    }

    /// The job worked out by the rule and written back, with a waste row at
    /// the top of `wasteLog` when the rule gives one — written only if the
    /// book is still the book the rule read (the compare-and-swap of
    /// `setOrderStatus`), otherwise worked out again.
    @discardableResult
    private func reverse(_ orderId: String, as edit: BookEdit,
                         _ change: (JSONValue, [String: JSONValue]) async throws -> (order: JSONValue, waste: JSONValue?)) async throws -> Reversed? {
        struct Moved: Error {}
        for _ in 0..<5 {
            let store = try book.read()
            guard case .array(var rows)? = store["printLog"],
                  let at = rows.firstIndex(where: { if case .object(let o) = $0, o["id"] == .string(orderId) { return true }; return false })
            else { throw Refusal.noSuchOrder }
            let (changed, waste) = try await change(rows[at], store)
            guard case .object(var job) = changed, changed != rows[at] else { return nil }
            StoreWriter.stamp(&job)
            let before = rows[at]
            // As the book will hold it, the page's mark too: `undo` puts back only the row it wrote.
            if case .object(let was) = before { job = PortalMark.marked(job, from: was) }
            rows[at] = .object(job)
            var wasteId: String?
            var next = store
            next["printLog"] = .array(rows)
            if case .object(var row)? = waste {
                StoreWriter.stamp(&row)
                if case .string(let id)? = row["id"] { wasteId = id }
                var log: [JSONValue] = []
                if case .array(let had)? = next["wasteLog"] { log = had }
                log.insert(.object(row), at: 0)
                next["wasteLog"] = .array(log)
            }
            do {
                try book.edit(edit) { root in
                    guard root == store else { throw Moved() }
                    root = next
                }
                return Reversed(orderId: orderId, before: before, after: .object(job), wasteId: wasteId)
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
        let store = try wholeBook()
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        let engine = try sharedEngine()
        let room = (try? await engine.creditRoom(row, settings: settings, clients: clients)) ?? 0
        let places = (try? await engine.creditPlaces(row, settings: settings, clients: clients)) ?? 2
        return InvoiceReversalState.read(order, room: room, places: places)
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
        let engine = try sharedEngine()
        guard let c = await Self.creditNoteContext(store: store, row: row, engine: engine, language: language) else {
            return .refused(.failed)
        }
        // The seller the note KEPT at issue, else the invoice's as issued.
        var kept: [String: JSONValue] = [:]
        var hasSnapshot = false
        if case .object(let n) = note, case .object(let k)? = n["issued"] {
            kept = k
            hasSnapshot = Self.keptMoreThanCurrency(k)
        }
        let seller = Self.text(kept["shopName"]).flatMap { $0.isEmpty ? nil : $0 } ?? c.shopName
        let vatNumber = Self.text(kept["vatNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? c.vatNumber
        // Whether the note was issued with its ZATCA QR (`zatcaQr`): a
        // reprint follows the paper given, not today's switch; a note from
        // before the mark follows its invoice (`ZatcaPaper`, in the context).
        var qrSettings = c.settings
        if kept["zatcaQr"] == .string("1") { qrSettings["enableZatca"] = .bool(true) }
        // What the paper says is worked out by the shared rule in the one
        // call that draws it (`facts`): stamped as lib reads a stamp, so a
        // note without one prints as it was given (the total alone, no VAT
        // number, no QR), and its QR, Phase 1, refused like the invoice's
        // when a tag cannot be filled.
        let ask = CreditNoteFactsAsk(sellerName: seller, vatNumber: vatNumber, qrSettings: qrSettings,
                                     noQr: kept["zatcaQr"] == .string("0"))
        // The shared paper reads the amount's places off the JOB's currency; a
        // job billed in its customer's says none, and 2.345 dinars would print
        // 2.350. So a note that kept its decimals is drawn with that currency
        // on the job. A note without them prints as it was given.
        var billed = order
        // The code it kept, else (a note from before the code was) today's, if
        // that is still the currency its symbol says.
        if kept["digits"] != nil, (Self.text(order["currency"]) ?? "").isEmpty {
            let code = Self.text(kept["currency"]) ?? (Self.text(kept["currencySymbol"]) == c.symbol ? c.code : "")
            if !code.isEmpty { billed["currency"] = .string(code) }
        }
        guard var doc = try? await engine.creditNoteHtml(
            order: .object(billed), note: note, settings: c.settings, language: language,
            shopName: c.shopName, currencySymbol: c.legacySymbol, invoiceNumber: c.invoiceNumber, jobRef: c.jobRef,
            clientName: hasSnapshot ? c.clientName : c.legacyClientName, clientSub: c.clientSub, today: Self.noteDay(note),
            tax: c.tax, digits: Self.keptDigits(kept),
            vatNumber: c.vatNumber, shopAddress: c.shopAddress, facts: ask) else {
            return .refused(.failed)
        }
        if doc.html.contains(CreditNotePrint.qrMarker) {
            var image = ""
            if let f = doc.creditNote?.qr.fields,
               let payload = try? await engine.zatcaPayload(sellerName: f.sellerName, vatNumber: f.vatNumber,
                                                           timestamp: f.timestamp, total: f.total, vatAmount: f.vatAmount),
               let png = Self.qrImage(payload) {
                image = "<img src=\"\(png)\" width=\"120\" height=\"120\" alt=\"ZATCA\">"
            } else {
                // The code could not be drawn: said where it goes, as the invoice says it.
                let words = (try? await engine.translations(language: language)) ?? [:]
                func esc(_ t: String) -> String {
                    t.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
                        .replacingOccurrences(of: ">", with: "&gt;")
                }
                image = "<div style=\"font-size:11px;color:#b91c1c;padding:18px 8px;line-height:1.5;\"><strong>"
                    + esc(words["inv.qr_not_compliant"] ?? "inv.qr_not_compliant") + "</strong><br>"
                    + esc(words["inv.qr_failed"] ?? "inv.qr_failed") + "</div>"
            }
            doc = InvoiceDocument(html: doc.html.replacingOccurrences(of: CreditNotePrint.qrMarker, with: image),
                                  arabicNumerals: doc.arabicNumerals, selector: doc.selector)
        }
        // The note's own number names the file; CN-<job> only for a note from
        // before numbers (as `creditNoteNumber` prints it).
        var printed: String?
        if case .object(let n) = note { printed = Self.text(n["number"]).flatMap { $0.isEmpty ? nil : $0 } }
        let number = printed ?? "CN-" + c.jobRef
        return .paper(doc, filename: Self.invoiceFilename(number: number, project: Self.text(order["project"])))
    }

    /// What a credit note says about whom and what, and the invoice it
    /// reverses AS ISSUED (the Mac's `CreditNoteContext`, plus #3119's seller
    /// and tax): what it is printed with, and — on the day it is issued —
    /// what is frozen onto it (`snapshot`, `note.issued`).
    /// A carried note keeps only its currency at its first print
    /// (`keepCurrency`): the rest of its paper is still as for a note that
    /// kept nothing.
    nonisolated static func keptMoreThanCurrency(_ issued: [String: JSONValue]) -> Bool {
        issued.keys.contains { !["currencySymbol", "currency", "digits"].contains($0) }
    }

    /// The decimals a note was issued with (`issued.digits`, "0" to "4"). None
    /// kept: two, as every paper before Dec 24 was printed, so a reprint of
    /// one stays the paper the customer has (Dev Hub, Dec 24).
    nonisolated static func keptDigits(_ issued: [String: JSONValue]) -> Int {
        guard case .string(let s)? = issued["digits"], let d = Int(s), (0...4).contains(d) else { return 2 }
        return d
    }

    struct CreditNoteContext: Sendable {
        var symbol: String, invoiceNumber: String, jobRef: String
        var clientName: String, clientSub: String, project: String, shopName: String
        /// The invoice's VAT number and seller address, as issued.
        var vatNumber: String, shopAddress: String
        /// The settings the invoice is drawn with (`issuedSettings`), and its tax.
        var settings: [String: JSONValue]
        var tax: TaxProfile?
        /// The invoice carries a usable stamp of its own (`invoiceTax`).
        var fromStamp: Bool
        /// The customer as the phone printed a note with no snapshot before
        /// #3137 (the job's `client` text, else the linked client's `name`,
        /// else walk-in), so such a note reprints as it was given.
        var legacyClientName: String
        /// The symbol a note that kept none was printed with before Dec 24:
        /// the job's own currency, else the shop's. The shared rule reads a
        /// kept one first, so this is only for a note without it.
        var legacySymbol: String
        /// The decimals of `symbol`'s currency (a dinar's three, a yen's
        /// none), kept beside it on a note issued now (`issued.digits`).
        var places = 2
        /// The code `symbol` stands for.
        var code = ""

        /// `note.issued` as the desktop writes it, less what the shared rule
        /// adds itself (title, second language, invoice date). Plain text:
        /// the rule escapes a snapshot's when it prints it. `withSeller`:
        /// the VAT number and address too, for a note issued in a tax.
        func snapshot(withSeller: Bool) -> [String: String] {
            var s = ["clientName": clientName, "clientSub": clientSub, "invoiceNumber": invoiceNumber,
                     "jobRef": jobRef, "currencySymbol": symbol, "project": project, "shopName": shopName]
            if withSeller { s["vatNumber"] = vatNumber; s["shopAddress"] = shopAddress }
            return s.filter { !$0.value.isEmpty }
        }
    }

    nonisolated static func creditNoteContext(store: [String: JSONValue], row: JSONValue, engine: KhaytEngine,
                                              language: String) async -> CreditNoteContext? {
        guard case .object(let order) = row else { return nil }
        var live: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { live = ZatcaPaper.settings(st, for: row) }
        let stamp = InvoiceTaxStamp.issuedSettings(order: row, settings: live)
        let issued = stamp ?? live
        let orderId = text(order["id"]) ?? ""
        let jobRef = text(order["jobNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? orderId
        var invoiceNumber = jobRef
        if (try? await engine.invoiceNumberOwed(order: row, settings: live)) == false,
           let n = try? await engine.documentNumber(order: row, settings: live) {
            invoiceNumber = n
        }
        // The job's own, its customer's, else the shop's: the currency the
        // sheet showed when the amount was typed.
        var customers: [JSONValue] = []
        if case .array(let c)? = store["clients"] { customers = c }
        // Settings that are the shop's and name no currency are riyals, as the
        // shared rule reads them; lost ones tell nothing.
        let code = BookWriter.jobCurrency(order: order, settings: live, clients: customers)
            ?? (settingsLoaded(live) ? "SAR" : "")
        let table = (try? await engine.currencies()) ?? [:]
        let symbol = table[code]?.symbol ?? code
        let legacyCode = text(order["currency"]).flatMap { $0.isEmpty ? nil : $0 } ?? text(live["currency"]) ?? ""
        let legacySymbol = table[legacyCode]?.symbol ?? legacyCode
        // The customer, as the invoice names them and as the desktop and the
        // Mac freeze it (`Shop.creditNoteClientName`): the linked client's
        // name in the shop's language, else the job's project, else walk-in.
        // It syncs on the note, so every app reprints this one.
        var linked = ""
        var sub = ""
        var legacy = text(order["client"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if let cid = text(order["clientId"]), case .array(let clients)? = store["clients"],
           case .object(let client)? = clients.first(where: { if case .object(let c) = $0, c["id"] == .string(cid) { return true }; return false }) {
            let en = (text(client["nameEn"]).flatMap { $0.isEmpty ? nil : $0 } ?? text(client["name"]) ?? "").trimmingCharacters(in: .whitespaces)
            let ar = (text(client["nameAr"]) ?? "").trimmingCharacters(in: .whitespaces)
            linked = language == "ar" ? (ar.isEmpty ? en : ar) : (en.isEmpty ? ar : en)
            if legacy.isEmpty { legacy = text(client["name"]) ?? "" }
            sub = [text(client["phone"]), text(client["email"])].compactMap { $0 }.filter { !$0.isEmpty }
                .joined(separator: " · ")
        }
        let project = (text(order["project"]) ?? "").trimmingCharacters(in: .whitespaces)
        var name = linked.isEmpty ? project : linked
        let walkIn = (try? await engine.translations(language: language))?["inv.walk_in"] ?? L10n.tr("reversal.walk_in")
        if name.isEmpty { name = walkIn }
        if legacy.isEmpty { legacy = walkIn }
        let read = (try? await engine.shopText("addr", settings: issued, language: language)) ?? ""
        let address = read.isEmpty ? ShopFields.value("addr", issued) : read
        return CreditNoteContext(
            symbol: symbol, invoiceNumber: invoiceNumber, jobRef: jobRef, clientName: name, clientSub: sub,
            project: text(order["project"]) ?? "",
            shopName: await shopName(issued, engine: engine, language: language),
            vatNumber: (text(issued["vat"]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            shopAddress: address.trimmingCharacters(in: .whitespacesAndNewlines),
            settings: issued, tax: try? await engine.taxProfile(settings: issued),
            fromStamp: stamp != nil, legacyClientName: legacy, legacySymbol: legacySymbol,
            places: CurrencyDigits.minor(code), code: code)
    }

    /// Settings that are the shop's (`lib/invoice-document.js invoiceTaxOf`'s
    /// rule): not absent, not the numbering counters alone, and not settings
    /// the app saw LOST (`settingsLostAt`, #3135) — a tax from those would be
    /// 0% for good. Then a note is issued unstamped and the invoice is held
    /// (`invoiceTaxHeld`, by the lib's `stampInvoiceTax`), drawn live until
    /// its first note with real settings stamps it.
    nonisolated static func settingsLoaded(_ settings: [String: JSONValue]) -> Bool {
        if let lost = settings["settingsLostAt"], lost != .null, lost != .bool(false), lost != .string(""), lost != .number(0) {
            return false
        }
        let counters: Set<String> = ["invNumNext", "invNumYear", "quoteNumNext", "quoteNumYear", "cnNumNext", "cnNumYear"]
        return settings.keys.contains { !counters.contains($0) }
    }

    /// The day the note was issued, in the shop's day — never today's: a
    /// note opened again later is the same document the customer holds
    /// (review Dec 2, #2854 MED-1). Today only for a note with no date.
    nonisolated static func noteDay(_ note: JSONValue, now: Date = Date()) -> String {
        if case .object(let n) = note, case .string(let at)? = n["issuedAt"] {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let d = f.date(from: at) ?? ISO8601DateFormatter().date(from: at) { return BookWriter.localDay(d) }
            if at.count >= 10, at.prefix(10).allSatisfy({ $0.isNumber || $0 == "-" }) { return String(at.prefix(10)) }
        }
        return BookWriter.localDay(now)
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

    // ── A VOID OR CREDIT IS DONE WITH THE MAC, NOT LATER ───────────────────
    //
    // The Mac keeps the newer copy of a whole job (`lib/sync.js applyDeltas`);
    // nothing merges `creditNotes` field by field. A credit issued offline
    // and shared at once could be skipped when it reached the Mac (the Mac's
    // copy newer), or could overwrite a payment the Mac took meanwhile
    // (review Dec 2, #2854 MED-2). So both are done only while the Mac
    // answers: the job is first read from the Mac, the change is sent to the
    // Mac at once, and only the Mac taking it counts. If it does not, the
    // phone's copy is put back, so nothing is left to land later, and no
    // paper is offered.

    /// Void the invoice, with the Mac.
    func voidInvoice(orderId: String, reason: String, logWaste: Bool) async throws {
        try await withTheMac { book, engine in
            try await BookWriter(book: book).voidInvoice(orderId: orderId, reason: reason, logWaste: logWaste, engine: engine,
                                                         wasteNote: L10n.tr("reversal.void.waste_note"),
                                                         refused: L10n.tr("reversal.void.already"))
        }
    }

    /// Issue a credit note, with the Mac, and return its id.
    func issueCreditNote(orderId: String, amount: Double, reason: String, seenRoom: Double,
                         seenPlaces: Int? = nil, full: Bool = false, currency: String? = nil) async throws -> String? {
        var note: JSONValue?
        do {
            try await withTheMac { book, engine in
                let out = try await BookWriter(book: book).issueCreditNote(orderId: orderId, amount: amount, reason: reason,
                                                                           engine: engine, nothingLeft: L10n.tr("reversal.credit.nothing_left"),
                                                                           full: full, seenRoom: seenRoom, seenPlaces: seenPlaces,
                                                                           language: L10n.contentLanguage)
                note = out.note
                return out.written
            }
        } catch BookWriter.CreditChanged.voided {
            throw KhaytAPIError.server(L10n.tr("reversal.credit.voided_meanwhile"))
        } catch BookWriter.CreditChanged.noInvoice {
            throw KhaytAPIError.server(L10n.tr("reversal.credit.no_invoice_meanwhile"))
        } catch BookWriter.CreditChanged.room(let room) {
            let places = seenPlaces ?? 2
            throw KhaytAPIError.server(room < InvoiceReversalState.unit(places) - 1e-9 ? L10n.tr("reversal.credit.nothing_left")
                                                   : L10n.format("cn.room_changed", Money.text(room, currency, places: places)))
        }
        if case .object(let n)? = note, case .string(let id)? = n["id"] { return id }
        return nil
    }

    /// The Mac did not take the change and the phone could not put the job
    /// back: it is still pending, and will travel. The sheet closes rather
    /// than offer a retry against a job that already holds it (review Dec 4).
    struct ReversalStuck: Error, LocalizedError {
        var errorDescription: String? { L10n.tr("reversal.undo_failed") }
    }

    private func withTheMac(_ change: (CompanionBook, KhaytEngine) async throws -> BookWriter.Reversed?) async throws {
        // A void or a credit note is the owner's, as Record payment is
        // (security review, Dec 9, LOW 5): the screens offered it only to
        // the owner, but the call itself did not check.
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("reversal.needs_book")) }
        let engine = try await reader.sharedEngine()
        // The sample shop has no Mac: its book is the whole story.
        if isSampleShop {
            _ = try await change(book, engine)
            return
        }
        guard isConfigured else { throw KhaytAPIError.server(L10n.tr("reversal.needs_mac")) }
        // Nothing else sends, pulls or syncs while this runs (`holdingTheBook`).
        // What they skipped meanwhile goes once the hold is let go — unless
        // an undo failed, whose change must not travel on its own.
        var undoFailed = false
        defer {
            if !undoFailed { Task { await self.deliverPending() } }
        }
        let ran: Void? = try await holdingTheBook { me in
            // The Mac's own copy first: anything waiting goes, then the book comes down.
            do {
                await refreshPendingCount()
                if pendingCount > 0 { _ = try await sendPendingChanges(holder: me) }
                _ = try await pullBook(into: book, holder: me)
            } catch KhaytAPIError.server(let said) where !said.isEmpty {
                // The Mac answered and said why (a refused send, a role): its
                // words, not "be on the shop's Wi-Fi".
                throw KhaytAPIError.server(said)
            } catch {
                throw KhaytAPIError.server(L10n.tr("reversal.needs_mac"))
            }
            guard let written = try await change(book, engine) else { return }
            await refreshPendingCount()
            do {
                // Strict: a job the Mac skipped (its own copy newer) is not taken.
                guard try await sendPendingChanges(holder: me, strict: true) != nil else { throw KhaytAPIError.server("") }
            } catch {
                let refused = { if case KhaytAPIError.server(let s) = error { return !s.isEmpty }; return false }()
                do {
                    try BookWriter(book: book).undo(written)
                    // The banner spoke of this change, which is undone now.
                    forgetMacRefusal()
                } catch {
                    undoFailed = true
                    await refreshPendingCount()
                    throw ReversalStuck()
                }
                await refreshPendingCount()
                if error is ChangedOnMac {
                    // "Check it" means the Mac's copy: brought down now, still
                    // held, so the job on screen is the one the Mac changed.
                    _ = try? await pullBook(into: book, holder: me)
                    await refreshPendingCount()
                    throw KhaytAPIError.server(L10n.tr("reversal.mac_changed"))
                }
                throw KhaytAPIError.server(L10n.tr(refused ? "reversal.mac_refused" : "reversal.mac_no_answer"))
            }
        }
        guard ran != nil else { throw KhaytAPIError.server(L10n.tr("reversal.busy")) }
    }


    func creditNotePaper(orderId: String, noteId: String) async -> InvoiceBuild {
        guard let reader, holdsBookOnDisk else { return .refused(.missing) }
        // A note carried by a split has no number of its own yet: it takes
        // one at its first print (`CreditNotes.ensure`, #3086).
        // One that could not be numbered is not drawn: a paper without its
        // number would leave the shop, and the next print would say another.
        do { try await numberCarriedCreditNote(orderId: orderId, noteId: noteId) } catch {
            return .refused(.creditNotNumbered)
        }
        // Whatever kept the number away (a role that may not number, a book
        // that kept changing): a carried note without one is never drawn.
        if let store = try? book?.read(), case .array(let rows)? = store["printLog"],
           let row = rows.first(where: { if case .object(let o) = $0, o["id"] == .string(orderId) { return true }; return false }),
           Self.carriedWithoutNumber(row, noteId: noteId) { return .refused(.creditNotNumbered) }
        return (try? await reader.creditNotePaper(orderId: orderId, noteId: noteId, language: L10n.contentLanguage))
            ?? .refused(.failed)
    }

    struct CreditNoteNotNumbered: Error {}

    /// A carried note (a split's share, with no number) numbered at its first
    /// print, in the same write as the job, by the shared rule.
    func numberCarriedCreditNote(orderId: String, noteId: String, now: Date = Date()) async throws {
        guard let book, mayReverseInvoices(settings) else { return }
        for _ in 0..<5 {
            let store = try book.read()
            guard case .array(var rows)? = store["printLog"],
                  let at = rows.firstIndex(where: { if case .object(let o) = $0, o["id"] == .string(orderId) { return true }; return false }),
                  Self.creditNoteHasNoNumber(rows[at], noteId: noteId) else { return }
            var counter: [String: JSONValue] = [:]
            if case .object(let s)? = store["settings"] {
                for k in ["cnNumNext", "cnNumYear"] { if let v = s[k] { counter[k] = v } }
            }
            // Native (KhaytCore `CreditNotes.ensure`, held to the lib by
            // NativeCreditNumberTests): no engine hop.
            let out = CreditNotes.ensure(order: rows[at], noteId: noteId, counter: counter,
                                         year: BookWriter.bookYear(now), book: rows)
            guard out.ok, case .object(var job) = out.order, out.order != rows[at] else { return }
            // Its first print: the currency it says, and its decimals, are kept with its number,
            // so every app's reprint says the same. When it can't be told, no
            // number is written either: a numbered note is never asked again.
            guard let engine = try? await reader?.sharedEngine(),
                  let c = await BookReader.creditNoteContext(store: store, row: rows[at], engine: engine,
                                                             language: L10n.contentLanguage),
                  !c.symbol.isEmpty else { throw CreditNoteNotNumbered() }
            Self.keepCurrency(c.symbol, code: c.code, digits: c.places, on: noteId, in: &job)
            StoreWriter.stamp(&job)
            rows[at] = .object(job)
            var next = store
            next["printLog"] = .array(rows)
            if try book.swap(from: store, to: next, as: BookEdit(.creditNoteNumber, orderId)) { return }
        }
    }

    /// `issued.currencySymbol`, `issued.currency` and `issued.digits` on a note that has no other
    /// currency; the rest of what it kept stays.
    nonisolated static func keepCurrency(_ symbol: String, code: String, digits: Int, on noteId: String, in job: inout [String: JSONValue]) {
        guard !symbol.isEmpty, case .array(var notes)? = job["creditNotes"],
              let at = notes.firstIndex(where: { if case .object(let x) = $0, x["id"] == .string(noteId) { return true }; return false }),
              case .object(var note) = notes[at] else { return }
        var issued: [String: JSONValue] = [:]
        if case .object(let had)? = note["issued"] { issued = had }
        if case .string(let s)? = issued["currencySymbol"], !s.isEmpty, s != symbol { return }
        issued["currencySymbol"] = .string(symbol)
        if issued["digits"] == nil { issued["digits"] = .string(String(digits)) }
        if issued["currency"] == nil, !code.isEmpty { issued["currency"] = .string(code) }
        note["issued"] = .object(issued)
        notes[at] = .object(note)
        job["creditNotes"] = .array(notes)
    }

    /// A split's share that has no number yet. A note from before notes were
    /// numbered isn't carried: it prints CN-<job> as its paper always said.
    nonisolated static func carriedWithoutNumber(_ order: JSONValue, noteId: String) -> Bool {
        guard case .object(let o) = order, case .array(let notes)? = o["creditNotes"],
              case .object(let n)? = notes.first(where: { if case .object(let x) = $0, x["id"] == .string(noteId) { return true }; return false }),
              n["carried"] == .bool(true) else { return false }
        return creditNoteHasNoNumber(order, noteId: noteId)
    }

    nonisolated static func creditNoteHasNoNumber(_ order: JSONValue, noteId: String) -> Bool {
        guard case .object(let o) = order, case .array(let notes)? = o["creditNotes"],
              case .object(let n)? = notes.first(where: { if case .object(let x) = $0, x["id"] == .string(noteId) { return true }; return false })
        else { return false }
        if case .string(let s)? = n["number"], !s.isEmpty { return false }
        return true
    }

    /// The note has left the shop (shared as a PDF): stamped `sentAt`, once,
    /// so it is never renumbered (#3075's rule: a printed or sent note keeps
    /// its number; `renumberCreditNote` refuses it).
    func markCreditNoteSent(orderId: String, noteId: String, now: Date = Date()) {
        guard let book, mayReverseInvoices(settings) else { return }
        try? book.updateRecord(BookEdit(.creditNoteSent, orderId), collection: "printLog", id: orderId) { job in
            guard case .array(var notes)? = job["creditNotes"],
                  let at = notes.firstIndex(where: { if case .object(let x) = $0, x["id"] == .string(noteId) { return true }; return false }),
                  case .object(var note) = notes[at], note["sentAt"] == nil || note["sentAt"] == .null else { return }
            note["sentAt"] = .string(StoreWriter.iso(now))
            notes[at] = .object(note)
            job["creditNotes"] = .array(notes)
        }
        Task { await deliverPending() }
    }
}

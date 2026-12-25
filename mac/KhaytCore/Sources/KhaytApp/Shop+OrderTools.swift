import Foundation
import AppKit
import KhaytCore

/// The order tools the desktop had and this app did not: the whole order
/// editor, voiding an invoice, a credit note, a customer's RMA, a manual
/// reprint, and the job intake waiting list.
///
/// Every rule is a shared one — `lib/order-edit.js applyDetails`,
/// `lib/invoice-reversal.js`, `lib/reprint.js openRma` / `create`,
/// `lib/intake-queue.js` — so a record written here is the record the other
/// app writes, field for field. Here is only the write and the undo.
@MainActor
extension Shop {

    /// May this window void an invoice or credit one: what moving a job
    /// needs, and the invoicing area of the staff lock.
    var canReverseInvoices: Bool { canMoveJobs && lockAllows("invoicing", "edit") }

    /// The job is a quote, or has no invoice to take back.
    static func hasInvoice(_ job: Order) -> Bool {
        job.status != "quote" && job.status != "cancelled" && job.price > 0
    }

    // MARK: - The whole order editor

    /// Save the order editor. `fields` holds only what the shop changed
    /// (`OrderDetailsSheet.fields`); the rule leaves every other field alone.
    ///
    /// `customer`, when set, gives the job that customer first (`.some(nil)`
    /// takes the customer off) by `lib/order-edit.js changeCustomer` —
    /// Turki's rule of Nov 10: changeable until the invoice is submitted to
    /// ZATCA, voided, credited or paid; a job with no customer can always be
    /// given one. A refused change saves nothing, and says why.
    @discardableResult
    func editOrderDetails(_ id: Order.ID, fields: [String: JSONValue],
                          customer: String?? = .none, opened: [String: JSONValue]? = nil) async -> Bool {
        guard !fields.isEmpty || customer != nil else { return true }
        guard permitted("orders", "edit") else { return false }
        let reasons = Self.customerLockWords(words)
        let linesMoved = ListClash.sentence(.lines, words), tagsMoved = ListClash.sentence(.tags, words)
        return await writeToOneOrder(id, named: words.callIt("oe.title"), as: .person("orders", "edit")) { order, engine, root in
            if let opened, let now = Self.asObject(order) {
                let there = OrderDetailsSheet.lists(OrderDetailsSheet.opening(now))
                if let typed = fields["extraLines"],
                   ListClash.clashes(opened: opened["extraLines"], typed: typed, stored: there["extraLines"]) {
                    throw MoveRefused(sentence: linesMoved)
                }
                if let typed = fields["tags"], there["tags"] != opened["tags"], there["tags"] != typed {
                    throw MoveRefused(sentence: tagsMoved)
                }
            }
            var current = order
            var moved = false
            if case .some(let to) = customer {
                let change = try await engine.changeCustomer(
                    order: order, clientId: to, clients: Self.rows(root, "clients"),
                    settings: Self.settings(root), now: Date(), editId: Self.uid("edit"))
                if !change.ok {
                    if change.reason == "same" { /* nothing to do */ } else {
                        throw MoveRefused(sentence: reasons[change.reason ?? ""] ?? reasons["unknown"]!)
                    }
                } else {
                    current = change.order
                    moved = true
                }
            }
            guard !fields.isEmpty else { return OneOrderEdit(order: current) }
            let out = try await engine.editOrderDetails(
                order: current, fields: fields, settings: Self.settings(root), now: Date(),
                editId: Self.uid("edit"), priceId: Self.uid("edit"))
            return OneOrderEdit(order: out.changed || moved ? out.order : order)
        }
    }

    /// Why a job's customer cannot be changed, in the shop's words — keyed by
    /// `lib/order-edit.js`'s reasons.
    static func customerLockWords(_ words: Words) -> [String: String] {
        ["zatca": words.callIt("mac.job_customer_locked_zatca"),
         "voided": words.callIt("mac.job_customer_locked_voided"),
         "credited": words.callIt("mac.job_customer_locked_credited"),
         "paid": words.callIt("mac.job_customer_locked_paid"),
         "unknown": words.callIt("mac.job_customer_unknown"),
         "missing": words.callIt("mac.move_gone")]
    }

    /// Why this job's customer is locked, or nil — for the editor to say
    /// before the shop tries.
    func customerLock(_ id: Order.ID) async -> String? {
        guard let engine, let row = orderRow(id) else { return nil }
        return (try? await engine.customerLocked(row)) ?? nil
    }

    /// The raw record, as a dictionary — what the editors open on.
    func orderFields(_ id: Order.ID) -> [String: JSONValue] {
        orderRow(id).flatMap(Self.asObject) ?? [:]
    }

    // MARK: - Voiding an invoice

    /// What a void of this job could book as waste.
    func voidMaterial(_ id: Order.ID) async -> VoidMaterial? {
        guard let engine, let row = orderRow(id) else { return nil }
        return try? await engine.voidMaterial(row)
    }

    /// Void the job's invoice, and book its material as waste if asked.
    ///
    /// The job keeps its status: a void is about the invoice, not about where
    /// the work is. Every money figure in lib/ already leaves a voided job
    /// out, so this is the whole of what it takes.
    @discardableResult
    func voidInvoice(_ id: Order.ID, reason: String, logWaste: Bool) async -> Bool {
        moveProblem = nil
        guard permitted("invoicing", "edit") else { return false }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return false }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return false }
        let note = words.callIt("waste.voided_order")
        let refused = words.callIt("inv.already_voided")
        let gone = words.callIt("mac.move_gone")
        var undo: [ChangedRecord] = []
        let owes = Flag()
        let unreturned = GiftUnreturned()
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                owes.on = false
                unreturned.amount = 0
                undo = try await Self.applyVoid(&root, id: id, reason: reason, logWaste: logWaste,
                                                engine: engine, now: Date(), wasteId: Self.uid("W"),
                                                today: Self.localDay(), wasteNote: note,
                                                refused: refused, gone: gone, republish: owes,
                                                unreturned: unreturned)
            }
            registerMoveUndo(undo, named: words.callIt("inv.void_btn"))
            await load(source)
            sayGiftUnreturned(unreturned)
            // A voided invoice is asked for nothing: the page and its `due` must say so (#85).
            if owes.on { await republishPortalIfPublished(id) }
            return true
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
        return false
    }

    /// The void's write, on a book in memory — the job stamped and, when
    /// asked for, the waste row at the top of `wasteLog`. Returns the undo.
    static func applyVoid(_ root: inout [String: JSONValue], id: String, reason: String, logWaste: Bool,
                          engine: KhaytEngine, now: Date, wasteId: String, today: String,
                          wasteNote: String, refused: String, gone: String,
                          republish: Flag? = nil, unreturned: GiftUnreturned? = nil) async throws -> [ChangedRecord] {
        let orders = rows(root, "printLog")
        guard let target = orders.first(where: { recordId($0) == id }) else {
            throw MoveRefused(sentence: gone)
        }
        let out = try await engine.voidInvoice(target, reason: reason, now: now, logWaste: logWaste,
                                               wasteId: wasteId, today: today, wasteNote: wasteNote)
        guard out.ok else { throw MoveRefused(sentence: refused) }
        if out.republish == true { republish?.on = true }
        var undo: [ChangedRecord] = []
        // The gift-card money back to its cards, in this write (#3211): the job written once, with
        // what went back recorded on it.
        let job = restoreGiftCards(&root, job: out.order, now: now, today: today, unreturned: unreturned,
                                   settings: settings(root), into: &undo)
        write(&root, "printLog", changed: [job], before: orders, into: &undo)
        if let waste = out.waste, case .object(var row) = waste {
            StoreWriter.stamp(&row)
            var log = rows(root, "wasteLog")
            log.insert(.object(row), at: 0)
            root["wasteLog"] = .array(log)
            if let wid = recordId(.object(row)) {
                undo.append(ChangedRecord(collection: "wasteLog", id: wid, was: [:], kind: .created))
            }
        }
        sealUndo(&undo, in: root)
        return undo
    }

    // MARK: - Credit notes

    /// Issue a credit note, then show it to save or print.
    /// `seenRoom`: the "up to" the sheet showed; if the job moved since, nothing is issued (`cn.room_changed`).
    /// `seenPlaces`: the places it showed it at, so the rule judges it exactly, with no cent of grace.
    @discardableResult
    func issueCreditNote(_ id: Order.ID, amount: Double, reason: String, full: Bool = false,
                         seenRoom: Double? = nil, seenPlaces: Int? = nil) async -> Bool {
        moveProblem = nil
        guard permitted("invoicing", "edit") else { return false }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return false }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return false }
        let nothing = words.callIt("cn.nothing_left")
        let noAmount = words.callIt("cn.no_amount")
        let gone = words.callIt("mac.move_gone")
        let cur = creditCurrency(of: id)
        let roomChanged: (Double) -> String = { [words] now in
            words.callIt("cn.room_changed", ["amount": .string(Money.text(now, cur.code, digits: cur.places))])
        }
        var undo: [ChangedRecord] = []
        var issued: JSONValue?
        let owes = Flag()
        let unreturned = GiftUnreturned()
        // What this paper says about whom and what, frozen onto the note as
        // it is issued (#2977): the values it is printed with below.
        // With the invoice's seller VAT number and address (#3119): kept only
        // if the note is worked out in a tax (applyCredit decides, in the write).
        let snapshot = await creditNoteContext(id)?.snapshot(withSeller: true) ?? [:]
        let language = words.language
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                owes.on = false
                unreturned.amount = 0
                let out = try await Self.applyCredit(&root, id: id, amount: amount, reason: reason,
                                                     engine: engine, now: Date(), noteId: Self.creditNoteId(),
                                                     nothing: nothing, gone: gone, noAmount: noAmount, full: full,
                                                     seenRoom: seenRoom, seenPlaces: seenPlaces,
                                                     changed: roomChanged,
                                                     issued: snapshot, language: language, republish: owes,
                                                     unreturned: unreturned, today: Self.localDay())
                undo = out.undo
                issued = out.note
            }
            registerMoveUndo(undo, named: words.callIt("cn.title"))
            await load(source)
            sayGiftUnreturned(unreturned)
            // The job owes less cash: the page and its `due` follow (#85).
            if owes.on { await republishPortalIfPublished(id) }
            if let issued { await showCreditNote(id, note: issued) }
            return true
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
        return false
    }

    /// `'CN-' + Date.now().toString(36)`, the id the desktop gives a note.
    nonisolated static func creditNoteId(_ now: Date = Date()) -> String {
        "CN-" + String(Int(now.timeIntervalSince1970 * 1000), radix: 36)
    }

    /// The credit note's write, on a book in memory.
    static func applyCredit(_ root: inout [String: JSONValue], id: String, amount: Double, reason: String,
                            engine: KhaytEngine, now: Date, noteId: String,
                            nothing: String, gone: String, noAmount: String? = nil, full: Bool = false,
                            seenRoom: Double? = nil, seenPlaces: Int? = nil,
                            changed: ((Double) -> String)? = nil,
                            issued: [String: String]? = nil, language: String = "en",
                            republish: Flag? = nil, year: Int? = nil, unreturned: GiftUnreturned? = nil,
                            today: String? = nil)
        async throws -> (undo: [ChangedRecord], note: JSONValue?) {
        let orders = rows(root, "printLog")
        guard let target = orders.first(where: { recordId($0) == id }) else {
            throw MoveRefused(sentence: gone)
        }
        // The settings ON DISK, as the write sees them: the title and the
        // second language are decided from what the book says now.
        // NUMBERED (#3075): the next CN-{year}-{seq4} from the shop's counter,
        // past every number already in the book (two computers offline).
        let shopYear = year ?? Calendar.book.component(.year, from: now)
        // IN THE INVOICE'S TAX (#3119/#3132), as the desktop and the phone issue
        // it: what the note reverses is split in the tax the invoice was issued
        // in (its stamp), else today's, and stamped on the note. Only from
        // settings that are the shop's (`invoiceTaxOf`'s guard): from none, the
        // counters alone or settings seen LOST the note would be 0% for good, so
        // it is issued unstamped as before. A stamped invoice carries its own
        // tax whatever today's settings are (read natively); an unstamped one
        // is worked out in today's, read in the same crossing (`liveTax`).
        let live = settings(root)
        let tax = InvoiceTaxStamp.issuedTaxProfile(target)
        let liveTax = tax == nil && InvoiceTaxStamp.settingsAreTheShops(live)
        let taxed = tax != nil || liveTax
        // A note issued without a tax keeps no seller VAT number or address:
        // its paper is the total alone, and stays so.
        var kept = issued
        if !taxed { kept?["vatNumber"] = nil; kept?["shopAddress"] = nil }
        // `stampInvoice`: an invoice issued before stamps is stamped with the
        // tax this note is worked out in (held, not stamped, on lost settings),
        // so every later note and what is owed read one tax.
        let out = try await engine.creditNote(target, amount: amount, reason: reason, now: now, id: noteId,
                                              issued: kept, settings: ZatcaPaper.settings(live, for: target), language: language,
                                              counter: creditCounter(root), year: shopYear, book: orders,
                                              tax: tax, stampInvoice: true, liveTax: liveTax, full: full,
                                              seenRoom: seenRoom,
                                              // The customers ON DISK: a job with no currency of its
                                              // own is credited at its customer's places.
                                              clients: rows(root, "clients"), seenPlaces: seenPlaces)
        // What the sheet showed is no longer what is left (#3317, as the desktop and the phone): nothing
        // is issued, and the sentence names the room now, so a typed figure is never quietly held to it.
        if !out.ok, out.error == "changed" {
            throw MoveRefused(sentence: changed?(out.room ?? 0) ?? nothing)
        }
        // No amount (and not in full, #3292) is its own refusal: "nothing left" would say the job is credited.
        guard out.ok else { throw MoveRefused(sentence: out.error == "no_amount" ? (noAmount ?? nothing) : nothing) }
        if out.republish == true { republish?.on = true }
        // Whether the paper was issued with its ZATCA QR (`issued.zatcaQr`,
        // "1" or "0") is written by the shared rule now (#3172,
        // lib/invoice-reversal.js creditNote, handed the shop's settings in
        // the engine's crossing), so a reprint follows the paper given. This
        // used to be a Swift copy of the rule, which wrote a mark on LOST
        // settings too, where the rule leaves it unset as the desktop does.
        // The currency's code and decimals go beside the symbol; the shared rule keeps only the fields it knows.
        let issuedOrder = kept.flatMap { k in
            k["digits"].map { Self.keepingCurrency(out.order, noteId: noteId, symbol: k["currencySymbol"] ?? "",
                                                  code: k["currency"] ?? "", digits: $0) }
        } ?? out.order
        let note = Self.creditNote(in: issuedOrder, id: noteId) ?? out.note
        var undo: [ChangedRecord] = []
        // Credited in full (the note set `creditedAt`): the gift-card money goes back to its cards in
        // this write (#3211). A part credit leaves the job unreversed, and the rule gives nothing back.
        // `today`: the shop's day, from which a card that had expired is reopened (#3243).
        // A stamp without `untaxed` is a ZATCA paper from then on, so an invoice that was a plain one, no VAT
        // charged, says so in the desktop's word: its first credit note must not put the code on it.
        var credited = issuedOrder
        if JSSemantics.truthy(live["enableZatca"]), ZatcaPaper.chargesNoTax(live), !ZatcaPaper.prints(order: target, settings: live),
           case .object(let was) = target, was["invoiceTax"] == nil || was["invoiceTax"] == .null,
           case .object(var job) = credited, case .object(var stamp)? = job["invoiceTax"] {
            stamp["untaxed"] = .bool(true)
            job["invoiceTax"] = .object(stamp)
            credited = .object(job)
        }
        let written = restoreGiftCards(&root, job: credited, now: now, today: today ?? localDay(now),
                                       unreturned: unreturned, settings: live, into: &undo)
        write(&root, "printLog", changed: [written], before: orders, into: &undo)
        // The counter is written OUTSIDE the undo: Edit ▸ Undo takes the note
        // back but never its number, which may already be on a customer's paper.
        keepCreditCounter(&root, out.counter)
        return (undo, note)
    }

    /// The shop's credit-note counter as the book holds it (`cnNumNext`, `cnNumYear`).
    nonisolated static func creditCounter(_ root: [String: JSONValue]) -> [String: JSONValue] {
        var c: [String: JSONValue] = [:]
        let s = settings(root)
        for key in ["cnNumNext", "cnNumYear"] { if let v = s[key] { c[key] = v } }
        return c
    }

    /// The counter a rule moved, back into the book's settings. Nil: untouched.
    nonisolated static func keepCreditCounter(_ root: inout [String: JSONValue], _ counter: JSONValue?) {
        guard case .object(let c)? = counter else { return }
        var s = settings(root)
        for key in ["cnNumNext", "cnNumYear"] { if let v = c[key] { s[key] = v } }
        root["settings"] = .object(s)
    }

    /// The day a stored credit note was ISSUED (`issuedAt`, YYYY-MM-DD): what
    /// its paper is dated, on the day it is issued and on every reprint. The
    /// lib prefers `today` over the note's own day, and the Mac passed the day
    /// it was reprinted (#2954 read). Nil for a note without one.
    static func creditNoteDay(_ note: JSONValue) -> String? {
        guard case .object(let n) = note, case .string(let at)? = n["issuedAt"], at.count >= 10 else { return nil }
        // A timestamp is the shop's local day it was issued on, not UTC's.
        if let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(at))
            ?? (try? Date.ISO8601FormatStyle().parse(at)) {
            return localDay(date)
        }
        return String(at.prefix(10))
    }

    /// What a credit note says about whom and what, from the book as loaded:
    /// what it is printed with, and — on the day it is issued — what is
    /// frozen onto it (`snapshot`, `note.issued`).
    struct CreditNoteContext {
        var symbol: String, invoiceNumber: String, jobRef: String
        var clientName: String, clientSub: String, project: String, shopName: String
        /// The invoice's VAT number and seller address, AS ISSUED (#3119).
        var vatNumber: String = "", shopAddress: String = ""
        /// The settings the invoice is drawn with (`issuedSettings`), and its tax.
        var settings: [String: JSONValue] = [:]
        var tax: TaxProfile? = nil
        /// The symbol this app printed before it asked for the customer's currency too: the
        /// job's own, else the shop's. A note that kept no symbol is reprinted with it, so a
        /// paper already given does not change.
        var symbolAsBefore: String? = nil
        /// The decimals of `symbol`'s currency: a dinar's three, a yen's none.
        var places = 2
        /// The code of `symbol`'s currency.
        var code = ""

        /// `note.issued` as the desktop writes it, less what the shared rule
        /// adds itself (title, second language, invoice date). The symbol
        /// PLAIN: the rule escapes a snapshot's when it prints it.
        var snapshot: [String: String] { snapshot(withSeller: false) }

        /// The same, with the invoice's VAT number and address when the note
        /// is issued in a tax (`withSeller`), as the phone keeps them.
        func snapshot(withSeller: Bool) -> [String: String] {
            var s = ["clientName": clientName, "clientSub": clientSub, "invoiceNumber": invoiceNumber,
                     "jobRef": jobRef, "currencySymbol": symbol, "currency": code, "digits": String(places),
                     "project": project, "shopName": shopName]
            if withSeller { s["vatNumber"] = vatNumber; s["shopAddress"] = shopAddress }
            return s.filter { !$0.value.isEmpty }
        }
    }

    func creditNoteContext(_ id: Order.ID) async -> CreditNoteContext? {
        guard let row = orderRow(id), let job = orders.first(where: { $0.id == id }) else { return nil }
        let table = Invoice.currencyTable(self)
        let symbolOf = { (code: String) -> String in
            if case .object(let entry)? = table[code], case .string(let s)? = entry["symbol"] { return s }
            return code
        }
        let code = jobMoneyCode(job)
        let symbol = symbolOf(code)
        var invoiceNumber = job.reference
        if case .number(let n)? = await invoiceNumbering(of: row) { invoiceNumber = n }
        let client = job.clientId.flatMap { cid in clients.first { $0.id == cid } }
        let sub = [client?.phone ?? "", client?.email ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let name = Self.creditNoteClientName(nameEn: client?.nameEn, nameAr: client?.nameAr, project: job.project,
                                             language: words.language, walkIn: words.callIt("inv.walk_in"))
        // The invoice's seller AS ISSUED (#3119): its stamp's name, VAT number
        // and address over today's, as `Invoice.ingredients` draws the invoice.
        // A note that kept no mark of its own prints the code only where its invoice does (`ZatcaPaper`);
        // one that kept it is drawn as it was given (`creditNoteDocument`).
        let live = ZatcaPaper.settings(settingsDict, for: row)
        let issued = InvoiceTaxStamp.issuedSettings(order: row, settings: live) ?? live
        let seller = await Self.shopName(from: issued, engine: engine, language: words.language) ?? shopName
        // The address as the invoice prints it (`Invoice.ingredients`).
        let address = ShopFields.value("addr", issued)
        let vat = (Self.plainString(issued["vat"]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return CreditNoteContext(symbol: symbol, invoiceNumber: invoiceNumber, jobRef: job.reference,
                                 clientName: name, clientSub: sub, project: job.project, shopName: seller,
                                 vatNumber: vat, shopAddress: address.trimmingCharacters(in: .whitespacesAndNewlines),
                                 settings: issued,
                                 // The stamp's, read natively; else today's, as loaded.
                                 tax: InvoiceTaxStamp.issuedTaxProfile(row) ?? taxProfile,
                                 symbolAsBefore: symbolOf(job.currency.isEmpty ? currency : job.currency),
                                 places: CurrencyDigits.minor(code), code: code)
    }

    /// Build the credit note's document and open it. `reprint`: "Print
    /// again", so a note issued before snapshots says it is printed from
    /// current details (#2977). A note WITH one prints what it said then.
    func showCreditNote(_ id: Order.ID, note given: JSONValue, reprint: Bool = false) async {
        // A CARRIED note (a split's share) takes its number at its first print
        // (`ensureCreditNoteNumber`, #3075), written with the shop's counter;
        // any other note is printed as it is: one from before notes were
        // numbered keeps "CN-<job id>". A carried one that got no number opens
        // nothing, and `moveProblem` says why: it used to open as "CN-<job
        // id>", also when another computer had numbered it meanwhile.
        let noteId = Self.asObject(given).flatMap { Self.plainString($0["id"]) } ?? ""
        var note = given
        // THE BOOK'S NOTE, not the window's: another computer may have given it another number
        // since this window read the book, and the one in the book is the one that prints.
        if let build = source.build, !noteId.isEmpty {
            let url = build.storeURL
            let held = await BookWork.run {
                Shop.readBook(url).map { Shop.rows($0, "printLog").first { Shop.recordId($0) == id } }
            }
            if let held {
                guard let row = held, let now = Self.creditNote(in: row, id: noteId) else {
                    await load(source)
                    moveProblem = words.callIt(held == nil ? "mac.move_gone" : "mac.cn_gone"); return
                }
                if row != orderRow(id) { await load(source) }
                note = now
            }
        }
        if Self.awaitsNumber(note) {
            // Not numbered, not printed: a paper without its number would leave the shop, and the
            // next print would say another.
            guard let numbered = await numberCarriedCreditNote(id, noteId: noteId) else {
                if moveProblem == nil { moveProblem = words.callIt("mac.no_document") }
                return
            }
            note = numbered
        }
        guard let engine, let row = orderRow(id), let job = orders.first(where: { $0.id == id }),
              let c = await creditNoteContext(id) else { return }
        guard let doc = await creditNoteDocument(row: row, note: note, context: c, engine: engine,
                                                 reprint: reprint) else {
            moveProblem = words.callIt("mac.no_document"); return
        }
        creditPaper = CreditPaperRequest(document: doc, number: CreditNotes.number(jobId: job.id, note: note),
                                         project: job.project, jobId: id, noteId: noteId)
    }

    /// A credit note's paper (#3119/#3132), as the desktop and the phone print
    /// it: what it reverses in the invoice's tax, the seller's VAT number and
    /// address as issued, and its ZATCA QR (Phase 1). The shared rule decides
    /// in the one call that draws it (`facts`): a note without a stamp lib
    /// reads prints as it was given (the total alone, no VAT number, no QR),
    /// and a QR that cannot be filled is refused like the invoice's. The QR's
    /// pixels are CoreImage's (`Invoice.qrImage`), drawn into the marker.
    func creditNoteDocument(row: JSONValue, note: JSONValue, context c: CreditNoteContext,
                            engine: KhaytEngine, reprint: Bool) async -> InvoiceDocument? {
        // The seller the note KEPT at issue, else the invoice's as issued.
        var kept: [String: JSONValue] = [:]
        var hasSnapshot = false
        var note = note
        var keptSymbol = "", digits = 2, keptCode = ""
        if case .object(var n) = note, case .object(let k)? = n["issued"] {
            keptSymbol = Self.plainString(k["currencySymbol"]) ?? ""
            digits = Self.keptDigits(k)
            // The code it kept; a note with its decimals but no code: today's, if that is still
            // the currency its symbol says.
            if k["digits"] != nil {
                keptCode = Self.plainString(k["currency"]) ?? ""
                if keptCode.isEmpty, keptSymbol == c.symbol { keptCode = c.code }
            }
            if k.keys.allSatisfy({ ["currencySymbol", "digits", "currency"].contains($0) }) {
                // Only the currency was kept (a carried note's first print): the rest is as
                // for a note without a snapshot, and its reprint says so.
                n["issued"] = nil
                note = .object(n)
            } else { kept = k; hasSnapshot = true }
        }
        let seller = Self.plainString(kept["shopName"]).flatMap { $0.isEmpty ? nil : $0 } ?? c.shopName
        // A note that kept its symbol prints that one; one from before keeps what it was printed with.
        let symbol = keptSymbol.isEmpty ? (c.symbolAsBefore ?? c.symbol) : keptSymbol
        // A note with NO snapshot (issued before #2977) was printed with the
        // shop's name of the day, and the Mac printed today's: its reprint
        // keeps that name, as the phone's does, not the stamped invoice's
        // (Fable on #3146). A note with one prints what it kept.
        let vatNumber = Self.plainString(kept["vatNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? c.vatNumber
        // Whether the note was issued with its QR (`zatcaQr`): a reprint follows
        // the paper given, not today's switch; a note from before the mark
        // follows today's.
        var qrSettings = c.settings
        if kept["zatcaQr"] == .string("1") { qrSettings["enableZatca"] = .bool(true) }
        let ask = CreditNoteFactsAsk(sellerName: seller, vatNumber: vatNumber, qrSettings: qrSettings,
                                     noQr: kept["zatcaQr"] == .string("0"))
        // The shared paper reads the note's decimals from the job, and does not know the
        // customer: a job that names no currency is given the one this note was issued in.
        // A note that kept no decimals: the shared rule decides by its day (`noteFromBeforePlaces`).
        var row = row
        if !keptCode.isEmpty, case .object(var job) = row,
           (Self.plainString(job["currency"]) ?? "").isEmpty {
            job["currency"] = .string(keptCode)
            row = .object(job)
        }
        guard var doc = try? await engine.creditNoteHtml(
            order: row, note: note, settings: c.settings, language: words.language,
            shopName: hasSnapshot ? c.shopName : shopName, currencySymbol: symbol,
            invoiceNumber: c.invoiceNumber,
            jobRef: c.jobRef, clientName: c.clientName,
            clientSub: c.clientSub, today: Self.creditNoteDay(note) ?? Self.localDay(), reprint: reprint,
            tax: c.tax, digits: digits, vatNumber: c.vatNumber, shopAddress: c.shopAddress, facts: ask,
            clients: clientRows) else { return nil }
        guard doc.html.contains(CreditNotePrint.qrMarker) else { return doc }
        var image = ""
        if let f = doc.creditNote?.qr.fields,
           let img = await Invoice.zatcaQrTag(engine: engine, sellerName: f.sellerName, vatNumber: f.vatNumber,
                                              timestamp: f.timestamp, total: f.total, vatAmount: f.vatAmount) {
            image = img
        } else {
            // The code could not be drawn: said where it goes, as the invoice says it.
            image = "<div style=\"font-size:11px;color:#b91c1c;padding:18px 8px;line-height:1.5;\"><strong>"
                + Self.htmlEscaped(words.callIt("inv.qr_not_compliant")) + "</strong><br>"
                + Self.htmlEscaped(words.callIt("inv.qr_failed")) + "</div>"
        }
        let facts = doc.creditNote
        doc = InvoiceDocument(html: doc.html.replacingOccurrences(of: CreditNotePrint.qrMarker, with: image),
                              arabicNumerals: doc.arabicNumerals, selector: doc.selector)
        doc.creditNote = facts
        return doc
    }

    /// Text for HTML: `&`, `<`, `>` and `"`.
    nonisolated static func htmlEscaped(_ t: String) -> String {
        t.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    /// The note with the currency its paper names, kept together: `issued.currencySymbol`,
    /// `issued.currency` (its code) and `issued.digits` (text, "3" for a dinar). A note that kept another symbol is left alone.
    nonisolated static func keepingCurrency(_ order: JSONValue, noteId: String, symbol: String, code: String, digits: String) -> JSONValue {
        guard !symbol.isEmpty, case .object(var o) = order, case .array(var notes)? = o["creditNotes"],
              let i = notes.firstIndex(where: { recordId($0) == noteId }), case .object(var note) = notes[i] else { return order }
        var issued: [String: JSONValue] = [:]
        if case .object(let kept)? = note["issued"] { issued = kept }
        if let had = plainString(issued["currencySymbol"]), !had.isEmpty, had != symbol { return order }
        issued["currencySymbol"] = .string(symbol)
        if issued["currency"] == nil, !code.isEmpty { issued["currency"] = .string(code) }
        if issued["digits"] == nil { issued["digits"] = .string(digits) }
        note["issued"] = .object(issued)
        notes[i] = .object(note)
        o["creditNotes"] = .array(notes)
        return .object(o)
    }

    /// The decimals a note was issued with. None kept: two, as every paper before then, so a
    /// reprint stays the paper the customer has.
    nonisolated static func keptDigits(_ issued: [String: JSONValue]) -> Int {
        guard case .string(let s)? = issued["digits"], let d = Int(s), (0...4).contains(d) else { return 2 }
        return d
    }

    /// Number a carried credit note in the book (`ensureCreditNoteNumber`),
    /// keeping the counter. → the note as the book holds it now, with the
    /// number it was given here or by another computer; nil when it has none,
    /// and `moveProblem` says why.
    func numberCarriedCreditNote(_ id: Order.ID, noteId: String) async -> JSONValue? {
        moveProblem = nil
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return nil }
        guard !noteId.isEmpty else { return nil }
        // Its first print: the currency it names is kept, in the same write, as the phone
        // does, so every reprint says the same. When it can't be told no number is written either:
        // a numbered note is never asked again.
        guard let context = await creditNoteContext(id), !context.symbol.isEmpty else { return nil }
        let symbol = context.symbol, code = context.code, digits = String(context.places)
        let year = Calendar.book.component(.year, from: Date())
        let numbered: JSONValue?
        do {
            // lock: system — a number the tax sequence owes a paper about to be printed.
            // Off the main actor: the rule is native now, so nothing in it awaits.
            numbered = try await StoreWriter.updateOffMain(build) { root -> JSONValue? in
                let orders = Self.rows(root, "printLog")
                guard let target = orders.first(where: { Self.recordId($0) == id }) else { return nil }
                // Native (KhaytCore `CreditNotes`): no engine hop, the same rule.
                let out = CreditNotes.ensure(order: target, noteId: noteId, counter: Self.creditCounter(root),
                                             year: year, book: orders)
                if out.refused == "counter" { throw CreditCounterUnreadable() }
                guard out.ok else { return nil }
                // Numbered since it was shown (by another computer): that one is printed.
                guard out.counter != nil else { return Self.creditNote(in: target, id: noteId) }
                let order = Self.keepingCurrency(out.order, noteId: noteId, symbol: symbol, code: code, digits: digits)
                guard case .object(let job) = order else { return nil }
                StoreWriter.changeRecord(&root, collection: "printLog", id: id) { $0 = job }
                Self.keepCreditCounter(&root, out.counter)
                return Self.creditNote(in: order, id: noteId)
            }
            await load(source)
        } catch {
            let why = error is CreditCounterUnreadable ? words.callIt("mac.cn_counter_unreadable") : self.said(error)
            // Read again: the book may hold its number all the same.
            await load(source)
            if let row = orderRow(id), let now = Self.creditNote(in: row, id: noteId), Self.hasOwnNumber(now) {
                return now
            }
            moveProblem = why
            return nil
        }
        guard let numbered, Self.hasOwnNumber(numbered) else {
            moveProblem = words.callIt(orderRow(id) == nil ? "mac.move_gone" : "mac.cn_gone")
            return nil
        }
        return numbered
    }

    /// "New number" for one credit note two computers both issued
    /// (`renumberCreditNote`, #3075). Refused for a note that has left the
    /// shop; the owner corrects that one with a new credit note instead. No
    /// undo: taking it back would free a number for reuse. → the new number.
    func renumberCreditNote(_ id: Order.ID, noteId: String) async -> String? {
        guard canMoveJobs, permitted("invoicing", "edit"), let build = source.build,
              !noteId.isEmpty else { return nil }
        let thisYear = Calendar.book.component(.year, from: Date())
        let given: String?
        do {
            // Off the main actor: the rule is native now, so nothing in it awaits.
            given = try await StoreWriter.updateOffMain(build) { root -> String? in
                let orders = Self.rows(root, "printLog")
                guard let target = orders.first(where: { Self.recordId($0) == id }) else { return nil }
                // Native (KhaytCore `CreditNotes`): no engine hop, the same rule.
                let out = CreditNotes.renumber(order: target, noteId: noteId, counter: Self.creditCounter(root),
                                               book: orders, thisYear: thisYear)
                if out.refused == "counter" { throw CreditCounterUnreadable() }
                guard out.ok, let number = out.number, case .object(let job) = out.order else { return nil }
                StoreWriter.changeRecord(&root, collection: "printLog", id: id) { $0 = job }
                Self.keepCreditCounter(&root, out.counter)
                return number
            }
            await load(source)
        } catch {
            moveProblem = error is CreditCounterUnreadable ? words.callIt("mac.cn_counter_unreadable") : self.said(error)
            return nil
        }
        return given
    }

    /// Whether a note carries a number of its own (`CreditNotes.number`).
    nonisolated static func hasOwnNumber(_ note: JSONValue) -> Bool {
        guard case .object(let n) = note else { return false }
        return !(plainString(n["number"]) ?? "").isEmpty
    }

    /// A carried note (a split's share) that has not been given its number yet.
    nonisolated static func awaitsNumber(_ note: JSONValue) -> Bool {
        guard case .object(let n) = note else { return false }
        return n["carried"] == .bool(true) && !hasOwnNumber(note)
    }

    /// One credit note of a job, by its id.
    nonisolated static func creditNote(in order: JSONValue, id: String) -> JSONValue? {
        guard case .object(let o) = order, case .array(let notes)? = o["creditNotes"] else { return nil }
        return notes.first { n in
            if case .object(let x) = n, case .string(let nid)? = x["id"] { return nid == id }
            return false
        }
    }

    /// The note has LEFT the shop (saved as a PDF, shared, emailed): stamped
    /// `printedAt` (or `sentAt`) so it is never renumbered; a duplicate is
    /// then corrected by a new credit note (#3075). Once: a later print keeps
    /// the first stamp.
    func markCreditNoteOut(_ id: Order.ID, noteId: String, key: String = "printedAt") async {
        guard let build = source.build, !noteId.isEmpty else { return }
        let at = ISO8601DateFormatter().string(from: Date())
        // lock: system — a fact about a paper that has gone to the customer.
        let wrote = (try? await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: id) { r in
            guard case .array(var notes)? = r["creditNotes"] else { return false }
            var changed = false
            for i in notes.indices {
                guard case .object(var n) = notes[i], n["id"] == .string(noteId), n[key] == nil else { continue }
                n[key] = .string(at)
                notes[i] = .object(n)
                changed = true
            }
            if changed { r["creditNotes"] = .array(notes) }
            return changed
        }) ?? false
        if wrote { await load(source) }
    }

    /// Who the credit note is FOR, as the desktop picks it
    /// (`lib/invoice-reversal.js`: clientName || project || walk-in): the
    /// linked customer's name in the paper's language, then the other one;
    /// else the job's name; else "walk-in". It passed the job's name always,
    /// so a customer-facing paper named the JOB as the client (iPhone lane,
    /// Dec 1). Never the record's id.
    nonisolated static func creditNoteClientName(nameEn: String?, nameAr: String?, project: String,
                                                 language: String, walkIn: String) -> String {
        let en = (nameEn ?? "").trimmingCharacters(in: .whitespaces)
        let ar = (nameAr ?? "").trimmingCharacters(in: .whitespaces)
        let client = language == "ar" ? (ar.isEmpty ? en : ar) : (en.isEmpty ? ar : en)
        if !client.isEmpty { return client }
        let job = project.trimmingCharacters(in: .whitespaces)
        return job.isEmpty ? walkIn : job
    }

    /// A credit note on screen.
    struct CreditPaperRequest: Identifiable {
        let id = UUID()
        let document: InvoiceDocument
        let number: String
        let project: String
        /// The job and the note, so saving the paper stamps it out (#3075).
        var jobId: String = ""
        var noteId: String = ""
    }

    // MARK: - What happened to a job

    /// A job's stage timeline and edit history, on screen. `edits` picks
    /// which of the two the sheet opens on.
    struct HistoryRequest: Identifiable {
        let id: Order.ID
        let project: String
        var edits = false
    }

    func jobEdits(_ id: Order.ID) async -> [OrderEditEntry] {
        guard let engine, let row = orderRow(id) else { return [] }
        return (try? await engine.editLog(row)) ?? []
    }

    func timeline(_ id: Order.ID) async -> OrderTimeline? {
        guard let engine, let row = orderRow(id) else { return nil }
        return try? await engine.orderTimeline(row, now: Date())
    }

    /// The word for a tracked field in the edit history.
    static func historyFieldKey(_ field: String) -> String? {
        switch field {
        case "dueDate": "doc.due"
        case "discountPct": "oe.discount_pct"
        case "shippingCost": "oe.shipping"
        case "priority", "priorityLevel": "oe.priority"
        case "price": "common.total"
        case "project": "mac.job"
        case "clientId", "client": "mac.customer"
        default: nil
        }
    }

    // MARK: - A customer came back (RMA), and reprints

    /// The shop's warranty, in days (`settings.qc.warrantyDays`), or nil.
    var warrantyDays: Double? {
        guard case .object(let qc)? = settingsDict["qc"] else { return nil }
        return Self.plainNumber(qc["warrantyDays"])
    }

    /// Whether the job is still in its warranty window.
    func withinWarranty(_ job: Order) async -> Bool {
        guard let engine else { return false }
        return (try? await engine.withinWarranty(deliveredAt: job.deliveredAt, warrantyDays: warrantyDays,
                                                 now: Date())) ?? false
    }

    /// Record a customer-reported defect. A reprint resolution makes the
    /// linked replacement in the same write, as the desktop does — free to
    /// the customer within warranty — and goes to it. A refund opens the
    /// credit note, which is how money goes back on a job.
    func openRma(_ id: Order.ID, reason: String, resolution: String, withinWarranty within: Bool) async {
        moveProblem = nil
        guard permitted("orders", "edit") else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return }
        let gone = words.callIt("mac.move_gone")
        // Who is at THIS Mac, never the book's `activeOperatorId` (the other
        // app's sign-in, on another computer).
        let who = actorHere?.id
        var made = ReprintDone()
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                made = try await Self.applyRma(&root, id: id, reason: reason, resolution: resolution,
                                               within: within, reportedBy: who, engine: engine,
                                               now: Date(), gone: gone)
            }
            await load(source)
            if let new = made.id { goToJob(new) }
            else if made.waits { askReprintPrice(id, for: "rma") }
            else if resolution == "refund", let job = orders.first(where: { $0.id == id }) {
                pendingCredit = PendingHold(id: id, project: job.project)
            }
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
    }

    /// The reprint a write made; or none, and the parts a billable one has no cost for,
    /// or the currency nobody has a rate for.
    struct ReprintDone: Equatable {
        var id: String?
        var uncosted: [String] = []
        var noRate: String? = nil
        var waits: Bool { !uncosted.isEmpty || noRate != nil }
    }

    /// Why a billable reprint needs a typed price, in words; nil when it does not.
    func reprintWaitsText(uncosted: [String], noRate: String?) -> String? {
        if let noRate { return words.callIt("mac.reprint_no_rate", ["currency": .string(noRate)]) }
        guard !uncosted.isEmpty else { return nil }
        return words.callIt("mac.reprint_no_cost", ["parts": .string(uncosted.joined(separator: ", "))])
    }

    /// What it is for is saved and only the reprint waits: its sheet, for a price.
    func askReprintPrice(_ id: Order.ID, for why: String) {
        guard let job = orders.first(where: { $0.id == id }) else { return }
        pendingReprint = PendingHold(id: id, project: job.project, reprintFor: why)
    }

    /// The parts of a reprint the shop pays for that have no cost, by name: it is made all the same.
    func shopReprintUncosted(_ job: Order) -> [String] {
        guard job.reprintOf != nil, let row = orderRow(job.id), case .object(let o) = row,
              o["reprintCost"] == .string("shop"), case .array(let parts)? = o["parts"] else { return [] }
        return PartFigures.uncosted(parts)
    }

    /// The parts a billable reprint of this job has no cost for, or the currency it has no rate for. The rule is asked again
    /// inside the write, so a failure here only means the sheet does not say it first.
    func reprintBlocked(_ id: Order.ID) async -> (uncosted: [String], noRate: String?) {
        guard let engine, let row = orderRow(id) else { return ([], nil) }
        return (try? await engine.reprintBlocked(row, settings: settingsDict, inventory: inventoryRows,
                                                 consumables: consumableRows)) ?? ([], nil)
    }

    /// The RMA's write, on a book in memory. A report whose billable reprint waits for a
    /// price is written all the same.
    static func applyRma(_ root: inout [String: JSONValue], id: String, reason: String, resolution: String,
                         within: Bool, reportedBy: String?, engine: KhaytEngine, now: Date,
                         gone: String) async throws -> ReprintDone {
        var orders = rows(root, "printLog")
        guard let i = orders.firstIndex(where: { recordId($0) == id }) else { throw MoveRefused(sentence: gone) }
        let out = try await engine.openRma(orders[i], reason: reason, resolution: resolution,
                                           withinWarranty: within, reportedBy: reportedBy, now: now)
        var undo: [ChangedRecord] = []
        write(&root, "printLog", changed: [out.order], before: orders, into: &undo)
        guard let cost = out.reprintCost else { return ReprintDone() }
        orders = rows(root, "printLog")
        return try await linkReprint(&root, of: id, orders: orders, reason: "rma", cost: cost,
                                     engine: engine, now: now)
    }

    /// A manual reprint — the same work again, as a new linked job.
    /// `cost` is `billable` (the desktop's default: the customer pays) or
    /// `shop`. Goes to the new job, where its price can be changed. `price`: one typed
    /// for it, in the job's currency. `why`: what it is for (`PendingHold.reprintFor`).
    func reprintJob(_ id: Order.ID, cost: String, price: Double? = nil, why: String? = nil) async {
        moveProblem = nil
        guard permitted("orders", "create") else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return }
        let gone = words.callIt("mac.move_gone")
        var made = ReprintDone()
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let orders = Self.rows(root, "printLog")
                guard orders.contains(where: { Self.recordId($0) == id }) else { throw MoveRefused(sentence: gone) }
                made = try await Self.linkReprint(&root, of: id, orders: orders, reason: why ?? "manual",
                                                  cost: cost == "shop" ? "shop" : "billable", price: price,
                                                  engine: engine, now: Date())
            }
            await load(source)
            if let new = made.id { goToJob(new) }
            if made.id == nil, let why = reprintWaitsText(uncosted: made.uncosted, noRate: made.noRate) { moveProblem = why }
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
    }

    /// The linked reprint through `lib/reprint.js create`, written into the
    /// book with the settings it advanced (the invoice counter).
    static func linkReprint(_ root: inout [String: JSONValue], of id: String, orders: [JSONValue],
                            reason: String, cost: String, price: Double? = nil, engine: KhaytEngine,
                            now: Date) async throws -> ReprintDone {
        guard let answer = try await engine.linkedReprint(
            of: id, printLog: orders, settings: settings(root), now: now,
            tokens: (tracking: randomBytes(16), quoteApproval: randomBytes(16)),
            inventory: rows(root, "inventory"), consumables: rows(root, "consumables"),
            clients: rows(root, "clients"), reason: reason, cost: cost, price: price,
            partIdBase: uid("PRT")) else { return ReprintDone() }
        guard case .made(let made) = answer else {
            if case .uncosted(let parts) = answer { return ReprintDone(uncosted: parts) }
            if case .noRate(let code) = answer { return ReprintDone(noRate: code) }
            return ReprintDone()
        }
        root["printLog"] = .array(made.printLog.map { row in
            guard case .object(var o) = row, let rid = recordId(row),
                  rid == recordId(made.order) || rid == id else { return row }
            StoreWriter.stamp(&o)
            return .object(o)
        })
        root["settings"] = .object(made.settings)
        return ReprintDone(id: plainString(asObject(made.order)?["id"]))
    }

    // MARK: - The job intake waiting list

    /// The enquiries as the list shows them: declined left out, the most
    /// urgent first.
    func intakeShown() async -> [JSONValue] {
        guard let engine else { return [] }
        return (try? await engine.intakeVisible(intakeRows)) ?? []
    }

    /// The badge: enquiries still wanting an answer.
    var intakeOpenCount: Int {
        intakeRows.filter {
            guard case .string(let s)? = Self.asObject($0)?["status"] else { return false }
            return s == "active" || s == "reminded"
        }.count
    }

    func intakeFunnel() async -> IntakeFunnel? {
        try? await engine?.intakeFunnel(list: intakeRows, history: intakeHistoryRows)
    }

    /// The request's fields as they are written: one nobody changed since the sheet opened (`opened`) is taken
    /// from the book as it is now, which another device may have changed. `lib/intake-queue.js` writes all seven.
    static func intakeFields(_ typed: [String: JSONValue], opened: [String: JSONValue]?,
                             stored: [String: JSONValue]?) -> [String: JSONValue] {
        guard let opened, let stored else { return typed }
        let current = IntakeSheet.fields(stored).record
        var out = typed
        for (key, value) in typed where opened[key] == value { out[key] = current[key] ?? value }
        return out
    }

    /// Add an enquiry (`id` nil) or save changes to one. Returns what to say
    /// when it could not be saved, or nil.
    func saveIntake(_ id: String?, fields: [String: JSONValue], opened: [String: JSONValue]? = nil) async -> String? {
        let gate = id == nil ? "create" : "edit"
        let required = words.callIt("waiting.project_required")
        let gone = words.callIt("mac.record_gone")
        return await writeIntake(named: words.callIt(id == nil ? "waiting.add" : "waiting.edit"),
                                 action: gate) { root, engine in
            let list = Self.rows(root, "waitingList")
            let stored = id.flatMap { wanted in list.first { Self.recordId($0) == wanted } }.flatMap(Self.asObject)
            let now = Self.intakeFields(fields, opened: opened, stored: stored)
            let out = try await engine.intakeSave(list: list, fields: now,
                                                  id: id, newId: Self.uid("WAIT"), now: Date())
            guard out.ok, let list = out.list else {
                throw MoveRefused(sentence: out.error == "project_required" ? required : gone)
            }
            return Self.writeIntakeLists(&root, list: list, history: nil)
        }
    }

    /// The customer was reminded on WhatsApp: WhatsApp opens on `phone` with
    /// `text` typed in, and the enquiry is marked reminded. Returns what to
    /// say when WhatsApp could not be opened.
    func remindIntake(_ id: String, phone: String, text: String) async -> String? {
        guard let engine else { return words.callIt("mac.move_no_engine") }
        guard lockAllows("orders", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard let chat = try? await engine.whatsAppChat(phone: phone, text: text),
              chat.ok, let url = URL(string: chat.link) else {
            let why = (try? await engine.whatsAppChat(phone: phone, text: ""))?.reason ?? "no_phone"
            return whatsAppReason(why)
        }
        NSWorkspace.shared.open(url)
        return await writeIntake(named: words.callIt("waiting.remind"), action: "edit") { root, engine in
            let list = try await engine.intakeReminded(list: Self.rows(root, "waitingList"), id: id, now: Date())
            return Self.writeIntakeLists(&root, list: list, history: nil)
        }
    }

    func declineIntake(_ id: String) async {
        _ = await writeIntake(named: words.callIt("waiting.decline"), action: "edit") { root, engine in
            let list = try await engine.intakeDeclined(list: Self.rows(root, "waitingList"), id: id)
            return Self.writeIntakeLists(&root, list: list, history: nil)
        }
    }

    func deleteIntake(_ id: String) async {
        _ = await writeIntake(named: words.callIt("common.delete"), action: "delete") { root, _ in
            let list = Self.rows(root, "waitingList").filter { Self.recordId($0) != id }
            return Self.writeIntakeLists(&root, list: list, history: nil)
        }
    }

    /// Turn an enquiry into a quote: it leaves the list for the history as
    /// converted, the customer it names is found or added, and the job sheet
    /// opens on it — as a quote, with what the enquiry said as its note.
    func promoteIntake(_ id: String) async {
        guard canMoveJobs else { moveProblem = words.callIt("mac.move_sample"); return }
        var promoted: IntakePromoted?
        let gone = words.callIt("mac.move_gone")
        let problem = await writeIntake(named: words.callIt("waiting.promote"), action: "create") { root, engine in
            guard let out = try await engine.intakePromote(
                list: Self.rows(root, "waitingList"), history: Self.rows(root, "waitingListHistory"),
                clients: Self.rows(root, "clients"), id: id, newClientId: Self.uid("CLI"), now: Date()) else {
                throw MoveRefused(sentence: gone)
            }
            promoted = out
            var undo = Self.writeIntakeLists(&root, list: out.list, history: out.history)
            if case .object(var client)? = out.createdClient, let cid = Self.recordId(.object(client)) {
                StoreWriter.stamp(&client)
                var book = Self.rows(root, "clients")
                book.append(.object(client))
                root["clients"] = .array(book)
                undo.append(ChangedRecord(collection: "clients", id: cid, was: [:], kind: .created))
            }
            return undo
        }
        if let problem { moveProblem = problem; return }
        guard let promoted else { return }
        showingIntake = false
        let project = Self.plainString(Self.asObject(promoted.item)?["project"]) ?? ""
        var carried: [String: JSONValue] = [:]
        if !promoted.note.isEmpty { carried["notes"] = .string(promoted.note) }
        takeJob(JobFromModel(project: String(project.prefix(120)), parts: [], margin: defaultMargin,
                             asQuote: true, clientId: promoted.clientId, carried: carried))
    }

    /// One write to the waiting list. Returns what to say when it was
    /// refused, or nil when it landed.
    private func writeIntake(named actionName: String, action: String,
                             change: @escaping (inout [String: JSONValue], KhaytEngine) async throws -> [ChangedRecord])
    async -> String? {
        moveProblem = nil
        guard permitted("orders", action) else { return moveProblem }
        guard let build = source.build else { return words.callIt("mac.move_sample") }
        guard let engine else { return words.callIt("mac.move_no_engine") }
        var undo: [ChangedRecord] = []
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                undo = try await change(&root, engine)
            }
            registerMoveUndo(undo, named: actionName)
            await load(source)
            return nil
        } catch let refusal as MoveRefused {
            return refusal.sentence
        } catch {
            return self.said(error)
        }
    }

    /// Put the waiting list (and its history, when given) back, stamping only
    /// the rows that changed and recording each as edited, created or
    /// deleted for the undo.
    nonisolated static func writeIntakeLists(_ root: inout [String: JSONValue], list: [JSONValue],
                                             history: [JSONValue]?) -> [ChangedRecord] {
        var undo: [ChangedRecord] = []
        func put(_ collection: String, _ next: [JSONValue]) {
            let before = rows(root, collection)
            var was: [String: (Int, [String: JSONValue])] = [:]
            for (i, row) in before.enumerated() {
                if let id = recordId(row), case .object(let o) = row { was[id] = (i, o) }
            }
            var out: [JSONValue] = []
            var seen = Set<String>()
            for row in next {
                guard let id = recordId(row), case .object(var now) = row else { out.append(row); continue }
                seen.insert(id)
                if let (_, old) = was[id] {
                    if now != old {
                        StoreWriter.stamp(&now)
                        undo.append(ChangedRecord(collection: collection, id: id, was: old, now: now))
                    }
                } else {
                    StoreWriter.stamp(&now)
                    undo.append(ChangedRecord(collection: collection, id: id, was: [:], now: now, kind: .created))
                }
                out.append(.object(now))
            }
            for (id, (at, old)) in was where !seen.contains(id) {
                undo.append(ChangedRecord(collection: collection, id: id, was: old, kind: .deleted, at: at))
            }
            root[collection] = .array(out)
        }
        put("waitingList", list)
        if let history { put("waitingListHistory", history) }
        return undo
    }
}

/// The credit note counter, or a number already in the book, is no figure to count on from:
/// the note got no number.
struct CreditCounterUnreadable: Error {}

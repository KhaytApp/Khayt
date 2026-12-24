import SwiftUI
import AppKit
import KhaytCore

/// ── THE MONEY CARD'S INVOICE BLOCK (Figma page 31, Dec 3) ────────────────
///
/// Parity with the desktop's job page (Khayt file page 208:151): under the
/// money, the job's invoice and what can be done with it.
///
///   A  invoiced     INVOICE <number> · issued <day>; Print, PDF, and Email
///                   when the customer has an address; Credit note… and Void
///                   invoice… on a line of their own, never beside Print.
///   B  credited     every issued credit note, CN-<job> · <day> · −amount,
///                   with Print again — the note AS ISSUED, from the note the
///                   book holds (`creditNoteHtml`), never rebuilt from today.
///   C  voided       INVOICE <number> · VOID; Print and PDF (the paper says
///                   VOID); nothing offered again.
///
/// The dialogs are the ones the Mac already has (`VoidInvoiceSheet`,
/// `CreditNoteSheet`); `lib/invoice-reversal.js` decides. The reversals are
/// not shown to a role without invoicing (`canReverseInvoices`). No block on
/// a quote: a quote's paper is a quotation.
struct InvoiceBlock: View {
    @Bindable var shop: Shop
    let job: Order
    /// Print / Save PDF / Email and the reversals. Off on the job page, whose
    /// bar has them in its Invoice menu (C4); the headline and each credit
    /// note's Print again stay.
    var actions = true
    @State private var room: Shop.CreditRoom?

    private var w: Words { shop.words }

    var body: some View {
        if job.status != "quote", Shop.hasInvoice(job) {
            VStack(alignment: .leading, spacing: 6) {
                Divider()
                // Not the monospaced font: the system monospaced face has no Arabic, so «فاتورة» and «صدرت»
                // rendered with their letters standing apart (UI review Dec 13, O5). Digits stay even.
                Text(headline)
                    .font(TypeScale.caption()).monospacedDigit()
                    .foregroundStyle(.secondary)
                if actions { HStack(spacing: 14) {
                    Button(w.callIt("common.print")) { shop.showInvoice(job.id) }
                    Button(w.callIt("mac.save_pdf")) { Task { await shop.saveInvoicePdf(job.id) } }
                    if !job.voided, shop.customerEmail(of: job) != nil {
                        Button(w.callIt("mac.inv_email")) { Task { await shop.emailInvoice(job.id) } }
                    }
                }
                .buttonStyle(.link)
                .font(TypeScale.body()) }
                ForEach(Array(notes.enumerated()), id: \.offset) { i, note in
                    HStack(spacing: 8) {
                        Text(noteLine(note, number: i + 1)).font(TypeScale.caption()).monospacedDigit()
                        Spacer(minLength: 6)
                        Button(w.callIt("mac.inv_print_again")) { Task { await shop.showCreditNote(job.id, note: note, reprint: true) } }
                            .buttonStyle(.link)
                            .font(TypeScale.caption())
                    }
                }
                ForEach(Array(undoneNotes.enumerated()), id: \.offset) { _, line in
                    Text(line).font(TypeScale.caption()).monospacedDigit().foregroundStyle(.secondary)
                }
                // On a line of their own, and only for a role that may take an
                // invoice back. A voided job is offered nothing again.
                if actions, !job.voided, shop.canReverseInvoices {
                    HStack(spacing: 14) {
                        if !job.credited {
                            Button(creditLabel) {
                                shop.pendingCredit = Shop.PendingHold(id: job.id, project: job.project)
                            }
                        }
                        Button(w.callIt("inv.void_btn") + "\u{2026}", role: .destructive) {
                            shop.pendingVoid = Shop.PendingHold(id: job.id, project: job.project)
                        }
                        .foregroundStyle(Khayt.late)
                    }
                    .buttonStyle(.link)
                    .font(TypeScale.body())
                }
            }
            .task(id: "\(job.id)|\(notes.count)|\(job.voided)") {
                room = await shop.creditRoom(of: job.id)
            }
        }
    }

    /// INVOICE <number> · issued <day>, or · VOID.
    private var headline: String {
        let number = job.invoiceNumber ?? job.reference
        let label = w.callIt("doc.invoice").uppercased()
        if job.voided { return "\(label)  \(number) · \(w.callIt("mac.inv_void_stamp"))" }
        guard let day = JobPage.dayText(job.paperDay, words: w) else { return "\(label)  \(number)" }
        return "\(label)  \(number) · " + w.callIt("mac.inv_issued", ["day": .string(day)])
    }

    /// The credit notes the book holds on this job, as issued.
    private var notes: [JSONValue] {
        guard case .object(let row)? = shop.orderRow(job.id), case .array(let list)? = row["creditNotes"] else { return [] }
        return list
    }

    /// The notes taken back by an undo: their numbers stay used, so they stay listed.
    private var undoneNotes: [String] {
        guard case .object(let row)? = shop.orderRow(job.id) else { return [] }
        let cur = shop.creditCurrency(of: job.id)
        return CreditNotesUndone.rows(row[CreditNotesUndone.key]).compactMap { n in
            guard let number = Shop.plainString(n["number"]), !number.isEmpty else { return nil }
            let code = Shop.plainString(n["currency"]).flatMap { $0.wholeMatch(of: /[A-Z]{3}/) == nil ? nil : $0 }
            let amount = "\u{2212}" + Money.text(Shop.plainNumber(n["amount"]) ?? 0, code ?? cur.code,
                                                 digits: code.map(CurrencyDigits.minor) ?? cur.places)
            return [number, JobPage.dayText(Shop.plainString(n["at"]), words: w) ?? "", amount, w.callIt("jp.cn_cancelled")]
                .filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }

    /// One issued note: its number · its day · −amount. A note issued since
    /// #3075 has its own CN-{year}-{seq4}; an older one prints CN-<job>, and
    /// the #n tells those apart here.
    private func noteLine(_ note: JSONValue, number n: Int) -> String {
        guard case .object(let o) = note else { return "" }
        var issued: String?
        if case .string(let at)? = o["issuedAt"] { issued = at }
        let day = JobPage.dayText(issued, words: w) ?? ""
        var amount = 0.0
        if case .number(let a)? = o["amount"] { amount = a }
        // Its own number (`creditNoteNumber`, #3075); a note from before
        // notes were numbered prints CN-<job>, so #n still tells those apart.
        let own = CreditNotes.number(jobId: job.id, note: note)
        // A split's share without its number yet gets one at its first print: the job's own
        // "CN-<job>" is no number of its (Fable's read, Dec 24).
        let number = Shop.awaitsNumber(note) ? w.callIt("jp.cn_no_number")
            : own == "CN-" + job.id ? own + " #" + w.numeral(n) : own
        // At the note's own places: a KWD note of 1.234 is not 1.23 here.
        // And in the currency it was issued in, which it keeps: the job's may have changed since.
        var cur = shop.creditCurrency(of: job.id)
        if case .object(let issued)? = o["issued"], case .string(let own)? = issued["currency"],
           own.wholeMatch(of: /[A-Z]{3}/) != nil {
            cur = (own, CurrencyDigits.minor(own))
        }
        let minus = "\u{2212}" + Money.text(amount, cur.code, digits: cur.places)
        return [number, day, minus].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var creditLabel: String {
        let title = w.callIt("cn.title") + "\u{2026}"
        guard let room, room.any else { return title }
        return w.callIt("mac.inv_credit_up_to", ["title": .string(title), "amount": .string(room.text(room.room))])
    }
}

extension Shop {
    /// A stored order whose invoice is voided, or credited in full — `!!voidedAt
    /// || !!creditedAt`, as `Order.voided` and `lib/order-payment.js statusOf`
    /// read it.
    nonisolated static func invoiceVoided(_ order: JSONValue) -> Bool {
        guard case .object(let o) = order else { return false }
        func truthy(_ v: JSONValue?) -> Bool {
            switch v {
            case .none, .some(.null): return false
            case .some(.bool(let b)): return b
            case .some(.number(let n)): return n != 0 && !n.isNaN
            case .some(.string(let s)): return !s.isEmpty
            default: return true
            }
        }
        return truthy(o["voidedAt"]) || truthy(o["creditedAt"])
    }

    /// What is left to credit on a job, in the currency and at the places a
    /// note on it is typed, shown and judged at (a KWD job's fils, whole yen).
    struct CreditRoom: Equatable {
        var room: Double
        var code: String
        var places: Int
        /// One unit at those places: the least a note can be for.
        var unit: Double { pow(10, -Double(places)) }
        /// There is something left to credit.
        var any: Bool { room >= unit - 1e-9 }
        @MainActor func text(_ amount: Double) -> String { Money.text(amount, code, digits: places) }
    }

    /// The currency a job is in — its own, else its customer's, else the
    /// shop's — and that currency's places. One answer, so the mark and the
    /// digits beside it never disagree.
    func creditCurrency(of id: Order.ID) -> (code: String, places: Int) {
        guard let row = orderRow(id) else { return (currency, CurrencyDigits.minor(currency)) }
        let code = PortalPaymentQuestion.jobCurrency(row, settings: settingsDict, clients: clientRows)
        return (code, CurrencyDigits.minor(code))
    }

    /// What is left to credit on a job (`lib/invoice-reversal.js creditRoom`),
    /// read with the shop's settings and customers: without them a job with no
    /// currency of its own is read in the shop's, and a KWD customer's 1.234
    /// was offered as 1.23.
    func creditRoom(of id: Order.ID) async -> CreditRoom? {
        guard let engine, let row = orderRow(id) else { return nil }
        let cur = creditCurrency(of: id)
        guard let room = try? await engine.creditRoom(row, settings: settingsDict, clients: clientRows) else { return nil }
        return CreditRoom(room: room, code: cur.code, places: cur.places)
    }

    /// The customer's email address, when the job has a customer with one.
    func customerEmail(of job: Order) -> String? {
        guard let cid = job.clientId, let email = clients.first(where: { $0.id == cid })?.email,
              !email.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return email
    }

    /// The invoice as a PDF, saved where the shop chooses.
    func saveInvoicePdf(_ id: Order.ID) async {
        // lock: system — writes a copy of a document to a folder the person picks in a save panel; the book is untouched, as Print is
        guard let url = await invoicePdfForSharing(id) else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = url.lastPathComponent
        panel.allowedContentTypes = [.pdf]
        guard panel.runModal() == .OK, let target = panel.url else { return }
        // The temporary copy goes once it is saved (or not).
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        do {
            if FileManager.default.fileExists(atPath: target.path) { try FileManager.default.removeItem(at: target) }
            try FileManager.default.copyItem(at: url, to: target)
        } catch {
            moveProblem = said(error)
        }
    }

    /// The invoice in a new email to the customer, with the PDF attached —
    /// the system's own Mail compose window; nothing is sent until the shop
    /// sends it there.
    func emailInvoice(_ id: Order.ID) async {
        guard let job = orders.first(where: { $0.id == id }), let to = customerEmail(of: job),
              let url = await invoicePdfForSharing(id) else { return }
        // No mail app set up: said, not a silent nothing.
        guard let mail = NSSharingService(named: .composeEmail), mail.canPerform(withItems: [url]) else {
            moveProblem = words.callIt("mac.inv_no_mail")
            return
        }
        // The attachment is the temporary PDF, which Mail reads when it
        // composes; the system's temporary folder clears it later. Removing it
        // here could take it away before Mail has it.
        mail.recipients = [to]
        mail.subject = words.callIt("doc.invoice") + " " + (job.invoiceNumber ?? job.reference)
        mail.perform(withItems: [url])
    }
}

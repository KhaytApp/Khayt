import SwiftUI
import KhaytCore
import KhaytWebSave

/// The orders a storefront has already sent, and what the shelf can answer.
///
/// The Integrations screen has always handed a shop the address to paste into
/// Shopify, Salla, Zid, WooCommerce, Etsy or Medusa. The orders those send
/// arrive in Khayt Cloud's intake queue and this app never asked for one — so
/// the Mac could tell a storefront where to post its orders and could not show
/// the shop a single one that had.
///
/// It is on the catalogue because that is where the shelf is. The question an
/// online order raises — *do I already have this made?* — is the catalogue's
/// question, and the answer is in the row above.
struct OnlineOrdersSheet: View {
    @Bindable var shop: Shop
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SheetFrame(width: 520) {
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("mac.online_orders")).font(TypeScale.title())
                Text(shop.words.callIt("mac.online_orders_hint"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let problem = shop.onlineProblem ?? shop.webStoreAutoProblem {
                Text(problem).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // GOOD NEWS IS NOT A WARNING: what an import did, and the quote it
            // made — the card it came from has just left the list.
            if let made = shop.onlineMade {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle").foregroundStyle(Khayt.done)
                    Text(shop.words.callIt("mac.qfe_made", [
                        "job": .string(Figure.isolated(made.jobId)),
                        "name": .string(made.customer.isEmpty ? "—" : Figure.isolated(made.customer))]))
                        .font(TypeScale.caption())
                    Spacer()
                    Button(shop.words.callIt("mac.qfe_open_job")) { shop.openOnlineMade() }
                        .controlSize(.small)
                }
            }
            if let notice = shop.onlineNotice {
                Text(notice).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if shop.onlineBusy && shop.onlineOrders.isEmpty {
                ProgressView().controlSize(.small)
            } else if shop.onlineOrders.isEmpty {
                // The empty state a shop sees most days, and the one nobody
                // designs: nothing is wrong, the storefront simply has not
                // sent anything since the last look.
                Text(shop.words.callIt("mac.online_none"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
            } else {
                ForEach(shop.onlineOrders) { order in
                    OnlineOrderCard(shop: shop, order: order)
                    if order.id != shop.onlineOrders.last?.id { Divider() }
                }
            }

            // ── WHICH ORDERS BECAME WHICH JOBS ─────────────────────────────
            //
            // A paid web-store order is recorded by itself and leaves the
            // queue above, so without this the shop would see it vanish and
            // have to go looking. Read from the book, so it survives a restart
            // and shows what another Mac recorded as well.
            let jobs = shop.webStoreJobs()
            if !jobs.isEmpty {
                Divider().padding(.vertical, 4)
                Text(shop.words.callIt("mac.webstore_became_jobs")).font(TypeScale.caption(weight: .medium))
                ForEach(jobs) { job in
                    WebStoreJobRow(shop: shop, job: job,
                                   isNew: shop.webStoreArrived.contains { $0.jobId == job.jobId })
                }
            }
            if let said = shop.webStoreStatusSaid {
                Text(said).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } footer: {
            HStack {
                Button(shop.words.callIt("mac.online_refresh")) {
                    Task { await shop.readOnlineOrders() }
                }
                .disabled(shop.onlineBusy)
                Spacer()
                Button(shop.words.callIt("common.close")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
        }
        .task { await shop.readOnlineOrders() }
    }
}

/// One web-store order that became a job: the store's reference, the job it
/// became, and where that job has got to.
private struct WebStoreJobRow: View {
    let shop: Shop
    let job: Shop.WebStoreJob
    /// Arrived since the notice was last dismissed.
    let isNew: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            // A reference and a job number are identifiers, not words: kept
            // left-to-right inside an Arabic line so `#1042` does not read
            // back to front.
            Text(Figure.isolated(job.reference)).font(TypeScale.figure(.caption))
                .foregroundStyle(.secondary)
            Image(systemName: "arrow.forward").font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                .flipsForRightToLeftLayoutDirection(true)
            Text(Figure.isolated(job.jobId)).font(TypeScale.figure(.caption))
            if !job.customer.isEmpty {
                Text(job.customer).font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 6)
            if isNew {
                Text(shop.words.callIt("mac.webstore_new")).font(TypeScale.caption(weight: .semibold))
                    .foregroundStyle(Khayt.brand)
            }
            if let stage = job.stage {
                Text(shop.words.callIt(stage.key)).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            if job.needsPrice {
                Text(shop.words.callIt("job.price_tbd")).font(TypeScale.caption())
                    .foregroundStyle(Khayt.attention)
            } else if job.paid {
                Text(shop.words.callIt("mac.webstore_paid")).font(TypeScale.caption())
                    .foregroundStyle(Khayt.done)
            }
        }
    }
}

/// One incoming order, read against the shelf.
private struct OnlineOrderCard: View {
    @Bindable var shop: Shop
    let order: Shop.OnlineOrder
    @State private var confirmingDelete = false
    @State private var confirmingWithoutFile = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(order.title).font(TypeScale.body(weight: .medium)).lineLimit(1)
                Spacer()
                // ONLY WHEN THE TITLE DOES NOT ALREADY SAY IT. khayt-cloud
                // titles a storefront order "Salla order — SL-2291", so the
                // chip printed the word Salla a second time on every row; a
                // hand-typed customer request has no platform in its title and
                // still needs one.
                if let chip = platformChip {
                    Text(chip).font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                }
            }
            if !order.customer.isEmpty {
                Text(order.customer).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            // THE VISITOR'S MODEL, from the quote form: what it is, and how
            // long the cloud keeps it. Imported with the request; after the
            // date the request comes in without it.
            if let file = order.item.file {
                QuoteFormFileRow(shop: shop, file: file)
            }

            // ── LINE BY LINE, BECAUSE THAT IS THE DECISION ───────────────
            //
            // A summary ("2 from stock") hides the only thing worth checking:
            // WHICH line came off WHICH shelf, and which line this app could
            // not place at all. An unplaced line is shown as unplaced rather
            // than folded into the total, because a deduction is invisible
            // once made — the number it leaves looks exactly like a number
            // somebody counted.
            if order.item.isQuoteForm {
                QuoteRequestDetails(shop: shop, order: order)
            } else {
            ForEach(order.lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    // ISOLATED, because `×` is a neutral character and a
                    // digit is a weak one: in an Arabic paragraph the pair
                    // reorders and the quantity reads back to front. The same
                    // bidi rule that drew `+966 50…` as `…05 669+`.
                    Text(Figure.isolated("\(line.qty)×")).font(TypeScale.figure(.caption))
                        .foregroundStyle(Khayt.faint)
                        .frame(width: 28, alignment: .trailing)
                    Text(line.name).font(TypeScale.body()).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(reading(line)).font(TypeScale.caption())
                        .foregroundStyle(line.unmatched ? Khayt.attention : .secondary)
                }
                // What the customer chose. The storefront's own words, so
                // they are shown as sent rather than translated.
                if !line.options.isEmpty {
                    Text(verbatim: line.optionText).font(TypeScale.caption()).foregroundStyle(.secondary)
                        .padding(.leading, 36)
                }
            }
            }

            // WHY THIS ONE IS WAITING. A paid web-store order becomes a job by
            // itself; anything still here was left for a person on purpose,
            // and the card says which reason rather than leaving the shop to
            // wonder why the others went and this did not.
            if let key = waitingKey {
                Text(shop.words.callIt(key))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // ── THE BUTTON IS IN THE FLOW, NOT OVER IT ───────────────────
            //
            // Laid as an overlay on the card's bottom-trailing corner, it was
            // drawn straight THROUGH the last line's reading: "Record the
            // sale" and "2 off the shelf" on the same pixels, both unreadable.
            // Nothing in the source says so — it took the photograph.
            HStack {
                if order.item.isQuoteForm {
                    Button(shop.words.callIt("mac.qfe_delete"), role: .destructive) { confirmingDelete = true }
                        .disabled(shop.onlineBusy || !shop.canMoveJobs)
                        .controlSize(.small)
                }
                Spacer()
                // The cloud lost a file it should still have: the shop may
                // take the request with a note instead, once told what goes.
                if order.item.file != nil, shop.quoteFilesMissing.contains(order.id) {
                    Button(shop.words.callIt("mac.qfe_import_without_file")) { confirmingWithoutFile = true }
                        .disabled(shop.onlineBusy || !shop.canMoveJobs)
                        .controlSize(.small)
                }
                record
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 6)
        .confirmationDialog(
            shop.words.callIt("mac.qfe_without_file_q"),
            isPresented: $confirmingWithoutFile, titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.qfe_import_without_file")) {
                Task { await shop.recordOnlineOrder(order, withoutFile: true) }
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        } message: {
            Text(shop.words.callIt("mac.qfe_without_file_why"))
        }
        .confirmationDialog(
            shop.words.callIt("mac.qfe_delete_q", ["name": .string(Figure.isolated(order.customer.isEmpty ? order.title : order.customer))]),
            isPresented: $confirmingDelete, titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.qfe_delete_confirm"), role: .destructive) {
                Task { await shop.deleteOnlineRequest(order) }
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        } message: {
            Text(order.item.file.map { shop.words.callIt("mac.qfe_delete_why_file", ["file": .string($0.name)]) }
                 ?? shop.words.callIt("mac.qfe_delete_why"))
        }
    }

    /// Why this order was not made into a job by itself, as a key — nil for a
    /// typed request, which was never going to be, and needs no explaining.
    private var waitingKey: String? {
        guard let decision = order.decision, !decision.auto else { return nil }
        if let said = StoreNotes.key(for: order.item.payload) { return said }
        switch decision.reason {
        case "payment_unknown": return "mac.webstore_wait_payment_unknown"
        case "no_reference": return "mac.webstore_wait_no_reference"
        default: return nil
        }
    }

    /// The platform's name, when the title has not already said it.
    private var platformChip: String? {
        guard !order.source.isEmpty else { return nil }
        if order.item.isQuoteForm { return shop.words.callIt("mac.qfe_chip") }
        let name = order.source.capitalized
        return order.title.localizedCaseInsensitiveContains(name) ? nil : name
    }

    /// What this line does to the shelf, in words.
    private func reading(_ line: Shop.OnlineOrder.Line) -> String {
        if line.unmatched { return shop.words.callIt("mac.online_unmatched") }
        if line.toPrint == 0 {
            return shop.words.callIt("mac.online_off_shelf",
                                     ["n": .number(Double(line.fromShelf))])
        }
        if line.fromShelf == 0 { return shop.words.callIt("mac.online_to_print") }
        return shop.words.callIt("mac.online_part",
                                 ["shelf": .number(Double(line.fromShelf)),
                                  "print": .number(Double(line.toPrint))])
    }

    /// One button, and its WORDS change with what the order turns out to be.
    ///
    /// An order the shelf answers in full is a sale that is already finished;
    /// one with printing left in it goes into the queue. Calling both "Import"
    /// would leave a shop to work out which happened by looking afterwards.
    @ViewBuilder private var record: some View {
        Button(order.item.isQuoteForm ? shop.words.callIt("mac.qfe_import")
               : order.allFromShelf
               ? shop.words.callIt("mac.online_record_sale")
               : shop.words.callIt("mac.online_add_to_queue")) {
            Task { await shop.recordOnlineOrder(order) }
        }
        .disabled(shop.onlineBusy || !shop.canMoveJobs)
        .controlSize(.small)
    }
}

/// What a quote-form request needs before it is imported: how many, the
/// visitor's words, how to reach them, their link, and what the form showed.
/// A storefront order's line-by-line shelf reading means nothing here — a
/// custom model is never "in your catalogue".
private struct QuoteRequestDetails: View {
    let shop: Shop
    let order: Shop.OnlineOrder

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let qty = order.lines.first?.qty, qty > 1 {
                Text(shop.words.callIt("mac.qfe_qty", ["n": .number(Double(qty))])).font(TypeScale.caption())
            }
            if let notes = order.item.text("description"), !notes.isEmpty {
                // The visitor's own words, shown as sent.
                Text(verbatim: notes).font(TypeScale.body()).lineLimit(4)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let contact = order.item.text("contact"), !contact.isEmpty {
                Label { Text(verbatim: contact).textSelection(.enabled) } icon: { Image(systemName: "person") }
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .environment(\.layoutDirection, .leftToRight)
            }
            if let link = order.item.text("link"), let url = URL(string: link),
               ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
                Link(destination: url) {
                    Label { Text(verbatim: link).lineLimit(1).truncationMode(.middle) } icon: { Image(systemName: "link") }
                }
                .font(TypeScale.caption())
                // A model site's page: whoever downloads it is bound by its
                // licence, and a print of a NonCommercial or personal-use
                // model may not be sold — the quote is that sale.
                let site = WebSave.Site.of(host: url.host())
                if site != .web {
                    Label(shop.words.callIt("mac.qfe_link_licence", ["site": .string(site.displayName)]),
                          systemImage: "exclamationmark.shield")
                        .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let shown = QuoteFormFile.Shown(order.item.payload) {
                Text(shown.note(shop.words)).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A quote-form request's file: name, size, and until when the cloud keeps it.
private struct QuoteFormFileRow: View {
    let shop: Shop
    let file: QuoteFormFile.Meta

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "cube").font(TypeScale.caption()).foregroundStyle(.secondary)
            Text(verbatim: file.name).font(TypeScale.caption()).lineLimit(1).truncationMode(.middle)
            if file.bytes >= 0 {
                Text(Figure.isolated(Format.fileSize(Int64(file.bytes)))).font(TypeScale.caption())
                    .foregroundStyle(.secondary).monospacedDigit()
            }
            Spacer(minLength: 6)
            if let until = file.expiresAt {
                Text(until < Date()
                     ? shop.words.callIt("mac.qfe_file_gone")
                     : shop.words.callIt("mac.qfe_file_until", [
                         "day": .string(shop.words.say(until, Date.FormatStyle(date: .abbreviated, time: .shortened)))]))
                    .font(TypeScale.caption()).foregroundStyle(until < Date() ? Khayt.attention : .secondary)
            }
        }
    }
}

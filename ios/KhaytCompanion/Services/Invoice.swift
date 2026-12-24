import Foundation
import CoreImage
import CoreImage.CIFilterBuiltins
import UIKit
import KhaytCore

/// A job's invoice, from the book the phone keeps — the Mac's `Invoice.swift`
/// on the shop floor.
///
/// The document is `lib/invoice-document.js` through KhaytCore
/// (`KhaytEngine.invoiceHtml`), so the phone cannot hand a customer a
/// different paper from the one the Mac or the PC prints for the same job.
/// What is assembled here is what the Mac assembles: the tax split by the
/// shop's own rule, the ZATCA QR's pixels (the PAYLOAD is shared), and the
/// shop's name and fields.
///
/// ── THE PHONE NEVER NUMBERS AN INVOICE ─────────────────────────────────────
///
/// An accepted quote is owed an invoice number, and `ensureInvoiceNumber`
/// takes it from a counter in the settings — a read-modify-write that is only
/// safe inside the store's own write on the newest book. The phone's copy can
/// be stale, and sync merges whole records, so two devices numbering offline
/// would print one number twice. A job still owed a number is refused here
/// with where to go; the Mac or the PC numbers it the first time it draws the
/// invoice, and the phone prints that number from then on.
enum InvoiceBuild {
    case paper(InvoiceDocument, filename: String)
    case refused(InvoiceRefusal)
}

enum InvoiceRefusal: Equatable {
    /// Not in the phone's copy of the book.
    case missing
    /// Still a quote, or one waiting for the customer: not an invoice yet.
    case quote
    /// A cancelled job is never invoiced.
    case cancelled
    /// Owed a number the Mac or the PC has not given yet: an accepted quote,
    /// or a job this phone made (InvoiceOwner). Never shared or printed so.
    case notNumbered
    /// The shared document could not be built.
    case failed
    /// A proforma is for priced work accepted and not yet finished.
    case noProforma
    /// Nobody has set its price yet: a paper would say 0.
    case priceToSet
    /// A carried credit note that could not be given its number just now.
    case creditNotNumbered

    var message: String {
        switch self {
        case .missing: return L10n.tr("invoice.refused.missing")
        case .quote: return L10n.tr("invoice.refused.quote")
        case .cancelled: return L10n.tr("invoice.refused.cancelled")
        case .notNumbered: return L10n.tr("invoice.refused.not_numbered")
        case .failed: return L10n.tr("invoice.refused.failed")
        case .noProforma: return L10n.tr("proforma.refused")
        case .priceToSet: return L10n.tr("job.price_not_set")
        case .creditNotNumbered: return L10n.tr("reversal.credit.not_numbered")
        }
    }
}

/// An invoice as the page shows it, with what the shop is told above it.
struct InvoiceShown {
    let build: InvoiceBuild
    /// The QR is on this paper and could not be saved on the job.
    var qrNotKept = false
    /// No QR: the job's customer is not on this phone.
    var customerMissing = false

    /// For the shop, never on the paper: that goes to the customer.
    var warning: String? {
        if customerMissing { return L10n.tr("invoice.qr_customer_missing") }
        return qrNotKept ? L10n.tr("invoice.qr_not_kept") : nil
    }
}

/// The tax QR an invoice was drawn with, to be written on its job as
/// `invoiceQr`, and the job it was worked out from.
struct InvoiceQrKeep: Sendable {
    let order: [String: JSONValue]
    let qr: JSONValue

    /// A QR, not the reason there is none.
    var isQr: Bool { if case .object(let o) = qr, case .string? = o["text"] { return true } else { return false } }

    /// Written only while the job is still the one it was worked out from (its
    /// `rev` and stamp aside). False: it changed meanwhile, another device's
    /// QR arriving included, and nothing was written: the paper is drawn again.
    func write(to book: CompanionBook) throws -> Bool {
        guard case .string(let id)? = order["id"] else { return true }
        var after = order
        after["invoiceQr"] = qr
        return try CloudSync.writeUnchanged(from: order, to: after, id: id, book: book, as: BookEdit(.invoiceQr, id))
    }
}

extension BookReader {

    /// The invoice for `orderId`, in `language` — or why there is none.
    ///
    /// `proforma`: the same paper as a request for payment before the work is
    /// invoiced (`proforma` in `lib/invoice-document.js`, as the Mac's
    /// `Invoice.html(for:shop:proforma:)`): titled and watermarked as one, no
    /// ZATCA QR, the job's own id for a number — and never numbered, so the
    /// phone's no-numbering rule is not in its way.
    func invoice(orderId: String, language: String, proforma: Bool = false,
                 milestone: String? = nil) async throws -> InvoiceBuild {
        try await drawnInvoice(orderId: orderId, language: language, proforma: proforma, milestone: milestone).build
    }

    /// The same, with the tax QR to keep on the job when there is one to keep:
    /// a reader writes nothing itself.
    func drawnInvoice(orderId: String, language: String, proforma: Bool = false,
                      milestone: String? = nil) async throws -> (build: InvoiceBuild, keep: InvoiceQrKeep?, customerMissing: Bool) {
        var keep: InvoiceQrKeep?, customerMissing = false
        let build = try await assembleInvoice(orderId: orderId, language: language, proforma: proforma,
                                              milestone: milestone, keep: &keep, customerMissing: &customerMissing)
        return (build, keep, customerMissing)
    }

    private func assembleInvoice(orderId: String, language: String, proforma: Bool, milestone: String?,
                                 keep: inout InvoiceQrKeep?, customerMissing: inout Bool) async throws -> InvoiceBuild {
        let store = try wholeBook()
        var orders: [JSONValue] = []
        if case .array(let rows)? = store["printLog"] { orders = rows }
        guard let row = orders.first(where: {
            if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
            return false
        }), case .object(let order) = row else { return .refused(.missing) }

        // One milestone's proforma (parity 5a): the same paper at that part's
        // amount, as the Mac hands it (`milestone` in lib/invoice-document.js).
        var part: Milestone?
        if let milestone {
            guard proforma, let found = Milestones.read(row).first(where: { $0.id == milestone }) else {
                return .refused(.missing)
            }
            part = found
        }
        if proforma {
            if PriceToSet.isNeeded(order) { return .refused(.priceToSet) }
            guard Self.offersProforma(order) else { return .refused(.noProforma) }
        } else if let refusal = Self.invoiceRefusal(order) { return .refused(refusal) }
        // After the above: a quote or a cancelled job is told that first.
        if PriceToSet.isNeeded(order) { return .refused(.priceToSet) }

        var settings = Self.settings(store)
        let engine = try sharedEngine()
        // The counter is the Mac's — see the type's note.
        let number: String
        if proforma {
            // The number a person reads, as lib/invoice-document.js prints it:
            // the job number, not the id's random tag.
            number = Self.text(order["jobNumber"]).flatMap { $0.isEmpty ? nil : $0 } ?? orderId
        } else {
            if try await engine.invoiceNumberOwed(order: row, settings: settings) { return .refused(.notNumbered) }
            number = try await engine.documentNumber(order: row, settings: settings)
        }

        // The ZATCA code and its title only where this invoice has them, by the
        // Mac's rule: a book that never stored the switch gets it from the Mac,
        // and an invoice given out before that prints without the code again.
        // A proforma is not issued.
        settings = ZatcaPaper.settings(settings, for: proforma ? .object([:]) : row)

        // AN ISSUED INVOICE IS DRAWN AS ISSUED (#3120), as the Mac draws it
        // (`Invoice.ingredients`): the tax, the VAT number and the seller
        // stamped on the job when its number was given (`order.invoiceTax`),
        // laid over today's settings, so a reprint after the shop changed its
        // rate, mode, VAT number or name says what the customer's copy says.
        // Every ingredient below reads them: the split, the seller, the ZATCA
        // readiness and QR, the summary. A proforma is not issued, and a job
        // with no usable stamp draws live.
        if !proforma, let issued = InvoiceTaxStamp.issuedSettings(order: row, settings: settings) {
            settings = issued
        }

        let price = Self.number(order["price"])
        let profile = try? await engine.taxProfile(settings: settings)
        let registered = profile?.isRegistered == true
        let split: TaxSplit? = registered ? try? await engine.computeTax(price, profile: profile!) : nil

        // THE MOMENT, not the day: ZATCA's tag 3 is the invoice's date and
        // time, so the order's own stamp when it has one, as the Mac passes it.
        var stamp = Self.text(order["date"])
        if let ts = Self.text(order["timestamp"]), !ts.isEmpty { stamp = ts }

        let sellerName = await Self.shopName(settings, engine: engine, language: language)
        let fields = ShopFields.document(settings)

        // The loyalty badge is worked out from what the customer has spent,
        // and a phone holding the newest 200 jobs would understate it. No
        // badge is honest; a lower one printed on a customer's paper is not.
        if !holdsAll("printLog") { settings["loyaltyEnabled"] = .bool(false) }

        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }

        let subtotal = split?.subtotal ?? price
        let taxTotal = split?.taxTotal ?? 0
        var qrSvg = ""
        var qrProblem: String?
        if !proforma, case .bool(true)? = settings["enableZatca"] {
            let words = (try? await engine.translations(language: language)) ?? [:]
            // THE QR AS ISSUED (`KhaytZatcaQr.invoiceQr`, one rule for the
            // three apps): the one kept on the job when the paper still says
            // the same, else a new one in riyals, or why there is none.
            // Not asked when the job's customer is one this phone lacks: the
            // customer may be who says the job's currency. The paper says only
            // that the QR could not be made; the page tells the shop why.
            customerMissing = !holdsAll("clients") && Self.currencyIsUnknown(order, clients: clients)
            let answer = customerMissing ? nil : try? await engine.invoiceQr(
                order: row, settings: settings, clients: clients, sellerName: sellerName, timestamp: stamp ?? "",
                total: subtotal + taxTotal, vatAmount: taxTotal)
            if customerMissing {
                qrProblem = words["inv.qr_failed"] ?? "inv.qr_failed"
            } else if let answer, !answer.ok {
                qrProblem = answer.missing.map { words[$0] ?? $0 }.joined(separator: " · ")
            } else if let answer, let image = Self.qrImage(answer.text) {
                qrSvg = "<img src=\"\(image)\" width=\"120\" height=\"120\" alt=\"ZATCA\">"
            } else {
                qrProblem = words["inv.qr_failed"] ?? "inv.qr_failed"
            }
            if let qr = answer?.keep, qr != .null { keep = InvoiceQrKeep(order: order, qr: qr) }
        }

        // The Subtotal row is the ITEMS, so the document reconciles its own
        // table against what they came to before rush, shipping and discount.
        let summary = try? await engine.invoiceSummary(order: row, settings: settings)
        var money: [String: JSONValue] = [
            "qrSvg": .string(qrSvg),
            "qrProblem": qrProblem.map(JSONValue.string) ?? .null,
            "payQrSvg": .string(""),
            "total": .string(Self.amount(subtotal + taxTotal)),
            "vatAmount": .string(Self.amount(taxTotal)),
            "subtotal": .string(Self.amount(subtotal)),
            "subtotalShown": .string(Self.amount(summary?.itemsSubtotal ?? price)),
            "vatRate": .number(registered ? profile!.totalPercent : 0),
            "shipping": .number(0),
            "proforma": .bool(proforma),
        ]
        if let part { money["milestone"] = part.document(of: price) }
        let currencies = ((try? await engine.currencies()) ?? [:]).mapValues {
            JSONValue.object(["symbol": .string($0.symbol), "label": .string($0.label), "pos": .string($0.pos)])
        }
        guard let doc = try? await engine.invoiceHtml(
            order: row, settings: settings, clients: clients, currencies: currencies,
            language: language, money: money, sellerFields: fields, orders: orders) else {
            return .refused(.failed)
        }
        // A voided or fully credited invoice comes back stamped as one: the
        // shared document picks the stamp (`invoiceStampOf`, VOID > CREDITED >
        // PAID) and invoice.css draws it, the same in all three apps.
        var filename = Self.invoiceFilename(number: proforma ? "Proforma-" + number : number,
                                            project: Self.text(order["project"]))
        // Each milestone its own paper, named apiece (as the Mac's InvoiceSheet).
        if let part, filename.hasSuffix(".pdf") {
            let tail = part.label.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
            filename = String(filename.dropLast(4)) + "-" + tail + ".pdf"
        }
        return .paper(doc, filename: filename)
    }

    /// A job with no currency of its own, for a customer not in `clients`.
    nonisolated static func currencyIsUnknown(_ order: [String: JSONValue], clients: [JSONValue]) -> Bool {
        if let own = text(order["currency"]), !own.isEmpty { return false }
        guard let id = order["clientId"], id != .null, id != .string("") else { return false }
        return !clients.contains { if case .object(let c) = $0 { return c["id"] == id }; return false }
    }

    /// The rules that hold before any engine is asked: a cancelled job and a
    /// quote still waiting for the customer are not invoices. "Waiting" is
    /// `lib/order-new.js`'s `awaitingApproval`: in the quote column, or on
    /// hold with its quote attached and no yes recorded.
    nonisolated static func invoiceRefusal(_ order: [String: JSONValue]) -> InvoiceRefusal? {
        let status = text(order["status"]) ?? ""
        if status == "cancelled" { return .cancelled }
        if status == "quote" { return .quote }
        if status == "on_hold", truthy(order["hasQuote"]),
           !truthy(order["quoteAcceptedAt"]), !truthy(order["clientApprovedAt"]) { return .quote }
        return nil
    }

    /// Whether a job has a proforma to give — the Mac's `Shop.offersProforma`:
    /// priced, accepted and not yet finished. A quote already is the paper for
    /// asking; a finished job gets its invoice.
    nonisolated static func offersProforma(_ order: [String: JSONValue]) -> Bool {
        guard number(order["price"]) > 0, !PriceToSet.isNeeded(order) else { return false }
        // Owed its number: no paper at all until the computer numbers it (Fable, #3493 PR C LOW 8).
        if InvoiceOwner.owesNumber(order) { return false }
        return offersProforma(status: text(order["status"]) ?? "")
    }

    nonisolated static func offersProforma(status: String) -> Bool {
        ["pending", "on_hold", "printing", "post", "qc"].contains(status)
    }

    /// JavaScript's truthiness, for the fields the rule above reads.
    nonisolated static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .bool(let b)?: return b
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .array?, .object?: return true
        default: return false
        }
    }

    /// The name the paper prints, as the Mac's `Shop.shopName(from:)` reads it.
    static func shopName(_ settings: [String: JSONValue], engine: KhaytEngine, language: String) async -> String {
        if let name = try? await engine.shopText("biz", settings: settings, language: language), !name.isEmpty {
            return name
        }
        return ShopFields.value("biz", settings)
    }

    /// Named as the Mac's invoice sheet names it — the name is what the
    /// customer sees on the attachment.
    nonisolated static func invoiceFilename(number: String, project: String?) -> String {
        let base = number.isEmpty ? (project ?? L10n.tr("invoice.title")) : number
        let cleaned = base.replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: ":", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (cleaned.isEmpty ? "invoice" : cleaned) + ".pdf"
    }

    /// Two decimals, the way an invoice states money.
    nonisolated static func amount(_ n: Double) -> String {
        String(format: "%.2f", n.isFinite ? n : 0)
    }

    nonisolated static func number(_ v: JSONValue?) -> Double {
        switch v {
        case .number(let n)?: return n.isFinite ? n : 0
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces)) ?? 0
        default: return 0
        }
    }

    nonisolated static func text(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v { return s }
        return nil
    }

    /// The QR, as a data URL — CoreImage, `M` correction, scaled before it is
    /// rasterised, exactly as the Mac draws it.
    nonisolated static func qrImage(_ payload: String) -> String? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(payload.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        guard let cg = CIContext().createCGImage(scaled, from: scaled.extent),
              let png = UIImage(cgImage: cg).pngData() else { return nil }
        return "data:image/png;base64," + png.base64EncodedString()
    }
}

/// Text for HTML the phone writes around a shared paper.
enum PaperHTML {
    static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }
}

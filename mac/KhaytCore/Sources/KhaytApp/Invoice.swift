import Foundation
import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import KhaytCore

/// The invoice a customer is handed.
///
/// The document is `lib/invoice-document.js` — the same four hundred lines the
/// Electron window prints, so the two apps cannot hand out different papers for
/// the same job. This assembles what it needs and turns the result into a PDF.
///
/// WHAT IS ASSEMBLED HERE, and why each piece is not in the module:
///
/// * The money, through `KhaytTax` — whether a price includes the tax or the
///   tax is added on top is the shop's setting, and the document is handed the
///   answer rather than the question.
/// * The ZATCA QR, because drawing one needs a graphics framework. The
///   PAYLOAD is shared; only the pixels are native.
/// * The words, from `Words`, which is where this app's language lives.
@MainActor
enum Invoice {

    /// Everything the document needs, gathered from the shop.
    ///
    /// Gathering and building are separate on purpose: a test can hand this the
    /// awkward shop — no tax registration, a missing ZATCA field, a job with no
    /// parts — without opening a book to get one.
    static func html(for job: Order, shop: Shop, proforma: Bool = false,
                     milestone: Milestone? = nil) async -> InvoiceDocument? {
        guard let engine = shop.engine,
              let paper = await ingredients(for: job, shop: shop, proforma: proforma, milestone: milestone)
        else { return nil }
        return await document(paper, engine: engine, words: shop.words)
    }

    /// The paper `html` draws, gathered from the shop.
    ///
    /// AN ISSUED INVOICE IS DRAWN AS ISSUED (#3120): the tax profile, the VAT
    /// number and the seller's name and address stamped on the job when its
    /// number was given (`order.invoiceTax`), laid over today's settings
    /// (`InvoiceTaxStamp.issuedSettings`, natively) — so a reprint after the
    /// shop changed its rate, its mode, its VAT number or its name says what
    /// the customer's copy says. Every ingredient below (the split, the rate,
    /// the seller block, and in `document` the ZATCA readiness and QR and the
    /// summary) reads those settings. A proforma is not issued, and a job with
    /// no usable stamp (issued before stamps, or synced garbage) draws live.
    static func ingredients(for job: Order, shop: Shop, proforma: Bool = false,
                            milestone: Milestone? = nil) async -> Ingredients? {
        guard let engine = shop.engine else { return nil }
        let row = shop.orderRow(job.id) ?? .object([:])
        let live = shop.settingsDict
        let issued = proforma ? nil : InvoiceTaxStamp.issuedSettings(order: row, settings: live)
        let drawn = issued ?? live
        // The tax split, by the rule the invoice is drawn with. A shop with no
        // tax registration has nothing to split: the whole price is what it
        // keeps, and the document prints no tax line.
        // At the JOB's digits (#3122, `orderDigits`): a three-digit job (BHD,
        // KWD, …) is split and printed to the fils — its stamp's digits, or for
        // a quote or proforma its own frozen `moneyDigits` — never at two.
        // A proforma is not issued: the job's own moneyDigits only, as the
        // desktop reads it (#3136 re-review), never a stamp it may also carry.
        let digits = proforma ? InvoiceTaxStamp.liveDigits(row) : InvoiceTaxStamp.orderDigits(row)
        let money = await shop.taxSplit(job.price, settings: drawn, digits: digits)
        // THE MOMENT, not the day. ZATCA's tag 3 is the invoice's date AND
        // time; this passed `job.date`, "2026-07-02", where Khayt passes the
        // order's `timestamp`. The order's own stamp when it has one, its day
        // otherwise — and `KhaytZatcaQr.issueTimestamp` turns a bare day into
        // a full ISO 8601 stamp either way.
        var stamp = job.date
        if case .object(let fields) = row, let ts = Shop.plainString(fields["timestamp"]), !ts.isEmpty {
            stamp = ts
        }
        // An issued invoice's seller is the stamp's, and only the stamp's: a
        // stamp with no seller name gives "", never today's name — the
        // desktop then refuses the ZATCA QR (no seller), and a QR or
        // readiness check carrying a name the invoice was not issued under
        // would say something the customer's copy does not.
        let sellerName = issued == nil ? shop.shopName
            : (await Shop.shopName(from: drawn, engine: engine, language: shop.words.language) ?? "")
        return Ingredients(
            row: row,
            settings: drawn,
            clients: shop.clientRows,
            orders: shop.orderRows,
            currencies: currencyTable(shop),
            language: shop.words.language,
            sellerName: sellerName,
            sellerAddress: ShopFields.value("addr", drawn),
            sellerFields: ShopFields.document(drawn),
            price: job.price,
            subtotal: money?.subtotal ?? job.price,
            taxTotal: money?.taxTotal ?? 0,
            vatRate: await shop.taxPercent(settings: drawn),
            timestamp: stamp,
            proforma: proforma,
            milestone: proforma ? milestone : nil,
            digits: digits)
    }

    /// What the document is built from.
    ///
    /// `subtotal` and `taxTotal` are the shop's tax rule already applied —
    /// whether a price includes the tax or the tax is added on top is a setting,
    /// and the document is handed the answer rather than the question.
    struct Ingredients: Sendable {
        var row: JSONValue
        var settings: [String: JSONValue]
        var clients: [JSONValue]
        /// The whole print log, for the one ingredient that cannot be worked
        /// out from this order alone: what the customer has spent, and so
        /// which loyalty tier they are in.
        var orders: [JSONValue] = []
        var currencies: [String: JSONValue]
        var language: String
        var sellerName: String
        var sellerAddress: String
        /// Every field the document asks the shop for — see
        /// `Shop.shopDocumentFields`. `sellerName` and `sellerAddress` stay
        /// because the ZATCA payload and the readiness check want them on their
        /// own, spelled as those rules spell them.
        var sellerFields: [String: JSONValue]
        /// What the job is priced at, before tax is split out of it.
        var price: Double
        var subtotal: Double
        var taxTotal: Double
        var vatRate: Double
        /// When the job was taken — the moment the QR is stamped with.
        var timestamp: String
        /// A proforma: titled and watermarked as one, no ZATCA QR, the job's
        /// id for a number (`proforma` in `lib/invoice-document.js`).
        var proforma = false
        /// With `proforma`: ONE part of the job, printed as a single line at its
        /// own amount (`milestone` in `lib/invoice-document.js`).
        var milestone: Milestone? = nil
        /// The minor digits the job's money is printed at (#3122): 3 for a
        /// three-digit job, else 2 (`InvoiceTaxStamp.orderDigits`).
        var digits = 2
    }

    /// The job card's "Shop keeps" and tax lines (OrderInspector, JobPage).
    struct CardMoney: Equatable, Sendable {
        let split: TaxSplit
        /// The tax's name and its whole rule (the hover), from the settings
        /// the job's invoice was issued with; nil for an unstamped job, which
        /// reads the shop's own (`shop.taxName`, `shop.taxSummary`).
        var taxName: String? = nil
        var taxSummary: String? = nil
    }

    /// The card's money: the split, name and rule the invoice was ISSUED with
    /// when the job carries a usable stamp (#3120), so the card, a reprint and
    /// what is owed (`figures.due`, which the shared money rules already read
    /// stamp-first) never disagree after the shop changes its rate. Today's
    /// otherwise, as before. An issued tax with no positive rate (an
    /// unregistered shop's job) gives none, as an unregistered shop does:
    /// inventing a zero-rate line would imply a registration there was not.
    /// The stamp is read natively; only the trimmed tax settings cross
    /// (`taxProfile`'s `ruleSettings`), never the logo.
    static func cardSplit(for job: Order, shop: Shop) async -> CardMoney? {
        // At the job's digits (#3122): a three-digit job's card agrees with
        // its paper and with what is owed, to the fils.
        let digits = InvoiceTaxStamp.orderDigits(shop.orderRow(job.id))
        guard let row = shop.orderRow(job.id),
              let issued = InvoiceTaxStamp.issuedSettings(order: row, settings: shop.settingsDict) else {
            return await shop.taxSplit(job.price, digits: digits).map { CardMoney(split: $0) }
        }
        guard let split = await shop.taxSplit(job.price, settings: issued, digits: digits) else { return nil }
        return CardMoney(split: split,
                         taxName: await shop.nameTax(.object(issued)),
                         taxSummary: await shop.describeTax(.object(issued)))
    }

    /// The document itself.
    static func document(_ paper: Ingredients, engine: KhaytEngine,
                         words: Words) async -> InvoiceDocument? {
        // The QR, when the shop is registered AND every required field is
        // there. A refusal is passed to the document so it can say WHICH field
        // is missing, rather than printing an empty box.
        var qrSvg = ""
        var qrProblem: String?
        // No QR on a proforma: it is not a tax invoice, and the document
        // leaves the box out for one.
        if !paper.proforma, case .bool(true)? = paper.settings["enableZatca"] {
            // `try?` on a call returning an optional gives an optional
            // optional; flattened once so "the call failed" and "the shop is
            // ready" are not the same value.
            let refusal = (try? await engine.zatcaReadiness(
                settings: paper.settings, sellerName: paper.sellerName)).flatMap { $0 }
            // Tags 4 and 5 are RIYALS. A job saved in a client's currency is
            // converted at the rate stored on it when it was saved; with no
            // rate there is no honest figure and no QR (`qrAmounts`).
            let riyals = try? await engine.zatcaAmounts(
                order: paper.row, settings: paper.settings,
                total: paper.subtotal + paper.taxTotal, vatAmount: paper.taxTotal)
            if let refusal {
                qrProblem = words.zatcaRefusal(refusal)
            } else if case .refused(let why)? = riyals {
                qrProblem = words.zatcaRefusal(why)
            } else if case .amounts(let total, let vat)? = riyals,
                let payload = try? await engine.zatcaPayload(
                sellerName: paper.sellerName,
                vatNumber: Shop.plainString(paper.settings["vat"]) ?? "",
                timestamp: paper.timestamp,
                total: Self.amount(total),
                vatAmount: Self.amount(vat)),
                let image = qrImage(payload) {
                qrSvg = "<img src=\"\(image)\" width=\"120\" height=\"120\" alt=\"ZATCA\">"
            } else {
                qrProblem = words.callIt("inv.qr_failed")
            }
        }

        // The lines under the table, by the shared rule: the Subtotal row is
        // the ITEMS, so Subtotal + Rush + Shipping − Discount is the total
        // printed under them. This printed the whole price there, and a 280
        // job of 225 goods, 25 rush and 30 shipping read Subtotal 280.
        let summary = try? await engine.invoiceSummary(order: paper.row, settings: paper.settings)
        var money: [String: JSONValue] = [
            "qrSvg": .string(qrSvg),
            "qrProblem": qrProblem.map(JSONValue.string) ?? .null,
            "payQrSvg": .string(""),
            // At the job's digits (#3122): a BHD 12.962 printed as 12.96 is a
            // total the customer then pays short.
            "total": .string(Self.amount(paper.subtotal + paper.taxTotal, digits: paper.digits)),
            "vatAmount": .string(Self.amount(paper.taxTotal, digits: paper.digits)),
            "subtotal": .string(Self.amount(paper.subtotal, digits: paper.digits)),
            // What the items came to before rush, shipping and the discount —
            // the figure the document reconciles its own table against.
            "subtotalShown": .string(Self.amount(summary?.itemsSubtotal ?? paper.price, digits: paper.digits)),
            "vatRate": .number(paper.vatRate),
            "shipping": .number(0),
            "proforma": .bool(paper.proforma),
        ]
        if let part = paper.milestone, paper.proforma {
            money["milestone"] = part.document(of: paper.price)
        }
        return try? await engine.invoiceHtml(
            order: paper.row, settings: paper.settings, clients: paper.clients,
            currencies: paper.currencies, language: paper.language,
            money: money, sellerFields: paper.sellerFields, orders: paper.orders)
    }

    /// The currency table the document formats against.
    static func currencyTable(_ shop: Shop) -> [String: JSONValue] {
        guard case .object(let table) = shop.currencyTable else { return [:] }
        return table
    }

    /// Money as an invoice states it: two decimals, or three for a job in a
    /// three-digit currency (#3122). The figures arrive already worked to
    /// those digits (`computeTax` at the profile's digits), so this pads and
    /// never re-rounds a fils away. The ZATCA QR's riyal amounts stay at two.
    static func amount(_ n: Double, digits: Int = 2) -> String {
        // lib/tax.js formatAt, exactly: Math.round(n·10^d)/10^d, then toFixed(d)
        // (Math.round is floor(x + 0.5): a half goes up, as fmtMoney rounds).
        let d = digits == 3 ? 3 : 2
        let m = d == 3 ? 1000.0 : 100.0
        let v = n.isFinite ? n : 0
        let rounded = (v * m + 0.5).rounded(.down) / m
        return String(format: d == 3 ? "%.3f" : "%.2f", rounded)
    }

    /// The QR itself, as a data URL.
    ///
    /// CoreImage rather than a library: the payload is the shared rule and the
    /// pixels are the platform's. `M` correction is what ZATCA's own samples
    /// use — higher correction makes a denser code that a phone camera reads
    /// worse at the size an invoice prints it.
    static func qrImage(_ payload: String) -> String? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(payload.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        // Scaled before rasterising: a 25-module code is 25 points across, and
        // an invoice printed from a 25-pixel image is a grey smudge.
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let context = CIContext()
        guard let cg = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        let rep = NSBitmapImageRep(cgImage: cg)
        guard let png = rep.representation(using: .png, properties: [:]) else { return nil }
        return "data:image/png;base64," + png.base64EncodedString()
    }
}


import SwiftUI
import WebKit

/// An invoice on screen, and on paper.
///
/// A WebView because the document IS html — the same html Khayt prints — and
/// rendering it any other way would mean a second layout engine and a second
/// answer to what an invoice looks like.
///
/// `createPDF` is WebKit's own, so the file a customer receives is what the
/// window showed rather than a second run of the layout at a different size.
@MainActor
final class InvoicePaper: NSObject, ObservableObject, WKNavigationDelegate {

    let document: InvoiceDocument
    let webView: WKWebView
    /// False until WebKit says the document is laid out. Asking for a PDF
    /// before that returns a blank page, so the button waits.
    @Published private(set) var drawn = false
    /// What the last save did, in the shop's language. Shown under the paper.
    @Published var note: String?

    /// The page as it was handed to WebKit, kept to hand it over again.
    private let page: String
    /// How many times the page has been handed to WebKit (shown in `condition`).
    private var loads = 0
    /// How many times WebKit's process for this page went away under it.
    private(set) var processLosses = 0
    /// The last thing WebKit said went wrong with the load, if anything did.
    private var loadProblem: String?
    /// The print that is waiting on WebKit, if one is.
    private var printing: Printed?
    /// The last print operation handed to AppKit, kept so a test can tell
    /// when AppKit has finished with it (`printStillRunning`).
    private var lastPrint: Printed?

    /// A print is waiting on WebKit right now.
    var isPrinting: Bool { printing != nil }

    /// The last print operation has not reported back to AppKit yet. An
    /// operation whose wait was ended early (WebKit's process went) is still
    /// AppKit's and WebKit's until it does, and starting the next thing on
    /// its web view before then is a race.
    var printStillRunning: Bool { lastPrint?.appKitHasReported == false }

    /// How many times a page whose process went away is handed over again.
    /// Not for ever: a page that kills its process every time would loop.
    static let reloads = 3

    /// `wholePage`: the document is a page of its own, styles and all — the
    /// packing slip (`lib/shop-documents.js`) — and is drawn as it is rather
    /// than inside the invoice's stylesheet.
    init(document: InvoiceDocument, wholePage: Bool = false) {
        self.document = document
        self.webView = DocumentWeb.view()
        let page = wholePage ? document.html : Self.page(document)
        // The digits are written into the page here, in Swift, so WebKit is
        // handed a page that is already right (`DocumentDigits`).
        self.page = document.arabicNumerals ? DocumentDigits.arabicIndic(page, selector: document.selector) : page
        super.init()
        webView.navigationDelegate = self
        load()
    }

    private func load() {
        loads += 1
        webView.loadHTMLString(page, baseURL: nil)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        // The digits are already in the page (see `init`), so the paper is
        // drawn when WebKit says it is: nothing runs after the load.
        drawn = true
    }

    /// WebKit draws the page in a process of its own, and that process can go
    /// away: the system ends it when memory is short, or it crashes.
    ///
    /// ── WHAT HAPPENED WITHOUT THIS ────────────────────────────────────────
    ///
    /// Nothing, for ever, which was the fault. WebKit says so here and
    /// nowhere else: `didFinish` never arrives for a page whose process went
    /// before the load ended. Measured by ending the process on purpose: gone
    /// before the load finished, `drawn` stayed false and the sheet's Save,
    /// Share and Print stayed grey until it was closed; gone after it,
    /// `drawn` stayed TRUE over an empty view, and a PDF asked for then never
    /// came back at all (the print waits on a process that is not there).
    ///
    /// The tests met this as a paper that was still not drawn after its
    /// ten-minute hang guard on a loaded runner. Whether that runner lost
    /// the process is not known; this is the one way found to make a page
    /// never finish. A main thread busy with other work did not do it, and
    /// neither did a process stopped for seventy seconds.
    ///
    /// So the page is handed to WebKit again, which starts a new process, a
    /// few times at most. A print that was waiting is told it failed.
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        drawn = false
        processLosses += 1
        printing?.finish(false)
        printing = nil
        guard processLosses <= Self.reloads else { return }
        load()
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadProblem = "\(error)"
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        loadProblem = "\(error)"
    }

    /// Where the page has got to, for a test or a log that has to say why a
    /// paper is not drawn. Not shown to a shop.
    var condition: String {
        "drawn=\(drawn) loads=\(loads) processLosses=\(processLosses) "
            + "loading=\(webView.isLoading) progress=\(webView.estimatedProgress) "
            + "problem=\(loadProblem ?? "none")"
    }


    /// Nothing but the document itself is allowed to load.
    ///
    /// Without this an absolute link, a `<meta refresh>` or a redirect inside
    /// a shop's own invoice could put a remote page in the app's window. The
    /// other app refuses the same thing in `will-navigate`; this had no
    /// equivalent until now.
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(DocumentWeb.allows(action.request.url, alreadyLoaded: drawn)
                        ? .allow : .cancel)
    }

    /// The document as a PDF, on A4, drawn by the engine that drew the window.
    ///
    /// A PRINT OPERATION, not `createPDF`. `createPDF` photographs the view at
    /// whatever size it happens to be, so an invoice saved from a narrow sheet
    /// came out as one endless 480-point-wide strip with the totals running off
    /// the edge — a picture of a window rather than a page. Printing renders in
    /// print media instead, which is the half of `renderer/invoice.css` written
    /// for paper: `@page { size: A4 }`, the margins, and the black-on-white the
    /// shop's colours give way to.
    ///
    /// Refused until the page is drawn. WebKit prints a page it has not laid
    /// out as one blank sheet and calls that a success: an 856-byte PDF,
    /// measured, where this invoice is 75 KB. Every caller waits for `drawn`
    /// first, but two of them (Share…, and the profit-and-loss export) wait
    /// only so long and then asked anyway, so on a Mac slow enough the shop
    /// was handed the blank sheet as its invoice. Now they are told it failed.
    func pdf() async throws -> Data {
        guard drawn else { throw Failure.printFailed }
        let info = Self.a4Info()
        info.jobDisposition = .save

        let file = URL(fileURLWithPath: NSTemporaryDirectory())
            .appending(path: "khayt-invoice-\(UUID().uuidString).pdf")
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = file

        let operation = webView.printOperation(with: info)
        operation.showsPrintPanel = false
        operation.showsProgressPanel = false
        guard await run(operation, over: nil) else { throw Failure.printFailed }

        defer { try? FileManager.default.removeItem(at: file) }
        return try Data(contentsOf: file)
    }

    /// File ▸ Print… — the document, on the shop's printer, through the
    /// system's print panel. The same A4 page `pdf()` draws, so what comes out
    /// of the printer is what the saved PDF holds.
    ///
    /// Waits for WebKit to lay the document out first: a print asked for
    /// before that is a blank page. The wait is a hang guard, not a speed
    /// limit. Returns false when the shop cancelled the panel.
    @discardableResult
    func printWithPanel(title: String, over window: NSWindow?) async -> Bool {
        for _ in 0..<6000 where !drawn { try? await Task.sleep(for: .milliseconds(100)) }
        guard drawn else { return false }
        let operation = webView.printOperation(with: Self.a4Info())
        operation.showsPrintPanel = true
        operation.showsProgressPanel = true
        operation.jobTitle = title
        return await run(operation, over: window)
    }

    /// A4, portrait, with no margins of AppKit's own.
    ///
    /// Zero margins because the document sets its own in `@page`. Adding
    /// AppKit's on top of the stylesheet's would indent every invoice by two
    /// margins and lose the last line off the foot of the page.
    static func a4Info() -> NSPrintInfo {
        let info = NSPrintInfo()
        info.paperSize = Self.a4
        info.orientation = .portrait
        info.topMargin = 0; info.bottomMargin = 0
        info.leftMargin = 0; info.rightMargin = 0
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        return info
    }

    /// Run a print operation of this paper's web view to the end.
    ///
    /// `over` is the window a print panel hangs from; nil runs it on the
    /// paper's own window.
    private func run(_ operation: NSPrintOperation, over window: NSWindow?) async -> Bool {
        // The view has to be in a window to print. A sheet's web view already
        // is; one built to export without ever being shown is not, and prints
        // an empty page in silence.
        if webView.window == nil { Self.offscreen.contentView = webView }
        let host = window ?? webView.window ?? Self.offscreen

        // `runModal(for:…)`, NOT `run()`. WebKit's print operation is
        // asynchronous — the pages are laid out in the web process — and
        // `run()` waits for them on the very run loop they need, forever. The
        // documentation for `printOperation(with:)` says so in as many words;
        // it was read after the first attempt hung a test for ten minutes.
        let saving = operation.printInfo.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] as? URL
        let printed = Printed(saving: saving)
        // Kept so that losing WebKit's process can end the wait: until the
        // page is drawn again, the print operation does not report back.
        printing = printed
        lastPrint = printed
        defer { if printing === printed { printing = nil } }
        return await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            printed.wait(done)
            operation.runModal(for: host, delegate: printed,
                               didRun: #selector(Printed.printOperationDidRun(_:success:contextInfo:)),
                               contextInfo: nil)
        }
    }

    /// The print operation's way of saying it finished: an Objective-C
    /// selector, on an object that holds the continuation waiting for it.
    ///
    /// ── IT KEEPS ITSELF UNTIL APPKIT HAS SPOKEN ───────────────────────────
    ///
    /// AppKit does not keep this object, and it calls it from the thread the
    /// print ran on, whenever the print ends. While `run` waited for exactly
    /// that, `run` kept it. Now a wait can be ended early (WebKit's process
    /// went), and the print operation still ends later, once the page has
    /// been drawn again, and still calls: the first run of the test for this
    /// died in `-[NSConcretePrintOperation _finishModalOperation]`, sending
    /// that message to an object that had been let go. So it holds itself
    /// from `wait` until the operation reports, and a lock decides which of
    /// the two threads answers the wait.
    private final class Printed: NSObject, @unchecked Sendable {
        private let lock = NSLock()
        private var done: CheckedContinuation<Bool, Never>?
        private var untilAppKitReports: Printed?
        private var reported = false
        /// AppKit has called `printOperationDidRun`: the operation is over.
        var appKitHasReported: Bool {
            lock.lock(); defer { lock.unlock() }
            return reported
        }
        /// Where a print to a file is writing, if it is.
        private let saving: URL?

        init(saving: URL?) { self.saving = saving }

        func wait(_ done: CheckedContinuation<Bool, Never>) {
            lock.lock()
            self.done = done
            untilAppKitReports = self
            lock.unlock()
        }

        @objc func printOperationDidRun(_ op: NSPrintOperation, success: Bool,
                                        contextInfo: UnsafeMutableRawPointer?) {
            // Nobody is waiting any more when the wait was ended early, and
            // nobody will read the file a late print wrote: `pdf()` has gone.
            // lock: system — the app's own temporary PDF, not a shop's file
            if !finish(success), let saving { try? FileManager.default.removeItem(at: saving) }
            lock.lock()
            let me = untilAppKitReports
            untilAppKitReports = nil
            reported = true
            lock.unlock()
            _ = me
        }

        /// Answer the wait, once. Whichever of the print and the lost process
        /// speaks second is not heard. True when this call was the answer.
        @discardableResult
        func finish(_ success: Bool) -> Bool {
            lock.lock()
            let waiting = done
            done = nil
            lock.unlock()
            waiting?.resume(returning: success)
            return waiting != nil
        }
    }

    enum Failure: Error { case printFailed }

    /// A4 in points, which is what `NSPrintInfo` measures paper in.
    static let a4 = NSSize(width: 595.28, height: 841.89)

    /// A window for a document nobody is looking at.
    ///
    /// Off the screen deliberately: printing needs a window, and a real one
    /// would flash up in front of the shop on its way to a saved file.
    static let offscreen: NSWindow = {
        let w = NSWindow(contentRect: NSRect(x: -10_000, y: -10_000, width: 620, height: 800),
                         styleMask: [.borderless], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        return w
    }()

    /// The invoice's own stylesheet — `renderer/invoice.css`, bundled.
    ///
    /// The same file the Electron window links, synced by `mac/sync-js.sh`
    /// alongside the shared modules. Rewriting these rules in Swift would make
    /// a second document that agreed with the first until one of them was
    /// edited.
    static let stylesheet: String = {
        guard let url = AppResources.bundle.url(forResource: "invoice", withExtension: "css"),
              let css = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return css
    }()

    /// The document, wrapped in the page it is printed on.
    ///
    /// `#invoice-print-area` is the wrapper the stylesheet is written around:
    /// in the Electron window it is hidden on screen and revealed for
    /// `window.print()`. Here the document IS the window, so the screen half is
    /// overridden and the print half left exactly as it is — which is also why
    /// the wrapper is kept rather than dropped. Whichever media WebKit renders
    /// in, the rules that apply are the shop's own.
    static func page(_ doc: InvoiceDocument) -> String {
        // NO SCRIPT IS ADDED TO THE PAGE. Page scripts are switched off in
        // `DocumentWeb`, and a `<script>` written in here was inert for months;
        // Arabic-Indic digits are written into the HTML by `DocumentDigits`.

        return """
        <!doctype html><html><head><meta charset="utf-8">
        <style>\(Self.stylesheet)</style>
        <style>
        @media print {
          /* The shared stylesheet lifts the document out of the window with
             `position: absolute; width: 100%`, to print it over an app that
             is hidden underneath. Here there is no app underneath, and WebKit
             measures that 100% against the whole sheet of paper rather than
             the area inside the margins — so the right margin was lost and
             the totals ran off the page. In flow, it is laid out where the
             margins say. */
          #invoice-print-area { position: static; width: auto; }
        }
        @media screen {
          html, body { margin: 0; background: #f2efe9; }
          #invoice-print-area {
            display: block;
            background: #fff;
            color: #1a1a1a;
            max-width: 820px;
            margin: 0 auto;
            padding: 28px 30px 40px;
            font-family: "SF Pro Text", "Segoe UI", "Tajawal", "Cairo", Arial, sans-serif;
            font-size: 12px;
            line-height: 1.55;
          }
        }
        </style>
        </head><body><div id="invoice-print-area">\(doc.html)</div></body></html>
        """
    }
}

/// The paper itself, in a window.
struct InvoicePaperView: NSViewRepresentable {
    let paper: InvoicePaper
    func makeNSView(context: Context) -> WKWebView { paper.webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}

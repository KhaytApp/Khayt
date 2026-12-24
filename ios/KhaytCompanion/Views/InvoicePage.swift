import SwiftUI
import UIKit
import WebKit
import KhaytCore

/// A job's invoice on the phone: the paper the Mac prints, shown, and handed
/// to the share sheet as an A4 PDF — WhatsApp, Mail, AirDrop or Print.
struct InvoicePage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let orderId: String
    /// The proforma rather than the invoice.
    var proforma = false

    var body: some View {
        PaperPage(title: L10n.tr(proforma ? "proforma.title" : "invoice.title"),
                  failure: InvoiceRefusal.failed.message,
                  // A proforma has no tax QR, so nothing to keep.
                  beforeShare: proforma ? nil : toShare,
                  mayShare: { await api.storeGate(orderId: orderId, act: .invoice) }) {
            Self.loaded(await api.invoice(orderId: orderId, proforma: proforma))
        }
    }

    private func toShare() async -> PaperPage.Loaded { Self.loaded(await api.invoiceToShare(orderId: orderId)) }

    private static func loaded(_ shown: InvoiceShown) -> PaperPage.Loaded {
        switch shown.build {
        case .refused(let why): return .refused(why.message)
        case .paper(let doc, let filename): return .paper(doc, filename: filename, wholePage: false, warning: shown.warning)
        }
    }
}

/// A packing slip, delivery note, work order or account statement
/// (`ShopPapers.swift`), on the same paper as the invoice.
struct ShopPaperPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    let subject: PaperSubject

    var body: some View {
        PaperPage(title: subject.title, failure: PaperRefusal.failed.message) {
            switch await api.shopPaper(subject) {
            case .refused(let why): return .refused(why.message)
            case .paper(let doc, let filename, let wholePage, let partial):
                return .paper(doc, filename: filename, wholePage: wholePage,
                              warning: partial ? L10n.tr("paper.statement.partial.warning") : nil)
            }
        }
    }
}

/// One of the shop's papers, shown, and handed to the share sheet as an A4
/// PDF — the invoice's page, for every paper the phone makes.
struct PaperPage: View {
    enum Loaded {
        /// `warning`: said on the page, above the paper, before it is shared.
        case paper(InvoiceDocument, filename: String, wholePage: Bool, warning: String?)
        case refused(String)
    }

    let title: String
    /// What to say when the PDF cannot be made.
    let failure: String
    /// The paper left the shop: a credit note is stamped sent, so it is
    /// never renumbered. Called only when the share sheet says it COMPLETED
    /// (sent, saved, printed), never for making the PDF or opening the page:
    /// a note only looked at stays unprinted, so the #3086 duplicate rule can
    /// still give it a new number.
    var onShare: (() -> Void)? = nil
    /// Run at the Share tap, before the share sheet: the paper as it is to
    /// leave (an invoice's tax QR kept on its job). That paper is the one
    /// shown and shared.
    var beforeShare: (() async -> Loaded)? = nil
    /// Asked at the Share tap, before anything else: a store order's paper
    /// may ask for money already paid (`StoreMarks`).
    var mayShare: (() async -> StoreGate)? = nil
    let load: () async -> Loaded

    @StateObject private var paper = InvoicePaper()
    @State private var refusal: String?
    @State private var file: URL?
    @State private var making = false
    @State private var warning: String?
    @State private var sharing = false
    @State private var storeQuestion: StoreQuestion?
    @State private var notShared: String?
    /// The html on the page, which the PDF was made from.
    @State private var shown = ""

    var body: some View {
        ZStack {
            KhaytDesign.ground.ignoresSafeArea()
            if let refusal {
                ContentUnavailableView(title, systemImage: "doc.text",
                                       description: Text(refusal))
            } else {
                VStack(spacing: 0) {
                    if let warning { PaperWarning(text: warning) }
                    InvoiceWebView(paper: paper)
                        .opacity(paper.drawn ? 1 : 0)
                        .overlay { if !paper.drawn { ProgressView() } }
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if file != nil, beforeShare != nil || mayShare != nil {
                    Button { Task { await askThenShare() } } label: {
                        if making { ProgressView() } else { Label(L10n.tr("invoice.share"), systemImage: "square.and.arrow.up") }
                    }
                    .disabled(making)
                } else if file != nil, onShare != nil {
                    Button { sharing = true } label: { Label(L10n.tr("invoice.share"), systemImage: "square.and.arrow.up") }
                } else if let file {
                    ShareLink(item: file) { Label(L10n.tr("invoice.share"), systemImage: "square.and.arrow.up") }
                } else if paper.drawn {
                    Button { Task { await makeFile() } } label: {
                        if making { ProgressView() } else { Label(L10n.tr("invoice.share"), systemImage: "square.and.arrow.up") }
                    }
                    .disabled(making)
                }
            }
        }
        .sheet(isPresented: $sharing) {
            if let file {
                ShareSheet(items: [file]) { _, completed in
                    if completed { onShare?() }
                    sharing = false
                }
                .presentationDetents([.medium, .large])
            }
        }
        .asksAboutStore($storeQuestion)
        .alert(notShared ?? "", isPresented: Binding(get: { notShared != nil }, set: { if !$0 { notShared = nil } })) {
            Button(L10n.tr("common.close"), role: .cancel) {}
        }
        .task { await show() }
    }

    private func show() async {
        // The PDF is made as soon as the paper is laid out, so the share
        // button is ready by the time a thumb reaches it.
        if await lay(await load()) { await makeFile() }
    }

    /// `loaded` on the page, laid out. False: there is no paper, and why is said.
    private func lay(_ loaded: Loaded) async -> Bool {
        switch loaded {
        case .refused(let why):
            refusal = why
            return false
        case .paper(let doc, let filename, let wholePage, let warning):
            self.warning = warning
            // The same paper is not laid out twice.
            if doc.html != shown {
                shown = doc.html
                file = nil
                paper.show(doc, filename: filename, wholePage: wholePage)
            }
            while !paper.drawn, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
            return !Task.isCancelled
        }
    }

    private func askThenShare() async {
        switch await mayShare?() ?? .allow {
        case .allow: await goShare()
        case .refuse(let why): notShared = why
        case .ask(let text): storeQuestion = .init(text: text) { Task { await goShare() } }
        }
    }

    private func goShare() async {
        if let beforeShare { await share(after: beforeShare) } else { sharing = true }
    }

    private func share(after prepare: () async -> Loaded) async {
        guard !making else { return }
        making = true
        let laid = await lay(await prepare())
        making = false
        guard laid else { return }
        await makeFile()
        if file != nil { sharing = true }
    }

    private func makeFile() async {
        guard file == nil, !making else { return }
        making = true
        defer { making = false }
        file = paper.pdfFile()
        if file == nil { refusal = failure }
    }
}

/// What the shop is told before it shares a paper that may not be the whole
/// story — a statement from a phone that holds only recent work.
struct PaperWarning: View {
    let text: String

    var body: some View {
        Label {
            Text(text).font(.khayt(13, .medium, relativeTo: .footnote))
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill")
        }
        .foregroundStyle(KhaytDesign.late)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(KhaytDesign.late.opacity(0.12))
        .accessibilityElement(children: .combine)
    }
}

/// The document in a WebView, and the PDF made from it.
///
/// The paper is html — the same html Khayt prints — so it is drawn by WebKit
/// rather than laid out a second time. Page scripts are OFF, as on the Mac:
/// an escaping slip in some future field is then visible text on the paper,
/// never code running. The Arabic-digit pass is the app asking WebKit to run
/// it, which works with page scripts off.
@MainActor
final class InvoicePaper: NSObject, ObservableObject, WKNavigationDelegate {

    let webView: WKWebView
    @Published private(set) var drawn = false
    private var document: InvoiceDocument?
    private var filename = "invoice.pdf"
    /// The page waiting for the blocking rules to be in place.
    private var pending: String?
    /// Whether `localOnly` is attached to this web view.
    private(set) var rulesInstalled = false
    /// Whether the attempt to attach it is over, worked or not: a page waits
    /// for this, never for success, so a blocker that fails to compile still
    /// leaves a drawn page (carrying its CSP) rather than a sheet that spins.
    private(set) var rulesSettled = false

    override init() {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        webView.navigationDelegate = self
        webView.isOpaque = false
        Task { await installRules() }
    }

    // ── NOTHING FROM THE INTERNET, EVER (follow-up to #2638) ──────────────
    //
    // A shop's document is drawn from what is on the phone: the html, the
    // bundled `invoice.css`, and the logo as a `data:` URL (`safeBizLogo`).
    // The navigation delegate below stops a link or a redirect, but not an
    // `<img src="https://…">`, a CSS `url()` or an `@import` inside a field
    // the shop typed: those load as resources, and each one is an internet
    // call the shop's "Make no internet calls" switch never saw, and a
    // tracking pixel in a customer's document. So every load that is not
    // `data:`, `blob:` or `about:` is blocked, online or not, as the
    // desktop's CSP does (`img-src 'self' data: blob:`). Two layers: WebKit's
    // content blocker for every load, and the page's own CSP.

    /// The content blocker: block everything, then let `data:`, `blob:` and
    /// `about:` through. One rule each: WebKit's content-blocker regex has
    /// no `|`, and a list using it does not compile at all.
    nonisolated static let localOnlyRules = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]
    """
    /// Compiled lists outlive app updates in WebKit's store, so the rules are
    /// compiled again for each paper (which replaces the stored list under
    /// this name) rather than looked up: a later version's rules always apply.
    nonisolated static let localOnlyIdentifier = "khayt.invoice.local-only"

    /// The page's own policy, for the document Khayt wraps.
    nonisolated static let localOnlyCSP =
        "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"

    static func localOnlyList() async -> WKContentRuleList? {
        try? await WKContentRuleListStore.default()?.compileContentRuleList(
            forIdentifier: localOnlyIdentifier, encodedContentRuleList: localOnlyRules)
    }

    private func installRules() async {
        if let list = await Self.localOnlyList() {
            webView.configuration.userContentController.add(list)
            rulesInstalled = true
        }
        rulesSettled = true
        // Should the blocker fail to compile, every page still carries the
        // local-only CSP (`page` and `withPolicy`), so the paper is drawn and
        // still loads nothing remote.
        if let html = pending { pending = nil; load(html) }
    }

    /// The page last asked for, so a web content process that dies before
    /// it is drawn can be asked again.
    private var loading: String?
    /// How many times the web content process died before the paper was drawn.
    private(set) var restarts = 0

    private func load(_ html: String) {
        loading = html
        webView.loadHTMLString(html, baseURL: nil)
    }

    /// WebKit draws in a process of its own, which iOS may end under memory
    /// pressure (or a busy simulator). Without this the paper never finished
    /// and the sheet spun for good; it is asked again, a few times at most.
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        guard !drawn, let html = loading, restarts < 3 else { return }
        restarts += 1
        load(html)
    }

    /// `wholePage`: the document is a page of its own, styles and all — the
    /// packing slip (`lib/shop-documents.js`) — and is drawn as it is rather
    /// than inside the invoice's stylesheet, as the Mac draws it.
    func show(_ doc: InvoiceDocument, filename: String, wholePage: Bool = false) {
        document = doc
        self.filename = filename
        drawn = false
        let html = wholePage ? Self.withPolicy(doc.html) : Self.page(doc)
        if rulesSettled { load(html) } else { pending = html }
    }

    /// A whole-page document with the local-only policy as the first thing
    /// in its head, so it holds before any resource is named.
    nonisolated static func withPolicy(_ html: String) -> String {
        let meta = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(localOnlyCSP)\">"
        if let head = html.range(of: "<head(\\s[^>]*)?>", options: [.regularExpression, .caseInsensitive]) {
            var out = html
            out.insert(contentsOf: meta, at: head.upperBound)
            return out
        }
        return "<!doctype html><html><head>" + meta + "</head><body>" + html + "</body></html>"
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        // The digits first, and only then `drawn`: the PDF waits on it, and a
        // PDF made before the pass would carry 0–9.
        guard let document, document.arabicNumerals else { drawn = true; return }
        Task { @MainActor in
            _ = try? await view.evaluateJavaScript(Self.digitPass(document.selector))
            drawn = true
        }
    }

    /// Nothing but the document itself may load: a link, a `<meta refresh>`
    /// or a redirect inside a shop's own invoice must not put a remote page
    /// on the phone.
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let isDocument = url == nil || url?.absoluteString == "about:blank"
        decisionHandler(!drawn && isDocument ? .allow : .cancel)
    }

    /// The paper as an A4 PDF in a folder of its own, named as the Mac names
    /// it. Printed rather than photographed, so the print half of
    /// `invoice.css` — the page size, the margins, black on white — applies.
    func pdfFile() -> URL? {
        let data = Self.pdf(from: webView.viewPrintFormatter())
        guard !data.isEmpty else { return nil }
        do {
            let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-paper-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appending(path: filename)
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }

    /// A4 in points, with the margins `@page` asks for.
    nonisolated static let a4 = CGRect(x: 0, y: 0, width: 595.2, height: 841.8)

    static func pdf(from formatter: UIPrintFormatter) -> Data {
        let renderer = UIPrintPageRenderer()
        renderer.addPrintFormatter(formatter, startingAtPageAt: 0)
        renderer.setValue(a4, forKey: "paperRect")
        renderer.setValue(a4.insetBy(dx: 36, dy: 36), forKey: "printableRect")
        let data = NSMutableData()
        UIGraphicsBeginPDFContextToData(data, a4, nil)
        renderer.prepare(forDrawingPages: NSRange(location: 0, length: renderer.numberOfPages))
        for page in 0..<renderer.numberOfPages {
            UIGraphicsBeginPDFPage()
            renderer.drawPage(at: page, in: UIGraphicsGetPDFContextBounds())
        }
        UIGraphicsEndPDFContext()
        return data as Data
    }

    /// Rewrite the document's digits to Arabic-Indic — text nodes only, so
    /// the markup inside each element (the address paragraphs, the currency
    /// span, the `<bdi>` around a phone number) survives. The Mac's pass.
    nonisolated static func digitPass(_ selector: String) -> String {
        let quoted = (try? String(data: JSONEncoder().encode(selector), encoding: .utf8)) ?? "\"\""
        return """
        (function () {
          var A = '\u{0660}\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}\u{0667}\u{0668}\u{0669}';
          document.querySelectorAll(\(quoted)).forEach(function (el) {
            var walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (var n = walk.nextNode(); n; n = walk.nextNode()) {
              n.nodeValue = n.nodeValue.replace(/[0-9]/g, function (d) { return A[+d]; });
            }
          });
        })();
        """
    }

    /// `renderer/invoice.css`, bundled — the stylesheet the desktop prints with.
    nonisolated static let stylesheet: String = {
        guard let url = Bundle.main.url(forResource: "invoice", withExtension: "css"),
              let css = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return css
    }()

    /// The document in the page it is printed on, as the Mac wraps it — laid
    /// out at the paper's width and shown scaled to the phone, as a PDF
    /// preview is, rather than reflowed into a column the paper never has.
    nonisolated static func page(_ doc: InvoiceDocument) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="\(localOnlyCSP)">
        <meta name="viewport" content="width=860">
        <style>\(stylesheet)</style>
        <style>
        @media print {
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
            font-family: -apple-system, "SF Pro Text", "Tajawal", "Cairo", Arial, sans-serif;
            box-sizing: border-box;
            font-size: 12px;
            line-height: 1.55;
          }
        }
        </style>
        </head><body><div id="invoice-print-area">\(doc.html)</div></body></html>
        """
    }
}

struct InvoiceWebView: UIViewRepresentable {
    let paper: InvoicePaper
    func makeUIView(context: Context) -> WKWebView { paper.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

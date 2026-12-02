import XCTest
import Network
import WebKit
import KhaytCore
@testable import KhaytCompanion

/// The invoice web view loads nothing that is not on the phone (follow-up to
/// #2638): an `<img src="http://…">`, a CSS `url()` or an `@import` in a
/// shop's document never leaves the phone, online or not, as the desktop's
/// CSP (`img-src 'self' data: blob:`). Proved against a listener on this
/// machine: it hears a plain request, and hears nothing from the paper.
@MainActor
final class InvoiceLocalOnlyTests: XCTestCase {

    /// A TCP listener on localhost that counts the connections it is offered.
    private final class Listener: @unchecked Sendable {
        let listener: NWListener
        private let lock = NSLock()
        private var _count = 0
        var count: Int { lock.lock(); defer { lock.unlock() }; return _count }

        init() throws {
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
            listener = try NWListener(using: params)
            listener.newConnectionHandler = { [weak self] c in
                guard let self else { return }
                self.lock.lock(); self._count += 1; self.lock.unlock()
                c.start(queue: .global())
                c.cancel()
            }
        }

        func start() async throws -> UInt16 {
            let ready = AsyncStream<UInt16?> { cont in
                listener.stateUpdateHandler = { [weak self] state in
                    switch state {
                    case .ready: cont.yield(self?.listener.port?.rawValue); cont.finish()
                    case .failed, .cancelled: cont.yield(nil); cont.finish()
                    default: break
                    }
                }
            }
            listener.start(queue: .global())
            for await port in ready { if let port { return port } }
            throw URLError(.cannotConnectToHost)
        }
    }

    /// The control web view's own account of its load: whether it finished,
    /// and how often its web content process died (and was asked again).
    private final class Probe: NSObject, WKNavigationDelegate {
        var finished = false
        var restarts = 0
        var html = ""
        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { finished = true }
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
            restarts += 1
            view.loadHTMLString(html, baseURL: nil)
        }
    }

    private func waitUntil(_ seconds: Double, _ condition: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !condition() && Date() < end { try? await Task.sleep(for: .milliseconds(50)) }
    }

    func testTheRulesCompileAndThePagesCarryThePolicy() async throws {
        let list = await InvoicePaper.localOnlyList()
        XCTAssertNotNil(list, "the content blocker compiles")
        let page = InvoicePaper.page(InvoiceDocument(html: "<p>INV-1</p>", arabicNumerals: false, selector: "p"))
        let csp = try XCTUnwrap(page.range(of: "Content-Security-Policy"))
        let style = try XCTUnwrap(page.range(of: "<style>"))
        XCTAssertLessThan(csp.lowerBound, style.lowerBound, "the policy holds before anything is named")
        XCTAssertTrue(InvoicePaper.localOnlyCSP.contains("img-src data: blob:"))
        XCTAssertTrue(InvoicePaper.localOnlyCSP.contains("default-src 'none'"))

        let whole = InvoicePaper.withPolicy("<!doctype html><html><HEAD><title>Slip</title></HEAD><body>x</body></html>")
        XCTAssertTrue(whole.contains("<HEAD><meta http-equiv=\"Content-Security-Policy\""), "first in its own head")
        let bare = InvoicePaper.withPolicy("<p>slip</p>")
        XCTAssertTrue(bare.hasPrefix("<!doctype html><html><head><meta http-equiv=\"Content-Security-Policy\""))
    }

    /// A document full of remote loads: an image, a CSS `url()`, an
    /// `@import`, a stylesheet link, a preconnect and a DNS prefetch.
    private func remote(_ base: String) -> String {
        """
        <link rel="preconnect" href="\(base)/">
        <link rel="dns-prefetch" href="\(base)/">
        <p>INV-1</p>
        <img src="\(base)/pixel.png" alt="">
        <div style="background-image:url('\(base)/bg.png')">x</div>
        <style>@import url("\(base)/more.css");</style>
        <link rel="stylesheet" href="\(base)/sheet.css">
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="local">
        """
    }

    /// A web view sized like the sheet's and in a window, so WebKit lays the
    /// page out and fetches what it names.
    private func host(_ view: WKWebView) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        view.frame = window.bounds
        window.addSubview(view)
        window.isHidden = false
        return window
    }

    func testAShopsDocumentNeverReachesTheNetwork() async throws {
        // Two listeners, one per question. The control's web view keeps
        // fetching (and retrying a refused connection) for seconds after it
        // is first heard; on one shared listener those late requests landed
        // after `before` was read and were counted against the blocker, which
        // failed this test on a slow runner with nothing leaking (Nov 24).
        // The guarded views name `server`; only the control names `control`.
        let control = try Listener()
        let controlPort = try await control.start()
        defer { control.listener.cancel() }
        let server = try Listener()
        let port = try await server.start()
        defer { server.listener.cancel() }
        let base = "http://127.0.0.1:\(port)"
        let html = remote(base)

        // Positive control: the same document in a plain web view, with no
        // blocker and no policy, IS heard. A silent count below is then the
        // paper's doing, not a WebKit that fetched nothing.
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.websiteDataStore = .nonPersistent()
        // A busy runner can take its time to start WebKit's processes (4 of
        // ~303 CI runs heard nothing in 30 s, Nov 30-Dec 1), so the wait is
        // on WebKit's own events, the page is asked again if it finished
        // unheard, and a failure says which step stalled.
        let plain = WKWebView(frame: .zero, configuration: config)
        let probe = Probe()
        probe.html = remote("http://127.0.0.1:\(controlPort)")
        plain.navigationDelegate = probe
        let w0 = host(plain)
        plain.loadHTMLString(probe.html, baseURL: nil)
        var asked = 1
        let end = Date().addingTimeInterval(90)
        while control.count == 0 && Date() < end {
            await waitUntil(15) { control.count > 0 }
            if control.count == 0, probe.finished { probe.finished = false; asked += 1; plain.loadHTMLString(probe.html, baseURL: nil) }
        }
        XCTAssertGreaterThan(control.count, 0,
                             "an unguarded web view fetches the remote parts (finished: \(probe.finished), asked \(asked)×, process restarts \(probe.restarts))")
        _ = w0
        XCTAssertEqual(server.count, 0, "nothing has named the guarded listener yet")
        var before = server.count

        // The blocker alone: the html loaded straight into the paper's web
        // view, with no CSP, is silent.
        let bare = InvoicePaper()
        let w1 = host(bare.webView)
        await waitUntil(5) { bare.rulesSettled }
        XCTAssertTrue(bare.rulesInstalled, "the content blocker is attached")
        bare.webView.loadHTMLString(html, baseURL: nil)
        try? await Task.sleep(for: .seconds(2))
        XCTAssertEqual(server.count, before, "the content blocker alone blocks every remote load")
        _ = w1

        // The paper as the app uses it: wrapped, and as a whole page with a head of its own.
        before = server.count
        let wholePage = "<!doctype html><html><head lang=\"en\"><title>Slip</title></head><body>" + html + "</body></html>"
        for (doc, whole) in [(html, false), (wholePage, true)] {
            let paper = InvoicePaper()
            let w = host(paper.webView)
            paper.show(InvoiceDocument(html: doc, arabicNumerals: false, selector: "p"), filename: "x.pdf", wholePage: whole)
            await waitUntil(90) { paper.drawn }
            XCTAssertTrue(paper.drawn, "the paper is drawn (whole page: \(whole), rules settled: \(paper.rulesSettled), process restarts: \(paper.restarts))")
            try? await Task.sleep(for: .seconds(1))
            XCTAssertEqual(server.count, before, "nothing left the phone (whole page: \(whole))")
            _ = w
        }
        XCTAssertTrue(InvoicePaper.withPolicy(wholePage).contains("<head lang=\"en\"><meta http-equiv=\"Content-Security-Policy\""))
    }

    /// WebKit's content process can be ended before the paper is drawn; the
    /// paper asks again rather than leaving the sheet spinning, and stops
    /// asking once it is drawn.
    func testAPaperWhoseWebKitProcessDiesIsAskedAgain() async throws {
        let paper = InvoicePaper()
        let w = host(paper.webView)
        await waitUntil(10) { paper.rulesSettled }
        paper.show(InvoiceDocument(html: "<p>INV-1</p>", arabicNumerals: false, selector: "p"), filename: "x.pdf")
        paper.webViewWebContentProcessDidTerminate(paper.webView)
        XCTAssertEqual(paper.restarts, 1)
        await waitUntil(90) { paper.drawn }
        XCTAssertTrue(paper.drawn, "drawn after being asked again")
        paper.webViewWebContentProcessDidTerminate(paper.webView)
        XCTAssertEqual(paper.restarts, 1, "a drawn paper is left as it is")
        _ = w
    }

}

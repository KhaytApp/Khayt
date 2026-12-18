import XCTest
import CryptoKit
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/// "Printed outside Khayt" on the phone (Mac #2751, Figma page 29 frame 6),
/// against the routes' agreed shape: `GET /api/machines/:id/history` and
/// `POST /api/orders/:id/printed-outside`, a signed, enrolled phone only.
@MainActor
final class PrintedOutsideTests: XCTestCase {

    private static let identity = "outside-identity"
    private var saved: (String, Int, String, Bool, Bool, DeviceKey.Credential?, String)?
    private var settings: ConnectionSettings?

    override func setUp() {
        OutsideMac.reset()
        L10n.setLanguage(.en)
    }

    override func tearDown() {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.device, s.macIdentityKey) = saved
        }
        L10n.setLanguage(.system)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.device, s.macIdentityKey)
        s.host = OutsideMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.macIdentityKey = Self.identity
        s.device = .init(deviceId: "dev_outside01", key: Data(repeating: 7, count: 32).base64EncodedString(),
                         identityKey: Self.identity)
        return KhaytAPIClient(settings: s, protocols: [OutsideMac.self], withBook: false)
    }

    // ── The history ──────────────────────────────────────────────────

    func testTheHistoryIsTheEndedPrintsNewestFirst() async throws {
        // The pinned shape (Dev Hub with Electron): `{prints:[…]}`, endedAt
        // ISO 8601 UTC.
        OutsideMac.history = (200, #"""
        {"prints":[
         {"id":"00004D","filename":"Hook.gcode","status":"completed","endedAt":"2026-11-28T03:20:00Z","durationS":3600,"timelapse":null},
         {"id":"00004F","filename":"Lid.gcode","status":"in_progress","endedAt":null,"durationS":100,"timelapse":null},
         {"id":"00004E","filename":"Bracket.gcode","status":"cancelled","endedAt":"2026-11-28T10:00:00.250Z","durationS":7680,"timelapse":{"sizeBytes":59000000}}]}
        """#, true)
        let answer = await client().printerHistory(machineId: "u1")
        guard case .prints(let prints) = answer else { return XCTFail("\(answer)") }
        XCTAssertEqual(prints.map(\.id), ["00004E", "00004D"], "a running print is not offered; newest first")
        XCTAssertEqual(prints[0].timelapse?.sizeBytes, 59_000_000)
        XCTAssertEqual(prints[1].endedAt, ISO8601DateFormatter().date(from: "2026-11-28T03:20:00Z"))
        XCTAssertNil(prints[1].timelapse)
        XCTAssertTrue(prints[0].line().hasPrefix("Cancelled \u{2068}"), "the date is isolated in the sentence")
        XCTAssertTrue(prints[1].line().hasPrefix("Finished "))
        XCTAssertEqual(OutsideMac.asked, ["GET /api/machines/u1/history"])
        XCTAssertTrue(OutsideMac.signedRequests.allSatisfy { $0 }, "signed by this phone")
    }

    /// Not the pinned shape, still read: a bare array, epoch seconds or
    /// milliseconds.
    func testOtherSpellingsOfTheHistoryAreStillRead() {
        let body = Data(#"[{"id":7,"status":"completed","endedAt":1764300000},{"id":"8","status":"error","endedAt":1764300100000}]"#.utf8)
        guard case .prints(let prints) = PrintedOutside.readHistory(status: 200, body: body, signed: true) else { return XCTFail() }
        XCTAssertEqual(prints.map(\.id), ["8", "7"])
        XCTAssertEqual(prints[1].endedAt, Date(timeIntervalSince1970: 1_764_300_000))
        XCTAssertEqual(prints[0].endedAt, Date(timeIntervalSince1970: 1_764_300_100))
    }

    /// The Mac's `TimelapseLine.size`, the same expression: «59 MB» in
    /// English, the Arabic unit in Arabic, never the Latin «MB» there.
    func testASizeIsWrittenAsTheMacWritesIt() {
        XCTAssertEqual(PrintedOutside.size(59_000_000, locale: Locale(identifier: "en")), "59 MB")
        let ar = PrintedOutside.size(34_000_000, locale: Locale(identifier: "ar"))
        let mac = Measurement(value: 34, unit: UnitInformationStorage.megabytes)
            .formatted(.measurement(width: .abbreviated, usage: .asProvided,
                                    numberFormatStyle: .number.precision(.fractionLength(0))).locale(Locale(identifier: "ar")))
        XCTAssertEqual(ar, mac)
        XCTAssertFalse(ar.contains("MB"), "Arabic writes its own unit: \(ar)")
        XCTAssertEqual(PrintedOutside.size(0), "—")
    }

    func testAMacWithoutTheRouteIsSaidPlainly() async {
        OutsideMac.history = (404, #"{"error":"Not found"}"#, true)
        let answer = await client().printerHistory(machineId: "u1")
        XCTAssertEqual(answer, .notServed)
        OutsideMac.keep = (404, #"{"error":"Not found"}"#, true)
        let kept = await client().keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "00004E", finish: false)
        XCTAssertEqual(kept, .notServed)
    }

    func testAnAnswerNobodySignedIsNotBelieved() async {
        OutsideMac.history = (200, #"[{"id":"1","status":"completed","endedAt":1764300000}]"#, false)
        let answer = await client().printerHistory(machineId: "u1")
        XCTAssertEqual(answer, .unreachable)
        OutsideMac.keep = (200, #"{"ok":true}"#, false)
        let kept = await client().keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "1", finish: false)
        XCTAssertEqual(kept, .unreachable)
    }

    func testAPrinterThatDoesNotAnswerSaysWhy() async {
        OutsideMac.history = (502, #"{"error":"timed out"}"#, true)
        let answer = await client().printerHistory(machineId: "u1")
        XCTAssertEqual(answer, .unreadable("timed out"))
    }

    // ── The write ────────────────────────────────────────────────────

    func testKeepSendsThePrinterThePrintAndWhetherToFinish() async throws {
        OutsideMac.keep = (200, #"{"ok":true}"#, true)
        let kept = await client().keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "00004E", finish: true)
        XCTAssertEqual(kept, .kept)
        XCTAssertEqual(OutsideMac.asked, ["POST /api/orders/J-1/printed-outside"])
        let body = try XCTUnwrap(OutsideMac.lastBody)
        let sent = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(sent["machineId"] as? String, "u1")
        XCTAssertEqual(sent["historyId"] as? String, "00004E")
        XCTAssertEqual(sent["finish"] as? Bool, true)
        XCTAssertEqual(Set(sent.keys), ["machineId", "historyId", "finish"], "no paths, no time-lapse: the server matches it")
    }

    /// Review Dec 2, L15: Keep again after an answer that did not count
    /// (unsigned) is the same request with the same key; once the Mac has
    /// answered, a later Keep is a new one.
    func testKeepAgainAfterNoAnswerSendsTheSameKey() async {
        let api = client()
        OutsideMac.keep = (200, #"{"ok":true}"#, false)
        let first = await api.keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "7", finish: true)
        XCTAssertEqual(first, .unreachable)
        OutsideMac.keep = (200, #"{"ok":true}"#, true)
        _ = await api.keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "7", finish: true)
        _ = await api.keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "7", finish: true)
        XCTAssertEqual(OutsideMac.keys.count, 3)
        XCTAssertNotNil(OutsideMac.keys[0])
        XCTAssertEqual(OutsideMac.keys[0], OutsideMac.keys[1], "a retry is the same request")
        XCTAssertNotEqual(OutsideMac.keys[1], OutsideMac.keys[2], "answered: the next Keep is new")
    }

    func testTheServersRefusalIsShownInItsWords() async {
        OutsideMac.keep = (409, #"{"ok":false,"error":"That job is a quote."}"#, true)
        let kept = await client().keepPrintedOutside(orderId: "J-1", machineId: "u1", historyId: "1", finish: false)
        XCTAssertEqual(kept, .refused("That job is a quote."))
        XCTAssertEqual(PrintedOutside.readKept(status: 404, body: Data(#"{"error":"Order not found"}"#.utf8), signed: true),
                       .refused("Order not found"), "a 404 naming the job is an answer, not a missing route")
        // Review Dec 2, L14: an unsigned 404 puts no words of its own on screen.
        XCTAssertEqual(PrintedOutside.readKept(status: 404, body: Data(#"{"error":"Call +966 now"}"#.utf8), signed: false),
                       .unreachable)
        XCTAssertEqual(PrintedOutside.readKept(status: 404, body: Data(#"{"error":"Not found"}"#.utf8), signed: false),
                       .notServed, "a plain missing route signs nothing and has nothing to forge")
    }

    // ── Who is offered what ──────────────────────────────────────────

    func testOnlyAConnectedInServicePrinterThatKeepsAHistoryIsOffered() throws {
        let book: [String: Any] = ["machines": [
            ["id": "u1", "name": "Baby U1", "printerApi": ["type": "moonraker"]],
            ["id": "x1", "name": "Bambu X1C", "printerApi": ["type": "bambu"]],
            ["id": "u2", "name": "U1 two", "printerApi": ["type": "moonraker"], "isOffline": true],
            ["id": "m3", "name": "Manual"],
        ]]
        let data = try JSONSerialization.data(withJSONObject: book["machines"]!)
        let fromBook = try JSONDecoder().decode([MachineInfo].self, from: data)
        XCTAssertEqual(PrintedOutside.printers(fromBook).map(\.id), ["u1"])
        // The wire says only that a printer is connected: offered, and the
        // server answers for the rest.
        let wire = [MachineInfo(id: "w1", name: "W", type: nil, status: nil, hasPrinterApi: true),
                    MachineInfo(id: "w2", name: "V", type: nil, status: nil, hasPrinterApi: false)]
        XCTAssertEqual(PrintedOutside.printers(wire).map(\.id), ["w1"])

        XCTAssertFalse(PrintedOutside.offered(status: "quote"))
        XCTAssertFalse(PrintedOutside.offered(status: "cancelled"))
        XCTAssertTrue(PrintedOutside.offered(status: "printing"))
        XCTAssertTrue(PrintedOutside.offersFinish(status: "pending"))
        XCTAssertFalse(PrintedOutside.offersFinish(status: "qc"))
    }

    func testTheWordsAreInAllNineLanguages() throws {
        let bundle = Bundle(for: KhaytAPIClient.self)
        let en = try table("en", bundle)
        let keys = en.keys.filter { $0.hasPrefix("outside.") }
        XCTAssertEqual(keys.count, 26, "20, and six refusals said in the phone's language")
        for lang in ["ar", "de", "fr", "es", "pt-BR", "ja", "zh-Hans", "tr"] {
            let t = try table(lang, bundle)
            for k in keys {
                let v = try XCTUnwrap(t[k], "\(k) in \(lang)")
                XCTAssertEqual(Self.specifiers(v), Self.specifiers(en[k]!), "\(k) in \(lang) fills the same blanks")
            }
        }
        XCTAssertTrue(try table("ar", bundle)["outside.mark_finished"]!.contains("الطلب"), "a job is «الطلب»")
    }

    private func table(_ lang: String, _ bundle: Bundle) throws -> [String: String] {
        let path = try XCTUnwrap(bundle.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: lang), lang)
        return try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String], lang)
    }

    private static func specifiers(_ s: String) -> [String] {
        let r = try! NSRegularExpression(pattern: "%(\\d\\$)?@")
        return r.matches(in: s, range: NSRange(s.startIndex..., in: s)).map { (s as NSString).substring(with: $0.range) }.sorted()
    }

    // ── The looks, beside the frame ──────────────────────────────────

    /// With `TEST_RUNNER_KHAYT_SHOTS=<dir>`, each look is written there as a PNG.
    func testTheSheetDraws() throws {
        let started = Date()
        defer { XCTAssertLessThan(Date().timeIntervalSince(started), 60, "the twelve looks took too long to draw") }
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        let order = QueueOrder(id: "J-1", project: "Bracket", client: "Noura", status: "printing",
                               machine: nil, machineId: nil, dueDate: nil, priority: nil, jobNumber: "S-1041")
        let printers = [MachineInfo(id: "u1", name: "Baby U1", type: nil, status: nil, hasPrinterApi: true),
                        MachineInfo(id: "u2", name: "Big U1", type: nil, status: nil, hasPrinterApi: true)]
        let prints = [
            PrintedOutside.Print(id: "00004E", filename: "Bracket_PLA_0.2mm.gcode", status: "completed",
                                 endedAt: Date(timeIntervalSince1970: 1_795_867_200), durationS: 7680, timelapse: .init(sizeBytes: 59_000_000)),
            PrintedOutside.Print(id: "00004D", filename: "Hook.gcode", status: "cancelled",
                                 endedAt: Date(timeIntervalSince1970: 1_795_836_000), durationS: 1500, timelapse: nil),
        ]
        let looks: [(String, PrintedOutside.History?, String?, String?)] = [
            ("chosen", .prints(prints), "00004E", nil),
            ("not-served", .notServed, nil, nil),
            ("empty", .prints([]), nil, nil),
        ]
        for lang in [AppLanguage.en, .ar] {
            L10n.setLanguage(lang)
            for dark in [false, true] {
                for (name, history, chosen, problem) in looks {
                    let view = PrintedOutsideContent(order: order, printers: printers, machineId: "u1", history: history,
                                                     chosen: chosen, finish: .constant(true), problem: problem,
                                                     onPrinter: { _ in }, onPrint: { _ in }, onKeep: {})
                        .padding(16).frame(width: 393).background(KhaytDesign.ground)
                        .environment(\.layoutDirection, lang == .ar ? .rightToLeft : .leftToRight)
                        .environment(\.colorScheme, dark ? .dark : .light)
                    let image = try Self.hosted(view, dark: dark)
                    XCTAssertGreaterThan(image.size.height, 200, "\(name) \(lang) drew")
                    // Text, rows and controls, not a blank page: the words and
                    // the toggle are a few percent of the picture at least.
                    XCTAssertGreaterThan(Self.ink(image), 0.02, "\(name) \(lang) \(dark ? "dark" : "light") is blank")
                    if let out, let png = image.pngData() {
                        try png.write(to: out.appending(path: "outside-\(name)-\(lang.rawValue)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
        }
    }
}

extension PrintedOutsideTests {
    /// The view drawn in a real window, as the screen draws it: unlike
    /// `ImageRenderer`, this draws a `Toggle` (and any other UIKit-backed
    /// control) instead of a placeholder.
    static func hosted(_ view: some View, dark: Bool, width: CGFloat = 393) throws -> UIImage {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        // The height SwiftUI lays the content out at, measured by
        // `ImageRenderer` (whose layout is right even where its drawing of a
        // control is not); `sizeThatFits` on the host came out short and
        // squeezed the rows together.
        let measure = ImageRenderer(content: view.frame(width: width))
        measure.scale = 1
        let height = try XCTUnwrap(measure.uiImage).size.height
        let host = UIHostingController(rootView: AnyView(view))
        host.safeAreaRegions = []
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        window.frame = CGRect(x: 0, y: 0, width: width, height: max(1, height))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        // The layer tree, drawn here in the test's own process. Not
        // `drawHierarchy(afterScreenUpdates: true)`: that waits for the render
        // server to commit a frame, and on a loaded simulator the frame never
        // came. One look then hung the whole "Companion unit tests" step until
        // CI killed it (run 50139904471, Dec 17).
        return UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { context in
            window.layer.render(in: context.cgContext)
        }
    }

    /// The share of the picture that is not the background: drawn at one
    /// point a pixel, every pixel compared with the top-left corner's colour.
    /// A blank or single-colour picture is 0.
    static func ink(_ image: UIImage) -> Double {
        guard let cg = image.cgImage else { return 0 }
        let w = max(1, Int(image.size.width)), h = max(1, Int(image.size.height))
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let drawn: Bool = px.withUnsafeMutableBytes { raw in
            guard let ctx = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { return 0 }
        let ground = Array(px[0..<4])
        var differ = 0
        for i in stride(from: 0, to: px.count, by: 4) {
            let d = (0..<4).map { abs(Int(px[i + $0]) - Int(ground[$0])) }.max() ?? 0
            if d > 24 { differ += 1 }
        }
        return Double(differ) / Double(w * h)
    }
}

/// A stand-in Mac that serves the two new routes, signed as the paired Mac
/// signs, and remembers what it was asked.
final class OutsideMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-outside.invalid"
    private static let lock = NSLock()
    nonisolated(unsafe) static var history: (Int, String, Bool) = (404, #"{"error":"Not found"}"#, true)
    nonisolated(unsafe) static var keep: (Int, String, Bool) = (404, #"{"error":"Not found"}"#, true)
    nonisolated(unsafe) private(set) static var asked: [String] = []
    nonisolated(unsafe) private(set) static var signedRequests: [Bool] = []
    nonisolated(unsafe) private(set) static var lastBody: Data?
    nonisolated(unsafe) private(set) static var keys: [String?] = []

    static func reset() {
        lock.withLock {
            asked = []; signedRequests = []; lastBody = nil; keys = []
            history = (404, #"{"error":"Not found"}"#, true); keep = (404, #"{"error":"Not found"}"#, true)
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? ""
        let method = request.httpMethod ?? "GET"
        let body = request.httpBody ?? request.httpBodyStream.map(Self.read)
        let (status, text, sign): (Int, String, Bool) = Self.lock.withLock {
            if path.hasSuffix("/history") || path.hasSuffix("/printed-outside") {
                Self.asked.append("\(method) \(path)")
                Self.signedRequests.append(request.value(forHTTPHeaderField: "x-khayt-device") != nil)
            }
            if path.hasSuffix("/printed-outside") {
                Self.lastBody = body
                Self.keys.append(request.value(forHTTPHeaderField: "Idempotency-Key"))
            }
            if path.hasSuffix("/history") { return Self.history }
            if path.hasSuffix("/printed-outside") { return Self.keep }
            return (404, #"{"error":"Not found"}"#, true)
        }
        let data = Data(text.utf8)
        var headers = ["Content-Type": "application/json"]
        if sign, let nonce = request.value(forHTTPHeaderField: "x-khayt-nonce") {
            let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            let signed = "khayt-reply-v1\n\(nonce)\n\(status)\n\(hash)"
            headers["x-khayt-reply-mac"] = Data(HMAC<SHA256>.authenticationCode(
                for: Data(signed.utf8), using: SymmetricKey(data: Data(repeating: 7, count: 32)))).base64EncodedString()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func read(_ stream: InputStream) -> Data {
        stream.open(); defer { stream.close() }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
        return data
    }

    /// The server's words are English and for the log: each known refusal is
    /// said in the phone's language, anything else is one plain line, never
    /// "HTTP 500" or "?" in red (Dec 1 review).
    func testARefusalIsSaidInThePhonesLanguageNeverAsTheServerWroteIt() {
        XCTAssertEqual(PrintedOutside.words("Machine not found"), L10n.tr("outside.why.no_machine"))
        XCTAssertEqual(PrintedOutside.words("Order not found"), L10n.tr("outside.why.no_job"))
        XCTAssertEqual(PrintedOutside.words("A quote, or a cancelled, shipped or delivered job, cannot be given a print."),
                       L10n.tr("outside.why.not_for_job"))
        XCTAssertEqual(PrintedOutside.words("That print is not in the printer's recent history any more."),
                       L10n.tr("outside.why.not_in_history"))
        XCTAssertEqual(PrintedOutside.words("This printer does not keep a history Khayt can read. Klipper printers (Moonraker) do, while in service."),
                       L10n.tr("outside.why.no_history"))
        for raw in ["HTTP 500", "?", "timed out"] { XCTAssertEqual(PrintedOutside.words(raw), L10n.tr("outside.why.other"), raw) }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let sheet = try? String(contentsOf: root.appending(path: "KhaytCompanion/Views/PrintedOutsideSheet.swift"), encoding: .utf8)
        XCTAssertTrue(sheet?.contains("problem = PrintedOutside.words(why)") == true)
        XCTAssertTrue(sheet?.contains("PrintedOutside.isolated(PrintedOutside.words(why))") == true)
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = NSDictionary(contentsOf: url) as? [String: String] ?? [:]
            for k in ["no_machine", "no_job", "no_history", "not_for_job", "not_in_history", "other"] {
                XCTAssertFalse((table["outside.why.\(k)"] ?? "").isEmpty, "\(lang) outside.why.\(k)")
            }
        }
    }

    /// A Saudi phone runs Umm al-Qura; a print's end is the book's Gregorian
    /// date, as everywhere else ("Finished Jmd. I 27, 1448 AH" before).
    func testAPrintsEndIsWrittenInTheBooksCalendar() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let src = try String(contentsOf: root.appending(path: "KhaytCompanion/Services/PrintedOutside.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("calendar: OwnerViews.bookCalendar"))
        let style = Date.FormatStyle(date: .abbreviated, time: .omitted, calendar: OwnerViews.bookCalendar).locale(Locale(identifier: "en_SA"))
        let day = ISO8601DateFormatter().date(from: "2026-11-28T12:00:00Z")!
        XCTAssertTrue(day.formatted(style).contains("2026"), day.formatted(style))
    }

}

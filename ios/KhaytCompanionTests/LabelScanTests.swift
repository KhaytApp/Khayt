import XCTest
import KhaytCore
import CoreNFC
@testable import KhaytCompanion

/// The phone reads the labels both desktops print, through `lib/scan.js`.
final class LabelScanTests: XCTestCase {
    func testEveryLabelTheDesktopsPrintIsReadForWhatItNames() async throws {
        let engine = try KhaytEngine()
        let spool = try await engine.scanCode("KHAYT-SPOOL:SP-201")
        XCTAssertEqual(spool.type, "spool"); XCTAssertEqual(spool.id, "SP-201")
        let order = try await engine.scanCode("KHAYT-ORDER:INV-2026-17")
        XCTAssertEqual(order.type, "order"); XCTAssertEqual(order.id, "INV-2026-17")
        let track = try await engine.scanCode("https://cloud.khaytapp.com/p/abc123DEF")
        XCTAssertEqual(track.type, "track"); XCTAssertEqual(track.token, "abc123DEF")
        let other = try await engine.scanCode("https://example.com/menu")
        XCTAssertEqual(other.type, "unknown", "a code that is not Khayt's is said to be so, not guessed at")
    }

    /// A spool tag's link, either form, opens the spool this phone holds;
    /// one it does not hold says so.
    @MainActor
    func testATagsLinkIsFollowedToItsSpool() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "label-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object([:]), "printLog": .array([]),
                                "inventory": .array([.object(["id": .string("S-12"), "material": .string("PLA"),
                                                              "weight": .number(720), "rev": .number(1)])])], scope: nil)
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        for text in ["https://khaytapp.com/s/S-12", "khayt://spool/S-12"] {
            guard case .spool(let s) = await api.followLabel(text) else { return XCTFail(text) }
            XCTAssertEqual(s.id, "S-12")
        }
        guard case .refused(let why) = await api.followLabel("https://khaytapp.com/s/S-99") else { return XCTFail() }
        XCTAssertEqual(why, L10n.tr("scan.label.missing"))
    }

    /// The tag keeps the filament record FIRST (a printer reads that) and
    /// carries the spool's link second (iOS takes the first URI record).
    func testATagFromASpoolCarriesItsLinkSecond() throws {
        let draft = SpoolDraft.from(spool: try JSONDecoder().decode(InventorySpool.self, from: Data(
            ##"{"id":"S-12","material":"PLA","weight":720,"color":"#1A1A1A","brand":"Bambu Lab"}"##.utf8)))
        let plain = try NFCEncoder.encode(draft: draft, standard: .openSpool)
        XCTAssertEqual(plain.records.count, 1)
        let linked = try NFCEncoder.encode(draft: draft, standard: .openSpool, spoolId: "S-12")
        XCTAssertEqual(linked.records.count, 2)
        XCTAssertEqual(linked.records[0].typeNameFormat, .media)
        XCTAssertEqual(linked.records[1].wellKnownTypeURIPayload()?.absoluteString, "https://khaytapp.com/s/S-12")
    }

    /// A floor phone keeps no book: it reads the label with an engine of its
    /// own and finds the spool in what the Mac sends.
    @MainActor
    func testAFloorPhoneReadsALabelFromTheMac() async throws {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        defer { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved }
        s.host = FloorMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = "operator"
        let api = KhaytAPIClient(settings: s, protocols: [FloorMac.self], withBook: false)
        guard case .spool(let spool) = await api.followLabel("KHAYT-SPOOL:S-12") else { return XCTFail("not followed") }
        XCTAssertEqual(spool.id, "S-12")
    }
}

final class FloorMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-floor.invalid"
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let ok = request.url?.path == "/api/inventory"
        let body = ok ? #"[{"id":"S-12","material":"PLA","weight":720}]"# : #"{"error":"Not found"}"#
        let response = HTTPURLResponse(url: request.url!, statusCode: ok ? 200 : 404, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

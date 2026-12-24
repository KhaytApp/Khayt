import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Before launch day a release build holds no connector anywhere: a connector
/// the Mac puts in the book reaches no list, no button, no field and no send
/// (`ConnectorLaunch.isOpen`). `debugClosed` makes this DEBUG test build
/// behave as that release build.
@MainActor
final class ConnectorLaunchGateTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "connector-gate-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        SettingsMac.reset()
        CompanionBook.editsRefused = nil
        ConnectorLaunch.debugClosed = false
    }

    override func tearDownWithError() throws {
        ConnectorLaunch.debugClosed = false
        CompanionBook.editsRefused = nil
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
        SettingsMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        s.host = SettingsMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, protocols: [SettingsMac.self], book: book)
        CompanionBook.editsRefused = nil
        return api
    }

    /// A real shop's book holding the two sample connectors, as the Mac would
    /// hand them over.
    private func shopWithConnectors() throws {
        guard case .array(let rows) = SampleShop.sampleConnectors else { return XCTFail("no sample connectors") }
        try book.replace(with: [
            "settings": .object(["shopName": .string("Ward"), "currency": .string("SAR"), "plugins": .array(rows)]),
            "printLog": .array([.object(["id": .string("J-1"), "status": .string("pending"), "project": .string("Vase"),
                                         "date": .string("2026-11-01"), "price": .number(100), "rev": .number(1)])]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara")])]),
        ], scope: nil)
    }

    func testTheReleaseSwitchIsStillOff() {
        XCTAssertFalse(ConnectorLaunch.launched, "flips only in the App Review build at the release flip, which is Turki's")
    }

    func testBeforeLaunchABookWithConnectorsShowsNone() async throws {
        try shopWithConnectors()
        let api = client()
        let open = await api.connectors()
        XCTAssertEqual(open.count, 2, "the fixture holds connectors: the gate is what hides them")

        ConnectorLaunch.debugClosed = true
        XCTAssertFalse(ConnectorLaunch.isOpen)
        let closed = await api.connectors()
        XCTAssertTrue(closed.isEmpty)
        XCTAssertFalse(ConnectorLaunch.showsMacHint(cloud: true, macSettingsAt: nil, connectorsEmpty: true, holdsBook: true),
                       "and no Settings hint either")
    }

    func testBeforeLaunchATapSendsNothing() async throws {
        try shopWithConnectors()
        let api = client()
        let list = await api.connectors()
        let lamha = try XCTUnwrap(list.first { $0.id == SampleShop.lamhaId })
        XCTAssertTrue(lamha.isActive)
        let action = try XCTUnwrap(lamha.actions.first)

        ConnectorLaunch.debugClosed = true
        let outcome = await api.runConnector(lamha, action: action, at: .order("J-1"))
        guard case .failed = outcome else { return XCTFail("sent before launch: \(outcome)") }
        XCTAssertEqual(SettingsMac.asked, [], "no request of any kind")
    }

    func testBeforeLaunchAFieldIsNotWritten() async throws {
        try shopWithConnectors()
        let api = client()
        let list = await api.connectors()
        let lamha = try XCTUnwrap(list.first { $0.id == SampleShop.lamhaId })
        let before = try book.read()

        ConnectorLaunch.debugClosed = true
        do {
            try await api.setConnectorFields(lamha, at: .order("J-1"), values: ["lamhaOrderId": .string("1")])
            XCTFail("written before launch")
        } catch {}
        XCTAssertEqual(try book.read(), before)
    }

    /// Every way into connectors asks the gate first.
    func testEveryWayInAsksTheGate() throws {
        let src = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/Connectors.swift")
        let text = try String(contentsOf: src, encoding: .utf8)
        for head in ["func connectors() async -> [Connector] {",
                     "func runConnector(_ c: Connector, action: Connector.Action, at place: ConnectorPlace,\n                      asked: Bool = false) async -> ConnectorOutcome {",
                     "func setConnectorFields(_ c: Connector, at place: ConnectorPlace, values: [String: JSONValue]) async throws {"] {
            let start = try XCTUnwrap(text.range(of: head), head)
            let firstLine = text[start.upperBound...].split(separator: "\n", maxSplits: 2)[0]
            XCTAssertTrue(firstLine.contains("guard ConnectorLaunch.isOpen"), "\(head) must ask the gate first")
        }
    }
}

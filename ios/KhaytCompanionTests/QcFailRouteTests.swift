import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Fail QC from a phone without the book (QF·7): `POST /api/orders/:id/qc-fail`
/// on the computer that holds it, only when that computer lists `qc-fail` in
/// its signed `can`. One keyed write; only a signed answer is believed; with
/// QC on, Scrap only (a reprint is a new priced job, made at the computer).
/// Bodies and codes are docs/LAN_API.md's, exactly.
@MainActor
final class QcFailRouteTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool, DeviceKey.Credential?, String)?
    private static let key = Data(repeating: 12, count: 32)
    private static let identity = "qcroute-mac-identity"
    private let path = "POST /api/orders/J-Q/qc-fail"
    private let scrapped = #"{"ok":true,"ending":"scrap","order":{"id":"J-Q","status":"qc","qcStatus":"fail","scrapped":true},"waste":{"id":"W-1"},"deducted":38}"#

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "qcroute-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
        try book.replace(with: store(qcOn: true, failed: false), scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey) = saved
        }
        try? FileManager.default.removeItem(at: dir)
        RoleMac.reset()
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    private func store(qcOn: Bool, failed: Bool) -> [String: JSONValue] {
        var job: [String: JSONValue] = ["id": .string("J-Q"), "status": .string("qc"), "project": .string("Clips"),
                                        "date": .string("2026-12-01"), "price": .number(164.04), "rev": .number(3)]
        if failed { job["qcStatus"] = .string("fail"); job["scrapped"] = .bool(true) }
        return [
            "settings": .object(["currency": .string("SAR"), "qc": .object(["enabled": .bool(qcOn)])]),
            "printLog": .array([.object(job)]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
            "operators": .array([.object(["id": .string("OP-SARA"), "name": .string("Sara")])]),
        ]
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    /// The computer's book as `GET /api/store` answers it.
    private func pulled(failed: Bool) throws -> String {
        let taken = BookScope.take(from: store(qcOn: true, failed: failed))
        let data = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        return String(decoding: data, as: UTF8.self)
    }

    /// A manager's phone paired by number (no book written here), its requests
    /// signed with its key, and a computer that signs its answers back.
    private func manager(_ can: Set<String>) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil {
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey)
        }
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = "manager"
        s.macIdentityKey = Self.identity
        s.device = .init(deviceId: "dev_qcphone01", key: Self.key.base64EncodedString(), identityKey: Self.identity)
        RoleMac.signKey = Self.key
        let api = KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
        api.debugSetMacCan(can)
        return api
    }

    private var form: QcFailPhone.Form {
        var f = QcFailPhone.Form()
        f.failureType = "layer_shift"; f.severity = "major"; f.reason = "  Shifted at layer 112  "
        f.grams = 38; f.inspector = "OP-SARA"
        return f
    }

    private func said(_ work: () async throws -> Void) async -> String? {
        do { try await work(); return nil } catch { return error.localizedDescription }
    }

    // MARK: - What is offered

    func testOfferedOnlyWhenTheComputerListsIt() throws {
        let none = manager([])
        XCTAssertFalse(none.mayWriteBook)
        XCTAssertFalse(none.mayFailQc, "QF·6: the greyed row")
        XCTAssertNil(none.qcFailState(orderId: "J-Q"))
        XCTAssertEqual(none.qcFailRefusal(orderId: "J-Q"), L10n.tr("qcfail.on_mac.why"))

        let granted = manager([KhaytAPIClient.RouteGrant.qcFail])
        XCTAssertEqual(KhaytAPIClient.RouteGrant.qcFail, "qc-fail", "the contract's key")
        XCTAssertTrue(granted.mayFailQc)
        let state = try XCTUnwrap(granted.qcFailState(orderId: "J-Q"))
        XCTAssertTrue(state.byRoute)
        XCTAssertTrue(state.reprintFlow, "the shop's QC setting, from the pulled book")
        XCTAssertFalse(state.offersReprint, "QF·7: Scrap only; a reprint is made at the computer")
    }

    func testTheSampleShopNeverSends() {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        settings?.isSampleShop = true
        XCTAssertFalse(api.failsQcByRoute)
    }

    func testAJobTheGateRefusesDoesNotOpen() throws {
        try book.replace(with: store(qcOn: true, failed: true), scope: nil)
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        XCTAssertNil(api.qcFailState(orderId: "J-Q"))
        XCTAssertEqual(api.qcFailRefusal(orderId: "J-Q"), L10n.tr("qcfail.scrapped"))
    }

    // MARK: - The request

    func testScrapIsOneKeyedSignedWriteWithTheContractsBody() async throws {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (200, scrapped)
        let before = try book.read()
        let done = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap)
        XCTAssertNil(done.reprintId)
        let sent = try XCTUnwrap(RoleMac.sent.first { $0.name == path })
        XCTAssertEqual(sent.body, [
            "failureType": .string("layer_shift"), "severity": .string("major"),
            "reason": .string("Shifted at layer 112"), "weight": .number(38),
            "inspector": .string("OP-SARA"), "outcome": .string("scrap"),
        ])
        XCTAssertNotNil(sent.key, "an Idempotency-Key: the route refuses a write without one")
        XCTAssertNil(api.pendingRoute(form: "qcfail:J-Q"), "answered: let go")
        XCTAssertTrue(RoleMac.asked.contains("GET /api/store"), "the book is pulled after: \(RoleMac.asked)")
        XCTAssertEqual(try book.read(), before, "nothing written on this phone")
        XCTAssertFalse(RoleMac.asked.contains("POST /api/store/deltas"))
        XCTAssertFalse(RoleMac.asked.contains("POST /api/waste"), "the waste row is the computer's")
    }

    func testWithQcOffTheOutcomeIsRequeue() async throws {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (200, #"{"ok":true,"ending":"requeue","order":{"id":"J-Q","status":"pending","qcStatus":"fail","scrapped":false},"waste":{},"deducted":38}"#)
        var f = form; f.inspector = ""
        _ = try await api.recordQcFailure(orderId: "J-Q", form: f, next: nil)
        let sent = try XCTUnwrap(RoleMac.sent.first { $0.name == path })
        XCTAssertEqual(sent.body["outcome"], .string("requeue"))
        XCTAssertNil(sent.body["inspector"], "nobody named: left out, never blanked")
    }

    func testAReprintIsNeverSent() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        let words = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .reprint(cost: "shop")) }
        XCTAssertEqual(words, L10n.tr("qcfail.reprint_on_computer"))
        XCTAssertFalse(RoleMac.asked.contains { $0.hasPrefix("POST") }, "\(RoleMac.asked)")
        XCTAssertNil(KhaytAPIClient.qcFailRouteBody(form, next: .reprint(cost: "billable")))
    }

    func testNoSeverityNothingIsSent() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        var f = form; f.severity = ""
        let words = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: f, next: .scrap) }
        XCTAssertEqual(words, L10n.tr("qcfail.severity_required"))
        XCTAssertFalse(RoleMac.asked.contains(path))
    }

    func testALostReplyIsResentWithTheSameKey() async throws {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (200, scrapped)
        RoleMac.dropNext = true
        _ = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
        XCTAssertNotNil(api.pendingRoute(form: "qcfail:J-Q"), "kept: the computer may have it")
        _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap)
        let keys = RoleMac.sent.filter { $0.name == path }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1], "the computer replays its first answer: the grams come off once")
    }

    func testADifferentFailureWhileOneIsUnansweredIsNotSent() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (200, scrapped)
        RoleMac.dropNext = true
        _ = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
        var other = form; other.grams = 12
        let words = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: other, next: .scrap) }
        XCTAssertEqual(words, L10n.tr("route.pending_differs"))
        XCTAssertEqual(RoleMac.sent.filter { $0.name == path }.count, 1)
    }

    // MARK: - Only a signed answer is believed

    func testAnUnsignedOrForgedAnswerIsNeverSuccess() async throws {
        for forged in [false, true] {
            RoleMac.reset()
            PendingRoutes.clearAll()
            let api = manager([KhaytAPIClient.RouteGrant.qcFail])
            RoleMac.answers[path] = (200, scrapped)
            if forged { RoleMac.wrongMac.insert(path) } else { RoleMac.unsigned.insert(path) }
            let words = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
            XCTAssertEqual(words, L10n.tr("route.reply_unchecked"), forged ? "forged" : "unsigned")
            XCTAssertNotNil(api.pendingRoute(form: "qcfail:J-Q"), "kept: the same request goes again")
            XCTAssertFalse(api.qcFailLanded("J-Q"), "nothing taken from the answer")
        }
    }

    func testAnUncheckedAnswerCountsOnlyWhenThePulledBookShowsIt() async throws {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (200, scrapped)
        RoleMac.unsigned.insert(path)
        RoleMac.answers["GET /api/store"] = (200, try pulled(failed: true))
        _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap)
        XCTAssertTrue(api.qcFailLanded("J-Q"))
        XCTAssertNil(api.pendingRoute(form: "qcfail:J-Q"), "the book says it landed: let go")
    }

    func testAnUnsignedRefusalIsNotTheComputers() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (409, #"{"error":"Not in QC","code":"not_in_qc"}"#)
        RoleMac.unsigned.insert(path)
        let words = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
        XCTAssertEqual(words, L10n.tr("route.reply_unchecked"))
    }

    // MARK: - Refusals, in words

    func testEachRefusalIsSaidInWords() async {
        let cases: [(Int, String, String)] = [
            (409, #"{"error":"x","code":"not_in_qc"}"#, L10n.tr("qcfail.not_in_qc")),
            (409, #"{"error":"x","code":"scrapped"}"#, L10n.tr("qcfail.scrapped")),
            (409, #"{"error":"x","code":"already_failed"}"#, L10n.tr("qcfail.already_failed")),
            (409, #"{"error":"x","code":"outcome_changed","params":{"ending":"requeue"}}"#, L10n.tr("qcfail.settings_changed")),
            (409, #"{"error":"x","code":"inspector_required"}"#, L10n.tr("qcfail.inspector_required")),
            (400, #"{"error":"x","code":"bad_severity"}"#, L10n.tr("qcfail.severity_required")),
            (400, #"{"error":"x","code":"severity_required"}"#, L10n.tr("qcfail.severity_required")),
            (400, #"{"error":"x","code":"unknown_inspector"}"#, L10n.tr("qcfail.inspector_gone")),
            (400, #"{"error":"x","code":"bad_weight","params":{"max":76}}"#, L10n.format("qcfail.too_heavy", "76")),
            (409, #"{"error":"x","code":"production_paused","params":{}}"#, L10n.tr("move.refused.production_paused")),
            (404, #"{"error":"Order not found","code":"gone"}"#, L10n.tr("route.order_gone")),
        ]
        for (status, body, words) in cases {
            RoleMac.reset()
            PendingRoutes.clearAll()
            let api = manager([KhaytAPIClient.RouteGrant.qcFail])
            RoleMac.answers[path] = (status, body)
            let got = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
            XCTAssertEqual(got, words, body)
            XCTAssertNil(api.pendingRoute(form: "qcfail:J-Q"), "a signed refusal is definitive: \(body)")
        }
    }

    /// The inspector left the team after the phone read the roster: nothing
    /// written, the book pulled for the new roster, and the sheet told so.
    func testAnInspectorWhoLeftTheTeamRetakesTheRoster() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (400, #"{"ok":false,"code":"unknown_inspector"}"#)
        do {
            _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap)
            XCTFail("a refusal is never success")
        } catch {
            XCTAssertEqual(error as? QcFailPhone.InspectorGone, QcFailPhone.InspectorGone())
            XCTAssertEqual(error.localizedDescription, L10n.tr("qcfail.inspector_gone"))
        }
        XCTAssertTrue(RoleMac.asked.contains("GET /api/store"), "the roster is taken again: \(RoleMac.asked)")
        XCTAssertNil(api.pendingRoute(form: "qcfail:J-Q"), "a signed refusal is definitive")
    }

    func testABusyComputerKeepsTheKey() async {
        let api = manager([KhaytAPIClient.RouteGrant.qcFail])
        RoleMac.answers[path] = (503, #"{"ok":false,"reason":"busy"}"#)
        _ = await said { _ = try await api.recordQcFailure(orderId: "J-Q", form: form, next: .scrap) }
        XCTAssertNotNil(api.pendingRoute(form: "qcfail:J-Q"), "not kept by the computer: the same request goes again")
    }
}

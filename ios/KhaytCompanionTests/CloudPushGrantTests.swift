import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A live permission bypass (Dec 5): a manager phone the Mac refuses
/// `book:write` (H1) sent the same edits up the Khayt Cloud chain, which the
/// Mac folds into its book. The cloud push now asks the Mac's grant on a phone
/// paired with a Mac by number; with no Mac, the cloud role decides as before.
@MainActor
final class CloudPushGrantTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "cloud-grant-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private static let shop: [String: JSONValue] = [
        "settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
        "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "rev": .number(1)])]),
    ]

    /// A phone with one unsent edit, signed in to a fake cloud as `cloudRole`.
    /// `macRole` nil: no Mac at all; "pin": paired by the owner PIN;
    /// "revoked": paired by number, the role gone; "wrong-pin": a manager's
    /// number pairing whose `pairedByCode` a wrong PIN cleared, role held;
    /// else paired by number with that role.
    private func phone(macRole: String?, cloudRole: String) throws -> (KhaytAPIClient, CloudSyncTests.FakeCloud) {
        // Process-wide, set by whichever client last looked: a phone set up
        // earlier in the same test (a viewer's) must not refuse this one's edit.
        CompanionBook.editsRefused = nil
        try book.replace(with: Self.shop, scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("phone") }
        let s = ConnectionSettings()
        settings = s
        // Once per test: a second phone in the same test must not save the
        // first one's settings as the ones to put back.
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.isSampleShop = false
        switch macRole {
        case nil:
            s.host = ""; s.pin = ""; s.isPaired = false; s.pairedByCode = false; s.deviceRole = nil
        case "revoked"?:
            s.host = "khayt-grant.invalid"; s.pin = ""; s.isPaired = true; s.pairedByCode = true; s.deviceRole = nil
        case "wrong-pin"?:
            s.host = "khayt-grant.invalid"; s.pin = "00000000"; s.isPaired = true; s.pairedByCode = false; s.deviceRole = "manager"
        case "pin"?:
            s.host = "khayt-grant.invalid"; s.pin = "12345678"; s.isPaired = true; s.pairedByCode = false; s.deviceRole = nil
        case let role?:
            s.host = "khayt-grant.invalid"; s.pin = ""; s.isPaired = true; s.pairedByCode = true; s.deviceRole = role
        }
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let cloud = CloudSyncTests.FakeCloud(dek: key)
        try cloud.setBase(Self.shop, rev: 1)
        let api = KhaytAPIClient(settings: s, book: book)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: cloudRole, seenRev: nil))
        api.cloudFetchForTesting = { try cloud.answer($0) }
        return (api, cloud)
    }

    private func pushes(_ cloud: CloudSyncTests.FakeCloud) -> Int {
        cloud.requests.filter { $0.httpMethod == "POST" && ($0.url?.path.hasSuffix("/deltas") ?? false) }.count
    }

    func testAManagerTheMacRefusesBookWriteSendsNothingUpTheCloud() async throws {
        let (api, cloud) = try phone(macRole: "manager", cloudRole: "manager")
        defer { api.setCloudForTesting(nil) }
        XCTAssertFalse(api.mayWriteBook)
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .heldForOwner, "said as held for the owner, not as a viewer's read-only")
        XCTAssertGreaterThan(cloud.requests.count, 0, "the round ran (it pulled)")
        XCTAssertEqual(pushes(cloud), 0, "a phone the Mac refuses book:write wrote the book through the cloud")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "its edit stays pending, for the owner's import")
    }

    func testAPhoneTheMacGrantsBookWriteStillPushes() async throws {
        let (api, cloud) = try phone(macRole: "owner", cloudRole: "manager")
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
    }

    func testAPhonePairedByTheOwnerPinStillPushes() async throws {
        let (api, cloud) = try phone(macRole: "pin", cloudRole: "owner")
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
    }

    func testACloudOnlyManagerStillPushes() async throws {
        let (api, cloud) = try phone(macRole: nil, cloudRole: "manager")
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1, "with no Mac, the cloud role decides")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The line at the top (`cloudNeedsComputer`) through the real round: said
    /// while the cloud takes nothing, with the sentence of its own reason, and
    /// gone after the next round that sends.
    func testALaterGoodRoundClearsTheWaitingLine() async throws {
        let (api, cloud) = try phone(macRole: nil, cloudRole: "manager")
        defer { api.setCloudForTesting(nil) }
        cloud.chainFull = true
        _ = await api.syncThroughCloud()
        XCTAssertTrue(api.cloudNeedsComputer)
        XCTAssertFalse(api.cloudTooLarge)
        XCTAssertEqual(api.cloudProblem, L10n.tr("cloud.needs_mac"))
        XCTAssertEqual(api.pendingCount, 1)

        cloud.chainFull = false
        cloud.bodyTooLarge = true
        _ = await api.syncThroughCloud()
        XCTAssertTrue(api.cloudNeedsComputer)
        XCTAssertTrue(api.cloudTooLarge)
        XCTAssertEqual(api.cloudProblem, L10n.tr("cloud.too_large"), "never the server's English")
        XCTAssertEqual(api.pendingCount, 1, "nothing dropped")

        cloud.bodyTooLarge = false
        _ = await api.syncThroughCloud(byHand: true)
        XCTAssertFalse(api.cloudNeedsComputer)
        XCTAssertFalse(api.cloudTooLarge)
        XCTAssertNil(api.cloudProblem)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// A batch refused for its size, then rounds nobody asked for: it is not
    /// uploaded again, and the line stays. (`TooLargeHold`)
    private func refusedForSize() async throws -> (KhaytAPIClient, CloudSyncTests.FakeCloud) {
        let (api, cloud) = try phone(macRole: nil, cloudRole: "manager")
        cloud.bodyTooLarge = true
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
        for _ in 0..<3 { _ = await api.syncThroughCloud() }
        XCTAssertEqual(pushes(cloud), 1, "the same batch went up again")
        XCTAssertTrue(api.cloudTooLarge)
        XCTAssertEqual(api.pendingCount, 1)
        return (api, cloud)
    }

    func testTheSameTooLargeBatchGoesUpAgainAfterLongerAndLongerWaits() async throws {
        let (api, cloud) = try await refusedForSize()
        defer { api.setCloudForTesting(nil) }
        api.tooLargeHold.now = { ContinuousClock.now + .seconds(14 * 60) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
        api.tooLargeHold.now = { ContinuousClock.now + .seconds(16 * 60) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 2)
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 2, "and from that one")
        // From the second refusal (16 min) an hour, from the third (77 min) four, and four again.
        for (minutes, sent) in [(75, 2), (77, 3), (77 + 239, 3), (77 + 241, 4), (77 + 241 + 239, 4), (77 + 241 + 241, 5)] {
            api.tooLargeHold.now = { ContinuousClock.now + .seconds(minutes * 60) }
            _ = await api.syncThroughCloud()
            XCTAssertEqual(pushes(cloud), sent, "after \(minutes) minutes")
        }
        // An edit starts over: at once, then 15 minutes.
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("shorter") }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 6)
        api.tooLargeHold.now = { ContinuousClock.now + .seconds((77 + 241 + 241 + 16) * 60) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 7)
    }

    func testAnEditSendsATooLargeBatchAtOnce() async throws {
        let (api, cloud) = try await refusedForSize()
        defer { api.setCloudForTesting(nil) }
        // The same record again: as many changes wait as before.
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("shorter") }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 2)
    }

    func testSyncNowSendsATooLargeBatchAtOnceAndOnlyOnce() async throws {
        let (api, cloud) = try await refusedForSize()
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud(byHand: true)
        XCTAssertEqual(pushes(cloud), 2, "one press, one upload")
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 2)
        api.tooLargeHold.now = { ContinuousClock.now + .seconds(16 * 60) }
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 3, "pressed by hand: 15 minutes again, not an hour")
    }

    /// Another device's change makes the batch no smaller: it comes down, and
    /// nothing goes up.
    func testAMovedCloudDoesNotGetATooLargeBatchAgain() async throws {
        let (api, cloud) = try await refusedForSize()
        defer { api.setCloudForTesting(nil) }
        var other = Self.shop
        other["machines"] = .array([.object(["id": .string("M-1"), "name": .string("X1"), "rev": .number(1)])])
        try cloud.setBase(other, rev: 2)
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
        XCTAssertNotNil(ImportHold.row(try book.read(), "machines/M-1"), "every round still pulls")
        XCTAssertEqual(api.pendingCount, 1)
    }

    /// The hold is the cloud's alone: another shop starts afresh, and the size
    /// of one batch is worked out once.
    func testTheHoldIsForOneShopAndMeasuresOnce() {
        let hold = TooLargeHold()
        let row: JSONValue = .object(["collection": .string("clients"),
                                      "record": .object(["id": .string("C-1"), "rev": .number(2)])])
        let out = KhaytEngine.Outbox(deltas: [row], tombstones: [], cursor: .null, settingsDiffer: false)
        let a = TooLargeHold.Batch(shopId: "a", out), b = TooLargeHold.Batch(shopId: "b", out)
        var times = 0
        for _ in 0..<3 { XCTAssertTrue(hold.isTooLarge(a) { times += 1; return true }) }
        XCTAssertEqual(times, 1)
        hold.wasRefused(a)
        XCTAssertFalse(hold.mayTry(a))
        XCTAssertTrue(hold.mayTry(b))
        hold.now = { ContinuousClock.now + .seconds(24 * 3600) }
        XCTAssertTrue(hold.mayTry(a), "nothing changed here for a day: tried all the same")
    }

    /// A phone its Mac revoked (paired by number, no role now) and one whose
    /// number pairing a wrong PIN half-cleared (role held): neither is an
    /// owner, neither pushes (#3035 review).
    func testARevokedPhoneAndAWrongPinPhoneDoNotPush() async throws {
        for mac in ["revoked", "wrong-pin"] {
            let (api, cloud) = try phone(macRole: mac, cloudRole: "owner")
            _ = await api.syncThroughCloud()
            XCTAssertEqual(pushes(cloud), 0, mac)
            await api.refreshPendingCount()
            XCTAssertEqual(api.pendingCount, 1, mac)
            api.setCloudForTesting(nil)
        }
    }

    /// A cloud operator: the cloud role writes, so with no Mac it pushes,
    /// and with a Mac the Mac's grant decides.
    func testACloudOperator() async throws {
        let (api, cloud) = try phone(macRole: nil, cloudRole: "operator")
        defer { api.setCloudForTesting(nil) }
        XCTAssertTrue(CloudSession(url: "https://cloud.test", shopId: "s", token: "t", dek: Data(count: 32),
                                   role: "operator", seenRev: nil).canWrite)
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushes(cloud), 1)
    }

    /// The pairing screen clears a number pairing only once the PIN is
    /// accepted, and its role with it.
    func testAWrongPinLeavesTheNumberPairingAsItWas() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/PairingView.swift"), encoding: .utf8)
        let connect = try XCTUnwrap(src.range(of: "    private func connect() async {"))
        let body = String(src[connect.lowerBound...].prefix(2200))
        let refused = try XCTUnwrap(body.range(of: "pinRefused = true"))
        let cleared = try XCTUnwrap(body.range(of: "settings.pairedByCode = false"))
        XCTAssertLessThan(refused.lowerBound, cleared.lowerBound, "cleared before the PIN was accepted")
        XCTAssertTrue(body.contains("settings.deviceRole = nil"))
    }

    /// The rule itself, every case, including a phone paired by number whose
    /// role is not known yet (read as a viewer: no push) and a cloud viewer.
    func testTheRule() throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        let api = KhaytAPIClient(settings: s, book: book)
        func session(_ role: String) -> CloudSession {
            CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "t", dek: Data(count: 32), role: role, seenRev: nil)
        }
        s.isSampleShop = false
        s.pairedByCode = true
        for (role, may) in [("owner", true), ("manager", false), ("operator", false), ("viewer", false)] {
            s.deviceRole = role
            XCTAssertEqual(api.mayPushBookToCloud(session("owner")), may, "Mac role \(role)")
        }
        s.deviceRole = nil
        XCTAssertFalse(api.mayPushBookToCloud(session("owner")), "a Mac role not known yet")
        s.pairedByCode = false
        s.deviceRole = "manager"
        XCTAssertFalse(api.mayPushBookToCloud(session("owner")), "a Mac role held after a wrong PIN")
        s.deviceRole = nil
        XCTAssertTrue(api.mayPushBookToCloud(session("manager")))
        XCTAssertFalse(api.mayPushBookToCloud(session("viewer")), "a cloud viewer never pushes")
    }
}

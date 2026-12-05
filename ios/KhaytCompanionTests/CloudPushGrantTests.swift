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
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private static let shop: [String: JSONValue] = [
        "settings": .object(["currency": .string("SAR")]),
        "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "rev": .number(1)])]),
    ]

    /// A phone with one unsent edit, signed in to a fake cloud as `cloudRole`.
    /// `macRole` nil: no Mac at all; "pin": paired by the owner PIN; else
    /// paired by number with that role.
    private func phone(macRole: String?, cloudRole: String) throws -> (KhaytAPIClient, CloudSyncTests.FakeCloud) {
        try book.replace(with: Self.shop, scope: nil)
        try book.updateRecord(collection: "clients", id: "C-1") { $0["notes"] = .string("phone") }
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.isSampleShop = false
        switch macRole {
        case nil:
            s.host = ""; s.pin = ""; s.isPaired = false; s.pairedByCode = false; s.deviceRole = nil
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
        _ = await api.syncThroughCloud()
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
        XCTAssertTrue(api.mayPushBookToCloud(session("manager")))
        XCTAssertFalse(api.mayPushBookToCloud(session("viewer")), "a cloud viewer never pushes")
    }
}

import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Khayt Vault on the phone (iPhone parity phase 7a, signed frame 290:117):
/// the shop's sealed files opened with the shop key, and nothing secret in
/// what the phone shows or logs.
final class PhoneVaultTests: XCTestCase {
    private let dek = Data((0..<32).map { UInt8($0) })
    private var vaultKey: Data { (try? VaultKeys(shopDek: dek))!.vaultKey }

    /// A feed row whose meta is sealed under `key` for the head version.
    private func row(_ id: String, name: String, path: String, head: Int = 1, versions: Int = 1,
                     created: String, key: Data? = nil, trashed: Bool = false) throws -> VaultClient.FeedFile {
        let upload = "up-\(id)-\(head)"
        let meta = VaultMeta(seq: 1, uploadId: upload, manifestHash: String(repeating: "a", count: 64), size: 1000,
                             sha256: String(repeating: "b", count: 64), name: name, path: path, kind: "model")
        let sealed = try VaultCrypto.encryptMeta(vaultKey: key ?? vaultKey, fileId: id, uploadId: upload,
                                                 json: try JSONEncoder().encode(meta))
        var o: [String: Any] = ["fileId": id, "head": head, "meta": sealed.base64EncodedString(), "metaRev": 1,
                                "versions": (1...versions).map { v -> [String: Any] in
                                    ["version": v, "bytes": 1016, "chunks": 1, "chunkBytes": VaultCrypto.chunkBytes,
                                     "uploadId": v == head ? upload : "up-\(id)-\(v)", "wrappedKey": "AA==",
                                     "manifestHash": String(repeating: "a", count: 64),
                                     "createdAt": v == head ? created : "2026-10-01T00:00:00Z", "deviceId": "mac-1"]
                                }]
        if trashed { o["trashedAt"] = "2026-11-30T00:00:00Z" }
        return try JSONDecoder().decode(VaultClient.FeedFile.self, from: JSONSerialization.data(withJSONObject: o))
    }

    func testTheShopsFilesAreOpenedWithItsKeyNewestFirst() throws {
        let rows = [
            try row("f1", name: "Cable clip set.stl", path: "Parts/Cable clip set.stl", created: "2026-11-28T09:00:00Z"),
            try row("f2", name: "Drone arm v4.3mf", path: "Parts/Drone arm v4.3mf", head: 3, versions: 3, created: "2026-12-01T09:00:00Z"),
        ]
        let files = KhaytAPIClient.vaultFiles(rows, vaultKey: vaultKey)
        XCTAssertEqual(files.map(\.name), ["Drone arm v4.3mf", "Cable clip set.stl"])
        XCTAssertEqual(files.first?.folder, "Parts")
        XCTAssertEqual(files.first?.versions.map(\.version), [3, 2, 1])
        XCTAssertEqual(files.first?.size, 1000)
    }

    func testARecordAnotherKeySealedOrATrashedFileIsLeftOut() throws {
        let rows = [
            try row("f1", name: "Mine", path: "Mine", created: "2026-11-28T09:00:00Z"),
            try row("f2", name: "Not ours", path: "Not ours", created: "2026-11-28T09:00:00Z", key: Data(repeating: 7, count: 32)),
            try row("f3", name: "Binned", path: "Binned", created: "2026-11-28T09:00:00Z", trashed: true),
        ]
        XCTAssertEqual(KhaytAPIClient.vaultFiles(rows, vaultKey: vaultKey).map(\.name), ["Mine"],
                       "never shown under a made-up name")
    }

    func testALinksOptionsFromTheSheet() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let o = KhaytAPIClient.vaultLinkOptions(expiresInDays: 7, maxDownloads: 5, password: "  ", now: now)
        XCTAssertEqual(o.maxDownloads, 5)
        XCTAssertEqual(o.expiresAt, now.addingTimeInterval(7 * 86_400))
        XCTAssertNil(o.password, "a blank password is no password")
        XCTAssertNil(KhaytAPIClient.vaultLinkOptions(expiresInDays: nil, maxDownloads: nil, password: nil).expiresAt)
    }

    func testALinkNeverPrintsItsSecret() throws {
        let link = try VaultLink.parse("https://cloud.khaytapp.com/s/abcdefghijklmnopqrstuvwx#" + VaultCrypto.base64url(Data(repeating: 9, count: 32)))
        let secret = VaultCrypto.base64url(Data(repeating: 9, count: 32))
        XCTAssertFalse(String(describing: link).contains(secret))
        XCTAssertFalse(String(reflecting: link).contains(secret))
        XCTAssertTrue(link.url.contains(secret), "only the url spells it, for Copy and WhatsApp")
        let wa = try XCTUnwrap(VaultLinksPage.whatsApp(link))
        XCTAssertEqual(wa.scheme, "whatsapp", "the app's own scheme, never a web page that would log the secret")
        XCTAssertFalse(wa.absoluteString.contains("wa.me"))
        XCTAssertEqual(URLComponents(url: wa, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "text" })?.value,
                       link.url, "the link arrives whole, fragment included")
    }

    /// A decrypted download's folder goes when its page does, and Sign out
    /// sweeps any left (release review Dec 7). Nothing else is touched.
    func testDownloadFoldersAreRemoved() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appending(path: "vault-sweep-test-\(UUID().uuidString)", directoryHint: .isDirectory)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        func folder(_ name: String) throws -> URL {
            let f = dir.appending(path: name, directoryHint: .isDirectory)
            try fm.createDirectory(at: f, withIntermediateDirectories: true)
            let file = f.appending(path: "part.3mf")
            try Data([1]).write(to: file)
            return file
        }
        let vault = try folder("vault-A"), maker = try folder("makerrun-B"), other = try folder("other-C")
        ShopTraces.removeDownloadFolder(holding: vault, in: dir)
        XCTAssertFalse(fm.fileExists(atPath: vault.deletingLastPathComponent().path(percentEncoded: false)))
        ShopTraces.removeDownloadFolder(holding: other, in: dir)
        XCTAssertTrue(fm.fileExists(atPath: other.path(percentEncoded: false)), "not one of ours")
        ShopTraces.removeDownloadFolder(holding: maker, in: fm.temporaryDirectory)
        XCTAssertTrue(fm.fileExists(atPath: maker.path(percentEncoded: false)), "only directly in the folder named")
        XCTAssertEqual(ShopTraces.removeTempCopies(in: dir).removed, 1, "Sign out sweeps a MakerRun folder left behind")
        XCTAssertTrue(fm.fileExists(atPath: other.path(percentEncoded: false)))
    }

    func testTheSampleVaultAndSafeNames() {
        guard case .ready(_, _, let files) = SampleVault.state else { return XCTFail("the sample vault is ready") }
        XCTAssertFalse(files.isEmpty)
        XCTAssertTrue(files.allSatisfy { $0.row == nil }, "nothing in the sample opens or downloads")
        XCTAssertEqual(KhaytAPIClient.safeFilename("a/b:c.3mf"), "a-b-c.3mf")
        XCTAssertEqual(KhaytAPIClient.safeFilename(".."), "vault-file")
        XCTAssertEqual(VaultView.filter(files, "dental").map(\.fileId), ["sv-3"], "folder names are searched too")
    }

    /// Review Dec 2, #2863 MED-1: every live link can be turned off from the
    /// phone, the one it made included; an ended one cannot. A half-made link
    /// says so, and a failed clean-up never reads "nothing was shared".
    func testEveryLiveLinkCanBeTurnedOffAndAHalfMadeOneSaysSo() {
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        func link(_ state: String, here: Bool, half: Bool = false) -> PhoneVaultLink {
            PhoneVaultLink(grantId: "g", names: ["a.3mf"], state: state, used: 0, maxDownloads: nil, expiresAt: nil,
                           password: false, madeHere: here, halfMade: half)
        }
        XCTAssertTrue(VaultLinksPage.mayTurnOff(link("ok", here: true)), "made here")
        XCTAssertTrue(VaultLinksPage.mayTurnOff(link("ok", here: false)))
        XCTAssertTrue(VaultLinksPage.mayTurnOff(link("ok", here: false, half: true)))
        XCTAssertFalse(VaultLinksPage.mayTurnOff(link("revoked", here: false)))
        XCTAssertFalse(VaultLinksPage.mayTurnOff(link("expired", here: true)))
        XCTAssertTrue(VaultLinksPage.subline(link("ok", here: false, half: true)).hasSuffix("half-made: turn it off"))
        let live = VaultLinks.Failure.incomplete(grantId: "g", sent: 1, total: 2, revoked: false, why: "x")
        let gone = VaultLinks.Failure.incomplete(grantId: "g", sent: 1, total: 2, revoked: true, why: "x")
        XCTAssertTrue(KhaytAPIClient.vaultWords(live).contains("turn it off"))
        XCTAssertTrue(KhaytAPIClient.vaultWords(gone).contains("Nothing was shared"))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("vault.") }
        XCTAssertEqual(keys.count, 59)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count, "\(lang) \(key)")
            }
        }
    }
}

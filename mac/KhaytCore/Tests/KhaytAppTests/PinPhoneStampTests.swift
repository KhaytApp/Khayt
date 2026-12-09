import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Item 67's date on a REAL book on disk (#3106 review 1): it reaches the book
/// (a settings save dropped it before), a second start writes nothing, and a
/// book restored without it gets this Mac's copy back — never a later date.
extension LibraryEditPerfTests {

    /// This Mac's copy and the code-pairing switch, put back after the test.
    static func withPinPhoneDefaults(_ local: String?, _ body: () async throws -> Void) async rethrows {
        let d = UserDefaults.standard
        let keys = [Shop.pinPhonesLocalKey, "phonePairingByCode"]
        let had = keys.map { d.object(forKey: $0) }
        defer { for (k, v) in zip(keys, had) { if let v { d.set(v, forKey: k) } else { d.removeObject(forKey: k) } } }
        d.set(true, forKey: "phonePairingByCode")
        if let local { d.set(local, forKey: Shop.pinPhonesLocalKey) } else { d.removeObject(forKey: Shop.pinPhonesLocalKey) }
        try await body()
    }

    static func diskPinPhonesUntil(_ url: URL) throws -> String? {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .object(let s)? = root["settings"] else { return nil }
        return Shop.bookPinPhonesUntil(s)
    }

    @Test("the date reaches the book on disk, this Mac's copy only after, and a second start writes nothing")
    func pinPhonesStampOnDisk() async throws {
        try await Self.withPinPhoneDefaults(nil) {
            try await withPerfBook(PerfBook.synthesize(models: 1)) { shop, url in
                let before = Date()
                await shop.stampPinPhonesUntil()
                let stamped = try #require(try Self.diskPinPhonesUntil(url), "the book holds the date")
                let date = try #require(PinPhoneGrace.parse(stamped))
                #expect(abs(date.timeIntervalSince(before) - 7 * 86_400) < 120, "now + 7 days")
                #expect(shop.pinPhonesStamp == stamped, "the server's copy is what the book holds")
                #expect(UserDefaults.standard.string(forKey: Shop.pinPhonesLocalKey) == stamped, "and this Mac's")
                // A second start: the same date, and the file untouched.
                let bytes = try Data(contentsOf: url)
                await shop.stampPinPhonesUntil()
                let after = try Data(contentsOf: url)
                #expect(after == bytes, "nothing written the second time")
                #expect(shop.pinPhonesStamp == stamped)
            }
        }
    }

    @Test("a book restored without the date gets this Mac's copy back, never now + 7 days")
    func pinPhonesRestoredBook() async throws {
        let local = "2026-12-01T08:00:00.000Z"
        try await Self.withPinPhoneDefaults(local) {
            try await withPerfBook(PerfBook.synthesize(models: 1)) { shop, url in
                await shop.stampPinPhonesUntil()
                let onDisk = try Self.diskPinPhonesUntil(url)
                #expect(onDisk == local)
                #expect(shop.pinPhonesStamp == local)
            }
        }
    }

    @Test("the stamp is a write of its own: never a settings save")
    func pinPhonesStampIsNotASettingsSave() {
        let source = MenuCoverageTests.source("Shop+PinPhones.swift")
        #expect(source.contains("StoreWriter.updateOffMain(build)"))
        #expect(!source.contains("saveSettings("))
    }
}

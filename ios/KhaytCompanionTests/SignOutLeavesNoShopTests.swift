import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Privacy ticket Dec 5 (website-claims audit): after Sign out, nothing from
/// the shop may stay on the phone. #2916 removed the two things the Dec 2
/// audit found (the alert index of job ids and stages; the shop's address and
/// name). This is the whole-phone check rather than one per place: the shop
/// is written everywhere a real one lands, with one marker in every value,
/// then `KhaytAPIClient.unpair()` runs, then every file the app can write
/// and both defaults domains are searched for the marker. A new place that
/// keeps shop data and is not forgotten fails here, whatever it is called.
@MainActor
final class SignOutLeavesNoShopTests: XCTestCase {
    /// Unique to this test: found anywhere after Sign out, it was left behind.
    private let marker = "Zq7SignOutMarker"
    private var saved: (String, Int, String, String, String, Bool, Bool)?
    private var settings: ConnectionSettings?

    override func tearDown() {
        if let s = settings, let saved {
            (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop) = saved
        }
        super.tearDown()
    }

    func testNothingFromTheShopRemainsAfterSignOut() async throws {
        let api = try await plantShop(pairedWithMac: true)
        api.unpair()
        try await expectNoShopLeft()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.notKeptOnMac)
    }

    /// Dec 5 review: on a phone with no Mac, "Sign out of Khayt Cloud" is the
    /// only way out of the shop. It must leave nothing either.
    func testACloudOnlyPhoneLeavingTheCloudKeepsNothing() async throws {
        let api = try await plantShop(pairedWithMac: false)
        XCTAssertTrue(api.cloudSignOutLeavesShop)
        api.leaveCloud()
        try await expectNoShopLeft()
        XCTAssertNil(api.cloud)
        XCTAssertNil(CloudSession.load(), "the cloud sign-in (Keychain token and key) went too")
    }

    /// Paired with a Mac as well, the book is the Mac link's: the cloud
    /// sign-in goes, the book stays.
    func testAPhonePairedWithAMacKeepsItsBookWhenLeavingTheCloud() async throws {
        let api = try await plantShop(pairedWithMac: true)
        XCTAssertFalse(api.cloudSignOutLeavesShop)
        api.leaveCloud()
        XCTAssertNil(api.cloud)
        XCTAssertTrue(try CompanionBook.inSharedContainer().exists, "the Mac link still uses the book")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// A shop written everywhere a real one lands, with `marker` in every
    /// value, and a cloud sign-in saved like a real one.
    private func plantShop(pairedWithMac: Bool) async throws -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        s.isSampleShop = false
        if pairedWithMac {
            // Where the shop is and what it is called.
            s.host = "10.77.0.9"; s.port = 3300; s.pin = "12345678"; s.isPaired = true
            s.shopLabel = "\(marker) Workshop"; s.phoneName = "\(marker) iPhone"
        } else {
            s.host = ""; s.pin = ""; s.isPaired = false
        }

        // The book (with its baseline, scope, and the alert index of job ids
        // and stages written beside it), in the App Group like the real one.
        let book = try CompanionBook.inSharedContainer()
        try book.replace(with: [
            "settings": .object(["shopName": .string("\(marker) Workshop"), "currency": .string("SAR")]),
            "printLog": .array([.object(["id": .string("\(marker)-J1"), "status": .string("printing"),
                                         "project": .string("\(marker) bracket"), "rev": .number(1)])]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("\(marker) Client"), "rev": .number(1)])]),
        ], scope: nil)
        // An unsent edit: the outbox lives in the book, against its baseline.
        try book.updateRecord(collection: "clients", id: "C-1") { $0["notes"] = .string("\(marker) unsent") }

        let api = KhaytAPIClient(settings: s, book: book)
        // The cloud sign-in, saved where the app keeps it.
        let session = CloudSession(url: "https://cloud.test", shopId: "\(marker)-shop", token: "tok-\(marker)",
                                   dek: Data(repeating: 7, count: 32), role: "owner", seenRev: nil)
        session.save()
        api.setCloudForTesting(session)
        // The names of edits the Mac did not keep.
        api.noteNotKept([BookReader.Dropped(key: "clients/C-1", name: "\(marker) Client", deleted: false)])
        // The answers cache, the feed, the widget's copy of the queue.
        await CompanionCache.shared.store(["name": "\(marker) Client"], for: "/api/clients")
        ShopFeed.shared.add(FeedItem(id: "\(marker)-e1", kind: "print", title: "\(marker) bracket done",
                                     at: Date(), tone: .done, unread: true))
        WidgetSnapshotStore.save(WidgetSnapshot(shopName: "\(marker) Workshop", queued: 1, printing: 1, post: 0, qc: 0,
                                                completedToday: 0, connected: true, updatedAt: Date(), prints: nil))
        // An HTTP-cached answer, as an older build's session kept them.
        let cachedURL = URL(string: "http://10.77.0.9:3300/api/store")!
        let cached = CachedURLResponse(
            response: HTTPURLResponse(url: cachedURL, statusCode: 200, httpVersion: "HTTP/1.1",
                                      headerFields: ["Content-Type": "application/json"])!,
            data: Data(#"{"store":{"clients":[{"name":"\#(marker) Client"}]}}"#.utf8))
        URLCache.shared.storeCachedResponse(cached, for: URLRequest(url: cachedURL))
        XCTAssertNotNil(URLCache.shared.cachedResponse(for: URLRequest(url: cachedURL)))
        // A shared invoice in the temporary folder.
        let paper = FileManager.default.temporaryDirectory.appending(path: "khayt-paper-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: paper, withIntermediateDirectories: true)
        try Data("\(marker) invoice".utf8).write(to: paper.appending(path: "INV-1.pdf"))

        // The planted shop is really there: the search works.
        XCTAssertFalse(try placesHolding(marker).isEmpty, "the check would pass on an empty phone")
        return api
    }

    /// The client keeps no HTTP cache of the Mac's answers at all.
    func testTheClientKeepsNoHTTPCache() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/KhaytAPIClient.swift"), encoding: .utf8)
        let start = try XCTUnwrap(src.range(of: "let config = URLSessionConfiguration.default"))
        XCTAssertTrue(src[start.lowerBound...].prefix(900).contains("config.urlCache = nil"))
        let unpair = try XCTUnwrap(src.range(of: "    func unpair() {"))
        XCTAssertTrue(src[unpair.lowerBound...].prefix(900).contains("URLCache.shared.removeAllCachedResponses()"))
    }

    /// Some of the forgetting runs in tasks (the cache is an actor): wait for
    /// it to finish, bounded, rather than for a fixed time.
    private func expectNoShopLeft(file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(10)
        var left = try placesHolding(marker)
        while !left.isEmpty, Date() < deadline {
            try await Task.sleep(for: .milliseconds(50))
            left = try placesHolding(marker)
        }
        XCTAssertEqual(left, [], "the shop outlived Sign out in these places", file: file, line: line)
        XCTAssertNil(URLCache.shared.cachedResponse(for: URLRequest(url: URL(string: "http://10.77.0.9:3300/api/store")!)),
                     "the HTTP cache kept the Mac's answer", file: file, line: line)
    }

    /// Every file under the app's own folders and its App Group container,
    /// and every value in the app's and the App Group's defaults, that holds
    /// `needle`. The defaults' own plist files are read through the defaults
    /// (they are flushed lazily, so the file can be one write behind).
    private func placesHolding(_ needle: String) throws -> [String] {
        let fm = FileManager.default
        let bytes = Data(needle.utf8)
        var roots: [URL] = [fm.temporaryDirectory]
        for dir in [FileManager.SearchPathDirectory.applicationSupportDirectory, .cachesDirectory, .documentDirectory] {
            roots += fm.urls(for: dir, in: .userDomainMask)
        }
        if let group = fm.containerURL(forSecurityApplicationGroupIdentifier: CompanionBook.appGroupID) {
            roots.append(group)
        }
        var found: [String] = []
        for root in roots {
            guard let walk = fm.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey]) else { continue }
            for case let url as URL in walk {
                guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
                      url.pathExtension != "plist" || !url.path.contains("/Preferences/"),
                      let data = try? Data(contentsOf: url), data.range(of: bytes) != nil else { continue }
                found.append(url.lastPathComponent)
            }
        }
        let domains: [(String, UserDefaults?)] = [("defaults", .standard),
                                                   ("group defaults", UserDefaults(suiteName: CompanionBook.appGroupID))]
        for (label, defaults) in domains {
            for (key, value) in defaults?.dictionaryRepresentation() ?? [:] {
                let text: String
                if let d = value as? Data { text = String(decoding: d, as: UTF8.self) } else { text = "\(value)" }
                if text.contains(needle) { found.append("\(label): \(key)") }
            }
        }
        return found.sorted()
    }

    // ── Sign out warns before it deletes unsent edits (frame 330:22) ───────

    /// The count Sign out shows is the book's outbox, fresh; none in the
    /// sample shop and none on a phone that does not write its book.
    func testSignOutCountsTheEditsItWouldDelete() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "signout-count-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "rev": .number(1)])])],
                         scope: nil)
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        s.host = "khayt-signout.invalid"; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        let api = KhaytAPIClient(settings: s, book: book)
        api.setCloudForTesting(nil)
        let none = await api.unsentBeforeSignOut()
        XCTAssertEqual(none, 0, "nothing edited, nothing to warn about")
        try book.updateRecord(collection: "clients", id: "C-1") { $0["notes"] = .string("unsent") }
        try book.appendRecord(collection: "clients", record: ["id": .string("C-2"), "name": .string("Omar")])
        let two = await api.unsentBeforeSignOut()
        XCTAssertEqual(two, 2, "counted fresh, without a sync first")
        s.isSampleShop = true
        let sample = await api.unsentBeforeSignOut()
        XCTAssertEqual(sample, 0, "the sample shop has nothing real to lose")
    }

    func testTheDialogSaysWhatItDeletes() {
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        XCTAssertEqual(SettingsMacPage.signOutLabel(unsent: 0), "Sign out")
        XCTAssertEqual(SettingsMacPage.signOutMessage(unsent: 0), L10n.tr("settings.unpair.footer"))
        XCTAssertEqual(SettingsMacPage.signOutLabel(unsent: 3), "Sign out and delete 3 changes")
        XCTAssertEqual(SettingsMacPage.signOutLabel(unsent: 1), "Sign out and delete 1 change")
        XCTAssertTrue(SettingsMacPage.signOutMessage(unsent: 3)
            .hasSuffix("3 changes on this phone haven’t reached the Mac yet. Signing out deletes them. Connect to the shop’s Wi-Fi first to send them."))
        XCTAssertTrue(SettingsCloudPage.leaveMessage(unsent: 2)
            .hasSuffix("2 changes on this phone haven’t reached Khayt Cloud yet. Signing out deletes them. Tap Sync now first to send them."))
        XCTAssertEqual(SettingsCloudPage.leaveMessage(unsent: 0), L10n.tr("cloud.leave.message"))
    }

    /// Every language has both, with the count in every form it uses.
    func testTheWarningIsInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.stringsdict")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: Any], lang)
            for key in ["settings.unpair.unsent", "settings.unpair.delete_n", "cloud.leave.unsent"] {
                let entry = try XCTUnwrap(table[key] as? [String: Any], "\(lang) \(key)")
                let forms = try XCTUnwrap(entry["n"] as? [String: Any], "\(lang) \(key)")
                let other = try XCTUnwrap(forms["other"] as? String, "\(lang) \(key)")
                XCTAssertTrue(other.contains("%d"), "\(lang) \(key) other")
            }
        }
    }

    /// The dialog uses them: the count is taken as Sign out is tapped.
    func testTheDialogIsWiredToTheCount() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/SettingsView.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("unsentAtSignOut = await api.unsentBeforeSignOut()"))
        XCTAssertTrue(src.contains("Button(Self.signOutLabel(unsent: unsentAtSignOut), role: .destructive) { api.unpair() }"))
        XCTAssertTrue(src.contains("Text(Self.signOutMessage(unsent: unsentAtSignOut))"))
        // Khayt Cloud on a phone with no Mac: asked, counted, the whole unpair.
        XCTAssertTrue(src.contains("if api.cloudSignOutLeavesShop {"))
        XCTAssertTrue(src.contains("unsentAtLeave = await api.unsentBeforeSignOut()"))
        XCTAssertTrue(src.contains("Button(SettingsMacPage.signOutLabel(unsent: unsentAtLeave), role: .destructive) { api.leaveCloud() }"))
    }
}

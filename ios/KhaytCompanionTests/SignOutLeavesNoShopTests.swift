import XCTest
import KhaytCore
import UserNotifications
@testable import KhaytCompanion

/// Privacy ticket Dec 5 (website-claims audit): after Sign out, nothing from
/// the shop may stay on the phone. #2916 removed the two things the Dec 2
/// audit found (the alert index of job ids and stages; the shop's address and
/// name). This is the whole-phone check rather than one per place: the shop
/// is written everywhere a real one lands, with one marker in every value,
/// then Sign out runs, then every file under the app's home and its App Group,
/// both defaults domains, the Keychain items, Spotlight, notifications, the
/// HTTP cache and cookies are searched for it. A new place that keeps shop
/// data and is not forgotten fails here, whatever it is called.
///
/// It runs on the developer's simulator, in the app's own container: what the
/// app held before (a real sign-in, a real book) is set aside first and put
/// back after (`Snapshot`), so running it costs nobody their data (#3029 nit 9).
@MainActor
final class SignOutLeavesNoShopTests: XCTestCase {
    /// Unique to this test: found anywhere after Sign out, it was left behind.
    private let marker = "Zq7SignOutMarker"
    private var saved: (String, Int, String, String, String, Bool, Bool)?
    private var settings: ConnectionSettings?
    private var snapshot: Snapshot?
    private let spotlight = MarkedIndex()

    /// The Keychain items a shop or a sign-in leaves.
    private static let keychainItems = ["khayt.cloud.token", "khayt.cloud.dek", "khayt.lanDevice", "khayt.lanPin"]

    override func setUp() async throws {
        snapshot = try Snapshot.take(keychain: Self.keychainItems)
        ShopTraces.spotlightForTesting = spotlight
    }

    override func tearDown() async throws {
        ShopTraces.spotlightForTesting = nil
        if let s = settings, let saved {
            (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop) = saved
        }
        try snapshot?.restore()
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
    }

    /// Paired with a Mac as well, the book is the Mac link's: the cloud
    /// sign-in goes, the book stays.
    func testAPhonePairedWithAMacKeepsItsBookWhenLeavingTheCloud() async throws {
        let api = try await plantShop(pairedWithMac: true)
        XCTAssertFalse(api.cloudSignOutLeavesShop)
        api.leaveCloud()
        XCTAssertNil(api.cloud)
        XCTAssertNil(KeychainHelper.get("khayt.cloud.token"))
        XCTAssertTrue(try CompanionBook.inSharedContainer().exists, "the Mac link still uses the book")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// Paired is a credential, not an address (#3029 review, 3): an address
    /// with no key or PIN is no link, and a key with the address cleared is.
    func testPairedMeansACredentialNotAnAddress() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        let api = KhaytAPIClient(settings: s, book: CompanionBook(directory: FileManager.default.temporaryDirectory))
        s.isSampleShop = false
        s.host = "10.77.0.9"; s.pin = ""
        XCTAssertTrue(api.cloudSignOutLeavesShop, "an address left from an abandoned pairing is no Mac")
        s.pin = "12345678"; s.host = ""
        XCTAssertFalse(api.cloudSignOutLeavesShop, "a cleared address field does not unpair the phone")
    }

    /// Blocker 1 of the #3029 review: a cloud round out when Sign out lands
    /// came back and wrote the whole shop into a fresh book, and the session
    /// with it. The round's fetch is held until after Sign out.
    func testACloudRoundThatComesBackAfterSignOutWritesNothing() async throws {
        let api = try await plantShop(pairedWithMac: false)
        let session = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: session.dek)
        try cloud.setBase(["settings": .object(["shopName": .string("\(marker) Cloud shop"), "currency": .string("SAR")]),
                           "clients": .array([.object(["id": .string("C-9"), "name": .string("\(marker) Cloud client"),
                                                       "rev": .number(1)])])], rev: 1)
        let held = AsyncStream<Void>.makeStream()
        let out = expectation(description: "the round's first request is out")
        nonisolated(unsafe) var first = true
        api.cloudFetchForTesting = { request in
            if first {
                first = false
                out.fulfill()
                for await _ in held.stream { break }
            }
            return try cloud.answer(request)
        }
        let round = Task { await api.syncThroughCloud() }
        await fulfillment(of: [out], timeout: 10)
        XCTAssertTrue(api.cloudRoundRunning, "the buttons are held while it runs")
        api.leaveCloud()
        held.continuation.yield()
        held.continuation.finish()
        _ = await round.value
        XCTAssertFalse(try CompanionBook.inSharedContainer().exists, "the round brought the shop back")
        XCTAssertNil(api.cloud, "the round signed the phone in again")
        XCTAssertNil(api.cloudProblem, "a round refused for Sign out is not a problem to show")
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
            // Where the shop is, what it is called, and the key to it.
            s.host = "10.77.0.9"; s.port = 3300; s.pin = "\(marker)PIN"; s.isPaired = true
            s.shopLabel = "\(marker) Workshop"; s.phoneName = "\(marker) iPhone"
            KeychainHelper.set("\(marker)-device-key", for: "khayt.lanDevice")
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
        // The cloud sign-in, saved where the app keeps it (defaults and Keychain).
        let session = CloudSession(url: "https://cloud.test", shopId: "\(marker)-shop", token: "tok-\(marker)",
                                   dek: Data(repeating: 7, count: 32), role: "owner", seenRev: nil)
        session.save()
        api.setCloudForTesting(session)
        SyncDiagnostics.cloudRound(shopId: "\(marker)-shop")
        // The names of edits the Mac did not keep; a manager's unanswered action.
        api.noteNotKept([BookReader.Dropped(key: "clients/C-1", name: "\(marker) Client", deleted: false)])
        PendingRoutes.hold(.init(shop: "\(marker)-shop", form: "pay:\(marker)-J1", key: "k", digest: "d", amount: 40))
        // The answers cache, the library's pictures, the feed, the widget.
        await CompanionCache.shared.store(["name": "\(marker) Client"], for: "/api/clients")
        await LibraryThumbs.shared.put("\(marker)-model", Data("\(marker) picture".utf8))
        ShopFeed.shared.add(FeedItem(id: "\(marker)-e1", kind: "print", title: "\(marker) bracket done",
                                     at: Date(), tone: .done, unread: true))
        WidgetSnapshotStore.save(WidgetSnapshot(shopName: "\(marker) Workshop", queued: 1, printing: 1, post: 0, qc: 0,
                                                completedToday: 0, connected: true, updatedAt: Date(), prints: nil))
        // Spotlight, and an alert waiting to be shown.
        try await spotlight.indexJobs([JobSearchEntity(id: "\(marker)-J1", title: "\(marker) bracket",
                                                       client: "\(marker) Client", stage: "printing")])
        let alert = UNMutableNotificationContent()
        alert.title = "\(marker) bracket done"
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: "\(marker)-alert", content: alert,
                                  trigger: UNTimeIntervalNotificationTrigger(timeInterval: 3600, repeats: false)))
        // An HTTP-cached answer, as an older build's session kept them, and a cookie.
        let cachedURL = URL(string: "http://10.77.0.9:3300/api/store")!
        let cached = CachedURLResponse(
            response: HTTPURLResponse(url: cachedURL, statusCode: 200, httpVersion: "HTTP/1.1",
                                      headerFields: ["Content-Type": "application/json"])!,
            data: Data(#"{"store":{"clients":[{"name":"\#(marker) Client"}]}}"#.utf8))
        URLCache.shared.storeCachedResponse(cached, for: URLRequest(url: cachedURL))
        XCTAssertNotNil(URLCache.shared.cachedResponse(for: URLRequest(url: cachedURL)))
        if let cookie = HTTPCookie(properties: [.domain: "10.77.0.9", .path: "/", .name: "khayt",
                                                .value: marker, .expires: Date().addingTimeInterval(3600)]) {
            HTTPCookieStorage.shared.setCookie(cookie)
        }
        // A shared invoice in the temporary folder.
        let paper = FileManager.default.temporaryDirectory.appending(path: "khayt-paper-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: paper, withIntermediateDirectories: true)
        try Data("\(marker) invoice".utf8).write(to: paper.appending(path: "INV-1.pdf"))

        // The planted shop is really there: the search works.
        let planted = try await placesHolding(marker)
        for place in ["khayt-store.json", "alert-index.json", "Keychain: khayt.cloud.token", "Spotlight",
                      "HTTP cache", "cookies", "pending-manager-routes.json", "group defaults: khayt.widget.snapshot"] {
            XCTAssertTrue(planted.contains(place), "\(place) was not planted: \(planted)")
        }
        if pairedWithMac {
            XCTAssertTrue(planted.contains("Keychain: khayt.lanPin") && planted.contains("Keychain: khayt.lanDevice"), "\(planted)")
        }
        return api
    }

    /// The client keeps no HTTP cache of the Mac's answers at all.
    func testTheClientKeepsNoHTTPCache() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/KhaytAPIClient.swift"), encoding: .utf8)
        let start = try XCTUnwrap(src.range(of: "let config = URLSessionConfiguration.default"))
        XCTAssertTrue(src[start.lowerBound...].prefix(900).contains("config.urlCache = nil"))
        // Sign out empties the shared HTTP cache (what older builds and
        // `URLSession.shared` kept) with the shop's other traces.
        let traces = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/ShopTraces.swift"), encoding: .utf8)
        XCTAssertTrue(traces.contains("URLCache.shared.removeAllCachedResponses()"))
        XCTAssertTrue(traces.contains("HTTPCookieStorage.shared.removeCookies(since: .distantPast)"))
    }

    /// Some of the forgetting runs in tasks (the cache is an actor): wait for
    /// it to finish, bounded, rather than for a fixed time.
    private func expectNoShopLeft(file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(10)
        var left = try await placesHolding(marker)
        while !left.isEmpty, Date() < deadline {
            try await Task.sleep(for: .milliseconds(50))
            left = try await placesHolding(marker)
        }
        XCTAssertEqual(left, [], "the shop outlived Sign out in these places", file: file, line: line)
        // The Keychain items themselves, not only what they hold: the cloud's
        // data key carries no marker, and a sign-in is the token AND the key.
        for item in Self.keychainItems {
            XCTAssertTrue(KeychainHelper.get(item)?.isEmpty ?? true, "Keychain kept \(item)", file: file, line: line)
        }
    }

    /// Every place that holds `needle`: each file under the app's home and
    /// its App Group container, each value in the app's and the App Group's
    /// defaults (their own plist files are read through the defaults, which
    /// flush lazily), the Keychain items, Spotlight (the stand-in), the alerts
    /// waiting, the HTTP cache and the cookies.
    private func placesHolding(_ needle: String) async throws -> [String] {
        let fm = FileManager.default
        let bytes = Data(needle.utf8)
        var roots: [URL] = [URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)]
        if let group = fm.containerURL(forSecurityApplicationGroupIdentifier: CompanionBook.appGroupID) {
            roots.append(group)
        }
        var found: [String] = []
        for root in roots {
            guard let walk = fm.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey]) else { continue }
            for case let url as URL in walk {
                // The snapshot taken before the shop was planted holds none of it,
                // but is no place of the app's: skipped.
                if url.path.contains(Snapshot.folderName) { walk.skipDescendants(); continue }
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
        for item in Self.keychainItems where KeychainHelper.get(item)?.contains(needle) == true {
            found.append("Keychain: \(item)")
        }
        if spotlight.holds(needle) { found.append("Spotlight") }
        let waiting = await UNUserNotificationCenter.current().pendingNotificationRequests()
        if waiting.contains(where: { $0.content.title.contains(needle) }) { found.append("alerts waiting") }
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        if delivered.contains(where: { $0.request.content.title.contains(needle) }) { found.append("alerts delivered") }
        if let cached = URLCache.shared.cachedResponse(for: URLRequest(url: URL(string: "http://10.77.0.9:3300/api/store")!)),
           cached.data.range(of: bytes) != nil {
            found.append("HTTP cache")
        }
        if HTTPCookieStorage.shared.cookies?.contains(where: { $0.value.contains(needle) }) == true { found.append("cookies") }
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
        // A manager's unanswered route action is deleted by Sign out too (review 6).
        PendingRoutes.hold(.init(shop: "s", form: "pay:J-1", key: "k", digest: "d", amount: 40))
        let withRoute = await api.unsentBeforeSignOut()
        PendingRoutes.clearAll()
        XCTAssertEqual(withRoute, 1)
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
        // Not counted (the outbox could not be read) is not "nothing" (review 7).
        XCTAssertEqual(SettingsMacPage.signOutLabel(unsent: nil), "Sign out")
        XCTAssertTrue(SettingsMacPage.signOutMessage(unsent: nil).hasSuffix(L10n.tr("settings.unpair.unsent_unknown")))
        XCTAssertTrue(SettingsCloudPage.leaveMessage(unsent: nil).hasSuffix(L10n.tr("cloud.leave.unsent_unknown")))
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

/// Spotlight, as what it holds: the jobs indexed, until everything is deleted.
final class MarkedIndex: JobIndex, @unchecked Sendable {
    private var titles: [String] = []
    func deleteJobs() async throws { titles = [] }
    func indexJobs(_ jobs: [JobSearchEntity]) async throws { titles += jobs.map { "\($0.id) \($0.title) \($0.client)" } }
    func deleteEverything() { titles = [] }
    func holds(_ needle: String) -> Bool { titles.contains { $0.contains(needle) } }
}

/// What the app held on this simulator before a test planted a shop, put back
/// after: its files (home and App Group), both defaults domains, the Keychain
/// items, and the cookies.
struct Snapshot {
    static let folderName = "signout-test-snapshot"
    private let folder: URL
    private let places: [(live: URL, copy: URL)]
    private let standard: [String: Any]?
    private let group: [String: Any]?
    private let keychain: [String: String?]
    private let cookies: [HTTPCookie]

    static func take(keychain items: [String]) throws -> Snapshot {
        let fm = FileManager.default
        let folder = fm.temporaryDirectory.appending(path: "\(folderName)-\(UUID().uuidString)", directoryHint: .isDirectory)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        var live: [URL] = []
        // Not Caches: what is there is rebuilt from the shop, and the HTTP
        // cache's database is open while the app runs.
        for dir in [FileManager.SearchPathDirectory.applicationSupportDirectory, .documentDirectory] {
            live += fm.urls(for: dir, in: .userDomainMask)
        }
        if let groupURL = fm.containerURL(forSecurityApplicationGroupIdentifier: CompanionBook.appGroupID) {
            live.append(groupURL.appending(path: "Book", directoryHint: .isDirectory))
            live.append(groupURL.appending(path: "Library/Application Support", directoryHint: .isDirectory))
        }
        var places: [(URL, URL)] = []
        for (i, url) in live.enumerated() where fm.fileExists(atPath: url.path(percentEncoded: false)) {
            let copy = folder.appending(path: "\(i)", directoryHint: .isDirectory)
            try fm.copyItem(at: url, to: copy)
            places.append((url, copy))
        }
        let bundle = Bundle.main.bundleIdentifier ?? ""
        var held: [String: String?] = [:]
        for item in items { held[item] = KeychainHelper.get(item) }
        return Snapshot(folder: folder, places: places,
                        standard: UserDefaults.standard.persistentDomain(forName: bundle),
                        group: UserDefaults.standard.persistentDomain(forName: CompanionBook.appGroupID),
                        keychain: held, cookies: HTTPCookieStorage.shared.cookies ?? [])
    }

    func restore() throws {
        let fm = FileManager.default
        for (live, copy) in places {
            try? fm.removeItem(at: live)
            try fm.copyItem(at: copy, to: live)
        }
        try? fm.removeItem(at: folder)
        let bundle = Bundle.main.bundleIdentifier ?? ""
        if let standard { UserDefaults.standard.setPersistentDomain(standard, forName: bundle) }
        else { UserDefaults.standard.removePersistentDomain(forName: bundle) }
        if let group { UserDefaults.standard.setPersistentDomain(group, forName: CompanionBook.appGroupID) }
        else { UserDefaults.standard.removePersistentDomain(forName: CompanionBook.appGroupID) }
        for (item, value) in keychain {
            if let value { KeychainHelper.set(value, for: item) } else { KeychainHelper.delete(item) }
        }
        for cookie in HTTPCookieStorage.shared.cookies ?? [] { HTTPCookieStorage.shared.deleteCookie(cookie) }
        for cookie in cookies { HTTPCookieStorage.shared.setCookie(cookie) }
    }
}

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
/// both defaults domains, every Keychain item of the app's, Spotlight, the
/// alerts, the HTTP cache and the cookies are searched for it. A new place
/// that keeps shop data and is not forgotten fails here, whatever it is called.
///
/// The races (#3029 review): work that was out when Sign out landed (a cloud
/// round, a pull from the Mac, a Spotlight index) is held until after it,
/// then let go, and must write nothing back.
///
/// It runs on the developer's simulator, in the app's own container: what the
/// app held before (a real sign-in, a real book, connector keys) is set aside
/// first and put back after (`Snapshot`), so running it costs nobody their data.
@MainActor
final class SignOutLeavesNoShopTests: XCTestCase {
    /// Unique to this test: found anywhere after Sign out, it was left behind.
    /// ONE MARKER PER TEST (XCTest makes an instance per test): a file or a pending cookie-store
    /// write left by another test can never be what this one plants or finds (Dec 10: a marker
    /// shared by the class let a cookie file from an earlier test satisfy the plant check).
    private let marker = "Zq7SignOutMarker" + String(UUID().uuidString.prefix(8))
    private var saved: (String, Int, String, String, String, Bool, Bool)?
    private var settings: ConnectionSettings?
    private var snapshot: Snapshot?
    private let spotlight = MarkedIndex()

    /// Every Keychain item of the app's starts with one of these: the shop's
    /// and the cloud's (`khayt.`), the connectors' keys (`plugin.`).
    static let keychainPrefixes = ["khayt.", "plugin."]
    /// Whether any file of the cookie store (`Library/Cookies`, whatever its name) holds `needle`.
    /// The newest change to the cookie store's files, or nil when there are none.
    static func cookieFilesChanged() -> Date? {
        let dir = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies")
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.compactMap {
            (try? FileManager.default.attributesOfItem(atPath: dir.appending(path: $0).path))?[.modificationDate] as? Date
        }.max()
    }

    static func cookieFileHolds(_ needle: String) -> Bool {
        let dir = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies")
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.contains { (try? Data(contentsOf: dir.appending(path: $0)))?.range(of: Data(needle.utf8)) != nil }
    }

    /// The shared HTTP cache's own files (`Library/Caches/<bundle id>/Cache.db`, its `-wal` and `-shm`,
    /// and `fsCachedData/`): the cache answers from memory for a moment, so its disk is read here.
    static func httpCacheFilesHolding(_ needle: String) -> [String] {
        guard let dir = ShopTraces.httpCacheDirectory,
              let walk = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return [] }
        var found: [String] = []
        for case let url as URL in walk where (try? Data(contentsOf: url))?.range(of: Data(needle.utf8)) != nil {
            found.append(url.lastPathComponent)
        }
        return found.sorted()
    }

    /// What an older build's shared cache left on disk, written as plain files (nothing opens them
    /// as SQLite): the store, its write-ahead log, and a body kept in `fsCachedData/`.
    static func plantOldHTTPCacheFiles(holding needle: String) throws {
        let dir = try XCTUnwrap(ShopTraces.httpCacheDirectory)
        let bodies = dir.appending(path: "fsCachedData", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: bodies, withIntermediateDirectories: true)
        let bytes = Data(#"{"store":{"clients":[{"name":"\#(needle) Client"}]}}"#.utf8)
        try Data("SQLite format 3\0".utf8).write(to: dir.appending(path: "Cache.db"))
        try bytes.write(to: dir.appending(path: "Cache.db-wal"))
        try bytes.write(to: bodies.appending(path: UUID().uuidString))
    }

    /// Every file under `Library/Caches` holding the bytes: where any URL cache would write.
    static func cachesHolding(_ needle: String) -> [String] {
        guard let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
              let walk = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return [] }
        var found: [String] = []
        for case let url as URL in walk where (try? Data(contentsOf: url))?.range(of: Data(needle.utf8)) != nil {
            found.append(url.path(percentEncoded: false).replacingOccurrences(of: dir.path(percentEncoded: false), with: ""))
        }
        return found.sorted()
    }

    /// What a failing run needs to tell a late write (the app's case: written AFTER Sign out) from a
    /// file never removed: each cookie file's times against the last `forget`, and what memory holds.
    static func cookieFileDiagnosis() -> String {
        let dir = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appending(path: "Library/Cookies")
        let since = ShopTraces.lastForgetAt
        func rel(_ d: Any?) -> String {
            guard let d = d as? Date, let since else { return "?" }
            return String(format: "%+.2fs", d.timeIntervalSince(since))
        }
        let files = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).map { name -> String in
            let a = try? FileManager.default.attributesOfItem(atPath: dir.appending(path: name).path)
            return "\(name) created \(rel(a?[.creationDate])) modified \(rel(a?[.modificationDate])) vs Sign out"
        }
        let memory = (HTTPCookieStorage.shared.cookies ?? []).map(\.name)
        return " — cookie files: \(files); cookies in memory: \(memory)"
    }
    /// The ones a sign-in or a pairing leaves, checked by name after Sign out.
    private static let keychainItems = ["khayt.cloud.token", "khayt.cloud.dek", "khayt.lanDevice", "khayt.lanPin"]
    private static let host = "10.77.0.9"

    override func setUp() async throws {
        snapshot = try Snapshot.take(keychainPrefixes: Self.keychainPrefixes)
        ShopTraces.spotlightForTesting = spotlight
        HeldMac.reset()
    }

    override func tearDown() async throws {
        ShopTraces.spotlightForTesting = nil
        HeldMac.reset()
        if let s = settings, let saved {
            (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop) = saved
        }
        if let snapshot {
            let failed = snapshot.restore()
            XCTAssertEqual(failed, [], "the simulator's own data was not all put back")
        }
    }

    func testNothingFromTheShopRemainsAfterSignOut() async throws {
        let api = try await plantShop(pairedWithMac: true)
        // The launch guard's condition (#3240 review): paired, and signed in to the cloud, is not signed out.
        XCTAssertFalse(ShopTraces.signedOutOfEverything, "a paired phone signed in to the cloud reads signed out")
        api.unpair()
        XCTAssertTrue(ShopTraces.signedOutOfEverything, "after Sign out the launch guard must run")
        try await expectNoShopLeft()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.notKeptOnMac)
    }

    /// Dec 5 review: on a phone with no Mac, "Sign out of Khayt Cloud" is the
    /// only way out of the shop. It must leave nothing either.
    func testACloudOnlyPhoneLeavingTheCloudKeepsNothing() async throws {
        let api = try await plantShop(pairedWithMac: false)
        XCTAssertTrue(api.cloudSignOutLeavesShop)
        // Signed in to the cloud alone (no Mac) is not signed out: the guard needs BOTH gone.
        XCTAssertFalse(ShopTraces.signedOutOfEverything, "a cloud-only phone reads signed out")
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        XCTAssertTrue(ShopTraces.signedOutOfEverything, "after leaving the cloud the launch guard must run")
        try await expectNoShopLeft()
        XCTAssertNil(api.cloud)
    }

    /// Paired with a Mac as well, the book is the Mac link's: the cloud
    /// sign-in goes, the book stays.
    func testAPhonePairedWithAMacKeepsItsBookWhenLeavingTheCloud() async throws {
        let api = try await plantShop(pairedWithMac: true)
        XCTAssertFalse(api.cloudSignOutLeavesShop)
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        XCTAssertNil(api.cloud)
        XCTAssertNil(KeychainHelper.get("khayt.cloud.token"))
        XCTAssertTrue(try CompanionBook.inSharedContainer().exists, "the Mac link still uses the book")
        // Out of the cloud but still paired: not signed out, so the launch guard leaves the cookie file alone.
        XCTAssertFalse(ShopTraces.signedOutOfEverything, "a phone still paired with its Mac reads signed out")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// Paired is a credential from a pairing that succeeded, not an address
    /// (#3029 review, 3 and the nit): an address with no key or PIN is no
    /// link; a PIN typed and abandoned is none either; a key with the
    /// address cleared is one.
    func testPairedMeansACredentialNotAnAddress() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        let api = KhaytAPIClient(settings: s, book: CompanionBook(directory: FileManager.default.temporaryDirectory))
        s.isSampleShop = false
        s.isPaired = true; s.host = Self.host; s.pin = ""
        XCTAssertTrue(api.cloudSignOutLeavesShop, "an address left from an abandoned pairing is no Mac")
        s.isPaired = false; s.pin = "12345678"
        XCTAssertTrue(api.cloudSignOutLeavesShop, "a PIN typed into pairing and abandoned is no Mac")
        s.isPaired = true; s.host = ""
        XCTAssertFalse(api.cloudSignOutLeavesShop, "a cleared address field does not unpair the phone")
    }

    /// `Snapshot` puts the App Group's defaults back through
    /// `persistentDomain(forName:)`: that has to reach the same store the
    /// app reads through `UserDefaults(suiteName:)`, on this simulator.
    func testTheSnapshotReachesTheAppGroupDefaults() throws {
        let group = try XCTUnwrap(UserDefaults(suiteName: CompanionBook.appGroupID))
        let probe = "khayt.zq7.snapshotProbe"
        group.set("seen", forKey: probe)
        defer { group.removeObject(forKey: probe) }
        let domain = try XCTUnwrap(UserDefaults.standard.persistentDomain(forName: CompanionBook.appGroupID))
        XCTAssertEqual(domain[probe] as? String, "seen", "the domain read is the group's")
        var without = domain
        without[probe] = nil
        UserDefaults.standard.setPersistentDomain(without, forName: CompanionBook.appGroupID)
        XCTAssertNil(UserDefaults(suiteName: CompanionBook.appGroupID)?.string(forKey: probe), "the domain written is the group's")
    }

    // ── Races: work out when Sign out lands writes nothing back ────────────

    /// Blocker 1: a cloud round out when Sign out lands came back and wrote
    /// the whole shop into a fresh book. Its fetch is held until after Sign
    /// out, and held so that cancelling the round does not end it: the round
    /// carries on and tries to write, and the gate is what stops it.
    func testACloudRoundThatComesBackAfterSignOutWritesNothing() async throws {
        let api = try await plantShop(pairedWithMac: false)
        let session = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: session.dek)
        try cloud.setBase(["settings": .object(["shopName": .string("\(marker) Cloud shop"), "currency": .string("SAR")]),
                           "clients": .array([.object(["id": .string("C-9"), "name": .string("\(marker) Cloud client"),
                                                       "rev": .number(1)])])], rev: 1)
        let hold = Hold()
        api.cloudSavesForTesting = true
        api.cloudFetchForTesting = { request in
            await hold.once()
            return try cloud.answer(request)
        }
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        XCTAssertTrue(api.cloudRoundRunning, "the buttons are held while it runs")
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        hold.release()
        _ = await round.value
        XCTAssertGreaterThan(cloud.requests.count, 0, "the round went on after Sign out, to its write")
        XCTAssertFalse(try CompanionBook.inSharedContainer().exists, "the round brought the shop back")
        XCTAssertNil(api.cloud, "the round signed the phone in again")
        XCTAssertNil(CloudSession.load(), "the round saved the sign-in again")
        XCTAssertNil(api.cloudProblem, "a round refused for Sign out is not a problem to show")
        try await expectNoShopLeft()
    }

    /// The session itself: a round that writes nothing (a viewer, the cloud
    /// with nothing new) reaches the save. Signed out of the cloud on a phone
    /// paired with a Mac meanwhile, it must not save the sign-in again.
    func testACloudRoundWithNothingToWriteDoesNotSignThePhoneInAgain() async throws {
        let api = try await plantShop(pairedWithMac: true)
        let viewer = CloudSession(url: "https://cloud.test", shopId: "\(marker)-shop", token: "tok-\(marker)",
                                  dek: Data(repeating: 7, count: 32), role: "viewer", seenRev: nil)
        viewer.save()
        api.setCloudForTesting(viewer)
        let cloud = CloudSyncTests.FakeCloud(dek: viewer.dek)
        let hold = Hold()
        api.cloudSavesForTesting = true
        api.cloudFetchForTesting = { request in
            await hold.once()
            return try cloud.answer(request)
        }
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        XCTAssertNil(KeychainHelper.get("khayt.cloud.token"))
        hold.release()
        _ = await round.value
        XCTAssertNil(api.cloud, "the round signed the phone in again")
        XCTAssertNil(CloudSession.load(), "the round saved the sign-in again")
        XCTAssertNil(KeychainHelper.get("khayt.cloud.token"), "the token is back in the Keychain")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// A pull from the Mac out when Sign out lands: the Mac's answer is held
    /// at the stub until after it, and Sign out cancels the request.
    func testAPullFromTheMacThatComesBackAfterSignOutWritesNothing() async throws {
        let api = try await plantShop(pairedWithMac: true, protocols: [HeldMac.self])
        let book = try CompanionBook.inSharedContainer()
        HeldMac.store = ["settings": .object(["shopName": .string("\(marker) Mac shop"), "currency": .string("SAR")]),
                         "clients": .array([.object(["id": .string("C-8"), "name": .string("\(marker) Mac client"),
                                                     "rev": .number(1)])])]
        let pull = Task { try? await api.pullBook(into: book) }
        await HeldMac.hold.reached()
        let signedOut = Date()
        api.unpair()
        // The cancel lands promptly (Dec 15): deleting the HTTP cache's files under its open SQLite
        // handle once held CFNetwork for 10 s, and the cancel came after the answer.
        while !HeldMac.stopped, Date().timeIntervalSince(signedOut) < 1 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(HeldMac.stopped, "Sign out's cancel took more than 1 s to reach the Mac's request")
        HeldMac.hold.release()
        _ = await pull.value
        // Sign out cancels the request still out (Dec 10 review), so the held
        // answer no longer reaches the phone; an answer that beat the cancel
        // is refused by the gate (`ShopGate`). Either way nothing comes back.
        XCTAssertTrue(HeldMac.stopped, "Sign out left the Mac's request running")
        XCTAssertFalse(book.exists, "the pull brought the shop back")
        try await expectNoShopLeft()
    }

    /// A Spotlight index under way when Sign out lands (S1): its jobs were
    /// read before; it is held before it writes them, and must not.
    func testASpotlightIndexUnderWayAtSignOutDoesNotPutTheJobsBack() async throws {
        let api = try await plantShop(pairedWithMac: true)
        JobSearch.forget(spotlight)           // the ten-minute wait, reset
        let hold = Hold()
        spotlight.beforeWrite = { await hold.once() }
        let index = Task { await JobSearch.index(into: spotlight) }
        await hold.reached()
        api.unpair()
        hold.release()
        await index.value
        XCTAssertFalse(spotlight.holds(marker), "the index put the shop's jobs back in Spotlight")
        try await expectNoShopLeft()
    }

    /// SF-1: signing out of the cloud alone, on a phone paired with a Mac,
    /// keeps the book: a cloud fold under way then finishes WHOLE, the book
    /// and its baseline in step, rather than being refused half-way (the book
    /// written, the baseline not), which left the cloud's changes reading as
    /// this phone's own unsent edits, sent to the Mac on old bases.
    func testCloudSignOutOnAMacPairedPhoneLeavesTheBookInStep() async throws {
        let api = try await plantShop(pairedWithMac: true)
        let book = try CompanionBook.inSharedContainer()
        try book.markSynced(try book.read())             // nothing of the phone's pending
        let session = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: session.dek)
        try cloud.setBase(try book.read(), rev: 1)
        let holds = HoldBox()
        api.cloudFetchForTesting = { request in
            await holds.current?.once()
            return try cloud.answer(request)
        }
        _ = await api.syncThroughCloud()                 // warm: the whole book, once
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
        try cloud.append(["deltas": .array([.object(["collection": .string("clients"),
                                                     "record": .object(["id": .string("C-9"), "name": .string("Hana"),
                                                                        "rev": .number(1)])])]),
                          "tombstones": .array([])])
        let hold = Hold()
        holds.current = hold
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        XCTAssertTrue(book.exists, "a Mac-paired phone keeps its book")
        hold.release()
        _ = await round.value
        XCTAssertNil(api.cloud, "the round signed the phone in again")
        guard case .array(let clients)? = try book.read()["clients"] else { return XCTFail("no clients") }
        XCTAssertTrue(clients.contains { if case .object(let o) = $0 { return o["id"] == .string("C-9") }; return false },
                      "the fold under way did not finish")
        XCTAssertEqual(try book.read(), book.baseline(), "the book and its baseline are out of step")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0, "the cloud's change reads as this phone's own")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// Signed out of the cloud alone while a round's pull is out: the round
    /// ends there. It sent this phone's waiting change after Sign out.
    func testACloudRoundSendsNothingAfterSigningOutOfTheCloud() async throws {
        let api = try await plantShop(pairedWithMac: true)
        let book = try CompanionBook.inSharedContainer()
        let session = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: session.dek)
        try cloud.setBase(try XCTUnwrap(book.baseline()), rev: 1)
        let hold = Hold()
        api.cloudFetchForTesting = { request in
            await hold.once()
            return try cloud.answer(request)
        }
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        api.leaveCloud(saidItWipes: api.cloudSignOutLeavesShop)
        hold.release()
        _ = await round.value
        XCTAssertFalse(cloud.requests.isEmpty, "the pull was out when Sign out landed")
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "POST" }, "the change was sent after Sign out")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "the change still waits, for the Mac")
        XCTAssertEqual(EditJournal.read(book).map { $0.attempted == true }, [false], "it never left, so it can be undone")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// Sign in tapped, the sheet closed, and the shop signed out of before the
    /// answer came: the answer signed the phone in and its first pull brought
    /// the whole shop back.
    func testASignInAnsweredAfterSignOutBringsNothingBack() async throws {
        let api = try await plantShop(pairedWithMac: true)
        let session = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: session.dek)
        try cloud.setBase(try CompanionBook.inSharedContainer().read(), rev: 1)
        api.cloudSavesForTesting = true
        api.cloudFetchForTesting = { try cloud.answer($0) }
        let hold = Hold()
        api.cloudSignInForTesting = { await hold.once(); return session }
        let signIn = Task { try await api.signInToCloud(url: "", email: "", password: "", passphrase: "") }
        await hold.reached()
        api.unpair()
        hold.release()
        do { _ = try await signIn.value; XCTFail("signed in after Sign out") } catch { XCTAssertTrue(error is CancellationError, "\(error)") }
        XCTAssertNil(api.cloud, "the phone is signed in again")
        XCTAssertNil(CloudSession.load(), "the sign-in was saved")
        XCTAssertTrue(cloud.requests.isEmpty, "the shop was asked for")
        try await expectNoShopLeft()
    }

    /// A round of the last sign-in out while a new one is made: it put the
    /// last session back over the new one, and was taken for its first pull.
    func testARoundOfTheLastSignInDoesNotReplaceTheNewOne() async throws {
        let api = try await plantShop(pairedWithMac: false)
        let last = try XCTUnwrap(api.cloud)
        let cloud = CloudSyncTests.FakeCloud(dek: last.dek)
        try cloud.setBase(try XCTUnwrap(CompanionBook.inSharedContainer().baseline()), rev: 1)
        let hold = Hold()
        api.cloudSavesForTesting = true
        api.cloudFetchForTesting = { request in
            await hold.once()
            return try cloud.answer(request)
        }
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        let new = CloudSession(url: last.url, shopId: last.shopId, token: "new-\(marker)", dek: last.dek, role: "viewer", seenRev: nil)
        api.cloudSignInForTesting = { new }
        let signIn = Task { try await api.signInToCloud(url: "", email: "", password: "", passphrase: "") }
        // The new sign-in is saved without waiting for the old round's answer.
        let deadline = Date().addingTimeInterval(10)
        while api.cloud?.token != new.token, Date() < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(api.cloud?.token, new.token, "the sign-in waited for the old round")
        hold.release()
        _ = await round.value
        let refused = try await signIn.value
        XCTAssertNil(refused)
        XCTAssertEqual(api.cloud?.token, new.token, "the old round put its session back")
        XCTAssertEqual(CloudSession.load()?.token, new.token, "the old session was saved over the new one")
        XCTAssertEqual(api.cloud?.seenRev, 1, "the new sign-in made its own first pull")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// Another shop's Mac takes the last shop's place while a cloud answer of
    /// the last shop is still out: nothing of it is folded into the new book.
    func testALastShopsCloudAnswerNeverReachesTheNextShopsBook() async throws {
        let api = try await plantShop(pairedWithMac: false, protocols: [HeldMac.self])
        let s = try XCTUnwrap(settings)
        let book = try CompanionBook.inSharedContainer()
        try book.markSynced(try book.read())
        let cloud = CloudSyncTests.FakeCloud(dek: try XCTUnwrap(api.cloud).dek)
        try cloud.setBase(try book.read(), rev: 1)
        let holds = HoldBox()
        api.cloudFetchForTesting = { request in
            await holds.current?.once()
            return try cloud.answer(request)
        }
        _ = await api.syncThroughCloud()                 // warm: the whole book, once
        try cloud.append(["deltas": .array([.object(["collection": .string("clients"),
                                                     "record": .object(["id": .string("C-9"), "name": .string("\(marker) Hana"),
                                                                        "rev": .number(1)])])]),
                          "tombstones": .array([])])
        let hold = Hold()
        holds.current = hold
        let round = Task { await api.syncThroughCloud() }
        await hold.reached()
        api.leaveCloud(saidItWipes: false)
        XCTAssertTrue(book.exists, "the last shop stays until the person removes it")
        s.host = Self.host; s.port = 3300; s.pin = "12345678"; s.isPaired = true
        HeldMac.store = ["settings": .object(["shopName": .string("Next shop"), "currency": .string("SAR"), "bookId": .string("bk-2")]),
                         "clients": .array([.object(["id": .string("N-1"), "name": .string("Noura"), "rev": .number(1)])])]
        HeldMac.hold.release()
        _ = try await api.pullBook(into: book, replacingLastShop: true)
        hold.release()
        _ = await round.value
        guard case .array(let clients)? = try book.read()["clients"] else { return XCTFail("no clients") }
        XCTAssertEqual(clients.compactMap { (row: JSONValue) -> JSONValue? in if case .object(let o) = row { return o["id"] }; return nil }, [.string("N-1")],
                       "the last shop's customer is in the next shop's book")
        XCTAssertEqual(try book.read(), book.baseline(), "the next shop's book and its baseline are out of step")
        api.unpair()
        try await expectNoShopLeft()
    }

    /// The printers' readings asked for before signing out, of the shop or of
    /// the cloud alone, are not drawn after it (a Lock Screen card starts from them).
    func testReadingsThatComeBackAfterSigningOutAreDropped() async throws {
        for signOut in [{ ShopGate.forget {} }, { ShopGate.signedOutOfCloud() }] {
            let hold = Hold()
            let row = MachineLiveStatus(id: "m1", name: "\(marker) U1", hasPrinterApi: true, state: "printing", progress: 40,
                                        filename: nil, timeRemaining: 600, tempNozzle: nil, tempBed: nil, error: nil,
                                        lastUpdated: nil, apiType: nil)
            let printers = LivePrinters { await hold.once(); return LiveSnapshot(printers: [row], source: .cloud, reportedAt: Date()) }
            let asked = Task { await printers.refresh() }
            await hold.reached()
            signOut()
            hold.release()
            await asked.value
            XCTAssertTrue(printers.byMachine.isEmpty, "the old shop's printers are back")
            await printers.refresh()
            XCTAssertEqual(printers.byMachine.count, 1, "one asked for after it is drawn")
        }
    }

    /// SF-2: a print that ends as Sign out lands: its alert asks the queue
    /// (over the network here) and comes back after. It says nothing.
    func testAPrintAlertThatComesBackAfterSignOutSaysNothing() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        s.isSampleShop = false; s.host = Self.host; s.port = 3300; s.pin = "12345678"; s.isPaired = true
        let notify = s.notifyPrintDone
        s.notifyPrintDone = true
        defer { s.notifyPrintDone = notify }
        let noBook = FileManager.default.temporaryDirectory.appending(path: "no-book-\(UUID().uuidString)")
        let api = KhaytAPIClient(settings: s, protocols: [HeldMac.self], book: CompanionBook(directory: noBook))
        let delegate = UNUserNotificationCenter.current().delegate
        defer { UNUserNotificationCenter.current().delegate = delegate }
        let center = PrintAlertCenter(api: api, settings: s, printers: LivePrinters { throw URLError(.notConnectedToInternet) })
        var ended = PrintFinished(at: "2026-12-05T10:00:00Z", machineId: "\(marker)-m1", outcome: .finished)
        ended.machineName = "\(marker) U1"
        let announce = Task { await center.announce([ended]) }
        await HeldMac.hold.reached()
        api.unpair()
        HeldMac.hold.release()
        await announce.value
        XCTAssertTrue(HeldMac.answered, "the queue's answer reached the phone after Sign out")
        XCTAssertFalse(ShopFeed.shared.items.contains { $0.id.contains(marker) }, "the old shop's print is in the feed")
        let waiting = await UNUserNotificationCenter.current().pendingNotificationRequests()
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        XCTAssertFalse(waiting.contains { $0.identifier.contains(marker) } || delivered.contains { $0.request.identifier.contains(marker) },
                       "the old shop's print was announced")
    }

    // ── The shop, planted ──────────────────────────────────────────────────

    private func plantWidgetSnapshot() {
        WidgetSnapshotStore.save(WidgetSnapshot(shopName: "\(marker) Workshop", queued: 1, printing: 1, post: 0, qc: 0,
                                                completedToday: 0, connected: true, updatedAt: Date(), prints: nil))
    }

    /// A shop written everywhere a real one lands, with `marker` in every
    /// value, and a cloud sign-in saved like a real one.
    private func plantShop(pairedWithMac: Bool, protocols: [AnyClass] = []) async throws -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.shopLabel, s.phoneName, s.isPaired, s.isSampleShop)
        s.isSampleShop = false
        if pairedWithMac {
            // Where the shop is, what it is called, and the key to it.
            s.host = Self.host; s.port = 3300; s.pin = "\(marker)PIN"; s.isPaired = true
            s.shopLabel = "\(marker) Workshop"; s.phoneName = "\(marker) iPhone"
            KeychainHelper.set("\(marker)-device-key", for: "khayt.lanDevice")
        } else {
            s.host = ""; s.pin = ""; s.isPaired = false
        }

        // The book (with its baseline, scope, and the alert index of job ids
        // and stages written beside it), in the App Group like the real one.
        let book = try CompanionBook.inSharedContainer()
        try book.replace(with: [
            "settings": .object(["shopName": .string("\(marker) Workshop"), "currency": .string("SAR"), "bookId": .string("bk-1")]),
            "printLog": .array([.object(["id": .string("\(marker)-J1"), "status": .string("printing"),
                                         "project": .string("\(marker) bracket"), "client": .string("\(marker) Client"),
                                         "date": .string("2026-12-01"), "rev": .number(1)])]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("\(marker) Client"), "rev": .number(1)])]),
        ], scope: nil)
        // An unsent edit: the outbox lives in the book, against its baseline.
        // A person's edit, so the edit journal (B2) holds a copy of the client too.
        try book.updateRecord(BookEdit(.customerNote, "C-1"), collection: "clients", id: "C-1") { $0["notes"] = .string("\(marker) unsent") }
        XCTAssertEqual(EditJournal.read(book).count, 1, "the journal holds the shop's records: the byte scan must see it")

        let api = KhaytAPIClient(settings: s, protocols: protocols, book: book)
        // The cloud sign-in, saved where the app keeps it (defaults and Keychain).
        let session = CloudSession(url: "https://cloud.test", shopId: "\(marker)-shop", token: "tok-\(marker)",
                                   dek: Data(repeating: 7, count: 32), role: "owner", seenRev: nil)
        session.save()
        api.setCloudForTesting(session)
        SyncDiagnostics.cloudRound(shopId: "\(marker)-shop")
        // A connector's key, which lives only on this phone.
        KeychainHelper.set("\(marker)-connector-key", for: "plugin.zq7.apiKey")
        // The names of edits the Mac did not keep; a manager's unanswered action.
        api.noteNotKept([BookReader.Dropped(key: "clients/C-1", name: "\(marker) Client", deleted: false)])
        PendingRoutes.hold(.init(shop: "\(marker)-shop", form: "pay:\(marker)-J1", key: "k", digest: "d", amount: 40))
        // The answers cache, the library's pictures, the feed, the widget.
        await CompanionCache.shared.store(["name": "\(marker) Client"], for: "/api/clients")
        await LibraryThumbs.shared.put("\(marker)-model", Data("\(marker) picture".utf8))
        ShopFeed.shared.add(FeedItem(id: "\(marker)-e1", kind: "print", title: "\(marker) bracket done",
                                     at: Date(), tone: .done, unread: true))
        plantWidgetSnapshot()
        // Spotlight, and an alert waiting to be shown.
        try await spotlight.indexJobs([JobSearchEntity(id: "\(marker)-J1", title: "\(marker) bracket",
                                                       client: "\(marker) Client", stage: "printing")])
        let alert = UNMutableNotificationContent()
        alert.title = "\(marker) bracket done"
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: "\(marker)-alert", content: alert,
                                  trigger: UNTimeIntervalNotificationTrigger(timeInterval: 3600, repeats: false)))
        // An HTTP-cached answer, as an older build's session kept them, and a cookie.
        let cachedURL = URL(string: "http://\(Self.host):3300/api/store")!
        let cached = CachedURLResponse(
            response: HTTPURLResponse(url: cachedURL, statusCode: 200, httpVersion: "HTTP/1.1",
                                      headerFields: ["Content-Type": "application/json"])!,
            data: Data(#"{"store":{"clients":[{"name":"\#(marker) Client"}]}}"#.utf8))
        URLCache.shared.storeCachedResponse(cached, for: URLRequest(url: cachedURL))
        // And the disk store an older build's cache left: this build never opens it.
        try Self.plantOldHTTPCacheFiles(holding: marker)
        if let cookie = HTTPCookie(properties: [.domain: Self.host, .path: "/", .name: "khayt",
                                                .value: marker, .expires: Date().addingTimeInterval(3600)]) {
            HTTPCookieStorage.shared.setCookie(cookie)
        }
        // A shared invoice in the temporary folder.
        let paper = FileManager.default.temporaryDirectory.appending(path: "khayt-paper-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: paper, withIntermediateDirectories: true)
        try Data("\(marker) invoice".utf8).write(to: paper.appending(path: "INV-1.pdf"))

        // The planted shop is really there: the search finds every kind of
        // place. Waited for, bounded: on a simulator just booted, a value
        // written to the App Group's defaults can take a moment to read back
        // through a fresh `UserDefaults(suiteName:)` (cfprefsd), which failed
        // this check once on a cold run.
        var expected = ["khayt-store.json", "alert-index.json", "Keychain: khayt.cloud.token", "Keychain: plugin.zq7.apiKey",
                        "Spotlight", "HTTP cache", "cookies", "pending-manager-routes.json",
                        "group defaults: khayt.widget.snapshot"]
        if pairedWithMac { expected += ["Keychain: khayt.lanPin", "Keychain: khayt.lanDevice"] }
        // The cookie ON DISK too, not only in memory (Dec 10): the store writes
        // its file about 2 s after a cookie is set, and Sign out used to empty
        // only the memory. Planted that fast, a quick run never saw the file;
        // a slow full run did, and failed. Waiting for it tests the real case,
        // a shop's cookie set long before Sign out, on every run.
        expected.append("cookie file")
        // The HTTP cache ON DISK too: the store an older build left (Dec 15: this build keeps the
        // shared cache in memory only, `keepHTTPCacheInMemory`).
        expected.append("HTTP cache file")
        // Bounded, and long enough for a loaded simulator: the App Group's
        // defaults read back through a fresh `UserDefaults(suiteName:)` lag
        // under load (cfprefsd), which also failed this check in full runs.
        let deadline = Date().addingTimeInterval(15)
        var planted = try await placesHolding(marker, memoryCache: true)
        while !expected.allSatisfy(planted.contains), Date() < deadline {
            try await Task.sleep(for: .milliseconds(50))
            // The widget's snapshot is written again until it reads back. The App Group's defaults are
            // shared with the test host app, whose own connection checks write the snapshot too
            // (`CompanionNotifications.saveDisconnectedSnapshot`), and a write of theirs between the
            // plant and this read replaced ours: "not planted" after the whole 15 s (Dec 15, #3385).
            if !planted.contains("group defaults: khayt.widget.snapshot") { plantWidgetSnapshot() }
            planted = try await placesHolding(marker, memoryCache: true)
        }
        for place in expected {
            XCTAssertTrue(planted.contains(place), "\(place) was not planted: \(planted)")
        }
        return api
    }

    /// The CI flake (Dec 14, run 49333690831): an answer stored a moment before Sign out reached the
    /// cache's SQLite store only after it, so `Cache.db-wal` held the shop's answer once Sign out had
    /// returned. This build's shared cache keeps nothing on disk, so no write can land after.
    func testAnHTTPCacheWriteLandingAfterSignOutLeavesNothingOnDisk() async throws {
        let url = URL(string: "http://\(Self.host):3300/api/store?late=\(marker)")!
        let answer = CachedURLResponse(
            response: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!,
            data: Data("\(marker) late answer".utf8))
        URLCache.shared.storeCachedResponse(answer, for: URLRequest(url: url))
        ShopTraces.forget()
        let until = Date().addingTimeInterval(5)
        var left: [String] = []
        while Date() < until {
            left = Self.cachesHolding(marker)
            if !left.isEmpty { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(left, [], "the cache wrote the shop's answer to disk after Sign out")
    }

    /// The launch sets the shared cache to memory only (Dec 15): an answer stored in it is kept,
    /// and never reaches any file, before Sign out or after it.
    func testTheSharedHTTPCacheKeepsAnswersInMemoryOnly() async throws {
        XCTAssertEqual(URLCache.shared.diskCapacity, 0)
        let api = try await plantShop(pairedWithMac: true)
        api.unpair()
        try await expectNoShopLeft()
        let again = "\(marker)-again"
        let url = URL(string: "http://\(Self.host):3300/api/again")!
        URLCache.shared.storeCachedResponse(
            CachedURLResponse(response: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!,
                              data: Data(again.utf8)),
            for: URLRequest(url: url))
        XCTAssertEqual(URLCache.shared.cachedResponse(for: URLRequest(url: url)).map { String(decoding: $0.data, as: UTF8.self) },
                       again, "the cache answers from memory after Sign out")
        try await Task.sleep(for: .seconds(3))          // longer than the disk store took to write (about 1 s)
        XCTAssertEqual(Self.cachesHolding(again), [], "the shared cache wrote to disk")
        XCTAssertEqual(ShopTraces.lastForget.failed, [])
        ShopTraces.forget()
    }

    /// The launch keeps the shared cache off the disk before anything touches it (Dev Hub, Dec 15):
    /// this process holds no file of the disk store open, and the call comes right after the cookie guard.
    func testNothingHoldsTheHTTPCacheDiskStoreOpen() throws {
        let dir = try XCTUnwrap(ShopTraces.httpCacheDirectory).resolvingSymlinksInPath().path(percentEncoded: false)
        var open: [String] = []
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        for fd in 0..<Int32(getdtablesize()) where fcntl(fd, F_GETPATH, &path) == 0 {
            let name = String(cString: path)
            if name.contains("/Cache.db") || name.contains("/fsCachedData") { open.append(name) }
        }
        XCTAssertEqual(open.filter { $0.hasPrefix(dir) || $0.contains("/Caches/\(Bundle.main.bundleIdentifier ?? "-")/") }, [],
                       "a file of the shared cache's disk store is open")
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let app = try String(contentsOf: root.appending(path: "KhaytCompanion/KhaytCompanionApp.swift"), encoding: .utf8)
        let body = try XCTUnwrap(app.range(of: "init() {")).upperBound
        // Second, after the cookie guard alone (`CookieLaunchGuardTests`), which reads cookie files only.
        let calls = app[body...].split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("//") }.prefix(2)
        XCTAssertEqual(Array(calls), ["ShopTraces.forgetLeftCookies(signedOut: ShopTraces.signedOutOfEverything)",
                                      "ShopTraces.keepHTTPCacheInMemory()"])
    }

    /// The launch deletes the store an older build's cache left, without opening it.
    func testTheLaunchDeletesAnOldHTTPCacheStore() throws {
        try Self.plantOldHTTPCacheFiles(holding: marker)
        XCTAssertFalse(Self.httpCacheFilesHolding(marker).isEmpty)
        ShopTraces.keepHTTPCacheInMemory()
        XCTAssertEqual(Self.httpCacheFilesHolding(marker), [])
        XCTAssertEqual(URLCache.shared.diskCapacity, 0)
    }

    /// The client keeps no HTTP cache of the Mac's answers at all, nor the
    /// cloud's session, and Sign out empties the shared one.
    func testNoHTTPCacheIsKept() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        func source(_ name: String) throws -> String {
            try String(contentsOf: root.appending(path: "KhaytCompanion/Services/\(name).swift"), encoding: .utf8)
        }
        let client = try source("KhaytAPIClient")
        let start = try XCTUnwrap(client.range(of: "let config = URLSessionConfiguration.default"))
        XCTAssertTrue(client[start.lowerBound...].prefix(900).contains("config.urlCache = nil"))
        XCTAssertNil(ShopHTTP.session.configuration.urlCache)
        XCTAssertNil(ShopHTTP.session.configuration.httpCookieStorage)
        XCTAssertFalse(try source("CloudSync").contains("URLSession.shared"))
        XCTAssertFalse(try source("LiveChannel").contains("URLSession.shared"))
        let traces = try source("ShopTraces")
        XCTAssertTrue(traces.contains("URLCache.shared.removeAllCachedResponses()"))
        XCTAssertTrue(traces.contains("HTTPCookieStorage.shared.removeCookies(since: .distantPast)"))
        XCTAssertTrue(traces.contains("removeCookieFiles()"), "and the store's file, not only its memory")
    }

    /// A cookie already written to the store's file is gone from it the moment
    /// Sign out returns, not at the store's next save, which a phone killed
    /// right after Sign out never makes; the next launch read it back (Dec 10).
    func testACookieOnDiskIsGoneWhenSignOutReturns() async throws {
        let cookie = try XCTUnwrap(HTTPCookie(properties: [.domain: Self.host, .path: "/", .name: "khayt", .value: marker,
                                                           .expires: Date().addingTimeInterval(3600)]))
        HTTPCookieStorage.shared.setCookie(cookie)
        let deadline = Date().addingTimeInterval(15)
        // The loop's own reading is the one judged: read again, the file can be caught mid-rewrite by
        // the store (failed once in 5 runs, Dec 15, at 10 s with 5 s of the deadline left).
        var written = Self.cookieFileHolds(marker)
        while !written, Date() < deadline {
            try await Task.sleep(for: .milliseconds(100))
            written = Self.cookieFileHolds(marker)
        }
        XCTAssertTrue(written, "the store wrote its file (the case under test)")
        // And the store has gone quiet: no write of its own in flight. Signed out the moment the file
        // first held the cookie, a rewrite the store had already begun could land after Sign out and
        // put the cookie back (failed under load, Dec 15, #3384). The case here is a cookie written long
        // before Sign out; one set just before has its own test. Quiet = no change for 2.5 s, past the
        // store's 2 s save, bounded by the same deadline.
        var lastChange = Self.cookieFilesChanged() ?? Date()
        var quietSince = Date()
        while Date().timeIntervalSince(quietSince) < 2.5, Date() < deadline.addingTimeInterval(10) {
            try await Task.sleep(for: .milliseconds(100))
            let changed = Self.cookieFilesChanged() ?? lastChange
            if changed != lastChange { lastChange = changed; quietSince = Date() }
        }
        XCTAssertTrue(Self.cookieFileHolds(marker), "the store's file still holds the cookie before Sign out")
        let removal = ShopTraces.forget()
        XCTAssertFalse(Self.cookieFileHolds(marker), "the shop's cookie is still in the store's file after Sign out")
        XCTAssertFalse(HTTPCookieStorage.shared.cookies?.contains { $0.value == marker } ?? false)
        XCTAssertEqual(removal.failed, [], "Sign out said what it could not delete")
    }

    /// A cookie set moments before Sign out, before the store wrote its file:
    /// the store must not write it afterwards (Dec 10 review). Watched for 5 s,
    /// past the store's 2 s write.
    func testACookieSetJustBeforeSignOutNeverReachesTheFile() async throws {
        let cookie = try XCTUnwrap(HTTPCookie(properties: [.domain: Self.host, .path: "/", .name: "khayt", .value: marker,
                                                           .expires: Date().addingTimeInterval(3600)]))
        HTTPCookieStorage.shared.setCookie(cookie)
        ShopTraces.forget()
        let until = Date().addingTimeInterval(5)
        while Date() < until {
            XCTAssertFalse(Self.cookieFileHolds(marker), "the store wrote the shop's cookie after Sign out")
            if Self.cookieFileHolds(marker) { break }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    /// Nothing the phone asks for keeps a cookie (Dec 10 review): the Mac's
    /// client, the barcode lookup and the job photos use sessions with no
    /// cookie store, and the alert extension has its own.
    func testNoSessionOfTheAppKeepsCookies() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        func source(_ path: String) throws -> String { try String(contentsOf: root.appending(path: path), encoding: .utf8) }
        let client = try source("KhaytCompanion/Services/KhaytAPIClient.swift")
        let start = try XCTUnwrap(client.range(of: "let config = URLSessionConfiguration.default"))
        let setup = client[start.lowerBound...].prefix(1400)
        XCTAssertTrue(setup.contains("config.httpCookieStorage = nil") && setup.contains("config.httpShouldSetCookies = false"))
        XCTAssertTrue(client.contains("self.session.getAllTasks { $0.forEach { $0.cancel() } }"), "unpair cancels what is out")
        XCTAssertNil(ShopHTTP.session.configuration.httpCookieStorage)
        XCTAssertFalse(ShopHTTP.session.configuration.httpShouldSetCookies)
        for path in ["KhaytCompanion/Services/BarcodeLookup.swift", "KhaytAlerts/NotificationService.swift"] {
            XCTAssertFalse(try source(path).contains("URLSession.shared."), path)
        }
        let alerts = try source("KhaytAlerts/NotificationService.swift")
        XCTAssertTrue(alerts.contains("config.httpCookieStorage = nil"), "the extension's own store is never written")
        // No AsyncImage anywhere: it loads through URLSession.shared.
        let views = root.appending(path: "KhaytCompanion/Views")
        for case let url as URL in FileManager.default.enumerator(at: views, includingPropertiesForKeys: nil) ?? .init()
            where url.pathExtension == "swift" {
            XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains("AsyncImage("), url.lastPathComponent)
        }
    }

    /// Some of the forgetting runs in tasks (the cache is an actor, the HTTP
    /// cache's disk store): wait for it, bounded, rather than a fixed time.
    private func expectNoShopLeft(file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(10)
        var left = try await placesHolding(marker)
        while !left.isEmpty, Date() < deadline {
            try await Task.sleep(for: .milliseconds(50))
            left = try await placesHolding(marker)
        }
        XCTAssertEqual(left, [], "the shop outlived Sign out in these places\(left.contains("cookie file") ? Self.cookieFileDiagnosis() : "")",
                       file: file, line: line)
        XCTAssertEqual(ShopTraces.lastForget.failed, [], "Sign out could not delete these", file: file, line: line)
        // The Keychain items themselves, not only what they hold: the cloud's
        // data key carries no marker, and a sign-in is the token AND the key.
        for item in Self.keychainItems {
            XCTAssertTrue(KeychainHelper.get(item)?.isEmpty ?? true, "Keychain kept \(item)", file: file, line: line)
        }
    }

    /// Every place that holds `needle`: each file under the app's home and
    /// its App Group container, each value in the app's and the App Group's
    /// defaults (their plist files are read through the defaults, which flush
    /// lazily), every Keychain item of the app's, Spotlight (the stand-in),
    /// the alerts, the cookies, and — when planting — the HTTP cache's answer
    /// as the cache gives it. After Sign out the cache is judged by its files
    /// on disk, which the walk reads: no session of this build reads the
    /// shared cache, and its memory can answer for a moment after it is emptied.
    private func placesHolding(_ needle: String, memoryCache: Bool = false) async throws -> [String] {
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
                // The snapshot taken before the shop was planted holds none of
                // it, and is no place of the app's: skipped.
                if url.path.contains(Snapshot.folderName) { walk.skipDescendants(); continue }
                guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
                      url.pathExtension != "plist" || !url.path.contains("/Preferences/"),
                      let data = try? Data(contentsOf: url), data.range(of: bytes) != nil else { continue }
                // The cookie store's file by where it lives, whatever the store names it.
                found.append(url.deletingLastPathComponent().lastPathComponent == "Cookies" ? "cookie file" : url.lastPathComponent)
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
        for prefix in Self.keychainPrefixes {
            for item in KeychainHelper.accounts(prefix: prefix) where KeychainHelper.get(item)?.contains(needle) == true {
                found.append("Keychain: \(item)")
            }
        }
        if spotlight.holds(needle) { found.append("Spotlight") }
        let waiting = await UNUserNotificationCenter.current().pendingNotificationRequests()
        if waiting.contains(where: { $0.content.title.contains(needle) }) { found.append("alerts waiting") }
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        if delivered.contains(where: { $0.request.content.title.contains(needle) }) { found.append("alerts delivered") }
        if memoryCache,
           let cached = URLCache.shared.cachedResponse(for: URLRequest(url: URL(string: "http://\(Self.host):3300/api/store")!)),
           cached.data.range(of: bytes) != nil {
            found.append("HTTP cache")
        }
        if HTTPCookieStorage.shared.cookies?.contains(where: { $0.value.contains(needle) }) == true { found.append("cookies") }
        if memoryCache, !Self.httpCacheFilesHolding(needle).isEmpty { found.append("HTTP cache file") }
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
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("unsent") }
        try book.appendRecord(.test, collection: "clients", record: ["id": .string("C-2"), "name": .string("Omar")])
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

    /// The shop still on a signed-out phone (584:2): named when it is known,
    /// and what is unsent is said, never guessed as nothing.
    func testTheLeftShopSaysWhatRemovingDeletes() {
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        var shop = LeftShop(name: "Ward 3D", unsent: 1, signedOutByMac: true)
        XCTAssertEqual(shop.title, "Ward 3D is still on this iPhone")
        XCTAssertTrue(shop.body.contains("1 change never reached it"), shop.body)
        XCTAssertEqual(shop.confirm, "Remove and delete 1 change")
        shop.unsent = 3
        XCTAssertTrue(shop.body.contains("3 changes never reached it"), shop.body)
        XCTAssertTrue(shop.warning.contains("3 changes"))
        shop.unsent = nil
        XCTAssertEqual(shop.body, L10n.tr("pair.left.unknown"))
        XCTAssertTrue(shop.warning.hasSuffix(L10n.tr("pair.left.warning_unknown")))
        shop = LeftShop(name: nil, unsent: 0, signedOutByMac: true)
        XCTAssertEqual(shop.title, "The shop is still on this iPhone")
        XCTAssertEqual(shop.warning, L10n.tr("pair.left.warning"))
        L10n.setLanguage(.ar)
        XCTAssertEqual(LeftShop(name: nil, unsent: 2, signedOutByMac: true).confirm, "إزالة وحذف تعديلين")
    }

    /// Every language has both, with the count in every form it uses.
    func testTheWarningIsInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.stringsdict")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: Any], lang)
            for key in ["settings.unpair.unsent", "settings.unpair.delete_n", "cloud.leave.unsent", "pair.left.signed_out",
                        "pair.left.unsent", "pair.left.warning_unsent", "pair.left.confirm_n"] {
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
        // With the edits held for the owner on their own line (item 12, frame 339:60).
        XCTAssertTrue(src.contains("Text(Self.signOutMessage(unsent: unsentAtSignOut, held: api.heldAtSignOut) + api.moneyListedLine)"))
        XCTAssertTrue(src.contains("Text(Self.leaveMessage(unsent: unsentAtLeave, held: api.heldAtSignOut) + api.moneyListedLine)"))
        // Khayt Cloud on a phone with no Mac: asked, counted, the whole unpair.
        XCTAssertTrue(src.contains("if api.cloudSignOutLeavesShop {"))
        XCTAssertTrue(src.contains("unsentAtLeave = await api.unsentBeforeSignOut()"))
        XCTAssertTrue(src.contains("Button(SettingsMacPage.signOutLabel(unsent: unsentAtLeave), role: .destructive) { api.leaveCloud(saidItWipes: true) }"))
    }
}

/// A point some work stops at until the test lets it go — and that ignores
/// cancellation, so cancelling the work does not end the wait early: the
/// race is then decided by what the work does next, not by the cancel.
///
/// `reached` waits at most 30 s (a guard against hanging, generous for a
/// loaded runner). Work that takes another path and never comes
/// to the hold fails the test, naming the hold, instead of hanging the whole
/// "Companion unit tests" step (Dec 17: runs sat 73 min to 2 h with no result).
final class Hold: @unchecked Sendable {
    /// Named in the failure. By default, the test that made it.
    let name: String
    private let lock = NSLock()
    private var waiting: CheckedContinuation<Void, Never>?
    private var arrived: CheckedContinuation<Bool, Never>?
    private var hasArrived = false
    private var released = false
    private var used = false

    init(_ name: String = #function) { self.name = name }

    /// The first caller waits here until `release`; later callers pass.
    func once() async {
        lock.lock()
        guard !used else { lock.unlock(); return }
        used = true
        lock.unlock()
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            lock.lock()
            if released { lock.unlock(); c.resume(); return }
            waiting = c
            hasArrived = true
            let a = arrived; arrived = nil
            lock.unlock()
            a?.resume(returning: true)
        }
    }

    /// Wait until the work is held: at most `seconds`, then the test fails
    /// (unless `failing` is false). Returns whether the work came.
    @discardableResult
    func reached(within seconds: Double = 30, failing: Bool = true,
                 file: StaticString = #filePath, line: UInt = #line) async -> Bool {
        let came: Bool = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            lock.lock()
            if hasArrived { lock.unlock(); c.resume(returning: true); return }
            arrived = c
            lock.unlock()
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { [self] in
                lock.lock()
                let a = arrived; arrived = nil
                lock.unlock()
                a?.resume(returning: false)
            }
        }
        if !came, failing {
            XCTFail("the work never reached the hold \(name) in \(String(format: "%g", seconds)) s", file: file, line: line)
        }
        return came
    }

    func release() {
        lock.lock()
        released = true
        let w = waiting; waiting = nil
        lock.unlock()
        w?.resume()
    }
}

/// The hold a closure should use, set after it was made.
final class HoldBox: @unchecked Sendable {
    var current: Hold?
}

/// Spotlight, as what it holds: the jobs indexed, until everything is
/// deleted. `beforeWrite` runs as an index is about to write (a race test
/// holds it there).
final class MarkedIndex: JobIndex, @unchecked Sendable {
    private var titles: [String] = []
    var beforeWrite: (() async -> Void)?
    func deleteJobs() async throws {
        await beforeWrite?()
        titles = []
    }
    func indexJobs(_ jobs: [JobSearchEntity]) async throws { titles += jobs.map { "\($0.id) \($0.title) \($0.client)" } }
    func deleteEverything() { titles = [] }
    func holds(_ needle: String) -> Bool { titles.contains { $0.contains(needle) } }
}

/// A Mac whose `GET /api/store` (and `/api/queue`) answer is held until the
/// test lets it go.
final class HeldMac: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var store: [String: JSONValue] = [:]
    nonisolated(unsafe) static var hold = Hold("HeldMac (GET /api/store)")
    nonisolated(unsafe) static var answered = false
    /// URLSession stopped a request: it was cancelled before it finished.
    nonisolated(unsafe) static var stopped = false
    static func reset() { store = [:]; hold = Hold("HeldMac (GET /api/store)"); answered = false; stopped = false }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "10.77.0.9" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    /// This request's answer was sent: a stop after it is the normal end.
    nonisolated(unsafe) private var done = false
    override func stopLoading() { if !done { Self.stopped = true } }
    override func startLoading() {
        let path = request.url?.path ?? ""
        if request.httpMethod == "GET", path == "/api/queue" {
            Task { [self] in
                await Self.hold.once()
                Self.answered = true
                let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                               headerFields: ["Content-Type": "application/json"])!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data("[]".utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
            return
        }
        guard request.httpMethod == "GET", path == "/api/store" else {
            let response = HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":"not here"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        Task { [self] in
            await Self.hold.once()
            let taken = BookScope.take(from: Self.store)
            let body = (try? JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))) ?? Data()
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            guard !Self.stopped else { return }
            Self.answered = true
            done = true
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}

/// What the app held on this simulator before a test planted a shop, put back
/// after: its files (home and App Group), both defaults domains, every
/// Keychain item of the app's, and the cookies. Put back item by item: one
/// that fails does not stop the rest, and each failure is named.
struct Snapshot {
    static let folderName = "signout-test-snapshot"
    private let folder: URL
    private let places: [(live: URL, copy: URL?)]
    private let standard: [String: Any]?
    private let group: [String: Any]?
    private let prefixes: [String]
    private let keychain: [String: String]
    private let cookies: [HTTPCookie]

    static func take(keychainPrefixes prefixes: [String]) throws -> Snapshot {
        let fm = FileManager.default
        let folder = fm.temporaryDirectory.appending(path: "\(folderName)-\(UUID().uuidString)", directoryHint: .isDirectory)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        // Not Caches: what is there is rebuilt from the shop, and the HTTP
        // cache's database is open while the app runs.
        var live: [URL] = []
        for dir in [FileManager.SearchPathDirectory.applicationSupportDirectory, .documentDirectory] {
            live += fm.urls(for: dir, in: .userDomainMask)
        }
        if let groupURL = fm.containerURL(forSecurityApplicationGroupIdentifier: CompanionBook.appGroupID) {
            live.append(groupURL.appending(path: "Book", directoryHint: .isDirectory))
            live.append(groupURL.appending(path: "Library/Application Support", directoryHint: .isDirectory))
        }
        var places: [(URL, URL?)] = []
        for (i, url) in live.enumerated() {
            if fm.fileExists(atPath: url.path(percentEncoded: false)) {
                let copy = folder.appending(path: "\(i)", directoryHint: .isDirectory)
                try fm.copyItem(at: url, to: copy)
                places.append((url, copy))
            } else {
                places.append((url, nil))      // absent before: absent after
            }
        }
        var held: [String: String] = [:]
        for prefix in prefixes {
            for item in KeychainHelper.accounts(prefix: prefix) {
                if let value = KeychainHelper.get(item) { held[item] = value }
            }
        }
        let bundle = Bundle.main.bundleIdentifier ?? ""
        return Snapshot(folder: folder, places: places,
                        standard: UserDefaults.standard.persistentDomain(forName: bundle),
                        group: UserDefaults.standard.persistentDomain(forName: CompanionBook.appGroupID),
                        prefixes: prefixes, keychain: held, cookies: HTTPCookieStorage.shared.cookies ?? [])
    }

    /// Returns what could not be put back (empty when all was).
    func restore() -> [String] {
        let fm = FileManager.default
        var failed: [String] = []
        for (live, copy) in places {
            try? fm.removeItem(at: live)
            guard let copy else { continue }
            do {
                try fm.createDirectory(at: live.deletingLastPathComponent(), withIntermediateDirectories: true)
                try fm.copyItem(at: copy, to: live)
            } catch {
                failed.append("\(live.lastPathComponent): \(error.localizedDescription)")
            }
        }
        let bundle = Bundle.main.bundleIdentifier ?? ""
        if let standard { UserDefaults.standard.setPersistentDomain(standard, forName: bundle) }
        else { UserDefaults.standard.removePersistentDomain(forName: bundle) }
        if let group { UserDefaults.standard.setPersistentDomain(group, forName: CompanionBook.appGroupID) }
        else { UserDefaults.standard.removePersistentDomain(forName: CompanionBook.appGroupID) }
        for prefix in prefixes {
            for item in KeychainHelper.accounts(prefix: prefix) where keychain[item] == nil { KeychainHelper.delete(item) }
        }
        for (item, value) in keychain {
            KeychainHelper.set(value, for: item)
            if KeychainHelper.get(item) != value { failed.append("Keychain \(item)") }
        }
        for cookie in HTTPCookieStorage.shared.cookies ?? [] { HTTPCookieStorage.shared.deleteCookie(cookie) }
        for cookie in cookies { HTTPCookieStorage.shared.setCookie(cookie) }
        try? fm.removeItem(at: folder)
        return failed
    }
}

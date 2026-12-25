import XCTest
import KhaytCore
@testable import KhaytCompanion

/**
 * A whole cloud pull REPLACES the phone's book. A phone paired with a Mac
 * signed in to Khayt Cloud with a different account, whose shop was nearly
 * empty, and its first pull swapped the Mac's book — every job, client and
 * connector — for that one. These pin the two guards in `CloudSync.pull`: a
 * shop that is not the book's, and an empty copy over a book that holds
 * something, are refused with nothing on the phone touched.
 */
@MainActor
final class CloudShopGuardTests: XCTestCase {

    private static let sharedEngine = Result { try KhaytEngine() }
    private static let macShop = "shop_282eb707aa11c3"
    private static let otherShop = "shop_77d0e21ec56f"

    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var key: Data!
    private var suite: String!
    private var savedDefaults: UserDefaults!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "shop-guard-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try Self.sharedEngine.get()
        key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = CloudSyncTests.FakeCloud(dek: key)
        suite = "shop-guard-\(UUID().uuidString)"
        savedDefaults = SyncDiagnostics.defaults
        SyncDiagnostics.defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    }

    override func tearDownWithError() throws {
        SyncDiagnostics.defaults.removePersistentDomain(forName: suite)
        SyncDiagnostics.defaults = savedDefaults
        try? FileManager.default.removeItem(at: dir)
    }

    // MARK: Fixtures

    private func session(_ shopId: String, seenRev: Int? = nil) -> CloudSession {
        CloudSession(url: "https://cloud.test", shopId: shopId, token: "tok", dek: key, role: "owner", seenRev: seenRev)
    }

    private func sync() -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        return s
    }

    /// A shop with `orders` open jobs and a client; linked to `shopId` when given.
    private func shop(orders: Int, shopId: String? = nil, email: String? = nil) -> [String: JSONValue] {
        var settings: [String: JSONValue] = ["shopName": .string("Ward"),
                                             "plugins": .array([.object(["id": .string("p1")])])]
        if shopId != nil || email != nil {
            var c: [String: JSONValue] = [:]
            if let shopId { c["shopId"] = .string(shopId) }
            if let email { c["email"] = .string(email) }
            settings["cloud"] = .object(c)
        }
        let log: [JSONValue] = (0..<orders).map {
            .object(["id": .string("O-\($0)"), "status": .string("printing"), "project": .string("Job \($0)"),
                     "date": .string("2026-11-01"), "rev": .number(1)])
        }
        let clients: [JSONValue] = orders > 0 ? [.object(["id": .string("C-1"), "name": .string("Sara"),
                                                          "rev": .number(1)])] : []
        return ["settings": .object(settings), "printLog": .array(log), "inventory": .array([]),
                "clients": .array(clients)]
    }

    /// The Mac's book on the phone: book, baseline, scope and library copy.
    private func macBook(shopId: String? = macShop, email: String? = "someone@example.com", orders: Int = 3) throws {
        let taken = BookScope.take(from: shop(orders: orders, shopId: shopId, email: email))
        try book.replace(with: taken.store, scope: taken.taken)
        try book.replaceLibrary([.object(["id": .string("F-1"), "name": .string("Vase")])])
    }

    /// Every file a whole pull would replace, byte for byte.
    private func onDisk() -> [String: Data?] {
        [book.url, book.baselineURL, book.scopeURL, book.libraryURL].reduce(into: [:]) {
            $0[$1.lastPathComponent] = try? Data(contentsOf: $1)
        }
    }

    // MARK: A different shop

    func testADifferentShopIsRefusedAndNothingOnThePhoneChanges() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 0), rev: 1)
        let before = onDisk()
        XCTAssertEqual(before.values.filter { $0 != nil }.count, 4, "book, baseline, scope and library are all there")

        let (s, pulled) = try await sync().pull(session(Self.otherShop))
        XCTAssertEqual(pulled, .refused(.wrongShop(macShop: Self.macShop, email: "s***@e***.com")))
        XCTAssertNil(s.seenRev, "a fresh sign-in stays cold, so nothing can be pushed")
        XCTAssertEqual(onDisk(), before, "the refused pull touched the phone")
    }

    func testARefusalLeavesAnEarlierCursorAsItWas() async throws {
        // Warm cursor, but no scope cut → a whole pull; refused, the cursor stays.
        try book.replace(with: shop(orders: 2, shopId: Self.macShop), scope: nil)
        try cloud.setBase(shop(orders: 5), rev: 9)
        let (s, pulled) = try await sync().pull(session(Self.otherShop, seenRev: 4))
        guard case .refused(.wrongShop) = pulled else { return XCTFail("\(pulled)") }
        XCTAssertEqual(s.seenRev, 4)
    }

    func testTheSameShopIsAdopted() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 5, shopId: Self.macShop), rev: 2)
        let (s, pulled) = try await sync().pull(session(Self.macShop))
        guard case .whole(let n) = pulled else { return XCTFail("\(pulled)") }
        XCTAssertGreaterThan(n, 0)
        XCTAssertEqual(s.seenRev, 2)
        guard case .array(let log)? = try book.read()["printLog"] else { return XCTFail() }
        XCTAssertEqual(log.count, 5)
    }

    func testABookLinkedToNoShopTakesANonEmptyPull() async throws {
        try macBook(shopId: nil, email: nil)
        try cloud.setBase(shop(orders: 4), rev: 3)
        let (s, pulled) = try await sync().pull(session(Self.otherShop))
        guard case .whole = pulled else { return XCTFail("\(pulled)") }
        XCTAssertEqual(s.seenRev, 3)
    }

    // MARK: "Is this your shop?" (M13)

    private func asking() -> CloudSync {
        var s = sync()
        s.asksWhichShop = true
        return s
    }

    /// Paired with a Mac whose book names no cloud shop: the other shop's book
    /// replaced the Mac's. Both are called Ward, as two shops can be.
    func testAPairedPhoneIsAskedBeforeAShopOfTheSameNameIsAdopted() async throws {
        try macBook(shopId: nil, email: nil, orders: 3)
        try cloud.setBase(shop(orders: 1), rev: 3)
        let before = onDisk()
        let (s, pushed) = try await asking().push(session(Self.otherShop), holdsAGrant: true)
        guard case .refused(.whichShop(let q)) = pushed else { return XCTFail("\(pushed)") }
        XCTAssertTrue(q.sameName)
        XCTAssertEqual([q.here.jobs, q.cloud.jobs], [3, 1])
        XCTAssertEqual(q.lesser, .fewerJobs)
        XCTAssertEqual(q.here.lastJob, "O-2")
        XCTAssertEqual(q.here.lastDay, "2026-11-01")
        XCTAssertEqual(q.waiting, .nothing)
        XCTAssertNil(q.waitingWords)
        XCTAssertNil(s.seenRev, "stays a first pull, so it is asked again")
        XCTAssertEqual(onDisk(), before, "nothing adopted, nothing deleted")
        XCTAssertTrue(cloud.chain.isEmpty, "nothing sent")
        XCTAssertEqual(SyncDiagnostics.recorded().refused, .unanswered)
    }

    /// With a change waiting it went up to the other shop in the same round.
    func testAPairedPhonesWaitingChangeIsNotSentBeforeTheAnswer() async throws {
        try macBook(shopId: nil, email: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        try cloud.setBase(shop(orders: 4), rev: 3)
        let (_, pushed) = try await asking().push(session(Self.otherShop), holdsAGrant: true)
        guard case .refused(.whichShop(let q)) = pushed else { return XCTFail("\(pushed)") }
        XCTAssertEqual(q.waiting, .init(unsent: 1, held: 0))
        XCTAssertFalse(q.isBlocked)
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        XCTAssertEqual(q.waitingWords, "1 change made on this iPhone that hasn’t been sent yet will go to \u{2068}Ward\u{2069} too.")
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod != "GET" })
        let still = try await BookReader(book: book).pendingChanges()?.count
        XCTAssertEqual(still, 1)
    }

    func testBooksThatShowTheyAreOneShopAreNotAskedAbout() async throws {
        // The Mac's book names this cloud shop.
        try macBook()
        try cloud.setBase(shop(orders: 4), rev: 3)
        guard case .whole = try await asking().pull(session(Self.macShop)).1 else { return XCTFail("linked") }
        // Both carry one book id.
        func withId(_ store: [String: JSONValue]) -> [String: JSONValue] {
            var out = store
            if case .object(var s)? = out["settings"] { s["bookId"] = .string("bk-1"); out["settings"] = .object(s) }
            return out
        }
        try book.replace(with: withId(shop(orders: 2)), scope: nil)
        try cloud.setBase(withId(shop(orders: 4)), rev: 4)
        guard case .whole = try await asking().pull(session(Self.otherShop)).1 else { return XCTFail("one id") }
    }

    func testAPhoneAlreadyFollowingTheShopIsNotAsked() async throws {
        try book.replace(with: shop(orders: 2), scope: nil)
        try cloud.setBase(shop(orders: 4), rev: 9)
        guard case .whole = try await asking().pull(session(Self.otherShop, seenRev: 4)).1 else { return XCTFail() }
    }

    /// An empty copy is refused, not offered: Yes could not be kept.
    func testAnEmptyCopyIsRefusedRatherThanAskedAbout() async throws {
        try macBook(shopId: nil, email: nil)
        try cloud.setBase(shop(orders: 0), rev: 1)
        let (_, pulled) = try await asking().pull(session(Self.otherShop))
        XCTAssertEqual(pulled, .refused(.emptyShop))
    }

    private func withId(_ id: String, _ store: [String: JSONValue]) -> [String: JSONValue] {
        var out = store
        if case .object(var s)? = out["settings"] { s["bookId"] = .string(id); out["settings"] = .object(s) }
        return out
    }

    /// A phone paired with a Mac and signed in to the other shop, over the fake
    /// cloud. The device's own settings are put back afterwards.
    private func pairedClient(_ signedIn: CloudSession, _ body: (KhaytAPIClient) async throws -> Void) async throws {
        let s = ConnectionSettings()
        let saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        defer { (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved }
        s.isSampleShop = false
        s.host = "khayt-which.invalid"; s.pin = "12345678"; s.isPaired = true; s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, book: book)
        api.setCloudForTesting(signedIn)
        defer { api.setCloudForTesting(nil) }
        let fake = cloud!
        api.cloudFetchForTesting = { try fake.answer($0) }
        try await body(api)
    }

    /// Two books with their own ids and a change waiting: every Yes ended in a
    /// raw system error, for good. Yes waits, and the words say what to do.
    func testChangesForAnotherBookBlockYesInPlainWords() async throws {
        try book.replace(with: withId("bk-1", shop(orders: 2)), scope: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        try cloud.setBase(withId("bk-2", shop(orders: 4)), rev: 3)
        try await pairedClient(session(Self.otherShop)) { api in
            guard case .refused(.whichShop(let q))? = await api.syncThroughCloud() else { return XCTFail("not asked") }
            XCTAssertTrue(q.isBlocked)
            XCTAssertEqual(q.waitingWords, L10n.tr("cloud.ask.other_book_unnamed"))
            // Made after the question was drawn: the round itself says it too.
            api.confirmCloudShop()
            let round = await api.syncThroughCloud()
            XCTAssertNil(round)
            XCTAssertEqual(api.cloudProblem, L10n.tr("cloud.ask.other_book_unnamed"))
        }
        XCTAssertTrue(cloud.chain.isEmpty, "nothing sent")
        let still = try await BookReader(book: book).pendingChanges()?.count
        XCTAssertEqual(still, 1)
        // Two names: the sentence says which shop.
        let named = CloudShopQuestion(here: .init(name: "Ward 3D", jobs: 1), cloud: .init(name: "Ward Prints", jobs: 1),
                                      waiting: .init(unsent: 1, held: 0), otherBook: true)
        XCTAssertEqual(named.waitingWords, L10n.format("cloud.ask.other_book", "\u{2068}Ward Prints\u{2069}"))
        // The way out names the page and button as they are written there.
        XCTAssertEqual(named.macGoneWords?.contains(L10n.tr("settings.phones_wifi") + " ▸ " + L10n.tr("settings.unpair")), true)
        var free = named
        free.waiting = .nothing
        XCTAssertNil(free.macGoneWords)
        // Held for the owner blocks as well; nothing waiting does not.
        func q(_ w: CloudShopQuestion.Waiting) -> Bool {
            CloudShopQuestion(here: .init(name: "A", jobs: 1), cloud: .init(name: "B", jobs: 1), waiting: w, otherBook: true).isBlocked
        }
        XCTAssertTrue(q(.init(unsent: 0, held: 1)))
        XCTAssertTrue(q(.init(unsent: nil, held: 0)))
        XCTAssertFalse(q(.nothing))
    }

    /// The full cloud's line, then a round that ends in "Is this your shop?":
    /// another reason, so the old line is gone.
    func testTheQuestionReplacesTheFullCloudsLine() async throws {
        try book.replace(with: withId("bk-1", shop(orders: 2)), scope: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        try cloud.setBase(withId("bk-1", shop(orders: 2)), rev: 3)
        cloud.chainFull = true
        try await pairedClient(session(Self.otherShop)) { api in
            _ = await api.syncThroughCloud()
            XCTAssertTrue(api.cloudNeedsComputer, "\(api.cloudProblem ?? "no problem said")")
            try cloud.setBase(withId("bk-2", shop(orders: 4)), rev: 3)
            api.setCloudForTesting(session(Self.otherShop))
            guard case .refused(.whichShop)? = await api.syncThroughCloud() else { return XCTFail("not asked") }
            XCTAssertFalse(api.cloudNeedsComputer)
        }
    }

    /// Before the answer nothing reaches the shop asked about, not only the
    /// book: no command, token, message, photo or camera call.
    func testNothingReachesTheShopBeforeTheAnswer() async throws {
        try macBook(shopId: nil, email: nil, orders: 2)
        try cloud.setBase(shop(orders: 4), rev: 3)
        try await pairedClient(session(Self.otherShop)) { api in
            var asked: [String] = []
            api.remoteCameraFetchForTesting = { request in
                asked.append(request.url?.path ?? "")
                return (Data(#"{"ok":true}"#.utf8),
                        HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
            }
            XCTAssertNil(api.cloudShop, "before the first round, too")
            _ = await api.syncThroughCloud()
            for confirmed in [false, true] {
                if confirmed { api.confirmCloudShop() }       // said, but not pulled yet
                XCTAssertNil(api.cloudShop)
                _ = await api.watchCamera("m1")
                XCTAssertEqual(asked, [])
                do { _ = try await api.addOrderPhoto(token: "t", bytes: Data([1])); XCTFail("photo sent") } catch {
                    XCTAssertEqual(error.localizedDescription, api.cloudShopWords)
                }
                do { try await api.replyOnPortal(token: "t", text: "hello"); XCTFail("message sent") } catch {
                    XCTAssertEqual(error.localizedDescription, api.cloudShopWords)
                }
            }
            _ = await api.syncThroughCloud()
            XCTAssertEqual(api.cloudShop?.shopId, Self.otherShop, "answered and adopted: it is this shop")
            _ = await api.watchCamera("m1")
            XCTAssertEqual(asked.count, 1)
        }
    }

    /// With the shop in question there is no cloud to go to, so Send to printer
    /// asks nothing first: it goes to the paired Mac on the Wi-Fi.
    func testSendToPrinterDoesNotCountOnAShopInQuestion() async throws {
        try macBook(shopId: nil, email: nil, orders: 2)
        try cloud.setBase(shop(orders: 4), rev: 3)
        final class Asked: @unchecked Sendable { var times = 0 }
        try await pairedClient(session(Self.otherShop)) { api in
            let asked = Asked()
            let road = LivePrinterSendRoad(api: api, macInReach: true, answersSoon: { asked.times += 1; return false })
            _ = await road.files(machineId: "m1", jobId: "J")
            XCTAssertEqual(asked.times, 0, "read the sign-in, not the shop")
        }
    }

    /// Signed in to a shop the Mac's book says is another one.
    func testNothingReachesAShopThatIsNotThisOne() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 4), rev: 3)
        try await pairedClient(session(Self.otherShop)) { api in
            XCTAssertNil(api.cloudShop)
            _ = await api.syncThroughCloud()
            XCTAssertNil(api.cloudShop)
            api.setCloudForTesting(self.session(Self.macShop, seenRev: 3))
            _ = await api.syncThroughCloud()
            XCTAssertEqual(api.cloudShop?.shopId, Self.macShop)
        }
    }

    /// The senders with no test road of their own take `cloudShop` as well.
    func testEverySenderAsksForTheShopNotTheSignIn() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services")
        for file in ["PrinterControl", "PrinterSend", "LiveActivityPush", "PortalMessages", "PayLink", "PhoneVault",
                     "RemoteCamera", "LiveChannel", "ShopFeed"] {
            let src = try String(contentsOf: dir.appending(path: file + ".swift"), encoding: .utf8)
            XCTAssertTrue(src.contains("cloudShop"), file)
            XCTAssertNil(src.range(of: #"(let session = (given \?\? )?|session = api\.|await api\.)cloud\b"#, options: .regularExpression), file)
        }
    }

    /// "Not my shop": the changes keep waiting for the Mac, and it says so. A
    /// phone whose Mac has gone is not called connected to it.
    func testTheSignedOutWordsSayWhatWaits() {
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        var q = CloudShopQuestion(here: .init(name: "Ward", jobs: 1), cloud: .init(name: "Other", jobs: 1),
                                  waiting: .init(unsent: 2, held: 1))
        XCTAssertTrue(q.signedOutWords(macLinked: true).hasSuffix(" 3 changes made on this iPhone keep waiting for your Mac."))
        XCTAssertEqual(q.signedOutWords(macLinked: false), "Nothing was added, and nothing was deleted.")
        q.waiting = .init(unsent: nil, held: 0)
        XCTAssertTrue(q.signedOutWords(macLinked: true).hasSuffix(" Changes made on this iPhone keep waiting for your Mac."))
        q.waiting = .nothing
        XCTAssertTrue(q.signedOutWords(macLinked: true).hasSuffix("still connected to your Mac."))
    }

    /// The whole way through the client: asked, no answer, asked again, Yes.
    func testTheAnswerIsAskedForUntilItIsGiven() async throws {
        try macBook(shopId: nil, email: nil, orders: 2)
        try cloud.setBase(shop(orders: 4), rev: 3)
        let signedIn = session(Self.otherShop)
        try await pairedClient(signedIn) { api in
        XCTAssertTrue(api.mayAskWhichShop(signedIn), "nothing registers with that shop first")
        for _ in 0..<2 {                                 // the sheet closed is no answer
            guard case .refused(.whichShop)? = await api.syncThroughCloud() else { return XCTFail("not asked") }
            XCTAssertNotNil(api.cloudQuestion)
            XCTAssertEqual(api.cloudProblem, L10n.format("cloud.ask.pending", "Ward"))
        }
        api.confirmCloudShop()
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .nothingToSend)
        XCTAssertNil(api.cloudQuestion)
        XCTAssertNil(api.cloudProblem)
        }
        guard case .array(let log)? = try book.read()["printLog"] else { return XCTFail() }
        XCTAssertEqual(log.count, 4)
    }

    func testTheSmallerCopyIsSaidAndOnlyTheFullerOneLeads() {
        func q(_ here: Int, _ mine: String?, _ there: Int, _ theirs: String?) -> CloudShopQuestion.Lesser? {
            CloudShopQuestion(here: .init(name: "A", jobs: here, lastJob: "1", lastDay: mine),
                              cloud: .init(name: "B", jobs: there, lastJob: "2", lastDay: theirs)).lesser
        }
        XCTAssertEqual(q(214, "2026-12-20", 6, "2026-12-21"), .fewerJobs)
        XCTAssertEqual(q(6, "2026-12-20", 6, "2026-11-02"), .olderLastJob)
        XCTAssertEqual(q(6, "2026-12-20", 9, "2026-11-02"), .olderLastJob)
        XCTAssertNil(q(6, "2026-12-20", 6, "2026-12-20"))
        XCTAssertNil(q(0, nil, 4, "2026-11-02"))
    }

    /// The number is the shop's, not the part of it a phone carries; the name
    /// is the one the shop typed.
    func testASideSaysTheWholeShop() {
        var store = shop(orders: 3)
        store["settings"] = .object(["bizEn": .string("Ward 3D")])
        let scope = BookScope.Taken(collections: ["printLog": .init(whole: false, sent: 3, available: 3140)],
                                    omitted: [], takenAt: "2026-12-22")
        let side = CloudShopQuestion.Side(store: store, scope: scope)
        XCTAssertEqual(side, .init(name: "Ward 3D", jobs: 3140, lastJob: "O-2", lastDay: "2026-11-01"))
    }

    func testTheQuestionsWordsInEveryLanguage() {
        let keys = ["title", "title_same", "title_unnamed", "lead", "same_name", "here", "there", "no_jobs", "last",
                    "fewer", "older", "yes", "yes_same", "yes_unnamed", "not_mine", "foot", "edits_wait", "out_title",
                    "out", "out_unnamed", "pending", "pending_unnamed", "compare",
                    "other_book", "other_book_unnamed", "out_only", "out_waiting_some", "mac_gone"].map { "cloud.ask." + $0 }
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            for key in keys + ["diag.refused.unanswered"] {
                let words = L10n.tr(key, language: lang)
                XCTAssertNotEqual(words, key)
                XCTAssertEqual(words.contains("%"), L10n.tr(key, language: "en").contains("%"), "\(lang): \(key)")
                // "In Khayt Cloud" is German too.
                if lang != "en", (lang, key) != ("de", "cloud.ask.there") { XCTAssertNotEqual(words, L10n.tr(key, language: "en"), "\(lang): \(key)") }
            }
            for key in ["waiting", "waiting_unnamed", "out_waiting"].map({ "cloud.ask." + $0 }) {
                XCTAssertNotEqual(L10n.tr(key, language: lang), key, "\(lang): \(key)")
            }
        }
    }

    func testPushAfterARefusalSendsNothing() async throws {
        try macBook()
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        let waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(waiting, 1)
        try cloud.setBase(shop(orders: 0), rev: 1)

        let (s, pushed) = try await sync().push(session(Self.otherShop), holdsAGrant: true)
        XCTAssertEqual(pushed, .refused(.wrongShop(macShop: Self.macShop, email: "s***@e***.com")))
        XCTAssertNil(s.seenRev)
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod != "GET" }, "something was sent to the other shop")
        XCTAssertTrue(cloud.chain.isEmpty)
        let still = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(still, 1, "the edit stays pending for the Mac")
    }

    /// The Mac signed this phone out with a change waiting and its book names
    /// no cloud shop. Signing in to a cloud shop next folded that change in and
    /// sent it there (#3547). It is asked about first; the same shop is not.
    func testAMacsWaitingChangesAreNotFoldedIntoACloudShop() async throws {
        try macBook(shopId: nil, email: nil)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        try cloud.setBase(shop(orders: 4), rev: 3)
        let before = onDisk()
        var held = sync()
        held.editsAreAMacs = true
        let (s, pushed) = try await held.push(session(Self.otherShop), holdsAGrant: true)
        XCTAssertEqual(pushed, .refused(.wrongShop(macShop: "", email: nil)))
        XCTAssertNil(s.seenRev)
        XCTAssertEqual(onDisk(), before, "nothing folded, nothing deleted")
        XCTAssertTrue(cloud.chain.isEmpty, "nothing sent")
        XCTAssertEqual(KhaytAPIClient.refusalText(.wrongShop(macShop: "", email: nil)), L10n.tr("cloud.unsure_shop"))
    }

    func testOnlyAnIdBothBooksCarrySaysTheSameShop() {
        func store(_ s: [String: JSONValue]) -> [String: JSONValue] { ["settings": .object(s)] }
        let a = store(["bookId": .string("A")])
        XCTAssertTrue(CloudSync.isSameShop(a, a, cloudShop: "s1"))
        XCTAssertFalse(CloudSync.isSameShop(a, store(["bookId": .string("B")]), cloudShop: "s1"))
        XCTAssertFalse(CloudSync.isSameShop(a, store([:]), cloudShop: "s1"))
        XCTAssertFalse(CloudSync.isSameShop(store([:]), store([:]), cloudShop: "s1"))
        XCTAssertTrue(CloudSync.isSameShop(store(["cloud": .object(["shopId": .string("s1")])]), store([:]), cloudShop: "s1"))
    }

    // MARK: An empty copy

    func testAnEmptyPullOverABookIsRefusedEvenFromTheSameShop() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 0, shopId: Self.macShop), rev: 1)
        let before = onDisk()
        let (s, pulled) = try await sync().pull(session(Self.macShop))
        XCTAssertEqual(pulled, .refused(.emptyShop))
        XCTAssertNil(s.seenRev)
        XCTAssertEqual(onDisk(), before)
    }

    func testAnEmptyPullOverABookLinkedToNoShopIsRefused() async throws {
        try macBook(shopId: nil, email: nil)
        try cloud.setBase(shop(orders: 0), rev: 1)
        let before = onDisk()
        let (_, pulled) = try await sync().pull(session(Self.otherShop))
        XCTAssertEqual(pulled, .refused(.emptyShop))
        XCTAssertEqual(onDisk(), before)
    }

    /// A new shop is not empty of everything: a default expense category,
    /// settings. It is still empty of orders, customers, spools and machines.
    func testACopyHoldingOnlyADefaultRecordIsStillEmpty() async throws {
        try macBook()
        var fresh = shop(orders: 0)
        fresh["expenseCategories"] = .array([.object(["id": .string("cat-1"), "name": .string("Filament")])])
        fresh["machines"] = .array([])
        XCTAssertGreaterThan(CompanionAPIRecordCount.of(fresh), 0)
        XCTAssertEqual(CompanionAPIRecordCount.core(fresh), 0)
        try cloud.setBase(fresh, rev: 1)
        let before = onDisk()
        let (s, pulled) = try await sync().pull(session(Self.macShop))
        XCTAssertEqual(pulled, .refused(.emptyShop))
        XCTAssertNil(s.seenRev)
        XCTAssertEqual(onDisk(), before)
    }

    func testABookWithOnlyADefaultRecordTakesAnEmptyPull() async throws {
        var held = shop(orders: 0)
        held["expenseCategories"] = .array([.object(["id": .string("cat-1"), "name": .string("Filament")])])
        try book.replace(with: held, scope: nil)
        try cloud.setBase(shop(orders: 0), rev: 1)
        let (s, pulled) = try await sync().pull(session(Self.otherShop))
        guard case .whole = pulled else { return XCTFail("\(pulled)") }
        XCTAssertEqual(s.seenRev, 1)
    }

    func testAnEmptyPullOntoNoBookIsAdopted() async throws {
        XCTAssertFalse(book.exists)
        try cloud.setBase(shop(orders: 0), rev: 1)
        let (s, pulled) = try await sync().pull(session(Self.otherShop))
        XCTAssertEqual(pulled, .whole(records: 0))
        XCTAssertEqual(s.seenRev, 1)
        XCTAssertTrue(book.exists)
    }

    func testAnEmptyPullOntoAnEmptyBookIsAdopted() async throws {
        try book.replace(with: shop(orders: 0), scope: nil)
        try cloud.setBase(shop(orders: 0), rev: 1)
        let (s, pulled) = try await sync().pull(session(Self.otherShop))
        XCTAssertEqual(pulled, .whole(records: 0))
        XCTAssertEqual(s.seenRev, 1)
    }

    // MARK: "Use this shop instead"

    func testTheOverrideAdoptsOnceAndIsSpent() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 2), rev: 6)
        var chosen = session(Self.otherShop)
        chosen.adoptOtherShop = true
        // #2933 D3: the book is another shop's now — said as a switch, and
        // nothing the old shop did not keep is reported against this one.
        var switched = 0, reported = 0
        var adopting = sync()
        adopting.switchedShop = { switched += 1 }
        adopting.notKept = { reported += $0.count }
        let (s, pulled) = try await adopting.pull(chosen)
        guard case .whole = pulled else { return XCTFail("the override was ignored: \(pulled)") }
        XCTAssertFalse(s.adoptOtherShop, "the override outlived its pull")
        XCTAssertEqual(switched, 1)
        XCTAssertEqual(reported, 0)

        // The same choice is not there for the next sign-in's first pull.
        try macBook()
        var again = s
        again.seenRev = nil
        let (_, second) = try await sync().pull(again)
        guard case .refused(.wrongShop) = second else { return XCTFail("\(second)") }
    }

    func testTheOverrideIsPersistedUntilThePull() {
        let defaults = UserDefaults(suiteName: "shop-guard-session-\(UUID().uuidString)")!
        var s = session(Self.otherShop)
        s.adoptOtherShop = true
        // `save` puts the token and key in the Keychain; keep what is there.
        let held = CloudSession.load()
        defer { CloudSession.forget(); held?.save() }
        s.save(defaults: defaults)
        XCTAssertEqual(CloudSession.load(defaults: defaults)?.adoptOtherShop, true)
        s.adoptOtherShop = false
        s.save(defaults: defaults)
        XCTAssertEqual(CloudSession.load(defaults: defaults)?.adoptOtherShop, false)
    }

    /// Offered only with no Mac paired; a paired phone signs in with the
    /// Mac's account or unpairs.
    func testTheOverrideIsOnlyForAPhoneWithNoMac() {
        let defaults = UserDefaults.standard
        let keys = ["khayt.host", "khayt.port", "khayt.paired", "khayt.sampleShop"]
        let saved = keys.map { defaults.object(forKey: $0) }
        let held = CloudSession.load()
        defer {
            for (key, value) in zip(keys, saved) {
                if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
            }
            CloudSession.forget()
            held?.save()
        }
        session(Self.otherShop).save()

        let paired = ConnectionSettings()
        let pin = paired.pin, wasPaired = paired.isPaired
        defer { paired.pin = pin; paired.isPaired = wasPaired }
        paired.host = "192.168.1.20"; paired.port = 3219; paired.pin = "12345678"; paired.isPaired = true
        let withMac = KhaytAPIClient(settings: paired, withBook: false)
        XCTAssertTrue(paired.isConfigured)
        XCTAssertFalse(withMac.mayAdoptOtherShop)
        XCTAssertFalse(withMac.useThisCloudShop())
        XCTAssertEqual(withMac.cloud?.adoptOtherShop, false)
        XCTAssertEqual(CloudSession.load()?.adoptOtherShop, false)

        // The Mac signed it out: its address stays, and is no pairing (#3547 F1).
        let alone = ConnectionSettings()
        alone.host = "192.168.1.20"; alone.pin = ""; alone.isPaired = false
        let noMac = KhaytAPIClient(settings: alone, withBook: false)
        XCTAssertTrue(alone.isConfigured)
        XCTAssertTrue(noMac.mayAdoptOtherShop)
        XCTAssertTrue(noMac.useThisCloudShop())
        XCTAssertEqual(noMac.cloud?.adoptOtherShop, true)
        XCTAssertEqual(CloudSession.load()?.adoptOtherShop, true, "kept until the next pull")
    }

    // MARK: The sign-in check

    func testSignInSeesTheBooksShop() throws {
        try macBook()
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        XCTAssertEqual(api.signedInToAnotherShop(session(Self.otherShop)),
                       .wrongShop(macShop: Self.macShop, email: "s***@e***.com"))
        XCTAssertNil(api.signedInToAnotherShop(session(Self.macShop)))
    }

    // MARK: Words

    func testTheEmailIsOnlyAHint() {
        XCTAssertEqual(CloudSync.maskedEmail("someone@example.com"), "s***@e***.com")
        XCTAssertEqual(CloudSync.maskedEmail("a.b@mail.example.co.uk"), "a***@m***.uk")
        XCTAssertEqual(CloudSync.maskedEmail("  x@y.io "), "x***@y***.io")
        XCTAssertNil(CloudSync.maskedEmail(nil))
        XCTAssertNil(CloudSync.maskedEmail(""))
        XCTAssertNil(CloudSync.maskedEmail("__KHAYT_MASKED__"))
        XCTAssertNil(CloudSync.maskedEmail("not-an-address"))
        XCTAssertNil(CloudSync.maskedEmail("x@localhost"))
        XCTAssertNil(CloudSync.maskedEmail("@gmail.com"))
    }

    func testAMaskedOrAbsentEmailNamesNoAccount() {
        let masked = shop(orders: 1, shopId: Self.macShop, email: "__KHAYT_MASKED__")
        XCTAssertEqual(CloudSync.shopRefusal(book: masked, cloudShop: Self.otherShop),
                       .wrongShop(macShop: Self.macShop, email: nil))
        let absent = shop(orders: 1, shopId: Self.macShop)
        XCTAssertEqual(CloudSync.shopRefusal(book: absent, cloudShop: Self.otherShop),
                       .wrongShop(macShop: Self.macShop, email: nil))
        XCTAssertNil(CloudSync.shopRefusal(book: absent, cloudShop: Self.macShop))
        XCTAssertNil(CloudSync.shopRefusal(book: shop(orders: 1), cloudShop: Self.otherShop))
    }

    func testARefusalIsSaidWithTheAccountWhenThereIsOne() {
        let named = KhaytAPIClient.refusalText(.wrongShop(macShop: Self.macShop, email: "s***@e***.com"))
        XCTAssertEqual(named, L10n.format("cloud.wrong_shop.as", "s***@e***.com"))
        XCTAssertTrue(named.contains("s***@e***.com"))
        XCTAssertFalse(named.contains(Self.macShop), "the shop id is not for the screen")
        XCTAssertEqual(KhaytAPIClient.refusalText(.wrongShop(macShop: Self.macShop, email: nil)),
                       L10n.tr("cloud.wrong_shop"))
        XCTAssertEqual(KhaytAPIClient.refusalText(.emptyShop), L10n.tr("cloud.empty_shop"))
        for key in ["cloud.wrong_shop.as", "cloud.wrong_shop", "cloud.empty_shop"] {
            XCTAssertNotEqual(L10n.tr(key), key, "\(key) is missing")
        }
    }

    // MARK: Diagnostics

    func testARefusalIsRecordedAndIsNotASource() async throws {
        try macBook()
        try cloud.setBase(shop(orders: 0), rev: 1)
        let at = Date(timeIntervalSince1970: 1_793_000_000)
        _ = try await sync().pull(session(Self.otherShop), now: at)
        var r = SyncDiagnostics.recorded()
        XCTAssertEqual(r.refused, .wrongShop)
        XCTAssertEqual(r.refusedAt, at)
        XCTAssertEqual(r.refusedShopTail, "1ec56f", "the cloud shop's last 6, never the id")
        XCTAssertNil(r.sources[.cloudWhole], "nothing was adopted")
        XCTAssertNil(r.last)

        try macBook(shopId: nil, email: nil)
        _ = try await sync().pull(session(Self.macShop), now: at.addingTimeInterval(60))
        r = SyncDiagnostics.recorded()
        XCTAssertEqual(r.refused, .empty)
        XCTAssertEqual(r.refusedAt, at.addingTimeInterval(60))
        XCTAssertEqual(r.refusedShopTail, "aa11c3")

        let line = DiagnosticsSheet.refusedValue(.wrongShop, when: "now", shopTail: "1ec56f")
        XCTAssertTrue(line.hasPrefix(L10n.tr("diag.refused.wrong_shop")), line)
        XCTAssertTrue(line.hasSuffix("…1ec56f"), line)

        SyncDiagnostics.forget()
        XCTAssertNil(SyncDiagnostics.recorded().refused, "unpair forgets it")
    }
}

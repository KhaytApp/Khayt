import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The sync audit at main 4f63ba4 (Dev Hub, Dec 6): data-loss holes in the
/// phone's sync, each pinned by the exact scenario it was found with.
@MainActor
final class SyncAuditTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?, String, Bool, String)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "audit-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        CompanionBook.editsRefused = nil
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey,
                    KhaytAPIClient.otherShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole, s.macIdentityKey,
             s.pullBeforeSend, s.bookMacIdentity) = saved
        }
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey,
                    KhaytAPIClient.otherShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = settings ?? ConnectionSettings()
        if settings == nil {
            settings = s
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole, s.macIdentityKey,
                     s.pullBeforeSend, s.bookMacIdentity)
        }
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil; s.pullBeforeSend = false
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private static func job(_ notes: String, paid: Double, rev: Double, updatedAt: String) -> JSONValue {
        .object(["id": .string("J-1"), "project": .string("Bracket"), "price": .number(500), "paidAmount": .number(paid),
                 "notes": .string(notes), "rev": .number(rev), "updatedAt": .string(updatedAt)])
    }

    private func shop(_ job: JSONValue, bookId: String = "book-A") -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR"), "bookId": .string(bookId)]), "printLog": .array([job])]
    }

    private func macHolds(_ store: [String: JSONValue]) throws {
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(AuditPull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func local() throws -> [String: JSONValue]? { ImportHold.row(try book.read(), "printLog/J-1") }

    // MARK: - P1a: an equal-rev tie never strands an edit or beats Mac money

    /// The Mac takes a payment on J-1 (rev 4 → 5); the phone edits it off-LAN
    /// (4 → 5, a later updatedAt); then a pull. The phone's edit stays
    /// PENDING, bumped above the Mac's rev, its note still at 4; sent, the Mac
    /// refuses it stale and the phone takes the payment and names the loss.
    func testAnEqualRevTieKeepsThePhonesEditPendingFromItsOwnBase() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("phone note") }
        let mine = try XCTUnwrap(try local())
        XCTAssertEqual(mine["rev"], .number(5), "the phone's edit is rev 5 too")
        try macHolds(shop(Self.job("", paid: 200, rev: 5, updatedAt: "2026-12-01T09:00:00.000Z")))
        let api = client()
        _ = try await api.pullBook(into: book)
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "not stranded: still pending")
        guard case .number(let rev)? = try local()?["rev"] else { return XCTFail("rev") }
        XCTAssertGreaterThan(rev, 5, "bumped above the Mac's rev, so changesToSend sees it")
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 4, "noted from the rev it was made from, never the Mac's 5")
        // Sent: refused stale (baseRev 4 < 5), the Mac's copy taken, the loss said.
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":4,"rev":5}]}"#)]
        do { _ = try await api.sendPendingChanges() } catch {}
        XCTAssertTrue(StaleMac.posted.first?.contains("\"baseRev\":4") ?? false, "sent with its own base")
        XCTAssertEqual(try local()?["paidAmount"], .number(200), "the Mac's payment is on the phone")
        XCTAssertEqual(api.notKeptNames, ["Bracket"], "the lost edit is named")
    }

    /// A SECOND edit after that pull is still noted at the original base, so
    /// it can never pass the Mac's stale check and replace the payment.
    func testASecondEditAfterTheTieStillCarriesTheOriginalBase() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("phone note") }
        try macHolds(shop(Self.job("", paid: 200, rev: 5, updatedAt: "2026-12-01T09:00:00.000Z")))
        let api = client()
        _ = try await api.pullBook(into: book)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("second edit") }
        let pending = try await XCTUnwrapAsync(await api.reader?.pendingSnapshot())
        XCTAssertEqual(pending.baseRevs["printLog/J-1"], 4)
    }

    /// The same incoming copy as the phone's (a resend after a lost reply) is
    /// no conflict: nothing is bumped, nothing is pending.
    func testTheSameCopyIsNoConflict() {
        let row = Self.job("same", paid: 0, rev: 5, updatedAt: "2026-12-01T10:00:00.000Z")
        let store: [String: JSONValue] = ["printLog": .array([row])]
        XCTAssertEqual(BookReader.keepConflicts(store, upstream: store, local: store, edited: ["printLog/J-1"]), store)
    }

    // MARK: - P1b: one shop's edits never go to another

    /// Paired with ANOTHER shop's Mac while this phone holds the last shop's
    /// unsent edit: the pull folds nothing, the edit is not sent, and it is said.
    func testAnotherShopsMacGetsNothingOfThisShopsEdits() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        try macHolds(shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"), bookId: "book-B"))
        let api = client()
        do { _ = try await api.pullBook(into: book); XCTFail("refused") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.other_shop_edits"))
        }
        XCTAssertTrue(api.otherShopEdits)
        XCTAssertFalse(api.otherShopMayConfirm, "the books' ids differ: no \"same shop\" to offer")
        XCTAssertEqual(try local()?["notes"], .string("shop A's edit"), "nothing folded")
        do { _ = try await api.sendPendingChanges(); XCTFail("never sent to shop B") } catch {}
        XCTAssertTrue(StaleMac.posted.isEmpty, "nothing sent")
        // Relaunched: still blocked.
        XCTAssertTrue(client().otherShopEdits)
    }

    /// Most books have no bookId: the Mac the book came from decides. Paired
    /// with another Mac while an edit waits: nothing folded, nothing sent
    /// (review of #3076, item 2).
    func testAnotherMacWithNoBookIdGetsNothingEither() async throws {
        var noId = shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z"))
        noId["settings"] = .object(["currency": .string("SAR")])
        try book.replace(with: noId, scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        var theirs = shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"))
        theirs["settings"] = .object(["currency": .string("SAR")])
        try macHolds(theirs)
        let api = client()
        settings?.bookMacIdentity = "mac-A"
        settings?.macIdentityKey = "mac-B"
        do { _ = try await api.pullBook(into: book); XCTFail("refused") } catch {}
        XCTAssertTrue(api.otherShopEdits)
        XCTAssertTrue(api.otherShopMayConfirm, "can't tell: the owner may say it is the same shop")
        XCTAssertEqual(try local()?["notes"], .string("shop A's edit"))
        do { _ = try await api.sendPendingChanges(); XCTFail("blocked") } catch {}
        XCTAssertTrue(StaleMac.posted.isEmpty)
        // The owner says it is the same shop (a re-keyed Mac): the next pull
        // folds, and the edit goes.
        api.confirmSameShop()
        XCTAssertFalse(api.otherShopEdits)
        _ = try await api.pullBook(into: book)
        // Folded as for any pull of this shop: the Mac's copy is newer (rev 9),
        // so it stands, and the edit it replaced is said by name, not silent.
        XCTAssertEqual(try local()?["notes"], .string("B's own"))
        XCTAssertNotNil(api.notKeptOnMac, "the replaced edit is said")
        XCTAssertFalse(api.otherShopEdits)
    }

    /// Signed out by its Mac with a change waiting, then paired with ANOTHER
    /// shop's Mac (#3547): nothing is sent there and nothing is deleted until
    /// the person says remove it. Then the new shop's book takes the place.
    func testTheLastShopsChangesGoOnlyWhenThePersonRemovesThem() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        try macHolds(shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"), bookId: "book-B"))
        let api = client()
        settings?.bookMacIdentity = "mac-A"
        settings?.macIdentityKey = "mac-B"
        settings?.pullBeforeSend = true
        do { _ = try await api.pullBook(into: book); XCTFail("refused") } catch {}
        let left = await LeftShop.count(api, signedOut: false)
        XCTAssertEqual(left.unsent, 1, "counted for the question")
        XCTAssertEqual(try local()?["notes"], .string("shop A's edit"), "nothing deleted by pairing")
        XCTAssertTrue(StaleMac.posted.isEmpty)

        _ = try await api.pullBook(into: book, replacingLastShop: true)
        XCTAssertEqual(try local()?["notes"], .string("B's own"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: book.url.appendingPathExtension("prev").path),
                       "shop A's book stayed as the rollback copy (#3547 F5)")
        XCTAssertFalse(api.otherShopEdits)
        XCTAssertTrue(book.waitingEdits().rows.isEmpty)
        _ = try await api.sendPendingChanges()
        XCTAssertTrue(StaleMac.posted.isEmpty, "shop A's edit never reached shop B")
    }

    /// The app closed between the new shop's book landing and the clean-up:
    /// the next launch finishes it (#3547 F5, second review).
    func testAClosedAppFinishesRemovingTheLastShopAtLaunch() async throws {
        defer { KhaytAPIClient.closesAfterReplacingForTesting = false }
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        try macHolds(shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"), bookId: "book-B"))
        let api = client()
        let prev = book.url.appendingPathExtension("prev").path
        KhaytAPIClient.closesAfterReplacingForTesting = true
        do { _ = try await api.pullBook(into: book, replacingLastShop: true); XCTFail("closed") } catch {}
        XCTAssertTrue(FileManager.default.fileExists(atPath: prev), "the case this test is about")
        _ = client()
        XCTAssertFalse(FileManager.default.fileExists(atPath: prev), "shop A's book stayed")
        XCTAssertEqual(try local()?["notes"], .string("B's own"))
        XCTAssertNil(book.replacedButNotCleaned(), "still owed")
    }

    /// Closed before the new book landed: the last shop and its waiting change stay.
    func testALaunchNeverClearsABookThatWasNotReplaced() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(BookEdit(.customerNote, "J-1"), collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        try book.noteReplacing(with: shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"), bookId: "book-B"))
        let api = client()
        XCTAssertEqual(try local()?["notes"], .string("shop A's edit"))
        // A person's edit, as `.test` is not: only those are listed.
        XCTAssertEqual(book.waitingEdits().rows.count, 1, "the change no longer waits")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1)
    }

    /// The pairing step names the button it shows; the app's own says Sign out.
    func testTheCopyFailureNamesTheButtonOnThatStep() {
        for language in AppLanguage.allCases where language != .system {
            L10n.setLanguage(language)
            let left = LeftShop(name: "Ward 3D", unsent: 2, signedOutByMac: false)
            XCTAssertTrue(left.copyFailure(L10n.tr("sync.other_shop_edits")).contains(left.remove), "\(language)")
            XCTAssertEqual(left.copyFailure("No answer"), "No answer")
        }
        L10n.setLanguage(.system)
    }

    /// A PIN pairing (no Mac identity) just made, no bookIds: can't tell, so
    /// it blocks and asks, never folds (re-check of #3076, item 1).
    func testAPinPairingThatCannotTellBlocksAndAsks() async throws {
        var noId = shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z"))
        noId["settings"] = .object(["currency": .string("SAR")])
        try book.replace(with: noId, scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        try macHolds(noId)
        let api = client()
        settings?.macIdentityKey = ""
        settings?.bookMacIdentity = ""
        settings?.pullBeforeSend = true
        do { _ = try await api.pullBook(into: book); XCTFail("can't tell: refused") } catch {}
        XCTAssertTrue(api.otherShopEdits)
        XCTAssertTrue(api.otherShopMayConfirm)
        // Not just paired (an install from before this): still its own Mac.
        api.otherShopEdits = false
        settings?.pullBeforeSend = false
        _ = try await api.pullBook(into: book)
        XCTAssertFalse(api.otherShopEdits)
    }

    /// Khayt Cloud's shop id, when both books have it, decides with no question.
    func testTheCloudShopIdDecides() {
        func store(_ cloud: String) -> [String: JSONValue] {
            ["settings": .object(["cloud": .object(["shopId": .string(cloud)])])]
        }
        XCTAssertEqual(KhaytAPIClient.shopMatch(local: store("s1"), upstream: store("s1"), origin: "a", now: "b", justPaired: true), .same)
        XCTAssertEqual(KhaytAPIClient.shopMatch(local: store("s1"), upstream: store("s2"), origin: "a", now: "a", justPaired: false), .different)
        XCTAssertEqual(KhaytAPIClient.shopMatch(local: [:], upstream: [:], origin: "a", now: "b", justPaired: false), .unknown)
        XCTAssertEqual(KhaytAPIClient.shopMatch(local: [:], upstream: [:], origin: "a", now: "a", justPaired: true), .same)
    }

    /// The "Same shop?" dialog says both shops, the Mac and the counts.
    func testTheSameShopQuestionSaysWhatItIsAbout() {
        let m = OtherShopStrip.message(phoneShop: "Ward Workshop", mac: "Studio Mac", macShop: "Ward Workshop", unsent: 4, held: 1)
        XCTAssertTrue(m.contains(L10n.format("sameshop.message", "Ward Workshop", "Studio Mac", "Ward Workshop")))
        XCTAssertTrue(m.contains(L10n.format("sameshop.counts", 3, 1)))
        XCTAssertTrue(m.contains(L10n.tr("sameshop.other")))
    }

    /// The exact sequence of review item 1: refused once, then a settings
    /// refresh must not take the new Mac's settings whole (that would make the
    /// next pull look like the same shop). The next pull is still refused and
    /// nothing is sent.
    func testTheGuardDoesNotUndoItselfThroughSettings() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("shop A's edit") }
        try macHolds(shop(Self.job("B's own", paid: 0, rev: 9, updatedAt: "2026-12-02T10:00:00.000Z"), bookId: "book-B"))
        StaleMac.settingsBody = #"{"settings":{"currency":"SAR","bookId":"book-A"},"servedAt":"2026-12-06T10:00:00.000Z"}"#
        let api = client()
        do { _ = try await api.pullBook(into: book) } catch {}
        XCTAssertTrue(api.otherShopEdits)
        let before = try book.read()["settings"]
        let took = await api.refreshMacSettings(into: book)
        XCTAssertFalse(took, "no settings adopted while blocked")
        XCTAssertEqual(try book.read()["settings"], before)
        do { _ = try await api.pullBook(into: book); XCTFail("still refused") } catch {}
        do { _ = try await api.sendPendingChanges() } catch {}
        XCTAssertTrue(StaleMac.posted.isEmpty, "shop A's edit never reached shop B")
        XCTAssertEqual(try local()?["notes"], .string("shop A's edit"))
    }

    /// A floor phone cannot pull: blocked at a different Mac, and SAID.
    func testAFloorPhoneBlockedAtAnotherMacIsTold() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        let api = client()
        settings?.pairedByCode = true
        settings?.deviceRole = "operator"
        settings?.pullBeforeSend = true
        settings?.bookMacIdentity = "mac-A"
        settings?.macIdentityKey = "mac-B"
        do { _ = try await api.sendPendingChanges(); XCTFail("said") } catch {}
        XCTAssertTrue(api.otherShopEdits)
        XCTAssertTrue(StaleMac.posted.isEmpty)
        // Paired again with the ORIGINAL Mac: the block lifts and the edit goes
        // (re-check of #3076, item 3).
        settings?.macIdentityKey = "mac-A"
        _ = try? await api.sendPendingChanges()
        XCTAssertFalse(api.otherShopEdits)
        XCTAssertEqual(StaleMac.posted.count, 1)
    }

    /// A phone demoted after editing still counts its edits (review item 3).
    func testADemotedPhoneStillCountsItsEdits() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        let api = client()
        settings?.pairedByCode = true
        settings?.deviceRole = "viewer"
        let n = await api.unsentBeforeSignOut()
        XCTAssertEqual(n, 1)
    }

    /// Held edits are never offered to another shop's Mac (review item 4).
    func testHeldEditsAreNotOfferedToAnotherShopsMac() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try ImportHold.write([ImportHold.Request(requestId: "r1", body: .object(["digests": .object(["printLog:J-1": .string("x")])]),
                                                 macIdentityKey: "mac-A", sentAt: Date(), accepted: true,
                                                 decision: nil, clearedHere: false)], to: book)
        let api = client()
        settings?.macIdentityKey = "mac-B"
        api.otherShopEdits = true
        await api.sendHeldToThisMac()
        XCTAssertEqual(try ImportHold.read(book).first?.macIdentityKey, "mac-A", "not handed to mac-B")
    }

    /// Just paired: nothing is sent before a pull from that Mac has shown
    /// whose book it keeps.
    func testNothingIsSentToAMacJustPairedBeforeAPull() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        let api = client()
        settings?.pullBeforeSend = true
        settings?.macIdentityKey = "mac-B"
        settings?.bookMacIdentity = "mac-A"
        _ = try await api.sendPendingChanges()
        XCTAssertTrue(StaleMac.posted.isEmpty)
        // The same Mac the book came from (a floor phone cannot pull): allowed.
        settings?.bookMacIdentity = "mac-B"
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 1)
    }

    /// The sample shop never opens over undelivered edits.
    func testTheSampleShopNeverOpensOverUnsentEdits() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        let api = client()
        do { try await api.openSampleShopIfNothingUnsent(); XCTFail("refused") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.count("pair.sample.unsent", 1))
        }
        XCTAssertEqual(try local()?["notes"], .string("edit"), "the edit is still here")
        XCTAssertFalse(settings?.isSampleShop ?? true)
    }

    // MARK: - P2-3: the base-rev notes fail closed

    /// Notes that are there but unreadable are not "nothing noted": read as
    /// empty, an edit's base would be the baseline's newer rev and a stale
    /// edit would pass the Mac's check. Nothing is sent or folded instead.
    /// A corrupt notes file (Dev Hub review of #3089, 1) is not a silent
    /// strand, and loses nothing: it is moved aside, every pending edit is
    /// handed to the owner (import once) — held, never sent as fresh — the
    /// shop is told, and sync goes on.
    func testACorruptNotesFileHandsEveryEditToTheOwner() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        try Data("not json".utf8).write(to: book.baseRevsURL)
        XCTAssertEqual(book.baseRevsState, .corrupt)
        XCTAssertThrowsError(try book.baseRevs(), "fails closed until healed")
        let api = client()
        await api.refreshPendingCount()
        let held = try ImportHold.read(book)
        XCTAssertEqual(ImportHold.heldKeys(held), ["printLog/J-1"], "handed to the owner")
        XCTAssertEqual(api.pendingCount, 0, "nothing left to send as fresh")
        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 4, "its base: the last copy seen")
        XCTAssertEqual(api.syncNotesRecovered, 1)
        XCTAssertEqual(api.syncNotesRecoveredLine, L10n.format("sync.notes_recovered", 1), "the shop is told")
        let aside = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasPrefix("book-base-revs.unreadable-") }
        XCTAssertEqual(aside.count, 1, "the bad file kept aside")
        // A pull does not fold over it: the edit stays as this phone has it.
        try macHolds(shop(Self.job("", paid: 200, rev: 5, updatedAt: "2026-12-01T11:00:00.000Z")))
        _ = try? await api.pullBook(into: book)
        XCTAssertEqual(try local()?["notes"], .string("edit"), "nothing lost")
        XCTAssertFalse(StaleMac.posted.contains { $0.contains("\"deltas\"") && !$0.contains("requestId") },
                       "never sent as an ordinary edit")
        // A second look finds it healed: nothing handed over twice.
        await api.refreshPendingCount()
        XCTAssertEqual(ImportHold.heldKeys(try ImportHold.read(book)).count, 1)
        api.dismissSyncNotesRecovered()
        XCTAssertNil(api.syncNotesRecoveredLine)
    }

    // MARK: - P2-4: a pull killed between the baseline and the book

    /// A kill after the new baseline but before the book: the previous
    /// baseline and notes come back at the next sync (review of #3089, 2).
    func testAKilledPullPutsTheBaselineBack() throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.writeBaseRevs(["printLog/J-1": 4])
        let local = try book.read(), oldBaseline = try XCTUnwrap(book.baseline())
        let upstream = shop(Self.job("", paid: 200, rev: 5, updatedAt: "2026-12-01T11:00:00.000Z"))
        // Armed, then killed before the swap: simulated by arming with a book
        // the swap never writes.
        XCTAssertFalse(try book.swapWithBaseline(from: ["other": .null], to: upstream, baseline: upstream, notes: [:]))
        XCTAssertEqual(book.baseline(), oldBaseline, "a swap that did not land puts it back")
        try simulateKill(armedFor: upstream, baseline: upstream)
        XCTAssertTrue(try book.settleInterruptedSwap(), "settled at the next sync")
        XCTAssertEqual(book.baseline(), oldBaseline)
        XCTAssertEqual(try book.baseRevs(), ["printLog/J-1": 4])
        XCTAssertEqual(try book.read(), local)
        XCTAssertFalse(FileManager.default.fileExists(atPath: book.adoptMarkerURL.path))
    }

    /// A kill after the book landed, before the marker went: kept as it is.
    func testAKillAfterTheSwapKeepsTheNewBaseline() throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        let upstream = shop(Self.job("", paid: 200, rev: 5, updatedAt: "2026-12-01T11:00:00.000Z"))
        try simulateKill(armedFor: upstream, baseline: upstream)
        XCTAssertTrue(try book.swap(from: try book.read(), to: upstream))
        XCTAssertFalse(try book.settleInterruptedSwap())
        XCTAssertEqual(book.baseline(), upstream)
        XCTAssertFalse(FileManager.default.fileExists(atPath: book.adoptMarkerURL.path))
    }

    /// The marker a kill would leave: the previous files kept, the expected
    /// book's hash, then the new notes and baseline written — and no swap.
    private func simulateKill(armedFor merged: [String: JSONValue], baseline next: [String: JSONValue]) throws {
        let m = book.adoptMarkerURL
        try FileManager.default.createDirectory(at: m, withIntermediateDirectories: true)
        try Data(contentsOf: book.baselineURL).write(to: m.appending(path: "baseline.prev"))
        if FileManager.default.fileExists(atPath: book.baseRevsURL.path) {
            try Data(contentsOf: book.baseRevsURL).write(to: m.appending(path: "revs.prev"))
        }
        try Data(try CompanionBook.digest(merged).utf8).write(to: m.appending(path: "expected.sha256"))
        try book.writeBaseRevs([:])
        try book.replaceBaseline(with: next)
    }

    // MARK: - P2-1: a 2xx that is not the Mac's acknowledgement delivers nothing

    func testAnUnreadable2xxMarksNothingDelivered() async throws {
        try book.replace(with: shop(Self.job("", paid: 0, rev: 4, updatedAt: "2026-12-01T10:00:00.000Z")), scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("edit") }
        StaleMac.replies = [(200, "<html>captive portal</html>")]
        let api = client()
        do { _ = try await api.sendPendingChanges(); XCTFail("not a receipt") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "still pending")
        XCTAssertFalse(KhaytAPIClient.isDeltaAck(Data("{}".utf8)))
        XCTAssertTrue(KhaytAPIClient.isDeltaAck(Data(#"{"applied":0,"skipped":0}"#.utf8)))
    }

    // MARK: - P2-2: "Use this shop instead" counts what it deletes

    func testReplacingTheCloudShopSaysWhatItDeletes() {
        XCTAssertEqual(CloudSignInSheet.adoptLabel(unsent: 3), L10n.count("cloud.adopt.delete_n", 3))
        XCTAssertEqual(CloudSignInSheet.adoptLabel(unsent: 0), L10n.tr("cloud.adopt.confirm"))
        XCTAssertTrue(CloudSignInSheet.adoptMessage(unsent: 3, held: 1).contains(L10n.count("cloud.adopt.unsent", 3)))
        XCTAssertTrue(CloudSignInSheet.adoptMessage(unsent: nil, held: 0).contains(L10n.tr("settings.unpair.unsent_unknown")))
    }
}

private struct AuditPull: Encodable {
    let whole: Bool
    let scope: BookScope.Taken
    let store: [String: JSONValue]
}

@MainActor
private func XCTUnwrapAsync<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
    try XCTUnwrap(value, file: file, line: line)
}

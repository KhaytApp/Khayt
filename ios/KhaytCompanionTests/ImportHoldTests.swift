import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Item 12, "import once" (design rev 4 §2): a manager's or operator's edits
/// the Mac refuses (403 `book:write`) are handed to the owner ONCE, and held.
///
/// Dev Hub's rule, pinned here: no held change is ever dropped or overwritten
/// on the phone until the Mac has confirmed it was cleared for that exact key,
/// across sends, pulls, app restarts and re-pairing. Only Sign out and Unpair,
/// confirmed with the held edits counted on their own line, wipe them.
@MainActor
final class ImportHoldTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?, String)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "import-hold-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        OwnerMac.reset()
        CompanionBook.editsRefused = nil
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole, s.macIdentityKey) = saved
        }
        L10n.setLanguage(.system)
        OwnerMac.reset()
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] {
            UserDefaults.standard.removeObject(forKey: key)
        }
        // Process-wide, set by a client that looked at a viewer's role: a
        // later test class must not inherit the refusal.
        CompanionBook.editsRefused = nil
        try? FileManager.default.removeItem(at: dir)
    }

    private func client(role: String = "manager", mac: String = "mac-A") -> KhaytAPIClient {
        let s = settings ?? ConnectionSettings()
        if settings == nil {
            settings = s
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole, s.macIdentityKey)
        }
        s.host = OwnerMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = role
        s.macIdentityKey = mac
        let api = KhaytAPIClient(settings: s, protocols: [OwnerMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private static func person(_ id: String, _ name: String, notes: String, rev: Double) -> JSONValue {
        .object(["id": .string(id), "name": .string(name), "notes": .string(notes), "rev": .number(rev)])
    }

    /// Sara and Omar from the Mac (rev 1), both edited on this phone.
    private func phoneWithEdits() throws {
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
            "clients": .array([Self.person("C-1", "Sara", notes: "blue", rev: 1),
                               Self.person("C-2", "Omar", notes: "blue", rev: 1)]),
        ], scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("phone") }
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
    }

    private func macHolds(_ people: [JSONValue]) throws {
        let store: [String: JSONValue] = ["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]), "clients": .array(people)]
        let taken = BookScope.take(from: store)
        OwnerMac.store = try JSONEncoder().encode(OwnerPull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func notes(_ id: String) throws -> JSONValue? { ImportHold.row(try book.read(), "clients/" + id)?["notes"] }

    /// Hand the two edits over: the Mac refuses the send, takes the request.
    private func handedOver(_ api: KhaytAPIClient) async throws -> String {
        OwnerMac.deltas = [(403, #"{"error":"forbidden","reason":"role-scope","required":"book:write"}"#)]
        _ = try await api.sendPendingChanges()
        let held = try ImportHold.read(book)
        XCTAssertEqual(held.count, 1)
        return held.first?.requestId ?? ""
    }

    // MARK: - The handoff

    func testRefusedEditsAreHandedToTheOwnerOnceAndNeverSentAgain() async throws {
        try phoneWithEdits()
        let api = client()
        let id = try await handedOver(api)
        XCTAssertEqual(OwnerMac.posts.count, 1, "one request")
        let post = try XCTUnwrap(OwnerMac.posts.first)
        XCTAssertEqual(post.idempotencyKey, id, "the request id is the Idempotency-Key")
        guard case .object(let body) = post.body, case .object(let digests)? = body["digests"],
              case .array(let deltas)? = body["deltas"], case .object(let names)? = body["names"] else {
            return XCTFail("body shape")
        }
        XCTAssertEqual(Set(digests.keys), ["clients:C-1", "clients:C-2"], "wire keys are collection:id")
        XCTAssertEqual(deltas.count, 2)
        XCTAssertEqual(names["clients:C-1"], .string("Sara"))
        XCTAssertEqual(body["requestId"], .string(id))
        XCTAssertTrue(try ImportHold.read(book).first?.accepted == true, "202: the Mac holds it")
        XCTAssertEqual(api.pendingCount, 0, "nothing waits to be SENT")
        XCTAssertEqual(api.heldForOwnerCount, 2, "both wait for the owner")
        XCTAssertNil(api.macRefused, "handed over, not refused in a loop")

        // The next send carries nothing held: the Mac's delta route is not asked again.
        let before = OwnerMac.deltaPosts
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(OwnerMac.deltaPosts, before)
        XCTAssertEqual(try notes("C-1"), .string("phone"))
    }

    /// The Mac's book changed under a held edit: the pull does not replace it.
    func testAPullNeverOverwritesAHeldEdit() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        // Newer on the Mac by every measure a fold weighs: rev and clock.
        var sara = ["id": JSONValue.string("C-1"), "name": .string("Sara"), "notes": .string("paid on the Mac"),
                    "rev": .number(9), "updatedAt": .string("2099-01-01T00:00:00.000Z")]
        sara["clientSince"] = .string("2026-01-01")
        try macHolds([.object(sara), Self.person("C-2", "Omar", notes: "blue", rev: 1)])
        _ = try await api.pullBook(into: book)
        XCTAssertEqual(try notes("C-1"), .string("phone"), "the owner has not decided: the phone's edit stays")
        XCTAssertEqual(try notes("C-2"), .string("phone"))
        XCTAssertEqual(api.heldForOwnerCount, 2)
        // And a send after that pull still carries neither.
        let before = OwnerMac.deltaPosts
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(OwnerMac.deltaPosts, before)
    }

    /// Relaunched, and paired again with the same Mac: still held, still unsent.
    func testHeldEditsSurviveARestartAndRePairing() async throws {
        try phoneWithEdits()
        _ = try await handedOver(client())
        // A new client over the same book: what a relaunch is.
        let relaunched = client()
        await relaunched.refreshHeld()
        XCTAssertEqual(relaunched.heldForOwnerCount, 2)
        // Paired again with the same Mac (a new PIN typed): the PIN change
        // clears the identity key until the Mac proves itself again.
        settings?.pin = "87654321"
        settings?.macIdentityKey = "mac-A"
        await relaunched.settleWithOwner()
        XCTAssertEqual(try ImportHold.read(book).count, 1)
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        XCTAssertEqual(relaunched.heldForAnotherMac, 0, "the same Mac")
    }

    // MARK: - The decision

    func testADecisionClearsTheNamedKeysAndIsForgottenOnlyWhenTheMacConfirms() async throws {
        try phoneWithEdits()
        let api = client()
        let id = try await handedOver(api)
        // Omar is edited AGAIN after the handover: a new edit, not the one decided.
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone again") }
        try macHolds([Self.person("C-1", "Sara", notes: "phone", rev: 2),
                      Self.person("C-2", "Omar", notes: "blue", rev: 1)])
        OwnerMac.decision = #"{"status":"decided","taken":["clients:C-1"],"declined":["clients:C-2"],"stale":[],"couldNotApply":[],"decidedAt":"2026-12-05T12:00:00.000Z"}"#
        OwnerMac.deleteStatus = 500
        await api.settleWithOwner()
        XCTAssertEqual(try notes("C-1"), .string("phone"), "taken: the Mac's copy, which is the phone's edit")
        XCTAssertEqual(try notes("C-2"), .string("phone again"), "edited again since: the new edit stays")
        var held = try ImportHold.read(book)
        XCTAssertEqual(held.count, 1, "the Mac has not confirmed: the stub stays")
        XCTAssertEqual(held.first?.clearedHere, true)
        XCTAssertEqual(OwnerMac.deletes, [id])
        XCTAssertEqual(api.heldForOwnerCount, 0)
        XCTAssertEqual(api.ownerDecided, L10n.format("import.decided.some", 1, 1, "Omar"))

        OwnerMac.deleteStatus = 204
        await api.settleWithOwner()
        held = try ImportHold.read(book)
        XCTAssertTrue(held.isEmpty, "confirmed: forgotten")
        XCTAssertFalse(FileManager.default.fileExists(atPath: ImportHold.url(book).path))
    }

    /// Release review Dec 7, 3b: signed in to Khayt Cloud too, the decision
    /// still clears over the MAC's copy. The settle runs before any cloud
    /// round (and with none at all from `handOverToOwner` and
    /// `refreshPendingCount`), and the cloud has the owner's taken edit only
    /// after the Mac's next merge, so the baseline here is from before the
    /// owner applied it. Clearing over that showed the edit undone.
    func testADecisionClearsOverTheMacsCopyEvenWhenSignedInToTheCloud() async throws {
        try phoneWithEdits()
        let api = client()
        let id = try await handedOver(api)
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: "manager", seenRev: nil))
        defer { api.setCloudForTesting(nil) }
        // Laila came through the cloud (in the book and the baseline at rev 3);
        // the Mac has not merged it yet (#3128 review): it must not go back.
        let laila = Self.person("C-9", "Laila", notes: "from the cloud", rev: 3)
        func adding(_ store: [String: JSONValue]) -> [String: JSONValue] {
            var out = store
            if case .array(let rows)? = store["clients"] { out["clients"] = .array(rows + [laila]) }
            return out
        }
        _ = try book.swap(from: try book.read(), to: adding(try book.read()))
        try book.replaceBaseline(with: adding(try XCTUnwrap(book.baseline())))
        try macHolds([Self.person("C-1", "Sara", notes: "phone", rev: 2),
                      Self.person("C-2", "Omar", notes: "blue", rev: 1),
                      Self.person("C-9", "Laila", notes: "older", rev: 2)])
        OwnerMac.decision = #"{"status":"decided","taken":["clients:C-1"],"declined":["clients:C-2"],"stale":[],"couldNotApply":[],"decidedAt":"2026-12-05T12:00:00.000Z"}"#
        await api.settleWithOwner()
        XCTAssertEqual(try notes("C-1"), .string("phone"), "taken: shown as the Mac now has it, not undone")
        XCTAssertEqual(try notes("C-2"), .string("blue"), "declined: the Mac's copy")
        XCTAssertEqual(try notes("C-9"), .string("from the cloud"), "not decided: the cloud's newer copy stands")
        XCTAssertEqual(ImportHold.row(try XCTUnwrap(book.baseline()), "clients/C-9")?["rev"], .number(3),
                       "and the baseline keeps it, so the next edit starts from rev 3")
        XCTAssertEqual(OwnerMac.deletes, [id])
    }

    /// #3128 re-review (a): a decided key edited AGAIN on the phone keeps its
    /// baseline, so the new edit stays above it and pending, never silently
    /// lost. (d): a delete the Mac took is taken, so the row does not come
    /// back. A key the cloud has newer than the Mac keeps the cloud's.
    func testTakeMacRowsOnlyForKeysStillAsHandedOverAndTakesDeletes() throws {
        let tomb: JSONValue = .object(["collection": .string("clients"), "id": .string("C-5"), "deletedAt": .string("2026-12-05T11:00:00.000Z")])
        let baseline: [String: JSONValue] = ["settings": .object([:]),
            "clients": .array([Self.person("C-1", "Sara", notes: "blue", rev: 1),
                               Self.person("C-5", "Huda", notes: "x", rev: 1),
                               Self.person("C-7", "Nora", notes: "cloud", rev: 5)]),
            "tombstones": .array([])]
        let handed1 = Self.person("C-1", "Sara", notes: "phone", rev: 2)
        let handed7 = Self.person("C-7", "Nora", notes: "phone", rev: 4)
        var local = baseline
        local["clients"] = .array([handed1, handed7])
        local["tombstones"] = .array([tomb])
        let digests = ["clients/C-1": ImportOnce.fingerprint(try XCTUnwrap(ImportHold.row(local, "clients/C-1"))),
                       "clients/C-5": ImportHold.tombstoneDigest,
                       "clients/C-7": ImportOnce.fingerprint(try XCTUnwrap(ImportHold.row(local, "clients/C-7")))]
        // C-1 edited again since it was handed over.
        local["clients"] = .array([Self.person("C-1", "Sara", notes: "phone again", rev: 3), handed7])
        try book.replace(with: baseline, scope: nil)
        _ = try book.swap(from: try book.read(), to: local)
        try book.replaceBaseline(with: baseline)
        let mac: [String: JSONValue] = ["settings": .object([:]),
            "clients": .array([Self.person("C-1", "Sara", notes: "owner later", rev: 3),
                               Self.person("C-7", "Nora", notes: "mac", rev: 4)]),
            "tombstones": .array([tomb])]
        try client().takeMacRows(mac, keys: ["clients/C-1", "clients/C-5", "clients/C-7"], handedOver: digests, into: book)
        let after = try XCTUnwrap(book.baseline())
        XCTAssertEqual(ImportHold.row(after, "clients/C-1")?["notes"], .string("blue"), "(a) edited again: its baseline stays")
        XCTAssertNil(ImportHold.row(after, "clients/C-5"), "(d) the Mac's delete is taken")
        XCTAssertEqual(ImportHold.digest(after, "clients/C-5"), ImportHold.tombstoneDigest)
        XCTAssertEqual(ImportHold.row(after, "clients/C-7")?["notes"], .string("cloud"), "the cloud's newer copy stands")
    }

    /// couldNotApply: the owner ticked it and the Mac's own rule refused it.
    /// Cleared like the rest (design §2.4; the Mac keeps this phone's copy as
    /// a sync loss the owner has seen), and NOT sent again: the same rule
    /// would refuse it again.
    func testCouldNotApplyIsClearedAndNotSentAgain() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        try macHolds([Self.person("C-1", "Sara", notes: "blue", rev: 1),
                      Self.person("C-2", "Omar", notes: "phone", rev: 2)])
        OwnerMac.decision = #"{"status":"decided","taken":["clients:C-2"],"declined":[],"stale":[],"couldNotApply":["clients:C-1"],"decidedAt":"2026-12-05T12:00:00.000Z"}"#
        await api.settleWithOwner()
        XCTAssertEqual(try notes("C-1"), .string("blue"), "the Mac's copy")
        XCTAssertTrue(try ImportHold.read(book).isEmpty)
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0, "nothing to send again")
        XCTAssertEqual(api.ownerDecided,
                       L10n.count("import.decided.all", 1) + " " + L10n.count("import.could_not_apply", 1))
    }

    /// A role without `import:write` (403): withdrawn, pending, said.
    func testARoleWithoutTheScopeLeavesTheEditsPending() async throws {
        try phoneWithEdits()
        OwnerMac.postStatus = 403
        let api = client(role: "viewer")
        OwnerMac.deltas = [(403, #"{"reason":"role-scope","required":"book:write"}"#)]
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try ImportHold.read(book).map(\.isReleased), [true])
        XCTAssertEqual(try notes("C-1"), .string("phone"))
    }

    /// A decision naming a key the request never held is not a decision.
    func testADecisionNamingAnUnknownKeyClearsNothing() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        OwnerMac.decision = #"{"status":"decided","taken":["clients:C-1","clients:C-9"],"declined":["clients:C-2"],"stale":[],"couldNotApply":[]}"#
        await api.settleWithOwner()
        XCTAssertEqual(try ImportHold.read(book).first?.clearedHere, false)
        XCTAssertEqual(api.heldForOwnerCount, 2)
        XCTAssertTrue(OwnerMac.deletes.isEmpty)
    }

    /// The Mac lost the request (404): sent again, same id.
    func testAnUnknownRequestIsSentAgain() async throws {
        try phoneWithEdits()
        let api = client()
        let id = try await handedOver(api)
        OwnerMac.getStatus = 404
        await api.settleWithOwner()
        XCTAssertEqual(OwnerMac.posts.count, 2)
        XCTAssertEqual(OwnerMac.posts.last?.idempotencyKey, id)
        XCTAssertEqual(api.heldForOwnerCount, 2)
    }

    /// A Mac without the route: withdrawn, the edits pending as before and
    /// said, never dropped.
    func testAMacWithoutTheRouteLeavesTheEditsPending() async throws {
        try phoneWithEdits()
        OwnerMac.postStatus = 404
        let api = client()
        OwnerMac.deltas = [(403, #"{"reason":"role-scope","required":"book:write"}"#)]
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try ImportHold.read(book).map(\.isReleased), [true], "released, kept so no pull folds over it")
        XCTAssertEqual(api.pendingCount, 2)
        XCTAssertEqual(api.heldForOwnerCount, 0)
        XCTAssertEqual(api.macRefused, L10n.tr("role.needs_owner_phone"))
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        // A newer Mac copy pulled meanwhile does not replace the released edit.
        var sara = ["id": JSONValue.string("C-1"), "name": .string("Sara"), "notes": .string("paid on the Mac"),
                    "rev": .number(9), "updatedAt": .string("2099-01-01T00:00:00.000Z")]
        sara["x"] = .null
        try macHolds([.object(sara), Self.person("C-2", "Omar", notes: "blue", rev: 1)])
        _ = try await api.pullBook(into: book)
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        // And it goes with the base rev it was made from: refused stale on the Mac, never folded.
        let pending = try await XCTUnwrapAsync(await api.reader?.pendingSnapshot())
        XCTAssertEqual(pending.baseRevs["clients/C-1"], 1)
    }

    /// A held edit keeps the base rev it was made from across sends and a
    /// pull of a newer Mac copy, so if it is ever sent again the Mac's stale
    /// check still sees what it was made from (review finding 1).
    func testAHeldEditKeepsItsBaseRevAcrossSendsAndPulls() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        XCTAssertEqual(try book.baseRevs()["clients/C-1"], 1)
        _ = try await api.sendPendingChanges()
        try macHolds([Self.person("C-1", "Sara", notes: "paid on the Mac", rev: 6),
                      Self.person("C-2", "Omar", notes: "blue", rev: 1)])
        _ = try await api.pullBook(into: book)
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try book.baseRevs()["clients/C-1"], 1, "the rev it was made from, not the Mac's newer one")
        // Withdrawn later (the Mac lost the route): pending again from rev 1.
        OwnerMac.getStatus = 404
        OwnerMac.postStatus = 404
        await api.settleWithOwner()
        XCTAssertEqual(try ImportHold.read(book).map(\.isReleased), [true])
        let pending = try await XCTUnwrapAsync(await api.reader?.pendingSnapshot())
        XCTAssertEqual(pending.baseRevs["clients/C-1"], 1)
    }

    /// A decision that leaves a key out releases nothing (review finding 2).
    func testADecisionLeavingAKeyOutClearsNothing() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        OwnerMac.decision = #"{"status":"decided","taken":["clients:C-1"],"declined":[],"stale":[],"couldNotApply":[]}"#
        await api.settleWithOwner()
        XCTAssertEqual(try ImportHold.read(book).first?.clearedHere, false)
        XCTAssertEqual(api.heldForOwnerCount, 2)
        XCTAssertTrue(OwnerMac.deletes.isEmpty)
    }

    /// The Mac's identity is not known (a new PIN, not proven yet): nothing
    /// is sent or asked, so held edits never reach a Mac nobody chose
    /// (review finding 4).
    func testNothingIsSentWhileTheMacIsUnknown() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        OwnerMac.posts = []
        settings?.macIdentityKey = ""
        OwnerMac.getStatus = 404
        await api.settleWithOwner()
        XCTAssertTrue(OwnerMac.posts.isEmpty)
        XCTAssertTrue(api.heldWaitsForTheMac, "said, not frozen quietly")
        XCTAssertEqual(try ImportHold.read(book).count, 1)
    }

    /// The Mac's answers as `test/fixtures/import-request-wire.json` (#3052)
    /// gives them: a decided GET and the 410 stub both clear.
    func testTheMacsDecidedAndPrunedAnswersAreDecisions() {
        let request = ImportHold.Request(requestId: "req-1", body: .object(["digests": .object(["printLog:J1": .string("fp-1")])]),
                                         macIdentityKey: "mac-A", sentAt: Date(), accepted: true, decision: nil, clearedHere: false)
        let decided = try? JSONDecoder().decode(JSONValue.self, from: Data(#"{"requestId":"req-1","status":"decided","taken":["printLog:J1"],"declined":[],"stale":[],"couldNotApply":[],"decidedAt":"2026-12-05T10:05:00.000Z","note":"Thanks"}"#.utf8))
        let pruned = try? JSONDecoder().decode(JSONValue.self, from: Data(#"{"requestId":"req-1","pruned":true,"taken":["printLog:J1"],"declined":[],"stale":[],"couldNotApply":[],"decidedAt":"2026-12-05T10:05:00.000Z"}"#.utf8))
        let waiting = try? JSONDecoder().decode(JSONValue.self, from: Data(#"{"requestId":"req-1","status":"waiting"}"#.utf8))
        XCTAssertEqual(decided.flatMap { ImportHold.decision($0, for: request) }?.taken, ["printLog/J1"])
        XCTAssertEqual(pruned.flatMap { ImportHold.decision($0, for: request) }?.taken, ["printLog/J1"])
        XCTAssertNil(waiting.flatMap { ImportHold.decision($0, for: request) })
    }

    /// Not definitive (409, 413, a 5xx): kept held, asked again (Fable review #2).
    func testANonDefinitiveAnswerKeepsTheEditsHeld() async throws {
        for status in [409, 413, 503] {
            try phoneWithEdits()
            OwnerMac.reset()
            OwnerMac.postStatus = status
            let api = client()
            OwnerMac.deltas = [(403, #"{"reason":"role-scope","required":"book:write"}"#)]
            _ = try await api.sendPendingChanges()
            let held = try ImportHold.read(book)
            XCTAssertEqual(held.count, 1, "\(status)")
            XCTAssertEqual(held.first?.isReleased, false, "\(status)")
            XCTAssertEqual(held.first?.accepted, false, "\(status)")
            XCTAssertEqual(api.heldForOwnerCount, 2, "\(status)")
            try ImportHold.write([], to: book)
        }
    }

    /// A Mac not yet proven (no identity key): nothing is handed over;
    /// the edits stay pending and the refusal is said.
    func testNoHandoffToAnUnprovenMac() async throws {
        try phoneWithEdits()
        let api = client(mac: "")
        OwnerMac.deltas = [(403, #"{"reason":"role-scope","required":"book:write"}"#)]
        // Refused as before: said, and thrown to the caller.
        do { _ = try await api.sendPendingChanges(); XCTFail("the refusal is thrown") } catch {}
        await api.refreshPendingCount()
        XCTAssertTrue(try ImportHold.read(book).isEmpty)
        XCTAssertTrue(OwnerMac.posts.isEmpty)
        XCTAssertEqual(api.pendingCount, 2)
        XCTAssertEqual(api.macRefused, L10n.tr("role.needs_owner_phone"))
    }

    // MARK: - The ways out

    /// Paired with a different Mac: held, offered, and sent only when asked.
    func testADifferentMacIsOfferedTheEditsNotSentThemUnasked() async throws {
        try phoneWithEdits()
        _ = try await handedOver(client())
        let api = client(mac: "mac-B")
        OwnerMac.posts = []
        await api.settleWithOwner()
        XCTAssertEqual(api.heldForAnotherMac, 2)
        XCTAssertTrue(OwnerMac.posts.isEmpty, "never sent to another Mac unasked")
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        await api.sendHeldToThisMac()
        XCTAssertEqual(OwnerMac.posts.count, 1)
        XCTAssertEqual(api.heldForAnotherMac, 0)
        XCTAssertEqual(try ImportHold.read(book).first?.macIdentityKey, "mac-B")
    }

    /// A floor phone keeps its book while anything is held, even with
    /// nothing pending to send.
    func testAFloorPhoneKeepsItsBookWhileEditsAreHeld() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        settings?.deviceRole = "operator"
        api.followRole()
        XCTAssertTrue(book.exists, "held edits are this person's work")
        XCTAssertEqual(try notes("C-1"), .string("phone"))
    }

    /// The Mac removed this phone (401): nothing held is touched.
    func testARemovedDeviceDropsNothing() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        OwnerMac.getStatus = 401
        await api.settleWithOwner()
        XCTAssertEqual(try ImportHold.read(book).count, 1)
        XCTAssertEqual(try notes("C-1"), .string("phone"))
    }

    /// Sign out counts the held edits, on their own line; confirmed, it wipes them.
    func testSignOutCountsHeldEditsAndWipesThemOnlyWhenConfirmed() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        // Sara edited again (the same record: one change), Lina added (a new one).
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["name"] = .string("Sara A.") }
        try book.appendRecord(.test, collection: "clients", record: ["id": .string("C-3"), "name": .string("Lina")])
        let n = await api.unsentBeforeSignOut()
        XCTAssertEqual(n, 3, "Sara, Omar (held) and Lina, each once")
        XCTAssertEqual(api.heldAtSignOut, 2)
        let message = SettingsMacPage.signOutMessage(unsent: n, held: api.heldAtSignOut)
        XCTAssertTrue(message.contains(L10n.count("settings.unpair.held", 2)))
        XCTAssertEqual(SettingsMacPage.signOutLabel(unsent: n), L10n.count("settings.unpair.delete_n", 3))
        // Nothing is wiped until the person confirms.
        XCTAssertTrue(FileManager.default.fileExists(atPath: ImportHold.url(book).path))
        book.forget()
        XCTAssertFalse(FileManager.default.fileExists(atPath: ImportHold.url(book).path), "confirmed Sign out wipes them")
    }

    /// An unreadable hold file is not "nothing held": sends and pulls fail
    /// rather than release the edits, and Sign out cannot count it.
    func testAnUnreadableHoldFileReleasesNothing() async throws {
        try phoneWithEdits()
        let api = client()
        _ = try await handedOver(api)
        try Data("not json".utf8).write(to: ImportHold.url(book))
        let before = OwnerMac.deltaPosts
        do { _ = try await api.sendPendingChanges(); XCTFail("must not send past an unreadable hold") } catch {}
        XCTAssertEqual(OwnerMac.deltaPosts, before)
        let n = await api.unsentBeforeSignOut()
        XCTAssertNil(n, "unknown, not zero")
    }

    // MARK: - Through Khayt Cloud

    /// A phone allowed to push to the cloud (the owner's role) with an edit
    /// held for the owner: the push carries nothing held (the second layer
    /// after #3035), and a newer cloud copy does not replace it.
    private func cloudPhone() throws -> (KhaytAPIClient, CloudSyncTests.FakeCloud) {
        try phoneWithEdits()
        let api = client(role: "owner")
        // C-1 handed over as the phone has it.
        let digest = try XCTUnwrap(ImportHold.digest(try book.read(), "clients/C-1"))
        try ImportHold.write([ImportHold.Request(requestId: "r1", body: .object(["digests": .object(["clients:C-1": .string(digest)])]),
                                                 macIdentityKey: "mac-A", sentAt: Date(), accepted: true,
                                                 decision: nil, clearedHere: false)], to: book)
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let cloud = CloudSyncTests.FakeCloud(dek: key)
        try cloud.setBase(["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                           "clients": .array([Self.person("C-1", "Sara", notes: "blue", rev: 1),
                                              Self.person("C-2", "Omar", notes: "blue", rev: 1)])], rev: 1)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: "owner", seenRev: nil))
        api.cloudFetchForTesting = { try cloud.answer($0) }
        return (api, cloud)
    }

    func testACloudPushCarriesNoHeldEdit() async throws {
        let (api, cloud) = try cloudPhone()
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud()
        let pushed = cloud.requests.filter { $0.httpMethod == "POST" && ($0.url?.path.hasSuffix("/deltas") ?? false) }
        XCTAssertEqual(pushed.count, 1, "Omar's edit goes up")
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(api.heldForOwnerCount, 1, "Sara's stays held, not marked sent")
        // Still held after the push: the baseline did not move past it.
        let baseline = try XCTUnwrap(book.baseline())
        XCTAssertEqual(ImportHold.row(baseline, "clients/C-1")?["notes"], .string("blue"))
    }

    func testACloudPullNeverOverwritesAHeldEdit() async throws {
        let (api, cloud) = try cloudPhone()
        defer { api.setCloudForTesting(nil) }
        // A first round: the base, so the next one folds the chain (a warm pull).
        _ = await api.syncThroughCloud()
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        try cloud.append(["deltas": .array([.object(["collection": .string("clients"), "record": .object([
            "id": .string("C-1"), "name": .string("Sara"), "notes": .string("cloud"), "rev": .number(9),
            "updatedAt": .string("2099-01-01T00:00:00.000Z")])])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
        _ = await api.syncThroughCloud()
        XCTAssertEqual(try notes("C-1"), .string("phone"), "the owner has not decided")
    }

    /// Fable review #1 and its re-review: Sara's edit was made from rev 5 of
    /// a record the Mac has since moved to rev 6 (a payment); Omar's is
    /// current. The cloud merge goes by rev, so Sara's never goes up the
    /// cloud: with a Mac paired it waits for the Mac's own route (refused
    /// stale there, said by name), with none the cloud's copy is taken and
    /// the loss is said by name. Omar's goes up either way.
    private func staleAndFreshPhone(macPaired: Bool) throws -> (KhaytAPIClient, CloudSyncTests.FakeCloud) {
        let shop: [String: JSONValue] = ["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                                         "clients": .array([Self.person("C-1", "Sara", notes: "paid on the Mac", rev: 6),
                                                            Self.person("C-2", "Omar", notes: "blue", rev: 1)])]
        try book.replace(with: shop, scope: nil)
        let mine: [String: JSONValue] = ["settings": .object(["currency": .string("SAR"), "bookId": .string("bk-1")]),
                                         "clients": .array([Self.person("C-1", "Sara", notes: "phone", rev: 7),
                                                            Self.person("C-2", "Omar", notes: "phone", rev: 2)])]
        _ = try book.swap(from: try book.read(), to: mine)
        try book.writeBaseRevs(["clients/C-1": 5, "clients/C-2": 1])
        let api = client(role: "owner")
        if !macPaired { settings?.host = ""; settings?.pin = ""; settings?.isPaired = false; settings?.pairedByCode = false; settings?.deviceRole = nil }
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let cloud = CloudSyncTests.FakeCloud(dek: key)
        try cloud.setBase(shop, rev: 1)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: "owner", seenRev: nil))
        api.cloudFetchForTesting = { try cloud.answer($0) }
        return (api, cloud)
    }

    private func pushedBodies(_ cloud: CloudSyncTests.FakeCloud) -> Int {
        cloud.requests.filter { $0.httpMethod == "POST" && ($0.url?.path.hasSuffix("/deltas") ?? false) }.count
    }

    func testACloudPushWithholdsOnlyTheStaleEditForThePairedMac() async throws {
        let (api, cloud) = try staleAndFreshPhone(macPaired: true)
        defer { api.setCloudForTesting(nil) }
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2), "Omar's edit went; one push, not blocked")
        XCTAssertEqual(pushedBodies(cloud), 1)
        XCTAssertEqual(try notes("C-1"), .string("phone"), "Sara's edit is kept here")
        XCTAssertEqual(try book.baseRevs()["clients/C-1"], 5, "still from rev 5: the Mac will see it stale")
        XCTAssertEqual(api.waitingForTheMac, 1, "said: waiting for the Mac")
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1)
        // The cloud now has Omar's: a second round sends nothing new.
        _ = await api.syncThroughCloud()
        XCTAssertEqual(pushedBodies(cloud), 1)
    }

    func testACloudOnlyPhoneTakesTheCloudsCopyOfAStaleEditAndSaysSo() async throws {
        let (api, cloud) = try staleAndFreshPhone(macPaired: false)
        defer { api.setCloudForTesting(nil) }
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2), "never blocked for good")
        XCTAssertEqual(pushedBodies(cloud), 1)
        XCTAssertEqual(try notes("C-1"), .string("paid on the Mac"), "the cloud's copy stands")
        XCTAssertEqual(api.notKeptNames, ["Sara"], "the loss is said by name")
        XCTAssertNil(try book.baseRevs()["clients/C-1"])
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(api.waitingForTheMac, 0)
    }

    /// Release review Dec 7, 3a: if a write keeps landing first and the
    /// cloud's copy can't be put back, nothing is said lost and nothing
    /// moves. The edit, its note (rev 5, still stale) and the baseline stay,
    /// so the next round judges it again and it never goes up over the newer
    /// copy.
    func testACloudOnlyPhoneThatCannotPutTheCloudsCopyBackSaysNothingAndKeepsTheNote() async throws {
        let (api, cloud) = try staleAndFreshPhone(macPaired: false)
        defer { api.setCloudForTesting(nil); CompanionBook.swapLosesForTesting = nil }
        // Every swap that would put the cloud's copy of Sara back loses.
        CompanionBook.swapLosesForTesting = { next in
            guard case .array(let rows)? = next["clients"] else { return false }
            return rows.contains { if case .object(let o) = $0 { return o["id"] == .string("C-1") && o["notes"] == .string("paid on the Mac") }; return false }
        }
        let first = await api.syncThroughCloud()
        XCTAssertNil(first, "the round stopped (busy)")
        XCTAssertNotNil(api.cloudProblem, "and says so")
        XCTAssertEqual(pushedBodies(cloud), 0, "nothing went up this round")
        XCTAssertEqual(api.notKeptNames, [], "not said lost: it is still here")
        XCTAssertEqual(try notes("C-1"), .string("phone"))
        XCTAssertEqual(try book.baseRevs()["clients/C-1"], 5, "its note is kept, so it is still seen stale")

        // The next round can put it back: then it is said, as before.
        CompanionBook.swapLosesForTesting = nil
        let outcome = await api.syncThroughCloud()
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2))
        XCTAssertEqual(try notes("C-1"), .string("paid on the Mac"))
        XCTAssertEqual(api.notKeptNames, ["Sara"])
    }

    /// Fable review #3: markSynced reads the hold fail-closed.
    func testMarkSyncedFailsClosedOnAnUnreadableHoldFile() throws {
        try phoneWithEdits()
        try book.writeBaseRevs(["clients/C-1": 1])
        try Data("not json".utf8).write(to: ImportHold.url(book))
        let before = book.baseline()
        XCTAssertThrowsError(try book.markSynced(try book.read()))
        XCTAssertEqual(book.baseline(), before, "the baseline did not move")
        XCTAssertEqual(try book.baseRevs()["clients/C-1"], 1, "no note erased")
    }

    // MARK: - Pure rules

    func testRequestsFollowTheSharedSplitAndFingerprint() throws {
        let local: [String: JSONValue] = ["clients": .array([
            .object(["id": .string("b"), "name": .string("\u{202E}Bee"), "rev": .number(1)]),
            .object(["id": .string("a"), "name": .string("Ay"), "rev": .number(1)]),
        ])]
        let outbox = KhaytEngine.Outbox(deltas: [
            .object(["collection": .string("clients"), "record": .object(["id": .string("b"), "name": .string("\u{202E}Bee"), "rev": .number(1)])]),
            .object(["collection": .string("clients"), "record": .object(["id": .string("a"), "name": .string("Ay"), "rev": .number(1)])]),
        ], tombstones: [.object(["collection": .string("clients"), "id": .string("z")])], cursor: .null, settingsDiffer: false)
        var n = 0
        let requests = ImportHold.requests(outbox: outbox, baseRevs: ["clients/a": 1], local: local,
                                           measuredAt: Date(timeIntervalSince1970: 0), newId: { n += 1; return "r\(n)" })
        XCTAssertEqual(requests.count, 1)
        let r = try XCTUnwrap(requests.first)
        guard case .object(let d)? = r["digests"], case .object(let names)? = r["names"],
              case .array(let deltas)? = r["deltas"], case .object(let revs)? = r["baseRevs"] else { return XCTFail() }
        XCTAssertEqual(d["clients:z"], .string(ImportHold.tombstoneDigest))
        XCTAssertEqual(d["clients:a"], .string(ImportOnce.fingerprint(["id": .string("a"), "name": .string("Ay"), "rev": .number(1)])))
        XCTAssertEqual(names["clients:b"], .string("Bee"), "bidi controls stripped")
        XCTAssertEqual(revs["clients:a"], .number(1))
        // UTF-16 key order, as `splitKeys` sorts.
        let ids: [JSONValue] = deltas.compactMap {
            guard case .object(let o) = $0, case .object(let rec)? = o["record"] else { return nil }
            return rec["id"]
        }
        XCTAssertEqual(ids, [JSONValue.string("a"), .string("b")])
    }

    func testSendableKeepsAFrozenKeyAtTheBaselineAndKeepPutsItBack() {
        let baseline: [String: JSONValue] = ["clients": .array([Self.person("C-1", "Sara", notes: "blue", rev: 1)])]
        let local: [String: JSONValue] = ["clients": .array([Self.person("C-1", "Sara", notes: "phone", rev: 1)])]
        let request = ImportHold.Request(requestId: "r", body: .object(["digests": .object([
            "clients:C-1": .string(ImportOnce.fingerprint(["id": .string("C-1"), "name": .string("Sara"), "notes": .string("phone"), "rev": .number(1)]))])]),
            macIdentityKey: nil, sentAt: Date(), accepted: true, decision: nil, clearedHere: false)
        XCTAssertEqual(ImportHold.sendable(local, baseline: baseline, held: [request]), baseline)
        let upstream: [String: JSONValue] = ["clients": .array([Self.person("C-1", "Sara", notes: "mac", rev: 2)])]
        // The phone's record, with a rev just above the Mac's, so it never
        // drops out of the outbox once released.
        XCTAssertEqual(ImportHold.keep(upstream, local: local, held: [request]),
                       ["clients": .array([Self.person("C-1", "Sara", notes: "phone", rev: 3)])])
        // Edited again since: no longer frozen, sent like any edit.
        let again: [String: JSONValue] = ["clients": .array([Self.person("C-1", "Sara", notes: "again", rev: 1)])]
        XCTAssertEqual(ImportHold.sendable(again, baseline: baseline, held: [request]), again)
    }
}

private struct OwnerPull: Encodable {
    let whole: Bool
    let scope: BookScope.Taken
    let store: [String: JSONValue]
}

/// The owner's Mac: the delta route refuses (403), the import route takes requests.
@MainActor
private func XCTUnwrapAsync<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
    try XCTUnwrap(value, file: file, line: line)
}

final class OwnerMac: URLProtocol, @unchecked Sendable {
    struct Post { let idempotencyKey: String?; let body: JSONValue? }
    static let host = "khayt-owner.invalid"
    nonisolated(unsafe) static var store: Data?
    nonisolated(unsafe) static var deltas: [(Int, String)] = []
    nonisolated(unsafe) static var deltaPosts = 0
    nonisolated(unsafe) static var posts: [Post] = []
    nonisolated(unsafe) static var postStatus = 202
    nonisolated(unsafe) static var getStatus = 200
    nonisolated(unsafe) static var decision: String?
    nonisolated(unsafe) static var deleteStatus = 204
    nonisolated(unsafe) static var deletes: [String] = []
    static func reset() {
        store = nil; deltas = []; deltaPosts = 0; posts = []; postStatus = 202; getStatus = 200
        decision = nil; deleteStatus = 204; deletes = []
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        var status = 404, body = Data(#"{"error":"Not found"}"#.utf8)
        let path = request.url?.path ?? ""
        let prefix = KhaytAPIClient.importRequestPath + "/"
        if path == "/api/store", let store = Self.store {
            status = 200; body = store
        } else if path == "/api/store/deltas" {
            Self.deltaPosts += 1
            let (s, b) = Self.deltas.isEmpty ? (200, #"{"applied":0,"skipped":0,"removed":0,"dropped":0}"#) : Self.deltas.removeFirst()
            status = s; body = Data(b.utf8)
        } else if path == KhaytAPIClient.importRequestPath, request.httpMethod == "POST" {
            let data = Self.bodyData(request)
            Self.posts.append(Post(idempotencyKey: request.value(forHTTPHeaderField: "Idempotency-Key"),
                                   body: try? JSONDecoder().decode(JSONValue.self, from: data)))
            status = Self.postStatus; body = Data(#"{"status":"waiting"}"#.utf8)
        } else if path.hasPrefix(prefix), request.httpMethod == "GET" {
            status = Self.getStatus
            body = Data((Self.getStatus == 200 ? (Self.decision ?? #"{"status":"waiting"}"#) : #"{"error":"x"}"#).utf8)
        } else if path.hasPrefix(prefix), request.httpMethod == "DELETE" {
            Self.deletes.append(String(path.dropFirst(prefix.count)))
            status = Self.deleteStatus; body = Data()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func bodyData(_ request: URLRequest) -> Data {
        if let d = request.httpBody { return d }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
        return data
    }
}

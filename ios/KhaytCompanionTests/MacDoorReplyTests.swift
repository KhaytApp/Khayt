import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The Mac's doors (audit M3, #3237; docs/LAN_API.md, POST /api/store/deltas).
/// A row whose id is not safe to carry, or a ledger row the shared rule
/// refuses, is left out of a write the Mac otherwise takes, named in
/// `idRefused` / `ledgerRefused` and counted in `skipped`, never `dropped`.
/// The phone sets it aside by key, says it once, and never resends it. A
/// ledger collection too large for one write (413, nothing applied) is
/// halved; a single row still refused is set aside.
@MainActor
final class MacDoorReplyTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool, DeviceKey.Credential?, String)?
    private var savedNotSaved: Data?
    private var savedSigns: String?
    private static let key = Data(repeating: 7, count: 32)
    private static let identity = "doors-mac-identity"

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "doors-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
        savedNotSaved = UserDefaults.standard.data(forKey: KhaytAPIClient.notSavedKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.notSavedKey)
        savedSigns = UserDefaults.standard.string(forKey: KhaytAPIClient.signsDeltasKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.signsDeltasKey)
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([]), "clients": .array([]), "wasteLog": .array([]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey) = saved
        }
        if let savedSigns { UserDefaults.standard.set(savedSigns, forKey: KhaytAPIClient.signsDeltasKey) }
        else { UserDefaults.standard.removeObject(forKey: KhaytAPIClient.signsDeltasKey) }
        if let savedNotSaved { UserDefaults.standard.set(savedNotSaved, forKey: KhaytAPIClient.notSavedKey) }
        else { UserDefaults.standard.removeObject(forKey: KhaytAPIClient.notSavedKey) }
        try? FileManager.default.removeItem(at: dir)
        RoleMac.reset()
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    /// The owner's phone. `keyed`: paired with a device key, so its requests
    /// are signed and the Mac (`RoleMac.signKey`) signs its answers back.
    private func owner(keyed: Bool = false) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        // The settings as they were before this test, saved once: a test
        // that makes a second phone must not save the first one's changes.
        if saved == nil {
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey)
        }
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true
        if keyed {
            s.macIdentityKey = Self.identity
            s.device = .init(deviceId: "dev_doorsphone01", key: Self.key.base64EncodedString(), identityKey: Self.identity)
            RoleMac.signKey = Self.key
        } else {
            s.device = nil
        }
        s.deviceRole = "owner"
        return KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
    }

    /// A Mac that says, signed, whether it signs its deltas answers (#3237).
    private func signingMac(_ signs: Bool = true) {
        RoleMac.answers["GET /api/devices/self"] = (200, signs
            ? #"{"deviceId":"dev_doorsphone01","role":"owner","scopes":["book:write"],"can":["devices","signs-deltas"]}"#
            : #"{"deviceId":"dev_doorsphone01","role":"owner","scopes":["book:write"],"can":["devices"]}"#)
    }

    private func waste(_ id: String, notes: String = "offcut") throws {
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string(id), "date": .string("2026-12-10"), "notes": .string(notes)])
    }

    private func wasteIds() throws -> [String] {
        guard case .array(let rows)? = try book.read()["wasteLog"] else { return [] }
        return rows.compactMap { if case .object(let r) = $0, case .string(let id)? = r["id"] { return id }; return nil }
    }

    private var posts: Int { RoleMac.sent.filter { $0.name == "POST /api/store/deltas" }.count }

    private static func deltas(_ body: [String: JSONValue]) -> Int {
        if case .array(let d)? = body["deltas"] { return d.count }
        return 0
    }

    // MARK: - Reading the reply

    func testTheListsAreReadByKeyAndOnlyForWhatWasSent() {
        let reply = Data(#"""
        {"applied":1,"skipped":3,"removed":0,"dropped":0,
         "ledgerRefused":[{"collection":"stockMoves","id":"waste|w2","reason":"kind_mismatch"}],
         "idRefused":[{"collection":"clients","id":"C<1>","reason":"unsafe_id"},
                      {"collection":"clients","id":null,"reason":"unsafe_id"},
                      {"collection":"clients","id":"never-sent","reason":"unsafe_id"}]}
        """#.utf8)
        let keys = KhaytAPIClient.doorRefusedKeys(reply, sent: ["stockMoves/waste|w2", "clients/C<1>", "clients/C-2"])
        XCTAssertEqual(keys, ["stockMoves/waste|w2": "kind_mismatch", "clients/C<1>": "unsafe_id"],
                       "a null id or one never sent settles nothing")
        XCTAssertEqual(KhaytAPIClient.doorRefusals(reply).count, 4)
        XCTAssertEqual(KhaytAPIClient.staleOnMac(reply), 0, "listed rows are not a newer copy on the Mac")
        let clean = Data(#"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#.utf8)
        XCTAssertTrue(KhaytAPIClient.doorRefusedKeys(clean, sent: ["clients/C-1"]).isEmpty, "absent when empty")
    }

    func testACutIdMatchesOnlyAnUnsafeIdWithTheSamePrefix() {
        let stem = String(repeating: "a", count: 63)
        let unsafeLong = stem + "<" + String(repeating: "b", count: 30)   // unsafe, cut to 64
        let safeLong = stem + "<"                                           // unsafe too, exactly 64: named whole
        let safeSamePrefix = stem + "x" + String(repeating: "c", count: 10)  // safe, different 64th unit
        let cut = LedgerDoor.idForReply(.string(unsafeLong))!
        XCTAssertEqual(cut.utf16.count, 64)
        let reply = Data(("{\"applied\":0,\"skipped\":1,\"dropped\":0,\"idRefused\":[{\"collection\":\"clients\",\"id\":\""
                          + cut + "\",\"reason\":\"unsafe_id\"}]}").utf8)
        let sent: Set<String> = ["clients/" + unsafeLong, "clients/" + safeSamePrefix, "printLog/" + unsafeLong]
        XCTAssertEqual(KhaytAPIClient.doorRefusedKeys(reply, sent: sent), ["clients/" + unsafeLong: "unsafe_id"],
                       "the same collection only, and never a safe id")
        // A 64-unit unsafe id is named whole and matches its own key.
        XCTAssertEqual(KhaytAPIClient.doorRefusedKeys(reply, sent: ["clients/" + safeLong]), ["clients/" + safeLong: "unsafe_id"])
        // A safe id that happens to share the 64 units is never settled.
        let safe64 = String(repeating: "z", count: 80)
        let replySafe = Data(("{\"applied\":0,\"skipped\":1,\"dropped\":0,\"idRefused\":[{\"collection\":\"clients\",\"id\":\""
                              + LedgerDoor.idForReply(.string(safe64))! + "\",\"reason\":\"unsafe_id\"}]}").utf8)
        XCTAssertTrue(KhaytAPIClient.doorRefusedKeys(replySafe, sent: ["clients/" + safe64]).isEmpty)
    }

    /// The rule the cut match leans on is the shared one (#3222's vectors).
    func testTheSafeIdRuleIsTheSharedOne() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/safe-record-id-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let cases)? = root["cases"] else { return XCTFail("no vectors") }
        XCTAssertGreaterThan(cases.count, 5)
        for case .object(let c) in cases {
            XCTAssertEqual(LedgerDoor.isSafeRecordId(c["id"]), c["safe"] == .bool(true), "\(c["name"] ?? .null)")
        }
    }

    func testLedgerTooLargeIsToldFromTheBodyCap() {
        XCTAssertTrue(KhaytAPIClient.isLedgerTooLarge(Data(#"{"reason":"ledger-too-large","collection":"stockMoves"}"#.utf8)))
        XCTAssertFalse(KhaytAPIClient.isLedgerTooLarge(Data(#"{"error":"Payload too large"}"#.utf8)))
        XCTAssertFalse(KhaytAPIClient.isLedgerTooLarge(Data("not json".utf8)))
    }

    // MARK: - The send

    /// #3376 (Dev Hub on 0a6e7f393): the waiting edits cannot be marked as
    /// going out, so the send does not go; they stay waiting, and the next
    /// round, with the journal writable, sends them marked.
    func testNoSendWhenTheJournalCannotBeMarked() async throws {
        let api = owner(keyed: true)
        signingMac()
        try book.appendRecord(BookEdit(.logWaste), collection: "wasteLog",
                              record: ["id": .string("W-1"), "date": .string("2026-12-10"), "notes": .string("offcut")])
        XCTAssertEqual(EditJournal.read(book).count, 1)
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        EditJournal.failWritesForTesting = true
        defer { EditJournal.failWritesForTesting = false }
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("sent with its edits unmarked")
        } catch {
            XCTAssertEqual(error as? CompanionBook.Failure, .journalUnwritable)
        }
        XCTAssertEqual(posts, 0, "nothing went")
        XCTAssertNil(EditJournal.read(book).first?.attempted)
        XCTAssertNotEqual(try book.read(), book.baseline(), "still waiting")
        EditJournal.failWritesForTesting = false
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(posts, 1)
        XCTAssertEqual(try book.read(), book.baseline(), "sent, and the journal pruned with it")
        XCTAssertEqual(EditJournal.read(book), [])
    }

    func testARefusedRowIsSetAsideSaidOnceAndNeverResent() async throws {
        let api = owner(keyed: true)
        signingMac()
        try waste("W-1")
        try waste("W-2", notes: "the refused one")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"""
        {"applied":1,"skipped":1,"removed":0,"dropped":0,
         "ledgerRefused":[{"collection":"wasteLog","id":"W-2","reason":"kind_mismatch"}]}
        """#)
        let sent = try await api.sendPendingChanges()
        XCTAssertEqual(sent, 2)
        XCTAssertEqual(api.pendingCount, 0, "the refused row is settled, not left pending (it would wedge the outbox)")
        XCTAssertNil(api.macRefused, "not the every-round 'the Mac did not take' line")
        XCTAssertEqual(api.notSaved.count, 1, "said once, by name")
        XCTAssertEqual(api.notSaved.first?.line, L10n.format("expense.not_saved.other", KhaytAPIClient.refusedName("wasteLog/W-2", in: [
            "wasteLog": .array([.object(["id": .string("W-2"), "date": .string("2026-12-10"), "notes": .string("the refused one")])])])))
        XCTAssertNotNil(api.notSaved.first?.record, "every field kept, so it can be entered again")
        XCTAssertEqual(try wasteIds(), ["W-1"], "back to what the Mac holds: a new row it refused is not on this phone")
        XCTAssertEqual(api.notKeptCount, 0, "not said a second time as 'changed on the Mac first'")

        let before = posts
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(posts, before, "nothing left to send: the refused row never goes again")
        XCTAssertEqual(api.notSaved.count, 1, "and is not said again")
    }

    func testAnOtherwiseSkippedRowStillTakesTheStalePath() async throws {
        // Two skipped, one of them listed: the other is a newer copy on the
        // Mac, so the reply is not settled by the list alone.
        XCTAssertEqual(KhaytAPIClient.staleOnMac(Data(#"""
        {"applied":0,"skipped":2,"dropped":0,"idRefused":[{"collection":"clients","id":"C<1>","reason":"unsafe_id"}]}
        """#.utf8)), 1)
        XCTAssertEqual(KhaytAPIClient.staleOnMac(Data(#"{"applied":0,"skipped":2}"#.utf8)), 0, "an older Mac, read as before")
    }

    func testALedgerTooLargeWriteIsHalvedUntilItGoes() async throws {
        let api = owner()
        for i in 0..<8 { try waste("W-\(i)") }
        // Takes at most two rows in one write; nothing applied otherwise.
        RoleMac.respond["POST /api/store/deltas"] = { body in
            let n = Self.deltas(body)
            return n > 2 ? (413, #"{"reason":"ledger-too-large","collection":"stockMoves"}"#)
                         : (200, "{\"applied\":\(n),\"skipped\":0,\"removed\":0,\"dropped\":0}")
        }
        _ = try await api.sendPendingChanges()
        let took = RoleMac.sent.filter { $0.name == "POST /api/store/deltas" }.map { Self.deltas($0.body) }.filter { $0 <= 2 }
        XCTAssertEqual(took.reduce(0, +), 8, "every row went, once")
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertTrue(api.notSaved.isEmpty, "nothing set aside: every half went")
    }

    func testASingleRowStillTooLargeIsSetAsideWhenSigned() async throws {
        let api = owner(keyed: true)
        signingMac()
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (413, #"{"reason":"ledger-too-large","collection":"stockMoves"}"#)
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(api.pendingCount, 0, "not refused again at every send")
        XCTAssertEqual(api.notSaved.count, 1)
        let before = posts
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(posts, before)
    }

    func testABodyOverTheCapIsStillSaidAndKept() async throws {
        let api = owner()
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (413, #"{"error":"Payload too large"}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("a refused body reported as sent") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.too_big"))
        }
        XCTAssertEqual(api.pendingCount, 1, "kept, as before: not a ledger refusal")
        XCTAssertTrue(api.notSaved.isEmpty)
    }

    // MARK: - Nothing unsigned drops a change (Fable review of #3237)

    func testAnUnsignedRefusalSetsNothingAside() async throws {
        let api = owner()   // the PIN: nothing it is answered can be signed
        try waste("W-1")
        try waste("W-2")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"""
        {"applied":1,"skipped":1,"removed":0,"dropped":0,
         "ledgerRefused":[{"collection":"wasteLog","id":"W-2","reason":"kind_mismatch"}]}
        """#)
        _ = try? await api.sendPendingChanges()
        XCTAssertTrue(api.notSaved.isEmpty, "an unsigned list is not the Mac's word")
        XCTAssertEqual(try wasteIds(), ["W-1", "W-2"], "nothing taken off this phone")
        XCTAssertGreaterThan(api.pendingCount, 0, "W-2 is still a change, to go again")
    }

    func testAnUnsignedLedgerTooLargeForOneRowKeepsIt() async throws {
        let api = owner(keyed: true)
        signingMac()
        RoleMac.unsigned = ["POST /api/store/deltas"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (413, #"{"reason":"ledger-too-large","collection":"stockMoves"}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("said, not reported as sent") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.too_big"))
        }
        XCTAssertEqual(api.pendingCount, 1, "a forged refusal loses nothing")
        XCTAssertTrue(api.notSaved.isEmpty)
        XCTAssertEqual(try wasteIds(), ["W-1"])
    }

    func testOneChangeTooBigAloneNeverHoldsUpTheRest() async throws {
        let api = owner()
        try waste("W-1")
        try waste("W-2")
        try waste("W-3")
        // The body cap's answer: unsigned, no collection. Any write carrying W-1 is refused.
        RoleMac.respond["POST /api/store/deltas"] = { body in
            guard case .array(let d)? = body["deltas"] else { return (400, "{}") }
            let ids = d.compactMap { v -> String? in
                if case .object(let o) = v, case .object(let r)? = o["record"], case .string(let id)? = r["id"] { return id }
                return nil
            }
            if ids.contains("W-1") { return (413, #"{"ok":false,"reason":"too-large"}"#) }
            return (200, "{\"applied\":\(ids.count),\"skipped\":0,\"removed\":0,\"dropped\":0}")
        }
        do { _ = try await api.sendPendingChanges(); XCTFail("the held change is said") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.too_big"))
        }
        XCTAssertEqual(api.pendingCount, 1, "W-2 and W-3 went; W-1 is kept, not set aside")
        XCTAssertEqual(try wasteIds(), ["W-1", "W-2", "W-3"])
        XCTAssertTrue(api.notSaved.isEmpty)
    }

    func testAForgedOkFromASigningMacMarksNothingDelivered() async throws {
        let api = owner(keyed: true)
        signingMac()
        RoleMac.unsigned = ["POST /api/store/deltas"]
        try waste("W-1")
        try waste("W-2")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("an unsigned answer is not the Mac's") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        XCTAssertTrue(api.macSignsDeltas, "learnt from the signed /api/devices/self")
        XCTAssertEqual(api.pendingCount, 2, "nothing marked delivered")

        RoleMac.unsigned = []
        let sent = try await api.sendPendingChanges()
        XCTAssertEqual(sent, 2, "signed: delivered")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// A 409 takes changes back (`stale`: the Mac's copy over this phone's
    /// edit; `refused`: an expense undone). From a signing Mac, an unsigned
    /// one takes nothing back: no pull, no undo, the changes stay pending.
    func testAForged409FromASigningMacTakesNothingBack() async throws {
        let forged: [(String, String, String)] = [
            ("wasteLog", "W-1", #"{"error":"stale","stale":[{"collection":"wasteLog","id":"W-1","rev":9}]}"#),
            ("expenses", "E-1", #"{"error":"refused","refused":[{"collection":"expenses","id":"E-1","reason":"filed_period","period":"2026-Q3"}]}"#),
        ]
        for (collection, id, body) in forged {
            RoleMac.reset()
            let api = owner(keyed: true)
            signingMac()
            RoleMac.unsigned = ["POST /api/store/deltas"]
            if collection == "wasteLog" { try waste(id) } else {
                try book.appendRecord(.test, collection: "expenses", record: ["id": .string(id), "date": .string("2026-12-10"),
                                                                      "amount": .number(40), "category": .string("other")])
            }
            let before = try book.read()
            RoleMac.answers["POST /api/store/deltas"] = (409, body)
            do { _ = try await api.sendPendingChanges(); XCTFail("\(collection): an unsigned 409 is not the Mac's") } catch {
                XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"), collection)
            }
            XCTAssertFalse(RoleMac.asked.contains("GET /api/store"), "\(collection): nothing pulled to take the Mac's copy")
            XCTAssertEqual(try book.read(), before, "\(collection): nothing taken back")
            XCTAssertGreaterThan(api.pendingCount, 0, "\(collection): still to go")
            XCTAssertTrue(api.notSaved.isEmpty, collection)
            try book.markSynced(try book.read())
        }
    }

    func testAnOlderMacWorksAsToday() async throws {
        let api = owner(keyed: true)
        signingMac(false)   // signs /api/devices/self, but not its deltas answers
        RoleMac.unsigned = ["POST /api/store/deltas"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        let sent = try await api.sendPendingChanges()
        XCTAssertFalse(api.macSignsDeltas)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(api.pendingCount, 0, "delivered, as before")
    }

    func testTheCapabilityIsStickyAgainstAnythingUnverified() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        // Stripped on the way: unsigned, so not believed, and the flag stays.
        RoleMac.unsigned = ["GET /api/devices/self"]
        signingMac(false)
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas, "an unsigned answer never turns the check off")
        // The Mac itself, signed, no longer says it: a real downgrade.
        RoleMac.unsigned = []
        await api.refreshMacCan()
        XCTAssertFalse(api.macSignsDeltas)
    }

    /// Settled for the launch only by a VERIFIED answer (as the sealed book's
    /// question, #3241 review): a stripped devices/self leaves it open, and the
    /// next send asks again and learns it.
    func testAForgedDevicesSelfLeavesTheQuestionOpen() async throws {
        let api = owner(keyed: true)
        signingMac()
        RoleMac.unsigned = ["GET /api/devices/self"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        _ = try await api.sendPendingChanges()
        XCTAssertFalse(api.macSignsDeltas, "an unsigned answer teaches nothing")
        XCTAssertNil(api.askedSignsDeltas, "and does not settle the question")

        RoleMac.unsigned = []
        try waste("W-2")
        _ = try await api.sendPendingChanges()
        XCTAssertTrue(api.macSignsDeltas, "asked again, signed: learnt")
        XCTAssertEqual(api.askedSignsDeltas, Self.identity)
    }

    // MARK: - #3248 review

    /// LOW-1: a refused row edited again while the send was out stays pending
    /// as the new edit, and the baseline marked after never holds the refused
    /// copy (the Mac took none of it).
    func testARefusedRowEditedMeanwhileNeverReachesTheBaseline() async throws {
        let api = owner(keyed: true)
        signingMac()
        try waste("W-2", notes: "the refused one")
        let book = self.book!
        RoleMac.respond["POST /api/store/deltas"] = { _ in
            // The shop edits the row while the answer is on its way.
            try? book.updateRecord(.test, collection: "wasteLog", id: "W-2") { $0["notes"] = .string("edited meanwhile") }
            return (200, #"{"applied":0,"skipped":1,"removed":0,"dropped":0,"ledgerRefused":[{"collection":"wasteLog","id":"W-2","reason":"kind_mismatch"}]}"#)
        }
        _ = try? await api.sendPendingChanges()
        XCTAssertNil(ImportHold.row(book.baseline() ?? [:], "wasteLog/W-2"),
                     "the refused copy is not what the Mac holds")
        XCTAssertEqual(try wasteIds(), ["W-2"], "the new edit is kept")
        XCTAssertGreaterThan(api.pendingCount, 0, "and still to go, judged again")
        XCTAssertTrue(api.notSaved.isEmpty, "a new edit, not said as refused")
    }

    /// LOW-4a: a verified devices/self notes signs-deltas only under the
    /// identity of the credential that verified, while it is still the pinned Mac.
    func testAVerifiedAnswerForAnotherMacNotesNothing() async throws {
        let api = owner(keyed: true)
        let s = settings!
        RoleMac.respond["GET /api/devices/self"] = { _ in
            // The pinned Mac changes while the question is out.
            DispatchQueue.main.sync { s.macIdentityKey = "another-mac" }
            return (200, #"{"deviceId":"dev_doorsphone01","role":"owner","scopes":["book:write"],"can":["devices","signs-deltas"]}"#)
        }
        await api.refreshMacCan()
        XCTAssertNil(UserDefaults.standard.string(forKey: KhaytAPIClient.signsDeltasKey),
                     "another Mac inherited this one's word")
        XCTAssertFalse(api.macSignsDeltas)
    }

    /// LOW-4b: every way out of a pairing forgets signs-deltas.
    func testUnpairAndForgetForgetSignsDeltas() async throws {
        for way in ["api.unpair", "settings.unpair", "forgetMac"] {
            RoleMac.reset()
            let api = owner(keyed: true)
            signingMac()
            await api.refreshMacCan()
            XCTAssertTrue(api.macSignsDeltas, way)
            switch way {
            case "api.unpair": api.unpair()
            case "settings.unpair": settings?.unpair()
            default: settings?.forgetMac(keepShop: true)
            }
            XCTAssertNil(UserDefaults.standard.string(forKey: KhaytAPIClient.signsDeltasKey), way)
        }
    }

    /// LOW-4c: a reply MAC that is there but WRONG is no better than none.
    func testAWrongReplyMacFromASigningMacMarksNothingDelivered() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        RoleMac.wrongMac = ["POST /api/store/deltas"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("a wrong MAC is not the Mac's") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        XCTAssertEqual(api.pendingCount, 1, "nothing marked delivered")
    }

    /// LOW-4d: after the Mac's signed device-clock, the retry is signed with a
    /// fresh nonce, and its answer verifies only under that one.
    func testADeviceClockRetryIsCheckedUnderTheSecondNonce() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        RoleMac.nonces = []
        RoleMac.clockFirst = ["POST /api/store/deltas"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        let sent = try await api.sendPendingChanges()
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(api.pendingCount, 0, "the retry's signed answer was believed")
        let deltaNonces = RoleMac.nonces.filter { $0.name == "POST /api/store/deltas" }.map(\.nonce)
        XCTAssertGreaterThanOrEqual(deltaNonces.count, 2, "the clock answer, then the retry")
        XCTAssertNotEqual(deltaNonces[0], deltaNonces[1], "a fresh nonce for the retry")
    }

    // MARK: - #3248 review follow-ups (LOW-2, LOW-3)

    /// LOW-2: from a Mac that signs its deltas answers, an unsigned role
    /// refusal hands nothing to the owner; the edits stay pending.
    func testAnUnsignedRoleRefusalFromASigningMacHandsNothingOver() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        RoleMac.unsigned = ["POST /api/store/deltas"]
        RoleMac.answers["POST /api/store/deltas"] = (403, #"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:write"}"#)
        try waste("W-1")
        do { _ = try await api.sendPendingChanges(); XCTFail("an unsigned refusal is not the Mac's") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        XCTAssertFalse(RoleMac.asked.contains("POST \(KhaytAPIClient.importRequestPath)"), "nothing handed to the owner")
        XCTAssertEqual(api.macRefused, L10n.tr("sync.unreadable_reply"), "said as unreadable, never in the role's words")
        XCTAssertEqual(api.pendingCount, 1, "still to go")
    }

    /// LOW-2's other side: the same refusal, SIGNED by a Mac that signs its
    /// deltas answers, is the Mac's, and still hands the edits to the owner.
    func testASignedRoleRefusalFromASigningMacStillHandsTheEditsOver() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        XCTAssertNotNil(RoleMac.signKey, "the Mac signs this answer")
        RoleMac.answers["POST /api/store/deltas"] = (403, #"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:write"}"#)
        RoleMac.answers["POST \(KhaytAPIClient.importRequestPath)"] = (202, #"{"status":"waiting"}"#)
        try waste("W-1")
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try ImportHold.read(book).count, 1, "handed to the owner, held for their word")
        XCTAssertEqual(api.pendingCount, 0, "held, not pending")
    }

    /// LOW-3: a reply MAC that is there but wrong is forged even from a Mac
    /// that never said it signs: a 200 marks nothing delivered.
    func testAWrongReplyMacIsRefusedEvenWithTheFlagOff() async throws {
        let api = owner(keyed: true)
        signingMac(false)
        await api.refreshMacCan()
        XCTAssertFalse(api.macSignsDeltas)
        RoleMac.wrongMac = ["POST /api/store/deltas"]
        try waste("W-1")
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("a wrong MAC is not the Mac's") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        XCTAssertEqual(api.pendingCount, 1, "nothing marked delivered")

        // The same Mac, signing right: delivered as before.
        RoleMac.wrongMac = []
        let delivered = try await api.sendPendingChanges()
        XCTAssertEqual(delivered, 1)
    }

    /// LOW-3, on its own: a 409 under a wrong reply MAC, flag off, takes
    /// nothing back and pulls nothing.
    func testAWrongReplyMacOnAStaleAnswerTakesNothingBack() async throws {
        let api = owner(keyed: true)
        signingMac(false)
        await api.refreshMacCan()
        XCTAssertFalse(api.macSignsDeltas)
        RoleMac.wrongMac = ["POST /api/store/deltas"]
        try waste("W-1")
        let before = try book.read()
        RoleMac.answers["POST /api/store/deltas"] = (409, #"{"error":"stale","stale":[{"collection":"wasteLog","id":"W-1","rev":9}]}"#)
        do { _ = try await api.sendPendingChanges(); XCTFail("a wrong MAC is not the Mac's") } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.unreadable_reply"))
        }
        XCTAssertFalse(RoleMac.asked.contains("GET /api/store"), "nothing pulled")
        XCTAssertEqual(try book.read(), before, "nothing taken back")
        XCTAssertEqual(api.pendingCount, 1, "still to go")
    }

    // MARK: - #3253 review follow-ups

    /// A background round drops the thrown error (`try?`): the unreadable
    /// answer is still said in the pending banner, and a good send clears it.
    func testAnUnreadableAnswerInABackgroundRoundIsSaid() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        RoleMac.unsigned = ["POST /api/store/deltas"]
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)
        try waste("W-1")
        await api.deliverPending()
        XCTAssertEqual(api.pendingCount, 1, "nothing marked delivered")
        XCTAssertEqual(api.macRefused, L10n.tr("sync.unreadable_reply"), "said, not only counted")

        RoleMac.unsigned = []
        await api.deliverPending()
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(api.macRefused, "a good send clears it")
    }

    /// A Mac that stops signing its deltas answers (a downgrade) is healed by
    /// the role refresh every round already makes: its verified devices/self
    /// without the capability clears the flag, with no unpair.
    func testTheRoleRefreshHealsADowngradedMac() async throws {
        let api = owner(keyed: true)
        signingMac()
        await api.refreshMacCan()
        XCTAssertTrue(api.macSignsDeltas)
        signingMac(false)
        await api.refreshDeviceRole()
        XCTAssertFalse(api.macSignsDeltas, "the Mac's own signed word clears it")
    }

    func testAnOversizeLedgerRowIsFoundBeforeItIsSent() {
        let big = String(repeating: "q", count: 1_024_100)
        let outbox = KhaytEngine.Outbox(deltas: [
            .object(["collection": .string("stockMoves"), "record": .object(["id": .string("waste|w9"), "note": .string(big)])]),
            .object(["collection": .string("stockMoves"), "record": .object(["id": .string("waste|w1"), "note": .string("ok")])]),
            .object(["collection": .string("wasteLog"), "record": .object(["id": .string("W-9"), "notes": .string(big)])]),
        ], tombstones: [], cursor: .object([:]), settingsDiffer: false)
        XCTAssertEqual(KhaytAPIClient.oversizeLedgerKeys(outbox), ["stockMoves/waste|w9"],
                       "only a ledger row: a record a person can shorten is never set aside")
    }
}


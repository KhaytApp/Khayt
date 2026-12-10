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
    private var saved: (String, Int, String, Bool, Bool, String?, Bool)?
    private var savedNotSaved: Data?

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
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([]), "clients": .array([]), "wasteLog": .array([]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode) = saved
        }
        if let savedNotSaved { UserDefaults.standard.set(savedNotSaved, forKey: KhaytAPIClient.notSavedKey) }
        else { UserDefaults.standard.removeObject(forKey: KhaytAPIClient.notSavedKey) }
        try? FileManager.default.removeItem(at: dir)
        RoleMac.reset()
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    private func owner() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode)
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = "owner"
        return KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
    }

    private func waste(_ id: String, notes: String = "offcut") throws {
        try book.appendRecord(collection: "wasteLog", record: ["id": .string(id), "date": .string("2026-12-10"), "notes": .string(notes)])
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

    func testARefusedRowIsSetAsideSaidOnceAndNeverResent() async throws {
        let api = owner()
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

    func testASingleRowStillTooLargeIsSetAside() async throws {
        let api = owner()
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
}

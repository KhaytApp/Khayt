import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The Mac refuses a whole batch as STALE (409 `{error:'stale', stale:[…]}`,
/// `lib/sync.js staleDeltas`) when a record in it changed there since this
/// phone's base: a payment taken on the Mac after the pull would otherwise be
/// replaced by the phone's whole job. Nothing in the batch was applied. The
/// phone pulls, takes the Mac's copy of each named record (its own edit to it
/// dropped, and said BY NAME), and sends the rest, a bounded number of times.
@MainActor
final class StaleDeltaTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "stale-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private static func client(_ id: String, _ name: String, notes: String, rev: Double) -> JSONValue {
        .object(["id": .string(id), "name": .string(name), "notes": .string(notes), "rev": .number(rev)])
    }

    /// The phone's book: Sara and Omar from the Mac (rev 1), both edited
    /// here, and Lina created here (never on the Mac, no base rev).
    private func phoneWithEdits() throws {
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "clients": .array([Self.client("C-1", "Sara", notes: "blue", rev: 1),
                               Self.client("C-2", "Omar", notes: "blue", rev: 1)]),
        ], scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("phone") }
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
        try book.appendRecord(.test, collection: "clients", record: ["id": .string("C-3"), "name": .string("Lina")])
    }

    private func macHolds(_ clients: [JSONValue]) throws {
        let store: [String: JSONValue] = ["settings": .object(["currency": .string("SAR")]), "clients": .array(clients)]
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func local(_ id: String) throws -> [String: JSONValue]? {
        guard case .array(let rows)? = try book.read()["clients"] else { return nil }
        for case .object(let r) in rows where r["id"] == .string(id) { return r }
        return nil
    }

    private static let stale409 = #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":2},{"collection":"clients","id":"C-3","baseRev":null,"rev":null}]}"#

    /// 409 on Sara (changed on the Mac): her edit is dropped and NAMED, the
    /// Mac's copy kept; Omar's edit and Lina (created here, listed too, as a
    /// Mac might wrongly) go on the resend, which the Mac takes.
    func testAStaleRecordTakesTheMacsCopyAndTheRestIsSent() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, Self.stale409), (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped edit must be said")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", "Sara"))
        }
        XCTAssertEqual(try local("C-1")?["notes"], .string("paid on the Mac"), "the Mac's copy, not the phone's")
        XCTAssertEqual(try local("C-2")?["notes"], .string("phone"))
        XCTAssertNotNil(try local("C-3"), "a record created here is never dropped")
        XCTAssertEqual(StaleMac.posted.count, 2)
        let resent = StaleMac.posted.last ?? ""
        XCTAssertFalse(resent.contains("\"C-1\""), "the stale record is not sent again")
        XCTAssertTrue(resent.contains("\"C-2\"") && resent.contains("\"C-3\""), "the rest is")
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(api.notKeptNames, ["Sara"])
        XCTAssertEqual(api.notKeptOnMac, L10n.format("sync.mac_newer.named", "Sara"))
        // Kept across a relaunch, cleared with the count.
        let relaunched = client()
        XCTAssertEqual(relaunched.notKeptNames, ["Sara"])
        relaunched.dismissNotKept()
        XCTAssertNil(relaunched.notKeptOnMac)
        XCTAssertEqual(UserDefaults.standard.stringArray(forKey: KhaytAPIClient.notKeptNamesKey) ?? [], [])
    }

    /// Deleted on the Mac since the pull (rev null): the edit goes with it,
    /// said as deleted.
    func testAnEditToARecordDeletedOnTheMacIsDroppedAndSaid() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":null}]}"#),
                            (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped edit must be said")
        } catch {
            let named = L10n.format("sync.deleted_on_mac", "Sara")
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", named))
        }
        XCTAssertNil(try local("C-1"), "gone, as on the Mac")
        XCTAssertFalse((StaleMac.posted.last ?? "").contains("\"C-1\""))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The pull is the scope's working set, so a record the Mac still has
    /// (a job finished and paid there) can be missing from it. Named with a
    /// rev, it is NOT deleted on the Mac: the phone's edit is dropped, said
    /// as changed (not deleted), and not sent again (#3013 review).
    func testAnEditToARecordOutsideThePullIsDroppedNotSaidDeleted() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":5}]}"#),
                            (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped edit must be said")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", "Sara"))
        }
        XCTAssertNil(try local("C-1"), "outside the working set, as the pull left it")
        let resent = StaleMac.posted.last ?? ""
        XCTAssertFalse(resent.contains("\"C-1\""), "neither an edit nor a delete of it goes")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The data-loss case: the phone deleted a job the Mac then took the
    /// final payment on (rev 8, finished, outside the pull). The delete must
    /// not go again without its base, or the paid job is deleted on the Mac.
    func testADeleteOfARecordOutsideThePullIsNotResent() async throws {
        try phoneWithEdits()
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["clients"] else { return }
            rows.removeAll { if case .object(let o) = $0 { return o["id"] == .string("C-1") }; return false }
            root["clients"] = .array(rows)
        }
        try macHolds([Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":8}]}"#),
                            (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped delete must be said")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", "Sara"))
        }
        XCTAssertEqual(bases(StaleMac.posted[0]).deletes["C-1"], .some(1))
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertFalse(bases(StaleMac.posted[1]).deletes.keys.contains("C-1"), "the delete is not sent again")
        XCTAssertFalse(StaleMac.posted[1].contains("\"C-1\""))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The Mac's list is trusted only for what this phone sent: a record the
    /// batch did not carry is neither dropped nor named.
    func testANameTheBatchDidNotCarryIsIgnored() async throws {
        try phoneWithEdits()
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["clients"] else { return }
            rows.append(Self.client("C-4", "Nour", notes: "blue", rev: 1))
            root["clients"] = .array(rows)
        }
        try book.replaceBaseline(with: try book.read().merging(["clients": .array([
            Self.client("C-1", "Sara", notes: "blue", rev: 1), Self.client("C-2", "Omar", notes: "blue", rev: 1),
            Self.client("C-4", "Nour", notes: "blue", rev: 1)])]) { $1 })
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        // Nour is left out of the pull and named with a rev: were the list
        // trusted, she would be read as changed on the Mac and named.
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":2},{"collection":"clients","id":"C-4","baseRev":1,"rev":3}]}"#),
                            (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        XCTAssertFalse(StaleMac.posted[0].contains("\"C-4\""), "Nour was not in the batch")
        XCTAssertEqual(api.notKeptNames, ["Sara"], "a name the phone never sent is not said")
    }

    /// A Mac answering stale every time: the phone stops after the cap and
    /// says so. What was not named stays pending, to go again later.
    func testTheReBaseStopsAtTheCap() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = Array(repeating: (409, Self.stale409), count: 10)
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a send refused every time read as done")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.mac_stale_cap"))
        }
        XCTAssertEqual(StaleMac.posted.count, KhaytAPIClient.staleRoundsCap + 1, "bounded, not a loop")
        XCTAssertEqual(api.macRefused, L10n.tr("sync.mac_stale_cap"))
        XCTAssertGreaterThan(api.pendingCount, 0, "Omar's edit and Lina stay, to go again")
        XCTAssertEqual(try local("C-2")?["notes"], .string("phone"))
        XCTAssertNotNil(try local("C-3"))
        XCTAssertEqual(api.notKeptNames, ["Sara"], "named once, not once a round")
    }

    /// Review Dec 4: the names are one shop's. Another Mac paired (its
    /// identity differs) never shows them; unpairing clears them, and what is
    /// stored is the names alone.
    func testTheNamesAreOneShopsAndClearedWithIt() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, Self.stale409), (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        let identity = settings?.macIdentityKey ?? ""
        defer { settings?.macIdentityKey = identity }
        settings?.macIdentityKey = "shop-A"
        _ = try? await api.sendPendingChanges()
        XCTAssertEqual(UserDefaults.standard.stringArray(forKey: KhaytAPIClient.notKeptNamesKey), ["Sara"], "names only")
        XCTAssertEqual(api.notKeptOnMac, L10n.format("sync.mac_newer.named", "Sara"))
        settings?.macIdentityKey = "shop-B"
        XCTAssertEqual(api.notKeptOnMac, L10n.format("sync.mac_newer", api.notKeptCount), "another shop: no names")
        settings?.macIdentityKey = "shop-A"
        api.unpair()
        XCTAssertNil(api.notKeptOnMac)
        XCTAssertNil(UserDefaults.standard.stringArray(forKey: KhaytAPIClient.notKeptNamesKey)?.first)
    }

    /// What the Mac was sent, read back: each delta's and tombstone's base rev.
    private func bases(_ posted: String) -> (edits: [String: Double?], deletes: [String: Double?]) {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(posted.utf8)) else { return ([:], [:]) }
        func rev(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
        var edits: [String: Double?] = [:], deletes: [String: Double?] = [:]
        if case .array(let ds)? = o["deltas"] {
            for case .object(let d) in ds {
                if case .object(let r)? = d["record"], case .string(let id)? = r["id"] { edits[id] = rev(d["baseRev"]) }
            }
        }
        if case .array(let ts)? = o["tombstones"] {
            for case .object(let t) in ts { if case .string(let id)? = t["id"] { deletes[id] = rev(t["baseRev"]) } }
        }
        return (edits, deletes)
    }

    /// Review Dec 4 (#3014) item 1: the named record's HELD base rev goes, or
    /// every later edit of it would go at the old base and be refused for
    /// good; every other edit keeps the base it was made on.
    func testAfterAStaleRoundTheBasesAreRight() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, Self.stale409), (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        XCTAssertEqual(bases(StaleMac.posted.first ?? "").edits.count, 0, "nothing sent yet")
        _ = try? await api.sendPendingChanges()
        let first = bases(StaleMac.posted[0]).edits, resent = bases(StaleMac.posted[1]).edits
        XCTAssertEqual(first["C-1"], .some(1), "sent at the base it was edited on")
        XCTAssertNil(resent["C-1"] ?? nil, "not resent")
        XCTAssertEqual(resent["C-2"], .some(1), "Omar's edit keeps its own base")
        XCTAssertEqual(resent["C-3"], .some(nil), "a record created here has no base")
        // Every batch says the phone takes a 409 stale (#3017): the Mac
        // refuses stale only for a phone that does.
        for body in StaleMac.posted {
            guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)) else {
                return XCTFail("a body that is not an object")
            }
            XCTAssertEqual(o["handlesStale"], .bool(true))
        }
    }

    /// The held base outlives a send that fails (a success clears every held
    /// base, so only a failed resend shows it): a stale round, then the resend
    /// fails, then the person redoes Sara's change. It must go at the MAC'S
    /// rev, or it is refused for good.
    func testARedoneEditGoesAtTheMacsRevEvenAfterAFailedResend() async throws {
        try phoneWithEdits()
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, Self.stale409), (503, #"{"error":"busy"}"#)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 2)
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("redone") }
        StaleMac.replies = [(200, #"{"applied":3,"skipped":0,"removed":0,"dropped":0}"#)]
        _ = try await api.sendPendingChanges()
        let sent = bases(StaleMac.posted.last ?? "").edits
        XCTAssertEqual(sent["C-1"], .some(2), "based on the Mac's copy")
        XCTAssertEqual(sent["C-2"], .some(1), "Omar's edit still at its own base")
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// Item 2: a delete carries the base rev it deleted from, and a stale
    /// delete is a stale edit: the Mac's copy comes back, named.
    func testAStaleDeleteTakesTheMacsCopyBack() async throws {
        try phoneWithEdits()
        try book.edit(.test) { root in
            guard case .array(var rows)? = root["clients"] else { return }
            rows.removeAll { if case .object(let o) = $0 { return o["id"] == .string("C-1") }; return false }
            root["clients"] = .array(rows)
        }
        try macHolds([Self.client("C-1", "Sara", notes: "paid on the Mac", rev: 2),
                      Self.client("C-2", "Omar", notes: "blue", rev: 1)])
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"clients","id":"C-1","baseRev":1,"rev":2}]}"#),
                            (200, #"{"applied":2,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped delete must be said")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", "Sara"))
        }
        XCTAssertEqual(bases(StaleMac.posted[0]).deletes["C-1"], .some(1), "the delete names its base")
        XCTAssertEqual(try local("C-1")?["notes"], .string("paid on the Mac"), "the Mac's copy is back")
        XCTAssertNil(bases(StaleMac.posted[1]).deletes["C-1"] ?? nil, "the delete is not sent again")
        XCTAssertFalse(bases(StaleMac.posted[1]).deletes.keys.contains("C-1"))
        XCTAssertEqual(api.pendingCount, 0)
    }

    // MARK: - A job with no rev (#3607)

    /// The job as an old book holds it, and as the Mac holds it once paid there: its first rev.
    private static let noRev: [String: JSONValue] = [
        "id": .string("J-1"), "project": .string("Bracket"), "status": .string("printing"),
        "date": .string("2026-12-20"), "price": .number(100), "paidAmount": .number(0)]
    private static var paidOnTheMac: [String: JSONValue] {
        var o = noRev
        o["paidAmount"] = .number(100); o["rev"] = .number(1); o["updatedAt"] = .string("2026-12-24T09:00:00.000Z")
        return o
    }

    private func jobs() throws -> [String: JSONValue]? { ImportHold.row(try book.read(), "printLog/J-1") }

    /// The Mac's own check on the first send (`lib/sync.js staleDeltas`): J-1 is at rev 1 there, so
    /// any other base is refused, and a send with none is taken, as the real Mac takes it.
    private func theMacJudgesTheFirstSend() throws {
        let store: [String: JSONValue] = ["settings": .object(["currency": .string("SAR")]),
                                          "printLog": .array([.object(Self.paidOnTheMac)])]
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        StaleMac.whileSending = {
            let first = try? JSONDecoder().decode([String: JSONValue].self, from: Data((StaleMac.posted.first ?? "").utf8))
            var base: Double?
            for list in ["deltas", "tombstones"] {
                guard case .array(let rows)? = first?[list] else { continue }
                for case .object(let d) in rows { if case .number(let n)? = d["baseRev"] { base = n } }
            }
            guard let base, base != 1 else { return }
            StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":\#(Int(base)),"rev":1}]}"#)]
        }
    }

    private func sendIsRefusedAndTheMacsCopyTaken() async throws -> KhaytAPIClient {
        let api = client()
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a dropped change must be said")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.format("sync.mac_newer.named", "Bracket"))
        }
        XCTAssertEqual(try jobs()?["paidAmount"], .number(100), "the Mac's copy, payment and all")
        XCTAssertFalse(StaleMac.posted.dropFirst().contains { $0.contains("\"J-1\"") }, "it is not sent again")
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertEqual(api.notKeptNames, ["Bracket"])
        return api
    }

    func testAnEditToAJobWithNoRevIsSentFromRevZeroAndRefused() async throws {
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([.object(Self.noRev)])], scope: nil)
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("phone") }
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("phone, again") }
        try theMacJudgesTheFirstSend()
        _ = try await sendIsRefusedAndTheMacsCopyTaken()
        XCTAssertEqual(bases(StaleMac.posted[0]).edits["J-1"], .some(0), "the edit names its base")
        XCTAssertNil(try jobs()?["notes"], "the phone's edit is not in the Mac's copy")
    }

    /// A delete is taken whatever its rev, so without a base it removed the paid job.
    func testADeleteOfAJobWithNoRevIsSentFromRevZeroAndRefused() async throws {
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([.object(Self.noRev)])], scope: nil)
        try book.edit(.test) { root in root["printLog"] = .array([]) }
        XCTAssertNil(try jobs())
        try theMacJudgesTheFirstSend()
        _ = try await sendIsRefusedAndTheMacsCopyTaken()
        XCTAssertEqual(bases(StaleMac.posted[0]).deletes["J-1"], .some(0), "the delete names its base")
    }

    func testTheReplyIsReadSafely() {
        let ok = Data(Self.stale409.utf8)
        XCTAssertEqual(KhaytAPIClient.staleRecords(ok, status: 409),
                       [.init(key: "clients/C-1", gone: false), .init(key: "clients/C-3", gone: true)])
        XCTAssertNil(KhaytAPIClient.staleRecords(ok, status: 400))
        XCTAssertNil(KhaytAPIClient.staleRecords(Data(#"{"error":"idempotency_in_flight"}"#.utf8), status: 409))
        XCTAssertEqual(KhaytAPIClient.staleRecords(Data(#"{"error":"stale","stale":[{"id":"x"},7]}"#.utf8), status: 409), [])
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            XCTAssertFalse((table["sync.mac_stale_cap"] ?? "").isEmpty, lang)
            XCTAssertFalse((table["reversal.mac_changed"] ?? "").isEmpty, lang)
            for key in ["sync.mac_newer.named", "sync.deleted_on_mac"] {
                XCTAssertEqual(table[key]?.components(separatedBy: "%@").count, 2, "\(lang) \(key)")
            }
        }
    }
}

private struct Pull: Encodable {
    let whole: Bool
    let scope: BookScope.Taken
    let store: [String: JSONValue]
}

/// A Mac whose delta route answers from a queue, and records what it was sent.
final class StaleMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-stale.invalid"
    nonisolated(unsafe) static var store: Data?
    nonisolated(unsafe) static var replies: [(Int, String)] = []
    nonisolated(unsafe) static var posted: [String] = []
    /// Run as the delta route is answered: an edit made while a send is out.
    nonisolated(unsafe) static var whileSending: (() -> Void)?
    /// Run as the book is asked for: an edit made while it comes down.
    nonisolated(unsafe) static var whilePulling: (() -> Void)?
    /// What `GET /api/store/settings` answers, when set.
    nonisolated(unsafe) static var settingsBody: String?
    /// Whether `GET /api/status` answers, as on the shop's Wi-Fi.
    nonisolated(unsafe) static var up = false
    static func reset() { store = nil; replies = []; posted = []; whileSending = nil; whilePulling = nil; settingsBody = nil; up = false }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        var status = 404, body = Data(#"{"error":"Not found"}"#.utf8)
        let path = request.url?.path ?? ""
        if Self.up, path == "/api/status" {
            status = 200; body = Data("{}".utf8)
        } else if path == "/api/store/settings", let settings = Self.settingsBody {
            status = 200; body = Data(settings.utf8)
        } else if path == "/api/store", let store = Self.store {
            if let edit = Self.whilePulling { Self.whilePulling = nil; edit() }
            status = 200; body = store
        } else if path == "/api/store/deltas" {
            Self.posted.append(Self.bodyText(request))
            if let edit = Self.whileSending { Self.whileSending = nil; edit() }
            let (s, b) = Self.replies.isEmpty ? (200, #"{"applied":0,"skipped":0,"removed":0,"dropped":0}"#) : Self.replies.removeFirst()
            status = s; body = Data(b.utf8)
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func bodyText(_ request: URLRequest) -> String {
        if let d = request.httpBody { return String(decoding: d, as: UTF8.self) }
        guard let stream = request.httpBodyStream else { return "" }
        stream.open(); defer { stream.close() }
        var data = Data(), buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
        return String(decoding: data, as: UTF8.self)
    }
}

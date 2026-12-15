import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The Mac refuses an expense in a delta batch by its own rule (#87, 409
/// `refused`): a filed VAT period, a date that is not a day, settings lost.
/// It applies NOTHING of the batch. The phone never rebases a refused change:
/// a new expense leaves its outbox (the Mac never had it), an edit or delete
/// takes the Mac's copy; each is said by name with its reason; stale records
/// in the same answer are taken as for a stale 409; the rest goes again.
@MainActor
final class ExpenseRefused409Tests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "refused-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        CompanionBook.editsRefused = nil
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey, KhaytAPIClient.notSavedKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey, KhaytAPIClient.notSavedKey] { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        CompanionBook.editsRefused = nil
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

    private static let settingsQ3: JSONValue = .object([
        "enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
        "vatFiledPeriods": .array([.object(["period": .string("2026-Q3"), "filedAt": .string("2026-10-12T09:00:00.000Z")])]),
    ])

    private static func expense(_ id: String, _ date: String, amount: Double, note: String, rev: Double) -> JSONValue {
        .object(["id": .string(id), "date": .string(date), "category": .string("filament"), "amount": .number(amount),
                 "note": .string(note), "rev": .number(rev)])
    }

    private static let macShop: [String: JSONValue] = [
        "settings": settingsQ3,
        "expenses": .array([expense("E-Q3", "2026-08-10", amount: 100, note: "Spools", rev: 1)]),
        "clients": .array([.object(["id": .string("C-2"), "name": .string("Omar"), "notes": .string("blue"), "rev": .number(1)])]),
    ]

    private func macHolds(_ store: [String: JSONValue]) throws {
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(RefusedPull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func row(_ c: String, _ id: String) throws -> [String: JSONValue]? { ImportHold.row(try book.read(), c + "/" + id) }

    func testTheBodySaysThePhoneTakesARefusal() {
        let body = KhaytAPIClient.deltaBody(KhaytEngine.Outbox(deltas: [], tombstones: [], cursor: .null, settingsDiffer: false), baseRevs: [:])
        XCTAssertEqual(body["handlesRefused"], .bool(true))
        XCTAssertEqual(body["handlesStale"], .bool(true))
    }

    /// A new expense in a filed Q3: it leaves the phone (the Mac never had
    /// it), said by name and period; Omar's edit goes on the resend.
    func testARefusedNewExpenseLeavesThePhoneAndIsSaid() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-NEW"), "date": .string("2026-09-02"),
                                                               "category": .string("filament"), "amount": .number(40),
                                                               "note": .string("Late receipt")])
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
        try macHolds(Self.macShop)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-NEW","reason":"filed_period","period":"2026-Q3"}]}"#),
                            (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        // Told by what it held, so it can be entered again (Dev Hub).
        let said = L10n.format("expense.not_saved.filed_period", Money.text(40, nil) + " · 2026-09-02 · Late receipt",
                               "\u{2066}2026-Q3\u{2069}")
        // Said on the strip, not thrown once the rest has gone: a caller
        // flushing first (a void) does not stop over it (review finding 1).
        _ = try await api.sendPendingChanges()
        XCTAssertNil(try row("expenses", "E-NEW"), "removed from the phone's outbox")
        XCTAssertEqual(try row("clients", "C-2")?["notes"], .string("phone"))
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertFalse(StaleMac.posted.last?.contains("E-NEW") ?? true, "never sent again")
        XCTAssertTrue(StaleMac.posted.last?.contains("C-2") ?? false)
        XCTAssertEqual(api.notSavedOnMac, said)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The line stays until the person dismisses it: across a relaunch, and
    /// a later refusal adds to it rather than replacing it. Sign out drops it.
    func testTheRefusedLineStaysUntilDismissed() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-A"), "date": .string("2026-09-02"),
                                                               "category": .string("shipping"), "amount": .number(115), "note": .string("")])
        try macHolds(Self.macShop)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-A","reason":"filed_period","period":"2026-Q3"}]}"#)]
        let api = client()
        _ = try await api.sendPendingChanges()
        let first = try XCTUnwrap(api.notSavedOnMac)
        XCTAssertNotEqual(L10n.tr("exp.cat.shipping"), "exp.cat.shipping", "a real category name")
        XCTAssertTrue(first.contains(Money.text(115, nil)) && first.contains("2026-09-02") && first.contains(L10n.tr("exp.cat.shipping")),
                      "amount, day and what it was for: \(first)")
        // Relaunched: still said.
        XCTAssertEqual(client().notSavedOnMac, first)
        // A second refusal adds a line.
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-B"), "date": .string("2026-08-01"),
                                                               "category": .string("filament"), "amount": .number(20), "note": .string("Spool")])
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-B","reason":"filed_period","period":"2026-Q3"}]}"#)]
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(api.notSavedOnMac?.components(separatedBy: "\n").count, 2)
        XCTAssertTrue(api.notSavedOnMac?.hasPrefix(first) == true, "the first is not hidden")
        // Dismissed: gone, and gone after a relaunch.
        api.notSavedOnMac = nil
        XCTAssertNil(client().notSavedOnMac)
    }

    /// An edit and a delete of a Q3 expense: each takes the Mac's copy.
    func testARefusedEditOrDeleteTakesTheMacsCopy() async throws {
        for deleting in [false, true] {
            StaleMac.reset()
            try book.replace(with: Self.macShop, scope: nil)
            if deleting {
                // Removed through the book's writer, which records the tombstone.
                try book.edit(.test) { root in
                    guard case .array(let rows)? = root["expenses"] else { return }
                    root["expenses"] = .array(rows.filter { if case .object(let o) = $0 { return o["id"] != .string("E-Q3") }; return true })
                }
            } else {
                try book.updateRecord(.test, collection: "expenses", id: "E-Q3") { $0["amount"] = .number(250) }
            }
            try macHolds(Self.macShop)
            StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-Q3","reason":"filed_period","period":"2026-Q3"}]}"#)]
            let api = client()
            _ = try await api.sendPendingChanges()
            XCTAssertNotNil(api.notSavedOnMac)
            XCTAssertEqual(try row("expenses", "E-Q3")?["amount"], .number(100), deleting ? "delete undone" : "edit undone")
            XCTAssertFalse(ImportHold.tombstoned(try book.read(), "expenses/E-Q3"))
            XCTAssertNil(try book.baseRevs()["expenses/E-Q3"])
            await api.refreshPendingCount()
            XCTAssertEqual(api.pendingCount, 0, "nothing left to send")
        }
    }

    /// Refused and stale in one answer: both handled after one pull, the rest sent.
    func testRefusedAndStaleInOneAnswer() async throws {
        var shop = Self.macShop
        shop["clients"] = .array([.object(["id": .string("C-2"), "name": .string("Omar"), "notes": .string("blue"), "rev": .number(1)]),
                                  .object(["id": .string("C-3"), "name": .string("Lina"), "notes": .string("blue"), "rev": .number(1)])])
        try book.replace(with: shop, scope: nil)
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-NEW"), "date": .string("2026-09-02"),
                                                               "category": .string("filament"), "amount": .number(40), "note": .string("Late")])
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
        try book.updateRecord(.test, collection: "clients", id: "C-3") { $0["notes"] = .string("phone") }
        var mac = shop
        mac["clients"] = .array([.object(["id": .string("C-2"), "name": .string("Omar"), "notes": .string("paid on the Mac"), "rev": .number(2)]),
                                 .object(["id": .string("C-3"), "name": .string("Lina"), "notes": .string("blue"), "rev": .number(1)])])
        try macHolds(mac)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-NEW","reason":"filed_period","period":"2026-Q3"}],"stale":[{"collection":"clients","id":"C-2","baseRev":1,"rev":2}]}"#),
                            (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        do { _ = try await api.sendPendingChanges(); XCTFail("said") } catch {}
        XCTAssertNil(try row("expenses", "E-NEW"))
        XCTAssertEqual(try row("clients", "C-2")?["notes"], .string("paid on the Mac"), "stale: the Mac's copy")
        XCTAssertEqual(api.notKeptNames, ["Omar"])
        XCTAssertTrue(StaleMac.posted.last?.contains("C-3") ?? false, "the rest went")
        XCTAssertFalse(StaleMac.posted.last?.contains("E-NEW") ?? true)
    }

    /// A key the phone never sent is never touched, whatever the Mac names.
    func testAKeyNotSentIsNeverTouched() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
        try macHolds(Self.macShop)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-Q3","reason":"filed_period","period":"2026-Q3"}]}"#),
                            (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try row("expenses", "E-Q3")?["amount"], .number(100))
        XCTAssertNil(api.notSavedOnMac)
    }

    /// Re-edited while the send was out (the date fixed into Q4): the new
    /// edit is not the one refused. It stays, and goes on the resend (review finding 2).
    func testAnExpenseEditedAgainDuringTheSendKeepsTheNewEdit() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-NEW"), "date": .string("2026-09-02"),
                                                               "category": .string("filament"), "amount": .number(40), "note": .string("Late")])
        try macHolds(Self.macShop)
        let book = self.book!
        StaleMac.whileSending = { try? book.updateRecord(.test, collection: "expenses", id: "E-NEW") { $0["date"] = .string("2026-10-02") } }
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-NEW","reason":"filed_period","period":"2026-Q3"}]}"#),
                            (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
        let api = client()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try row("expenses", "E-NEW")?["date"], .string("2026-10-02"), "the fix is kept")
        XCTAssertNil(api.notSavedOnMac, "the edit refused is not the one there now")
        XCTAssertTrue(StaleMac.posted.last?.contains("2026-10-02") ?? false, "sent again, to be judged again")
    }

    /// A refusal naming anything but an expense is not one this phone acts
    /// on: the batch stays pending, nothing undone (review finding 3).
    func testARefusalOfANonExpenseUndoesNothing() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
        try macHolds(Self.macShop)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"clients","id":"C-2","reason":"filed_period"}]}"#)]
        let api = client()
        do { _ = try await api.sendPendingChanges(); XCTFail("not a refusal this phone takes") } catch {}
        XCTAssertEqual(try row("clients", "C-2")?["notes"], .string("phone"))
        XCTAssertNil(api.notSavedOnMac)
        await api.refreshPendingCount()
        XCTAssertEqual(api.pendingCount, 1, "kept pending")
        XCTAssertNil(KhaytAPIClient.refusedRecords(Data(#"{"error":"refused","refused":[{"collection":"clients","id":"C-2","reason":"x"}]}"#.utf8), status: 409))
    }

    /// Only filed_period and bad_date are final. A reason that may pass next
    /// time (settings lost, one this build does not know) keeps the expense:
    /// pending, held out of this round, said as waiting (Fable review of #3070).
    func testATransientRefusalKeepsTheExpensePending() async throws {
        for reason in ["settings_lost", "no_settings", "something_new"] {
            StaleMac.reset()
            try book.replace(with: Self.macShop, scope: nil)
            try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-W"), "date": .string("2026-11-02"),
                                                                   "category": .string("filament"), "amount": .number(30), "note": .string("Wait")])
            try book.updateRecord(.test, collection: "clients", id: "C-2") { $0["notes"] = .string("phone") }
            try macHolds(Self.macShop)
            StaleMac.replies = [(409, "{\"error\":\"refused\",\"refused\":[{\"collection\":\"expenses\",\"id\":\"E-W\",\"reason\":\"\(reason)\"}]}"),
                                (200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
            let api = client()
            _ = try await api.sendPendingChanges()
            XCTAssertNotNil(try row("expenses", "E-W"), "\(reason): kept")
            XCTAssertNil(api.notSavedOnMac, "\(reason): not a final no")
            XCTAssertEqual(api.waitingForMacCheck, 1, reason)
            XCTAssertFalse(StaleMac.posted.last?.contains("E-W") ?? true, "\(reason): held out of this round")
            XCTAssertTrue(StaleMac.posted.last?.contains("C-2") ?? false, "\(reason): the rest went")
            await api.refreshPendingCount()
            XCTAssertEqual(api.pendingCount, 1, "\(reason): still pending, for later")
            api.notSavedOnMac = nil
        }
    }

    /// The strip keeps the WHOLE record (the full note, VAT, receipt id), for
    /// "Copy details", and its lines belong to the Mac that refused them.
    func testTheFullRecordIsKeptAndTaggedWithItsMac() async throws {
        try book.replace(with: Self.macShop, scope: nil)
        let longNote = String(repeating: "Spools for the long Q3 run ", count: 4)
        try book.appendRecord(.test, collection: "expenses", record: ["id": .string("E-F"), "date": .string("2026-09-02"),
                                                               "category": .string("filament"), "amount": .number(115),
                                                               "vatAmount": .number(15), "receiptRef": .string("zatca:abc"),
                                                               "note": .string(longNote)])
        try macHolds(Self.macShop)
        StaleMac.replies = [(409, #"{"error":"refused","refused":[{"collection":"expenses","id":"E-F","reason":"filed_period","period":"2026-Q3"}]}"#)]
        let api = client()
        let was = settings?.macIdentityKey ?? ""
        defer { settings?.macIdentityKey = was }
        settings?.macIdentityKey = "mac-A"
        _ = try await api.sendPendingChanges()
        let details = api.notSavedDetails
        XCTAssertTrue(details.contains(longNote), "the full note")
        XCTAssertTrue(details.contains("zatca:abc") && details.contains("15") && details.contains("2026-09-02"))
        // Another Mac: not its lines.
        settings?.macIdentityKey = "mac-B"
        XCTAssertNil(api.notSavedOnMac)
        XCTAssertEqual(api.notSavedDetails, "")
        settings?.macIdentityKey = "mac-A"
        XCTAssertNotNil(api.notSavedOnMac)
    }

    /// Every 409 in the Mac's own fixture (#3061) reads as refusals.
    func testTheMacsFixtureRefusalsAreRead() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/expense-deltas-refused.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let cases)? = root["cases"] else { return XCTFail("fixture") }
        var read = 0
        for case .object(let c) in cases {
            guard case .object(let e)? = c["expect"], e["status"] == .number(409), let body = e["body"] else { continue }
            let data = try JSONEncoder().encode(body)
            let parsed = try XCTUnwrap(KhaytAPIClient.refusedRecords(data, status: 409))
            guard case .object(let b) = body, case .array(let named)? = b["refused"] else { continue }
            XCTAssertEqual(parsed.0.count, named.count)
            if case .array(let stale)? = b["stale"] { XCTAssertEqual(parsed.1.count, stale.count) }
            XCTAssertTrue(parsed.0.allSatisfy { $0.key.hasPrefix("expenses/") && !$0.reason.isEmpty })
            read += 1
        }
        XCTAssertGreaterThanOrEqual(read, 7)
    }
}

private struct RefusedPull: Encodable {
    let whole: Bool
    let scope: BookScope.Taken
    let store: [String: JSONValue]
}

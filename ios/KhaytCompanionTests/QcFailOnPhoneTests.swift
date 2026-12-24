import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Fail QC on the phone (Figma 531:3, QF·1–QF·6; Turki, Dec 16).
///
/// The write is KhaytCore's `QcFailureBook.record`, the Mac's own, on a copy
/// of this phone's book swapped in whole (`BookEdit(.qcFailure)`). A job in QC
/// is only failed, never cancelled; QC on, it is scrapped or reprinted; QC
/// off, it goes back to Pending IN THE SAME WRITE, so a move the gate refuses
/// writes nothing at all (Fable on #3421). A phone without the book writes
/// nothing and says so (QF·6).
@MainActor
final class QcFailOnPhoneTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "qcfail-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StepMac.reset()
        StepMac.unreachable = true
    }

    override func tearDownWithError() throws {
        StepMac.reset()
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    /// J-1 in QC on a 1000 g spool of PLA, its price on the part as a saved part has it; J-2 already Pending.
    private func shop(qc: Bool, requireInspector: Bool = false, pendingLimit: Int? = nil,
                      j1: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var settings: [String: JSONValue] = ["autoDeduct": .bool(true), "currency": .string("SAR"), "elecRate": .number(0.25),
                                             "qc": .object(["enabled": .bool(qc), "requireInspector": .bool(requireInspector)])]
        if let pendingLimit {
            settings["wipLimits"] = .object(["pending": .number(Double(pendingLimit))])
            settings["wipEnforceHardLimit"] = .bool(true)
        }
        var job: [String: JSONValue] = [
            "id": .string("J-1"), "status": .string("qc"), "project": .string("Cable clips"),
            "client": .string("Acme Studio"), "date": .string("2026-12-01"), "price": .number(164.04),
            "material": .string("PLA"), "machineId": .string("M-1"), "printTime": .number(3), "rev": .number(2),
            "parts": .array([.object(["filamentId": .string("S-1"), "printWeight": .number(40), "qty": .number(1),
                                      "spoolCost": .number(90), "spoolWeight": .number(1000), "baseCost": .number(30)])]),
        ]
        for (k, v) in j1 { job[k] = v }
        return [
            "settings": .object(settings),
            "printLog": .array([.object(job),
                                .object(["id": .string("J-2"), "status": .string("pending"), "project": .string("Lamp"),
                                         "price": .number(90), "rev": .number(1)])]),
            "inventory": .array([.object(["id": .string("S-1"), "material": .string("PLA"), "weight": .number(1000),
                                          "cost": .number(90), "rev": .number(1)])]),
            "machines": .array([.object(["id": .string("M-1"), "name": .string("Prusa"),
                                         "powerDraw": .number(120), "wearRate": .number(1.5)])]),
            "operators": .array([
                .object(["id": .string("OP-1"), "name": .string("Sara"), "role": .string("QC")]),
                .object(["id": .string("OP-2"), "name": .string("Old"), "active": .bool(false)]),
            ]),
            "consumables": .array([]), "clients": .array([]), "wasteLog": .array([]),
        ]
    }

    private func client(byCode: Bool = false) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.host = StepMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = byCode; s.deviceRole = byCode ? "manager" : nil
        let api = KhaytAPIClient(settings: s, protocols: [StepMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func rows(_ collection: String) throws -> [[String: JSONValue]] {
        guard case .array(let a)? = try book.read()[collection] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    private func job(_ id: String) throws -> [String: JSONValue] { try rows("printLog").first { $0["id"] == .string(id) } ?? [:] }

    private var form: QcFailPhone.Form {
        var f = QcFailPhone.Form()
        f.failureType = "layer_shift"; f.severity = "minor"; f.reason = "Shifted at layer 112"; f.grams = 38
        f.inspector = "OP-1"
        return f
    }

    // MARK: - What the sheet opens on

    func testTheSheetReadsTheShopsQcSettingsAndActiveStaff() throws {
        try book.replace(with: shop(qc: true, requireInspector: true), scope: nil)
        let state = try XCTUnwrap(client().qcFailState(orderId: "J-1"))
        XCTAssertTrue(state.reprintFlow)
        XCTAssertEqual(state.inspectors.map(\.id), ["OP-1"], "an inactive operator is not offered")
        XCTAssertEqual(state.price, 164.04)
        XCTAssertTrue(state.inspectorMissing(""), "required, nobody chosen: nothing may be written (QF·3)")
        XCTAssertFalse(state.inspectorMissing("OP-1"))
    }

    func testTheJobsPriceIsInItsOwnCurrencyAndTheCostInTheShops() throws {
        try book.replace(with: shop(qc: true, j1: ["currency": .string("USD")]), scope: nil)
        let state = try XCTUnwrap(client().qcFailState(orderId: "J-1"))
        XCTAssertEqual(state.priceCurrency, "USD")
        XCTAssertEqual(state.currency, "SAR", "the true cost is the shop's money")
    }

    func testAPhoneWithoutTheBookOffersNoSheetAndWritesNothing() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let api = client(byCode: true)
        XCTAssertFalse(api.mayFailQc)
        XCTAssertNil(api.qcFailState(orderId: "J-1"))
        let before = try book.read()
        do {
            _ = try await api.recordQcFailure(orderId: "J-1", form: form, next: .scrap)
            XCTFail("a phone without the book wrote a QC failure")
        } catch {}
        XCTAssertEqual(try book.read(), before)
    }

    // MARK: - The write

    func testScrapWritesTheFailureTheWasteRowAndTheShelfInOneEdit() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let api = client()
        _ = try await api.recordQcFailure(orderId: "J-1", form: form, next: .scrap)
        let j = try job("J-1")
        XCTAssertEqual(j["status"], .string("qc"), "scrapped stays in QC as a scrapped record")
        XCTAssertEqual(j["scrapped"], .bool(true))
        XCTAssertEqual(j["qcStatus"], .string("fail"))
        let waste = try XCTUnwrap(try rows("wasteLog").first)
        XCTAssertEqual(waste["failureType"], .string("layer_shift"))
        XCTAssertEqual(waste["weight"], .number(38))
        XCTAssertNotNil(waste["costFull"], "the true cost is on the row")
        XCTAssertEqual(try rows("inventory").first?["weight"], .number(962), "the 38 g came off the shelf")
        XCTAssertEqual(EditJournal.read(book).last?.kind, BookEdit.Kind.qcFailure.rawValue)
        // L5: the severity chosen is the defect's, not a default.
        guard case .array(let defects)? = j["defects"], case .object(let d)? = defects.last else {
            return XCTFail("no defect recorded")
        }
        XCTAssertEqual(d["severity"], .string("minor"))
    }

    // MARK: - Fable on #3433

    /// M1: no severity, nothing written; the write checks it, not only the sheet.
    func testNoSeverityWritesNothing() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let before = try book.read()
        var f = form; f.severity = ""
        XCTAssertEqual(QcFailPhone.Form().severity, "", "the sheet opens with none chosen")
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: f, next: .scrap)
            XCTFail("a failure with no severity was written")
        } catch { XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.severity_required")) }
        XCTAssertEqual(try book.read(), before)
    }

    /// M2: the shop's QC setting and its inspector rule are read off the book
    /// being written, not the sheet's copy from when it opened.
    func testTheWriteReadsQcSettingsFromTheBookItWrites() async throws {
        // Reprints turned OFF since the sheet offered Scrap.
        try book.replace(with: shop(qc: false), scope: nil)
        var before = try book.read()
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: .scrap)
            XCTFail("a scrap was written on a shop with QC reprints off")
        } catch { XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.settings_changed")) }
        XCTAssertEqual(try book.read(), before)
        // Reprints turned ON since the sheet offered "back to Pending".
        try book.replace(with: shop(qc: true), scope: nil)
        before = try book.read()
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: nil)
            XCTFail("a move to Pending was written on a shop with QC reprints on")
        } catch { XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.settings_changed")) }
        XCTAssertEqual(try book.read(), before)
        // An inspector required since: enforced in the write.
        try book.replace(with: shop(qc: true, requireInspector: true), scope: nil)
        before = try book.read()
        var f = form; f.inspector = ""
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: f, next: .scrap)
            XCTFail("written without the inspector the shop requires")
        } catch { XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.inspector_required")) }
        XCTAssertEqual(try book.read(), before)
    }

    /// M4: a swap that loses is read and done again from the book as it now
    /// is: one waste row and one deduction, never two. Five losses: nothing.
    func testALostSwapIsDoneOnceAndFiveLossesWriteNothing() async throws {
        defer { CompanionBook.swapLosesForTesting = nil }
        try book.replace(with: shop(qc: true), scope: nil)
        var losses = 1
        CompanionBook.swapLosesForTesting = { _ in
            guard losses > 0 else { return false }
            losses -= 1
            return true
        }
        _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: .scrap)
        XCTAssertEqual(try rows("wasteLog").count, 1)
        XCTAssertEqual(try rows("inventory").first?["weight"], .number(962), "38 g off once")

        try book.replace(with: shop(qc: true), scope: nil)
        let before = try book.read()
        CompanionBook.swapLosesForTesting = { _ in true }
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: .scrap)
            XCTFail("a swap that never lands was called written")
        } catch {}
        XCTAssertEqual(try book.read(), before, "no waste, no deduction, no half")
        XCTAssertGreaterThanOrEqual(KhaytAPIClient.stampTries, 1)
    }

    /// L2: a scrapped job offers no sheet, and the page says why.
    func testAScrappedJobOffersNoSheet() throws {
        try book.replace(with: shop(qc: true, j1: ["scrapped": .bool(true)]), scope: nil)
        let api = client()
        XCTAssertNil(api.qcFailState(orderId: "J-1"))
        XCTAssertEqual(api.qcFailRefusal(orderId: "J-1"), L10n.tr("qcfail.scrapped"))
    }

    /// L1: the move to Pending's notices come back for the page to show.
    func testTheMoveNoticesComeBack() async throws {
        try book.replace(with: shop(qc: false), scope: nil)
        let done = try await client().recordQcFailure(orderId: "J-1", form: form, next: nil)
        XCTAssertNil(done.reprintId)
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/OrderDetailPage.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("moveNotes = done.notes"), "the page shows them as any move's")
    }

    func testAReprintMadeHereTakesNoInvoiceNumber() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let settingsBefore = try book.read()["settings"]
        let id = try await client().recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "shop")).reprintId
        let reprint = try job(XCTUnwrap(id))
        XCTAssertEqual(reprint["reprintCost"], .string("shop"))
        XCTAssertEqual(reprint["reprintOf"], .string("J-1"))
        XCTAssertNil(reprint["jobNumber"], "no number taken: this phone's settings travel no outbox")
        XCTAssertEqual(try book.read()["settings"], settingsBefore, "no counter moved")
    }

    /// L5: who pays reaches the reprint. A billable one is charged (the
    /// shared rule prices it afresh from its parts, `lib/reprint.js` input):
    /// it carries none of the shop-paid stamps; a shop-paid one is free.
    func testWhoPaysReachesTheReprint() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let billableId = try await client().recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "billable")).reprintId
        let billable = try job(XCTUnwrap(billableId))
        XCTAssertEqual(billable["reprintCost"], .string("billable"))
        XCTAssertEqual(billable["reprintOf"], .string("J-1"))
        XCTAssertNil(billable["reprintNoCharge"], "a billable reprint is not marked free")
        XCTAssertNotEqual(billable["paymentStatus"], .string("paid"), "nor marked paid")

        try book.replace(with: shop(qc: true), scope: nil)
        let freeId = try await client().recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "shop")).reprintId
        let free = try job(XCTUnwrap(freeId))
        XCTAssertEqual(free["reprintNoCharge"], .bool(true))
        XCTAssertEqual(free["price"], .number(0))
    }

    // MARK: - A reprint the customer pays for, with a part that has no cost

    private func refuseBillable(_ api: KhaytAPIClient) async throws {
        let engine = try await XCTUnwrap(api.reader).sharedEngine()
        try await engine.madeUpReprintRefusal(true)
        addTeardownBlock { try await engine.madeUpReprintRefusal(false) }
    }

    func testThePartWithoutACostIsNamedBeforeAnythingIsWritten() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let before = try book.read()
        let api = client()
        let priced = await api.reprintUncosted(orderId: "J-1")
        XCTAssertEqual(priced, [], "a job whose parts have figures is not held back")
        try await refuseBillable(api)
        let named = await api.reprintUncosted(orderId: "J-1")
        XCTAssertEqual(named, ["Hook"])
        let gone = await api.reprintUncosted(orderId: "J-404")
        XCTAssertEqual(gone, [])
        XCTAssertEqual(try book.read(), before)
    }

    /// Not foreseen: the failure is saved all the same, the reprint is not
    /// made, and the page says so (Dev Hub, Dec 24).
    func testTheFailureIsSavedWhenItsReprintHasNoPrice() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let api = client()
        try await refuseBillable(api)
        let done = try await api.recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "billable"))
        XCTAssertNil(done.reprintId)
        XCTAssertEqual(done.uncosted, ["Hook"])
        XCTAssertTrue(try XCTUnwrap(done.unmade).contains("Hook"))
        XCTAssertEqual(try job("J-1")["scrapped"], .bool(true))
        XCTAssertEqual(try job("J-1")["qcStatus"], .string("fail"))
        XCTAssertEqual(try rows("wasteLog").count, 1)
        XCTAssertEqual(try rows("printLog").count, 2, "no reprint")
    }

    func testAReprintTheShopPaysForIsNeverHeldBack() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let api = client()
        try await refuseBillable(api)
        let done = try await api.recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "shop"))
        XCTAssertNotNil(done.reprintId)
        XCTAssertNil(done.unmade)
    }

    func testQcOffTheFailureAndTheMoveToPendingAreOneWrite() async throws {
        try book.replace(with: shop(qc: false), scope: nil)
        _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: nil)
        let j = try job("J-1")
        XCTAssertEqual(j["status"], .string("pending"))
        XCTAssertEqual(j["qcStatus"], .string("fail"))
        XCTAssertEqual(try rows("wasteLog").count, 1)
    }

    func testAMoveTheGateRefusesWritesNothingAndARetryAddsNoWaste() async throws {
        try book.replace(with: shop(qc: false, pendingLimit: 1), scope: nil)
        let before = try book.read()
        let api = client()
        for _ in 0..<2 {
            do {
                _ = try await api.recordQcFailure(orderId: "J-1", form: form, next: nil)
                XCTFail("the hard WIP limit should refuse the move to Pending")
            } catch {}
            XCTAssertEqual(try book.read(), before, "not the failure, not the waste, not the shelf")
        }
    }

    func testAScrappedJobIsRefusedInItsOwnWords() async throws {
        try book.replace(with: shop(qc: true, j1: ["scrapped": .bool(true)]), scope: nil)
        let before = try book.read()
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: .scrap)
            XCTFail("a scrapped job failed again")
        } catch {
            XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.scrapped"))
        }
        XCTAssertEqual(try book.read(), before)
    }

    func testAJobNoLongerInQcIsRefused() async throws {
        try book.replace(with: shop(qc: true, j1: ["status": .string("completed")]), scope: nil)
        do {
            _ = try await client().recordQcFailure(orderId: "J-1", form: form, next: .scrap)
            XCTFail("a completed job failed QC")
        } catch {
            XCTAssertEqual(ErrorWords.say(error), L10n.tr("qcfail.not_in_qc"))
        }
        XCTAssertTrue(try rows("wasteLog").isEmpty)
    }

    // MARK: - The cost the sheet shows

    func testThePreviewIsTheRowTheWriteBooksAndWritesNothing() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let api = client()
        let before = try book.read()
        let previewed = await api.previewQcFailure(orderId: "J-1", form: form)
        let preview = try XCTUnwrap(previewed)
        XCTAssertEqual(try book.read(), before, "a preview is never written")
        _ = try await api.recordQcFailure(orderId: "J-1", form: form, next: .scrap)
        let written = try XCTUnwrap(QcFailPhone.cost(of: .object(try XCTUnwrap(try rows("wasteLog").first))))
        XCTAssertEqual(preview, written)
        XCTAssertGreaterThan(preview.material, 0)
        XCTAssertGreaterThan(preview.machine, 0, "an inspected print ran to the end: its machine time counts")
    }
}

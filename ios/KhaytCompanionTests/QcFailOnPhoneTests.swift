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

    /// J-1 in QC on a 1000 g spool of PLA; J-2 already Pending.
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
                                      "baseCost": .number(30)])]),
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
    }

    func testAReprintMadeHereTakesNoInvoiceNumber() async throws {
        try book.replace(with: shop(qc: true), scope: nil)
        let settingsBefore = try book.read()["settings"]
        let id = try await client().recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "shop"))
        let reprint = try job(XCTUnwrap(id))
        XCTAssertEqual(reprint["reprintOf"], .string("J-1"))
        XCTAssertNil(reprint["jobNumber"], "no number taken: this phone's settings travel no outbox")
        XCTAssertEqual(try book.read()["settings"], settingsBefore, "no counter moved")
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

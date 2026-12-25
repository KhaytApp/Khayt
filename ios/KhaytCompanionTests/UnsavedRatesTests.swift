import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A part from before parts kept their rates: 65 g and 12 hours, with the spool's price and no
/// wear, power, electricity or labour. The phone's own Duplicate and Reprint costed it on its
/// filament alone, 5.20, and named nothing (Dev Hub, Dec 24). It is costed with a new job's rates,
/// 90.23, or refused by name. Never 5.20.
@MainActor
final class UnsavedRatesTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "rates-\(UUID().uuidString)", directoryHint: .isDirectory)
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

    private func shop(status: String) -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR"), "defaultMargin": .number(30), "qc": .object(["enabled": .bool(true)])]),
         "printLog": .array([.object([
            "id": .string("J-1"), "status": .string(status), "project": .string("Hooks"), "date": .string("2026-12-01"),
            "price": .number(105.58), "currency": .string("SAR"), "rev": .number(2),
            "parts": .array([.object([
                "id": .string("P1"), "name": .string("Hook"), "qty": .number(1), "filamentId": .string("S1"),
                "material": .string("PLA"), "printWeight": .number(65), "printTime": .number(12),
                "baseCost": .number(80), "spoolCost": .number(80), "spoolWeight": .number(1000)])]),
         ])]),
         "inventory": .array([.object(["id": .string("S1"), "material": .string("PLA"), "cost": .number(80),
                                       "spoolWeight": .number(1000), "weight": .number(800), "rev": .number(1)])]),
         "machines": .array([]), "operators": .array([]), "consumables": .array([]), "clients": .array([]), "wasteLog": .array([])]
    }

    private func job(_ id: String?) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where id != nil && o["id"] == .string(id!) { return o }
        return [:]
    }

    private func costsAsANewJob(_ made: [String: JSONValue], file: StaticString = #filePath, line: UInt = #line) {
        guard case .array(let parts)? = made["parts"], parts.count == 1, case .object(let part) = parts[0],
              case .number(let cost)? = part["baseCost"], case .number(let price)? = made["price"] else {
            return XCTFail("made without a cost or a price, and not refused: \(made)", file: file, line: line)
        }
        XCTAssertEqual(cost, 90.2264, accuracy: 0.005, "costed without the rates it does not say", file: file, line: line)
        XCTAssertGreaterThan(price, 90.22, "sold below what it costs", file: file, line: line)
    }

    func testDuplicate() async throws {
        try book.replace(with: shop(status: "completed"), scope: nil)
        let out = try await BookWriter(book: book).duplicate("J-1", body: Data(), engine: BookReader.appWideEngine())
        if out.status == 409 {
            guard case .object(let said) = out.body else { return XCTFail("a refusal with no body") }
            XCTAssertEqual(said["code"], .string("parts_uncosted"))
            XCTAssertEqual(said["parts"], .array([.string("Hook")]))
            return
        }
        XCTAssertEqual(out.status, 201)
        guard case .object(let made)? = out.order, case .string(let id)? = made["id"] else { return XCTFail("no copy") }
        costsAsANewJob(try job(id))
    }

    func testReprintTheCustomerPaysFor() async throws {
        try book.replace(with: shop(status: "qc"), scope: nil)
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StepMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StepMac.self], book: book)
        api.setCloudForTesting(nil)
        var form = QcFailPhone.Form()
        form.failureType = "layer_shift"; form.severity = "minor"; form.reason = "Shifted"; form.grams = 10
        let done = try await api.recordQcFailure(orderId: "J-1", form: form, next: .reprint(cost: "billable"))
        guard let id = done.reprintId else { return XCTAssertEqual(done.uncosted, ["Hook"], "refused by name") }
        costsAsANewJob(try job(id))
    }
}

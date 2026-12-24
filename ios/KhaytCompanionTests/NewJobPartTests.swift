import XCTest
import KhaytCore
@testable import KhaytCompanion

/// New job's one part: what is saved, what an older route is told, and when a price no longer fits.
final class NewJobPartTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_798_000_000)

    private func draft(_ part: NewOrderDraft.Part?, project: String = "Drone arm set", price: String = "84") -> NewOrderDraft {
        var d = NewOrderDraft()
        d.project = project; d.price = price; d.part = part
        return d
    }

    private func record(_ d: NewOrderDraft, settings: [String: JSONValue] = [:], clients: [JSONValue] = []) throws -> [String: JSONValue] {
        try BookWriter.orderRecord(from: d, settings: settings, machines: [], existing: [], clients: clients, now: now)
    }

    private func onlyPart(_ o: [String: JSONValue]) throws -> [String: JSONValue] {
        guard case .array(let parts)? = o["parts"], parts.count == 1, case .object(let p) = parts[0] else {
            throw NSError(domain: "parts", code: 0)
        }
        return p
    }

    func testTheRecordHoldsThePartAndTheTypedTotal() throws {
        let o = try record(draft(.init(name: " Drone arm ", qty: 4, material: "PETG Black", source: .library("PF-1"))))
        let p = try onlyPart(o)
        XCTAssertEqual(p["name"], .string("Drone arm"))
        XCTAssertEqual(p["qty"], .number(4))
        XCTAssertEqual(p["material"], .string("PETG Black"))
        XCTAssertEqual(p["printFileId"], .string("PF-1"))
        XCTAssertEqual(p["partStatus"], .string("pending"))
        guard case .string(let id)? = p["id"] else { return XCTFail("no id") }
        XCTAssertTrue(id.hasPrefix("PRT-"))
        for key in ["baseCost", "unitCost", "agreedPrice", "printWeight", "printTime"] { XCTAssertNil(p[key], "\(key): nobody gave one") }
        XCTAssertEqual(o["price"], .number(84), "the total for all four, never times four")
        XCTAssertEqual(o["material"], .string("PETG Black"))
        XCTAssertEqual(o["priceSource"], .string("override"))
        XCTAssertEqual(o["priceOverride"], .number(84))
        XCTAssertEqual(o["computedPrice"], .number(0))
        XCTAssertNil(o["priceToSet"])
        XCTAssertNil(PriceToSet.parts(o))
    }

    func testAnEmptyPriceIsStillToBeSetAndNamesThePart() throws {
        let o = try record(draft(.init(name: "Drone arm", qty: 4), price: ""))
        XCTAssertEqual(o["priceToSet"], .bool(true))
        XCTAssertNil(o["priceSource"])
        XCTAssertNil(o["priceOverride"])
        XCTAssertEqual(PriceToSet.parts(o), ["Drone arm"])
    }

    /// The typed price kept on the job is in the job's currency, as the price itself is.
    func testAnotherCurrencyConvertsBoth() throws {
        var d = draft(.init(name: "Drone arm", qty: 4), price: "80")
        d.clientId = "C1"
        let o = try record(d, settings: ["currency": .string("SAR"), "exchangeRates": .object(["EUR": .number(4)])],
                           clients: [.object(["id": .string("C1"), "name": .string("Acme"), "currency": .string("EUR")])])
        XCTAssertEqual(o["price"], .number(20))
        XCTAssertEqual(o["priceOverride"], .number(20))
        XCTAssertEqual(o["currency"], .string("EUR"))
    }

    func testAPartWithoutANameIsCalledAsTheJob() throws {
        let p = try onlyPart(try record(draft(.init(qty: 0, source: .file("arm.stl")))))
        XCTAssertEqual(p["name"], .string("Drone arm set"))
        XCTAssertEqual(p["qty"], .number(1))
        XCTAssertEqual(p["fileRef"], .string("arm.stl"))
        XCTAssertNil(p["printFileId"])
        XCTAssertNil(p["material"])
    }

    /// No part chosen: the job is saved exactly as before.
    func testNoPartIsNoPart() throws {
        let o = try record(draft(nil))
        XCTAssertEqual(o["parts"], .array([]))
        XCTAssertNil(o["priceSource"])
    }

    func testTheProjectFollowsThePartUntilItIsNamed() {
        var d = NewOrderDraft()
        d.setPart(.init(name: "", qty: 3))
        XCTAssertEqual(d.project, "")
        d.setPart(.init(name: "Lantern", qty: 1))
        XCTAssertEqual(d.project, "Lantern")
        d.setPart(.init(name: "Lantern", qty: 5))
        XCTAssertEqual(d.project, "Lantern × 5")
        d.setPart(.init(name: "Lamp", qty: 2))
        XCTAssertEqual(d.project, "Lamp × 2")
        d.project = "Garden set"
        d.setPart(.init(name: "Lamp", qty: 9))
        XCTAssertEqual(d.project, "Garden set")
        d.setPart(nil)
        XCTAssertEqual(d.project, "Garden set")
    }

    /// A computer's new-job route takes no parts: the job's note says what the project does not.
    func testWhatAnOlderRouteIsTold() {
        XCTAssertNil(draft(nil).partNote)
        XCTAssertEqual(draft(.init(name: "Drone arm", qty: 4)).partNote, "Drone arm × 4")
        XCTAssertNil(draft(.init(name: "Lantern", qty: 5), project: "Lantern × 5").partNote)
        XCTAssertNil(draft(.init(qty: 1)).partNote)
        XCTAssertEqual(draft(.init(qty: 2)).partNote, "Drone arm set × 2")
    }

    @MainActor
    func testAPriceWorkedOutForAnotherCountOrPartIsEmptied() {
        let came = draft(.init(name: "Lantern", qty: 5, source: .library("L")), price: "50.00")
        func price(_ now: String, _ part: NewOrderDraft.Part?) -> String { NewOrderSheet.price(now, for: part, cameFor: came) }
        XCTAssertEqual(price("50.00", came.part), "50.00")
        XCTAssertEqual(price("50.00", .init(name: "Lantern", qty: 4, source: .library("L"))), "")
        XCTAssertEqual(price("50.00", .init(name: "Lamp", qty: 5, source: .library("X"))), "")
        XCTAssertEqual(price("60", .init(name: "Lantern", qty: 4, source: .library("L"))), "60", "typed by the owner")
        XCTAssertEqual(NewOrderSheet.price("50", for: .init(qty: 4), cameFor: nil), "50")
        // The catalogue's part has a name and no library model: another part is not at its price.
        let catalogue = draft(.init(name: "Lantern", qty: 4), price: "50.00")
        XCTAssertEqual(NewOrderSheet.price("50.00", for: .init(name: "Dragon", qty: 4, source: .library("D")), cameFor: catalogue), "")
        XCTAssertEqual(NewOrderSheet.price("50.00", for: .init(name: "Lantern", qty: 4, material: "PLA"), cameFor: catalogue), "50.00")
        XCTAssertEqual(NewOrderSheet.price("50.00", for: nil, cameFor: catalogue), "")
        // The calculator prices a count, and the part is named afterwards.
        let calculated = draft(.init(qty: 5, material: "PLA"), price: "50.00")
        XCTAssertEqual(NewOrderSheet.price("50.00", for: .init(name: "Lamp", qty: 5, source: .library("X")), cameFor: calculated), "50.00")
        XCTAssertEqual(NewOrderSheet.price("50.00", for: .init(qty: 6), cameFor: calculated), "")
    }

    func testHowManyIsSaidOnce() {
        func order(_ project: String) -> QueueOrder {
            QueueOrder(id: "a", project: project, client: nil, status: "pending", machine: nil, machineId: nil, dueDate: nil, priority: nil)
        }
        XCTAssertFalse(JobRow.subtitle(order("Lantern × 5"), quantity: 5, hidesClients: true).contains("×"))
        XCTAssertTrue(JobRow.subtitle(order("Lantern"), quantity: 5, hidesClients: true).contains("×5"))
        XCTAssertTrue(JobRow.subtitle(order("Lantern × 5"), quantity: 9, hidesClients: true).contains("×9"))
    }

    func testTheLineUnderThePriceCountsThePieces() {
        defer { L10n.setLanguage(.system) }
        L10n.setLanguage(.en)
        XCTAssertEqual(L10n.count("order.new.price.all", 4), "For all 4 pieces")
        L10n.setLanguage(.ar)
        XCTAssertEqual(L10n.count("order.new.price.all", 2), "السعر للقطعتين معًا")
        let few = L10n.count("order.new.price.all", 4), many = L10n.count("order.new.price.all", 11)
        XCTAssertTrue(few.contains("قطع معًا"), few)
        XCTAssertTrue(many.contains("قطعة معًا"), many)
    }
}

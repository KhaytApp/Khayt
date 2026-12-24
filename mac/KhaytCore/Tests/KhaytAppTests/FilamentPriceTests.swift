import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A spool the book has no price for: said by name, never counted as free.
extension LibraryEditPerfTests {
    private static func spoolBook(mode: String? = nil) -> [String: JSONValue] {
        var root = PerfBook.synthesize(models: 1)
        var settings: [String: JSONValue] = ["currency": .string("SAR"), "defaultMargin": .number(30)]
        if let mode { settings["mode"] = .string(mode) }
        root["settings"] = .object(settings)
        root["inventory"] = .array([
            .object(["id": .string("BARE"), "material": .string("PETG grey"), "spoolWeight": .number(1000)]),
            .object(["id": .string("PAID"), "material": .string("PLA red"), "cost": .number(90), "spoolWeight": .number(1000)])])
        func product(_ id: String, _ more: [String: JSONValue]) -> JSONValue {
            .object(["id": .string(id), "nameEn": .string(id), "parts": .array([.object([
                "id": .string(id + "-1"), "name": .string("Shade"), "qty": .number(1), "printWeight": .number(50),
                "printTime": .number(3), "filamentId": .string("BARE")])])].merging(more) { $1 })
        }
        root["products"] = .array([product("Lamp", [:]), product("Typed", ["priceOverride": .number(50)])])
        return root
    }

    @Test("a new part on a spool without a price has no known cost, and the message names the spool")
    func filament_namesTheSpool() async throws {
        try await withPerfBook(Self.spoolBook()) { shop, _ in
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "50", raw: [:]) == ["PETG grey"])
            #expect(shop.spoolsWithoutPrice(spoolId: "PAID", grams: "50", raw: [:]).isEmpty)
            #expect(shop.spoolsWithoutPrice(spoolId: nil, grams: "50", raw: [:]).isEmpty)
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "", raw: [:]).isEmpty)
            // A 0 saved for that spool was typed: free filament.
            let free: [String: JSONValue] = ["filamentId": .string("BARE"), "spoolCost": .number(0)]
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "50", raw: free).isEmpty)
            // A price said for another spool is not this one's.
            let other: [String: JSONValue] = ["filamentId": .string("PAID"), "spoolCost": .number(90)]
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "50", raw: other) == ["PETG grey"])
            let grey = Shop.PartWithoutCost(name: "Shade", spools: ["PETG grey", "PETG grey"])
            let said = shop.noCostText([grey])
            #expect(said.contains("PETG grey") && said.contains("Shade") && !said.contains("{"))
            #expect(said.components(separatedBy: "PETG grey").count == 2, "each spool once")
            var draft = NewJobSheet.Draft()
            draft.name = "Shade"; draft.spoolId = "BARE"; draft.grams = "50"; draft.hours = "3"
            let rows = Shop.partRows([draft], spools: shop.spools, reclaimsTax: false, unnamed: "A part")
            guard case .object(let part)? = rows.first else { Issue.record("no part"); return }
            #expect(part["filamentId"] == .string("BARE") && part["spoolCost"] == nil && part["spoolWeight"] == nil)
        }
    }

    @Test("a part with a weight and no spool has no known cost either, in its own sentence")
    func filament_noSpoolChosen() async throws {
        try await withPerfBook(Self.spoolBook()) { shop, _ in
            #expect(shop.lacksFilamentPrice(spoolId: nil, grams: "50", raw: [:]))
            #expect(!shop.lacksFilamentPrice(spoolId: "PAID", grams: "50", raw: [:]))
            #expect(!shop.lacksFilamentPrice(spoolId: nil, grams: "", raw: [:]), "print time alone costs what it costs")
            #expect(!shop.lacksFilamentPrice(spoolId: nil, grams: "50", raw: ["spoolCost": .number(80)]), "the part says it")
            #expect(!shop.lacksFilamentPrice(spoolId: nil, grams: "50", raw: ["spoolCost": .number(0)]), "typed as free")
            let none = shop.withoutCost("Lid", spoolId: nil, grams: "50", raw: [:])
            #expect(none.noSpool && none.spools.isEmpty)
            let both = shop.noCostText([none, shop.withoutCost("Shade", spoolId: "BARE", grams: "50", raw: [:])])
            #expect(both.contains("Lid") && both.contains("Shade") && both.contains("PETG grey") && !both.contains("{"))
            #expect(both.contains(shop.noCostText([none])), "the two causes, a sentence each")
            // The Job window names it, unless a price is typed for the job.
            var added = JobSheet.PartDraft(id: "new-1")
            added.name = "Lid"; added.grams = "50"; added.hours = "1"
            let waits = await shop.costedPartsForSave("none", drafts: [added])
            #expect(waits.notCosted == ["Lid"] && waits.why == shop.noCostText([none]))
            let stands = await shop.costedPartsForSave("none", drafts: [added], priceTyped: true)
            let part = stands.parts.first.flatMap(Shop.asObject)
            #expect(stands.notCosted.isEmpty && part != nil && part?["baseCost"] == nil && part?["unitCost"] == nil)
        }
    }

    /// Dev Hub, Dec 24: 92 with 12 tax, 1000 g, 20 g of it as the second colour.
    @Test("the calculator's second colour: without the tax a shop gets back, whatever is left on the spool")
    func filament_secondColour() async throws {
        for left in [1000.0, 50] {
            for (vat, want) in [(true, 1.6), (false, 1.84)] {
                var root = Self.spoolBook()
                var settings = Shop.asObject(root["settings"] ?? .null) ?? [:]
                settings["enableVat"] = .bool(vat); settings["vatRate"] = .number(15)
                root["settings"] = .object(settings)
                func spool(_ id: String, _ cost: Double, _ tax: Double) -> JSONValue {
                    .object(["id": .string(id), "material": .string("PLA"), "cost": .number(cost), "vatAmount": .number(tax),
                             "weight": .number(left), "spoolWeight": .number(1000)])
                }
                root["inventory"] = .array([spool("ONE", 50, 0), spool("TWO", 92, 12)])
                try await withPerfBook(root) { shop, _ in
                    #expect(shop.reclaimsTax == vat)
                    let model = CalculatorModel()
                    model.lines = [.init(spoolId: "ONE", grams: "100"), .init(spoolId: "TWO", grams: "20")]
                    let part = Shop.asObject(model.partInput(shop)) ?? [:]
                    guard case .array(let colours)? = part["colours"], colours.count == 2 else {
                        Issue.record("not two colours"); return
                    }
                    let cost = Shop.plainNumber(Shop.asObject(colours[1])?["cost"]) ?? 0
                    #expect(abs(cost - want) < 1e-9, "tax back \(vat), \(left) g left: \(cost)")
                }
            }
        }
    }

    @Test("the catalogue says a product's filament has no price, unless its price was typed")
    func filament_catalogueLine() async throws {
        try await withPerfBook(Self.spoolBook()) { shop, _ in
            #expect(shop.noFilamentPriceLine("Lamp")?.contains("Shade") == true)
            #expect(shop.noFilamentPriceLine("Typed") == nil)
            let lamp = try #require(await shop.productForEditing("Lamp"))
            let parts = await shop.jobFrom(lamp).parts
            #expect(!parts.contains { !$0.uncosted })
        }
    }

    @Test("a book that keeps no prices waits for none")
    func filament_hobbyBook() async throws {
        try await withPerfBook(Self.spoolBook(mode: "enthusiast")) { shop, _ in
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "50", raw: [:]).isEmpty)
            #expect(shop.noFilamentPriceLine("Lamp") == nil)
            #expect(!shop.lacksFilamentPrice(spoolId: nil, grams: "50", raw: [:]))
        }
    }
}

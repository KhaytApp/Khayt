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
            let said = shop.noCostText(["Shade"], spools: ["PETG grey", "PETG grey"])
            #expect(said.contains("PETG grey") && said.contains("Shade") && !said.contains("{"))
            var draft = NewJobSheet.Draft()
            draft.name = "Shade"; draft.spoolId = "BARE"; draft.grams = "50"; draft.hours = "3"
            let rows = Shop.partRows([draft], spools: shop.spools, reclaimsTax: false, unnamed: "A part")
            guard case .object(let part)? = rows.first else { Issue.record("no part"); return }
            #expect(part["filamentId"] == .string("BARE") && part["spoolCost"] == nil && part["spoolWeight"] == nil)
        }
    }

    @Test("the catalogue says a product's filament has no price, unless its price was typed")
    func filament_catalogueLine() async throws {
        try await withPerfBook(Self.spoolBook()) { shop, _ in
            #expect(shop.noFilamentPriceLine("Lamp")?.contains("Shade") == true)
            #expect(shop.noFilamentPriceLine("Typed") == nil)
            let lamp = try #require(shop.products.first { $0.id == "Lamp" })
            #expect(await shop.jobFrom(lamp).parts.allSatisfy(\.uncosted))
        }
    }

    @Test("a book that keeps no prices waits for none")
    func filament_hobbyBook() async throws {
        try await withPerfBook(Self.spoolBook(mode: "enthusiast")) { shop, _ in
            #expect(shop.spoolsWithoutPrice(spoolId: "BARE", grams: "50", raw: [:]).isEmpty)
            #expect(shop.noFilamentPriceLine("Lamp") == nil)
        }
    }
}

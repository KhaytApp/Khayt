import Foundation
import KhaytCore

/// A spool the book has no price for (`lib/print-rates.js` `unpricedSpools`): a part made with it has
/// no known cost, and the message names the SPOOL, so its price is typed once in Inventory.
extension Shop {

    /// Does this book sell? Bed Ready's own mode does not (`lib/feature-tiers.js` `showsBusiness`): a
    /// part there needs no price, so nothing waits for one.
    var keepsPrices: Bool { settingsDict["mode"] != .string("enthusiast") }

    /// The spools that leave a part without a filament price, by name. None in a book that keeps no
    /// prices, and none when the part already says one for the same spool (a 0 included).
    func spoolsWithoutPrice(spoolId: String?, grams: String, raw: [String: JSONValue]) -> [String] {
        guard keepsPrices, let spoolId, (TypedNumber.parse(grams) ?? 0) > 0 else { return [] }
        var part = raw
        if Self.plainString(raw["filamentId"]) != spoolId {
            part["filamentId"] = .string(spoolId)
            for key in ["spoolCost", "colours", "colourLines"] { part[key] = nil }
        }
        return PrintRates.unpricedSpools([.object(part)], inventory: inventoryRows, settings: settingsDict)
    }

    func spoolsWithoutPrice(_ draft: NewJobSheet.Draft) -> [String] {
        spoolsWithoutPrice(spoolId: draft.spoolId, grams: draft.grams, raw: draft.raw)
    }

    /// Why there is no price: the parts, and the spools without a price when they are the reason.
    func noCostText(_ parts: [String], spools: [String]) -> String {
        let named = spools.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        return named.isEmpty
            ? words.callIt("calc.no_part_cost", ["parts": .string(parts.joined(separator: ", "))])
            : words.callIt("calc.spool_no_price", ["parts": .string(parts.joined(separator: ", ")),
                                                   "spools": .string(named.joined(separator: ", "))])
    }

    /// The catalogue's line for a product whose cost isn't known: a part's filament has no price. A
    /// price typed for the product needs none.
    func noFilamentPriceLine(_ productId: String) -> String? {
        guard keepsPrices, let row = productRows.first(where: { Self.recordId($0) == productId }),
              !PartFigures.typedPrice(row), case .array(let parts)? = Self.asObject(row)?["parts"] else { return nil }
        let names = PartFigures.withoutMaterialPrice(parts)
        return names.isEmpty ? nil : words.callIt("cat.no_material_price", ["parts": .string(names.joined(separator: ", "))])
    }

    /// The product sheet's: the spools to price when one was chosen, else the parts.
    func noFilamentPriceLine(parts: [JSONValue]) -> String? {
        guard keepsPrices else { return nil }
        let names = PartFigures.withoutMaterialPrice(parts)
        guard !names.isEmpty else { return nil }
        let spools = PrintRates.unpricedSpools(parts, inventory: inventoryRows, settings: settingsDict)
        return spools.isEmpty
            ? words.callIt("cat.no_material_price", ["parts": .string(names.joined(separator: ", "))])
            : noCostText(names, spools: spools)
    }

    /// May the job's parts be saved without a cost of their own? When its price is typed, now or
    /// before, or is still to be set.
    func standsWithoutCosts(_ id: Order.ID, _ fields: [String: JSONValue]) -> Bool {
        if let price = fields["price"], price != .null { return true }
        guard let row = orderRow(id), let o = Self.asObject(row) else { return false }
        return o["priceSource"] == .string("override") || o["priceToSet"] == .bool(true)
    }
}

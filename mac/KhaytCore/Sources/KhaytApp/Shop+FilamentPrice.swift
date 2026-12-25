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

    /// Does a part being costed lack a price for its filament? A spool without one, or none chosen at
    /// all (Dev Hub, Dec 24): its weight costs something nobody has said. `raw` is what it is costed with.
    func lacksFilamentPrice(spoolId: String?, grams: String, raw: [String: JSONValue]) -> Bool {
        guard keepsPrices, let weight = TypedNumber.parse(grams), weight > 0 else { return false }
        if !spoolsWithoutPrice(spoolId: spoolId, grams: grams, raw: raw).isEmpty { return true }
        var part = raw
        part["printWeight"] = .number(weight)
        if let spoolId, let row = inventoryRows.compactMap(Self.asObject).first(where: { $0["id"] == .string(spoolId) }) {
            part.merge(PrintRates.spoolPrice(row, settings: settingsDict)) { $1 }
        }
        return !PartFigures.withoutMaterialPrice([.object(part)]).isEmpty
    }

    func lacksFilamentPrice(_ draft: NewJobSheet.Draft) -> Bool {
        lacksFilamentPrice(spoolId: draft.spoolId, grams: draft.grams, raw: draft.raw)
    }

    /// A part with no known cost, and why: spools without a price, or no spool chosen.
    struct PartWithoutCost: Equatable, Sendable {
        var name: String
        var spools: [String] = []
        var noSpool = false
    }

    func withoutCost(_ name: String, spoolId: String?, grams: String, raw: [String: JSONValue]) -> PartWithoutCost {
        let named = spoolsWithoutPrice(spoolId: spoolId, grams: grams, raw: raw)
        return PartWithoutCost(name: name.isEmpty ? words.callIt("mac.a_part") : name, spools: named,
                               noSpool: named.isEmpty && lacksFilamentPrice(spoolId: spoolId, grams: grams, raw: raw))
    }

    /// Why there is no price, each cause in its own sentence with its own way out. `other` is the
    /// sentence for a part that lacks more than its filament's price.
    func noCostText(_ parts: [PartWithoutCost], other: String = "calc.no_part_cost") -> String {
        func names(_ of: [PartWithoutCost]) -> JSONValue { .string(of.map(\.name).joined(separator: ", ")) }
        let bySpool = parts.filter { !$0.spools.isEmpty }, noSpool = parts.filter(\.noSpool)
        let rest = parts.filter { $0.spools.isEmpty && !$0.noSpool }
        let spools = bySpool.flatMap(\.spools).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        return [bySpool.isEmpty ? nil : words.callIt("calc.spool_no_price", [
                    "parts": names(bySpool), "spools": .string(spools.joined(separator: ", "))]),
                noSpool.isEmpty ? nil : words.callIt("js.no_spool_price", ["parts": names(noSpool)]),
                rest.isEmpty ? nil : words.callIt(other, ["parts": names(rest)])]
            .compactMap { $0 }.joined(separator: " ")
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
            : words.callIt("calc.spool_no_price", ["parts": .string(names.joined(separator: ", ")),
                                                   "spools": .string(spools.joined(separator: ", "))])
    }

    /// May the job's parts be saved without a cost of their own? When its price is typed, now or
    /// before, or is still to be set.
    func standsWithoutCosts(_ id: Order.ID, _ fields: [String: JSONValue]) -> Bool {
        if let price = fields["price"], price != .null { return true }
        guard let row = orderRow(id), let o = Self.asObject(row) else { return false }
        return o["priceSource"] == .string("override") || PartFigures.priceNeeded(row) != nil
    }
}

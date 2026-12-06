import Foundation
import KhaytCore

extension InventorySpool {
    /// Low by the shared rule (`lib/inventory-units.js`, as the Mac and the
    /// desktop judge it; `ReorderRules.isLowStock`): what is left at or under
    /// the spool's reorder point, else the shop's threshold (grams), else the
    /// unit's default (200 g, 150 ml, 2 sheets). It was a fixed 200 g,
    /// whatever the spool's own reorder point said.
    ///
    /// Here, not in KhaytModels.swift: the iOS contract job compiles the
    /// models without KhaytCore.
    var isLowStock: Bool {
        var item: [String: JSONValue] = ["weight": .number(remainingGrams ?? 0)]
        if let reorderPoint { item["reorderPoint"] = .number(reorderPoint) }
        if let unit { item["unit"] = .string(unit) }
        var settings: [String: JSONValue] = [:]
        if let shopLowThreshold { settings["lowStockThreshold"] = .number(shopLowThreshold) }
        return ReorderRules.isLowStock(item, settings: settings)
    }
}

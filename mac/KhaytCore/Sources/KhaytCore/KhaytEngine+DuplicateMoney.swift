import Foundation

/// THE ONE PLACE a copy of a job reaches the money rules still in
/// JavaScript (Dev Hub, Dec 15: "keep the Swift↔engine seam to one
/// function, so the later money port swaps in one place"). Everything else
/// about a copy is `DuplicateJob`, in Swift.
extension KhaytEngine {

    /// `KhaytCalculatorCost.partTotalCost`: one part's cost as a LINE total
    /// (unit × qty), each part by its own mark (`orderLevelCosts`).
    public func partTotalCost(_ part: JSONValue, inventory: [JSONValue], settings: [String: JSONValue],
                              consumables: [JSONValue]) throws -> Double {
        try runtime.call2("KhaytCalculatorCost.partTotalCost(ARG0, { inventory: ARG1, settings: ARG2, consumables: ARG3 })",
                          [part, .array(inventory), .object(settings), .array(consumables)], as: Double.self)
    }

    /// The money a copy needs, from this engine: today's rate, a part's cost
    /// and `newOrder`. The Mac's ⌘D, its LAN route and the phone's offline
    /// path all take it from here.
    public nonisolated var duplicateMoney: DuplicateJob.Money {
        DuplicateJob.Money(
            inShopCurrency: { order, settings in try await self.inShopCurrency(order, settings: settings) },
            partTotalCost: { part, inventory, settings, consumables in
                try await self.partTotalCost(part, inventory: inventory, settings: settings, consumables: consumables)
            },
            newOrder: { input, book in
                try await self.newOrder(input, orders: book.orders, settings: book.settings, now: book.now,
                                        tokens: (tracking: book.tracking, quoteApproval: book.quoteApproval),
                                        consumables: book.consumables, clients: book.clients, idTag: book.idTag,
                                        offline: book.offline)
            })
    }
}

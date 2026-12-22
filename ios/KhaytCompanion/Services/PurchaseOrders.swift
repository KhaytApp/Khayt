import Foundation
import KhaytCore

/// Purchase orders on the phone (iPhone parity phase 5b, Figma 558:3): the
/// "On order" card on Inventory, Draft an order on a spool, Mark received, and
/// Close PO, as the Mac has them (`OnOrderCard`, `ReceiveSheet`, `Shop+Stock`).
///
/// ── WHAT THE PHONE DECIDES, WHICH IS NOTHING ─────────────────────────────
///
/// How much to order, what a gram costs, what a delivery does to the spool,
/// whether a different lot is a new spool, and the expense it books are all
/// `lib/purchase-orders.js`, `lib/reorder.js` and `lib/supplier-invoice.js`,
/// run through the shared engine. This finds the records, asks the rules, and
/// writes what comes back, whole, in one write: the order, the spool (or the
/// new lot's spool beside it), the consumable, the expense. The Mac folds them
/// as whole records (#3500), held to `test/fixtures/po-phone-write-vectors.json`.
///
/// Drafted, never sent: a purchase order is something a shop hands a supplier,
/// and an app that sent one because somebody pressed a button would have done
/// something on its behalf it cannot take back.

/// One order as the card and the sheet read it (the Mac's `PurchaseOrder`).
struct PhonePurchaseOrder: Identifiable, Hashable, Sendable {
    let id: String
    let itemId: String
    let itemName: String
    let supplierName: String
    let qty: Double
    let receivedSoFar: Double
    /// Empty or "g" for filament; the shelf's unit for a consumable.
    let unit: String
    let unitPrice: Double?
    let status: String
    let orderedAt: String
    let estimatedDelivery: String?

    var outstanding: Double { max(0, qty - receivedSoFar) }
    var isDraft: Bool { status == "draft" }

    init?(row: JSONValue) {
        guard case .object(let o) = row, case .string(let id)? = o["id"], !id.isEmpty else { return nil }
        func text(_ k: String) -> String? {
            if case .string(let s)? = o[k] { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
            return nil
        }
        func number(_ k: String) -> Double? {
            switch o[k] {
            case .number(let n)?: return n.isFinite ? n : nil
            case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces))
            default: return nil
            }
        }
        self.id = id
        self.itemId = text("itemId") ?? ""
        self.itemName = text("itemName").flatMap { $0.isEmpty ? nil : $0 } ?? id
        self.supplierName = text("supplierName") ?? ""
        self.qty = number("qty") ?? 0
        self.receivedSoFar = number("receivedSoFar") ?? 0
        self.unit = text("unit") ?? ""
        self.unitPrice = number("unitPrice")
        self.status = text("status") ?? "ordered"
        self.orderedAt = text("orderedAt") ?? ""
        let due = text("estimatedDelivery") ?? ""
        self.estimatedDelivery = due.isEmpty ? nil : due
    }

    /// The orders still to come, oldest first: the one waited on longest is
    /// the one to chase (the Mac's `openOrders`).
    static func open(in store: [String: JSONValue]) -> [PhonePurchaseOrder] {
        guard case .array(let rows)? = store["purchaseOrders"] else { return [] }
        return rows.compactMap(PhonePurchaseOrder.init(row:))
            .filter { $0.status != "received" }
            .sorted { a, b in a.orderedAt != b.orderedAt ? a.orderedAt < b.orderedAt : a.id < b.id }
    }
}

/// The writes, on a copy of the book. Each throws a `Refusal` before it changes
/// anything, so a refused one leaves the copy, and so the book, as it was.
enum PurchaseOrderBook {
    enum Refusal: Error, Equatable {
        /// The order (or the spool to draft from) is no longer in the book.
        case gone
        /// The spool or consumable the order restocks is gone (`po.item_gone`).
        case itemGone
        /// Nothing to receive: an amount of 0 or less.
        case noAmount
        /// The expense would fall in a filed VAT return, or the settings
        /// cannot say (`ExpenseRefusals.add`): nothing is received.
        case expense(ExpenseRefusals.Refusal)
        /// An id the Mac's routes cannot carry (Fable on #3500): `'` or `&`.
        case unsafeId
        /// Nothing is below its reorder point (`po.none_needed`).
        case nothingLow
    }

    /// The supplier's bill, as typed off the invoice.
    struct Bill: Hashable, Sendable {
        var number = ""
        var amount: Double = 0
        var day = ""
        /// Worth writing down: a number or an amount (the Mac's `isWorthRecording`).
        var isWorthRecording: Bool {
            !number.trimmingCharacters(in: .whitespaces).isEmpty || amount > 0
        }
    }

    /// The ids a write is made with: minted by the caller, fixed by the tests.
    struct Ids: Sendable {
        var expense: String
        var newSpool: String
        static func minted(now: Date = Date()) -> Ids {
            Ids(expense: BookWriter.lanId("EXP", now: now), newSpool: BookWriter.lanId("INV", now: now))
        }
    }

    /// An id the receive may carry. The Mac refuses a PO batch naming an id
    /// with `'` or `&` (Fable on #3500), so the phone never writes one.
    static func safeId(_ id: String) -> Bool { !id.isEmpty && !id.contains("'") && !id.contains("&") }

    static func rows(_ store: [String: JSONValue], _ collection: String) -> [JSONValue] {
        if case .array(let r)? = store[collection] { return r }
        return []
    }

    static func recordId(_ row: JSONValue) -> String? {
        if case .object(let o) = row, case .string(let id)? = o["id"] { return id }
        return nil
    }

    /// A record the rule handed back, stamped as this phone's edit: one rev
    /// past the copy it changed (`StoreWriter.stamp`). `fresh`: a record made
    /// here, which starts at rev 1 whatever it was cloned from (a new lot's
    /// spool carries the old roll's rev otherwise).
    static func stamped(_ row: JSONValue, fresh: Bool = false) -> JSONValue {
        guard case .object(var o) = row else { return row }
        if fresh { o.removeValue(forKey: "rev"); o.removeValue(forKey: "updatedAt") }
        StoreWriter.stamp(&o)
        return .object(o)
    }

    // MARK: - Draft

    /// Draft an order for one spool (or consumable): the rule's quantity and
    /// price, the supplier who quoted it. Put first in the list, rev 1.
    static func draft(_ root: inout [String: JSONValue], itemId: String, consumable: Bool,
                      engine: KhaytEngine, id: String, today: String) async throws {
        let shelf = rows(root, consumable ? "consumables" : "inventory")
        guard let item = shelf.first(where: { recordId($0) == itemId }) else { throw Refusal.gone }
        var ask: [String: JSONValue] = ["status": .string("draft")]
        var supplierName = ""
        if consumable {
            ask["kind"] = .string("consumable")
        } else {
            // No price rather than a price of nothing: a receipt against an
            // order with no price books no expense instead of one for zero.
            let price = try await engine.perGramPrice(item: item, suppliers: rows(root, "suppliers"))
            if price.perG > 0 { ask["unitPrice"] = .number(price.perG) }
            if let s = price.supplierId, !s.isEmpty { ask["supplierId"] = .string(s) }
            supplierName = price.supplierName
        }
        let drafted = try await engine.draftOrder(item: item, ask: ask, id: id, today: today,
                                                  supplierName: supplierName)
        place(&root, drafted)
    }

    /// A drafted order, first in the list, as a record made here.
    static func place(_ root: inout [String: JSONValue], _ drafted: JSONValue) {
        var orders = rows(root, "purchaseOrders")
        orders.insert(stamped(drafted, fresh: true), at: 0)
        root["purchaseOrders"] = .array(orders)
    }

    /// Draft one order for everything below its reorder point, in one write:
    /// the whole batch lands or none of it does (the Mac's `draftWhatIsLow`).
    /// Returns how many.
    static func draftWhatIsLow(_ root: inout [String: JSONValue], engine: KhaytEngine, now: Date,
                               today: String, id: () -> String) async throws -> Int {
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = root["settings"] { settings = s }
        let wanted = try await engine.needsOrdering(
            spools: rows(root, "inventory"), consumables: rows(root, "consumables"),
            orders: rows(root, "printLog"), purchaseOrders: rows(root, "purchaseOrders"),
            settings: settings, now: now)
        guard !wanted.isEmpty else { throw Refusal.nothingLow }
        var drafted = 0
        for want in wanted {
            let shelf = rows(root, want.consumable ? "consumables" : "inventory")
            guard let item = shelf.first(where: { recordId($0) == want.id }) else { continue }
            // The RULE's figure for how much to buy, which covers the days the
            // shop asked for, not the spool's own reorder quantity.
            var ask: [String: JSONValue] = ["status": .string("draft"), "qty": .number(want.quantity)]
            var supplierName = ""
            if want.consumable {
                ask["kind"] = .string("consumable")
            } else {
                let price = try await engine.perGramPrice(item: item, suppliers: rows(root, "suppliers"))
                if price.perG > 0 { ask["unitPrice"] = .number(price.perG) }
                if let s = price.supplierId, !s.isEmpty { ask["supplierId"] = .string(s) }
                supplierName = price.supplierName
            }
            place(&root, try await engine.draftOrder(item: item, ask: ask, id: id(), today: today,
                                                     supplierName: supplierName))
            drafted += 1
        }
        guard drafted > 0 else { throw Refusal.nothingLow }
        return drafted
    }

    // MARK: - Receive

    /// What a receive wrote, for the screen to say.
    struct Received: Equatable, Sendable {
        let complete: Bool
        let bookedExpense: Bool
    }

    /// Book goods in against an order: the Mac's `receiveGoods`, record for
    /// record. Refused whole, before anything is written, when the order or its
    /// item is gone, the amount is not above 0, an id could not travel, or the
    /// expense would fall in a filed VAT return.
    static func receive(_ root: inout [String: JSONValue], orderId: String, quantity: Double, notes: String,
                        lot: String, bill: Bill, engine: KhaytEngine, today: String, ids: Ids,
                        expenseLabel: String) async throws -> Received {
        guard quantity > 0, quantity.isFinite else { throw Refusal.noAmount }
        guard safeId(orderId) else { throw Refusal.unsafeId }
        var orders = rows(root, "purchaseOrders")
        guard let at = orders.firstIndex(where: { recordId($0) == orderId }) else { throw Refusal.gone }
        let order = orders[at]
        let consumable = try await engine.isConsumableOrder(order)
        var itemId = ""
        if case .object(let o) = order, case .string(let s)? = o["itemId"] { itemId = s }

        var shelf = rows(root, "inventory")
        var bits = rows(root, "consumables")
        let spoolAt = consumable ? nil : shelf.firstIndex { recordId($0) == itemId }
        let bitAt = consumable ? bits.firstIndex { recordId($0) == itemId } : nil
        // The spools an earlier part of a new lot went into: a second part
        // tops one of them up rather than making another.
        var into = Set<String>()
        if case .object(let o) = order, case .array(let made)? = o["receivedInto"] {
            for case .string(let x) in made { into.insert(x) }
        }
        let earlier = consumable || into.isEmpty ? [] : shelf.filter { recordId($0).map(into.contains) ?? false }

        let done = try await engine.receiveGoods(
            order: order, item: spoolAt.map { shelf[$0] }, consumable: bitAt.map { bits[$0] },
            quantity: quantity, notes: notes, today: today, expenseId: ids.expense,
            expenseLabel: expenseLabel, lot: lot, newSpoolId: ids.newSpool, receivedSpools: earlier)
        guard done.ok, let written = done.po else {
            throw done.reason == "no_item" ? Refusal.itemGone : done.reason == "no_quantity" ? Refusal.noAmount : Refusal.gone
        }
        // Every record this write names travels: none with an id the Mac refuses.
        for row in [done.item, done.newItem, done.consumable, done.expense].compactMap({ $0 }) {
            if let id = recordId(row), !safeId(id) { throw Refusal.unsafeId }
        }
        // The delivery's cost, dated today, is never booked into a filed VAT
        // return: refused whole, as the Mac's and the desktop's receive are.
        if let expense = done.expense, case .object(let e) = expense,
           let held = ExpenseRefusals.add(day: e["date"], settings: root["settings"]) {
            throw Refusal.expense(held)
        }

        var row = written
        // The bill, merged onto the row the receipt wrote, never replacing it.
        if bill.isWorthRecording, case .object(var o) = row {
            let record = try await engine.recordSupplierInvoice(on: written, number: bill.number,
                                                                amount: bill.amount, date: bill.day)
            for (k, v) in record.fields { o[k] = v }
            row = .object(o)
        }
        orders[at] = stamped(row)
        root["purchaseOrders"] = .array(orders)
        // By the returned spool's OWN id: a second part of a new lot lands on
        // the spool the first part made, not the one the order names.
        if let item = done.item, let i = shelf.firstIndex(where: { recordId($0) == recordId(item) }) {
            shelf[i] = stamped(item)
            root["inventory"] = .array(shelf)
        }
        // A different lot is its own spool, beside the one ordered for; the
        // old spool is left exactly as it was.
        if let fresh = done.newItem {
            shelf.insert(stamped(fresh, fresh: true), at: spoolAt.map { $0 + 1 } ?? shelf.endIndex)
            root["inventory"] = .array(shelf)
        }
        if let bitAt, let bit = done.consumable {
            bits[bitAt] = stamped(bit)
            root["consumables"] = .array(bits)
        }
        if let expense = done.expense {
            var spend = rows(root, "expenses")
            spend.append(stamped(expense, fresh: true))
            root["expenses"] = .array(spend)
        }
        return Received(complete: done.complete ?? false, bookedExpense: done.expense != nil)
    }

    /// The bill's verdict as the sheet shows it: "none", "matched" or
    /// "mismatch" (`lib/supplier-invoice.js`, the Mac's `billVerdict`).
    static func billVerdict(order: PhonePurchaseOrder, bill: Bill, engine: KhaytEngine) async -> String {
        guard bill.isWorthRecording else { return "none" }
        let row = JSONValue.object(["qty": .number(order.qty), "unitPrice": .number(order.unitPrice ?? 0),
                                    "status": .string(order.status)])
        guard let record = try? await engine.recordSupplierInvoice(on: row, number: bill.number,
                                                                   amount: bill.amount, date: bill.day) else { return "none" }
        return record.invoiceDiscrepancy ? "mismatch" : "matched"
    }

    /// What receiving `quantity` would book, as the sheet shows it before the
    /// tap: the amount on the expense the rule itself returns. 0 when it books
    /// none (no amount yet, no price on the order); nil when it cannot say.
    /// A stand-in shelf row: the expense does not depend on what is on the
    /// shelf, and nothing here is written.
    static func receiptCost(order: PhonePurchaseOrder, quantity: Double, engine: KhaytEngine) async -> Double? {
        guard quantity > 0, quantity.isFinite else { return 0 }
        let row = JSONValue.object(["id": .string(order.id), "qty": .number(order.qty),
                                    "unitPrice": .number(order.unitPrice ?? 0), "status": .string(order.status)])
        guard let done = try? await engine.receiveGoods(order: row, item: .object([:]), consumable: .object([:]),
                                                        quantity: quantity, notes: "", today: "", expenseId: "",
                                                        expenseLabel: ""), done.ok else { return nil }
        guard case .object(let expense)? = done.expense else { return 0 }
        guard case .number(let amount)? = expense["amount"] else { return nil }
        return amount
    }

    // MARK: - On the shop's Wi-Fi only

    /// The edits the cloud chain never carries (Dev Hub, Dec 20: every PO
    /// write is LAN-only in v1): every record a purchase-order edit wrote (its
    /// journal entry: the order, the spool or new lot, the consumable, the
    /// expense), and, should the journal not say, any order or PO expense
    /// that differs from the baseline. They stay pending until the Mac's own
    /// route takes them, where its gate (#3500) judges the batch whole.
    nonisolated static func lanOnlyKeys(local: [String: JSONValue], baseline: [String: JSONValue],
                                        journal: [EditJournal.Entry]) -> Set<String> {
        let kinds: Set<String> = [BookEdit.Kind.draftOrder.rawValue, BookEdit.Kind.closeOrder.rawValue,
                                  BookEdit.Kind.receiveGoods.rawValue]
        var keys = Set<String>()
        // Only while still waiting, and only as the PO edit wrote it: sent
        // (or refused and taken back) the record equals the baseline and is
        // released; edited since by anything else, it goes as that edit does.
        // So nothing a PO edit touched stays pending for ever (Dev Hub).
        let here = EditJournal.records(local), there = EditJournal.records(baseline)
        for entry in journal where kinds.contains(entry.kind) {
            for (key, print) in entry.after {
                let now = here[key]?.value
                guard now != there[key]?.value, now.map(EditJournal.fingerprint) == print else { continue }
                keys.insert(key)
            }
        }
        func changed(_ collection: String, _ pick: ([String: JSONValue]) -> Bool) {
            var was: [String: JSONValue] = [:]
            for row in rows(baseline, collection) { if let id = recordId(row) { was[id] = row } }
            for row in rows(local, collection) {
                guard case .object(let o) = row, pick(o), let id = recordId(row), was[id] != row else { continue }
                keys.insert(collection + "/" + id)
            }
        }
        changed("purchaseOrders") { _ in true }
        changed("expenses") { o in if case .string(let po)? = o["poId"], !po.isEmpty { return true }; return false }
        // And the spool, new lot or consumable a waiting order received into:
        // without its journal entry (an unreadable journal, an app killed
        // before the append) a receive's stock would otherwise go up the
        // chain while its order and expense wait for the Wi-Fi (week-52 review).
        var stock = Set<String>()
        for key in keys where key.hasPrefix("purchaseOrders/") {
            let id = String(key.dropFirst("purchaseOrders/".count))
            guard let row = rows(local, "purchaseOrders").first(where: { recordId($0) == id }),
                  case .object(let o) = row else { continue }
            if case .string(let item)? = o["itemId"], !item.isEmpty { stock.insert(item) }
            if case .array(let made)? = o["receivedInto"] {
                for case .string(let lot) in made where !lot.isEmpty { stock.insert(lot) }
            }
        }
        if !stock.isEmpty {
            changed("inventory") { o in if case .string(let id)? = o["id"] { return stock.contains(id) }; return false }
            changed("consumables") { o in if case .string(let id)? = o["id"] { return stock.contains(id) }; return false }
        }
        return keys
    }

    // MARK: - Close

    /// Close an order by hand: the goods are all in, whatever was counted.
    static func close(_ root: inout [String: JSONValue], orderId: String, engine: KhaytEngine,
                      today: String) async throws {
        guard safeId(orderId) else { throw Refusal.unsafeId }
        var orders = rows(root, "purchaseOrders")
        guard let at = orders.firstIndex(where: { recordId($0) == orderId }) else { throw Refusal.gone }
        orders[at] = stamped(try await engine.closeOrder(orders[at], today: today))
        root["purchaseOrders"] = .array(orders)
    }
}

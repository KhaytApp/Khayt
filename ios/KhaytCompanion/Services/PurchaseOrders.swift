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
            // A delivery that has not landed waits whole: a spool edited after
            // it is no longer as it wrote it, and gone up alone it would carry
            // grams of a delivery the phone may still take back (#3545 F3).
            if entry.kind == BookEdit.Kind.receiveGoods.rawValue, !landed(entry, baseline: baseline) {
                keys.formUnion(written(entry).filter { here[$0]?.value != there[$0]?.value })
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
        // And a job that drew from a delivery's spool: never without its stock.
        return grown(keys, in: journal.reduce(into: keys) { $0.formUnion($1.keys) }, journal: journal)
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

    // MARK: - A delivery is one edit

    /// What a receive wrote, record by record (not settings, not tombstones).
    private nonisolated static func written(_ entry: EditJournal.Entry) -> Set<String> {
        entry.keys.filter { !$0.hasPrefix("@") && !$0.hasPrefix("tombstones/") }
    }

    /// A delivery taken back: the order it was for, and what the person needs
    /// to enter it again (the expense, else the order as this phone had it).
    struct TakenBack: Equatable, Sendable {
        let entry: String
        let orderId: String
        let name: String
        let record: JSONValue?
        let keys: Set<String>
        /// Later edits on the same records that could not be kept, by name.
        var undone: [String] = []
    }

    /// `local` without the deliveries that no longer stand whole.
    ///
    /// A receive writes the order, the spool (or a new lot's) and the expense,
    /// and the sync folds record by record: one of them can take the Mac's
    /// copy (a 409 `stale`, `po_unchecked`, a pull whose copy is newer) while
    /// the others still wait. Sent like that, the order reads received and
    /// its cost is booked with no grams; or one delivery, received on the Mac
    /// too, is paid for twice. So a receive waits whole or comes back whole
    /// (review of Dec 22, H2).
    ///
    /// Split: some of its records still wait and some do not. Not split: one
    /// that LANDED (its new record, or its order as it wrote it, is upstream),
    /// whatever was edited since, and one with a record held for the owner.
    ///
    /// Only the receive is undone (#3545 F1). A record goes back to how it was
    /// before it when another edit already waited there, else to upstream's
    /// copy. An edit made since is kept when it changed nothing the receive
    /// wrote (a note, a shelf); one that did (a weighing, filament used) was
    /// made on grams that are not there, and is named in `undone`. An order
    /// upstream has never seen (drafted here) goes back to the draft, not
    /// away. Later receives on any of the same records come back with it,
    /// newest first. `noted`: the rev each waiting edit started from
    /// (`CompanionBook.baseRevs`).
    nonisolated static func takingBackSplitReceives(
        local: [String: JSONValue], baseline: [String: JSONValue], journal: [EditJournal.Entry], held: Set<String>,
        noted: [String: Double] = [:]
    ) -> (book: [String: JSONValue], taken: [TakenBack]) {
        var book = local, taken: [TakenBack] = []
        var live = journal.filter { $0.kind == BookEdit.Kind.receiveGoods.rawValue }.sorted { $0.seq < $1.seq }
        while let split = live.first(where: {
            isSplit($0, local: book, baseline: baseline, journal: journal, held: held)
        }) {
            var reach = written(split), back = [split]
            for entry in live where entry.seq > split.seq && !reach.isDisjoint(with: written(entry)) {
                reach.formUnion(written(entry)); back.append(entry)
            }
            for entry in back.reversed() {
                var back = takenBack(entry, from: book)
                for key in written(entry).sorted() {
                    // Upstream's copy already, or deleted here since: as it is.
                    guard let now = ImportHold.row(book, key), now != ImportHold.row(baseline, key) else { continue }
                    let (row, kept) = undone(key, now: now, by: entry, baseline: baseline, journal: journal, noted: noted)
                    let collection = String(key[..<(key.firstIndex(of: "/") ?? key.endIndex)])
                    var source: [String: JSONValue] = [collection: .array(row.map { [.object($0)] } ?? [])]
                    source["tombstones"] = baseline["tombstones"]
                    book = ImportHold.overlay(book, from: source, keys: [key])
                    // An expense goes with its delivery, and the strip keeps it.
                    // A finished job's grams are taken again (`DeductAgain`).
                    if !kept, collection != "expenses", !DeductAgain.willRedo(key, after: entry, journal) {
                        let id = String(key.dropFirst(collection.count + 1))
                        back.undone.append(collection == "purchaseOrders" ? back.name : BookReader.recordName(collection, now, id: id))
                    }
                }
                taken.append(back)
            }
            let gone = Set(back.map(\.id))
            live.removeAll { gone.contains($0.id) }
        }
        return (book, taken)
    }

    /// `key` without `entry`'s receive, and whether every other edit on it is
    /// kept. Nil: the receive made it, and it leaves.
    nonisolated static func undone(
        _ key: String, now: [String: JSONValue], by entry: EditJournal.Entry, baseline: [String: JSONValue],
        journal: [EditJournal.Entry], noted: [String: Double]
    ) -> (row: [String: JSONValue]?, kept: Bool) {
        func rev(_ row: [String: JSONValue]?) -> Double { if case .number(let n)? = row?["rev"] { return n }; return 0 }
        var was: [String: JSONValue]?
        if case .object(let o)? = entry.before[key]?.value { was = o }
        let theirs = ImportHold.row(baseline, key)
        // Another edit waited on it before the receive: every write moves the
        // rev on from the one the waiting edits started from.
        let without = theirs == nil || (was != nil && rev(was) > (noted[key] ?? rev(theirs))) ? was : theirs
        // As the receive wrote it, stamped again by a pull or not (#3545 R3).
        func asWritten(_ row: [String: JSONValue]) -> Bool {
            if let content = entry.content?[key] { return EditJournal.content(.object(row)) == content }
            return EditJournal.fingerprint(.object(row)) == (entry.after[key] ?? nil)
        }
        guard entry.wrote(key) != nil, !asWritten(now) else { return (without, true) }
        // Edited since. The next edit's own "before" is what the receive left.
        guard let without, let was,
              let next = journal.filter({ $0.seq > entry.seq && $0.before[key] != nil }).min(by: { $0.seq < $1.seq }),
              case .object(let left)? = next.before[key]?.value,
              asWritten(left) else { return (without, false) }
        let stamps: Set<String> = ["rev", "updatedAt"]
        let edited = Set(now.keys).union(left.keys).filter { !stamps.contains($0) && now[$0] != left[$0] }
        guard edited.allSatisfy({ left[$0] == was[$0] }) else { return (without, false) }
        var row = without
        for field in edited.union(stamps) { row[field] = now[field] }
        return (row, true)
    }

    /// Upstream has this receive: its new record (the expense, a new lot's
    /// spool), or the order as it wrote it, whatever was edited since.
    private nonisolated static func landed(_ entry: EditJournal.Entry, baseline: [String: JSONValue]) -> Bool {
        written(entry).contains { key in
            guard let theirs = ImportHold.row(baseline, key) else { return false }
            if entry.before[key]?.value == nil { return true }
            guard key.hasPrefix("purchaseOrders/"), let wrote = entry.after[key] ?? nil else { return false }
            return EditJournal.fingerprint(.object(theirs)) == wrote
        }
    }

    private nonisolated static func isSplit(_ entry: EditJournal.Entry, local: [String: JSONValue], baseline: [String: JSONValue],
                                            journal: [EditJournal.Entry], held: Set<String>) -> Bool {
        let keys = written(entry)
        guard keys.isDisjoint(with: held), !landed(entry, baseline: baseline) else { return false }
        var waits = false, settled = false
        for key in keys {
            let mine = ImportHold.row(local, key), theirs = ImportHold.row(baseline, key)
            // Made here and deleted here since: the person's own doing. The
            // journal says so, or the delete's tombstone once its entry is
            // gone (sent in an earlier batch). Nothing taken back leaves one.
            if entry.before[key]?.value == nil, mine == nil,
               ImportHold.tombstoned(local, key) || ImportHold.tombstoned(baseline, key) || journal.contains(where: { later in
                   // `before` names every record an edit touched; `after` leaves out the removed ones.
                   later.seq > entry.seq && later.before[key] != nil && (later.after[key] ?? nil) == nil
               }) { continue }
            if mine != nil, mine != theirs { waits = true } else { settled = true }
        }
        return waits && settled
    }

    private nonisolated static func takenBack(_ entry: EditJournal.Entry, from book: [String: JSONValue]) -> TakenBack {
        let keys = written(entry)
        func held(_ collection: String) -> JSONValue? {
            keys.filter { $0.hasPrefix(collection + "/") }.sorted().compactMap { ImportHold.row(book, $0) }.first.map(JSONValue.object)
        }
        let orderKey = keys.first { $0.hasPrefix("purchaseOrders/") }
        let order = held("purchaseOrders") ?? orderKey.flatMap { entry.before[$0]?.value }
        let id = orderKey.map { String($0.dropFirst("purchaseOrders/".count)) } ?? entry.subject ?? ""
        return TakenBack(entry: entry.id, orderId: id, name: order.flatMap(PhonePurchaseOrder.init(row:))?.itemName ?? id,
                         record: held("expenses") ?? order, keys: keys)
    }

    /// What waits for a later batch, so that no delivery is cut in two: with
    /// any of its records waiting, all of them wait. When that leaves nothing
    /// to send, the first change goes with its delivery and the rest waits.
    /// Empty: `keys` is one delivery, and cannot be cut.
    nonisolated static func waitingWhole(_ waiting: Set<String>, of keys: [String], journal: [EditJournal.Entry]) -> Set<String> {
        let all = Set(keys)
        let whole = grown(waiting, in: all, journal: journal)
        guard whole.isSuperset(of: all), let first = keys.first else { return whole }
        return all.subtracting(grown([first], in: all, journal: journal))
    }

    /// `start` with the rest, within `all`, of every edit it is part of: a
    /// delivery, or a job (or waste) with the stock it drew (`DeductAgain`).
    nonisolated static func grown(_ start: Set<String>, in all: Set<String>, journal: [EditJournal.Entry]) -> Set<String> {
        let edits = journal.filter { $0.kind == BookEdit.Kind.receiveGoods.rawValue || DeductAgain.draws($0) }
            .map { written($0).intersection(all) }.filter { $0.count > 1 }
        var out = start, grew = true
        while grew {
            grew = false
            for d in edits where !d.isDisjoint(with: out) && !d.isSubset(of: out) { out.formUnion(d); grew = true }
        }
        return out
    }
}

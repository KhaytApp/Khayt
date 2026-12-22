import Foundation
import KhaytCore

/// Purchase orders, written to this phone's book and sent with its other edits
/// (`PurchaseOrderBook` holds the rules; the Mac folds the records, #3500).
extension KhaytAPIClient {
    /// May this phone draft, receive or close an order? A phone that writes the
    /// book (owner, manager, operator), never a viewer, never the floor phone.
    var mayOrderStock: Bool {
        mayWriteBook && !settings.isFloorPhone && (book?.exists ?? false)
    }

    /// Whether the paired Mac takes purchase orders from a phone, as its last
    /// pull showed; nil when no pull from it has said. A Mac older than #3500
    /// (beta.47 and before) takes the grams and the expense of a delivery and
    /// drops the order, so the order still reads open and is received twice.
    /// The commit that made a Mac check the batch whole also made it send
    /// `purchaseOrders`, so its own scope is the sign. Kept apart from the
    /// book's scope, which a pull from Khayt Cloud also writes.
    var macTakesOrders: Bool? {
        guard let said = UserDefaults.standard.dictionary(forKey: Self.takesOrdersKey),
              said["mac"] as? String == ordersMac else { return nil }
        return said["takes"] as? Bool
    }
    nonisolated static let takesOrdersKey = "khayt.macTakesOrders"
    private var ordersMac: String { settings.macIdentityKey.isEmpty ? settings.host : settings.macIdentityKey }

    /// `scope`: what a pull from the paired Mac said it sent; nil, a computer
    /// that serves no book (Windows and Linux).
    func noteTakesOrders(_ scope: BookScope.Taken?) {
        guard !settings.isSampleShop else { return }
        UserDefaults.standard.set(["mac": ordersMac, "sentBook": scope != nil, "takes": scope?.collections["purchaseOrders"] != nil],
                                  forKey: Self.takesOrdersKey)
    }

    /// "Update Khayt there" only for a Mac, known by the book it sent: no
    /// Windows or Linux version takes them from a phone yet.
    var ordersNotTaken: String {
        let said = UserDefaults.standard.dictionary(forKey: Self.takesOrdersKey)
        let isMac = said?["mac"] as? String == ordersMac && said?["sentBook"] as? Bool == true
        return L10n.tr(isMac ? "po.old_mac" : "po.old_computer")
    }

    /// Why an order cannot be drafted or received now, in words; nil when it can.
    func ordersBlocked(onWifi: Bool, drafting: Bool = false) -> String? {
        if settings.isSampleShop { return nil }
        if macTakesOrders == false { return ordersNotTaken }
        return onWifi ? nil : L10n.tr(drafting ? "po.wifi.draft" : "po.wifi.receive")
    }

    /// The orders still to come, from the book. Empty without one.
    func openPurchaseOrders() async -> [PhonePurchaseOrder] {
        guard let book, book.exists, let store = try? await OffMain.run({ try book.read() }) else { return [] }
        return PhonePurchaseOrder.open(in: store)
    }

    /// Whether this order is counted in the shop's own unit (a consumable),
    /// the rule's reading; nil when it cannot say.
    func ordersAConsumable(_ order: PhonePurchaseOrder) async -> Bool? {
        guard let book, book.exists, let reader, let store = try? book.read(),
              let row = PurchaseOrderBook.rows(store, "purchaseOrders").first(where: {
                  PurchaseOrderBook.recordId($0) == order.id }),
              let engine = try? await reader.sharedEngine() else { return nil }
        return try? await engine.isConsumableOrder(row)
    }

    /// The bill's verdict for the sheet: "none", "matched" or "mismatch".
    func billVerdict(on order: PhonePurchaseOrder, bill: PurchaseOrderBook.Bill) async -> String {
        guard let reader, let engine = try? await reader.sharedEngine() else { return "none" }
        return await PurchaseOrderBook.billVerdict(order: order, bill: bill, engine: engine)
    }

    /// What receiving this much would cost, for the sheet; nil when the rule cannot say.
    func receiptCost(of order: PhonePurchaseOrder, quantity: Double) async -> Double? {
        guard let reader, let engine = try? await reader.sharedEngine() else { return nil }
        return await PurchaseOrderBook.receiptCost(order: order, quantity: quantity, engine: engine)
    }

    /// Draft an order for this spool. Never sent to a supplier.
    func draftOrder(spoolId: String, now: Date = Date()) async throws {
        try await writePurchaseOrders(BookEdit(.draftOrder, spoolId)) { root, engine in
            try await PurchaseOrderBook.draft(&root, itemId: spoolId, consumable: false, engine: engine,
                                              id: BookWriter.lanId("PO", now: now), today: BookWriter.localDay(now))
        }
    }

    /// Draft an order for everything below its reorder point, in one write.
    /// Returns how many were drafted.
    func draftWhatIsLow(now: Date = Date()) async throws -> Int {
        var made = 0
        try await writePurchaseOrders(BookEdit(.draftOrder)) { root, engine in
            made = try await PurchaseOrderBook.draftWhatIsLow(&root, engine: engine, now: now,
                                                              today: BookWriter.localDay(now),
                                                              id: { BookWriter.lanId("PO", now: now) })
        }
        return made
    }

    /// The Mac would not take this delivery as it stood, so all of it came
    /// back off this phone (the "Not saved" strip keeps it).
    struct ReceiveTakenBack: Error { let line: String }

    /// Book goods in against an order. Refused whole before any write.
    @discardableResult
    func receiveGoods(orderId: String, quantity: Double, notes: String, lot: String,
                      bill: PurchaseOrderBook.Bill, now: Date = Date()) async throws -> PurchaseOrderBook.Received {
        var done = PurchaseOrderBook.Received(complete: false, bookedExpense: false)
        // The label the expense carries is the shop's word for a receipt, in
        // the language the Mac writes it in (`po.receive`).
        let label = L10n.tr("po.receive")
        receivesTakenBack[orderId] = nil
        try await writePurchaseOrders(BookEdit(.receiveGoods, orderId)) { root, engine in
            done = try await PurchaseOrderBook.receive(&root, orderId: orderId, quantity: quantity, notes: notes,
                                                       lot: lot, bill: bill, engine: engine,
                                                       today: BookWriter.localDay(now),
                                                       ids: .minted(now: now), expenseLabel: label)
        }
        if let line = receivesTakenBack.removeValue(forKey: orderId) { throw ReceiveTakenBack(line: line) }
        return done
    }

    /// Close an order by hand.
    func closeOrder(_ orderId: String, now: Date = Date()) async throws {
        try await writePurchaseOrders(BookEdit(.closeOrder, orderId)) { root, engine in
            try await PurchaseOrderBook.close(&root, orderId: orderId, engine: engine, today: BookWriter.localDay(now))
        }
    }

    /// One write: the rule on a copy of the book, then only the whole copy,
    /// and only over the book it was read from (as `recordQcFailure`). A
    /// refusal is said in this app's words and nothing is written.
    private func writePurchaseOrders(_ edit: BookEdit,
                                     _ change: (inout [String: JSONValue], KhaytEngine) async throws -> Void) async throws {
        guard mayOrderStock, let book = writableBook, let reader else {
            throw KhaytAPIError.server(L10n.tr("role.needs_owner_phone"))
        }
        // On the shop's Wi-Fi only (Dev Hub, Dec 20): a purchase order is
        // written where the Mac answers and its LAN gate (#3500) judges the
        // batch whole. Away from the shop nothing is written or queued.
        let atTheShop = settings.isSampleShop ? true : await macAnswersSoon()
        guard atTheShop else {
            throw KhaytAPIError.server(L10n.tr(edit.kind == .draftOrder ? "po.wifi.draft" : "po.wifi.receive"))
        }
        // And only to a Mac that checks them (#3500). Not known to, it is
        // asked again now: it may have been updated since the last pull.
        if !settings.isSampleShop, macTakesOrders != true {
            do { try await pullBook(into: book) } catch is BookNotServed {}
            guard macTakesOrders == true else { throw KhaytAPIError.server(ordersNotTaken) }
        }
        let engine = try await reader.sharedEngine()
        for _ in 0..<Self.stampTries {
            let store = try book.read()
            var copy = store
            do {
                try await change(&copy, engine)
            } catch let refused as PurchaseOrderBook.Refusal {
                throw KhaytAPIError.server(await Self.sentence(for: refused, engine: engine))
            }
            if try book.swap(from: store, to: copy, as: edit) {
                await refreshPendingCount()
                // The Mac's own route; the cloud chain withholds these
                // (`PurchaseOrderBook.lanOnlyKeys`) whatever it is asked.
                await deliverPending(throughCloud: false)
                return
            }
        }
        throw StoreWriter.Refusal.unreadable("the book kept changing while this change was being made; try again")
    }

    /// A refusal in this app's words. A filed VAT period names the period, as
    /// the Mac's `po.receive_filed` does; the other expense refusals are the
    /// shared rule's own sentences (`exp.bad_date`, `exp.settings_lost`, ...).
    static func sentence(for refused: PurchaseOrderBook.Refusal, engine: KhaytEngine) async -> String {
        switch refused {
        case .gone: return L10n.tr("po.gone")
        case .itemGone: return L10n.tr("po.item_gone")
        case .noAmount: return L10n.tr("po.no_amount")
        case .unsafeId: return L10n.tr("po.unsafe_id")
        case .nothingLow: return L10n.tr("po.none_needed")
        case .expense(let held):
            if held.refused == "filed_period" {
                return L10n.format("po.receive_filed", held.period ?? "")
            }
            let words = try? await engine.translations(language: L10n.engineLanguage)
            return words?["exp." + held.refused] ?? L10n.tr("expense.refused.other")
        }
    }
}

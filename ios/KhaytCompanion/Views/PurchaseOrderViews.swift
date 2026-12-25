import SwiftUI
import KhaytCore

/// Figma 558:3 · A: what the shop has on order, above the shelf on Inventory,
/// as the Mac's `OnOrderCard` draws it. The figure is what is STILL to come,
/// not what was ordered, which the shop already knows. Mark received / Receive
/// more opens the sheet; a long press offers Close PO. A viewer and the floor
/// phone see the card without its buttons.
struct OnOrderCard: View {
    let orders: [PhonePurchaseOrder]
    let mayChange: Bool
    /// Why the buttons wait: away from the shop's Wi-Fi (PO writes are LAN-only
    /// in v1), or a Mac too old to take them. They stay, and say so
    /// (Figma 558:3 · D).
    var blocked: String?
    var receive: (PhonePurchaseOrder) -> Void
    var close: (PhonePurchaseOrder) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(L10n.tr("po.title").uppercased(with: L10n.locale))
                    .font(.khayt(11, .semibold, relativeTo: .caption2))
                    .foregroundStyle(KhaytDesign.note)
                Spacer(minLength: 8)
                Text(orders.count.formatted(.number.locale(L10n.locale)) + " " + L10n.tr("po.on_order"))
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
            }
            .padding(.bottom, 4)
            ForEach(orders) { order in
                row(order)
                if order.id != orders.last?.id {
                    Rectangle().fill(KhaytDesign.hairline).frame(height: 1)
                }
            }
            if mayChange, let blocked {
                Label(blocked, systemImage: [L10n.tr("po.old_computer"), L10n.tr("po.old_mac")].contains(blocked) ? "desktopcomputer" : "wifi")
                    .font(.khayt(12.5, .medium, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusCard, style: .continuous))
    }

    private func row(_ order: PhonePurchaseOrder) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(order.itemName)
                    .font(.khayt(15, .medium, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(2)
                Spacer(minLength: 8)
                Text(PhonePurchaseOrder.say(order.outstanding, unit: order.unit))
                    .font(.khayt(15, .semibold, relativeTo: .body).monospacedDigit())
                    .foregroundStyle(KhaytDesign.ink)
            }
            Text(Self.said(order))
                .font(.khayt(12, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            if mayChange {
                HStack {
                    Spacer(minLength: 0)
                    Button(L10n.tr(order.receivedSoFar > 0 ? "po.receive_more" : "po.receive")) { receive(order) }
                        .font(.khayt(13, .semibold, relativeTo: .footnote))
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(blocked != nil)
                }
            }
        }
        .padding(.vertical, 11)
        .contentShape(Rectangle())
        .contextMenu {
            if mayChange {
                Button(L10n.tr("po.close_po"), systemImage: "checkmark.circle") { close(order) }
                    .disabled(blocked != nil)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityActions {
            if mayChange, blocked == nil { Button(L10n.tr("po.close_po")) { close(order) } }
        }
    }

    /// "Ordered 2026-12-14 · Supplier · Estimated delivery … · Received so far …",
    /// or "Draft · Supplier" for a draft (the Mac's line).
    static func said(_ order: PhonePurchaseOrder) -> String {
        var parts = order.isDraft ? [L10n.tr("po.status.draft")]
            : [L10n.tr("po.ordered_at") + " " + (DueDateParser.display(order.orderedAt) ?? order.orderedAt)]
        if !order.supplierName.isEmpty { parts.append(order.supplierName) }
        if let due = order.estimatedDelivery { parts.append(L10n.tr("po.est_delivery") + " " + (DueDateParser.display(due) ?? due)) }
        if order.receivedSoFar > 0 {
            parts.append(L10n.tr("po.received_so_far") + " " + PhonePurchaseOrder.say(order.receivedSoFar, unit: order.unit))
        }
        return parts.joined(separator: " · ")
    }
}

extension PhonePurchaseOrder {
    /// An amount in the order's unit: grams for filament (an order with no
    /// unit is a filament order), the shelf's words for ml and sheets, and a
    /// unit a shop typed itself as typed (the Mac's `Quantity.ordered`).
    static func say(_ amount: Double, unit: String) -> String {
        let named = unit.trimmingCharacters(in: .whitespaces)
        if named.isEmpty || named == "g" { return L10n.grams(Int(held: amount.rounded())) }
        let places = ["ml": 0, "sheet": 1][named]
        let figure = amount.formatted(.number.locale(L10n.locale).precision(.fractionLength(0...(places ?? 2))))
        return figure + " " + (places != nil ? L10n.tr("unit." + named) : named)
    }
}

/// Figma 558:3 · C: Mark received, field for field as the Mac's `ReceiveSheet`.
/// One write: the order, the spool (or a new lot's spool beside it), the
/// consumable, the expense. Refused whole before anything is written.
struct ReceiveGoodsSheet: View {
    let order: PhonePurchaseOrder
    var onDone: (String) -> Void

    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss
    @State private var amountText: String
    @State private var notes = ""
    @State private var lot = ""
    @State private var billNumber = ""
    @State private var billAmountText = ""
    @State private var billDay = Date()
    @State private var verdict = "none"
    @State private var consumable: Bool?
    @State private var currency: String?
    /// What the rule would book for `amount`; nil until it has answered.
    @State private var cost: Double?
    @State private var problem: String?
    @State private var busy = false

    /// Opens on what is still to come, from the first frame: filled in later
    /// it read as typed, and Cancel asked "Discard changes?" of a sheet
    /// nobody had touched (week-52 review).
    init(order: PhonePurchaseOrder, onDone: @escaping (String) -> Void) {
        self.order = order
        self.onDone = onDone
        _amountText = State(initialValue: Self.opening(order))
    }

    static func opening(_ order: PhonePurchaseOrder) -> String {
        guard order.outstanding > 0 else { return "" }
        return order.outstanding.formatted(.number.locale(Locale(identifier: "en_US_POSIX"))
            .grouping(.never).precision(.fractionLength(0...2)))
    }

    private var amount: Double { PhoneCalculator.number(amountText) }
    private var bill: PurchaseOrderBook.Bill {
        PurchaseOrderBook.Bill(number: billNumber, amount: PhoneCalculator.number(billAmountText),
                               day: BookWriter.localDay(billDay))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent(L10n.tr("po.qty"), value: PhonePurchaseOrder.say(order.qty, unit: order.unit))
                    if order.receivedSoFar > 0 {
                        LabeledContent(L10n.tr("po.received_so_far"),
                                       value: PhonePurchaseOrder.say(order.receivedSoFar, unit: order.unit))
                    }
                    LabeledContent(receivedCaption) {
                        TextField(receivedCaption, text: $amountText, prompt: .hint("0"))
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                    if consumable == false {
                        LabeledContent(L10n.tr("po.lot")) {
                            TextField(L10n.tr("po.lot"), text: $lot, prompt: .hint("")).multilineTextAlignment(.trailing)
                        }
                    }
                    LabeledContent(L10n.tr("po.notes")) {
                        TextField(L10n.tr("po.notes"), text: $notes, prompt: .hint("")).multilineTextAlignment(.trailing)
                    }
                } header: {
                    Text(order.itemName)
                } footer: {
                    if consumable == false { Text(L10n.tr("po.lot_hint")) }
                }
                Section {
                    LabeledContent(L10n.tr("po.sup_inv_num")) {
                        TextField(L10n.tr("po.sup_inv_num"), text: $billNumber, prompt: .hint("")).multilineTextAlignment(.trailing)
                    }
                    LabeledContent(L10n.tr("po.sup_inv_amount")) {
                        TextField(L10n.tr("po.sup_inv_amount"), text: $billAmountText, prompt: .hint("0"))
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                    DatePicker(L10n.tr("po.sup_inv_date"), selection: $billDay, displayedComponents: .date)
                        .environment(\.calendar, Calendar(identifier: .gregorian))
                    if verdict != "none" {
                        Label(L10n.tr(verdict == "mismatch" ? "po.ap_mismatch" : "po.ap_matched"),
                              systemImage: verdict == "mismatch" ? "exclamationmark.triangle" : "checkmark.circle")
                            .font(.khayt(13, .semibold, relativeTo: .footnote))
                            .foregroundStyle(verdict == "mismatch" ? KhaytDesign.attention : KhaytDesign.collect)
                    }
                } header: {
                    Text(L10n.tr("po.ap_record"))
                }
                Section {
                    if let rate = order.unitPrice, rate > 0 {
                        // The rule's own figure (`lib/purchase-orders.js
                        // receive`), as the expense will carry it.
                        Text(L10n.tr("po.amount") + " " + (cost.map { Money.text($0, currency) } ?? "…"))
                            .monospacedDigit()
                    } else {
                        Text(L10n.tr("po.no_price")).foregroundStyle(KhaytDesign.note)
                    }
                    if let problem {
                        Label(problem, systemImage: "exclamationmark.triangle")
                            .font(.khayt(13, .semibold, relativeTo: .footnote))
                            .foregroundStyle(KhaytDesign.attention)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .editsShop()
            .navigationTitle(L10n.tr("po.receive"))
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges([amountText, notes, lot, billNumber, billAmountText] as [String], cancel: "common.cancel")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.tr("po.receive")) { Task { await commit() } }
                        .disabled(amount <= 0 || busy)
                }
            }
            .task(id: bill) { verdict = await api.billVerdict(on: order, bill: bill) }
            .task(id: amount) {
                let said = await api.receiptCost(of: order, quantity: amount)
                if !Task.isCancelled { cost = said }
            }
            .task {
                consumable = await api.ordersAConsumable(order)
                currency = await api.shopCurrency()
            }
        }
    }

    private var receivedCaption: String {
        let named = order.unit.trimmingCharacters(in: .whitespaces)
        if named.isEmpty || named == "g" {
            return L10n.tr(consumable == true ? "po.qty_received" : "po.weight_received")
        }
        let said = ["ml", "sheet"].contains(named) ? L10n.tr("unit." + named) : named
        return L10n.tr("po.qty_received") + " (" + said + ")"
    }

    private func commit() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.receiveGoods(orderId: order.id, quantity: amount, notes: notes, lot: lot, bill: bill)
            onDone(L10n.tr("po.received_toast"))
            dismiss()
        } catch let back as KhaytAPIClient.ReceiveTakenBack {
            // Closed, not left filled in: the order may hold this delivery
            // already (received on the computer too), and one more tap on
            // the same figures would receive it twice.
            onDone(back.line)
            dismiss()
        } catch {
            problem = ErrorWords.say(error)
        }
    }
}

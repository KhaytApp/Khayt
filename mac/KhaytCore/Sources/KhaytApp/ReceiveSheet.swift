import SwiftUI
import KhaytCore

/// Booking goods in against a purchase order.
///
/// ── WHAT PRESSING SAVE ACTUALLY DOES ──────────────────────────────────────
///
/// Four records move together: the order, the spool or the consumable, that
/// spool's own history, and an expense. `lib/purchase-orders.js` decides all
/// four and `Shop.receiveGoods` writes them in ONE swap — the two faults this
/// chain has carried were each one of the four going missing on its own.
///
/// The box opens on what is still OUTSTANDING, because a part delivery is the
/// case worth typing and a full one should need no typing at all.
struct ReceiveSheet: View {
    @Bindable var shop: Shop
    let order: PurchaseOrder

    @State private var amount: Double = 0
    @State private var notes = ""
    /// The manufacturer's lot on the box, optional. Only asked of filament.
    @State private var lot = ""
    /// The supplier's own bill, when it came with the goods.
    @State private var bill = Shop.Bill()
    /// "matched", "mismatch", or "none" — the rule's word, held because the
    /// engine is an actor and a view cannot ask it a question while drawing.
    @State private var verdict = "none"
    @State private var problem: String?
    @State private var started = false
    /// Whether the order restocks a consumable rather than a spool — the
    /// rule's answer (`isConsumableOrder`), nil until it has given it. A spool
    /// can be counted in ml or sheets now, so the unit no longer says which.
    @State private var consumable: Bool?
    /// True for the whole write. Without it a double click, or Return pressed
    /// twice, received the same delivery twice — two receipts, two expenses.
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        SheetFrame(width: 420) {
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("po.receive")).font(TypeScale.title())
                Text(order.itemName).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            }

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("po.qty")).foregroundStyle(.secondary)
                    Text(Quantity.ordered(order.qty, unit: order.unit, words: shop.words))
                        .monospacedDigit()
                }
                if order.receivedSoFar > 0 {
                    GridRow {
                        Text(shop.words.callIt("po.received_so_far")).foregroundStyle(.secondary)
                        Text(Quantity.ordered(order.receivedSoFar, unit: order.unit, words: shop.words))
                            .monospacedDigit()
                    }
                }
                GridRow {
                    // The unit is the ORDER's, never a hard-captioned "(g)": a
                    // box of bags asked for in grams is a question nobody can
                    // answer.
                    Text(receivedCaption)
                        .foregroundStyle(.secondary)
                    TextField("", value: $amount, format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                        .textFieldStyle(.roundedBorder)
                        .monospacedDigit()
                        .focused($focused)
                        .onSubmit(commit)
                }
                GridRow {
                    Text(shop.words.callIt("po.notes")).foregroundStyle(.secondary)
                    TextField("", text: $notes).textFieldStyle(.roundedBorder)
                }
                // ── THE LOT ───────────────────────────────────────────
                //
                // What a recall names. A lot different from the spool's own
                // becomes its own spool (`lib/purchase-orders.js`), because
                // grams of two lots poured into one record can never be told
                // apart again. Any spool, whatever it is counted in — a resin
                // bottle has a lot as surely as a reel does — and never a
                // consumable, whose lot the rule ignores anyway.
                if consumable == false {
                    GridRow {
                        Text(shop.words.callIt("inv.lot")).foregroundStyle(.secondary)
                        TextField("", text: $lot).textFieldStyle(.roundedBorder)
                    }
                    GridRow {
                        Color.clear.frame(width: 0, height: 0)
                        Text(shop.words.callIt("mac.lot_receive_hint"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                // ── THE SUPPLIER'S OWN BILL ───────────────────────────
                //
                // Recorded here because this app has no list of received
                // orders to record it from — `OnOrderCard` answers what is
                // still to come, and history is deliberately left off it. The
                // moment the box is opened is also the moment somebody is
                // holding the invoice, which is the better moment anyway: a
                // figure that does not match can be questioned while the
                // delivery is still in the room.
                //
                // Every field is optional. A shop that files the paper and
                // types only the reference has recorded something worth
                // keeping.
                GridRow {
                    Text(shop.words.callIt("po.sup_inv_num")).foregroundStyle(.secondary)
                    TextField("", text: $bill.number).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(shop.words.callIt("po.sup_inv_amount")).foregroundStyle(.secondary)
                    TextField("", value: $bill.amount,
                              format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                        .textFieldStyle(.roundedBorder).monospacedDigit()
                }
                GridRow {
                    Text(shop.words.callIt("po.sup_inv_date")).foregroundStyle(.secondary)
                    TextField("", text: $bill.day).textFieldStyle(.roundedBorder)
                }
            }

            // ── AND WHETHER IT AGREES, BEFORE SAVE RATHER THAN AFTER ──────
            //
            // The verdict is `lib/supplier-invoice.js`'s, the same one the
            // other app shows as a badge on its purchase-order list. Said here
            // it is worth something: the order expected 63.75 and the invoice
            // says 637.50, and somebody can ring the supplier today.
            if verdict != "none" {
                Label(shop.words.callIt(verdict == "mismatch" ? "po.ap_mismatch"
                                                              : "po.ap_matched"),
                      systemImage: verdict == "mismatch"
                          ? "exclamationmark.triangle" : "checkmark.circle")
                    .font(TypeScale.caption())
                    .foregroundStyle(verdict == "mismatch" ? Khayt.attention : Role.text2)
            }

            // What this will book, said before it is booked. An order with no
            // price books nothing, and a shop should know that BEFORE pressing
            // save rather than by finding no expense afterwards.
            if let rate = order.unitPrice, rate > 0 {
                Text(shop.words.callIt("exp.amount") + " "
                     + Money.text((amount * rate * 100).rounded() / 100, shop.currency))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            } else {
                Text(shop.words.callIt("mac.receipt_books_nothing"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
        } footer: {
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.receivingGoods = nil }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("po.receive"), action: commit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(amount <= 0 || busy)
            }
        }
        // Asked of the rule on every change, rather than compared here: a
        // tolerance written twice is two tolerances, and the day one of them
        // moves a shop is told its invoice matches in one app and not the
        // other.
        .task(id: bill) { verdict = await shop.billVerdict(on: order, bill: bill) }
        .task { consumable = await shop.ordersAConsumable(order.id) }
        .onAppear {
            guard !started else { return }
            started = true
            bill.day = Shop.localDay()
            // What is still to come. An order with no quantity on it has
            // nothing to offer, so the shop types what arrived.
            amount = order.outstanding
            focused = true
        }
    }

    /// What the quantity field is captioned. Grams are a weight; anything
    /// else is a quantity in its own unit, said in the shelf's words for ml and
    /// sheets ("لوح", not "sheet") and as typed for a unit the shop made up.
    private var receivedCaption: String {
        let named = order.unit.trimmingCharacters(in: .whitespaces)
        if named.isEmpty || named == "g" {
            return shop.words.callIt(consumable == true ? "po.qty_received" : "po.weight_received")
        }
        let said = Quantity.shelfPlaces[named] != nil ? shop.words.callIt("unit." + named) : named
        return shop.words.callIt("po.qty_received") + " (" + said + ")"
    }

    private func commit() {
        guard !busy else { return }
        busy = true
        let id = order.id
        let quantity = amount
        let note = notes
        let paper = bill
        let typedLot = lot
        Task {
            let said = await shop.receiveGoods(id, quantity: quantity, notes: note,
                                               invoice: paper, lot: typedLot)
            if said == nil { shop.receivingGoods = nil } else { problem = said }
            busy = false
        }
    }
}

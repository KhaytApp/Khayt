import SwiftUI
import KhaytCore

/// Correcting one part of a job.
///
/// ── WHY THIS EXISTS ────────────────────────────────────────────────────────
///
/// Parts were read-only on this app. A weight typed wrong when the job was
/// taken stayed wrong: the only way to fix it was to open the job in the other
/// Khayt, which a shop running on the Mac does not have in front of it.
///
/// ── AND WHY IT RE-COSTS RATHER THAN LETTING THE PRICE BE TYPED ─────────────
///
/// The cost is not a field. A part that weighs 40 g rather than 30 g costs more
/// to make, and a screen that let both be typed independently would let a shop
/// record a job whose parts do not add up to its own total. So the figures a
/// shop knows — what it weighs, how long it took, how many — are asked for, and
/// the price follows from the shared cost model.
struct EditPartSheet: View {
    let shop: Shop
    let orderId: Order.ID
    let part: Order.Part
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var grams: String = ""
    @State private var hours: String = ""
    @State private var qty: Int = 1
    @State private var spoolId: String?
    /// What the library file says, once it has been asked. Nil until then, and
    /// nil forever for a part that was never linked to one.
    @State private var suggestion: KhaytEngine.PartFromFile?
    @State private var preview: KhaytEngine.CostedPart?
    @State private var saving = false
    /// What the shared rule allows on this job's parts (`partsLock`).
    @State private var lock: KhaytEngine.PartsLock?
    /// The customer has seen the price: keep it, or use the new one?
    @State private var askingPrice = false
    @State private var askingRemove = false
    /// Why the last save or removal was refused.
    @State private var refused: String?
    /// The fields as the sheet opened them — what Save compares with, so a
    /// part nobody changed is not re-costed or re-spelled.
    @State private var opened: Opened?

    /// The part's fields as the sheet shows them.
    struct Opened: Equatable, Sendable {
        var name: String
        var grams: String
        var hours: String
        var qty: Int
        var spoolId: String?
    }

    /// A part as the sheet opens it, from the part AS THE BOOK HOLDS IT.
    ///
    /// The spool is the one the part names (`filamentId`) when the shop still
    /// has it. It used to be the FIRST spool of the same material, so a part
    /// printed from the second roll of PLA was moved onto the first by
    /// opening it and pressing Save — with that roll's price. The hours read
    /// `"2.5"` as well as 2.5: a part whose time was a string opened at 0 h and
    /// saved at 0 h.
    @MainActor static func opening(_ part: Order.Part, raw: [String: JSONValue]?,
                                   spools: [Spool]) -> Opened {
        let named = Shop.plainString(raw?["filamentId"])
        let spool = spools.first { $0.id == named } ?? spools.first { $0.material == part.material }
        return Opened(name: part.name,
                      grams: number(Shop.plainNumber(raw?["printWeight"]) ?? part.printWeight),
                      hours: number(Shop.plainNumber(raw?["printTime"]) ?? 0),
                      qty: max(1, part.qty),
                      spoolId: spool?.id)
    }

    /// A figure the part's cost is made from differs from what the sheet
    /// opened on — the same test `Shop.editPart` re-costs by.
    private var costMoved: Bool {
        guard let was = opened else { return true }
        return was.grams != grams || was.hours != hours || was.qty != qty || was.spoolId != spoolId
    }

    private func save(keepPrice: Bool) {
        saving = true
        refused = nil
        let now = Opened(name: name, grams: grams, hours: hours, qty: qty, spoolId: spoolId)
        let was = opened
        Task {
            let wrote = await shop.editPart(orderId, partId: part.id, now, opened: was, keepPrice: keepPrice)
            saving = false
            // A refusal stays on the sheet, with the reason; nothing was written.
            if wrote { dismiss() } else { refused = shop.moveProblem }
        }
    }

    private func remove(keepPrice: Bool) {
        saving = true
        refused = nil
        Task {
            let wrote = await shop.removePart(orderId, partId: part.id, keepPrice: keepPrice)
            saving = false
            if wrote { dismiss() } else { refused = shop.moveProblem }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(shop.words.callIt("mac.edit_part")).font(TypeScale.title(weight: .semibold))

            VStack(alignment: .leading, spacing: 10) {
                TextField(shop.words.callIt("mac.a_part"), text: $name)
                    .textFieldStyle(.roundedBorder)

                Picker("", selection: $spoolId) {
                    Text(shop.words.callIt("mac.filament")).tag(String?.none)
                    ForEach(shop.spools) { spool in
                        Text(spool.label(shop.words, unit: shop.unit(of: spool)))
                            .tag(String?.some(spool.id))
                    }
                }
                .labelsHidden()

                HStack(spacing: 8) {
                    // Short prompts inside the fields, as the new-job sheet
                    // does: three numbers on one line is the shape of the
                    // question, and a label each would take the width the
                    // numbers need.
                    TextField(shop.words.callIt("mac.grams"), text: $grams)
                        .textFieldStyle(.roundedBorder).frame(width: 90).monospacedDigit()
                    TextField(shop.words.callIt("mac.hours"), text: $hours)
                        .textFieldStyle(.roundedBorder).frame(width: 90).monospacedDigit()
                    Stepper("× \(qty)", value: $qty, in: 1...999).monospacedDigit().fixedSize()
                }

                // Only where the part is linked to a library model AND that
                // model has something to say. A button that answers "nothing to
                // fill in" is a button that teaches people not to press it.
                if let suggestion, suggestion.printWeight != nil || suggestion.printTime != nil || suggestion.files > 0 {
                    fill(suggestion)
                }
            }

            if let preview { costLine(preview) }

            // WHAT THE RULE ALLOWS, SAID BEFORE THE SHOP TRIES: a finished job
            // takes a new name only; one whose invoice has left takes nothing.
            if let why = lock?.code.flatMap({ Shop.partsRefusalWords(shop.words)[$0] }) {
                Label(why, systemImage: "lock")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // And why a save or a removal did not happen (the bill would fall
            // below what was paid, a delivered part, the last part).
            if let refused {
                Label(refused, systemImage: "exclamationmark.circle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.late)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                // Taking the part off the job: the same rule, the same locks.
                if lock?.addRemove == true {
                    Button(shop.words.callIt("mac.parts_remove"), role: .destructive) { askingRemove = true }
                        .buttonStyle(.link)
                        .foregroundStyle(Khayt.late)
                        .disabled(saving || !shop.canMoveJobs)
                }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save")) {
                    // The customer has seen this job's price, and a figure the
                    // cost is made from changed: ask before the price moves.
                    if lock?.askPrice == true, costMoved { askingPrice = true } else { save(keepPrice: false) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(saving || !shop.canMoveJobs || lock?.edit == false)
            }
        }
        .padding(20)
        .frame(width: 420)
        .confirmationDialog(shop.words.callIt("mac.parts_price_q"), isPresented: $askingPrice) {
            Button(shop.words.callIt("mac.parts_keep_price")) { save(keepPrice: true) }
            Button(shop.words.callIt("mac.parts_use_new_price")) { save(keepPrice: false) }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        }
        .confirmationDialog(
            shop.words.callIt("mac.parts_remove_q", ["name": .string(part.name)])
                + (lock?.askPrice == true ? " " + shop.words.callIt("mac.parts_price_q") : ""),
            isPresented: $askingRemove
        ) {
            if lock?.askPrice == true {
                Button(shop.words.callIt("mac.parts_keep_price")) { remove(keepPrice: true) }
                Button(shop.words.callIt("mac.parts_use_new_price")) { remove(keepPrice: false) }
            } else {
                Button(shop.words.callIt("mac.parts_remove"), role: .destructive) { remove(keepPrice: false) }
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        }
        .task(id: orderId) { lock = await shop.partsLock(orderId) }
        .task {
            let was = Self.opening(part, raw: shop.rawPart(orderId, partId: part.id),
                                   spools: shop.spools)
            name = was.name
            grams = was.grams
            qty = was.qty
            spoolId = was.spoolId
            hours = was.hours
            opened = was
            suggestion = await shop.partSuggestion(fileId: part.printFileId)
        }
        // Re-costed as the figures change, so the price on the button is the
        // price that will be written rather than the one it had on open.
        .task(id: "\(grams)|\(hours)|\(qty)|\(spoolId ?? "")|\(opened != nil)") {
            // Through the save's own costing — the part's own rates and the
            // same spool — or the preview priced a part with its own labour
            // rate at the machine's, and Save wrote a different figure.
            let now = Opened(name: name, grams: grams, hours: hours, qty: qty, spoolId: spoolId)
            preview = await shop.partEditCost(raw: shop.rawPart(orderId, partId: part.id),
                                              now, opened: opened).costed
        }
    }

    /// What the file says, and a way to take it.
    ///
    /// It shows both figures rather than filling silently: the part may have
    /// been corrected on purpose, and overwriting a deliberate figure with a
    /// slicer's estimate without showing both is the app being confident about
    /// something only the shop knows.
    @ViewBuilder private func fill(_ s: KhaytEngine.PartFromFile) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                if s.files == 0 { Text(said(s)).font(TypeScale.caption()).foregroundStyle(.secondary) }
                if s.files > 0 {
                    Text(shop.severalFilesText(s.files)).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                } else if !s.missing.isEmpty {
                    Text(s.missing.joined(separator: " · "))
                        .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                }
            }
            Spacer(minLength: 6)
            if s.files == 0 {
                Button(shop.words.callIt("mac.fill_from_file")) {
                    if let g = s.printWeight { grams = Self.number(g) }
                    if let h = s.printTime { hours = Self.number(h) }
                }
                .font(TypeScale.caption())
            }
        }
        .padding(.top, 2)
    }

    /// The file's figures, written here rather than taken from `describe`.
    ///
    /// `lib/part-from-print-file.js` composes that sentence in English, and this
    /// app is read in Arabic too — so the FIGURES cross and the line is built
    /// against the locale. The provenance words (`slicer`, `setup`) are the
    /// rule's own and are not re-derived.
    private func said(_ s: KhaytEngine.PartFromFile) -> String {
        var bits: [String] = []
        if let g = s.printWeight {
            bits.append("\(Self.number(g)) \(shop.words.callIt("common.grams"))")
        }
        if let h = s.printTime {
            bits.append("\(Self.number(h)) \(shop.words.callIt("common.hours_short"))")
        }
        if let setup = s.setupName, !setup.isEmpty { bits.append(setup) }
        return bits.joined(separator: " · ")
    }

    /// What it will cost once saved.
    ///
    /// The total only. The cost model splits into material, machine, labour and
    /// the failure allowance, and no screen on this app has ever shown that
    /// split — putting it here first would mean inventing four locale words for
    /// a figure nobody asked this sheet for. The total is what changes when a
    /// weight is corrected, and it is what the shop acts on.
    private func costLine(_ costed: KhaytEngine.CostedPart) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(shop.words.callIt("mac.cost")).font(TypeScale.caption()).foregroundStyle(.secondary)
            Text(Money.text(costed.cost * Double(qty), shop.currency)).moneyStyle()
            Spacer()
        }
        .padding(.top, 2)
    }

    /// Whole numbers stay whole. "40 g" is a weight; "40.0 g" reads as a
    /// measurement of something that is not.
    static func number(_ v: Double) -> String {
        let whole = v.rounded()
        return abs(v - whole) < 0.005
            ? JSSemantics.string(whole)
            : String(format: "%.2f", v).replacingOccurrences(of: "0$", with: "",
                                                             options: .regularExpression)
    }
}

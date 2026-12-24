import SwiftUI
import KhaytCore

/// Fail QC (Figma 531:3, QF·1–QF·5; Turki, Dec 16). A job in QC is only ever
/// failed, never cancelled: three records come out of this sheet — the
/// fields on the job, a defect and a waste row — and then, with QC on, the
/// job is scrapped or reprinted; with QC off it goes back to Pending. The
/// words are the Mac's QcFailSheet and the desktop's, key for key.
///
/// The write is KhaytCore's (`KhaytAPIClient.recordQcFailure`); the true cost
/// shown is that same write run on a copy (`previewQcFailure`). A phone that
/// does not hold the book sends it to the computer by its route when the
/// computer lists `qc-fail` (QF·7: Scrap only with QC on); otherwise More
/// shows a greyed row (QF·6).
struct QcFailSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    let order: QueueOrder
    /// What the sheet opened on.
    private let opened: QcFailPhone.State
    /// Taken again after the computer said the chosen inspector left the team.
    @State private var retaken: QcFailPhone.State?
    private var state: QcFailPhone.State { retaken ?? opened }
    /// After a write: the reprint's id, when one was made.
    var onDone: (QcFailPhone.Done) -> Void = { _ in }

    @State private var form = QcFailPhone.Form()
    @State private var grams = ""
    /// Filled once on appear (the screenshots' sample; otherwise empty).
    var start: QcFailPhone.Form? = nil

    init(order: QueueOrder, state: QcFailPhone.State,
         onDone: @escaping (QcFailPhone.Done) -> Void = { _ in }, start: QcFailPhone.Form? = nil) {
        self.order = order
        self.opened = state
        self.onDone = onDone
        self.start = start
    }
    @State private var reprintCost = "shop"
    /// The parts a reprint the customer pays for has no cost for.
    @State private var uncosted: [String] = []
    /// Such a reprint would be refused: the shop pays, or it waits.
    private var reprintWaits: Bool { reprintCost != "shop" && !uncosted.isEmpty }
    @State private var cost: QcFailPhone.Cost?
    @State private var busy = false
    /// What it opened on is in place: the unsaved-changes baseline.
    @State private var started = false
    @State private var error: String?

    /// Nothing may be written yet: no severity chosen (M1), or an inspector
    /// the shop requires (QF·3). The write checks both again on the book.
    private var missing: Bool { form.severity.isEmpty || state.inspectorMissing(form.inspector) }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    subject
                    whatWentWrong
                    if let cost { trueCost(cost) }
                    if state.offersReprint { scrapOrReprint }
                    else if state.reprintFlow { reprintAtComputer }
                    if let error { V2Note(text: error, tone: KhaytDesign.late, symbol: "exclamationmark.circle") }
                    buttons
                    Color.clear.frame(height: 1).id("qcfail.bottom")
                }
                .padding(16)
            }
            #if DEBUG
            // `-KhaytQcFailShotBottom YES`: the shots of the buttons (Dev Hub, Dec 16).
            .task {
                guard UserDefaults.standard.bool(forKey: "KhaytQcFailShotBottom") else { return }
                try? await Task.sleep(for: .seconds(1.5))
                proxy.scrollTo("qcfail.bottom", anchor: .bottom)
            }
            #endif
            }
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("qcfail.title"))
            .navigationBarTitleDisplayMode(.inline)
            // A swipe or Cancel asks first once something was typed.
            .guardsUnsavedChanges([AnyHashable(form), AnyHashable(grams), AnyHashable(reprintCost)],
                                  ready: started, cancel: "common.cancel")
            // The cost follows what is typed: the grams change the filament line.
            .task(id: form) { cost = await api.previewQcFailure(orderId: order.id, form: form) }
            .task(id: reprintCost) {
                guard state.offersReprint else { return }
                uncosted = await api.reprintUncosted(orderId: order.id)
            }
            .onAppear {
                defer { started = true }
                #if DEBUG
                if KhaytAPIClient.debugQcFailShotMode == "uncosted" { reprintCost = "billable" }
                #endif
                guard let start else { return }
                form = start
                grams = start.grams > 0 ? String(format: "%g", start.grams) : ""
            }
        }
    }

    // MARK: - The parts, top to bottom (QF·1)

    private var subject: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(order.displayTitle)
                .font(.khayt(16, .semibold, relativeTo: .headline)).foregroundStyle(KhaytDesign.ink)
            Text(subjectLine)
                .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    private var subjectLine: String {
        var parts: [String] = []
        if let c = order.client?.trimmingCharacters(in: .whitespaces), !c.isEmpty { parts.append(c) }
        parts.append(order.reference)
        if let p = state.price { parts.append(Money.text(p, state.priceCurrency, places: state.pricePlaces)) }
        return parts.joined(separator: " · ")
    }

    private var whatWentWrong: some View {
        VStack(spacing: 0) {
            row(L10n.tr("qcfail.what_went_wrong")) {
                Menu {
                    Picker("", selection: $form.failureType) {
                        ForEach(FailureType.all, id: \.self) { Text(L10n.tr("waste.ft.\($0)")).tag($0) }
                    }
                } label: { chosen(L10n.tr("waste.ft.\(form.failureType)")) }
            }
            hairline
            VStack(alignment: .leading, spacing: 8) {
                Text(L10n.tr("qcfail.severity")).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                Picker(L10n.tr("qcfail.severity"), selection: $form.severity) {
                    Text(L10n.tr("qcfail.major")).tag("major")
                    Text(L10n.tr("qcfail.minor")).tag("minor")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                if form.severity.isEmpty {
                    Text(L10n.tr("qcfail.severity_required"))
                        .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            hairline
            VStack(alignment: .leading, spacing: 4) {
                Text(L10n.tr("qcfail.reason")).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                TextField(L10n.tr("qcfail.reason"), text: $form.reason, prompt: Text(verbatim: ""), axis: .vertical)
                    .lineLimit(1...3)
                    .font(.khayt(15, relativeTo: .body))
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            hairline
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(L10n.tr("qcfail.wasted")).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                    Spacer()
                    TextField("0", text: $grams)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .monospacedDigit()
                        .frame(maxWidth: 90)
                        .onChange(of: grams) { _, typed in form.grams = PhoneCalculator.number(typed) }
                }
                // THE GRAMS COME OFF THE SHELF, as on the Mac: said here
                // because it changes what the shop owns.
                Text(L10n.tr("qcfail.weight_typed"))
                    .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            if state.asksInspector {
                hairline
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(L10n.tr("qcfail.inspector")).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
                        Spacer()
                        Menu {
                            Picker("", selection: $form.inspector) {
                                Text(L10n.tr("qcfail.inspector_none")).tag("")
                                ForEach(state.inspectors) { Text($0.label).tag($0.id) }
                            }
                        } label: {
                            chosen(state.inspectors.first { $0.id == form.inspector }?.name ?? L10n.tr("qcfail.inspector_none"))
                        }
                    }
                    if missing {
                        Text(L10n.tr("qcfail.inspector_required"))
                            .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.late)
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
            }
        }
        .card()
    }

    private func trueCost(_ c: QcFailPhone.Cost) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(L10n.tr("qcfail.true_cost")).font(.khayt(15, .semibold, relativeTo: .body))
                Spacer()
                Text(Money.text(c.full, state.currency)).font(.khayt(15, .semibold, relativeTo: .body)).monospacedDigit()
            }
            .foregroundStyle(KhaytDesign.ink)
            costLine("qcfail.filament", c.material)
            costLine("qcfail.machine", c.machine)
            costLine("qcfail.power", c.power)
            Text(L10n.tr("qcfail.true_note"))
                .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .card()
    }

    private func costLine(_ key: String, _ amount: Double) -> some View {
        HStack {
            Text(L10n.tr(key))
            Spacer()
            Text(amount, format: .number.precision(.fractionLength(2))).monospacedDigit()
        }
        .font(.khayt(12.5, relativeTo: .footnote))
        .foregroundStyle(KhaytDesign.note)
    }

    private var scrapOrReprint: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L10n.tr("qcfail.after_hint"))
                .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
            Text(L10n.tr("qcfail.who_pays")).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
            radio("shop", "qcfail.cost_shop")
            radio("billable", "qcfail.cost_billable")
            if reprintWaits {
                V2Note(text: L10n.format("qcfail.no_part_cost", QcFailPhone.list(uncosted)),
                       tone: KhaytDesign.attention, symbol: "exclamationmark.circle")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    /// QF·7: sent to the computer, QC on. Scrap only; a reprint is made there.
    private var reprintAtComputer: some View {
        Text(L10n.tr("qcfail.reprint_on_computer"))
            .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
    }

    private func radio(_ value: String, _ key: String) -> some View {
        Button { reprintCost = value } label: {
            HStack(spacing: 8) {
                Image(systemName: reprintCost == value ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(reprintCost == value ? KhaytDesign.brand : KhaytDesign.note)
                    .accessibilityHidden(true)
                Text(L10n.tr(key)).font(.khayt(14, relativeTo: .subheadline)).foregroundStyle(KhaytDesign.ink)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(reprintCost == value ? .isSelected : [])
    }

    @ViewBuilder
    private var buttons: some View {
        if state.reprintFlow {
            if state.offersReprint {
                V2PrimaryButton(title: L10n.tr("qcfail.reprint"), busy: busy, disabled: missing || reprintWaits) {
                    Task { await commit(.reprint(cost: reprintCost)) }
                }
            }
            V2PrimaryButton(title: L10n.tr("qcfail.scrap"), busy: busy && !state.offersReprint,
                            disabled: missing || busy, tint: KhaytDesign.late) {
                Task { await commit(.scrap) }
            }
        } else {
            V2PrimaryButton(title: L10n.tr("qcfail.title"), busy: busy, disabled: missing, tint: KhaytDesign.late) {
                Task { await commit(nil) }
            }
        }
    }

    // MARK: - Pieces

    private var hairline: some View {
        Rectangle().fill(KhaytDesign.hairline).frame(height: 1).padding(.horizontal, 16)
    }

    private func row<C: View>(_ label: String, @ViewBuilder _ value: () -> C) -> some View {
        HStack {
            Text(label).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
            Spacer()
            value()
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func chosen(_ text: String) -> some View {
        HStack(spacing: 6) {
            Text(text).foregroundStyle(KhaytDesign.note)
            Image(systemName: "chevron.forward").font(.footnote).foregroundStyle(KhaytDesign.note)
                .accessibilityHidden(true)
        }
        .font(.khayt(15, relativeTo: .body))
    }

    private func commit(_ next: QcFailureBook.Next?) async {
        // One write at a time: two taps before the first ran both wrote.
        guard !busy, !missing else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let done = try await api.recordQcFailure(orderId: order.id, form: form, next: next)
            onDone(done)
            dismiss()
        } catch let gone as QcFailPhone.InspectorGone {
            // Nothing was written. The roster from the pulled book, and the
            // choice cleared: that person may not be named again.
            retaken = api.qcFailState(orderId: order.id) ?? retaken
            form.inspector = ""
            self.error = ErrorWords.say(gone)
        } catch {
            self.error = ErrorWords.say(error)
        }
    }
}

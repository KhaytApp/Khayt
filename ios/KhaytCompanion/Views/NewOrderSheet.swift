import SwiftUI

/// Create a quick order or quote and send it to the desktop queue.
struct NewOrderSheet: View {
    let machines: [MachineInfo]
    var onCreated: () -> Void = {}
    /// Where the form starts — a quote priced from a model file, say.
    var initial: NewOrderDraft? = nil

    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    /// This form's key for what it creates (`KhaytAPIClient.idempotency`):
    /// Save again after a timeout is the same request, never a second one.
    @State private var form = UUID().uuidString
    @State private var draft = NewOrderDraft()
    @State private var hasDueDate = false
    @State private var dueDate = Date()
    /// Loaded: the customer list read (it may link the typed name). What
    /// the sheet holds from here is the baseline "Discard changes?" asks over.
    @State private var loaded = false

    /// The book's day, always Gregorian, whatever the phone's own calendar.
    static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    @State private var isSaving = false
    @State private var errorMessage: String?
    @State private var currency: String?
    /// The shop's saved customers, to pick from as the name is typed.
    @State private var clients: [Client] = []

    /// Saved customers whose name starts a word with what was typed — shown
    /// until one is picked. A few at most: this is a hint, not a directory.
    private var clientMatches: [Client] {
        let typed = draft.client.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard draft.clientId == nil, !typed.isEmpty else { return [] }
        return Array(clients.filter { c in
            [c.displayName, c.nameEn ?? "", c.nameAr ?? ""].contains { name in
                let n = name.lowercased()
                return n.hasPrefix(typed) || n.contains(" " + typed)
            }
        }.prefix(4))
    }

    /// The one thing a job cannot do without, said while the button is off.
    private var needsProject: Bool {
        !blocked && draft.project.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var canSave: Bool {
        !draft.project.trimmingCharacters(in: .whitespaces).isEmpty && !isSaving
    }

    private var selectedMachineName: String {
        machines.first { $0.id == draft.machineId }?.name ?? L10n.tr("order.new.unassigned")
    }

    @EnvironmentObject private var health: ConnectionHealth

    /// Where this write goes, said before it is made. The design refuses a
    /// write with the Mac away; the phone no longer has to — with its book it
    /// saves here and sends the change on. Only a bookless phone with the Mac
    /// out of reach genuinely cannot.
    private var blocked: Bool { !api.holdsBook && !health.macInReach }
    private var writeNote: String {
        if api.holdsBook { return L10n.tr(health.macInReach ? "order.new.note.sent" : "order.new.note.later") }
        return L10n.tr(health.macInReach ? "order.new.note.live" : "order.new.note.blocked")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    typePicker
                    VStack(spacing: 0) {
                        field(L10n.tr("order.new.client")) {
                            HStack(spacing: 8) {
                                TextField(L10n.tr("order.new.client"), text: $draft.client, prompt: prompt(L10n.tr("order.new.hint.client")))
                                    .onChange(of: draft.client) { _, typed in
                                        // Typing over a picked customer unpicks it.
                                        if let id = draft.clientId,
                                           clients.first(where: { $0.id == id })?.displayName != typed {
                                            draft.clientId = nil
                                        }
                                    }
                                if draft.clientId != nil {
                                    Image(systemName: "person.crop.circle.badge.checkmark")
                                        .foregroundStyle(KhaytDesign.done)
                                        .accessibilityLabel(L10n.tr("order.new.client.saved"))
                                }
                            }
                        }
                        ForEach(clientMatches) { c in
                            Button {
                                draft.client = c.displayName
                                draft.clientId = c.id
                            } label: {
                                HStack {
                                    Image(systemName: "person.crop.circle").foregroundStyle(KhaytDesign.note)
                                    Text(c.displayName).foregroundStyle(KhaytDesign.ink)
                                    if let other = c.secondaryName {
                                        Text(other).foregroundStyle(KhaytDesign.note)
                                    }
                                    Spacer()
                                }
                                .font(.khayt(15, relativeTo: .body))
                                .padding(.horizontal, 16).padding(.vertical, 10)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(L10n.tr("order.new.client.pick"))
                            .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
                        }
                        field(L10n.tr("order.new.project")) {
                            TextField(L10n.tr("order.new.project"), text: $draft.project, prompt: prompt(L10n.tr("order.new.hint.project")))
                        }
                        field(L10n.tr("order.new.material")) {
                            TextField(L10n.tr("order.new.material"), text: $draft.material, prompt: prompt(L10n.tr("order.new.hint.material")))
                        }
                        // The shop's own currency when the book says it.
                        field(currency.map { L10n.format("order.new.price_in", Money.mark($0)) }
                              ?? L10n.tr("order.new.price")) {
                            TextField(L10n.tr("order.new.price"), text: $draft.price, prompt: prompt(L10n.tr("job.price_tbd")))
                                .keyboardType(.decimalPad)
                        }
                        dueRow
                        if !machines.isEmpty { machineRow }
                    }
                    .card()

                    Text(errorMessage ?? writeNote)
                        .font(.khayt(12.5, relativeTo: .footnote))
                        .foregroundStyle(errorMessage != nil ? KhaytDesign.late
                                         : (blocked ? KhaytDesign.attention : KhaytDesign.note))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 2)
                        .padding(.top, 12)

                    if needsProject {
                        Text(L10n.tr("order.new.needs_project"))
                            .font(.khayt(13, .semibold, relativeTo: .footnote))
                            .foregroundStyle(KhaytDesign.text)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 2)
                            .padding(.top, 10)
                    }

                    Button { Task { await save() } } label: {
                        Group {
                            if isSaving {
                                ProgressView().tint(KhaytDesign.onBrand)
                            } else {
                                Text(L10n.tr(draft.isQuote ? "order.new.create_quote" : "order.new.add"))
                            }
                        }
                        .font(.khayt(17, .semibold, relativeTo: .headline))
                        .frame(maxWidth: .infinity, minHeight: 58)
                        .primaryFill(off: (!canSave || blocked) && !isSaving)
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSave || blocked)
                    .padding(.top, 16)
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .onAppear { if let initial, draft.project.isEmpty { draft = initial } }
            .navigationTitle(L10n.tr(draft.isQuote ? "order.new.title_quote" : "order.new.title"))
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges([draft, hasDueDate, dueDate] as [AnyHashable], ready: loaded, cancel: "common.close")
            .task {
                currency = await api.shopCurrency()
                clients = (try? await api.fetchClients()) ?? []
                // A quote that came in with a name: link it when it names one
                // saved customer exactly.
                if draft.clientId == nil {
                    let typed = draft.client.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    let exact = clients.filter { $0.displayName.lowercased() == typed }
                    if !typed.isEmpty, exact.count == 1 { draft.clientId = exact[0].id }
                }
                loaded = true
            }
        }
    }

    private var typePicker: some View {
        HStack(spacing: 3) {
            ForEach([false, true], id: \.self) { quote in
                let on = draft.isQuote == quote
                Button { draft.isQuote = quote } label: {
                    Text(L10n.tr(quote ? "order.new.quote" : "order.new.order"))
                        .font(.khayt(13.5, .semibold, relativeTo: .subheadline))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(on ? KhaytDesign.ink : KhaytDesign.note)
                        .background(on ? KhaytDesign.surface : .clear, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(3)
        .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        .padding(.bottom, 14)
    }

    /// The design's field: a small label above a large value, one per row.
    private func field<V: View>(_ label: String, @ViewBuilder input: () -> V) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(label.uppercased())
                .font(.khayt(10, .bold, relativeTo: .caption2))
                .khaytTracking(1)
                .foregroundStyle(KhaytDesign.note)
            input()
                .font(.khayt(16, .medium, relativeTo: .body))
                .foregroundStyle(KhaytDesign.ink)
                .frame(minHeight: 32)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    /// A placeholder, in the design's dimmer ink: a hint that says what to
    /// type, in the app's language. A made-up customer ("Acme Robotics") read
    /// as a filled value and stayed English on an Arabic phone (review W6).
    private func prompt(_ example: String) -> Text {
        .hint(example)
    }

    private var dueRow: some View {
        field(L10n.tr("order.new.due")) {
            HStack {
                if hasDueDate {
                    DatePicker(L10n.tr("order.new.due"), selection: $dueDate, displayedComponents: .date)
                        // Picked in the calendar every due date is shown in: a
                        // Saudi phone's own is Umm al-Qura (UI review F5).
                        .environment(\.calendar, Calendar(identifier: .gregorian))
                        .labelsHidden()
                    Spacer()
                    Button { hasDueDate = false } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(KhaytDesign.note)
                    }
                    .buttonStyle(.plain)
                    .tapTarget()
                    .accessibilityLabel(L10n.tr("common.clear"))
                } else {
                    Button { hasDueDate = true } label: {
                        Text(L10n.tr("order.new.set_due")).foregroundStyle(KhaytDesign.brand)
                    }
                    .buttonStyle(.plain)
                    Spacer()
                }
            }
        }
    }

    private var machineRow: some View {
        field(L10n.tr("order.new.machine")) {
            Menu {
                Button { draft.machineId = nil } label: {
                    Label(L10n.tr("order.new.unassigned"), systemImage: draft.machineId == nil ? "checkmark" : "circle")
                }
                ForEach(machines.filter(\.isAssignable)) { m in
                    Button { draft.machineId = m.id } label: {
                        Label(m.name ?? m.id, systemImage: draft.machineId == m.id ? "checkmark" : "printer")
                    }
                }
            } label: {
                HStack {
                    Text(selectedMachineName).foregroundStyle(KhaytDesign.ink)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption).foregroundStyle(KhaytDesign.note)
                }
            }
        }
    }

    private func save() async {
        // One save at a time: two taps before the first Task ran both saved.
        guard !isSaving else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        if hasDueDate {
            draft.dueDate = Self.dayFormat.string(from: dueDate)
        } else {
            draft.dueDate = ""
        }
        do {
            try await api.createOrder(draft, form: form, priceIn: currency)
            CompanionHaptics.success()
            onCreated()
            dismiss()
        } catch {
            errorMessage = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
    }
}

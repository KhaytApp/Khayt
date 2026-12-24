import SwiftUI
import KhaytCore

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
    @State private var started = false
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
    @State private var choosingModel = false
    @State private var choosingFile = false
    @State private var errorMessage: String?
    /// Why the price box was emptied, until a price is typed.
    @State private var priceEmptied: PriceEmptied?

    enum PriceEmptied: String { case quantity, part }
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
                    CardHeading(title: L10n.tr("order.new.who"))
                    whoAndWhat.padding(.top, 8)
                    CardHeading(title: L10n.tr("order.new.part")).padding(.top, 16)
                    partCard.padding(.top, 8)
                    CardHeading(title: L10n.tr("order.new.when")).padding(.top, 16)
                    whenAndHowMuch.padding(.top, 8)

                    Text(errorMessage ?? writeNote)
                        .font(.khayt(12.5, relativeTo: .footnote))
                        .foregroundStyle(errorMessage != nil ? KhaytDesign.late
                                         : (blocked ? KhaytDesign.attention : KhaytDesign.note))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 2)
                        .padding(.top, 12)

                    // Without the book here, the computer's route takes no parts (`createOrder`).
                    if draft.partNote != nil, !api.bookTakesJobs, !blocked {
                        line(L10n.tr("order.new.part.as_note"), KhaytDesign.attention)
                            .padding(.horizontal, 2)
                            .padding(.top, 6)
                    }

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
            .onAppear {
                // Once: a sheet closing over this one must not put the first draft back.
                guard !started else { return }
                started = true
                if let initial { draft = initial }
            }
            .sheet(isPresented: $choosingModel) {
                LibraryPicker { choose(.init(library: $0, qty: draft.part?.qty ?? 1)) }
            }
            .fileImporter(isPresented: $choosingFile, allowedContentTypes: QuoteFileSheet.types) { result in
                guard case .success(let url) = result else { return }
                choose(.init(name: url.deletingPathExtension().lastPathComponent, qty: draft.part?.qty ?? 1,
                             source: .file(url.lastPathComponent)))
            }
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

    // MARK: - Who and what

    private var whoAndWhat: some View {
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
            field(L10n.tr("order.new.project"), last: true) {
                TextField(L10n.tr("order.new.project"), text: $draft.project, prompt: prompt(L10n.tr("order.new.hint.project")))
            }
        }
        .card()
    }

    // MARK: - Part

    private var partCard: some View {
        VStack(spacing: 0) {
            if let part = draft.part {
                SideOrStacked(alignment: .center) {
                    HStack(spacing: 12) {
                        Image(systemName: "cube")
                            .font(.system(size: 16, weight: .regular)).foregroundStyle(KhaytDesign.ink)
                            .frame(width: 38, height: 38)
                            .background(KhaytDesign.sunk, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                            .accessibilityHidden(true)
                        CardLines(title: Self.partTitle(part, project: draft.project), line: Self.partLine(part))
                    }
                } value: {
                    quantity(part)
                }
                .padding(.horizontal, 14).padding(.vertical, 11)
                hairline
                if part.source == .typed {
                    field(L10n.tr("order.new.part.name")) {
                        TextField(L10n.tr("order.new.part.name"), text: partBinding(\.name), prompt: prompt(L10n.tr("order.new.hint.project")))
                    }
                    field(L10n.tr("order.new.material")) {
                        TextField(L10n.tr("order.new.material"), text: partBinding(\.material), prompt: prompt(L10n.tr("order.new.hint.material")))
                    }
                }
            }
            Menu {
                Button { choosingModel = true } label: { Label(L10n.tr("order.new.part.library"), systemImage: "books.vertical") }
                Button { choosingFile = true } label: { Label(L10n.tr("order.new.part.file"), systemImage: "doc") }
                if draft.part?.source != .typed {
                    Button { choose(.init(qty: draft.part?.qty ?? 1)) } label: { Label(L10n.tr("order.new.part.type"), systemImage: "character.cursor.ibeam") }
                }
                if draft.part != nil {
                    Button(role: .destructive) { draft.setPart(nil) } label: { Label(L10n.tr("common.remove"), systemImage: "trash") }
                }
            } label: {
                Text(L10n.tr(draft.part == nil ? "order.new.part.choose" : "order.new.part.another"))
                    .font(.khayt(15, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.brand)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .padding(.horizontal, 14)
                    .contentShape(Rectangle())
            }
        }
        .card()
    }

    private var hairline: some View { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }

    /// "− 4 +", as drawn. One adjustable control to VoiceOver.
    private func quantity(_ part: NewOrderDraft.Part) -> some View {
        let count = part.qty.formatted(.number.locale(L10n.locale))
        return HStack(spacing: 0) {
            step("minus", by: -1, part)
            Text(count)
                .font(.khayt(15, .semibold, relativeTo: .body).monospacedDigit())
                .foregroundStyle(KhaytDesign.ink)
                .frame(minWidth: 20)
            step("plus", by: 1, part)
        }
        .background(KhaytDesign.sunk, in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.tr("order.field.quantity"))
        .accessibilityValue(count)
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: add(1)
            case .decrement: add(-1)
            @unknown default: break
            }
        }
    }

    private func step(_ symbol: String, by n: Int, _ part: NewOrderDraft.Part) -> some View {
        let off = !(1...NewOrderDraft.Part.most).contains(part.qty + n)
        return Button { add(n) } label: {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(off ? KhaytDesign.note : KhaytDesign.brand)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .buttonRepeatBehavior(.enabled)
        .disabled(off)
    }

    private func add(_ n: Int) {
        guard var part = draft.part else { return }
        let qty = min(max(part.qty + n, 1), NewOrderDraft.Part.most)
        guard qty != part.qty else { return }
        part.qty = qty
        choose(part)
    }

    private func choose(_ part: NewOrderDraft.Part) {
        draft.setPart(part)
        let kept = Self.price(draft.price, for: draft.part, cameFor: initial)
        guard kept != draft.price else { return }
        draft.price = kept
        priceEmptied = part.qty == initial?.part?.qty ? .part : .quantity
    }

    /// A price that came with the draft was worked out for that part and that many: for another part
    /// or another count it is no price, so the box is emptied. One the owner typed is left alone.
    static func price(_ now: String, for part: NewOrderDraft.Part?, cameFor initial: NewOrderDraft?) -> String {
        guard let initial, !initial.price.isEmpty, now == initial.price, let was = initial.part else { return now }
        // The calculator's part is still to be named: choosing it does not change what was priced.
        let unnamed = was.source == .typed && was.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        // A typed part has only its name to know it by; a model has its id, a file its name.
        let same = part?.source == was.source && (was.source != .typed || part?.name == was.name)
        return part?.qty == was.qty && (unnamed || same) ? now : ""
    }

    private func partBinding(_ key: WritableKeyPath<NewOrderDraft.Part, String>) -> Binding<String> {
        Binding(get: { draft.part?[keyPath: key] ?? "" }, set: { typed in
            guard var part = draft.part else { return }
            part[keyPath: key] = typed
            draft.setPart(part)
        })
    }

    static func partTitle(_ part: NewOrderDraft.Part, project: String) -> String {
        [part.name, project].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            ?? L10n.tr("order.new.part")
    }

    /// "From the library · PETG Black"
    static func partLine(_ part: NewOrderDraft.Part) -> String {
        let from: String
        switch part.source {
        case .library: from = L10n.tr("order.new.part.library")
        case .file: from = L10n.tr("order.new.part.file")
        case .typed: from = L10n.tr("order.new.part.typed")
        }
        return [from, part.material.trimmingCharacters(in: .whitespacesAndNewlines)].filter { !$0.isEmpty }.joinedLine()
    }

    // MARK: - When and how much

    private var whenAndHowMuch: some View {
        VStack(spacing: 0) {
            dueRow
            if !machines.isEmpty { machineRow }
            // The shop's own currency when the book says it.
            field(currency.map { L10n.format("order.new.price_in", Money.mark($0)) }
                  ?? L10n.tr("order.new.price"), last: true) {
                TextField(L10n.tr("order.new.price"), text: $draft.price, prompt: prompt(L10n.tr("job.price_tbd")))
                    .keyboardType(.decimalPad)
                    .onChange(of: draft.price) { _, typed in if !typed.isEmpty { priceEmptied = nil } }
                // The price is the job's, never one piece's.
                if let n = draft.part?.qty, n > 1 { line(L10n.count("order.new.price.all", n)) }
                if let priceEmptied {
                    line(L10n.tr("order.new.price.emptied.\(priceEmptied.rawValue)"), KhaytDesign.attention)
                }
            }
        }
        .card()
    }

    private func line(_ words: String, _ tone: Color = KhaytDesign.note) -> some View {
        Text(words)
            .font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(tone)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// The design's field: a small label above its value, one per row.
    private func field<V: View>(_ label: String, last: Bool = false, @ViewBuilder input: () -> V) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.khayt(12.5, .medium, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.note)
            input()
                .font(.khayt(16, .medium, relativeTo: .body))
                .foregroundStyle(KhaytDesign.ink)
                .frame(minHeight: 32)
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { if !last { hairline } }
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
                    Image(systemName: "chevron.forward")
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

import SwiftUI
import KhaytCore

/// "Statement · <customer>": the period, chosen before the statement is drawn
/// — the desktop's `openStatementRange` (#2980), Figma page 34 (279:221).
///
/// The presets ask the shared rule (`statementRangeFor`) what they mean on
/// the shop's LOCAL day, so both apps print the same days; changing a date by
/// hand leaves no preset chosen; All time has no dates (the statement runs
/// from the first job); a start after the end is said, and Print waits.
struct StatementPeriodForm: View {
    let shop: Shop
    let name: String
    let cancel: () -> Void
    let print: (KhaytEngine.StatementRange) -> Void

    /// The sheet's width, shared with the snapshot that photographs it.
    static let width: CGFloat = 440

    /// The chosen preset, or nil once a date was changed by hand.
    @State private var preset: String? = "3m"
    @State private var from: Date
    @State private var to: Date

    /// `start`: the days to open on before the shared rule answers — a
    /// photograph (`SnapshotTests`) never runs `.task`. The app passes none
    /// and the preset fills them.
    init(shop: Shop, name: String, start: (from: Date, to: Date)? = nil,
         cancel: @escaping () -> Void, print: @escaping (KhaytEngine.StatementRange) -> Void) {
        self.shop = shop; self.name = name; self.cancel = cancel; self.print = print
        _from = State(initialValue: start?.from ?? Date())
        _to = State(initialValue: start?.to ?? Date())
    }
    /// The days the chosen preset filled in: a date that differs from them
    /// was changed by hand. Compared, not timed — no flag that a late
    /// onChange could outrun.
    @State private var filled: (from: String, to: String)?

    private var w: Words { shop.words }
    private var allTime: Bool { preset == "all" }
    private var fromDay: String { Calendar.book.dayString(from) }
    private var toDay: String { Calendar.book.dayString(to) }
    /// The desktop's check, on the days themselves: `from > to`.
    private var badRange: Bool { !allTime && fromDay > toDay }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(w.callIt("cl.stmt_range_title", ["name": .string(name)])).font(TypeScale.title())

            VStack(alignment: .leading, spacing: 6) {
                Text(w.callIt("cl.stmt_period")).font(TypeScale.body(weight: .medium)).foregroundStyle(.secondary)
                Picker(w.callIt("cl.stmt_period"), selection: $preset) {
                    ForEach(Shop.statementPresets, id: \.id) { p in
                        Text(w.callIt(p.key)).tag(Optional(p.id))
                    }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: .infinity, alignment: .leading)
                .labelsHidden()
            }

            if !allTime {
                HStack(alignment: .top, spacing: 12) {
                    day(w.callIt("cl.stmt_from"), $from)
                    day(w.callIt("cl.stmt_to"), $to)
                }
                .onChange(of: [fromDay, toDay]) {
                    if let filled, (filled.from, filled.to) != (fromDay, toDay) { preset = nil; self.filled = nil }
                }
                if badRange {
                    Text(w.callIt("cl.stmt_bad_range"))
                        .font(TypeScale.body(weight: .medium))
                        .foregroundStyle(Khayt.late)
                        .padding(.horizontal, 8).padding(.vertical, 6)
                        .background(Khayt.late.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                }
            }

            Text(w.callIt("cl.stmt_range_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            HStack {
                Spacer()
                Button(w.callIt("common.cancel"), action: cancel)
                    .keyboardShortcut(.cancelAction)
                Button(w.callIt("cl.stmt_print")) {
                    print(allTime ? KhaytEngine.StatementRange()
                                  : KhaytEngine.StatementRange(from: fromDay, to: toDay))
                }
                .keyboardShortcut(.defaultAction)
                .disabled(badRange)
            }
        }
        .padding(20)
        .frame(width: Self.width)
        .environment(\.calendar, .book)
        .task(id: preset) { await fill() }
    }

    private func day(_ label: String, _ value: Binding<Date>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(TypeScale.body(weight: .medium)).foregroundStyle(.secondary)
            DatePicker(label, selection: value, displayedComponents: .date)
                .labelsHidden()
                .datePickerStyle(.field)
        }
    }

    /// The dates a preset means today, from the shared rule.
    private func fill() async {
        guard let preset, preset != "all",
              let r = await shop.statementRange(preset: preset) else { return }
        if let f = r.from.flatMap(Order.day) { from = f }
        if let t = r.to.flatMap(Order.day) { to = t }
        filled = (fromDay, toDay)
    }
}

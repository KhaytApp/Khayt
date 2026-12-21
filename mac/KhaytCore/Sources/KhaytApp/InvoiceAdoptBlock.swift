import SwiftUI
import KhaytCore

/// Settings › Invoices › Invoice numbering, under the counter: phone jobs waiting
/// for a number from ANOTHER computer, and "Number them here…" for one no longer
/// used (adopt; Figma 399:151, the desktop's 396:151). Shown only while one waits
/// (or just after a run, to say how it went). This Mac numbers its own on arrival.
///
/// A computer is offered once a job of it has waited a day by THIS Mac's first
/// sight (`Shop+Adopt.swift`); younger jobs are counted on their own line, not
/// offered. The ask names the numbers about to be given; Cancel is the default.
struct InvoiceAdoptBlock: View {
    @Bindable var shop: Shop

    /// What the last run came to, until the next one.
    enum Line: Equatable {
        case done(Int, String)
        case changed
        case failed
        case refused(String)
    }

    @State var line: Line?
    @State private var busy = false
    @State private var asking: Ask?
    /// The rows as of when the view last asked (a minute is enough: a day's wait).
    @State private var now = Date()

    struct Ask: Identifiable {
        let row: OwedAdopt.Row
        let name: String
        let numbers: [String]
        var id: String { row.computer }
    }

    /// Review scenes only (SnapshotReview): made-up rows and who is looking, in memory.
    struct Staged {
        var rows: [OwedAdopt.Row]
        var refused: String? = nil
    }
    let staged: Staged?

    init(shop: Shop, line: Line? = nil, staged: Staged? = nil) {
        self.shop = shop
        self.staged = staged
        _line = State(initialValue: line)
    }

    static func name(_ row: OwedAdopt.Row, words: Words) -> String {
        row.label ?? words.callIt("mac.adopt_unknown", ["id": .string(String(row.computer.prefix(6)))])
    }

    static func range(_ numbers: [String], words: Words) -> String {
        guard let first = numbers.first, let last = numbers.last else { return "" }
        return numbers.count == 1 ? first : words.callIt("mac.adopt_range", ["first": .string(first), "last": .string(last)])
    }

    /// "Jobs: 3 · waiting since 12 December · waiting less than a day: 1", as the desktop.
    static func sub(_ row: OwedAdopt.Row, words: Words) -> String {
        var parts = [words.callIt("mac.adopt_jobs", ["n": .string(words.numeral(row.waiting))])]
        if let ms = OwedAdopt.isoMs(row.since.map(JSONValue.string)) {
            let date = words.say(Date(timeIntervalSince1970: ms / 1000), .dateTime.day().month(.wide))
            parts.append(words.callIt("mac.adopt_since", ["date": .string(date)]))
        }
        let young = row.waiting - row.ready.count
        if young > 0 { parts.append(words.callIt("mac.adopt_young", ["n": .string(words.numeral(young))])) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        let words = shop.words
        let rows = staged?.rows ?? shop.adoptRows(now: now)
        let refused = staged.map(\.refused) ?? shop.adoptRefusal
        if !rows.isEmpty || line != nil {
            VStack(alignment: .leading, spacing: 8) {
                Divider().padding(.vertical, 4)
                Text(words.callIt("mac.adopt_title")).font(TypeScale.title())
                if !rows.isEmpty {
                    Text(words.callIt("mac.adopt_intro"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let line { said(line, words: words) }
                ForEach(rows, id: \.computer) { row in
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: Self.name(row, words: words)).font(TypeScale.body())
                            Text(verbatim: Self.sub(row, words: words))
                                .font(TypeScale.caption()).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        if refused == nil && !row.ready.isEmpty {
                            Button(words.callIt("mac.adopt_btn")) { Task { await ask(row) } }
                                .disabled(busy)
                        }
                    }
                }
                if let refused, !rows.isEmpty {
                    Text(verbatim: refused).font(TypeScale.caption()).foregroundStyle(.secondary)
                } else if rows.contains(where: { !$0.ready.isEmpty }) {
                    Text(words.callIt("mac.adopt_hint"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .task(id: shop.orderRows.count) { now = Date() }
            .shopSheet(item: $asking) { a in
                AdoptAskSheet(words: words, ask: a, cancel: { asking = nil }, confirm: { Task { await run(a) } })
            }
        }
    }

    @ViewBuilder private func said(_ line: Line, words: Words) -> some View {
        switch line {
        case .done(let n, let numbers):
            Label(words.callIt("mac.adopt_done", ["n": .string(words.numeral(n)), "numbers": .string(numbers)]),
                  systemImage: "checkmark.circle")
                .font(TypeScale.body()).foregroundStyle(Khayt.done)
        case .changed:
            Label(words.callIt("mac.adopt_none"), systemImage: "exclamationmark.triangle")
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
        case .failed:
            Label(words.callIt("mac.adopt_failed"), systemImage: "exclamationmark.triangle")
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
        case .refused(let s):
            Label(s, systemImage: "exclamationmark.triangle")
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
        }
    }

    /// The ask, naming the numbers this Mac's counter gives now.
    private func ask(_ row: OwedAdopt.Row) async {
        if let refused = shop.adoptRefusal { line = .refused(refused); return }
        let numbers = await shop.adoptPreview(row)
        guard !numbers.isEmpty else { line = .changed; return }
        asking = Ask(row: row, name: Self.name(row, words: shop.words), numbers: numbers)
    }

    private func run(_ a: Ask) async {
        // A second click before the sheet went: one adopt, not a second that finds
        // nothing ready and writes "nothing was numbered" over the first's line.
        guard !busy else { return }
        asking = nil
        busy = true
        defer { busy = false; now = Date() }
        switch await shop.adopt(computer: a.row.computer, ids: a.row.readyIds, expect: a.numbers) {
        case .done(let given):
            line = .done(given.count, Self.range(given.map(\.number), words: shop.words))
        case .changed: line = .changed
        case .failed: line = .failed
        case .refused(let s): line = .refused(s)
        }
    }
}

/// The ask (Figma 399:151 frame 2): the computer, the numbers about to be given,
/// and the warning, always shown. CANCEL IS THE DEFAULT (Fable on #3501): Return
/// and Escape both cancel, and "Number them here" has no key of its own, so no
/// keystroke ever gives a number. An app sheet, not the system alert, so the
/// default is the app's to say and the review pass can photograph it.
struct AdoptAskSheet: View {
    let words: Words
    let ask: InvoiceAdoptBlock.Ask
    let cancel: () -> Void
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(words.callIt("mac.adopt_ask_title")).font(TypeScale.title())
            Text(verbatim: words.callIt("mac.adopt_ask_body", [
                "n": .string(words.numeral(ask.numbers.count)), "computer": .string(ask.name),
                "numbers": .string(InvoiceAdoptBlock.range(ask.numbers, words: words))]))
                .font(TypeScale.body())
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: words.callIt("mac.adopt_ask_warn", ["computer": .string(ask.name)]))
                .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(words.callIt("mac.adopt_ok")) { confirm() }
                Button(words.callIt("common.cancel"), role: .cancel) { cancel() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 4)
        }
        .padding(20)
        .frame(width: 480)
        .onExitCommand { cancel() }
    }
}

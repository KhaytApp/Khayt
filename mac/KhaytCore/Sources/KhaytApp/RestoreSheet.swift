import SwiftUI
import KhaytCore

/// Confirming a restore.
///
/// The only destructive thing this app can be asked to do, so the sheet says
/// what it will do rather than asking "are you sure?" — a question nobody can
/// answer. Three sentences: which file, what happens to the book, and that a
/// copy of the book as it stands is taken first.
struct RestoreSheet: View {
    let shop: Shop
    let subject: Restore.Candidate
    @Environment(\.dismiss) private var dismiss
    @State private var working = false
    /// What has to be known before going on; asked once, then the button says "Restore Anyway".
    @State private var ask = RestoreQuestion.none
    @State private var entry = RestoreOwnerEntry()

    var body: some View {
        // Its questions can take many lines, and a sheet can't be moved: the buttons stay on the screen.
        SheetFrame(width: 460 - SheetMetrics.padding * 2) {
            Text(shop.words.callIt("mac.restore_title")).font(.headline)

            VStack(alignment: .leading, spacing: 4) {
                Text(subject.filename).font(.body).monospaced()
                HStack(spacing: 8) {
                    Text(shop.words.say(subject.written, Date.FormatStyle(date: .abbreviated, time: .shortened)))
                    Text(size).monospacedDigit()
                    switch subject.insurance {
                    case .update: Text(shop.words.callIt("mac.restore_insurance"))
                    case .wipe: Text(shop.words.callIt("mac.restore_before_wipe"))
                    case nil: EmptyView()
                    }
                }
                .font(.callout).foregroundStyle(.secondary)
            }

            Text(shop.restoreWhat(shop.words.say(subject.written, Date.FormatStyle(date: .abbreviated, time: .shortened))))
                .fixedSize(horizontal: false, vertical: true)
            // The spools go back too, and what was printed since is not taken off them again.
            Text(shop.words.callIt("mac.restore_spools"))
                .fixedSize(horizontal: false, vertical: true)
            Text(shop.words.callIt("mac.restore_safety"))
                .font(.callout).foregroundStyle(.secondary)
            RestoreAsk(shop: shop, ask: ask, entry: $entry)
        } footer: {
            RestoreButtons(shop: shop, ask: ask, entry: $entry, working: $working, ready: true) { proof in
                let now = await shop.restore(subject, goOn: !ask.isEmpty, owner: proof)
                if now.isEmpty { dismiss() } else { ask = now }
            }
        }
    }

    /// The file's size, so a shop can tell a full book from a nearly empty one
    /// at a glance — the difference between a good backup and a bad day.
    private var size: String {
        Format.fileSize(Int64(subject.bytes))
    }
}

/// What the shop has to decide on before a restore goes on. Empty: nothing.
struct RestoreQuestion: Equatable {
    var lines: [String] = []
    /// The backup changes the people: with an owner's PIN, or everything but them.
    var owner = false
    var isEmpty: Bool { lines.isEmpty && !owner }
    static let none = RestoreQuestion()
}

/// What is typed as an owner's PIN, or as the recovery code.
struct RestoreOwnerEntry {
    var typed = ""
    var recovery = false
    var problem: String?
}

/// The questions, in both restore sheets.
struct RestoreAsk: View {
    let shop: Shop
    let ask: RestoreQuestion
    @Binding var entry: RestoreOwnerEntry

    var body: some View {
        let words = shop.words
        if !ask.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(ask.lines, id: \.self) { line in
                    Label(line, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if ask.owner {
                    Label(words.callIt("mac.restore_people"), systemImage: "lock")
                        .fixedSize(horizontal: false, vertical: true)
                    // The PIN just given stays; the level may not. The recovery code is no one person's: every PIN goes back.
                    Text(words.callIt(entry.recovery ? "mac.restore_people_pins" : "mac.restore_people_levels"))
                        .fixedSize(horizontal: false, vertical: true)
                    if shop.hasRecoveryCode {
                        Picker("", selection: $entry.recovery) {
                            Text(words.callIt("sec.use_pin")).tag(false)
                            Text(words.callIt("sec.use_recovery")).tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .onChange(of: entry.recovery) { entry.typed = ""; entry.problem = nil }
                    }
                    if entry.recovery {
                        TextField(words.callIt("sec.recovery_ph"), text: $entry.typed)
                            .textFieldStyle(.roundedBorder)
                            .environment(\.layoutDirection, .leftToRight)
                    } else {
                        SecureField(words.callIt("sec.pin_ph"), text: $entry.typed)
                            .textFieldStyle(.roundedBorder)
                    }
                    if let problem = entry.problem {
                        Text(problem).font(TypeScale.body()).foregroundStyle(Khayt.late)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}

/// Cancel, going on with the people as they are here, and going on. Something to decide: Return is Cancel,
/// until a PIN is typed.
struct RestoreButtons: View {
    let shop: Shop
    let ask: RestoreQuestion
    @Binding var entry: RestoreOwnerEntry
    @Binding var working: Bool
    let ready: Bool
    let go: @MainActor (OwnerProof?) async -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let words = shop.words
        VStack(alignment: .trailing, spacing: 8) {
            // Its own row: the three beside each other don't fit the sheet in most languages.
            if ask.owner {
                Button(words.callIt("mac.restore_people_skip")) { run(asking: false) }
                    .disabled(working || !ready)
            }
            HStack {
                if working { ProgressView().controlSize(.small) }
                Spacer()
                Button(words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(ask.isEmpty || typing ? .cancelAction : .defaultAction)
                Button(words.callIt(ask.lines.isEmpty ? "mac.restore_do" : "mac.restore_anyway"), role: .destructive) {
                    run(asking: ask.owner)
                }
                .keyboardShortcut(ask.isEmpty ? .defaultAction : nil)
                .disabled(working || !ready || (ask.owner && entry.typed.isEmpty))
            }
        }
    }

    /// A PIN is being typed: Return neither closes the window over it nor restores.
    private var typing: Bool { ask.owner && !entry.typed.isEmpty }

    private func run(asking: Bool) {
        guard !working else { return }
        working = true
        entry.problem = nil
        Task {
            defer { working = false }
            guard asking else { entry.typed = ""; await go(nil); return }
            let (result, proof) = await shop.proveOwner(entry.typed, recovery: entry.recovery)
            entry.typed = ""
            guard let proof else {
                entry.problem = LockScreen.say(result, shop.words)
                return
            }
            await go(proof)
        }
    }
}

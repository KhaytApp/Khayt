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
    @State private var ask: [String] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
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
            Text(shop.words.callIt("mac.restore_safety"))
                .font(.callout).foregroundStyle(.secondary)
            RestoreAsk(lines: ask)

            HStack {
                if working { ProgressView().controlSize(.small) }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(ask.isEmpty ? .cancelAction : .defaultAction)
                Button(shop.words.callIt(ask.isEmpty ? "mac.restore_do" : "mac.restore_anyway"), role: .destructive) {
                    working = true
                    Task {
                        let now = await shop.restore(subject, goOn: !ask.isEmpty)
                        working = false
                        if now.isEmpty { dismiss() } else { ask = now }
                    }
                }
                .keyboardShortcut(ask.isEmpty ? .defaultAction : nil)
                .disabled(working)
            }
        }
        .padding(20)
        .frame(width: 460)
    }

    /// The file's size, so a shop can tell a full book from a nearly empty one
    /// at a glance — the difference between a good backup and a bad day.
    private var size: String {
        Format.fileSize(Int64(subject.bytes))
    }
}

/// What the shop has to decide on before a restore goes on, in both restore sheets.
struct RestoreAsk: View {
    let lines: [String]
    var body: some View {
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(lines, id: \.self) { line in
                    Label(line, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

import SwiftUI
import KhaytCore

/// Stopping the floor, and saying why.
///
/// The reason is OPTIONAL and the sheet says so: a shop that just needs the
/// floor stopped should not have to invent one, and being made to type
/// something is how "asdf" ends up on a banner for a fortnight. But the
/// question is worth asking — "waiting on filament" read three days later is
/// the difference between a record and a gap.
struct PauseSheet: View {
    @Bindable var shop: Shop
    @State private var reason = ""
    /// The pause is on its way to the book: the write no longer holds the
    /// window, so a second Return would write the pause again.
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("prod.pause")).font(TypeScale.title())
            Text(shop.words.callIt("prod.paused_block"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            TextField(shop.words.callIt("prod.pause_reason"), text: $reason)
                .textFieldStyle(.roundedBorder)
                .onSubmit { pause() }
            if let problem = shop.writeProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.pausingProduction = false }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("prod.pause")) { pause() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving)
            }
        }
        .padding(18)
        .frame(width: 420)
    }

    private func pause() {
        guard !saving else { return }
        saving = true
        Task {
            await shop.pauseProduction(reason: reason)
            saving = false
            if shop.writeProblem == nil { shop.pausingProduction = false }
        }
    }
}

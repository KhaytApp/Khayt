import SwiftUI
import KhaytCore

/// "Looks like <customer>?" — Figma page 32, frames A, B and D.
///
/// Why it is asked (the shared sentence for an email, a phone or both), what
/// the request gave, and the two answers. Link is the default button only
/// when the same customer has both the email and the phone (`preselect`); it
/// still has to be pressed. Until it is answered no email or WhatsApp goes
/// out for the request (`Shop.pendingSuggestion` holds the follow-ups).
struct LooksLikeCard: View {
    let shop: Shop
    let job: Order
    let suggestion: Order.ContactSuggestion
    @State private var working = false

    private var w: Words { shop.words }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(w.callIt("intake.looks_like_badge", ["name": .string(suggestion.name)]))
                .font(.headline)
            Text(w.callIt(whyKey, ["name": .string(suggestion.name)]))
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            if !gave.isEmpty {
                Text(w.callIt("intake.looks_like_gave", ["contact": .string(gave)]))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 8) {
                if suggestion.preselect {
                    Button(w.callIt("mac.ll_link", ["name": .string(suggestion.name)])) { answer(true) }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.defaultAction)
                } else {
                    Button(w.callIt("mac.ll_link", ["name": .string(suggestion.name)])) { answer(true) }
                }
                Button(w.callIt("mac.ll_keep")) { answer(false) }
            }
            .disabled(working || !shop.canMoveJobs)
            Text(w.callIt("mac.ll_hold"))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Khayt.attention.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
    }

    private var whyKey: String {
        switch suggestion.matched {
        case "both": "intake.looks_like_both"
        case "phone": "intake.looks_like_phone"
        default: "intake.looks_like_email"
        }
    }

    /// The contact the request itself gave: its own customer's.
    private var gave: String {
        guard let id = job.clientId, let c = shop.clients.first(where: { $0.id == id }) else { return "" }
        return [c.email ?? "", c.phone ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func answer(_ link: Bool) {
        working = true
        Task {
            await shop.answerSuggestion(job.id, link: link)
            working = false
        }
    }
}

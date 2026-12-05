import SwiftUI
import KhaytCore

/// "Same payment, or another one?" (Figma page 31: D the banner and its list,
/// E on the job's Money card, F what each answer says). Shown only to the
/// owner, or a manager with invoicing (`portalQuestionsVisible`).

/// One question, as its row and as the job's block both ask it.
struct PortalQuestionAsk: View {
    @Bindable var shop: Shop
    let entry: PortalQuestions.Entry
    @State private var working = false
    @State private var answer: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let answer {
                Text(answer).font(.callout).fixedSize(horizontal: false, vertical: true)
            } else {
                Text(Self.line(entry, words: shop.words))
                    .font(.callout.weight(.medium)).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button(shop.words.callIt("portalq.same")) { answerIt(another: false) }
                    Button(shop.words.callIt("portalq.another")) { answerIt(another: true) }
                        .buttonStyle(.borderedProminent)
                }
                .disabled(working)
            }
        }
    }

    private func answerIt(another: Bool) {
        guard !working else { return }
        working = true   // before the task: a second click finds it off
        Task {
            let said = await shop.answerPortalQuestion(entry, another: another)
            working = false
            if let said { answer = said }
        }
    }

    static func line(_ e: PortalQuestions.Entry, words: Words) -> String {
        let amount = Money.text(e.amount, e.currency)
        var said = words.callIt("portalq.line", ["amount": .string(amount), "day": .string(e.day),
                                                 "recorded": .string(String((e.recordedOn ?? "").prefix(10)))])
        if let job = e.jobCurrency {
            said += " " + words.callIt("portalq.currency_differs", ["paid": .string(e.currency), "job": .string(job)])
        }
        return said + " " + words.callIt("portalq.ask")
    }
}

/// E · on the job: its waiting questions, in the Money card.
struct PortalQuestionBlock: View {
    @Bindable var shop: Shop
    let jobId: Order.ID

    var body: some View {
        if shop.portalQuestionsVisible {
            ForEach(shop.portalQuestions(for: jobId)) { entry in
                PortalQuestionAsk(shop: shop, entry: entry)
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Khayt.attention.opacity(0.10)))
            }
        }
    }
}

/// D · one banner for however many wait, opening the list.
struct PortalQuestionsBanner: View {
    let shop: Shop

    var body: some View {
        if shop.portalQuestionsVisible, !shop.portalQuestions.isEmpty {
            Banner(text: shop.words.counting(shop.portalQuestions.count, "portalq.waiting_n"),
                   symbol: "questionmark.circle", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") { shop.reviewingPortalQuestions = true }
            }
        }
    }
}

/// D · the list: a row per job, each asked on its own.
struct PortalQuestionsSheet: View {
    @Bindable var shop: Shop

    var body: some View {
        SheetFrame(width: 460) {
            VStack(alignment: .leading, spacing: 6) {
                Text(shop.words.callIt("portalq.review_title")).font(.headline)
                Text(shop.words.callIt("portalq.review_intro"))
                    .font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(shop.portalQuestions) { entry in
                VStack(alignment: .leading, spacing: 6) {
                    Text(title(entry.jobId)).font(.body.weight(.medium))
                    PortalQuestionAsk(shop: shop, entry: entry)
                }
                .padding(.vertical, 6)
                Divider()
            }
            if let problem = shop.moveProblem {
                Label(problem, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Khayt.attention)
            }
        } footer: {
            HStack {
                Spacer()
                Button(shop.words.callIt("common.close")) { shop.reviewingPortalQuestions = false }
                    .keyboardShortcut(.cancelAction)
            }
        }
    }

    private func title(_ id: Order.ID) -> String {
        guard let job = shop.orders.first(where: { $0.id == id }) else { return id }
        return [id, job.project].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

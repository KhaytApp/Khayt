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

    /// The question as the file holds it NOW: asked again with live figures
    /// after "Same" found the job changed (#92).
    private var current: PortalQuestions.Entry? { shop.portalQuestions.first { $0.id == entry.id } }
    private var jobGone: Bool { shop.portalQuestionJobGone(entry) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // What the last answer did; the buttons stay while the question
            // still waits (#92: a reply that kept it open hid them for good).
            if let answer {
                Text(answer).font(TypeScale.body()).fixedSize(horizontal: false, vertical: true)
            }
            if let q = current {
                Text(Self.line(q, words: shop.words))
                    .font(TypeScale.body(weight: .medium)).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    if jobGone {
                        // The job was deleted: nothing can be recorded on it.
                        Button(shop.words.callIt("portalq.dismiss", [
                            "provider": .string(PortalQuestions.provider(of: q.item)
                                ?? shop.words.callIt("portalq.provider_generic")),
                        ])) { shop.dismissPortalQuestion(q) }
                    } else if let paid = q.paidNow {
                        // Same only against money that is there (#3099 review).
                        if paid > 0 {
                            Button(shop.words.callIt("portalq.same_live", [
                                "paid": .string(Money.text(paid, q.paidNowCurrency ?? q.jobCurrency ?? q.currency)),
                            ])) { run { await shop.notePortalSame(q) } }
                        }
                        Button(shop.words.callIt("portalq.another")) { run { await shop.answerPortalQuestion(q, another: true) } }
                            .buttonStyle(.borderedProminent)
                    } else {
                        Button(shop.words.callIt("portalq.same")) { run { await shop.answerPortalQuestion(q, another: false) } }
                        Button(shop.words.callIt("portalq.another")) { run { await shop.answerPortalQuestion(q, another: true) } }
                            .buttonStyle(.borderedProminent)
                    }
                }
                .disabled(working)
            }
        }
    }

    private func run(_ act: @escaping () async -> String?) {
        guard !working else { return }
        working = true   // before the task: a second click finds it off
        Task {
            let said = await act()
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
                Text(shop.words.callIt("portalq.review_title")).font(TypeScale.title())
                Text(shop.words.callIt("portalq.review_intro"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(shop.portalQuestions) { entry in
                VStack(alignment: .leading, spacing: 6) {
                    Text(title(entry.jobId)).font(TypeScale.body(weight: .medium))
                    PortalQuestionAsk(shop: shop, entry: entry)
                }
                .padding(.vertical, 6)
                Divider()
            }
            if let problem = shop.moveProblem {
                Label(problem, systemImage: "exclamationmark.triangle").font(TypeScale.body()).foregroundStyle(Khayt.attention)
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

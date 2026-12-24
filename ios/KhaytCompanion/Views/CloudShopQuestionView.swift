import SwiftUI

/// "Is this your shop?" (Figma 589:2), shown in the Khayt Cloud sheet. Until
/// it is answered nothing is adopted, sent or deleted; closing the sheet is no
/// answer.
struct CloudShopQuestionView: View {
    let question: CloudShopQuestion
    let busy: Bool
    /// Why "Yes" has not gone through yet.
    var problem: String?
    let yes: () -> Void
    let notMine: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(question.title)
                    .font(.khayt(22, .bold, relativeTo: .title2))
                    .foregroundStyle(KhaytDesign.text)
                    .accessibilityAddTraits(.isHeader)
                if question.sameName {
                    Text(question.lead)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.attention)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(KhaytDesign.attention.opacity(0.14), in: .rect(cornerRadius: KhaytDesign.radiusCard))
                } else {
                    Text(question.lead)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.text)
                }
                shop(L10n.tr("cloud.ask.here"), question.here)
                shop(L10n.tr("cloud.ask.there"), question.cloud)
                if let words = question.lesserWords {
                    Text(words)
                        .font(.khayt(13.5, .semibold, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.attention)
                }
                if let words = question.waitingWords {
                    Text(words)
                        .font(.khayt(13.5, .semibold, relativeTo: .footnote))
                        .foregroundStyle(question.isBlocked ? KhaytDesign.attention : KhaytDesign.text)
                }
                if let words = question.macGoneWords {
                    Text(words)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.text)
                }
                answer(question.yes, leads: question.lesser == nil && !question.isBlocked, off: question.isBlocked, action: yes)
                    .disabled(question.isBlocked)
                answer(L10n.tr("cloud.ask.not_mine"), leads: false, action: notMine)
                if let problem {
                    Text(problem).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.danger)
                }
                Text(L10n.tr("cloud.ask.foot"))
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.textDim)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(KhaytDesign.pad)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .disabled(busy)
        .overlay { if busy { ProgressView() } }
    }

    private func shop(_ whose: String, _ side: CloudShopQuestion.Side) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(whose).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.textDim)
            if let name = side.name { Text(name).font(.khayt(16, .semibold, relativeTo: .headline)) }
            Text(CloudShopQuestion.jobsWords(side)).font(.khayt(13, relativeTo: .footnote))
            if let job = side.lastJob, !job.isEmpty {
                Text(CloudShopQuestion.lastJobWords(job)).font(.khayt(13, relativeTo: .footnote))
            }
            if let day = side.lastDay {
                Text(CloudShopQuestion.dayWords(day)).font(.khayt(13, relativeTo: .footnote))
            }
        }
        .foregroundStyle(KhaytDesign.text)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func answer(_ words: String, leads: Bool, off: Bool = false, action: @escaping () -> Void) -> some View {
        let label = Text(words)
            .font(.khayt(15, .semibold, relativeTo: .body))
            .multilineTextAlignment(.center)
            .padding(.vertical, 12).padding(.horizontal, 14)
            .frame(maxWidth: .infinity)
        if leads {
            Button(action: action) {
                label.foregroundStyle(KhaytDesign.onBrand).background(KhaytDesign.brand, in: .rect(cornerRadius: KhaytDesign.radiusCard))
            }
            .buttonStyle(.plain)
        } else if off {
            Button(action: action) { label.primaryFill(off: true, radius: KhaytDesign.radiusCard) }
                .buttonStyle(.plain)
        } else {
            Button(action: action) { label.foregroundStyle(KhaytDesign.brand).card() }
                .buttonStyle(.plain)
        }
    }
}

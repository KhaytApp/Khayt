import SwiftUI
import KhaytCore

/// Whether the shop keeps its promises.
///
/// Of the finished jobs that had a due date, how many were done by it — and
/// for the ones that were not, by how many days. The rate is the figure a
/// customer would quote back at the shop, so it is the big one; the worst
/// miss and the list under it are what the shop can do something about. The
/// rule is `lib/on-time.js`, drawn by both apps. Nothing promised is no
/// record, and the card says so rather than showing 0% or 100%.
struct OnTimeCard: View {
    /// A stored "yyyy-MM-dd" in the shop's words; the text itself when it
    /// is not a day.
    @MainActor static func day(_ iso: String, _ words: Words) -> String {
        guard let day = Order.day(iso) else { return iso }
        return words.say(day, .dateTime.day().month(.abbreviated))
    }

    let shop: Shop
    let report: KhaytEngine.OnTime?

    var body: some View {
        let words = shop.words
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(words.callIt("an.sla_title"))
                    .font(TypeScale.label(weight: .semibold))
                    .textCase(.uppercase).tracking(Words.spaced(0.6))
                    .foregroundStyle(.secondary)
                Spacer()
                if let rate = report?.rate {
                    // Green is not a colour this palette has; a kept promise
                    // is the ordinary state, and only a broken one is coloured.
                    Text(Money.quantity(rate, decimals: rate == rate.rounded() ? 0 : 1) + "%")
                        .font(TypeScale.title(weight: .semibold)).monospacedDigit()
                        .foregroundStyle(rate < 70 ? Khayt.late : rate < 90 ? Khayt.attention : .primary)
                }
            }

            if let report, report.promised > 0 {
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Figure(words.callIt("an.sla_with_due"), "\(report.promised)")
                    Spacer(minLength: 10)
                    Figure(words.callIt("an.sla_on_time"), "\(report.onTime)")
                    Spacer(minLength: 10)
                    Figure(words.callIt("an.sla_late"), "\(report.late)",
                           tint: report.late > 0 ? Khayt.late : nil)
                    Spacer(minLength: 10)
                    Figure(words.callIt("an.sla_avg_delay"),
                           report.avgDelayDays.map { CycleTimeCard.days($0) } ?? "—",
                           alignment: .trailing)
                }
                // The promises missed, worst first — the ones worth a phone call.
                if !report.lateJobs.isEmpty {
                    Divider().padding(.vertical, 2)
                    ForEach(report.lateJobs.prefix(5)) { job in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(job.project.isEmpty ? shop.reference(ofJob: job.id) : job.project).lineLimit(1)
                                // Due, then finished: dates in the shop's own
                                // words, and an arrow that turns in Arabic.
                                (Text(Self.day(job.dueDate, words)) + Text(" ")
                                    + Text(Image(systemName: "arrow.forward"))
                                    + Text(" " + Self.day(job.finishedDay, words)))
                                    .font(TypeScale.caption()).monospacedDigit().foregroundStyle(Khayt.faint)
                            }
                            Spacer(minLength: 8)
                            Text(words.counting(Int(saturating: job.delayDays.rounded()), "mac.days_late"))
                                .font(TypeScale.body()).monospacedDigit()
                                .foregroundStyle(job.delayDays >= 7 ? Khayt.late : Khayt.attention)
                        }
                        .font(TypeScale.body())
                    }
                }
            } else {
                Text(words.callIt("an.sla_no_data"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func Figure(_ label: String, _ value: String, tint: Color? = nil,
                        alignment: HorizontalAlignment = .leading) -> some View {
        VStack(alignment: alignment, spacing: 2) {
            Text(label).font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(1)
            Text(value).font(TypeScale.body(weight: .medium)).monospacedDigit()
                .foregroundStyle(tint ?? .primary)
        }
    }
}

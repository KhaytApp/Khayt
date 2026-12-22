import Foundation
import KhaytCore

/// "Is this your shop?" (Figma 589:2): what each of the two books says about
/// itself, for a person to compare. Two shops can carry one name, so the
/// number of jobs and the last job are beside it.
struct CloudShopQuestion: Equatable, Sendable {

    struct Side: Equatable, Sendable {
        /// Nil when the shop typed none.
        var name: String?
        /// Every job the shop has, not only those a phone carries.
        var jobs: Int
        /// The newest job's number, and its day (`yyyy-MM-dd`).
        var lastJob: String?
        var lastDay: String?

        init(name: String?, jobs: Int, lastJob: String? = nil, lastDay: String? = nil) {
            self.name = name; self.jobs = jobs; self.lastJob = lastJob; self.lastDay = lastDay
        }

        init(store: [String: JSONValue], scope: BookScope.Taken?) {
            name = KhaytAPIClient.shopName(store)
            var held = 0
            var newest: (day: String, ref: String)?
            if case .array(let rows)? = store["printLog"] {
                held = rows.count
                for case .object(let job) in rows {
                    guard case .string(let raw)? = job["date"], !raw.isEmpty else { continue }
                    var ref = ""
                    if case .string(let id)? = job["id"] { ref = id }
                    if case .string(let number)? = job["jobNumber"], !number.isEmpty { ref = number }
                    let day = String(raw.prefix(10))
                    if newest.map({ ($0.day, $0.ref) < (day, ref) }) ?? true { newest = (day, ref) }
                }
            }
            // A phone's book is cut: the scope says how many the shop has.
            jobs = max(held, scope?.collections["printLog"]?.available ?? 0)
            lastJob = newest?.ref
            lastDay = newest?.day
        }
    }

    var here: Side
    var cloud: Side
    /// Changes made on this phone are waiting: Yes sends them there too.
    var editsWait = false

    var sameName: Bool { here.name != nil && here.name == cloud.name }

    /// Why Khayt Cloud's copy looks like the smaller shop. Yes would then swap
    /// more for less, so neither button leads.
    enum Lesser: Equatable, Sendable { case fewerJobs, olderLastJob }

    var lesser: Lesser? {
        if cloud.jobs < here.jobs { return .fewerJobs }
        guard let mine = here.lastDay else { return nil }
        return (cloud.lastDay ?? "") < mine ? .olderLastJob : nil
    }

    // MARK: Words

    /// A name inside a sentence of the other direction keeps its own order.
    private static func isolated(_ s: String) -> String { "\u{2068}" + s + "\u{2069}" }

    var title: String {
        guard let name = cloud.name else { return L10n.tr("cloud.ask.title_unnamed") }
        return L10n.format(sameName ? "cloud.ask.title_same" : "cloud.ask.title", Self.isolated(name))
    }

    var yes: String {
        guard let name = cloud.name else { return L10n.tr("cloud.ask.yes_unnamed") }
        return L10n.format(sameName ? "cloud.ask.yes_same" : "cloud.ask.yes", Self.isolated(name))
    }

    var lead: String {
        guard sameName, let name = cloud.name else { return L10n.tr("cloud.ask.lead") }
        return L10n.format("cloud.ask.same_name", Self.isolated(name))
    }

    var lesserWords: String? {
        switch lesser {
        case .fewerJobs: L10n.tr("cloud.ask.fewer")
        case .olderLastJob: L10n.tr("cloud.ask.older")
        case nil: nil
        }
    }

    /// After "Not my shop".
    var signedOutWords: String {
        guard let theirs = cloud.name, let mine = here.name, !sameName else { return L10n.tr("cloud.ask.out_unnamed") }
        return L10n.format("cloud.ask.out", Self.isolated(theirs), Self.isolated(mine))
    }

    static func jobsWords(_ side: Side) -> String {
        side.jobs == 0 ? L10n.tr("cloud.ask.no_jobs") : L10n.count("reports.jobs", side.jobs)
    }

    static func dayWords(_ day: String) -> String {
        guard let date = DueDateParser.parse(day) else { return day }
        return isolated(date.formatted(.dateTime.day().month(.abbreviated).year().locale(L10n.locale).gregorian()))
    }

    static func lastJobWords(_ job: String) -> String { L10n.format("cloud.ask.last", isolated(job)) }
}

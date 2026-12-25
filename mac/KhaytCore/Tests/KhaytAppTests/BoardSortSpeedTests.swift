import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The board sorted each column by parsing two dates per comparison through
/// `DateFormatter`, and built the whole board once per column: most of the
/// time the Board and the Jobs screen took to draw (Nov 2026). A plain day is
/// now read by hand and each job's days once per sort. Same answers.
@MainActor
struct BoardSortSpeedTests {
    /// What `Order.day` answered before, for a plain day.
    static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = .book
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .autoupdatingCurrent
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    @Test("a plain day reads as the formatter read it, and an impossible one is left to it")
    func plainDayMatchesTheFormatter() {
        for s in ["2026-11-02", "2024-02-29", "2026-01-01", "2026-12-31", "1999-07-15"] {
            #expect(Order.plainDay(Substring(s)) == Self.formatter.date(from: s), "\(s)")
            #expect(Order.day(s) == Self.formatter.date(from: s), "\(s)")
        }
        for s in ["2026-02-31", "2025-02-29", "2026-13-01", "2026-00-10", "2026-1-02", "26-11-02", "2026/11/02", "abcd-ef-gh", ""] {
            #expect(Order.plainDay(Substring(s)) == nil, "\(s) is not a plain day")
        }
        // A full timestamp still goes the instant's way.
        #expect(Order.day("2026-11-02T22:30:00Z") != nil)
    }

    static func job(_ id: String, status: String = "pending", level: String? = nil, due: String = "", date: String) -> Order {
        var row: [String: JSONValue] = ["id": .string(id), "date": .string(date), "status": .string(status),
                                        "project": .string(id), "dueDate": .string(due)]
        if let level { row["priorityLevel"] = .string(level); row["priority"] = .bool(level != "normal") }
        return try! JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(row)))
    }

    @Test("board, widget and menu bar use the one job order")
    func oneOrderEverywhere() throws {
        let now = try #require(Order.day("2026-11-05")).addingTimeInterval(12 * 3600)
        let jobs = [Self.job("NODATE", date: "2026-09-01"),
                    Self.job("NEXT-URGENT", level: "urgent", due: "2026-11-09", date: "2026-11-01"),
                    Self.job("TODAY", status: "queued", due: "2026-11-05", date: "2026-11-01"),
                    Self.job("URGENT", level: "urgent", date: "2026-11-02"),
                    Self.job("LATE", due: "2026-11-03", date: "2026-10-20"),
                    Self.job("LATE-HIGH", level: "high", due: "2026-11-04", date: "2026-10-01")]
        let want = ["LATE-HIGH", "LATE", "URGENT", "TODAY", "NEXT-URGENT", "NODATE"]
        #expect(Shop.boardSorted(jobs, now: now).map(\.id) == want)
        let widget = WidgetFeed.upNext(jobs, now: now)
        #expect(widget.map(\.id) == want, "a queued job waits as well")
        #expect(widget.filter(\.urgent).map(\.id) == ["URGENT", "NEXT-URGENT"], "high is not urgent")
        #expect(FloorRead.nextUp(jobs, proposed: [], today: now)?.id == "LATE-HIGH")
        #expect(Shop.boardStage(jobs[2]) == .pending, "queued stands with the waiting ones")
    }

    @Test("a job on hold or in QC is never next; one id twice loses neither job")
    func waitingAndDoubles() throws {
        let now = try #require(Order.day("2026-11-05"))
        let held = Self.job("HELD", status: "on_hold", level: "urgent", date: "2026-11-01")
        let qc = Self.job("QC", status: "qc", due: "2026-11-01", date: "2026-11-01")
        #expect(WidgetFeed.upNext([held, qc], now: now).isEmpty)
        #expect(FloorRead.nextUp([held, qc], proposed: ["HELD"], today: now) == nil)
        let twice = [Self.job("A", date: "2026-11-01"), Self.job("A", date: "2026-11-02")]
        #expect(Shop.boardSorted(twice, now: now).count == 2)
    }
}

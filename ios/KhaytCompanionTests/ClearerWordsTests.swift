import SwiftUI
import UIKit
import KhaytCore
import XCTest
@testable import KhaytCompanion

/// The small design points of Dec 24: a care task past its date is called
/// overdue, the sample shop's care tasks are in the app's language, and what a
/// form says while it waits can be read.
@MainActor
final class ClearerWordsTests: XCTestCase {

    override func tearDown() async throws { L10n.setLanguage(.system) }

    // MARK: - Care: "Overdue" once the date or the hour has passed

    private let now = "2026-12-24T12:00:00.000Z"

    private struct Case {
        let name: String, task: [String: JSONValue], meter: Double, status: String, word: String, line: String?
    }

    /// The desktop's 15 cases (`lib/maintenance.js` statusWord, its
    /// maintenance-word-vectors.json), and the line the phone shows beside each.
    private var cases: [Case] {
        func hours(_ i: Double, _ done: Double) -> [String: JSONValue] { ["intervalHours": .number(i), "lastDoneHours": .number(done)] }
        func days(_ i: Double, _ done: String) -> [String: JSONValue] { ["intervalDays": .number(i), "lastDoneAt": .string(done)] }
        let both = hours(100, 0)
        return [
            Case(name: "well inside", task: hours(100, 50), meter: 90, status: "ok", word: "ok", line: "60 h left"),
            Case(name: "nine tenths", task: hours(100, 50), meter: 140, status: "warning", word: "warning", line: "10 h left"),
            Case(name: "exactly on it", task: hours(100, 50), meter: 150, status: "due", word: "due", line: "0 h left"),
            Case(name: "under a tenth of an hour over", task: hours(100, 50), meter: 150.04000000000002, status: "due", word: "due", line: nil),
            Case(name: "a tenth of an hour over", task: hours(100, 50), meter: 150.125, status: "due", word: "overdue", line: "0.1 h over"),
            Case(name: "a fifth over", task: hours(100, 50), meter: 170, status: "due", word: "overdue", line: "20 h over"),
            Case(name: "one and a half intervals", task: hours(100, 50), meter: 200, status: "overdue", word: "overdue", line: "50 h over"),
            Case(name: "the date is soon", task: days(30, "2026-11-26T12:00:00.000Z"), meter: 0, status: "warning", word: "warning", line: "2 days left"),
            Case(name: "due this moment", task: days(30, "2026-11-24T12:00:00.000Z"), meter: 0, status: "due", word: "due", line: "0 days left"),
            Case(name: "due earlier today", task: days(30, "2026-11-23T18:00:00.000Z"), meter: 0, status: "due", word: "due", line: nil),
            Case(name: "a whole day over", task: days(30, "2026-11-23T12:00:00.000Z"), meter: 0, status: "due", word: "overdue", line: "1 day over"),
            Case(name: "hours just due, date a week over", task: both.merging(days(30, "2026-11-17T12:00:00.000Z")) { $1 },
                 meter: 100, status: "due", word: "overdue", line: "7 days over"),
            Case(name: "hours well over, date far off", task: both.merging(days(365, "2026-12-01T12:00:00.000Z")) { $1 },
                 meter: 110, status: "due", word: "overdue", line: "10 h over"),
            Case(name: "put off, and past the new hour",
                 task: both.merging(["lastDoneAt": .string("2026-10-01T12:00:00.000Z"), "inspectedAt": .string("2026-11-01T12:00:00.000Z"),
                                     "inspectedHours": .number(100), "deferUntilHours": .number(125)]) { $1 },
                 meter: 130, status: "due", word: "overdue", line: "5 h over"),
            Case(name: "no interval", task: [:], meter: 500, status: "ok", word: "ok", line: nil),
        ]
    }

    private func line(_ task: [String: JSONValue], _ st: CareRules.Status) -> String? {
        func n(_ k: String) -> Double? { if case .number(let v)? = task[k] { return v }; return nil }
        return CareWords.left(CareBook.Task(id: "T", machineId: "M", name: "x", careTaskId: nil, intervalHours: n("intervalHours"),
                                            intervalDays: n("intervalDays"), status: st, rank: 0, hoursUnknown: false))
    }

    private func bare(_ s: String?) -> String? { s?.filter { !"\u{2068}\u{2069}".contains($0) } }

    func testTheWordAndTheLineAgree() throws {
        L10n.setLanguage(.en)
        let at = try XCTUnwrap(CareRules.parseISO(now))
        for c in cases {
            let st = CareRules.taskStatus(c.task, machineHours: c.meter, nowMs: at)
            XCTAssertEqual(st.status, c.status, c.name)
            XCTAssertEqual(CareRules.statusWord(st), c.word, c.name)
            XCTAssertEqual(bare(line(c.task, st)), c.line, c.name)
        }
    }

    /// Part of a day over is not a day: 1.9 days late says one.
    func testDaysOverAreWholeDays() {
        L10n.setLanguage(.en)
        let st = CareRules.Status(status: "due", hoursRemaining: nil, daysRemaining: -1.9, deferred: false)
        XCTAssertEqual(bare(line(["intervalDays": .number(30)], st)), "1 day over")
    }

    // MARK: - The sample shop

    func testTheSampleCareTasksAreTheAppsOwnNamesInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let keys = ["carbon_rods": "carbon_rods", "carbon_filter": "filter", "plate": "plate", "rods": "rods",
                    "ptfe": "ptfe", "fep": "fep", "ipa": "ipa", "vat": "vat"]
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
            let js = try String(contentsOf: root.appending(path: "renderer/locales/\(lang).js"), encoding: .utf8)
            guard case .array(let tasks)? = SampleShop.book(language: lang)["machMaintTasks"] else { return XCTFail("no care tasks") }
            XCTAssertEqual(tasks.count, 8, lang)
            for case .object(let t) in tasks {
                guard case .string(let name)? = t["name"], case .string(let id)? = t["careTaskId"] else { return XCTFail(lang) }
                let key = try XCTUnwrap(keys[id], id)
                XCTAssertTrue(js.contains("\"maint.t_\(key)\": \"\(name)\""), "\(lang) \(id): \(name)")
            }
        }
    }

    func testResinIsArabicInTheArabicSample() {
        for rows in ["inventory", "printLog"] {
            guard case .array(let list)? = SampleShop.book(language: "ar")[rows] else { return XCTFail(rows) }
            let materials = list.compactMap { v -> JSONValue? in if case .object(let o) = v { return o["material"] }; return nil }
            XCTAssertTrue(materials.contains(.string("راتنج")), rows)
            XCTAssertFalse(materials.contains(.string("Resin")), rows)
        }
    }

    // MARK: - Counted money words

    func testOnePaymentIsNotPayments() {
        L10n.setLanguage(.en)
        XCTAssertEqual([1, 5].map { L10n.format("today.past_payment", $0) }, ["1 payment overdue", "5 payments overdue"])
        XCTAssertEqual([1, 4].map { MoneyBlock.owedNote(owed: 5, overdue: true, days: $0) },
                       ["Payment overdue by 1 day", "Payment overdue by 4 days"])
        XCTAssertEqual([1, 2].map { L10n.count("pulse.waiting", $0) },
                       ["1 person on the waiting list", "2 people on the waiting list"])
    }

    // MARK: - Whose payment, and Needs you's second line

    func testThePaymentSheetNamesItsJob() {
        L10n.setLanguage(.en)
        let named = JobHeading(project: " Terrain tiles ", reference: "S-1045", client: "Tabletop Guild")
        XCTAssertEqual([named.title, named.line], ["Terrain tiles", "S-1045 · Tabletop Guild"])
        // No name: the number is the title, and is not said twice.
        let bare = JobHeading(project: "  ", reference: "S-1045", client: "Tabletop Guild")
        XCTAssertEqual([bare.title, bare.line], ["S-1045", "Tabletop Guild"])
        let alone = JobHeading(project: nil, reference: "S-1045", client: " ")
        XCTAssertEqual([alone.title, alone.line], ["S-1045", ""])
    }

    /// In Arabic the number and the printer are read first, as in English:
    /// the line starts right to left and each piece keeps its own direction.
    func testTheNumberAndThePrinterComeFirstInArabicToo() {
        L10n.setLanguage(.ar)
        XCTAssertEqual(JobHeading(project: "بلاطات", reference: "S-1045", client: "نادي ألعاب الطاولة").line,
                       "\u{200F}\u{2068}S-1045\u{2069} · \u{2068}نادي ألعاب الطاولة\u{2069}")
        XCTAssertEqual(["X1C", "ذراع درون"].joinedLine(), "\u{200F}\u{2068}X1C\u{2069} · \u{2068}ذراع درون\u{2069}")
    }

    func testALowSpoolsNameKeepsItsOrderInArabic() throws {
        L10n.setLanguage(.ar)
        let spool = try JSONDecoder().decode(InventorySpool.self, from: Data(
            #"{"id":"a","brand":"eSun","material":"ABS","weight":80}"#.utf8))
        guard spool.isLowStock else { return XCTFail("the made-up spool is not low") }
        let row = try XCTUnwrap(NeedsYou.rows(queue: [], spools: [spool], waiting: []).first)
        XCTAssertTrue(row.detail.hasPrefix("\u{200F}\u{2068}"), row.detail)
        XCTAssertTrue(row.detail.contains("\u{2068}" + spool.displayLabel + "\u{2069}"), row.detail)
    }

    // MARK: - Words that can be read (4.5:1)

    private func ratio(_ a: Color, _ b: Color, _ style: UIUserInterfaceStyle) -> Double {
        func light(_ c: Color) -> Double {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            UIColor(c).resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
            func l(_ v: CGFloat) -> Double { v <= 0.03928 ? Double(v) / 12.92 : pow((Double(v) + 0.055) / 1.055, 2.4) }
            return 0.2126 * l(r) + 0.7152 * l(g) + 0.0722 * l(b)
        }
        let x = light(a), y = light(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    /// The hint in an empty box and the words on a button that is off: the
    /// note's ink, on every ground they are drawn on.
    func testHintsAndOffButtonsCanBeRead() {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for (name, ground) in [("card", KhaytDesign.surface), ("sunk", KhaytDesign.sunk), ("ground", KhaytDesign.ground)] {
                XCTAssertGreaterThanOrEqual(ratio(KhaytDesign.note, ground, style), 4.5, "\(name), \(style.rawValue)")
            }
        }
    }

    /// No screen goes back to a faded brand or to the system's grey hint.
    func testNoFadedButtonAndNoSystemHint() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "KhaytCompanion/Views")
        for file in try FileManager.default.contentsOfDirectory(at: views, includingPropertiesForKeys: nil) where file.pathExtension == "swift" {
            let code = try String(contentsOf: file, encoding: .utf8)
            XCTAssertFalse(code.contains("KhaytDesign.brand.opacity(canSave") || code.contains("? 0.45 : 1), in: RoundedRectangle"), file.lastPathComponent)
            for line in code.split(separator: "\n") where line.contains("prompt: Text(") {
                XCTAssertTrue(line.contains(".searchable"), "\(file.lastPathComponent): \(line)")
            }
        }
    }
}

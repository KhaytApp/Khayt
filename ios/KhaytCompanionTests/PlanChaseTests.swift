import XCTest
import KhaytCore
@testable import KhaytCompanion

/// `test/fixtures/plan-chase-vectors.json` (#3216, money fuzz p1/p2) through
/// the phone's own path: the plan sheet reads what the job owes from the whole
/// book (a carry from a voided invoice, a gift card, a credit note, tax on
/// top), chases only the rows that cover it, shows no "next" once nothing is
/// owed, and a row is never collected in cash for money already paid.
final class PlanChaseTests: XCTestCase {
    private var dir: URL!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "plan-chase-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        engine = try Self.sharedEngine.get()
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private static var cases: [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/plan-chase-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let a)? = o["cases"] else { return [] }
        return a.compactMap { if case .object(let c) = $0 { return c }; return nil }
    }

    private func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    private func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    private func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    private func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    /// Noon on the case's day, here: `BookWriter.localDay` gives that day back.
    private func noon(_ day: String) -> Date {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .current
        let p = day.split(separator: "-").compactMap { Int($0) }
        return c.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 12))!
    }

    private func job(_ book: CompanionBook) throws -> [String: JSONValue] {
        for case .object(let o) in arr(try book.read()["printLog"]) where o["id"] == .string("N") { return o }
        return [:]
    }

    func testEveryChaseVectorThroughThePhonesPlanSheet() async throws {
        let cases = Self.cases
        XCTAssertGreaterThanOrEqual(cases.count, 8)
        var checked = 0
        for (n, c) in cases.enumerated() {
            let name = str(c["name"]) ?? "?"
            let today = str(c["today"]) ?? ""
            let now = noon(today)
            let book = CompanionBook(directory: dir.appending(path: "\(n)", directoryHint: .isDirectory))
            try FileManager.default.createDirectory(at: dir.appending(path: "\(n)"), withIntermediateDirectories: true)
            try book.replace(with: ["settings": c["settings"] ?? .object([:]), "printLog": c["book"] ?? .array([]),
                                    "clients": .array([])], scope: nil)
            let writer = BookWriter(book: book)
            var lastOwes: Double?
            var collectOwed: Double?
            var collected: [String: JSONValue] = [:]
            for said in arr(c["said"]).map(obj) {
                switch str(said["op"]) {
                case "due":
                    let s = try await writer.planSheet(orderId: "N", engine: engine, now: now)
                    let owes = num(said["owes"]) ?? -1
                    XCTAssertEqual(s.view.owedNow, owes, accuracy: 0.005, "\(name): owedNow from the whole book")
                    let due = Set(arr(said["due"]).compactMap(str))
                    XCTAssertEqual(s.chased, due, "\(name): the rows chased")
                    if owes <= 0.005 || s.frozen {
                        XCTAssertNil(s.next, "\(name): nothing owed or a frozen job shows no next")
                        XCTAssertFalse(s.rows.contains { s.late($0, today: today) }, "\(name): nothing red")
                    } else {
                        XCTAssertNotNil(s.next, "\(name): still owed, a next row")
                    }
                    lastOwes = s.view.owedNow
                case "overBilled":
                    let want = arr(said["over"]).map(obj)
                    let got = try lastOwes.flatMap { PaymentPlanRules.overBilled(try job(book), owedNow: $0) }
                    XCTAssertEqual(got, want.first.flatMap { num($0["over"]) }, "\(name): over-billed")
                case "collect":
                    // lib's recordRowPayment on the stored job, with the phone's own
                    // owedNow (the whole book). The phone's sheet, like the desktop's
                    // dialog, saves the draft first (applyPlan): a plan over what a
                    // carry left is refused over_owed there, with the trim offered.
                    let row = str(said["row"]) ?? ""
                    if collectOwed == nil {
                        let s = try await writer.planSheet(orderId: "N", engine: engine, now: now)
                        collectOwed = s.view.owedNow
                        collected = try job(book)
                        if s.open > s.view.owedNow + 0.005 { XCTAssertTrue(s.overOwed, "\(name): the sheet says over owed") }
                    }
                    let before = num(collected["paidAmount"]) ?? 0
                    var reason: String?
                    switch PaymentPlanRules.rowPayment(collected, rowId: .string(row), owedNow: collectOwed ?? 0) {
                    case .refused(let code): reason = code
                    case .pay(let pay, let total):
                        // What the row holds, read before the payment, as recordPlanRow does.
                        let taken = PaymentPlanRules.taken(collected, rowId: .string(row), pay: pay)
                        collected["paidAmount"] = .number(total)
                        PaymentPlanRules.stamp(&collected, rowId: .string(row), method: "cash", paidAt: today, taken: taken)
                        collectOwed = PaymentPlanRules.round2(max(0, (collectOwed ?? 0) - pay))
                    }
                    XCTAssertEqual(reason, str(said["reason"]), "\(name): \(row) refused for")
                    XCTAssertEqual(reason == nil, said["ok"] == .bool(true), "\(name): \(row) ok")
                    let after = num(collected["paidAmount"]) ?? 0
                    XCTAssertEqual(after, num(said["paidAmount"]) ?? -1, accuracy: 0.005, "\(name): \(row) paidAmount")
                    XCTAssertEqual(after - before, num(said["paid"]) ?? -1, accuracy: 0.005, "\(name): \(row) paid")
                    XCTAssertEqual(collectOwed ?? -1, num(said["owes"]) ?? -2, accuracy: 0.005, "\(name): \(row) owes after")
                default:
                    XCTFail("\(name): an op this test does not know: \(str(said["op"]) ?? "?")")
                }
                checked += 1
            }
        }
        XCTAssertGreaterThanOrEqual(checked, 14)
    }
}

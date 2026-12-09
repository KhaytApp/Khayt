import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #2981 read (Dev Hub): a carry onto a job counts as paid only when the money
/// rules are handed the WHOLE book (`ctx.orders`). Without it the carry counts
/// 0 and the job asks for money already settled. The engine's money calls take
/// it as an optional `orders:` that defaults to no carry — so a new Mac call
/// site that forgets it compiles and over-asks. This guard makes every call
/// site in the Mac app say what book it nets against.
struct CarryBookGuardTests {

    static let calls = ["owedRaw", "cashDue", "owedByOrder", "orderFigures", "billedAndPaidByOrder", "recordPayment",
                        "paymentStatus",
                        // A pay-later payment is recorded inside the check (lib recordPaid, #3141).
                        "bnplApplyCheck", "bnplApplyHeld"]

    /// Each `engine.<name>(` call's whole argument list, read to the matching
    /// parenthesis so a call broken over lines is read whole.
    static func callTexts(_ source: String, name: String) -> [String] {
        var out: [String] = []
        let opener = "engine.\(name)("
        var search = source.startIndex
        while let hit = source.range(of: opener, range: search..<source.endIndex) {
            var depth = 1
            var i = hit.upperBound
            while i < source.endIndex, depth > 0 {
                if source[i] == "(" { depth += 1 } else if source[i] == ")" { depth -= 1 }
                i = source.index(after: i)
            }
            out.append(String(source[hit.lowerBound..<i]))
            search = i
        }
        return out
    }

    @Test("every Mac call to the engine's money rules hands them the book (orders:)")
    func everyCallPassesTheBook() throws {
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".swift") }
        var seen = 0
        var missing: [String] = []
        for file in files {
            let source = try String(contentsOf: folder.appending(path: file), encoding: .utf8)
            for name in Self.calls {
                for call in Self.callTexts(source, name: name) {
                    seen += 1
                    if !call.contains("orders:") { missing.append("\(file): \(call.prefix(90))") }
                }
            }
        }
        #expect(seen >= 10, "the guard found only \(seen) calls: has the engine been renamed?")
        #expect(missing.isEmpty, Comment(rawValue: "no book handed to the money rules:\n" + missing.joined(separator: "\n")))
    }

    /// The engine's OWN JavaScript (#2981 second read): KPI_SCRIPT built its
    /// ctx as `{settings, clients}`, so the dashboard's outstanding ignored a
    /// carry while the desktop's counted it. Every engine function or script
    /// constant whose JS asks what a job OWES or how it stands must hand the
    /// money rules the book (`orders:` in a ctx, or `ctx.orders =`).
    static let owedRules = ["orderOwedRaw", "orderOwedBase", "statusOf", "cashDue", "recordPayment(", "isOutstanding"]

    /// The engine split into units: each `func` body, and each `let X = """…"""`
    /// script, named.
    static func engineUnits() throws -> [(name: String, text: String)] {
        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytCore")
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path)
            .filter { $0.hasPrefix("KhaytEngine") && $0.hasSuffix(".swift") }
        var units: [(String, String)] = []
        let start = /^(?:    (?:(?:public|private|internal|nonisolated|static|fileprivate) )*func (\w+)|(?:private |fileprivate )?let ([A-Z_]+) = """)/
        for file in files {
            let lines = try String(contentsOf: folder.appending(path: file), encoding: .utf8)
                .split(separator: "\n", omittingEmptySubsequences: false)
                .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            var name: String?
            var body: [Substring] = []
            func close() { if let name { units.append((name, body.joined(separator: "\n"))) } }
            for line in lines {
                if let m = line.firstMatch(of: start) {
                    close()
                    name = String(m.output.1 ?? m.output.2 ?? "?")
                    body = []
                }
                body.append(line)
            }
            close()
        }
        return units
    }

    /// Asks what a job owes or how it stands, but is not about payment
    /// STATUS of something else: print setups' `statusOf` is not money.
    static let notMoney: Set<String> = ["printSetups"]

    /// Every money ctx literal in a unit: `{ settings: … }` objects. The word
    /// `orders:` elsewhere in the unit is not enough — KPI_SCRIPT passed
    /// `kpiRows({ orders: ARG0 })` while the ctx it handed `orderOwedBase`
    /// was `{ settings, clients }`.
    static func ctxLiterals(_ text: String) -> [String] {
        let range = NSRange(text.startIndex..., in: text)
        // Any `{ … settings: … }` object: a ctx need not START with settings
        // (PAYMENT_SCRIPT's is `{ today, settings, received, orders }`).
        let re = try! NSRegularExpression(pattern: #"\{[^{}]*\bsettings:[^{}]*\}"#)
        return re.matches(in: text, range: range).compactMap { Range($0.range, in: text).map { String(text[$0]) } }
    }

    @Test("the engine's own JavaScript hands the book to every rule that asks what a job owes")
    func engineScriptsPassTheBook() throws {
        var offenders: [String] = []
        var checked = 0
        for unit in try Self.engineUnits() where !Self.notMoney.contains(unit.name) {
            guard Self.owedRules.contains(where: { unit.text.contains($0) }) else { continue }
            checked += 1
            // A unit that calls a money rule with no ctx literal at all (a bare
            // `call("KhaytOrderPayment", "statusOf", …)`) hands it no book.
            // `ctx.orders = …` sets the book on the ctx it was handed (openOrders).
            if unit.text.contains("ctx.orders =") { continue }
            let literals = Self.ctxLiterals(unit.text)
            // A Swift wrapper whose script holds the ctx (recordPayment →
            // PAYMENT_SCRIPT) hands the book across as an argument.
            if literals.isEmpty {
                if !(unit.text.contains(".array(orders)") || unit.text.contains(".array(book)")) {
                    offenders.append(unit.name)
                }
                continue
            }
            for literal in literals where !literal.contains("orders") {
                offenders.append("\(unit.name): \(literal.prefix(70))")
            }
        }
        #expect(checked >= 8, "the scan found only \(checked) money units: has it rotted?")
        #expect(offenders.isEmpty, Comment(rawValue: "money rules called without the book in: \(offenders.sorted())"))
    }

    /// Turki, Dec 4: a voided job paid before its void owes it back with no
    /// paid-after-void record, so the load's pass must not skip it.
    @Test("the load crosses for a job paid only before its void")
    func holdsPreVoidMoney() {
        let paid: JSONValue = .object(["id": .string("B"), "paidAmount": .number(300), "voidedAt": .string("2026-12-01")])
        #expect(Shop.holdsAfterVoidMoney(paid))
        let credited: JSONValue = .object(["id": .string("C"), "paidAmount": .number(50), "creditedAt": .string("2026-12-01")])
        #expect(Shop.holdsAfterVoidMoney(credited))
        let unpaid: JSONValue = .object(["id": .string("U"), "paidAmount": .number(0), "voidedAt": .string("2026-12-01")])
        #expect(!Shop.holdsAfterVoidMoney(unpaid))
        let live: JSONValue = .object(["id": .string("L"), "paidAmount": .number(300)])
        #expect(!Shop.holdsAfterVoidMoney(live))
    }

    @Test("the reader takes a call broken over lines whole")
    func readsWholeCalls() {
        let src = "let a = try engine.cashDue(order: f(x), settings: s,\n    orders: rows)\nlet b = engine.cashDue(order: o, settings: s)"
        let found = Self.callTexts(src, name: "cashDue")
        #expect(found.count == 2)
        #expect(found[0].hasSuffix("orders: rows)") && !found[1].contains("orders:"))
    }
}

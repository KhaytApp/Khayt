import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac paper's money (`Invoice.amount`, #3136 review) is lib/tax.js
/// `formatAt` exactly, at two digits and at three, and prints each story of
/// `test/fixtures/three-digit-vectors.json` as its `paper` says.
@MainActor
struct InvoiceAmountDigitsTests {

    @Test("Invoice.amount is lib formatAt on halves, negatives and large figures, at 2 and 3 digits")
    func amountIsFormatAt() async throws {
        let engine = try KhaytEngine()
        let figures: [Double] = [0, 0.5, 1.0005, 1.0015, 2.675, 12.9625, 12.345, 12.3449999, 7.7775,
                                 -0.0005, -12.345, 0.004, 0.005, 1_234_567.8915, 99.995, 1e-9]
        for n in figures {
            for d in [2, 3] {
                let js = try await engine.formatAtForTests(n, digits: d)
                #expect(Invoice.amount(n, digits: d) == js, Comment(rawValue: "\(n) at \(d): mac \(Invoice.amount(n, digits: d)) lib \(js)"))
            }
        }
    }

    @Test("every three-digit story's paper prints as the fixture's strings")
    func paperStrings() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/three-digit-vectors.json")
        guard case .object(let file) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let stories)? = file["vectors"] else { Issue.record("no vectors"); return }
        var checked = 0
        for case .object(let s) in stories {
            guard case .object(let paper)? = s["paper"], case .object(let inv)? = s["invoice"] else { continue }
            let digits = s["digits"] == .number(3) ? 3 : 2
            let name = { if case .string(let n)? = s["name"] { return n }; return "?" }()
            for key in ["net", "vat", "total"] {
                guard case .number(let n)? = inv[key], case .string(let want)? = paper[key] else { continue }
                #expect(Invoice.amount(n, digits: digits) == want, Comment(rawValue: "\(name) \(key)"))
                checked += 1
            }
            if case .array(let notes)? = s["notes"], case .array(let printed)? = paper["notes"] {
                for (note, want) in zip(notes, printed) {
                    guard case .object(let o) = note, case .number(let total)? = o["total"],
                          case .string(let w) = want else { continue }
                    #expect(Invoice.amount(total, digits: digits) == w, Comment(rawValue: "\(name) note"))
                    checked += 1
                }
            }
            if case .number(let owed)? = s["owed"], case .string(let want)? = paper["owed"] {
                #expect(Invoice.amount(owed, digits: digits) == want, Comment(rawValue: "\(name) owed"))
                checked += 1
            }
        }
        #expect(checked >= 20, "\(checked) printed figures checked")
    }
}

extension KhaytEngine {
    /// Test-only: lib/tax.js `formatAt`, the printed form of a money figure.
    func formatAtForTests(_ n: Double, digits: Int) throws -> String {
        try runtime.call2("KhaytTax.formatAt(ARG0, ARG1)", [.number(n), .number(Double(digits))], as: String.self)
    }
}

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

extension InvoiceAmountDigitsTests {
    @Test("every milestone story's proforma prints its line, VAT and total as the fixture says, at the job's digits")
    func milestoneProformas() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/three-digit-vectors.json")
        guard case .object(let file) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let stories)? = file["milestones"] else { Issue.record("no milestones"); return }
        #expect(stories.count >= 4)
        for case .object(let s) in stories {
            guard case .string(let currency)? = s["currency"], case .string(let mode)? = s["mode"],
                  case .number(let percent)? = s["percent"], case .number(let price)? = s["price"],
                  case .number(let amount)? = s["amount"], case .object(let paper)? = s["paper"] else { continue }
            let name = { if case .string(let n)? = s["name"] { return n }; return "?" }()
            let settings: [String: JSONValue] = [
                "currency": .string(currency), "enableVat": .bool(true), "vatRate": .number(percent),
                "tax": .object(["name": .string("VAT"), "mode": .string(mode), "registration": .string("VAT No."),
                                "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(percent)])])]),
                "bizEn": .string("Al-Athar"),
            ]
            var row: [String: JSONValue] = ["id": .string("J1"), "project": .string("Bracket"), "status": .string("pending"),
                                            "price": .number(price), "currency": .string(currency), "date": .string("2026-12-01")]
            if let md = s["moneyDigits"], md != .null { row["moneyDigits"] = md }
            let part = Milestone(id: "M1", label: "Deposit", percentage: 50, amount: amount, issuedAt: nil, dueDate: nil)
            let digits = InvoiceTaxStamp.liveDigits(.object(row))
            let paperIn = Invoice.Ingredients(
                row: .object(row), settings: settings, clients: [],
                // The job's currency in the table, as the app hands it (Invoice.currencyTable).
                currencies: [currency: .object(["symbol": .string(currency), "pos": .string("after")])],
                language: "en",
                sellerName: "Al-Athar", sellerAddress: "", sellerFields: [:], price: price,
                subtotal: price, taxTotal: 0, vatRate: percent, timestamp: "2026-12-01",
                proforma: true, milestone: part, digits: digits)
            let doc = try #require(await Invoice.document(paperIn, engine: engine, words: words), Comment(rawValue: name))
            for key in ["line", "vat", "total"] {
                guard case .string(let want)? = paper[key] else { continue }
                #expect(doc.html.contains(want), Comment(rawValue: "\(name): \(key) \(want) not printed"))
            }
        }
    }
}

extension KhaytEngine {
    /// Test-only: lib/tax.js `formatAt`, the printed form of a money figure.
    func formatAtForTests(_ n: Double, digits: Int) throws -> String {
        try runtime.call2("KhaytTax.formatAt(ARG0, ARG1)", [.number(n), .number(Double(digits))], as: String.self)
    }
}

import XCTest
import KhaytCore
@testable import KhaytCompanion

/// C1 (Figma 454:3): one money block. Owed is green at zero, amber past its
/// payment date, else ink; its note says which; the Total says "incl." only
/// when a tax line follows; the words are the desktop's in every language.
final class MoneyBlockTests: XCTestCase {
    func testOwedsColourAndNote() {
        XCTAssertEqual(MoneyBlock.owedTone(owed: 0, overdue: true), KhaytDesign.done, "nothing owed is green")
        XCTAssertEqual(MoneyBlock.owedTone(owed: 60, overdue: true), KhaytDesign.attention, "late money is amber, not red")
        XCTAssertEqual(MoneyBlock.owedTone(owed: 60, overdue: false), KhaytDesign.ink)
        XCTAssertEqual(MoneyBlock.owedNote(owed: 0, overdue: false, days: nil), L10n.tr("pay.paid_in_full"))
        XCTAssertNil(MoneyBlock.owedNote(owed: 60, overdue: false, days: nil))
        XCTAssertEqual(MoneyBlock.owedNote(owed: 60, overdue: true, days: nil), L10n.tr("orders.overdue"), "a plan's own dates")
        XCTAssertNotNil(MoneyBlock.owedNote(owed: 60, overdue: true, days: 9)?.range(of: "9"))
    }

    func testTotalSaysInclOnlyWithTax() {
        XCTAssertEqual(MoneyBlock.totalLabel(hasVat: false), L10n.tr("job.money.price"))
        XCTAssertEqual(MoneyBlock.totalLabel(hasVat: true), L10n.tr("job.money.total_incl"))
    }

    func testVatLabelIsTheProfilesNameAndRate() {
        let before = L10n.currentLanguage
        defer { L10n.setLanguage(before) }
        L10n.setLanguage(.en)
        XCTAssertEqual(BookWriter.vatLabel(name: "VAT", percent: 15), "VAT 15%")
        XCTAssertEqual(BookWriter.vatLabel(name: " ", percent: 5), "5%")
    }

    func testDaysPastPaymentFromTheTermsNotTheDelivery() {
        let clients: [JSONValue] = [.object(["id": .string("c30"), "paymentTermsDays": .number(30)])]
        let net30: [String: JSONValue] = ["id": .string("j"), "date": .string("2026-11-01"), "dueDate": .string("2026-11-03"),
                                          "clientId": .string("c30")]
        XCTAssertEqual(BookWriter.daysPastPayment(order: net30, clients: clients, today: "2026-12-14"), 13)
        XCTAssertNil(BookWriter.daysPastPayment(order: net30, clients: clients, today: "2026-12-01"), "due on day 30")
        var plan = net30
        plan["instalments"] = .array([.object(["amount": .number(10), "dueDate": .string("2026-11-02")])])
        XCTAssertNil(BookWriter.daysPastPayment(order: plan, clients: clients, today: "2026-12-14"), "a plan's rows have dates")
    }

    func testOwedsAmberSkipsAPlanInAnotherCurrency() {
        let settings: [String: JSONValue] = ["currency": .string("SAR")]
        var o: [String: JSONValue] = ["id": .string("j"), "status": .string("printing"), "date": .string("2026-11-01"),
                                      "price": .number(100)]
        XCTAssertTrue(BookReader.owedLineOverdue(o, owedInShopCurrency: 100, settings: settings, clients: [], today: "2026-12-14"))
        o["currency"] = .string("USD")
        o["instalments"] = .array([.object(["amount": .number(100), "dueDate": .string("2026-11-02")])])
        XCTAssertFalse(BookReader.owedLineOverdue(o, owedInShopCurrency: 375, settings: settings, clients: [], today: "2026-12-14"))
    }

    /// The new words are the desktop's (renderer/locales), in all nine.
    func testTheWordsAreTheDesktops() throws {
        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let langs = ["en": "en", "ar": "ar", "de": "de", "es": "es", "fr": "fr", "ja": "ja", "pt-BR": "pt-BR", "tr": "tr", "zh-Hans": "zh"]
        for (dir, lang) in langs {
            let t = try XCTUnwrap(NSDictionary(contentsOf: ios.appending(path: "KhaytCompanion/Resources/\(dir).lproj/Localizable.strings"))
                                  as? [String: String])
            let js = try String(contentsOf: ios.deletingLastPathComponent().appending(path: "renderer/locales/\(lang).js"), encoding: .utf8)
            func desk(_ k: String) throws -> String {
                let re = try NSRegularExpression(pattern: "\"" + NSRegularExpression.escapedPattern(for: k) + "\": \"([^\"]*)\"")
                let m = try XCTUnwrap(re.firstMatch(in: js, range: NSRange(js.startIndex..., in: js)), "\(lang) \(k)")
                return String(js[Range(m.range(at: 1), in: js)!])
            }
            XCTAssertEqual(t["job.money.remind"], try desk("dash.reminder_send"), dir)
            XCTAssertEqual(t["job.money.days_overdue"], try desk("oe.due_overdue").replacingOccurrences(of: "{n}", with: "%@"), dir)
            XCTAssertTrue(try desk("pay.owed_after").hasPrefix(try XCTUnwrap(t["job.money.owed_after"])), dir)
            XCTAssertTrue(try XCTUnwrap(t["job.money.total_incl"]).hasPrefix(try desk("common.total")), dir)
        }
    }
}

/// Dev Hub, Dec 14: the double-tap test failed once in a full run. Alone it
/// passes 50 of 50: the route's key makes two OVERLAPPING sends one payment,
/// and under load the test's first send could be answered before the second
/// began. The sheet's own guard is what stops a second tap: every money write
/// on it returns while one is saving.
final class PaymentSheetSecondTapTests: XCTestCase {
    func testEveryMoneyWriteOnTheSheetReturnsWhileSaving() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/RecordPaymentSheet.swift")
        let code = try String(contentsOf: url, encoding: .utf8)
        for name in ["save()", "answer(_ choice", "askAgain(_ choice", "recordRefund(_ amount"] {
            let start = try XCTUnwrap(code.range(of: "private func \(name)"), name)
            let head = code[start.upperBound...].prefix(400)
            let guardAt = try XCTUnwrap(head.range(of: "!isSaving"), "\(name) sends again while saving")
            let setAt = try XCTUnwrap(head.range(of: "isSaving = true"), name)
            XCTAssertLessThan(guardAt.lowerBound, setAt.lowerBound, "\(name): the guard comes first")
        }
    }
}

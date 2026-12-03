import Testing
import Foundation
@testable import KhaytCore

/// The Hijri date on a Mac invoice.
///
/// "Show Hijri date" is on by default, and the desktop prints the Umm al-Qura
/// date beside the issue date on a bilingual invoice. The Mac's invoice script
/// handed the shared document `hijriDate: function () { return ''; }`, so the
/// switch did nothing on the Mac — no invoice ever carried the date (Dec 3
/// feature review). It now calls `lib/hijri-date.js`, the desktop's formatter.
struct InvoiceHijriTests {

    static func html(useHijri: Bool, language: String = "ar",
                     arabicNumerals: Bool = false) async throws -> String {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = [
            "bizEn": .string("Tuwaiq Additive"), "bizAr": .string("تويق أدتف"),
            "currency": .string("SAR"), "vatEnabled": .bool(false),
            "useHijri": .bool(useHijri), "useArabicNumerals": .bool(arabicNumerals),
        ]
        let order: JSONValue = .object([
            "id": .string("ORD-01000"), "project": .string("Turbine bracket"),
            "price": .number(560.51), "date": .string("2026-07-02"),
            "status": .string("completed"),
        ])
        let doc = try await engine.invoiceHtml(
            order: order, settings: settings, clients: [],
            currencies: ["SAR": .object(["code": .string("SAR"), "symbol": .string("﷼"),
                                         "decimals": .number(2)])],
            language: language,
            money: ["total": .string("560.51"), "subtotal": .string("560.51"),
                    "subtotalShown": .string("560.51"), "vatAmount": .string("0.00"),
                    "vatRate": .number(0), "shipping": .number(0),
                    "payQrSvg": .string("")],
            sellerFields: ["biz": .string("Tuwaiq Additive")])
        return doc.html
    }

    /// 2 July 2026 is 17 Muharram 1448 — the same string the desktop prints.
    @Test func theSwitchPrintsTheHijriDate() async throws {
        let out = try await Self.html(useHijri: true)
        #expect(out.contains("1448/01/17"), "an Arabic invoice with Show Hijri date on carries no Hijri date")
    }

    /// The row's digits follow "Arabic numerals", like every other figure on
    /// an Arabic invoice: ١٤٤٨/٠١/١٧, not 1448/01/17.
    @Test func theHijriRowFollowsArabicNumerals() async throws {
        let out = try await Self.html(useHijri: true, arabicNumerals: true)
        #expect(out.contains("١٤٤٨/٠١/١٧"), "the Hijri row ignores the Arabic numerals setting")
        #expect(!out.contains("1448/01/17"))
    }

    @Test func switchedOffThereIsNone() async throws {
        let out = try await Self.html(useHijri: false)
        #expect(!out.contains("1448/01/17"))
    }
}

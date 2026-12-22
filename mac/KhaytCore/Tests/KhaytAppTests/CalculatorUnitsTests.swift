import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, C1/C4/F4: every calculator rate says what it is per, the currency is the mark the
/// rest of the app draws (never the code), and time is "hours" as New Job writes it.
@MainActor
struct CalculatorUnitsTests {

    static func units(_ words: Words, _ currency: String) -> [String: String] {
        Dictionary(uniqueKeysWithValues: Calculator.rateUnits(currency: currency, words: words).map { ($0.field, $0.unit) })
    }

    @Test("C1: labour and wear are per hour, electricity per kWh, all in the currency's mark")
    func english() async throws {
        let engine = try KhaytEngine()
        let en = Words(); await en.load("en", engine: engine)
        let mark = Money.mark("SAR")
        let u = Self.units(en, "SAR")
        #expect(u["laborRate"] == "\(mark) per hour")
        #expect(u["wearRate"] == "\(mark) per print hour")
        #expect(u["elecRate"] == "\(mark) per kWh")
        #expect(u["elecRate"] == en.callIt("mac.setup_per_kwh", ["mark": .string(mark)]), "F4: the setup sheet's words")
        #expect(u["prepTime"] == "hours" && u["postTime"] == "hours", "C4: hours, not hrs")
        #expect(u["powerDraw"] == "W")
        #expect(Set(u.keys) == ["laborRate", "prepTime", "postTime", "wearRate", "powerDraw", "elecRate"])
        // Another currency keeps its code, and it is still per hour.
        #expect(Self.units(en, "USD")["laborRate"] == "USD per hour")
    }

    @Test("C1: in Arabic the units are Arabic too, watts included")
    func arabic() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        let mark = Money.mark("SAR")
        let u = Self.units(ar, "SAR")
        #expect(u["laborRate"] == "\(mark) لكل ساعة")
        #expect(u["wearRate"] == "\(mark) لكل ساعة طباعة")
        #expect(u["elecRate"] == "\(mark) لكل كيلوواط ساعة")
        #expect(u["powerDraw"] == "واط")
        for (field, unit) in u {
            #expect(!unit.contains("SAR") || mark == "SAR", "\(field): \(unit)")
            #expect(unit.range(of: "[A-Za-z]", options: .regularExpression) == nil || mark == "SAR", "\(field): \(unit)")
        }
    }

    @Test("the calculator writes no bare currency code or Latin unit beside a rate")
    func source() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/Calculator.swift"), encoding: .utf8)
        #expect(!src.contains("unit: shop.currency)"))
        #expect(!src.contains("unit: \"W\")"))
        #expect(!src.contains("callIt(\"common.hours\")"))
    }
}

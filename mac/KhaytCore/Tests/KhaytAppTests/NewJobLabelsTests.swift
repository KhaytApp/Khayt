import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, J1–J3: the New Job sheet's part row says which figure is charged, its total carries a
/// currency and its tax, and "Price agreement applied" is said once.
@MainActor
struct NewJobLabelsTests {

    static func profile(_ mode: TaxProfile.Mode) -> TaxProfile {
        TaxProfile(name: "VAT", mode: mode, registration: "VAT No.",
                   rates: [.init(id: "vat", label: "VAT", percent: 15)])
    }

    @Test("J1: the agreed figure and the calculated one at the quantity; below is said only when it is")
    func agreedLine() {
        let below = NewJobSheet.agreedLine(agreed: 45, calculated: 127.18, qty: 1)
        #expect(below.agreed == 45 && below.calculated == 127.18 && below.below)
        let three = NewJobSheet.agreedLine(agreed: 15, calculated: 12, qty: 3)
        #expect(three.agreed == 45 && three.calculated == 36 && !three.below)
        // Half a cent is not "below": a figure that only rounds differently is not a loss.
        #expect(!NewJobSheet.agreedLine(agreed: 10, calculated: 10.004, qty: 1).below)
    }

    @Test("J2: tax inside the price says Includes, tax on top says +, an unregistered shop says nothing")
    func taxLine() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let name = Shop.taxLabel("VAT", words: words)

        let inside = try await engine.computeTax(45, profile: Self.profile(.inclusive))
        let inLine = try #require(NewJobSheet.taxLine(split: inside, mode: .inclusive, name: name, currency: "SAR", words: words))
        #expect(inLine.hasPrefix("Includes ") && inLine.contains(name) && inLine.contains("5.87"), "\(inLine)")

        let onTop = try await engine.computeTax(45, profile: Self.profile(.exclusive))
        let topLine = try #require(NewJobSheet.taxLine(split: onTop, mode: .exclusive, name: name, currency: "SAR", words: words))
        #expect(topLine.hasPrefix("+ ") && topLine.contains("6.75"), "\(topLine)")

        #expect(NewJobSheet.taxLine(split: nil, mode: .inclusive, name: name, currency: "SAR", words: words) == nil)
        #expect(NewJobSheet.taxLine(split: TaxSplit(subtotal: 0, taxTotal: 0), mode: .exclusive, name: name,
                                    currency: "SAR", words: words) == nil, "no tax in this total, no line")

        // A dinar's three fils are kept in the tax line too.
        let kwd = try #require(NewJobSheet.taxLine(split: TaxSplit(subtotal: 10, taxTotal: 0.5), mode: .exclusive,
                                                   name: name, currency: "KWD", words: words))
        #expect(kwd.contains("0.500"), "\(kwd)")
    }

    @Test("the new words exist in English and Arabic, and the sheet uses them")
    func wiring() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        #expect(ar.callIt("mac.agreed_price") == "السعر المتفق عليه")
        #expect(ar.callIt("mac.total_includes_tax", ["name": .string("ض"), "amount": .string("1")]) == "يشمل ض 1")

        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/NewJobSheet.swift"), encoding: .utf8)
        // J3: "Price agreement applied" is no longer said under the customer.
        #expect(!src.contains("agreementNote"))
        #expect(!src.contains("ce.pl_autofill"))
        // J2: the total is written with its currency, never a bare figure.
        #expect(!src.contains("quoted.map { Money.figure($0.total) }"))
        #expect(src.contains("Money.text($0.total, currency"))
    }
}

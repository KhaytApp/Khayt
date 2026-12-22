import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, S1/S2: the spool sheet's per-kilo figure is on the basis jobs are costed at, and the
/// net line says what it is ("Costed to jobs at", not "Costs a job").
@MainActor
struct SpoolCostBasisTests {

    static func lines(_ words: Words, cost: Double, vat: Double, reclaims: Bool, weight: Double = 1000)
        -> (perKilo: String?, costed: String?) {
        SpoolSheet.costLines(cost: cost, vatAmount: vat, reclaims: reclaims, isNew: true, weight: weight,
                             fullWeight: 0, currency: "SAR", taxName: "VAT", words: words)
    }

    @Test("S1: a shop that reclaims the tax sees the kilo before it, the same figure jobs are costed at")
    func reclaims() async throws {
        let engine = try KhaytEngine()
        let en = Words(); await en.load("en", engine: engine)
        let l = Self.lines(en, cost: 75, vat: 9.78, reclaims: true)
        let net = Money.text(65.22, "SAR")
        #expect(l.perKilo == "Per kilo \(net) before VAT", "\(l.perKilo ?? "nil")")
        #expect(l.costed == "Costed to jobs at \(net)", "\(l.costed ?? "nil")")
        #expect(CalculatorPart.netCost(paid: 75, vatAmount: 9.78, reclaims: true) == 65.22)
        // A 500 g roll: the kilo is twice the net price.
        let half = Self.lines(en, cost: 75, vat: 9.78, reclaims: true, weight: 500)
        #expect(half.perKilo == "Per kilo \(Money.text(130.44, "SAR")) before VAT", "\(half.perKilo ?? "nil")")
    }

    @Test("no tax taken out: the kilo is the price's, and no costed line")
    func noReclaim() async throws {
        let engine = try KhaytEngine()
        let en = Words(); await en.load("en", engine: engine)
        let gross = "Per kilo \(Money.text(75, "SAR"))"
        let a = Self.lines(en, cost: 75, vat: 9.78, reclaims: false)
        #expect(a.perKilo == gross && a.costed == nil)
        let b = Self.lines(en, cost: 75, vat: 0, reclaims: true)
        #expect(b.perKilo == gross && b.costed == nil)
        let c = Self.lines(en, cost: 0, vat: 0, reclaims: true, weight: 0)
        #expect(c.perKilo == nil && c.costed == nil)
    }

    @Test("the Arabic words, and the sheet no longer says Costs a job")
    func arabicAndSource() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        let l = Self.lines(ar, cost: 75, vat: 9.78, reclaims: true)
        #expect(l.costed?.hasPrefix("يُحتسب على الطلبات بـ ") == true, "\(l.costed ?? "nil")")
        #expect(l.perKilo?.hasPrefix("لكل كيلو ") == true && l.perKilo?.hasSuffix(" قبل VAT") == true)
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/SpoolSheet.swift"), encoding: .utf8)
        #expect(!src.contains("inv.costs_a_job"))
    }
}

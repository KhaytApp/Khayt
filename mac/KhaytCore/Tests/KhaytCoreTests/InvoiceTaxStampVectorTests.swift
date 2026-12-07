import Foundation
import Testing
@testable import KhaytCore

/// An issued invoice keeps the tax and the seller it was issued with
/// (`order.invoiceTax`, Electron #3120), through the Mac's own paths, against
/// `test/fixtures/invoice-tax-stamp-vectors.json` — the vectors the desktop's
/// `test/invoice-tax-stamp.test.js` and generator are held to.
///
/// Each case: the job is numbered through `ensureInvoiceNumber` with the
/// settings of the day it was issued (which stamps it), or carries a stamp as
/// synced; then, with the LATER settings, what the issued invoice says
/// (`invoiceSummary(issued: true)` — what `Invoice.asIssued` draws from), what
/// is owed (`grossRaw`), the VAT return's boxes for the job alone, and the
/// accountant's row (`invoiceRows` → `AccountingRows`) must all say `drawn`.
///
/// The vectors' `xml` (the ZATCA Phase 2 submission fields) is replayed
/// through the bundled `KhaytInvoiceDocument.zatcaXmlFields` on this Mac's
/// engine. The Mac builds no Phase 2 submission of its own; this holds the
/// shared builder, as the Mac bundles it, to the desktop's answer.
@MainActor
struct InvoiceTaxStampVectorTests {

    struct Drawn: Decodable {
        let percent: Double
        let mode: String
        let vat: Double
        let total: Double
        let vatNumber: String
        let bizEn: String
        let bizAr: String
        let addrEn: String
    }
    struct Boxes: Decodable { let box1: Double; let box2: Double; let box3: Double }
    /// The Phase 2 XML's fields the vectors pin.
    struct Xml: Decodable, Equatable {
        let total: Double; let subtotal: Double; let vatAmount: Double; let vatRate: Double
        let vatNumber: String; let sellerName: String
    }
    struct Vector: Decodable {
        let name: String
        let price: Double
        let issued: [String: JSONValue]?
        let givenStamp: JSONValue?
        let later: [String: JSONValue]
        let stamp: JSONValue?
        let drawn: Drawn
        let owed: Double
        let vatReturn: Boxes
        let xml: Xml
    }
    struct File: Decodable { let vectors: [Vector] }

    static func vectors() throws -> [Vector] {
        try JSONDecoder().decode(File.self, from: Data(contentsOf:
            CrossAppFixtureTests.fixture("invoice-tax-stamp-vectors.json"))).vectors
    }

    static func cents(_ n: Double) -> Double { (n * 100).rounded() / 100 }

    /// The job as the vector issues it: numbered on the Mac's path when it has
    /// issue-day settings, else carrying the given stamp as is.
    static func job(_ v: Vector, engine: KhaytEngine) async throws -> [String: JSONValue] {
        var order: [String: JSONValue] = [
            "id": .string("QUO-1"), "price": .number(v.price), "status": .string("pending"),
            // Accepted on the later day: an accepted quote's VAT falls on its
            // acceptance (`invoiceDateOf`), and the return asked is December's.
            "quoteAcceptedAt": .string("2026-12-01"),
        ]
        if let issued = v.issued {
            let numbered = try await engine.ensureInvoiceNumber(
                order: .object(order), settings: issued, year: 2026)
            #expect(numbered.number != nil, Comment(rawValue: "\(v.name): no number given"))
            guard case .object(let o) = numbered.order else {
                Issue.record("\(v.name): no order back"); return order
            }
            order = o
        }
        if let given = v.givenStamp, given != .null { order["invoiceTax"] = given }
        return order
    }

    @Test("all 23 vectors: the stamp, the drawn invoice, the Phase 2 XML fields, what is owed, the VAT return and the accountant's row")
    func vectors() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        #expect(all.count == 23, "the fixture lost or gained cases")
        // Every one, the empty-settings case included: numbering from `{}`
        // advances the counter into the settings before the stamp, and
        // `invoiceTaxOf` reads settings holding only counter keys as unloaded
        // (#3120, e08b3f07c), so no permanent "no VAT, no seller" stamp.
        for v in all {
            try await Self.check(v, engine: engine)
        }
    }

    static func check(_ v: Vector, engine: KhaytEngine) async throws {
        do {
            let order = try await Self.job(v, engine: engine)
            let what = Comment(rawValue: v.name)

            // THE STAMP the Mac's numbering path wrote is the stamp the desktop wrote.
            #expect((order["invoiceTax"] ?? .null) == (v.stamp ?? .null), what)

            // THE INVOICE AS DRAWN with the later settings.
            let summary = try await engine.invoiceSummary(
                order: .object(order), settings: v.later, issued: true, language: "en")
            let settings: [String: JSONValue]
            var percent: Double, mode: String, vat: Double, total: Double
            if let issued = summary.issued {
                settings = issued.settings(over: v.later)
                percent = issued.rate; mode = issued.mode
                vat = issued.taxTotal; total = issued.total
                #expect(issued.subtotal + issued.taxTotal == issued.total || abs(issued.subtotal + issued.taxTotal - issued.total) < 0.005, what)
                // The seller's name, resolved in the language asked for.
                #expect(issued.sellerName == v.drawn.bizEn, what)
                let ar = try await engine.invoiceSummary(
                    order: .object(order), settings: v.later, issued: true, language: "ar")
                #expect(ar.issued?.sellerName == v.drawn.bizAr, what)
            } else {
                // No usable stamp: live, as `Invoice.html` gathers it.
                settings = v.later
                let profile = try await engine.taxProfile(settings: v.later)
                let split = try await engine.taxed(v.price, settings: v.later)
                percent = profile.totalPercent; mode = profile.mode.rawValue
                vat = split.taxTotal; total = split.total
            }
            #expect(abs(percent - v.drawn.percent) < 1e-9, Comment(rawValue: "\(v.name): percent \(percent)"))
            #expect(mode == v.drawn.mode, what)
            #expect(vat == v.drawn.vat, Comment(rawValue: "\(v.name): vat \(vat)"))
            #expect(total == v.drawn.total, Comment(rawValue: "\(v.name): total \(total)"))
            #expect((JSSemantics.truthy(settings["vat"]) ? JSSemantics.text(settings["vat"]) : "") == v.drawn.vatNumber, what)
            #expect(try await engine.shopText("biz", settings: settings, language: "en") == v.drawn.bizEn, what)
            #expect(try await engine.shopText("biz", settings: settings, language: "ar") == v.drawn.bizAr, what)
            #expect(try await engine.shopText("addr", settings: settings, language: "en") == v.drawn.addrEn, what)

            // A PROFORMA is not issued: it never reads the stamp.
            let proforma = try await engine.invoiceSummary(
                order: .object(order), settings: v.later, issued: false, language: "en")
            #expect(proforma.issued == nil, what)

            // THE PHASE 2 XML, by the shared builder on this engine.
            let xml = try await engine.zatcaXmlFieldsForTests(order: .object(order), settings: v.later)
            #expect(xml == v.xml, Comment(rawValue: "\(v.name): xml \(xml)"))

            // WHAT IS OWED.
            let owed = try await engine.grossRaw(order: .object(order), settings: v.later)
            #expect(owed == v.owed, Comment(rawValue: "\(v.name): owed \(owed)"))

            // THE VAT RETURN, the job alone, completed on the later day.
            var done = order
            done["status"] = .string("completed")
            done["date"] = .string("2026-12-01")
            let ret = try await engine.vatReturn(
                orders: [.object(done)], expenses: [], settings: v.later, clients: [],
                currencies: [:], from: "2026-12-01", to: "2026-12-31",
                shopName: "", periodTitle: "")
            #expect(Self.cents(ret.box1) == v.vatReturn.box1, Comment(rawValue: "\(v.name): box1 \(ret.box1)"))
            #expect(Self.cents(ret.box2) == v.vatReturn.box2, Comment(rawValue: "\(v.name): box2 \(ret.box2)"))
            #expect(Self.cents(ret.box3) == v.vatReturn.box3, Comment(rawValue: "\(v.name): box3 \(ret.box3)"))

            // THE ACCOUNTANT'S ROW: the job's rate and mode.
            let rows = try await engine.invoiceRows([.object(done)], settings: v.later, clients: [])
            guard case .object(let row)? = rows.first else { Issue.record("\(v.name): no row"); return }
            if case .number(let rate)? = row["vatRate"] {
                #expect(abs(rate - v.drawn.percent) < 1e-9, Comment(rawValue: "\(v.name): row rate \(rate)"))
            } else { Issue.record("\(v.name): row has no rate") }
            #expect(row["taxMode"] == .string(v.drawn.mode), what)
        }
    }

    @Test("a stamped job among unstamped ones: only its row reads its stamp, the rest the shop's")
    func rowsArePerJob() async throws {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = ["enableVat": .bool(true), "vatRate": .number(20)]
        let stamp: JSONValue = .object([
            "mode": .string("exclusive"), "vatNumber": .string("1"), "seller": .object([:]),
            "rates": .array([.object(["id": .string("vat"), "percent": .number(15)])]),
        ])
        let orders: [JSONValue] = [
            .object(["id": .string("A"), "status": .string("completed"), "price": .number(100)]),
            .object(["id": .string("B"), "status": .string("completed"), "price": .number(100), "invoiceTax": stamp]),
            .object(["id": .string("C"), "status": .string("quote"), "price": .number(100), "invoiceTax": stamp]),
            .object(["id": .string("D"), "status": .string("completed"), "price": .number(100),
                     "invoiceTax": .object(["mode": .string("inclusive"), "rates": .string("x")])]),
        ]
        let rows = try await engine.invoiceRows(orders, settings: settings, clients: [])
        let byId = Dictionary(uniqueKeysWithValues: rows.compactMap { r -> (String, [String: JSONValue])? in
            guard case .object(let o) = r, case .string(let id)? = o["id"] else { return nil }
            return (id, o)
        })
        #expect(byId["A"]?["vatRate"] == .number(20))
        #expect(byId["A"]?["taxMode"] == .string("inclusive"))
        #expect(byId["B"]?["vatRate"] == .number(15))
        #expect(byId["B"]?["taxMode"] == .string("exclusive"))
        #expect(byId["C"] == nil, "a quote is not an invoice")
        #expect(byId["D"]?["vatRate"] == .number(20), "an unusable stamp reads the shop's")

        // And the JavaScript's own rows agree, row for row (`profileForOrder`).
        let js = try JSModule(["tax", "order-new", "invoice-document", "payment-terms", "accounting-rows"])
        let theirs = try js.value("KhaytAccountingRows.ordersToInvoiceRows(ARG0, { settings: ARG1, clients: [] })",
                                  [.array(orders), .object(settings)])
        guard case .array(let jsRows) = theirs else { Issue.record("no js rows"); return }
        #expect(jsRows.count == rows.count)
        for (mine, them) in zip(rows, jsRows) {
            guard case .object(let m) = mine, case .object(let t) = them else { continue }
            #expect(m["vatRate"] == t["vatRate"] && m["taxMode"] == t["taxMode"], Comment(rawValue: "\(m["id"] ?? .null)"))
        }
    }
}

extension KhaytEngine {
    /// Test-only: the bundled `zatcaXmlFields` (lib/invoice-document.js), the
    /// one builder for the printed and the submitted invoice, with a fixed id
    /// and counter (the vectors pin only the money, the VAT number and the
    /// seller). Not in Sources: the Mac submits no Phase 2 invoice.
    func zatcaXmlFieldsForTests(order: JSONValue, settings: [String: JSONValue]) throws
        -> InvoiceTaxStampVectorTests.Xml {
        try runtime.call2(
            "KhaytInvoiceDocument.zatcaXmlFields(ARG0, ARG1, { uuid: 'u', invoiceCounter: 1, lang: 'en' })",
            [order, .object(settings)], as: InvoiceTaxStampVectorTests.Xml.self)
    }
}

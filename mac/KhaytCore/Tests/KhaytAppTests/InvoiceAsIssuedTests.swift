import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac's invoice INGREDIENTS for an issued job (`Invoice.ingredients`,
/// #3120), against `test/fixtures/invoice-tax-stamp-vectors.json`: a shop
/// holding the LATER settings and the job, gathered exactly as
/// `Invoice.html(for:shop:)` gathers it, and what `document` then draws from
/// must be the vector's `drawn`. (`xml` is not replayed: the Mac builds no
/// Phase 2 submission.)
@MainActor
struct InvoiceAsIssuedTests {

    struct Drawn: Decodable {
        let percent: Double; let mode: String; let vat: Double; let total: Double
        let vatNumber: String; let bizEn: String; let bizAr: String; let addrEn: String
    }
    struct Vector: Decodable {
        let name: String
        let price: Double
        let issued: [String: JSONValue]?
        let givenStamp: JSONValue?
        let later: [String: JSONValue]
        let drawn: Drawn
    }
    struct File: Decodable { let vectors: [JSONValue] }

    /// Every case the fixture holds, less those carrying `then` or `held`
    /// (Electron #3135: a stamp held when the settings were lost — no Mac path
    /// yet), which are skipped rather than failed on decoding.
    static func vectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytAppTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // repo root
            .appending(path: "test/fixtures/invoice-tax-stamp-vectors.json")
        let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
        return try file.vectors.compactMap { raw in
            if case .object(let o) = raw, o["then"] != nil || o["held"] != nil { return nil }   // #3135
            return try JSONDecoder().decode(Vector.self, from: JSONEncoder().encode(raw))
        }
    }

    /// The job, numbered on the Mac's path with the issue-day settings (which
    /// stamps it), or carrying the given stamp.
    static func row(_ v: Vector, engine: KhaytEngine) async throws -> [String: JSONValue] {
        var order: [String: JSONValue] = [
            "id": .string("QUO-1"), "price": .number(v.price), "status": .string("completed"),
            "quoteAcceptedAt": .string("2026-11-20"), "date": .string("2026-11-20"),
            "project": .string("Bracket"), "client": .string("Acme"),
        ]
        if let issued = v.issued {
            let numbered = try await engine.ensureInvoiceNumber(order: .object(order), settings: issued, year: 2026)
            if case .object(let o) = numbered.order { order = o }
        }
        if let given = v.givenStamp, given != .null { order["invoiceTax"] = given }
        return order
    }

    /// A shop holding today's (the later) settings and the one job, as the
    /// Invoice button finds them.
    static func shop(_ v: Vector, row: [String: JSONValue]) async throws -> (Shop, Order) {
        let shop = Shop()
        await shop.load(.sample)
        shop.settingsValue = .object(v.later)
        shop.orderRows = [.object(row)]
        let job = try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(row)))
        return (shop, job)
    }

    @Test("every vector: the paper the invoice is drawn from says what the issued invoice says")
    func ingredients() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        #expect(all.count >= 23, "the fixture lost cases")
        for v in all {
            try await Self.check(v, engine: engine)
        }
    }

    static func check(_ v: Vector, engine: KhaytEngine) async throws {
        do {
            let what = Comment(rawValue: v.name)
            let row = try await Self.row(v, engine: engine)
            let (shop, job) = try await Self.shop(v, row: row)
            #expect(shop.words.language == "en", "the vectors' names are the English ones")
            let paper = try #require(await Invoice.ingredients(for: job, shop: shop), what)
            #expect(abs(paper.vatRate - v.drawn.percent) < 1e-9, Comment(rawValue: "\(v.name): rate \(paper.vatRate)"))
            #expect(paper.taxTotal == v.drawn.vat, Comment(rawValue: "\(v.name): vat \(paper.taxTotal)"))
            #expect(abs(paper.subtotal + paper.taxTotal - v.drawn.total) < 0.005,
                    Comment(rawValue: "\(v.name): total \(paper.subtotal + paper.taxTotal)"))
            #expect(Shop.plainString(paper.settings["vat"]) ?? "" == v.drawn.vatNumber, what)
            // An issued job names the seller it was issued by; a live one
            // keeps the shop's loaded name, as it always did.
            let stamped = InvoiceTaxStamp.issuedSettings(order: .object(row), settings: v.later) != nil
            #expect(paper.sellerName == (stamped ? v.drawn.bizEn : shop.shopName), what)
            #expect(paper.sellerFields["biz"] == .string(v.drawn.bizEn), what)
            #expect(paper.sellerAddress == v.drawn.addrEn, what)
            // The issued settings carry the issued mode to the document (`tax`).
            let mode = try await engine.taxProfile(settings: paper.settings).mode.rawValue
            #expect(mode == v.drawn.mode, what)
            // A PROFORMA is not issued: it never reads the stamp.
            let proforma = try #require(await Invoice.ingredients(for: job, shop: shop, proforma: true), what)
            #expect(proforma.settings == v.later, what)
        }
    }

    @Test("the reprint after a rename and a new VAT number prints the seller it was issued by; a proforma prints today's")
    func documentIsDrawnAsIssued() async throws {
        let engine = try KhaytEngine()
        let v = try #require(try Self.vectors().first { $0.later["bizEn"] == .string("New Name Ltd") })
        let row = try await Self.row(v, engine: engine)
        let (shop, job) = try await Self.shop(v, row: row)

        let issued = try #require(await Invoice.html(for: job, shop: shop))
        #expect(issued.html.contains("Al-Athar 3D Print Studio"))
        #expect(issued.html.contains("300000000000003"))
        #expect(!issued.html.contains("New Name Ltd"))
        #expect(!issued.html.contains("399999999999993"))

        let proforma = try #require(await Invoice.html(for: job, shop: shop, proforma: true))
        #expect(proforma.html.contains("New Name Ltd"))
    }
}

import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac's invoice INGREDIENTS for an issued job (`Invoice.asIssued`, #3120),
/// against `test/fixtures/invoice-tax-stamp-vectors.json`: the paper is
/// gathered from the LATER settings exactly as `Invoice.html(for:shop:)`
/// gathers it, and what `document` then draws from must be the vector's
/// `drawn`. (`xml` is not replayed: the Mac builds no Phase 2 submission.)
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
    struct File: Decodable { let vectors: [Vector] }

    static func vectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytAppTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // repo root
            .appending(path: "test/fixtures/invoice-tax-stamp-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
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

    /// What `Invoice.html(for:shop:)` gathers from today's settings.
    static func paper(_ v: Vector, row: [String: JSONValue], engine: KhaytEngine,
                      proforma: Bool = false) async throws -> Invoice.Ingredients {
        let profile = try await engine.taxProfile(settings: v.later)
        let split = profile.isRegistered ? try await engine.computeTax(v.price, profile: profile) : nil
        return Invoice.Ingredients(
            row: .object(row), settings: v.later, clients: [],
            currencies: ["SAR": .object(["symbol": .string("SAR")])], language: "en",
            sellerName: try await engine.shopText("biz", settings: v.later, language: "en"),
            sellerAddress: ShopFields.value("addr", v.later),
            sellerFields: ShopFields.document(v.later),
            price: v.price, subtotal: split?.subtotal ?? v.price, taxTotal: split?.taxTotal ?? 0,
            vatRate: profile.isRegistered ? profile.totalPercent : 0,
            timestamp: "2026-11-20", proforma: proforma)
    }

    @Test("every vector: the paper the invoice is drawn from says what the issued invoice says")
    func ingredients() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        #expect(all.count == 23)
        for v in all {
            if v.issued?.isEmpty == true {
                // KNOWN MISMATCH in lib/order-new.js, not the Mac's: see
                // `InvoiceTaxStampVectorTests` — numbering from `{}` writes the
                // counter first, so the "empty settings" guard never fires and
                // an empty stamp is written. Fails loudly once lib is fixed.
                await withKnownIssue("lib/order-new.js stamps after the counter is written into empty settings") {
                    try await Self.check(v, engine: engine)
                }
            } else {
                try await Self.check(v, engine: engine)
            }
        }
    }

    static func check(_ v: Vector, engine: KhaytEngine) async throws {
        do {
            let what = Comment(rawValue: v.name)
            let row = try await Self.row(v, engine: engine)
            let (paper, summary) = await Invoice.asIssued(
                try await Self.paper(v, row: row, engine: engine), engine: engine)
            #expect(summary != nil, what)
            #expect(abs(paper.vatRate - v.drawn.percent) < 1e-9, Comment(rawValue: "\(v.name): rate \(paper.vatRate)"))
            #expect(paper.taxTotal == v.drawn.vat, Comment(rawValue: "\(v.name): vat \(paper.taxTotal)"))
            #expect(abs(paper.subtotal + paper.taxTotal - v.drawn.total) < 0.005,
                    Comment(rawValue: "\(v.name): total \(paper.subtotal + paper.taxTotal)"))
            #expect(Shop.plainString(paper.settings["vat"]) ?? "" == v.drawn.vatNumber, what)
            #expect(paper.sellerName == v.drawn.bizEn, what)
            #expect(paper.sellerFields["biz"] == .string(v.drawn.bizEn), what)
            #expect(paper.sellerAddress == v.drawn.addrEn, what)
            // The issued settings carry the issued mode to the document (`tax`).
            let mode = try await engine.taxProfile(settings: paper.settings).mode.rawValue
            #expect(mode == v.drawn.mode, what)
        }
    }

    @Test("the reprint after a rename and a new VAT number prints the seller it was issued by; a proforma prints today's")
    func documentIsDrawnAsIssued() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        let v = try #require(try Self.vectors().first { $0.later["bizEn"] == .string("New Name Ltd") })
        let row = try await Self.row(v, engine: engine)

        let issued = try #require(await Invoice.document(
            try await Self.paper(v, row: row, engine: engine), engine: engine, words: words))
        #expect(issued.html.contains("Al-Athar 3D Print Studio"))
        #expect(issued.html.contains("300000000000003"))
        #expect(!issued.html.contains("New Name Ltd"))
        #expect(!issued.html.contains("399999999999993"))

        let proforma = try #require(await Invoice.document(
            try await Self.paper(v, row: row, engine: engine, proforma: true), engine: engine, words: words))
        #expect(proforma.html.contains("New Name Ltd"))
    }
}

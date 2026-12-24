import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// An invoice's tax QR is kept on the job when the invoice is first drawn, and drawn again from there.
extension LibraryEditPerfTests {
    private static func qrBook(_ job: [String: JSONValue]) -> [String: JSONValue] {
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["bizEn": .string("Athar"), "currency": .string("SAR"), "enableZatca": .bool(true),
                                    "enableVat": .bool(true), "vatRate": .number(15), "vat": .string("300000000000003")])
        root["clients"] = .array([.object(["id": .string("KW"), "nameEn": .string("Ann"), "currency": .string("KWD")])])
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Hook"), "price": .number(1150),
                                            "invoiceNumber": .string("INV-2026-0001"), "status": .string("completed"),
                                            "date": .string("2026-11-28")].merging(job) { $1 })])
        return root
    }
    private static func paper(_ build: Shop.InvoiceBuild) -> String? {
        if case .paper(let doc, _) = build { return doc.html }
        return nil
    }
    private static func kept(_ shop: Shop) -> [String: JSONValue]? {
        guard case .object(let job)? = shop.orderRow("a1b2c3"), case .object(let qr)? = job["invoiceQr"] else { return nil }
        return qr
    }

    @Test("the first print keeps its tax QR on the job, and a second print writes nothing")
    func qr_keptOnce() async throws {
        try await withPerfBook(Self.qrBook([:])) { shop, _ in
            let first = try #require(Self.paper(await shop.invoiceDocument(for: "a1b2c3")))
            #expect(first.contains("alt=\"ZATCA\""))
            let qr = try #require(Self.kept(shop))
            #expect(qr["text"] != nil && qr["currency"] == .string("SAR"))
            let row = shop.orderRow("a1b2c3")
            let again = try #require(Self.paper(await shop.invoiceDocument(for: "a1b2c3")))
            #expect(again.contains("alt=\"ZATCA\""))
            #expect(shop.orderRow("a1b2c3") == row)
        }
    }

    @Test("a customer billed in dinars with no saved rate: no QR, the paper says why, and that is kept")
    func qr_refusalKept() async throws {
        let job: [String: JSONValue] = ["clientId": .string("KW"), "currency": .string("KWD")]
        try await withPerfBook(Self.qrBook(job)) { shop, _ in
            let html = try #require(Self.paper(await shop.invoiceDocument(for: "a1b2c3")))
            #expect(!html.contains("alt=\"ZATCA\""))
            #expect(html.contains(shop.words.callIt("inv.qr_foreign_currency")))
            #expect(Self.kept(shop)?["refused"] == .array([.string("inv.qr_foreign_currency")]))
        }
    }

    @Test("a QR that can't be saved on the job is said, and the paper is still given")
    func qr_notSavedIsSaid() async throws {
        try await withPerfBook(Self.qrBook([:])) { shop, url in
            // A book this Mac can no longer read refuses the write.
            try Data("not a book".utf8).write(to: url)
            let html = try #require(Self.paper(await shop.invoiceDocument(for: "a1b2c3")))
            #expect(html.contains("alt=\"ZATCA\""))
            #expect(shop.moveProblem?.isEmpty == false)
        }
    }

    @Test("another computer kept its QR first: the paper is drawn again, with that one")
    func qr_otherComputersIsPrinted() async throws {
        var theirs: [String: JSONValue] = [:]
        try await withPerfBook(Self.qrBook([:])) { shop, _ in
            _ = await shop.invoiceDocument(for: "a1b2c3")
            theirs = try #require(Self.kept(shop))
        }
        theirs["text"] = .string("AQpUaGVpciBTaG9wAg8zMDAwMDAwMDAwMDAwMDMDFDIwMjYtMTEtMjhUMDk6MDA6MDBaBAcxMTUwLjAwBQYxNTAuMDA=")
        let kept = theirs
        try await withPerfBook(Self.qrBook([:])) { shop, url in
            // Written since this Mac read its book.
            var root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .array(var jobs)? = root["printLog"], case .object(var job)? = jobs.first else {
                Issue.record("shape"); return
            }
            job["invoiceQr"] = .object(kept)
            jobs[0] = .object(job)
            root["printLog"] = .array(jobs)
            try JSONEncoder().encode(root).write(to: url)
            #expect(Self.kept(shop) == nil)
            let html = try #require(Self.paper(await shop.invoiceDocument(for: "a1b2c3")))
            #expect(Self.kept(shop) == kept)
            #expect(html.contains(try #require(Invoice.qrTag("AQpUaGVpciBTaG9wAg8zMDAwMDAwMDAwMDAwMDMDFDIwMjYtMTEtMjhUMDk6MDA6MDBaBAcxMTUwLjAwBQYxNTAuMDA="))))
            #expect(shop.moveProblem == nil)
        }
    }

    @Test("looking at the invoice keeps nothing; giving it keeps its QR, once")
    func qr_lookingKeepsNothing() async throws {
        try await withPerfBook(Self.qrBook([:])) { shop, _ in
            let row = shop.orderRow("a1b2c3")
            guard case .paper(let doc, _) = await shop.invoiceDocument(for: "a1b2c3", keep: false) else {
                Issue.record("refused"); return
            }
            #expect(doc.html.contains("alt=\"ZATCA\""))
            #expect(shop.orderRow("a1b2c3") == row)
            #expect(await shop.invoiceToGive("a1b2c3", doc, drawnFrom: row) == nil)
            let qr = Self.kept(shop)
            #expect(qr != nil)
            // Shared after it was saved: the same paper, and nothing more is written.
            let after = shop.orderRow("a1b2c3")
            #expect(await shop.invoiceToGive("a1b2c3", doc, drawnFrom: row) == nil)
            #expect(shop.orderRow("a1b2c3") == after)
        }
    }

    @Test("the job moved while the invoice was open: the paper given is drawn again, with its own QR")
    func qr_movedWhileOpen() async throws {
        try await withPerfBook(Self.qrBook([:])) { shop, _ in
            guard case .paper(let doc, _) = await shop.invoiceDocument(for: "a1b2c3", keep: false) else {
                Issue.record("refused"); return
            }
            var old = try #require(shop.orderRow("a1b2c3"))
            if case .object(var o) = old { o["price"] = .number(2300); old = .object(o) }
            let given = await shop.invoiceToGive("a1b2c3", doc, drawnFrom: old)
            #expect(given.flatMap(Self.paper) != nil)
            #expect(Self.kept(shop) != nil)
        }
    }

    @Test("nothing is kept for a proforma")
    func qr_notKept() async throws {
        try await withPerfBook(Self.qrBook([:])) { shop, _ in
            _ = await shop.invoiceDocument(for: "a1b2c3", proforma: true)
            #expect(Self.kept(shop) == nil)
        }
    }

    @Test("a paper drawn from a job another computer has since renumbered or kept is not written over it")
    func qr_sameInvoice() {
        let a: [String: JSONValue] = ["invoiceNumber": .string("INV-1"), "price": .number(1)]
        #expect(Shop.sameInvoice(a, ["invoiceNumber": .string("INV-1"), "price": .number(2)]))
        #expect(!Shop.sameInvoice(a, ["invoiceNumber": .string("INV-2")]))
        #expect(!Shop.sameInvoice(["invoiceNumber": .string("INV-1"), "invoiceQr": .object([:])], a))
    }
}

import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac's credit notes at the job's digits and in its issued tax (#3136
/// review, item 2): `Shop.applyCredit`, the write `issueCreditNote` makes,
/// on the first story of `test/fixtures/three-digit-vectors.json` — BHD
/// 12.345 at 10% included, credited as 5 then 7.345: two notes worked to
/// the fils, the job fully credited, nothing left owing (Fable's sim: 12.35
/// notes, A/R at −0.005, and 0.003 left owing on a 119.003 job).
@MainActor
struct CreditNoteDigitsTests {

    static let stamp: JSONValue = .object([
        "name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                  "percent": .number(10), "compound": .bool(false)])]),
        "vatNumber": .string("300000000000003"), "seller": .object(["bizEn": .string("Al-Athar")]),
        "digits": .number(3),
    ])

    static func book(price: Double) -> [String: JSONValue] {
        [
            "settings": .object(["currency": .string("BHD"), "enableVat": .bool(true), "vatRate": .number(10)]),
            "printLog": .array([.object([
                "id": .string("J1"), "status": .string("completed"), "date": .string("2026-12-01"),
                "price": .number(price), "currency": .string("BHD"), "moneyDigits": .number(3),
                "invoiceNumber": .string("INV-2026-0001"), "invoiceTax": stamp,
            ])]),
        ]
    }

    static func notes(_ root: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let orders)? = root["printLog"], case .object(let o)? = orders.first,
              case .array(let notes)? = o["creditNotes"] else { return [] }
        return notes.compactMap { if case .object(let n) = $0 { return n }; return nil }
    }

    @Test("BHD 12.345 credited as 5 then 7.345: two fils notes with their VAT, the room at three digits, nothing left")
    func filsNotes() async throws {
        let engine = try KhaytEngine()
        var root = Self.book(price: 12.345)
        let job = try #require({ () -> JSONValue? in
            if case .array(let o)? = root["printLog"] { return o.first }; return nil }())
        #expect(try await engine.creditRoom(job, digits: InvoiceTaxStamp.orderDigits(job)) == 12.345)
        #expect(InvoiceTaxStamp.issuedTaxProfile(job)?.digits == 3)

        for (i, amount) in [5.0, 7.345].enumerated() {
            _ = try await Shop.applyCredit(&root, id: "J1", amount: amount, reason: "returned",
                                           engine: engine, now: Date(timeIntervalSince1970: 1_765_000_000 + Double(i)),
                                           noteId: "CN-\(i)", nothing: "nothing", gone: "gone")
        }
        let notes = Self.notes(root)
        #expect(notes.count == 2)
        // The fixture's notes: 5 → 4.546 + 0.454; 7.345 → 6.677 + 0.668.
        let want: [(Double, Double)] = [(4.546, 0.454), (6.677, 0.668)]
        for (note, (net, vat)) in zip(notes, want) {
            if case .object(let v)? = note["vat"], case .number(let n)? = v["net"], case .number(let t)? = v["vat"] {
                #expect(abs(n - net) < 1e-9, "net \(n) want \(net)")
                #expect(abs(t - vat) < 1e-9, "vat \(t) want \(vat)")
            } else {
                Issue.record("the note carries no VAT split: \(note)")
            }
        }
        let after = try #require({ () -> JSONValue? in
            if case .array(let o)? = root["printLog"] { return o.first }; return nil }())
        #expect(try await engine.creditRoom(after, digits: 3) == 0, "fully credited, to the fils")
    }

    @Test("a 2-digit job is credited exactly as before")
    func twoDigitsUnchanged() async throws {
        let engine = try KhaytEngine()
        var root = Self.book(price: 115)
        if case .array(var o)? = root["printLog"], case .object(var j) = o[0] {
            j["moneyDigits"] = nil; j["currency"] = .string("SAR")
            if case .object(var st)? = j["invoiceTax"] { st["digits"] = nil; j["invoiceTax"] = .object(st) }
            o[0] = .object(j); root["printLog"] = .array(o)
        }
        _ = try await Shop.applyCredit(&root, id: "J1", amount: 115, reason: "returned", engine: engine,
                                       now: Date(timeIntervalSince1970: 1_765_000_000), noteId: "CN-a",
                                       nothing: "nothing", gone: "gone")
        let note = try #require(Self.notes(root).first)
        #expect(note["amount"] == .number(115))
    }
}

extension LibraryEditPerfTests {
    @Test("an unstamped 12.345 note on a three-digit job reprints 12.345 on the Mac's paper, not 12.350")
    func unstampedNoteReprintsAtTheJobsDigits() async throws {
        var book = PerfBook.synthesize(models: 1)
        book["settings"] = .object(["currency": .string("BHD"), "bizEn": .string("Al-Athar")])
        book["printLog"] = .array([.object([
            "id": .string("a1b2c3"), "project": .string("Bracket"), "status": .string("completed"),
            "date": .string("2026-12-01"), "price": .number(20), "currency": .string("BHD"),
            "moneyDigits": .number(3), "invoiceNumber": .string("INV-2026-0001"),
            // As an older app wrote it: no `vat`, no snapshot.
            "creditNotes": .array([.object(["id": .string("n0"), "number": .string("CN-2026-0001"),
                                            "reason": .string("x"), "issuedAt": .string("2026-12-02T10:00:00Z"),
                                            "amount": .number(12.345)])]),
        ])])
        try await withPerfBook(book) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            guard case .object(let o) = row, case .array(let notes)? = o["creditNotes"] else {
                Issue.record("no note"); return
            }
            await shop.showCreditNote("a1b2c3", note: notes[0], reprint: true)
            let html = try #require(shop.creditPaper?.document.html)
            #expect(html.contains("12.345"), "printed at the fils")
            #expect(!html.contains("12.350") && !html.contains("12.35<") && !html.contains("12.35 "), "never at two digits")
        }
    }
}

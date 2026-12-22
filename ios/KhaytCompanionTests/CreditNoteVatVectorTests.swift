import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The iPhone issues and prints a credit note by the shared rule
/// (`lib/invoice-reversal.js`, #3119/#3132) and is held to the same
/// `test/fixtures/credit-note-vat-vectors.json` the desktop's generator
/// checks: every story's notes are issued through the phone's engine
/// wrappers (stamped in the invoice's tax, or written as an older app wrote
/// them), and what each note reverses, whether the paper prints a VAT block,
/// and the last note's Phase 1 QR are the vector's to the cent.
final class CreditNoteVatVectorTests: XCTestCase {
    static let seller = "Al-Athar 3D Print Studio"

    private func stories() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/credit-note-vat-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    private func s(_ v: JSONValue?) -> String? { if case .string(let x)? = v { return x }; return nil }
    private func n(_ v: JSONValue?) -> Double? { if case .number(let x)? = v { return x }; return nil }
    private func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }

    /// The settings an invoice issued in this story's tax is drawn with:
    /// the profile as `tax` (what `profileFromSettings` reads first), its VAT
    /// number, its seller, and the story's own switches (ZATCA, currency).
    private func settings(_ c: [String: JSONValue]) -> [String: JSONValue] {
        var out: [String: JSONValue] = ["bizEn": .string(Self.seller)]
        if case .object(let st)? = c["settings"] { out.merge(st) { _, b in b } }
        if case .object(var p)? = c["profile"] {
            if p["name"] == nil { p["name"] = .string("VAT") }
            out["tax"] = .object(p)
        }
        out["vat"] = .string(s(c["vatNumber"]) ?? "")
        return out
    }

    func testEveryStoryIssuesAndPrintsAsTheSharedRuleSays() async throws {
        let rows = try stories()
        XCTAssertEqual(rows.count, 17)
        let engine = try KhaytEngine()
        for c in rows {
            let name = s(c["name"]) ?? "?"
            let S = settings(c)
            let tax: TaxProfile? = c["profile"] == .null || c["profile"] == nil ? nil : try await engine.taxProfile(settings: S)
            var order: [String: JSONValue] = ["id": .string("J1"), "price": c["price"] ?? .null, "currency": c["currency"] ?? .null,
                                              "status": .string("completed"), "date": .string("2026-11-28")]
            if let fx = n(c["fxRate"]) { order["fxRate"] = .number(fx) }
            var job: JSONValue = .object(order)
            let amounts = list(c["amounts"]).compactMap(n)
            let stamped = list(c["stamped"]).map { $0 == .bool(true) }
            for (i, amount) in amounts.enumerated() {
                // The timestamp the vectors' QR states (a note's issuedAt).
                let at = "2026-12-0\(i + 1)T10:00:00Z"
                if !stamped[i] || tax == nil {
                    // As an older app wrote it: straight into the book, no `vat`.
                    guard case .object(var o) = job else { return XCTFail(name) }
                    var notes = list(o["creditNotes"])
                    notes.append(.object(["id": .string("n\(i)"), "reason": .string("x"), "issuedAt": .string(at),
                                          "number": .string("CN-2026-000\(i + 1)"), "amount": .number(amount)]))
                    o["creditNotes"] = .array(notes)
                    job = .object(o)
                    continue
                }
                let out = try await engine.creditNote(job, amount: amount, reason: "x",
                                                      now: ISO8601DateFormatter().date(from: at)!, id: "n\(i)", tax: tax)
                XCTAssertTrue(out.ok, "\(name): note \(i) refused (\(out.error ?? ""))")
                guard case .object(var o) = out.order else { return XCTFail(name) }
                var notes = list(o["creditNotes"])
                if case .object(var last)? = notes.last { last["issuedAt"] = .string(at); notes[notes.count - 1] = .object(last) }
                o["creditNotes"] = .array(notes)
                job = .object(o)
            }
            guard case .object(let o) = job else { return XCTFail(name) }
            let notes = list(o["creditNotes"])
            XCTAssertEqual(notes.map { if case .object(let x) = $0 { return x["vat"] != nil }; return false }, stamped, "\(name): stamped")
            // Each note's paper, through the one call that draws it (`facts`).
            let ask = CreditNoteFactsAsk(sellerName: Self.seller, vatNumber: s(c["vatNumber"]) ?? "", qrSettings: S)
            var docs: [InvoiceDocument] = []
            for note in notes {
                docs.append(try await engine.creditNoteHtml(
                    order: job, note: note, settings: S, language: "en", shopName: Self.seller, currencySymbol: "",
                    invoiceNumber: "INV-1", jobRef: "J1", clientName: "C", clientSub: "", today: "2026-12-07",
                    tax: tax, vatNumber: s(c["vatNumber"]) ?? "", facts: ask))
            }
            let figures = docs.compactMap { $0.creditNote?.figures }
            XCTAssertEqual(figures.count, notes.count, "\(name): facts for every note")
            let want = list(c["notes"]).compactMap { v -> [Double]? in
                guard case .object(let w) = v, let a = n(w["net"]), let b = n(w["vat"]), let t = n(w["total"]) else { return nil }
                return [a, b, t]
            }
            XCTAssertEqual(figures.map { [$0.net, $0.vat, $0.total] }, want, "\(name): what each note reverses")
            guard let doc = docs.last, let facts = doc.creditNote, let fig = figures.last else { return XCTFail(name) }
            XCTAssertEqual(facts.stamped, stamped.last ?? false, "\(name): stamped as lib reads it")

            // The QR for the last note, and its payload, as the vector states it.
            let qr = facts.qr
            switch c["qr"] {
            case .object(let w)? where w["missing"] != nil:
                XCTAssertTrue(qr.show, name); XCTAssertEqual(qr.ok, false, name)
                XCTAssertEqual(qr.missing ?? [], list(w["missing"]).compactMap(s), name)
                XCTAssertFalse(doc.html.contains(CreditNotePrint.qrMarker), name)
            case .object(let w)?:
                guard qr.show, qr.ok == true, let f = qr.fields else { XCTFail("\(name): no QR"); continue }
                XCTAssertEqual(f.total, s(w["total"]), name)
                XCTAssertEqual(f.vatAmount, s(w["vatAmount"]), name)
                let tlv = try await engine.zatcaPayload(sellerName: f.sellerName, vatNumber: f.vatNumber, timestamp: f.timestamp,
                                                        total: f.total, vatAmount: f.vatAmount)
                XCTAssertEqual(tlv, s(w["tlv"]), "\(name): QR payload")
                XCTAssertTrue(doc.html.contains(CreditNotePrint.qrMarker), "\(name): the QR's place")
            default:
                XCTAssertFalse(qr.show, "\(name): a QR where none is due")
            }

            // The paper: Net / VAT / Total when the vector says so, never otherwise.
            let vatBlock = c["vatBlock"] == .bool(true)
            let net = try await engine.translations(language: "en")["cn.net_amount"] ?? "cn.net_amount"
            XCTAssertEqual(doc.html.contains(net), vatBlock, "\(name): VAT block")
            // Paper money is grouped (UI review Dec 13, item A): 1,150.00, as lib/invoice-document.js groupDigits.
            let plain = String(format: "%.2f", vatBlock && fig.mode == "exclusive" ? fig.net : fig.total)
            let shown = plain.replacingOccurrences(of: "(\\d)(?=(\\d{3})+\\.)", with: "$1,", options: .regularExpression)
            XCTAssertTrue(doc.html.contains("−" + shown), "\(name): the line prints \(shown)")
        }
    }
}

import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// A credit note keeps whether it was issued with its ZATCA QR (`issued.zatcaQr`, #3172).
///
/// The shared rule (lib/invoice-reversal.js creditNote) writes the mark when it
/// is handed the shop's settings; the Mac's crossing (`KhaytEngine.creditNote`)
/// now hands them over, and the Mac's own Swift copy of the rule is gone. Every
/// story in test/fixtures/credit-note-zatca-mark-vectors.json replays through
/// the engine, then through the Mac's real issue path (`Shop.applyCredit`).
struct CreditNoteZatcaMarkTests {
    private static func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/credit-note-zatca-mark-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    private static func tax(_ value: JSONValue?) throws -> TaxProfile? {
        guard let value, case .object(var o) = value else { return nil }
        // The vectors give the rule's own shape, which needs no `name`;
        // Swift's TaxProfile does. The name plays no part in the mark.
        if o["name"] == nil { o["name"] = .string("VAT") }
        if o["registration"] == nil { o["registration"] = .string("") }
        return try JSONDecoder().decode(TaxProfile.self, from: JSONEncoder().encode(JSONValue.object(o)))
    }

    @Test("every vector: the engine's credit note carries the mark the shared rule gives")
    func vectorsThroughTheEngine() async throws {
        let rows = try Self.vectors()
        #expect(rows.count >= 7)
        let engine = try KhaytEngine()
        for v in rows {
            let name = JSSemantics.text(v["name"])
            var settings: [String: JSONValue] = [:]
            if case .object(let s)? = v["settings"] { settings = s }
            let order: JSONValue = .object(["id": .string("J"), "price": .number(1150), "status": .string("completed"),
                                            "date": .string("2026-12-01")])
            let out = try await engine.creditNote(order, amount: 115, reason: "x", now: Date(timeIntervalSince1970: 1_796_724_000),
                                                  id: "CN-x", issued: ["clientName": "Walk-in"], settings: settings,
                                                  tax: try Self.tax(v["tax"]))
            guard out.ok, case .object(let note)? = out.note, case .object(let issued)? = note["issued"] else {
                Issue.record(Comment(rawValue: "\(name): no note")); continue
            }
            let want: JSONValue? = v["zatcaQr"] == .null ? nil : v["zatcaQr"]
            #expect(issued["zatcaQr"] == want, Comment(rawValue: "\(name): \(String(describing: issued["zatcaQr"]))"))
        }
    }

    @Test("the Mac's issue path writes the rule's mark into the book, and leaves it unset on lost settings")
    func throughApplyCredit() async throws {
        let engine = try KhaytEngine()
        let job: [String: JSONValue] = ["id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115),
                                        "currency": .string("SAR"), "status": .string("completed"),
                                        "date": .string("2026-11-28")]
        let snapshot = Shop.CreditNoteContext(
            symbol: "", invoiceNumber: "INV-1", jobRef: "a1b2c3", clientName: "Sara", clientSub: "", project: "Bracket",
            shopName: "Athar", vatNumber: "300000000000003", shopAddress: "Riyadh").snapshot(withSeller: true)
        let vat: JSONValue = .object(["name": .string("VAT"), "mode": .string("inclusive"),
                                      "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])])])
        let cases: [(String, [String: JSONValue], JSONValue?)] = [
            ("ZATCA on, taxed", ["bizEn": .string("Athar"), "vat": .string("300000000000003"), "enableZatca": .bool(true), "tax": vat], .string("1")),
            ("ZATCA off, taxed", ["bizEn": .string("Athar"), "vat": .string("300000000000003"), "enableZatca": .bool(false), "tax": vat], .string("0")),
            ("settings lost", ["invNumNext": .number(4), "enableZatca": .bool(true), "settingsLostAt": .string("2026-12-01T09:00:00Z")], nil),
        ]
        for (label, settings, want) in cases {
            var root = PerfBook.synthesize(models: 1)
            root["settings"] = .object(settings)
            root["printLog"] = .array([.object(job)])
            let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 50, reason: "x", engine: engine,
                                                 now: Date(), noteId: "n0", nothing: "none", gone: "gone",
                                                 issued: snapshot, language: "en", year: 2026)
            guard case .object(let note)? = out.note, case .object(let kept)? = note["issued"] else {
                Issue.record(Comment(rawValue: label)); continue
            }
            #expect(kept["zatcaQr"] == want, Comment(rawValue: "\(label): \(String(describing: kept["zatcaQr"]))"))
            // What was written to the book is the same note.
            guard case .array(let log)? = root["printLog"], case .object(let o)? = log.first,
                  case .array(let notes)? = o["creditNotes"], case .object(let written)? = notes.last,
                  case .object(let writtenIssued)? = written["issued"] else { Issue.record(Comment(rawValue: "\(label): book")); continue }
            #expect(writtenIssued["zatcaQr"] == want, Comment(rawValue: "\(label): in the book"))
        }
    }
}

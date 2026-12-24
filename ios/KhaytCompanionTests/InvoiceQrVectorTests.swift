import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The tax QR of an invoice as issued, held to the desktop's
/// `test/fixtures/invoice-qr-vectors.json`: the amounts in riyals or the
/// reason there is none, and what the phone keeps on the job.
final class InvoiceQrVectorTests: XCTestCase {
    private func object(_ v: JSONValue?) -> [String: JSONValue]? { if case .object(let o)? = v { return o }; return nil }
    private func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    private func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    private func number(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return .nan }

    private func tags(_ base64: String) -> [UInt8: String] {
        let bytes = [UInt8](Data(base64Encoded: base64) ?? Data())
        var out: [UInt8: String] = [:], i = 0
        while i + 2 <= bytes.count, i + 2 + Int(bytes[i + 1]) <= bytes.count {
            let end = i + 2 + Int(bytes[i + 1])
            out[bytes[i]] = String(decoding: bytes[(i + 2)..<end], as: UTF8.self)
            i = end
        }
        return out
    }

    func testEveryInvoiceQrIsTheSharedRules() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/invoice-qr-vectors.json")
        let root = try XCTUnwrap(object(JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))))
        let shop = try XCTUnwrap(object(root["settings"]))
        let seller = try XCTUnwrap(text(root["sellerName"])), stamp = try XCTUnwrap(text(root["timestamp"]))
        let cases = list(root["cases"]).compactMap { object($0) }
        XCTAssertGreaterThanOrEqual(cases.count, 19)
        let engine = try KhaytEngine()
        for c in cases {
            let name = text(c["name"]) ?? "?"
            var settings = shop
            if let vat = c["vat"] { settings["vat"] = vat }
            var job = try XCTUnwrap(object(c["job"]), name)
            let want = try XCTUnwrap(object(c["want"]), name)
            func ask(_ sellerName: String) async throws -> KhaytEngine.InvoiceQr {
                try await engine.invoiceQr(order: .object(job), settings: settings, clients: list(root["clients"]),
                                           sellerName: sellerName, timestamp: stamp,
                                           total: number(c["total"]), vatAmount: number(c["vatAmount"]))
            }
            let got = try await ask(seller)
            let refused = list(want["refused"]).compactMap { text($0) }
            XCTAssertEqual(got.missing, refused, name)
            XCTAssertEqual(got.ok, refused.isEmpty, name)
            if let exact = text(want["text"]) {
                XCTAssertEqual(got.text, exact, name)
            } else if refused.isEmpty {
                let read = tags(got.text)
                XCTAssertEqual([read[1], read[2], read[4], read[5]],
                               [seller, text(settings["vat"]), text(want["total"]), text(want["vatAmount"])], name)
            }
            let keep = object(got.keep)
            guard let made = object(want["keep"]) else { XCTAssertNil(keep, name); continue }
            for (key, value) in made { XCTAssertEqual(keep?[key], value, "\(name): \(key)") }
            // Kept on the job, the next paper says the same and keeps nothing more.
            job["invoiceQr"] = got.keep
            let again = try await ask("Another name")
            XCTAssertEqual(again.text, got.text, name)
            XCTAssertEqual(again.missing, got.missing, name)
            XCTAssertNil(object(again.keep), name)
        }
    }

    /// Every reason the rule can give is a sentence in every language, never a key.
    func testEveryReasonHasItsWords() async throws {
        let engine = try KhaytEngine()
        for language in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
            let words = try await engine.translations(language: language)
            for key in ["inv.qr_missing_vat", "inv.qr_missing_seller", "inv.qr_foreign_currency",
                        "inv.qr_currency_unknown", "inv.qr_failed"] {
                XCTAssertFalse((words[key] ?? "").isEmpty, "\(language) \(key)")
            }
        }
    }
}

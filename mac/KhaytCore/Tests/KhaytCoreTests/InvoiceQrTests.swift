import Foundation
import Testing
@testable import KhaytCore

/// test/fixtures/invoice-qr-vectors.json through the one call the Mac and the phone print an invoice's
/// tax QR with, and the native `readiness` against lib/zatca-qr.js.
struct InvoiceQrTests {
    typealias Row = [String: JSONValue]
    static func object(_ v: JSONValue?) -> Row? { if case .object(let o)? = v { return o }; return nil }
    static func rows(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func number(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return 0 }
    static func codes(_ v: JSONValue?) -> [String] { rows(v).map(JSSemantics.text) }

    static func fixture() throws -> Row {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/invoice-qr-vectors.json")
        return try #require(object(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))))
    }

    /// Tags 1 to 5 of a QR's text.
    static func tags(_ text: String) throws -> [Int: String] {
        let bytes = [UInt8](try #require(Data(base64Encoded: text)))
        var out: [Int: String] = [:], i = 0
        while i + 1 < bytes.count {
            let end = i + 2 + Int(bytes[i + 1])
            guard bytes[i + 1] <= 127, end <= bytes.count else { break }
            out[Int(bytes[i])] = String(decoding: bytes[(i + 2)..<end], as: UTF8.self)
            i = end
        }
        return out
    }

    @Test("every invoice of the vectors: its QR or why there is none, what is kept, and the same reprint")
    func cases() async throws {
        let v = try Self.fixture()
        let engine = try KhaytEngine()
        let clients = Self.rows(v["clients"])
        let seller = JSSemantics.text(v["sellerName"]), at = JSSemantics.text(v["timestamp"])
        let all = Self.rows(v["cases"]).compactMap { Self.object($0) }
        #expect(all.count >= 19)
        for c in all {
            let name = JSSemantics.text(c["name"])
            let want = try #require(Self.object(c["want"]))
            var settings = try #require(Self.object(v["settings"]))
            if let vat = c["vat"] { settings["vat"] = vat }
            var job = try #require(Self.object(c["job"]))
            let total = Self.number(c["total"]), vat = Self.number(c["vatAmount"])
            let r = try await engine.invoiceQr(order: .object(job), settings: settings, clients: clients,
                                               sellerName: seller, timestamp: at, total: total, vatAmount: vat)
            if want["refused"] != nil {
                #expect(!r.ok && r.text.isEmpty, Comment(rawValue: name))
                #expect(r.missing == Self.codes(want["refused"]), Comment(rawValue: name))
            } else {
                #expect(r.ok && r.missing.isEmpty, Comment(rawValue: name))
                if case .string(let text)? = want["text"] {
                    #expect(r.text == text, Comment(rawValue: name))
                } else {
                    let tag = try Self.tags(r.text)
                    #expect(tag[1] == seller && tag[2] == JSSemantics.text(settings["vat"]), Comment(rawValue: name))
                    #expect(tag[4] == JSSemantics.text(want["total"]), Comment(rawValue: name))
                    #expect(tag[5] == JSSemantics.text(want["vatAmount"]), Comment(rawValue: name))
                }
            }
            guard let made = Self.object(want["keep"]) else {
                #expect(r.keep == nil, Comment(rawValue: name))
                continue
            }
            var kept = try #require(Self.object(r.keep), Comment(rawValue: name))
            #expect(kept.removeValue(forKey: "text").map(JSSemantics.text) ?? "" == r.text, Comment(rawValue: name))
            #expect(Self.codes(kept.removeValue(forKey: "refused")) == r.missing, Comment(rawValue: name))
            #expect(kept == made, Comment(rawValue: name))

            // Written on the job, a reprint is the same paper, whatever the rate or the name is by then.
            job["invoiceQr"] = r.keep
            if r.ok { job["fxRate"] = .number(99) }
            let again = try await engine.invoiceQr(order: .object(job), settings: settings, clients: clients,
                                                   sellerName: "Another name", timestamp: at, total: total, vatAmount: vat)
            #expect(again == InvoiceQr(ok: r.ok, text: r.text, missing: r.missing, keep: nil), Comment(rawValue: name))
        }
    }

    @Test("an invoice issued now says which currency only its customer names")
    func issuedIn() async throws {
        let v = try Self.fixture()
        let engine = try KhaytEngine()
        let settings = try #require(Self.object(v["settings"]))
        let all = Self.rows(v["issue"]).compactMap { Self.object($0) }
        #expect(all.count >= 4)
        for c in all {
            let name = JSSemantics.text(c["name"])
            var job = try #require(Self.object(c["job"]))
            // An accepted quote: numbered, and so issued, now.
            job["id"] = .string("QUO-1"); job["status"] = .string("completed"); job["quoteAcceptedAt"] = .string("2026-12-20")
            let out = try await engine.ensureInvoiceNumber(order: .object(job), settings: settings, year: 2026,
                                                           clients: Self.rows(v["clients"]))
            let order = try #require(Self.object(out.order))
            let stamp = Self.object(order["invoiceTax"])
            #expect(JSSemantics.text(stamp?["currency"]) == JSSemantics.text(c["currency"]), Comment(rawValue: name))
            #expect(order["currency"] == job["currency"], Comment(rawValue: name))
        }
    }

    @Test("a figure of 1,000 or more is a plain number in the QR, with no comma")
    func plainFigures() async throws {
        let engine = try KhaytEngine()
        let r = try await engine.invoiceQr(
            order: .object(["id": .string("J"), "invoiceNumber": .string("I1")]),
            settings: ["currency": .string("SAR"), "vat": .string("310122393500003")], clients: [],
            sellerName: "Bobs Records", timestamp: "2022-04-25T15:30:00Z", total: 1_234_567.5, vatAmount: 1150)
        let tag = try Self.tags(r.text)
        #expect(tag[4] == "1234567.50")
        #expect(tag[5] == "1150.00")
    }

    @Test("the native readiness says what lib/zatca-qr.js says")
    func readiness() async throws {
        let engine = try KhaytEngine()
        let texts: [JSONValue?] = [nil, .null, .string(""), .string("  \n"), .string("\u{FEFF}"), .string("Shop"),
                                   .number(0), .number(300), .bool(false)]
        for name in texts {
            for vat in texts {
                for seller in ["", " ", "متجر"] {
                    var settings: [String: JSONValue] = [:]
                    settings["bizName"] = name
                    settings["vat"] = vat
                    let mine = ZatcaReadiness.missing(settings: settings, sellerName: seller)
                    let theirs = try await engine.readinessForTests(settings, seller)
                    #expect(mine == theirs,
                            "\(String(describing: name)) / \(String(describing: vat)) / \(seller)")
                }
            }
        }
        #expect(ZatcaReadiness.missing(settings: ["shopName": .string("Shop"), "vat": .string("3")], sellerName: "").isEmpty)
    }
}

extension KhaytEngine {
    /// Test-only: the rule itself.
    func readinessForTests(_ settings: [String: JSONValue], _ sellerName: String) throws -> [String] {
        try runtime.call2("KhaytZatcaQr.readiness(ARG0, ARG1).missing", [.object(settings), .string(sellerName)], as: [String].self)
    }
}

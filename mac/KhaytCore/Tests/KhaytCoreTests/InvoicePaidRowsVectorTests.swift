import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/invoice-paid-rows-vectors.json` (#3301, lib/invoice-document.js invoicePaidRows) through
/// the MAC'S invoice crossing (`KhaytEngine.invoiceHtml`), with the book passed as the app passes it: the
/// printed invoice ends Total, Credit notes, Paid, Balance due, and money carried in from a voided invoice
/// counts as paid (the crossing used to leave `orders` off the document's context).
struct InvoicePaidRowsVectorTests {

    static func file() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/invoice-paid-rows-vectors.json")
        guard case .object(let o) = try JSONValue.decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    /// 1,150.00: grouped, two places, as the paper prints it.
    static func grouped(_ n: Double) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.numberStyle = .decimal
        f.usesGroupingSeparator = true
        f.groupingSeparator = ","
        f.minimumFractionDigits = 2
        f.maximumFractionDigits = 2
        return f.string(from: NSNumber(value: n)) ?? String(n)
    }

    /// The figure printed in the row after `label`: the first money in the next few hundred characters.
    static func figure(after label: String, in html: String) -> String? {
        guard let at = html.range(of: label) else { return nil }
        let rest = html[at.upperBound...].prefix(600)
        guard let m = rest.range(of: #"[0-9][0-9,]*\.[0-9]{2}"#, options: .regularExpression) else { return nil }
        return String(rest[m])
    }

    @Test("every paid-rows vector: Paid and Balance due as lib works them, with the book")
    func vectors() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["vectors"] else { Issue.record("no vectors"); return }
        #expect(vectors.count >= 10)
        var checked = 0
        for case .object(let v) in vectors {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard case .object(let want)? = v["expect"], let order = v["order"],
                  case .number(let paid)? = want["paid"], case .number(let due)? = want["due"] else { continue }
            guard case .object(let settings)? = v["settings"] else { continue }
            var book: [JSONValue] = [order]
            if case .array(let more)? = v["book"] { book += more }
            let doc = try await engine.invoiceHtml(
                order: order, settings: settings, clients: [],
                currencies: ["SAR": .object(["code": .string("SAR"), "symbol": .string("SAR"), "decimals": .number(2)])],
                language: "en",
                money: ["total": .string("0"), "subtotal": .string("0"), "subtotalShown": .string("0"),
                        "vatAmount": .string("0"), "vatRate": .number(15), "shipping": .number(0)],
                sellerFields: [:], orders: book)
            #expect(Self.figure(after: ">Paid<", in: doc.html) == Self.grouped(paid), "\(name): Paid")
            #expect(Self.figure(after: ">Balance due<", in: doc.html) == Self.grouped(due), "\(name): Balance due")
            checked += 1
        }
        #expect(checked >= 5, "the vectors with rows were read: \(checked)")
    }

    /// Every vector whose answer is null (a quote, cancelled, voided, credited in full, a non-business job,
    /// a split parent, Paid above what was received) prints NO rows through the Mac's crossing: it keeps
    /// "Total due", with no Paid and no Balance due. The non-business and split-parent guards are reached in
    /// lib only through `KhaytOrderMoney.owesAtAll`, so this is what proves the engine's script sees it
    /// (Dev Hub, #3301): were it missing, those jobs would print Paid / Balance due rows on the Mac alone.
    @Test("every null paid-rows vector: Total due, and no Paid or Balance due row, through the Mac's crossing")
    func nullVectorsPrintNoRows() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["vectors"] else { Issue.record("no vectors"); return }
        var checked = 0
        var names: [String] = []
        for case .object(let v) in vectors {
            guard case .null? = v["expect"] else { continue }
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard let order = v["order"], case .object(let settings)? = v["settings"] else { continue }
            var book: [JSONValue] = [order]
            if case .array(let more)? = v["book"] { book += more }
            let html = try await engine.invoiceHtml(
                order: order, settings: settings, clients: [],
                currencies: ["SAR": .object(["code": .string("SAR"), "symbol": .string("SAR"), "decimals": .number(2)])],
                language: "en",
                money: ["total": .string("0"), "subtotal": .string("0"), "subtotalShown": .string("0"),
                        "vatAmount": .string("0"), "vatRate": .number(15), "shipping": .number(0)],
                sellerFields: [:], orders: book).html
            #expect(!html.contains(">Paid<"), "\(name): no Paid row")
            #expect(!html.contains(">Balance due<"), "\(name): no Balance due row")
            // A voided or fully credited invoice is stamped and may say no total at all; every other null
            // case still ends on Total due.
            if !name.hasPrefix("voided") && !name.hasPrefix("credited in full") {
                #expect(html.contains(">Total due<"), "\(name): keeps Total due")
            }
            names.append(name)
            checked += 1
        }
        #expect(checked >= 8, "the null vectors were read: \(checked)")
        #expect(names.contains { $0.hasPrefix("a non-business job, paid in full") }, "the owesAtAll case is among them")
        #expect(names.contains { $0.hasPrefix("a split parent") }, "the split-parent case is among them")
    }

    /// The carry vector twice: with the book the 300 carried in from the voided invoice is Paid; with no
    /// book it cannot be seen, so all 1,150 is due. Kills "the crossing drops `orders`" (Electron lane).
    @Test("money carried in from a voided invoice is Paid only when the crossing hands the document the book")
    func carryNeedsTheBook() async throws {
        let engine = try KhaytEngine()
        guard case .array(let vectors)? = try Self.file()["vectors"] else { Issue.record("no vectors"); return }
        let carry = vectors.first { v in
            if case .object(let o) = v, case .string(let n)? = o["name"] { return n.contains("carried in from a voided invoice") }
            return false
        }
        guard case .object(let v)? = carry, let order = v["order"], case .object(let settings)? = v["settings"],
              case .array(let more)? = v["book"] else { Issue.record("no carry vector"); return }
        func render(_ orders: [JSONValue]) async throws -> String {
            try await engine.invoiceHtml(
                order: order, settings: settings, clients: [],
                currencies: ["SAR": .object(["code": .string("SAR"), "symbol": .string("SAR"), "decimals": .number(2)])],
                language: "en",
                money: ["total": .string("0"), "subtotal": .string("0"), "subtotalShown": .string("0"),
                        "vatAmount": .string("0"), "vatRate": .number(15), "shipping": .number(0)],
                sellerFields: [:], orders: orders).html
        }
        let withBook = try await render([order] + more)
        #expect(Self.figure(after: ">Paid<", in: withBook) == "300.00")
        #expect(Self.figure(after: ">Balance due<", in: withBook) == "850.00")
        let without = try await render([])
        #expect(Self.figure(after: ">Balance due<", in: without) == "1,150.00", "no book, no carry")
    }
}

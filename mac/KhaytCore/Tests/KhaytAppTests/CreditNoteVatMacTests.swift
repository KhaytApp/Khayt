import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac issues and prints a credit note by the shared rule
/// (`lib/invoice-reversal.js`, #3119/#3132), held to the same
/// `test/fixtures/credit-note-vat-vectors.json` the desktop's generator and the
/// phone check: every story's notes are issued through the Mac's own write
/// (`Shop.applyCredit`, in the invoice's tax, stamping an invoice issued
/// before stamps) or written as an older app wrote them, then printed through
/// the Mac's own paper (`Shop.creditNoteDocument`). What each note reverses,
/// whether the paper prints a VAT block, and the last note's Phase 1 QR (drawn
/// as an image, or refused with what is missing) are the vector's to the cent.
extension LibraryEditPerfTests {
    static let cnSeller = "Al-Athar 3D Print Studio"

    static func cnStories() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/credit-note-vat-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    /// The settings an invoice issued in this story's tax is drawn with: the
    /// profile as `tax`, its VAT number, its seller, and the story's switches.
    static func cnSettings(_ c: [String: JSONValue]) -> [String: JSONValue] {
        var out: [String: JSONValue] = ["bizEn": .string(cnSeller), "addrEn": .string("King Fahd Rd, Riyadh")]
        if case .object(let st)? = c["settings"] { out.merge(st) { _, b in b } }
        if case .object(var p)? = c["profile"] {
            if p["name"] == nil { p["name"] = .string("VAT") }
            out["tax"] = .object(p)
        }
        out["vat"] = c["vatNumber"] ?? .string("")
        return out
    }

    private static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    private static func num(_ v: JSONValue?) -> Double? { if case .number(let x)? = v { return x }; return nil }
    private static func str(_ v: JSONValue?) -> String? { if case .string(let x)? = v { return x }; return nil }

    @Test("every credit-note VAT story issues through the Mac's write and prints on the Mac's paper as the vectors say")
    func creditNoteVatVectorsOnTheMac() async throws {
        let rows = try Self.cnStories()
        #expect(rows.count == 17)
        let engine = try KhaytEngine()
        for c in rows {
            let name = Self.str(c["name"]) ?? "?"
            let S = Self.cnSettings(c)
            let hasProfile = c["profile"] != nil && c["profile"] != .null
            var job: [String: JSONValue] = ["id": .string("a1b2c3"), "project": .string("Bracket"),
                                            "price": c["price"] ?? .null, "currency": c["currency"] ?? .null,
                                            "status": .string("completed"), "date": .string("2026-11-28"),
                                            // The invoice the notes name: without tax, only one already given out has the code.
                                            "invoiceNumber": .string("INV-2026-0001")]
            if let fx = Self.num(c["fxRate"]) { job["fxRate"] = .number(fx) }
            var root = PerfBook.synthesize(models: 1)
            root["settings"] = .object(S)
            root["printLog"] = .array([.object(job)])
            let amounts = Self.list(c["amounts"]).compactMap(Self.num)
            let stamped = Self.list(c["stamped"]).map { $0 == .bool(true) }
            // What the Mac freezes on the note as it issues it.
            let snapshot = Shop.CreditNoteContext(
                symbol: "", invoiceNumber: "INV-2026-0001", jobRef: "a1b2c3", clientName: "Sara", clientSub: "",
                project: "Bracket", shopName: Self.cnSeller,
                vatNumber: Self.str(c["vatNumber"]) ?? "", shopAddress: "King Fahd Rd, Riyadh",
                // As the Mac keeps it: the currency the note is issued in, never blank.
                code: Self.str(c["currency"]) ?? "SAR"
            ).snapshot(withSeller: true)
            for (i, amount) in amounts.enumerated() {
                // The timestamp the vectors' QR states (a note's issuedAt).
                let at = "2026-12-0\(i + 1)T10:00:00Z"
                if !stamped[i] || !hasProfile {
                    // As an older app wrote it: straight into the book, no `vat`.
                    guard case .object(var o)? = Self.list(root["printLog"]).first else { Issue.record("\(name)"); return }
                    var notes = Self.list(o["creditNotes"])
                    notes.append(.object(["id": .string("n\(i)"), "reason": .string("x"), "issuedAt": .string(at),
                                          "number": .string("CN-2026-000\(i + 1)"), "amount": .number(amount)]))
                    o["creditNotes"] = .array(notes)
                    root["printLog"] = .array([.object(o)])
                    continue
                }
                let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: amount, reason: "x", engine: engine,
                                                     now: try Date(at, strategy: .iso8601), noteId: "n\(i)",
                                                     nothing: "none", gone: "gone", issued: snapshot,
                                                     language: "en", year: 2026)
                #expect(out.note != nil, Comment(rawValue: "\(name): note \(i) issued"))
                // The issuedAt the vectors' QR states, to the second.
                guard case .object(var o)? = Self.list(root["printLog"]).first else { Issue.record("\(name)"); return }
                var notes = Self.list(o["creditNotes"])
                if case .object(var last)? = notes.last { last["issuedAt"] = .string(at); notes[notes.count - 1] = .object(last) }
                o["creditNotes"] = .array(notes)
                root["printLog"] = .array([.object(o)])
                // An invoice issued before stamps is stamped by its first note, in its tax.
                #expect(o["invoiceTax"] != nil, Comment(rawValue: "\(name): the invoice stamped by its first Mac note"))
            }
            guard case .object(let o)? = Self.list(root["printLog"]).first else { Issue.record(Comment(rawValue: name)); return }
            let notes = Self.list(o["creditNotes"])
            #expect(notes.map { if case .object(let x) = $0 { return x["vat"] != nil }; return false } == stamped,
                    Comment(rawValue: "\(name): stamped"))

            try await withPerfBook(root) { shop, _ in
                let row = try #require(shop.orderRow("a1b2c3"), Comment(rawValue: name))
                let context = try #require(await shop.creditNoteContext("a1b2c3"), Comment(rawValue: name))
                let eng = try #require(shop.engine)
                var docs: [InvoiceDocument] = []
                for note in notes {
                    let doc = try #require(await shop.creditNoteDocument(row: row, note: note, context: context,
                                                                         engine: eng, reprint: false),
                                           Comment(rawValue: "\(name): a paper"))
                    docs.append(doc)
                }
                let figures = docs.compactMap { $0.creditNote?.figures }
                #expect(figures.count == notes.count, Comment(rawValue: "\(name): facts for every note"))
                let want = Self.list(c["notes"]).compactMap { v -> [Double]? in
                    guard case .object(let w) = v, let a = Self.num(w["net"]), let b = Self.num(w["vat"]),
                          let t = Self.num(w["total"]) else { return nil }
                    return [a, b, t]
                }
                #expect(figures.map { [$0.net, $0.vat, $0.total] } == want, Comment(rawValue: "\(name): what each note reverses"))
                guard let doc = docs.last, let facts = doc.creditNote, let fig = figures.last else {
                    Issue.record(Comment(rawValue: name)); return
                }
                #expect(facts.stamped == (stamped.last ?? false), Comment(rawValue: "\(name): stamped as lib reads it"))
                // The marker never reaches the paper: drawn, or said why not.
                #expect(!doc.html.contains(CreditNotePrint.qrMarker), Comment(rawValue: "\(name): marker left"))

                let qr = facts.qr
                switch c["qr"] {
                case .object(let w)? where w["missing"] != nil:
                    #expect(qr.show && qr.ok == false, Comment(rawValue: name))
                    #expect((qr.missing ?? []) == Self.list(w["missing"]).compactMap(Self.str), Comment(rawValue: name))
                    #expect(!doc.html.contains("alt=\"ZATCA\""), Comment(rawValue: "\(name): no QR drawn"))
                case .object(let w)?:
                    let f = try #require(qr.fields, Comment(rawValue: "\(name): no QR"))
                    #expect(f.total == Self.str(w["total"]) && f.vatAmount == Self.str(w["vatAmount"]), Comment(rawValue: name))
                    let tlv = try await engine.zatcaPayload(sellerName: f.sellerName, vatNumber: f.vatNumber,
                                                            timestamp: f.timestamp, total: f.total, vatAmount: f.vatAmount)
                    #expect(tlv == Self.str(w["tlv"]), Comment(rawValue: "\(name): QR payload"))
                    #expect(doc.html.contains("data:image/png;base64,") && doc.html.contains("alt=\"ZATCA\""),
                            Comment(rawValue: "\(name): the QR drawn on the paper"))
                default:
                    #expect(!qr.show, Comment(rawValue: "\(name): a QR where none is due"))
                }

                // Net / VAT / Total when the vector says so, never otherwise; and
                // the seller's VAT number with it.
                let vatBlock = c["vatBlock"] == .bool(true)
                let net = shop.words.callIt("cn.net_amount")
                #expect(doc.html.contains(net) == vatBlock, Comment(rawValue: "\(name): VAT block"))
                // Paper money is grouped (UI review Dec 13, item A): 1,150.00, as lib/invoice-document.js groupDigits.
                let plain = String(format: "%.2f", vatBlock && fig.mode == "exclusive" ? fig.net : fig.total)
                let shown = plain.replacingOccurrences(of: "(\\d)(?=(\\d{3})+\\.)", with: "$1,", options: .regularExpression)
                #expect(doc.html.contains("−" + shown), Comment(rawValue: "\(name): the line prints \(shown)"))
                if let vat = Self.str(c["vatNumber"]), !vat.isEmpty, facts.stamped {
                    #expect(doc.html.contains(vat), Comment(rawValue: "\(name): the seller's VAT number"))
                }
            }
        }
    }

    @Test("settings seen lost, or holding only the counters, issue a note unstamped and never stamp the invoice at 0%")
    func creditNoteOnSettingsThatAreNotTheShops() async throws {
        let engine = try KhaytEngine()
        let job: [String: JSONValue] = ["id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115),
                                        "currency": .string("SAR"), "status": .string("completed"),
                                        "date": .string("2026-11-28")]
        let snapshot = Shop.CreditNoteContext(
            symbol: "", invoiceNumber: "INV-1", jobRef: "a1b2c3", clientName: "Sara", clientSub: "", project: "Bracket",
            shopName: Self.cnSeller, vatNumber: "300000000000003", shopAddress: "Riyadh").snapshot(withSeller: true)
        let lost: [String: JSONValue] = ["invNumNext": .number(4), "settingsLostAt": .string("2026-12-01T09:00:00Z")]
        for (label, settings) in [("lost", lost), ("counters only", ["invNumNext": .number(4), "cnNumNext": .number(2)])] {
            var root = PerfBook.synthesize(models: 1)
            root["settings"] = .object(settings)
            root["printLog"] = .array([.object(job)])
            let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 50, reason: "x", engine: engine,
                                                 now: Date(), noteId: "n0", nothing: "none", gone: "gone",
                                                 issued: snapshot, language: "en", year: 2026)
            guard case .object(let note)? = out.note, case .object(let kept)? = note["issued"],
                  case .object(let o)? = Self.list(root["printLog"]).first else { Issue.record("\(label)"); continue }
            #expect(note["vat"] == nil, "\(label): the note is not worked out in a 0% tax")
            #expect(o["invoiceTax"] == nil, "\(label): the invoice is never stamped from these settings")
            #expect(kept["vatNumber"] == nil && kept["shopAddress"] == nil, "\(label): no seller VAT kept on an untaxed note")
            // Not the shop's settings: whether its switch was on is not known,
            // so the shared rule leaves the mark unset (#3172, as the desktop
            // and the phone do). The Mac's own copy used to write "0" here.
            #expect(kept["zatcaQr"] == nil, "\(label): no mark when the settings are not the shop's")
            if label == "lost" { #expect(o["invoiceTaxHeld"] == .bool(true), "lost: the invoice is held") }
        }
    }

    @Test("no VAT and the ZATCA switch on: a plain invoice stays plain after its first credit note", arguments: ["en", "ar"])
    func plainInvoiceStaysPlainAfterACreditNote(language: String) async throws {
        let engine = try KhaytEngine()
        let shop: [String: JSONValue] = ["currency": .string("SAR"), "enableZatca": .bool(true), "enableVat": .bool(false),
                                         "bizEn": .string("Athar"), "vat": .string("300000000000003")]
        let job: [String: JSONValue] = ["id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115),
                                        "currency": .string("SAR"), "status": .string("completed"), "date": .string("2026-11-28")]
        func credited(_ settings: [String: JSONValue], _ job: [String: JSONValue]) async throws -> JSONValue {
            var root = PerfBook.synthesize(models: 1)
            root["settings"] = .object(settings)
            root["printLog"] = .array([.object(job)])
            _ = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 20, reason: "x", engine: engine,
                                           now: Date(), noteId: "n0", nothing: "none", gone: "gone",
                                           issued: ["shopName": "Athar"], language: language, year: 2026)
            return try #require(Self.list(root["printLog"]).first)
        }
        #expect(!ZatcaPaper.prints(order: .object(job), settings: shop))
        let after = try await credited(shop, job)
        guard case .object(let o) = after, case .object(let stamp)? = o["invoiceTax"] else { Issue.record("not stamped"); return }
        #expect(stamp["untaxed"] == .bool(true))
        #expect(!ZatcaPaper.prints(order: after, settings: shop), "the first credit note put the code on it")
        // An invoice given out with the code before VAT went off keeps it.
        let numbered = try await credited(shop, job.merging(["invoiceNumber": .string("INV-1"), "invoiceType": .string("simplified")]) { $1 })
        #expect(ZatcaPaper.prints(order: numbered, settings: shop))
    }

    @Test("a stamped invoice's note is worked out in its stamp's tax, not today's")
    func creditNoteInTheStampsTax() async throws {
        let engine = try KhaytEngine()
        // Issued at 15% inclusive; the shop is at 5% today.
        let today: [String: JSONValue] = ["bizEn": .string("Athar"), "vat": .string("300000000000003"),
                                          "tax": .object(["name": .string("VAT"), "mode": .string("inclusive"),
                                                          "rates": .array([.object(["id": .string("vat"), "percent": .number(5)])])])]
        let stamp: JSONValue = .object(["name": .string("VAT"), "mode": .string("inclusive"), "registration": .string(""),
                                        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])]),
                                        "vatNumber": .string("300000000000003"), "seller": .object(["bizEn": .string("Athar")])])
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(today)
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115),
                                            "currency": .string("SAR"), "status": .string("completed"),
                                            "date": .string("2026-11-28"), "invoiceTax": stamp])])
        let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 115, reason: "x", engine: engine,
                                             now: Date(), noteId: "n0", nothing: "none", gone: "gone",
                                             issued: ["shopName": "Athar"], language: "en", year: 2026)
        guard case .object(let note)? = out.note else { Issue.record("no note"); return }
        #expect(note["vat"] != nil, "the note is stamped")
        guard case .object(let o)? = Self.list(root["printLog"]).first else { return }
        #expect(o["invoiceTax"] == stamp, "the invoice's stamp is left as it is")
        try await withPerfBook(root) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            let c = try #require(await shop.creditNoteContext("a1b2c3"))
            let eng = try #require(shop.engine)
            let doc = try #require(await shop.creditNoteDocument(row: row, note: .object(note), context: c,
                                                                 engine: eng, reprint: false))
            let f = try #require(doc.creditNote?.figures)
            #expect(f.percent == 15 && f.vat == 15 && f.net == 100, "15% of 115 inclusive, not today's 5%")
        }
    }

    @Test("counters plus a logo are counters alone: the note is issued unstamped, never at 0%")
    func creditNoteOnCountersAndALogo() async throws {
        let engine = try KhaytEngine()
        #expect(!InvoiceTaxStamp.settingsAreTheShops(["invNumNext": .number(4), "bizLogo": .string("data:image/png;base64,AA==")]))
        #expect(InvoiceTaxStamp.settingsAreTheShops(["invNumNext": .number(4), "bizEn": .string("Athar")]))
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["invNumNext": .number(4), "cnNumNext": .number(2),
                                    "bizLogo": .string("data:image/png;base64,AA==")])
        root["printLog"] = .array([.object(["id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115),
                                            "currency": .string("SAR"), "status": .string("completed"),
                                            "date": .string("2026-11-28")])])
        let out = try await Shop.applyCredit(&root, id: "a1b2c3", amount: 50, reason: "x", engine: engine,
                                             now: Date(), noteId: "n0", nothing: "none", gone: "gone",
                                             issued: ["shopName": "Athar"], language: "en", year: 2026)
        guard case .object(let note)? = out.note, case .object(let o)? = Self.list(root["printLog"]).first else {
            Issue.record("no note"); return
        }
        #expect(note["vat"] == nil, "not stamped at 0%")
        #expect(o["invoiceTax"] == nil, "and the invoice not stamped from a logo")
    }

    @Test("a note with no snapshot on a stamped invoice reprints the shop's name of today, as the Mac printed it")
    func legacyNoteReprintsTodaysName() async throws {
        let stamp: JSONValue = .object(["name": .string("VAT"), "mode": .string("inclusive"), "registration": .string(""),
                                        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])]),
                                        "vatNumber": .string("300000000000003"),
                                        "seller": .object(["bizEn": .string("Old Athar Name")])])
        var root = PerfBook.synthesize(models: 1)
        root["settings"] = .object(["currency": .string("SAR"), "bizEn": .string("New Athar Name")])
        root["printLog"] = .array([.object([
            "id": .string("a1b2c3"), "project": .string("Bracket"), "price": .number(115), "currency": .string("SAR"),
            "status": .string("completed"), "date": .string("2026-11-28"), "invoiceTax": stamp,
            "creditNotes": .array([.object(["id": .string("n0"), "number": .string("CN-2026-0001"), "reason": .string("x"),
                                            "issuedAt": .string("2026-12-01T10:00:00Z"), "amount": .number(50)])]),
        ])])
        try await withPerfBook(root) { shop, _ in
            let row = try #require(shop.orderRow("a1b2c3"))
            guard case .object(let o) = row, case .array(let notes)? = o["creditNotes"] else { Issue.record("no note"); return }
            let c = try #require(await shop.creditNoteContext("a1b2c3"))
            let eng = try #require(shop.engine)
            let doc = try #require(await shop.creditNoteDocument(row: row, note: notes[0], context: c,
                                                                 engine: eng, reprint: true))
            #expect(doc.html.contains("New Athar Name"), "today's name, as the Mac printed it")
            #expect(!doc.html.contains("Old Athar Name"), "never the stamped name on a note that kept none")
        }
    }
}


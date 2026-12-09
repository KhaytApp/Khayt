import Foundation
import Testing
@testable import KhaytCore

/// `InvoiceTaxStamp` (the native `issuedProfile` and `issuedSettings`, #3120)
/// against the bundled JavaScript it ports (`KhaytTax.issuedProfile`,
/// `KhaytInvoiceDocument.issuedSettings`): on every case of
/// `test/fixtures/invoice-tax-stamp-vectors.json`, and on hostile stamps.
@MainActor
struct InvoiceTaxStampNativeTests {

    /// Native and JS must agree on both: the profile, and the settings drawn
    /// (the JS hands back the very settings when there is no usable stamp,
    /// where the native says nil — the caller then draws those settings).
    static func agree(_ order: [String: JSONValue], settings: [String: JSONValue],
                      engine: KhaytEngine, _ what: String) async throws {
        let comment = Comment(rawValue: what)
        let jsProfile = try await engine.issuedProfileForTests(order["invoiceTax"] ?? .null)
        let native = InvoiceTaxStamp.issuedProfile(order["invoiceTax"])
        #expect((native ?? .null) == jsProfile, Comment(rawValue: "\(what): profile native \(String(describing: native)) js \(jsProfile)"))

        let jsSettings = try await engine.issuedSettingsForTests(order: .object(order), settings: settings)
        let drawn = InvoiceTaxStamp.issuedSettings(order: .object(order), settings: settings)
        #expect(.object(drawn ?? settings) == jsSettings, Comment(rawValue: "\(what): settings"))
        #expect((drawn == nil) == (native == nil), comment)
    }

    @Test("every fixture case: the native stamp reading is the bundled JS's")
    func vectors() async throws {
        let engine = try KhaytEngine()
        let all = try InvoiceTaxStampVectorTests.vectors()
        #expect(all.count >= 23, "the fixture lost cases")
        var stamped = 0
        for v in all {
            let order = try await InvoiceTaxStampVectorTests.job(v, engine: engine)
            if InvoiceTaxStamp.issuedProfile(order["invoiceTax"]) != nil { stamped += 1 }
            try await Self.agree(order, settings: v.later, engine: engine, v.name)
        }
        #expect(stamped > 10, "most cases carry a usable stamp; \(stamped) did")
    }

    static let live: [String: JSONValue] = [
        "enableVat": .bool(true), "vatRate": .number(20), "vat": .string("399999999999993"),
        "bizEn": .string("New Name Ltd"), "bizAr": .string("اسم جديد"), "biz_tr": .string("Yeni"),
        "addrEn": .string("Jeddah"), "addr_pt-BR": .string("Jidá"), "bizness": .string("not a seller key"),
        "logo": .string("data:image/png;base64,AAAA"), "currency": .string("SAR"),
    ]

    static let good: [String: JSONValue] = [
        "name": .string("VAT"), "mode": .string("inclusive"), "registration": .string("VAT No."),
        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                  "percent": .number(15), "compound": .bool(false)])]),
        "vatNumber": .string(" 300000000000003 "),
        "seller": .object(["bizEn": .string("Al-Athar"), "bizAr": .string("الأثر"), "addrEn": .string("Riyadh")]),
    ]

    static func rate(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }

    static func hostile() -> [(String, JSONValue)] {
        var cases: [(String, JSONValue)] = [("a good stamp", .object(good))]
        func with(_ name: String, _ change: (inout [String: JSONValue]) -> Void) {
            var s = good
            change(&s)
            cases.append((name, .object(s)))
        }
        with("bad mode") { $0["mode"] = .string("Inclusive") }
        with("11 rates") { $0["rates"] = .array((0..<11).map { _ in rate(["percent": .number(1)]) }) }
        with("10 rates") { $0["rates"] = .array((0..<10).map { _ in rate(["percent": .number(1)]) }) }
        with("a rate of 101") { $0["rates"] = .array([rate(["percent": .number(101)])]) }
        with("rates summing to 101") {
            $0["rates"] = .array([rate(["percent": .number(60)]), rate(["percent": .number(41)])])
        }
        with("a string percent") { $0["rates"] = .array([rate(["percent": .string("15")])]) }
        with("a negative percent") { $0["rates"] = .array([rate(["percent": .number(-1)])]) }
        with("a zero rate, dropped by normalize, ids by position") {
            $0["rates"] = .array([rate(["percent": .number(0), "id": .string("z")]),
                                  rate(["percent": .number(5)]),
                                  rate(["percent": .number(9.975), "compound": .bool(true)])])
        }
        with("a numeric id") { $0["rates"] = .array([rate(["percent": .number(15), "id": .number(7)])]) }
        with("an object id, an array label, a truthy non-true compound") {
            $0["rates"] = .array([rate(["percent": .number(15), "id": .object([:]),
                                        "label": .array([.string("a"), .null, .number(2)]),
                                        "compound": .number(1)])])
        }
        with("a missing label") { $0["rates"] = .array([rate(["percent": .number(15), "id": .string("x")])]) }
        with("a blank label and a null id") {
            $0["rates"] = .array([rate(["percent": .number(15), "id": .null, "label": .string("  \u{FEFF}\t")])])
        }
        with("a label of U+0085 only (JS trim keeps it)") {
            $0["rates"] = .array([rate(["percent": .number(15), "label": .string("\u{0085}")])])
        }
        with("a rate that is an array") { $0["rates"] = .array([.array([.number(15)])]) }
        with("a null rate") { $0["rates"] = .array([.null]) }
        with("a 70-char name") { $0["name"] = .string(String(repeating: "N", count: 70)) }
        with("an empty name") { $0["name"] = .string("") }
        with("a null name and registration") { $0["name"] = .null; $0["registration"] = .null }
        with("a numeric name") { $0["name"] = .number(12.5) }
        with("a 41-char vatNumber") { $0["vatNumber"] = .string(String(repeating: "3", count: 41)) }
        with("a 40-char vatNumber") { $0["vatNumber"] = .string(String(repeating: "3", count: 40)) }
        with("a numeric vatNumber") { $0["vatNumber"] = .number(3) }
        with("a non-string seller bizEn") { $0["seller"] = .object(["bizEn": .number(1)]) }
        with("a non-string seller biz_fr-CA") { $0["seller"] = .object(["biz_fr-CA": .bool(true)]) }
        with("an extra non-seller key in seller") {
            $0["seller"] = .object(["bizEn": .string("A"), "phone": .number(5), "bizEnX": .object([:]),
                                    "biz_abcd": .number(1), "addr_ab-CDEFG": .null, "addr_ab-Cd": .string("ok")])
        }
        with("a 600-char seller name") { $0["seller"] = .object(["bizEn": .string(String(repeating: "س", count: 600))]) }
        with("a seller that is an array") { $0["seller"] = .array([]) }
        with("no seller") { $0["seller"] = nil }
        with("a long Arabic label > 60 UTF-16 units") {
            $0["rates"] = .array([rate(["percent": .number(15),
                                        "label": .string(String(repeating: "ضريبة ", count: 15))])])
        }
        with("a label of emoji cut on a pair boundary") {
            $0["rates"] = .array([rate(["percent": .number(15),
                                        "label": .string(String(repeating: "😀", count: 40))])])
        }
        cases.append(("an array stamp", .array([.object(good)])))
        cases.append(("null", .null))
        cases.append(("a string stamp", .string("VAT")))
        return cases
    }

    @Test("hostile stamps: the native reading takes or refuses exactly what the JS does, and draws the same")
    func hostileStamps() async throws {
        let engine = try KhaytEngine()
        for (name, stamp) in Self.hostile() {
            let order: [String: JSONValue] = ["id": .string("A"), "price": .number(100), "invoiceTax": stamp]
            try await Self.agree(order, settings: Self.live, engine: engine, name)
        }
        // And no stamp at all.
        try await Self.agree(["id": .string("A")], settings: Self.live, engine: engine, "no invoiceTax")
    }

    /// A cut THROUGH a surrogate pair: JS keeps a lone surrogate, which its
    /// own answer cannot even bring across the bridge (the JSON decode
    /// refuses it), so there is nothing to compare. Natively it is U+FFFD,
    /// still 60 UTF-16 units, and the stamp stays usable.
    @Test("a label cut through a surrogate pair: one replacement character, no crash")
    func cutThroughAPair() throws {
        var s = Self.good
        s["rates"] = .array([.object(["percent": .number(15),
                                      "label": .string("a" + String(repeating: "😀", count: 40))])])
        let profile = try #require(InvoiceTaxStamp.issuedProfile(.object(s)))
        guard case .object(let p) = profile, case .array(let rates)? = p["rates"],
              case .object(let r)? = rates.first, case .string(let label)? = r["label"] else {
            Issue.record("shape"); return
        }
        #expect(label.utf16.count == 60)
        #expect(label.hasSuffix("😀\u{FFFD}"))
    }

    @Test("the seller-key rule, by hand, is the JS regex")
    func sellerKeys() {
        let yes = ["biz", "addr", "bizEn", "addrAr", "biz_tr", "biz_fil", "addr_pt-BR", "biz_zh-Hant", "biz_ab-cd"]
        let no = ["bizness", "bizEN", "Biz", "biz_t", "biz_abcd", "biz_TR", "biz_ab-", "biz_ab-c", "biz_ab-cdefg",
                  "addr_ab_cd", "bizEn\n", "biz_tr\n", "phone", ""]
        for k in yes { #expect(InvoiceTaxStamp.isSellerKey(k), Comment(rawValue: k)) }
        for k in no { #expect(!InvoiceTaxStamp.isSellerKey(k), Comment(rawValue: k)) }
    }
}

extension KhaytEngine {
    /// Test-only: the bundled `KhaytTax.issuedProfile`, the rule
    /// `InvoiceTaxStamp.issuedProfile` ports. Not in Sources: the Mac reads
    /// stamps natively.
    func issuedProfileForTests(_ stamp: JSONValue) throws -> JSONValue {
        try runtime.call2("KhaytTax.issuedProfile(ARG0)", [stamp], as: JSONValue.self)
    }

    /// Test-only: the bundled `KhaytInvoiceDocument.issuedSettings`.
    func issuedSettingsForTests(order: JSONValue, settings: [String: JSONValue]) throws -> JSONValue {
        try runtime.call2("KhaytInvoiceDocument.issuedSettings(ARG0, ARG1)",
                          [order, .object(settings)], as: JSONValue.self)
    }
}

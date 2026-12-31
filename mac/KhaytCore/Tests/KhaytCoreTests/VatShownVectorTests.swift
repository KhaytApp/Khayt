import Foundation
import Testing
@testable import KhaytCore

/// `VatShown` against test/fixtures/vat-shown-vectors.json, the desktop's cases.
struct VatShownVectorTests {
    typealias V = LinkedFolderListVectorTests

    @Test("what Settings shows for VAT is what the bills carry")
    func shown() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("vat-shown-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data) else { Issue.record("no cases"); return }
        let cases = V.cases(v, "shown")
        #expect(cases.count >= 15)
        for c in cases {
            guard case .object(let settings)? = c["settings"] else { Issue.record("no settings"); continue }
            let got = VatShown(settings), name = V.str(c["name"]) ?? ""
            #expect(got.on == V.bool(c["on"]), "\(name)")
            #expect(JSONValue.number(got.rate) == c["rate"], "\(name)")
            #expect(got.line?.rawValue == V.str(c["line"]), "\(name)")
            #expect(got.percent.map(JSONValue.number) == c["percent"], "\(name)")
        }
    }

    @Test("a Saudi shop registered for VAT gets 15% in the price and ZATCA, whatever it had")
    func saudi() throws {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("vat-shown-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data) else { Issue.record("no cases"); return }
        let cases = V.cases(v, "saudi")
        #expect(cases.count >= 7)
        for c in cases {
            guard case .object(let settings)? = c["settings"] else { Issue.record("no settings"); continue }
            let got = SaudiVat.on(settings), name = V.str(c["name"]) ?? "", bills = OrderFiguresRule.profileFromSettings(got)
            for key in ["enableVat", "vatRate", "enableZatca"] { #expect(got[key] == c[key], "\(name): \(key)") }
            guard case .object(let tax)? = got["tax"] else { Issue.record("no tax: \(name)"); continue }
            #expect(tax["country"] == c["country"], "\(name)")
            #expect(bills.mode == V.str(c["mode"]), "\(name)")
            #expect(JSONValue.array(bills.rates.map { .number($0.percent) }) == c["rates"], "\(name)")
        }
    }
}

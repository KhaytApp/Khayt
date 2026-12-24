import Foundation
import Testing
@testable import KhaytCore

/// An approval counts only for the price the customer saw: the shared cases
/// `portal-response-vectors.json` (the cloud's page) and
/// `quote-approval-seen-vectors.json` (the page on the shop's Wi-Fi).
@Suite struct ApprovalAtThePriceSeenVectorTests {
    typealias O = [String: JSONValue]

    static func file(_ name: String) throws -> O {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture(name))
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return o
    }
    static func rows(_ v: JSONValue?) -> [O] {
        guard case .array(let list)? = v else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func object(_ v: JSONValue?) -> O { if case .object(let o)? = v { return o }; return [:] }
    static func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }

    @Test("what a customer did with a quote's page, and the line that says it")
    func responses() async throws {
        let engine = try KhaytEngine()
        let file = try Self.file("portal-response-vectors.json")
        let cases = Self.rows(file["cases"])
        #expect(cases.count >= 40)
        for c in cases {
            let name = Comment(rawValue: Self.text(c["name"]))
            var settings: O?
            if case .object(let ctx)? = c["ctx"] { settings = Self.object(ctx["settings"]) }
            let said = try await engine.portalResponse(
                items: .array([c["item"] ?? .null]), pubToken: Self.text(file["token"]), order: c["order"] ?? .null,
                settings: settings, clients: Self.list(Self.object(c["ctx"])["clients"]))
            let want = Self.object(c["want"])
            #expect(.string(said.response) == want["response"], name)
            #expect(.bool(said.advance) == want["advance"], name)
            #expect(.bool(said.paid) == want["paid"], name)
            #expect(said.stale == true ? want["stale"] == .bool(true) : want["stale"] != .bool(true), name)
            #expect(said.held ?? "" == Self.text(want["held"]), name)
            #expect((said.declinedNew == true) == (want["declinedNew"] == .bool(true)), name)
            let line = try await engine.portalResponseLine(said, advanced: false)
            let words = Self.object(c["line"])
            #expect(line.key == Self.text(words["key"]) && line.tone == Self.text(words["tone"]), name)
            #expect(line.mark == Self.text(words["mark"]), name)
            #expect(.bool(line.paidNote) == words["paidNote"], name)
        }
    }

    @Test("the page on the shop's Wi-Fi: the currency it shows, and the approval it takes")
    func onTheWifi() async throws {
        let engine = try KhaytEngine()
        let file = try Self.file("quote-approval-seen-vectors.json")
        let cases = Self.rows(file["cases"])
        #expect(cases.count >= 15)
        for c in cases {
            let name = Comment(rawValue: Self.text(c["name"]))
            let store = Self.object(c["store"])
            let quote = try #require(Self.list(store["printLog"]).first)
            #expect(PortalPaymentQuestion.quoteCurrency(quote, settings: Self.object(store["settings"]),
                                                        clients: Self.list(store["clients"])) == Self.text(c["shows"]), name)
            let seen: JSONValue? = c["seen"].flatMap { $0 == .null ? nil : $0 }
            let result = try await engine.lanQuoteApply(store: .object(store), orderId: "Q",
                                                        nowIso: Self.text(file["now"]), seen: seen)
            #expect(result.error ?? "approved" == Self.text(c["want"]), name)
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Connectors v1.1, gap 2 (Figma 283:221 A): the consent sheet links the
/// maker's own privacy policy and terms. A manifest signed before the fields
/// existed still runs and says its maker gave none (Dev Hub, Dec 4).
@MainActor
struct ConnectorPolicyLinksTests {
    static func lamha() throws -> JSONValue {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "plugins/samples/lamha-shipping.json")
        return try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
    }

    @Test("the shared rule: links when given, none on a manifest signed before them")
    func linksFromTheLib() async throws {
        let engine = try KhaytEngine()
        let old = try Self.lamha()
        let none = try await engine.pluginPolicyLinks(old)
        #expect(none.privacy == nil && none.terms == nil && !none.given)
        guard case .object(var m) = old else { Issue.record("not an object"); return }
        m["privacy"] = .string("https://example.com/privacy")
        m["terms"] = .string("https://example.com/terms")
        let given = try await engine.pluginPolicyLinks(.object(m))
        #expect(given.given && given.privacy == "https://example.com/privacy" && given.terms == "https://example.com/terms")
        // Not https: the lib gives no link at all, rather than one to open.
        m["privacy"] = .string("http://example.com/privacy")
        #expect(try await engine.pluginPolicyLinks(.object(m)).privacy == nil)
    }

    @Test("only an https page is ever opened from the sheet")
    func onlyHttps() {
        #expect(ConnectorPolicyLinks.https("https://example.com/privacy") != nil)
        for bad in ["http://example.com/p", "javascript:alert(1)", "file:///etc/passwd", "https://", "example.com"] {
            #expect(ConnectorPolicyLinks.https(bad) == nil, Comment(rawValue: bad))
        }
    }

    @Test("the consent sheet shows the maker's links above what is sent")
    func sheetWired() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let sheet = try String(contentsOf: dir.appending(path: "ConnectorSettings.swift"), encoding: .utf8)
        let links = try #require(sheet.range(of: "ConnectorPolicyLinks(shop: shop, name: offer.name, links: offer.policies)"))
        let lead = try #require(sheet.range(of: "Text(shop.words.callIt(\"plg.consent_lead\"))"))
        #expect(links.lowerBound < lead.lowerBound, "the links must come before what is sent")
        let offers = try String(contentsOf: dir.appending(path: "Shop+Connectors.swift"), encoding: .utf8)
        #expect(offers.contains("policies: try? await engine.pluginPolicyLinks(manifest)"))
    }
}

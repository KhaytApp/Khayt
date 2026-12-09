import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// A portal payment above the bill in the job's own currency keeps the excess
/// as owed back on the Mac (#3160 review, Dev Hub option A), while a payment in
/// another currency is decided exactly as on main until the mismatch screens
/// ship (#90). Every story in
/// test/fixtures/portal-overpaid-same-currency-vectors.json through the Mac's
/// own crossing, with the global flag still OFF.
struct PortalOverpaidSameCurrencyTests {
    static func stories() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/portal-overpaid-same-currency-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static let settings: [String: JSONValue] = ["currency": .string("SAR")]

    @Test("the global flag stays off; only the same-currency part is on")
    func flags() {
        #expect(Shop.overpaidWrites == false)
        #expect(Shop.portalOverpaidSameCurrency == true)
    }

    @Test("every story: the Mac writes the job the rule writes, and a repeat changes nothing")
    func everyStory() async throws {
        let engine = try KhaytEngine()
        let all = try Self.stories()
        #expect(all.count >= 5)
        for v in all {
            let name = JSSemantics.text(v["name"])
            let items = v["items"] ?? .array([])
            let job = v["job"] ?? .null
            let first = try await engine.portalRecordPayment(
                items: items, pubToken: "pub_1", order: job, today: "2026-12-08", settings: Self.settings,
                clients: [], orders: [job], overpaidWrites: Shop.overpaidWrites,
                overpaidSameCurrency: Shop.portalOverpaidSameCurrency)
            #expect(first.outcome == JSSemantics.text(v["outcome"]), Comment(rawValue: "\(name): \(first.outcome)"))
            #expect(first.order == v["after"], Comment(rawValue: "\(name): the job differs from the rule's"))
            if v["twice"] == .bool(true) {
                let again = try await engine.portalRecordPayment(
                    items: items, pubToken: "pub_1", order: first.order, today: "2026-12-08", settings: Self.settings,
                    clients: [], orders: [first.order], overpaidWrites: Shop.overpaidWrites,
                    overpaidSameCurrency: Shop.portalOverpaidSameCurrency)
                #expect(again.outcome == "already", Comment(rawValue: "\(name): \(again.outcome)"))
                #expect(again.order == first.order, Comment(rawValue: "\(name): the second confirmation changed the job"))
            }
            let owed = try await engine.owedBackForTests(first.order, orders: [first.order], settings: Self.settings)
            #expect(abs(owed - (Shop.plainNumber(v["owedBack"]) ?? -1)) < 0.0005, Comment(rawValue: "\(name): owed \(owed)"))
        }
    }

    @Test("sync: the Mac's portal owed-back money merges into the desktop's book unchanged, and back")
    func syncRoundTrip() async throws {
        let engine = try KhaytEngine()
        let story = try #require(try Self.stories().first)
        let job = story["job"] ?? .null
        let before: [String: JSONValue] = ["printLog": .array([job])]
        let mac = try await engine.portalRecordPayment(
            items: story["items"] ?? .array([]), pubToken: "pub_1", order: job, today: "2026-12-08",
            settings: Self.settings, clients: [], orders: [job], overpaidWrites: Shop.overpaidWrites,
            overpaidSameCurrency: Shop.portalOverpaidSameCurrency)
        let written = try BnplSyncRoundTripTests.written(before, mac.order)
        let row = BnplSyncRoundTripTests.row(written)
        let overpaid = try #require(row["overpaid"], "no order.overpaid written")
        // Mac → desktop.
        let desk = try await engine.mergeFromCloud(local: before, server: written)
        #expect(BnplSyncRoundTripTests.row(desk.store) == row)
        // Desktop → Mac, after a desktop edit of another field.
        var edited = BnplSyncRoundTripTests.row(desk.store)
        edited["notes"] = .string("Wrapped")
        let back = try BnplSyncRoundTripTests.written(desk.store, .object(edited))
        let macAgain = try await engine.mergeFromCloud(local: written, server: back)
        #expect(BnplSyncRoundTripTests.row(macAgain.store)["overpaid"] == overpaid)
        let facts = try await engine.carryFacts([.object(BnplSyncRoundTripTests.row(macAgain.store))],
                                                settings: Self.settings, clients: [])
        #expect(abs((facts["J1"]?.owedBack ?? 0) - 150) < 0.0005)
    }

    @Test("each Apply refusal has its own words, and Apply moves money as a confirmation does")
    @MainActor func applyWordsAndEffects() async throws {
        #expect(Shop.bnplRefusalKey("over_owed") == "mac.bnpl_apply_over_owed")
        #expect(Shop.bnplRefusalKey("would_lower") == "mac.bnpl_apply_refused")
        for lang in ["en", "ar"] {
            let w = Words()
            await w.load(lang, engine: try KhaytEngine())
            #expect(w.callIt("mac.bnpl_apply_over_owed") != "mac.bnpl_apply_over_owed")
        }
        let src = MenuCoverageTests.source("Shop+Bnpl.swift")
        let apply = try #require(src.range(of: "func applyHeldBnpl")).upperBound
        let dismiss = try #require(src.range(of: "func dismissHeldBnpl")).lowerBound
        let body = String(src[apply..<dismiss])
        #expect(body.contains("bnplMoneyEffects("), "Apply asks the outbound question and sends the receipt")
        #expect(body.contains("if let mail { await post(mail) }"))
    }
}

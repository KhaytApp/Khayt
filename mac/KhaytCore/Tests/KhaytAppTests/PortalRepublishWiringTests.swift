import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #85 part B: every Mac money edit the lib asks to republish does, the
/// republish carries `due` through `portalRefresh` (the bridge every republish
/// uses), and a failed one is kept owed on the job by the lib's ladder.
@MainActor
struct PortalRepublishWiringTests {

    @Test("portalRefresh, the republish bridge, carries a due vector's `due` to the body")
    func refreshCarriesDue() async throws {
        let engine = try KhaytEngine()
        let all = try PortalDueVectorTests.vectors()
        let withDue = all.filter { ($0["expect"] ?? .null) != .null }
        #expect(withDue.count >= 10)
        for v in withDue {
            guard case .object(var order)? = v["order"], case .object(var settings)? = v["settings"] else { continue }
            order["cloudPublished"] = .bool(true)
            settings["cloud"] = .object(["enabled": .bool(true), "shopId": .string("s"), "planActive": .bool(true)])
            let clients: [JSONValue] = { if case .array(let c)? = v["clients"] { return c }; return [] }()
            let others: [JSONValue] = { if case .array(let c)? = v["otherOrders"] { return c }; return [] }()
            let today: String = { if case .string(let t)? = v["today"] { return t }; return "" }()
            let r = try #require(try await engine.portalRefresh(
                order: .object(order), settings: settings, clients: clients, shopName: "S", shopAddress: "",
                stages: [], orders: others, today: today, now: Date()))
            #expect(PortalClient.publishBody(r)["due"] == v["expect"], "\(v["name"] ?? .null)")
        }
    }

    @Test("the bridges say republish_portal where the lib asks it, and only there")
    func bridgeFlags() async throws {
        let engine = try KhaytEngine()
        let job = OrderToolsTests.book()["printLog"].flatMap { if case .array(let a) = $0 { return a.first }; return nil }!
        let priced = try await engine.editJob(order: job, fields: ["price": .number(300)], now: Date(), editId: "e1")
        #expect(priced.republish == true, "a price edit republishes")
        let named = try await engine.editJob(order: job, fields: ["project": .string("Lamp 2")], now: Date(), editId: "e2")
        #expect(named.republish == false, "a name edit does not")
        let voided = try await engine.voidInvoice(job, reason: "x", now: Date(), logWaste: false,
                                                  wasteId: "w", today: "2026-11-05", wasteNote: "")
        #expect(voided.ok && voided.republish == true)
        let credited = try await engine.creditNote(job, amount: 50, reason: "", now: Date(), id: "CN-1")
        #expect(credited.ok && credited.republish == true)
        var carried = job; carried = Self.with(carried, "carriedFrom",
            .object(["jobId": .string("V"), "amount": .number(50), "id": .string("carry-1")]))
        let uncarried = try await engine.removeCarry(carried, settings: [:], orders: [], now: "2026-11-05T10:00:00.000Z")
        #expect(uncarried.removed != nil && uncarried.republish == true)
    }

    static func with(_ v: JSONValue, _ k: String, _ x: JSONValue) -> JSONValue {
        guard case .object(var o) = v else { return v }
        o[k] = x
        return .object(o)
    }

    static func publishedBook() -> [String: JSONValue] {
        var root = OrderToolsTests.book()
        if case .array(var jobs)? = root["printLog"], case .object(var j) = jobs[0] {
            j["cloudPublished"] = .bool(true); j["trackingToken"] = .string("tok-1")
            jobs[0] = .object(j); root["printLog"] = .array(jobs)
        }
        return root
    }

    static func job(_ url: URL) throws -> [String: JSONValue] {
        let (_, root) = try StoreWriter.readBook(url)
        guard case .object(let o)? = Shop.rows(root, "printLog").first else { return [:] }
        return o
    }
}

/// Store-backed: in `LibraryEditPerfTests`, which is `@Suite(.serialized)`.
extension LibraryEditPerfTests {

    @Test("a republish that fails is kept owed on the job, the wait doubling; a settle clears it")
    @MainActor func republishKeptOwed() async throws {
        try await withPerfBook(PortalRepublishWiringTests.publishedBook()) { shop, url in
            let portal = PortalRefresh(kind: "order", pubToken: "tok-1", payload: .object([:]), customerEmail: "")
            // No cloud in a harness book: the PUT cannot go, with no HTTP answer.
            #expect(await shop.refresh(portal, quiet: true) == false)
            var j = try PortalRepublishWiringTests.job(url)
            #expect(j["portalRepublishOwed"] == .bool(true))
            #expect(j["portalRepublishTries"] == .number(1))
            let first: Double = { if case .number(let n)? = j["portalRepublishNextAt"] { return n }; return 0 }()
            #expect(await shop.refresh(portal, quiet: true) == false)
            j = try PortalRepublishWiringTests.job(url)
            #expect(j["portalRepublishTries"] == .number(2))
            let second: Double = { if case .number(let n)? = j["portalRepublishNextAt"] { return n }; return 0 }()
            #expect(second - first >= 60_000, "the wait doubled (1 min, then 2)")
            #expect(shop.moveProblem == nil, "a quiet retry says nothing")
            await shop.keepRepublish("tok-1", PortalRepublish.settled)
            j = try PortalRepublishWiringTests.job(url)
            #expect(PortalRepublish.keys.allSatisfy { j[$0] == nil }, "a success clears every retry key")
        }
    }

    @Test("a page the cloud refused for good: a Today row in the desktop's words, and the job says so")
    @MainActor func givenUpIsSaid() async throws {
        var root = PortalRepublishWiringTests.publishedBook()
        if case .array(var jobs)? = root["printLog"], case .object(var j) = jobs[0] {
            j["portalRepublishGaveUp"] = .bool(true)
            jobs[0] = .object(j); root["printLog"] = .array(jobs)
        }
        try await withPerfBook(root) { shop, _ in
            await shop.load(shop.source)
            #expect(shop.portalPageNotUpdated("ORD-1"))
            let rows = shop.attention?.items.filter { $0.kind == "portal" } ?? []
            #expect(rows.map(\.id) == ["ORD-1"], "one row per job given up on")
            if let at = shop.attention?.items.firstIndex(where: { $0.kind == "portal" }),
               let late = shop.attention?.items.firstIndex(where: { $0.kind == "order" }) {
                #expect(at < late, "before late work, where selectAttention puts it")
            }
            #expect(shop.words.callIt("dash.attn_portal", ["name": .string("Lamp")]).contains("Lamp"))
            #expect(shop.words.callIt("jp.portal_not_updated") != "jp.portal_not_updated")
        }
    }

    @Test("an owed republish whose wait is over is tried by the portal look's drain")
    @MainActor func drainTriesOwed() async throws {
        var root = PortalRepublishWiringTests.publishedBook()
        if case .array(var jobs)? = root["printLog"], case .object(var j) = jobs[0] {
            j["portalRepublishOwed"] = .bool(true); j["portalRepublishTries"] = .number(1)
            j["portalRepublishNextAt"] = .number(1000)
            jobs[0] = .object(j); root["printLog"] = .array(jobs)
        }
        var settings = Shop.settings(root)
        settings["bizEn"] = .string("Bracket Works"); root["settings"] = .object(settings)
        try await withPerfBook(root) { shop, url in
            await shop.drainPortalRepublish()
            // No cloud: requestFor builds nothing, so nothing is owed any more (the desktop's rule).
            let j = try PortalRepublishWiringTests.job(url)
            #expect(j["portalRepublishOwed"] == nil, "tried, and settled as nothing to publish")
        }
    }
}

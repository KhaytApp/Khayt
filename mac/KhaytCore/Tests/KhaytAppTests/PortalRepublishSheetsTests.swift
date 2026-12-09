import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #3067 review 1: the sheets the Mac actually shows (Job, Order details,
/// Recalculate) republish the customer's page when what the job is billed
/// moves, as the desktop's editor does. Each is driven through its own Shop
/// call, never `engine.editJob`.
///
/// The book has the job published and the cloud on, but no address: the
/// republish is ATTEMPTED and fails, so the job is left owed. "Owed" is the
/// proof the republish was asked for. A name change asks for none.
extension LibraryEditPerfTests {

    static func publishedCloudBook(_ job: [String: JSONValue]) -> [String: JSONValue] {
        var root = OrderToolsTests.book()
        var j = job
        j["cloudPublished"] = .bool(true); j["trackingToken"] = .string("tok-1")
        root["printLog"] = .array([.object(j)])
        root["settings"] = .object(["currency": .string("SAR"), "lang": .string("en"),
                                    "cloud": .object(["enabled": .bool(true), "shopId": .string("s"),
                                                      "planActive": .bool(true)])])
        return root
    }

    static func lamp() -> [String: JSONValue] {
        guard case .array(let jobs)? = OrderToolsTests.book()["printLog"], case .object(let j)? = jobs.first else { return [:] }
        return j
    }

    static func owed(_ url: URL, _ id: String = "ORD-1") throws -> Bool {
        let (_, root) = try StoreWriter.readBook(url)
        return Shop.rows(root, "printLog").contains {
            if case .object(let o) = $0 { return Shop.recordId($0) == id && o["portalRepublishOwed"] == .bool(true) }
            return false
        }
    }

    @Test("Job sheet (saveJob): a discount republishes; a name alone does not")
    @MainActor func jobSheetRepublishes() async throws {
        try await withPerfBook(Self.publishedCloudBook(Self.lamp())) { shop, url in
            var named = Shop.JobSave(); named.fields = ["project": .string("Lamp 2")]
            #expect(await shop.saveJob("ORD-1", named))
            let owed1 = try Self.owed(url)
            #expect(!owed1, "a name change republished")
            var discounted = Shop.JobSave(); discounted.fields = ["discountPct": .number(10)]
            #expect(await shop.saveJob("ORD-1", discounted))
            let owed2 = try Self.owed(url)
            #expect(owed2, "a discount did not republish")
        }
    }

    @Test("Order details (editOrderDetails): shipping republishes")
    @MainActor func orderDetailsRepublishes() async throws {
        try await withPerfBook(Self.publishedCloudBook(Self.lamp())) { shop, url in
            #expect(await shop.editOrderDetails("ORD-1", fields: ["shippingCost": .number(45)]))
            let owed3 = try Self.owed(url)
            #expect(owed3, "a shipping change did not republish")
        }
    }

    @Test("Recalculate (reprice): a new price republishes")
    @MainActor func repriceRepublishes() async throws {
        let engine = try KhaytEngine()
        let v = try RepriceTests.vectors()
        var settings = RepriceTests.obj(v["settings"])
        settings["defaultMargin"] = .number(30)
        let out = try await engine.newOrder(["parts": .array([v["part"] ?? .null]), "project": .string("R"), "margin": .number(30)],
                                            orders: [], settings: settings, now: Date(),
                                            tokens: (tracking: Array(repeating: 0, count: 16), quoteApproval: Array(repeating: 0, count: 16)))
        var order = RepriceTests.obj(out.order)
        order["price"] = .number(999); order["priceSource"] = .string("override"); order["priceOverride"] = .number(999)
        let id = Shop.recordId(.object(order)) ?? ""
        var root = Self.publishedCloudBook(order)
        if case .object(var s)? = root["settings"] {
            for (k, val) in settings where s[k] == nil { s[k] = val }
            root["settings"] = .object(s)
        }
        try await withPerfBook(root) { shop, url in
            let answer = await shop.reprice(id, marginPct: 50, priceSeenOk: true, milestonesOk: true)
            guard case .ready? = answer else { Issue.record("not repriced: \(String(describing: answer))"); return }
            let owed4 = try Self.owed(url, id)
            #expect(owed4, "a reprice did not republish")
        }
    }

    @Test("a Mac that does not own the book never drains (#3067 review 3)")
    @MainActor func readOnlyNeverDrains() async throws {
        var j = Self.lamp()
        j["portalRepublishOwed"] = .bool(true); j["portalRepublishNextAt"] = .number(1000)
        try await withPerfBook(Self.publishedCloudBook(j)) { shop, url in
            await shop.load(.sample)   // not a book this Mac owns: no build, no ownership
            await shop.drainPortalRepublish()
            let owed5 = try Self.owed(url)
            #expect(owed5, "a Mac without the book changed it")
        }
    }
}

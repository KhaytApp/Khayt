import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The cost model gave no answer (here: no engine). The part is named; it is never
/// saved at a cost of nothing beside its new figures.
@MainActor
struct FailedCostingTests {

    @Test("a copy or a web order's part stays uncosted")
    func copied() async {
        let shop = Shop()
        await shop.load(.sample)
        shop.engine = nil
        let part = JSONValue.object(["name": .string("Lid"), "printWeight": .number(50), "printTime": .number(3),
                                     "qty": .number(1), "spoolCost": .number(80)])
        let drafts = await shop.jobParts(fromRows: [part])
        #expect(drafts.count == 1)
        #expect(!drafts.contains { !$0.uncosted })
    }

    @Test("the Job window: a part added, and a part changed, are both named")
    func jobWindow() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let job = try #require(shop.orders.first { !$0.parts.isEmpty })
        let part = try #require(job.parts.first)
        let o = EditPartSheet.opening(part, raw: shop.rawPart(job.id, partId: part.id), spools: shop.spools)
        var changed = JobSheet.PartDraft(id: part.id, storedId: part.id, name: "Body", grams: o.grams, hours: o.hours,
                                         qty: o.qty, spoolId: o.spoolId, opened: o)
        changed.grams = "777"
        var added = JobSheet.PartDraft(id: "new-1")
        added.name = "Clip"; added.grams = "50"; added.hours = "1.5"
        shop.engine = nil
        let out = await shop.costedPartsForSave(job.id, drafts: [changed, added])
        #expect(out.notCosted == ["Body", "Clip"])
    }

    @Test("Edit part: nothing is saved, and the sentence names the part")
    func editPart() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let job = try #require(shop.orders.first { !$0.parts.isEmpty })
        let part = try #require(job.parts.first)
        let opened = EditPartSheet.opening(part, raw: shop.rawPart(job.id, partId: part.id), spools: shop.spools)
        var now = opened
        now.name = "Body"; now.grams = "777"
        let before = shop.orderRows
        shop.engine = nil
        #expect(await shop.editPart(job.id, partId: part.id, now, opened: opened) == false)
        #expect(shop.moveProblem?.contains("Body") == true)
        #expect(shop.orderRows == before)
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Duplicate job" from a paired phone, written into a real book
/// (`Shop.phoneDuplicate`), and the Mac's own ⌘D priced the same: the sheet's
/// Save and the route agree on what another of a job costs. In
/// `LibraryEditPerfTests`, which is `@Suite(.serialized)`, for its harness book.
extension LibraryEditPerfTests {

    @MainActor static func jobs(_ url: URL) throws -> [JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        return Shop.rows(root, "printLog")
    }

    @Test("a phone's copy is written first in the log with its own number; a refusal writes nothing")
    @MainActor func phoneCopyIsWritten() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 10)) { shop, url in
            await shop.settleLibraryWrites()
            await shop.createJob(await Self.jobInput(shop), sheetKey: "dup-original")
            let original = try #require(shop.lastCreated)
            let before = try Self.jobs(url)

            let (status, text) = await shop.phoneDuplicate(original, body: Data(#"{"project":"Second batch"}"#.utf8), viaToken: false)
            #expect(status == 201, Comment(rawValue: text))
            let answer = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
            guard case .object(let a) = answer, case .object(let order)? = a["order"],
                  case .string(let copyId)? = order["id"] else { Issue.record("no copy: \(text)"); return }
            #expect(a["duplicateOf"] == .string(original))
            #expect(order["project"] == .string("Second batch"))
            let after = try Self.jobs(url)
            #expect(after.count == before.count + 1)
            guard case .object(let first)? = after.first else { Issue.record("no first row"); return }
            #expect(first["id"] == .string(copyId) && copyId != original)
            #expect(first["price"] == order["price"], "the answer's price is the written record's")
            #expect(first["paidAmount"] == nil || first["paidAmount"] == .number(0))

            // Refused: a price is never the phone's; an unknown job is gone. Nothing written.
            let (bad, badText) = await shop.phoneDuplicate(original, body: Data(#"{"price":5}"#.utf8), viaToken: false)
            #expect(bad == 400 && badText.contains("bad_field"))
            #expect(await shop.phoneDuplicate("nope", body: Data(), viaToken: false).0 == 404)
            #expect(try Self.jobs(url).count == after.count)
        }
    }

    @Test("⌘D's Save prices a copy as the route does, on the same book")
    @MainActor func sheetMatchesRoute() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 10)) { shop, _ in
            await shop.settleLibraryWrites()
            await shop.createJob(await Self.jobInput(shop), sheetKey: "dup-price")
            let id = try #require(shop.lastCreated)
            let row = try #require(shop.orderRow(id))
            let engine = try #require(shop.engine)

            // The route's copy, decided on the held book (nothing written).
            var held = shop.lanRestBook
            held["consumables"] = .array(shop.consumableRows)
            let route = try await DuplicateJob.answer(book: held, id: id, body: Data(), viaToken: false,
                                                      overheadPerHour: shop.overheadPerHour,
                                                      newOrder: Shop.duplicateTokens(), clientName: shop.lanClientName,
                                                      money: engine.duplicateMoney)
            guard route.status == 201, case .object(let routeOrder)? = route.order else {
                Issue.record("the route refused: \(route.body)"); return
            }

            // ⌘D: the seed, the sheet's input at Save, and the same newOrder.
            let seed = try #require(await shop.duplicateSeed(of: row))
            let input = shop.newJobInput(parts: seed.parts, project: seed.project, clientId: seed.clientId,
                                         margin: seed.margin, discountPct: seed.discountPct,
                                         shippingCost: seed.shippingCost, deposit: 0, rush: false,
                                         asQuote: seed.asQuote, extraLines: seed.extraLines,
                                         overheadPerHour: shop.overheadPerHour,
                                         onceCosts: seed.onceCosts, carried: seed.carried)
            let saved = try await engine.newOrder(input, orders: Shop.rows(held, "printLog"),
                                                  settings: shop.settingsDict, now: Date(),
                                                  tokens: (tracking: Shop.randomBytes(16), quoteApproval: Shop.randomBytes(16)),
                                                  consumables: shop.consumableRows, clients: shop.clientRows)
            guard case .object(let sheetOrder) = saved.order else { Issue.record("no record"); return }
            #expect(sheetOrder["price"] == routeOrder["price"],
                    "⌘D Saves \(String(describing: sheetOrder["price"])), the route \(String(describing: routeOrder["price"]))")
        }
    }
}

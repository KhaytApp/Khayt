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

    /// `jobInput` with a part that has something to price a copy from, at the rates it was
    /// costed at, as both apps save a part they costed. (One saved with none is another matter:
    /// ⌘D fills in the shop's, the shared copy rule charges its filament alone.)
    @MainActor static func costedInput(_ shop: Shop) async -> [String: JSONValue] {
        var input = await jobInput(shop)
        guard case .object(var part) = sold else { return input }
        for (key, rate) in ["wearRate": 0.75, "powerDraw": 150, "elecRate": 0.3, "prepTime": 10,
                            "postTime": 5, "laborRate": 40, "failureRate": 5] { part[key] = .number(rate) }
        input["parts"] = .array([.object(part)])
        return input
    }

    @Test("a phone's copy is written first in the log with its own number; a refusal writes nothing")
    @MainActor func phoneCopyIsWritten() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 10)) { shop, url in
            await shop.settleLibraryWrites()
            await shop.createJob(await Self.costedInput(shop), sheetKey: "dup-original")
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
            await shop.createJob(await Self.costedInput(shop), sheetKey: "dup-price")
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

    // MARK: - A part with nothing to price it from (#3581 review, M2 and M3)

    static let bare: JSONValue = .object(["id": .string("PB"), "name": .string("Lid"), "printFileId": .string("PF1"), "qty": .number(1)])
    static let sold: JSONValue = .object(["id": .string("PA"), "name": .string("Lantern"), "printFileId": .string("PF1"),
                                          "qty": .number(1), "printWeight": .number(50), "printTime": .number(3),
                                          "baseCost": .number(20), "spoolCost": .number(80), "spoolWeight": .number(1000)])

    static func book(_ url: URL, with parts: [JSONValue], price: Double) async throws {
        try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
            var rows = Shop.rows(root, "printLog")
            rows.insert(.object(["id": .string("UNC"), "project": .string("Linked"), "status": .string("pending"),
                                 "price": .number(price), "parts": .array(parts)]), at: 0)
            root["printLog"] = .array(rows)
        }
    }

    @Test("a part with no cost: the phone's copy is refused by name, and the sheet asks for its figures")
    @MainActor func uncostedCopy() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 10)) { shop, url in
            try await Self.book(url, with: [Self.sold, Self.bare], price: 120)
            await shop.load(shop.source)
            let before = try Self.jobs(url).count
            let (status, text) = await shop.phoneDuplicate("UNC", body: Data(), viaToken: false)
            #expect(status == 409)
            #expect(text.contains("parts_uncosted") && text.contains("Lid") && !text.contains("Lantern"))
            #expect(try Self.jobs(url).count == before, "a refusal wrote something")

            let row = try #require(shop.orderRow("UNC"))
            let seed = try #require(await shop.duplicateSeed(of: row))
            #expect(seed.parts.map(\.uncosted) == [false, true])
            #expect(NewJobSheet.uncostedNames(seed.parts, unnamed: "part") == ["Lid"])
            // Taken at a typed price, it is saved with no cost rather than a cost of 0.
            let rows = Shop.partRows(seed.parts, spools: shop.spools, unnamed: "part")
            guard case .object(let lantern) = rows[0], case .object(let lid) = rows[1] else { Issue.record("shape"); return }
            #expect(lantern["baseCost"] != nil)
            #expect(lid["baseCost"] == nil && lid["unitCost"] == nil)
        }
    }

    @Test("Recalculate names the part and keeps the price; a part given a weight can then be priced")
    @MainActor func recalculateNamesIt() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 10)) { shop, url in
            try await Self.book(url, with: [Self.sold, Self.bare], price: 120)
            await shop.load(shop.source)
            guard case .refused(let why)? = await shop.previewReprice("UNC", marginPct: nil) else {
                Issue.record("priced from half its parts"); return
            }
            #expect(why.contains("Lid") && why.contains("120") && !why.contains("{"), "\(why)")
            #expect(Shop.plainNumber(shop.orderRow("UNC").flatMap(Shop.asObject)?["price"]) == 120)

            // A new name alone gives it no cost: that would be the labour.
            let raw = Shop.asObject(Self.bare)
            let was = EditPartSheet.Opened(name: "Lid", grams: "", hours: "", qty: 1, spoolId: nil)
            var now = was
            now.name = "Cover"
            #expect(!Shop.needsCost(raw, now, opened: was))
            now.qty = 3
            #expect(!Shop.needsCost(raw, now, opened: was))
            now.grams = "12"
            #expect(Shop.needsCost(raw, now, opened: was))
            // …and one that has a weight already takes a cost on any edit.
            var linked = raw ?? [:]
            linked["printWeight"] = .number(12)
            let same = EditPartSheet.Opened(name: "Lid", grams: "12", hours: "", qty: 1, spoolId: nil)
            #expect(Shop.needsCost(linked, same, opened: same))
        }
    }
}

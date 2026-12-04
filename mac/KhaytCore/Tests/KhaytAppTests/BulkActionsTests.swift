import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The bulk bars (Figma page 33) through the real `Shop` on a store-backed
/// book: a bulk move is each job through the shared move rule in one write,
/// and says which it skipped and why before anything changes; a printer goes
/// on every chosen job; a tag on every chosen customer, spelled as the shop
/// already spells it; and the customers list can show only those who owe.
/// In `LibraryEditPerfTests` (`@Suite(.serialized)`): a store-backed shop sets
/// the support folder.
extension LibraryEditPerfTests {

    static func bulkBook() -> [String: JSONValue] {
        func s(_ v: String) -> JSONValue { .string(v) }
        var root = MoveJobTests.book()
        root["printLog"] = .array([
            .object(["id": s("J1"), "project": s("Bracket"), "status": s("pending"), "price": .number(100), "parts": .array([])]),
            .object(["id": s("J2"), "project": s("Gear"), "status": s("pending"), "price": .number(200), "parts": .array([])]),
            .object(["id": s("J3"), "project": s("Stand"), "status": s("printing"), "price": .number(300), "parts": .array([])]),
        ])
        root["machines"] = .array([.object(["id": s("M1"), "name": s("Prusa CORE One")])])
        root["clients"] = .array([
            .object(["id": s("C1"), "nameEn": s("Nouf"), "tags": .array([s("VIP")])]),
            .object(["id": s("C2"), "nameEn": s("Hind")]),
        ])
        return root
    }

    static func job(_ url: URL, _ id: String) throws -> [String: JSONValue] {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard let row = Shop.rows(root, "printLog").first(where: { Shop.recordId($0) == id }),
              case .object(let o) = row else { throw CocoaError(.fileNoSuchFile) }
        return o
    }

    @Test("a bulk move: the preview says which move and which are skipped, and the move writes only those")
    @MainActor func bulkMove() async throws {
        try await withPerfBook(Self.bulkBook()) { shop, url in
            let plan = try #require(await shop.previewMove(["J1", "J2", "J3"], to: .printing))
            #expect(plan.moving == ["J1", "J2"])
            #expect(plan.skipped.map(\.id) == ["J3"], "a job already printing is skipped, and said")
            // The preview wrote nothing.
            #expect(try Self.job(url, "J1")["status"] == .string("pending"))

            await shop.moveJobs(["J1", "J2", "J3"], to: .printing)
            #expect(try Self.job(url, "J1")["status"] == .string("printing"))
            #expect(try Self.job(url, "J2")["status"] == .string("printing"))
            #expect(shop.moveProblem != nil, "the skipped job was not said")
            await shop.settleLibraryWrites()
        }
    }

    /// Two jobs drawing on ONE spool, finished together through the shared
    /// move — the book after each job is the one the next job sees.
    static func sharedSpoolBook() -> [String: JSONValue] {
        func s(_ v: String) -> JSONValue { .string(v) }
        func job(_ id: String, _ grams: Double) -> JSONValue {
            .object(["id": s(id), "project": s(id), "status": s("qc"), "material": s("PLA"), "price": .number(400),
                     "parts": .array([.object(["filamentId": s("S1"), "printWeight": .number(grams), "qty": .number(1),
                                               "baseCost": .number(30)])])])
        }
        var root = QcFailureShelfTests.book()
        root["printLog"] = .array([job("J1", 200), job("J2", 300)])
        return root
    }

    static func spool(_ root: [String: JSONValue]) -> [String: JSONValue] {
        for case .object(let o) in Shop.rows(root, "inventory") where o["id"] == .string("S1") { return o }
        return [:]
    }

    @Test("two jobs on one spool: the stock is cumulative, and the one bulk Undo puts back all of it with every usage line (#2966 read, D1, D3)")
    @MainActor func sharedSpoolUndo() async throws {
        let engine = try KhaytEngine()
        var root = Self.sharedSpoolBook()
        let before = Self.spool(root)
        #expect(JSSemantics.number(before["weight"]) == 1000)
        let (plan, outcomes) = await Shop.applyBulkMove(to: &root, ids: ["J1", "J2"], stage: .completed,
                                                        engine: engine, words: Words(), actor: nil)
        #expect(plan.moving == ["J1", "J2"], Comment(rawValue: "\(plan.skipped)"))
        let drawn = Self.spool(root)
        #expect(JSSemantics.number(drawn["weight"]) == 500, "each job must see the spool the job before left")
        // The merged Undo spans the batch: 1000 g back, and neither job's usage line left.
        let undo = Shop.mergeBulkUndo(outcomes.map(\.out.undo))
        _ = Shop.undoing(undo, in: &root)
        let back = Self.spool(root)
        #expect(JSSemantics.number(back["weight"]) == 1000, Comment(rawValue: "back to \(String(describing: back["weight"]))"))
        #expect(back["usageHistory"] == before["usageHistory"], Comment(rawValue: "usage lines left: \(String(describing: back["usageHistory"]))"))
    }

    @Test("assign printer puts machineId and the printer's name on every chosen job; None takes them off")
    @MainActor func bulkAssignPrinter() async throws {
        try await withPerfBook(Self.bulkBook()) { shop, url in
            await shop.assignPrinter(["J1", "J2"], machineId: "M1")
            for id in ["J1", "J2"] {
                let j = try Self.job(url, id)
                #expect(j["machineId"] == .string("M1") && j["machine"] == .string("Prusa CORE One"))
            }
            #expect(try Self.job(url, "J3")["machineId"] == nil, "a job not chosen was changed")
            await shop.assignPrinter(["J1"], machineId: nil)
            #expect(try Self.job(url, "J1")["machineId"] == nil && Self.job(url, "J1")["machine"] == nil)
            await shop.settleLibraryWrites()
        }
    }

    @Test("add tag: every chosen customer, spelled as the shop spells it, never twice")
    @MainActor func bulkTag() async throws {
        try await withPerfBook(Self.bulkBook()) { shop, url in
            let ids = shop.customers.map(\.id)
            #expect(ids.count == 2)
            await shop.addCustomerTag(ids, tag: "vip")
            let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            for case .object(let c) in Shop.rows(root, "clients") {
                #expect(c["tags"] == .array([.string("VIP")]),
                        Comment(rawValue: "\(Shop.plainString(c["id"]) ?? "?"): \(String(describing: c["tags"]))"))
            }
            await shop.settleLibraryWrites()
        }
    }

    @Test("Owes money shows only the customers with something still owed")
    @MainActor func owesMoneyFilter() async throws {
        var root = Self.bulkBook()
        root["printLog"] = .array([
            .object(["id": .string("J1"), "project": .string("Bracket"), "status": .string("completed"),
                     "price": .number(100), "paidAmount": .number(0), "clientId": .string("C1"),
                     "client": .string("Nouf"), "parts": .array([])]),
            .object(["id": .string("J2"), "project": .string("Gear"), "status": .string("completed"),
                     "price": .number(200), "paidAmount": .number(200), "clientId": .string("C2"),
                     "client": .string("Hind"), "parts": .array([])]),
        ])
        try await withPerfBook(root) { shop, _ in
            #expect(shop.shownCustomers.count == 2)
            shop.customersOwingOnly = true
            #expect(shop.shownCustomers.map(\.name) == ["Nouf"], Comment(rawValue: "\(shop.shownCustomers.map(\.name))"))
            shop.customersOwingOnly = false
            await shop.settleLibraryWrites()
        }
    }
}

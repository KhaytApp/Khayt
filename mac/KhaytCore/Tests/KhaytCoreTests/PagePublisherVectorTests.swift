import Foundation
import Testing
@testable import KhaytCore

/// Who publishes a customer's page: the blocks `turns`, `left`, `publishes`, `merges` and `phones`
/// of `test/fixtures/portal-republish-vectors.json` against the native `PagePublisher`.
@Suite struct PagePublisherVectorTests {
    typealias O = [String: JSONValue]

    static func cases(_ block: String, atLeast: Int) throws -> [O] {
        guard case .array(let rows)? = try PortalRepublishVectorTests.file()[block] else {
            Issue.record("no \(block)"); return []
        }
        #expect(rows.count >= atLeast, "\(block)")
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func object(_ v: JSONValue?) -> O { if case .object(let o)? = v { return o }; return [:] }

    @Test("whose turn an owed page is, and when nobody here will send it")
    func turns() throws {
        #expect(try PortalRepublishVectorTests.file()["othersWaitMs"] == .number(PagePublisher.othersWaitMs))
        #expect(try PortalRepublishVectorTests.file()["phoneWaitMs"] == .number(PagePublisher.phoneWaitMs))
        #expect(try PortalRepublishVectorTests.file()["phoneExtraMs"] == .number(PagePublisher.phoneExtraMs))
        for c in try Self.cases("phoneExtraOf", atLeast: 5) {
            #expect(JSONValue.number(PagePublisher.phoneExtraMs(of: Self.text(c["self"]))) == c["ms"], "\(Self.text(c["name"]) ?? "?")")
        }
        for c in try Self.cases("owedByPhone", atLeast: 3) {
            #expect(JSONValue.bool(PagePublisher.owedByPhone(Self.object(c["order"]))) == c["expect"], "\(Self.text(c["name"]) ?? "?")")
        }
        for (block, atLeast) in [("turns", 14), ("left", 10)] {
            for c in try Self.cases(block, atLeast: atLeast) {
                let by = Self.text(c["by"]), me = Self.text(c["self"]), named = c["named"] == .bool(true)
                let phone = c["phone"] == .bool(true), same = c["same"] == .bool(true)
                let seen = Self.number(c["seenAt"]), now = Self.number(c["now"]) ?? 0
                let got = block == "turns"
                    ? PagePublisher.mayPublish(by: by, me: me, named: named, same: same, seenAt: seen, nowMs: now, phone: phone)
                    : PagePublisher.left(by: by, me: me, named: named, same: same, seenAt: seen, nowMs: now, phone: phone)
                #expect(JSONValue.bool(got) == c["expect"], "\(block): \(Self.text(c["name"]) ?? "?")")
            }
        }
    }

    static func print(_ v: JSONValue?) -> PagePublisher.Print? {
        guard let shop = text(object(v)["shop"]), let pay = text(object(v)["pay"]) else { return nil }
        return .init(shop: shop, pay: pay)
    }

    @Test("the shop details a page was built from, and whether this computer's are the same")
    func prints() throws {
        for c in try Self.cases("prints", atLeast: 15) {
            #expect(PagePublisher.print(of: Self.object(c["settings"])) == Self.print(c["expect"]), "\(Self.text(c["name"]) ?? "?")")
        }
        for c in try Self.cases("samePrints", atLeast: 7) {
            // A fingerprint that is none is nobody's.
            let mine = Self.print(c["print"])
            let same = mine.map { PagePublisher.same(Self.object(c["order"]), as: $0) } ?? false
            #expect(JSONValue.bool(same) == c["expect"], "\(Self.text(c["name"]) ?? "?")")
        }
        // Every language the shared rule knows.
        let js = try String(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "lib/content-languages.js"), encoding: .utf8)
        #expect(js.contains("SUPPORTED = ['en', 'ar', 'de', 'es', 'fr', 'tr', 'ja', 'zh', 'pt-BR']"))
    }

    @Test("the mark a publish leaves")
    func publishes() throws {
        for c in try Self.cases("publishes", atLeast: 7) {
            let got = PagePublisher.published(Self.object(c["order"]), by: Self.text(c["self"]), nowMs: Self.number(c["now"]) ?? 0,
                                              print: Self.print(c["print"]))
            #expect((got ?? .null) == c["expect"], "\(Self.text(c["name"]) ?? "?")")
        }
    }

    @Test("two copies of a job: the newer publish stays, whichever copy won")
    func merges() throws {
        for c in try Self.cases("merges", atLeast: 7) {
            let mine = Self.object(c["local"]), theirs = Self.object(c["incoming"])
            let oursWon = (Self.number(mine["rev"]) ?? 0) >= (Self.number(theirs["rev"]) ?? 0)
            let got = PagePublisher.keep(oursWon ? mine : theirs, other: oursWon ? theirs : mine)
            #expect(got["portalPageBy"] == Self.object(Self.object(c["expect"])["record"])["portalPageBy"],
                    "\(Self.text(c["name"]) ?? "?")")
        }
    }

    @Test("a phone never sets or removes it, and putting it back is no edit")
    func phones() throws {
        for c in try Self.cases("phones", atLeast: 4) {
            var payload: O = ["deltas": .array([.object(["collection": .string("printLog"), "record": c["phone"] ?? .null])])]
            let edited = InvoiceNumberOwed.phoneNeverNumbers(&payload, before: [c["book"] ?? .null])
            guard case .array(let deltas)? = payload["deltas"], let first = deltas.first else { Issue.record("no delta"); continue }
            let record = Self.object(Self.object(first)["record"])
            #expect((record["portalPageBy"] ?? .null) == c["expect"], "\(Self.text(c["name"]) ?? "?")")
            #expect(edited.isEmpty, "\(Self.text(c["name"]) ?? "?"): stamped")
        }
    }
}

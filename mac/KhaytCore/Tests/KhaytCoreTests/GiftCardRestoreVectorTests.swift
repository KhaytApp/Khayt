import Foundation
import Testing
@testable import KhaytCore

/// `GiftCardRestore` against `test/fixtures/gift-card-restore-vectors.json` (#3211, #3243, lib/gift-card.js
/// restoreOnReversal with { now, today }): every case's answer, the cards and the job it leaves, and a second run on what
/// the first left (once, by what is left).
@Suite struct GiftCardRestoreVectorTests {

    static func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/gift-card-restore-vectors.json")
        let all = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .array(let vs)? = all["vectors"] else { return [] }
        return vs.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func cards(_ side: JSONValue?) -> [JSONValue] {
        guard case .object(let o)? = side, case .array(let a)? = o["cards"] else { return [] }
        return a
    }

    static func order(_ side: JSONValue?) -> JSONValue? {
        guard case .object(let o)? = side else { return nil }
        return o["order"]
    }

    @Test("every restore case: answer, cards and job as lib writes them; a second run gives nothing more")
    func everyCase() throws {
        let vs = try Self.vectors()
        #expect(vs.count == 9)
        for v in vs {
            let name: String = { if case .string(let s)? = v["name"] { return s }; return "?" }()
            guard case .object(let want)? = v["out"] else { Issue.record("\(name): no out"); continue }
            let r = GiftCardRestore.onReversal(cards: Self.cards(v["before"]), order: Self.order(v["before"]), now: v["now"],
                                               today: v["today"])
            #expect(r.ok == (want["ok"] == .bool(true)), "\(name): ok")
            let reason: String? = { if case .string(let s)? = want["reason"] { return s }; return nil }()
            #expect(r.reason == reason, "\(name): reason \(r.reason ?? "nil")")
            let unreturned: Double? = { if case .number(let n)? = want["unreturned"] { return n }; return nil }()
            #expect(r.unreturned == unreturned, "\(name): unreturned \(String(describing: r.unreturned))")
            // The cards and the job as the run leaves them. A refusal's `after` is null in the vectors
            // (the writer stores none): it changes nothing, so the cards come back as they went in.
            if v["after"] == .null || v["after"] == nil {
                #expect(r.cards == Self.cards(v["before"]), "\(name): a refusal changed a card")
                #expect(r.order == nil, "\(name): a refusal wrote the job")
            } else {
                #expect(r.cards == Self.cards(v["after"]), "\(name): cards")
                #expect(r.order == Self.order(v["after"]), "\(name): job")
            }
            guard r.ok else { continue }
            if case .array(let rs)? = want["restored"] {
                let pairs: [GiftCardRestore.Restored] = rs.compactMap {
                    guard case .object(let o) = $0, case .number(let n)? = o["amount"] else { return nil }
                    return .init(code: o["code"], amount: n)
                }
                #expect(r.restored == pairs, "\(name): restored")
            }
            // A card that had expired, reopened for the money (#3243): { code, from, to }, exactly.
            let reopened: [GiftCardRestore.Reopened] = {
                guard case .array(let rs)? = want["reopened"] else { return [] }
                return rs.compactMap {
                    guard case .object(let o) = $0 else { return nil }
                    func s(_ k: String) -> String? { if case .string(let t)? = o[k] { return t }; return nil }
                    return .init(code: o["code"], from: s("from"), to: s("to"))
                }
            }()
            #expect(r.reopened == reopened, "\(name): reopened")
            if case .array(let bs)? = want["balances"] {
                let got: [JSONValue] = r.cards.map { if case .object(let c) = $0 { return c["balance"] ?? .null }; return .null }
                #expect(got == bs, "\(name): balances")
            }
            if case .object(let job)? = r.order {
                #expect(job["giftCardRestored"] == want["giftCardRestored"], "\(name): giftCardRestored")
                #expect(job["giftCardRestoredAt"] == want["giftCardRestoredAt"], "\(name): giftCardRestoredAt")
            }
            // Once, by what is left: the same reversal run again on what this one left.
            let again = GiftCardRestore.onReversal(cards: r.cards, order: r.order, now: v["now"], today: v["today"])
            let againReason: String? = { if case .string(let s)? = want["againReason"] { return s }; return nil }()
            #expect(again.reason == againReason, "\(name): againReason \(again.reason ?? "nil")")
            #expect(!again.ok, "\(name): a second run gave something back")
        }
    }
}

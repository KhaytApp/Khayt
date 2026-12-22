import Foundation
import Testing
@testable import KhaytCore

/// `CloudShopDeletionRule`, the native twin of lib/cloud-shop-deletion.js: every story in
/// test/fixtures/cloud-shop-deletion-vectors.json (written by scripts/write-cloud-shop-deletion-vectors.js
/// from lib), step by step as the writer plays it, and every refusal's word.
struct CloudShopDeletionRuleTests {
    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/cloud-shop-deletion-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else { return [:] }
        return o
    }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func answer(_ v: JSONValue?) -> CloudShopDeletionRule.Answer {
        let o = obj(v)
        if case .number(let s)? = o["status"] { return .init(status: Int(s), body: obj(o["body"])) }
        return .init(status: 0, body: obj(o["body"]))
    }

    @Test("every story, step by step: the kind, the memo, paused and when it resumes")
    func everyStory() throws {
        let stories = Self.list(try Self.fixture()["vectors"])
        #expect(stories.count >= 20)
        for s in stories {
            let o = Self.obj(s)
            let name = Self.str(o["name"]) ?? "?"
            guard let nowString = Self.str(o["now"]), let now = CloudShopDeletionRule.time(nowString) else {
                Issue.record(Comment(rawValue: "\(name): no now")); continue
            }
            var memo = CloudShopDeletionRule.Memo.blank
            let steps = Self.list(o["steps"]), want = Self.list(o["after"])
            #expect(steps.count == want.count, Comment(rawValue: name))
            for (i, st) in steps.enumerated() {
                let step = Self.obj(st)
                let at = Self.str(step["at"]).flatMap(CloudShopDeletionRule.time) ?? now
                var kind: CloudShopDeletionRule.Kind?
                var offer = false
                if step["status"] != nil { memo = CloudShopDeletionRule.fromStatus(memo, body: Self.obj(step["status"])) }
                else if step["accepted"] != nil { memo = CloudShopDeletionRule.accepted(memo) }
                if step["check"] != nil {
                    let c = Self.obj(step["check"])
                    let a: CloudShopDeletionRule.Answer? = c["status"] == .number(0) ? nil : Self.answer(step["check"])
                    let r = CloudShopDeletionRule.afterCheck(memo, a ?? .init(status: 0), now: at)
                    kind = r.kind; memo = r.memo; offer = r.offerSignIn
                } else if step["answer"] != nil {
                    let r = CloudShopDeletionRule.classify(memo, Self.answer(step["answer"]), now: at, route: Self.str(step["route"]))
                    kind = r.kind; memo = r.memo
                }
                guard i < want.count else { break }
                let w = Self.obj(want[i])
                let label = Comment(rawValue: "\(name) step \(i + 1)")
                #expect((kind?.rawValue).map(JSONValue.string) ?? .null == (w["kind"] ?? .null), label)
                #expect(memo.json == w["memo"], label)
                #expect(.bool(CloudShopDeletionRule.pushesPaused(memo, now: now)) == w["paused"], label)
                #expect(.number((CloudShopDeletionRule.resumeIn(memo, now: now) * 1000).rounded()) == w["resumeInMs"], label)
                #expect(offer == (w["offerSignIn"] == .bool(true)), label)
            }
        }
    }

    @Test("every refusal's word")
    func refusals() throws {
        let cases = Self.list(try Self.fixture()["refusals"])
        #expect(cases.count >= 11)
        for c in cases {
            let o = Self.obj(c)
            #expect(CloudShopDeletionRule.refusalKey(Self.answer(c)) == Self.str(o["key"]), Comment(rawValue: "\(o)"))
        }
    }

    @Test("dates are written as JavaScript writes them, and read as it reads them")
    func dates() {
        let d = Date(timeIntervalSince1970: 1_798_016_400)   // 2026-12-23T09:00:00Z
        #expect(CloudShopDeletionRule.iso(d) == "2026-12-23T09:00:00.000Z")
        #expect(CloudShopDeletionRule.time("2026-12-23T09:00:00.000Z") == d)
        #expect(CloudShopDeletionRule.time("2026-12-23T09:00:00Z") == d)
        #expect(CloudShopDeletionRule.time("soon") == nil)
        #expect(CloudShopDeletionRule.time("") == nil)
    }
}

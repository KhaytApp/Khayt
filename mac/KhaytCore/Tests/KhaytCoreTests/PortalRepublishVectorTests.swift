import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/portal-republish-vectors.json` (written from
/// `lib/portal-refresh.js`) against the native `PortalRepublish`.
@Suite struct PortalRepublishVectorTests {

    static func file() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/portal-republish-vectors.json")
        guard case .object(let o) = try JSONValue.decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func state(_ o: [String: JSONValue]) -> JSONValue {
        .object(["owed": .bool(o["portalRepublishOwed"] == .bool(true)),
                 "tries": o["portalRepublishTries"] ?? .number(0),
                 "nextAt": o["portalRepublishNextAt"] ?? .null,
                 "gaveUp": .bool(o["portalRepublishGaveUp"] == .bool(true))])
    }

    @Test("every sequence: the state after each step is the lib's")
    func sequences() throws {
        let f = try Self.file()
        #expect(f["giveUpAfter"] == .number(Double(PortalRepublish.giveUpAfter)))
        guard case .array(let seqs)? = f["sequences"] else { Issue.record("no sequences"); return }
        #expect(seqs.count >= 12)
        for case .object(let s) in seqs {
            let name: String = { if case .string(let n)? = s["name"] { return n }; return "?" }()
            guard case .array(let steps)? = s["steps"], case .array(let after)? = s["after"] else { continue }
            var order: [String: JSONValue] = [:]
            for (i, step) in steps.enumerated() {
                guard case .object(let st) = step else { continue }
                if st["step"] == .string("published") {
                    PortalRepublish.settled.apply(to: &order)
                } else {
                    let status: Int? = { if case .number(let n)? = st["status"] { return Int(n) }; return nil }()
                    let at: Double = { if case .number(let n)? = st["at"] { return n }; return 0 }()
                    PortalRepublish.failed(order, status: status, nowMs: at).apply(to: &order)
                }
                #expect(Self.state(order) == after[i], "\(name), step \(i + 1)")
            }
        }
    }

    @Test("every due case")
    func due() throws {
        guard case .array(let cases)? = try Self.file()["due"] else { Issue.record("no due"); return }
        #expect(cases.count >= 5)
        for case .object(let c) in cases {
            guard case .object(let o)? = c["order"], case .number(let now)? = c["now"],
                  case .bool(let want)? = c["expect"] else { continue }
            #expect(PortalRepublish.due(o, nowMs: now) == want, "\(c["name"] ?? .null)")
        }
    }

    @Test("after sign-in: a give-up is owed one fresh try; anything else is left alone")
    func afterSignIn() {
        var o: [String: JSONValue] = ["portalRepublishGaveUp": .bool(true), "portalRepublishRefusals": .number(5)]
        PortalRepublish.afterSignIn(o)?.apply(to: &o)
        #expect(o == ["portalRepublishOwed": .bool(true)])
        #expect(PortalRepublish.afterSignIn(["portalRepublishOwed": .bool(true)]) == nil)
    }

    @Test("expired quotes: a published quote past its last day, once per expiry date")
    func expiredQuotes() {
        let q: [String: JSONValue] = ["id": .string("Q"), "status": .string("quote"), "cloudPublished": .bool(true),
                                      "trackingToken": .string("t"), "quoteExpiresAt": .string("2026-11-04")]
        func pick(_ o: [String: JSONValue], _ today: String) -> Bool {
            !PortalRepublish.expiredQuotes([.object(o)], today: today).isEmpty
        }
        #expect(pick(q, "2026-11-05"))
        #expect(!pick(q, "2026-11-04"), "on its last day it still asks")
        #expect(!pick(q, ""), "no today: nothing")
        var done = q; done["portalExpiryPublished"] = .string("2026-11-04")
        #expect(!pick(done, "2026-11-05"), "owed once per expiry date")
        var moved = done; moved["quoteExpiresAt"] = .string("2026-11-06")
        #expect(pick(moved, "2026-11-07"), "a changed expiry is owed again")
        var order = q; order["status"] = .string("printing")
        #expect(!pick(order, "2026-11-05"))
        var down = q; down["portalTakedownPending"] = .bool(true)
        #expect(!pick(down, "2026-11-05"))
    }
}

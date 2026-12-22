import Foundation
import Testing
@testable import KhaytCore

/// `GiftCardHostRestore` against `test/fixtures/gift-card-host-restore-vectors.json` (#3243,
/// lib/gift-card.js restoreChangedJobs and unsettledJobIds): every case's `said`, cards and jobs exactly,
/// and every whole book's unsettled jobs.
@Suite struct GiftCardHostRestoreVectorTests {

    static func root() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/gift-card-host-restore-vectors.json")
        return try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func objects(_ v: JSONValue?) -> [[String: JSONValue]] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func list(_ book: JSONValue?, _ key: String) -> [JSONValue] {
        guard case .object(let o)? = book, case .array(let a)? = o[key] else { return [] }
        return a
    }

    /// `said` as lib's JSON writes it: an undefined code is left out; a null stays null.
    static func json(_ s: GiftCardHostRestore.Said) -> JSONValue {
        let restored: [JSONValue] = s.restored.map { r in
            var o: [String: JSONValue] = ["amount": .number(r.amount)]
            if let code = r.code { o["code"] = code }
            return .object(o)
        }
        let reopened: [JSONValue] = s.reopened.map { r in
            var o: [String: JSONValue] = ["from": r.from.map(JSONValue.string) ?? .null, "to": r.to.map(JSONValue.string) ?? .null]
            if let code = r.code { o["code"] = code }
            return .object(o)
        }
        return .object(["id": .string(s.id), "restored": .array(restored),
                        "unreturned": s.unreturned.map(JSONValue.number) ?? .null,
                        "reopened": .array(reopened), "reason": s.reason.map(JSONValue.string) ?? .null])
    }

    @Test("every host case: what is said, the cards and the jobs exactly as lib leaves them")
    func everyCase() throws {
        let cases = Self.objects(try Self.root()["cases"])
        #expect(cases.count == 24)
        for c in cases {
            let name = GiftCardReopen.str(c["name"])
            let before = c["before"]
            guard case .object(var after)? = c["after"] else { Issue.record("\(name): no after"); continue }
            let now = GiftCardReopen.str(c["now"]), today = GiftCardReopen.str(c["today"])
            var said = GiftCardHostRestore.restoreChangedJobs(
                beforeJobs: Self.list(before, "printLog"), beforeCards: Self.list(before, "giftCards"),
                after: &after, now: now, today: today)
            if c["twice"] == .bool(true) {
                said = GiftCardHostRestore.restoreChangedJobs(
                    beforeJobs: Self.list(before, "printLog"), beforeCards: Self.list(before, "giftCards"),
                    after: &after, now: now, today: today)
            }
            #expect(JSONValue.array(said.map(Self.json)) == c["said"], "\(name): said \(said)")
            #expect((after["giftCards"] ?? .array([])) == (c["giftCards"] ?? .array([])), "\(name): giftCards")
            #expect(after["printLog"] == c["printLog"], "\(name): printLog")
        }
    }

    @Test("every whole book: the reversed jobs whose job and cards disagree about a restore that was made")
    func unsettled() throws {
        let books = Self.objects(try Self.root()["unsettled"])
        #expect(books.count == 7)
        for b in books {
            let name = GiftCardReopen.str(b["name"])
            let ids = GiftCardHostRestore.unsettledJobIds(printLog: Self.list(b["book"], "printLog"),
                                                          giftCards: Self.list(b["book"], "giftCards"))
            #expect(JSONValue.array(ids.map(JSONValue.string)) == b["out"], "\(name): \(ids)")
        }
    }

    @Test("the cutoff is the day restores began, and a reversal's day is the earlier valid one")
    func cutoff() {
        #expect(GiftCardHostRestore.restoreFrom == "2026-12-11")
        let job: [String: JSONValue] = ["id": .string("J"), "giftCardDiscount": .number(10),
                                        "voidedAt": .string("2026-12-12T01:00:00Z"), "creditedAt": .string("2026-12-10")]
        #expect(GiftCardHostRestore.reversalDay(job) == "2026-12-10")
        #expect(!GiftCardHostRestore.reversedWithCard(job), "the earlier day is before the cutoff")
        var on = job
        on["creditedAt"] = .string("not a date")
        #expect(GiftCardHostRestore.reversedWithCard(on))
    }
}

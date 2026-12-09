import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The Mac's milestone removal question (`MilestonesSheet.removalWarning`),
/// over the shared `removal` cases of `test/fixtures/milestone-vectors.json`:
/// a part whose proforma went out warns and names the day, any other part
/// asks its title alone — the rule the iPhone (#3096) and the desktop share.
@MainActor
struct MilestoneRemovalTests {

    /// The fixture's `removal` cases (the same file `KhaytCoreTests.MilestoneVectorTests` reads).
    static func cases() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/milestone-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = o["removal"] else { return [] }
        return rows.compactMap { if case .object(let r) = $0 { return r }; return nil }
    }
    static func string(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func number(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return .nan }
    static func milestone(_ v: JSONValue?) -> Milestone? {
        guard case .object(let o)? = v, let id = string(o["id"]) else { return nil }
        return Milestone(id: id, label: string(o["label"]) ?? "", percentage: number(o["percentage"]),
                         amount: number(o["amount"]), issuedAt: string(o["issuedAt"]), dueDate: string(o["dueDate"]))
    }

    @Test("every shared removal case: a warning naming the day exactly when the rule says warn, in en and ar")
    func warningFollowsTheSharedRule() async throws {
        let engine = try KhaytEngine()
        let rows = try Self.cases()
        #expect(rows.count >= 4)
        for language in ["en", "ar"] {
            let words = Words()
            await words.load(language, engine: engine)
            for c in rows {
                let name = Self.string(c["name"]) ?? ""
                let made = try #require(Self.milestone(c["milestone"]))
                let said = MilestonesSheet.removalWarning(made, words: words)
                if case .object(let w)? = c["expect"], let day = Self.string(w["warn"]) {
                    let text = try #require(said, Comment(rawValue: "\(language) \(name): warns"))
                    #expect(text.contains(day), Comment(rawValue: "\(language) \(name): names \(day)"))
                } else {
                    #expect(said == nil, Comment(rawValue: "\(language) \(name): the title alone"))
                }
            }
        }
    }

    @Test("the Mac asks in the iPhone's words: Remove, not the product question's Delete")
    func asksInThePhonesWords() {
        let words = Words()
        #expect(words.callIt("mac.ms_remove_q", ["name": .string("Deposit")]) == "Remove “Deposit”?")
        #expect(words.callIt("mac.ms_remove") == "Remove")
        #expect(words.callIt("mac.ms_remove_warn", ["date": .string("2026-12-01")])
                == "A proforma for this part went out on 2026-12-01. The customer may still pay it. Remove anyway?")
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// `RelayedSendTurn` against test/fixtures/relayed-send-turn-vectors.json, the file
/// lib/cloud-printer-commands.js is held to (test/relayed-send-turn.test.js). Its `turns`
/// are run against the app in KhaytAppTests (`RelayedSendClaimTests`).
struct RelayedSendTurnTests {
    typealias V = PhonePrinterSendVectorTests

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/relayed-send-turn-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()
    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.map { V.obj($0) }
    }
    static func note(_ v: [String: JSONValue]) -> Comment { Comment(rawValue: V.str(v["name"]) ?? "?") }

    @Test("the event ids: one every computer makes alike, and one of this computer's own")
    func ids() throws {
        #expect(Self.section("claimIds").count == 8 && Self.section("answerIds").count == 4)
        for v in Self.section("claimIds") {
            #expect(RelayedSendTurn.claimId(commandId: V.str(v["commandId"]) ?? "", sendId: V.str(v["sendId"])) == V.str(v["want"]), Self.note(v))
        }
        for v in Self.section("answerIds") {
            #expect(RelayedSendTurn.answerId(commandId: V.str(v["commandId"]) ?? "", word: V.str(v["word"]) ?? "") == V.str(v["want"]), Self.note(v))
        }
    }

    @Test("which answers claim the send, and what the cloud's reply means")
    func claimsAndOutcomes() {
        #expect(Self.section("claims").count == 12 && Self.section("outcomes").count == 7)
        for v in Self.section("claims") {
            #expect(RelayedSendTurn.claims(V.obj(v["answer"]), again: v["repeat"] == .bool(true)) == (v["want"] == .bool(true)), Self.note(v))
        }
        for v in Self.section("outcomes") {
            guard case .number(let status)? = v["status"] else { Issue.record("no status"); continue }
            #expect(RelayedSendTurn.outcome(status: Int(status), body: v["body"]).rawValue == V.str(v["want"]), Self.note(v))
        }
    }

    @Test("not known, and another computer's: a send that ended, not a refusal")
    func answers() {
        let answers = V.obj(Self.file["answers"])
        #expect(V.obj(V.obj(answers["unchecked"])["body"]) == RelayedSendTurn.ended("s1", RelayedSendTurn.notClaimed))
        #expect(V.obj(V.obj(answers["elsewhere"])["body"]) == RelayedSendTurn.ended("s1", RelayedSendTurn.elsewhere))
    }
}

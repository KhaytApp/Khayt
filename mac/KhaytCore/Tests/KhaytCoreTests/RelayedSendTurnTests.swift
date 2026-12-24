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
        #expect(Self.section("claims").count == 13 && Self.section("outcomes").count == 7)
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
        #expect(V.obj(V.obj(answers["stopped"])["body"]) == RelayedSendTurn.ended("s1", RelayedSendTurn.stopped))
    }

    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func said(_ v: JSONValue?) -> RelayedSendTurn.Said {
        let o = V.obj(v)
        return .init(order: num(o["order"]).map { Int($0) }, saidAt: num(o["saidAt"]))
    }

    @Test("which start a Stop is for, what it does to it, and what becomes of one that waits")
    func stops() {
        #expect(Self.section("stopReaches").count == 7 && Self.section("stopPlan").count == 7 && Self.section("followStop").count == 10)
        for v in Self.section("stopReaches") {
            #expect(RelayedSendTurn.stopReaches(Self.said(v["stop"]), Self.said(v["start"])) == (v["want"] == .bool(true)), Self.note(v))
        }
        for v in Self.section("stopPlan") {
            guard let start = V.str(v["start"]).flatMap(RelayedSendTurn.Under.init(rawValue:)) else { Issue.record("no start"); continue }
            let plan = RelayedSendTurn.stopPlan(start, active: v["active"] != .bool(false))
            let want = V.obj(v["want"])
            #expect(plan.cancel == (want["cancel"] == .bool(true)), Self.note(v))
            #expect(plan.command.rawValue == V.str(want["command"]) && plan.say.rawValue == V.str(want["say"]), Self.note(v))
        }
        for v in Self.section("followStop") {
            let next = RelayedSendTurn.followStop(
                over: v["over"] == .bool(true), started: v["started"] == .bool(true), overAgo: Self.num(v["overAgo"]).map { $0 / 1000 },
                active: v["active"] == .bool(true), file: V.str(v["file"]).flatMap(RelayedSendTurn.Prints.init(rawValue:)),
                newer: v["newer"] == .bool(true))
            #expect(next.rawValue == V.str(v["want"]), Self.note(v))
        }
        // A printer that keeps refusing its Stop is not asked for ever.
        #expect(RelayedSendTurn.followStop(over: true, started: false, overAgo: 61, active: true, file: .ours, newer: false) == .drop)
    }

    @Test("a file's name and a printer's state are read as the desktop reads them")
    func names() throws {
        let js = try Parity.context(loading: ["printer-activity", "printer-poll-cache"])
        for name in ["a.gcode", "/gcodes/A.gcode", "x\\Y.gcode.3mf", " b.3mf ", ".gcode", "", "plate.g", "no-extension", "a.gcode.stl"] {
            #expect(RelayedSendTurn.fileStem(name) == js.evaluateScript("KhaytPollCache.fileStem(\(quoted(name)))")?.toString(), Comment(rawValue: name))
        }
        for state in ["IDLE", "PRINTING", "paused", "complete", "FINISHED", "Cancelled", "stopped", "stopping", "Preparing", "standby",
                      "error", "ATTENTION", "nonsense", "print_done", "Operational"] {
            let cls = js.evaluateScript("(KhaytPrinterActivity.machineStatus({printerApi:{}}, {state: \(quoted(state))}) || {}).cls || ''")?.toString()
            #expect(RelayedSendTurn.isActive(state) == !["idle", "finished"].contains(cls ?? ""), Comment(rawValue: state))
        }
        #expect(RelayedSendTurn.isActive(nil) && RelayedSendTurn.isActive(""))
    }
    private func quoted(_ s: String) -> String { String(decoding: (try? JSONEncoder().encode(s)) ?? Data(), as: UTF8.self) }
}

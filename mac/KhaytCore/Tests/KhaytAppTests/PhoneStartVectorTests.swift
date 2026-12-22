import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The rules this Mac shares with the desktop for a phone's Start, Resume and Stop,
/// against the files lib/ is held to: `late`, `lateAnswer` and `newPrint` in
/// cloud-printer-commands-vectors.json; `startActivity`, `bedChanged` and `lastLook`
/// in phone-printer-send-vectors.json.
@MainActor
@Suite(.serialized)
struct PhoneStartVectorTests {
    typealias Row = [String: JSONValue]

    static func section(_ file: String, _ name: String) throws -> [Row] {
        let here = URL(filePath: #filePath)
        let repo = (0..<5).reduce(here) { u, _ in u.deletingLastPathComponent() }
        let data = try Data(contentsOf: repo.appending(path: "test/fixtures/\(file).json"))
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let list)? = root[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func obj(_ v: JSONValue?) -> Row { if case .object(let o)? = v { return o }; return [:] }
    static func list(_ v: JSONValue?) -> [Row] {
        guard case .array(let l)? = v else { return [] }
        return l.map { obj($0) }
    }
    static func note(_ c: Row) -> Comment { Comment(rawValue: str(c["name"]) ?? str(c["why"]) ?? "?") }
    static let relay = "cloud-printer-commands-vectors"
    static let send = "phone-printer-send-vectors"

    @Test("late: when a relayed Start, Resume or Stop comes too late")
    func late() throws {
        let cases = try Self.section(Self.relay, "late")
        #expect(cases.count >= 26)
        for c in cases {
            func seconds(_ key: String) -> TimeInterval? { Self.num(c[key]).map { $0 / 1000 } }
            let word = try #require(Self.str(c["verb"]))
            let got: Bool
            if let said = seconds("saidAgo") {
                if word == "start" {
                    got = said > Shop.relayedStartMaxAge
                } else {
                    let verb = try #require(["pause": PrinterVerb.pause, "resume": .resume, "cancel": .cancel][word])
                    got = CloudPrinterCommands.controlIsStale(verb, saidAgo: said, changedAgo: seconds("changedAgo"),
                                                              commandAgo: seconds("commandAgo"), newPrintAgo: seconds("newPrintAgo"))
                }
            } else {
                got = word != "pause"   // not known when: late (`lateControl`, `relayedAt` distantPast)
            }
            #expect(JSONValue.bool(got) == c["expect"], Self.note(c))
        }
    }

    @Test("lateAnswer: the shape every phone can show")
    func lateAnswer() throws {
        let cases = try Self.section(Self.relay, "lateAnswer")
        #expect(!cases.isEmpty)
        for c in cases {
            guard let word = Self.str(c["verb"]), let verb = ["resume": PrinterVerb.resume, "cancel": .cancel, "stop": .cancel][word]
            else { continue }   // a start's own answer is `lastLook`'s and the route's
            #expect(JSONValue.object(CloudPrinterCommands.late(verb, Words())) == c["body"], Self.note(c))
        }
    }

    @Test("settledBy: another computer's answer that leaves nothing to do")
    func settledBy() throws {
        let cases = try Self.section(Self.relay, "settledBy")
        #expect(!cases.isEmpty)
        for c in cases {
            let verb = try #require(["pause": PrinterVerb.pause, "resume": .resume, "cancel": .cancel, "stop": .cancel][Self.str(c["verb"]) ?? ""])
            #expect(JSONValue.bool(CloudPrinterCommands.settled(verb, by: Self.obj(c["answer"]))) == c["expect"], Self.note(c))
        }
    }

    @Test("refusedKept: which refusals keep their sendId")
    func refusedKept() throws {
        let cases = try Self.section(Self.send, "refusedKept")
        #expect(!cases.isEmpty)
        for c in cases {
            let got = Shop.keepsRefused(start: c["start"] == .bool(true), reason: Self.str(c["reason"]) ?? "")
            #expect(JSONValue.bool(got) == c["kept"], Self.note(c))
        }
    }

    @Test("newPrint: whether a new print was seen to begin, and when")
    func newPrint() throws {
        let cases = try Self.section(Self.relay, "newPrint")
        #expect(cases.count >= 26)
        let t0 = Date(timeIntervalSince1970: 1_797_760_000)
        for c in cases {
            let gap = try #require(Self.num(c["gapMs"])) / 1000
            let rows = [Self.obj(c["before"])] + Self.list(c["between"]) + [Self.obj(c["after"])]
            var seen = PrinterNewPrint()
            var began: Date?
            for (i, r) in rows.enumerated() {
                let at = t0.addingTimeInterval(gap * Double(i) / Double(rows.count - 1))
                let own = Self.num(c["ownEndedAgo"]).map { t0.addingTimeInterval(gap - $0 / 1000) }
                let heard = PrinterNewPrint.Reading(state: Self.str(r["state"]) ?? "", filename: Self.str(r["filename"]) ?? "",
                                                    progress: Self.num(r["progress"]), progressSource: Self.str(r["progressSource"]),
                                                    type: Self.str(r["type"]) ?? Self.str(c["type"]) ?? "")
                began = seen.hear(heard, at: at, talkEnded: own) ?? began
            }
            let ago = began.map { (t0.addingTimeInterval(gap).timeIntervalSince($0) * 1000).rounded() }
            #expect(ago == Self.num(c["beganAgo"]), Self.note(c))
        }
    }

    @Test("startActivity: the clear must be later than what the printer last did")
    func startActivity() throws {
        let cases = try Self.section(Self.send, "startActivity")
        #expect(cases.count >= 10)
        for c in cases {
            let got = PhonePrinterSend.startGate(machine: Self.obj(c["machine"]), live: Self.obj(c["live"]), lastFinishedByMachine: [:])
            #expect(got == Self.str(c["expect"]), Self.note(c))
        }
    }

    @Test("bedChanged: when something may last have reached the bed")
    func bedChanged() async throws {
        let cases = try Self.section(Self.send, "bedChanged")
        #expect(!cases.isEmpty)
        let t0 = Date(timeIntervalSince1970: 1_797_760_000)
        for c in cases {
            let shop = await LanPhonePrinterSendTests.sampleShop()
            let m = try PhoneStartBedTests.loose()
            let every = try #require(Self.num(c["everyMs"])) / 1000
            var at = t0
            for (i, r) in Self.list(c["readings"]).enumerated() {
                at = t0.addingTimeInterval(every * Double(i))
                let heard = try PhoneStartBedTests.said(Self.str(r["state"]) ?? "", progress: Int(Self.num(r["progress"]) ?? 0))
                await shop.printers.record(m, heard, shop: shop, now: at)
            }
            let ago = shop.printers.bedChangedAt(m.id).map { (at.timeIntervalSince($0) * 1000).rounded() }
            #expect(ago == Self.num(c["changedAgo"]), Self.note(c))
        }
    }

    @Test("lastLook: a start refused right before the upload is a code")
    func lastLook() throws {
        let cases = try Self.section(Self.send, "lastLook")
        #expect(cases.count >= 4)
        let id = LanPhonePrinterSendTests.sendId
        for c in cases {
            let log = PhoneSendLog(memoryOnly: true, legacy: nil)
            log.put(id, .init(machineId: "M1", body: .init(sendId: id, jobId: "S-1", file: "f3", start: true),
                              who: LanPhonePrinterSendTests.me, state: "sending", at: Date()))
            log.finish(id, .startRefused(try #require(Self.str(c["why"]))))
            let said = log.entries[id]?.answer(id)
            for (k, v) in Self.obj(c["expect"]) { #expect(said?[k] == v, Self.note(c)) }
            #expect(said?["message"] == nil)
        }
    }
}

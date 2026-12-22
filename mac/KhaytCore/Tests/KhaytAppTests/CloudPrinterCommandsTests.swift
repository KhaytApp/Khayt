import Foundation
import CryptoKit
import Testing
import KhaytCore
@testable import KhaytApp

/// Which `cmd-printer` events a Mac runs: opened with the shop key, fresh,
/// a known verb, and once per command id, so a replayed event never stops a
/// second print.
@MainActor
struct CloudPrinterCommandsTests {
    static let dek = Data(repeating: 7, count: 32)
    static let now = Date(timeIntervalSince1970: 1_793_000_000)

    static func stamp(_ secondsAgo: TimeInterval) -> String {
        ShopEventPublisher.stamp(now.addingTimeInterval(-secondsAgo))
    }

    static func event(_ id: String, verb: String = "pause", machine: String = "M1",
                      ago: TimeInterval = 10, saidAgo: TimeInterval? = nil, kind: String = "cmd-printer",
                      key: Data = dek, by: CloudPrinterCommands.By? = .init(role: "operator", account: "acct-1"),
                      receivedAgo: TimeInterval? = nil) throws -> CloudPrinterCommands.Event {
        let payload: [String: JSONValue] = ["id": .string(id), "machineId": .string(machine),
                                            "verb": .string(verb), "at": .string(stamp(saidAgo ?? ago))]
        let blob = try SyncCrypto.seal(payload, dek: key)
        return .init(id: "ev-" + id, kind: kind, at: stamp(ago), ciphertext: blob, by: by,
                     receivedAt: receivedAgo.map { stamp($0) })
    }

    @Test("a fresh command runs, with stop meaning cancel")
    func fresh() throws {
        let run = CloudPrinterCommands.commands(
            [try Self.event("c1"), try Self.event("c2", verb: "stop", machine: "M2"), try Self.event("c3", verb: "resume")],
            dek: Self.dek, now: Self.now, handled: [])
        #expect(run.map(\.withoutSaid) == [.init(id: "c1", machineId: "M1", verb: .pause, role: "operator", account: "acct-1"),
                        .init(id: "c2", machineId: "M2", verb: .cancel, role: "operator", account: "acct-1"),
                        .init(id: "c3", machineId: "M1", verb: .resume, role: "operator", account: "acct-1")])
    }

    @Test("stale, from the future, or stamped stale by the phone: not run")
    func staleness() throws {
        let events = [try Self.event("old", ago: 121),
                      try Self.event("ahead", ago: -31),
                      try Self.event("phone-old", ago: 5, saidAgo: 600),
                      try Self.event("edge", ago: 119)]
        let run = CloudPrinterCommands.commands(events, dek: Self.dek, now: Self.now, handled: [])
        #expect(run.map(\.id) == ["edge"])
    }

    @Test("another computer's answer settles only a Resume, one that went or came too late; never a Stop or a Pause")
    func answeredElsewhere() throws {
        func result(_ id: String, _ more: [String: JSONValue]) throws -> CloudPrinterCommands.Event {
            let blob = try SyncCrypto.seal(more.merging(["id": .string(id)]) { a, _ in a }, dek: Self.dek)
            return .init(id: "r-" + id, kind: "cmd-result", at: Self.stamp(1), ciphertext: blob, by: nil, receivedAt: nil)
        }
        let told = CloudPrinterCommands.answers([try result("went", ["ok": .bool(true)]),
                                                 try result("late", CloudPrinterCommands.late(.resume, Words())),
                                                 try result("away", ["ok": .bool(false), "reason": .string("refused"), "why": .string("no-answer")]),
                                                 try Self.event("other")], dek: Self.dek)
        #expect(Set(told.keys) == ["went", "late", "away"])
        func settled(_ id: String, _ verb: PrinterVerb) -> Bool {
            (told[id] ?? []).contains { CloudPrinterCommands.settled(verb, by: $0) }
        }
        #expect(settled("went", .resume) && settled("late", .resume))
        #expect(!settled("away", .resume) && !settled("new", .resume))
        for verb in [PrinterVerb.pause, .cancel] {
            for id in ["went", "late", "away", "new"] { #expect(!settled(id, verb)) }
        }
    }

    @Test("once per id: already handled, or twice in one page, runs once")
    func dedupe() throws {
        let twice = [try Self.event("c1"), try Self.event("c1", verb: "stop")]
        #expect(CloudPrinterCommands.commands(twice, dek: Self.dek, now: Self.now, handled: []).map(\.id) == ["c1"])
        #expect(CloudPrinterCommands.commands([try Self.event("c1")], dek: Self.dek, now: Self.now,
                                              handled: ["c1"]).isEmpty)
    }

    @Test("another key, another kind, or an unknown verb: nothing")
    func refusals() throws {
        let events = [try Self.event("k", key: Data(repeating: 9, count: 32)),
                      try Self.event("r", kind: "cmd-result"),
                      try Self.event("p", kind: "print-finished"),
                      try Self.event("x", verb: "explode"),
                      CloudPrinterCommands.Event(id: "e", kind: "cmd-printer", at: Self.stamp(5), ciphertext: nil)]
        #expect(CloudPrinterCommands.commands(events, dek: Self.dek, now: Self.now, handled: []).isEmpty)
    }

    @Test("the ids already handled outlive a restart")
    @MainActor func handledSurvivesRestart() throws {
        let suite = "khayt.test.cloudcmd.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(["c1": Self.now.timeIntervalSince1970], forKey: CloudPrinterCommands.handledKey)
        let restarted = CloudPrinterCommands(defaults: defaults)
        #expect(Set(restarted.handled.keys) == ["c1"])
        #expect(CloudPrinterCommands.commands([try Self.event("c1", verb: "stop")], dek: Self.dek, now: Self.now,
                                              handled: Set(restarted.handled.keys)).isEmpty)
    }

    /// A files answer of `n` rows, each with a name gzip cannot fold into the one before.
    static func filesAnswer(_ n: Int) -> [String: JSONValue] {
        let rows: [JSONValue] = (0..<n).map { i in
            let h = SHA256.hash(data: Data("row-\(i)".utf8)).map { String(format: "%02x", $0) }.joined()
            return .object(["id": .string("f\(i)"), "name": .string("plate-\(h).gcode.3mf"),
                            "sendable": .bool(true), "findings": .array([])])
        }
        return ["ok": .bool(true), "files": .array(rows), "id": .string("c1"),
                "printer": .object(["state": .string("idle"), "mayStart": .bool(true), "why": .null])]
    }

    @Test("a files answer over the cloud's 3 KB keeps its rows from the top and says how many it left out (#3529)")
    func filesAnswerIsTrimmed() throws {
        let small = Self.filesAnswer(2)
        #expect(CloudPrinterCommands.fitting(small, dek: Self.dek) == small, "under the cap: sent whole")

        let big = Self.filesAnswer(80)
        #expect(!CloudPrinterCommands.fits(big, dek: Self.dek), "the fixture is over the cap")
        let cut = try #require(CloudPrinterCommands.fitting(big, dek: Self.dek))
        #expect(CloudPrinterCommands.fits(cut, dek: Self.dek))
        guard case .array(let kept)? = cut["files"], case .array(let all)? = big["files"],
              case .number(let left)? = cut["filesLeftOut"] else {
            Issue.record("no files, or no filesLeftOut")
            return
        }
        #expect(!kept.isEmpty && kept == Array(all.prefix(kept.count)), "rows from the top, in order")
        #expect(Int(left) == 80 - kept.count)
        #expect(cut["printer"] == big["printer"] && cut["id"] == big["id"], "the rest of the answer is kept")
        // As many as fit: one more row would not.
        var more = cut
        more["files"] = .array(Array(all.prefix(kept.count + 1)))
        more["filesLeftOut"] = .number(Double(80 - kept.count - 1))
        #expect(!CloudPrinterCommands.fits(more, dek: Self.dek))

        // One size however often it is sealed, whatever order its keys were put in:
        // `send` seals again, so an answer that fitted must still fit there.
        func size(_ p: [String: JSONValue]) throws -> Int {
            try ShopEventPublisher.wire.encode(try ShopEventPublisher.seal(p, dek: Self.dek)).count
        }
        let sizes = try Set((0..<60).map { i in
            var o = Dictionary<String, JSONValue>(minimumCapacity: 8 << (i % 6))
            for key in i % 2 == 0 ? cut.keys.sorted() : cut.keys.sorted().reversed() { o[key] = cut[key] }
            return try size(o)
        })
        #expect(sizes.count == 1, "\(sizes.sorted())")

        // Anything else too large is not sent at all.
        let other: [String: JSONValue] = ["ok": .bool(false), "reason": .string(String(repeating: "x", count: 1)),
                                          "note": .array(big["files"].map { [$0] } ?? [])]
        #expect(CloudPrinterCommands.fitting(other, dek: Self.dek) == nil)
    }
}

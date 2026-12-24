import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Pausing or stopping a print from the phone: the Mac's answer, said; and a
/// reply relayed through the cloud finds the command that asked.
@MainActor
final class PrinterControlTests: XCTestCase {
    override func setUp() async throws { L10n.setLanguage(.en) }
    override func tearDown() async throws { L10n.setLanguage(.system) }

    func testTheMacsRefusalsAreSaid() throws {
        func reply(_ json: String) throws -> PrinterReply { try JSONDecoder().decode(PrinterReply.self, from: Data(json.utf8)) }
        XCTAssertTrue(try reply(#"{"ok":true,"state":"paused"}"#).ok)
        XCTAssertEqual(try reply(#"{"ok":false,"reason":"refused","message":"Door open"}"#).sentence, "The printer said: Door open")
        XCTAssertEqual(try reply(#"{"ok":false,"reason":"device-key-required"}"#).sentence,
                       L10n.tr("printer.why.device"))
        XCTAssertEqual(PrinterReply.failed("something-new").sentence, L10n.tr("printer.why.unreachable"))
        // Late, or the printer changed since: said as that, not as a computer out of reach.
        XCTAssertEqual(try reply(#"{"ok":false,"reason":"stale"}"#).sentence, L10n.tr("printer.why.stale"))
        // As the computers send it: a phone from before `why` shows the message.
        let relayed = try reply(#"{"ok":false,"reason":"refused","why":"stale","message":"Der Drucker wurde NICHT gestoppt."}"#)
        XCTAssertEqual(relayed.sentence(for: .stop), L10n.tr("printer.why.stop_late"))
        XCTAssertEqual(relayed.sentence(for: .resume), L10n.tr("printer.why.stale"))
        // Any other refusal keeps the printer's own words.
        let own = try reply(#"{"ok":false,"reason":"refused","why":"other","message":"Door open"}"#)
        XCTAssertEqual(own.sentence(for: .stop), L10n.format("printer.refused", "Door open"))
    }

    func testAStopThatDidNotStopSaysSo() {
        let late = PrinterReply.failed("stale")
        XCTAssertTrue(late.sentence(for: .stop).hasPrefix("The printer was NOT stopped."))
        XCTAssertEqual(late.sentence(for: .resume), L10n.tr("printer.why.stale"))
        for reason in ["no-answer", "unreachable"] {
            let said = PrinterReply.failed(reason).sentence(for: .stop)
            XCTAssertEqual(said, L10n.tr("printer.why.stop_no_answer"))
            XCTAssertFalse(said.contains("NOT"), "it may have stopped")
            XCTAssertEqual(PrinterReply.failed(reason).sentence(for: .pause), PrinterReply.failed(reason).sentence)
        }
        // A Resume the printer never answered: this app's words, not "The printer said: ...".
        let silent = PrinterReply(ok: false, reason: "refused", message: "The printer did not answer.", why: "no-answer")
        XCTAssertEqual(silent.sentence(for: .resume), L10n.tr("printer.why.resume_no_answer"))
        XCTAssertEqual(PrinterReply.failed("role-scope").sentence(for: .stop), L10n.tr("printer.why.role"))
    }

    func testARelayedReplyFindsItsCommand() async throws {
        let dek = Data(repeating: 7, count: 32)
        let sealed = try SyncCrypto.seal(["id": .string("cmd-1"), "ok": .bool(true), "state": .string("paused")], dek: dek)
        let ct = try JSONEncoder().encode(sealed)
        let waiting = Task { await PrinterReplies.shared.wait(for: "cmd-1", seconds: 5) }
        await Task.yield()
        PrinterReplies.shared.receive(ct, dek: dek)
        let got = await waiting.value
        XCTAssertEqual(got, PrinterReply(ok: true, state: "paused"))
    }

    // MARK: Two computers answer one relayed send

    private let sendKey = Data(repeating: 7, count: 32)

    private func come(_ command: String, _ fields: [String: JSONValue]) throws {
        let sealed = try SyncCrypto.seal(fields.merging(["id": .string(command)]) { a, _ in a }, dek: sendKey)
        PrinterReplies.shared.receive(try JSONEncoder().encode(sealed), dek: sendKey)
    }

    private func first(_ command: String, for send: String, _ fields: [String: JSONValue]) async throws -> Data? {
        PrinterReplies.shared.openSend(send, command: command, seconds: 5)
        let waiting = Task { await PrinterReplies.shared.waitRaw(for: command, seconds: 5) }
        await Task.yield()
        try come(command, fields)
        return await waiting.value
    }

    private let busy: [String: JSONValue] = ["ok": .bool(false), "reason": .string("busy")]
    private let sendingNow: [String: JSONValue] = ["ok": .bool(true), "state": .string("sending")]

    func testAYesAfterBusyIsKeptForTheSameSend() async throws {
        let shown = try await first("cmd-s1", for: "send-1", busy)
        XCTAssertNotNil(shown, "busy is handed over at once")
        // Before the sheet asks for it, and once only.
        try come("cmd-s1", sendingNow)
        let better = await PrinterReplies.shared.betterAnswer(to: "send-1")
        XCTAssertEqual(better?.state, "sending")
        let twice = await PrinterReplies.shared.betterAnswer(to: "send-1")
        XCTAssertNil(twice)

        // While the sheet waits for it; another busy does not count.
        _ = try await first("cmd-s2", for: "send-2", busy)
        let waiting = Task { await PrinterReplies.shared.betterAnswer(to: "send-2") }
        await Task.yield()
        try come("cmd-s2", busy)
        try come("cmd-s2", sendingNow)
        let later = await waiting.value
        XCTAssertEqual(later?.state, "sending")
    }

    /// "Not claimed" carries `ok: true`: it is neither the better answer to a
    /// busy one, nor the end of the send when it comes first.
    func testNotClaimedLeavesTheSendOpen() async throws {
        let notClaimed: [String: JSONValue] = ["ok": .bool(true), "state": .string("failed"), "reason": .string("not-claimed")]
        for (n, one, two) in [(7, busy, notClaimed), (8, notClaimed, busy)] {
            _ = try await first("cmd-s\(n)", for: "send-\(n)", one)
            try come("cmd-s\(n)", two)
            try come("cmd-s\(n)", sendingNow)
            let better = await PrinterReplies.shared.betterAnswer(to: "send-\(n)")
            XCTAssertEqual(better?.state, "sending")
        }
    }

    /// A question how the send is doing waits past the computer that does not
    /// have it, and gives that answer only when no other comes.
    func testAStatusQuestionWaitsForTheComputerThatHasTheSend() async throws {
        func ask(_ id: String, _ seconds: Double) async -> Task<Data?, Never> {
            let t = Task { await PrinterReplies.shared.waitRaw(for: id, seconds: seconds, patient: true) }
            await Task.yield()
            return t
        }
        let two = await ask("cmd-q1", 5)
        try come("cmd-q1", busy)
        try come("cmd-q1", ["ok": .bool(true), "state": .string("sent")])
        let got = await two.value
        XCTAssertEqual(try JSONDecoder().decode(PrinterSend.Answer.self, from: XCTUnwrap(got)).state, "sent")

        let alone = await ask("cmd-q2", 0.1)
        try come("cmd-q2", busy)
        let only = await alone.value
        XCTAssertEqual(try JSONDecoder().decode(PrinterSend.Answer.self, from: XCTUnwrap(only)).reason, "busy")
    }

    func testNothingReplacesAYesOrAFinalRefusal() async throws {
        _ = try await first("cmd-s3", for: "send-3", sendingNow)
        try come("cmd-s3", busy)
        let none = await PrinterReplies.shared.betterAnswer(to: "send-3")
        XCTAssertNil(none)

        _ = try await first("cmd-s4", for: "send-4", ["ok": .bool(false), "reason": .string("start-refused"), "why": .string("bed-not-clear")])
        try come("cmd-s4", sendingNow)
        let final = await PrinterReplies.shared.betterAnswer(to: "send-4")
        XCTAssertNil(final, "the bed's refusal stays")
    }

    func testTheWaitForABetterAnswerEnds() async throws {
        _ = try await first("cmd-s5", for: "send-5", busy)
        let dropped = Task { await PrinterReplies.shared.betterAnswer(to: "send-5") }
        await Task.yield()
        dropped.cancel()
        let cancelled = await dropped.value
        XCTAssertNil(cancelled)

        PrinterReplies.shared.openSend("send-6", command: "cmd-s6", seconds: 0.05)
        let over = await PrinterReplies.shared.betterAnswer(to: "send-6")
        XCTAssertNil(over)
    }

    /// Which roads a command took, in order.
    private func roads(_ verb: PrinterVerb, inReach: Bool = true, cloud: Bool = true, there: Bool = true,
                       ages: [Double] = [], lan: PrinterRoads.Lan, second: PrinterReply = PrinterReply(ok: true, state: "cloud")) async -> (took: [String], reply: PrinterReply) {
        var took: [String] = [], ages = ages
        let reply = await PrinterRoads.run(verb, macInReach: inReach, hasCloud: cloud,
                                           age: { .seconds(ages.isEmpty ? 1 : ages.removeFirst()) },
                                           answersSoon: { took.append("ask"); return there },
                                           lan: { took.append("lan"); return lan },
                                           cloud: { took.append("cloud"); return second })
        return (took, reply)
    }

    func testAStopGoesThroughTheCloudAsSoonAsTheMacIsNotThere() async {
        let done = PrinterRoads.Lan.answered(PrinterReply(ok: true, state: "stopped"))
        for verb in PrinterVerb.allCases {
            let there = await roads(verb, lan: done)
            XCTAssertEqual(there.took, ["ask", "lan"])
            XCTAssertEqual(there.reply.state, "stopped")
            let gone = await roads(verb, there: false, lan: done)
            XCTAssertEqual(gone.took, ["ask", "cloud"], "no waiting on a Mac that is not there")
            let away = await roads(verb, inReach: false, lan: done)
            XCTAssertEqual(away.took, ["cloud"])
            // No cloud, no other way: sent at once.
            let only = await roads(verb, cloud: false, there: false, lan: done)
            XCTAssertEqual(only.took, ["lan"])
            let unheard = await roads(verb, lan: .notDone)
            XCTAssertEqual(unheard.took, ["ask", "lan", "cloud"])
        }
        // The Mac's own no is the answer.
        let no = await roads(.stop, lan: .answered(.failed("role-scope")))
        XCTAssertEqual(no.took, ["ask", "lan"])
    }

    func testOnlyAStopOrPauseThatMayHaveArrivedGoesTwice() async {
        for verb in [PrinterVerb.stop, .pause] {
            let twice = await roads(verb, lan: .lost)
            XCTAssertEqual(twice.took, ["ask", "lan", "cloud"])
        }
        let once = await roads(.resume, lan: .lost)
        XCTAssertEqual(once.took, ["ask", "lan"], "a second Resume could undo a pause made since")
        XCTAssertEqual(once.reply.reason, "no-answer")
        let alone = await roads(.stop, cloud: false, lan: .lost)
        XCTAssertEqual(alone.reply.reason, "no-answer")
        XCTAssertEqual(PrinterRoads.failed(KhaytAPIError.transport(URLError(.timedOut))), .lost)
        XCTAssertEqual(PrinterRoads.failed(KhaytAPIError.transport(URLError(.networkConnectionLost))), .lost)
        XCTAssertEqual(PrinterRoads.failed(KhaytAPIError.transport(URLError(.cannotConnectToHost))), .notDone)
        XCTAssertEqual(PrinterRoads.failed(KhaytAPIError.unauthorized), .notDone)
    }

    /// The Mac was slower than the question and the cloud brought nothing: a
    /// Stop must not be left untried on the Wi-Fi.
    func testAStopTriesASlowMacWhenTheCloudBringsNothing() async {
        let stopped = PrinterRoads.Lan.answered(PrinterReply(ok: true, state: "stopped"))
        for reason in ["unreachable", "no-answer"] {
            for verb in [PrinterVerb.stop, .pause] {
                let slow = await roads(verb, there: false, lan: stopped, second: .failed(reason))
                XCTAssertEqual(slow.took, ["ask", "cloud", "lan"], "\(verb) \(reason)")
                XCTAssertEqual(slow.reply.state, "stopped")
                // The cloud's may have been done: only a yes, or nothing printing, is news.
                let no = await roads(verb, there: false, lan: .answered(.failed("busy")), second: .failed(reason))
                XCTAssertEqual(no.reply, .failed("no-answer"))
                let idle = await roads(verb, there: false, lan: .answered(.failed("no-job")), second: .failed(reason))
                XCTAssertEqual(idle.reply.reason, "no-job")
                let lost = await roads(verb, there: false, lan: .lost, second: .failed(reason))
                XCTAssertEqual(lost.reply, .failed("no-answer"))
                let gone = await roads(verb, there: false, lan: .notDone, second: .failed(reason))
                XCTAssertEqual(gone.reply, .failed(reason))
                let away = await roads(verb, inReach: false, lan: stopped, second: .failed(reason))
                XCTAssertEqual(away.took, ["cloud"], "off the Wi-Fi there is nothing to try")
            }
            let resume = await roads(.resume, there: false, lan: stopped, second: .failed(reason))
            XCTAssertEqual(resume.took, ["ask", "cloud"], "never a second Resume")
        }
        // The Mac heard it through the cloud and said no: that is the answer.
        let heard = await roads(.stop, there: false, lan: stopped, second: .failed("busy"))
        XCTAssertEqual(heard.took, ["ask", "cloud"])
        XCTAssertEqual(heard.reply.reason, "busy")
    }

    /// The phone slept while it waited: what prints by then is another print.
    func testACommandHeldUpOnThePhoneIsNotSentLate() async {
        let done = PrinterRoads.Lan.answered(PrinterReply(ok: true))
        for verb in PrinterVerb.allCases {
            let asleep = await roads(verb, ages: [7200], lan: done)
            XCTAssertEqual(asleep.took, ["ask"], "\(verb)")
            XCTAssertEqual(asleep.reply, .failed("no-answer"))
        }
        let later = await roads(.stop, there: false, ages: [3, 7200], lan: done, second: .failed("no-answer"))
        XCTAssertEqual(later.took, ["ask", "cloud"])
    }

    /// The first Stop's answer was lost: the second one's refusal is not news
    /// about the printer.
    func testARefusedSecondStopIsNotToldAsNotStopped() async {
        for verb in [PrinterVerb.stop, .pause] {
            for no in [PrinterReply(ok: false, reason: "refused", message: "too late"), .failed("stale"), .failed("busy"),
                       .failed("unreachable"), .failed("read-only"), .failed("no-answer")] {
                let lost = await roads(verb, lan: .lost, second: no)
                XCTAssertEqual(lost.reply, .failed("no-answer"), "\(verb) \(no)")
                // Never heard the first time: the refusal is the answer.
                let unheard = await roads(verb, lan: .notDone, second: no)
                XCTAssertEqual(unheard.reply, no)
                let away = await roads(verb, inReach: false, lan: .lost, second: no)
                XCTAssertEqual(away.reply, no)
            }
            let idle = await roads(verb, lan: .lost, second: .failed("no-job"))
            XCTAssertEqual(idle.reply.reason, "no-job")
            let done = await roads(verb, lan: .lost)
            XCTAssertTrue(done.reply.ok)
        }
    }

    /// A road held until the test lets it answer; cancelling it lets go too.
    @MainActor private final class Road<Answer: Sendable> {
        private(set) var asked = 0, cancelled = false
        private var held: CheckedContinuation<Answer, Never>?
        private var early: Answer?
        private let whenCancelled: Answer
        init(whenCancelled: Answer) { self.whenCancelled = whenCancelled }
        func go() async -> Answer {
            asked += 1
            if let early { return early }
            return await withTaskCancellationHandler {
                await withCheckedContinuation { held = $0 }
            } onCancel: {
                Task { @MainActor in self.cancelled = true; self.answer(self.whenCancelled) }
            }
        }
        func answer(_ a: Answer) {
            if let held { self.held = nil; held.resume(returning: a) } else { early = a }
        }
    }

    @MainActor private struct Stop {
        let wifi = Road<PrinterRoads.Lan>(whenCancelled: .lost)
        let relay = Road<PrinterReply>(whenCancelled: .failed("no-answer"))
        let headStart = Road<Bool>(whenCancelled: true)
        func tap(age: Duration = .seconds(1)) -> Task<PrinterReply, Never> {
            let stop = Task { @MainActor in
                await PrinterRoads.stop(age: { age }, headStart: { _ = await headStart.go() },
                                        lan: { await wifi.go() }, cloud: { await relay.go() })
            }
            // A way nobody answers fails the test rather than leaving it waiting.
            Task { try? await Task.sleep(for: .seconds(5)); stop.cancel() }
            return stop
        }
    }

    /// Lets the tasks on the main actor run until `done`.
    @MainActor private func settle(_ what: String, _ done: () -> Bool) async {
        for _ in 0..<2000 where !done() { await Task.yield() }
        XCTAssertTrue(done(), what)
    }

    /// A slow Mac and a slow cloud: the Stop is out both ways, and whichever
    /// says "done" first is the answer. It waited up to 45 s for the cloud.
    @MainActor func testAStopIsOutBothWaysAndTheFirstDoneWins() async {
        let stopped = PrinterReply(ok: true, state: "stopped")
        for wifiWins in [true, false] {
            for news in [stopped, .failed("no-job")] {
                let s = Stop(), tap = s.tap()
                await settle("the Wi-Fi at the tap") { s.wifi.asked == 1 && s.headStart.asked == 1 }
                XCTAssertEqual(s.relay.asked, 0, "the Wi-Fi goes first")
                s.headStart.answer(true)
                await settle("then the cloud as well") { s.relay.asked == 1 }
                XCTAssertFalse(s.wifi.cancelled, "the Wi-Fi stays out")
                if wifiWins { s.wifi.answer(.answered(news)) } else { s.relay.answer(news) }
                let reply = await tap.value
                XCTAssertEqual(reply, news)
                if !wifiWins { await settle("a Wi-Fi Stop landing later could stop the next print") { s.wifi.cancelled } }
            }
        }
    }

    @MainActor func testAStopTheMacAnswersAtOnceNeverReachesTheCloud() async {
        for reply in [PrinterReply(ok: true, state: "stopped"), .failed("role-scope"), .failed("no-job")] {
            let s = Stop(), tap = s.tap()
            s.wifi.answer(.answered(reply))
            let got = await tap.value
            XCTAssertEqual(got, reply)
            XCTAssertEqual(s.relay.asked, 0)
        }
    }

    /// The Wi-Fi failed at once: the cloud does not wait for the 3 s.
    @MainActor func testAStopTheWiFiCannotCarryGoesOnAtOnce() async {
        for outcome in [PrinterRoads.Lan.notDone, .lost] {
            let s = Stop(), tap = s.tap()
            s.wifi.answer(outcome)
            await settle("\(outcome)") { s.relay.asked == 1 }
            s.relay.answer(.failed("busy"))
            let got = await tap.value
            XCTAssertEqual(got.reason, outcome == .lost ? "no-answer" : "busy")
        }
    }

    /// A stray 404 at the Mac's address ended the Stop with the cloud never asked.
    @MainActor func testAStopPastAStray404StillGoesThroughTheCloud() async {
        for second in [PrinterReply(ok: true, state: "stopped"), .failed("busy"), .failed("no-answer")] {
            let s = Stop(), tap = s.tap()
            s.wifi.answer(.answered(.failed("not-offered")))
            // A cloud never asked fails here rather than leaving the test waiting.
            await settle("the cloud has its try") { s.relay.asked == 1 }
            s.relay.answer(second)
            let got = await tap.value
            XCTAssertEqual(got, second)
        }
    }

    /// One no does not end it while the other may still stop the printer.
    @MainActor func testANoWaitsForTheOtherWay() async {
        for (second, said) in [(PrinterReply(ok: true, state: "stopped"), nil), (.failed("busy"), "role-scope"),
                               (.failed("no-answer"), "no-answer"), (.failed("unreachable"), "no-answer")] as [(PrinterReply, String?)] {
            for wifiFirst in [true, false] where wifiFirst || !second.ok {
                let s = Stop(), tap = s.tap()
                await settle("out") { s.headStart.asked == 1 }
                s.headStart.answer(true)
                await settle("both") { s.relay.asked == 1 }
                if wifiFirst { s.wifi.answer(.answered(.failed("role-scope"))); await Task.yield(); s.relay.answer(second) }
                else { s.relay.answer(second); await Task.yield(); s.wifi.answer(.answered(.failed("role-scope"))) }
                let got = await tap.value
                XCTAssertEqual(got.ok, second.ok)
                XCTAssertEqual(got.reason, said)
            }
        }
    }

    /// Slept through the 3 s: nothing is relayed for a print of hours ago.
    @MainActor func testAStopSleptThroughIsNotRelayed() async {
        let s = Stop(), tap = s.tap(age: .seconds(7200))
        await settle("out") { s.headStart.asked == 1 }
        s.headStart.answer(true)
        s.wifi.answer(.lost)
        let got = await tap.value
        XCTAssertEqual(got, .failed("no-answer"))
        XCTAssertEqual(s.relay.asked, 0)
    }

    func testNoAnswerIsSaidAsSuch() async {
        let got = await PrinterReplies.shared.wait(for: "cmd-none", seconds: 0.1)
        XCTAssertEqual(got.reason, "no-answer")
    }
}

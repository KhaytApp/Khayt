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

    func testNoAnswerIsSaidAsSuch() async {
        let got = await PrinterReplies.shared.wait(for: "cmd-none", seconds: 0.1)
        XCTAssertEqual(got.reason, "no-answer")
    }
}

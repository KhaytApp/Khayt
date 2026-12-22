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

    func testNoAnswerIsSaidAsSuch() async {
        let got = await PrinterReplies.shared.wait(for: "cmd-none", seconds: 0.1)
        XCTAssertEqual(got.reason, "no-answer")
    }
}

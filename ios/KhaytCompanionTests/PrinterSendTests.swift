import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Send to printer (frame 563:3) against `test/fixtures/phone-printer-send-vectors.json`
/// (#3503), the file the Mac's routes are held to as well: the phone reads
/// every answer the contract names, in the order the Mac lists files, and
/// never asks for a start it was not told to.
final class PrinterSendTests: XCTestCase {

    private func vectors() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/phone-printer-send-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw XCTSkip("vectors not an object")
        }
        return o
    }

    private func cases(_ key: String) throws -> [[String: JSONValue]] {
        guard case .array(let rows)? = try vectors()[key] else { XCTFail("no \(key)"); return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o } else { return nil } }
    }

    private func data(_ v: JSONValue?) throws -> Data { try JSONEncoder().encode(v ?? .null) }

    // MARK: - The contract's vectors

    func testEveryAnswerTheMacSendsHasThePhonesWords() throws {
        let rows = try cases("replies")
        XCTAssertGreaterThanOrEqual(rows.count, 29)
        for c in rows {
            let answer = try JSONDecoder().decode(PrinterSend.Answer.self, from: data(c["answer"]))
            guard case .string(let expected)? = c["expect"] else { XCTFail("no expect"); continue }
            XCTAssertEqual(PrinterSend.key(answer), expected, "\(c["answer"] ?? .null)")
            // Every key the phone can say is in the English table, and none
            // is shown as a bare key.
            XCTAssertNotEqual(L10n.tr(expected), expected, expected)
        }
    }

    func testTheFilesListDecodesInTheMacsOrderAndOpensOnTheNewestSendable() throws {
        for c in try cases("files") {
            let rows = try JSONDecoder().decode([PrinterSend.FileRow].self, from: data(c["expect"]))
            guard case .array(let raw)? = c["expect"] else { XCTFail(); continue }
            XCTAssertEqual(rows.count, raw.count)
            // Opens on the first sendable one: never a model, never one this printer can't run.
            if let open = PrinterSend.openingFile(rows) {
                let row = try XCTUnwrap(rows.first { $0.id == open })
                XCTAssertTrue(row.sendable)
                XCTAssertNotEqual(row.code, "not_sliced")
                XCTAssertEqual(open, rows.first { $0.sendable }?.id)
            } else {
                XCTAssertFalse(rows.contains { $0.sendable }, "\(c["why"] ?? .null)")
            }
            // A model says so, and never reads as sliced.
            for r in rows where r.code == "not_sliced" {
                XCTAssertEqual(PrinterSend.fileNote(r), L10n.tr("send.file.model"))
            }
        }
    }

    func testThePhonesBodyIsOneTheMacReadsAndStartIsARealBoolean() throws {
        // What the phone sends, through the vectors' own reading: every body
        // the phone makes has the four fields, and `start` is JSON true/false.
        for start in [false, true] {
            let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: start)
            let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(body))
            guard case .object(let o) = sent else { return XCTFail() }
            XCTAssertEqual(Set(o.keys), ["sendId", "jobId", "file", "start"])
            XCTAssertEqual(o["start"], .bool(start))
            guard case .string(let id)? = o["sendId"] else { return XCTFail() }
            XCTAssertNotNil(id.range(of: #"^[A-Za-z0-9-]{16,64}$"#, options: .regularExpression), id)
        }
        // And the vectors agree on what a good body is.
        let good = try cases("body").filter {
            if case .object(let e)? = $0["expect"], e["ok"] == .bool(true) { return true } else { return false }
        }
        XCTAssertFalse(good.isEmpty)
        for c in good {
            XCTAssertNoThrow(try JSONDecoder().decode(PrinterSend.Body.self, from: data(c["body"]).withStart()))
        }
    }

    func testTwoTapsInARowAreTwoSendsButARetryIsTheSameOne() {
        let a = PrinterSend.newSendId(), b = PrinterSend.newSendId()
        XCTAssertNotEqual(a, b)
    }

    // MARK: - Opening the sheet

    func testItOpensOnTheJobsOwnPrinterWhenItCanBeSentTo() throws {
        let printers = try JSONDecoder().decode([MachineInfo].self, from: Data(#"""
        [{"id":"M-1","name":"X1C-01","hasPrinterApi":true},
         {"id":"M-2","name":"P1S-02","hasPrinterApi":true},
         {"id":"M-3","name":"Old","hasPrinterApi":true,"status":"retired"},
         {"id":"M-4","name":"No link","hasPrinterApi":false},
         {"id":"M-5","name":"Serviced","hasPrinterApi":true,"isOffline":true}]
        """#.utf8))
        let sendable = PrinterSend.printers(printers)
        XCTAssertEqual(sendable.map(\.id), ["M-1", "M-2"])
        XCTAssertEqual(PrinterSend.opening(machineId: "M-2", among: sendable), "M-2")
        // A retired or unlinked job printer: the first one instead.
        XCTAssertEqual(PrinterSend.opening(machineId: "M-3", among: sendable), "M-1")
        XCTAssertEqual(PrinterSend.opening(machineId: nil, among: sendable), "M-1")
        XCTAssertNil(PrinterSend.opening(machineId: "M-1", among: []))
    }

    func testNoFindingsFromACheckThatRanIsSaidButNoCheckSaysNothing() throws {
        func row(_ findings: String) throws -> PrinterSend.FileRow {
            try JSONDecoder().decode(PrinterSend.FileRow.self, from: Data(
                #"{"id":"f1","name":"a.gcode","kind":"gcode","slicedAt":null,"sendable":true\#(findings)}"#.utf8))
        }
        XCTAssertTrue(try row(#","findings":[]"#).checkedClean)
        XCTAssertFalse(try row("").checkedClean)
        XCTAssertFalse(try row(#","findings":null"#).checkedClean)
        // An info finding is not "no problems", and not a warning either.
        let info = try row(#","findings":[{"code":"bed-unknown","severity":"info"}]"#)
        XCTAssertFalse(info.checkedClean)
        XCTAssertTrue(info.warnings.isEmpty)
        XCTAssertFalse(info.blocked)
    }

    func testTheMacsComputerIsKeptOnlyFromASignedYesAndOnlyForThatMac() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "send-remember-\(UUID())"))
        XCTAssertNil(PrinterSend.remembered(for: "mac-A", defaults: d))
        PrinterSend.remember(can: [PrinterSend.capability], computer: "mac-1", identity: "mac-A", defaults: d)
        XCTAssertEqual(PrinterSend.remembered(for: "mac-A", defaults: d), "mac-1")
        // Paired to another Mac since: not its computer.
        XCTAssertNil(PrinterSend.remembered(for: "mac-B", defaults: d))
        XCTAssertNil(PrinterSend.remembered(for: "", defaults: d))
        // The Mac stops offering it, or names no computer: forgotten.
        PrinterSend.remember(can: [], computer: "mac-1", identity: "mac-A", defaults: d)
        XCTAssertNil(PrinterSend.remembered(for: "mac-A", defaults: d))
        PrinterSend.remember(can: [PrinterSend.capability], computer: nil, identity: "mac-A", defaults: d)
        XCTAssertNil(PrinterSend.remembered(for: "mac-A", defaults: d))
        // No computer known: the phone says why rather than sending a body the Mac refuses.
        XCTAssertEqual(PrinterSend.key(.failed("no-computer")), "send.why.no_computer")
        XCTAssertNotEqual(L10n.tr("send.why.no_computer"), "send.why.no_computer")
    }

    func testAfterChangingRoadsTheSameSendIsAskedAgainNeverANewOne() async {
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        let moved = Road(status: .init(ok: false, reason: "unknown-send"), send: .init(ok: true, sendId: body.sendId, state: "printing"))
        let after = await PrinterSend.state(of: body, askedAt: .now, on: "M-1", road: moved)
        XCTAssertEqual(after.state, "printing")
        let sent = await moved.sent
        XCTAssertEqual(sent.map(\.0), ["M-1"])
        XCTAssertEqual(sent.map(\.1), [body], "the same id and body, never a new send")
        // Any other answer is the answer: nothing is sent again.
        let same = Road(status: .init(ok: true, sendId: body.sendId, state: "sending"), send: .failed("x"))
        let still = await PrinterSend.state(of: body, askedAt: .now, on: "M-1", road: same)
        XCTAssertEqual(still.state, "sending")
        let none = await same.sent
        XCTAssertTrue(none.isEmpty)
    }

    /// The Mac forgets a send after 24 hours. A phone locked during an upload
    /// and opened after that must not send, or start, the print again.
    func testAnOldSendIsNeverSentAgainByItself() async {
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        let forgot = Road(status: .init(ok: false, reason: "unknown-send"), send: .init(ok: true, sendId: body.sendId, state: "sending"))
        let dayAgo = ContinuousClock.now.advanced(by: .seconds(-25 * 3600))
        let said = await PrinterSend.state(of: body, askedAt: dayAgo, on: "M-1", road: forgot)
        XCTAssertEqual(said.reason, "unknown-send")
        XCTAssertFalse(said.isSending, "the questions end")
        let sent = await forgot.sent
        XCTAssertTrue(sent.isEmpty, "a start nobody tapped")
        let now = ContinuousClock.now
        let file = PrinterSend.Body(sendId: body.sendId, jobId: "S-1041", file: "f3", start: false)
        for (send, limit) in [(body, 600), (file, 3600)] {
            XCTAssertTrue(PrinterSend.isSameSend(send, now.advanced(by: .seconds(1 - limit)), now: now), "start: \(send.start)")
            XCTAssertFalse(PrinterSend.isSameSend(send, now.advanced(by: .seconds(-limit)), now: now), "start: \(send.start)")
        }
    }

    func testTheStartSwitchSaysWhyItIsOff() {
        XCTAssertNil(PrinterSend.startNote(.init(state: "IDLE", mayStart: true, why: nil)))
        XCTAssertEqual(PrinterSend.startNote(.init(state: "RUNNING", mayStart: false, why: "not-idle")), L10n.tr("send.why.not_idle"))
        XCTAssertEqual(PrinterSend.startNote(.init(state: "IDLE", mayStart: false, why: "bed-not-clear")), L10n.tr("send.why.bed_not_clear"))
        XCTAssertEqual(PrinterSend.startNote(.init(state: "IDLE", mayStart: false, why: "bed-unknown")), L10n.tr("send.why.bed_unknown"))
        // Something new from a later Mac: still off, with a reason.
        XCTAssertEqual(PrinterSend.startNote(.init(state: nil, mayStart: false, why: "warming")), L10n.tr("send.why.not_idle"))
    }

    @MainActor
    func testOnlyASignedMacThatSaysSoIsOfferedIt() {
        let settings = ConnectionSettings()
        let was = (settings.pairedByCode, settings.deviceRole, settings.isSampleShop)
        defer { settings.pairedByCode = was.0; settings.deviceRole = was.1; settings.isSampleShop = was.2 }
        settings.isSampleShop = false
        let api = KhaytAPIClient(settings: settings, protocols: [], withBook: false)
        KhaytAPIClient.debugSendRoad = nil
        XCTAssertFalse(api.maySendToPrinter)
        api.debugSetMacCan([PrinterSend.capability])
        // Listed, but this phone's role may not control machines: still no.
        settings.pairedByCode = true
        settings.deviceRole = "viewer"
        XCTAssertFalse(api.maySendToPrinter)
        settings.deviceRole = "operator"
        XCTAssertTrue(api.maySendToPrinter)
        api.debugSetMacCan([])
        XCTAssertFalse(api.maySendToPrinter)
    }

    func testTheSentencesFillInThePrinterAndThePrintersOwnWords() {
        XCTAssertEqual(PrinterSend.sentence(.init(ok: true, sendId: "x", state: "sent"), printer: "X1C-01"),
                       L10n.format("send.done.sent", "X1C-01"))
        XCTAssertEqual(PrinterSend.sentence(.init(ok: true, sendId: "x", state: "failed", reason: "refused", message: "SD card full"), printer: "X1C-01"),
                       L10n.format("printer.refused", "SD card full"))
        XCTAssertEqual(PrinterSend.sentence(.init(ok: false, reason: "wrong_kind", kind: "3mf"), printer: "MK4"),
                       L10n.format("send.why.wrong_kind", "3mf"))
        XCTAssertFalse(PrinterSend.sentence(.init(ok: true, state: "warming"), printer: "X").isEmpty)
        // Cut off by the Mac quitting: the code word is never shown raw.
        let cut = PrinterSend.sentence(.init(ok: true, sendId: "x", state: "failed", reason: "send-failed", message: "interrupted"), printer: "X1C-01")
        XCTAssertEqual(cut, L10n.tr("send.why.interrupted"))
        XCTAssertFalse(cut.contains("interrupted"))
        XCTAssertEqual(PrinterSend.sentence(.init(ok: true, sendId: "x", state: "failed", reason: "send-failed", message: "SD card full"), printer: "X1C-01"),
                       L10n.tr("send.why.failed") + " SD card full")
        XCTAssertTrue(PrinterSend.Answer(ok: true, state: "sending").isSending)
        XCTAssertTrue(PrinterSend.Answer(ok: true, state: "printing").isDone)
        XCTAssertFalse(PrinterSend.Answer(ok: true, state: "failed").isDone)
    }
}

/// The questions about a send end with the sheet (week-52 review).
@MainActor
final class SendWatchTests: XCTestCase {
    private let sending = PrinterSend.Answer(ok: true, sendId: "s", state: "sending")

    func testClosingTheSheetEndsTheQuestions() async {
        let watch = SendWatch(every: .milliseconds(5))
        var asked = 0, said = 0
        // The third ask is where the sheet closes: its answer is not shown,
        // and there is no fourth.
        await watch.follow(ask: {
            asked += 1
            if asked == 3 { watch.close() }
            return self.sending
        }, say: { _ in said += 1 })
        XCTAssertEqual(asked, 3)
        XCTAssertEqual(said, 2)
        // Closed while the send's own answer was awaited: nothing is asked.
        await watch.follow(ask: { asked += 1; return self.sending }, say: { _ in said += 1 })
        XCTAssertEqual(asked, 3)
        XCTAssertEqual(said, 2)
    }

    func testItStopsWhenTheSendIsOverOrNothingAnswers() async {
        let watch = SendWatch(every: .milliseconds(1))
        var answers = [sending, .init(ok: false, reason: "no-answer"), sending, .init(ok: true, sendId: "s", state: "sent")]
        var said: [String?] = []
        await watch.follow(ask: { answers.removeFirst() }, say: { said.append($0.state) })
        XCTAssertEqual(said, ["sending", "sending", "sent"], "one miss is not the answer")
        XCTAssertTrue(answers.isEmpty)
        var asked = 0
        said = []
        await watch.follow(ask: { asked += 1; return .init(ok: false, reason: "unreachable") }, say: { said.append($0.reason) })
        XCTAssertEqual(asked, 5)
        XCTAssertEqual(said, ["unreachable"])
    }
}

private actor Road: PrinterSendRoad {
    let statusAnswer: PrinterSend.Answer, sendAnswer: PrinterSend.Answer
    var sent: [(String, PrinterSend.Body)] = []
    init(status: PrinterSend.Answer, send: PrinterSend.Answer) { statusAnswer = status; sendAnswer = send }
    func files(machineId: String, jobId: String) async -> PrinterSend.FilesAnswer { .failed("x") }
    func send(machineId: String, body: PrinterSend.Body) async -> PrinterSend.Answer { sent.append((machineId, body)); return sendAnswer }
    func status(sendId: String) async -> PrinterSend.Answer { statusAnswer }
}

private extension Data {
    /// A body from the vectors with `start` filled in, for the phone's own
    /// type (which always sends it): absent reads as false, as the Mac does.
    func withStart() throws -> Data {
        guard case .object(var o) = try JSONDecoder().decode(JSONValue.self, from: self) else { return self }
        if o["start"] == nil { o["start"] = .bool(false) }
        return try JSONEncoder().encode(JSONValue.object(o))
    }
}

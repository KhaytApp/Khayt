import XCTest
@testable import KhaytCompanion

/// "Bed is clear" and refused starts in the Send to printer sheet, by what
/// reaches the shop's computer and what the sheet then shows (review of Dec 22,
/// `ios-bed-is-clear.md`).
@MainActor
final class SendSheetBedTests: XCTestCase {

    /// The shop's computer: what it was asked, and what it answers.
    private actor Computer: PrinterSendRoad {
        var printer = PrinterSend.PrinterNow(state: "IDLE", mayStart: false, why: "bed-not-clear")
        var said = PrinterSend.Answer(ok: true, sendId: "x", state: "sent")
        private(set) var listed: [String] = []
        private(set) var sent: [PrinterSend.Body] = []
        private(set) var cleared: [String] = []
        /// Files asked for this printer wait until `release`.
        private var held: String?
        private var waiting: CheckedContinuation<Void, Never>?

        func set(_ p: PrinterSend.PrinterNow) { printer = p }
        func answer(_ a: PrinterSend.Answer) { said = a }
        func hold(_ machineId: String) { held = machineId }
        func release() { held = nil; waiting?.resume(); waiting = nil }
        var isHolding: Bool { waiting != nil }
        func clear(_ id: String) { cleared.append(id); printer = .init(state: "IDLE", mayStart: true, why: nil) }

        func files(machineId: String, jobId: String) async -> PrinterSend.FilesAnswer {
            listed.append(machineId)
            let now = printer
            if held == machineId { await withCheckedContinuation { waiting = $0 } }
            let rows = ["f3", "f1"].map {
                PrinterSend.FileRow(id: $0, name: $0, kind: "gcode", slicedAt: nil, sendable: true, code: nil, findings: nil)
            }
            return .init(ok: true, files: rows, printer: now, reason: nil)
        }
        func send(machineId: String, body: PrinterSend.Body, askedAt: ContinuousClock.Instant) async -> PrinterSend.Answer {
            sent.append(body)
            return said
        }
        func status(sendId: String) async -> PrinterSend.Answer { polled.isEmpty ? said : polled.removeFirst() }

        /// Answers to the questions after a send, in order, before `said`.
        private var polled: [PrinterSend.Answer] = []
        func poll(_ a: [PrinterSend.Answer]) { polled = a }
        /// Another computer's later yes, by send.
        private var hoping: [String: CheckedContinuation<PrinterSend.Answer?, Never>] = [:]
        func better(sendId: String) async -> PrinterSend.Answer? { await withCheckedContinuation { hoping[sendId] = $0 } }
        func hopes(_ id: String) -> Bool { hoping[id] != nil }
        func yes(_ a: PrinterSend.Answer?, to id: String) { hoping.removeValue(forKey: id)?.resume(returning: a) }
    }

    private func until(_ what: () async -> Bool) async {
        for _ in 0..<400 { if await what() { return }; try? await Task.sleep(for: .milliseconds(5)) }
        XCTFail("it never came")
    }

    // MARK: Two computers answer one send

    /// Busy shows at once, with Try again; the other computer's "sending"
    /// then replaces it and is followed to its end.
    func testBusyIsReplacedByTheComputerThatSends() async throws {
        let model = await opened()
        await computer.answer(.failed("busy"))
        await send(model, start: false)
        XCTAssertEqual(model.result?.reason, "busy")
        XCTAssertFalse(model.sending, "no extra waiting")
        XCTAssertTrue(SendSheetModel.mayGoAgain(try XCTUnwrap(model.result)))
        let id = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(id) }

        await computer.answer(.init(ok: true, sendId: id, state: "sent"))
        await computer.yes(.init(ok: true, sendId: id, state: "sending"), to: id)
        await until { model.result?.isDone == true }
        await until { !model.sending }
        XCTAssertFalse(SendSheetModel.mayGoAgain(try XCTUnwrap(model.result)), "Try again is gone")
        let sent = await computer.sent
        XCTAssertEqual(sent.count, 1, "nothing was sent again")
    }

    /// The computer that could not check says so; the one that sends replaces it.
    func testNotClaimedIsReplacedByTheComputerThatSends() async throws {
        let model = await opened()
        await computer.answer(.init(ok: true, sendId: "x", state: "failed", reason: "not-claimed"))
        await send(model, start: false)
        let shown = try XCTUnwrap(model.result)
        XCTAssertEqual(shown.reason, "not-claimed")
        XCTAssertFalse(SendSheetModel.mayGoAgain(shown))
        let id = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(id) }
        await computer.yes(.init(ok: true, sendId: id, state: "sent"), to: id)
        await until { model.result?.state == "sent" }
    }

    func testBusyAloneStaysWithTryAgain() async throws {
        let model = await opened()
        await computer.answer(.failed("busy"))
        await send(model, start: false)
        let id = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(id) }
        await computer.yes(nil, to: id)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(model.result?.reason, "busy")
        XCTAssertFalse(model.sending)
        XCTAssertNotNil(model.pending, "Try again sends the same one")
    }

    /// The first send was busy, and a new one was tapped: a late yes to the
    /// first says nothing about the second.
    func testALateYesToAnOlderSendDoesNotTouchTheNewOne() async throws {
        let model = await opened()
        await computer.answer(.failed("no-file"))
        await send(model, start: false)
        let old = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(old) }
        await computer.answer(.failed("busy"))
        await send(model, start: false)
        let new = try XCTUnwrap(model.pending?.sendId)
        XCTAssertNotEqual(old, new)
        await until { await computer.hopes(new) }

        await computer.yes(.init(ok: true, sendId: old, state: "sent"), to: old)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(model.result?.reason, "busy")
        await computer.yes(.init(ok: true, sendId: new, state: "sent"), to: new)
        await until { model.result?.sendId == new }
    }

    /// The other computer is sending already, and Try again is tapped in that
    /// moment (the button can still be under the finger): nothing goes out.
    func testTryAgainWhileTheOtherComputerSendsSendsNothing() async throws {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let model = await opened()
        model.start = true
        await computer.answer(.failed("busy"))
        await send(model, start: true)
        let id = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(id) }

        let uploading = PrinterSend.Answer(ok: true, sendId: id, state: "sending")
        await computer.answer(uploading)
        await computer.yes(uploading, to: id)
        await until { model.sending && model.result?.isSending == true }
        await send(model, start: true, again: true)
        var sent = await computer.sent
        XCTAssertEqual(sent.count, 1, "the file would go, and start, twice")
        XCTAssertEqual(model.result?.state, "sending", "and the sheet still follows the first")

        await computer.answer(.init(ok: true, sendId: id, state: "printing"))
        await until { model.result?.isDone == true && !model.sending }
        sent = await computer.sent
        XCTAssertEqual(sent.count, 1)
    }

    /// Tapped a moment BEFORE the other computer's yes: the same id and the
    /// same body go again, which a computer sends and starts at most once. The
    /// yes the first tap waited for then changes nothing.
    func testTryAgainJustBeforeTheOtherComputersYesKeepsTheSameSend() async throws {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let model = await opened()
        model.start = true
        await computer.answer(.failed("busy"))
        await send(model, start: true)
        let id = try XCTUnwrap(model.pending?.sendId)
        await until { await computer.hopes(id) }

        await computer.answer(.init(ok: true, sendId: id, state: "printing"))
        await send(model, start: true, again: true)
        await computer.yes(.init(ok: true, sendId: id, state: "sending"), to: id)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(model.result?.state, "printing", "the older yes is not shown over the end")
        XCTAssertFalse(model.sending)
        let sent = await computer.sent
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent.first, sent.last, "one send: same id, file and start")
    }

    /// "Sending" is on screen, and one question about it is answered by the
    /// computer that is busy: the sheet goes on asking.
    func testBusyAfterSendingDoesNotEndTheSend() async {
        let model = await opened()
        await computer.answer(.init(ok: true, sendId: "x", state: "sending"))
        await computer.poll([.failed("busy"), .init(ok: true, sendId: "x", state: "failed", reason: "not-claimed"), .init(ok: true, sendId: "x", state: "sent")])
        await send(model, start: false)
        XCTAssertEqual(model.result?.state, "sent")
    }

    func testOnlyAComputersWordAboutItselfLeavesASendOpen() {
        for a in [PrinterSend.Answer.failed("busy"), .failed("no-file"), .init(ok: false, reason: "send-failed", why: "not-saved")] {
            XCTAssertTrue(a.staysOpen, "\(a)")
        }
        for a in [PrinterSend.Answer(ok: false, reason: "start-refused", why: "bed-not-clear"), .init(ok: false, reason: "start-refused", why: "stale"),
                  .failed("stale"), .failed("blocked"), .failed("no-answer"), .init(ok: false, reason: "send-failed", why: "log-damaged"),
                  .init(ok: true, state: "failed", reason: "elsewhere"),
                  .init(ok: true, state: "sending")] {
            XCTAssertFalse(a.staysOpen, "\(a)")
        }
    }

    private let computer = Computer()

    private func opened(on id: String = "M-1") async -> SendSheetModel {
        let model = SendSheetModel()
        model.machineId = id
        await model.load(jobId: "J", road: computer)
        return model
    }

    private func sayClear(_ model: SendSheetModel, _ clearBed: (@MainActor (String) async -> PrinterReply)?) async {
        await model.sayBedClear(jobId: "J", road: computer, clearBed: clearBed) { "printer " + $0 }
    }

    private func recorded(_ id: String) async -> PrinterReply {
        await computer.clear(id)
        return PrinterReply(ok: true)
    }

    private func send(_ model: SendSheetModel, start: Bool, again: Bool = false) async {
        await model.send(jobId: "J", start: start, again: again, road: computer, watch: SendWatch(every: .milliseconds(1)))
    }

    /// The computer is told, asked again, and nothing is sent or turned on.
    func testSayingTheBedIsClearNeitherSendsNorStarts() async {
        let model = await opened()
        model.fileId = "f1"
        XCTAssertEqual(model.bedWhy, "bed-not-clear")
        model.askBed()
        var cleared = await computer.cleared
        XCTAssertEqual(cleared, [], "the question alone tells the computer nothing")
        await sayClear(model, recorded)
        cleared = await computer.cleared
        XCTAssertEqual(cleared, ["M-1"])
        let sent = await computer.sent, listed = await computer.listed
        XCTAssertEqual(sent, [], "neither a file nor a start")
        XCTAssertEqual(listed, ["M-1", "M-1"], "the computer decides again")
        XCTAssertFalse(model.start)
        XCTAssertTrue(model.mayStart, "the switch may be turned on now, by the person")
        XCTAssertEqual(model.fileId, "f1")
        XCTAssertNil(model.pending)
        XCTAssertNil(model.bedProblem)
    }

    /// A start refused for the bed cannot be sent again by "Try again" later.
    func testARefusedStartIsNotRevivedByClearingTheBed() async {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let model = await opened()
        model.start = true
        await computer.answer(.init(ok: false, reason: "start-refused", why: "bed-not-clear"))
        await send(model, start: true)
        XCTAssertFalse(model.start)
        model.askBed()
        await sayClear(model, recorded)
        await send(model, start: true, again: true)
        let sent = await computer.sent
        XCTAssertEqual(sent.count, 1, "only the start the person asked for")
    }

    /// B2: the look was at the printer in the question.
    func testThePrinterInTheQuestionIsTheOnlyOneToldAbout() async {
        let model = await opened(on: "M-1")
        model.askBed()
        model.machineId = "M-2"
        await sayClear(model, recorded)
        let cleared = await computer.cleared
        XCTAssertEqual(cleared, [], "neither printer's bed is marked")
        XCTAssertEqual(model.bedProblem, L10n.format("send.bed.other_printer", "printer M-1"))
    }

    /// B3: no answer is about the computer's note, not about the printer.
    func testABedNotRecordedSaysSoInItsOwnWords() async {
        for (reason, key) in [("no-answer", "send.bed.not_known"), ("unreachable", "send.bed.not_known"),
                              ("something-new", "send.bed.not_known"), ("role-scope", "printer.why.role"),
                              ("not-saved", "printer.why.not_saved"), ("read-only", "printer.why.read_only")] {
            let model = await opened()
            let before = await computer.listed.count
            model.askBed()
            await sayClear(model) { _ in .failed(reason) }
            XCTAssertEqual(model.bedProblem, L10n.tr(key), reason)
            XCTAssertEqual(model.bedWhy, "bed-not-clear", "the button stays")
            XCTAssertFalse(model.mayStart)
            let after = await computer.listed.count
            XCTAssertEqual(after, before, "nothing is read again")
        }
        XCTAssertEqual(PrinterReply(ok: true).bedClearSentence, "")
    }

    /// B6: the shop's Wi-Fi went while the question was open.
    func testLeavingTheWifiWhileAskedIsSaid() async {
        let model = await opened()
        model.askBed()
        await sayClear(model, nil)
        XCTAssertEqual(model.bedProblem, L10n.tr("send.bed.left_wifi"))
        XCTAssertFalse(model.mayStart)
        model.askBed()
        XCTAssertNil(model.bedProblem, "asked again: the old reason goes")
    }

    /// B5: every refused start turns the switch off, on arrival or later.
    func testEveryRefusedStartTurnsTheSwitchOff() async {
        let refusals: [PrinterSend.Answer] = [
            .init(ok: false, reason: "start-refused", why: "not-idle"), .init(ok: false, reason: "start-refused", why: "stale"),
            .init(ok: false, reason: "start-refused", why: "something-new"), .init(ok: false, reason: "stale"),
            .init(ok: false, reason: "blocked"), .init(ok: false, reason: "refused", message: "no"),
            .init(ok: false, reason: "something-new"), .init(ok: true, sendId: "x", state: "failed", reason: "start-refused", why: "not-idle"),
            .init(ok: true, sendId: "x", state: "failed", reason: "something-new"),
        ]
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        for refusal in refusals {
            let model = await opened()
            model.start = true
            await computer.answer(refusal)
            await send(model, start: true)
            XCTAssertFalse(model.start, "\(refusal)")
            XCTAssertNil(model.pending, "no Try again can send that start: \(refusal)")
            XCTAssertEqual(model.result, refusal, "and the reason is shown")
        }
        // Nothing heard, or no time to judge it, is no refusal: the same id may go again.
        for reason in ["no-answer", "unreachable", "unreadable", "busy"] {
            let model = await opened()
            model.start = true
            await computer.answer(.failed(reason))
            await send(model, start: true)
            XCTAssertTrue(model.start, reason)
            XCTAssertEqual(model.pending?.start, true, reason)
            XCTAssertTrue(SendSheetModel.mayGoAgain(.failed(reason)), reason)
            let first = await computer.sent.last
            await send(model, start: true, again: true)
            let second = await computer.sent.last
            XCTAssertEqual(first, second, "\(reason): the same id")
        }
    }

    /// The list came back under the open question and turned the switch off.
    func testAStartNoLongerAllowedIsNotSentFromAnOpenQuestion() async {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let model = await opened()
        model.start = true
        await computer.set(.init(state: "RUNNING", mayStart: false, why: "not-idle"))
        await model.load(jobId: "J", road: computer, keepingFile: true)
        await send(model, start: true)
        let sent = await computer.sent
        XCTAssertEqual(sent, [])
    }

    /// After a bed refusal, a file sent alone does not give the switch back.
    func testAFileSentAloneDoesNotGiveTheSwitchBack() async {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let model = await opened()
        model.start = true
        await computer.answer(.init(ok: false, reason: "start-refused", why: "bed-unknown"))
        await send(model, start: true)
        await computer.answer(.init(ok: true, sendId: "x", state: "sent"))
        await send(model, start: false)
        XCTAssertFalse(model.mayStart)
        XCTAssertEqual(model.bedWhy, "bed-unknown")
        let sent = await computer.sent
        XCTAssertEqual(sent.map(\.start), [true, false])
    }

    /// A slow answer about one printer is not shown for another.
    func testAnAnswerForAPrinterNoLongerChosenIsDropped() async {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        await computer.hold("M-1")
        let model = SendSheetModel()
        model.machineId = "M-1"
        let slow = Task { await model.load(jobId: "J", road: self.computer) }
        while await !computer.isHolding { await Task.yield() }
        model.machineId = "M-2"
        await computer.set(.init(state: "RUNNING", mayStart: false, why: "not-idle"))
        await model.load(jobId: "J", road: computer)
        await computer.release()
        await slow.value
        XCTAssertEqual(model.answer?.printer?.why, "not-idle", "M-1's answer was shown for M-2")
        XCTAssertFalse(model.mayStart)
        XCTAssertFalse(model.loading)
    }

    /// B4: an ending this phone does not know is not told as "nothing started".
    func testAnUnknownEndingIsNotToldAsNotStarted() {
        XCTAssertEqual(PrinterSend.key(.init(ok: true, sendId: "x", state: "failed", reason: "something-new")), "send.why.start_unknown")
        XCTAssertEqual(PrinterSend.key(.init(ok: true, sendId: "x", state: "failed")), "send.why.start_unknown")
        XCTAssertEqual(PrinterSend.key(.init(ok: true, sendId: "x", state: "failed", reason: "send-failed")), "send.why.failed")
    }

    /// A file sent alone: nobody asked for a print, so none is spoken of.
    func testAFileSentAloneIsNotAskedAboutAPrint() async {
        await computer.set(.init(state: "IDLE", mayStart: true, why: nil))
        let ended = PrinterSend.Answer(ok: true, sendId: "x", state: "failed", reason: "something-new")
        await computer.answer(ended)
        for (start, key) in [(false, "send.why.file_unknown"), (true, "send.why.start_unknown")] {
            let model = await opened()
            model.start = start
            await send(model, start: start)
            XCTAssertEqual(PrinterSend.sentence(ended, printer: "X", start: model.askedToStart), L10n.tr(key))
        }
    }

    /// The button's road: the shop's Wi-Fi, a role that controls machines.
    func testTheButtonIsOfferedOnlyOnTheShopsWifi() {
        let s = ConnectionSettings()
        let saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        defer { (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved }
        s.isSampleShop = false
        s.host = "khayt-bed.invalid"; s.pin = ""; s.isPaired = true; s.pairedByCode = true
        let api = KhaytAPIClient(settings: s, withBook: false)
        s.deviceRole = "operator"
        XCTAssertNotNil(api.sendBedClearer(macInReach: true))
        XCTAssertNil(api.sendBedClearer(macInReach: false), "away from the shop's Wi-Fi")
        s.deviceRole = "viewer"
        XCTAssertNil(api.sendBedClearer(macInReach: true))
    }
}

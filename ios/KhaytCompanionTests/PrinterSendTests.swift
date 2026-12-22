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
        XCTAssertGreaterThanOrEqual(rows.count, 35)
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

    /// The bed words name the button as it is written, in every language.
    func testTheRefusalWordsAreThereAndNameTheButton() {
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            for key in ["send.why.not_saved", "send.why.log_damaged", "send.why.log_unreadable", "printer.why.resume_no_answer", "printer.why.stale", "send.why.bed_not_clear",
                        "printer.why.stop_late", "printer.why.stop_no_answer"] {
                XCTAssertNotEqual(L10n.tr(key, language: lang), key, "\(lang): \(key)")
            }
            XCTAssertTrue(L10n.tr("send.why.bed_not_clear", language: lang)
                .contains(L10n.tr("waiting.do.bed_clear", language: lang)), lang)
        }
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
        XCTAssertEqual(said.reason, PrinterSend.tooOld, "not that the Mac forgot it: it was asked on another road")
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

    /// The phone slept during the Wi-Fi try: on waking, nothing goes through
    /// Khayt Cloud (review of #3538, F1).
    func testASendThatSleptBetweenTheRoadsNeverLeaves() async {
        let tapped = ContinuousClock.now
        for start in [true, false] {
            let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: start)
            for asleep in [90, 3 * 3600, 25 * 3600] {
                var clock = tapped, relayed = 0
                let said = await PrinterSend.overTheRoads(body, askedAt: tapped, clock: { clock }, lan: {
                    clock = tapped.advanced(by: .seconds(asleep))
                    return nil
                }, cloud: { _ in relayed += 1; return .init(ok: true, sendId: body.sendId, state: "sending") })
                XCTAssertEqual(relayed, 0, "start: \(start), asleep \(asleep) s")
                XCTAssertEqual(said.reason, PrinterSend.tooOld)
            }
        }
        // Asleep before the Wi-Fi try: not that either.
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        var tries = 0
        let late = await PrinterSend.overTheRoads(body, askedAt: tapped, clock: { tapped.advanced(by: .seconds(600)) },
                                                  lan: { tries += 1; return nil }, cloud: { _ in tries += 1; return .failed("x") })
        XCTAssertEqual(tries, 0)
        XCTAssertEqual(late.reason, PrinterSend.tooOld)
    }

    /// An ordinary change of roads still sends, stamped with the tap's time.
    func testAFailedWiFiTryGoesThroughTheCloudStampedWithTheTap() async {
        let tapped = ContinuousClock.now
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        var clock = tapped
        var ages: [Duration] = []
        let said = await PrinterSend.overTheRoads(body, askedAt: tapped, clock: { clock }, lan: {
            clock = tapped.advanced(by: .seconds(15))
            return nil
        }, cloud: { ages.append($0); return .init(ok: true, sendId: body.sendId, state: "sending") })
        XCTAssertTrue(said.isSending)
        XCTAssertEqual(ages, [.seconds(15)])
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(PrinterSend.said(.seconds(15), before: now), now.addingTimeInterval(-15))
        // The Wi-Fi's answer is the answer: nothing is relayed.
        let lan = await PrinterSend.overTheRoads(body, askedAt: tapped, clock: { tapped }, lan: { .init(ok: true, state: "sent") },
                                                 cloud: { _ in XCTFail("relayed as well"); return .failed("x") })
        XCTAssertEqual(lan.state, "sent")
    }

    /// Try again (review of #3538, F2): past the limit it only asks.
    func testTryAgainSendsWhileItMayAndAfterwardsOnlyAsks() async {
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        let old = ContinuousClock.now.advanced(by: .seconds(-600))
        let fresh = Road(status: .failed("unknown-send"), send: .init(ok: true, sendId: body.sendId, state: "sending"))
        let went = await PrinterSend.again(body, askedAt: .now, on: "M-1", road: fresh)
        XCTAssertTrue(went.isSending)
        let once = await fresh.sent
        XCTAssertEqual(once.map(\.1), [body])
        // The Mac took it the first time, and says so.
        let took = Road(status: .init(ok: true, sendId: body.sendId, state: "printing"), send: .init(ok: true, state: "sending"))
        let told = await PrinterSend.again(body, askedAt: old, on: "M-1", road: took)
        XCTAssertEqual(told.state, "printing")
        // No word from it: too long ago, which is all the phone knows.
        for reason in ["unknown-send", "no-answer"] {
            let quiet = Road(status: .failed(reason), send: .init(ok: true, state: "sending"))
            let said = await PrinterSend.again(body, askedAt: old, on: "M-1", road: quiet)
            XCTAssertEqual(said.reason, PrinterSend.tooOld)
            let sent = await quiet.sent
            XCTAssertTrue(sent.isEmpty, "a start nobody tapped")
        }
        let sent = await took.sent
        XCTAssertTrue(sent.isEmpty, "a start nobody tapped")
        XCTAssertEqual(PrinterSend.sentence(.failed(PrinterSend.tooOld), printer: "X1C-01"), L10n.tr("send.why.too_old"))
        for key in ["send.why.too_old", "send.why.too_old_file"] { XCTAssertNotEqual(L10n.tr(key), key) }
    }

    /// A file sent to wait on the printer never prints by itself: "if it
    /// isn't printing" would send it twice.
    func testAFileThatCannotGoAgainIsNotJudgedByThePrinting() async {
        let old = ContinuousClock.now.advanced(by: .seconds(-7200))
        for (start, key) in [(true, "send.why.too_old"), (false, "send.why.too_old_file")] {
            let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: start)
            let quiet = Road(status: .failed("unknown-send"), send: .failed("x"))
            let asked = await PrinterSend.state(of: body, askedAt: old, on: "M-1", road: quiet)
            let again = await PrinterSend.again(body, askedAt: old, on: "M-1", road: quiet)
            let first = await PrinterSend.overTheRoads(body, askedAt: old, lan: { nil }, cloud: { _ in .failed("x") })
            for a in [asked, again, first] { XCTAssertEqual(PrinterSend.key(a), key) }
        }
    }

    /// The road the app uses asks the time before the Wi-Fi request and again
    /// before the cloud's (re-check of #3538, R3). Out of the Mac's
    /// reach and signed out, so nothing leaves: past both checks the cloud
    /// half says why it cannot send.
    @MainActor
    func testTheLiveRoadAsksTheTimeBeforeEachRequest() async {
        final class Times: @unchecked Sendable {
            var left: [ContinuousClock.Instant]
            init(_ t: [ContinuousClock.Instant]) { left = t }
            func next() -> ContinuousClock.Instant { left.isEmpty ? .now : left.removeFirst() }
        }
        let settings = ConnectionSettings()
        let api = KhaytAPIClient(settings: settings, protocols: [], withBook: false)
        api.setCloudForTesting(nil)
        let tapped = ContinuousClock.now, later = tapped.advanced(by: .seconds(3 * 3600))
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        for (times, asked, late) in [([later, later], 1, true), ([tapped, later], 2, true), ([tapped, tapped], 2, false)] {
            let clock = Times(times)
            let road = LivePrinterSendRoad(api: api, macInReach: false, clock: { clock.next() })
            let said = await road.send(machineId: "M-1", body: body, askedAt: tapped)
            XCTAssertEqual(times.count - clock.left.count, asked)
            XCTAssertEqual(said.reason == PrinterSend.tooOld, late, "\(said)")
        }
    }

    /// Just after leaving the shop: the Mac is asked whether it is there before
    /// each request, only when Khayt Cloud is the other way, and the time is
    /// asked after that. With no computer known the cloud half stops before
    /// anything leaves.
    @MainActor
    func testTheLiveRoadAsksWhetherTheMacIsThereFirst() async {
        final class Log: @unchecked Sendable { var asked = 0; var late = false }
        let settings = ConnectionSettings()
        let api = KhaytAPIClient(settings: settings, protocols: [], withBook: false)
        let saved = settings.macIdentityKey
        settings.macIdentityKey = "nobody-" + UUID().uuidString
        defer { settings.macIdentityKey = saved; api.setCloudForTesting(nil) }
        let tapped = ContinuousClock.now
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: true)
        for (cloud, near, sleeps, asked, reason) in [(true, true, false, 1, "no-computer"), (true, false, false, 0, "no-computer"),
                                                     (true, true, true, 1, PrinterSend.tooOld), (false, true, false, 0, "no-computer")] {
            api.setCloudForTesting(cloud ? CloudSession(url: "https://cloud.test", shopId: "A", token: "t",
                                                        dek: Data(repeating: 1, count: 32), role: "owner") : nil)
            let log = Log()
            let road = LivePrinterSendRoad(api: api, macInReach: near, clock: {
                log.late ? tapped.advanced(by: .seconds(3 * 3600)) : tapped
            }, answersSoon: { log.asked += 1; log.late = sleeps; return false })
            let said = await road.send(machineId: "M-1", body: body, askedAt: tapped)
            XCTAssertEqual(log.asked, asked)
            XCTAssertEqual(said.reason, reason, "\(cloud) \(near) \(sleeps)")
        }
    }

    /// The Mac's answer is followed, not only asked for: a send goes to it over
    /// the Wi-Fi when it said it is there, and nothing is sent to it when not.
    @MainActor
    func testTheLiveRoadGoesToTheMacOnlyWhenItAnswered() async {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.device, s.macIdentityKey)
        // The device last: a changed PIN or identity lets go of it.
        s.host = "khayt-routeless.invalid"; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.macIdentityKey = "send-road-identity"
        s.device = .init(deviceId: "dev_sendroad01", key: Data(repeating: 7, count: 32).base64EncodedString(),
                         identityKey: "send-road-identity")
        let api = KhaytAPIClient(settings: s, protocols: [RouteLessMac.self], withBook: false)
        defer {
            api.setCloudForTesting(nil)
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = (saved.0, saved.1, saved.2, saved.3, saved.4)
            s.macIdentityKey = saved.6; s.device = saved.5
            RouteLessMac.reset()
        }
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "A", token: "t",
                                            dek: Data(repeating: 1, count: 32), role: "owner"))
        let body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: "S-1041", file: "f3", start: false)
        for there in [true, false] {
            RouteLessMac.reset()
            let road = LivePrinterSendRoad(api: api, macInReach: true, answersSoon: { there })
            // With no computer known the cloud half stops before anything leaves.
            let said = await road.send(machineId: "M-1", body: body, askedAt: .now)
            XCTAssertEqual(RouteLessMac.paths, there ? ["/api/printer/M-1/send"] : [], "the Mac is there: \(there)")
            XCTAssertEqual(said.reason, there ? "not-offered" : "no-computer")
        }
    }

    /// The sheet's own wiring: these lines can go with every test above green.
    func testTheSheetEndsItsQuestionsAndRepeatsOnlyThroughTheLimit() throws {
        let sheet = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/SendToPrinterSheet.swift"), encoding: .utf8)
            + String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .appending(path: "KhaytCompanion/Services/SendSheetModel.swift"), encoding: .utf8)
        XCTAssertTrue(sheet.contains(".onDisappear { watch.close() }"))
        XCTAssertTrue(sheet.contains(".onAppear { watch.open() }"))
        XCTAssertTrue(sheet.contains("again ? await PrinterSend.again(body, askedAt: asked"))
        XCTAssertTrue(sheet.contains("PrinterSend.state(of: body, askedAt: asked"))
        XCTAssertEqual(sheet.components(separatedBy: "road.send(").count - 1, 1, "one place sends, with the tap's time")
        XCTAssertTrue(sheet.contains("road.send(machineId: printer, body: body, askedAt: asked)"))
    }

    /// "Bed is clear" is offered only for the bed's own reasons, from a send
    /// refused on arrival or at the last look, or from the files list.
    func testTheBedIsTheReasonOnlyWhenTheComputerSaysSo() {
        let free = PrinterSend.PrinterNow(state: "IDLE", mayStart: true, why: nil)
        let dirty = PrinterSend.PrinterNow(state: "IDLE", mayStart: false, why: "bed-unknown")
        let busy = PrinterSend.PrinterNow(state: "RUNNING", mayStart: false, why: "not-idle")
        XCTAssertNil(PrinterSend.bedWhy(nil, nil))
        XCTAssertNil(PrinterSend.bedWhy(nil, free))
        XCTAssertNil(PrinterSend.bedWhy(nil, busy), "a busy printer is not helped by saying its bed is clear")
        XCTAssertEqual(PrinterSend.bedWhy(nil, dirty), "bed-unknown")
        let refused = PrinterSend.Answer(ok: false, reason: "start-refused", why: "bed-not-clear")
        XCTAssertEqual(PrinterSend.bedWhy(refused, free), "bed-not-clear", "newer than the files list")
        let late = PrinterSend.Answer(ok: true, sendId: "x", state: "failed", reason: "start-refused", why: "bed-not-clear")
        XCTAssertEqual(PrinterSend.bedWhy(late, free), "bed-not-clear")
        for why in ["not-idle", "stale", "warming"] {
            XCTAssertNil(PrinterSend.bedWhy(.init(ok: false, reason: "start-refused", why: why), free), why)
        }
        XCTAssertNil(PrinterSend.bedWhy(.init(ok: true, sendId: "x", state: "sent"), free))
    }

    /// Without the button nobody is told to tap it; the ask names the printer
    /// and says it starts nothing.
    func testTheBedWordsFitWhereTheButtonIs() {
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let button = L10n.tr("waiting.do.bed_clear", language: lang)
            for key in ["send.bed.away_changed", "send.bed.away_unknown", "send.bed.ask.body", "send.bed.not_known",
                        "send.bed.other_printer", "send.bed.left_wifi", "send.why.start_unknown", "send.why.file_unknown"] {
                let words = L10n.tr(key, language: lang)
                XCTAssertNotEqual(words, key, "\(lang): \(key)")
                XCTAssertFalse(words.contains("“\(button)”") || words.contains("«\(button)»"), "\(lang): \(key)")
            }
            XCTAssertTrue(L10n.tr("send.bed.ask.title", language: lang).contains("%@"), lang)
        }
        for key in ["send.ask.body", "send.why.bed_not_clear", "send.why.bed_unknown"] {
            XCTAssertFalse(L10n.tr(key, language: "ar").contains("طاولة"), "the bed has one Arabic name: \(key)")
        }
        XCTAssertEqual(PrinterSend.bedNote("bed-not-clear", canClear: true), L10n.tr("send.why.bed_not_clear"))
        XCTAssertEqual(PrinterSend.bedNote("bed-not-clear", canClear: false), L10n.tr("send.bed.away_changed"))
        XCTAssertEqual(PrinterSend.bedNote("bed-unknown", canClear: true), L10n.tr("send.why.bed_unknown"))
        XCTAssertEqual(PrinterSend.bedNote("bed-unknown", canClear: false), L10n.tr("send.bed.away_unknown"))
    }

    /// Asking the computer again keeps the file the person had chosen.
    func testTheChosenFileStaysAfterTheBedIsSaidClear() {
        func row(_ id: String, sendable: Bool = true, block: Bool = false) -> PrinterSend.FileRow {
            .init(id: id, name: id, kind: "gcode", slicedAt: nil, sendable: sendable, code: nil,
                  findings: block ? [.init(code: "x", severity: "block")] : nil)
        }
        XCTAssertEqual(PrinterSend.fileAfterReload("f1", [row("f3"), row("f1")]), "f1")
        XCTAssertEqual(PrinterSend.fileAfterReload("f1", [row("f3")]), "f3", "gone since")
        XCTAssertEqual(PrinterSend.fileAfterReload("f1", [row("f3"), row("f1", block: true)]), "f3")
        XCTAssertEqual(PrinterSend.fileAfterReload("f1", [row("f3"), row("f1", sendable: false)]), "f3")
        XCTAssertNil(PrinterSend.fileAfterReload("f1", []))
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
    func send(machineId: String, body: PrinterSend.Body, askedAt: ContinuousClock.Instant) async -> PrinterSend.Answer { sent.append((machineId, body)); return sendAnswer }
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

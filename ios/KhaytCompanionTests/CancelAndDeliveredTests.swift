import XCTest
import KhaytCore
@testable import KhaytCompanion

/// J11 (Figma 497:3, approved Dec 16): Cancel job and Delivered on the phone.
///
/// Cancel is the Mac's Cancel Job: the shop's status rule (`engine.moveJob` →
/// `cancelled`) on this phone's book, payments left where they are, no Swift
/// money. Delivered is `engine.markDelivered` written as its own edit
/// (`BookEdit(.markDelivered)`). A phone without the book does neither: it
/// shows "Cancel on the Mac", greyed, and writes nothing. The track is the
/// rule's own, named by the Mac's rule.
@MainActor
final class CancelAndDeliveredTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    private static let paid: JSONValue = .array([.object(["id": .string("P-1"), "amount": .number(50),
                                                          "date": .string("2026-12-01"), "method": .string("cash")])])

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "j11-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StepMac.reset()
        StepMac.unreachable = true
        try book.replace(with: shop(), scope: nil)
    }

    override func tearDownWithError() throws {
        StepMac.reset()
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func job(_ id: String, _ status: String, extra: [String: JSONValue] = [:]) -> JSONValue {
        var o: [String: JSONValue] = [
            "id": .string(id), "status": .string(status), "project": .string("Cable clips"),
            "client": .string("Acme Studio"), "date": .string("2026-12-01"), "price": .number(164.04),
            "rev": .number(2),
            "parts": .array([.object(["filamentId": .string("S-1"), "printWeight": .number(40), "qty": .number(1)])]),
        ]
        for (k, v) in extra { o[k] = v }
        return .object(o)
    }

    private func shop() -> [String: JSONValue] {
        [
            "settings": .object(["autoDeduct": .bool(true), "currency": .string("SAR")]),
            "printLog": .array([
                job("J-1", "printing", extra: ["payments": Self.paid, "paid": .number(50)]),
                job("J-2", "completed", extra: ["materialDeducted": .bool(true), "completedAt": .string("2026-12-10T10:00:00.000Z")]),
                job("J-3", "quote"),
                job("J-4", "completed", extra: ["completedAt": .string("2026-12-10T10:00:00.000Z")]),
            ]),
            "inventory": .array([.object(["id": .string("S-1"), "material": .string("PLA"), "weight": .number(640),
                                          "spoolWeight": .number(1000), "rev": .number(1)])]),
            "consumables": .array([]),
            "machines": .array([]),
        ]
    }

    private func client(role: String? = nil) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.host = StepMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = role != nil; s.deviceRole = role
        let api = KhaytAPIClient(settings: s, protocols: [StepMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func row(_ collection: String, _ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()[collection] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    private static func localDay(_ d: Date = Date()) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current; f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    // MARK: - Cancel job

    func testCancelRunsTheShopsRuleAndLeavesTheMoneyAlone() async throws {
        let before = try row("printLog", "J-1")
        let settingsBefore = try book.read()["settings"]
        let api = client()
        XCTAssertTrue(api.mayCancelJob)
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled")
        let after = try row("printLog", "J-1")
        XCTAssertEqual(after["status"], .string("cancelled"))
        guard case .string(let day)? = after["cancelledAt"] else { return XCTFail("no cancelledAt") }
        XCTAssertTrue(day.hasPrefix(Self.localDay()), "cancelledAt is the local day the VAT leaves from: \(day)")
        guard case .array(let history)? = after["statusHistory"], case .object(let last)? = history.last else {
            return XCTFail("no history line")
        }
        XCTAssertEqual(last["status"], .string("cancelled"))
        for money in ["payments", "paid", "price"] {
            XCTAssertEqual(after[money], before[money], "\(money) changed: a cancel refunds nothing")
        }
        XCTAssertEqual(try book.read()["settings"], settingsBefore)
        XCTAssertFalse(StepMac.asked.contains("PATCH /api/orders/J-1"), "a cancel takes no stock: it is not the Mac's PATCH")
        let entry = try XCTUnwrap(EditJournal.read(book).last)
        XCTAssertEqual(entry.kind, BookEdit.Kind.moveJob.rawValue, "listed in Waiting to send, with Undo")
        XCTAssertEqual(entry.detail, "cancelled")
        XCTAssertFalse(BookEdit.Kind.moveJob.isMoney)
    }

    func testCancellingAFinishedJobPutsNoMaterialBack() async throws {
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-2", status: "cancelled")
        XCTAssertEqual(try row("printLog", "J-2")["status"], .string("cancelled"))
        XCTAssertEqual(try row("inventory", "S-1")["weight"], .number(640), "no grams back on the spool")
    }

    func testCancelIsOfferedOnAJobNotAQuoteACancelledOrAVoidedOne() {
        for s in ["pending", "printing", "post", "completed", "on_hold"] {
            XCTAssertTrue(OrderDetailPage.offersCancel(status: s, voided: false), s)
            XCTAssertFalse(OrderDetailPage.qcHoldsCancel(status: s, voided: false), s)
        }
        XCTAssertFalse(OrderDetailPage.offersCancel(status: "quote", voided: false), "a quote has Decline")
        XCTAssertFalse(OrderDetailPage.offersCancel(status: "cancelled", voided: false))
        XCTAssertFalse(OrderDetailPage.offersCancel(status: "completed", voided: true))
    }

    /// A phone paired by number (any role) does not cancel: the LAN route
    /// takes no cancel until `orders:cancel` (J11 B2).
    func testAPhoneWithoutTheBookMayNotCancelOrMarkDelivered() {
        for role in ["manager", "operator", "viewer"] {
            let api = client(role: role)
            XCTAssertFalse(api.mayCancelJob, role)
            XCTAssertFalse(api.mayMarkDelivered, role)
        }
    }

    /// The greyed row (497:297) does nothing: an empty action, disabled, and
    /// the only Cancel that writes is behind `mayCancelJob` and asks first.
    func testTheCancelRowsAreGatedAndTheGreyedOneWritesNothing() throws {
        let src = try Self.page()
        guard let r = src.range(of: "if api.mayCancelJob {"), let end = src.range(of: "nonisolated static func offersCancel", range: r.upperBound..<src.endIndex) else {
            return XCTFail("the Cancel rows moved; this test lost them")
        }
        let block = String(src[r.lowerBound..<end.lowerBound])
        XCTAssertTrue(block.contains("confirmingCancel = true"), "Cancel job asks first (497:270)")
        XCTAssertFalse(block.contains("setStatus"), "Cancel job writes only from the confirmation")
        guard let grey = block.range(of: "} else {") else { return XCTFail("no greyed row") }
        let greyed = String(block[grey.upperBound...])
        XCTAssertTrue(greyed.contains("Button {} label:"), "the greyed row's action must be empty")
        XCTAssertTrue(greyed.contains(".disabled(true)"))
        XCTAssertTrue(greyed.contains("job.cancel_on_mac.why"), "it says why")
        XCTAssertEqual(src.components(separatedBy: "setStatus(\"cancelled\")").count - 1, 1, "one way in: cancelJob")
        XCTAssertTrue(src.contains("guard api.mayCancelJob else { return }"), "cancelJob checks the gate itself")
        XCTAssertTrue(src.contains("guard let now = lookAgain(), offersCancel(status: now.status, voided: now.voided)"),
                      "and the job again, as the book holds it now")
        XCTAssertTrue(src.contains("dropWaitingMove: { moves.undo() }"),
                      "a cancel DROPS a stage tap still in its Undo window, never sends it first")
        XCTAssertTrue(src.contains("await moves.send()\n        guard api.mayMarkDelivered"),
                      "Handed over sends it first: there the completion is wanted")
        XCTAssertTrue(src.contains(".disabled(!api.canWrite || isUpdating || moves.pending != nil)"),
                      "the Cancel row waits while a stage tap is in its Undo window")
    }

    // MARK: - A job in QC (the Mac fails it, never cancels it)

    /// No Cancel on a job in QC: Fail QC instead (Figma 531:3), and on a phone
    /// without the book the greyed "Fail QC on the Mac" row (QF·6), which
    /// writes nothing.
    func testAJobInQCIsNeverCancelledOnThePhone() throws {
        XCTAssertFalse(OrderDetailPage.offersCancel(status: "qc", voided: false))
        XCTAssertTrue(OrderDetailPage.qcHoldsCancel(status: "qc", voided: false))
        XCTAssertFalse(OrderDetailPage.qcHoldsCancel(status: "qc", voided: true), "a voided job shows neither")
        for key in ["qcfail.on_mac", "qcfail.on_mac.why"] { XCTAssertNotEqual(L10n.tr(key), key) }
        let src = try Self.page()
        XCTAssertTrue(src.contains("if api.mayFailQc {\n                Button(role: .destructive) { openQcFail() }"),
                      "with the book, More fails the QC")
        let row = try XCTUnwrap(src.range(of: "Text(L10n.tr(\"qcfail.on_mac\"))"))
        let before = src[src.index(row.lowerBound, offsetBy: -120)..<row.lowerBound]
        XCTAssertTrue(before.contains("Button {} label: {"), "the QC row's action is empty")
    }

    /// Nor is it simply moved back: Pending, Printing or Post-processing from
    /// QC is a failed check, which records the failure and its waste on the
    /// Mac. The stepper leaves those stages inert, and every move on the page
    /// (stepper, next-step bar's "fail check", Undo) is refused in setStatus.
    func testAJobInQCIsNotSentBackWithoutRecordingTheFailure() throws {
        for to in ["pending", "printing", "post"] {
            XCTAssertTrue(OrderStatus.qcHoldsMove(from: "qc", to: to), to)
        }
        for to in ["completed", "on_hold", "qc", "delivered"] {
            XCTAssertFalse(OrderStatus.qcHoldsMove(from: "qc", to: to), to)
        }
        XCTAssertFalse(OrderStatus.qcHoldsMove(from: "post", to: "pending"), "only a job in QC is held")
        XCTAssertFalse(OrderStatus.qcHoldsMove(from: "qc", to: "cancelled"), "Cancel has its own QC rule")
        let inert = OrderDetailContent.inert(status: "qc", current: .qc, mayMarkDelivered: false)
        XCTAssertTrue(inert.isSuperset(of: [.pending, .printing, .post]))
        XCTAssertFalse(inert.contains(.completed), "passing QC stays a tap")
        XCTAssertFalse(inert.contains(.on_hold))
        XCTAssertFalse(OrderDetailContent.inert(status: "post", current: .post, mayMarkDelivered: false).contains(.pending))
        let src = try Self.page()
        XCTAssertTrue(src.contains("guard status != order.status, !isUpdating else { return }\n        // Every move here"),
                      "the guard sits at the top of setStatus, where every move passes")
        XCTAssertTrue(src.contains("if OrderStatus.qcHoldsMove(from: order.status, to: status) {\n            errorMessage = L10n.tr(\"job.cancel_qc.why\")"))
    }

    /// A job that moved INTO QC while the confirm was open is not cancelled.
    func testAJobThatReachedQCWhileAskingIsNotCancelled() async {
        var cancelled = 0
        let outcome = await OrderDetailPage.confirmCancel(
            busy: { false }, dropWaitingMove: {}, lookAgain: { ("qc", false) }, cancel: { cancelled += 1 })
        XCTAssertEqual(outcome, .notCancellable)
        XCTAssertEqual(cancelled, 0)
    }

    // MARK: - A confirmed Cancel (Fable review of #3404)

    /// Another write in flight when Cancel is confirmed: waited for, then
    /// written, never dropped without a word.
    func testAConfirmedCancelWaitsForAWriteInFlight() async {
        var busy = true, cancelled = 0
        Task { try? await Task.sleep(for: .milliseconds(300)); busy = false }
        let outcome = await OrderDetailPage.confirmCancel(
            busy: { busy }, dropWaitingMove: {}, lookAgain: { ("post", false) },
            cancel: { cancelled += 1 }, wait: .seconds(5), step: .milliseconds(20))
        XCTAssertEqual(outcome, .cancelled)
        XCTAssertEqual(cancelled, 1)
    }

    func testAWriteThatNeverClearsIsSaidNotSwallowed() async {
        var cancelled = 0
        let outcome = await OrderDetailPage.confirmCancel(
            busy: { true }, dropWaitingMove: {}, lookAgain: { ("post", false) },
            cancel: { cancelled += 1 }, wait: .milliseconds(200), step: .milliseconds(20))
        XCTAssertEqual(outcome, .busy, "the page says busy (job.cancel.busy)")
        XCTAssertEqual(cancelled, 0)
        XCTAssertNotEqual(L10n.tr("job.cancel.busy"), "job.cancel.busy")
    }

    /// The job is looked at again before the write: moved to cancelled,
    /// voided, or gone meanwhile, nothing is written.
    func testTheJobIsLookedAtAgainBeforeTheWrite() async {
        for now in [("cancelled", false), ("completed", true), ("quote", false)] as [(String, Bool)] {
            var cancelled = 0
            let outcome = await OrderDetailPage.confirmCancel(
                busy: { false }, dropWaitingMove: {}, lookAgain: { now }, cancel: { cancelled += 1 })
            XCTAssertEqual(outcome, .notCancellable, "\(now)")
            XCTAssertEqual(cancelled, 0)
        }
        let gone = await OrderDetailPage.confirmCancel(busy: { false }, dropWaitingMove: {}, lookAgain: { nil }, cancel: {})
        XCTAssertEqual(gone, .notCancellable)
        XCTAssertEqual(client().cancelSnapshot(orderId: "J-1")?.status, "printing")
        XCTAssertNil(client().cancelSnapshot(orderId: "J-9"))
    }

    /// A stage tap waiting under Undo (QC → Completed) is dropped by a cancel:
    /// it is never sent, so no filament, completion or customer message for a
    /// job being cancelled. Handed over sends it instead.
    func testCancelDropsTheWaitingMoveAndHandedOverSendsIt() async {
        let moves = DeferredMove()
        moves.delay = .milliseconds(150)
        var sent = 0
        await moves.start(.init(orderId: "J-1", reference: "J-1", to: "completed")) { sent += 1 }
        var order: [String] = []
        _ = await OrderDetailPage.confirmCancel(
            busy: { false }, dropWaitingMove: { moves.undo(); order.append("drop") },
            lookAgain: { ("post", false) }, cancel: { order.append("cancel") })
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(sent, 0, "the waiting move ran after a cancel")
        XCTAssertEqual(order, ["drop", "cancel"])
        XCTAssertNil(moves.pending)

        await moves.start(.init(orderId: "J-4", reference: "J-4", to: "completed")) { sent += 1 }
        await moves.send()
        XCTAssertEqual(sent, 1, "Handed over's flush sends it")
    }

    /// A cancel never goes as a PATCH: a job this book does not hold is
    /// refused here (it would be 400 "Invalid status" on the Mac).
    func testACancelTheBookCannotMakeIsRefusedNotPatched() async {
        StepMac.unreachable = false
        let api = client()
        do {
            _ = try await api.updateOrderStatus(orderId: "J-9", status: "cancelled")
            XCTFail("a cancel of a job not in the book went on")
        } catch {}
        XCTAssertFalse(StepMac.asked.contains { $0.hasPrefix("PATCH") }, "\(StepMac.asked)")
    }

    /// Waiting to send words the cancel in the app's language, not "cancelled".
    func testTheWaitingRowSaysCancelledInWords() async throws {
        let api = client()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled")
        let entry = try XCTUnwrap(EditJournal.read(book).last)
        let title = WaitingEditsSection.title(entry)
        XCTAssertTrue(title.hasSuffix(" → " + L10n.tr("status.cancelled")), title)
    }

    // MARK: - Delivered

    func testHandedOverRunsTheRuleAndStaysCompleted() async throws {
        let api = client()
        XCTAssertTrue(api.mayMarkDelivered)
        try await api.markDelivered(orderId: "J-4")
        let after = try row("printLog", "J-4")
        XCTAssertEqual(after["status"], .string("completed"), "Delivered is a stage, not a status")
        guard case .string(let at)? = after["deliveredAt"] else { return XCTFail("no deliveredAt") }
        XCTAssertFalse(at.isEmpty)
        guard case .array(let history)? = after["statusHistory"], case .object(let last)? = history.last else {
            return XCTFail("no history line")
        }
        XCTAssertEqual(last["status"], .string("delivered"))
        let entry = try XCTUnwrap(EditJournal.read(book).last)
        XCTAssertEqual(entry.kind, BookEdit.Kind.markDelivered.rawValue)
        XCTAssertFalse(BookEdit.Kind.markDelivered.isMoney)

        // The rule now rings Delivered, and the page draws the six.
        let answer = await api.nextSteps(orderId: "J-4")
        let rule = try XCTUnwrap(answer)
        XCTAssertEqual(JobSteps.trackCurrent(rule), .delivered)
        XCTAssertEqual(OrderDetailContent.stages(from: rule.track), [.pending, .printing, .post, .qc, .completed, .delivered])

        // A second tap changes nothing.
        let bytes = try book.read()
        try await api.markDelivered(orderId: "J-4")
        XCTAssertEqual(try book.read(), bytes)
    }

    // MARK: - Written over what was read (follow-up 4 of the #3404 review)

    /// Something else edits the job between the read and the write.
    private func edit(_ id: String, _ change: (inout [String: JSONValue]) -> Void) throws {
        try book.updateRecord(BookEdit(.moveJob, id), collection: "printLog", id: id, change: change)
    }

    private func historyStatuses(_ id: String) throws -> [String] {
        guard case .array(let h)? = try row("printLog", id)["statusHistory"] else { return [] }
        return h.compactMap { if case .object(let o) = $0, case .string(let s)? = o["status"] { return s } else { return nil } }
    }

    /// A history line written meanwhile (a pull, another phone) is kept: the
    /// write that found it is read again, and the rule's history is built on it.
    func testDeliveredKeepsALineWrittenWhileTheRuleRan() async throws {
        let api = client()
        let engine = try await XCTUnwrap(api.reader).sharedEngine()
        var runs = 0
        try await api.stampOverWhatWasRead(BookEdit(.markDelivered, "J-4"), orderId: "J-4", book: book,
                                           field: "deliveredAt", refusal: "job.handover.refused",
                                           alreadyDone: { _ in false }) { order in
            runs += 1
            if runs == 1 {
                try self.edit("J-4") { r in
                    var h: [JSONValue] = { if case .array(let a)? = r["statusHistory"] { return a } else { return [] } }()
                    h.append(.object(["status": .string("note-from-the-mac"), "at": .string("2026-12-16T09:00:00.000Z")]))
                    r["statusHistory"] = .array(h)
                }
            }
            let out = try await engine.markDelivered(order: order, now: Date())
            guard out.ok, case .object(let o)? = out.order else { return nil }
            return o
        }
        XCTAssertEqual(runs, 2, "read again after the race")
        let lines = try historyStatuses("J-4")
        XCTAssertTrue(lines.contains("note-from-the-mac"), "\(lines)")
        XCTAssertEqual(lines.last, "delivered")
        XCTAssertNotNil(try row("printLog", "J-4")["deliveredAt"])
    }

    /// A job moved out of Completed meanwhile is not stamped: read again, the
    /// rule refuses it.
    func testAJobMovedMeanwhileIsNotStamped() async throws {
        let api = client()
        let engine = try await XCTUnwrap(api.reader).sharedEngine()
        var runs = 0
        do {
            try await api.stampOverWhatWasRead(BookEdit(.markDelivered, "J-4"), orderId: "J-4", book: book,
                                               field: "deliveredAt", refusal: "job.handover.refused",
                                               alreadyDone: { _ in false }) { order in
                runs += 1
                if runs == 1 { try self.edit("J-4") { $0["status"] = .string("qc") } }
                let out = try await engine.markDelivered(order: order, now: Date())
                guard out.ok, case .object(let o)? = out.order else { return nil }
                return o
            }
            XCTFail("a job moved back to QC was handed over")
        } catch {}
        XCTAssertNil(try row("printLog", "J-4")["deliveredAt"])
        XCTAssertEqual(try row("printLog", "J-4")["status"], .string("qc"))
    }

    /// Delivered meanwhile by someone else: nothing more is written.
    func testDeliveredMeanwhileWritesNothingMore() async throws {
        let api = client()
        let engine = try await XCTUnwrap(api.reader).sharedEngine()
        var snapshot: [String: JSONValue]?
        var runs = 0
        try await api.stampOverWhatWasRead(BookEdit(.markDelivered, "J-4"), orderId: "J-4", book: book,
                                           field: "deliveredAt", refusal: "job.handover.refused",
                                           alreadyDone: { o in
            if case .string(let at)? = o["deliveredAt"], !at.isEmpty { return true } else { return false }
        }) { order in
            runs += 1
            try self.edit("J-4") { $0["deliveredAt"] = .string("2026-12-15T08:00:00.000Z") }
            snapshot = try self.row("printLog", "J-4")
            let out = try await engine.markDelivered(order: order, now: Date())
            guard out.ok, case .object(let o)? = out.order else { return nil }
            return o
        }
        XCTAssertEqual(runs, 1)
        XCTAssertEqual(try row("printLog", "J-4"), snapshot, "the other hand-over's day is kept")
    }

    /// A record that keeps changing is refused after three tries, not written blind.
    func testARecordThatKeepsChangingIsRefused() async throws {
        let api = client()
        var runs = 0
        do {
            try await api.stampOverWhatWasRead(BookEdit(.markShipped, "J-4"), orderId: "J-4", book: book,
                                               field: "shippedAt", refusal: "alert.print.not_shippable",
                                               alreadyDone: { _ in false }) { order in
                runs += 1
                try self.edit("J-4") { r in
                    var h: [JSONValue] = { if case .array(let a)? = r["statusHistory"] { return a } else { return [] } }()
                    h.append(.object(["status": .string("n\(runs)")]))
                    r["statusHistory"] = .array(h)
                }
                guard case .object(var o) = order else { return nil }
                o["shippedAt"] = .string("2026-12-16T10:00:00.000Z")
                return o
            }
            XCTFail("written over a record that kept changing")
        } catch {}
        XCTAssertEqual(runs, KhaytAPIClient.stampTries)
        XCTAssertNil(try row("printLog", "J-4")["shippedAt"])
    }

    /// Shipped goes through the same compare-and-swap.
    func testShippedGoesThroughTheSameWrite() async throws {
        let api = client()
        try await api.markShipped(orderId: "J-4")
        XCTAssertNotNil(try row("printLog", "J-4")["shippedAt"])
        XCTAssertEqual(try historyStatuses("J-4").last, "shipped")
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Services/KhaytAPIClient.swift"), encoding: .utf8)
        XCTAssertEqual(src.components(separatedBy: "try await stampOverWhatWasRead(").count - 1, 2,
                       "markShipped and markDelivered both write through it")
    }

    func testAnUnfinishedJobIsNotHandedOver() async throws {
        let before = try book.read()
        let api = client()
        do {
            try await api.markDelivered(orderId: "J-1")
            XCTFail("a printing job was handed over")
        } catch {}
        XCTAssertEqual(try book.read(), before)
    }

    func testWithoutTheBookDeliveredIsNotWritten() async throws {
        let before = try book.read()
        let api = client(role: "manager")
        do {
            try await api.markDelivered(orderId: "J-4")
            XCTFail("a phone without the book marked Delivered")
        } catch {}
        XCTAssertEqual(try book.read(), before)
        XCTAssertTrue(StepMac.asked.filter { $0.contains("/api/orders/") }.isEmpty, "no route takes it yet")
    }

    // MARK: - The track

    private func node(_ stage: String, _ state: String) throws -> KhaytEngine.NextSteps.TrackNode {
        try JSONDecoder().decode(KhaytEngine.NextSteps.TrackNode.self,
                                 from: Data(#"{"stage":"\#(stage)","state":"\#(state)","at":""}"#.utf8))
    }

    func testTheTrackIsTheRulesOwnWithTheFiveAsFallback() throws {
        XCTAssertEqual(OrderDetailContent.stages(from: nil), [.pending, .printing, .post, .qc, .completed])
        XCTAssertEqual(OrderDetailContent.stages(from: []), OrderDetailContent.fallbackStages)
        let seven = try ["quote", "pending", "printing", "post", "qc", "completed", "shipped"].map { try node($0, "done") }
        XCTAssertEqual(OrderDetailContent.stages(from: seven), [.quote, .pending, .printing, .post, .qc, .completed, .shipped])
        let odd = try [node("pending", "done"), node("teleported", "current")]
        XCTAssertEqual(OrderDetailContent.stages(from: odd), OrderDetailContent.fallbackStages, "not drawn half-known")
        XCTAssertEqual(OrderDetailContent.ringed(.delivered, on: OrderDetailContent.fallbackStages), .completed)
        XCTAssertEqual(OrderDetailContent.ringed(.delivered, on: OrderDetailContent.stages(from: seven) + [.delivered]), .delivered)
    }

    func testWhatATapDoesNothingOn() {
        XCTAssertEqual(OrderDetailContent.inert(status: "completed", current: .completed, mayMarkDelivered: true), [.quote, .shipped])
        XCTAssertTrue(OrderDetailContent.inert(status: "completed", current: .completed, mayMarkDelivered: false).contains(.delivered),
                      "another phone shows Delivered and does not set it")
        XCTAssertTrue(OrderDetailContent.inert(status: "qc", current: .qc, mayMarkDelivered: true).contains(.delivered),
                      "only a finished job is handed over")
        XCTAssertTrue(OrderDetailContent.inert(status: "completed", current: .delivered, mayMarkDelivered: true).contains(.completed))
    }

    /// The Mac's `StageTrack.labelled`: five or fewer all named; more, the
    /// ringed one and the one either side.
    func testTheTrackIsNamedByTheMacsRule() {
        XCTAssertTrue((0..<5).allSatisfy { StageStepper.labelled($0, current: 0, count: 5) })
        XCTAssertEqual((0..<7).filter { StageStepper.labelled($0, current: 6, count: 7) }, [5, 6])
        XCTAssertEqual((0..<6).filter { StageStepper.labelled($0, current: 4, count: 6) }, [3, 4, 5])
        XCTAssertEqual((0..<7).filter { StageStepper.labelled($0, current: 0, count: 7) }, [0, 1])
    }

    /// The named words never overlap and never leave the card, wherever the
    /// ringed stage is, even at their widest.
    func testTheNamedWordsKeepApartAndInside() {
        let width: CGFloat = 344
        for count in [6, 7] {
            for current in 0..<count {
                let cols = (0..<count).filter { StageStepper.labelled($0, current: current, count: count) }
                let layout = TrackLabels(count: count, columns: cols)
                let s = layout.share(width)
                let widths = cols.map { _ in s }
                let xs = layout.lefts(widths: widths, width: width)
                XCTAssertGreaterThanOrEqual(xs.first ?? -1, 0, "\(count)/\(current) leaves the card at the start")
                XCTAssertLessThanOrEqual((xs.last ?? 0) + (widths.last ?? 0), width + 0.001, "\(count)/\(current) leaves the card at the end")
                for k in xs.indices.dropFirst() {
                    XCTAssertGreaterThanOrEqual(xs[k], xs[k - 1] + widths[k - 1] + TrackLabels.gap - 0.001, "\(count)/\(current) words overlap")
                }
                XCTAssertGreaterThan(s, 50, "a share too small to read (\(count)/\(current)): \(s)")
            }
        }
    }

    /// The stepper draws what it is given, and the page gives it the rule's
    /// stages: no literal list of five outside the fallback.
    func testTheStepperDrawsTheRulesStages() throws {
        let src = try Self.page()
        XCTAssertTrue(src.contains("StageStepper(stages: stages,"))
        XCTAssertEqual(src.components(separatedBy: "[.pending, .printing, .post, .qc, .completed]").count - 1, 1,
                       "the five appear once: the fallback")
    }

    private static func page() throws -> String {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/OrderDetailPage.swift")
        return try String(contentsOf: url, encoding: .utf8)
    }
}

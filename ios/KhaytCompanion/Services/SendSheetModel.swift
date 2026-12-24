import Foundation
import Observation

/// What the Send to printer sheet holds and does, apart from drawing it, so a
/// test can press its buttons. A start goes out from one place only: `send`
/// with `start: true`, which the sheet calls from the start question.
@MainActor @Observable
final class SendSheetModel {

    /// The printer chosen. What another one can run, and whether it may
    /// start, are its own.
    var machineId = "" {
        didSet {
            guard machineId != oldValue else { return }
            start = false
            result = nil
            pending = nil
            bedProblem = nil
        }
    }
    var answer: PrinterSend.FilesAnswer?
    var fileId: String? {
        didSet {
            guard fileId != oldValue else { return }
            result = nil
            pending = nil
        }
    }
    /// Off on every open; never carried from the last send.
    var start = false {
        didSet { if start != oldValue { pending = nil } }
    }
    private(set) var loading = false
    /// The send in flight: one id per tap, reused for a retry.
    private(set) var pending: PrinterSend.Body?
    /// When it was tapped; a retry keeps it (`PrinterSend.isSameSend`).
    @ObservationIgnored private var askedAt = ContinuousClock.now
    private(set) var sending = false
    /// Whether the last send asked for a start, for the words of its answer.
    private(set) var askedToStart = false
    var result: PrinterSend.Answer?

    /// The printer the bed question on screen is about: the one the answer goes
    /// to, whatever is chosen by then.
    private(set) var bedAsked: String?
    var askingBed = false
    private(set) var clearing = false
    /// Why "Bed is clear" was not recorded; the button stays.
    private(set) var bedProblem: String?

    /// The bed is what stops a start.
    var bedWhy: String? { PrinterSend.bedWhy(result, answer?.printer) }
    var mayStart: Bool { answer?.printer?.mayStart == true && bedWhy == nil }

    /// `keepingFile`: asked again for the same printer, so the file stays as chosen.
    func load(jobId: String, road: any PrinterSendRoad, keepingFile: Bool = false) async {
        guard !machineId.isEmpty else { return }
        loading = true
        let asked = machineId
        let got = await road.files(machineId: asked, jobId: jobId)
        // Another printer was chosen meanwhile: its own answer is on the way,
        // and whether this one may start says nothing about it.
        guard asked == machineId else { return }
        loading = false
        answer = got
        fileId = keepingFile ? PrinterSend.fileAfterReload(fileId, got.files ?? []) : PrinterSend.openingFile(got.files ?? [])
        if got.printer?.mayStart != true { start = false }
    }

    // MARK: The bed

    /// "Bed is clear" tapped: the question, about the printer chosen now.
    func askBed() {
        bedAsked = machineId
        bedProblem = nil
        askingBed = true
    }

    /// The question answered. It starts nothing and turns nothing on: the
    /// computer is asked again whether a start may go, and its answer is what
    /// the sheet shows. `name`: a printer's name, for the words.
    func sayBedClear(jobId: String, road: any PrinterSendRoad, clearBed: (@MainActor (String) async -> PrinterReply)?,
                     name: (String) -> String) async {
        guard let asked = bedAsked, !clearing, !sending else { return }
        bedAsked = nil
        // The look was at the printer in the question, not at this one.
        guard asked == machineId else {
            bedProblem = L10n.format("send.bed.other_printer", name(asked))
            return
        }
        guard let clearBed else {
            bedProblem = L10n.tr("send.bed.left_wifi")
            return
        }
        clearing = true
        defer { clearing = false }
        let said = await clearBed(asked)
        guard asked == machineId else { return }
        guard said.ok else {
            bedProblem = said.bedClearSentence
            return
        }
        bedProblem = nil
        start = false
        result = nil
        pending = nil
        await load(jobId: jobId, road: road, keepingFile: true)
    }

    // MARK: The send

    /// Nothing heard, nothing readable, or a computer with no time to judge it
    /// (neither computer keeps "busy" as a refusal, `keepsRefusal`): "Try
    /// again" sends the same id, which starts at most once.
    static func mayGoAgain(_ a: PrinterSend.Answer) -> Bool {
        !a.ok && ["no-answer", "unreachable", "unreadable", "busy"].contains(a.reason ?? "unreadable")
    }

    /// What came back. A start refused for any reason turns the switch off, so
    /// the next Send is a file alone unless the person turns it on again.
    func take(_ a: PrinterSend.Answer) {
        result = a
        if !Self.mayGoAgain(a), !a.ok || a.state == "failed" { start = false }
        guard let why = PrinterSend.bedWhy(a, nil) else { return }
        bedProblem = nil
        // Newer than the files list, and it outlives this answer: a file sent
        // alone next must not give the switch back.
        // Read first: read inside the assignment, `answer` is in use twice and the app stops.
        let state = answer?.printer?.state
        answer?.printer = .init(state: state, mayStart: false, why: why)
    }

    /// One tap: a new send id. `again`: the same body, the same id.
    func send(jobId: String, start wanted: Bool, again: Bool = false, road: any PrinterSendRoad, watch: SendWatch) async {
        // Another computer's yes can arrive under an open question.
        guard let fileId, !sending else { return }
        hope?.cancel()
        let body: PrinterSend.Body
        if again {
            guard let held = pending else { return }
            body = held
        } else {
            // The list read again under the open question can have turned it off.
            guard !wanted || (start && mayStart) else { return }
            body = PrinterSend.Body(sendId: PrinterSend.newSendId(), jobId: jobId, file: fileId, start: wanted)
            pending = body
            askedAt = .now
        }
        askedToStart = body.start
        shownSend = body.sendId
        let asked = askedAt
        sending = true
        defer { sending = false }
        let printer = machineId
        // The send itself is never cut short by closing the sheet: it was asked for.
        let got = again ? await PrinterSend.again(body, askedAt: asked, on: printer, road: road)
            : await road.send(machineId: printer, body: body, askedAt: asked)
        take(got)
        // Too old to be the same send any more: Send (and its ask) is the way.
        if got.reason == PrinterSend.tooOld { pending = nil }
        // The upload runs on the Mac: ask how it went for as long as the
        // sheet is open (an upload can take minutes).
        let follow = { @MainActor in
            await watch.follow(ask: { await PrinterSend.state(of: body, askedAt: asked, on: printer, road: road) }) { self.take($0) }
        }
        if got.isSending { await follow() }
        guard got.staysOpen else { return }
        // Shown now, and Try again is there now. Another computer may still be
        // the one that sends it: its yes replaces this, for this send only.
        hope = Task { [weak self] in
            guard let yes = await road.better(sendId: body.sendId), !Task.isCancelled, let self,
                  !self.sending, self.shownSend == body.sendId, self.result?.staysOpen == true else { return }
            self.sending = true
            defer { self.sending = false }
            self.take(yes)
            if yes.isSending { await follow() }
        }
    }

    /// Waits for a better answer to the send on screen.
    @ObservationIgnored private var hope: Task<Void, Never>?
    /// The send `result` is about, kept when the switch is turned after it.
    @ObservationIgnored private var shownSend: String?
}

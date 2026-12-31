import CryptoKit
import Foundation
import KhaytCore

/// A paired phone sending a job's sliced file to a printer (Dev Hub, Dec 20;
/// docs/LAN_API.md "Send to printer", the contract of #3503).
///
/// The Mac's own Send sheet asked from the phone. The phone never holds the
/// file and never talks to the printer: it names a printer, a job and a file id
/// this Mac listed for that job, and the Mac sends its own bytes through
/// `sendToPrinter`, the one door every send goes through, with the shared checks
/// in front of it. What both ends agree on (the list's order, reading the body,
/// whether a start is allowed, the phone's words) is `PhonePrinterSend` in
/// KhaytCore, held to `test/fixtures/phone-printer-send-vectors.json`.
///
/// Three rules this file exists to keep:
///
/// - **A start only on an idle printer whose bed was said clear after its last
///   print** (`PhonePrinterSend.startGate`), asked again inside `sendToPrinter`
///   immediately before the upload. Otherwise the whole request is refused with
///   the reason; nothing is uploaded "instead".
/// - **Only a file this Mac listed for that job.** The phone sends back an id,
///   never a path; an id not in the job's list now is `404 no-file`.
/// - **At most once per `sendId`**, across a restart (`PhoneSendLog`): 30 days for
///   a send that starts a print, 24 hours for one that only sends the file. A retry
///   is told how the first went and sends nothing. A send this Mac cannot write
///   down is refused before anything reaches the printer.
/// - **A Stop said meanwhile calls a start off** (`Shop+PhoneStops`), up to the last look
///   before the upload; after it, the print is stopped as soon as the printer has it.
/// - **One computer per relayed send** (`RelayedSendTurn`): it is claimed in the cloud
///   before the upload. Another computer had it: nothing is sent or said, and the
///   sendId is remembered. Not known: nothing is sent, and the sendId is over.
///
/// Reached from `LanServer` (signed, enrolled phones whose role allows
/// `machines:control` and the shop's per-printer "send") and from the cloud
/// relay (`CloudPrinterCommands`, verbs `files`, `send`, `send-status`).
extension Shop {
    /// A relayed start (or Resume) older than this is `stale`. Under the 45 s after which
    /// the phone says "no answer" (Dev Hub, Dec 22): nothing may move after that.
    nonisolated static let relayedStartMaxAge: TimeInterval = 40
    /// A relayed Stop's: it fails safe, but may meet the NEXT print.
    nonisolated static let relayedStopMaxAge: TimeInterval = 60

    /// This Mac's handle for a file: `f` and 31 hex digits of the SHA-256 of
    /// its path. Stable while the file is where it is, and never a path.
    nonisolated static func phoneFileId(_ url: URL) -> String {
        let digest = SHA256.hash(data: Data(url.standardizedFileURL.path.utf8))
        return "f" + digest.map { String(format: "%02x", $0) }.joined().prefix(31)
    }

    /// The files a phone may name for `job`: what the Mac's Send sheet offers
    /// (the sliced files beside the job's models, then the models), each with
    /// its handle.
    func phoneSendFiles(for job: Order) -> [(id: String, url: URL)] {
        var urls = slicedFiles(for: job)
        for model in modelFiles(for: job) where !urls.contains(model) { urls.append(model) }
        return urls.map { (Self.phoneFileId($0), $0) }
    }

    /// When a sliced file was written, for the list; nil for a model.
    static func slicedAt(_ url: URL) -> String? {
        guard PhonePrinterSend.kindOf(url.lastPathComponent) != nil,
              let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        else { return nil }
        return ShopEventPublisher.stamp(date)
    }

    /// How old a printer's answer may be and still let a phone start a print.
    /// The poll runs every ten seconds, so a good answer is never older than
    /// that while the watch runs. An older one comes from a stalled loop or a
    /// Mac just back from sleep, so the printer is unknown.
    nonisolated static let phoneStartFreshFor: TimeInterval = 90

    /// Whether a phone could start a print on `machine` now: nil, or why not.
    ///
    /// Only a FRESH answer counts. A failed poll (unreachable, 401/403) leaves
    /// no status, and an answer older than `phoneStartFreshFor` is ignored.
    /// Either way the printer is unknown, and unknown is `not-idle`: the last
    /// "idle" heard is never passed on (the desktop's Fable review, Dec 21).
    func phoneStartGate(_ machine: Machine, now: Date = Date()) -> String? {
        guard case .object(let row)? = machineRow(machine.id) else { return "bed-unknown" }
        return phoneStartGate(row, id: machine.id, now: now)
    }

    /// The same, on the machine's row as the book holds it.
    func phoneStartGate(_ row: [String: JSONValue], id: Machine.ID, now: Date) -> String? {
        var live: [String: JSONValue] = [:]
        // What was heard from the printer this record USED to be says nothing here.
        if let held = machines.first(where: { $0.id == id }) { printers.forgetIfOther(id, held.identity, shop: self) }
        // When the printer last did anything (`bedChangedAt`): the clear must be later.
        if let changed = printers.bedChangedAt(id) { live["lastActivityAt"] = .number(changed.timeIntervalSince1970 * 1000) }
        if let seen = printers.readings[id], let state = seen.status?.state,
           now.timeIntervalSince(seen.at) <= Self.phoneStartFreshFor {
            live["state"] = .string(state)
        }
        // The jobs as the book holds them: their finishes, and the print runs
        // started on this machine (a start after the clear is on the bed).
        var book: [JSONValue] = []
        if case .array(let log)? = lanBook["printLog"] { book = log }
        // Busy: this Mac is sending to or commanding it now; it may still read idle.
        return PhonePrinterSend.startGate(machine: row, live: live,
                                          lastFinishedByMachine: PhonePrinterSend.lastFinishedByMachine(book),
                                          lastStartedByMachine: PhonePrinterSend.lastStartedByMachine(book),
                                          busy: printerBusy.contains(id) || sendingTo[id] != nil)
    }

    /// Whether this Mac has a current reading of the printer: what `phoneStartGate` goes by.
    func phoneSees(_ id: Machine.ID, now: Date = Date()) -> Bool {
        guard let seen = printers.readings[id], let state = seen.status?.state, !state.isEmpty else { return false }
        return now.timeIntervalSince(seen.at) <= Self.phoneStartFreshFor
    }

    private nonisolated static func refuse(_ status: Int, _ reason: String,
                                           _ more: [String: JSONValue] = [:]) -> (Int, String) {
        var body: [String: JSONValue] = ["ok": .bool(false), "reason": .string(reason)]
        for (k, v) in more { body[k] = v }
        return (status, jsonText(body))
    }

    /// Why a send is "busy" (or its start refused) when another copy of Khayt has the book. Beside the reason,
    /// not in its place: a phone that doesn't know this word still asks again.
    nonisolated static let otherCopyWhy = "other-copy"
    nonisolated static let otherCopyHasIt: [String: JSONValue] = [
        "why": .string(otherCopyWhy), "message": .string("Another copy of Khayt on this Mac holds the book")]

    nonisolated static func jsonText(_ object: [String: JSONValue]) -> String {
        (try? String(decoding: JSONEncoder().encode(JSONValue.object(object)), as: UTF8.self))
            ?? #"{"ok":false,"reason":"encode"}"#
    }

    /// The machine a phone named, or the refusal: `503 busy` while starting,
    /// `404 not-found`, `409 not-connected` / `not-watched` (and a printer
    /// under service or retired, which nobody is there to take a print off).
    private func phoneSendMachine(_ machineId: String) -> Result<Machine, PhoneRefusal> {
        guard engine != nil else { return .failure(.init(503, "busy")) }
        guard let machine = machinesInUse.first(where: { $0.id == machineId }) else {
            return .failure(.init(404, "not-found"))
        }
        if let why = PrinterWatch.notWatched(machine) {
            return .failure(.init(409, why == .noConnection ? "not-connected" : "not-watched"))
        }
        guard sendablePrinters.contains(where: { $0.id == machine.id }) else { return .failure(.init(409, "not-watched")) }
        return .success(machine)
    }

    struct PhoneRefusal: Error {
        let status: Int
        let reason: String
        init(_ status: Int, _ reason: String) { self.status = status; self.reason = reason }
    }

    /// Whether a relayed command's stamped role may do `verb` ("control" or
    /// "send") here: the shop's rule with its per-printer limits
    /// (`settings.roleLimits`), as the LAN gate asks of a phone's role. No rule
    /// read yet: no.
    func relayedRoleAllows(_ role: String, verb: String) -> Bool {
        guard let rbac else { return false }
        return rbac.canPrinter(role: role, verb: verb, lockEnabled: true, limits: settingsDict["roleLimits"])
    }

    /// The statuses no print run is written on (`lib/print-runs.js` CLOSED):
    /// a send there would reach the printer and leave the job no record of it.
    nonisolated static let phoneSendClosed: Set<String> = ["completed", "cancelled"]

    /// The job a phone named, or nil when there is none or it is closed. Both
    /// are `404 no-job`, as on the desktop (Fable review, Dec 21).
    func phoneSendJob(_ id: String) -> Order? {
        guard let job = orders.first(where: { $0.id == id }), !Self.phoneSendClosed.contains(job.status) else { return nil }
        return job
    }

    // MARK: - GET /api/printer/{machineId}/files?job=

    func phonePrinterFiles(_ machineId: String, jobId: String?) async -> (Int, String) {
        // lock: system — a paired phone reading which files a job could send; nothing is written
        let machine: Machine
        switch phoneSendMachine(machineId) {
        case .failure(let r): return Self.refuse(r.status, r.reason)
        case .success(let m): machine = m
        }
        guard let engine, let jobId, PhonePrinterSend.isJobId(jobId),
              let job = phoneSendJob(jobId) else { return Self.refuse(404, "no-job") }
        let type = machine.printerApi?.type ?? ""
        var urls: [String: URL] = [:]
        var files: [PhonePrinterSend.File] = []
        for (id, url) in phoneSendFiles(for: job) where urls[id] == nil {
            urls[id] = url
            files.append(.init(id: id, name: url.lastPathComponent, slicedAt: Self.slicedAt(url)))
        }
        let rows: [PhonePrinterSend.Row]
        do {
            rows = try await PhonePrinterSend.fileRows(type, files) { type, name in
                let fit = try await PrinterSend.fit(type: type, name: name, engine: engine)
                return (fit.ok, fit.code)
            }
        } catch {
            return Self.refuse(503, "busy")
        }
        var out: [JSONValue] = []
        for row in rows {
            var found: [KhaytEngine.SendFinding]?
            if row.sendable, let url = urls[row.id] { found = await sendAnswer(url, on: machine, engine: engine, route: .phone)?.answer.findings }
            out.append(Self.fileRowJSON(row, findings: found))
        }
        let why = phoneStartGate(machine)
        let state = printers.readings[machine.id]?.status?.state
        let printer: [String: JSONValue] = ["state": state.map(JSONValue.string) ?? .null, "mayStart": .bool(why == nil),
                                            "why": why.map(JSONValue.string) ?? .null]
        return (200, Self.jsonText(["ok": .bool(true), "files": .array(out), "printer": .object(printer)]))
    }

    /// A files row as the phone reads it. `findings` on a sendable row: `[]` when
    /// the shared check ran and found nothing, LEFT OUT when it could not be asked or the
    /// file's contents were not read (nil: a .bgcode), so a phone never reads "not checked" as "clean".
    nonisolated static func fileRowJSON(_ row: PhonePrinterSend.Row, findings: [KhaytEngine.SendFinding]?) -> JSONValue {
        guard case .object(var o) = row.json else { return row.json }
        if row.sendable, let findings { o["findings"] = .array(findings.map(findingJSON)) }
        return .object(o)
    }

    nonisolated static func findingJSON(_ f: KhaytEngine.SendFinding) -> JSONValue {
        var row: [String: JSONValue] = ["code": .string(f.code), "severity": .string(f.severity)]
        if let start = f.start { row["start"] = .string(start) }
        return .object(row)
    }

    // MARK: - POST /api/printer/{machineId}/send

    /// `who`: who asked: `device:<id>` on the LAN, `account:<id>` through the
    /// relay. A send is answered only to whoever made it.
    /// `relayedAt`: when a relayed command was said (the oldest of its stamps;
    /// nil on the LAN).
    /// `askTurn`: a relayed command's claim on the send, asked at most once. Nothing is
    /// uploaded before it says `go`. Nil on the LAN. `order`: the command's row in the cloud.
    /// `again`: a repeat that waited for the first one's answer.
    func phonePrinterSend(_ machineId: String, body value: JSONValue?, who: String, relayedAt: Date? = nil,
                          now: Date = Date(), askTurn: SendClaim? = nil, order: Int? = nil,
                          note: RelayNote? = nil, again: Bool = false) async -> (Int, String) {
        // lock: system — a paired phone's send; the LAN route takes a signed enrolled device whose role allows machines:control and the shop's per-printer "send", the relay a sealed command from a write-role member holding the shop key; the phone's role is the authority, so this Mac's staff lock is not asked (sendToPrinter byPhone)
        guard engine != nil else { return Self.refuse(503, "busy") }
        keepPhoneSendsOnDisk()
        let body: PhonePrinterSend.Body
        switch PhonePrinterSend.readBody(value) {
        case .bad(let field): return Self.refuse(400, "bad-body", ["field": field.map(JSONValue.string) ?? .null])
        case .ok(let b): body = b
        }
        // ONCE PER sendId, before anything else is asked: a retry is told how
        // the first went, whatever has changed since, and never sends again.
        if let held = phoneSends.entry(body.sendId, now: now) {
            // `changed` only when it is NOT the same send: the same body to the same
            // printer over the other road (LAN, relay) is a retry, told how it went.
            guard held.machineId == machineId, held.body == body else { return Self.refuse(409, "changed") }
            // Another computer's: quiet to the relay; over the Wi-Fi the phone waits for this
            // Mac, so it is told.
            if held.state == PhoneSendLog.elsewhere {
                return Self.road(held.who) == Self.road(who) ? Self.notMine
                    : (200, Self.jsonText(RelayedSendTurn.ended(body.sendId, RelayedSendTurn.elsewhere)))
            }
            // Its claim is still being asked: whose it is is not known yet.
            if held.unclaimed, held.state == "sending" {
                guard !again, let first = phoneTurns.underway[body.sendId] else { return Self.refuse(503, "busy") }
                return await repeatedAfter(first, machineId, body: value, who: who, relayedAt: relayedAt, now: now, askTurn: askTurn, order: order, note: note)
            }
            if let refused = held.refused {
                if held.unsure == true { note?.unsure = true }
                return (refused.status, refused.answer)
            }
            return (200, Self.jsonText(held.answer(body.sendId)))
        }
        // OVER THE WI-FI, only the copy that owns the book sends, read fresh from the file: two copies of
        // Khayt open on one book each know a printer the other may be sending to. "busy" is asked again by
        // the phone itself, and nothing is remembered. (The relay asks before it hands a command over, and its
        // claim keeps a second computer from starting.) Asked again before the upload and before the start.
        let build = source.build
        func otherCopy() -> Bool {
            guard askTurn == nil, relayedAt == nil, let build else { return false }
            return !StoreLock.weOwnIt(build)
        }
        if otherCopy() { return Self.refuse(503, "busy", Self.otherCopyHasIt) }
        // CLAIMED NOW, before the first await (Fable, #3504 review): this runs on
        // the main actor, so nothing else reads the log between the check above
        // and this line. A second request with the same sendId that arrives
        // while this one awaits the checks is a repeat, never a second send.
        // A refusal below settles it (`refuse`).
        let sendId = body.sendId
        let claim = PhoneSendLog.Entry(machineId: machineId, body: body, who: who, state: "sending", at: now, relayed: askTurn != nil)
        let kept = phoneSends.put(sendId, claim)
        // A REFUSED START STAYS REFUSED (the #3540 review, M1; Dev Hub, Dec 22): a phone
        // that slept before it read this answer asks the same send again, perhaps the next
        // morning, when somebody has cleared the bed or changed the spool: forgotten, it
        // would start then with nobody expecting it. The repeat is given this same answer.
        // A person who still wants it taps Send again, which is a new sendId. Only "busy"
        // gives the claim back: the phone asks that one again itself. So does a file sent
        // without a start, which moves nothing.
        let came = phoneSendClock()
        let start = body.start ? phoneTurns.begin(machineId, said: Self.saidHere(relayedAt ?? now, now: now, local: came, order: order),
                                                  relayed: askTurn != nil) : nil
        let answered = start?.answered ?? PhoneLatch<Bool>()
        phoneTurns.underway[sendId] = answered
        // The upload ends the start itself, once it has it.
        var handedOver = false
        defer {
            phoneTurns.underway[sendId] = nil
            if !handedOver, let start { phoneTurns.end(start, started: false, at: phoneSendClock()) }
            answered.open(true)
        }
        var claimAsked = false
        func turn(_ said: String) async -> RelayedSendTurn.Outcome {
            guard let askTurn, !claimAsked else { return .go }
            claimAsked = true
            let got = await askTurn(Self.object(said))
            phoneSends.settleTurn(sendId, claim, got)
            start?.turn = got
            return got
        }
        /// A Stop said after this start came first: nothing starts. The other computer must
        /// hear it, and only the one that has the send says "stopped".
        func calledOff() async -> (Int, String) {
            let said = Self.jsonText(RelayedSendTurn.ended(sendId, RelayedSendTurn.stopped))
            phoneSends.end(sendId, RelayedSendTurn.stopped)
            switch await turn(said) {
            case .go: return (200, said)
            case .elsewhere: return Self.notMine
            case .unchecked:
                phoneSends.end(sendId, RelayedSendTurn.notClaimed)
                return (200, Self.jsonText(RelayedSendTurn.ended(sendId, RelayedSendTurn.notClaimed)))
            }
        }
        func refuse(_ status: Int, _ reason: String, _ more: [String: JSONValue] = [:]) async -> (Int, String) {
            let answer = Self.refuse(status, reason, more)
            if Self.keepsRefused(start: body.start, reason: reason) {
                phoneSends.keepRefused(sendId, claim, status: answer.0, answer: answer.1, reason: reason, more)
            } else {
                phoneSends.release(sendId)
            }
            // Made without a current reading of the printer: it takes the send from nobody,
            // and a computer that can see the printer speaks first.
            let said = Self.object(answer.1)
            if askTurn != nil, !claimAsked, RelayedSendTurn.claims(said),
               !RelayedSendTurn.claims(said, knows: phoneSees(machineId)) {
                phoneSends.keepUnsure(sendId)
                note?.unsure = true
                return answer
            }
            // The other computer must hear it too, or it starts what this one refused.
            if RelayedSendTurn.claims(said), await turn(answer.1) == .elsewhere { return Self.notMine }
            return answer
        }
        // NOT WRITTEN DOWN, NOT SENT: after a restart this Mac would not know the send,
        // and the phone's retry would print it a second time.
        guard kept else {
            let (why, message) = phoneSends.damaged ? (PhonePrinterSend.whyLogDamaged, PhoneSendLog.damagedMessage)
                : phoneSends.unreadable ? (PhonePrinterSend.whyLogUnreadable, PhoneSendLog.unreadableMessage)
                : (PhonePrinterSend.whyNotSaved, PhonePrinterSend.notSavedMessage)
            return await refuse(PhonePrinterSend.notSavedStatus, PhonePrinterSend.notSavedReason,
                          ["message": .string(message), "why": .string(why)])
        }
        // Asked on arrival, after the checks, and again right before the upload.
        let arrived = phoneSendClock()
        func late() -> Bool {
            guard body.start, let relayedAt else { return false }
            return now.addingTimeInterval(phoneSendClock().timeIntervalSince(arrived)).timeIntervalSince(relayedAt) > Self.relayedStartMaxAge
        }
        if late() { return await refuse(409, "stale") }
        let machine: Machine
        switch phoneSendMachine(machineId) {
        case .failure(let r): return await refuse(r.status, r.reason)
        case .success(let m): machine = m
        }
        guard source.build != nil else { return await refuse(409, "read-only") }
        // Not this Mac's staff lock: the PHONE's role is the authority, already
        // judged by the LAN gate or the relay (`relayedRoleAllows`), as for its
        // pause and stop. A shop whose Mac sits at its lock screen still takes a
        // send from the owner's phone (beta.48 review, M4, decided for Turki).
        // The start gates (start literally true, idle, bed cleared) still hold.
        guard let engine, let job = phoneSendJob(body.jobId) else { return await refuse(404, "no-job") }
        guard let url = phoneSendFiles(for: job).first(where: { $0.id == body.file })?.url else {
            return await refuse(404, "no-file")
        }
        // The shared fit, then the shared checks: what sendToPrinter would
        // refuse, said to the phone with its code rather than as a failed send.
        let fit: KhaytEngine.UploadFit
        do { fit = try await PrinterSend.fit(type: machine.printerApi?.type ?? "", name: url.lastPathComponent, engine: engine) }
        catch { return await refuse(503, "busy") }
        if !fit.ok {
            let code = fit.code ?? "unsupported"
            return await refuse(422, code, code == "wrong_kind" ? ["kind": fit.kind.map(JSONValue.string) ?? .null] : [:])
        }
        // Not asked is not a pass: "busy", which the phone asks again.
        guard let asked = await sendAnswer(url, on: machine, engine: engine, route: .phone)?.answer else { return await refuse(503, "busy") }
        if !asked.send { return await refuse(422, "blocked", ["findings": .array(asked.blocked.map(Self.findingJSON))]) }
        // Nothing shows that the file is for this printer: it may be sent, not started. Said
        // as `blocked`, which every phone has words for: one that does not know a start's
        // `why` says the printer isn't idle. The row is there for a file nobody read, too.
        if body.start, !asked.start {
            let row: JSONValue = .object(["code": .string("not-checked"), "severity": .string("info")])
            return await refuse(422, "blocked", ["findings": .array([row])])
        }
        if let start {
            // A pause or stop said before this start is done with the printer first.
            await PhoneTurns.all(phoneTurns.controls.filter { $0.machineId == machine.id && $0.seq < start.seq }.map(\.done),
                                 within: phoneTurns.turnWait)
            if start.stopped { return await calledOff() }
            // Two starts at once: the one said first has the printer.
            let taken = phoneTurns.starts.contains { $0.machineId == machine.id && $0.seq < start.seq && !$0.stopped }
            if let why = taken ? "not-idle" : phoneStartGate(machine) {
                return await refuse(409, "start-refused", ["why": .string(why)])
            }
        }
        if late() { return await refuse(409, "stale") }
        let sending = Self.jsonText(["ok": .bool(true), "sendId": .string(sendId), "state": .string("sending")])
        // THE CLAIM, after every check and before the upload.
        if askTurn != nil {
            // Busy for anybody else's start while the cloud is asked.
            beginSending(machine.id)
            let got = await turn(sending)
            endSending(machine.id)
            if got == .elsewhere { return Self.notMine }
            if got == .unchecked {
                // A file alone too: the claim may have been taken and its reply lost, so this sendId is over.
                phoneSends.end(sendId, RelayedSendTurn.notClaimed)
                return (200, Self.jsonText(RelayedSendTurn.ended(sendId, RelayedSendTurn.notClaimed)))
            }
            if start?.stopped == true { return await calledOff() }
            // Asked again: the claim took time, and somebody may have started the printer meanwhile.
            if late() { return await refuse(409, "stale") }
            if body.start, let why = phoneStartGate(machine) { return await refuse(409, "start-refused", ["why": .string(why)]) }
        }
        if otherCopy() { return await refuse(503, "busy", Self.otherCopyHasIt) }
        let jobId = job.id
        handedOver = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            var gate: (@MainActor () -> String?)?
            if let start {
                gate = { [weak self] in
                    if start.stopped { return RelayedSendTurn.stopped }
                    guard let self else { return "not-idle" }
                    if otherCopy() { return Self.otherCopyWhy }
                    if let why = late() ? "stale" : self.phoneStartGate(machine) { return why }
                    // From here a Stop can no longer call it off.
                    start.out = true
                    self.phoneTurns.lastOut[machine.id] = start.seq
                    return nil
                }
            }
            let outcome = await self.sendToPrinter(url, machineId: machine.id, startPrint: start != nil, jobId: jobId,
                                                   startGate: gate, byPhone: true, phoneStart: start)
            if start?.stopped == true, case .startRefused = outcome {
                self.phoneSends.end(sendId, RelayedSendTurn.stopped)
            } else {
                self.phoneSends.finish(sendId, outcome)
            }
            if let start { self.phoneTurns.end(start, started: outcome == .sent(started: true), at: self.phoneSendClock()) }
        }
        return (202, sending)
    }

    /// The same send again, while whose it is is still being asked: answered as the first was.
    private func repeatedAfter(_ first: PhoneLatch<Bool>, _ machineId: String, body: JSONValue?, who: String, relayedAt: Date?,
                               now: Date, askTurn: SendClaim?, order: Int?, note: RelayNote?) async -> (Int, String) {
        // lock: callers — phonePrinterSend
        let began = phoneSendClock()
        await first.wait(atMost: phoneTurns.turnWait)
        return await phonePrinterSend(machineId, body: body, who: who, relayedAt: relayedAt,
                                      now: now.addingTimeInterval(phoneSendClock().timeIntervalSince(began)),
                                      askTurn: askTurn, order: order, note: note, again: true)
    }

    /// A relayed send's claim in the cloud: posts what is given as this Mac's answer.
    typealias SendClaim = @MainActor (_ answer: [String: JSONValue]) async -> RelayedSendTurn.Outcome

    /// Another computer has the send. The relay says nothing to it (`CloudPrinterCommands.answer`).
    private nonisolated static let notMine = (404, #"{"ok":false,"reason":"unknown-send"}"#)
    /// The road a phone asked by: "device" (the shop's Wi-Fi) or "account" (the relay).
    private nonisolated static func road(_ who: String?) -> Substring { (who ?? "").prefix { $0 != ":" } }
    private nonisolated static func object(_ text: String) -> [String: JSONValue] {
        if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) { return o }
        return [:]
    }

    /// Whether a refused send keeps its sendId (`refuse` in `phonePrinterSend` says why).
    nonisolated static func keepsRefused(start: Bool, reason: String) -> Bool { start && reason != "busy" }

    /// The send log's file, beside the book this Mac has open. Named once, before the
    /// log is first asked; the sample shop has no file and sends nothing.
    func keepPhoneSendsOnDisk() {
        guard let build = source.build else { return }
        phoneSends.keep(in: build.storeURL.deletingLastPathComponent().appending(path: PhoneSendLog.fileName))
        if phoneSendsDamaged != phoneSends.damaged { phoneSendsDamaged = phoneSends.damaged }
    }

    /// Start a new list in place of a damaged one (the banner's "Clear the list…", asked
    /// first): the damaged file is moved aside, never deleted.
    func clearPhoneSends() {
        guard permitted("settings", "edit") else { return }
        if !phoneSends.startAfresh() { moveProblem = words.callIt("mac.sendlog_not_cleared") }
        phoneSendsDamaged = phoneSends.damaged
    }

    // MARK: - GET /api/printer/sends/{sendId}

    /// Only to whoever made the send (`who`): another device asking is told
    /// there is no such send.
    func phonePrinterSendStatus(_ sendId: String, who: String, now: Date = Date()) -> (Int, String) {
        // lock: system — a paired phone reading how its send went; nothing is written
        keepPhoneSendsOnDisk()
        guard PhonePrinterSend.isSendId(sendId), let held = phoneSends.entry(sendId, now: now), held.who == who,
              // A relayed send is answered for by the computer that has it, and by no other.
              !held.unclaimed else {
            return Self.refuse(404, "unknown-send")
        }
        return (200, Self.jsonText(held.answer(sendId)))
    }
}

/// The sends phones asked for, by `sendId`, in a small file beside the book so a
/// Mac restarted between a send and its retry still knows it. This Mac's own: never
/// in the book, never synced.
///
/// A file, not the defaults (where it was until beta.48): a write to the defaults
/// cannot say that it failed, and a send that cannot be written down is refused.
@MainActor
final class PhoneSendLog {
    nonisolated static let fileName = "mac-phone-printer-sends.json"
    /// Where the log was kept until beta.48; read once, then removed.
    nonisolated static let legacyKey = "phone.printerSends"

    struct Entry: Codable, Equatable {
        let machineId: String
        /// Who made it (`device:<id>` or `account:<id>`).
        let who: String?
        let sendId: String?
        let jobId: String
        let file: String
        let start: Bool
        var state: String
        var reason: String?
        /// Why a start was refused at the last look (`start-refused`): a code the phone words.
        var why: String?
        var message: String?
        /// What the phone was told when a start was refused, said again to a repeat.
        var refused: Refused?
        let at: Double
        /// It came through the relay, and whether this computer has it (`RelayedSendTurn`).
        /// Both missing in a list written before beta.49.
        let relayed: Bool?
        var claimed: Bool?
        /// Refused without a current reading of the printer: nobody was told by a claim.
        var unsure: Bool?
        var unclaimed: Bool { relayed == true && claimed != true }

        struct Refused: Codable, Equatable { let status: Int; let answer: String }

        init(machineId: String, body: PhonePrinterSend.Body, who: String, state: String, at: Date,
             relayed: Bool = false) {
            self.machineId = machineId
            self.who = who
            sendId = body.sendId
            jobId = body.jobId
            file = body.file
            start = body.start
            self.state = state
            self.at = at.timeIntervalSince1970
            self.relayed = relayed ? true : nil
        }

        var body: PhonePrinterSend.Body {
            .init(sendId: sendId ?? "", jobId: jobId, file: file, start: start)
        }

        func answer(_ sendId: String) -> [String: JSONValue] {
            var o: [String: JSONValue] = ["ok": .bool(true), "sendId": .string(sendId), "state": .string(state)]
            if let reason { o["reason"] = .string(reason) }
            if let why { o["why"] = .string(why) }
            if let message { o["message"] = .string(message) }
            return o
        }
    }

    private(set) var entries: [String: Entry] = [:]
    private let memoryOnly: Bool
    private let legacy: UserDefaults?
    private var file: URL?
    /// The file is there and cannot be read, or holds something that is not a log
    /// (Dev Hub, Dec 22): taken for an empty one it would forget every start in it,
    /// so nothing is sent or written over it. It is asked again on the next use.
    private(set) var unreadable = false
    /// Of those, one that reads but holds something else: only clearing it helps.
    private(set) var damaged = false
    nonisolated static let damagedMessage = "The Mac's list of sends from phones is damaged, so it sent nothing to the printer."

    nonisolated static let unreadableMessage = "The Mac could not read its list of sends from phones, so it sent nothing to the printer."

    /// `memoryOnly`: the tests that are not about the file.
    init(memoryOnly: Bool = false, legacy: UserDefaults? = .standard) {
        self.memoryOnly = memoryOnly
        self.legacy = legacy
    }

    /// The last save failed (a full disk), so the file is behind `entries`.
    private var unsaved = false

    /// Names the file and reads it: the first call only, unless that read failed.
    /// Every use comes through here, so what could not be saved is tried again.
    func keep(in url: URL) {
        if unsaved, file != nil, !unreadable { save() }
        guard !memoryOnly, file == nil || unreadable else { return }
        file = url
        unreadable = false
        damaged = false
        var stored: [String: Entry] = [:]
        if FileManager.default.fileExists(atPath: url.path) {
            guard let data = try? Data(contentsOf: url) else {
                unreadable = true
                return
            }
            guard let read = try? JSONDecoder().decode([String: Entry].self, from: data) else {
                unreadable = true
                damaged = true
                return
            }
            stored = read
        }
        let old = legacy?.data(forKey: Self.legacyKey)
        if let old, let before = try? JSONDecoder().decode([String: Entry].self, from: old) {
            stored.merge(before) { mine, _ in mine }
        }
        // What is held already: a start refused while the file could not be read.
        entries = stored.merging(entries) { inFile, _ in inFile }
        // A send still "sending" when this Mac started again was cut off by the
        // quit: it did not finish here, and nothing will finish it. Said as
        // failed, never left "sending" for a phone to wait on for a day.
        var cut = false
        for (id, e) in entries where e.state == "sending" {
            var f = e
            f.state = "failed"; f.reason = "send-failed"; f.message = "interrupted"
            entries[id] = f
            cut = true
        }
        if (cut || old != nil), save(), old != nil { legacy?.removeObject(forKey: Self.legacyKey) }
    }

    /// A new list, the damaged one put beside it. False when it could not be moved or
    /// the new one could not be written; nothing is lost either way.
    func startAfresh() -> Bool {
        guard damaged, let url = file else { return !unreadable }
        let aside = url.deletingPathExtension().appendingPathExtension("damaged.json")
        // Already gone, by hand: nothing to move.
        guard !FileManager.default.fileExists(atPath: url.path) || rename(url.path, aside.path) == 0 else { return false }
        file = nil
        keep(in: url)
        return save()
    }

    func entry(_ sendId: String, now: Date) -> Entry? {
        guard let e = entries[sendId] else { return nil }
        return PhonePrinterSend.remembers(start: e.start, at: e.at, now: now.timeIntervalSince1970) ? e : nil
    }

    /// Whether the entry is on disk. When it is not, it is not held either.
    @discardableResult
    func put(_ sendId: String, _ entry: Entry) -> Bool {
        let now = entry.at
        entries = entries.filter { PhonePrinterSend.remembers(start: $0.value.start, at: $0.value.at, now: now) }
        entries[sendId] = entry
        guard save() else {
            entries.removeValue(forKey: sendId)
            return false
        }
        return true
    }

    /// A claim given back: the send was refused before anything was sent.
    func release(_ sendId: String) {
        guard entries.removeValue(forKey: sendId) != nil else { return }
        save()
    }

    /// A start refused before anything was sent, kept with its answer. When the file
    /// cannot be written it is held until this Mac starts again.
    func keepRefused(_ sendId: String, _ claim: Entry, status: Int, answer: String, reason: String,
                     _ more: [String: JSONValue]) {
        func text(_ key: String) -> String? { if case .string(let s)? = more[key] { return s }; return nil }
        // What is held, when it is: it says whether this computer has the send.
        var e = entries[sendId] ?? claim
        e.state = "failed"
        e.reason = reason == "stale" ? "start-refused" : reason
        e.why = reason == "stale" ? "stale" : text("why")
        e.message = text("message")
        e.refused = .init(status: status, answer: answer)
        entries[sendId] = e
        save()
    }

    func keepUnsure(_ sendId: String) {
        guard entries[sendId] != nil else { return }
        entries[sendId]?.unsure = true
        save()
    }

    /// The `state` of a send another computer took: remembered, so no road sends it from here.
    nonisolated static let elsewhere = "elsewhere"

    /// How the claim on a relayed send went. `unchecked` stays as it is: not known to be this one's.
    func settleTurn(_ sendId: String, _ claim: Entry, _ turn: RelayedSendTurn.Outcome) {
        switch turn {
        case .go:
            guard entries[sendId] != nil else { return }
            entries[sendId]?.claimed = true
        case .elsewhere:
            // Held even when it was given back already, or the disk takes nothing now.
            var e = claim
            e.state = Self.elsewhere
            entries[sendId] = e
        case .unchecked: return
        }
        save()
    }

    /// The send is over and nothing was sent: its claim could not be checked, or a Stop called it off.
    func end(_ sendId: String, _ reason: String) {
        entries[sendId]?.state = "failed"
        entries[sendId]?.reason = reason
        save()
    }

    /// How a send ended. A send the gate stopped at the last moment, or the
    /// checks blocked, is `failed`/`refused`: nothing reached the printer.
    func finish(_ sendId: String, _ outcome: Shop.SendOutcome) {
        guard var e = entries[sendId] else { return }
        switch outcome {
        case .sent(let started): e.state = started ? "printing" : "sent"
        case .failed(let said): e.state = "failed"; e.reason = "send-failed"; e.message = said
        case .blocked(let said): e.state = "failed"; e.reason = "refused"; e.message = said
        case .startRefused(let why): e.state = "failed"; e.reason = "start-refused"; e.why = why
        case .notSent: e.state = "failed"; e.reason = "send-failed"
        }
        entries[sendId] = e
        save()
    }

    /// Whole-file: written beside it, flushed, then put in its place, so a power cut
    /// leaves one or the other whole. False when it is not on disk.
    @discardableResult
    private func save() -> Bool {
        let done = write()
        unsaved = !done
        return done
    }

    private func write() -> Bool {
        // lock: system — this Mac's own record of what phones sent; not the book
        if memoryOnly { return true }
        guard let file, !unreadable, let data = try? JSONEncoder().encode(entries) else { return false }
        let next = file.appendingPathExtension("tmp")
        do {
            try data.write(to: next)
            let handle = try FileHandle(forWritingTo: next)
            defer { try? handle.close() }
            try handle.synchronize()
        } catch { return false }
        return rename(next.path, file.path) == 0
    }
}

extension LanServer {
    /// `/api/printer/{machineId}/files` → the machine.
    nonisolated static func printerFilesPath(_ path: String) -> String? { printerSendRoute(path, "files") }
    /// `/api/printer/{machineId}/send` → the machine.
    nonisolated static func printerSendPath(_ path: String) -> String? { printerSendRoute(path, "send") }

    private nonisolated static func printerSendRoute(_ path: String, _ last: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0].isEmpty, parts[1] == "api", parts[2] == "printer", parts[4] == last,
              parts[3] != "sends", let id = String(parts[3]).removingPercentEncoding, !id.isEmpty else { return nil }
        return id
    }

    /// `/api/printer/sends/{sendId}` → the send id.
    nonisolated static func printerSendStatusPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0].isEmpty, parts[1] == "api", parts[2] == "printer", parts[3] == "sends",
              !parts[4].isEmpty else { return nil }
        return String(parts[4])
    }

    /// The per-printer verb a phone's printer route needs from the shop's
    /// limits (`settings.roleLimits`): "send" for the send routes, else "control".
    nonisolated static func printerVerb(forPath path: String) -> String {
        printerFilesPath(path) != nil || printerSendPath(path) != nil || printerSendStatusPath(path) != nil
            ? "send" : "control"
    }
}

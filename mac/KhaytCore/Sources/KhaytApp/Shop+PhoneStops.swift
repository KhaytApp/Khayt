import Foundation
import KhaytCore

/// A value that comes once, and those who wait for it, each for so long at most.
@MainActor
final class PhoneLatch<Value: Sendable> {
    private(set) var value: Value?
    private var waiting: [UUID: CheckedContinuation<Void, Never>] = [:]

    func open(_ v: Value) {
        guard value == nil else { return }
        value = v
        for id in Array(waiting.keys) { leave(id) }
    }

    /// The value, or nil when it has not come within `limit`.
    @discardableResult
    func wait(atMost limit: Duration) async -> Value? {
        if let value { return value }
        let id = UUID()
        let clock = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: limit) } catch { return }
            self?.leave(id)
        }
        await withCheckedContinuation { waiting[id] = $0 }
        clock.cancel()
        return value
    }

    private func leave(_ id: UUID) { waiting.removeValue(forKey: id)?.resume() }
}

/// What phones asked of each printer that is not over yet, in the order it was said, over
/// both roads. Kept in memory: a Stop that waits is lost when this Mac quits. The
/// desktop's `starts`, `controls`, `gone` and `lastOut` (lib/phone-printer-send-host.js).
@MainActor
final class PhoneTurns {
    struct Ended: Sendable { let started: Bool; let at: Date }
    typealias Reply = (Int, String)
    struct Followed: Sendable { let reply: Reply? }

    /// A phone's send with a start.
    final class Start {
        let machineId: String, seq: Int, said: RelayedSendTurn.Said, relayed: Bool
        /// How the claim on it went.
        var turn: RelayedSendTurn.Outcome?
        /// A Stop called it off.
        var stopped = false
        /// From the last look that lets it go: a Stop can no longer call it off.
        var out = false
        /// The file's name on the printer, once it is known.
        var name = ""
        let over = PhoneLatch<Ended>()
        /// The phone has its answer, so whose the send is, is known.
        let answered = PhoneLatch<Bool>()
        var followed: PhoneLatch<Followed>?
        init(_ machineId: String, seq: Int, said: RelayedSendTurn.Said, relayed: Bool) {
            self.machineId = machineId; self.seq = seq; self.said = said; self.relayed = relayed
        }
    }
    /// A Pause, Resume or Stop.
    final class Control {
        let machineId: String, verb: PrinterVerb, seq: Int
        var stopped = false, out = false
        let done = PhoneLatch<Bool>()
        init(_ machineId: String, _ verb: PrinterVerb, seq: Int) { self.machineId = machineId; self.verb = verb; self.seq = seq }
    }

    /// A start or a Resume waits this long for what was said before it.
    var turnWait: Duration = .seconds(10)
    /// A Stop waits this long for a Resume on its way out.
    var resumeWait: Duration = .seconds(5)
    /// How often a printer that is getting a start is asked for a Stop that waits.
    var stopLook: Duration = .seconds(2)
    /// When the phone hears that it isn't known yet.
    var stopSay: Duration = .seconds(20)
    /// How long a send another computer has is remembered, for a Stop said after it.
    static let goneFor: TimeInterval = 90

    private(set) var starts: [Start] = []
    private(set) var controls: [Control] = []
    private var gone: [(machineId: String, said: RelayedSendTurn.Said, at: Date, turn: RelayedSendTurn.Outcome?)] = []
    /// The last start or Resume that went out to each printer: a Stop still waiting for an
    /// older start ends there.
    var lastOut: [String: Int] = [:]
    /// Sends being checked or claimed, by sendId: a repeat waits for the answer.
    var underway: [String: PhoneLatch<Bool>] = [:]
    private var seq = 0

    func begin(_ machineId: String, said: RelayedSendTurn.Said, relayed: Bool) -> Start {
        seq += 1
        let start = Start(machineId, seq: seq, said: said, relayed: relayed)
        starts.append(start)
        return start
    }

    func end(_ start: Start, started: Bool, at: Date) {
        guard start.over.value == nil else { return }
        starts.removeAll { $0 === start }
        // Not this computer's: another may have it, and its answer to a Stop counts.
        if start.relayed, start.turn != .go { gone.append((start.machineId, start.said, at, start.turn)) }
        start.over.open(Ended(started: started, at: at))
    }

    func enter(_ machineId: String, _ verb: PrinterVerb) -> Control {
        seq += 1
        let control = Control(machineId, verb, seq: seq)
        controls.append(control)
        return control
    }

    func leave(_ control: Control) {
        controls.removeAll { $0 === control }
        control.done.open(true)
    }

    /// How the claims went on the sends this Mac did not take, that a Stop is for.
    func notTaken(_ machineId: String, _ stop: RelayedSendTurn.Said, now: Date) -> [RelayedSendTurn.Outcome?] {
        gone.removeAll { now.timeIntervalSince($0.at) > Self.goneFor }
        return gone.filter { $0.machineId == machineId && RelayedSendTurn.stopReaches(stop, $0.said) }.map(\.turn)
    }

    /// Until every one of `latches` is open, for `limit` in all.
    static func all(_ latches: [PhoneLatch<Bool>], within limit: Duration) async {
        let until = ContinuousClock.now + limit
        for latch in latches {
            let left = until - ContinuousClock.now
            guard left > .zero else { return }
            await latch.wait(atMost: left)
        }
    }
}

/// A STOP REACHES A START THAT IS STILL UNDER WAY (Dev Hub, Dec 24). Said while a start was
/// being checked, claimed or uploaded, it found an idle printer and did nothing, and then
/// the print began. Now that start is called off, or stopped as soon as the printer has it.
/// What was asked of one printer keeps its order: a start and a Resume wait for the pause or
/// stop before them, and a later Stop or Pause calls off a Resume that has not gone out. A
/// Stop waits for nothing before it but a Resume on its way out. The rule is
/// `RelayedSendTurn` (`stopReaches`, `stopPlan`, `followStop`); the desktop's host is
/// lib/phone-printer-send-host.js.
extension Shop {
    /// What the relay must know of an answer besides its words.
    @MainActor
    final class RelayNote {
        /// The command reached the shop: before that the answer is about who asked.
        var asked = false
        /// Refused without a current reading of the printer.
        var unsure = false
    }

    /// A command that came through the relay.
    struct RelayedCommand {
        /// When it was said, and "now", both on the server's clock.
        let said: Date?, now: Date
        /// The event's row in the cloud.
        let order: Int?
        /// Why it is too late to be sent, on the server's clock; nil to send it.
        let late: @MainActor (Date) async -> [String: JSONValue]?
        var note: RelayNote? = nil
    }

    /// When something was said, on this Mac's clock.
    nonisolated static func saidHere(_ said: Date?, now: Date, local: Date, order: Int?) -> RelayedSendTurn.Said {
        .init(order: order, saidAt: said.map { (local.timeIntervalSince1970 - now.timeIntervalSince($0)) * 1000 })
    }

    /// The phone's answer: an HTTP status and a JSON body,
    /// `{"ok":true,"state":…}` or `{"ok":false,"reason":…,"message":…}`.
    func phonePrinterCommand(_ machineId: String, _ verb: PrinterVerb, relayed: RelayedCommand? = nil) async -> (Int, String) {
        // lock: system — a paired phone's printer command; the LAN route takes a signed enrolled device only, and the cloud relay a sealed command from a write-role member holding the shop key.
        guard engine != nil else { return Self.refusedCommand(503, "busy") }
        guard let machine = machinesInUse.first(where: { $0.id == machineId }) else {
            return Self.refusedCommand(404, "not-found")
        }
        if let why = PrinterWatch.notWatched(machine) {
            return Self.refusedCommand(409, why == .noConnection ? "not-connected" : "not-watched")
        }
        if let known = printerVerbs[machine.printerApi?.type ?? ""], !PrinterControl.offers(verb, known) {
            return Self.refusedCommand(409, "unsupported")
        }
        // NO AWAIT BEFORE THIS: what is under way is asked as it was when this was said.
        let turns = phoneTurns
        let came = phoneSendClock()
        let before = turns.controls.filter { $0.machineId == machine.id }
        let me = turns.enter(machine.id, verb)
        defer { turns.leave(me) }
        let resumes = before.filter { $0.verb == .resume }
        if verb != .resume { for r in resumes { r.stopped = true } }
        let stop = relayed.map { Self.saidHere($0.said, now: $0.now, local: came, order: $0.order) }
            ?? .init(order: nil, saidAt: came.timeIntervalSince1970 * 1000)
        let hit = verb == .cancel ? turns.starts.filter { $0.machineId == machine.id && RelayedSendTurn.stopReaches(stop, $0.said) } : []
        for start in hit where !start.out { start.stopped = true }
        if verb == .resume {
            await PhoneTurns.all(before.map(\.done), within: turns.turnWait)
        } else {
            await PhoneTurns.all(resumes.filter(\.out).map(\.done), within: turns.resumeWait)
        }
        guard verb == .cancel else { return await commandByPhone(machine, me, relayed, came: came) }
        return await stopByPhone(machine, me, stop, hit: hit, relayed, came: came)
    }

    /// A Stop, with the starts it is for.
    private func stopByPhone(_ machine: Machine, _ me: PhoneTurns.Control, _ stop: RelayedSendTurn.Said,
                             hit: [PhoneTurns.Start], _ relayed: RelayedCommand?, came: Date) async -> (Int, String) {
        // lock: callers — phonePrinterCommand
        // Whose a start is, is known once its claim is answered.
        await PhoneTurns.all(hit.filter { $0.relayed && !$0.out }.map(\.answered), within: phoneTurns.turnWait)
        let notKnown = Self.refusedCommand(502, "refused", words.callIt("mac.relay_stop_waiting"), why: "stopping")
        if let out = hit.first(where: \.out) {
            return await stopAsItStarts(machine, out).wait(atMost: phoneTurns.stopSay)?.reply ?? notKnown
        }
        let notOurs = hit.filter { $0.relayed && $0.turn != .go }.map(\.turn)
            + phoneTurns.notTaken(machine.id, stop, now: phoneSendClock())
        guard !notOurs.isEmpty || !hit.isEmpty else { return await commandByPhone(machine, me, relayed, came: came) }
        let under: RelayedSendTurn.Under = notOurs.contains(.elsewhere) ? .elsewhere : notOurs.isEmpty ? .waiting : .maybe
        let says = await printers.saysNow(machine, shop: self)
        let plan = RelayedSendTurn.stopPlan(under, active: RelayedSendTurn.isActive(says?.state))
        let answer = plan.command == .now ? await commandByPhone(machine, me, relayed, came: came) : nil
        switch plan.say {
        case .printer:
            // The printer does not answer here: a computer it does answer speaks first.
            if under == .maybe, says == nil, let answer, answer.0 != 200 { relayed?.note?.unsure = true }
            return answer ?? notKnown
        case .idle:
            // This may be the shop's only computer, so it answers.
            return Self.refusedCommand(502, "refused", words.callIt("mac.relay_not_printing"), why: "not-printing")
        case .done:
            return (200, Self.jsonText(["ok": .bool(true), "state": says.map { .string($0.state) } ?? .null]))
        case .success:
            if let answer, answer.0 == 200, answer.1.contains(#""ok":true"#) { return answer }
            // Quiet to the relay, for the other computer answers; over the Wi-Fi the phone waits for this one.
            return relayed != nil ? Self.refusedCommand(404, "unknown-send") : notKnown
        }
    }

    /// The printer's Stop for a start that is going out: when it prints that file or the
    /// upload says it started, for up to a minute after an upload that failed. A second tap
    /// waits for the same one. Not judged as late: it is for this very print.
    private func stopAsItStarts(_ machine: Machine, _ start: PhoneTurns.Start) -> PhoneLatch<PhoneTurns.Followed> {
        // lock: callers — stopByPhone
        if let followed = start.followed { return followed }
        let followed = PhoneLatch<PhoneTurns.Followed>()
        start.followed = followed
        Task { @MainActor [weak self] in
            var reply: PhoneTurns.Reply?
            while let self {
                let turns = self.phoneTurns
                if start.over.value?.started == false {
                    try? await Task.sleep(for: turns.stopLook)
                } else {
                    await start.over.wait(atMost: turns.stopLook)
                }
                let ended = start.over.value
                let says = ended?.started == true ? nil : await self.printers.saysNow(machine, shop: self)
                let next = RelayedSendTurn.followStop(
                    over: ended != nil, started: ended?.started == true,
                    overAgo: ended.map { self.phoneSendClock().timeIntervalSince($0.at) },
                    active: says.map { !$0.state.isEmpty && RelayedSendTurn.isActive($0.state) } ?? false,
                    file: says.flatMap { RelayedSendTurn.prints($0.filename, start.name) },
                    newer: turns.lastOut[machine.id] != start.seq)
                if next == .wait { continue }
                if next == .drop { break }
                let said = await self.commandByPhone(machine, nil, nil, came: Date(), verb: .cancel)
                if said.0 == 200 || ended?.started == true { reply = said; break }
            }
            followed.open(.init(reply: reply))
        }
        return followed
    }

    /// The command itself; one that came through the relay is judged by its age first.
    /// A Stop's age is taken as it came: the time spent waiting is this Mac's, not the person's.
    private func commandByPhone(_ machine: Machine, _ me: PhoneTurns.Control?, _ relayed: RelayedCommand?, came: Date,
                                verb given: PrinterVerb? = nil) async -> (Int, String) {
        // lock: callers — phonePrinterCommand, stopByPhone, stopAsItStarts
        let verb = me?.verb ?? given ?? .cancel
        guard let engine else { return Self.refusedCommand(503, "busy") }
        if let relayed {
            let waited = verb == .cancel ? 0 : phoneSendClock().timeIntervalSince(came)
            if let refused = await relayed.late(relayed.now.addingTimeInterval(waited)) { return (409, Self.jsonText(refused)) }
        }
        let type = machine.printerApi?.type ?? ""
        await learnPrinterVerbs(type)
        guard PrinterControl.offers(verb, printerVerbs[type]) else { return Self.refusedCommand(409, "unsupported") }
        if let me {
            if me.stopped { return Self.refusedCommand(409, "refused", words.callIt("mac.relay_resume_replaced"), why: "stopped") }
            me.out = true
            if verb == .resume { phoneTurns.lastOut[machine.id] = me.seq }
        }
        printerBusy.insert(machine.id)
        defer { printerBusy.remove(machine.id) }
        do {
            try await printers.commanding(machine, shop: self) {
                if let commandInstead { return try await commandInstead(verb, machine) }
                try await PrinterControl.send(verb, to: machine, engine: engine, build: source.build)
            }
        } catch PrinterControl.Failure.noJob {
            return Self.refusedCommand(409, "no-job")
        } catch PrinterControl.Failure.unsupported(let why) {
            return Self.refusedCommand(409, "unsupported", why)
        } catch {
            // It may have reached the printer all the same.
            printers.phoneCommandSent(machine.id)
            let said = PrinterWatch.problem(error, words)
            printerProblem[machine.id] = said
            return Self.refusedCommand(502, "refused", said)
        }
        printerProblem[machine.id] = nil
        printers.phoneCommandSent(machine.id)
        // Asked straight away, as the card does, so the phone's answer carries
        // what the printer says now rather than what it said before.
        await printers.refresh(machine, shop: self)
        let state = printers.readings[machine.id]?.status?.state
        return (200, Self.jsonText(["ok": .bool(true), "state": state.map(JSONValue.string) ?? .null]))
    }

    nonisolated static func refusedCommand(_ status: Int, _ reason: String, _ message: String? = nil,
                                           why: String? = nil) -> (Int, String) {
        var body: [String: JSONValue] = ["ok": .bool(false), "reason": .string(reason)]
        if let why { body["why"] = .string(why) }
        if let message { body["message"] = .string(message) }
        return (status, jsonText(body))
    }
}

import Foundation

/// ONE COMPUTER PER RELAYED SEND. Two computers can carry the same computer id (a home
/// folder copied or restored, Migration Assistant), and both would run a phone's relayed
/// send. So the computer CLAIMS it in the cloud before its upload, by posting its answer
/// under an event id every computer makes alike: the cloud takes an event id once in 24
/// hours and calls the second a `duplicate`. A claim is posted ONCE, and never given back.
///
/// The desktop's `claimId`, `answerId`, `claims`, `claimOutcome`, `unchecked` and
/// `elsewhere` (lib/cloud-printer-commands.js), held to the same file:
/// test/fixtures/relayed-send-turn-vectors.json.
public enum RelayedSendTurn {
    public enum Outcome: String, Sendable, Equatable {
        /// This computer has the send.
        case go
        /// Another was first: say nothing, send nothing, and remember it.
        case elsewhere
        /// Not known: nothing is sent, not the file alone either.
        case unchecked
    }

    /// What the cloud takes as a device's own event id: `[A-Za-z0-9._:-]{1,64}`.
    static func eventId(_ s: String) -> String? {
        PhonePrinterSend.matches(s, { PhonePrinterSend.alnum($0) || $0 == "." || $0 == "_" || $0 == ":" || $0 == "-" }, 1...64) ? s : nil
    }

    /// The event id a relayed send is claimed under, the same on every computer:
    /// `s.<sendId>` (a retry is a new command with the same sendId), or `c.<command id>`
    /// when the phone sent none. Nil: it cannot be claimed and must not go.
    public static func claimId(commandId: String, sendId: String?) -> String? {
        if let sendId { return sendId.isEmpty ? nil : eventId("s." + sendId) }
        return commandId.isEmpty ? nil : eventId("c." + commandId)
    }

    /// The event id of every other answer: this computer's own, so the cloud never drops
    /// one computer's answer as another's. `word`: random, made once each time the app
    /// starts. Nil: too long, so the answer is posted without an id.
    public static func answerId(commandId: String, word: String) -> String? {
        commandId.isEmpty || word.isEmpty ? nil : eventId("r." + commandId + "." + word)
    }

    /// Whether a relayed send's answer is posted as the claim: "sending", and the refusals
    /// that must stop the other computer too (it may hold an older picture of the bed).
    /// Busy, no such file and the rest leave the send free. `again`: the answer to a
    /// sendId this computer already holds, which claims nothing. `knows` false: no current
    /// reading of the printer, so its "not idle" is only "I can't see it" (a laptop away from
    /// the shop) and must not take the send from the computer that can. "Too late" and
    /// "stopped" need no reading.
    public static func claims(_ answer: [String: JSONValue], again: Bool = false, knows: Bool = true) -> Bool {
        if again { return false }
        if answer["ok"] == .bool(true) {
            // "stopped": a start a Stop called off, which the other computer must not start either.
            return answer["state"] == .string("sending")
                || (answer["state"] == .string("failed") && answer["reason"] == .string(stopped))
        }
        guard case .string(let reason)? = answer["reason"] else { return false }
        return reason == "stale" || (knows && ["start-refused", "blocked"].contains(reason))
    }

    /// What the cloud's answer to the claim says. `status` 0: no answer.
    public static func outcome(status: Int, body: JSONValue?) -> Outcome {
        guard status == 200, case .object(let o)? = body, o["ok"] == .bool(true) else { return .unchecked }
        return o["duplicate"] == .bool(true) ? .elsewhere : .go
    }

    /// The `reason` of a send whose claim could not be checked, and of one another
    /// computer took. Said as a send that ENDED, not as a refusal: a refusal the phone has
    /// no word for reads "Nothing was started", which nobody knows here.
    public static let notClaimed = "not-claimed"
    public static let elsewhere = "elsewhere"
    /// How a start ends that a Stop called off. Kept, so a retry with its sendId never starts it.
    public static let stopped = "stopped"
    public static func ended(_ sendId: String, _ reason: String) -> [String: JSONValue] {
        ["ok": .bool(true), "sendId": .string(sendId), "state": .string("failed"), "reason": .string(reason)]
    }

    // MARK: - A Stop against a start still under way

    /// When something was asked: `order`, its row in the cloud when it came that way;
    /// `saidAt`, in ms on this computer's clock.
    public struct Said: Sendable, Equatable {
        public let order: Int?, saidAt: Double?
        public init(order: Int?, saidAt: Double?) { self.order = order; self.saidAt = saidAt }
    }
    /// In the Stop's favour, for a cloud stamp is cut to the second.
    static let sameMs = 2000.0

    /// Whether a Stop is for that start. Two rows of the cloud: their order. Otherwise the
    /// times. Not known: it is.
    public static func stopReaches(_ stop: Said, _ start: Said) -> Bool {
        if let a = stop.order, let b = start.order { return a > b }
        guard let a = stop.saidAt, let b = start.saidAt, a.isFinite, b.isFinite else { return true }
        return a + sameMs >= b
    }

    /// Where a start is: nothing has told the printer to start; that may be on its way;
    /// another computer has the send; or this one did not take it, and there may be no other.
    public enum Under: String, Sendable { case waiting, out, elsewhere, maybe }
    public struct StopPlan: Sendable, Equatable {
        /// `now`, `after` (as soon as it prints or the upload returns: before that an idle
        /// printer has nothing to stop) or `none`.
        public enum Command: String, Sendable { case now, after, none }
        /// `done`: it will not start. `printer`: how the printer's Stop went. `success`:
        /// that, when it worked; else quiet, for the other computer's answer counts.
        /// `idle`: it isn't printing now; a print may be on its way from elsewhere.
        public enum Say: String, Sendable { case done, printer, success, idle }
        public let cancel: Bool, command: Command, say: Say
    }
    /// `active`: the printer is printing or paused now; true also when it did not say.
    public static func stopPlan(_ start: Under, active: Bool) -> StopPlan {
        switch start {
        case .out: return .init(cancel: false, command: .after, say: .printer)
        case .elsewhere: return .init(cancel: false, command: active ? .now : .none, say: .success)
        case .waiting: return .init(cancel: true, command: active ? .now : .none, say: active ? .printer : .done)
        case .maybe: return .init(cancel: true, command: active ? .now : .none, say: active ? .printer : .idle)
        }
    }

    public enum Follow: String, Sendable { case stop, wait, drop }
    /// Whose file a printer prints.
    public enum Prints: String, Sendable { case ours, other }
    static let followFor = 60.0
    /// A Stop for a start that was going out, asked again every couple of seconds. It belongs
    /// to that one send, never to the printer: left over from an upload that failed it would
    /// end a later print. `over`: the upload returned, `overAgo` seconds since, `started`
    /// with the start taken. `active`: the printer SAYS it prints or is paused. `file`: nil
    /// when it does not say which. `newer`: a later start or Resume went out to it.
    public static func followStop(over: Bool, started: Bool, overAgo: Double?, active: Bool, file: Prints?, newer: Bool) -> Follow {
        if newer { return .drop }
        if over && started { return .stop }
        // Before what it prints: a Stop the printer keeps refusing is not said for ever.
        if over && !((overAgo ?? .infinity) < followFor) { return .drop }
        if active { return file == .other ? .drop : .stop }
        return .wait
    }

    /// `printer-activity` WORDS for a print that ended.
    static let finishedWords: Set<String> = ["complete", "completed", "finished", "finish", "cancelled", "canceled", "stopped"]
    /// Whether a printer's state is one a Stop has something to do in; true also when it said nothing.
    public static func isActive(_ state: String?) -> Bool {
        guard let state, !state.isEmpty else { return true }
        let word = PhonePrinterSend.word(state)
        return !PhonePrinterSend.idleWords.contains(word) && !finishedWords.contains(word)
    }

    /// What the printer says it prints, against the name a file was sent under.
    public static func prints(_ said: String, _ own: String) -> Prints? {
        let a = fileStem(said), b = fileStem(own)
        return a.isEmpty || b.isEmpty ? nil : a == b ? .ours : .other
    }
    /// A filename without its folder and the extensions slicers stack (lib/printer-poll-cache.js `fileStem`).
    static func fileStem(_ name: String) -> String {
        var s = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let cut = s.lastIndex(where: { $0 == "/" || $0 == "\\" }) { s = String(s[s.index(after: cut)...]) }
        while !s.isEmpty, let ext = ["gcode", "gco", "g", "bgcode", "3mf", "stl", "obj", "ufp", "ctb", "goo", "pwmx"]
            .first(where: { s.hasSuffix("." + $0) }) { s = String(s.dropLast(ext.count + 1)) }
        return s
    }
}

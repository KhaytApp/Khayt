import Foundation
import KhaytCore

/// Pause, resume or stop a print from the phone — the Mac's printer card
/// (`PrinterControl.send`), reached two ways:
///
/// - on the shop's Wi-Fi, the Mac's LAN route
///   `POST /api/printer/{machineId}/{pause|resume|stop}` (docs/LAN_API.md),
///   which takes SIGNED enrolled-device requests only;
/// - away from it, Khayt Cloud's silent relay: a sealed `cmd-printer` event
///   the Mac picks up off its stream, answered by a sealed `cmd-result`
///   with the same id (khayt-cloud's contract, "Shop events" → "cmd- kinds").
///
/// The phone never talks to a printer itself: the Mac holds the printers'
/// keys, and it is the Mac that refuses what cannot be done.
enum PrinterVerb: String, CaseIterable, Sendable {
    case pause, resume, stop
}

/// The Mac's answer, the same body over either road.
struct PrinterReply: Decodable, Equatable, Sendable {
    var ok: Bool
    var state: String?
    var reason: String?
    var message: String?
    /// Beside a "refused", why the computer refused it itself.
    var why: String?

    /// Too late over Khayt Cloud, so the computer did not pass it on. Sent as
    /// "refused" with `why`, and a sentence in the computer's language that a
    /// phone from before `why` can show; "stale" alone is read the same.
    var tooLate: Bool { reason == "stale" || (reason == "refused" && why == "stale") }

    /// What to tell the person, for the command it answers. A Stop that did not stop must say
    /// so first: the general words ("nothing was changed") read as good news.
    /// With no answer it may have stopped, so that is not denied.
    func sentence(for verb: PrinterVerb) -> String {
        // A Resume goes only to a printer whose state could be read (#3540).
        if verb == .resume, !ok, reason == "refused", why == "no-answer" { return L10n.tr("printer.why.resume_no_answer") }
        guard verb == .stop, !ok else { return sentence }
        if tooLate { return L10n.tr("printer.why.stop_late") }
        switch reason {
        case "no-answer", "unreachable": return L10n.tr("printer.why.stop_no_answer")
        default: return sentence
        }
    }

    /// What to tell the person when it did not happen.
    var sentence: String {
        if ok { return "" }
        // Before the computer's own message: this app's words, in this app's language.
        if tooLate { return L10n.tr("printer.why.stale") }
        if reason == "refused", let message, !message.isEmpty { return L10n.format("printer.refused", message) }
        switch reason {
        case "device-key-required": return L10n.tr("printer.why.device")
        case "not-found": return L10n.tr("printer.why.not_found")
        case "not-connected", "not-watched": return L10n.tr("printer.why.not_connected")
        case "unsupported": return L10n.tr("printer.why.unsupported")
        case "no-job": return L10n.tr("printer.why.no_job")
        case "busy": return L10n.tr("printer.why.busy")
        case "read-only": return L10n.tr("printer.why.read_only")
        case "not-saved": return L10n.tr("printer.why.not_saved")
        case "role-scope": return L10n.tr("printer.why.role")
        case "not-offered": return L10n.tr("printer.why.old_mac")
        case "no-answer": return L10n.tr("printer.why.no_answer")
        default: return L10n.tr("printer.why.unreachable")
        }
    }

    /// Why "Bed is clear" or "Taken off" was not recorded. Nothing was asked of
    /// the printer; with no answer, what is in doubt is the computer's note.
    var bedClearSentence: String {
        switch reason {
        case "device-key-required", "not-found", "busy", "read-only", "not-saved", "role-scope", "not-offered": return sentence
        default: return ok ? "" : L10n.tr("send.bed.not_known")
        }
    }

    static func failed(_ reason: String) -> PrinterReply { PrinterReply(ok: false, reason: reason) }
}

/// Replies coming back over the cloud, matched to the command that asked.
@MainActor
final class PrinterReplies {
    static let shared = PrinterReplies()
    private var waiting: [String: CheckedContinuation<PrinterReply, Never>] = [:]

    /// A `cmd-result` off the stream, opened.
    func receive(_ ciphertext: Data?, dek: Data) {
        guard let ciphertext,
              let blob = try? JSONDecoder().decode(SyncCrypto.Blob.self, from: ciphertext),
              let plain = try? SyncCrypto.openStore(blob, dek: dek) else { return }
        struct Tagged: Decodable { let id: String }
        if let id = (try? JSONDecoder().decode(Tagged.self, from: plain))?.id, patient.contains(id),
           (try? JSONDecoder().decode(PrinterSend.Answer.self, from: plain))?.staysOpen == true {
            heldRaw[id] = plain
            return
        }
        if let id = (try? JSONDecoder().decode(Tagged.self, from: plain))?.id,
           let raw = waitingRaw.removeValue(forKey: id) {
            // Any other first answer ends the send's listening: a refusal for
            // the bed stays, whatever a second computer says.
            if let send = openSends[id],
               (try? JSONDecoder().decode(PrinterSend.Answer.self, from: plain))?.staysOpen != true { closeSend(send) }
            patient.remove(id)
            heldRaw[id] = nil
            raw.resume(returning: plain)
            return
        }
        if let id = (try? JSONDecoder().decode(Tagged.self, from: plain))?.id, let send = openSends[id] {
            guard let a = try? JSONDecoder().decode(PrinterSend.Answer.self, from: plain), a.ok, !a.staysOpen else { return }
            closeSend(send)
            if let hoping = hoping.removeValue(forKey: send) { hoping.go.resume(returning: a) } else { better[send] = a }
            return
        }
        guard let id = (try? JSONDecoder().decode(Tagged.self, from: plain))?.id,
              let reply = try? JSONDecoder().decode(PrinterReply.self, from: plain),
              let waiter = waiting.removeValue(forKey: id) else { return }
        waiter.resume(returning: reply)
    }

    /// Wait for the answer to `id`, or "no answer" after `seconds`.
    func wait(for id: String, seconds: Double) async -> PrinterReply {
        await withCheckedContinuation { c in
            waiting[id] = c
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                self.settle(id, .failed("no-answer"))
            }
        }
    }

    // Send to printer (`PrinterSend`): its answers are not a `PrinterReply`,
    // so they are handed over as the opened JSON.
    private var waitingRaw: [String: CheckedContinuation<Data?, Never>] = [:]

    /// Questions how a send is doing, where an answer that `staysOpen` waits
    /// for the computer that has the send; and that answer, for the end.
    private var patient: Set<String> = []
    private var heldRaw: [String: Data] = [:]

    /// Wait for the opened answer to `id`, or nil after `seconds`.
    func waitRaw(for id: String, seconds: Double, patient: Bool = false) async -> Data? {
        await withCheckedContinuation { c in
            if patient { self.patient.insert(id) }
            waitingRaw[id] = c
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                self.settleRaw(id)
            }
        }
    }

    /// End a raw wait: with no answer, or the one a patient wait held.
    func settleRaw(_ id: String) {
        guard let raw = waitingRaw.removeValue(forKey: id) else { return }
        openSends[id] = nil
        patient.remove(id)
        raw.resume(returning: heldRaw.removeValue(forKey: id))
    }

    // Two computers with one copied id both answer a send, and the one that is
    // busy can be first while the other is sending. Such an answer is shown at
    // once and leaves the send open (`PrinterSend.Answer.staysOpen`): a later
    // yes to the SAME command replaces it.

    /// Commands still open to a better answer, with the send each one is for.
    private var openSends: [String: String] = [:]
    /// One that came before anybody asked for it, by send.
    private var better: [String: PrinterSend.Answer] = [:]
    private var hoping: [String: (token: UUID, go: CheckedContinuation<PrinterSend.Answer?, Never>)] = [:]
    /// Both computers ignore a command said more than two minutes ago, and
    /// look every 15 s or so.
    static let sendOpenFor: Double = 150

    /// This command asks for `send`; said before it goes out.
    func openSend(_ send: String, command id: String, seconds: Double = sendOpenFor) {
        better[send] = nil
        openSends[id] = send
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(seconds))
            guard self.openSends.removeValue(forKey: id) != nil, !self.openSends.values.contains(send) else { return }
            self.hoping.removeValue(forKey: send)?.go.resume(returning: nil)
        }
    }

    private func closeSend(_ send: String) {
        openSends = openSends.filter { $0.value != send }
        better[send] = nil
    }

    /// The yes that came after an answer that left the send open, or nil when
    /// there is none to wait for, none came, or the wait was cancelled.
    func betterAnswer(to send: String) async -> PrinterSend.Answer? {
        if let a = better.removeValue(forKey: send) { return a }
        guard openSends.values.contains(send) else { return nil }
        let token = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { c in
                hoping.removeValue(forKey: send)?.go.resume(returning: nil)
                hoping[send] = (token, c)
            }
        } onCancel: {
            Task { @MainActor in
                guard self.hoping[send]?.token == token else { return }
                self.hoping.removeValue(forKey: send)?.go.resume(returning: nil)
            }
        }
    }

    /// End a wait early — the command never left the phone.
    func settle(_ id: String, _ reply: PrinterReply) {
        waiting.removeValue(forKey: id)?.resume(returning: reply)
    }
}

/// Which way a command goes, and when it goes the second way.
enum PrinterRoads {
    /// What became of a command on the shop's Wi-Fi.
    enum Lan: Equatable, Sendable {
        case answered(PrinterReply)
        /// It did not reach the Mac, or the Mac turned it away unheard.
        case notDone
        /// It may have arrived: no answer, or none that could be read.
        case lost
    }

    /// The Wi-Fi first, then Khayt Cloud. A Stop with both open takes `stop`.
    ///
    /// With the cloud there to go to, the Mac is first asked whether it is
    /// there at all (`answersSoon`, 3 s): just after leaving the shop the
    /// phone still thinks so, and a Stop waited 15 s for a Mac out of reach.
    /// Without the cloud there is no other way, so nothing is asked.
    ///
    /// A Stop or Pause that MAY have arrived goes again through the cloud:
    /// at worst it finds the printer already stopped. A Resume does not: the
    /// Mac may have done it, somebody may have paused the printer since, and
    /// the Wi-Fi request carries no id the Mac could know the second one by.
    ///
    /// A Mac slower than the question (waking, busy) is still there: when the
    /// cloud then brings no answer either, a Stop or Pause tries the Wi-Fi
    /// after all. A Resume does not: the cloud may have delivered it.
    ///
    /// `age`: how long ago the tap was, by a clock that runs while the phone
    /// sleeps. The Wi-Fi request carries no time the Mac could judge, so one
    /// held up here past `freshFor` is never sent: it would act on whatever
    /// prints by then.
    static func run(_ verb: PrinterVerb, macInReach: Bool, hasCloud: Bool, age: () -> Duration,
                    answersSoon: () async -> Bool, lan: () async -> Lan,
                    cloud: () async -> PrinterReply) async -> PrinterReply {
        var tryLan = macInReach, mayBeDone = false
        if tryLan, hasCloud {
            tryLan = await answersSoon()
            guard age() < freshFor else { return .failed("no-answer") }
        }
        let slow = macInReach && !tryLan
        if tryLan {
            switch await lan() {
            case .answered(let reply): return reply
            case .notDone: break
            case .lost:
                if verb == .resume || !hasCloud { return .failed("no-answer") }
                mayBeDone = true
            }
        }
        guard hasCloud else { return .failed("unreachable") }
        let reply = await cloud()
        if mayBeDone { return afterOneThatMayBeDone(reply) }
        guard slow, verb != .resume, !reply.ok, ["unreachable", "no-answer"].contains(reply.reason ?? ""),
              age() < freshFor else { return reply }
        switch await lan() {
        case .answered(let second): return afterOneThatMayBeDone(second)
        case .notDone: return reply
        case .lost: return .failed("no-answer")
        }
    }

    /// A Stop with both ways open: on the Wi-Fi at the tap, through the cloud
    /// as well once the Wi-Fi has had its `headStart` (3 s) or has failed. Both
    /// stay out, and the first "done" or "nothing is printing" is the answer.
    ///
    /// Only a Stop: twice, it finds the printer already stopped. The Wi-Fi
    /// request carries no time the Mac could judge, so it is cancelled the
    /// moment the other way has the answer: landing later, it would stop
    /// whatever was started since.
    @MainActor
    static func stop(age: @escaping @MainActor () -> Duration,
                     headStart: @escaping @MainActor () async -> Void,
                     lan: @escaping @MainActor () async -> Lan,
                     cloud: @escaping @MainActor () async -> PrinterReply) async -> PrinterReply {
        enum Event: Sendable { case wifi(Lan), headStartOver, relay(PrinterReply) }
        let (events, feed) = AsyncStream.makeStream(of: Event.self)
        let wifi = Task { @MainActor in _ = feed.yield(.wifi(await lan())) }
        let timer = Task { @MainActor in await headStart(); _ = feed.yield(.headStartOver) }
        var relay: Task<Void, Never>?
        defer { wifi.cancel(); timer.cancel(); relay?.cancel(); feed.finish() }
        var first: Lan?, second: PrinterReply?

        func askTheCloud() {
            guard relay == nil, second == nil else { return }
            // The phone slept meanwhile: what prints by now is another print.
            guard age() < freshFor else { second = .failed("no-answer"); return }
            relay = Task { @MainActor in _ = feed.yield(.relay(await cloud())) }
        }

        for await event in events {
            switch event {
            case .wifi(var outcome):
                // A 404 that is not Khayt's: whatever answered at the Mac's
                // address did not hear the Stop, so the cloud still has its try.
                if outcome == .answered(.failed("not-offered")) { outcome = .notDone }
                first = outcome
                // Before the cloud was asked, the Mac's own no is the answer too.
                if case .answered(let reply) = outcome, isNews(reply) || relay == nil { return reply }
                askTheCloud()
            case .headStartOver:
                askTheCloud()
            case .relay(let reply):
                if isNews(reply) { return reply }
                second = reply
            }
            guard let first, let second else { continue }
            switch first {
            case .notDone: return second
            case .lost: return afterOneThatMayBeDone(second)
            // Two noes are a no, unless the relayed one may still be done.
            case .answered(let no):
                return ["unreachable", "no-answer"].contains(second.reason ?? "") ? .failed("no-answer") : no
            }
        }
        return .failed("no-answer")
    }

    /// Both computers ignore a relayed command older than this, too.
    static let freshFor: Duration = .seconds(120)

    /// The first one may have been done, so a no to the second does not say
    /// the printer was not stopped. "Nothing is printing" is still true.
    private static func afterOneThatMayBeDone(_ reply: PrinterReply) -> PrinterReply {
        isNews(reply) ? reply : .failed("no-answer")
    }

    /// True of the printer whichever command it answers: stopped, or nothing to stop.
    private static func isNews(_ reply: PrinterReply) -> Bool { reply.ok || reply.reason == "no-job" }

    /// A request that failed: did the Mac hear it?
    static func failed(_ error: Error) -> Lan {
        if KhaytAPIClient.neverSent(error) { return .notDone }
        guard case KhaytAPIError.transport(let inner) = error else {
            // The Mac's own refusal of this phone, or one never sent.
            return error is KhaytAPIError ? .notDone : .lost
        }
        return (inner as? URLError)?.code == .userAuthenticationRequired ? .notDone : .lost
    }
}

extension KhaytAPIClient {

    /// Ask the Mac to pause, resume or stop the print on `machineId`.
    /// `now` is the tap's time, whatever is waited for before the command goes.
    func printer(_ verb: PrinterVerb, machineId: String, macInReach: Bool, now: Date = Date()) async -> PrinterReply {
        let session = cloudShop, tapped = ContinuousClock.now
        if verb == .stop, macInReach, let session {
            return await PrinterRoads.stop(age: { tapped.duration(to: .now) },
                                           headStart: { try? await Task.sleep(for: .seconds(3)) },
                                           lan: { await self.printerOverLAN(verb, machineId: machineId) },
                                           cloud: { await self.printerOverCloud(verb, machineId: machineId, session: session, tapped: now) })
        }
        return await PrinterRoads.run(verb, macInReach: macInReach, hasCloud: session != nil,
                                      age: { tapped.duration(to: .now) },
                                      answersSoon: { await macAnswersSoon() },
                                      lan: { await printerOverLAN(verb, machineId: machineId) },
                                      cloud: {
            guard let session else { return .failed("unreachable") }
            return await printerOverCloud(verb, machineId: machineId, session: session, tapped: now)
        })
    }

    private func printerOverLAN(_ verb: PrinterVerb, machineId: String) async -> PrinterRoads.Lan {
        let id = machineId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? machineId
        let data: Data, response: URLResponse
        do { (data, response) = try await lanRequest(path: "/api/printer/\(id)/\(verb.rawValue)", method: "POST") }
        catch { return PrinterRoads.failed(error) }
        if let reply = try? JSONDecoder().decode(PrinterReply.self, from: data) { return .answered(reply) }
        // A Mac from before the route answers 404 with no body of ours.
        return (response as? HTTPURLResponse)?.statusCode == 404 ? .answered(.failed("not-offered")) : .lost
    }

    /// Tell the Mac a machine's plate is empty: "Taken off" (a finished print)
    /// and "Bed is clear" (leftovers) both stamp `bedClearedAt` there
    /// (`POST /api/printer/{id}/bed-clear`, docs/LAN_API.md). On the shop's
    /// Wi-Fi only, signed by this phone; the printer itself is told nothing.
    func clearBed(machineId: String) async -> PrinterReply {
        let id = machineId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? machineId
        guard let (data, response) = try? await lanRequest(path: "/api/printer/\(id)/bed-clear", method: "POST") else {
            return .failed("no-answer")
        }
        return Self.bedClearReply(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data)
    }

    /// What one answer to bed-clear means. A 404 with a body of ours is
    /// "no such machine"; without one it is a computer from before the route.
    nonisolated static func bedClearReply(status: Int, body: Data) -> PrinterReply {
        if let reply = try? JSONDecoder().decode(PrinterReply.self, from: body) {
            // Believed as done only on a 200 that says so.
            return reply.ok && status != 200 ? .failed("unreachable") : reply
        }
        struct Refusal: Decodable { let reason: String }
        if let refusal = try? JSONDecoder().decode(Refusal.self, from: body) { return .failed(refusal.reason) }
        return .failed(status == 404 ? "not-offered" : "unreachable")
    }

    /// `tapped` goes in the SEALED `at`; the Mac judges a command by its oldest
    /// stamp. The envelope's `at` is now: the cloud lists events by it, and
    /// one dated back could fall behind the Mac's cursor and never be read.
    private func printerOverCloud(_ verb: PrinterVerb, machineId: String, session: CloudSession,
                                  tapped: Date, now: Date = Date()) async -> PrinterReply {
        let id = BookWriter.lanId("cmd", now: now)
        let payload: [String: JSONValue] = ["id": .string(id), "machineId": .string(machineId),
                                            "verb": .string(verb.rawValue), "at": .string(StoreWriter.iso(tapped))]
        struct Body: Encodable { let kind: String; let at: String; let ciphertext: SyncCrypto.Blob }
        guard let sealed = try? SyncCrypto.seal(payload, dek: session.dek),
              var request = try? CloudReader.request(
                CloudReader.Connection(url: session.url, shopId: session.shopId, storedToken: ""),
                token: session.token, method: "POST", tail: "/events"),
              let body = try? JSONEncoder().encode(Body(kind: "cmd-printer", at: StoreWriter.iso(now), ciphertext: sealed))
        else { return .failed("unreachable") }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        // Listening before sending, so a quick answer is not missed.
        let answer = Task { await PrinterReplies.shared.wait(for: id, seconds: 45) }
        await Task.yield()
        let status = ((try? await ShopHTTP.session.data(for: request))?.1 as? HTTPURLResponse)?.statusCode ?? 0
        if status != 200 {
            PrinterReplies.shared.settle(id, .failed(status == 403 ? "read-only" : "unreachable"))
        }
        return await answer.value
    }
}

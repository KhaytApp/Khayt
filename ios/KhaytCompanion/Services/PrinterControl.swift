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

    /// What to tell the person when it did not happen.
    var sentence: String {
        if ok { return "" }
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
        if let id = (try? JSONDecoder().decode(Tagged.self, from: plain))?.id,
           let raw = waitingRaw.removeValue(forKey: id) {
            raw.resume(returning: plain)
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

    /// Wait for the opened answer to `id`, or nil after `seconds`.
    func waitRaw(for id: String, seconds: Double) async -> Data? {
        await withCheckedContinuation { c in
            waitingRaw[id] = c
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                self.settleRaw(id)
            }
        }
    }

    /// End a raw wait with no answer.
    func settleRaw(_ id: String) { waitingRaw.removeValue(forKey: id)?.resume(returning: nil) }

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

    /// The Wi-Fi first, then Khayt Cloud.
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

    /// Both computers ignore a relayed command older than this, too.
    static let freshFor: Duration = .seconds(120)

    /// The first one may have been done, so a no to the second does not say
    /// the printer was not stopped. "Nothing is printing" is still true.
    private static func afterOneThatMayBeDone(_ reply: PrinterReply) -> PrinterReply {
        reply.ok || reply.reason == "no-job" ? reply : .failed("no-answer")
    }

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

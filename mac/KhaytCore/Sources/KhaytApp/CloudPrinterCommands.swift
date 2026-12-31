import Foundation
import KhaytCore

/// A phone away from the shop's Wi-Fi pausing, resuming or stopping a print,
/// through Khayt Cloud.
///
/// The LAN route (`POST /api/printer/…`, `Shop.phonePrinterCommand`) needs the
/// phone on the same network. Away from it, the phone posts a shop event of
/// kind `cmd-printer` (khayt-cloud docs/api-contract.md, "Shop events" → the
/// `cmd-*` relay, #154): sealed with the shop's key, so the cloud sees only the
/// kind, and silent, so no phone is woken by it. This Mac reads them with
/// `GET /events`, runs each through the very same `phonePrinterCommand`, and
/// answers with a sealed `cmd-result` carrying the LAN reply's body and the
/// command's `id`.
///
/// ── A STOP RUNS ONCE, AND ONLY WHILE IT IS FRESH ─────────────────────────
///
/// The cloud keeps a shop's last 50 events for a day, and `GET /events` hands
/// back whatever is newer than `since`, so a restarted Mac would otherwise
/// see every command again. A command is run only when the event's `at`, the
/// phone's own sealed `at` (required) and the server's `receivedAt` (when
/// sent) are all within `maxAge` of now (and not from the future beyond a
/// small skew), and only once per command `id`: a replayed, backfilled or
/// doubly-delivered event never stops a second print. "Now" is the server's
/// `now` when `GET /events` sends one (khayt-cloud #301), else this Mac's
/// clock; the first poll asks with no cursor, so a Mac whose clock runs ahead
/// skips nothing.
///
/// ONE COMPUTER PER SEND: two Macs can carry the same computer id (a copied home folder),
/// so a send is claimed in the cloud before its upload (`RelayedSendTurn`): "sending", or a
/// refusal the other must hear, posted once under an id both make alike. A duplicate: the
/// other has it, and this one says and sends nothing. No clear answer: nothing is sent.
///
/// WHO SPEAKS FIRST (`RelayQuiet`): a failure from a Mac that has not heard the printer lately,
/// or a start it refused without seeing the printer, is held, and dropped when another
/// computer did it. A file list for a printer it does not hear is left to the one that does.
///
/// NOTHING WAITS IN LINE: a page's commands are started in the server's order, each without
/// waiting for the one before, and the poll is over once they have started. A Stop is not
/// held up by a claim, an upload or a slow Pause. What one printer needs in order, the shop
/// keeps in order (`Shop+PhoneStops`). Only file lists take turns.
///
/// Who may command: whoever can post a shop event (the cloud asks for a write
/// role) AND holds the shop's key (or the ciphertext does not open). This Mac
/// also needs a write role itself, to answer.
@MainActor
final class CloudPrinterCommands {
    /// How often `GET /events` is asked, at most. The printer sweep that calls
    /// this runs about every ten seconds.
    nonisolated static let interval: TimeInterval = 15
    /// A command older than this is not run (the iPhone lane's two minutes).
    nonisolated static let maxAge: TimeInterval = 120
    /// How far ahead of this Mac's clock a command may be stamped and still be
    /// believed.
    nonisolated static let skew: TimeInterval = 30

    // The same-host-redirect session: the poll carries the shop's bearer, and a 30x
    // from the cloud host must not take it anywhere else (beta.48 review).
    var fetch: (URLRequest) async throws -> (Data, URLResponse) = { try await CloudReader.session.data(for: $0) }
    private(set) var since: Date?
    private var lastPoll: Date?
    private var inFlight = false
    /// File lists are read one after another.
    private var filesTurn: Task<Void, Never>?
    /// Command ids already run (or refused as stale), with when. Kept in the
    /// defaults as well, so a Mac restarted inside `maxAge` of a stop does not
    /// see that stop as new and run it on the next print.
    private(set) var handled: [String: Date] = [:]
    nonisolated static let handledKey = "cloud.printerCommandsHandled"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let stored = defaults.dictionary(forKey: Self.handledKey) as? [String: Double] {
            handled = stored.mapValues { Date(timeIntervalSince1970: $0) }
        }
    }

    private func remember() {
        defaults.set(handled.mapValues(\.timeIntervalSince1970), forKey: Self.handledKey)
    }

    struct Event: Decodable {
        /// The server's own row id. khayt-cloud sends an INTEGER (`id: Number(r.id)`
        /// in listShopEvents); kept as its text, and read from a string too (read
        /// explicitly here, not through LenientDecoding's overload). Not
        /// what a command is deduped by: that is the id inside the seal, which a
        /// replay keeps while the server gives it a new row id.
        let id: String?
        let kind: String
        let at: String
        let ciphertext: SyncCrypto.Blob?
        /// Who posted it, stamped by the server from the posting token and never
        /// read from the body (khayt-cloud api-contract, "`by` on every `cmd-*`
        /// event", live since Dec 6). `role`: owner, manager or operator, never
        /// empty (a viewer cannot post); `account`: the account id, or "shop" for
        /// the shop's own token and an email-less device token.
        var by: By? = nil
        /// The server's clock when it accepted the event (coming, Dec 2026). The
        /// phone's `at` and the event's `at` are the phone's clock.
        var receivedAt: String? = nil
    }
    struct By: Decodable, Equatable {
        let role: String?
        let account: String?
    }
    struct Events: Decodable {
        let events: [Event]
        /// The server's clock when it answered (khayt-cloud #301). Ages and the
        /// `since` cursor are judged against it when it is there, so a Mac whose
        /// clock is wrong neither skips commands nor runs old ones.
        var now: String? = nil
    }

    /// A `GET /events` answer. Each row is read on its own: one the Mac cannot
    /// read (a ciphertext or `by` of the wrong shape, a row with no kind) is
    /// skipped, never the page. Before Dec 21 one such row dropped the WHOLE
    /// page, and with it every command on it. nil only when the answer is no
    /// page at all.
    nonisolated static func decodePage(_ data: Data) -> Events? {
        try? JSONDecoder().decode(Events.self, from: data)
    }

    /// The clock a poll judges by: the server's `now` when it sent one and it
    /// reads, else this Mac's.
    nonisolated static func clock(serverNow: String?, local: Date) -> Date {
        serverNow.flatMap { Calendar.instant($0) } ?? local
    }

    struct Command: Equatable {
        let id: String
        let machineId: String
        let action: Action
        /// The poster's role, as the server stamped it.
        var role: String = "owner"
        /// The poster's account (`by.account`): a send is answered only to it.
        var account: String = ""
        /// When it was said, on the server's clock. Asked of a Resume or a Stop
        /// (`lateControl`). A Resume: the OLDEST of its stamps. A Stop: when the server
        /// received it, if it says, so a phone whose clock is slow can still stop a print.
        var said: Date?
        /// When the cloud got it, by the server's stamp.
        var received: Date?
        /// Its row in the cloud: which of two relayed commands was said first.
        var order: Int?
        /// For comparing what was read, apart from when.
        var withoutSaid: Command { var c = self; c.said = nil; c.order = nil; c.received = nil; return c }

        init(id: String, machineId: String, action: Action, role: String = "owner", account: String = "") {
            self.id = id; self.machineId = machineId; self.action = action; self.role = role; self.account = account
        }
        init(id: String, machineId: String, verb: PrinterVerb, role: String = "owner", account: String = "") {
            self.init(id: id, machineId: machineId, action: .control(verb), role: role, account: account)
        }

        /// From when a held answer is counted: when it reached the cloud, not the tap. A phone
        /// tries the shop's Wi-Fi first and can hand a send over long after it, and the computer
        /// beside the printer sees it only from then on. No readable stamp: from the tap.
        var heldFrom: Date? {
            if let received { return received }
            if case .send(_, let at, _) = action { return said ?? at }
            return said
        }
        var kind: RelayQuiet.Kind {
            switch action {
            case .control: return .control
            case .files: return .files
            case .send: return .send
            case .sendStatus: return .status
            }
        }

        /// The per-printer verb the shop's limits are asked for (`rbac canPrinter`).
        var printerVerb: String {
            if case .control = action { return "control" }
            return "send"
        }
    }

    /// What a command asks. Send to printer (docs/LAN_API.md, "the same away
    /// from the shop") adds `files`, `send` and `send-status`, answered with
    /// the LAN route's own body (`Shop+PhonePrinterSend`).
    enum Action: Equatable {
        case control(PrinterVerb)
        case files(jobId: String?)
        /// `body`: the four fields `PhonePrinterSend.readBody` reads.
        /// `at`: when it was said, for the 60 s rule on a relayed start: the
        /// OLDEST of the server's `receivedAt`, the event's `at` and the phone's
        /// `at`, so no one clock alone can make a start look fresh; `distantPast`
        /// when any of them is more than `startAhead` in the future.
        /// `computer`: the Mac the phone meant (`/api/devices/self` `computer`);
        /// another Mac stays quiet, so two Macs watching one printer never both send.
        case send(body: JSONValue, at: Date, computer: String?)
        case sendStatus(sendId: String)
    }

    /// Whether a relayed Resume or Stop comes too late to mean what it meant (the
    /// beta.48 review, M1). The desktop's `lateControl` (lib/cloud-printer-commands.js);
    /// ages in seconds. Pause is never late: it is safe.
    ///
    /// RESUME moves a machine: refused over 40 s, or once the printer changed what it was
    /// doing, a silence included. A change within 20 s after this Mac's own phone command
    /// (`commandAgo`) is that command's. No known change (`changedAgo` nil, the printer
    /// did not answer): only the age applies.
    ///
    /// STOP is refused over 60 s, or when a new print was SEEN to begin more than 15 s
    /// after the tap (`newPrintAgo`): two clocks are compared, a few seconds apart.
    /// Nothing else refuses it (Dev Hub, Dec 22): in an emergency a Stop that does
    /// nothing is worse than one that comes late.
    nonisolated static func controlIsStale(_ verb: PrinterVerb, saidAgo: TimeInterval, changedAgo: TimeInterval? = nil,
                                           commandAgo: TimeInterval? = nil, newPrintAgo: TimeInterval? = nil) -> Bool {
        switch verb {
        case .pause: return false
        case .cancel:
            if saidAgo > Shop.relayedStopMaxAge { return true }
            return newPrintAgo.map { $0 + clocksApart < saidAgo } ?? false
        case .resume:
            if saidAgo > Shop.relayedStartMaxAge { return true }
            guard let changedAgo, changedAgo < saidAgo else { return false }
            if let commandAgo, changedAgo <= commandAgo, commandAgo - changedAgo <= commandSettles { return false }
            return true
        }
    }
    /// How long after this Mac's own phone command a change is still that command's.
    nonisolated static let commandSettles: TimeInterval = 20
    /// How much later than the tap a new print must begin to refuse the Stop.
    nonisolated static let clocksApart: TimeInterval = 15
    /// A reading this young is not asked again before a Stop.
    nonisolated static let heardJustNow: TimeInterval = 15

    /// A Resume or a Stop that came too late, in a shape every phone can show: one that
    /// knows `why` has its own words, and an older one shows the sentence (it read a bare
    /// `stale` as "could not be reached").
    static func late(_ verb: PrinterVerb, _ words: Words) -> [String: JSONValue] {
        ["ok": .bool(false), "reason": .string("refused"), "why": .string("stale"),
         "message": .string(words.callIt(verb == .cancel ? "mac.relay_stop_late" : "mac.relay_resume_late"))]
    }

    /// The refusal for a Resume or a Stop that must not be sent now, or nil to send it;
    /// `controlIsStale` on this Mac's own printer. Nil for a printer it does not watch, which the route answers. The printer is asked first, for at
    /// most five seconds, and what it says is kept, so a second tap is judged against a
    /// change already known. Ages, never stamps: `now` is the server's clock and the
    /// change is on this Mac's.
    ///
    /// A RESUME NEEDS THE PRINTER'S OWN ANSWER (Dev Hub, Dec 22): it starts the machine
    /// moving, so one that did not answer just now is not resumed. A Stop goes ahead.
    static func lateControl(_ command: Command, _ verb: PrinterVerb, shop: Shop, now: Date) async -> [String: JSONValue]? {
        guard verb != .pause, let machine = shop.machinesInUse.first(where: { $0.id == command.machineId }),
              PrinterWatch.notWatched(machine) == nil else { return nil }
        guard let said = command.said else { return late(verb, shop.words) }
        let began = Date()
        let saidAgo = now.timeIntervalSince(said)
        if controlIsStale(verb, saidAgo: saidAgo) { return late(verb, shop.words) }
        let printers = shop.printers
        let held = printers.readings[machine.id]
        let heard = held?.status != nil && (held?.lastOkAt).map { began.timeIntervalSince($0) < heardJustNow } == true
        if !(verb == .cancel && heard) { await askBriefly(machine, shop: shop) }
        // A Stop's age is judged as it came: the wait for the printer is ours, not the
        // person's. A Resume's counts it.
        let asked = verb == .cancel ? began : Date()
        func ago(_ d: Date?) -> TimeInterval? { d.map { asked.timeIntervalSince($0) } }
        let reading = printers.readings[machine.id]
        let answered = reading?.status != nil && (reading?.lastOkAt).map { $0 >= began } == true
        if controlIsStale(verb, saidAgo: saidAgo + asked.timeIntervalSince(began),
                          changedAgo: answered ? ago(printers.lastChangedAt(machine.id)) : nil,
                          commandAgo: ago(printers.phoneCommandedAt[machine.id]),
                          newPrintAgo: ago(printers.newPrintAt[machine.id])) { return late(verb, shop.words) }
        guard verb == .resume, !answered else { return nil }
        // The same answer as a command the printer did not take.
        return ["ok": .bool(false), "reason": .string("refused"), "why": .string("no-answer"),
                "message": .string(reading?.problem ?? shop.words.callIt("mac.pw_timed_out"))]
    }

    /// One fresh reading, waited for at most `limit`: a printer slow to answer must not
    /// hold up a Stop. The ask itself goes on and is recorded when it answers.
    private static func askBriefly(_ machine: Machine, shop: Shop, limit: Duration = .seconds(5)) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let once = Once(done)
            let clock = Task { @MainActor in
                try? await Task.sleep(for: limit)
                once.finish()
            }
            Task { @MainActor in
                await shop.printers.refresh(machine, shop: shop)
                clock.cancel()
                once.finish()
            }
        }
    }
    /// Resumes its continuation the first time, whoever comes first.
    @MainActor private final class Once {
        private var waiting: CheckedContinuation<Void, Never>?
        nonisolated init(_ waiting: CheckedContinuation<Void, Never>) { self.waiting = waiting }
        func finish() { waiting?.resume(); waiting = nil }
    }

    /// How far ahead of this Mac's clock a relayed START may be stamped (Fable, #3504).
    nonisolated static let startAhead: TimeInterval = 5
    /// The roles a stamped `by` may carry; anything else is not run.
    nonisolated static let roles: Set<String> = ["owner", "manager", "operator"]

    /// The commands in `events` that should run now: `cmd-printer`, opened
    /// with the shop key, STAMPED by the server (`by`), fresh, of a known verb,
    /// and not already handled. Pure, for the tests.
    nonisolated static func commands(_ events: [Event], dek: Data, now: Date,
                                     handled: Set<String>) -> [Command] {
        read(events, dek: dek, now: now, handled: handled).run
    }

    /// `commands`, and `spent`: the id of every `cmd-printer` that opened, run
    /// or not. All of them are recorded as handled, so a command refused now (too
    /// old, stamped in the future, unstamped, unknown) is never run later, when
    /// its clock has caught up.
    nonisolated static func read(_ events: [Event], dek: Data, now: Date,
                                 handled: Set<String>) -> (run: [Command], spent: [String]) {
        var out: [Command] = []
        var spent: [String] = []
        var seen = handled
        for event in events where event.kind == "cmd-printer" {
            guard let blob = event.ciphertext,
                  let plain = try? SyncCrypto.openStore(blob, dek: dek),
                  case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: plain),
                  case .string(let id)? = o["id"], !id.isEmpty, !seen.contains(id) else { continue }
            seen.insert(id)
            spent.append(id)
            // Unstamped: a server before `by`, or an event stored before it. Not
            // run: who sent it is the whole question (Fable, #3504 review).
            guard let by = event.by else { continue }
            // Never empty on the wire: the server writes "owner" for an owner
            // (khayt-cloud server.js, POST /events: `role: who.role || 'owner'`;
            // #301 "by.role is never empty"). An empty, missing or unknown role
            // is carried through and REFUSED in `answer` (`role-scope`), never
            // read as the owner.
            let role = by.role ?? ""
            guard
                  case .string(let machineId)? = o["machineId"], !machineId.isEmpty,
                  case .string(let word)? = o["verb"] else { continue }
            // The phone's own `at`, sealed with the command, is REQUIRED: a
            // ciphertext posted again gets a fresh server time and a fresh event
            // `at`, but not a fresh sealed one, so a replay is bounded by
            // `maxAge`, inside the time a handled id is remembered.
            guard fresh(event.at, now: now), case .string(let said)? = o["at"], fresh(said, now: now) else { continue }
            if let received = event.receivedAt, !fresh(received, now: now) { continue }
            let action: Action
            switch word {
            case "pause": action = .control(.pause)
            case "resume": action = .control(.resume)
            case "stop": action = .control(.cancel)
            case "files":
                if case .string(let job)? = o["jobId"] { action = .files(jobId: job) } else { action = .files(jobId: nil) }
            case "send":
                // Only the send's own fields: `id`, `machineId`, `verb`, `at` and
                // `computer` are the relay's.
                var body: [String: JSONValue] = [:]
                for (k, v) in o where !["id", "machineId", "verb", "at", "computer"].contains(k) { body[k] = v }
                var stamps = [Calendar.instant(event.at)]
                if case .string(let at)? = o["at"] { stamps.append(Calendar.instant(at)) }
                if let received = event.receivedAt { stamps.append(Calendar.instant(received)) }
                let known = stamps.compactMap { $0 }
                guard known.count == stamps.count, let oldest = known.min(), let newest = known.max() else { continue }
                let said = newest.timeIntervalSince(now) > startAhead ? Date.distantPast : oldest
                var computer: String?
                if case .string(let c)? = o["computer"] { computer = c }
                action = .send(body: .object(body), at: said, computer: computer)
            case "send-status":
                guard case .string(let sendId)? = o["sendId"] else { continue }
                action = .sendStatus(sendId: sendId)
            default: continue
            }
            var command = Command(id: id, machineId: machineId, action: action, role: role, account: by.account ?? "")
            command.order = event.id.flatMap { Int($0) }
            let received = event.receivedAt.flatMap { Calendar.instant($0) }
            command.received = received
            let phone = [Calendar.instant(event.at), Calendar.instant(said)].compactMap { $0 }
            if case .control(.cancel) = action, let received {
                command.said = received
            } else {
                command.said = (phone + [received].compactMap { $0 }).min()
                // Only the phone's clock to go by, and it runs ahead: as for a start.
                if case .control(.resume) = action, received == nil,
                   let newest = phone.max(), newest.timeIntervalSince(now) > startAhead { command.said = .distantPast }
            }
            out.append(command)
        }
        return (out, spent)
    }

    /// What other computers answered on this page (`cmd-result`), by the command's id.
    nonisolated static func answers(_ events: [Event], dek: Data) -> [String: [[String: JSONValue]]] {
        var out: [String: [[String: JSONValue]]] = [:]
        for event in events where event.kind == "cmd-result" {
            guard let blob = event.ciphertext, let plain = try? SyncCrypto.openStore(blob, dek: dek),
                  case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: plain),
                  case .string(let id)? = o["id"] else { continue }
            out[id, default: []].append(o)
        }
        return out
    }

    /// Whether another computer's answer settles a Resume, so this one leaves it (the
    /// #3540 review, M2): it went, and somebody may have paused again by hand since; or
    /// it came too late, which it did here too. Any other refusal settles nothing: a
    /// laptop at home that cannot reach the printer must not keep the shop's own computer
    /// from acting. A Stop or a Pause is NEVER left to another computer's word (Dev Hub,
    /// Dec 22): done twice it does no harm, and not done it might. The desktop's `settledBy`.
    nonisolated static func settled(_ verb: PrinterVerb, by answer: [String: JSONValue]) -> Bool {
        verb == .resume && (answer["ok"] == .bool(true) || answer["why"] == .string("stale"))
    }

    /// Whether `payload`, sealed, is within the cloud's cap on an event's
    /// ciphertext (`ShopEventPublisher.maxCiphertextBytes`, the cloud's
    /// EVENT_CIPHERTEXT_MAX), measured as `send` measures it.
    nonisolated static func fits(_ payload: [String: JSONValue], dek: Data) -> Bool {
        guard let sealed = try? ShopEventPublisher.seal(payload, dek: dek),
              let bytes = try? ShopEventPublisher.wire.encode(sealed) else { return false }
        return bytes.count <= ShopEventPublisher.maxCiphertextBytes
    }

    /// The answer as it can be sent: whole when it fits; a `files` answer that
    /// would pass the 3 KB keeps as many rows from the top as fit and says how
    /// many it left out (`filesLeftOut`), as the desktop does (#3529); anything
    /// else too large is nil. Before, a long files answer was refused by the cloud
    /// (413) and the phone heard nothing.
    nonisolated static func fitting(_ reply: [String: JSONValue], dek: Data) -> [String: JSONValue]? {
        if fits(reply, dek: dek) { return reply }
        guard case .array(let all)? = reply["files"], !all.isEmpty else { return nil }
        func cut(_ k: Int) -> [String: JSONValue] {
            var o = reply
            o["files"] = .array(Array(all.prefix(k)))
            o["filesLeftOut"] = .number(Double(all.count - k))
            return o
        }
        var lo = 0
        var hi = all.count - 1
        var best: [String: JSONValue]?
        while lo <= hi {
            let k = (lo + hi) / 2
            let c = cut(k)
            if fits(c, dek: dek) { best = c; lo = k + 1 } else { hi = k - 1 }
        }
        return best
    }

    nonisolated static func fresh(_ stamp: String, now: Date) -> Bool {
        guard let at = Calendar.instant(stamp) else { return false }
        let age = now.timeIntervalSince(at)
        return age <= maxAge && age >= -skew
    }

    /// Ask the cloud for new events, run the fresh printer commands, answer
    /// each. Best effort: a failure here is the phone not hearing back, which
    /// it shows as no answer.
    func pollIfDue(shop: Shop, now: Date = Date()) async {
        let turn = shop.cloudTurn
        guard !inFlight, shop.cloudRoleCanWrite, let dek = shop.cloudDek,
              case .store(let build) = shop.source,
              let connection = try? CloudReader.connection(shop.settingsDict) else { return }
        if let lastPoll, now.timeIntervalSince(lastPoll) < Self.interval { return }
        // Two copies of Khayt can be open on one book, and both answered a phone. Only the
        // one that owns the book asks, read fresh from the file: a hand-over writes no other
        // sign. The other copy finds the command itself, on its own next poll.
        guard StoreLock.weOwnIt(build) else { return }
        inFlight = true
        defer { inFlight = false }
        lastPoll = now
        guard let token = try? await Secrets.open(connection.storedToken, for: build), !token.isEmpty else { return }
        // The first poll asks with no cursor: this Mac's clock may be ahead of
        // the server's, and a cursor from it would skip commands. What is too old
        // is left out by the server's `now` below, and what ran is remembered.
        let tail = since.map { "/events?since=" + ShopEventPublisher.stamp($0) } ?? "/events"
        guard var request = try? CloudReader.request(connection, token: token, method: "GET", tail: tail) else { return }
        request.timeoutInterval = 15
        guard let (data, response) = try? await fetch(request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let list = Self.decodePage(data) else { return }
        // Locked or signed out while the cloud answered: nothing in it is run here.
        guard shop.cloudTurn == turn else { return }
        // `since` is "after", at second precision: step back one second so a
        // second event in the same second as the last is not skipped. The
        // handled ids keep it from running twice.
        // Capped at now + skew: one event stamped in the future (a wrong
        // clock anywhere in the shop) must not move `since` past every later
        // command and silence the relay until the app restarts.
        let serverClock = Self.clock(serverNow: list.now, local: now)
        let fetchedAt = Date()
        let from = since ?? serverClock.addingTimeInterval(-Self.maxAge)
        if let newest = list.events.compactMap({ Calendar.instant($0.at) }).max() {
            since = max(from, min(newest, serverClock.addingTimeInterval(Self.skew)).addingTimeInterval(-1))
        } else {
            since = from
        }
        handled = handled.filter { serverClock.timeIntervalSince($0.value) < Self.maxAge * 5 }
        let read = Self.read(list.events, dek: dek, now: serverClock, handled: Set(handled.keys))
        // Every command that opened is spent, run or not: one refused as too old
        // or stamped ahead is never run once its clock catches up.
        for id in read.spent { handled[id] = serverClock }
        remember()
        let answers = Self.answers(list.events, dek: dek)
        for command in read.run {
            if case .control(let verb) = command.action,
               (answers[command.id] ?? []).contains(where: { Self.settled(verb, by: $0) }) { continue }
            let carry: @MainActor () async -> Void = { [self] in
                // Asked again as it starts: the book may have been taken over since the poll.
                // Nothing was done, so it is not remembered as done; the new owner runs it.
                guard shop.cloudTurn == turn, StoreLock.weOwnIt(build) else {
                    handled[command.id] = nil
                    remember()
                    return
                }
                // The server's clock moved on while this waited its turn.
                let at = serverClock.addingTimeInterval(Date().timeIntervalSince(fetchedAt))
                let held: @MainActor (Duration) async -> Bool = { [self] wait in
                    try? await Task.sleep(for: wait)
                    guard shop.cloudRoleCanWrite, shop.cloudTurn == turn, StoreLock.weOwnIt(build) else { return false }
                    return await !doneElsewhere(command, connection: connection, token: token, dek: dek)
                }
                await Self.run(command, shop: shop, now: at, dek: dek, held: held) { [self] reply, id in
                    (try? await ShopEventPublisher.post(connection, token: token, dek: dek, kind: "cmd-result",
                                                        at: ShopEventPublisher.stamp(Date()), payload: reply, id: id,
                                                        timeout: 15, fetch: fetch)) ?? (status: 0, body: nil)
                }
            }
            if case .files = command.action {
                let before = filesTurn
                filesTurn = Task { @MainActor in
                    await before?.value
                    await carry()
                }
            } else {
                Task { @MainActor in await carry() }
            }
        }
    }

    /// Whether another computer answered, after the command's own row, that it worked.
    private func doneElsewhere(_ command: Command, connection: CloudReader.Connection, token: String, dek: Data) async -> Bool {
        guard let row = command.order,
              var request = try? CloudReader.request(connection, token: token, method: "GET", tail: "/events?afterId=\(row)") else { return false }
        request.timeoutInterval = 15
        guard let (data, response) = try? await fetch(request), (response as? HTTPURLResponse)?.statusCode == 200,
              let page = Self.decodePage(data) else { return false }
        return (Self.answers(page.events, dek: dek)[command.id] ?? []).contains { $0["ok"] == .bool(true) }
    }

    /// A claim's answer is waited for this long; past it nothing is sent.
    nonisolated static let claimWait: Duration = .seconds(8)
    /// An answer later than this is not posted: the phone has given up long before.
    nonisolated static let answerWait: Duration = .seconds(60)
    private struct CloudSaid: Sendable { let status: Int; let body: JSONValue? }

    /// Posts one sealed `cmd-result` under an event id; what the cloud answered (status 0:
    /// no answer, or nothing posted).
    typealias Post = @MainActor (_ reply: [String: JSONValue], _ id: String?) async -> (status: Int, body: JSONValue?)

    /// This start's own word in the event ids of its answers (`RelayedSendTurn.answerId`).
    nonisolated static let word = String(UUID().uuidString.lowercased().prefix(8))

    /// What this Mac already answered as its claim on a send.
    private final class Claimed { var answer: [String: JSONValue]? }

    /// Runs one command and posts its answer. A send is claimed before its upload, with the
    /// answer itself: that one is then not posted again.
    static func run(_ command: Command, shop: Shop, now: Date, dek: Data, word: String = word,
                    claimWait: Duration = claimWait,
                    held: @MainActor (Duration) async -> Bool = { try? await Task.sleep(for: $0); return true },
                    post: @escaping Post) async {
        let began = ContinuousClock.now
        func whole(_ answer: [String: JSONValue]) -> [String: JSONValue]? {
            var o = answer
            o["id"] = .string(command.id)
            // Over the cloud's 3 KB even trimmed: not sent (the cloud would 413 it).
            return fitting(o, dek: dek)
        }
        let claimed = Claimed()
        let note = Shop.RelayNote()
        let said = await Self.answer(command, shop: shop, now: now, note: note) { claim in
            var sendId: String?
            if case .send(.object(let body), _, _) = command.action, case .string(let s)? = body["sendId"] { sendId = s }
            guard let id = RelayedSendTurn.claimId(commandId: command.id, sendId: sendId), let reply = whole(claim) else { return .unchecked }
            // ONCE: after a lost reply a second post would be called a duplicate of our own.
            let cloud = PhoneLatch<CloudSaid>()
            Task { @MainActor in
                let (status, body) = await post(reply, id)
                cloud.open(.init(status: status, body: body))
            }
            let got = await cloud.wait(atMost: claimWait)
            let turn = RelayedSendTurn.outcome(status: got?.status ?? 0, body: got?.body)
            if turn == .go { claimed.answer = claim }
            return turn
        }
        guard let said, said != claimed.answer, ContinuousClock.now - began < answerWait, let reply = whole(said) else { return }
        if note.asked {
            let heard = shop.printers.readings[command.machineId]?.lastOkAt.map { Date().timeIntervalSince($0) }
            switch RelayQuiet.when(command.kind, ok: said["ok"] == .bool(true), heardAgo: heard, unsure: note.unsure) {
            case .now: break
            case .never: return
            case .later:
                let ago = command.heldFrom.map { now.timeIntervalSince($0) + (ContinuousClock.now - began) / .seconds(1) }
                guard await held(.seconds(RelayQuiet.failureWait(saidAgo: ago))) else { return }
            }
        }
        _ = await post(reply, RelayedSendTurn.answerId(commandId: command.id, word: word))
    }

    /// What this Mac answers `command`, or nil to stay quiet. The poster's
    /// stamped role is asked first, against the shop's own per-printer limits
    /// (`rbac canPrinter`, the rule the LAN gate asks of a phone's role): pause,
    /// resume and stop need "control", the Send-to-printer verbs "send".
    /// `claim`: asked before a send's upload. Without one nothing is uploaded.
    /// `note`: what the relay must know besides the words.
    static func answer(_ command: Command, shop: Shop, now: Date = Date(), note: Shop.RelayNote? = nil,
                       claim: @escaping Shop.SendClaim = { _ in .unchecked }) async -> [String: JSONValue]? {
        guard Self.roles.contains(command.role), shop.relayedRoleAllows(command.role, verb: command.printerVerb) else {
            return ["ok": .bool(false), "reason": .string("role-scope"), "required": .string("machines:control")]
        }
        let who = "account:" + command.account
        let body: String
        if case .send(_, _, nil) = command.action {} else { note?.asked = true }
        switch command.action {
        case .control(let verb):
            body = await shop.phonePrinterCommand(command.machineId, verb, relayed: .init(
                said: command.said, now: now, order: command.order,
                late: { at in await Self.lateControl(command, verb, shop: shop, now: at) }, note: note)).1
        case .files(let job): body = await shop.phonePrinterFiles(command.machineId, jobId: job).1
        case .send(let send, let at, let computer):
            // Meant for another Mac: its to answer, not this one's.
            if let computer, computer != Shop.linkedComputerId() { return nil }
            guard computer != nil else {
                return ["ok": .bool(false), "reason": .string("bad-body"), "field": .string("computer")]
            }
            // The same route, with the 60 s rule on a start (`relayedAt`).
            body = await shop.phonePrinterSend(command.machineId, body: send, who: who, relayedAt: at, now: now, askTurn: claim,
                                               order: command.order, note: note).1
        case .sendStatus(let sendId): body = shop.phonePrinterSendStatus(sendId, who: who, now: now).1
        }
        do {
            var answer: [String: JSONValue] = [:]
            if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)) { answer = o }
            // Not this Mac's printer to answer for: with two Macs in a shop the
            // phone keeps the first answer, and "not connected" from the Mac
            // that cannot see the printer must not beat "stopped" from the one
            // that can. Stay quiet and let the other answer. A send another Mac
            // made (`unknown-send` here) is that Mac's to report.
            if case .string(let reason)? = answer["reason"],
               ["not-found", "not-connected", "not-watched", "unknown-send"].contains(reason) { return nil }
            return answer
        }
    }
}

extension CloudPrinterCommands.Event {
    private enum CodingKeys: String, CodingKey { case id, kind, at, ciphertext, by, receivedAt }

    /// Lenient where the server's shape is not this Mac's business: `id` as an
    /// integer or a string, and a `ciphertext` or `by` that does not read is
    /// nil (the command is then not run, as for any unreadable one). `kind` and
    /// `at` are required: without them the row is skipped.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let n = try? c.decode(Int.self, forKey: .id) {
            id = String(n)
        } else {
            id = try? c.decode(String.self, forKey: .id)
        }
        kind = try c.decode(String.self, forKey: .kind)
        at = try c.decode(String.self, forKey: .at)
        ciphertext = try? c.decode(SyncCrypto.Blob.self, forKey: .ciphertext)
        by = try? c.decode(CloudPrinterCommands.By.self, forKey: .by)
        receivedAt = try? c.decode(String.self, forKey: .receivedAt)
    }
}

extension CloudPrinterCommands.Events {
    private enum CodingKeys: String, CodingKey { case events, now }
    /// One row that does not read is left out, not the page.
    private struct Row: Decodable {
        let event: CloudPrinterCommands.Event?
        init(from decoder: Decoder) throws { event = try? CloudPrinterCommands.Event(from: decoder) }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        events = try c.decode([Row].self, forKey: .events).compactMap(\.event)
        now = try? c.decode(String.self, forKey: .now)
    }
}

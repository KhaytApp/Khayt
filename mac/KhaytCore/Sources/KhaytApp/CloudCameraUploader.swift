import Foundation
import AppKit
import KhaytCore
import os

/// "Use this Mac for cameras": this Mac sends a printer's camera to a phone away
/// from the shop's Wi‑Fi, through Khayt Cloud (khayt-cloud docs/api-contract.md,
/// "Remote camera"; Figma 386:151, approved by Dev Hub for Turki, Dec 20).
///
/// ── ONLY WHILE SOMEBODY WATCHES ───────────────────────────────────────────
///
/// The phone holds a watch lease on one machine. `/live` says when a machine's
/// first lease starts (`camera` `watching: true`) and when its last one ends; on
/// (re)connect `GET …/camera` says what is watched now. While a machine is watched
/// this Mac keeps its camera awake and asked every 2 s (the LAN phone's lease,
/// `Camera.lease`, and a `shown` count), and sends the newest still, sealed with
/// the shop's key, at most every 2 s. Nothing is sent when nobody watches: the
/// watch ends with the `camera` stop, with an upload answered `watching: false`,
/// or when the lease's `until` passes, whichever comes first. A picture that has
/// not changed for 20 s is not sent again: it is not live.
///
/// ── ONE COMPUTER SENDS ───────────────────────────────────────────────────
///
/// Khayt Cloud takes frames only from the shop's registered uploader. A free place
/// is taken by itself by the first owner's computer that sends; the owner moves it
/// with the switch in Settings › Khayt Cloud (`setUsed`). Switched off here, this
/// Mac also remembers not to take a free place by itself (`declined`), or the next
/// watch would undo the switch; and if a frame already on its way took the place
/// back, the next tick gives it up again. The rule is `CameraUpload.maySend`.
///
/// Never logged: the shop's key, a token, a frame or its plaintext. A machine's id
/// and a status code are all that is ever said.
@MainActor
@Observable
final class CloudCameraUploader {

    /// Who sends the shop's cameras, as Khayt Cloud last said. Nil: not asked yet.
    private(set) var holder: CameraUpload.Holder?
    /// Machines this Mac is sending now, for the row's "Sending now" line.
    private(set) var sending: [String] = []
    /// The last refusal, as a word key for the row (Figma 386:151 E), or nil.
    private(set) var problem: String?
    /// A switch change on its way.
    private(set) var changing = false

    @ObservationIgnored var fetch: (URLRequest) async throws -> (Data, URLResponse) = { request in
        try await CloudReader.session.data(for: request)
    }
    /// The `/live` stream's lines, blank ones included (a blank line is what sends an
    /// event). A seam: the tests hand it lines, never a socket.
    @ObservationIgnored var lines: (URLRequest) async throws -> AsyncThrowingStream<String, Error> = { request in
        let (bytes, response) = try await CloudReader.session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return AsyncThrowingStream { continuation in
            let task = Task {
                var line = Data()
                do {
                    for try await byte in bytes {
                        if byte == 0x0A {
                            continuation.yield(String(decoding: line, as: UTF8.self))
                            line.removeAll(keepingCapacity: true)
                        } else if line.count < 1_048_576 {
                            line.append(byte)
                        }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    nonisolated static let log = Logger(subsystem: "app.khayt.mac", category: "cloud-cameras")

    /// Machine → until. Only machines this Mac has a camera for are kept.
    @ObservationIgnored private(set) var watched: [String: Date] = [:]
    @ObservationIgnored private var liveTask: Task<Void, Never>?
    @ObservationIgnored private var sendTask: Task<Void, Never>?
    @ObservationIgnored private var lastSent: [String: Date] = [:]
    @ObservationIgnored private var sentFrame: [String: Data] = [:]
    /// When the picture now being sent was first sent: a frozen camera stops being sent.
    @ObservationIgnored private var sentFrameSince: [String: Date] = [:]
    @ObservationIgnored private var notBefore: [String: Date] = [:]
    /// How many steps down the size ladder a machine's frames start.
    @ObservationIgnored private var step: [String: Int] = [:]
    @ObservationIgnored private var holderAskedAt: Date?
    @ObservationIgnored private var liveShop: String?
    /// The shop the watches were begun for, so a stop can give back what they took.
    @ObservationIgnored private weak var shop: Shop?
    /// Every stop moves this on: a send already under way checks it after each wait.
    @ObservationIgnored private var generation = 0
    /// A tick under way: the printer sweep does not wait for the cloud, and does
    /// not start a second one beside it.
    @ObservationIgnored private var ticking = false
    /// Moves on with each /live task started, so one that ends on its own clears
    /// `liveTask` only if it is still the current one.
    @ObservationIgnored private var liveRun = 0
    /// A re-seed after a lapsed lease is under way: two lapses in one pass ask once.
    @ObservationIgnored private var reseeding = false
    /// Re-seeds asked, for the tests.
    @ObservationIgnored private(set) var reseeds = 0
    /// Khayt Cloud refused this sign-in (401, or a 403 on an upload): not asked again
    /// until the token changes, or `refusedFor` has passed.
    @ObservationIgnored private var refusedToken: String?
    @ObservationIgnored private var refusedAt: Date?

    /// How long a holder answer is believed before it is asked again.
    nonisolated static let holderFor: TimeInterval = 300
    /// After an ask that brought no answer (offline, a 5xx), how long until it is
    /// asked again. Before, every printer sweep asked, and the sweep waited for it
    /// (beta.48 review, M3).
    nonisolated static let holderRetry: TimeInterval = 60

    /// Whether the holder is asked now.
    nonisolated static func askHolder(known: Bool, askedAt: Date?, now: Date) -> Bool {
        guard let askedAt else { return true }
        return now.timeIntervalSince(askedAt) > (known ? holderFor : holderRetry)
    }
    /// After a refusal, how long until the holder is asked again with the same token.
    nonisolated static let refusedFor: TimeInterval = 600
    /// How often the send loop wakes: well inside the 2 s per frame.
    nonisolated static let wake: Duration = .milliseconds(500)
    /// A picture unchanged for this long is not sent again: it is not "live".
    nonisolated static let sameFrameFor: TimeInterval = 20
    /// How often a failed `GET …/camera` is tried again while `/live` is open.
    nonisolated static let seedEvery: TimeInterval = 10
    /// The size ladder: longest side, JPEG quality. The first that seals under the
    /// server's line is sent; a 413 starts the next frame one step down.
    nonisolated static let ladder: [(Int, Double)] = [(960, 0.6), (800, 0.5), (640, 0.45), (480, 0.4), (360, 0.35)]

    // MARK: - Who may, and the switch

    nonisolated static func declinedKey(_ shopId: String) -> String { "cloud.cameraUploaderDeclined." + shopId }

    nonisolated static func declined(_ shopId: String, _ defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: declinedKey(shopId))
    }

    nonisolated static func role(_ settings: [String: JSONValue]) -> String? {
        guard case .object(let cloud)? = settings["cloud"], case .string(let r)? = cloud["role"] else { return nil }
        return r.lowercased()
    }

    /// Everything the row and the loop need: a connected, unlocked shop, and a
    /// role that may hold the place. Nil otherwise: the row is not shown.
    struct Ready {
        let connection: CloudReader.Connection
        let source: Shop.Source
        let dek: Data
        let role: String?
    }

    static func ready(_ shop: Shop) -> Ready? {
        guard Shop.cloudConnected(shop.settingsDict), !shop.cloudNeedsSignIn,
              let dek = shop.cloudDek,
              let connection = try? CloudReader.connection(shop.settingsDict) else { return nil }
        let role = role(shop.settingsDict)
        guard role != "viewer" else { return nil }
        return Ready(connection: connection, source: shop.source, dek: dek, role: role)
    }

    /// The switch, as the row draws it.
    func isOn(_ shop: Shop) -> Bool {
        guard let r = Self.ready(shop) else { return false }
        return CameraUpload.switchOn(holder: holder, role: r.role,
                                     declined: Self.declined(r.connection.shopId))
    }

    private func request(_ r: Ready, _ method: String, _ tail: String) async -> URLRequest? {
        guard let token = try? await Secrets.open(r.connection.storedToken, for: r.source), !token.isEmpty,
              var request = try? CloudReader.request(r.connection, token: token, method: method, tail: tail)
        else { return nil }
        request.timeoutInterval = 15
        return request
    }

    /// Refused this sign-in: remember which token, and when.
    private func refused(_ r: Ready, now: Date = Date()) {
        refusedToken = r.connection.storedToken
        refusedAt = now
    }

    /// Still refused: the same token, inside `refusedFor`. A new sign-in clears it at once.
    private func stillRefused(_ r: Ready, now: Date) -> Bool {
        guard let token = refusedToken, let at = refusedAt else { return false }
        if token != r.connection.storedToken || now.timeIntervalSince(at) >= Self.refusedFor {
            refusedToken = nil
            refusedAt = nil
            if problem == "mac.cam_up_sign_in" { problem = nil }
            return false
        }
        return true
    }

    /// `GET …/camera-uploader`.
    func readHolder(_ shop: Shop, now: Date = Date()) async {
        guard let r = Self.ready(shop), let request = await request(r, "GET", "/camera-uploader") else { return }
        holderAskedAt = now
        guard let (data, response) = try? await fetch(request),
              let http = response as? HTTPURLResponse else { return }
        if http.statusCode == 401 { refused(r, now: now); problem = "mac.cam_up_sign_in"; return }
        guard http.statusCode == 200 else { return }
        holder = CameraUpload.holder(try? JSONDecoder().decode(JSONValue.self, from: data))
        refusedToken = nil
        refusedAt = nil
    }

    /// The owner's switch: on registers this Mac (PUT) and forgets "declined"; off
    /// remembers "declined", stops, waits for any frame already on its way, and only
    /// then clears the place (DELETE) if this Mac holds it. In that order, no frame
    /// of ours can land after the DELETE and take the place back (Fable, #3484).
    func setUsed(_ on: Bool, shop: Shop) async {
        guard let r = Self.ready(shop), CameraUpload.mayChange(role: r.role), !changing else { return }
        changing = true
        defer { changing = false }
        problem = nil
        let shopId = r.connection.shopId
        if !on {
            UserDefaults.standard.set(true, forKey: Self.declinedKey(shopId))
            let pending = sendTask
            stop()
            await pending?.value
            // Who holds it NOW: a frame of ours may have taken a free place since it
            // was last read, up to `holderFor` ago (desktop Fable L3, #3531). Unread
            // (offline), the last answer stands.
            await readHolder(shop)
            if case .thisComputer = holder {
                guard let ask = await request(r, "DELETE", "/camera-uploader") else { return }
                await change(ask, shop: shop)
            }
            return
        }
        guard var ask = await request(r, "PUT", "/camera-uploader") else { return }
        ask.setValue("application/json", forHTTPHeaderField: "Content-Type")
        ask.httpBody = Data("{}".utf8)
        if await change(ask, shop: shop) {
            UserDefaults.standard.removeObject(forKey: Self.declinedKey(shopId))
        }
        await tick(shop: shop)
    }

    /// One switch change; the row takes the server's answer, never its own guess.
    @discardableResult
    private func change(_ ask: URLRequest, shop: Shop) async -> Bool {
        guard let (data, response) = try? await fetch(ask), let http = response as? HTTPURLResponse else {
            problem = "mac.cam_up_offline"
            return false
        }
        switch http.statusCode {
        case 200..<300:
            if let h = CameraUpload.holder(try? JSONDecoder().decode(JSONValue.self, from: data)) { holder = h }
            else { await readHolder(shop) }
            return true
        case 401: problem = "mac.cam_up_sign_in"
        case 403: problem = "mac.cam_up_owner_only"
        default: problem = "mac.cam_up_failed"
        }
        await readHolder(shop)
        return false
    }

    // MARK: - The loop

    /// Called after every printer sweep: start or stop, as the rule says.
    func tick(shop: Shop, now: Date = Date()) async {
        guard let r = Self.ready(shop), !stillRefused(r, now: now) else { stop(); return }
        if Self.askHolder(known: holder != nil, askedAt: holderAskedAt, now: now) {
            await readHolder(shop, now: now)
        }
        let declined = Self.declined(r.connection.shopId)
        // Holding the place though switched off here (a frame that was on its way took it
        // back): give it up.
        if CameraUpload.mustGiveUp(holder: holder, role: r.role, declined: declined) {
            stop()
            if let ask = await request(r, "DELETE", "/camera-uploader") { await change(ask, shop: shop) }
            return
        }
        guard CameraUpload.maySend(holder: holder, role: r.role, declined: declined) else {
            stop()
            return
        }
        if liveShop != r.connection.shopId { stop() }
        self.shop = shop
        if liveTask == nil { startLive(shop: shop, shopId: r.connection.shopId) }
    }

    /// `tick`, off the printer sweep's path: a slow cloud no longer holds up the
    /// shop's alerts and the widget behind it.
    func tickInBackground(shop: Shop) {
        guard !ticking else { return }
        ticking = true
        Task { [weak self, weak shop] in
            guard let self else { return }
            defer { self.ticking = false }
            guard let shop else { return }
            await self.tick(shop: shop)
        }
    }

    /// Stop everything, and give back what the watches took: the camera's `shown`
    /// count, so it goes back to asking at its own rate.
    func stop() {
        generation += 1
        liveTask?.cancel()
        liveTask = nil
        liveShop = nil
        for id in Array(watched.keys) { end(id, shop: shop) }
        sendTask?.cancel()
        sendTask = nil
    }

    private func startLive(shop: Shop, shopId: String) {
        liveShop = shopId
        liveRun += 1
        let run = liveRun
        liveTask = Task { [weak self, weak shop] in
            var wait: Duration = .seconds(5)
            while !Task.isCancelled {
                guard let self, let shop, let r = Self.ready(shop) else {
                    // Ended on its own (signed out, the shop gone): cleared, so the
                    // next tick may start one again rather than find it "running".
                    if let self, self.liveRun == run { self.liveTask = nil; self.liveShop = nil }
                    return
                }
                if let request = await self.request(r, "GET", "/live") {
                    var ask = request
                    ask.timeoutInterval = 120
                    ask.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    // Connected first, then what is watched now: a start that comes between
                    // the two is heard on the stream, never lost between them.
                    if let stream = try? await self.lines(ask) {
                        wait = .seconds(5)
                        var seeded = await self.seed(shop)
                        var nextSeed = Date().addingTimeInterval(Self.seedEvery)
                        var parser = CameraUpload.EventLines()
                        do {
                            for try await line in stream {
                                if Task.isCancelled { return }
                                // The "no internet calls" switch, or a sign-out, while
                                // connected: the open stream is let go, not held.
                                guard OutboundGate.shared.allows(.cloud), Self.ready(shop) != nil else { break }
                                if let event = parser.feed(line), let w = CameraUpload.watch(event) {
                                    self.heard(w, shop: shop)
                                }
                                // A failed seed is tried again (the 25 s ping keeps lines coming).
                                if !seeded, Date() >= nextSeed {
                                    seeded = await self.seed(shop)
                                    nextSeed = Date().addingTimeInterval(Self.seedEvery)
                                }
                            }
                        } catch {}
                    }
                }
                if Task.isCancelled { return }
                // Dropped: what was watched is read again on the next connect.
                try? await Task.sleep(for: wait)
                wait = min(wait * 2, .seconds(60))
            }
        }
    }

    /// `GET …/camera` on (re)connect: every machine watched now. False: not read.
    @discardableResult
    func seed(_ shop: Shop, now: Date = Date()) async -> Bool {
        let run = generation
        guard let r = Self.ready(shop), let request = await request(r, "GET", "/camera"),
              let (data, response) = try? await fetch(request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              // Stopped while it was asked (switched off, signed out): not this run's to begin.
              run == generation else { return false }
        let watchedNow = CameraUpload.watched(try? JSONDecoder().decode(JSONValue.self, from: data))
        for id in Array(watched.keys) where watchedNow[id] == nil { end(id, shop: shop) }
        for (id, until) in watchedNow { begin(id, until: CameraUpload.leaseEnd(until, now: now), shop: shop) }
        return true
    }

    /// A lease lapsed with no stop heard: read what is watched now, once, while /live
    /// is open (closed, the next connect seeds anyway). Not waited for: the send loop
    /// goes on with the other machines.
    private func reseed(_ shop: Shop) {
        guard liveTask != nil, !reseeding else { return }
        reseeding = true
        reseeds += 1
        Task { [weak self, weak shop] in
            defer { self?.reseeding = false }
            guard let self, let shop else { return }
            await self.seed(shop)
        }
    }

    func heard(_ w: CameraUpload.Watch, shop: Shop, now: Date = Date()) {
        if w.watching { begin(w.machine, until: CameraUpload.leaseEnd(w.until, now: now), shop: shop) }
        else { end(w.machine, shop: shop) }
    }

    /// A watch, as the send loop sees one, without the camera lease (tests: the
    /// sample's printers have no camera). Counted as shown, as a real one is.
    func watchForTesting(_ id: String, until: Date, shop: Shop) {
        if watched[id] == nil { shop.cameras.shown[id, default: 0] += 1 }
        watched[id] = until
        self.shop = shop
        sending = watched.keys.sorted()
    }

    /// Who holds the place, as if Khayt Cloud had said so (tests).
    func holderForTesting(_ h: CameraUpload.Holder?) { holder = h; holderAskedAt = Date() }

    /// The send loop, as `begin` starts it (tests).
    func startSendingForTesting(shop: Shop) { if sendTask == nil { startSending(shop: shop) } }

    private func begin(_ id: String, until: Date?, shop: Shop) {
        guard let machine = shop.machinesInUse.first(where: { $0.id == id }), machine.hasCamera else { return }
        let now = Date()
        let end = until ?? now.addingTimeInterval(75)
        guard end > now else { return }
        let fresh = watched[id] == nil
        watched[id] = max(watched[id] ?? .distantPast, end)
        guard fresh else { return }
        self.shop = shop
        shop.cameras.shown[id, default: 0] += 1
        shop.cameras.lease(machine, until: end, shop: shop)
        shop.cameras.askSoon(id)
        sending = watched.keys.sorted()
        if sendTask == nil { startSending(shop: shop) }
    }

    private func end(_ id: String, shop: Shop?) {
        guard watched.removeValue(forKey: id) != nil else { return }
        if let shop, let n = shop.cameras.shown[id] { shop.cameras.shown[id] = n > 1 ? n - 1 : nil }
        lastSent[id] = nil
        sentFrame[id] = nil
        sentFrameSince[id] = nil
        notBefore[id] = nil
        sending = watched.keys.sorted()
    }

    private func startSending(shop: Shop) {
        sendTask = Task { [weak self, weak shop] in
            while !Task.isCancelled {
                guard let self, let shop else { return }
                if self.watched.isEmpty { self.sendTask = nil; return }
                await self.sendDue(shop: shop)
                try? await Task.sleep(for: Self.wake)
            }
        }
    }

    /// Still the same run, and still allowed to send: checked after every wait, so a
    /// switch turned off (or a stop) while a send waited sends nothing more.
    private func mayGoOn(_ run: Int, shop: Shop) -> Ready? {
        guard run == generation, !Task.isCancelled, let r = Self.ready(shop),
              CameraUpload.maySend(holder: holder, role: r.role, declined: Self.declined(r.connection.shopId))
        else { return nil }
        return r
    }

    /// One pass: every watched machine whose next frame is due.
    func sendDue(shop: Shop, now: Date = Date()) async {
        let run = generation
        guard mayGoOn(run, shop: shop) != nil else { return }
        for (id, until) in watched {
            guard let r = mayGoOn(run, shop: shop) else { return }
            // The lease's end passed with no stop heard: stop on our own, and ask what is
            // watched now, since a renewal may have been missed rather than the watch
            // ended (desktop Fable L5, #3531). Without it a watch whose renewal was lost
            // never came back while /live stayed open.
            if until <= now { end(id, shop: shop); reseed(shop); continue }
            if let t = notBefore[id], t > now { continue }
            if let t = lastSent[id], now.timeIntervalSince(t) < CameraUpload.minInterval { continue }
            guard case .picture(let jpeg)? = shop.cameras.frames[id] else { continue }
            // The same picture for 20 s: frozen, not live. Not sent again until it changes.
            if sentFrame[id] == jpeg, let since = sentFrameSince[id],
               now.timeIntervalSince(since) >= Self.sameFrameFor { continue }
            await send(id, jpeg: jpeg, ready: r, run: run, shop: shop, now: now)
        }
    }

    private func send(_ id: String, jpeg: Data, ready r: Ready, run: Int, shop: Shop, now: Date) async {
        let at = StoreWriter.iso(now)
        guard let (body, used) = await Self.sealedOffMain(machine: id, jpeg: jpeg, at: at, dek: r.dek,
                                                          from: step[id] ?? 0),
              mayGoOn(run, shop: shop) != nil,
              var ask = await request(r, "PUT", "/camera/" + id),
              mayGoOn(run, shop: shop) != nil, watched[id] != nil else { return }
        ask.setValue("application/json", forHTTPHeaderField: "Content-Type")
        ask.httpBody = body
        lastSent[id] = now
        let fetched = try? await fetch(ask)
        // Stopped while it was on its way: what it brought back is not this run's to write.
        guard run == generation else { return }
        guard let (data, response) = fetched, let http = response as? HTTPURLResponse else {
            notBefore[id] = now.addingTimeInterval(10)
            return
        }
        switch CameraUpload.answer(status: http.statusCode, body: try? JSONDecoder().decode(JSONValue.self, from: data)) {
        case .sent(let until, _):
            if sentFrame[id] != jpeg { sentFrameSince[id] = now }
            sentFrame[id] = jpeg
            step[id] = used
            if let u = CameraUpload.leaseEnd(until, now: now), let was = watched[id], u > was,
               let machine = shop.machinesInUse.first(where: { $0.id == id }), machine.hasCamera {
                watched[id] = u
                shop.cameras.lease(machine, until: u, shop: shop)
            }
            if problem == "mac.cam_up_taken" { problem = nil }
        case .notWatched:
            end(id, shop: shop)
        case .notUploader(let registered):
            Self.log.info("camera upload refused: not the uploader (registered: \(registered, privacy: .public))")
            problem = "mac.cam_up_taken"
            stop()
            await readHolder(shop, now: now)
        case .refused(let reason):
            Self.log.info("camera upload refused: \(reason, privacy: .public)")
            refused(r, now: now)
            stop()
        case .signIn:
            problem = "mac.cam_up_sign_in"
            refused(r, now: now)
            stop()
        case .slowDown(let wait):
            notBefore[id] = now.addingTimeInterval(wait)
        case .tooLarge:
            step[id] = min(used + 1, Self.ladder.count - 1)
        case .later:
            notBefore[id] = now.addingTimeInterval(10)
        }
    }

    /// `sealed`, off the main actor: decoding, shrinking, compressing and sealing a
    /// still is too much work for the thread that draws the window.
    nonisolated static func sealedOffMain(machine: String, jpeg: Data, at: String, dek: Data,
                                          from: Int) async -> (Data, Int)? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: sealed(machine: machine, jpeg: jpeg, at: at, dek: dek, from: from))
            }
        }
    }

    /// The still made small enough, sealed: the first rung of the ladder (from `from`)
    /// whose sealed body is under the server's line. Returns the body and the rung.
    nonisolated static func sealed(machine: String, jpeg: Data, at: String, dek: Data,
                                   from: Int) -> (Data, Int)? {
        guard CameraUpload.machineIdOK(machine),
              let source = CGImageSourceCreateWithData(jpeg as CFData, nil) else { return nil }
        for rung in max(0, min(from, ladder.count - 1))..<ladder.count {
            let (side, quality) = ladder[rung]
            let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                         kCGImageSourceThumbnailMaxPixelSize: side,
                                         kCGImageSourceCreateThumbnailWithTransform: true]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary),
                  let small = ProductPhotos.jpeg(image, maxDim: side, quality: quality) else { continue }
            let plain = CameraUpload.plaintext(machine: machine, at: at, width: image.width, height: image.height,
                                               jpegBase64: small.base64EncodedString())
            if let body = try? CameraUpload.body(plain, at: at, dek: dek) { return (body, rung) }
        }
        return nil
    }
}

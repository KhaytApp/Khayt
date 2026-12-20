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
/// or when the lease's `until` passes, whichever comes first.
///
/// ── ONE COMPUTER SENDS ───────────────────────────────────────────────────
///
/// Khayt Cloud takes frames only from the shop's registered uploader. A free place
/// is taken by itself by the first owner's computer that sends; the owner moves it
/// with the switch in Settings › Khayt Cloud (`setUsed`). Switched off here, this
/// Mac also remembers not to take a free place by itself (`declined`), or the next
/// watch would undo the switch. The rule is `CameraUpload.maySend`.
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
    /// The `/live` stream's lines. A seam: the tests hand it lines, never a socket.
    @ObservationIgnored var lines: (URLRequest) async throws -> AsyncThrowingStream<String, Error> = { request in
        let (bytes, response) = try await CloudReader.session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await line in bytes.lines { continuation.yield(line) }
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
    @ObservationIgnored private var notBefore: [String: Date] = [:]
    /// How many steps down the size ladder a machine's frames start.
    @ObservationIgnored private var step: [String: Int] = [:]
    @ObservationIgnored private var holderAskedAt: Date?
    @ObservationIgnored private var liveShop: String?
    /// The owner-only switch was refused this session: not asked again until it changes.
    @ObservationIgnored private var signInEnded = false

    /// How long a holder answer is believed before it is asked again.
    nonisolated static let holderFor: TimeInterval = 300
    /// How often the send loop wakes: well inside the 2 s per frame.
    nonisolated static let wake: Duration = .milliseconds(500)
    /// A frame unchanged for this long is not sent again: it is not "live".
    nonisolated static let sameFrameFor: TimeInterval = 20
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

    /// `GET …/camera-uploader`.
    func readHolder(_ shop: Shop, now: Date = Date()) async {
        guard let r = Self.ready(shop), let request = await request(r, "GET", "/camera-uploader") else { return }
        holderAskedAt = now
        guard let (data, response) = try? await fetch(request),
              let http = response as? HTTPURLResponse else { return }
        if http.statusCode == 401 { signInEnded = true; problem = "mac.cam_up_sign_in"; return }
        guard http.statusCode == 200 else { return }
        holder = CameraUpload.holder(try? JSONDecoder().decode(JSONValue.self, from: data))
        signInEnded = false
    }

    /// The owner's switch: on registers this Mac (PUT) and forgets "declined"; off
    /// clears the place if this Mac holds it (DELETE) and remembers "declined".
    func setUsed(_ on: Bool, shop: Shop) async {
        guard let r = Self.ready(shop), CameraUpload.mayChange(role: r.role), !changing else { return }
        changing = true
        defer { changing = false }
        problem = nil
        let shopId = r.connection.shopId
        if !on {
            UserDefaults.standard.set(true, forKey: Self.declinedKey(shopId))
            if case .thisComputer = holder {
                guard let ask = await request(r, "DELETE", "/camera-uploader") else { return }
                await change(ask, shop: shop)
            }
            stop()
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
        guard let r = Self.ready(shop), !signInEnded else { stop(); return }
        if holder == nil || holderAskedAt.map({ now.timeIntervalSince($0) > Self.holderFor }) ?? true {
            await readHolder(shop, now: now)
        }
        guard CameraUpload.maySend(holder: holder, role: r.role, declined: Self.declined(r.connection.shopId)) else {
            stop()
            return
        }
        if liveShop != r.connection.shopId { stop() }
        if liveTask == nil { startLive(shop: shop, shopId: r.connection.shopId) }
    }

    func stop() {
        liveTask?.cancel()
        liveTask = nil
        liveShop = nil
        for id in Array(watched.keys) { end(id, shop: nil) }
        sendTask?.cancel()
        sendTask = nil
    }

    private func startLive(shop: Shop, shopId: String) {
        liveShop = shopId
        liveTask = Task { [weak self, weak shop] in
            var wait: Duration = .seconds(5)
            while !Task.isCancelled {
                guard let self, let shop, let r = Self.ready(shop) else { return }
                if let request = await self.request(r, "GET", "/live") {
                    var ask = request
                    ask.timeoutInterval = 120
                    ask.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    await self.seed(shop)
                    if let stream = try? await self.lines(ask) {
                        wait = .seconds(5)
                        var parser = CameraUpload.EventLines()
                        do {
                            for try await line in stream {
                                if Task.isCancelled { return }
                                if let event = parser.feed(line), let w = CameraUpload.watch(event) {
                                    self.heard(w, shop: shop)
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

    /// `GET …/camera` on (re)connect: every machine watched now.
    private func seed(_ shop: Shop) async {
        guard let r = Self.ready(shop), let request = await request(r, "GET", "/camera"),
              let (data, response) = try? await fetch(request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return }
        let now = CameraUpload.watched(try? JSONDecoder().decode(JSONValue.self, from: data))
        for id in Array(watched.keys) where now[id] == nil { end(id, shop: shop) }
        for (id, until) in now { begin(id, until: CameraUpload.date(until), shop: shop) }
    }

    func heard(_ w: CameraUpload.Watch, shop: Shop) {
        if w.watching { begin(w.machine, until: w.until.flatMap(CameraUpload.date), shop: shop) }
        else { end(w.machine, shop: shop) }
    }

    /// A watch, as the send loop sees one, without the camera lease (tests: the
    /// sample's printers have no camera).
    func watchForTesting(_ id: String, until: Date) { watched[id] = until; sending = watched.keys.sorted() }

    private func begin(_ id: String, until: Date?, shop: Shop) {
        guard let machine = shop.machinesInUse.first(where: { $0.id == id }), machine.hasCamera else { return }
        let end = until ?? Date().addingTimeInterval(75)
        guard end > Date() else { return }
        let fresh = watched[id] == nil
        watched[id] = max(watched[id] ?? .distantPast, end)
        guard fresh else { return }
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

    /// One pass: every watched machine whose next frame is due.
    func sendDue(shop: Shop, now: Date = Date()) async {
        guard let r = Self.ready(shop) else { stop(); return }
        for (id, until) in watched {
            // The lease's end passed with no stop heard: stop on our own.
            if until <= now { end(id, shop: shop); continue }
            if let t = notBefore[id], t > now { continue }
            if let t = lastSent[id], now.timeIntervalSince(t) < CameraUpload.minInterval { continue }
            guard case .picture(let jpeg)? = shop.cameras.frames[id] else { continue }
            if sentFrame[id] == jpeg, let t = lastSent[id], now.timeIntervalSince(t) >= Self.sameFrameFor { continue }
            await send(id, jpeg: jpeg, ready: r, shop: shop, now: now)
        }
    }

    private func send(_ id: String, jpeg: Data, ready r: Ready, shop: Shop, now: Date) async {
        let at = StoreWriter.iso(now)
        guard let (body, used) = Self.sealed(machine: id, jpeg: jpeg, at: at, dek: r.dek, from: step[id] ?? 0),
              var ask = await request(r, "PUT", "/camera/" + id) else { return }
        ask.setValue("application/json", forHTTPHeaderField: "Content-Type")
        ask.httpBody = body
        lastSent[id] = now
        guard let (data, response) = try? await fetch(ask), let http = response as? HTTPURLResponse else {
            notBefore[id] = now.addingTimeInterval(10)
            return
        }
        switch CameraUpload.answer(status: http.statusCode, body: try? JSONDecoder().decode(JSONValue.self, from: data)) {
        case .sent(let until, _):
            sentFrame[id] = jpeg
            step[id] = used
            if let u = until.flatMap(CameraUpload.date), u > (watched[id] ?? .distantPast), watched[id] != nil,
               let machine = shop.machinesInUse.first(where: { $0.id == id }) {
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
            stop()
            signInEnded = true
        case .signIn:
            problem = "mac.cam_up_sign_in"
            signInEnded = true
            stop()
        case .slowDown(let wait):
            notBefore[id] = now.addingTimeInterval(wait)
        case .tooLarge:
            step[id] = min(used + 1, Self.ladder.count - 1)
        case .later:
            notBefore[id] = now.addingTimeInterval(10)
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

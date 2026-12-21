import Foundation
import SwiftUI
import KhaytCore

/// The camera on a printer, on the Mac.
///
/// ── WHY THIS EXISTS AND DID NOT ──────────────────────────────────────────
///
/// Khayt has shown a printer's camera since 3.0. This app carried the settings
/// through untouched and never drew one, and `lib/machine-edit.js` said why:
/// the webcam "belongs with the polling that app does not do yet". That reason
/// expired — this app polls, watches, alerts, draws a band off live readings
/// and now records what a finished print used. The camera was the most visible
/// thing left.
///
/// ── A STILL, NOT A STREAM, AND THAT IS A CHOICE ──────────────────────────
///
/// An MJPEG stream is a multipart response that never ends. A browser consumes
/// one by putting it in an `<img>`; AppKit has no equivalent, so showing one
/// here means parsing multipart boundaries out of a `URLSession` byte stream by
/// hand and holding a connection open per visible machine. A shop floor with
/// five printers is five permanent connections for a picture that changes every few
/// seconds anyway.
///
/// So this refetches the SNAPSHOT on a timer. It is what
/// `snapshotUrlFor` is for — the module refuses to hand back a stream URL for
/// exactly this reason, because buffering a stream as a "snapshot" accumulates
/// memory until the request times out.
///
/// Since Dec 19 (4b) a stream DOES play, in the one place it is worth its
/// connection: the larger live view, plus a card whose camera has no still.
/// `CameraFeed.feed` decides (the shared vectors), `MjpegStream` plays it, one
/// connection per machine and only while someone is looking. Cards with a
/// still stay on stills, for the reason above.
///
/// ── EVERY DECISION IS THE SHARED MODULE'S ────────────────────────────────
///
/// Where a camera might live, what the owner typed normalised against the
/// printer's host, whether a response is an image, and WHICH HOST may be
/// fetched from at all. None of it is re-derived here. The last one is a
/// security rule rather than a convenience: see `assertWebcamHost`.
@MainActor
@Observable
final class Camera {

    /// What the tile is showing.
    enum Frame: Equatable {
        case none
        case picture(Data)
        /// The camera answered and has no frame — warming up, or busy. NOT a
        /// fault, and drawn differently from one.
        case waiting
        /// A real picture that has stopped changing — Snapmaker's
        /// `monitor.jpg` once no Snapmaker client is watching. Drawn as the
        /// last frame it is, never as live, and never taken as a finish photo.
        case paused(Data)
        case failed(String)
    }

    private(set) var frames: [String: Frame] = [:]
    private var task: Task<Void, Never>?

    /// How many tiles are showing each machine, and the renewal keeping a
    /// Snapmaker camera awake while any is (`U1Camera.swift`).
    var watchers: [String: Int] = [:]
    var waking: [String: Task<Void, Never>] = [:]
    /// A paired phone's hold on a machine's camera, until when (`Shop+PhoneCamera.swift`), and the
    /// timer that lets it lapse.
    var leases: [String: Date] = [:]
    var leaseTimers: [String: Task<Void, Never>] = [:]
    /// The chamber light as last read, per machine. Absent: no light, or not
    /// known — no switch is drawn.
    var lights: [String: Light] = [:]

    /// Ask this machine's camera on the next sweep, not after the paused
    /// minute: it has just been told to wake up.
    func askSoon(_ id: String) { nextAsk[id] = nil }

    /// When a paused camera is next asked. A still that has not changed for
    /// minutes will not change in the next five seconds, so it is asked once a
    /// minute instead — enough to notice it waking up.
    private var nextAsk: [String: Date] = [:]
    static let pausedEvery: TimeInterval = 60

    /// ── AT THE PRINTER'S OWN RATE, AND ONLY WHERE SOMEBODY IS LOOKING ──────
    ///
    /// A still used to be refetched every five seconds for every camera. A
    /// Snapmaker U1 on stock firmware has no stream: it rewrites `monitor.jpg`
    /// about every two seconds while it is kept awake (0.47 fps, measured on a
    /// U1 on Dec 18), and that is the most any poller can show of it. So a
    /// camera on screen is asked at that rate, the larger live view twice as
    /// often (to catch each new frame soon after it is written), and a camera
    /// nobody is looking at stays at five seconds. Asking faster than the
    /// printer writes costs the printer and shows nothing new (Turki, Dec 18).
    static let liveEvery: TimeInterval = 1
    static let shownEvery: TimeInterval = 2
    static let unseenEvery: TimeInterval = 5

    /// How long until this camera is asked again.
    static func interval(after frame: Frame, shown: Bool, live: Bool) -> TimeInterval {
        if case .paused = frame { return pausedEvery }
        if live { return liveEvery }
        return shown ? shownEvery : unseenEvery
    }

    /// The scheduler's tick: short enough that the live view's second is kept.
    static let tick: Duration = .milliseconds(250)

    /// Tiles showing each machine, counted apart from `watchers` (which a
    /// camera that needs no waking gives up at once), and live views open on it.
    var shown: [String: Int] = [:]
    private(set) var live: [String: Int] = [:]
    /// One still in flight per machine, so a printer that takes its five
    /// seconds to time out holds up nobody else's picture.
    private var inFlight: [String: Task<Void, Never>] = [:]

    /// The larger live view opened, or closed, on this machine.
    func openLive(_ id: String) {
        live[id, default: 0] += 1
        // Opening the live view is asking for the stream: a failure from before is tried again.
        streamFailed.remove(id)
        streamFailedAt[id] = nil
        askSoon(id)
    }
    func closeLive(_ id: String) {
        guard let n = live[id] else { return }
        live[id] = n > 1 ? n - 1 : nil
    }

    /// Put a frame in place, for the snapshot runner: a paused still needs a
    /// camera that is not there. In memory only; the sample never starts the
    /// poller, so nothing replaces it.
    func setFrameForTesting(_ id: String, _ frame: Frame) { frames[id] = frame }

    func start(shop: Shop) {
        stop()
        task = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.sweep(shop: shop)
                try? await Task.sleep(for: Self.tick)
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        for t in inFlight.values { t.cancel() }
        inFlight = [:]
        for id in Array(streams.keys) { stopStream(id) }
        streamFailed = []
        streamFailedAt = [:]
    }

    // ── A REAL STREAM, WHERE THE SHARED RULE SAYS SO (4b, Dec 19) ───────────
    //
    // `CameraFeed.feed` (held to `test/fixtures/camera-feed-vectors.json`)
    // decides, per place: the live view plays a camera's MJPEG stream; a card
    // stays on stills unless the camera has no still. One stream per machine,
    // open only while someone is looking. A stream that ends or is refused
    // falls back to the still until nobody is looking, so reopening the live
    // view tries it again. A U1 on stock firmware has no stream and is
    // untouched: it keeps the still at the printer's rate.

    /// The stream playing for each machine, and the address it plays.
    @ObservationIgnored private var streams: [String: MjpegStream] = [:]
    private(set) var streamURLs: [String: String] = [:]
    /// Machines whose stream ended or was refused, on the still until nobody looks.
    private(set) var streamFailed: Set<String> = []
    /// When each stream failed, so it is tried again while still looked at.
    @ObservationIgnored private var streamFailedAt: [String: Date] = [:]
    /// One per stream started: a start still resolving its address when the
    /// stream was stopped and started again at the SAME address must not play
    /// a second one beside it, which comparing the address could not tell.
    @ObservationIgnored private var streamTokens: [String: UUID] = [:]
    /// Seconds on the still before a failed stream is tried again. Before, a
    /// stream was retried only once NOBODY looked, and the Machines card keeps
    /// looking: one Wi-Fi blip left it on stills for good (beta.48 review, M2).
    nonisolated static let streamRetry: TimeInterval = 20

    /// Whether a failed stream is tried again now.
    nonisolated static func retryStream(failedAt: Date?, looking: Bool, now: Date) -> Bool {
        guard looking else { return true }
        guard let failedAt else { return true }
        return now.timeIntervalSince(failedAt) >= streamRetry
    }

    /// The camera's record as `lib/webcam.js` reads it: whether a key exists is
    /// all the rule asks of one, so a sealed key is passed as it is stored.
    nonisolated static func feedRecord(_ machine: Machine) -> JSONValue {
        let w = machine.webcam
        var webcam: [String: JSONValue] = ["enabled": .bool(w?.enabled == true)]
        if let s = w?.snapshotUrl { webcam["snapshotUrl"] = .string(s) }
        if let s = w?.streamUrl { webcam["streamUrl"] = .string(s) }
        if let s = w?.streamType { webcam["streamType"] = .string(s) }
        var api: [String: JSONValue] = [:]
        if let p = machine.printerApi {
            if let t = p.type { api["type"] = .string(t) }
            if let h = p.host { api["host"] = .string(h) }
            if let k = p.apiKey { api["apiKey"] = .string(k) }
            if let c = p.accessCode { api["accessCode"] = .string(c) }
        }
        return .object(["id": .string(machine.id), "webcam": .object(webcam), "printerApi": .object(api)])
    }

    /// Where this machine is being looked at now, if anywhere.
    func place(_ id: String) -> CameraFeed.Place? {
        if (live[id] ?? 0) > 0 { return .live }
        return (shown[id] ?? 0) > 0 ? .card : nil
    }

    private func startStream(_ machine: Machine, url: String, shop: Shop) {
        let id = machine.id
        stopStream(id)
        streamURLs[id] = url
        let token = UUID()
        streamTokens[id] = token
        inFlight[id] = Task { [weak self] in
            // The poller's whole LAN rule, as the still gets it: a name judged
            // by every address it resolves to, the stream dialled at the
            // address checked, and the "make no internet calls" switch.
            var aimed: URL?
            if let engine = shop.engine, let parsed = URL(string: url) {
                aimed = await PrinterWatch.pinned(parsed, engine: engine)
            }
            guard let self, !Task.isCancelled else { return }
            self.inFlight[id] = nil
            guard self.streamTokens[id] == token else { return }
            guard let aimed, OutboundGate.shared.allows(.lan, host: aimed.host()) else {
                self.streamEnded(id, token: token, reason: "refused")
                return
            }
            var request = URLRequest(url: aimed)
            request.httpMethod = "GET"
            // Between parts, not for the whole stream: a camera that goes quiet is ended.
            request.timeoutInterval = 10
            request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
            let stream = MjpegStream(request: request, onFrame: { data in
                Task { @MainActor [weak self] in
                    guard let self, self.streamTokens[id] == token else { return }
                    let frame = Frame.picture(data)
                    if self.frames[id] != frame { self.frames[id] = frame }
                }
            }, onEnd: { reason in
                Task { @MainActor [weak self] in self?.streamEnded(id, token: token, reason: reason) }
            })
            self.streams[id] = stream
            stream.start()
        }
    }

    private func stopStream(_ id: String) {
        streams[id]?.stop()
        streams[id] = nil
        streamURLs[id] = nil
        streamTokens[id] = nil
    }

    private func streamEnded(_ id: String, token: UUID, reason: String) {
        guard streamTokens[id] == token else { return }
        stopStream(id)
        streamFailed.insert(id)
        streamFailedAt[id] = Date()
        askSoon(id)
        // A camera with no still has nothing to fall back to: said, not left on its last frame.
        frames[id] = .failed(reason == "refused" ? "refused" : "unreachable")
    }

    private func sweep(shop: Shop) {
        for machine in shop.machines {
            if Task.isCancelled { return }
            let id = machine.id
            // Not a printer in service: retired has left the shop, and under
            // service is on the bench, usually switched off — asking its camera
            // every few seconds would only draw a failure.
            guard machine.hasCamera, machine.inService else {
                if frames[id] != nil { frames[id] = nil }
                nextAsk[id] = nil
                if streamURLs[id] != nil { stopStream(id) }
                continue
            }
            // A stream where the shared rule says so, while someone is looking.
            let looking = place(id)
            if streamFailed.contains(id),
               Self.retryStream(failedAt: streamFailedAt[id], looking: looking != nil, now: Date()) {
                streamFailed.remove(id)
                streamFailedAt[id] = nil
            }
            if let looking, !streamFailed.contains(id),
               case .stream(let url)? = CameraFeed.feed(machine: Self.feedRecord(machine), place: looking) {
                if streamURLs[id] != url { startStream(machine, url: url, shop: shop) }
                continue
            }
            if streamURLs[id] != nil { stopStream(id) }
            // A stream-only camera whose stream failed has no still to ask for.
            if streamFailed.contains(id), (machine.webcam?.snapshotUrl ?? "").isEmpty,
               machine.webcam?.streamType != "rtsp" { continue }
            let now = Date()
            if inFlight[id] != nil { continue }
            if let due = nextAsk[id], due > now { continue }
            inFlight[id] = Task { [weak self] in
                let frame = await Self.fetch(machine, shop: shop)
                guard let self, !Task.isCancelled else { return }
                self.inFlight[id] = nil
                // The same bytes again (the printer has not written a new
                // frame yet) change nothing on screen, so they are not set:
                // an assignment redraws every tile reading the camera.
                if self.frames[id] != frame { self.frames[id] = frame }
                // Timed from the ANSWER, never from the ask (lib/webcam.js, the
                // shared vectors): an offline camera's 5 s timeout is longer than
                // the 2 s and 1 s on screen, so timed from the ask it was asked
                // again on the very next tick, for ever (beta.47 review).
                self.nextAsk[id] = Date().addingTimeInterval(
                    Self.interval(after: frame, shown: (self.shown[id] ?? 0) > 0,
                                  live: (self.live[id] ?? 0) > 0))
            }
        }
    }

    /// One still, or why there is not one.
    ///
    /// `lookUp` is the resolver, a seam so a test can name a public DNS name
    /// without asking the real one.
    static func fetch(_ machine: Machine, shop: Shop,
                      get: ((URLRequest) async throws -> (Data, URLResponse))? = nil,
                      lookUp: @escaping @Sendable (String) async -> [String] = { await WebhookClient.addresses(of: $0) }) async -> Frame {
        guard let engine = shop.engine else { return .none }
        guard machine.hasCamera, let cam = machine.webcam else { return .none }

        // The printer's own record, as the shared rules want it: the host it
        // is pinned to, and the type that decides which credential header goes
        // with a snapshot. The key travels SEALED and is opened at the moment
        // it is sent, never held — the same rule the poller follows.
        guard let api = await shop.printerApiRow(machine) else { return .failed("no printer") }

        // ── AN RTSP CAMERA IS FETCHED A DIFFERENT WAY ────────────────────
        //
        // Not every camera serves a JPEG. The Buddy3D that sits beside a Prusa
        // CORE One has RTSP and nothing else — no HTTP server at all — so there
        // is no snapshot URL to ask for and the printer cannot help, because it
        // is a separate device that never sees the frames.
        //
        // The address lives in `streamUrl` with `streamType: "rtsp"` rather
        // than in `snapshotUrl`, because `snapshotUrlFor` in the shared module
        // says plainly that a snapshot URL is never a stream — buffering one as
        // a still is how you accumulate memory until the request times out.
        // This does not buffer it: `RtspSession` decodes a single keyframe and
        // hangs up.
        if cam.streamType == "rtsp", let feed = cam.streamUrl, !feed.isEmpty {
            do {
                // The same host rule as everything else. An address in the book
                // arrived by restore or by sync and was not necessarily chosen
                // by the person sitting here.
                try await engine.assertWebcamHost(feed, printerApi: api)
            } catch {
                return .failed("refused")
            }
            // And the poller's LAN rule, which the one above does not apply
            // to the printer's own host — see the HTTP still below.
            // A name is resolved and the session dialled at the address that
            // was checked (`PrinterWatch.pinned`).
            guard let parsed = URL(string: feed),
                  let aimed = await PrinterWatch.pinned(parsed, engine: engine, lookUp: lookUp) else {
                return .failed("refused")
            }
            guard let session = try? RtspSession(url: aimed.absoluteString) else { return .failed("bad address") }
            do { return .picture(try await session.still()) }
            catch Rtsp.Failure.refused(404) {
                // The camera is there and has not been told to publish locally.
                // A Buddy3D answers exactly this until "RTSP stream on local
                // network" is switched on in the Prusa app, and that is a thing
                // the shop can fix — so it is not "unreachable".
                return .waiting
            }
            catch { return .failed("unreachable") }
        }


        // No RTSP, so this is an ordinary HTTP still — and it needs an address.
        guard let still = cam.snapshotUrl, !still.isEmpty else { return .none }

        // ── THE PIN, ASKED EVERY TIME ────────────────────────────────────
        //
        // Not at setup, not once per session: before every request. A snapshot
        // URL is stored in the book, and a book arrives by restore and by cloud
        // sync — so the URL on the record was not necessarily chosen by the
        // person sitting in front of this Mac.
        do {
            try await engine.assertWebcamHost(still, printerApi: api)
        } catch {
            return .failed("refused")
        }

        guard let url = URL(string: still) else { return .failed("bad address") }
        // ── AND ON THIS NETWORK, BY THE POLLER'S RULE ────────────────────
        //
        // `assertWebcamHost` lets through any address EQUAL to the printer's
        // host without asking whether that host is on the LAN — and a book
        // that arrived by restore or sync can name a public one. The poller
        // refuses such a printer (`PrinterWatch.baseURL`); the camera sent it
        // the printer's key on every frame. Same rule here, before anything
        // that may carry a credential is built.
        //
        // The rule is the poller's WHOLE rule, resolution included: a NAME is
        // judged by every address it resolves to, and the request goes to the
        // address that was checked. Only the text rule used to apply here,
        // which passes any name — `cam.attacker.example` was sent the key on
        // every frame (Oct 2026 review), and a name checked here and looked
        // up again by `URLSession` could answer differently the second time.
        guard let aimed = await PrinterWatch.pinned(url, engine: engine, lookUp: lookUp) else {
            return .failed("refused")
        }
        guard OutboundGate.shared.allows(.lan, host: aimed.host()) else { return .failed("refused") }
        var request = URLRequest(url: aimed)
        request.timeoutInterval = 5
        request.httpMethod = "GET"
        // Never a cached still. `URLSession.shared` keeps an HTTP cache, and
        // a Moonraker file reply carries `Last-Modified`, so a heuristic-fresh
        // copy of the plate as it was could be handed back as now.
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        // The credential the printer's own adapters send. It reaches the
        // printer and nowhere else — which is only true BECAUSE the host was
        // checked and the request aimed at the checked address above, and is
        // why these two steps are never separated. Whether it is the printer
        // is asked of the URL in the book (`url`), host to host.
        //
        // ONLY TO THE PRINTER ITSELF. A camera may be its own device on the
        // shop's network, and the allow-list above lets it be — so the
        // printer's API key or Bambu access code went to every such device on
        // every frame, including one named by a restored or synced book.
        // Sep 2026 scan. A separate camera is fetched without it.
        if Self.samePrinterHost(url, printerApi: api),
           let headers = try? await engine.webcamAuthHeaders(printerApi: api) {
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        }

        do {
            // ── THE REDIRECT IS REFUSED BEFORE IT IS FOLLOWED ────────────
            //
            // `URLSession` follows redirects on its own, so a permitted address
            // answering 302 with a `Location:` anywhere at all was fetched WITH
            // THE PRINTER'S CREDENTIAL ATTACHED — the `X-Api-Key` for OctoPrint
            // and PrusaLink, the access code for Bambu. The host check happens
            // before the request and never saw the second hop.
            //
            // This used to be checked AFTER the response came back, and a
            // comment here said `URLSession` "does not offer the before". It
            // does: `willPerformHTTPRedirection` on a task delegate is asked
            // before the second request is made, and returning nil stops it.
            // Checking afterwards refuses the PICTURE, which was never the
            // asset at risk — by then the key has already been handed to
            // whoever answered.
            //
            // It matters more since a camera became allowed to be its own
            // device: the printer's credential now travels to a host that is
            // not the printer, and a redirect is the way back out of the
            // allow-list from there. Electron's proxy has always passed
            // `redirect: 'manual'` in all three of its fetches. This is that,
            // and it makes `checkSnapshotHeaders`' own `redirect_refused` rule
            // reachable for the first time on this app — it could not fire
            // while the 3xx was being consumed by `URLSession`.
            let (data, response) = try await (get ?? {
                try await URLSession.shared.data(for: $0, delegate: RefuseRedirects.shared)
            })(request)

            let http = response as? HTTPURLResponse
            let refusal = try? await engine.checkSnapshot(
                status: http?.statusCode ?? 0,
                contentType: http?.value(forHTTPHeaderField: "Content-Type"),
                contentLength: data.count)
            if let refusal {
                // A camera with nothing to show is not a camera that is broken.
                return refusal == "no_frame_yet" ? .waiting : .failed(refusal)
            }
            // ── A PICTURE THAT HAS STOPPED CHANGING ──────────────────────
            //
            // Snapmaker rewrites `monitor.jpg` only while one of its own
            // clients watches. On the bench it was 2 s old mid-print and
            // frozen four minutes after the end — and a frozen plate drawn as
            // live says a print is fine after it has failed. Judged on the
            // printer's clock (`stillAge`), so a Mac that is minutes out does
            // not call a live camera paused.
            if let age = try? await engine.stillAge(lastModified: http?.value(forHTTPHeaderField: "Last-Modified"),
                                                    date: http?.value(forHTTPHeaderField: "Date"),
                                                    now: Date()),
               age.paused {
                return .paused(data)
            }
            return .picture(data)
        } catch {
            return .failed("unreachable")
        }
    }
}

/// A machine's camera, as the shop floor draws it: THE WHOLE FRAME, never cut (Turki, Dec 9; Figma
/// page 46). The picture's box takes the frame's own shape (`CameraFrameBox`, shared with the iPhone),
/// so it fills the tile edge to edge; only when `height` caps it are there bars, at the sides. A
/// camera turned a quarter is drawn at its unrotated size and turned BEFORE the clip, so it loses
/// nothing. `corner` (the Light pill) sits on the picture's corner, never on a bar.
struct CameraTile<Corner: View>: View {
    let frame: Camera.Frame
    let webcam: Machine.Webcam?
    /// The most the tile may be tall. The picture keeps its shape under it.
    var height: CGFloat = 300
    /// For the two states that say something. Optional so a preview can draw
    /// the tile without a book.
    var words: Words?
    @ViewBuilder var corner: () -> Corner

    private var rotate: Int { webcam?.rotate ?? 0 }

    var body: some View {
        switch frame {
        case .picture(let data):
            if let image = NSImage(data: data) {
                boxed(image) { picture(image) }
            } else {
                // Bytes that are not an image the system can decode. The
                // module's content-type check already refused the obvious
                // cases; this is the one it cannot see.
                empty(words?.callIt("mac.cam_unreachable"))
            }
        case .paused(let data):
            // The last frame, dimmed and labelled — never drawn as live.
            if let image = NSImage(data: data) {
                boxed(image) {
                    ZStack(alignment: .bottom) {
                        picture(image).saturation(0).opacity(0.45)
                        if let note = words?.callIt("mac.cam_paused") {
                            Text(note)
                                .font(TypeScale.caption(weight: .medium))
                                .padding(.horizontal, 8).padding(.vertical, 3)
                                .background(.regularMaterial, in: Capsule())
                                .padding(6)
                        }
                    }
                }
            } else {
                empty(words?.callIt("mac.cam_paused"))
            }
        case .waiting:
            // Warming up, not broken — and it says which, in words. A
            // registered camera that has not captured a frame is the state
            // a shop hits the moment it plugs one in.
            empty(words?.callIt("mac.cam_no_frame"))
        case .failed:
            empty(words?.callIt("mac.cam_unreachable"))
        case .none:
            empty(nil)
        }
    }

    /// The picture's box: the frame's own shape, fit under the cap, with the corner on it. Bars (black)
    /// fill the tile's width only when the cap made the picture narrower than the tile.
    private func boxed<Content: View>(_ image: NSImage, @ViewBuilder _ content: () -> Content) -> some View {
        let aspect = CameraFrameBox.aspect(width: image.size.width, height: image.size.height, rotate: rotate)
        return content()
            .aspectRatio(aspect, contentMode: .fit)
            .overlay(alignment: .bottomTrailing) { corner() }
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .frame(maxHeight: height)
            .frame(maxWidth: .infinity)
            .background(Color.black, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    /// The frame, turned and flipped as the owner set it, drawn whole inside whatever box it is given:
    /// at its unrotated size, so a quarter turn fills the box exactly once turned.
    private func picture(_ image: NSImage) -> some View {
        GeometryReader { g in
            let size = CameraFrameBox.unrotated(box: g.size, rotate: rotate)
            Image(nsImage: image)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: size.width, height: size.height)
                // The owner's own orientation. A camera zip-tied to a
                // gantry is rarely the right way up, and a picture the
                // shop has to tilt its head for is one it stops reading.
                .rotationEffect(.degrees(Double(CameraFrameBox.quarter(rotate))))
                .scaleEffect(x: (webcam?.flipH ?? false) ? -1 : 1,
                             y: (webcam?.flipV ?? false) ? -1 : 1)
                .position(x: g.size.width / 2, y: g.size.height / 2)
        }
    }

    /// No picture: the common camera shape (16:9) under the cap, so the card does not jump when the
    /// first frame arrives.
    private func empty(_ note: String?) -> some View {
        Placeholder(note: note)
            .aspectRatio(CameraFrameBox.fallback, contentMode: .fit)
            .frame(maxHeight: height)
            .frame(maxWidth: .infinity)
    }

    /// A tile with no picture in it.
    ///
    /// NOT `Khayt.ground`, which is what the first version used and what the
    /// card behind it is already painted — so the tile had no edges and a
    /// camera warming up read as a gap in the layout rather than as a camera.
    /// A surface and a hairline give it a shape, and the words say which of the
    /// two nothings this is.
    private struct Placeholder: View {
        let note: String?
        var body: some View {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(.quaternary.opacity(0.5))
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(.separator)
                VStack(spacing: 6) {
                    Drawn(mark: .machines, size: 26).foregroundStyle(Khayt.faint)
                    if let note {
                        Text(note).font(TypeScale.caption()).foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 10)
                    }
                }
            }
        }
    }
}

extension CameraTile where Corner == EmptyView {
    init(frame: Camera.Frame, webcam: Machine.Webcam?, height: CGFloat = 300, words: Words? = nil) {
        self.init(frame: frame, webcam: webcam, height: height, words: words) { EmptyView() }
    }
}

/// The larger live view (Figma 46 C): the printer's camera, whole, in a sheet. Reads the live frame
/// from the shop's cameras, so it moves as the card does. Esc closes it.
struct CameraLiveView: View {
    let machine: Machine
    let shop: Shop
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(machine.name).font(TypeScale.title())
            CameraTile(frame: shop.cameras.frames[machine.id] ?? .none, webcam: machine.webcam,
                       height: 480, words: shop.words) {
                ChamberLightButton(machine: machine, camera: shop.cameras, shop: shop).padding(8)
            }
            .frame(width: 720)
            // Asked every second while this is open (Camera.liveEvery).
            .whileSeen(on: { shop.cameras.openLive(machine.id) },
                       off: { shop.cameras.closeLive(machine.id) })
            HStack {
                Spacer()
                Button(shop.words.callIt("common.close"), action: close)
                    .keyboardShortcut(.cancelAction)
            }
        }
        .padding(20)
    }
}

/// Refuses every HTTP redirect, so a request cannot be bounced somewhere the
/// host check never saw.
///
/// `nil` from `willPerformHTTPRedirection` means "do not follow": the 3xx is
/// delivered as the response, which is what `checkSnapshotHeaders` already
/// knows to call `redirect_refused`. The alternative — re-checking the new
/// host here and following when it passes — was rejected: this delegate would
/// then hold the printer's credential and the allow-list rule, which are two
/// things that live in the engine, and the value of a camera that redirects is
/// not worth a second copy of that decision.
///
/// One shared instance. A `URLSessionTaskDelegate` is retained by the task for
/// its lifetime and this one holds nothing, so making a new one per frame would
/// allocate once a second per machine to no purpose.
final class RefuseRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    static let shared = RefuseRedirects()

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}

extension Camera {
    /// ── A PASSWORD SAVED BEFORE THE RULE STAYED ON DISK ─────────────────
    ///
    /// `normalizeWebcamUrl` refuses a camera URL with credentials in it now
    /// (`http://user:pass@cam/snap.jpg`), but one saved before that sits in
    /// plain text in `machines[].webcam` — not a sealed field, so it goes to
    /// the phone and the cloud with the book. This empties exactly those two
    /// fields, by the shared rule's verdict, and touches nothing else. A URL
    /// is only asked about when it has an `@` in it, so an ordinary book is
    /// never changed. Returns how many fields were emptied.
    static func scrubCredentials(_ root: inout [String: JSONValue],
                                 normalize: (String, JSONValue) async -> String?) async -> Int {
        guard case .array(var rows)? = root["machines"] else { return 0 }
        var emptied = 0
        for i in rows.indices {
            guard case .object(var machine) = rows[i], case .object(var cam)? = machine["webcam"] else { continue }
            let api = machine["printerApi"] ?? .object([:])
            var changed = false
            for field in ["snapshotUrl", "streamUrl"] {
                guard case .string(let url)? = cam[field], url.contains("@"),
                      await normalize(url, api) == "" else { continue }
                cam[field] = .string("")
                changed = true
                emptied += 1
            }
            if changed {
                machine["webcam"] = .object(cam)
                rows[i] = .object(machine)
            }
        }
        if emptied > 0 { root["machines"] = .array(rows) }
        return emptied
    }

    /// Is this address the printer's own host — `lib/webcam.js printerHost`,
    /// compared host to host (scheme, port and path aside)?
    nonisolated static func samePrinterHost(_ url: URL, printerApi: JSONValue) -> Bool {
        guard case .object(let p) = printerApi, case .string(let raw0)? = p["host"] else { return false }
        let raw = raw0.trimmingCharacters(in: .whitespaces)
        guard !raw.isEmpty else { return false }
        let withScheme = raw.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil
            ? raw : "http://" + raw
        guard let printer = URL(string: withScheme)?.host?.lowercased(), !printer.isEmpty,
              let target = url.host?.lowercased() else { return false }
        return printer == target
    }
}

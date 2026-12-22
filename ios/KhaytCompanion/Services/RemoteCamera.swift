import Foundation
import ImageIO
import UIKit
import KhaytCore

// ── A PRINTER'S CAMERA AWAY FROM THE SHOP (Figma 539:2 · B–F, approved Dec 18–19) ──
//
// Off the shop's Wi-Fi the phone cannot reach the printer, so it asks Khayt Cloud to
// watch (a 75 s lease, renewed every 30 s while the page is open, ended when it
// closes) and the shop's Mac uploads a still about every 2 s, sealed with the shop's
// key (khayt-cloud "Remote camera"; the Mac's side is #3484). The phone opens each
// frame with the same key and judges it with `CameraUpload.read`, held to
// test/fixtures/camera-upload-vectors.json: another machine's frame, or one whose
// sealed time differs from the reply's, is never shown, and an old one never as live.

enum RemoteCamera {
    /// The contract: renew every 30 s while the camera is on screen.
    static let renewEvery: Duration = .seconds(30)
    /// A frame is read every 2 s on the page and every second full screen (the
    /// cloud's own limit is one read a second per lease).
    static let pageEvery: Duration = .seconds(2)
    static let liveEvery: Duration = .seconds(1)
    /// No first frame this long after the watch began: the Mac isn't sending (D).
    static let noFrameAfter: TimeInterval = 10
    /// The frame on screen is this old by its own sealed time: shown dimmed, "not
    /// updating" (C). Stricter than the contract's 30 s live window, never looser.
    static let notUpdatingAfter: TimeInterval = 10
    /// A sealed frame older than this is not shown at all (Fable, #3499 3): a stale
    /// view minutes old is a different printer state, not "the last frame".
    static let tooOld: TimeInterval = 300
    /// The reply is the cloud's 64 KiB envelope plus its fields: anything much larger
    /// is not read (Fable, #3499 4).
    static let maxBody = 128 * 1024
    /// The Mac sends 640 px; a picture claiming more than this is never decoded.
    static let maxPixels = 4096

    /// What the page shows.
    enum Shown: Equatable {
        /// Watching; no frame yet and not long enough to say why.
        case waiting
        /// B: the newest frame, with its own time.
        case live(jpeg: Data, at: Date)
        /// C: the last frame, dimmed, never as live.
        case notUpdating(jpeg: Data, at: Date)
        /// D: no frame came. The Mac is off, asleep, or not the shop's camera computer.
        case notSending
        /// E: a viewer the owner hasn't allowed.
        case notForYou
        /// F: the shop's camera places are taken. One Try again, no loop.
        case busy
        /// The cloud no longer knows this phone's sign-in.
        case signIn
        /// No answer at all: no network, the cloud down, the shop offline.
        case unreachable
    }

    // MARK: - What each reply means (pure, tested)

    enum WatchReply: Equatable {
        case watching
        case notForYou
        case busy
        case signIn
        case failed
    }

    /// `POST …/camera/{machine}/watch`.
    static func watchReply(status: Int, body: Data?) -> WatchReply {
        switch status {
        case 200..<300: return .watching
        case 401: return .signIn
        case 403:
            // `device-unknown`: the token has no device row; signing in again makes one.
            return reason(body) == "device-unknown" ? .signIn : .notForYou
        case 429: return .busy
        default: return .failed
        }
    }

    enum FrameReply {
        case frame(at: String, ciphertext: SyncCrypto.Blob)
        case noFrameYet
        /// 409 `not-watching`: the lease ended (run out, or a viewer's machine given
        /// to staff). Watched again once; still refused, it is busy.
        case notWatching
        /// 429: asked inside the second. Skip this round.
        case tooSoon
        case notForYou
        case signIn
        case failed
    }

    /// `GET …/camera/{machine}`.
    static func frameReply(status: Int, body: Data?) -> FrameReply {
        if let body, body.count > maxBody { return .failed }
        switch status {
        case 200:
            struct Reply: Decodable { let at: String; let ciphertext: SyncCrypto.Blob }
            guard let body, let r = try? JSONDecoder().decode(Reply.self, from: body) else { return .failed }
            return .frame(at: r.at, ciphertext: r.ciphertext)
        case 404: return .noFrameYet
        case 409: return .notWatching
        case 429: return .tooSoon
        case 401: return .signIn
        case 403: return reason(body) == "device-unknown" ? .signIn : .notForYou
        default: return .failed
        }
    }

    /// A sealed frame opened and judged: the JPEG and its sealed time when it may be
    /// shown, live or not; nil when it is refused or does not open.
    static func open(_ ciphertext: SyncCrypto.Blob, bodyAt: String, machine: String, dek: Data,
                     now: Date) -> (jpeg: Data, at: Date, seen: CameraUpload.Seen)? {
        guard let plain = try? SyncCrypto.openStore(ciphertext, dek: dek),
              let value = try? JSONDecoder().decode(JSONValue.self, from: plain) else { return nil }
        let seen = CameraUpload.read(value, urlMachine: machine, bodyAt: bodyAt, now: now)
        guard seen != .refused, case .object(let o) = value, case .string(let b64)? = o["jpeg"],
              let jpeg = Data(base64Encoded: b64), let at = CameraUpload.date(bodyAt) else { return nil }
        return (jpeg, at, seen)
    }

    /// Whether an opened frame replaces the one on screen: strictly newer by its sealed
    /// time (a reordered or replayed older reply never goes back in time), and not
    /// older than `tooOld` (Fable, #3499 3).
    static func accepts(_ at: Date, over newest: Date?, now: Date) -> Bool {
        guard now.timeIntervalSince(at) <= tooOld else { return false }
        guard let newest else { return true }
        return at > newest
    }

    /// The picture, decoded only when it is a JPEG no larger than `maxPixels` a side,
    /// read from its header first (Fable, #3499 4).
    nonisolated static func image(_ jpeg: Data) -> UIImage? {
        guard jpeg.count >= 3, jpeg.prefix(3) == Data([0xFF, 0xD8, 0xFF]),
              let source = CGImageSourceCreateWithData(jpeg as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, w <= maxPixels, h <= maxPixels,
              let cg = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        return UIImage(cgImage: cg)
    }

    /// What the full-screen view does for a state (Fable, #3499 1): live as it is,
    /// "not updating" dimmed with its label, and closed for a state with no frame.
    enum Cover: Equatable { case live, dimmed, close }

    static func cover(for shown: Shown) -> Cover {
        switch shown {
        case .live: return .live
        case .notUpdating: return .dimmed
        case .waiting: return .live
        default: return .close
        }
    }

    /// The frame on screen, as of `now`: live only while it is live by the seal and
    /// not older than `notUpdatingAfter`.
    static func shown(jpeg: Data, at: Date, seen: CameraUpload.Seen, now: Date) -> Shown {
        seen == .live && now.timeIntervalSince(at) <= notUpdatingAfter
            ? .live(jpeg: jpeg, at: at) : .notUpdating(jpeg: jpeg, at: at)
    }

    /// Whether this page watches through the cloud: the printers' word comes relayed
    /// (the phone is away from the shop), there is a sign-in, and the machine's id is
    /// one the cloud takes (the Mac never sends any other).
    static func away(liveSource: LiveSnapshot.Source?, signedIn: Bool, machineId: String?) -> Bool {
        guard liveSource == .cloud, signedIn, let machineId else { return false }
        return CameraUpload.machineIdOK(machineId)
    }

    /// "your Mac" only when the computer this phone is paired with is a Mac (Figma
    /// 539:2 wording): the computer id a Mac gives is `mac-…`, a desktop's `pc-…`.
    static func fromAMac(computerId: String?) -> Bool { computerId?.hasPrefix("mac-") ?? false }

    static func tail(_ machine: String, watch: Bool) -> String {
        "/camera/" + machine + (watch ? "/watch" : "")
    }

    private static func reason(_ body: Data?) -> String? {
        guard let body, case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let r)? = o["reason"] else { return nil }
        return r
    }
}

extension KhaytAPIClient {

    /// One call to the cloud's camera routes for this phone's sign-in. Nil: no
    /// sign-in, the shop offline (P8), or no answer.
    private func cameraCall(_ method: String, tail: String) async -> (status: Int, body: Data)? {
        guard let cloud = cloudShop, (try? OutboundGate.shared.require(.cloud)) != nil,
              var request = try? CloudReader.request(
                CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: ""),
                token: cloud.token, method: method, tail: tail) else { return nil }
        request.timeoutInterval = 10
        request.cachePolicy = .reloadIgnoringLocalCacheData
        // The test hook exists only in DEBUG (KhaytAPIClient): referenced
        // bare, the Release archive did not compile (week-52 cut).
        var fetch: (URLRequest) async throws -> (Data, URLResponse) = { try await CloudReader.session.data(for: $0) }
        #if DEBUG
        if let fake = remoteCameraFetchForTesting { fetch = fake }
        #endif
        guard let (data, response) = try? await fetch(request) else { return nil }
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    /// Start or renew this phone's lease on `machine`.
    func watchCamera(_ machine: String) async -> RemoteCamera.WatchReply? {
        guard let r = await cameraCall("POST", tail: RemoteCamera.tail(machine, watch: true)) else { return nil }
        return RemoteCamera.watchReply(status: r.status, body: r.body)
    }

    /// End it, so the Mac stops at once rather than when the lease runs out.
    func unwatchCamera(_ machine: String) async {
        _ = await cameraCall("DELETE", tail: RemoteCamera.tail(machine, watch: true))
    }

    /// The newest frame.
    func cameraFrame(_ machine: String) async -> RemoteCamera.FrameReply? {
        guard let r = await cameraCall("GET", tail: RemoteCamera.tail(machine, watch: false)) else { return nil }
        return RemoteCamera.frameReply(status: r.status, body: r.body)
    }

    /// The shop's data key, for opening a frame.
    var cameraKey: Data? { cloud?.dek }

    /// Whether the paired computer is a Mac, for the page's words.
    var camerasFromAMac: Bool {
        RemoteCamera.fromAMac(computerId: InvoiceOwner.owner(for: settings.macIdentityKey))
    }
}

/// One camera page's watch away from the shop: the lease, the frames and what the
/// page shows, apart from the view so every rule is tested as behaviour
/// (RemoteCameraTests).
@MainActor
final class RemoteCameraWatch: ObservableObject {
    struct Calls {
        var watch: (String) async -> RemoteCamera.WatchReply?
        var unwatch: (String) async -> Void
        var frame: (String) async -> RemoteCamera.FrameReply?
    }

    @Published private(set) var shown: RemoteCamera.Shown = .waiting
    @Published private(set) var image: UIImage?

    let machine: String
    private let key: Data?
    private let calls: Calls
    private let now: () -> Date
    private var newest: (at: Date, seen: CameraUpload.Seen, jpeg: Data)?
    private var since: Date
    /// A POST was sent (or is on its way): leaving or pausing sends DELETE.
    private(set) var watchAsked = false
    /// The page is in the background or closed: nothing is asked.
    private(set) var paused = false
    /// One re-watch after a 409; a second 409 is busy (Fable, #3499 5).
    private var rewatched = false

    init(machine: String, key: Data?, calls: Calls, now: @escaping () -> Date = Date.init) {
        self.machine = machine; self.key = key; self.calls = calls; self.now = now
        self.since = now()
    }

    /// E, F and a lost sign-in: nothing more is asked until the person does.
    var isFinal: Bool {
        switch shown {
        case .notForYou, .busy, .signIn: return true
        default: return false
        }
    }

    private var waitedLong: Bool { now().timeIntervalSince(since) > RemoteCamera.noFrameAfter }

    /// Start or renew the lease.
    func renew() async {
        guard !paused, !isFinal else { return }
        watchAsked = true
        let reply = await calls.watch(machine)
        // Paused or left while the POST was on its way: the lease it made is ended.
        if paused { await calls.unwatch(machine); return }
        switch reply {
        case .watching?: break
        case .notForYou?: shown = .notForYou
        case .busy?: shown = .busy
        case .signIn?: shown = .signIn
        case .failed?, nil: if newest == nil, waitedLong { shown = .unreachable }
        }
    }

    /// Read the newest frame and show it, or say why there is none.
    func poll() async {
        guard !paused, !isFinal else { return }
        let reply = await calls.frame(machine)
        guard !paused else { return }
        switch reply {
        case .frame(let bodyAt, let ciphertext)?:
            rewatched = false
            if let key, let opened = RemoteCamera.open(ciphertext, bodyAt: bodyAt, machine: machine, dek: key, now: now()),
               RemoteCamera.accepts(opened.at, over: newest?.at, now: now()),
               let picture = RemoteCamera.image(opened.jpeg) {
                image = picture
                newest = (opened.at, opened.seen, opened.jpeg)
            }
        case .notWatching?:
            if rewatched { shown = .busy; return }
            rewatched = true
            await renew()
        case .notForYou?: shown = .notForYou; return
        case .signIn?: shown = .signIn; return
        case .noFrameYet?, .tooSoon?: break
        case .failed?, nil:
            if newest == nil, waitedLong { shown = .unreachable; return }
        }
        guard !isFinal else { return }
        if let n = newest {
            if now().timeIntervalSince(n.at) > RemoteCamera.tooOld {
                // Minutes old: no longer the last frame, the Mac has stopped.
                newest = nil; image = nil; shown = .notSending
            } else {
                shown = RemoteCamera.shown(jpeg: n.jpeg, at: n.at, seen: n.seen, now: now())
            }
        } else if waitedLong, shown == .waiting || shown == .notSending || shown == .unreachable {
            shown = .notSending
        }
    }

    /// The app left the foreground, or the page closed: the lease is ended at once.
    func pause() async {
        paused = true
        guard watchAsked else { return }
        watchAsked = false
        await calls.unwatch(machine)
    }

    /// Back in the foreground: watched again, as when the page opened.
    func resume() async {
        guard paused else { return }
        paused = false
        since = now()
        await renew()
    }

    /// F's Try again: one watch, then the frames as usual.
    func tryAgain() async {
        shown = .waiting
        rewatched = false
        since = now()
        await renew()
        await poll()
    }

    #if DEBUG
    /// Screenshots (`-KhaytCameraAway`): a state shown as is.
    func show(_ state: RemoteCamera.Shown, image: UIImage?) { shown = state; self.image = image }
    #endif
}

extension RemoteCameraWatch.Calls {
    @MainActor static func cloud(_ api: KhaytAPIClient) -> Self {
        Self(watch: { await api.watchCamera($0) }, unwatch: { await api.unwatchCamera($0) },
             frame: { await api.cameraFrame($0) })
    }
}

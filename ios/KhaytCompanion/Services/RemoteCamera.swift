import Foundation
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
        guard let cloud, (try? OutboundGate.shared.require(.cloud)) != nil,
              var request = try? CloudReader.request(
                CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: ""),
                token: cloud.token, method: method, tail: tail) else { return nil }
        request.timeoutInterval = 10
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let fetch = remoteCameraFetchForTesting ?? { try await CloudReader.session.data(for: $0) }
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

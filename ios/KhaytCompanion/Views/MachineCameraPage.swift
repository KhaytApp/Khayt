import SwiftUI
import UIKit
import KhaytCore

/// How often a camera is asked, and when a frame is new (Dec 18, Dev Hub).
///
/// A Snapmaker U1 rewrites its still about every 2 s (0.47 fps, measured on
/// Big U1); asking every 3 s showed only some of them. The page asks every
/// 2 s, the full-screen view every second, and a frame whose Last-Modified
/// has not moved is not read again.
enum CameraPoll {
    static let pageEvery: Duration = .seconds(2)
    static let liveEvery: Duration = .seconds(1)
    /// The Mac holds a U1 awake 90 s per call; asked again well before.
    static let awakeEvery: Duration = .seconds(45)

    /// A frame worth reading: the camera gives no Last-Modified, or it has
    /// moved since the frame on screen.
    static func isNew(lastModified: String?, shown: String?, haveFrame: Bool) -> Bool {
        guard haveFrame, let lastModified, !lastModified.isEmpty else { return true }
        return lastModified != shown
    }
}

/// A printer's camera: a still frame, fetched from the printer on the shop's
/// Wi-Fi every 2 s while the page is open (every second full screen). A U1 is
/// kept awake meanwhile by asking the Mac (`KhaytAPIClient.cameraAwake`).
struct MachineCameraPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var printers: LivePrinters
    let name: String
    let source: KhaytAPIClient.CameraSource
    /// The machine, for keeping its camera awake through the Mac. Nil: not asked.
    var machineId: String? = nil
    /// The Last-Modified of the frame on screen.
    @State private var shownModified: String?

    @State private var frame: UIImage?
    @State private var problem: String?
    /// The Mac can't be asked to keep this camera awake from this phone.
    @State private var cannotWake = false
    @State private var at: Date?
    @State private var showingLive = false

    // Away from the shop (Figma 539:2 · B–F): watched through Khayt Cloud.
    @State private var shown: RemoteCamera.Shown = .waiting
    /// The newest frame opened, with its sealed time and how the seal judged it.
    @State private var newest: (jpeg: Data, at: Date, seen: CameraUpload.Seen)?
    @State private var watchSince: Date?
    /// A watch is held: Leave ends it.
    @State private var watching = false

    /// Off the shop's Wi-Fi with a sign-in: the cloud's way.
    private var away: Bool {
        #if DEBUG
        if source.url.scheme == "sample", UserDefaults.standard.string(forKey: "KhaytCameraAway") != nil { return true }
        #endif
        return RemoteCamera.away(liveSource: printers.source, signedIn: api.cloud != nil, machineId: machineId)
    }

    /// The camera box's tallest on the page: 60% of the screen.
    static var maxFrameHeight: CGFloat {
        let screen = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.screen.bounds.height ?? 844
        return (screen * 0.6).rounded()
    }

    var body: some View {
        Group {
            if away { awayPage } else { shopPage }
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $showingLive) {
            CameraLiveView(name: name, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV,
                           frame: $frame, at: $at) { if away { await fetchAway() } else { await fetch() } }
        }
    }

    // MARK: - On the shop's Wi-Fi (A)

    private var shopPage: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                // The frame's own ratio, whole (Figma 413:3 · A, B): never a
                // fixed box it is cropped or turned out of. Tap: larger, live.
                Button { showingLive = true } label: {
                    // At most ~60% of the screen tall (Dev Hub on #3202, as the
                    // Mac caps its card): a 90°-turned frame is narrower,
                    // centred, with bars at the sides, and the page never
                    // scrolls for it. The live view has the whole screen.
                    CameraFrameView(image: frame, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV)
                        .frame(maxHeight: Self.maxFrameHeight)
                        .frame(maxWidth: .infinity)
                        .background(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).fill(KhaytDesign.sunk))
                        .overlay { if frame == nil, problem == nil { ProgressView() } }
                }
                .buttonStyle(.plain)
                .disabled(frame == nil)
                .accessibilityLabel(L10n.format("camera.live.label", name))
                .accessibilityHint(L10n.tr("camera.live.hint"))
                if let problem { V2Note(text: problem, tone: KhaytDesign.attention) }
                if cannotWake { V2Note(text: L10n.tr("pair.again.line"), tone: KhaytDesign.attention) }
                if let at {
                    Text(L10n.format("camera.at", at.formatted(Date.FormatStyle(date: .omitted, time: .standard).locale(L10n.locale).gregorian())))
                        .font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                }
            }
            .padding(16)
        }
        .task {
            // While the page is open; SwiftUI cancels the task when it closes.
            // The full-screen view asks for itself, faster: not both at once.
            while !Task.isCancelled {
                if !showingLive { await fetch() }
                try? await Task.sleep(for: CameraPoll.pageEvery)
            }
        }
        .task {
            // Keep a U1's camera awake through the Mac while the page is open.
            guard let machineId else { return }
            while !Task.isCancelled {
                let answer = await api.cameraAwake(machineId: machineId)
                cannotWake = api.lastCameraAwake?.phoneCannotWake ?? false
                guard answer.asksAgain else { return }
                try? await Task.sleep(for: CameraPoll.awakeEvery)
            }
        }
    }

    // MARK: - Away from the shop (B–F)

    private var awayPage: some View {
        let mac = api.camerasFromAMac
        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                switch shown {
                case .live, .notUpdating:
                    Button { showingLive = true } label: {
                        CameraFrameView(image: frame, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV)
                            .frame(maxHeight: Self.maxFrameHeight)
                            .frame(maxWidth: .infinity)
                            .background(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).fill(KhaytDesign.sunk))
                            // C: the last frame stays, dimmed, never shown as live.
                            .opacity(isNotUpdating ? 0.45 : 1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.format("camera.live.label", name))
                    .accessibilityHint(L10n.tr("camera.live.hint"))
                default:
                    awayMessage(mac: mac)
                }
                if let line = awayFooter(mac: mac) {
                    Text(line).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                }
            }
            .padding(16)
        }
        .task {
            // The lease: renewed every 30 s while the page is open, never after a
            // refusal (E, F: Try again asks once).
            watchSince = Date()
            while !Task.isCancelled {
                if !isFinal { await watch() }
                try? await Task.sleep(for: RemoteCamera.renewEvery)
            }
        }
        .task {
            while !Task.isCancelled {
                if !showingLive, !isFinal { await fetchAway() }
                try? await Task.sleep(for: RemoteCamera.pageEvery)
            }
        }
        .onDisappear {
            // Leaving ends the watch, so the Mac stops at once.
            guard watching, let machineId else { return }
            watching = false
            Task { await api.unwatchCamera(machineId) }
        }
    }

    private var isNotUpdating: Bool { if case .notUpdating = shown { return true }; return false }

    /// E, F and a lost sign-in: nothing more is asked until the person does.
    private var isFinal: Bool {
        switch shown {
        case .notForYou, .busy, .signIn: return true
        default: return false
        }
    }

    @ViewBuilder
    private func awayMessage(mac: Bool) -> some View {
        VStack(spacing: 10) {
            switch shown {
            case .waiting:
                ProgressView()
            case .notSending:
                messageText(L10n.tr(mac ? "camera.away.not_sending.mac" : "camera.away.not_sending.computer"))
            case .notForYou:
                messageText(L10n.tr("camera.away.not_for_you"))
            case .busy:
                messageText(L10n.tr("camera.away.busy"))
                Button(L10n.tr("camera.away.try_again")) { Task { await tryAgain() } }
                    .buttonStyle(.bordered)
            case .signIn:
                messageText(L10n.tr("cloud.signed_out"))
            case .unreachable:
                messageText(L10n.tr("camera.away.unreachable"))
            case .live, .notUpdating:
                EmptyView()
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, minHeight: 200)
        .background(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).fill(KhaytDesign.sunk))
    }

    private func messageText(_ s: String) -> some View {
        Text(s).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    private func awayFooter(mac: Bool) -> String? {
        func time(_ d: Date) -> String {
            d.formatted(Date.FormatStyle(date: .omitted, time: .standard).locale(L10n.locale).gregorian())
        }
        switch shown {
        case .live(_, let at): return L10n.format(mac ? "camera.away.live.mac" : "camera.away.live.computer", time(at))
        case .notUpdating(_, let at): return L10n.format(mac ? "camera.away.stale.mac" : "camera.away.stale.computer", time(at))
        case .notSending: return L10n.tr("camera.away.asking")
        case .notForYou, .busy: return L10n.tr("camera.away.on_wifi")
        default: return nil
        }
    }

    /// Start or renew the lease, and say what a refusal means.
    private func watch() async {
        #if DEBUG
        if source.url.scheme == "sample" { showSample(); return }
        #endif
        guard let machineId else { return }
        switch await api.watchCamera(machineId) {
        case .watching?: watching = true
        case .notForYou?: shown = .notForYou
        case .busy?: shown = .busy
        case .signIn?: shown = .signIn
        case .failed?, nil: if newest == nil, shown == .waiting, waitedLong { shown = .unreachable }
        }
    }

    /// F's Try again: one watch, then the frames as usual.
    private func tryAgain() async {
        shown = .waiting
        watchSince = Date()
        await watch()
        if !isFinal { await fetchAway() }
    }

    private var waitedLong: Bool {
        Date().timeIntervalSince(watchSince ?? Date()) > RemoteCamera.noFrameAfter
    }

    /// Read the newest frame and show it, or say why there is none.
    private func fetchAway() async {
        #if DEBUG
        if source.url.scheme == "sample" { showSample(); return }
        #endif
        guard let machineId, !isFinal else { return }
        let reply = await api.cameraFrame(machineId)
        switch reply {
        case .frame(let bodyAt, let ciphertext)?:
            if let key = api.cameraKey,
               let opened = RemoteCamera.open(ciphertext, bodyAt: bodyAt, machine: machineId, dek: key, now: Date()) {
                if opened.at != newest?.at, let image = UIImage(data: opened.jpeg) {
                    frame = image
                    at = opened.at
                    newest = opened
                } else if opened.at == newest?.at {
                    newest = opened
                }
            }
        case .notWatching?:
            // The lease ran out, or staff took a viewer's place: asked once more.
            await watch()
        case .notForYou?: shown = .notForYou; return
        case .signIn?: shown = .signIn; return
        case .noFrameYet?, .tooSoon?:
            break
        case .failed?, nil:
            // No answer at all, and nothing to show: say so rather than spin.
            if newest == nil, waitedLong { shown = .unreachable; return }
        }
        guard !isFinal else { return }
        if let newest {
            shown = RemoteCamera.shown(jpeg: newest.jpeg, at: newest.at, seen: newest.seen, now: Date())
        } else if waitedLong, shown == .waiting || shown == .notSending {
            shown = .notSending
        }
    }

    private func fetch() async {
        #if DEBUG
        // `-KhaytOpen camera:16x9|rot90`: a drawn frame, for screenshots (Figma 413:3).
        if source.url.scheme == "sample" {
            frame = Self.sampleFrame(); problem = nil; at = Date()
            // `-KhaytCameraLive YES`: the larger live view too (Figma 413:3 · C).
            if UserDefaults.standard.bool(forKey: "KhaytCameraLive"), !Self.liveShown { Self.liveShown = true; showingLive = true }
            return
        }
        #endif
        // A camera is the shop's own network (P8 `lan`): always on at a
        // private address, refused at a public one while the shop is offline.
        guard (try? OutboundGate.shared.require(.lan, url: source.url)) != nil else {
            problem = L10n.tr("camera.offline"); return
        }
        var request = URLRequest(url: source.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        request.httpMethod = "GET"
        do {
            let (bytes, response) = try await NoRedirects.session.bytes(for: request)
            guard let http = response as? HTTPURLResponse else { problem = L10n.tr("camera.offline"); return }
            let verdict = await api.snapshotHeadersOK(status: http.statusCode,
                                                      contentType: http.value(forHTTPHeaderField: "Content-Type"),
                                                      length: http.expectedContentLength)
            guard verdict.ok else {
                bytes.task.cancel()
                problem = L10n.tr(verdict.reason == "no_frame_yet" ? "camera.no_frame" : "camera.offline")
                return
            }
            // The same frame as on screen: not read again, and its time stays
            // the time it was taken, so a camera that stopped says so.
            let modified = http.value(forHTTPHeaderField: "Last-Modified")
            guard CameraPoll.isNew(lastModified: modified, shown: shownModified, haveFrame: frame != nil) else {
                bytes.task.cancel()
                problem = nil
                return
            }
            var data = Data()
            for try await b in bytes {
                data.append(b)
                if data.count > 8 * 1024 * 1024 { bytes.task.cancel(); problem = L10n.tr("camera.offline"); return }
            }
            guard let image = UIImage(data: data) else { problem = L10n.tr("camera.offline"); return }
            frame = image
            shownModified = modified
            problem = nil
            at = Date()
        } catch {
            if !Task.isCancelled { problem = L10n.tr("camera.offline") }
        }
    }
}

#if DEBUG
extension MachineCameraPage {
    /// `-KhaytCameraAway live|stale|sending|you|busy`: a state of the away page, on the
    /// drawn frame (Figma 539:2 · B–F screenshots).
    fileprivate func showSample() {
        let image = Self.sampleFrame()
        let jpeg = image.jpegData(compressionQuality: 0.7) ?? Data()
        let now = Date()
        frame = image
        switch UserDefaults.standard.string(forKey: "KhaytCameraAway") {
        case "stale": at = now.addingTimeInterval(-17); shown = .notUpdating(jpeg: jpeg, at: now.addingTimeInterval(-17))
        case "sending": shown = .notSending
        case "you": shown = .notForYou
        case "busy": shown = .busy
        default: at = now; shown = .live(jpeg: jpeg, at: now)
        }
    }

    /// A 16:9 frame, drawn: a dark bed with its top and bottom edges marked.
    static var liveShown = false

    static func sampleFrame() -> UIImage {
        let size = CGSize(width: 1280, height: 720)
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            let g = ctx.cgContext
            UIColor(white: 0.16, alpha: 1).setFill(); g.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 0.26, alpha: 1).setStroke(); g.setLineWidth(2)
            for x in stride(from: 0.0, through: 1280.0, by: 128.0) { g.move(to: CGPoint(x: x, y: 0)); g.addLine(to: CGPoint(x: x, y: 720)) }
            for y in stride(from: 0.0, through: 720.0, by: 120.0) { g.move(to: CGPoint(x: 0, y: y)); g.addLine(to: CGPoint(x: 1280, y: y)) }
            g.strokePath()
            UIColor(red: 0.36, green: 0.67, blue: 0.43, alpha: 1).setFill()
            UIBezierPath(roundedRect: CGRect(x: 430, y: 260, width: 420, height: 300), cornerRadius: 24).fill()
            UIColor.systemRed.setFill()
            g.fill(CGRect(x: 0, y: 0, width: 1280, height: 14)); g.fill(CGRect(x: 0, y: 706, width: 1280, height: 14))
            let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.boldSystemFont(ofSize: 40), .foregroundColor: UIColor.white]
            ("bed top edge" as NSString).draw(at: CGPoint(x: 24, y: 24), withAttributes: attrs)
            ("bed bottom edge" as NSString).draw(at: CGPoint(x: 24, y: 640), withAttributes: attrs)
        }
    }
}
#endif

/// A session that follows no redirect — the rule refuses one (`redirect_refused`),
/// because a camera on the LAN must not be able to send the request elsewhere.
private extension NoRedirects {
    static let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
}

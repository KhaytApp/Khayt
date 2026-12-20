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

    /// Off the shop's Wi-Fi with a sign-in: the cloud's way.
    private var away: Bool {
        #if DEBUG
        if source.url.scheme == "sample", UserDefaults.standard.string(forKey: "KhaytCameraAway") != nil { return true }
        #endif
        return RemoteCamera.away(liveSource: printers.source, signedIn: api.cloud != nil, machineId: machineId)
    }

    /// The machine the cloud is asked about (the drawn sample's own, for screenshots).
    private var awayMachine: String? {
        #if DEBUG
        if source.url.scheme == "sample" { return "sample" }
        #endif
        return machineId
    }

    /// The camera box's tallest on the page: 60% of the screen.
    static var maxFrameHeight: CGFloat {
        let screen = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.screen.bounds.height ?? 844
        return (screen * 0.6).rounded()
    }

    var body: some View {
        Group {
            if away, let machine = awayMachine {
                RemoteCameraPage(name: name, source: source,
                                 watch: RemoteCameraWatch(machine: machine, key: api.cameraKey, calls: .cloud(api)))
            } else { shopPage }
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $showingLive) {
            CameraLiveView(name: name, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV,
                           frame: $frame, at: $at) { await fetch() }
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

import SwiftUI
import UIKit
import KhaytCore

/// A printer's camera away from the shop (Figma 539:2 · B–F): the still the shop's Mac
/// sends through Khayt Cloud. Every rule is `RemoteCameraWatch`'s; this draws it, and
/// holds the lease only while the page is on screen and the app in the foreground.
struct RemoteCameraPage: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.scenePhase) private var phase
    let name: String
    let source: KhaytAPIClient.CameraSource
    @StateObject private var watch: RemoteCameraWatch
    @State private var showingLive = false
    @State private var liveFrame: UIImage?
    @State private var liveAt: Date?

    init(name: String, source: KhaytAPIClient.CameraSource, watch: @autoclosure @escaping () -> RemoteCameraWatch) {
        self.name = name
        self.source = source
        _watch = StateObject(wrappedValue: watch())
    }

    private var sample: Bool {
        #if DEBUG
        return source.url.scheme == "sample"
        #else
        return false
        #endif
    }

    var body: some View {
        let mac = api.camerasFromAMac
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                switch watch.shown {
                case .live, .notUpdating:
                    Button { showingLive = true } label: {
                        CameraFrameView(image: watch.image, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV)
                            .frame(maxHeight: MachineCameraPage.maxFrameHeight)
                            .frame(maxWidth: .infinity)
                            .background(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).fill(KhaytDesign.sunk))
                            // C: the last frame stays, dimmed, never shown as live.
                            .opacity(RemoteCamera.cover(for: watch.shown) == .dimmed ? 0.45 : 1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.format("camera.live.label", name))
                    .accessibilityHint(L10n.tr("camera.live.hint"))
                default:
                    message(mac: mac)
                }
                if let line = Self.footer(watch.shown, mac: mac) {
                    Text(line).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
                }
            }
            .padding(16)
        }
        .fullScreenCover(isPresented: $showingLive) {
            CameraLiveView(name: name, rotate: source.rotate, flipH: source.flipH, flipV: source.flipV,
                           frame: $liveFrame, at: $liveAt,
                           dimmed: RemoteCamera.cover(for: watch.shown) == .dimmed,
                           line: Self.footer(watch.shown, mac: mac)) { await poll() }
        }
        .onChange(of: watch.shown, initial: true) { _, shown in
            liveFrame = watch.image
            if case .live(_, let at) = shown { liveAt = at } else if case .notUpdating(_, let at) = shown { liveAt = at }
            // E, F, a lost sign-in or no frame: the full screen closes on the message.
            if RemoteCamera.cover(for: shown) == .close { showingLive = false }
        }
        .task {
            #if DEBUG
            if sample { showSample(); return }
            #endif
            // Back on the page (another tab and back, the full screen closed):
            // `end()` paused the watch, and nothing else resumes it while the
            // app stayed in front, so the page froze (week-52 review).
            await watch.resume()
            // The lease: renewed every 30 s while the page is open and the app in front.
            while !Task.isCancelled {
                await watch.renew()
                try? await Task.sleep(for: RemoteCamera.renewEvery)
            }
        }
        .task {
            guard !sample else { return }
            while !Task.isCancelled {
                if !showingLive { await watch.poll() }
                try? await Task.sleep(for: RemoteCamera.pageEvery)
            }
        }
        .onChange(of: phase) { _, now in
            if now == .active { Task { await watch.resume() } } else { end() }
        }
        // Opening the full screen is not leaving: its view polls the same watch.
        .onDisappear { if !showingLive { end() } }
    }

    private func poll() async { if !sample { await watch.poll() } }

    /// End the lease at once, finished even when the app is going to the background
    /// (Fable, #3499 2).
    private func end() {
        guard !sample else { return }
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        task = app.beginBackgroundTask(withName: "camera-unwatch") { app.endBackgroundTask(task) }
        let watch = watch
        Task {
            await watch.pause()
            app.endBackgroundTask(task)
        }
    }

    @ViewBuilder
    private func message(mac: Bool) -> some View {
        VStack(spacing: 10) {
            switch watch.shown {
            case .waiting:
                ProgressView()
            case .notSending:
                text(L10n.tr(mac ? "camera.away.not_sending.mac" : "camera.away.not_sending.computer"))
            case .notForYou:
                text(L10n.tr("camera.away.not_for_you"))
            case .busy:
                text(L10n.tr("camera.away.busy"))
                Button(L10n.tr("camera.away.try_again")) { Task { await watch.tryAgain() } }
                    .buttonStyle(.bordered)
            case .signIn:
                text(L10n.tr("cloud.signed_out"))
            case .unreachable:
                text(L10n.tr("camera.away.unreachable"))
            case .live, .notUpdating:
                EmptyView()
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, minHeight: 200)
        .background(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).fill(KhaytDesign.sunk))
    }

    private func text(_ s: String) -> some View {
        Text(s).font(.khayt(15, relativeTo: .body)).foregroundStyle(KhaytDesign.ink)
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    /// The line under the frame (and in the full-screen view).
    static func footer(_ shown: RemoteCamera.Shown, mac: Bool) -> String? {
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

    #if DEBUG
    /// `-KhaytCameraAway live|stale|sending|you|busy`: a state of the page, on the drawn
    /// frame (Figma 539:2 · B–F screenshots).
    private func showSample() {
        let image = MachineCameraPage.sampleFrame()
        let jpeg = image.jpegData(compressionQuality: 0.7) ?? Data()
        let now = Date()
        switch UserDefaults.standard.string(forKey: "KhaytCameraAway") {
        case "stale": watch.show(.notUpdating(jpeg: jpeg, at: now.addingTimeInterval(-17)), image: image)
        case "sending": watch.show(.notSending, image: nil)
        case "you": watch.show(.notForYou, image: nil)
        case "busy": watch.show(.busy, image: nil)
        default: watch.show(.live(jpeg: jpeg, at: now), image: image)
        }
    }
    #endif
}

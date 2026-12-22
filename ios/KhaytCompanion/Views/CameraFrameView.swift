import SwiftUI
import UIKit
import KhaytCore

/// One camera frame, whole: fit, never filled. The image is drawn at its
/// unrotated size inside a box sized to the rotated one, then turned and
/// flipped, and only then clipped, so nothing of the frame is cut. The box is
/// KhaytCore's `CameraFrameBox`, the Mac's and lib's `fitBox` rule (#3215).
struct CameraFrameView: View {
    let image: UIImage?
    let rotate: Int
    let flipH: Bool
    let flipV: Bool
    var corner: CGFloat = 14
    var ground: Color = KhaytDesign.sunk

    var body: some View {
        let size = image?.size ?? .zero
        GeometryReader { geo in
            // The frame's own size before the turn: the box's sides swapped.
            let own = CameraFrameBox.unrotated(box: geo.size, rotate: rotate)
            ZStack {
                ground
                if let image {
                    Image(uiImage: image)
                        .resizable().scaledToFit()
                        .frame(width: own.width, height: own.height)
                        .rotationEffect(.degrees(Double(rotate)))
                        .scaleEffect(x: flipH ? -1 : 1, y: flipV ? -1 : 1)
                        .frame(width: geo.size.width, height: geo.size.height)
                }
            }
        }
        .aspectRatio(CameraFrameBox.aspect(width: size.width, height: size.height, rotate: rotate), contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: corner))
    }
}

/// Tap on the frame: the camera larger, live, still fit, on black (Figma 413:3 · C).
struct CameraLiveView: View {
    @Environment(\.dismiss) private var dismiss
    let name: String
    let rotate: Int
    let flipH: Bool
    let flipV: Bool
    @Binding var frame: UIImage?
    @Binding var at: Date?
    /// Away from the shop (Fable, #3499 1): a frame that is not updating stays dimmed
    /// here as on the page, and the page's own line replaces the bare time.
    var dimmed = false
    var line: String? = nil
    /// Fetches the next frame into the bindings (the page's own fetch).
    let refresh: () async -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                Spacer(minLength: 0)
                CameraFrameView(image: frame, rotate: rotate, flipH: flipH, flipV: flipV, corner: 0, ground: .black)
                    .accessibilityLabel(L10n.format("camera.live.label", name))
                    .opacity(dimmed ? 0.45 : 1)
                if let line {
                    Text(line).font(.khayt(12, relativeTo: .caption)).foregroundStyle(.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                } else if let at {
                    Text(name + " · " + at.formatted(Date.FormatStyle(date: .omitted, time: .standard).locale(L10n.locale).gregorian()))
                        .font(.khayt(12, relativeTo: .caption)).foregroundStyle(.white.opacity(0.75))
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(L10n.tr("common.done")) { dismiss() } }
            }
            .toolbarBackground(.black, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
        .task {
            // Live while it is open: every second (`CameraPoll.liveEvery`).
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: CameraPoll.liveEvery)
            }
        }
    }
}

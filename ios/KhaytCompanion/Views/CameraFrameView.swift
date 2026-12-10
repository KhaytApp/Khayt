import SwiftUI
import UIKit

/// The box a printer camera's frame is shown in: the frame's own ratio,
/// swapped when the camera is turned 90° or 270°, 16:9 until a frame is known.
///
/// The same rule as the Mac's (`CameraFrameBox.aspect` in KhaytCore, which the
/// Mac lane is adding). Switch to that one when it is on main. Turki, Dec 9: the
/// U1's bed was cut top and bottom on the Mac (a filled tile). On the phone, a
/// camera turned 90° lost its ends: rotated after layout and clipped to the
/// unrotated box.
enum PhoneCameraBox {
    static func aspect(width: CGFloat, height: CGFloat, rotate: Int) -> CGFloat {
        guard width > 0, height > 0, width.isFinite, height.isFinite else { return 16 / 9 }
        let turn = ((rotate % 360) + 360) % 360
        return (turn == 90 || turn == 270) ? height / width : width / height
    }

    static func quarterTurned(_ rotate: Int) -> Bool {
        let turn = ((rotate % 360) + 360) % 360
        return turn == 90 || turn == 270
    }
}

/// One camera frame, whole: fit, never filled. The image is drawn at its
/// unrotated size inside a box sized to the rotated one, then turned and
/// flipped, and only then clipped, so nothing of the frame is cut.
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
            let turned = PhoneCameraBox.quarterTurned(rotate)
            // The frame's own size before the turn: the box's sides swapped.
            let w = turned ? geo.size.height : geo.size.width
            let h = turned ? geo.size.width : geo.size.height
            ZStack {
                ground
                if let image {
                    Image(uiImage: image)
                        .resizable().scaledToFit()
                        .frame(width: w, height: h)
                        .rotationEffect(.degrees(Double(rotate)))
                        .scaleEffect(x: flipH ? -1 : 1, y: flipV ? -1 : 1)
                        .frame(width: geo.size.width, height: geo.size.height)
                }
            }
        }
        .aspectRatio(PhoneCameraBox.aspect(width: size.width, height: size.height, rotate: rotate), contentMode: .fit)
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
    /// Fetches the next frame into the bindings (the page's own fetch).
    let refresh: () async -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                Spacer(minLength: 0)
                CameraFrameView(image: frame, rotate: rotate, flipH: flipH, flipV: flipV, corner: 0, ground: .black)
                    .accessibilityLabel(L10n.format("camera.live.label", name))
                if let at {
                    Text(name + " · " + at.formatted(Date.FormatStyle(date: .omitted, time: .standard).locale(L10n.locale)))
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
            // Live while it is open, as the page is: every few seconds.
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }
}

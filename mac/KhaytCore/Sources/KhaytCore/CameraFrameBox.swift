import Foundation
import CoreGraphics

/// The box a printer camera's frame is shown in, so the WHOLE frame shows (Turki, Dec 9: the Machines
/// card cut the top and bottom off a U1's bed). The twin of lib/webcam.js `fitBox`, held to
/// test/fixtures/camera-fit-vectors.json (`CameraFrameBoxTests`), and shared by the Mac and the iPhone
/// (KhaytCore ships in both), so all three apps draw a camera the same way.
///
/// The contract the apps keep: the box takes the frame's shape (`aspect`); the picture is drawn fit,
/// never fill, at its own (unrotated) size inside a box sized to the rotated one; rotation and flips are
/// applied before the clip; a larger live view is fit too.
public enum CameraFrameBox {
    /// Before the first frame (or for a frame with no usable size): the common camera shape.
    public static let fallback: CGFloat = 16.0 / 9.0

    /// A rotation normalised to 0..<360, as lib does: `((round(rotate) % 360) + 360) % 360`.
    public static func quarter(_ rotate: Int) -> Int { ((rotate % 360) + 360) % 360 }

    /// A quarter turn (90 or 270 after normalising) swaps the frame's sides. Exactly lib's test: a
    /// stored rotation is always 0/90/180/270 (`ROTATIONS`).
    public static func isQuarter(_ rotate: Int) -> Bool { quarter(rotate) == 90 || quarter(rotate) == 270 }

    /// Width over height of the box: the frame's own, swapped when it is turned a quarter.
    public static func aspect(width: CGFloat, height: CGFloat, rotate: Int) -> CGFloat {
        let own: CGFloat = (width.isFinite && height.isFinite && width > 0 && height > 0) ? width / height : fallback
        return isQuarter(rotate) ? 1 / own : own
    }

    /// The size the picture is drawn at inside a box of `box`, BEFORE it is rotated, so that once
    /// rotated it fills the box exactly (a quarter turn swaps the sides).
    public static func unrotated(box: CGSize, rotate: Int) -> CGSize {
        isQuarter(rotate) ? CGSize(width: box.height, height: box.width) : box
    }

    public struct Fit: Equatable, Sendable {
        public let w: Int, h: Int
        public let quarter: Bool
        /// The picture's size before it is turned (`unrotated`).
        public let imgW: Int, imgH: Int
    }

    /// lib's `fitBox(frame, rotate, max)`: the largest box of the frame's (turned) shape inside `max`,
    /// in whole points (JavaScript's Math.round), never under 1.
    public static func fit(frame: CGSize?, rotate: Int, max: CGSize) -> Fit {
        let a = aspect(width: frame?.width ?? 0, height: frame?.height ?? 0, rotate: rotate)
        let mw = Swift.max(1, max.width.isFinite && max.width > 0 ? max.width : 1)
        let mh = Swift.max(1, max.height.isFinite && max.height > 0 ? max.height : 1)
        var w = mw, h = mw / a
        if h > mh { h = mh; w = mh * a }
        func jsRound(_ v: CGFloat) -> Int { Int((v + 0.5).rounded(.down)) }
        let W = Swift.max(1, jsRound(w)), H = Swift.max(1, jsRound(h))
        let q = isQuarter(rotate)
        return Fit(w: W, h: H, quarter: q, imgW: q ? H : W, imgH: q ? W : H)
    }
}

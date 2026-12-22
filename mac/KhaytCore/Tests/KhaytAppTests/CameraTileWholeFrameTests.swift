import AppKit
import SwiftUI
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// The camera tile shows the WHOLE frame (Turki, Dec 9; Figma page 46): measured, windowless, and
/// photographed before and after when KHAYT_SNAPSHOT_DIR is set.
@Suite(.serialized) @MainActor
struct CameraTileWholeFrameTests {
    /// A test camera frame of a given size: a grey bed with its top and bottom edges marked in red, so a
    /// crop shows as missing red.
    static func frame(_ w: Int, _ h: Int) -> Data {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8,
                                   samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                   colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor(white: 0.18, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: w, height: h).fill()
        NSColor(white: 0.4, alpha: 1).setFill(); NSRect(x: w / 5, y: h / 14, width: w * 3 / 5, height: h * 6 / 7).fill()
        NSColor.systemRed.setFill()
        NSRect(x: 0, y: h - h / 20, width: w, height: h / 20).fill()    // top edge
        NSRect(x: 0, y: 0, width: w, height: h / 20).fill()             // bottom edge
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])!
    }

    /// A camera the owner set to turn a quarter, as a book holds it.
    static let turned90 = try! JSONDecoder().decode(Machine.Webcam.self, from: Data(#"{"rotate":90}"#.utf8))

    static func height<V: View>(_ v: V, width: CGFloat) -> CGFloat {
        let host = NSHostingView(rootView: v.frame(width: width))
        return host.fittingSize.height
    }

    @Test("a 16:9 frame gets a 16:9 tile (not 181 pt); a quarter-turned one is capped and drawn whole")
    func shape() {
        let wide = CameraTile(frame: .picture(Self.frame(1920, 1080)), webcam: nil)
        #expect(abs(Self.height(wide, width: 474) - 474 * 9 / 16) < 1, "the whole 16:9 frame: ~267 pt tall")
        let turned = CameraTile(frame: .picture(Self.frame(1920, 1080)),
                                webcam: Self.turned90, height: 300)
        #expect(abs(Self.height(turned, width: 474) - 300) < 1, "9:16 under the 300 pt cap")
        let waiting = CameraTile(frame: .waiting, webcam: nil)
        #expect(abs(Self.height(waiting, width: 474) - 474 * 9 / 16) < 1, "16:9 before the first frame")
    }

    /// What the grid is told. Filled by `onPreferenceChange`, read after a layout pass.
    final class Reported { var height: CGFloat = 0 }

    /// A machine card on the floor, pinned (as `Machines` pins it) to a shared height SHORTER than its
    /// own: what happens when the camera's first frame or a "Right now" block arrives after the shelf
    /// measured. Beta.46 squeezed the picture to fit and reported the squeezed height, so the shelf
    /// never grew: an 85 pt camera in a wide black strip (Turki, Dec 18).
    @Test("a card pinned shorter than itself reports its real height, and its camera keeps the full width")
    func pinnedCardDoesNotSqueezeTheCamera() {
        let reported = Reported()
        let tile = CameraTile(frame: .picture(Self.frame(1920, 1080)), webcam: nil)
        let card = VStack(alignment: .leading, spacing: 12) {
            tile
            Color.gray.frame(height: 400)   // the name, the machine and Right now
        }
        .card(padding: 14, fills: true)
        .atCardHeight(200)
        .onPreferenceChange(CardHeight.self) { reported.height = $0 }
        let host = NSHostingView(rootView: card.frame(width: 474))
        host.frame = NSRect(x: 0, y: 0, width: 474, height: 900)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        let inner: CGFloat = 474 - 28
        let natural = 14 + inner * 9 / 16 + 12 + 400 + 14
        #expect(abs(reported.height - natural) < 2,
                "reports its own height (\(natural)), not the 200 it was pinned to: got \(reported.height)")
        // The camera alone, as the card lays it out: full width at 16:9.
        #expect(abs(Self.height(tile, width: inner) - inner * 9 / 16) < 1)
    }

    @Test("the card asks for its content's ideal height before it is measured (source)")
    func cardMeasuresIdealHeight() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/Surface.swift"), encoding: .utf8)
        #expect(src.contains(".fixedSize(horizontal: false, vertical: fills)"))
    }

    @Test("before and after, photographed (KHAYT_SNAPSHOT_DIR)")
    func photographs() throws {
        guard let dir = SnapshotTests.outputDir else { return }
        let data = Self.frame(1920, 1080)
        // BEFORE: main's tile, as it drew a frame (Camera.swift .fill in a fixed 181 pt, clipped).
        let before = Image(nsImage: NSImage(data: data)!).resizable().aspectRatio(contentMode: .fill)
            .frame(height: 181).frame(maxWidth: .infinity).clipped()
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        try Self.shoot(before, "camera-before-474", dir)
        try Self.shoot(CameraTile(frame: .picture(data), webcam: nil) {
            Text("Light on").font(.caption).padding(.horizontal, 8).padding(.vertical, 3)
                .background(.regularMaterial, in: Capsule()).padding(6)
        }, "camera-after-474", dir)
        try Self.shoot(CameraTile(frame: .picture(data), webcam: Self.turned90, height: 300) {
            Text("Light on").font(.caption).padding(.horizontal, 8).padding(.vertical, 3)
                .background(.regularMaterial, in: Capsule()).padding(6)
        }, "camera-after-turned-474", dir)
    }

    static func shoot<V: View>(_ view: V, _ name: String, _ dir: URL) throws {
        let host = NSHostingView(rootView: view.frame(width: 474).padding(16).background(Color.white))
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
        host.cacheDisplay(in: host.bounds, to: rep)
        try rep.representation(using: .png, properties: [:])!.write(to: dir.appending(path: name + ".png"))
    }
}

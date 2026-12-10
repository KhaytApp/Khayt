import CoreGraphics
import Foundation
import Testing
@testable import KhaytCore

/// The camera box shows the whole frame (Turki, Dec 9), and the desktop (lib/webcam.js fitBox), the Mac
/// and the iPhone use the same rule: every case in test/fixtures/camera-fit-vectors.json.
struct CameraFrameBoxTests {
    struct File: Decodable { let vectors: [Case] }
    struct Size: Decodable { let w: Double; let h: Double }
    struct Out: Decodable { let w: Int; let h: Int; let quarter: Bool; let imgW: Int; let imgH: Int }
    struct Case: Decodable { let name: String; let frame: Size?; let rotate: Int; let max: Size; let out: Out }

    @Test("every shared case: the box, the quarter turn, and the picture's unrotated size")
    func vectors() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/camera-fit-vectors.json")
        let cases = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
        #expect(cases.count >= 13)
        for c in cases {
            let got = CameraFrameBox.fit(frame: c.frame.map { CGSize(width: $0.w, height: $0.h) }, rotate: c.rotate,
                                         max: CGSize(width: c.max.w, height: c.max.h))
            #expect(got == CameraFrameBox.Fit(w: c.out.w, h: c.out.h, quarter: c.out.quarter, imgW: c.out.imgW, imgH: c.out.imgH),
                    Comment(rawValue: c.name))
        }
    }

    @Test("the box takes the frame's own shape, swapped for a quarter turn; 16:9 before the first frame")
    func aspect() {
        #expect(abs(CameraFrameBox.aspect(width: 1920, height: 1080, rotate: 0) - 1920.0 / 1080.0) < 1e-12)
        #expect(abs(CameraFrameBox.aspect(width: 640, height: 480, rotate: 180) - 640.0 / 480.0) < 1e-12)
        // The iPhone's #3202 pins these too (PhoneCameraBox): the apps must agree.
        for r in [90, 270, -90, -270, 450] {
            #expect(abs(CameraFrameBox.aspect(width: 1920, height: 1080, rotate: r) - 1080.0 / 1920.0) < 1e-12, Comment(rawValue: "\(r)"))
        }
        #expect(CameraFrameBox.aspect(width: 0, height: 0, rotate: 0) == CameraFrameBox.fallback)
        #expect(CameraFrameBox.aspect(width: .nan, height: 480, rotate: 0) == CameraFrameBox.fallback)
    }

    @Test("rotations normalise mod 360, as lib does")
    func quarter() {
        #expect([0, 90, 180, 270, 360, 450, -90, -180, 720].map(CameraFrameBox.quarter) == [0, 90, 180, 270, 0, 90, 270, 180, 0])
    }

    @Test("drawn at the unrotated size, a quarter-turned picture fills its box exactly once rotated")
    func unrotated() {
        let box = CGSize(width: 180, height: 320)
        #expect(CameraFrameBox.unrotated(box: box, rotate: 90) == CGSize(width: 320, height: 180))
        #expect(CameraFrameBox.unrotated(box: box, rotate: 0) == box)
    }
}

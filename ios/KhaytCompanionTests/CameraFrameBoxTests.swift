import XCTest
@testable import KhaytCompanion

/// The printer camera is shown whole (Turki, Dec 9; Figma 413:3): the box is
/// the frame's own ratio, swapped for a camera turned 90° or 270°, 16:9 until
/// a frame is known. The same rule as the Mac's KhaytCore `CameraFrameBox`.
final class CameraFrameBoxTests: XCTestCase {

    func testTheBoxIsTheFramesOwnRatio() {
        XCTAssertEqual(PhoneCameraBox.aspect(width: 1280, height: 720, rotate: 0), 16 / 9, accuracy: 1e-9)
        XCTAssertEqual(PhoneCameraBox.aspect(width: 640, height: 480, rotate: 180), 4 / 3, accuracy: 1e-9)
    }

    func testAQuarterTurnSwapsIt() {
        for turn in [90, 270, -90, -270, 450] {
            XCTAssertEqual(PhoneCameraBox.aspect(width: 1280, height: 720, rotate: turn), 9 / 16, accuracy: 1e-9, "\(turn)")
            XCTAssertTrue(PhoneCameraBox.quarterTurned(turn), "\(turn)")
        }
        for turn in [0, 180, 360, -180] { XCTAssertFalse(PhoneCameraBox.quarterTurned(turn), "\(turn)") }
    }

    func testNoFrameYetIsSixteenByNine() {
        XCTAssertEqual(PhoneCameraBox.aspect(width: 0, height: 0, rotate: 90), 16 / 9, accuracy: 1e-9)
        XCTAssertEqual(PhoneCameraBox.aspect(width: .nan, height: 720, rotate: 0), 16 / 9, accuracy: 1e-9)
    }

    /// No camera view fills its frame: the page and the live view draw fit.
    func testNoCameraViewCrops() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Views")
        for name in ["CameraFrameView.swift", "MachineCameraPage.swift"] {
            let text = try String(contentsOf: views.appendingPathComponent(name), encoding: .utf8)
            XCTAssertFalse(text.contains("scaledToFill") || text.contains("contentMode: .fill"), name)
        }
    }
}

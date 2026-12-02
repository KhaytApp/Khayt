import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Privacy audit Dec 2 (website-claims P8): the iPhone page says unpairing
/// deletes the shop's data on the phone. Two things outlived it until the
/// app was deleted: the notification extension's index of job ids and
/// stages, and the shop's address, name and this phone's name in settings.
@MainActor
final class SignOutForgetsTests: XCTestCase {

    func testTheAlertIndexGoesWithTheBook() throws {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "signout-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["printLog": .array([.object(["id": .string("J-1"), "status": .string("printing")])])],
                         scope: nil)
        let index = AlertIndex.url(in: dir)
        XCTAssertTrue(FileManager.default.fileExists(atPath: index.path), "written beside the book")
        book.forget()
        XCTAssertFalse(FileManager.default.fileExists(atPath: index.path), "job ids and stages outlived the book")
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        XCTAssertEqual(left.filter { $0.hasSuffix(".json") }, [], "no shop file left: \(left)")
    }

    func testUnpairingForgetsWhereTheShopWasAndItsName() {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.shopLabel, s.phoneName, s.isPaired)
        defer { (s.host, s.port, s.shopLabel, s.phoneName, s.isPaired) = saved }
        s.host = "192.168.1.40"; s.port = 3300; s.shopLabel = "Ward Workshop, King Fahd Rd"; s.phoneName = "Noura's iPhone"
        s.unpair()
        XCTAssertEqual(s.host, "")
        XCTAssertEqual(s.port, 3219)
        XCTAssertEqual(s.shopLabel, "")
        XCTAssertEqual(s.phoneName, "")
        for key in ["khayt.host", "khayt.port", "khayt.shopLabel", "khayt.phoneName"] {
            XCTAssertNil(UserDefaults.standard.object(forKey: key), key)
        }
    }
}

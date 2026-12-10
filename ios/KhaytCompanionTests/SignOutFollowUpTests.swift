import XCTest
@testable import KhaytCompanion

/// The #3235 review's follow-ups (Dec 10): a job photo still loading is
/// dropped after signing out of Khayt Cloud alone, and a Sign out's delete
/// that failed is tried again at the next launch.
final class SignOutFollowUpTests: XCTestCase {
    private var dir: URL!
    private var savedRetry = false

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "followup-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        savedRetry = ShopTraces.owesRetry
    }

    override func tearDownWithError() throws {
        ShopTraces.owesRetry = savedRetry
        try? FileManager.default.removeItem(at: dir)
    }

    // MARK: - (1) the photo

    func testAPhotoStillLoadingIsDroppedAfterSigningOutOfTheCloudAlone() {
        let generation = ShopGate.generation, cloud = ShopGate.cloudGeneration
        XCTAssertTrue(ShopPhotoImage.stillCurrent(generation, cloud))
        ShopGate.signedOutOfCloud()
        XCTAssertFalse(ShopPhotoImage.stillCurrent(generation, cloud), "the cloud's photo, after its sign-out")
        XCTAssertTrue(ShopPhotoImage.stillCurrent(ShopGate.generation, ShopGate.cloudGeneration), "one started after is shown")
    }

    // MARK: - (2) the retry at launch

    private func folders() throws -> (cookies: URL, temp: URL) {
        let cookies = dir.appending(path: "Cookies", directoryHint: .isDirectory)
        let temp = dir.appending(path: "tmp", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: cookies, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        try Data("c".utf8).write(to: cookies.appending(path: "com.khaytapp.companion.binarycookies"))
        try Data("p".utf8).write(to: temp.appending(path: "khayt-paper-1.pdf"))
        try Data("x".utf8).write(to: temp.appending(path: "not-ours.txt"))
        return (cookies, temp)
    }

    func testOwedDeletesAreTriedAgainAtLaunchAndTheFlagClears() throws {
        let (cookies, temp) = try folders()
        ShopTraces.owesRetry = true
        let done = try XCTUnwrap(ShopTraces.retryOwedRemovals(cookies: cookies, temp: temp))
        XCTAssertEqual(done.removed, 2)
        XCTAssertTrue(done.failed.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: cookies.appending(path: "com.khaytapp.companion.binarycookies").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: temp.appending(path: "khayt-paper-1.pdf").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: temp.appending(path: "not-ours.txt").path), "nothing else touched")
        XCTAssertFalse(ShopTraces.owesRetry, "all of it went: not tried again")
    }

    func testNothingIsTouchedWhenNothingIsOwed() throws {
        let (cookies, temp) = try folders()
        ShopTraces.owesRetry = false
        XCTAssertNil(ShopTraces.retryOwedRemovals(cookies: cookies, temp: temp))
        XCTAssertTrue(FileManager.default.fileExists(atPath: temp.appending(path: "khayt-paper-1.pdf").path))
    }

    func testARetryThatStillFailsKeepsTheFlag() throws {
        let (_, temp) = try folders()
        // A "folder" that is a file: it cannot be listed, so the delete fails.
        let notAFolder = dir.appending(path: "Cookies-file")
        try Data("f".utf8).write(to: notAFolder)
        ShopTraces.owesRetry = true
        let done = try XCTUnwrap(ShopTraces.retryOwedRemovals(cookies: notAFolder, temp: temp))
        XCTAssertFalse(done.failed.isEmpty)
        XCTAssertTrue(ShopTraces.owesRetry, "tried again at the launch after")
    }

    @MainActor
    func testAForgetThatFailedOwesARetryAndOneThatDidNotOwesNone() {
        ShopTraces.owesRetry = false
        let removal = ShopTraces.forget()
        XCTAssertEqual(ShopTraces.owesRetry, !removal.failed.isEmpty)
    }
}

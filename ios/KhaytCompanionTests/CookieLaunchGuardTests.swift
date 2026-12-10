import XCTest
@testable import KhaytCompanion

/// The launch guard (Dev Hub, Dec 10): a phone signed out of everything starts with no cookie file,
/// whatever moment a past run was killed at. Signed in, the file is left alone.
final class CookieLaunchGuardTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "cookie-guard-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("shop cookie".utf8).write(to: dir.appending(path: "com.khaytapp.companion.binarycookies"))
        try Data("not ours".utf8).write(to: dir.appending(path: "other.txt"))
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func names() throws -> Set<String> { Set(try FileManager.default.contentsOfDirectory(atPath: dir.path)) }

    func testASignedOutPhoneStartsWithNoCookieFile() throws {
        let removal = ShopTraces.forgetLeftCookies(signedOut: true, in: dir)
        XCTAssertEqual(removal.removed, 1)
        XCTAssertEqual(removal.failed, [])
        XCTAssertEqual(try names(), ["other.txt"], "only the cookie store's file goes")
    }

    func testASignedInPhoneKeepsItsCookieFile() throws {
        let removal = ShopTraces.forgetLeftCookies(signedOut: false, in: dir)
        XCTAssertEqual(removal, ShopTraces.Removal())
        XCTAssertEqual(try names(), ["com.khaytapp.companion.binarycookies", "other.txt"])
    }

    func testNoCookieFolderIsNothingToRemove() {
        let none = dir.appending(path: "missing")
        XCTAssertEqual(ShopTraces.forgetLeftCookies(signedOut: true, in: none), ShopTraces.Removal())
    }

    /// Wired FIRST in the app's init, before anything can touch the cookie store (which reads the
    /// file the first time it is asked): a guard with no caller is no guard.
    func testTheAppRunsTheGuardFirstAtLaunch() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let app = try String(contentsOf: root.appending(path: "KhaytCompanion/KhaytCompanionApp.swift"), encoding: .utf8)
        let start = try XCTUnwrap(app.range(of: "    init() {"))
        let body = app[start.upperBound...]
        let guardAt = try XCTUnwrap(body.range(of: "ShopTraces.forgetLeftCookies(signedOut: ShopTraces.signedOutOfEverything)"))
        let first = try XCTUnwrap(body.range(of: "let s = ConnectionSettings()"))
        XCTAssertLessThan(guardAt.lowerBound, first.lowerBound, "the guard runs before the app is set up")
    }
}

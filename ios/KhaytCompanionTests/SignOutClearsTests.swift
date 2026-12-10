import XCTest
import UIKit
import KhaytCore
@testable import KhaytCompanion

/// Security review, Dec 9 (LOW 6): Sign out leaves no picture of the shop in
/// memory and no MakerRun link in the Keychain.
@MainActor
final class SignOutClearsTests: XCTestCase {
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool)?

    override func tearDown() {
        if let saved, let s = settings { (s.host, s.port, s.pin, s.isPaired, s.isSampleShop) = saved }
    }

    func testSignOutClearsThePicturesAndTheMakerRunLink() async throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop)
        let api = KhaytAPIClient(settings: s, protocols: [], withBook: false)

        let png = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image { ctx in
            UIColor.red.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        }.pngData())
        let before = try XCTUnwrap(ThumbnailCache.image(png))
        XCTAssertTrue(before === ThumbnailCache.image(png))

        let keychain = PhoneMakerRunKeychain()
        await keychain.save(MakerRunTokens(access: "a-test", refresh: "r-test", expires: 0))
        let held = await keychain.load()
        XCTAssertNotNil(held)

        api.unpair()

        XCTAssertFalse(before === ThumbnailCache.image(png), "decoded again: the cache was emptied")
        var gone = false
        for _ in 0..<50 {
            if await keychain.load() == nil { gone = true; break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(gone, "the MakerRun link is forgotten")
    }
}

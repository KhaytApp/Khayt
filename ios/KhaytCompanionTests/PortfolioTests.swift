import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Portfolio (iPhone parity phase 6a, signed frame 289:3): every photo on
/// every job, from the thumbnails inside the records, newest work first.
final class PortfolioTests: XCTestCase {
    private let jpeg = "data:image/jpeg;base64," + Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]).base64EncodedString()

    private func job(_ id: String, _ project: String, _ client: String, done: String, photos: [JSONValue]) -> JSONValue {
        .object(["id": .string(id), "project": .string(project), "client": .string(client), "status": .string("completed"),
                 "date": .string("2026-11-01"), "completedAt": .string(done), "printPhotos": .array(photos)])
    }

    private var store: [String: JSONValue] {
        ["printLog": .array([
            job("J-1", "Planter", "Maya Chen", done: "2026-11-20T08:00:00Z",
                photos: [.object(["thumb": .string(jpeg), "source": .string("printer")]),
                         .object(["thumb": .string("https://example.invalid/x.jpg")]),   // never fetched: skipped
                         .object(["thumb": .string(jpeg), "filename": .string("J-1-2-abc.jpg")])]),
            job("J-2", "Gear housing", "Acme Robotics", done: "2026-11-28T08:00:00Z",
                photos: [.object(["thumb": .string(jpeg)])]),
            job("J-3", "No photos", "Nobody", done: "2026-11-29T08:00:00Z", photos: []),
        ])]
    }

    func testEveryPhotoOnEveryJobNewestWorkFirst() {
        let photos = KhaytAPIClient.portfolio(in: store)
        XCTAssertEqual(photos.map(\.orderId), ["J-2", "J-1", "J-1"], "newest work first; a job without photos adds none")
        XCTAssertEqual(photos.filter { $0.orderId == "J-1" }.map(\.photo.index), [0, 2],
                       "a thumbnail that is not inline is skipped and keeps its index")
        XCTAssertEqual(photos.last?.photo.filename, "J-1-2-abc.jpg")
        XCTAssertEqual(photos.first { $0.orderId == "J-1" }?.photo.source, .printer)
        XCTAssertEqual(Set(photos.map(\.id)).count, photos.count)
    }

    func testSearchMatchesTheJobAndTheCustomer() {
        let photos = KhaytAPIClient.portfolio(in: store)
        XCTAssertEqual(KhaytAPIClient.portfolio(photos, matching: "planter").map(\.orderId), ["J-1", "J-1"])
        XCTAssertEqual(KhaytAPIClient.portfolio(photos, matching: "acme").map(\.orderId), ["J-2"])
        XCTAssertEqual(KhaytAPIClient.portfolio(photos, matching: "  ").count, photos.count)
        XCTAssertTrue(KhaytAPIClient.portfolio(photos, matching: "dragon").isEmpty)
    }

    func testTheSampleShopHasAPortfolio() {
        let photos = KhaytAPIClient.portfolio(in: SampleShop.book())
        XCTAssertGreaterThanOrEqual(photos.count, 4, "the sample shop's portfolio is never empty")
        XCTAssertTrue(photos.allSatisfy { UIImage(data: $0.photo.thumb) != nil }, "drawn thumbnails decode")
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("portfolio.") }
        XCTAssertEqual(keys.count, 12)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count, "\(lang) \(key)")
            }
        }
    }
}

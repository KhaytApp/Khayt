import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The sample shop opened in Arabic reads in Arabic (Dev Hub, Dec 9), and a
/// thumbnail is decoded once whatever redraws it (#2862's render spin).
final class SampleShopArabicTests: XCTestCase {

    private func jobs(_ book: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let rows)? = book["printLog"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    private func clients(_ book: [String: JSONValue]) -> [[String: JSONValue]] {
        guard case .array(let rows)? = book["clients"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    func testArabicSampleJobsAndCustomersAreInArabic() {
        let book = SampleShop.book(language: "ar")
        for job in jobs(book) {
            guard case .string(let project)? = job["project"], case .string(let client)? = job["client"] else {
                return XCTFail("a job with no project or customer")
            }
            XCTAssertFalse(SampleShop.arabicNames.keys.contains(project), "still English: \(project)")
            XCTAssertFalse(SampleShop.arabicNames.keys.contains(client), "still English: \(client)")
        }
        for c in clients(book) {
            XCTAssertNotNil(c["nameAr"])
            XCTAssertEqual(c["name"], c["nameAr"], "the name the app shows first")
            XCTAssertNotNil(c["nameEn"], "the English name is kept")
        }
    }

    func testEnglishSampleIsUnchanged() {
        let book = SampleShop.book(language: "en")
        XCTAssertTrue(jobs(book).contains { $0["project"] == .string("Planter") })
        XCTAssertTrue(clients(book).allSatisfy { $0["nameAr"] == nil && $0["name"] == nil })
    }

    func testEveryArabicNameCoversAnEnglishOne() {
        let english = SampleShop.book(language: "en")
        let used = Set(jobs(english).flatMap { j in ["project", "client"].compactMap { k -> String? in
            if case .string(let s)? = j[k] { return s }; return nil } })
        XCTAssertEqual(used.subtracting(SampleShop.arabicNames.keys), [], "a sample name with no Arabic")
    }

    func testAThumbnailIsDecodedOnce() throws {
        let png = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).image { ctx in
            UIColor.green.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }.pngData())
        let a = try XCTUnwrap(ThumbnailCache.image(png))
        XCTAssertTrue(a === ThumbnailCache.image(png), "the same image, not a new one per render")
        let uri = "data:image/png;base64," + png.base64EncodedString()
        let b = try XCTUnwrap(ThumbnailCache.image(dataURI: uri))
        XCTAssertTrue(b === ThumbnailCache.image(dataURI: uri))
        XCTAssertNil(ThumbnailCache.image(dataURI: "not a picture"))
    }
}

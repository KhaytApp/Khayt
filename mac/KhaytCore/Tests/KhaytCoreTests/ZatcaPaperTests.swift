import Foundation
import Testing
@testable import KhaytCore

/// `ZatcaPaper` against the desktop's cases for `zatcaPaper` (lib/invoice-document.js).
struct ZatcaPaperTests {
    private struct Vectors: Decodable {
        struct Case: Decodable { let name: String; let order: JSONValue; let settings: [String: JSONValue]; let qr: Bool }
        let cases: [Case]
    }

    @Test("the shared cases: which papers carry the code")
    func shared() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../test/fixtures/invoice-title-vectors.json").standardizedFileURL
        let cases = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file)).cases
        #expect(cases.count >= 15)
        for c in cases { #expect(ZatcaPaper.prints(order: c.order, settings: c.settings) == c.qr, Comment(rawValue: c.name)) }
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// `ZatcaPaper` against the desktop's cases for `zatcaPaper` (lib/invoice-document.js).
struct ZatcaPaperTests {
    private struct Vectors: Decodable {
        struct Case: Decodable { let name: String; let order: JSONValue; let settings: [String: JSONValue]; let qr: Bool }
        /// Whether a missing switch reads On, and whether it is written to the book.
        struct Switch: Decodable { let name: String; let settings: [String: JSONValue]; let on: Bool; let written: Bool }
        let cases: [Case]
        let kept: [Case]
        let `switch`: [Switch]
    }

    @Test("the shared cases: which papers carry the code")
    func shared() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../test/fixtures/invoice-title-vectors.json").standardizedFileURL
        let all = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
        #expect(all.cases.count >= 15 && all.kept.count >= 6 && all.switch.count >= 6)
        for c in all.switch {
            #expect(ZatcaPaper.reading(c.settings) == c.on, Comment(rawValue: c.name))
            let said = ZatcaPaper.said(c.settings)
            #expect((said != nil) == c.written, Comment(rawValue: c.name))
            if let said { #expect(said["enableZatca"] == .bool(true) && said[ZatcaPaper.assumed] == .bool(true)) }
        }
        for c in all.cases + all.kept { #expect(ZatcaPaper.prints(order: c.order, settings: c.settings) == c.qr, Comment(rawValue: c.name)) }
    }
}

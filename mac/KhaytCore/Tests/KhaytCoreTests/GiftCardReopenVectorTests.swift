import Foundation
import Testing
@testable import KhaytCore

/// `GiftCardReopen` against `test/fixtures/gift-card-reopen-vectors.json` (#3226, lib/gift-card.js
/// reopenOnRestore): every case's reopened, refused, expiry and history, byte for byte; a refused or
/// unchanged card is the SAME card.
@Suite struct GiftCardReopenVectorTests {

    static func vectors() throws -> (days: Int, cases: [[String: JSONValue]]) {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/gift-card-reopen-vectors.json")
        let all = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        guard case .array(let cs)? = all["cases"], case .number(let n)? = all["REOPEN_DAYS"] else { return (0, []) }
        return (Int(n), cs.compactMap { if case .object(let o) = $0 { return o }; return nil })
    }

    @Test("every reopen case: reopened, refused, expiry and history as lib writes them")
    func everyCase() throws {
        let v = try Self.vectors()
        #expect(v.cases.count == 15)
        #expect(v.days == GiftCardReopen.reopenDays)
        for c in v.cases {
            let name: String = { if case .string(let s)? = c["name"] { return s }; return "?" }()
            let card = try #require(c["card"])
            let out = GiftCardReopen.reopen(card, today: c["today"], why: c["why"], orderId: c["orderId"])
            #expect(out.reopened == (c["reopened"] == .bool(true)), "\(name): reopened")
            let refused: String? = { if case .string(let s)? = c["refused"] { return s }; return nil }()
            #expect(out.refused == refused, "\(name): refused \(out.refused ?? "nil")")
            guard case .object(let after) = out.card else { Issue.record("\(name): not a card"); continue }
            #expect((after["expiresAt"] ?? .null) == (c["expiresAt"] ?? .null), "\(name): expiresAt \(after["expiresAt"] ?? .null)")
            #expect((after["reopens"] ?? .null) == (c["reopens"] ?? .null), "\(name): reopens")
            if !out.reopened { #expect(out.card == card, "\(name): an unchanged card is the same card") }
            // Everything else on the card goes back as it was.
            if case .object(let before) = card {
                for (k, x) in before where k != "expiresAt" && k != "reopens" { #expect(after[k] == x, "\(name): \(k)") }
            }
        }
    }

    @Test("a day is a real calendar day written YYYY-MM-DD, as lib's isDay reads it")
    func isDay() {
        #expect(GiftCardReopen.isDay("2028-02-29"))
        #expect(!GiftCardReopen.isDay("2027-02-29"))
        #expect(!GiftCardReopen.isDay("2026-12-10T09:00:00.000Z"))
        #expect(!GiftCardReopen.isDay("0099-01-01"), "Date.UTC reads years 0–99 as 19xx, so lib refuses them")
        #expect(!GiftCardReopen.isDay(""))
        #expect(GiftCardReopen.addDays("2027-12-01", 90) == "2028-02-29")
    }
}

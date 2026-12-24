import Foundation
import Testing
@testable import KhaytCore

/// `CashChange` against `test/fixtures/cash-change-vectors.json`, which the desktop follows too.
@Suite struct CashChangeVectorTests {

    static func root() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/cash-change-vectors.json")
        return try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    @Test("every case: left, over, change and short")
    func cases() throws {
        guard case .array(let rows)? = try Self.root()["cases"] else { throw CocoaError(.coderValueNotFound) }
        #expect(rows.count == 27)
        for row in rows {
            guard case .object(let c) = row, case .object(let want)? = c["want"], case .string(let name)? = c["name"] else {
                throw CocoaError(.coderValueNotFound)
            }
            // What is there but is no number ("abc") is not the same as nothing typed.
            func typed(_ key: String) -> Double? {
                switch c[key] {
                case nil, .null?, .string("")?: return nil
                case .number(let n)?: return n
                // As toMinor reads text: a plain number, nothing around it.
                case .string(let s)?: return s.wholeMatch(of: /-?[0-9]+(\.[0-9]+)?/) == nil ? .nan : Double(s)
                default: return .nan
                }
            }
            let got = CashChange.of(owed: typed("owed"), payment: typed("payment"), received: typed("received"),
                                    places: Int(Self.number(c["places"]) ?? -1), refund: c["refund"] == .bool(true))
            #expect(got?.left == Self.number(want["left"]), "\(name): left")
            #expect(got?.over == Self.number(want["over"]), "\(name): over")
            #expect(got?.change == Self.number(want["change"]), "\(name): change")
            #expect(got?.short == Self.number(want["short"]), "\(name): short")
        }
    }

    @Test("no answer: not a number, too large, unknown places, nothing owed said")
    func noAnswer() {
        #expect(CashChange.of(owed: .nan, payment: 1, received: nil, places: 2) == nil)
        #expect(CashChange.of(owed: 1, payment: .infinity, received: nil, places: 2) == nil)
        #expect(CashChange.of(owed: 1, payment: 1, received: .nan, places: 2) == nil)
        #expect(CashChange.of(owed: 1, payment: 1, received: 1e300, places: 2) == nil)
        #expect(CashChange.of(owed: nil, payment: 1, received: nil, places: 2) == nil)
        #expect(CashChange.of(owed: 1, payment: nil, received: nil, places: 2) == nil)
        #expect(CashChange.of(owed: 1, payment: 1, received: nil, places: 1) == nil)
        #expect(CashChange.of(owed: -1, payment: 1, received: nil, places: 2) == nil)
    }
}

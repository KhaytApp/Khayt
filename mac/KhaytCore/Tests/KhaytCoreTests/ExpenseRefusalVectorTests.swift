import Foundation
import Testing
@testable import KhaytCore

/// `ExpenseRefusals` against `test/fixtures/expense-refusal-vectors.json`,
/// which `scripts/write-expense-refusal-vectors.js` writes from
/// `lib/expense-book.js`. If this fails, the Mac would let a phone's capture
/// (or an import, or the owner's own add) into a VAT return already filed, or
/// refuse one the desktop takes: the finding, not the test.
struct ExpenseRefusalVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/expense-refusal-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }

    /// The fixture's `expect` as the Swift answer: null → nil, `{ refused, period? }`.
    static func want(_ v: JSONValue?) -> ExpenseRefusals.Refusal? {
        guard case .object(let o)? = v, let r = str(o["refused"]) else { return nil }
        return .init(r, period: str(o["period"]))
    }

    /// The settings a case runs with: its shop's, or the case's own, or none.
    static func settings(_ c: [String: JSONValue], shops: [String: JSONValue]) -> JSONValue? {
        if let own = c["settings"] { return own }
        guard let shop = str(c["shop"]) else { return nil }
        return shops[shop]
    }

    static func loaded(_ c: [String: JSONValue]) -> Bool? {
        if case .bool(let b)? = c["settingsLoaded"] { return b }
        return nil
    }

    @Test("every add is the lib's answer")
    func adds() throws {
        let f = try Self.fixture()
        let shops = Self.obj(f["shops"])
        let cases = Self.arr(f["add"])
        #expect(cases.count >= 150)
        for case .object(let c) in cases {
            let got = ExpenseRefusals.add(day: c["day"], settings: Self.settings(c, shops: shops), settingsLoaded: Self.loaded(c))
            #expect(got == Self.want(c["expect"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("every delete is the lib's answer")
    func deletes() throws {
        let f = try Self.fixture()
        let shops = Self.obj(f["shops"])
        let cases = Self.arr(f["delete"])
        #expect(cases.count >= 107)
        for case .object(let c) in cases {
            let got = ExpenseRefusals.delete(expense: c["expense"], settings: Self.settings(c, shops: shops), settingsLoaded: Self.loaded(c))
            #expect(got == Self.want(c["expect"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("every edit is the lib's answer")
    func edits() throws {
        let f = try Self.fixture()
        let shops = Self.obj(f["shops"])
        let cases = Self.arr(f["edit"])
        #expect(cases.count >= 30)
        for case .object(let c) in cases {
            let expense = c["expense"]
            let got = ExpenseRefusals.edit(expense: expense, input: c["input"], settings: Self.settings(c, shops: shops),
                                           settingsLoaded: Self.loaded(c), expenses: expense.map { [$0] } ?? [])
            let expect = Self.obj(c["expect"])["ok"] == .bool(true) ? nil : Self.want(c["expect"])
            #expect(got == expect, "\(Self.str(c["name"]) ?? "")")
        }
    }
}

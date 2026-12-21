import Foundation
import Testing
@testable import KhaytCore

/// A credit note through the Mac's engine (`KhaytEngine.creditNote` and `creditRoom`, the JS the Mac and the
/// phone run) against `test/fixtures/credit-note-places-vectors.json`: the note's amount to the JOB's own
/// places (a KWD job of 1.234 credited in full is 1.234 and closed, not 1.23 and left owing 0.004). If this
/// fails, a note the Mac or the phone issues is not the note the desktop issues.
struct CreditNotePlacesVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/credit-note-places-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    @Test("every note, and every note after it, is the lib's answer on the Mac's engine")
    func replay() async throws {
        let f = try Self.fixture()
        let cases = Self.arr(f["cases"]).map { Self.obj($0) }
        #expect(cases.count >= 35)
        let engine = try KhaytEngine()
        let now = Date(timeIntervalSince1970: 1_798_275_600)
        var n = 0
        for c in cases {
            let name = Self.str(c["name"])
            let book = Self.obj(c["book"])
            let settings = Self.obj(book["settings"])
            // `noClients`: the call passes no customers, as the Mac and the phone do today.
            let clients = c["noClients"] == .bool(true) ? [] : Self.arr(book["clients"])
            var order = Self.arr(book["printLog"]).first ?? .null
            let steps = c["steps"].map { Self.arr($0).map { Self.obj($0) } }
                ?? [["op": c["op"] ?? .null, "expect": c["expect"] ?? .null]]
            for (i, step) in steps.enumerated() {
                let op = Self.obj(step["op"])
                let expect = Self.obj(step["expect"])
                n += 1
                let tax = try op["tax"].map { try JSONDecoder().decode(TaxProfile.self, from: JSONEncoder().encode($0)) }
                let out = try await engine.creditNote(order, amount: Self.num(op["amount"]) ?? 0, reason: "", now: now,
                                                id: "CN-\(n)", settings: settings, tax: tax,
                                                full: op["full"] == .bool(true), seenRoom: Self.num(op["seenRoom"]),
                                                clients: clients, seenPlaces: Self.num(op["seenPlaces"]).map { Int($0) })
                let at = "\(name) [step \(i)]"
                #expect(out.ok == (expect["ok"] == .bool(true)), "\(at): ok")
                if out.ok {
                    #expect(Self.num(Self.obj(out.note)["amount"]) == Self.num(expect["amount"]), "\(at): amount")
                    if case .object(let vat)? = expect["vat"] {
                        let got = Self.obj(Self.obj(out.note)["vat"])
                        for k in ["net", "vat", "total"] {
                            #expect(Self.num(got[k]) == Self.num(vat[k]), "\(at): VAT split \(k)")
                        }
                    }
                } else {
                    #expect(out.error == Self.str(expect["error"]), "\(at): error")
                    #expect(out.room == Self.num(expect["room"]), "\(at): room")
                }
                order = out.order
                let closed = Self.obj(order)["creditedAt"].map { $0 != .null } ?? false
                #expect(closed == (expect["closed"] == .bool(true)), "\(at): closed")
                // What is left is read with the shop's customers, whatever the note was issued with.
                let room = try await engine.creditRoom(order, settings: settings, clients: Self.arr(book["clients"]))
                #expect(room == Self.num(expect["room_after"]), "\(at): room after")
            }
        }
    }
}

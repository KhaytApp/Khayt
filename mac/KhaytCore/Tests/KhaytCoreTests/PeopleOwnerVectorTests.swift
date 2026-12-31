import Foundation
import Testing
@testable import KhaytCore

@Suite("The people of a copy: what asks for an owner's PIN")
struct PeopleOwnerVectorTests {
    typealias Book = [String: JSONValue]

    static func section(_ name: String) throws -> [Book] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("people-owner-vectors.json"))
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = v[name] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func wanted(_ c: Book) -> [PeopleOwner.Change] {
        guard case .array(let rows)? = c["expect"] else { return [] }
        return rows.compactMap {
            guard case .object(let o) = $0 else { return nil }
            return .init(id: JSSemantics.text(o["id"]), what: JSSemantics.text(o["what"]))
        }
    }
    static func object(_ v: JSONValue?) -> Book? { if case .object(let o)? = v { return o }; return nil }

    @Test("the shared cases: people, and whole books")
    func rule() throws {
        let cases = try Self.section("cases"), books = try Self.section("books")
        #expect(cases.count >= 40 && books.count >= 11)
        for c in cases {
            let me = JSSemantics.text(c["self"])
            #expect(PeopleOwner.changes(from: c["before"], to: c["after"], me: me) == Self.wanted(c), "\(JSSemantics.text(c["name"]))")
        }
        for c in books {
            let got = PeopleOwner.changes(book: Self.object(c["before"]) ?? [:], to: Self.object(c["after"]) ?? [:])
            #expect(got == Self.wanted(c), "\(JSSemantics.text(c["name"]))")
        }
    }

    @Test("the shared cases: a copy takes the place of the book here")
    func restores() throws {
        let cases = try Self.section("restores")
        #expect(cases.count >= 15)
        for c in cases {
            let name = JSSemantics.text(c["name"])
            let here = Self.object(c["here"])
            guard let copy = Self.object(c["copy"]), let want = Self.object(c["expect"]) else {
                Issue.record("unreadable case \(name)"); continue
            }
            let got = PeopleOwner.restore(copy, over: here, proven: c["proven"] == .bool(true))
            let settings = Self.object(got.book["settings"]) ?? [:]
            #expect(JSONValue.bool(got.asks) == want["asks"], "\(name)")
            #expect(JSONValue.bool(got.kept) == want["kept"], "\(name)")
            #expect(JSONValue.bool(JSSemantics.truthy(settings["operatorLockEnabled"])) == want["lock"], "\(name)")
            let signedIn: JSONValue = JSSemantics.truthy(settings["activeOperatorId"]) ? settings["activeOperatorId"] ?? .null : .null
            #expect(signedIn == want["signedIn"] ?? .null, "\(name)")
            if got.kept { #expect(got.book["operators"] == here?["operators"], "\(name)") }
        }
    }

    @Test("an export without PINs: those of here; a person who isn't here stays without one anybody could use")
    func leftOut() {
        func person(_ id: String, _ level: String, _ pin: String) -> JSONValue {
            .object(["id": .string(id), "roleKey": .string(level), "active": .bool(true), "pinHash": .string(pin)])
        }
        let here: Book = ["settings": .object(["operatorLockEnabled": .bool(true)]), "operators": .array([person("O", "owner", "h")])]
        let copy: Book = ["settings": .object(["operatorLockEnabled": .bool(true)]),
                          "operators": .array([person("O", "owner", PeopleOwner.mask), person("N", "operator", PeopleOwner.mask)])]
        #expect(PeopleOwner.restore(copy, over: here, proven: false).kept)
        let took = PeopleOwner.restore(copy, over: here, proven: true)
        #expect(took.book["operators"] == .array([person("O", "owner", "h"), person("N", "operator", PeopleOwner.mask)]))
        // Every owner's left out: nobody could open the lock.
        let strangers: Book = ["settings": .object(["operatorLockEnabled": .bool(true)]), "operators": .array([person("Z", "owner", PeopleOwner.mask)])]
        let free: Book = ["settings": .object([:]), "operators": .array([])]
        guard case .object(let s)? = PeopleOwner.restore(strangers, over: free, proven: false).book["settings"] else {
            Issue.record("no settings"); return
        }
        #expect(s["operatorLockEnabled"] == .bool(false))
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// test/fixtures/pin-phone-grace-vectors.json (item 67), shared with the
/// desktop: who is a PIN-only phone, what it is answered before and after
/// the date, and how the date is stamped and never moved later.
struct PinPhoneGraceVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/pin-phone-grace-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }

    @Test("every request case: as today with or without the header, or the 401 with its exact body")
    func requests() throws {
        let f = try Self.fixture()
        let until = try #require(Self.str(f["pinPhonesUntil"]))
        guard case .array(let cases)? = f["cases"], case .object(let afterBody)? = f["afterBody"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 11)
        for case .object(let c) in cases {
            let name = Self.str(c["name"]) ?? "?"
            var headers: [String: String] = [:]
            if case .object(let h)? = c["headers"] { for (k, v) in h { if case .string(let s) = v { headers[k] = s } } }
            let now = try #require(PinPhoneGrace.parse(Self.str(c["now"]) ?? ""))
            guard case .object(let want)? = c["expect"] else { Issue.record("\(name): no expect"); continue }
            let verdict = PinPhoneGrace.verdict(headers: headers, now: now, until: until)
            let pairBy = Self.str(want["pairBy"])
            switch want["answer"] {
            case .string("asToday")?:
                #expect(verdict == .asToday(pairBy: pairBy), Comment(rawValue: name))
            case .number(401)?:
                #expect(verdict == .refuse(pairBy: until), Comment(rawValue: name))
                let body = try JSONDecoder().decode(JSONValue.self, from: Data(PinPhoneGrace.body(pairBy: until).utf8))
                #expect(body == .object(afterBody), Comment(rawValue: name))
            default:
                Issue.record("\(name): unknown answer")
            }
        }
    }

    @Test("every stamp case: set once, the earlier wins, never moved later, nothing with code pairing off")
    func stamps() throws {
        let f = try Self.fixture()
        guard case .array(let cases)? = f["stamp"] else { Issue.record("no stamp cases"); return }
        #expect(cases.count >= 5)
        for case .object(let c) in cases {
            let name = Self.str(c["name"]) ?? "?"
            let now = try #require(PinPhoneGrace.parse(Self.str(c["now"]) ?? ""))
            let got = PinPhoneGrace.stamp(book: Self.str(c["book"]), local: Self.str(c["local"]), now: now,
                                          codeOn: c["codeOn"] == .bool(true))
            #expect(got == Self.str(c["expect"]), Comment(rawValue: "\(name): \(got ?? "nil")"))
        }
    }

    @Test("the build is read off the User-Agent, and nothing else is")
    func build() {
        #expect(PinPhoneGrace.build(fromUserAgent: "KhaytCompanion/202612022324 CFNetwork/3826.500.111 Darwin/25.0.0") == "202612022324")
        #expect(PinPhoneGrace.build(fromUserAgent: "KhaytCompanion/1") == "1")
        #expect(PinPhoneGrace.build(fromUserAgent: "curl/8.7.1") == nil)
        #expect(PinPhoneGrace.build(fromUserAgent: nil) == nil)
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// `MemberCameras` against the desktop's vectors, read from the repository
/// (`test/fixtures/member-cameras-vectors.json`, written from
/// `lib/member-cameras.js`): the same cases, the same answers, on every app.
struct MemberCamerasVectorTests {

    static func vectors() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytCoreTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // the repository root
            .appending(path: "test/fixtures/member-cameras-vectors.json")
        return try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    static func cases(_ key: String) throws -> [[String: Any]] {
        try #require(try vectors()[key] as? [[String: Any]])
    }

    /// A member row as the cloud sends it, decoded the way the app decodes it.
    static func member(_ v: Any?) -> CloudTeam.Member? {
        guard let o = v as? [String: Any], let data = try? JSONSerialization.data(withJSONObject: o) else { return nil }
        return try? JSONDecoder().decode(CloudTeam.Member.self, from: data)
    }

    static func json(_ answer: MemberCameras.Answer) -> [String: Any] {
        switch answer {
        case .stored(let email, let role, let can):
            return ["ok": true, "email": email, "role": role as Any, "canWatchCameras": can]
        case .refused(let code):
            return ["ok": false, "code": code.rawValue, "say": code.say, "reread": code.reread]
        }
    }

    static func same(_ a: Any?, _ b: Any?) -> Bool {
        func norm(_ v: Any?) -> Any { (v is NSNull || v == nil) ? NSNull() : v! }
        let wrap = { (v: Any?) in try? JSONSerialization.data(withJSONObject: ["v": norm(v)], options: [.sortedKeys]) }
        return wrap(a) == wrap(b)
    }

    @Test("the refusal codes are the desktop's, in its order")
    func codes() throws {
        #expect(try #require(try Self.vectors()["codes"] as? [String]) == MemberCameras.Code.allCases.map(\.rawValue))
    }

    @Test("cell: every vector")
    func cell() throws {
        let cases = try Self.cases("cell")
        #expect(cases.count >= 14)
        for c in cases {
            let input = try #require(c["input"] as? [String: Any])
            let got: [String: Any] = switch MemberCameras.cell(Self.member(input["member"]), myRole: input["myRole"] as? String) {
            case .toggle(let on, let editable): ["kind": "switch", "on": on, "editable": editable]
            case .always: ["kind": "always"]
            case .none: ["kind": "none"]
            }
            #expect(Self.same(got, c["expected"]), "\(c["name"] ?? "")")
        }
    }

    @Test("body: only a JSON boolean is sent")
    func body() throws {
        for c in try Self.cases("body") {
            let input = try #require(c["input"] as? [String: Any])
            let got = MemberCameras.body(input["absent"] as? Bool == true ? nil : MemberCameras.bool(input["allowed"]))
            #expect(Self.same(got, c["expected"]), "\(c["name"] ?? "")")
        }
    }

    @Test("answer: every vector")
    func answer() throws {
        for c in try Self.cases("answer") {
            let input = try #require(c["input"] as? [String: Any])
            let body = (input["body"] as? [String: Any]).flatMap { try? JSONSerialization.data(withJSONObject: $0) }
            let status = (input["status"] as? NSNumber).map(\.intValue)
            let got = MemberCameras.answer(status: status, body: body, sentEmail: input["sentEmail"] as? String ?? "")
            #expect(Self.same(Self.json(got), c["expected"]), "\(c["name"] ?? "")")
        }
    }

    @Test("apply: every vector")
    func apply() throws {
        for c in try Self.cases("apply") {
            let input = try #require(c["input"] as? [String: Any])
            let members = (input["members"] as? [Any] ?? []).compactMap(Self.member)
            let a = try #require(input["answer"] as? [String: Any])
            let answer: MemberCameras.Answer = a["ok"] as? Bool == true
                ? .stored(email: a["email"] as? String ?? "", role: a["role"] as? String,
                          canWatchCameras: a["canWatchCameras"] as? Bool ?? false)
                : .refused(MemberCameras.Code(rawValue: a["code"] as? String ?? "") ?? .unexpected)
            let got = MemberCameras.apply(members, answer).map { m -> [String: Any] in
                var o: [String: Any] = ["email": m.email, "role": m.role]
                if let v = m.verified { o["verified"] = v }
                if let w = m.canWatchCameras { o["canWatchCameras"] = w }
                return o
            }
            #expect(Self.same(got, c["expected"]), "\(c["name"] ?? "")")
        }
    }
}

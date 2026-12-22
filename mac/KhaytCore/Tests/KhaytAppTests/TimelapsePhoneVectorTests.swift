import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A job's time-lapse from a paired phone (parity item 11): the Mac's answers held to
/// `test/fixtures/timelapse-phone-vectors.json`, the file the desktop's `lib/timelapse-attach.js`
/// and `lib/lan-rest.js timelapsePath` are held to (`test/lan-timelapse-desktop.test.js`). The
/// same phone hears the same thing from either computer. Synthetic data only.
struct TimelapsePhoneVectorTests {

    static func vectors() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/timelapse-phone-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else { return [:] }
        return root
    }

    static func rows(_ root: [String: JSONValue], _ key: String) -> [[String: JSONValue]] {
        guard case .array(let a)? = root[key] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }

    @Test("the path: exactly the two shapes, the same ids as the desktop's")
    func paths() throws {
        let cases = Self.rows(try Self.vectors(), "paths")
        #expect(cases.count >= 27)
        for c in cases {
            let path = Self.text(c["path"]) ?? ""
            // As the live server reads it: the request line's target through readRequest's URLComponents
            // step, still encoded (encodedPath), as Node hands url.pathname to timelapsePath. routePath
            // (trailing slash, /v1) is left out on both sides: the vectors are the matcher's.
            let routed = LanServer.encodedPath(target: path, decoded: "")
            let read = LanServer.timelapseReadPath(routed)
            let keep = LanServer.timelapseKeepPath(routed)
            #expect(read == nil || keep == nil, Comment(rawValue: path))
            if case .object(let want)? = c["expect"] {
                let id = Self.text(want["id"])
                let isKeep = want["keep"] == .bool(true)
                #expect((isKeep ? keep : read) == id && (isKeep ? read : keep) == nil, Comment(rawValue: path))
            } else {
                #expect(read == nil && keep == nil, Comment(rawValue: path))
            }
        }
    }

    @Test("what a phone is told after asking to keep it, every vector the Mac can give")
    func keepAnswers() throws {
        let cases = Self.rows(try Self.vectors(), "keepAnswer")
        var checked = 0
        for c in cases {
            let name = Self.text(c["name"]) ?? "?"
            guard let result = Self.kept(c["result"]) else { continue }   // a reason the Mac's enum cannot hold
            let (status, body) = Shop.keepAnswer(result)
            guard case .object(let want)? = c["expect"] else { Issue.record("no expect: \(name)"); continue }
            #expect(Double(status) == Self.number(want["status"]), Comment(rawValue: name))
            #expect(JSONValue.object(body) == want["body"], Comment(rawValue: "\(name): \(body)"))
            checked += 1
        }
        // Every case but the two only JavaScript can be handed (an unknown reason, nothing at all).
        #expect(checked == cases.count - 2, "checked \(checked) of \(cases.count)")
        #expect(Shop.timelapseMaxBytes == Self.number(try Self.vectors()["maxBytes"]))
    }

    /// The vector's copy result as the Mac's `TimelapseKept`; nil for one it cannot be.
    static func kept(_ v: JSONValue?) -> Shop.TimelapseKept? {
        guard case .object(let r)? = v else { return nil }
        if case .object(let k)? = r["kept"] {
            return .kept(filename: text(k["filename"]) ?? "", bytes: Int(number(k["bytes"]) ?? 0))
        }
        if r["already"] == .bool(true) { return .already }
        if case .object(let l)? = r["link"] {
            return .link(reason: text(l["reason"]) ?? "", bytes: number(l["bytes"]), maxBytes: number(l["maxBytes"]) ?? 0)   // the enum always carries one; none is 0, and keepAnswer must default it
        }
        switch text(r["refused"]) {
        case "none": return Shop.TimelapseKept.none
        case "no-machine": return .noMachine
        case "busy": return .busy
        case "cancelled": return .cancelled
        case "unreachable": return .unreachable
        case "read-only": return .readOnly
        case "not-permitted": return .notPermitted
        case "not-saved": return .notSaved(text(r["message"]) ?? "")
        default: return nil
        }
    }

    @Test("what a phone is told of a job's time-lapse, every vector, through the rule's plan as the Mac asks it")
    @MainActor
    func phoneStates() async throws {
        let root = try Self.vectors()
        let engine = OperatorLockTests.sharedEngine
        let cases = Self.rows(root, "phoneState")
        #expect(cases.count >= 10)
        for c in cases {
            let name = Self.text(c["name"]) ?? "?"
            let order = c["order"] ?? .null
            let plan = try? await engine.timelapseKeepPlan(order: order, stamp: "0")
            // The Mac finds the printer by the record's machine id among the shop's printers.
            var url: String?
            if let plan, plan.action == "attach" || plan.action == "link", let mid = plan.machineId,
               case .object(let m)? = c["machine"], Self.text(m["id"]) == mid || Self.number(m["id"]).map({ String(Int($0)) }) == mid,
               let link = (try? await engine.timelapseLink(order: order, machine: .object(m))) ?? nil {
                url = link.videoUrl
            }
            var copying = false
            if case .object(let o)? = c["opts"], o["copying"] == .bool(true) { copying = true }
            let body = Shop.phoneState(plan: plan, url: url, copying: copying)
            #expect(JSONValue.object(body) == c["expect"], Comment(rawValue: "\(name): \(body)"))
        }
    }

    @Test("a JSON type, as the desktop's /^application\\/json\\b/i reads it")
    func jsonType() {
        for ok in ["application/json", "Application/JSON", "application/json; charset=utf-8", "application/json-patch+json"] {
            #expect(LanServer.isJSONType(ok), Comment(rawValue: ok))
        }
        for no in ["application/jsonx", "application/json_x", "text/plain", "application/x-json", ""] {
            #expect(!LanServer.isJSONType(no), Comment(rawValue: no))
        }
    }
}

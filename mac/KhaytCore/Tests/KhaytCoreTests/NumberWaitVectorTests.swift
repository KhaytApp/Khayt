import Foundation
import Testing
@testable import KhaytCore

/// `NumberWait` against test/fixtures/store-paid-job-vectors.json, the file lib/order-new.js is
/// held to (test/store-paid-as-job.test.js).
struct NumberWaitVectorTests {
    typealias V = InvoiceNumberOwedVectorTests

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: V.repo.appending(path: "test/fixtures/store-paid-job-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()
    static func section(_ name: String) -> [[String: JSONValue]] { V.arr(file[name]).map { V.obj($0) } }
    static func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return .nan }
    static func sync(_ v: JSONValue?) -> NumberWait.Sync {
        NumberWait.Sync(on: V.obj(v)["on"] == .bool(true), syncedAt: V.str(V.obj(v)["syncedAt"]))
    }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(["asks", "claims", "elsewhere", "stuck", "meets"].map { Self.section($0).count } == [28, 6, 10, 9, 16])
    }

    @Test func whoseTurn() {
        for c in Self.section("asks") {
            let got = NumberWait.turn(c["order"] ?? .null, computer: V.str(c["computer"]), nowMs: Self.num(c["now"]),
                                      sync: Self.sync(c["sync"]))
            #expect(got.rawValue == V.str(c["want"]), "\(V.str(c["why"]) ?? "")")
        }
    }

    @Test func claims() {
        for c in Self.section("claims") {
            var o = V.obj(c["order"])
            NumberWait.claim(&o, computer: V.str(c["computer"]) ?? "", at: V.str(c["at"]) ?? "", syncedAt: V.str(c["syncedAt"]))
            for (k, v) in V.obj(c["want"]) { #expect((o[k] ?? .null) == v, "\(V.str(c["why"]) ?? "") \(k)") }
        }
    }

    @Test func heldElsewhere() {
        for c in Self.section("elsewhere") {
            #expect(.bool(NumberWait.heldElsewhere(c["order"] ?? .null, computer: V.str(c["computer"]),
                                                   nowMs: Self.num(c["now"]))) == c["want"], "\(V.str(c["why"]) ?? "")")
        }
    }

    @Test func stuck() {
        for c in Self.section("stuck") {
            let got = NumberWait.stuck([c["order"] ?? .null], settings: V.obj(c["settings"]), nowMs: Self.num(c["now"]),
                                       sync: Self.sync(c["sync"]))
            #expect(.bool(!got.isEmpty) == c["want"], "\(V.str(c["why"]) ?? "")")
        }
    }

    @Test func twoCopiesMeet() {
        for c in Self.section("meets") {
            var log = [c["merged"] ?? .null]
            let out = NumberWait.keep(&log, held: NumberWait.held([c["ours"] ?? .null]), incoming: [c["theirs"] ?? .null])
            #expect(log.first == c["want"], "\(V.str(c["why"]) ?? "")")
            #expect((out.numbered + out.marks).isEmpty == (c["merged"] == c["want"]), "\(V.str(c["why"]) ?? "")")
            // Met again, nothing changes: the job is not stamped for ever.
            let first = log
            _ = NumberWait.keep(&log, held: NumberWait.held(first), incoming: [c["want"] ?? .null])
            #expect(log == first, "\(V.str(c["why"]) ?? "") again")
        }
    }
}

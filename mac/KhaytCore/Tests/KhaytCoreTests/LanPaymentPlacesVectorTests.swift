import Foundation
import Testing
@testable import KhaytCore

/// A manager's payment through the Mac's engine (`lib/lan-rest.js orderPayment`, the JS the Mac's LAN
/// server runs) against `test/fixtures/lan-payment-places-vectors.json`: money to the JOB's own minor
/// unit (KWD 10.345 recorded 10.345, not 10.35). If this fails, a payment a phone records on the Mac is
/// not the payment the desktop records.
struct LanPaymentPlacesVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/lan-payment-places-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }

    /// The figures a reply is judged on, as the fixture's `expect` holds them.
    static func observed(_ out: KhaytEngine.LanRestOutcome, job id: String) -> [String: JSONValue] {
        var seen: [String: JSONValue] = ["status": .number(Double(out.status))]
        if out.status == 200 {
            let log = arr(obj(out.store)["printLog"])
            let job = log.map { obj($0) }.first { $0["id"] == .string(id) } ?? [:]
            let audit = arr(job["paymentAudit"]).map { obj($0) }.last ?? [:]
            seen["paidAmount"] = job["paidAmount"] ?? .null
            seen["paymentStatus"] = job["paymentStatus"] ?? .null
            seen["added"] = audit["added"] ?? .null
            seen["total"] = audit["total"] ?? .null
        } else {
            let body = obj(out.body)
            seen["code"] = body["code"] ?? .null
            seen["balance"] = body["balance"] ?? .null
        }
        return seen
    }

    @Test("every payment, and every payment after it, is the lib's answer on the Mac's engine")
    func replay() async throws {
        let f = try Self.fixture()
        let ctx = f["ctx"] ?? .object([:])
        let cases = Self.arr(f["cases"]).map { Self.obj($0) }
        #expect(cases.count >= 30)
        let engine = try KhaytEngine()
        for c in cases {
            let name = Self.str(c["name"])
            var store = c["book"] ?? .null
            // A case is one payment, or a sequence: each step on the book the one before it wrote.
            let steps = c["steps"].map { Self.arr($0).map { Self.obj($0) } }
                ?? [["amount": c["amount"] ?? .null, "expect": c["expect"] ?? .null]]
            for (i, step) in steps.enumerated() {
                let out = try await engine.lanRest("orderPayment", store: store, args: [
                    .string("o1"), .object(["amount": step["amount"] ?? .null, "method": .string("cash")]), ctx,
                ])
                let want = Self.obj(step["expect"])
                let got = Self.observed(out, job: "o1")
                #expect(got == want, Comment(rawValue: "\(name), step \(i + 1): \(got) is not \(want)"))
                if out.status == 200, let next = out.store { store = next }
            }
        }
    }
}

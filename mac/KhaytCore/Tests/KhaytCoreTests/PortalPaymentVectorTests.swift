import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/portal-payment-vectors.json`, written from
/// `lib/portal-owner.js` (TZ=UTC): the native `PortalPaymentQuestion` (in
/// UTC, exactly) and the engine's `portalRecordPayment` with `another`.
struct PortalPaymentVectorTests {

    static func fixture() throws -> [JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/portal-payment-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let v)? = o["vectors"] else { throw CocoaError(.fileReadCorruptFile) }
        return v
    }

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func items(_ c: [String: JSONValue]) -> JSONValue {
        .array([.object(["token": .string("tok1"), "kind": .string("quote"), "action": .null,
                         "payment": c["payment"] ?? .null])])
    }

    @Test("the question is the lib's answer for every vector")
    func question() throws {
        let vectors = try Self.fixture()
        #expect(vectors.count >= 20)
        for case .object(let c) in vectors {
            let today = Self.str(Self.obj(c["ctx"])["today"]) ?? ""
            let got = PortalPaymentQuestion.ask(items: Self.items(c), pubToken: "tok1", order: c["order"] ?? .null,
                                                today: today, zone: TimeZone(identifier: "UTC")!)
            let want = Self.obj(Self.obj(c["expect"])["question"])
            let name = Self.str(c["name"]) ?? ""
            #expect(got.ask == (want["ask"] == .bool(true)), "\(name)")
            if got.ask {
                if case .number(let a)? = want["amount"] { #expect(got.amount == a, "\(name)") }
                #expect(got.day == Self.str(want["day"]), "\(name)")
                #expect(got.recordedOn == Self.str(want["recordedOn"]), "\(name)")
            } else {
                #expect(got.outcome == Self.str(want["outcome"]), "\(name)")
            }
        }
    }

    @Test("recording, with another only when it is the boolean true, is the lib's answer")
    func record() async throws {
        // The vectors' payments are at 10:00 UTC: the same day from UTC-10 to
        // UTC+13. The engine reads a day in this Mac's own zone.
        let hours = Double(TimeZone.current.secondsFromGMT()) / 3600
        guard hours >= -10, hours <= 13 else { return }
        let engine = try KhaytEngine()
        for case .object(let c) in try Self.fixture() {
            let ctx = Self.obj(c["ctx"])
            let want = Self.obj(c["expect"])
            let name = Self.str(c["name"]) ?? ""
            let done = try await engine.portalRecordPayment(
                items: Self.items(c), pubToken: "tok1", order: c["order"] ?? .null,
                today: Self.str(ctx["today"]) ?? "", settings: Self.obj(c["settings"]), clients: [],
                another: ctx["another"] == .bool(true))
            #expect(done.outcome == Self.str(want["outcome"]), "\(name)")
            if case .number(let a)? = want["amount"] { #expect(done.amount == a, "\(name)") }
            for (k, v) in Self.obj(want["order"]) {
                #expect(Self.obj(done.order)[k] == v, "\(name): \(k)")
            }
        }
    }
}

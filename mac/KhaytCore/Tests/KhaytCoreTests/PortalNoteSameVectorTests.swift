import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/portal-payment-vectors.json` `noteSame` (written from
/// lib/portal-owner.js notePortalPaymentSame by
/// scripts/write-portal-payment-vectors.js): "Same payment", noted natively
/// (`PortalPaymentQuestion.noteSame`), then recorded and undone through the
/// Mac's own bridges, step by step. The job's paid figure and its notes must
/// be the lib's after every step.
@Suite struct PortalNoteSameVectorTests {

    static func cases() throws -> [JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/portal-payment-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let v)? = o["noteSame"] else { throw CocoaError(.fileReadCorruptFile) }
        return v
    }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return 0 }

    @Test("every noteSame story: same, record, undo, with the lib's notes and paid figure after each step")
    func stories() async throws {
        let utc = TimeZone(identifier: "UTC")!
        let all = try Self.cases()
        #expect(all.count >= 10)
        // The vectors read a payment's day in UTC; the record bridge reads it in this Mac's zone.
        let hours = Double(TimeZone.current.secondsFromGMT()) / 3600
        let recordAgrees = hours >= -10 && hours <= 13
        let engine = try KhaytEngine()
        for c in all {
            let o = Self.obj(c)
            let name = Self.str(o["name"]), key = Self.str(o["key"])
            let settings = Self.obj(o["settings"])
            // A case may carry its own customers (#3107: a job with no currency
            // whose customer's is KWD); none means none.
            let clients: [JSONValue] = { if case .array(let a)? = o["clients"] { return a }; return [] }()
            var order = o["order"] ?? .null
            let payment = o["payment"] ?? .null
            guard case .array(let steps)? = o["steps"] else { Issue.record("\(name): no steps"); continue }
            for (i, raw) in steps.enumerated() {
                let st = Self.obj(raw)
                let step = Self.str(st["step"]), want = Self.str(st["outcome"])
                let w = "\(name) · step \(i + 1) (\(step))"
                switch step {
                case "same":
                    let r = PortalPaymentQuestion.noteSame(order: order, key: key, payment: payment, settings: settings,
                                                           clients: clients, today: "2026-11-04",
                                                           now: "2026-11-04T09:00:00.000Z", zone: utc)
                    #expect((r.ok ? "matched" : (r.refused ?? "")) == want, "\(w): \(r.refused ?? "matched")")
                    if r.ok { #expect(abs(r.amount - Self.num(st["amount"])) < 0.0005, "\(w): amount") }
                    order = r.order
                case "record":
                    guard recordAgrees else { continue }
                    let items: JSONValue = .array([.object(["token": .string("tok1"), "kind": .string("quote"),
                                                            "action": .null, "payment": payment])])
                    let r = try await engine.portalRecordPayment(items: items, pubToken: "tok1", order: order,
                                                                 today: "2026-11-04", settings: settings, clients: clients)
                    #expect(r.outcome == want, "\(w): \(r.outcome)")
                    order = r.order
                case "undo":
                    let r = try await engine.portalUndoPayment(order: order, key: key, settings: settings,
                                                               now: ISO8601DateFormatter().date(from: "2026-11-04T09:00:00Z")!)
                    #expect(r.ok == (want != "refused"), "\(w): ok \(r.ok)")
                    if r.ok { order = r.order }
                default:
                    Issue.record("\(w): a step this test does not know"); continue
                }
                let after = Self.obj(st["after"])
                let now = Self.obj(order)
                #expect(abs(Self.num(now["paidAmount"]) - Self.num(after["paidAmount"])) < 0.0005, "\(w): paid")
                #expect(Self.str(now["paymentStatus"]) == Self.str(after["paymentStatus"]), "\(w): status")
                if step == "same" {
                    #expect((now["portalPayments"] ?? .array([])) == (st["notes"] ?? .array([])), "\(w): the notes")
                }
            }
        }
    }

    @Test("a dinar's fils count, and the customer's currency decides when the job names none")
    func digitsAndCurrency() {
        let pay: JSONValue = .object(["status": .string("paid"), "amount": .string("12.3456"), "ref": .string("moyasar:k")])
        let kwd: JSONValue = .object(["id": .string("J"), "currency": .string("KWD"), "trackingToken": .string("t")])
        let r = PortalPaymentQuestion.noteSame(order: kwd, key: "ref:moyasar:k", payment: pay, settings: [:], clients: [],
                                               today: "2026-11-04", now: nil)
        #expect(r.ok && abs(r.amount - 12.346) < 0.00001)
        let viaClient: JSONValue = .object(["id": .string("J"), "clientId": .string("c1"), "trackingToken": .string("t")])
        let r2 = PortalPaymentQuestion.noteSame(order: viaClient, key: "ref:moyasar:k", payment: pay, settings: ["currency": .string("SAR")],
                                                clients: [.object(["id": .string("c1"), "currency": .string("JPY")])],
                                                today: "2026-11-04", now: nil)
        #expect(r2.ok && r2.amount == 12)
    }
}

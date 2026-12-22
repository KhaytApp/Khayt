import Testing
import Foundation
@testable import KhaytCore

/// `PhonePrinterSend` against test/fixtures/phone-printer-send-vectors.json, the
/// file lib/phone-printer-send.js is held to (test/phone-printer-send.test.js),
/// case by case as that test runs it. The fit check is the one rule
/// (`KhaytEngine.printerUploadCheck`), handed in as the Mac hands it in.
struct PhonePrinterSendVectorTests {

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/phone-printer-send-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()

    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(Self.section("files").count == 5)
        #expect(Self.section("body").count == 10)
        #expect(Self.section("start").count == 16)
        #expect(Self.section("lastStarted").count == 2)
        #expect(Self.section("replies").count == 44)
    }

    @Test func fileRows() async throws {
        let engine = try KhaytEngine()
        let fit: PhonePrinterSend.Fit = { type, name in
            let f = try await engine.printerUploadCheck(type: type, fileName: name)
            return (f.ok, f.code)
        }
        for v in Self.section("files") {
            let why = Self.str(v["why"]) ?? "?"
            var files: [PhonePrinterSend.File] = []
            if case .array(let list)? = v["files"] {
                for case .object(let f) in list {
                    guard let id = Self.str(f["id"]), let name = Self.str(f["name"]) else { continue }
                    files.append(.init(id: id, name: name, slicedAt: Self.str(f["slicedAt"])))
                }
            }
            let rows = try await PhonePrinterSend.fileRows(Self.str(v["printerType"]) ?? "", files, fit: fit)
            #expect(JSONValue.array(rows.map(\.json)) == v["expect"], Comment(rawValue: why))
        }
        // An id that is a path never reaches the list, whatever its name.
        let rows = try await PhonePrinterSend.fileRows("bambu", [.init(id: "../../etc/passwd", name: "a.gcode", slicedAt: nil),
                                                                 .init(id: "a/b", name: "b.gcode", slicedAt: nil),
                                                                 .init(id: "ok", name: "c.gcode", slicedAt: nil)], fit: fit)
        #expect(rows.map(\.id) == ["ok"])
    }

    @Test func readBody() {
        for v in Self.section("body") {
            let why = Self.str(v["why"]) ?? "?"
            #expect(PhonePrinterSend.readBody(v["body"]).json == v["expect"], Comment(rawValue: why))
        }
        // Never read as true: only JSON true starts.
        let base: [String: JSONValue] = ["sendId": .string("7f3c2a10-5b4e-4d7a"), "jobId": .string("S-1"), "file": .string("f3")]
        for loose: JSONValue in [.string("true"), .number(1), .null, .array([.bool(true)])] {
            var b = base
            b["start"] = loose
            #expect(PhonePrinterSend.readBody(.object(b)) == .bad(field: "start"))
        }
    }

    @Test func startGate() {
        for v in Self.section("start") {
            let why = Self.str(v["why"]) ?? "?"
            let opts = Self.obj(v["opts"])
            let got = PhonePrinterSend.startGate(machine: Self.obj(v["machine"]), live: Self.obj(v["live"]),
                                                 lastFinishedByMachine: Self.ms(opts["lastFinishedByMachine"]),
                                                 lastStartedByMachine: Self.ms(opts["lastStartedByMachine"]),
                                                 busy: opts["busy"] == .bool(true))
            #expect(got == Self.str(v["expect"]), Comment(rawValue: why))
        }
    }

    static func ms(_ v: JSONValue?) -> [String: Double] {
        var out: [String: Double] = [:]
        for (k, t) in obj(v) { if case .number(let n) = t { out[k] = n } }
        return out
    }

    @Test func lastStarted() {
        for v in Self.section("lastStarted") {
            var orders: [JSONValue] = []
            if case .array(let list)? = v["orders"] { orders = list }
            #expect(PhonePrinterSend.lastStartedByMachine(orders) == Self.ms(v["expect"]), Comment(rawValue: Self.str(v["why"]) ?? "?"))
        }
    }

    @Test func lastFinishedIsTheLatestCompletedJobOnEachMachine() {
        let orders: [JSONValue] = [
            .object(["machineId": .string("M-1"), "completedAt": .string("2026-12-20T08:00:00Z")]),
            .object(["machineId": .string("M-1"), "completedAt": .string("2026-12-20T09:00:00Z")]),
            .object(["machineId": .string("M-1"), "completedAt": .string("not a time")]),
            .object(["machineId": .string("M-2")]),
            .object(["completedAt": .string("2026-12-20T10:00:00Z")]),
        ]
        #expect(PhonePrinterSend.lastFinishedByMachine(orders) == ["M-1": 1797757200000])
    }

    @Test("how long a send is remembered: 30 days with a start, 24 hours without")
    func kept() {
        let cases = Self.section("kept")
        #expect(cases.count >= 9)
        for c in cases {
            let e = Self.obj(c["entry"])
            var at: Double?
            if case .number(let ms)? = e["at"] { at = ms / 1000 }
            guard case .number(let now)? = c["now"], case .bool(let want)? = c["expect"] else {
                Issue.record("a case without now or expect"); continue
            }
            let got = PhonePrinterSend.remembers(start: e["start"] == .bool(true), at: at, now: now / 1000)
            #expect(got == want, Comment(rawValue: Self.str(c["why"]) ?? ""))
        }
    }

    @Test("a send that could not be written down is answered as the desktop answers it")
    func notSaved() {
        let cases = Self.section("notSaved")
        #expect(!cases.isEmpty)
        for c in cases {
            #expect(c["status"] == .number(Double(PhonePrinterSend.notSavedStatus)))
            let mine: JSONValue = .object(["ok": .bool(false), "reason": .string(PhonePrinterSend.notSavedReason),
                                           "why": .string(PhonePrinterSend.whyNotSaved), "message": .string(PhonePrinterSend.notSavedMessage)])
            #expect(c["answer"] == mine)
            #expect(PhonePrinterSend.replyKey(mine) == Self.str(c["expect"]))
        }
    }

    @Test func replyKey() {
        for v in Self.section("replies") {
            #expect(PhonePrinterSend.replyKey(v["answer"]) == Self.str(v["expect"]), Comment(rawValue: "\(String(describing: v["answer"]))"))
        }
    }
}

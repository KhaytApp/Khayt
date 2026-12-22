import Foundation
import Testing
@testable import KhaytCore

/// `CameraUpload` held to `test/fixtures/camera-upload-vectors.json`, the file the
/// iPhone's reader is held to as well.
struct CameraUploadVectorTests {

    static let file: [String: JSONValue] = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/camera-upload-vectors.json")
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let rows)? = file[name] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func name(_ v: [String: JSONValue]) -> Comment { Comment(rawValue: str(v["name"]) ?? "?") }

    @Test func everySectionIsThere() {
        for s in ["machineId", "plaintext", "answer", "holder", "maySend", "sse", "watch", "watched", "read"] {
            #expect(!Self.section(s).isEmpty, Comment(rawValue: s))
        }
    }

    @Test func machineId() {
        for v in Self.section("machineId") {
            let id = Self.str(v["id"]) ?? ""
            #expect(CameraUpload.machineIdOK(id) == (v["ok"] == .bool(true)), Comment(rawValue: id))
        }
    }

    @Test func plaintext() {
        for v in Self.section("plaintext") {
            func int(_ k: String) -> Int { if case .number(let n)? = v[k] { return Int(n) }; return 0 }
            let plain = CameraUpload.plaintext(machine: Self.str(v["machine"]) ?? "", at: Self.str(v["at"]) ?? "",
                                               width: int("w"), height: int("h"),
                                               jpegBase64: Self.str(v["jpegBase64"]) ?? "")
            #expect(JSONValue.object(plain) == v["expected"], Self.name(v))
        }
    }

    @Test func aSealedFrameOpensToTheSamePlaintextAndAnOversizeOneIsNil() throws {
        let dek = Data((0..<32).map { UInt8($0) })
        let plain = CameraUpload.plaintext(machine: "m1", at: "2026-12-20T10:00:00.000Z", width: 4, height: 3,
                                           jpegBase64: "/9j/4AAQ")
        let body = try #require(try CameraUpload.body(plain, at: "2026-12-20T10:00:00.000Z", dek: dek))
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: body) else {
            Issue.record("not an object"); return
        }
        #expect(o["at"] == .string("2026-12-20T10:00:00.000Z"))
        #expect(o["ciphertext"] != nil)
        #expect(!String(decoding: body, as: UTF8.self).contains("/9j/4AAQ"), "the picture never leaves in the clear")
        let huge = CameraUpload.plaintext(machine: "m1", at: "2026-12-20T10:00:00.000Z", width: 4, height: 3,
                                          // Random, so nothing on the way can squeeze it under the line.
                                          jpegBase64: Data((0..<60_000).map { _ in UInt8.random(in: 0...255) })
                                            .base64EncodedString())
        #expect(try CameraUpload.body(huge, at: "2026-12-20T10:00:00.000Z", dek: dek) == nil)
    }

    @Test func answer() {
        for v in Self.section("answer") {
            guard case .number(let status)? = v["status"], case .object(let e)? = v["expected"] else {
                Issue.record(Self.name(v)); continue
            }
            let got = CameraUpload.answer(status: Int(status), body: v["body"])
            let want: CameraUpload.Answer
            switch Self.str(e["kind"]) {
            case "sent":
                let roles: [String] = { if case .array(let a)? = e["roles"] { return a.compactMap(Self.str) }; return [] }()
                want = .sent(until: Self.str(e["until"]), roles: roles)
            case "notWatched": want = .notWatched
            case "notUploader": want = .notUploader(registered: e["registered"] == .bool(true))
            case "refused": want = .refused(reason: Self.str(e["reason"]) ?? "")
            case "signIn": want = .signIn
            case "slowDown":
                guard case .number(let s)? = e["seconds"] else { Issue.record(Self.name(v)); continue }
                want = .slowDown(s)
            case "tooLarge": want = .tooLarge
            default: want = .later
            }
            #expect(got == want, Self.name(v))
        }
    }

    static func holder(_ e: JSONValue?) -> CameraUpload.Holder? {
        guard case .object(let o)? = e else { return nil }
        switch str(o["kind"]) {
        case "nobody": return .nobody
        case "this": return .thisComputer(since: str(o["since"]))
        case "another": return .another(device: str(o["device"]) ?? "", since: str(o["since"]))
        default: return nil
        }
    }

    @Test func holder() {
        for v in Self.section("holder") {
            #expect(CameraUpload.holder(v["body"]) == Self.holder(v["expected"]), Self.name(v))
        }
    }

    @Test func maySendAndTheSwitch() {
        for v in Self.section("maySend") {
            let holder: CameraUpload.Holder? = switch Self.str(v["holder"]) {
            case "this": .thisComputer(since: nil)
            case "nobody": .nobody
            case "another": .another(device: "a1b2c3d4e5f6", since: nil)
            default: nil
            }
            let role = Self.str(v["role"]), declined = v["declined"] == .bool(true)
            let label = Comment(rawValue: "\(Self.str(v["holder"]) ?? "?") \(role ?? "nil") \(declined)")
            #expect(CameraUpload.maySend(holder: holder, role: role, declined: declined) == (v["send"] == .bool(true)), label)
            #expect(CameraUpload.switchOn(holder: holder, role: role, declined: declined) == (v["on"] == .bool(true)), label)
            #expect(CameraUpload.mustGiveUp(holder: holder, role: role, declined: declined) == (v["giveUp"] == .bool(true)), label)
        }
        #expect(CameraUpload.mayChange(role: "owner") && !CameraUpload.mayChange(role: "manager"))
    }

    @Test func leaseEnd() throws {
        #expect(!Self.section("leaseEnd").isEmpty)
        for v in Self.section("leaseEnd") {
            let now = try #require(CameraUpload.date(Self.str(v["now"]) ?? ""))
            let want = Self.str(v["expected"]).flatMap(CameraUpload.date)
            #expect(CameraUpload.leaseEnd(Self.str(v["until"]), now: now) == want, Self.name(v))
        }
    }

    @Test func sse() {
        for v in Self.section("sse") {
            var lines = CameraUpload.EventLines()
            var got: [CameraUpload.Event] = []
            if case .array(let ls)? = v["lines"] {
                for case .string(let l) in ls { if let e = lines.feed(l) { got.append(e) } }
            }
            var want: [CameraUpload.Event] = []
            if case .array(let es)? = v["events"] {
                for case .object(let e) in es {
                    want.append(.init(name: Self.str(e["event"]) ?? "", data: Self.str(e["data"]) ?? ""))
                }
            }
            #expect(got == want, Self.name(v))
        }
    }

    /// The desktop's EVENT_DATA_MAX (`lib/camera-upload.js`, #3531): one event's data
    /// lines, each counted with its newline in UTF-16 units, at most 64 KiB; past it the
    /// event is dropped whole and the next one starts clean.
    @Test("an event's data is capped at 64 KiB; past it the event is dropped whole (desktop Fable L6, #3531)")
    func sseDataCap() {
        let max = CameraUpload.EventLines.eventDataMax
        #expect(max == 65_536)
        var lines = CameraUpload.EventLines()
        // Exactly at the cap (65 535 + its newline): delivered.
        let atCap = String(repeating: "a", count: max - 1)
        #expect(lines.feed("event: camera") == nil && lines.feed("data: " + atCap) == nil)
        #expect(lines.feed("") == .init(name: "camera", data: atCap))
        // One unit over, across two lines: dropped whole, nothing kept of it.
        #expect(lines.feed("event: camera") == nil)
        #expect(lines.feed("data: " + String(repeating: "b", count: max - 2)) == nil)
        #expect(lines.feed("data: c") == nil)
        #expect(lines.feed("") == nil, "over the cap: the whole event goes")
        // The next event is read as usual.
        #expect(lines.feed("event: camera") == nil && lines.feed("data: {}") == nil)
        #expect(lines.feed("") == .init(name: "camera", data: "{}"))
        // Counted in UTF-16 units, as the desktop counts: an emoji is two.
        var wide = CameraUpload.EventLines()
        _ = wide.feed("data: " + String(repeating: "😀", count: max / 2))
        #expect(wide.feed("") == nil, "32 768 emoji are 65 536 units, plus the newline: over")
    }

    @Test func watch() {
        for v in Self.section("watch") {
            let got = CameraUpload.watch(.init(name: Self.str(v["event"]) ?? "", data: Self.str(v["data"]) ?? ""))
            guard case .object(let e)? = v["expected"] else { #expect(got == nil, Self.name(v)); continue }
            #expect(got == CameraUpload.Watch(machine: Self.str(e["machine"]) ?? "", watching: e["watching"] == .bool(true),
                                              until: Self.str(e["until"]), role: Self.str(e["role"])), Self.name(v))
        }
    }

    @Test func watched() {
        for v in Self.section("watched") {
            var want: [String: String] = [:]
            if case .object(let e)? = v["expected"] { for (k, u) in e { want[k] = Self.str(u) } }
            #expect(CameraUpload.watched(v["body"]) == want, Self.name(v))
        }
    }

    @Test func read() throws {
        for v in Self.section("read") {
            let now = try #require(CameraUpload.date(Self.str(v["now"]) ?? ""))
            let seen = CameraUpload.read(v["plain"] ?? .null, urlMachine: Self.str(v["urlMachine"]) ?? "",
                                         bodyAt: Self.str(v["bodyAt"]) ?? "", now: now)
            #expect(seen.rawValue == Self.str(v["expected"]), Self.name(v))
        }
    }
}

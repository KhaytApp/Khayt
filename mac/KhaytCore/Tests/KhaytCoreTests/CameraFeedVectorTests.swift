import Foundation
import Testing
@testable import KhaytCore

/// `CameraFeed` answers every case of `test/fixtures/camera-feed-vectors.json`
/// as `lib/webcam.js` does (`test/camera-feed.test.js` reads the same file):
/// what a card and the live view show, when a stream may play, and when a
/// frame is drawn. The file is read where it stands, never copied.
@Suite struct CameraFeedVectorTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    struct FeedCase: Decodable, Sendable {
        let name: String; let machine: JSONValue?; let place: String
        let opts: JSONValue?; let expect: JSONValue?
    }
    struct TagCase: Decodable, Sendable { let name: String; let hex: String?; let expect: String }
    struct NewCase: Decodable, Sendable { let name: String; let lastTag: String?; let tag: String?; let expect: Bool }
    struct File: Decodable {
        let cardEveryMs: Int; let liveEveryMs: Int
        let feed: [FeedCase]; let frameTag: [TagCase]; let frameIsNew: [NewCase]
    }

    static let file: File? = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/camera-feed-vectors.json")) else { return nil }
        return try? JSONDecoder().decode(File.self, from: data)
    }()

    static func shaped(_ f: CameraFeed.Feed?) -> JSONValue {
        switch f {
        case nil: return .null
        case .stream(let url)?: return .object(["kind": .string("stream"), "url": .string(url)])
        case .poll(let every)?: return .object(["kind": .string("poll"), "everyMs": .number(Double(every))])
        }
    }

    @Test("the vectors are there, and the rates are the shared ones")
    func loaded() throws {
        let f = try #require(Self.file)
        #expect(f.feed.count >= 26 && f.frameTag.count >= 7 && f.frameIsNew.count >= 5)
        #expect(f.cardEveryMs == CameraFeed.cardEveryMs && f.liveEveryMs == CameraFeed.liveEveryMs)
    }

    @Test("every feed case answers as lib/webcam.js cameraFeed")
    func feed() throws {
        for c in try #require(Self.file).feed {
            var canStream = true
            if case .object(let o)? = c.opts, o["canStream"] == .bool(false) { canStream = false }
            let got = CameraFeed.feed(machine: c.machine, place: c.place, canStream: canStream)
            #expect(Self.shaped(got) == (c.expect ?? .null), "\(c.name)")
        }
    }

    @Test("every frame tag answers as lib/webcam.js frameTag")
    func tags() throws {
        for c in try #require(Self.file).frameTag {
            #expect(CameraFeed.frameTag(c.hex) == c.expect, "\(c.name)")
        }
    }

    @Test("every new-frame case answers as lib/webcam.js frameIsNew")
    func newFrames() throws {
        for c in try #require(Self.file).frameIsNew {
            #expect(CameraFeed.frameIsNew(lastTag: c.lastTag, tag: c.tag) == c.expect, "\(c.name)")
        }
    }

    @Test("an address Foundation cannot read never plays (fail closed)")
    func failClosed() {
        #expect(CameraFeed.hasCredentialParam("http://[bad"))
        #expect(CameraFeed.hostOf("http://[bad") == "")
        let m: JSONValue = .object([
            "printerApi": .object(["type": .string("moonraker"), "host": .string("192.168.1.50")]),
            "webcam": .object(["enabled": .bool(true), "streamUrl": .string("http://[bad/stream")]),
        ])
        #expect(CameraFeed.feed(machine: m, place: .live) == nil)
    }
}

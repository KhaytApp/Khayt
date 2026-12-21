import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// 4b: the live view plays a camera's MJPEG stream where `CameraFeed.feed`
/// says so. These hold the player's pure parts (cutting frames out of the
/// bytes, refusing a redirect or a non-stream) and the record the Mac hands
/// the shared rule. No camera is dialled.
@Suite struct MjpegStreamTests {

    static func jpeg(_ fill: UInt8, _ n: Int = 6) -> Data {
        Data([0xFF, 0xD8] + Array(repeating: fill, count: n) + [0xFF, 0xD9])
    }
    static func part(_ body: Data) -> Data {
        Data("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: \(body.count)\r\n\r\n".utf8) + body + Data("\r\n".utf8)
    }

    @Test("whole frames are cut out in order; the start of the next one is kept")
    func frames() {
        var held = Self.part(Self.jpeg(1)) + Self.part(Self.jpeg(2)) + Data("--frame\r\n\r\n".utf8) + Data([0xFF, 0xD8, 3, 3])
        let out = MjpegStream.frames(&held)
        #expect(out == [Self.jpeg(1), Self.jpeg(2)])
        #expect(held == Data([0xFF, 0xD8, 3, 3]))
        held.append(contentsOf: [3, 0xFF, 0xD9])
        #expect(MjpegStream.frames(&held) == [Data([0xFF, 0xD8, 3, 3, 3, 0xFF, 0xD9])])
        #expect(held.isEmpty)
    }

    @Test("a marker split across two reads is still found")
    func splitMarker() {
        var held = Data("--frame\r\n\r\n".utf8) + Data([0xFF])
        #expect(MjpegStream.frames(&held).isEmpty)
        #expect(held == Data([0xFF]), "half a start marker is kept")
        held.append(contentsOf: [0xD8, 9, 0xFF])
        #expect(MjpegStream.frames(&held).isEmpty)
        held.append(contentsOf: [0xD9])
        #expect(MjpegStream.frames(&held) == [Data([0xFF, 0xD8, 9, 0xFF, 0xD9])])
    }

    @Test("only the newest picture of a read is handed on, at most ten a second, and a marker pair is no picture")
    func paced() {
        let t = Date(timeIntervalSince1970: 1_800_000_000)
        let small = Data([0xFF, 0xD8, 0xFF, 0xD9])
        let a = Self.jpeg(1, 200), b = Self.jpeg(2, 200)
        #expect(MjpegStream.newest([a, b], last: nil, now: t) == b)
        #expect(MjpegStream.newest([a, small], last: nil, now: t) == a, "the newest PICTURE, not the newest bytes")
        #expect(MjpegStream.newest(Array(repeating: small, count: 5000), last: nil, now: t) == nil)
        #expect(MjpegStream.newest([b], last: t, now: t.addingTimeInterval(0.05)) == nil)
        #expect(MjpegStream.newest([b], last: t, now: t.addingTimeInterval(0.1)) == b)
    }

    @Test("bytes with no frame in them are not held")
    func noise() {
        var held = Data("--frame\r\nContent-Type: text/plain\r\n\r\nhello".utf8)
        #expect(MjpegStream.frames(&held).isEmpty)
        #expect(held.isEmpty)
    }

    static func response(_ status: Int, _ type: String?) -> HTTPURLResponse {
        HTTPURLResponse(url: URL(string: "http://192.168.1.50/stream")!, statusCode: status, httpVersion: "HTTP/1.1",
                        headerFields: type.map { ["Content-Type": $0] } ?? [:])!
    }

    @Test("only a 200 stream of pictures plays; a redirect is refused, never followed")
    func playable() {
        #expect(MjpegStream.playable(Self.response(200, "multipart/x-mixed-replace; boundary=frame")))
        #expect(MjpegStream.playable(Self.response(200, "image/jpeg")))
        #expect(!MjpegStream.playable(Self.response(200, "text/html")))
        #expect(!MjpegStream.playable(Self.response(302, "multipart/x-mixed-replace")))
        #expect(MjpegStream.refusal(Self.response(302, nil)) == "redirect_refused")
        #expect(MjpegStream.refusal(Self.response(200, "text/html")) == "not_a_stream")
        #expect(MjpegStream.refusal(Self.response(401, nil)) == "unreachable")
    }

    @Test("the player's delegate stops every redirect", .timeLimit(.minutes(1)))
    func redirectDelegate() async {
        let stream = MjpegStream(request: URLRequest(url: URL(string: "http://192.168.1.50/stream")!),
                                 onFrame: { _ in }, onEnd: { _ in })
        let followed: URLRequest? = await withCheckedContinuation { done in
            stream.urlSession(URLSession.shared, task: URLSession.shared.dataTask(with: URL(string: "http://192.168.1.50/")!),
                              willPerformHTTPRedirection: Self.response(302, nil),
                              newRequest: URLRequest(url: URL(string: "http://example.com/")!)) { done.resume(returning: $0) }
        }
        #expect(followed == nil)
    }

    static func machine(_ json: String) throws -> Machine {
        try JSONDecoder().decode(Machine.self, from: Data(json.utf8))
    }

    @Test("the Mac's machine reaches the shared rule as the book holds it: stream-only plays, a keyed host does not")
    func feedRecord() throws {
        let crowsnest = try Self.machine(#"{"id":"M1","name":"Voron","printerApi":{"type":"moonraker","host":"192.168.1.50"},"webcam":{"enabled":true,"snapshotUrl":"http://192.168.1.50/webcam/?action=snapshot","streamUrl":"http://192.168.1.50/webcam/?action=stream"}}"#)
        #expect(CameraFeed.feed(machine: Camera.feedRecord(crowsnest), place: .live) == .stream("http://192.168.1.50/webcam/?action=stream"))
        #expect(CameraFeed.feed(machine: Camera.feedRecord(crowsnest), place: .card) == .poll(everyMs: 2000))

        let octo = try Self.machine(#"{"id":"M2","name":"Octo","printerApi":{"type":"octoprint","host":"192.168.1.40","apiKey":"sealed:abc"},"webcam":{"enabled":true,"snapshotUrl":"http://192.168.1.40/webcam/?action=snapshot","streamUrl":"http://192.168.1.40/webcam/?action=stream"}}"#)
        #expect(CameraFeed.feed(machine: Camera.feedRecord(octo), place: .live) == .poll(everyMs: 1000),
                "a sealed key still means a keyed printer: its camera stays on the still")

        let u1 = try Self.machine(#"{"id":"M3","name":"Big U1","printerApi":{"type":"moonraker","host":"192.168.68.56"},"webcam":{"enabled":true,"snapshotUrl":"http://192.168.68.56:7125/server/files/camera/monitor.jpg"}}"#)
        #expect(CameraFeed.feed(machine: Camera.feedRecord(u1), place: .live) == .poll(everyMs: 1000), "a U1 keeps its still")
    }

    @Test("the review scene's camera plays its stream, and its frame comes through the cutter whole")
    @MainActor func reviewScene() throws {
        let cam = try #require(Snapshot.streamCamera())
        #expect(CameraFeed.feed(machine: Camera.feedRecord(cam), place: .live)
                == .stream("http://192.168.1.52/webcam/?action=stream"))
        let jpeg = Snapshot.streamFrame()
        #expect(jpeg.starts(with: [0xFF, 0xD8]))
        var bytes = Data("--frame\r\nContent-Type: image/jpeg\r\n\r\n".utf8) + jpeg + Data("\r\n--frame\r\n".utf8)
        #expect(MjpegStream.frames(&bytes) == [jpeg])
    }

    @Test("the stream is wired where the shared rule is asked, dialled at the pinned address, gated, with no key")
    func wired() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let camera = try String(contentsOf: app.appending(path: "Camera.swift"), encoding: .utf8)
        #expect(camera.contains("CameraFeed.feed(machine: Self.feedRecord(machine), place: looking)"))
        #expect(camera.contains("PrinterWatch.pinned(parsed, engine: engine)"))
        #expect(camera.contains("OutboundGate.shared.allows(.lan, host: aimed.host())"))
        let player = try String(contentsOf: app.appending(path: "MjpegStream.swift"), encoding: .utf8)
        #expect(!player.contains("setValue("), "the player never sends a header of its own: no key reaches a camera")
    }
}

import XCTest
import UIKit
import KhaytCore
@testable import KhaytCompanion

/// A printer's camera away from the shop (Figma 539:2 · B–F): the phone's side of
/// khayt-cloud "Remote camera", the Mac's being #3484. The sealed frame is judged by
/// `CameraUpload.read`, held here to test/fixtures/camera-upload-vectors.json through
/// the phone's own opener.
@MainActor
final class RemoteCameraTests: XCTestCase {

    private static let dek = Data((0..<32).map { UInt8($0) })

    private func vectors(_ section: String) throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/camera-upload-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)),
              case .array(let rows)? = root[section] else { throw CocoaError(.fileReadCorruptFile) }
        return rows.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    private func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { s } else { "" } }

    // MARK: - The shared reader vectors, through the phone's opener

    func testEveryReadVectorThroughThePhonesOpener() throws {
        let rows = try vectors("read")
        XCTAssertGreaterThanOrEqual(rows.count, 5)
        for v in rows {
            let name = text(v["name"])
            guard case .object(let plain)? = v["plain"] else {
                // A vector whose plaintext is not an object is refused however it is sealed.
                XCTAssertEqual(text(v["expected"]), "refused", name); continue
            }
            let blob = try SyncCrypto.seal(plain, dek: Self.dek)
            let now = try XCTUnwrap(CameraUpload.date(text(v["now"])), name)
            let opened = RemoteCamera.open(blob, bodyAt: text(v["bodyAt"]), machine: text(v["urlMachine"]),
                                           dek: Self.dek, now: now)
            switch text(v["expected"]) {
            case "refused": XCTAssertNil(opened, name)
            case let expected: XCTAssertEqual(opened?.seen.rawValue, expected, name)
            }
        }
    }

    func testAFrameSealedWithAnotherKeyIsNeverShown() throws {
        let plain = CameraUpload.plaintext(machine: "m1", at: "2026-12-20T10:00:00.000Z", width: 640, height: 480,
                                           jpegBase64: "/9j/")
        let blob = try SyncCrypto.seal(plain, dek: Data(repeating: 7, count: 32))
        XCTAssertNil(RemoteCamera.open(blob, bodyAt: "2026-12-20T10:00:00.000Z", machine: "m1", dek: Self.dek,
                                       now: CameraUpload.date("2026-12-20T10:00:01.000Z")!))
    }

    // MARK: - What the page shows

    func testLiveOnlyWhileTheSealedTimeIsRecent() {
        let at = Date(timeIntervalSince1970: 1_000_000)
        let jpeg = Data([1, 2, 3])
        XCTAssertEqual(RemoteCamera.shown(jpeg: jpeg, at: at, seen: .live, now: at.addingTimeInterval(4)),
                       .live(jpeg: jpeg, at: at))
        XCTAssertEqual(RemoteCamera.shown(jpeg: jpeg, at: at, seen: .live, now: at.addingTimeInterval(11)),
                       .notUpdating(jpeg: jpeg, at: at), "C: no new frame for ~10 s")
        XCTAssertEqual(RemoteCamera.shown(jpeg: jpeg, at: at, seen: .stale, now: at),
                       .notUpdating(jpeg: jpeg, at: at), "a stale seal is never live")
    }

    func testAwayOnlyWhenRelayedSignedInAndTheIdFits() {
        XCTAssertTrue(RemoteCamera.away(liveSource: .cloud, signedIn: true, machineId: "m-1"))
        XCTAssertFalse(RemoteCamera.away(liveSource: .shop, signedIn: true, machineId: "m-1"), "A: on the Wi-Fi")
        XCTAssertFalse(RemoteCamera.away(liveSource: nil, signedIn: true, machineId: "m-1"))
        XCTAssertFalse(RemoteCamera.away(liveSource: .cloud, signedIn: false, machineId: "m-1"))
        XCTAssertFalse(RemoteCamera.away(liveSource: .cloud, signedIn: true, machineId: nil))
        XCTAssertFalse(RemoteCamera.away(liveSource: .cloud, signedIn: true, machineId: "m 1"),
                       "an id the cloud refuses, which the Mac never sends")
    }

    func testYourMacOnlyForAMac() {
        XCTAssertTrue(RemoteCamera.fromAMac(computerId: "mac-0a1b2c3d4e5f6a7b"))
        XCTAssertFalse(RemoteCamera.fromAMac(computerId: "pc-0a1b2c3d4e5f6a7b"))
        XCTAssertFalse(RemoteCamera.fromAMac(computerId: nil))
    }

    // MARK: - Replies

    private func body(_ json: String) -> Data { Data(json.utf8) }

    func testWatchReplies() {
        XCTAssertEqual(RemoteCamera.watchReply(status: 200, body: body(#"{"ok":true,"until":"x"}"#)), .watching)
        XCTAssertEqual(RemoteCamera.watchReply(status: 403, body: body(#"{"reason":"role"}"#)), .notForYou, "E")
        XCTAssertEqual(RemoteCamera.watchReply(status: 403, body: body(#"{"reason":"device-unknown"}"#)), .signIn)
        for reason in ["camera-token", "camera-account", "camera-shop", "camera-total"] {
            XCTAssertEqual(RemoteCamera.watchReply(status: 429, body: body(#"{"reason":"\#(reason)","retryAfter":30}"#)),
                           .busy, "F: \(reason)")
        }
        XCTAssertEqual(RemoteCamera.watchReply(status: 429, body: nil), .busy)
        XCTAssertEqual(RemoteCamera.watchReply(status: 401, body: nil), .signIn)
        XCTAssertEqual(RemoteCamera.watchReply(status: 500, body: nil), .failed)
    }

    func testFrameReplies() throws {
        let blob = try SyncCrypto.seal(["v": .number(1)], dek: Self.dek)
        let cipher = String(decoding: try JSONEncoder().encode(blob), as: UTF8.self)
        guard case .frame(let at, _) = RemoteCamera.frameReply(
            status: 200, body: body(#"{"at":"2026-12-20T10:00:00.000Z","receivedAt":"x","ciphertext":\#(cipher),"until":"y"}"#))
        else { return XCTFail("a frame") }
        XCTAssertEqual(at, "2026-12-20T10:00:00.000Z", "the reply's at, which the seal must equal")
        func kind(_ status: Int, _ json: String? = nil) -> String {
            switch RemoteCamera.frameReply(status: status, body: json.map(body)) {
            case .frame: "frame"
            case .noFrameYet: "none"
            case .notWatching: "notWatching"
            case .tooSoon: "tooSoon"
            case .notForYou: "notForYou"
            case .signIn: "signIn"
            case .failed: "failed"
            }
        }
        XCTAssertEqual(kind(404, #"{"until":"x"}"#), "none")
        XCTAssertEqual(kind(409, #"{"reason":"not-watching"}"#), "notWatching")
        XCTAssertEqual(kind(429, #"{"retryAfter":1}"#), "tooSoon")
        XCTAssertEqual(kind(403, #"{"reason":"role"}"#), "notForYou")
        XCTAssertEqual(kind(401), "signIn")
        XCTAssertEqual(kind(200, "{}"), "failed")
    }

    // MARK: - The calls

    func testTheClientAsksTheContractsRoutes() async throws {
        let api = KhaytAPIClient(settings: ConnectionSettings(), withBook: false)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: Self.dek, role: "operator", seenRev: nil))
        var asked: [String] = []
        api.remoteCameraFetchForTesting = { request in
            asked.append((request.httpMethod ?? "") + " " + (request.url?.path ?? ""))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
            let status = request.httpMethod == "GET" ? 404 : 200
            return (Data(#"{"ok":true}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let watched = await api.watchCamera("m1")
        XCTAssertEqual(watched, .watching)
        guard case .noFrameYet? = await api.cameraFrame("m1") else { return XCTFail("404 is no frame yet") }
        await api.unwatchCamera("m1")
        XCTAssertEqual(asked, ["POST /v1/shops/shop_1/camera/m1/watch",
                               "GET /v1/shops/shop_1/camera/m1",
                               "DELETE /v1/shops/shop_1/camera/m1/watch"])
    }

    func testNoSignInAsksNothing() async {
        let api = KhaytAPIClient(settings: ConnectionSettings(), withBook: false)
        api.setCloudForTesting(nil)
        api.remoteCameraFetchForTesting = { _ in XCTFail("asked without a sign-in"); throw URLError(.badURL) }
        let reply = await api.watchCamera("m1")
        XCTAssertNil(reply)
    }

    // MARK: - The watch, as behaviour (Fable, #3499)

    /// A cloud that answers as told and records what it was asked.
    private final class Cloud {
        var asked: [String] = []
        var watchReply: RemoteCamera.WatchReply? = .watching
        var frames: [RemoteCamera.FrameReply?] = []
        var holdWatch: (() async -> Void)?
        func calls() -> RemoteCameraWatch.Calls {
            .init(watch: { [self] _ in asked.append("POST"); if let h = holdWatch { await h() }; return watchReply },
                  unwatch: { [self] _ in asked.append("DELETE") },
                  frame: { [self] _ in asked.append("GET"); return frames.isEmpty ? .noFrameYet : frames.removeFirst() })
        }
    }

    private final class Clock { var now = Date(timeIntervalSince1970: 1_800_000_000) }

    private static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    /// A real 640×480 JPEG, or one of the given size.
    nonisolated private static func jpeg(_ w: Int = 640, _ h: Int = 480) -> Data {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format)
            .jpegData(withCompressionQuality: 0.5) { ctx in UIColor.gray.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h)) }
    }

    private func frame(at: Date, jpeg: Data = RemoteCameraTests.jpeg(), machine: String = "m1") throws -> RemoteCamera.FrameReply {
        let s = Self.iso(at)
        let plain = CameraUpload.plaintext(machine: machine, at: s, width: 640, height: 480,
                                           jpegBase64: jpeg.base64EncodedString())
        return .frame(at: s, ciphertext: try SyncCrypto.seal(plain, dek: Self.dek))
    }

    private func watch(_ cloud: Cloud, _ clock: Clock) -> RemoteCameraWatch {
        RemoteCameraWatch(machine: "m1", key: Self.dek, calls: cloud.calls(), now: { clock.now })
    }

    /// 1: the full screen follows the page's state, never live over a stale or frozen frame.
    func testTheFullScreenDimsAStaleFrameAndClosesOnAMessage() {
        let at = Date()
        XCTAssertEqual(RemoteCamera.cover(for: .live(jpeg: Data(), at: at)), .live)
        XCTAssertEqual(RemoteCamera.cover(for: .notUpdating(jpeg: Data(), at: at)), .dimmed)
        for s: RemoteCamera.Shown in [.notForYou, .busy, .signIn, .notSending, .unreachable] {
            XCTAssertEqual(RemoteCamera.cover(for: s), .close, "\(s)")
        }
    }

    func testAFrozenFrameTurnsNotUpdatingAndIsDimmedFullScreen() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        await w.renew()
        cloud.frames = [try frame(at: clock.now)]
        await w.poll()
        guard case .live = w.shown else { return XCTFail("\(w.shown)") }
        // The same frame for 11 s more: frozen.
        clock.now += 11
        await w.poll()
        guard case .notUpdating = w.shown else { return XCTFail("\(w.shown)") }
        XCTAssertEqual(RemoteCamera.cover(for: w.shown), .dimmed)
        // The full screen carries the page's "not updating" line, not a bare time.
        let line = try XCTUnwrap(RemoteCameraPage.footer(w.shown, mac: true))
        XCTAssertNotEqual(line, RemoteCameraPage.footer(.live(jpeg: Data(), at: clock.now - 11), mac: true))
    }

    /// 2: leaving or the background ends the lease, even with the first POST on its way.
    func testTheBackgroundEndsTheLeaseAndTheForegroundWatchesAgain() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        await w.renew()
        await w.pause()
        XCTAssertEqual(cloud.asked, ["POST", "DELETE"])
        // Paused: neither loop asks anything.
        await w.renew(); await w.poll()
        XCTAssertEqual(cloud.asked, ["POST", "DELETE"])
        await w.resume()
        XCTAssertEqual(cloud.asked, ["POST", "DELETE", "POST"])
    }

    func testLeavingWhileTheFirstWatchIsOnItsWayStillEndsIt() async {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        var release: CheckedContinuation<Void, Never>?
        cloud.holdWatch = { await withCheckedContinuation { release = $0 } }
        let first = Task { await w.renew() }
        while release == nil { await Task.yield() }
        await w.pause()            // the POST has not answered yet
        cloud.holdWatch = nil
        release?.resume()
        await first.value
        XCTAssertEqual(cloud.asked.filter { $0 == "DELETE" }.count, 2,
                       "DELETE when leaving, and again for the lease the late POST made: \(cloud.asked)")
        XCTAssertEqual(cloud.asked.last, "DELETE")
    }

    /// 3: an older frame after a newer one is never shown; a frame minutes old is refused.
    func testAnOlderFrameNeverReplacesANewerOne() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        let newer = Self.jpeg(640, 480), older = Self.jpeg(320, 240)
        cloud.frames = [try frame(at: clock.now, jpeg: newer), try frame(at: clock.now - 3, jpeg: older)]
        await w.poll(); await w.poll()
        XCTAssertEqual(w.image?.size.width, 640)
        guard case .live(let shown, _) = w.shown else { return XCTFail("\(w.shown)") }
        XCTAssertEqual(shown, newer)
    }

    func testAFrameMinutesOldIsNotShown() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        cloud.frames = [try frame(at: clock.now - RemoteCamera.tooOld - 1)]
        await w.poll()
        XCTAssertNil(w.image)
        XCTAssertFalse(RemoteCamera.accepts(clock.now - 301, over: nil, now: clock.now))
        XCTAssertTrue(RemoteCamera.accepts(clock.now - 2, over: clock.now - 3, now: clock.now))
        XCTAssertFalse(RemoteCamera.accepts(clock.now - 3, over: clock.now - 3, now: clock.now))
    }

    func testAShownFrameThatGrowsMinutesOldLeavesTheScreen() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        cloud.frames = [try frame(at: clock.now)]
        await w.poll()
        clock.now += RemoteCamera.tooOld + 1
        await w.poll()
        XCTAssertEqual(w.shown, .notSending)
        XCTAssertNil(w.image)
    }

    /// 4: a body over the cap, a picture that is not a JPEG, or one too large is never decoded.
    func testOversizedOrForeignPicturesAreNeverDecoded() {
        XCTAssertNil(RemoteCamera.image(Data([0x89, 0x50, 0x4E, 0x47] + Array(repeating: 0, count: 64))))
        XCTAssertNil(RemoteCamera.image(Self.jpeg(RemoteCamera.maxPixels + 8, 8)))
        XCTAssertNotNil(RemoteCamera.image(Self.jpeg()))
        let big = Data(repeating: 0x20, count: RemoteCamera.maxBody + 1)
        guard case .failed = RemoteCamera.frameReply(status: 200, body: big) else { return XCTFail("a body over the cap was read") }
    }

    func testAnOversizedPictureLeavesTheScreenAsItWas() async throws {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        cloud.frames = [try frame(at: clock.now, jpeg: Self.jpeg(RemoteCamera.maxPixels + 8, 8))]
        await w.poll()
        XCTAssertNil(w.image)
    }

    /// 5: one re-watch after a 409, then busy, and nothing more is asked.
    func testOneRewatchAfterNotWatchingThenBusy() async {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        cloud.frames = [.notWatching, .notWatching]
        await w.poll()
        XCTAssertEqual(cloud.asked, ["GET", "POST"])
        XCTAssertNotEqual(w.shown, .busy)
        await w.poll()
        XCTAssertEqual(w.shown, .busy)
        await w.poll(); await w.renew()
        XCTAssertEqual(cloud.asked, ["GET", "POST", "GET"], "busy is final until Try again")
        await w.tryAgain()
        XCTAssertEqual(cloud.asked.suffix(2), ["POST", "GET"])
    }

    func testRoleAndSignInRepliesAreFinal() async {
        for (reply, shown) in [(RemoteCamera.WatchReply.notForYou, RemoteCamera.Shown.notForYou), (.busy, .busy), (.signIn, .signIn)] {
            let cloud = Cloud(), clock = Clock()
            cloud.watchReply = reply
            let w = watch(cloud, clock)
            await w.renew()
            XCTAssertEqual(w.shown, shown)
            await w.poll(); await w.renew()
            XCTAssertEqual(cloud.asked, ["POST"], "\(reply)")
        }
    }

    func testNoFirstFrameAfterTenSecondsIsNotSending() async {
        let cloud = Cloud(), clock = Clock()
        let w = watch(cloud, clock)
        await w.renew(); await w.poll()
        XCTAssertEqual(w.shown, .waiting)
        clock.now += RemoteCamera.noFrameAfter + 1
        await w.poll()
        XCTAssertEqual(w.shown, .notSending)
    }
}

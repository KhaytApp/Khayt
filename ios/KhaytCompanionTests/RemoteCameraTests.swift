import XCTest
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

    /// The page ends its watch when it closes, and renews it while open.
    func testThePageEndsItsWatchOnLeaving() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/MachineCameraPage.swift")
        let page = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(page.contains("api.unwatchCamera(machineId)"))
        XCTAssertTrue(page.contains("RemoteCamera.renewEvery"))
        XCTAssertTrue(page.contains("RemoteCamera.away(liveSource: printers.source"))
    }
}

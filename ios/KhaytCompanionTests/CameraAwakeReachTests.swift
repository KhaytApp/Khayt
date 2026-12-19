import XCTest
@testable import KhaytCompanion

/// Big U1 test, Dec 19: with the camera page open on the shop's Wi-Fi, no
/// awake call reached the Mac, and the phone said nothing anywhere. Every way
/// the call can miss the Mac used to collapse into `.unanswered`, which asks
/// again every 45 s, forever and silently. Here each miss is named, written
/// to the `camera-awake` log and kept in `lastCameraAwake`, and a phone that
/// can never sign the call stops asking for the page.
@MainActor
final class CameraAwakeReachTests: XCTestCase {

    /// A Mac on the stub host: answers the awake route, or the network fails.
    final class AwakeMac: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var seen: [String] = []
        nonisolated(unsafe) static var failure: URLError.Code?
        override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "awake-stub.invalid" }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            Self.seen.append((request.httpMethod ?? "GET") + " " + (request.url?.path() ?? ""))
            if let code = Self.failure {
                client?.urlProtocol(self, didFailWithError: URLError(code)); return
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"ok":true,"until":"2026-12-19T14:30:00Z"}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private var settings: ConnectionSettings!

    override func setUp() {
        AwakeMac.seen = []; AwakeMac.failure = nil
        let s = ConnectionSettings()
        s.host = "awake-stub.invalid"; s.port = 3219; s.isPaired = true; s.isSampleShop = false
        s.macIdentityKey = "mac-identity-A"
        s.device = nil
        settings = s
    }

    override func tearDown() { settings.device = nil; settings = nil }

    private func signed(identity: String = "mac-identity-A") {
        settings.device = DeviceKey.Credential(deviceId: "dev_awake", key: Data(repeating: 7, count: 32).base64EncodedString(),
                                               identityKey: identity)
    }

    private func api() -> KhaytAPIClient {
        KhaytAPIClient(settings: settings, protocols: [AwakeMac.self], withBook: false)
    }

    /// The likeliest cause on a real phone: paired with the PIN, never given
    /// a device key. Before, `signedLanAnswer` returned nil before sending,
    /// so the page asked every 45 s with nothing ever leaving the phone.
    func testAPhonePairedByPinOnlyNamesWhyAndStopsAsking() async {
        let client = api()
        let old = await client.signedLanAnswer(path: "/api/machines/m1/camera/awake", method: "POST")
        XCTAssertNil(old, "the old silent nil, nothing sent")
        let answer = await client.cameraAwake(machineId: "m1")
        XCTAssertEqual(answer, .cannotSign("no-device-key"))
        XCTAssertFalse(answer.asksAgain, "nothing on the page can change it: stop, don't loop")
        XCTAssertEqual(AwakeMac.seen, [], "nothing reached the Mac")
        XCTAssertEqual(client.lastCameraAwake?.result, .cannotSign("no-device-key"))
        XCTAssertEqual(client.lastCameraAwake?.address, "awake-stub.invalid:3219")
    }

    func testAKeyFromAnotherMacIsNamed() async {
        signed(identity: "mac-identity-B")
        let answer = await api().cameraAwake(machineId: "m1")
        XCTAssertEqual(answer, .cannotSign("key-from-another-mac"))
        XCTAssertFalse(answer.asksAgain)
        XCTAssertEqual(AwakeMac.seen, [])
    }

    func testTheSampleShopNeverAsks() async {
        signed()
        settings.isSampleShop = true
        defer { settings.isSampleShop = false }
        let answer = await api().cameraAwake(machineId: "m1")
        XCTAssertEqual(answer, .cannotSign("sample-shop"))
        XCTAssertEqual(AwakeMac.seen, [])
    }

    /// A stale address (the Mac moved, or is only reachable through the
    /// cloud): the call goes out and fails. It is still asked again, since
    /// the Wi-Fi may come back, but now with the transport's own reason.
    func testAMacNotAtItsAddressIsAskedAgainWithTheReason() async {
        signed()
        AwakeMac.failure = .cannotConnectToHost
        let client = api()
        let answer = await client.cameraAwake(machineId: "m1")
        XCTAssertEqual(answer, .unanswered)
        XCTAssertTrue(answer.asksAgain)
        XCTAssertEqual(AwakeMac.seen, ["POST /api/machines/m1/camera/awake"], "the call did go out")
        XCTAssertEqual(client.lastCameraAwake?.detail, "URLError \(URLError.Code.cannotConnectToHost.rawValue)")
    }

    func testASignedPhoneReachingTheMacIsKept() async {
        signed()
        let client = api()
        let answer = await client.cameraAwake(machineId: "m1")
        XCTAssertEqual(answer, .kept)
        XCTAssertEqual(client.lastCameraAwake?.detail, "status 200")
        XCTAssertEqual(client.lastCameraAwake?.result.word, "kept")
    }

    func testEveryResultHasAWordForTheLog() {
        let all: [KhaytAPIClient.CameraAwake] = [.kept, .unreachable, .notNeeded, .unsupported, .unanswered, .cannotSign("x")]
        XCTAssertEqual(Set(all.map(\.word)).count, all.count)
        XCTAssertEqual(KhaytAPIClient.CameraAwake.cannotSign("no-device-key").word, "cannot-sign:no-device-key")
    }

    /// The camera page's one line, and the Diagnostics row (Dev Hub, Dec 19).
    func testThePageSaysPairAgainOnlyWhenThisPhoneCannotWakeTheMac() async {
        let client = api()
        _ = await client.cameraAwake(machineId: "m1")
        XCTAssertEqual(client.lastCameraAwake?.phoneCannotWake, true, "no device key")

        signed()
        AwakeMac.failure = .cannotConnectToHost
        _ = await client.cameraAwake(machineId: "m1")
        XCTAssertEqual(client.lastCameraAwake?.phoneCannotWake, false, "a stale address is not fixed by pairing again")

        let moved = KhaytAPIClient.CameraAwakeNote(at: Date(), address: "a:1", result: .unanswered, detail: "move-unproven")
        XCTAssertTrue(moved.phoneCannotWake)
        let other = KhaytAPIClient.CameraAwakeNote(at: Date(), address: "a:1", result: .cannotSign("key-from-another-mac"), detail: "")
        XCTAssertFalse(other.phoneCannotWake)
    }

    func testTheDiagnosticsLineSaysWhereAndWhy() async {
        signed()
        AwakeMac.failure = .cannotConnectToHost
        let client = api()
        _ = await client.cameraAwake(machineId: "m1")
        let line = try? XCTUnwrap(client.lastCameraAwake?.diagnosticsLine)
        XCTAssertTrue(line?.hasSuffix(" · awake-stub.invalid:3219 · unanswered · URLError -1004") == true, line ?? "nil")
        XCTAssertNotEqual(L10n.tr("diag.camera_awake"), "diag.camera_awake")
        XCTAssertNotEqual(L10n.tr("pair.again.line"), "pair.again.line")
    }
}

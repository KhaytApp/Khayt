import Foundation
import Testing
import CoreGraphics
import KhaytCore
@testable import KhaytApp

/// "Use this Mac for cameras" (Figma 386:151): what this Mac sends to Khayt Cloud,
/// and when. Windowless; every request goes through the `fetch` seam, never a
/// socket, and no printer is asked.
@MainActor
@Suite(.serialized) struct CloudCameraUploaderTests {

    /// What the fake Khayt Cloud was asked, and answers.
    @MainActor final class Cloud {
        var asked: [URLRequest] = []
        var answer: (URLRequest) -> (Int, String) = { _ in (200, #"{"ok":true,"watching":true,"until":null,"roles":["operator"]}"#) }
        func fetch(_ r: URLRequest) -> (Data, URLResponse) {
            asked.append(r)
            let (status, body) = answer(r)
            return (Data(body.utf8), HTTPURLResponse(url: r.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        var puts: [URLRequest] { asked.filter { $0.httpMethod == "PUT" && $0.url!.path.contains("/camera/") } }
    }

    static func shop(role: String = "owner") async -> Shop {
        let shop = Shop()
        await shop.load(.sample)
        var settings = shop.settingsDict
        var cloud = LiveActivityPushTests.connected
        cloud["role"] = .string(role)
        settings["cloud"] = .object(cloud)
        await shop.useLockFixture(operators: shop.operatorRows, settings: settings)
        shop.cloudDek = Data(repeating: 7, count: 32)
        return shop
    }

    static func uploader(_ cloud: Cloud) -> CloudCameraUploader {
        let u = CloudCameraUploader()
        u.fetch = { r in await cloud.fetch(r) }
        // No stream is ever opened: /live is refused at once.
        u.lines = { _ in throw URLError(.cancelled) }
        // This Mac holds the place unless a test says otherwise.
        u.holderForTesting(.thisComputer(since: "2026-12-18T14:05:00.000Z"))
        return u
    }

    /// A real JPEG, so the size ladder has a picture to make smaller.
    static func jpeg(_ w: Int = 1600, _ h: Int = 1200) throws -> Data {
        let ctx = try #require(CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(),
                                         bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        for i in 0..<200 {
            ctx.setFillColor(red: Double(i % 7) / 7, green: Double(i % 5) / 5, blue: Double(i % 3) / 3, alpha: 1)
            ctx.fill(CGRect(x: (i * 37) % w, y: (i * 53) % h, width: 120, height: 90))
        }
        let image = try #require(ctx.makeImage())
        return try #require(ProductPhotos.jpeg(image, maxDim: w, quality: 0.95))
    }

    /// Holds one request until the test lets it go.
    @MainActor final class Gate {
        var inFlight = false
        private var waiting: CheckedContinuation<Void, Never>?
        func hold() async { inFlight = true; await withCheckedContinuation { waiting = $0 } }
        func open() { waiting?.resume(); waiting = nil }
    }

    static let shopId = "shop_1"
    static func clean() { UserDefaults.standard.removeObject(forKey: CloudCameraUploader.declinedKey(shopId)) }

    @Test("an unanswered holder ask waits a minute, a known holder five; a failed stream is tried again while looked at (beta.48 review, M2 M3)")
    func askPacing() {
        let t = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(CloudCameraUploader.askHolder(known: false, askedAt: nil, now: t))
        #expect(!CloudCameraUploader.askHolder(known: false, askedAt: t, now: t.addingTimeInterval(10)),
                "not on every printer sweep")
        #expect(CloudCameraUploader.askHolder(known: false, askedAt: t, now: t.addingTimeInterval(61)))
        #expect(!CloudCameraUploader.askHolder(known: true, askedAt: t, now: t.addingTimeInterval(61)))
        #expect(CloudCameraUploader.askHolder(known: true, askedAt: t, now: t.addingTimeInterval(301)))
        #expect(Camera.retryStream(failedAt: t, looking: false, now: t))
        #expect(!Camera.retryStream(failedAt: t, looking: true, now: t.addingTimeInterval(5)))
        #expect(Camera.retryStream(failedAt: t, looking: true, now: t.addingTimeInterval(20)),
                "a card still on screen gets its stream back")
    }

    @Test("nobody watches: nothing is sent, whatever the camera shows")
    func nothingWhenNobodyWatches() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        let u = Self.uploader(cloud)
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        await u.sendDue(shop: shop)
        #expect(cloud.asked.isEmpty)
    }

    @Test("a watched machine's still goes up sealed, under the line, at most every 2 s")
    func watchedIsSentSealed() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        let u = Self.uploader(cloud)
        let jpeg = try Self.jpeg()
        shop.cameras.setFrameForTesting("MACH-u1", .picture(jpeg))
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(60), shop: shop)
        await u.sendDue(shop: shop, now: now)
        let put = try #require(cloud.puts.first)
        #expect(put.url!.path == "/v1/shops/shop_1/camera/MACH-u1")
        let body = try #require(put.httpBody)
        #expect(body.count <= CameraUpload.maxCiphertext + 200)
        let o = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(o["ciphertext"] != nil && o["at"] is String)
        let text = String(decoding: body, as: UTF8.self)
        #expect(!text.contains(String(jpeg.base64EncodedString().prefix(40))) && !text.contains("\"jpeg\""),
                "the picture never leaves in the clear")
        // One second later: not yet.
        await u.sendDue(shop: shop, now: now.addingTimeInterval(1))
        #expect(cloud.puts.count == 1)
        // A new frame, after 2 s: sent.
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg(1200, 900)))
        await u.sendDue(shop: shop, now: now.addingTimeInterval(2.5))
        #expect(cloud.puts.count == 2)
        #expect(u.sending == ["MACH-u1"])
    }

    @Test("Khayt Cloud says nobody watches: that machine stops at once")
    func notWatchedStops() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { _ in (200, #"{"ok":true,"watching":false}"#) }
        let u = Self.uploader(cloud)
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(60), shop: shop)
        await u.sendDue(shop: shop, now: now)
        #expect(u.watched.isEmpty && u.sending.isEmpty)
        await u.sendDue(shop: shop, now: now.addingTimeInterval(5))
        #expect(cloud.puts.count == 1)
    }

    @Test("the lease ran out with no stop heard: stopped without sending")
    func leaseRanOut() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        let u = Self.uploader(cloud)
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(-1), shop: shop)
        await u.sendDue(shop: shop, now: now)
        #expect(cloud.asked.isEmpty && u.watched.isEmpty)
    }

    @Test("another computer took the place: this Mac stops, says so, and reads who holds it")
    func notUploaderStops() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { r in
            if r.url!.path.hasSuffix("/camera-uploader") {
                return (200, #"{"uploader":{"device":"a1b2c3d4e5f6","since":"2026-12-18T14:05:00.000Z","you":false}}"#)
            }
            return (403, #"{"reason":"not-uploader","registered":true}"#)
        }
        let u = Self.uploader(cloud)
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        u.watchForTesting("MACH-u1", until: Date().addingTimeInterval(60), shop: shop)
        await u.sendDue(shop: shop)
        #expect(u.watched.isEmpty && u.problem == "mac.cam_up_taken")
        #expect(u.holder == .another(device: "a1b2c3d4e5f6", since: "2026-12-18T14:05:00.000Z"))
        #expect(!u.isOn(shop))
    }

    @Test("the owner's switch: off clears the place and remembers; on registers this Mac and forgets")
    func ownersSwitch() async throws {
        Self.clean()
        defer { Self.clean() }
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { r in
            switch r.httpMethod {
            case "DELETE": return (200, #"{"ok":true,"uploader":null}"#)
            case "PUT": return (200, #"{"ok":true,"uploader":{"device":"shop","since":"2026-12-20T10:00:00.000Z","you":true}}"#)
            default: return (200, #"{"uploader":{"device":"shop","since":"2026-12-18T14:05:00.000Z","you":true}}"#)
            }
        }
        let u = Self.uploader(cloud)
        await u.readHolder(shop)
        #expect(u.isOn(shop))
        await u.setUsed(false, shop: shop)
        #expect(cloud.asked.contains { $0.httpMethod == "DELETE" && $0.url!.path.hasSuffix("/camera-uploader") })
        #expect(u.holder == .nobody && CloudCameraUploader.declined(Self.shopId))
        #expect(!u.isOn(shop), "a free place is not taken back by itself")
        await u.setUsed(true, shop: shop)
        let put = try #require(cloud.asked.last { $0.httpMethod == "PUT" })
        #expect(put.url!.path.hasSuffix("/camera-uploader"))
        #expect(!CloudCameraUploader.declined(Self.shopId))
        #expect(u.holder == .thisComputer(since: "2026-12-20T10:00:00.000Z") && u.isOn(shop))
        u.stop()
    }

    @Test("a manager's Mac may not move the place; a viewer's has no row at all")
    func roles() async throws {
        let cloud = Cloud()
        let manager = await Self.shop(role: "manager")
        let u = Self.uploader(cloud)
        await u.setUsed(true, shop: manager)
        #expect(!cloud.asked.contains { $0.httpMethod == "PUT" })
        let viewer = await Self.shop(role: "viewer")
        #expect(CloudCameraUploader.ready(viewer) == nil)
    }

    @Test("switched off while a frame is on its way: the DELETE goes after it, and nothing is sent again (Fable, #3484)")
    func offWhileSending() async throws {
        Self.clean()
        defer { Self.clean() }
        let shop = await Self.shop()
        let cloud = Cloud()
        let gate = Gate()
        cloud.answer = { r in
            if r.httpMethod == "DELETE" { return (200, #"{"ok":true,"uploader":null}"#) }
            // The switch reads who holds the place before it clears it (L3).
            if r.httpMethod == "GET", r.url!.path.hasSuffix("/camera-uploader") {
                return (200, #"{"uploader":{"device":"shop","since":"2026-12-18T14:05:00.000Z","you":true}}"#)
            }
            return (200, #"{"ok":true,"watching":true,"until":null,"roles":["operator"]}"#)
        }
        let u = Self.uploader(cloud)
        u.fetch = { r in
            if r.httpMethod == "PUT", r.url!.path.contains("/camera/") {
                await gate.hold()
            }
            return cloud.fetch(r)
        }
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        u.watchForTesting("MACH-u1", until: Date().addingTimeInterval(60), shop: shop)
        u.startSendingForTesting(shop: shop)
        while !gate.inFlight { await Task.yield() }
        let off = Task { await u.setUsed(false, shop: shop) }
        // The switch waits for the frame on its way before it clears the place.
        for _ in 0..<50 { await Task.yield() }
        #expect(!cloud.asked.contains { $0.httpMethod == "DELETE" })
        gate.open()
        await off.value
        let put = try #require(cloud.asked.firstIndex { $0.httpMethod == "PUT" })
        let delete = try #require(cloud.asked.firstIndex { $0.httpMethod == "DELETE" })
        #expect(put < delete)
        #expect(u.watched.isEmpty && shop.cameras.shown["MACH-u1"] == nil, "the camera goes back to its own rate")
        // The frame landed before the DELETE; had it taken the place back, the next tick gives it up.
        u.holderForTesting(.thisComputer(since: "2026-12-20T10:00:00.000Z"))
        await u.sendDue(shop: shop)
        #expect(cloud.puts.count == 1, "declined: nothing more is sent, even holding the place")
    }

    @Test("holding the place though switched off here: the next tick gives it up")
    func declinedHolderGivesUp() async throws {
        Self.clean()
        defer { Self.clean() }
        UserDefaults.standard.set(true, forKey: CloudCameraUploader.declinedKey(Self.shopId))
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { r in
            r.httpMethod == "DELETE" ? (200, #"{"ok":true,"uploader":null}"#)
                                     : (200, #"{"uploader":{"device":"shop","since":"2026-12-18T14:05:00.000Z","you":true}}"#)
        }
        let u = Self.uploader(cloud)
        await u.tick(shop: shop)
        #expect(cloud.asked.contains { $0.httpMethod == "DELETE" && $0.url!.path.hasSuffix("/camera-uploader") })
        #expect(u.holder == .nobody)
        u.stop()
    }

    @Test("a stop gives the camera back: its shown count comes down")
    func stopGivesBackShown() async throws {
        let shop = await Self.shop()
        let u = Self.uploader(Cloud())
        u.watchForTesting("MACH-u1", until: Date().addingTimeInterval(60), shop: shop)
        #expect(shop.cameras.shown["MACH-u1"] == 1)
        u.stop()
        #expect(shop.cameras.shown["MACH-u1"] == nil)
    }

    @Test("a picture frozen for 20 s is not sent again; a new one is")
    func frozenPicture() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        let u = Self.uploader(cloud)
        let jpeg = try Self.jpeg()
        shop.cameras.setFrameForTesting("MACH-u1", .picture(jpeg))
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(120), shop: shop)
        for t in stride(from: 0.0, through: 18.0, by: 3.0) {
            await u.sendDue(shop: shop, now: now.addingTimeInterval(t))
        }
        let sent = cloud.puts.count
        #expect(sent == 7, "the same picture is sent while it is under 20 s old")
        await u.sendDue(shop: shop, now: now.addingTimeInterval(21))
        #expect(cloud.puts.count == sent, "frozen at 21 s: not live, not sent")
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg(1200, 900)))
        await u.sendDue(shop: shop, now: now.addingTimeInterval(24))
        #expect(cloud.puts.count == sent + 1)
    }

    @Test("a refused sign-in is asked again after a while, not only when Settings opens")
    func refusedIsRetried() async throws {
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { _ in (401, "{}") }
        let u = Self.uploader(cloud)
        shop.cameras.setFrameForTesting("MACH-u1", .picture(try Self.jpeg()))
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(60), shop: shop)
        await u.sendDue(shop: shop, now: now)
        #expect(u.problem == "mac.cam_up_sign_in")
        let asked = cloud.asked.count
        await u.tick(shop: shop, now: now.addingTimeInterval(60))
        #expect(cloud.asked.count == asked, "inside the wait: not asked")
        cloud.answer = { _ in (200, #"{"uploader":{"device":"shop","since":"2026-12-18T14:05:00.000Z","you":true}}"#) }
        await u.tick(shop: shop, now: now.addingTimeInterval(CloudCameraUploader.refusedFor + 1))
        #expect(cloud.asked.count > asked && u.problem == nil)
        u.stop()
    }

    @Test("switched off after a frame of ours took a free place: the switch asks who holds it, and clears it (desktop Fable L3, #3531)")
    func offAfterTakingAFreePlace() async throws {
        Self.clean()
        defer { Self.clean() }
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { r in
            switch r.httpMethod {
            case "DELETE": return (200, #"{"ok":true,"uploader":null}"#)
            // The cloud now says this Mac holds it: a frame took the free place.
            default: return (200, #"{"uploader":{"device":"shop","since":"2026-12-22T09:00:00.000Z","you":true}}"#)
            }
        }
        let u = Self.uploader(cloud)
        // Last read (under five minutes ago): nobody held it.
        u.holderForTesting(.nobody)
        await u.setUsed(false, shop: shop)
        let read = try #require(cloud.asked.firstIndex { $0.httpMethod == "GET" && $0.url!.path.hasSuffix("/camera-uploader") })
        let delete = try #require(cloud.asked.firstIndex { $0.httpMethod == "DELETE" && $0.url!.path.hasSuffix("/camera-uploader") },
                                  "not left holding the place for up to five minutes")
        #expect(read < delete)
        #expect(u.holder == .nobody && CloudCameraUploader.declined(Self.shopId))

        // Another computer holds it now: nothing to clear, no DELETE.
        Self.clean()
        let other = Cloud()
        other.answer = { _ in (200, #"{"uploader":{"device":"a1b2c3d4e5f6","since":"2026-12-22T09:00:00.000Z","you":false}}"#) }
        let v = Self.uploader(other)
        await v.setUsed(false, shop: shop)
        #expect(!other.asked.contains { $0.httpMethod == "DELETE" })
    }

    @Test("a lease that lapsed with no stop heard asks what is watched now, once, while /live is open (desktop Fable L5, #3531)")
    func lapsedLeaseReseeds() async throws {
        Self.clean()
        defer { Self.clean() }
        let shop = await Self.shop()
        let cloud = Cloud()
        cloud.answer = { r in
            if r.url!.path.hasSuffix("/camera") { return (200, #"{"machines":[]}"#) }
            return (200, #"{"uploader":{"device":"shop","since":"2026-12-18T14:05:00.000Z","you":true}}"#)
        }
        let u = Self.uploader(cloud)
        defer { u.stop() }
        func seeds() -> Int { cloud.asked.filter { $0.httpMethod == "GET" && $0.url!.path.hasSuffix("/camera") }.count }
        // /live opens (the test stream is refused, and the loop waits to try again: still open).
        await u.tick(shop: shop)
        let now = Date()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(-1), shop: shop)
        u.watchForTesting("MACH-u2", until: now.addingTimeInterval(-1), shop: shop)
        await u.sendDue(shop: shop, now: now)
        #expect(u.watched.isEmpty)
        #expect(u.reseeds == 1, "two lapses in one pass ask once")
        for _ in 0..<200 where seeds() == 0 { await Task.yield() }
        #expect(seeds() == 1)

        // With /live closed, no re-seed: the next connect seeds anyway.
        u.stop()
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(-1), shop: shop)
        await u.sendDue(shop: shop, now: now)
        #expect(u.reseeds == 1)
    }

    @Test("the ladder makes a large still small enough to seal")
    func ladder() throws {
        let jpeg = try Self.jpeg(4000, 3000)
        let (body, rung) = try #require(CloudCameraUploader.sealed(machine: "m1", jpeg: jpeg, at: "2026-12-20T10:00:00.000Z",
                                                                   dek: Data(repeating: 7, count: 32), from: 0))
        #expect(body.count <= CameraUpload.maxCiphertext + 200 && rung < CloudCameraUploader.ladder.count)
        #expect(CloudCameraUploader.sealed(machine: "a/b", jpeg: jpeg, at: "x", dek: Data(repeating: 7, count: 32),
                                           from: 0) == nil, "a machine id outside the set is never sent")
    }
}

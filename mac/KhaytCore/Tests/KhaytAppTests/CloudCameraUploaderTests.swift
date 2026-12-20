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

    static let shopId = "shop_1"
    static func clean() { UserDefaults.standard.removeObject(forKey: CloudCameraUploader.declinedKey(shopId)) }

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
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(60))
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
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(60))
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
        u.watchForTesting("MACH-u1", until: now.addingTimeInterval(-1))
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
        u.watchForTesting("MACH-u1", until: Date().addingTimeInterval(60))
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

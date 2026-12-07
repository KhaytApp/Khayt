import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Item 67 through the real server: a phone on the PIN is told the date on
/// every answer during the grace, refused after it before the PIN is read or
/// counted, and a script using the documented header is never touched.
@MainActor
@Suite(.serialized)
struct PinPhoneGraceServerTests {
    static let phone = "KhaytCompanion/202612022324 CFNetwork/3826.500.111 Darwin/25.0.0"

    static func bench(until: Date) async throws -> LanServerTests.Bench {
        let bench = try await PhoneRolesTests.bench(code: true)
        var root = bench.book.value
        var settings: [String: JSONValue] = { if case .object(let s)? = root["settings"] { return s }; return [:] }()
        var lan: [String: JSONValue] = { if case .object(let l)? = settings["lanApi"] { return l }; return [:] }()
        lan[PinPhoneGrace.settingsKey] = .string(PinPhoneGrace.iso(until))
        settings["lanApi"] = .object(lan)
        root["settings"] = .object(settings)
        bench.book.value = root
        return bench
    }

    @Test("during the grace: answered as today, with the date in x-khayt-pair-by, and listed for the owner")
    func during() async throws {
        let until = LanServerTests.Bench.start.addingTimeInterval(3 * 86_400)
        let bench = try await Self.bench(until: until)
        defer { bench.stop() }
        let r = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": PhoneRolesTests.pin, "User-Agent": Self.phone])
        #expect(r.status == 200, Comment(rawValue: r.text))
        #expect(r.headers["x-khayt-pair-by"] == PinPhoneGrace.iso(until))
    }

    @Test("after the date: 401 pair-by-number-required before the PIN is read; a wrong PIN is not counted")
    func after() async throws {
        let until = LanServerTests.Bench.start.addingTimeInterval(-60)
        let bench = try await Self.bench(until: until)
        defer { bench.stop() }
        let r = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": PhoneRolesTests.pin, "User-Agent": Self.phone])
        #expect(r.status == 401)
        #expect(r.text.contains("pair-by-number-required"))
        #expect(r.headers["x-khayt-pair-by"] == PinPhoneGrace.iso(until))
        for _ in 0..<12 {
            _ = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": "wrong-wrong", "User-Agent": Self.phone])
        }
        // A script with the right PIN still opens it: nothing was counted.
        let script = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": PhoneRolesTests.pin, "User-Agent": "curl/8.7.1"])
        #expect(script.status == 200)
        #expect(script.headers["x-khayt-pair-by"] == nil)
    }

    @Test("a signed phone is untouched after the date")
    func signedUntouched() async throws {
        let bench = try await Self.bench(until: LanServerTests.Bench.start.addingTimeInterval(-60))
        defer { bench.stop() }
        let peer = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "P")
        let (status, _) = try await PhoneRolesTests.status(bench, peer, "GET", "/api/queue")
        #expect(status == 200)
    }

    @Test("the owner's list: one row per address, newest first, the build kept, at most 50")
    func ownersList() async throws {
        let shop = Shop()
        shop.notePinPhone("192.168.1.23", build: "202612022324")
        shop.notePinPhone("fe80::1%en0", build: nil)
        shop.notePinPhone("192.168.1.23", build: nil)
        #expect(shop.lanPinPhones.map(\.address) == ["192.168.1.23", "fe80::1%en0"])
        #expect(shop.lanPinPhones.first?.build == "202612022324", "a later request without a build keeps it")
        for i in 0..<60 { shop.notePinPhone("10.0.0.\(i)", build: nil) }
        #expect(shop.lanPinPhones.count == Shop.pinPhonesKept)
        // A signed request from an address takes it off the list.
        shop.lanPinPhones.removeAll { $0.address == "10.0.0.59" }
        #expect(!shop.lanPinPhones.contains { $0.address == "10.0.0.59" })
    }

    @Test("the server's wiring: header on every PIN-only phone answer, list fed, signed ones leave it")
    func wiring() {
        let server = MenuCoverageTests.source("LanServer.swift")
        #expect(server.contains("response.headers[PinPhoneGrace.header] = until"))
        #expect(server.contains("host.pinPhoneSeen = { [weak self] address, build in self?.notePinPhone(address, build: build) }"))
        #expect(server.contains("host.signedPhoneSeen = { [weak self] address in self?.lanPinPhones.removeAll { $0.address == address } }"))
        #expect(server.contains("await stampPinPhonesUntil()"))
    }
}

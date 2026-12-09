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

    static func bench(until: Date, code: Bool = true) async throws -> LanServerTests.Bench {
        try await LanServerTests.Bench(pin: PhoneRolesTests.pin, rest: true, phoneCodePairing: code,
                                       pinPhonesUntil: PinPhoneGrace.iso(until))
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
        let d = UserDefaults.standard, had = d.data(forKey: Shop.pinPhonesSeenKey)
        defer { if let had { d.set(had, forKey: Shop.pinPhonesSeenKey) } else { d.removeObject(forKey: Shop.pinPhonesSeenKey) } }
        let shop = Shop()
        shop.notePinPhone("192.168.1.23", build: "202612022324")
        shop.notePinPhone("fe80::1%en0", build: nil)
        shop.notePinPhone("192.168.1.23", build: nil)
        #expect(shop.lanPinPhones.map(\.address) == ["192.168.1.23", "fe80::1%en0"])
        #expect(shop.lanPinPhones.first?.build == "202612022324", "a later request without a build keeps it")
        for i in 0..<60 { shop.notePinPhone("10.0.0.\(i)", build: nil) }
        #expect(shop.lanPinPhones.count == Shop.pinPhonesKept)
        // A signed request from an address takes it off the list.
        shop.forgetPinPhone("10.0.0.59")
        #expect(!shop.lanPinPhones.contains { $0.address == "10.0.0.59" })
    }

    @Test("the owner's list is fed only after the PIN verified, and emptied only after a signature verified")
    func listOnlyFromVerified() {
        let server = MenuCoverageTests.source("LanServer.swift")
        // Inside pinGate, after a right PIN — never in respond(), where any
        // request with the header and a chosen User-Agent could list itself.
        guard let ok = server.range(of: "        throttleTrips = 0\n        if formPin == nil, PinPhoneGrace.isPinOnlyPhone(request.headers) {"),
              let respond = server.range(of: "    func respond(to request: Request) async -> Response {"),
              let route = server.range(of: "    private func route(_ request: Request) async -> Response {") else {
            Issue.record("shape not found"); return
        }
        _ = ok
        let respondBody = server[respond.upperBound..<route.lowerBound]
        #expect(!respondBody.contains("pinPhoneSeen") && !respondBody.contains("signedPhoneSeen"))
        #expect(server.contains("if !headOnly { let remote = request.remote; await MainActor.run { host.signedPhoneSeen?(remote) } }"))
    }

    @Test("the list survives a relaunch (after the date these phones are never listed again), and old rows drop off")
    func listSurvivesRelaunch() throws {
        let suite = "khayt-test-pinphones-\(UUID().uuidString)"
        let d = try #require(UserDefaults(suiteName: suite))
        defer { d.removePersistentDomain(forName: suite) }
        let now = Date()
        Shop.savePinPhones([PinPhone(address: "192.168.1.23", build: "202612022324", lastSeen: now),
                            PinPhone(address: "192.168.1.9", build: nil, lastSeen: now.addingTimeInterval(-8 * 86_400))], d)
        let back = Shop.loadPinPhones(d)
        #expect(back.map(\.address) == ["192.168.1.23"], "the one seen more than 7 days ago drops off")
        #expect(back.first?.build == "202612022324")
        #expect(Shop.pinPhonesLocalKey == "pinPhonesUntilV2", "a fresh key: a stale stamp from the first build cannot win")
    }

    final class Seen { var listed: [(String, String?)] = []; var signed: [String] = [] }

    @Test("a wrong PIN with the phone's User-Agent lists nothing; a right one lists the address with its build; a signature un-lists")
    func listedOnlyOnRightPin() async throws {
        let seen = Seen()
        let bench = try await LanServerTests.Bench(pin: PhoneRolesTests.pin, rest: true, phoneCodePairing: true,
                                                   pinPhonesUntil: PinPhoneGrace.iso(LanServerTests.Bench.start.addingTimeInterval(86_400)),
                                                   onPinPhone: { seen.listed.append(($0, $1)) },
                                                   onSignedPhone: { seen.signed.append($0) })
        defer { bench.stop() }
        let wrong = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": "wrong-wrong", "User-Agent": "KhaytCompanion/EVIL"])
        #expect(wrong.status == 401)
        #expect(seen.listed.isEmpty, "an unverified request never lists an address")
        let right = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": PhoneRolesTests.pin, "User-Agent": Self.phone])
        #expect(right.status == 200)
        #expect(seen.listed.count == 1 && seen.listed.first?.1 == "202612022324")
        // A forged device id with no valid signature takes nothing off.
        _ = try await bench.send("GET", "/api/queue", headers: ["x-khayt-device": "dev_forged", "x-khayt-time": "1", "x-khayt-nonce": "00", "x-khayt-mac": "AA=="])
        #expect(seen.signed.isEmpty, "only a verified signature un-lists")
        let peer = try PhoneRolesTests.codePaired(bench.devices, role: "owner", name: "P")
        let (ok, _) = try await PhoneRolesTests.status(bench, peer, "GET", "/api/queue")
        #expect(ok == 200)
        #expect(seen.signed.count == 1)
    }

    @Test("with pairing by number off (a developer), no header and no refusal")
    func offMeansNothing() async throws {
        let bench = try await Self.bench(until: LanServerTests.Bench.start.addingTimeInterval(-60), code: false)
        defer { bench.stop() }
        let r = try await bench.send("GET", "/api/queue", headers: ["x-khayt-pin": PhoneRolesTests.pin, "User-Agent": Self.phone])
        #expect(r.status == 200)
        #expect(r.headers["x-khayt-pair-by"] == nil)
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Phones pair by number; pairing a phone with the owner PIN is retired
/// (Turki, item 48 option B, Dec 7 2026). Held to
/// test/fixtures/pin-pairing-retired-vectors.json, which the desktop runs too
/// and the phone reads. Sample data only.
@MainActor
@Suite(.serialized)
struct PinPairingRetiredTests {

    struct Vectors: Decodable {
        struct Case: Decodable { let name: String; let pin: String; let status: Int; let enrols: Bool; let countsAsWrongPin: Bool }
        let status: Int
        let body: JSONValue
        let cases: [Case]
    }

    static func vectors() throws -> Vectors {
        let data = try Data(contentsOf: PrinterRunoutTests.fixtures.appending(path: "pin-pairing-retired-vectors.json"))
        return try JSONDecoder().decode(Vectors.self, from: data)
    }

    static func json(_ text: String) -> JSONValue? { try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }

    @Test("every case in the shared file: the same 410 and body, nothing enrolled, nothing counted")
    func everyCase() async throws {
        let v = try Self.vectors()
        #expect(v.status == 410)
        #expect(Self.json(LanServer.pinPairingRetiredBody) == v.body, "the Mac's body is the file's body")
        for c in v.cases {
            let bench = try await PhoneRolesTests.bench(code: true)
            defer { bench.stop() }
            let before = bench.devices.count
            if c.pin == "right-locked-out" {
                for _ in 0..<12 { _ = try await bench.send("GET", "/api/store", headers: ["x-khayt-pin": "wrong-wrong"]) }
                #expect(try await bench.send("GET", "/api/store", headers: ["x-khayt-pin": PhoneRolesTests.pin]).status == 429,
                        "the address is locked out first")
            }
            if c.pin == "right-window-open" { bench.pairing.open() }
            var headers: [String: String] = [:]
            switch c.pin {
            case "wrong": headers["x-khayt-pin"] = "wrong-wrong"
            case "none": break
            default: headers["x-khayt-pin"] = PhoneRolesTests.pin
            }
            let reply = try await bench.post("/api/devices", json: LanPairingWindowTests.ask().1, headers: headers)
            #expect(reply.status == c.status, Comment(rawValue: c.name + ": " + reply.text))
            #expect(Self.json(reply.text) == v.body, Comment(rawValue: c.name))
            #expect((bench.devices.count > before) == c.enrols, Comment(rawValue: c.name))
        }
    }

    @Test("a wrong PIN sent to the retired route is never counted: twelve of them, and the right PIN still opens the book")
    func wrongPinsNotCounted() async throws {
        let bench = try await PhoneRolesTests.bench(code: true)
        defer { bench.stop() }
        for _ in 0..<12 {
            let r = try await bench.post("/api/devices", json: LanPairingWindowTests.ask().1, headers: ["x-khayt-pin": "wrong-wrong"])
            #expect(r.status == 410)
        }
        #expect(try await bench.send("GET", "/api/store", headers: ["x-khayt-pin": PhoneRolesTests.pin]).status == 200)
    }

    @Test("a phone paired with the PIN before carries on: its signed requests are answered as before")
    func pinPairedPhoneCarriesOn() async throws {
        // A phone in the Keychain from the PIN path (no kind, no role: the
        // owner), on a Mac that now pairs by number: still answered.
        let bench = try await PhoneRolesTests.bench(code: true)
        defer { bench.stop() }
        let signer = try LanConnectorScopeTests.enrol(bench.devices, kind: nil, name: "Owner's phone")
        let legacy = LanConnectorRoutesTests.Peer(id: signer.id, key: signer.key)
        let (status, _) = try await PhoneRolesTests.status(bench, legacy, "GET", "/api/queue")
        #expect(status == 200)
        let again = try await bench.post("/api/devices", json: LanPairingWindowTests.ask().1,
                                         headers: ["x-khayt-pin": PhoneRolesTests.pin])
        #expect(again.status == 410)
        #expect(bench.devices.list().contains { $0.id == legacy.id }, "the phone already paired is untouched")
    }

    @Test("with pairing by number turned off by a developer, the PIN path is back")
    func codeOffBringsThePinBack() async throws {
        let bench = try await PhoneRolesTests.bench(code: false)
        defer { bench.stop() }
        bench.pairing.open()
        let r = try await bench.post("/api/devices", json: LanPairingWindowTests.ask().1, headers: ["x-khayt-pin": PhoneRolesTests.pin])
        #expect(r.status == 200, Comment(rawValue: r.text))
    }

    @Test("the phone route's 409 carries reason pairing-busy, in a phone's words (iPhone #3104 reads the reason)")
    func phoneBusyReason() {
        #expect(Self.json(LanConnectorPairing.phoneBusyBody) == .object([
            "reason": .string("pairing-busy"),
            "error": .string("Another phone is waiting for the shop to answer. Try again in a minute"),
        ]))
        let source = MenuCoverageTests.source("LanServer.swift")
        guard let route = source.range(of: "static let phonePairPath = \"/api/devices/pair\"") else {
            Issue.record("phone pair route not found"); return
        }
        #expect(source[route.upperBound...].contains("return .json(409, LanConnectorPairing.phoneBusyBody)"))
    }

    @Test("pairing by number is on unless the defaults key says NO")
    func onByDefault() {
        let key = "phonePairingByCode"
        let had = UserDefaults.standard.object(forKey: key)
        defer { if let had { UserDefaults.standard.set(had, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) } }
        UserDefaults.standard.removeObject(forKey: key)
        #expect(LanConnectorPairing.phoneCodeEnabled)
        UserDefaults.standard.set(false, forKey: key)
        #expect(!LanConnectorPairing.phoneCodeEnabled)
        UserDefaults.standard.set(true, forKey: key)
        #expect(LanConnectorPairing.phoneCodeEnabled)
    }

    @Test("the Settings note no longer offers the PIN to a phone, in any language")
    func noteSaysNumberOnly() throws {
        let words = Words()
        #expect(!words.callIt("mac.ppair_note").contains("can still pair"))
        #expect(words.callIt("mac.ppair_note").contains("by number only"))
    }
}

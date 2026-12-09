import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Accept files from slicers" (MA6): the desktop's own cases
/// (test/connected-apps-accept.test.js), on the Mac's `acceptPlan` and
/// `lanServerStillNeeded`.
@Suite struct AcceptSlicersTests {

    static func listed(_ kind: String?) -> LanDevices.Listed {
        LanDevices.Listed(id: UUID().uuidString, name: "x", createdAt: .now, lastSeenAt: .now, kind: kind)
    }
    static func lan(_ fields: [String: JSONValue]) -> [String: JSONValue] { ["lanApi": .object(fields)] }
    static func object(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test("on: the server on the network; a shop with no PIN gets one; an existing PIN is kept")
    func onStartsOnTheNetwork() throws {
        let fresh = try #require(Shop.acceptPlan(on: true, settings: [:], devices: []))
        #expect(fresh.lan["enabled"] == .bool(true))
        #expect(fresh.lan["bindLan"] == .bool(true))
        #expect(fresh.mintPin, "no PIN: one is made")
        let own = try #require(Shop.acceptPlan(on: true, settings: Self.lan(["pin": .string("sealed-own")]), devices: []))
        #expect(!own.mintPin)
        #expect(own.lan["pin"] == .string("sealed-own"), "the shop's own PIN is never replaced")
        let pin = Shop.mintLanPin()
        #expect(pin.count == 8 && pin.first != "0" && pin.allSatisfy(\.isNumber))
    }

    @Test("on remembers whether the switch started the server: not when it was already running")
    func remembersWhoStartedIt() throws {
        let off = try #require(Shop.acceptPlan(on: true, settings: Self.lan(["pin": .string("p")]), devices: []))
        #expect(off.lan["startedBySlicers"] == .bool(true), "it was off: the switch started it")
        let running = try #require(Shop.acceptPlan(on: true, settings: Self.lan(["pin": .string("p"), "enabled": .bool(true)]), devices: []))
        #expect(running.lan["startedBySlicers"] == .bool(false), "already running: not the switch's")
        let again = try #require(Shop.acceptPlan(on: true, settings: Self.lan(["pin": .string("p"), "enabled": .bool(true),
                                                                              "startedBySlicers": .bool(true)]), devices: []))
        #expect(again.lan["startedBySlicers"] == .bool(true), "on twice keeps it the switch's")
    }

    @Test("off never stops a server the switch did not start, nor one serving webhooks or API tokens")
    func offKeepsWhatOthersUse() {
        let mine: [String: JSONValue] = ["enabled": .bool(true), "startedBySlicers": .bool(true)]
        #expect(Shop.acceptPlan(on: false, settings: Self.lan(["enabled": .bool(true)]), devices: []) == nil, "not the switch's")
        let cases: [(String, [String: JSONValue], [String: JSONValue])] = [
            ("Salla", ["sallaWebhookSecret": .string("s")], [:]),
            ("Zid", ["zidWebhookSecret": .string("z")], [:]),
            ("API token", ["apiTokens": .array([.object(["id": .string("t")])])], [:]),
            ("carrier webhook", [:], ["shipping": .object(["smsa": .object(["webhookSecret": .string("x")])])]),
        ]
        for (why, lan, extra) in cases {
            var settings = Self.lan(mine.merging(lan) { $1 })
            for (k, v) in extra { settings[k] = v }
            #expect(Shop.acceptPlan(on: false, settings: settings, devices: []) == nil, "\(why) keeps it")
        }
    }

    @Test("off stops it when only slicers used it; kept for a paired phone, online intake, or an unreadable list")
    func offStopsOnlyWhenUnused() throws {
        let mine = Self.lan(["enabled": .bool(true), "startedBySlicers": .bool(true), "pin": .string("p")])
        let stop = try #require(Shop.acceptPlan(on: false, settings: mine, devices: [Self.listed(LanDevices.kindConnector)]))
        #expect(stop.lan["enabled"] == .bool(false))
        #expect(stop.lan["startedBySlicers"] == .bool(false))
        #expect(stop.lan["pin"] == .string("p"), "the PIN stays")
        #expect(Shop.acceptPlan(on: false, settings: mine,
                                devices: [Self.listed(LanDevices.kindConnector), Self.listed(nil)]) == nil, "a paired phone keeps it")
        var online = mine; online["onlineEnabled"] = .bool(true)
        #expect(Shop.acceptPlan(on: false, settings: online, devices: []) == nil, "online intake keeps it")
        #expect(Shop.acceptPlan(on: false, settings: mine, devices: nil) == nil, "unknown counts as needed")
        // Empty secrets and an empty token list are nothing to keep it for.
        let blanks = Self.lan(["enabled": .bool(true), "startedBySlicers": .bool(true),
                               "sallaWebhookSecret": .string(""), "apiTokens": .array([])])
        #expect(Shop.acceptPlan(on: false, settings: blanks, devices: []) != nil)
    }

    @Test("a slicer is given this Mac's Bonjour name first and its IP after, and the server takes the name")
    func slicerAddressNameFirst() {
        #expect(LanServer.slicerAddresses(localName: "Workshop-Mac", ip: "192.168.1.20", port: 3219)
                == ["http://Workshop-Mac.local:3219", "http://192.168.1.20:3219"])
        #expect(LanServer.slicerAddresses(localName: nil, ip: "10.0.0.5", port: 8099) == ["http://10.0.0.5:8099"], "no name: the IP")
        #expect(LanServer.slicerAddresses(localName: " ", ip: nil, port: 3219).isEmpty)
        #expect(LanServer.slicerAddresses(localName: "Mac", ip: nil, port: 3219) == ["http://Mac.local:3219"])
        // What the slicer then sends as its Host is accepted, never 421.
        #expect(LanServer.hostIsLocal("Workshop-Mac.local:3219"))
    }

    @Test("the OctoPrint key shows only its last four until Show")
    func keyMasked() {
        let m = AcceptSlicersCard.masked("0123456789abcdef9F3A")
        #expect(m.hasSuffix("9F3A") && !m.contains("0123"))
    }

    @MainActor @Test("only someone who may change security settings may flip it, and the sample writes nothing")
    func whoMay() async {
        let shop = await OperatorLockTests.shop()
        shop.acceptDefaults = UserDefaults(suiteName: "khayt.accept.test.\(UUID().uuidString)")!
        // Locked with nobody signed in: refused, and said.
        await shop.setAcceptSlicers(true)
        #expect(!shop.slicersAccepting)
        #expect(!shop.acceptDefaults.bool(forKey: SlicerKey.acceptKey))
    }

    @MainActor @Test("pairing waits for the switch, and for a LAN PIN")
    func pairingNeedsAccept() async {
        // Pairing is on by default (beta.44); a runner that turned it off
        // proves nothing here.
        guard LanConnectorPairing.enabled else { return }
        // No PIN stored: the switch on, and still no window (launch review
        // item 1 — it would enrol under "" and every call be refused).
        let bare = await OperatorLockTests.shop(on: false)
        bare.slicersAccepting = true
        #expect(bare.connectorPinMissing)
        bare.openConnectorPairing()
        #expect(!bare.lanConnectorPairing.isOpen(), "no pairing without a LAN PIN")
        #expect(PairASlicer.whyNoPairing(accepting: true, reachable: true, pinMissing: true) == "mac.apps_pin_missing")
        #expect(PairASlicer.whyNoPairing(accepting: false, reachable: false, pinMissing: true) == "ca.pair_needs_accept", "the switch first")
        #expect(PairASlicer.whyNoPairing(accepting: true, reachable: false, pinMissing: false) == "mac.apps_unreachable")
        #expect(PairASlicer.whyNoPairing(accepting: true, reachable: true, pinMissing: false) == nil)

        let shop = await OperatorLockTests.shop(on: false, extra: ["lanApi": .object(["pin": .string("sealed-pin")])])
        #expect(!shop.connectorPinMissing)
        shop.slicersAccepting = false
        shop.openConnectorPairing()
        #expect(!shop.lanConnectorPairing.isOpen(), "no pairing while files are not accepted")
        shop.slicersAccepting = true
        shop.openConnectorPairing()
        #expect(shop.lanConnectorPairing.isOpen(), "on: the owner can pair")
        shop.closeConnectorPairing()
    }
}

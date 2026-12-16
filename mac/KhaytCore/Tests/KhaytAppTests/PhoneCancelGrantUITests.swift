import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "May cancel jobs" on the Mac's paired-phones list (J11 B2, Figma 318:310
/// EN off, 318:348 EN on, 318:388 AR on). The store's own rules are
/// `PhoneGrantTests`; these hold the screen to them: the tick is the owner's,
/// under a manager phone only, written through `LanDevices.setGrant` alone,
/// and a change of role leaves it unticked.
@MainActor
@Suite(.serialized)
struct PhoneCancelGrantUITests {

    static func sources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
        return try names.sorted().map { ($0, try String(contentsOf: dir.appending(path: $0), encoding: .utf8)) }
    }

    static func listed(_ shop: Shop, _ id: String) throws -> LanDevices.Listed {
        try #require(shop.pairedPhones.first { $0.id == id })
    }

    @Test("the tick is the owner's, under a manager phone only: never a viewer's or an operator's row, never another person's session")
    func ownerAndManagerOnly() async throws {
        let shop = await OperatorLockTests.shop()
        let devices = LanDevices.inMemory()
        shop.lanDevicesForTests = devices
        let mgr = try PhoneRolesTests.codePaired(devices, role: "manager", name: "Faisal's iPhone")
        let op = try PhoneRolesTests.codePaired(devices, role: "operator", name: "Reem's iPhone")
        let viewer = try PhoneRolesTests.codePaired(devices, role: "viewer", name: "Workshop iPad")
        shop.refreshPairedPhones()

        // Anyone below the owner, or nobody signed in: no tick, and no write.
        for who in [nil, ("OP-v", "4444"), ("OP-x", "3333"), ("OP-m", "2222")] as [(String, String)?] {
            shop.lockNow()
            if let who { #expect(await shop.signIn(who.0, pin: who.1) == .ok) }
            #expect(!shop.mayGrantCancel(on: try Self.listed(shop, mgr.id), role: "manager"), "\(who?.0 ?? "nobody")")
            #expect(await !shop.setPhoneCancel(mgr.id, on: true), "\(who?.0 ?? "nobody")")
            #expect(devices.rulesRecord(mgr.id)?["grants"] == nil)
        }

        shop.lockNow()
        #expect(await shop.signIn("OP-o", pin: "1111") == .ok)
        for (peer, role) in [(mgr, "manager"), (op, "operator"), (viewer, "viewer")] {
            let phone = try Self.listed(shop, peer.id)
            #expect(await shop.phoneRole(phone) == role)
            #expect(shop.mayGrantCancel(on: phone, role: role) == (role == "manager"), "\(role)")
        }
        #expect(!shop.mayGrantCancel(on: try Self.listed(shop, mgr.id), role: nil), "not before the role is read")
        #expect(await !shop.setPhoneCancel(op.id, on: true), "an operator phone is refused")
        #expect(await !shop.setPhoneCancel(viewer.id, on: true), "a viewer phone is refused")
        #expect(await shop.setPhoneCancel(mgr.id, on: true))
        #expect(devices.rulesRecord(mgr.id)?["grants"] == "orders:cancel")
        #expect(PhoneCancelGrantRow.ticked(try Self.listed(shop, mgr.id)), "the list reads it ticked")
        #expect(await shop.setPhoneCancel(mgr.id, on: false))
        #expect(devices.rulesRecord(mgr.id)?["grants"] == nil)
        #expect(!PhoneCancelGrantRow.ticked(try Self.listed(shop, mgr.id)))

        // With the staff lock off, whoever is here is the owner (as everywhere).
        let open = await OperatorLockTests.shop(on: false)
        open.lanDevicesForTests = devices
        open.refreshPairedPhones()
        #expect(open.mayGrantCancel(on: try Self.listed(open, mgr.id), role: "manager"))
    }

    @Test("the tick writes through LanDevices.setGrant and nothing else")
    func writesOnlyThroughSetGrant() throws {
        let files = try Self.sources()
        let callers = files.filter { $0.name != "LanDevices.swift" && $0.text.contains(".setGrant(") }.map(\.name)
        #expect(callers == ["Shop+PhoneRoles.swift"], "one caller: Shop.setPhoneCancel")
        let writers = files.filter { $0.name != "LanDevices.swift" && $0.text.contains(".grants = ") }.map(\.name)
        #expect(writers.isEmpty, "nothing else writes a phone's grants")
        let shop = try #require(files.first { $0.name == "Shop+PhoneRoles.swift" }?.text)
        #expect(shop.contains("let ok = lanDeviceStore.setGrant(id, Self.cancelGrant, on: on)"))
        let view = try #require(files.first { $0.name == "PhonePairingViews.swift" }?.text)
        #expect(view.contains("await shop.setPhoneCancel(phone.id, on: on)"))
        #expect(view.contains("if shop.mayGrantCancel(on: phone, role: roles[phone.id]) {"), "shown only where the Shop says")
        #expect(!view.contains("setGrant"), "the screen never reaches the store")
        #expect(Shop.cancelGrant == LanDevices.phoneGrants.first && LanDevices.phoneGrants.count == 1)
    }

    @Test("a change of role unticks it on the screen: demoted, the row is gone; promoted again, it is there unticked")
    func roleChangeUnticks() async throws {
        let shop = await OperatorLockTests.shop()
        let devices = LanDevices.inMemory()
        shop.lanDevicesForTests = devices
        let mgr = try PhoneRolesTests.codePaired(devices, role: "manager")
        shop.lockNow()
        #expect(await shop.signIn("OP-o", pin: "1111") == .ok)
        shop.refreshPairedPhones()
        #expect(await shop.setPhoneCancel(mgr.id, on: true))
        #expect(PhoneCancelGrantRow.ticked(try Self.listed(shop, mgr.id)))

        #expect(await shop.setPhoneRole(mgr.id, "operator") == nil)
        var phone = try Self.listed(shop, mgr.id)
        #expect(!PhoneCancelGrantRow.ticked(phone), "the list was refreshed from the store, which cleared it")
        #expect(!shop.mayGrantCancel(on: phone, role: await shop.phoneRole(phone)), "an operator's row shows no tick")

        #expect(await shop.setPhoneRole(mgr.id, "manager") == nil)
        phone = try Self.listed(shop, mgr.id)
        #expect(shop.mayGrantCancel(on: phone, role: await shop.phoneRole(phone)))
        #expect(!PhoneCancelGrantRow.ticked(phone), "promoted again, unticked until the owner ticks it")
        #expect(devices.rulesRecord(mgr.id)?["grants"] == nil)
    }

    @Test("its words are the desktop's (#3410), in every language, as the frames say them")
    func words() async throws {
        let engine = OperatorLockTests.sharedEngine
        for lang in Words.supported.sorted() {
            let w = Words()
            await w.load(lang, engine: engine)
            for key in ["pp.grant_cancel", "pp.grant_cancel_hint", "pp.grant_failed"] {
                #expect(w.callIt(key) != key, "\(lang) \(key)")
            }
        }
        for (lang, title) in [("en", "May cancel jobs"), ("ar", "يمكنه إلغاء الطلبات")] {
            let w = Words()
            await w.load(lang, engine: engine)
            #expect(w.callIt("pp.grant_cancel") == title)
        }
        let view = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/PhonePairingViews.swift"), encoding: .utf8)
        #expect(!view.contains("mac.phones_may_cancel"), "one wording with the desktop")
    }
}

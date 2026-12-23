import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "BED IS CLEAR" IS SAID OF A PRINTER, NOT OF A RECORD (Dec 23). Idle A, said
/// clear, then the record becomes idle B: what this Mac heard from A must not let
/// a phone start a print on B, and an edit made here takes the stamp itself.
///
/// No printer is asked: every reading here is made up.
@MainActor
@Suite(.serialized)
struct BedClearOtherPrinterTests {
    typealias T = LanPhonePrinterSendTests

    static func row(host: String, cleared: Date?, model: String? = nil) -> [String: JSONValue] {
        var m: [String: JSONValue] = ["id": .string("BED1"), "name": .string("P"),
                                      "printerApi": .object(["type": .string("octoprint"), "host": .string(host)])]
        if let cleared { m["bedClearedAt"] = .string(StoreWriter.iso(cleared)) }
        if let model { m["printerModelName"] = .string(model); m["printerModel"] = .string(model) }
        return m
    }

    @Test("idle A becomes idle B: refused until somebody looks at B, though an older app kept the stamp")
    func memory() async throws {
        let shop = await T.sampleShop()
        let now = Date()
        let idle = try PhoneStartBedTests.said("Operational")
        let a = Self.row(host: "192.0.2.10", cleared: now.addingTimeInterval(-50))
        let b = Self.row(host: "192.0.2.20", cleared: now.addingTimeInterval(-50))
        let machineA = try MachineLifeTests.machine(a), machineB = try MachineLifeTests.machine(b)
        shop.machines = [machineA]
        await shop.printers.record(machineA, idle, shop: shop, now: now.addingTimeInterval(-60))
        await shop.printers.record(machineA, idle, shop: shop, now: now.addingTimeInterval(-40))
        #expect(shop.phoneStartGate(a, id: "BED1", now: now) == nil, "A itself may start")

        // Not heard yet: A's reading says nothing about B.
        shop.machines = [machineB]
        #expect(shop.phoneStartGate(b, id: "BED1", now: now) == "not-idle")
        #expect(shop.printers.readings["BED1"] == nil)
        // An answer of A that was on its way is not B's.
        await shop.printers.record(machineA, idle, shop: shop, now: now.addingTimeInterval(-35))
        #expect(shop.printers.readings["BED1"] == nil)
        // B, idle: heard after the stamp.
        await shop.printers.record(machineB, idle, shop: shop, now: now.addingTimeInterval(-30))
        #expect(shop.phoneStartGate(b, id: "BED1", now: now) == "bed-not-clear")
        let looked = Self.row(host: "192.0.2.20", cleared: now.addingTimeInterval(-5))
        #expect(shop.phoneStartGate(looked, id: "BED1", now: now) == nil)
    }

    @Test("a name, or a serial learnt, is the same printer: its readings stay")
    func samePrinter() async throws {
        let shop = await T.sampleShop()
        let now = Date()
        var row = Self.row(host: "192.0.2.10", cleared: now.addingTimeInterval(-5))
        let first = try MachineLifeTests.machine(row)
        shop.machines = [first]
        await shop.printers.record(first, try PhoneStartBedTests.said("Operational"), shop: shop, now: now.addingTimeInterval(-20))
        row["name"] = .string("Left one")
        row["printerApi"] = .object(["type": .string("octoprint"), "host": .string("192.0.2.10"), "serial": .string("S1")])
        shop.machines = [try MachineLifeTests.machine(row)]
        #expect(shop.phoneStartGate(row, id: "BED1", now: now) == nil)
        #expect(shop.printers.readings["BED1"] != nil)
    }

    @Test("saved here: a new address or another model takes the stamp, a new name does not")
    func saved() async throws {
        let shop = await T.sampleShop()
        let engine = try #require(shop.engine)
        let stored = Self.row(host: "192.0.2.10", cleared: Date(), model: "Old model")
        let sheet = MachineSheet.Form.opening(try MachineLifeTests.machine(stored), kind: "fdm")
        func save(_ change: (inout MachineSheet.Form) -> Void, catalogId: String? = nil) async throws -> [String: JSONValue] {
            var form = sheet
            change(&form)
            var root: [String: JSONValue] = ["machines": .array([.object(stored)])]
            _ = try await Shop.writeMachine(into: &root, input: form.input(), id: "BED1", catalogId: catalogId,
                                            opened: sheet.input(), engine: engine, newId: "NEW")
            return try #require(MachineTests.rows(root).first)
        }
        let named = try await save { $0.name = "Left one" }
        #expect(named["name"] == .string("Left one"))
        #expect(named["bedClearedAt"] == stored["bedClearedAt"])
        let moved = try await save { $0.apiHost = "192.0.2.20" }
        #expect(MachineTests.object(moved["printerApi"])["host"] == .string("192.0.2.20"))
        #expect(moved["bedClearedAt"] == nil)
        let other = try await save({ _ in }, catalogId: "snapmaker-u1")
        #expect(other["printerModelName"] != stored["printerModelName"])
        #expect(other["bedClearedAt"] == nil)
    }

    @Test("a printer found at a new address and accepted is asked about again")
    func relocated() throws {
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+Printers.swift" }?.text)
        let door = try #require(src.range(of: "func applyRelocation("))
        #expect(src[door.lowerBound...].prefix(2200).contains("MachineIdentity.keepBedClear(was: m, next: &next)"))
    }
}

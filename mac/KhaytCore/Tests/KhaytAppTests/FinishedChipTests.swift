import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// A printer that finished is not "Printing" in its card's header (Dec 8, Baby U1).
///
/// The header chip is `Shop.machineChips`, from the shared rule
/// (`lib/printer-activity.js` chip) over `PrinterWatch.statusCache`; the card's
/// RIGHT NOW is `PrinterWatch.stateWord` over the same reading. Klipper keeps
/// `complete` at 100% until the next print, and the chip read any progress as
/// printing, so the two halves of one card disagreed for hours. This drives the
/// path the sweep takes: a Moonraker reply, read by the Mac's own reader, made
/// into the cache entry, handed to the chip rule.
@MainActor
struct FinishedChipTests {
    private func reply(_ state: String, progress: Double, layer: Int) -> [String: JSONValue] {
        ["result": .object(["status": .object([
            "print_stats": .object([
                "state": .string(state), "filename": .string("Going Merry_Trees_PLA_1h17m.gcode"),
                "print_duration": .number(4929), "message": .string(""),
                "info": .object(["current_layer": .number(Double(layer)), "total_layer": .number(123)]),
            ]),
            "virtual_sdcard": .object(["progress": .number(progress)]),
        ])])]
    }

    @Test("printing → complete: the chip goes from printing to idle, and RIGHT NOW's word agrees")
    func printingThenComplete() async throws {
        let engine = OperatorLockTests.sharedEngine
        let machine: JSONValue = .object(["id": .string("MCH-baby"), "name": .string("Baby U1"),
                                          "printerApi": .object(["type": .string("moonraker")])])
        var seen: [String] = []
        for (state, progress, layer) in [("printing", 0.99, 122), ("complete", 1.0, 123)] {
            let status = try await engine.moonrakerStatus(reply(state, progress: progress, layer: layer),
                                                          hot: nil, hotName: nil)
            #expect(status.state == state)
            let cache = ["MCH-baby": JSONValue.object(PrinterWatch.cacheEntry(status, at: Date()))]
            let chips = try await engine.machineChips(machines: [machine], cache: cache)
            seen.append(chips["MCH-baby"]?.rawValue ?? "none")
        }
        #expect(seen == ["printing", "idle"], "the header chip, poll by poll")
        // The card's two halves say the same word for the same reading: the
        // header chip's, and RIGHT NOW's.
        let shop = await OperatorLockTests.shop(on: false)
        let words = shop.words
        #expect(MachineStateChip.word(.idle, words) == PrinterWatch.stateWord("complete", words))
        #expect(MachineStateChip.word(.printing, words) == PrinterWatch.stateWord("printing", words))
    }

    @Test("a finished print is idle on the chip whatever progress it still reports; printing stays printing")
    func finishedWords() async throws {
        let engine = OperatorLockTests.sharedEngine
        var machines: [JSONValue] = []
        var cache: [String: JSONValue] = [:]
        let cases: [(String, Double, KhaytEngine.MachineChip)] = [
            ("complete", 100, .idle), ("cancelled", 40, .idle), ("FINISHED", 100, .idle), ("stopped", 40, .idle),
            ("printing", 40, .printing), ("paused", 40, .paused),
        ]
        for (i, c) in cases.enumerated() {
            machines.append(.object(["id": .string("M\(i)"), "printerApi": .object(["type": .string("moonraker")])]))
            cache["M\(i)"] = .object(["state": .string(c.0), "progress": .number(c.1)])
        }
        let chips = try await engine.machineChips(machines: machines, cache: cache)
        for (i, c) in cases.enumerated() {
            #expect(chips["M\(i)"] == c.2, Comment(rawValue: "\(c.0) at \(c.1)%"))
        }
    }
}

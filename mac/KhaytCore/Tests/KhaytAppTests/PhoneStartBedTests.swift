import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// THE BED A PHONE STARTS ONTO (the beta.48 review's HIGH, Dec 22): a print the
/// book does not know (the printer card, a slicer, the touchscreen) leaves a part
/// on the bed, and a printer that goes back to idle afterwards said nothing. The
/// gate now asks when the PRINTER last changed. And a relayed Resume or Stop
/// that comes late is not run on what the printer does now (M1).
///
/// No printer is asked: every reading here is made up.
@MainActor
@Suite(.serialized)
struct PhoneStartBedTests {
    typealias T = LanPhonePrinterSendTests

    static func said(_ state: String, progress: Int = 0) throws -> PrinterWatch.Heard {
        .status(try JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(
            #"{"state":"\#(state)","progress":\#(progress),"filename":"","type":"octoprint"}"#.utf8)))
    }
    /// A machine in no book and with no address: a print's end on it asks no camera.
    static func loose() throws -> Machine {
        try MjpegStreamTests.machine(#"{"id":"LOOSE1","name":"P","printerApi":{"type":"octoprint"}}"#)
    }
    static func ms(_ d: Date) -> JSONValue { .number(d.timeIntervalSince1970 * 1000) }
    static let t0 = Date(timeIntervalSince1970: 1_797_760_000)

    // MARK: - The rule

    @Test("idle again after a print the book never heard of: the clear must come after the change")
    func ruleReadsThePrintersChange() {
        func gate(cleared: Date?, changed: Date?, ownBed: Bool = false) -> String? {
            var m: [String: JSONValue] = ["id": .string("M1")]
            if let cleared { m["bedClearedAt"] = .string(StoreWriter.iso(cleared)) }
            if ownBed { m["clearsOwnBed"] = .bool(true) }
            var live: [String: JSONValue] = ["state": .string("Operational")]
            if let changed { live["lastActivityAt"] = Self.ms(changed) }
            return PhonePrinterSend.startGate(machine: m, live: live, lastFinishedByMachine: [:])
        }
        let nine = Self.t0, eleven = Self.t0.addingTimeInterval(7200)
        #expect(gate(cleared: nine, changed: eleven) == "bed-not-clear", "the review's steps: cleared 09:00, printed until 11:00")
        #expect(gate(cleared: eleven, changed: eleven) == "bed-not-clear", "the same moment is not after")
        #expect(gate(cleared: eleven, changed: nine) == nil)
        #expect(gate(cleared: nil, changed: nine) == "bed-unknown")
        #expect(gate(cleared: nine, changed: eleven, ownBed: true) == nil)
        #expect(gate(cleared: nine, changed: nil) == "bed-not-clear", "no known time of change is not known to be clear")
    }

    // MARK: - What this Mac keeps

    @Test("the time a printer last changed: its first answer, each new state, progress under idle, and a silence")
    func changesAreKept() async throws {
        let shop = await T.sampleShop()
        let m = try Self.loose()
        func hear(_ h: PrinterWatch.Heard, _ s: TimeInterval) async {
            await shop.printers.record(m, h, shop: shop, now: Self.t0.addingTimeInterval(s))
        }
        func bed() -> TimeInterval? { shop.printers.bedChangedAt(m.id).map { $0.timeIntervalSince(Self.t0) } }
        func change() -> TimeInterval? { shop.printers.lastChangedAt(m.id).map { $0.timeIntervalSince(Self.t0) } }

        #expect(bed() == nil, "never heard")
        await hear(try Self.said("Operational"), 0)
        #expect(bed() == 0, "the first answer after a start of the app is a change")
        await hear(try Self.said("Operational"), 10)
        #expect(bed() == 0, "idle and still idle is not")
        await hear(try Self.said("Printing", progress: 1), 20)
        await hear(try Self.said("Printing", progress: 50), 30)
        #expect(change() == 20, "progress is not a change of what it is doing")
        await hear(try Self.said("Operational", progress: 50), 40)
        #expect(change() == 40)
        #expect(bed() == 40)
        // Climbing under an idle word: something is printing.
        await hear(try Self.said("Operational", progress: 60), 50)
        #expect(bed() == 50)
        #expect(change() == 40)
        // One missed answer is a hiccup; a silence long enough for a print is a change.
        await hear(.problem("no answer", code: "unreachable", http: nil), 60)
        await hear(try Self.said("Operational", progress: 60), 70)
        #expect(bed() == 50)
        await hear(try Self.said("Operational", progress: 60), 70 + 91)
        #expect(bed() == 161, "asleep or unreachable: a whole print fits in it")
        #expect(change() == 161)
        // This Mac's own long upload holds the poll back: not a silence.
        shop.printers.talkBegan(m.id, at: Self.t0.addingTimeInterval(170))
        shop.printers.talkEnded(m.id, at: Self.t0.addingTimeInterval(400))
        await hear(try Self.said("Operational", progress: 60), 410)
        #expect(bed() == 161)
        // A silence before the upload still is one.
        shop.printers.talkBegan(m.id, at: Self.t0.addingTimeInterval(600))
        #expect(bed() == 600)
        // Finished, cleared, then idle: nothing reached the bed (R1), though it is a change.
        await hear(try Self.said("Printing", progress: 99), 610)
        await hear(try Self.said("FINISHED", progress: 100), 620)
        #expect(bed() == 620)
        await hear(try Self.said("IDLE", progress: 0), 630)
        #expect(bed() == 620)
        #expect(change() == 630)
        await hear(try Self.said("Printing", progress: 0), 640)
        #expect(bed() == 640)
        await hear(try Self.said("IDLE", progress: 0), 650)
        #expect(bed() == 650, "a print that ended without saying finished")
        await hear(try Self.said("Printing", progress: 5), 660)
        await hear(try Self.said("Error", progress: 5), 670)
        await hear(try Self.said("IDLE", progress: 0), 680)
        #expect(bed() == 670, "an error put right by hand")
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "PrinterWatch.swift" }?.text)
        let door = try #require(src.range(of: "func commanding<"))
        #expect(src[door.lowerBound...].prefix(900).contains("talkBegan(machine.id)"))
    }

    @Test("the gate: a bed cleared before the printer last changed is refused, and so is a printer whose change is not known")
    func gateAsksThisMac() async throws {
        let shop = await T.sampleShop()
        // On no job in the book, so only the printer's own change is judged.
        let machine = try Self.loose()
        var row: [String: JSONValue] = ["id": .string(machine.id)]
        let now = Date()
        func clear(_ ago: TimeInterval) {
            row["bedClearedAt"] = .string(StoreWriter.iso(now.addingTimeInterval(-ago)))
        }
        let idle = try JSONDecoder().decode(KhaytEngine.PrinterStatus.self, from: Data(#"{"state":"idle","progress":0,"filename":"","type":"octoprint"}"#.utf8))
        clear(60)
        // A reading put there with no history: when it last changed is not known.
        shop.printers.setReadingForTesting(machine.id, .init(status: idle, problem: nil, at: now, lastGood: idle, lastOkAt: now))
        #expect(shop.phoneStartGate(row, id: machine.id, now: now) == "bed-not-clear")
        // Heard for the first time after the clear (the app just started): refused.
        shop.printers.forgetReadingForTesting(machine.id)
        await shop.printers.record(machine, .status(idle), shop: shop, now: now.addingTimeInterval(-30))
        #expect(shop.phoneStartGate(row, id: machine.id, now: now) == "bed-not-clear")
        // Said clear again since: allowed.
        clear(5)
        #expect(shop.phoneStartGate(row, id: machine.id, now: now) == nil)
        // One that clears its own bed needs nobody's word.
        clear(60)
        row["clearsOwnBed"] = .bool(true)
        #expect(shop.phoneStartGate(row, id: machine.id, now: now) == nil)
    }

    @Test("a clear from before a failure does not stand; one said at the error, or at finished, does", arguments: ["Error", "FINISHED"])
    func clearedAroundTheEnd(_ end: String) async throws {
        let shop = await T.sampleShop()
        let machine = try Self.loose()
        let now = Date()
        for (state, progress, ago) in [("Operational", 0, 80.0), ("Printing", 40, 60), (end, 40, 40), ("Operational", 0, 10)] {
            await shop.printers.record(machine, try Self.said(state, progress: progress), shop: shop, now: now.addingTimeInterval(-ago))
        }
        func gate(clearedAgo: TimeInterval) -> String? {
            shop.phoneStartGate(["id": .string(machine.id),
                                 "bedClearedAt": .string(StoreWriter.iso(now.addingTimeInterval(-clearedAgo)))],
                                id: machine.id, now: now)
        }
        #expect(gate(clearedAgo: 70) == "bed-not-clear", "before the print")
        #expect(gate(clearedAgo: 50) == "bed-not-clear", "while it printed: the part is still on the bed")
        #expect(gate(clearedAgo: 20) == nil, "after it ended, before the printer went idle")
        #expect(gate(clearedAgo: 5) == nil)
    }

    @Test("a phone's own Stop, then idle, still needs a new \"Bed is clear\": the 20 s is for a late Stop only, never for the bed")
    func phoneStopLeavesAPart() async throws {
        let shop = await T.sampleShop()
        let machine = try Self.loose()
        let now = Date()
        func row(clearedAgo: TimeInterval) -> [String: JSONValue] {
            ["id": .string(machine.id), "bedClearedAt": .string(StoreWriter.iso(now.addingTimeInterval(-clearedAgo)))]
        }
        await shop.printers.record(machine, try Self.said("Operational"), shop: shop, now: now.addingTimeInterval(-80))
        await shop.printers.record(machine, try Self.said("Printing", progress: 5), shop: shop, now: now.addingTimeInterval(-40))
        shop.printers.phoneCommandSent(machine.id, at: now.addingTimeInterval(-12))
        await shop.printers.record(machine, try Self.said("Operational", progress: 5), shop: shop, now: now.addingTimeInterval(-10))
        #expect(shop.phoneStartGate(row(clearedAgo: 60), id: machine.id, now: now) == "bed-not-clear")
        #expect(shop.phoneStartGate(row(clearedAgo: 11), id: machine.id, now: now) == "bed-not-clear", "said between the Stop and idle")
        #expect(shop.phoneStartGate(row(clearedAgo: 5), id: machine.id, now: now) == nil)
    }

    // MARK: - A relayed Resume or Stop that comes late (M1)

    @Test("a relayed Resume is stale after 40 s, or once the printer has changed since it was said")
    func lateResume() {
        typealias C = CloudPrinterCommands
        #expect(!C.controlIsStale(.resume, saidAgo: 40, changedAgo: 500))
        #expect(C.controlIsStale(.resume, saidAgo: 40.001, changedAgo: 500))
        #expect(C.controlIsStale(.resume, saidAgo: 30, changedAgo: 10), "somebody paused it, or a new print began")
        #expect(!C.controlIsStale(.resume, saidAgo: 10, changedAgo: 30))
        #expect(!C.controlIsStale(.resume, saidAgo: 30, changedAgo: 10, commandAgo: 15), "the change is our own Pause's")
        #expect(C.controlIsStale(.resume, saidAgo: 35, changedAgo: 10, commandAgo: 31), "too long after it to be its own")
        #expect(C.controlIsStale(.resume, saidAgo: 35, changedAgo: 20, commandAgo: 5), "the change came before the command")
        #expect(!C.controlIsStale(.resume, saidAgo: 30), "the printer did not answer: only the age applies")
        #expect(!C.controlIsStale(.pause, saidAgo: 100, changedAgo: 1, newPrintAgo: 1))
    }

    @Test("a relayed Stop is refused only after 60 s, or when a new print was seen to begin after the tap")
    func lateStop() {
        typealias C = CloudPrinterCommands
        #expect(!C.controlIsStale(.cancel, saidAgo: 60))
        #expect(C.controlIsStale(.cancel, saidAgo: 60.001))
        #expect(!C.controlIsStale(.cancel, saidAgo: 30, changedAgo: 1), "a silence, a pause or a resume does not refuse it")
        #expect(C.controlIsStale(.cancel, saidAgo: 30, newPrintAgo: 14.999))
        #expect(!C.controlIsStale(.cancel, saidAgo: 30, newPrintAgo: 15), "a phone a few seconds slow")
        #expect(C.controlIsStale(.cancel, saidAgo: 30, newPrintAgo: -3), "seen while the printer was being asked")
        #expect(!C.controlIsStale(.cancel, saidAgo: 30, newPrintAgo: 30))
        #expect(!C.controlIsStale(.cancel, saidAgo: 10, newPrintAgo: 30), "tapped for the new print")
        #expect(!C.controlIsStale(.cancel, saidAgo: -6, newPrintAgo: 5), "a phone whose clock runs ahead")
    }

    @Test("a new print: idle to printing, another file, or back to the start; never a pause, a blip or a gap")
    func newPrints() {
        func r(_ state: String, _ file: String = "", _ progress: Double = 0) -> PrinterNewPrint.Reading {
            .init(state: state, filename: file, progress: progress)
        }
        func began(_ a: PrinterNewPrint.Reading, _ b: PrinterNewPrint.Reading, _ gap: TimeInterval = 10) -> Bool {
            var p = PrinterNewPrint()
            _ = p.hear(a, at: Self.t0)
            return p.hear(b, at: Self.t0.addingTimeInterval(gap)) != nil
        }
        #expect(began(r("standby"), r("printing", "a.gcode")))
        #expect(began(r("complete", "a.gcode", 100), r("printing", "a.gcode", 0)))
        #expect(began(r("printing", "a.gcode", 60), r("printing", "b.gcode", 61)))
        #expect(began(r("printing", "a.gcode", 60), r("printing", "a.gcode", 1)))
        #expect(began(r("printing", "", 10), r("printing", "", 4)))
        #expect(!began(r("printing", "a.gcode", 9), r("printing", "a.gcode", 0)), "a small step back")
        var a = r("printing", "a.gcode", 60), b = r("printing", "a.gcode", 1)
        a.progressSource = "bytes"; b.progressSource = "layers"
        #expect(!began(a, b), "Moonraker counts it another way now")
        a.progressSource = "layers"
        #expect(began(a, b))
        b.type = "sdcp"
        #expect(!began(a, b), "a layer count")
        #expect(began(r("idle"), r("processing", "a.gcode")), "a Duet")
        #expect(!began(r("printing", "a.gcode", 60), r("printing", "", 61)), "a name dropped for a moment")
        #expect(!began(r("printing", "/usb/Bracket.gcode.3mf", 60), r("printing", "bracket.3mf", 61)), "one print, named two ways")
        #expect(!began(r("paused", "a.gcode", 60), r("printing", "a.gcode", 60)))
        #expect(!began(r("printing", "a.gcode", 60), r("paused", "a.gcode", 60)))
        #expect(!began(r("idle", "a.gcode", 60), r("printing", "a.gcode", 60)), "one stray idle")
        #expect(began(r("standby"), r("printing"), 90))
        #expect(!began(r("standby"), r("printing"), 90.001), "it may have run for hours")
        #expect(!began(r("standby"), r("a word nobody mapped")))
        #expect(!began(r("idle"), r("updating")) && !began(r("idle"), r("homing")), "busy, but no print")
        #expect(began(r("printing", "a.obj.gcode", 60), r("printing", "b.pwmx", 61)))
        #expect(!began(r("printing", "a.obj.gcode", 60), r("printing", "A.pwmx", 61)))
    }

    @Test("a new print through the words in between: dated from its first word, or from the end of our own send")
    func newPrintsInSteps() {
        /// Readings ten seconds apart; when a new print began, in seconds.
        func steps(_ words: [(String, String, Double)], every: TimeInterval = 10, talkEnded: TimeInterval? = nil) -> TimeInterval? {
            var p = PrinterNewPrint()
            var out: TimeInterval?
            for (i, w) in words.enumerated() {
                let at = Self.t0.addingTimeInterval(Double(i) * every)
                let talked = talkEnded.map { Self.t0.addingTimeInterval($0) }
                if let b = p.hear(.init(state: w.0, filename: w.1, progress: w.2), at: at, talkEnded: talked) {
                    out = b.timeIntervalSince(Self.t0)
                }
            }
            return out
        }
        #expect(steps([("idle", "", 0), ("preparing", "", 0), ("preparing", "", 0), ("printing", "", 0)]) == 10,
                "a Stop tapped at Preparing is for this print")
        #expect(steps([("paused", "a", 50), ("resuming", "a", 50), ("printing", "a", 50)]) == nil)
        #expect(steps([("idle", "", 0), ("updating", "", 0), ("printing", "", 0)]) == 20)
        #expect(steps([("printing", "a", 99), ("finishing", "a", 99), ("printing", "b", 0)]) == 20,
                "a Stop tapped at Finishing was for the print before")
        #expect(steps([("printing", "a", 50), ("error", "a", 50), ("printing", "a", 51)]) == nil)
        #expect(steps([("idle", "", 0), ("preparing", "", 0), ("printing", "", 0)], every: 91) == nil)
        #expect(steps([("idle", "", 0), ("preparing", "", 0), ("printing", "", 0)], talkEnded: 7) == 7)
    }

    @Test("a Mac that has just started, or has woken, lets the Stop through; a new print it saw does not")
    func whatRefusesAStop() async throws {
        let shop = await T.sampleShop()
        let m = try Self.loose()
        func hear(_ h: PrinterWatch.Heard, _ s: TimeInterval) async {
            await shop.printers.record(m, h, shop: shop, now: Self.t0.addingTimeInterval(s))
        }
        func seen() -> TimeInterval? { shop.printers.newPrintAt[m.id].map { $0.timeIntervalSince(Self.t0) } }
        await hear(try Self.said("Printing", progress: 40), 0)
        #expect(seen() == nil, "the first answer")
        await hear(try Self.said("Printing", progress: 45), 200)
        #expect(seen() == nil, "after a silence")
        await hear(try Self.said("Paused", progress: 45), 210)
        await hear(try Self.said("Printing", progress: 45), 220)
        #expect(seen() == nil, "paused and resumed")
        await hear(try Self.said("Operational", progress: 0), 230)
        await hear(.problem("no answer", code: "unreachable", http: nil), 240)
        await hear(try Self.said("Printing", progress: 1), 250)
        #expect(seen() == 250)
        // Started by this Mac: from the end of its own send, so a Stop tapped at once stops it.
        await hear(try Self.said("Operational", progress: 0), 260)
        shop.printers.talkBegan(m.id, at: Self.t0.addingTimeInterval(262))
        shop.printers.talkEnded(m.id, at: Self.t0.addingTimeInterval(500))
        await hear(try Self.said("Printing", progress: 0), 520)
        #expect(seen() == 500)
    }

    @Test("when it was said is the oldest of its stamps")
    func saidIsTheOldest() throws {
        let run = CloudPrinterCommands.commands(
            [try CloudPrinterCommandsTests.event("c1", verb: "stop", ago: 5, saidAgo: 80),
             try CloudPrinterCommandsTests.event("c2", verb: "pause", ago: 5, saidAgo: 80)],
            dek: CloudPrinterCommandsTests.dek, now: CloudPrinterCommandsTests.now, handled: [])
        #expect(run.map(\.id) == ["c1", "c2"], "both still inside the two minutes")
        let said = try #require(run.first?.said)
        #expect(abs(CloudPrinterCommandsTests.now.timeIntervalSince(said) - 80) < 1)
    }

    @Test("a Stop's age is the server's when it says; a Resume keeps the oldest, and one stamped ahead is late")
    func whoseClock() throws {
        typealias C = CloudPrinterCommandsTests
        func said(_ verb: String, ago: TimeInterval, received: TimeInterval?) throws -> TimeInterval? {
            CloudPrinterCommands.commands([try C.event("c", verb: verb, ago: ago, receivedAgo: received)],
                                          dek: C.dek, now: C.now, handled: []).first?.said
                .map { C.now.timeIntervalSince($0).rounded() }
        }
        #expect(try said("stop", ago: 100, received: 4) == 4, "a phone 96 s slow can still stop a print")
        #expect(try said("stop", ago: 100, received: nil) == 100)
        #expect(try said("resume", ago: 100, received: 4) == 100)
        #expect(try said("stop", ago: -20, received: nil) == -20)
        #expect(try said("resume", ago: -20, received: 4) == 4)
        #expect(try #require(try said("resume", ago: -20, received: nil)) > 1_000_000, "late")
        #expect(try said("resume", ago: -4, received: nil) == -4)
    }

    @Test("a late Stop is refused in words and reaches no printer; one for a printer this Mac does not have stays quiet")
    func lateStopAnswered() async throws {
        let shop = await T.sampleShop()
        // In memory, with no address: nothing here can reach a printer.
        shop.machines = [try MjpegStreamTests.machine(#"{"id":"PM1","name":"P","printerApi":{"type":"moonraker","host":"192.0.2.1"}}"#)]
        let now = Date()
        func stop(_ machine: String) -> CloudPrinterCommands.Command {
            var c = CloudPrinterCommands.Command(id: "s", machineId: machine, verb: .cancel)
            c.said = now.addingTimeInterval(-90)
            return c
        }
        let late = await CloudPrinterCommands.answer(stop("PM1"), shop: shop, now: now)
        #expect(late == CloudPrinterCommands.late(.cancel, shop.words))
        #expect(late?["reason"] == .string("refused") && late?["why"] == .string("stale"))
        #expect(late?["message"] == .string(shop.words.callIt("mac.relay_stop_late")))
        #expect(shop.printers.phoneCommandedAt["PM1"] == nil, "nothing was sent")
        let other = await CloudPrinterCommands.answer(stop("NOPE"), shop: shop, now: now)
        #expect(other == nil)
        // In time, but the printer (an address nobody has) does not answer: not resumed.
        var resume = CloudPrinterCommands.Command(id: "r", machineId: "PM1", verb: .resume)
        resume.said = now
        let unheard = await CloudPrinterCommands.answer(resume, shop: shop, now: now)
        #expect(unheard?["ok"] == .bool(false) && unheard?["reason"] == .string("refused"))
        #expect(shop.printers.phoneCommandedAt["PM1"] == nil, "nothing was sent")
        // The same silence lets a Stop through.
        var inTime = stop("PM1")
        inTime.said = now
        #expect(await CloudPrinterCommands.lateControl(inTime, .cancel, shop: shop, now: now) == nil)
        // Asked before the command goes.
        let src = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "CloudPrinterCommands.swift" }?.text)
        #expect(src.contains("late: { at in await Self.lateControl(command, verb, shop: shop, now: at) }"))
        let door = try #require(try SendPathsAreCheckedTests.sources().first { $0.name == "Shop+PhoneStops.swift" }?.text)
        let asked = try #require(door.range(of: "if let refused = await relayed.late("))
        let sent = try #require(door.range(of: "try await PrinterControl.send("))
        #expect(asked.lowerBound < sent.lowerBound)
    }
}

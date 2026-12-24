import Foundation

/// May this file be sent to this printer, and started there? `lib/send-checks.js
/// sendRule`, over the findings the shared checks gave (Dev Hub, Dec 22 2026): a file
/// made for another printer runs that printer's start G-code. Off the Mac's window it
/// is not even left on the printer, where somebody could start it later.
/// `test/fixtures/send-rule-vectors.json` holds both.
public enum SendRule {
    public enum Route: String, Sendable, CaseIterable {
        /// A paired phone, on the Wi-Fi or through Khayt Cloud.
        case phone
        /// Anything with nobody looking.
        case auto
        /// G-code Khayt has just sliced, whoever asked.
        case ownSlice = "own-slice"
        /// A file the person picked, in the computer's own window.
        case window
    }

    /// What was found in the file.
    public struct File: Sendable, Equatable {
        public let name: String
        /// Only when its CONTENTS were read: a .bgcode nobody opened is never "no problems found".
        public let read: Bool
        /// Every name it gives its printer: model, then preset.
        public let printerNames: [String]
        /// A .3mf only: whether there is G-code in it.
        public let sliced: Bool?
        /// Whose machine code it carries when that is certainly not the printer it names:
        /// converted and sliced by an older Khayt (`StartCode`).
        public let carries: String?
        /// What is wrong with how it starts, or nil.
        public let startCode: FileStart?
        public init(name: String, read: Bool, printerNames: [String] = [], sliced: Bool? = nil, carries: String? = nil, startCode: FileStart? = nil) {
            self.name = name; self.read = read; self.printerNames = printerNames; self.sliced = sliced; self.carries = carries
            self.startCode = startCode
        }
    }

    public struct Answer: Sendable, Equatable {
        public let send: Bool
        /// Whether it may be STARTED, as far as the file goes: the printer and its bed are
        /// the start gate's question, asked as well.
        public let start: Bool
        /// The window: start needs a tick made after the warning is shown, or, for a file
        /// nobody read, after being told so.
        public let askStart: Bool
        /// Nil when the contents were not read, so nobody reads it as checked.
        public let findings: [KhaytEngine.SendFinding]?
        public let blocked: [KhaytEngine.SendFinding]
    }

    /// `found`: what the shared checks said, with nothing said about contents nobody read.
    /// `seen`: in the window, start was ticked AFTER the warning was shown.
    /// `sure`: own slice only: the text shown beside the tick "this file is for <printer>"
    /// before the slice; nil when it was not ticked. It answers for a result that names no
    /// printer, or exactly the ones shown; never for one that could not be read.
    public static func decide(route: Route, seen: Bool = false, sure: [String]? = nil, file: File, machine: JSONValue?,
                              found: [KhaytEngine.SendFinding]) -> Answer {
        let project = PhonePrinterSend.kindOf(file.name) == "3mf"
        let strict = route != .window
        let other = "sliced-for-other"
        var out = found
        var verdict: PrinterIdentity.Verdict = file.read ? PrinterIdentity.verdict(file: file.printerNames, machineRow: machine) : .unknown
        if file.read, let whose = file.carries {
            // Its header names the right printer; its commands are another's.
            verdict = .other
            out.removeAll { $0.code == other }
            out.append(.init(code: other, severity: "warn", slot: nil, want: nil, have: nil, model: whose, bed: nil, over: nil))
        }
        if route == .ownSlice, file.read, verdict == .unknown,
           PrinterIdentity.tickCovers(sure, file.printerNames, machineRow: machine) { verdict = .same }
        if strict, verdict != .same {
            // The names match but the file's bed is the larger: a warning everywhere. Slicers
            // give some printers a larger bed than the catalogue does.
            out = out.map { $0.code == other ? $0.with(severity: "block") : $0 }
        }
        func add(_ code: String, _ severity: String) {
            out.append(.init(code: code, severity: severity, slot: nil, want: nil, have: nil, model: nil, bed: nil, over: nil))
        }
        let typed = out.contains { $0.code == "type-unsupported" }
        // A project sent as it is: the printer starts whatever is inside, so off the
        // window it must be SHOWN to be sliced, and for this model.
        let proven = !project || (file.read && file.sliced == true)
        if project, !typed, !proven, strict || file.sliced == false || !file.name.lowercased().hasSuffix(".gcode.3mf") {
            add("not-sliced", "block")
        }
        if file.read, proven, verdict == .unknown, !typed, !out.contains(where: { $0.code == other }) {
            add("not-checked", route == .ownSlice || (project && strict) ? "block" : "info")
        }
        // Its start code, whoever made the file, on every route: no tick answers it. The basic ones are
        // wrong for a Bambu Lab alone; PrusaSlicer writes the bare one for a shop's own simple printer too,
        // so a file that names its printer passes with it.
        if file.read, let start = file.startCode {
            let wrong = switch start {
            case .none: true
            case .bare: PrinterIdentity.isBambu(machineRow: machine) && file.printerNames.allSatisfy(PrinterIdentity.blank)
            case .generic: PrinterIdentity.isBambu(machineRow: machine)
            }
            if wrong {
                out.append(.init(code: "no-start-code", severity: "block", slot: nil, want: nil, have: nil, model: nil, bed: nil, over: nil,
                                 start: start.rawValue))
            }
        }
        // Khayt's own slice is always readable G-code: unread is a failure, not a pass.
        if route == .ownSlice, !file.read { add("not-checked", "block") }

        let rank = ["block": 0, "warn": 1, "info": 2]
        out = out.enumerated().sorted {
            let a = rank[$0.element.severity] ?? 3, b = rank[$1.element.severity] ?? 3
            return a == b ? $0.offset < $1.offset : a < b
        }.map(\.element)
        let blocked = out.filter(\.blocks)
        let send = blocked.isEmpty
        let askStart = !strict && send && (!file.read || out.contains { $0.code == other || $0.code == "not-checked" })
        return Answer(send: send, start: send && (strict ? verdict == .same : !askStart || seen), askStart: askStart,
                      findings: file.read ? out : nil, blocked: blocked)
    }

    public enum Before: Sendable, Equatable {
        case go
        /// The project is for another printer: its name for it.
        case convertFirst(String)
        /// Nobody can tell. `ask`: show the tick, with `says` beside it ("This file says: …";
        /// empty: it names no printer). False: nobody is there, or no tick could answer.
        case notChecked(ask: Bool, says: [String])
    }

    /// Before Khayt slices a project: sliced as it stands, another printer's project comes
    /// out as that printer's G-code. `names`: what it calls its printer; empty when it does
    /// not say or could not be read; nil for a model with no slicer settings at all, sliced
    /// with this printer's own. No tick answers `convertFirst`.
    /// `sure`: the `says` that was shown when the shop ticked, for this file and printer.
    public static func beforeSlice(_ names: [String]?, machine: JSONValue?, route: Route, sure: [String]? = nil) -> Before {
        guard let names else { return .go }
        let said = names.filter { !PrinterIdentity.blank($0) }
        switch PrinterIdentity.verdict(file: said, machineRow: machine) {
        case .same: return .go
        case .other: return .convertFirst(said.first ?? "")
        case .unknown:
            let ask = route == .window && PrinterIdentity.tickCovers(said, said, machineRow: machine)
            // All of what it says was shown: a project changed since is asked about again.
            if ask, let sure, sure.filter({ !PrinterIdentity.blank($0) }).count == said.count,
               PrinterIdentity.tickCovers(sure, said, machineRow: machine) { return .go }
            return .notChecked(ask: ask, says: said)
        }
    }
}

extension PrinterIdentity {
    /// The verdict for a machine as the book has it.
    public static func verdict(file: [String], machineRow row: JSONValue?) -> Verdict {
        verdict(file: file, machine: models(ofMachine: row))
    }

    /// A Bambu Lab, by how Khayt talks to it or by its recorded model.
    static func isBambu(machineRow row: JSONValue?) -> Bool {
        if case .object(let o)? = row, case .object(let api)? = o["printerApi"], api["type"] == .string("bambu") { return true }
        return models(ofMachine: row).contains { $0.trimmingCharacters(in: .whitespaces).prefixMatch(of: /(?i)Bambu ?Lab\b/) != nil }
    }
}

extension KhaytEngine.SendFinding {
    /// Said beside a Start that is off for a file nobody could read.
    public static let notChecked = Self(code: "not-checked", severity: "info", slot: nil, want: nil, have: nil, model: nil, bed: nil, over: nil)
    func with(severity: String) -> Self {
        .init(code: code, severity: severity, slot: slot, want: want, have: have, model: model, bed: bed, over: over, start: start)
    }
}

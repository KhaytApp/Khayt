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
        public init(name: String, read: Bool, printerNames: [String] = [], sliced: Bool? = nil, carries: String? = nil) {
            self.name = name; self.read = read; self.printerNames = printerNames; self.sliced = sliced; self.carries = carries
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
    /// `sure`: own slice only: the shop ticked "this file is for <printer>" before the
    /// slice. It answers for a result that does not say, never for one that names another
    /// printer or could not be read.
    public static func decide(route: Route, seen: Bool = false, sure: Bool = false, file: File, verdict: PrinterIdentity.Verdict,
                              found: [KhaytEngine.SendFinding]) -> Answer {
        let project = PhonePrinterSend.kindOf(file.name) == "3mf"
        let strict = route != .window
        let other = "sliced-for-other"
        var out = found
        var verdict = file.read ? verdict : .unknown
        if file.read, let whose = file.carries {
            // Its header names the right printer; its commands are another's.
            verdict = .other
            out.removeAll { $0.code == other }
            out.append(.init(code: other, severity: "warn", slot: nil, want: nil, have: nil, model: whose, bed: nil, over: nil))
        }
        if route == .ownSlice, sure, file.read, verdict == .unknown { verdict = .same }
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
        /// Nobody can tell. `ask`: there is somebody to tick "this file is for <printer>".
        case notChecked(ask: Bool)
    }

    /// Before Khayt slices a project: sliced as it stands, another printer's project comes
    /// out as that printer's G-code. `names`: what it calls its printer; empty when it does
    /// not say or could not be read; nil for a model with no slicer settings at all, sliced
    /// with this printer's own. No tick answers `convertFirst`.
    public static func beforeSlice(_ names: [String]?, machine: JSONValue?, route: Route, sure: Bool = false) -> Before {
        guard let names else { return .go }
        let said = names.filter { !PrinterIdentity.blank($0) }
        switch PrinterIdentity.verdict(file: said, machineRow: machine) {
        case .same: return .go
        case .other: return .convertFirst(said.first ?? "")
        case .unknown: return route == .window && sure ? .go : .notChecked(ask: route == .window)
        }
    }
}

extension PrinterIdentity {
    /// The verdict for a machine as the book has it.
    public static func verdict(file: [String], machineRow row: JSONValue?) -> Verdict {
        verdict(file: file, machine: models(ofMachine: row))
    }
}

extension KhaytEngine.SendFinding {
    func with(severity: String) -> Self {
        .init(code: code, severity: severity, slot: slot, want: want, have: have, model: model, bed: bed, over: over)
    }
}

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
        public init(name: String, read: Bool, printerNames: [String] = [], sliced: Bool? = nil) {
            self.name = name; self.read = read; self.printerNames = printerNames; self.sliced = sliced
        }
    }

    public struct Answer: Sendable, Equatable {
        public let send: Bool
        /// Whether it may be STARTED, as far as the file goes: the printer and its bed are
        /// the start gate's question, asked as well.
        public let start: Bool
        /// The window: start needs a tick made after the warning is shown.
        public let askStart: Bool
        /// Nil when the contents were not read, so nobody reads it as checked.
        public let findings: [KhaytEngine.SendFinding]?
        public let blocked: [KhaytEngine.SendFinding]
    }

    /// `found`: what the shared checks said, with nothing said about contents nobody read.
    /// `seen`: in the window, start was ticked AFTER the warning was shown.
    public static func decide(route: Route, seen: Bool = false, file: File, verdict: PrinterIdentity.Verdict,
                              found: [KhaytEngine.SendFinding]) -> Answer {
        let project = PhonePrinterSend.kindOf(file.name) == "3mf"
        let strict = route != .window
        let verdict = file.read ? verdict : .unknown
        let other = "sliced-for-other"
        var out = found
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
        let askStart = !strict && send && out.contains { $0.code == other || $0.code == "not-checked" }
        return Answer(send: send, start: send && (strict ? verdict == .same : !askStart || seen), askStart: askStart,
                      findings: file.read ? out : nil, blocked: blocked)
    }

    /// Before Khayt slices a project: the printer it is for when that is another one
    /// ("convert first"), else nil. A name that cannot be compared goes on here; the Mac's
    /// own window asks about it (`ForeignPrinter`), and what comes out is judged anyway.
    public static func convertFirst(_ names: [String], machine: JSONValue?) -> String? {
        let said = names.filter { !PrinterIdentity.blank($0) }
        return PrinterIdentity.verdict(file: said, machineRow: machine) == .other ? said.first : nil
    }
}

extension PrinterIdentity {
    /// The verdict for a machine as the book has it.
    public static func verdict(file: [String], machineRow row: JSONValue?) -> Verdict {
        var name = ""
        if case .object(let o)? = row, case .string(let s)? = o["name"] { name = s }
        return verdict(file: file, machine: models(ofMachine: row), name: name)
    }
}

extension KhaytEngine.SendFinding {
    func with(severity: String) -> Self {
        .init(code: code, severity: severity, slot: slot, want: want, have: have, model: model, bed: bed, over: over)
    }
}

import Foundation

/// Whose start code is it? `lib/slicer-project.js startCodeProblem` (Dev Hub, Dec 22
/// 2026): a converted project says it is for the new printer and could still carry the
/// old one's start G-code and moves, or none. Told by CONTENT, never by the names in the
/// settings, which a converter writes. Only what is certainly another printer's counts.
/// `test/fixtures/start-code-vectors.json` holds both.
public enum StartCode {
    public enum Problem: String, Sendable, Equatable {
        /// It names its printer but has no start code: the command line would write a bare G28.
        case missing
        /// Its printer G-code is another printer's.
        case foreign
    }

    public static func problem(_ config: JSONValue?) -> Problem? {
        guard case .object(let c)? = config else { return nil }
        let model = text(c["printer_model"])
        var none = false
        if case .null = c["machine_start_gcode"] ?? .null { none = !model.isEmpty || !text(c["printer_settings_id"]).isEmpty }
        let missing: Problem? = none ? .missing : nil
        if model.isEmpty { return missing }   // a preset's name alone may be the shop's own word
        for (key, value) in c {
            let k = key.lowercased()
            guard k.hasSuffix("_gcode"), !k.hasPrefix("filament_") else { continue }
            if owner(of: code(value).replacing("\\n", with: "\n"), model: model) != nil { return .foreign }
        }
        return missing
    }

    /// The slicer's family by its program's name (`lib/slicers.js slicerFamily`).
    public enum Family: String, Sendable { case orca, prusa, other }
    public static func family(slicer path: String) -> Family {
        let base = path.replacing("\\", with: "/").split(separator: "/").last.map(String.init) ?? ""
        let stem = base.lowercased().replacing(/\.(exe|app|appimage)$/, with: "")
        if stem.contains("cura") { return .other }
        if ["orca", "bambu", "snapmaker", "qidi", "elegoo", "creality", "anycubic", "anker", "eufymake", "sovol"].contains(where: stem.contains) { return .orca }
        return ["prusa", "superslicer", "slic3r"].contains(where: stem.contains) ? .prusa : .other
    }

    /// The same, for the slicer about to get the project (main.js `projectStartCode`).
    /// PrusaSlicer passes over a Bambu or Orca project's settings and slices the shape with
    /// its bare defaults: "G28" for a start, whatever the printer. Not when the project has
    /// Prusa settings too (`prusa`), or the shop's own arguments load some.
    public static func problem(_ config: JSONValue?, slicer path: String, args: String, prusa: Bool) -> Problem? {
        switch family(slicer: path) {
        case .orca: return problem(config)
        case .prusa:
            guard case .object? = config, !prusa, !loads(args) else { return nil }
            return .missing
        case .other: return nil
        }
    }

    /// PrusaSlicer or its kin, given a model with no settings, and none in the shop's own
    /// arguments: it slices with its bare defaults, for no printer the shop has.
    public static func bareDefaults(slicer path: String, args: String, settings: Bool) -> Bool {
        family(slicer: path) == .prusa && !settings && !loads(args)
    }
    private static func loads(_ args: String) -> Bool { args.firstMatch(of: /--load(?![A-Za-z0-9_])/) != nil }

    /// Whether the prime tower in a finished slice PRINTS outside the bed the G-code itself
    /// names (`lib/slicer-project.js towerOffBed`): a project converted from a bigger printer
    /// can keep its place. Unknown bed or no tower: false.
    public static func towerOffBed(_ gcode: Data) -> Bool {
        let key = Data("; printable_area = ".utf8)
        guard let at = gcode.range(of: key) else { return false }
        let end = gcode[at.upperBound...].firstIndex(of: 10) ?? gcode.endIndex
        let points = String(decoding: gcode[at.upperBound..<end], as: UTF8.self).split(separator: ",").compactMap { p -> (Double, Double)? in
            let v = p.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "x", omittingEmptySubsequences: false).map { Double($0) }
            guard v.count == 2, let x = v[0], let y = v[1], x.isFinite, y.isFinite else { return nil }
            return (x, y)
        }
        guard points.count >= 3 else { return false }
        let xs = points.map(\.0), ys = points.map(\.1), slack = 0.5
        let x = (xs.min()! - slack)...(xs.max()! + slack), y = (ys.min()! - slack)...(ys.max()! + slack)
        for (mark, any) in [(";TYPE:Prime tower", ";TYPE:"), ("; FEATURE: Prime tower", "; FEATURE: ")] {
            let mark = Data(mark.utf8), any = Data(any.utf8)
            var from = gcode.startIndex
            while let hit = gcode[from...].range(of: mark) {
                let next = gcode[hit.upperBound...].range(of: any)?.lowerBound
                for line in gcode[hit.lowerBound..<(next ?? gcode.endIndex)].split(separator: 10) where printsOutside(line, x, y) { return true }
                guard let next else { break }
                from = next
            }
        }
        return false
    }

    /// "G1 X262 Y3 E1" outside the box. A wipe, or a travel to a dock beside the bed, prints nothing.
    private static func printsOutside(_ line: Data, _ x: ClosedRange<Double>, _ y: ClosedRange<Double>) -> Bool {
        let b = [UInt8](line.prefix { $0 != UInt8(ascii: ";") })
        guard b.count > 3, b[0] == UInt8(ascii: "G"), (UInt8(ascii: "1")...UInt8(ascii: "3")).contains(b[1]), b[2] == UInt8(ascii: " ") else { return false }
        func digit(_ i: Int) -> Bool { i < b.count && (48...57).contains(b[i]) }
        var at: (x: Double?, y: Double?, e: Double?) = (nil, nil, nil)
        var i = 3
        while i < b.count {
            let word = b[i]
            guard word == UInt8(ascii: "X") || word == UInt8(ascii: "Y") || word == UInt8(ascii: "E") else { i += 1; continue }
            var j = i + 1
            if j < b.count, b[j] == UInt8(ascii: "-") { j += 1 }
            while digit(j) { j += 1 }
            if j < b.count, b[j] == UInt8(ascii: "."), digit(j + 1) { j += 1; while digit(j) { j += 1 } }
            guard j > i + 1, let v = Double(String(decoding: b[(i + 1)..<j], as: UTF8.self)) else { i += 1; continue }
            if word == UInt8(ascii: "X") { at.x = v } else if word == UInt8(ascii: "Y") { at.y = v } else { at.e = v }
            i = j
        }
        guard let e = at.e, e > 0 else { return false }
        return at.x.map { !x.contains($0) } == true || at.y.map { !y.contains($0) } == true
    }

    /// Whose printer code `text` certainly is, when that is not `model`'s: "Bambu Lab A1".
    public static func owner(of text: String, model: String) -> String? {
        let bambu = model.wholeMatch(of: /(?i)Bambu Lab\s+(.*?)(?:\s+0\.\d+ nozzle)?/).map { String($0.output.1).uppercased() }
        let fits = bambu.map { Set([$0] + (shared[$0] ?? [])) }
        let snapmaker = model.lowercased().hasPrefix("snapmaker") && model.dropFirst(9).first?.isLetter != true
        var whose: String?
        text.enumerateLines { line, stop in
            // A file has tens of thousands of moves: only the lines that can say it are read.
            let s = line.drop { $0 == " " || $0 == "\t" }
            switch s.utf8.first {
            case UInt8(ascii: ";"):
                guard s.dropFirst().first(where: { $0 != " " && $0 != "\t" }) == "=", line.utf8.first == UInt8(ascii: ";"),
                      let m = s.prefixMatch(of: header) else { return }
                let name = String(m.output.1).uppercased()
                if let fits { if fits.contains(name) { return } }
                whose = "Bambu Lab " + (known[name] ?? name)
            case UInt8(ascii: "M"):
                if bambu == nil, s.prefixMatch(of: bambuCommand) != nil { whose = "Bambu Lab" }
            case UInt8(ascii: "S"), UInt8(ascii: "D"), UInt8(ascii: "R"):
                if !snapmaker, s.prefixMatch(of: u1Command) != nil { whose = "Snapmaker U1" }
            default: return
            }
            if whose != nil { stop = true }
        }
        return whose
    }

    /// A Bambu's name as its own G-code writes it: ";===== machine: P1S-0.4 =====", ";==== H2D 2026…".
    nonisolated(unsafe) static let header = /(?i);\s*=+\s*(?:machine:\s*)?(A1 mini|A1|A2L|P1P|P1S|P2S|P3C|X1C|X1E|X1|X2D|H2DP|H2D|H2S|H2C|H3C)(?![A-Za-z0-9])/
    /// Commands only Bambu firmware takes, with the arguments only Bambu writes (Raise3D has an M1002).
    nonisolated(unsafe) static let bambuCommand = /M1002\s+(?:gcode_claim_action|judge_flag|set_flag|set_gcode_claim_speed_level)|M971\s+S\d|M622\s+J\d|M620\s+S/
    /// Macros only the Snapmaker U1 has.
    nonisolated(unsafe) static let u1Command = /(?:SM_PRINT_\w+|DEFECT_DETECTION_START|ROUGHLY_CLEAN_NOZZLE\w*)(?!\w)/
    /// Names one Bambu's stock code carries for another that shares it.
    static let shared: [String: [String]] = ["P1P": ["P1S"], "X1 CARBON": ["X1", "X1C"], "X1": ["X1C"], "X1E": ["X1", "X1C"], "H2D PRO": ["H2DP", "H2D"]]
    static let known = ["A1 MINI": "A1 mini", "X1C": "X1 Carbon", "H2DP": "H2D Pro"]

    private static func text(_ v: JSONValue?) -> String {
        if case .string(let s)? = v { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
        return ""
    }
    private static func code(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .array(let a): return a.map(code).joined(separator: "\n")
        default: return ""
        }
    }
}

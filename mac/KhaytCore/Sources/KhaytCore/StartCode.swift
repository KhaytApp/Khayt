import Foundation

/// Whose start code is it? `lib/slicer-project.js startCodeProblem` (Dev Hub, Dec 22
/// 2026): a converted project says it is for the new printer and could still carry the
/// old one's start G-code and moves, or none. Told by CONTENT, never by the names in the
/// settings alone, which a converter writes. Only what is certainly another printer's counts.
/// `test/fixtures/start-code-vectors.json` holds both.
public enum StartCode {
    public enum Problem: String, Sendable, Equatable {
        /// A Bambu with two nozzles, with settings written for one (`listsWrong`).
        case lists
        /// It names its printer but has no start code: the command line would write a bare G28.
        /// For a Bambu Lab, a blank one too.
        case missing
        /// Some of its G-code, the filaments' too, is another printer's.
        case foreign
    }

    public static func problem(_ config: JSONValue?) -> Problem? {
        guard case .object(let c)? = config else { return nil }
        let model = text(c["printer_model"])
        if listsWrong(c) { return .lists }
        var none = false
        if case .null = c["machine_start_gcode"] ?? .null { none = !model.isEmpty || !text(c["printer_settings_id"]).isEmpty }
        // There but empty is the shop's own choice, except for a Bambu Lab: it would print without its
        // own start (Dec 24 2026). So it would with only the one all Bambu Labs share.
        else if (model.isEmpty ? text(c["printer_settings_id"]) : model).prefixMatch(of: /(?i)Bambu ?Lab\b/) != nil,
                FileStart.lines(c["machine_start_gcode"]).isEmpty || FileStart.isGeneric(c["machine_start_gcode"]) { none = true }
        let missing: Problem? = none ? .missing : nil
        if model.isEmpty { return missing }   // a preset's name alone may be the shop's own word
        let named = ["print_settings_id", "default_print_profile", "print_compatible_printers"]
            .map { code(c[$0] ?? .null).replacing("\n", with: " ") }.joined(separator: " ")
        for (key, value) in c where key.lowercased().hasSuffix("_gcode") {
            if owner(of: code(value).replacing("\\n", with: "\n"), model: model, named: named) != nil { return .foreign }
        }
        return missing
    }

    /// A project for a Bambu with more than one nozzle whose lists are too short for them: an older
    /// Khayt converted it from a printer with one (`nozzleListsWrong`). Bambu Studio's window throws
    /// its settings away; its command line slices it. One nozzle is never judged.
    static func listsWrong(_ c: [String: JSONValue]) -> Bool {
        guard case .string(let model)? = c["printer_model"], model.hasPrefix("Bambu Lab ") else { return false }
        func list(_ key: String) -> [JSONValue] { if case .array(let a)? = c[key] { return a }; return [] }
        let nozzles = list("nozzle_diameter").count, variants = list("extruder_variant_list").count
        let ids = Set(list("printer_extruder_id").map { String(describing: $0) }).count
        // By name, or, for a model nobody here knows, by its own lists. A long nozzle_diameter alone says nothing.
        guard model.prefixMatch(of: /Bambu Lab (?:H2D|H2C|X2D)(?![A-Za-z0-9_])/) != nil || (nozzles > 1 && (variants > 1 || ids > 1)),
              c.keys.contains(where: { $0.prefixMatch(of: /machine_|extruder_|printer_extruder_|nozzle_/) != nil }) else { return false }
        let n = max(nozzles, 2)
        return nozzles != n || variants != n || ids != n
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
    /// `lib/slicer-project.js foreignCode`, which answers yes or no. Also for a FINISHED file,
    /// given its start and end: a header can name the right printer over another's code.
    /// `named`: the names in the project's process settings; empty for a finished file.
    /// Nil too when no model is known.
    public static func owner(of text: String, model: String, named: String = "") -> String? {
        let model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        if model.isEmpty { return nil }
        let bambu = model.wholeMatch(of: /(?i)Bambu Lab\s+(.*?)(?:\s+0\.\d+ nozzle)?/).map { String($0.output.1).uppercased() }
        let fits = bambu.map { Set([$0] + (shared[$0] ?? [])) } ?? []
        let asked = marks.filter { !$0.fits(model) && $0.only(model) && ($0.named.map { named.firstMatch(of: $0) != nil } ?? true) }
        var whose: String?
        text.enumerateLines { line, stop in
            // A file has tens of thousands of moves: only the lines that can say it are read.
            if line.utf8.first == UInt8(ascii: ";") {
                guard line.utf8.dropFirst().first(where: { $0 != 32 && $0 != 9 }) == UInt8(ascii: "="), let m = line.prefixMatch(of: header) else { return }
                let name = String(m.output.1).uppercased()
                if fits.contains(name) { return }
                whose = "Bambu Lab " + (known[name] ?? name)
            } else {
                var s = line.drop { $0 == " " || $0 == "\t" }
                // After an {if …} of the slicer's, if there is one.
                if s.utf8.first == UInt8(ascii: "{"), let close = s.firstIndex(of: "}") {
                    s = s[s.index(after: close)...].drop { $0 == " " || $0 == "\t" }
                }
                guard let first = s.utf8.first.map({ $0 | 32 }), first != UInt8(ascii: "g") || farMove(s) else { return }
                whose = asked.first { $0.starts == first && s.prefixMatch(of: $0.code) != nil }?.whose
            }
            if whose != nil { stop = true }
        }
        return whose
    }

    /// Nearly every line is a move, and a pattern is slow: only "G… X-48…" and "G9111" are asked further.
    private static func farMove(_ s: Substring) -> Bool {
        let b = s.utf8.prefix(24)
        if b.dropFirst().first == UInt8(ascii: "9") { return true }
        let x = b.dropFirst(2).drop { $0 == 32 || $0 == 9 }.prefix(4)
        return x.count == 4 && x.first.map { $0 | 32 } == UInt8(ascii: "x") && x.dropFirst().elementsEqual("-48".utf8)
    }

    /// A Bambu's name as its own G-code writes it: ";===== machine: P1S-0.4 =====", ";==== H2D 2026…".
    nonisolated(unsafe) static let header = /(?i);\s*=+\s*(?:machine:\s*)?(A1 mini|A1|A2L|P1P|P1S|P2S|P3C|X1C|X1E|X1|X2D|H2DP|H2D|H2S|H2C|H3C)(?![A-Za-z0-9])/

    /// Commands and macros only some printers' firmware takes, checked against every stock preset
    /// of Bambu Studio, OrcaSlicer and Snapmaker Orca (`CODE_MARKS`).
    private struct Mark {
        /// The line's first letter, small.
        let starts: UInt8
        let code: Regex<Substring>
        let whose: String
        /// The printers it belongs to, by model.
        let fits: (String) -> Bool
        /// Asked of these printers alone.
        var only: (String) -> Bool = { _ in true }
        /// A name any Klipper shop may use: it counts only when the project's process is still
        /// named for a printer it belongs to.
        var named: Regex<Substring>?
    }
    /// Does the model start with one of `makes`, as a word?
    private static func make(_ makes: String...) -> (String) -> Bool {
        { model in
            makes.contains { make in
                guard model.lowercased().hasPrefix(make.lowercased()) else { return false }
                guard let next = model.dropFirst(make.count).unicodeScalars.first else { return true }
                return !(next.isASCII && (next.properties.isAlphabetic || next.properties.numericType != nil || next == "_"))
            }
        }
    }
    nonisolated(unsafe) private static let marks: [Mark] = [
        // The arguments too: Raise3D has an M1002 of its own.
        Mark(starts: UInt8(ascii: "m"), code: /(?i)(?:M1002\s+(?:gcode_claim_action|judge_flag|set_flag|set_gcode_claim_speed_level)|M971\s+S[0-9]|M622\s+J[0-9]|M620\s+S)/,
             whose: "Bambu Lab", fits: make("Bambu Lab")),
        Mark(starts: UInt8(ascii: "m"), code: /(?i)M142\s+P1(?![A-Za-z0-9_])/, whose: "Bambu Lab", fits: make("Bambu Lab", "Tiertime")),
        Mark(starts: UInt8(ascii: "m"), code: /(?i)M400\s+U1(?![A-Za-z0-9_])/, whose: "Bambu Lab", fits: { _ in false }, only: make("Snapmaker U1")),
        Mark(starts: UInt8(ascii: "g"), code: /(?i)G[01]\s+X-48(?:\.[0-9]+)?(?![A-Za-z0-9_])/, whose: "Bambu Lab A1",
             fits: { make("Bambu Lab A1")($0) && !$0.lowercased().hasPrefix("bambu lab a1 mini") }, only: make("Bambu Lab", "Snapmaker U1")),
        Mark(starts: UInt8(ascii: "s"), code: /(?i)SM_PRINT_[A-Za-z0-9_]+/, whose: "Snapmaker U1", fits: make("Snapmaker")),
        Mark(starts: UInt8(ascii: "d"), code: /(?i)DEFECT_DETECTION_START/, whose: "Snapmaker U1", fits: make("Snapmaker")),
        Mark(starts: UInt8(ascii: "r"), code: /(?i)ROUGHLY_CLEAN_NOZZLE/, whose: "Snapmaker U1", fits: make("Snapmaker")),
        Mark(starts: UInt8(ascii: "g"), code: /(?i)G9111(?![A-Za-z0-9_])/, whose: "Anycubic", fits: make("Anycubic")),
        Mark(starts: UInt8(ascii: "t"), code: /(?i)TOOL_CHANGE_START(?![A-Za-z0-9_])/, whose: "Qidi", fits: make("Qidi")),
        Mark(starts: UInt8(ascii: "d"), code: /(?i)(?:DISABLE_ALL_SENSOR|DISABLE_BOX_HEATER)(?![A-Za-z0-9_])/, whose: "Qidi", fits: make("Qidi")),
        Mark(starts: UInt8(ascii: "c"), code: /(?i)CLEAR_OOZE(?![A-Za-z0-9_])/, whose: "Qidi", fits: make("Qidi")),
        Mark(starts: UInt8(ascii: "s"), code: /(?i)START_PRINT\s+EXTRUDER_TEMP=/, whose: "Creality", fits: make("Creality", "Cubicon"),
             named: /(?i)(?:^|[^A-Za-z0-9_])Creality(?![A-Za-z0-9_])/),
    ]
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

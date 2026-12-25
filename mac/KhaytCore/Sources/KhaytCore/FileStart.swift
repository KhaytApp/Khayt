import Foundation

/// How a finished G-code STARTS, whoever made it: `lib/slicer-project.js fileStart` (Dev Hub,
/// Dec 24 2026). Without a start code the printer prints without heating or homing; with a
/// slicer's basic one, a Bambu Lab never gets its own. `SendRule` says what each means for a
/// printer. `test/fixtures/file-start-vectors.json` holds both.
public enum FileStart: String, Sendable, Equatable {
    /// Nothing before its first extrusion heats, homes or calls a macro. A command nobody here
    /// knows counts as a macro.
    case none
    /// Exactly what Bambu Studio writes with no printer chosen.
    case bare
    /// The start code every Bambu Lab profile inherits and each one replaces: of no Bambu Lab printer.
    case generic

    /// How much of a file's beginning is asked for: slicers put pictures before the first move.
    public static let headBytes = 1 << 20

    /// Nil: it has a start, or no extrusion was found and nothing can be said. `head`: the file
    /// from its beginning, as far as it was read. `rest`: its end too, where some slicers keep
    /// their settings.
    ///
    /// The settings the slicer repeats say it outright: blank, or the basic one, whatever else is in the
    /// file (a P1S file heats by the slicer's own lines, and has a command of the print settings there).
    public static func of(_ head: String, rest: String = "") -> FileStart? {
        // A byte-order mark is no part of the first line.
        let head = head.unicodeScalars.first == "\u{FEFF}" ? String(head.unicodeScalars.dropFirst()) : head
        let said = (repeated(in: head) ?? repeated(in: rest)).map(escapedLines)
        if said == genericLines { return .generic }
        return started(head) ?? (said == [] || said == bareLines ? .bare : nil)
    }

    private static func started(_ head: String) -> FileStart? {
        var e = 0.0, relative = false, homes = 0, starts = false, own = false, bare = false
        var last: [UInt8] = []
        for piece in Array(head.utf8).split(separator: 10) {
            let line = trimmed(piece)
            guard let first = line.first, first != semicolon else { continue }
            let said = withoutNumber(trimmed(line.prefix { $0 != semicolon }))
            if said.isEmpty { continue }
            let (cmd, args) = command(said)
            switch cmd {
            case "G1", "G2", "G3":
                if let amount = word("E", args) {
                    if relative ? amount > 0 : amount > e, word("X", args) != nil || word("Y", args) != nil {
                        return !starts ? FileStart.none : bare && !own && homes == 1 ? .bare : nil
                    }
                    if !relative { e = amount }
                }
                if last == bareHome, line.elementsEqual(bareLift) { bare = true }
            case "G92": if let at = word("E", args) { e = at }
            case "M82": relative = false
            case "M83": relative = true
            case "G28": starts = true; homes += 1
            // To 0 is switching off.
            case "M104", "M109", "M140", "M190": if word("S", args) != 0, word("R", args) != 0 { starts = true }
            default:
                if !plain.contains(cmd), !tool(cmd) { starts = true; own = true }
            }
            last = Array(line)
        }
        return nil
    }

    /// Is the start code Khayt put into the project the one the slicer worked with
    /// (`startCodeKept`)? It repeats its settings in the file, with the placeholders as they were.
    /// False when it shows another, or none. True when the project had none to compare.
    public static func kept(_ config: JSONValue?, gcode: Data) -> Bool {
        guard case .object(let c)? = config else { return true }
        let put = lines(c["machine_start_gcode"])
        if put.isEmpty { return true }
        let key = Data("; machine_start_gcode = ".utf8)
        var from = gcode.startIndex
        while let hit = gcode[from...].range(of: key) {
            if hit.lowerBound == gcode.startIndex || gcode[gcode.index(before: hit.lowerBound)] == 10 {
                let end = gcode[hit.upperBound...].firstIndex(of: 10) ?? gcode.endIndex
                return escapedLines(String(decoding: gcode[hit.upperBound..<end], as: UTF8.self)) == put
            }
            from = hit.upperBound
        }
        return false
    }

    /// Is this the start code all Bambu Labs share, and nothing else?
    static func isGeneric(_ code: JSONValue?) -> Bool { lines(code) == genericLines }

    // MARK: Start codes, line by line

    /// One way for all: "\\n" written out or real, each line trimmed, no blank ones.
    static func lines(_ v: JSONValue?) -> [String] {
        func text(_ v: JSONValue?) -> String {
            switch v {
            case .string(let s)?: s
            case .array(let a)?: a.map { text($0) }.joined(separator: "\n")
            default: ""
            }
        }
        return lines(text(v))
    }
    private static func lines(_ text: String) -> [String] {
        text.replacing("\\n", with: "\n").replacing("\r\n", with: "\n").split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    }
    /// The same in the settings a slicer repeats, on one line: quotes and backslashes are escaped there.
    private static func escapedLines(_ said: String) -> [String] {
        var s = Substring(said)
        while s.last == "\r" || s.last == "\r\n" { s = s.dropLast() }
        if s.count > 1, s.first == "\"", s.last == "\"" { s = s.dropFirst().dropLast() }
        var out = "", escaped = false
        for c in s {
            if escaped {
                switch c {
                case "n": out += "\n"
                case "r": break
                case "\"", "\\": out.append(c)
                default: out += "\\"; out.append(c)
                }
                escaped = false
            } else if c == "\\" { escaped = true } else { out.append(c) }
        }
        if escaped { out += "\\" }
        return lines(out)
    }
    /// The rest of the line that repeats the setting, "" when nothing stands there; nil without the line.
    private static func repeated(in text: String) -> String? {
        let key = "; machine_start_gcode ="
        guard !text.isEmpty else { return nil }
        let after: Substring.UTF8View
        if text.utf8.starts(with: key.utf8) { after = text.utf8.dropFirst(key.utf8.count)[...] } else {
            guard let hit = text.range(of: "\n" + key, options: .literal) else { return nil }
            after = text.utf8[hit.upperBound...]
        }
        return String(after.drop { $0 == 32 || $0 == 9 }.prefix { $0 != 10 && $0 != 13 })
    }

    // MARK: One line of G-code, by its bytes: a file has tens of thousands

    private typealias Bytes = ArraySlice<UInt8>
    private static let semicolon = UInt8(ascii: ";")
    private static func blank(_ b: UInt8) -> Bool { b == 32 || (9...13).contains(b) }
    private static func digit(_ b: UInt8) -> Bool { (48...57).contains(b) }
    private static func letter(_ b: UInt8) -> Bool { (97...122).contains(b | 32) || b == UInt8(ascii: "_") }

    private static func trimmed(_ b: Bytes) -> Bytes {
        var b = b
        while let f = b.first, blank(f) { b = b.dropFirst() }
        while let l = b.last, blank(l) { b = b.dropLast() }
        return b
    }
    /// "N12 G28" → "G28".
    private static func withoutNumber(_ b: Bytes) -> Bytes {
        guard let f = b.first, f | 32 == UInt8(ascii: "n") else { return b }
        let after = b.dropFirst().drop(while: digit)
        guard after.count < b.count - 1, let next = after.first, blank(next) else { return b }
        return after.drop(while: blank)
    }
    /// "g01x10" → ("G1", "x10"); "START_PRINT BED=60" → ("START_PRINT", " BED=60").
    private static func command(_ b: Bytes) -> (String, Bytes) {
        if let f = b.first, [UInt8(ascii: "g"), UInt8(ascii: "m"), UInt8(ascii: "t")].contains(f | 32), let d = b.dropFirst().first, digit(d) {
            let whole = b.dropFirst().prefix(while: digit)
            var number = whole, rest = b[whole.endIndex...]
            if rest.first == UInt8(ascii: "."), let d = rest.dropFirst().first, digit(d) {
                let part = rest.dropFirst().prefix(while: digit)
                number = b[whole.startIndex..<part.endIndex]
                rest = b[part.endIndex...]
            }
            // "T0 " but not "T0_HEAT": two letters straight after it make it a name.
            if !(rest.count > 1 && rest.prefix(2).allSatisfy(letter)) {
                let v = Double(String(decoding: number, as: UTF8.self)) ?? 0
                let n = v == v.rounded() && v < 1e9 ? String(Int(saturating: v)) : String(v)
                return (String(decoding: [f & ~32], as: UTF8.self) + n, rest)
            }
        }
        let name = b.prefix { !blank($0) }
        return (String(decoding: name, as: UTF8.self).uppercased(), b[name.endIndex...])
    }
    /// The number after the first `letter` that has one: "X10.5", "E-.8".
    private static func word(_ letter: Unicode.Scalar, _ args: Bytes) -> Double? {
        let small = UInt8(ascii: letter) | 32
        var i = args.startIndex
        while i < args.endIndex {
            defer { i += 1 }
            guard args[i] | 32 == small else { continue }
            var j = i + 1
            if j < args.endIndex, args[j] == UInt8(ascii: "-") { j += 1 }
            let whole = args[j...].prefix(while: digit)
            j = whole.endIndex
            var some = !whole.isEmpty
            if j + 1 < args.endIndex, args[j] == UInt8(ascii: "."), digit(args[j + 1]) {
                j = args[(j + 1)...].prefix(while: digit).endIndex
                some = true
            }
            if some, let v = Double(String(decoding: args[(i + 1)..<j], as: UTF8.self)) { return v }
        }
        return nil
    }
    private static func tool(_ cmd: String) -> Bool { cmd.utf8.first == UInt8(ascii: "T") && cmd.utf8.count > 1 && cmd.utf8.dropFirst().allSatisfy(digit) }

    private static let bareHome = Array("G28 ; home all axes".utf8)
    private static let bareLines = ["G28 ; home all axes", "G1 Z5 F5000 ; lift nozzle"]
    private static let bareLift = Array("G1 Z5 F5000 ; lift nozzle".utf8)
    /// BambuStudio.app, BBL/machine/fdm_machine_common.json (`GENERIC_START`).
    private static let genericLines = lines("""
        G0 Z20 F9000
        G92 E0; G1 E-10 F1200
        G28
        M970 Q1 A10 B10 C130 K0
        M970 Q1 A10 B131 C250 K1
        M974 Q1 S1 P0
        M970 Q0 A10 B10 C130 H20 K0
        M970 Q0 A10 B131 C250 K1
        M974 Q0 S1 P0
        M220 S100 ;Reset Feedrate
        M221 S100 ;Reset Flowrate
        G29 ;Home
        G90;
        G92 E0 ;Reset Extruder
        G1 Z2.0 F3000 ;Move Z Axis up
        G1 X10.1 Y20 Z0.28 F5000.0 ;Move to start position
        M109 S205;
        G1 X10.1 Y200.0 Z0.28 F1500.0 E15 ;Draw the first line
        G1 X10.4 Y200.0 Z0.28 F5000.0 ;Move to side a little
        G1 X10.4 Y20 Z0.28 F1500.0 E30 ;Draw the second line
        G92 E0 ;Reset Extruder
        G1 X110 Y110 Z2.0 F3000 ;Move Z Axis up
        """)
    /// Commands that neither heat, home nor belong to a printer: slicers write them before any start code (`PLAIN`).
    static let plain: Set<String> = Set("""
        G0 G1 G2 G3 G4 G10 G11 G17 G18 G19 G20 G21 G53 G54 G60 G61 G90 G91 G92 M17 M18 M73 M82 M83 M84 M105 M106 M107 M110 M115 M117 M118 \
        M201 M202 M203 M204 M205 M207 M208 M211 M220 M221 M400 M486 M572 M593 M900 SET_VELOCITY_LIMIT SET_PRESSURE_ADVANCE \
        EXCLUDE_OBJECT_DEFINE EXCLUDE_OBJECT_START EXCLUDE_OBJECT_END
        """.split(separator: " ").map(String.init))
}

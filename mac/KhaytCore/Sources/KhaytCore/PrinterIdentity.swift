import Foundation

/// Is a file made for THIS printer? Asked before a project is sliced and after
/// Khayt sliced it: a Bambu A1's project, sliced as it stands, is the A1's own
/// start G-code and moves, and a U1 would run them (Dec 22 2026).
///
/// The same printer is written many ways: "Bambu Lab A1 0.4 nozzle" (a preset),
/// "Snapmaker U1 (0.4 nozzle)", "snapmaker-u1" (Khayt's catalogue), "COREONE" and
/// "MK4ISMMU3" (PrusaSlicer's codes). Those must match, and "A1" and "A1 mini" must
/// not. Three answers, because "not sure" is neither: only names this rule
/// recognises can be said to differ. The same rule as `lib/send-checks.js samePrinter`:
/// `test/fixtures/send-rule-vectors.json` holds both.
public enum PrinterIdentity {
    public enum Verdict: String, Sendable, Equatable { case same, other, unknown }

    struct Model: Equatable {
        var vendor: String?
        var core: String
        var recognised: Bool
    }

    /// `file`: the names the file gives for its printer (its model, its preset).
    /// `machine`: what the shop recorded as the printer's MODEL. `name`: what the
    /// shop calls it, which can only ever say "same": a renamed printer is still
    /// the printer it was.
    public static func verdict(file: [String], machine: [String], name: String = "") -> Verdict {
        let file = file.filter { !blank($0) }
        // A machine recorded as "Generic FDM printer" has no model recorded.
        let mine = machine.filter { parse($0) != nil }
        if mine.isEmpty { return !file.isEmpty && file.allSatisfy { compare($0, name) == .same } ? .same : .unknown }
        var same = false, differs = false
        for f in file {
            let answers = mine.map { compare(f, $0) }
            if answers.contains(.same) { same = true } else if answers.contains(.other) { differs = true }
        }
        // The file's model and its preset disagree (a Creality K1 preset that says
        // K1 Max, or a preset renamed after another printer): not sure.
        if same, differs { return .unknown }
        return same ? .same : differs ? .other : .unknown
    }

    static func compare(_ a: String, _ b: String) -> Verdict {
        guard let x = parse(a), let y = parse(b) else { return .unknown }
        if let v = x.vendor, let w = y.vendor, v != w { return .other }
        if x.core == y.core { return .same }
        // "Voron 2.4" and "Voron 2.4 350": one of them does not say its size.
        let (short, long) = x.core.count < y.core.count ? (x.core, y.core) : (y.core, x.core)
        if long.hasPrefix(short), long.dropFirst(short.count).wholeMatch(of: /\d{3}/) != nil { return .unknown }
        return x.recognised && y.recognised ? .other : .unknown
    }

    static func parse(_ raw: String) -> Model? {
        // A name is a few words; a longer one is not a name.
        var s = String(raw.prefix(200)).lowercased().replacing("_", with: " ")
        // "Prusa CORE One && CORE One+": the first names the printer.
        if let amp = s.firstIndex(of: "&") { s = String(s[..<amp]) }
        s = s.replacing(/\([^)]*\)/, with: " ")
        // The nozzle, and whatever a preset adds after it.
        s = s.replacing(/(?:hf\s*|\b)\d+(?:\.\d+)?\s*(?:mm)?\s*nozzle.*$/.wordBoundaryKind(.simple), with: " ")
        // "0.4 HF nozzle", "0.4 High-Speed nozzle".
        s = s.replacing(/\b\d+\.\d+\s+[a-z\-]+\s+nozzle.*$/.wordBoundaryKind(.simple), with: " ")
        // "Voron2 350", the slicer's id for a Voron 2.4 of 350 mm.
        s = s.replacing(/^voron2 (?=\d)/, with: "voron 2.4 ").replacing(/^voron2 (?=[a-z])/, with: "voron ")
        var words = s.split { !($0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "+")) }.map(String.init)
        guard !words.isEmpty, !words.contains(where: unnamed.contains) else { return nil }
        var vendor: String?
        words = words.filter { word in
            if let v = vendors[word] { vendor = vendor ?? v; return false }
            return word != "+" && !noise.contains(word)
        }
        var core = words.joined().replacing(".", with: "")
        let prusa = vendor == "prusa" || (vendor == nil && core.prefixMatch(of: /(?:mk\d|mini|xl|coreone)/) != nil)
        if prusa {
            // PrusaSlicer's codes: MK4ISMMU3, XL5IS, MINIIS; a "+" is the same printer.
            // How many heads an XL or an INDX has is the head checks' question.
            core = core.replacing("+", with: "").replacing(/mmu\d?s?$/, with: "").replacing(/is$/, with: "")
                .replacing(/^i3/, with: "").replacing(/^xl(?:\dt?)?$/, with: "xl")
                .replacing(/^coreoneindx\d?t?$/, with: "coreoneindx")
            vendor = "prusa"
        } else {
            core = core.replacing("+", with: "plus")
        }
        if vendor == "voron" { core = core.replacing(/^v(?=\d)/, with: "") }
        core = aliases[core] ?? core
        guard !core.isEmpty else { return nil }
        return Model(vendor: vendor, core: core, recognised: vendor != nil || known.contains(core))
    }

    /// A preset that says no printer ("Generic Klipper Printer", "MyKlipper").
    static let unnamed: Set<String> = ["generic", "custom", "myklipper", "mymarlin", "myrrf", "mytoolchanger", "fdm", "resin"]
    /// Words that do not make it another printer.
    static let noise: Set<String> = ["lab", "original", "3d", "printer", "combo", "ams", "cfs", "canvas", "hf", "input", "shaper"]
    static let vendors: [String: String] = {
        var out: [String: String] = ["bambu": "bambu", "bambulab": "bambu", "bbl": "bambu", "sm": "snapmaker", "ankermake": "anker"]
        for v in ["prusa", "creality", "anycubic", "elegoo", "sovol", "snapmaker", "qidi", "voron", "flsun", "ultimaker",
                  "raise3d", "anker", "artillery", "tronxy", "flashforge", "biqu", "kingroon", "infimech",
                  "ratrig", "vivedino", "twotrees", "geeetech", "sunlu", "wanhao", "lulzbot"] { out[v] = v }
        return out
    }()
    /// Other names of one model: short forms, and the ids Bambu writes in a sliced project.
    static let aliases: [String: String] = [
        "x1c": "x1carbon", "plus4": "xplus4", "ad5m": "adventurer5m", "ad5mpro": "adventurer5mpro",
        "blp001": "x1carbon", "blp002": "x1", "c11": "p1p", "c12": "p1s", "c13": "x1e", "n1": "a1mini", "n2s": "a1",
        "n7": "p2s", "n6": "x2d", "n9": "a2l", "o1d": "h2d", "o1e": "h2dpro", "o1s": "h2s", "o1c2": "h2c",
    ]
    /// The models said without their maker ("U1", "A1 mini") that are still known.
    static let known: Set<String> = [
        "x1", "x1carbon", "x1e", "x2d", "p1s", "p1p", "p2s", "a1", "a1mini", "a2l", "h2d", "h2dpro", "h2s", "h2c",
        "u1", "j1", "artisan", "k1", "k1max", "k1c", "k2plus", "ender3", "ender3v3", "ender3v3se", "ender3v3ke",
        "sv06", "sv07", "sv08", "xplus4", "xmax3", "xplus3", "kobra2", "kobra3", "kobras1", "neptune4", "neptune4pro", "centauricarbon",
        "adventurer5m", "adventurer5mpro",
    ]

    // MARK: - What a file says

    static func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The printer names in a sliced file's comments (`lib/gcode-parse.js
    /// parsePrinterNames`): Orca, Bambu Studio and PrusaSlicer's model, then preset,
    /// then Cura's header. The first of each.
    public static func names(inGcode text: String) -> [String] {
        var model: String?, preset: String?, cura: String?
        text.enumerateLines { line, stop in
            if model == nil { model = value(line, "printer_model") }
            if preset == nil { preset = value(line, "printer_settings_id") }
            if cura == nil, line.hasPrefix(";TARGET_MACHINE.NAME:") { cura = String(line.dropFirst(21)) }
            if model != nil, preset != nil { stop = true }
        }
        var out: [String] = []
        for v in [model, preset, cura] { if let v { add(v, to: &out) } }
        return out
    }

    /// The printer names in a project's settings: Orca and Bambu Studio's JSON.
    public static func names(inProject config: JSONValue?) -> [String] {
        guard case .object(let o)? = config else { return [] }
        var out: [String] = []
        for key in ["printer_model", "printer_settings_id"] {
            if case .string(let s)? = o[key] { add(s, to: &out) }
        }
        return out
    }

    private static func value(_ line: String, _ key: String) -> String? {
        let space: (Character) -> Bool = { $0 == " " || $0 == "\t" }
        var rest = line.drop(while: space)
        guard rest.first == ";" else { return nil }
        rest = rest.dropFirst().drop(while: space)
        guard rest.prefix(key.count).lowercased() == key else { return nil }
        rest = rest.dropFirst(key.count).drop(while: space)
        guard rest.first == "=" || rest.first == ":" else { return nil }
        return String(rest.dropFirst())
    }

    private static func add(_ raw: String, to out: inout [String]) {
        let v = String(raw.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\""))).prefix(200))
        if !v.isEmpty, !out.contains(v) { out.append(v) }
    }

    /// What the shop recorded as a machine's model, from its row.
    public static func models(ofMachine row: JSONValue?) -> [String] {
        guard case .object(let o)? = row else { return [] }
        return ["printerModelName", "printerModel", "model"].compactMap {
            if case .string(let s)? = o[$0], !s.trimmingCharacters(in: .whitespaces).isEmpty { return s }
            return nil
        }
    }
}

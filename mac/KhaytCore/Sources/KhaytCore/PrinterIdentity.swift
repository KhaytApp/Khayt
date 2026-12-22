import Foundation

/// Is a file made for THIS printer? Asked before a project is sliced and after
/// Khayt sliced it: a Bambu A1's project, sliced as it stands, is the A1's own
/// start G-code and moves, and a U1 would run them (Dec 22 2026).
///
/// The same printer is written many ways: "Bambu Lab A1 0.4 nozzle" (a preset),
/// "Snapmaker U1 (0.4 nozzle)", "snapmaker-u1" (Khayt's catalogue), "COREONE" and
/// "MK4ISMMU3" (PrusaSlicer's codes). Those must match, and "A1" and "A1 mini" must
/// not. Three answers, because "not sure" is neither: only names this rule
/// recognises can be said to differ. `test/fixtures/printer-identity-vectors.json`
/// holds it.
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
        let mine = machine.filter { !$0.isEmpty }
        if mine.isEmpty { return file.contains { compare($0, name) == .same } ? .same : .unknown }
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
        var s = raw.lowercased().replacing("_", with: " ")
        // "Prusa CORE One && CORE One+": the first names the printer.
        if let amp = s.firstIndex(of: "&") { s = String(s[..<amp]) }
        s = s.replacing(/\([^)]*\)/, with: " ")
        // The nozzle, and whatever a preset adds after it.
        s = s.replacing(/(?:hf\s*)?\d+(?:\.\d+)?\s*(?:mm)?\s*nozzle.*$/, with: " ")
        var words = s.split { !($0.isLetter || $0.isNumber || $0 == "." || $0 == "+") }.map(String.init)
        guard !words.isEmpty, !words.contains(where: unnamed.contains) else { return nil }
        var vendor: String?
        words = words.filter { word in
            if let v = vendors[word] { vendor = vendor ?? v; return false }
            return !noise.contains(word)
        }
        var core = words.joined().replacing(".", with: "")
        let prusa = vendor == "prusa" || (vendor == nil && core.prefixMatch(of: /(?:mk\d|mini|xl|coreone)/) != nil)
        if prusa {
            // PrusaSlicer's codes: MK4ISMMU3, XL5IS, MINIIS; a "+" is the same printer.
            core = core.replacing("+", with: "").replacing(/inputshaper$/, with: "")
                .replacing(/mmu\d?s?$/, with: "").replacing(/is$/, with: "").replacing(/^i3/, with: "")
                .replacing(/^xl(?:\dt?)?$/, with: "xl")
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
    static let unnamed: Set<String> = ["generic", "custom", "myklipper", "mymarlin", "myrrf", "mytoolchanger", "fdm"]
    /// Words that do not make it another printer.
    static let noise: Set<String> = ["lab", "original", "3d", "printer", "combo", "ams", "cfs", "ace", "hf", "input", "shaper"]
    static let vendors: [String: String] = {
        var out: [String: String] = ["bambu": "bambu", "bambulab": "bambu", "bbl": "bambu"]
        for v in ["prusa", "creality", "anycubic", "elegoo", "sovol", "snapmaker", "qidi", "voron", "flsun", "ultimaker",
                  "raise3d", "anker", "ankermake", "artillery", "tronxy", "flashforge", "biqu", "kingroon", "infimech",
                  "ratrig", "vivedino", "twotrees", "geeetech", "sunlu", "wanhao", "lulzbot"] { out[v] = v }
        return out
    }()
    static let aliases: [String: String] = ["x1c": "x1carbon", "plus4": "xplus4"]
    /// The models said without their maker ("U1", "A1 mini") that are still known.
    static let known: Set<String> = [
        "x1", "x1carbon", "x1e", "x2d", "p1s", "p1p", "p2s", "a1", "a1mini", "a2l", "h2d", "h2dpro", "h2s", "h2c",
        "u1", "j1", "artisan", "k1", "k1max", "k1c", "k2plus", "ender3", "ender3v3", "ender3v3se", "ender3v3ke",
        "sv06", "sv07", "sv08", "xplus4", "xmax3", "xplus3", "kobra2", "kobra3", "neptune4", "neptune4pro", "centauricarbon",
    ]

    // MARK: - What a file says

    /// The printer names in a sliced file's comments: Orca, Bambu Studio and
    /// PrusaSlicer's settings block, and Cura's header.
    public static func names(inGcode text: String) -> [String] {
        var out: [String] = []
        text.enumerateLines { line, _ in
            guard line.hasPrefix(";") else { return }
            for key in ["printer_model", "printer_settings_id"] {
                if let v = value(line, key) { add(v, to: &out) }
            }
            if line.hasPrefix(";TARGET_MACHINE.NAME:") { add(String(line.dropFirst(21)), to: &out) }
        }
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
        let body = line.dropFirst().drop { $0 == " " }
        guard body.hasPrefix(key) else { return nil }
        let rest = body.dropFirst(key.count).drop { $0 == " " }
        guard rest.first == "=" else { return nil }
        return String(rest.dropFirst())
    }

    private static func add(_ raw: String, to out: inout [String]) {
        let v = raw.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "\"")))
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

extension KhaytEngine.SendCheck {
    /// The shared rule's findings with this rule's answer about the printer.
    ///
    /// The shared `sliced-for-other` matches by words, so it calls an A1's file
    /// fine for an A1 mini and "COREONE" wrong for a CORE One: here it is raised
    /// for a different printer and dropped for the same one (unless the file's bed
    /// is the bigger, which it also says). `strict`: nobody sees the warning, so
    /// it holds the send.
    public func judged(_ verdict: PrinterIdentity.Verdict, model: String?, machineBed: KhaytEngine.SendFinding.Size?,
                       strict: Bool) -> KhaytEngine.SendCheck {
        let code = "sliced-for-other"
        var out = findings
        if verdict == .same {
            out.removeAll { $0.code == code && !Self.bigger($0.bed, than: machineBed) }
        } else if verdict == .other, !out.contains(where: { $0.code == code }) {
            out.append(.init(code: code, severity: "warn", slot: nil, want: nil, have: nil, model: model, bed: nil, over: nil))
        }
        if strict {
            out = out.map { f in
                f.code == code ? .init(code: f.code, severity: "block", slot: f.slot, want: f.want, have: f.have,
                                       model: f.model, bed: f.bed, over: f.over) : f
            }
        }
        return .init(findings: out, bounds: bounds, boundsSource: boundsSource)
    }

    /// `lib/send-checks.js slicedForChecks`: bigger however it is turned.
    static func bigger(_ file: KhaytEngine.SendFinding.Size?, than machine: KhaytEngine.SendFinding.Size?) -> Bool {
        guard let fx = file?.x, let fy = file?.y, let mx = machine?.x, let my = machine?.y, mx > 0, my > 0 else { return false }
        return (fx > mx + 1 || fy > my + 1) && (fx > my + 1 || fy > mx + 1)
    }
}

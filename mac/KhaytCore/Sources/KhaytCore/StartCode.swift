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

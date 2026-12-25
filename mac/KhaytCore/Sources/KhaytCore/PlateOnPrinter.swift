import Foundation

/// The build plate a project says is on the printer (`lib/slicer-presets.js plateFor`, `bedStaysCold`).
///
/// Khayt's projects named none, and then a slicer's command line takes its first, "Cool Plate": a U1 printed
/// PLA at 35 °C and PETG, ABS and ASA with the bed off (since beta 44; Dec 24 2026).
public enum PlateOnPrinter {
    public typealias Preset = [String: JSONValue]

    /// Each with its temperature in a filament profile. The first four are also written "1" to "4" in older
    /// profiles; 5 and 6 are different plates in Bambu Studio and OrcaSlicer, so they say nothing.
    static let plates = [("Cool Plate", "cool_plate_temp"), ("Engineering Plate", "eng_plate_temp"), ("High Temp Plate", "hot_plate_temp"),
                         ("Textured PEI Plate", "textured_plate_temp"), ("Textured Cool Plate", "textured_cool_plate_temp"),
                         ("Supertack Plate", "supertack_plate_temp"), ("3D Effect Plate", "effect_plate_temp")]
    static let byModel = ["BL-P001": "Cool Plate", "BL-P002": "Cool Plate", "C13": "Cool Plate", "SM_U1": "Textured PEI Plate"]

    /// What the slicer's own window starts with for this printer: the maker's default, in the profile or in
    /// its file of the printer model (`model`), else by the model's id, else the High Temp Plate.
    public static func name(machine: Preset, model: Preset?) -> String {
        for o in [machine, model ?? [:]] {
            let v = text(list(o["default_bed_type"]).first)
            if plates.contains(where: { $0.0 == v }) { return v }
            if v.count == 1, let n = Int(v), (1...4).contains(n) { return plates[n - 1].0 }
        }
        return byModel[text(model?["model_id"])] ?? "High Temp Plate"
    }

    /// Would this filament print on a cold `plate`, though its own profile wants a warm one?
    public static func staysCold(_ filament: Preset, on plate: String) -> Bool {
        func low(_ key: String) -> Double? { filament[key].map { list($0).map(number).min() ?? .infinity } }
        guard plates.contains(where: { list(filament[$0.1]).contains { number($0) > 0 } }) else { return false }
        guard let key = plates.first(where: { $0.0 == plate })?.1, let whole = low(key), whole > 0 else { return true }
        // Only a written 0: a first layer nobody can read ("V" in one Bambu ASA) is no reason.
        return list(filament[key + "_initial_layer"]).contains { text($0).wholeMatch(of: /0+(\.0+)?/) != nil }
    }

    private static func list(_ v: JSONValue?) -> [JSONValue] {
        switch v {
        case .array(let a)?: a
        case .string(let s)? where !s.isEmpty: s.split(separator: ";", omittingEmptySubsequences: false).map { .string(String($0)) }
        default: []
        }
    }
    private static func text(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: s.trimmingCharacters(in: .whitespacesAndNewlines)
        case .number(let n)?: n == n.rounded() && abs(n) < 1e9 ? String(Int(saturating: n)) : ""
        default: ""
        }
    }
    private static func number(_ v: JSONValue) -> Double {
        switch v {
        case .number(let n): n
        case .string(let s): Double(s.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        default: 0
        }
    }
}

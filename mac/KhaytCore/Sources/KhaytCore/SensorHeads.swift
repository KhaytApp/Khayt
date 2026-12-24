import Foundation

/// Which head each filament sensor of a Klipper machine watches, as its own
/// configuration says (`lib/filament-sensors.js` needsHeads, sensorHeads).
///
/// Held to the desktop's rule by `test/fixtures/runout-head-vectors.json`.
/// What a sensor's answer then means stays in the shared `runout`.
public enum SensorHeads {
    /// About 100 KB on a Snapmaker U1, so once per machine, never per poll.
    public static let path = "/printer/objects/query?configfile=settings"

    /// Only where there is a head, or a sensor, to mistake for another.
    public static func worthAsking(sensors: Int, heads: Int?) -> Bool {
        sensors > 1 || (sensors > 0 && (heads ?? 0) > 1)
    }

    /// `["filament_motion_sensor e1_filament": "extruder1"]`. A
    /// `filament_switch_sensor` names no head and is left out.
    public static func read(_ reply: [String: JSONValue], sensors: [String]) -> [String: String] {
        guard case .object(let result)? = reply["result"], case .object(let status)? = result["status"],
              case .object(let config)? = status["configfile"], case .object(let settings)? = config["settings"]
        else { return [:] }
        var byName: [String: JSONValue] = [:]
        for (name, section) in settings { byName[name.lowercased()] = section }
        var out: [String: String] = [:]
        for name in sensors {
            guard case .object(let section)? = byName[name.lowercased()], case .string(let head)? = section["extruder"]
            else { continue }
            let said = head.trimmingCharacters(in: .whitespacesAndNewlines)
            if !said.isEmpty { out[name] = said }
        }
        return out
    }
}

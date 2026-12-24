import Foundation

/// WHICH PRINTER A RECORD IS: how it is reached, and its model.
///
/// "Bed is clear" is said of a printer, not of a record. A record turned into
/// another printer, or given another address, kept the stamp, and a phone could
/// start a print onto a bed nobody had looked at.
///
/// (Whether a FILE was made for a printer is `PrinterIdentity`, another question.)
///
/// The same rule as `lib/machine-edit.js` (`machineIdentity`, `sameMachine`,
/// `keepBedClear`), held to it by `test/fixtures/machine-identity-vectors.json`.
public struct MachineIdentity: Equatable, Sendable {
    public var type: String
    public var host: String
    public var port: Double
    public var slug: String
    public var serial: String
    public var mac: String
    public var model: String

    public init(type: String?, host: String?, port: Double?, slug: String?,
                serial: String?, mac: String?, model: String?) {
        func word(_ s: String?) -> String {
            (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        let kind = word(type)
        self.type = kind == "none" ? "" : kind
        self.host = word(host)
        self.port = port.flatMap { $0.isFinite ? $0 : nil } ?? 0
        self.slug = word(slug)
        self.serial = word(serial)
        self.mac = word(mac)
        self.model = word(model)
    }

    /// The record as the book holds it.
    public init(record: [String: JSONValue]) {
        var api: [String: JSONValue] = [:]
        if case .object(let o)? = record["printerApi"] { api = o }
        func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
        func full(_ v: JSONValue?) -> String? {
            text(v).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }
        var port: Double?
        switch api["port"] {
        case .number(let n)?: port = n
        case .string(let s)?: port = Double(s.trimmingCharacters(in: .whitespacesAndNewlines))
        default: break
        }
        self.init(type: text(api["type"]), host: text(api["host"]), port: port, slug: text(api["printerSlug"]),
                  serial: text(api["serial"]), mac: text(api["mac"]),
                  model: full(record["printerModelName"]) ?? text(record["printerModel"]))
    }

    /// Any other way of reaching it is another printer, even one that only
    /// moved: asking again costs a tap. The serial, network card and model count
    /// only when both are known, because Khayt learns them later.
    public func isSame(as other: MachineIdentity) -> Bool {
        func differ(_ a: String, _ b: String) -> Bool { !a.isEmpty && !b.isEmpty && a != b }
        return type == other.type && host == other.host && port == other.port && slug == other.slug
            && !differ(serial, other.serial) && !differ(mac, other.mac) && !differ(model, other.model)
    }

    /// This one, still knowing the serial and network card `earlier` had.
    public func remembering(_ earlier: MachineIdentity?) -> MachineIdentity {
        guard let earlier else { return self }
        var out = self
        if out.serial.isEmpty { out.serial = earlier.serial }
        if out.mac.isEmpty { out.mac = earlier.mac }
        return out
    }

    /// Called where an edited machine is written: `next` loses "Bed is clear"
    /// when it is no longer the printer `was` is. True when a stamp went.
    @discardableResult
    public static func keepBedClear(was: [String: JSONValue], next: inout [String: JSONValue]) -> Bool {
        guard next["bedClearedAt"] != nil,
              !MachineIdentity(record: was).isSame(as: MachineIdentity(record: next)) else { return false }
        next["bedClearedAt"] = nil
        return true
    }
}

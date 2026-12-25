import Foundation

/// What Settings shows for VAT: what the BILLS do (the listed rates), never the switch alone.
/// lib/settings-edit.js `vatShown`, held to `vat-shown-vectors.json`.
public struct VatShown: Sendable, Equatable {
    /// `carry`: the switch is off and the bills carry `percent`. `nothing`: it is on at `percent` and the
    /// bills carry nothing. Nothing is repaired here: the shop decides, and its next save writes both.
    public enum Line: String, Sendable { case carry, nothing = "none" }

    public let on: Bool
    public let rate: Double
    public let line: Line?
    public let percent: Double?

    public init(_ settings: [String: JSONValue]) {
        let rates = OrderFiguresRule.profileFromSettings(settings).rates.map(\.percent)
        let switched = JSSemantics.truthy(settings["enableVat"])
        if let first = rates.first {
            on = true; rate = first
            line = switched ? nil : .carry
            percent = switched ? nil : (rates.reduce(0, +) * 1000).rounded() / 1000
            return
        }
        // A listed rate of 0% is a taxed sale at zero, not "off".
        if !ZatcaPaper.chargesNoTax(["tax": settings["tax"] ?? .null]) {
            on = true; rate = 0
            line = switched ? nil : .carry
            percent = switched ? nil : 0
            return
        }
        let held = settings["vatRate"].flatMap { $0 == .null ? nil : JSSemantics.number($0) } ?? .nan
        let stored = held.isFinite && held >= 0 ? held : 15
        guard switched else { on = false; rate = stored; line = nil; percent = nil; return }
        on = stored <= 0
        rate = stored
        line = stored > 0 ? .nothing : nil
        percent = stored > 0 ? stored : nil
    }
}

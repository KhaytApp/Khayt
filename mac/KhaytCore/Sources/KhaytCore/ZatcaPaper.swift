import Foundation

/// Is a paper a ZATCA one: "Simplified tax invoice" or "Tax invoice", with its code? One answer for the
/// invoice, its credit note and the phone.
///
/// The shared rule is `zatcaPaper` (lib/invoice-document.js), held to `invoice-title-vectors.json`: the
/// switch is on AND VAT is charged, and an ISSUED invoice keeps what its paper said. Two things more are
/// known here, both about an invoice that was given out WITHOUT the code and must be printed again so:
///   - `ownWords` in its stamp: it was first issued with ZATCA off;
///   - an older book that never stored the switch (`assumed`): an invoice with a number and no
///     `invoiceType` was issued by a Mac that read the missing switch as Off.
public enum ZatcaPaper {
    /// Set beside `enableZatca` when Khayt filled the switch in itself (`said`), and kept for good: it is
    /// what tells such an invoice from one a desktop issued with the code before kinds were stamped.
    public static let assumed = "zatcaAssumed"

    /// VAT is off: the switch is off and the shop lists no rate. A rate of 0% is still taxed, at zero.
    public static func chargesNoTax(_ settings: [String: JSONValue]) -> Bool {
        if JSSemantics.truthy(settings["enableVat"]) { return false }
        guard case .object(let tax)? = settings["tax"], case .array(let rates)? = tax["rates"] else { return true }
        return !rates.contains {
            guard case .object(let rate) = $0, let percent = rate["percent"] else { return false }
            // As the bill reads it (`OrderFigures.normalizeRates`): "15" is 15. Nothing written is no rate.
            if percent == .null || percent == .string("") { return false }
            let n = JSSemantics.number(percent)
            return n.isFinite && n >= 0
        }
    }

    /// How the book's switch reads. A book that never stored it is from before the default changed, and
    /// is On only when it charges VAT.
    public static func reading(_ settings: [String: JSONValue]) -> Bool {
        if let stored = settings["enableZatca"], stored != .null { return JSSemantics.truthy(stored) }
        return InvoiceTaxStamp.settingsAreTheShops(settings) && !chargesNoTax(settings)
    }

    /// The settings with a missing switch written out, or nil when there is nothing to write. Settings that
    /// are lost, or only counters, stay as they are.
    public static func said(_ settings: [String: JSONValue]) -> [String: JSONValue]? {
        guard settings["enableZatca"] == nil, reading(settings) else { return nil }
        return settings.merging(["enableZatca": .bool(true), assumed: .bool(true)]) { _, new in new }
    }

    public static func prints(order: JSONValue, settings: [String: JSONValue]) -> Bool {
        guard JSSemantics.truthy(settings["enableZatca"]) else { return false }
        guard case .object(let o) = order else { return !chargesNoTax(settings) }
        let numbered = JSSemantics.truthy(o["invoiceNumber"]) || JSSemantics.truthy(o["invoiceNum"])
        if numbered, settings[assumed] == .bool(true), !JSSemantics.truthy(o["invoiceType"]) { return false }
        if case .object(let stamp)? = o["invoiceTax"] {
            return stamp["untaxed"] != .bool(true) && stamp["ownWords"] != .bool(true)
        }
        return numbered || !chargesNoTax(settings)
    }

    /// The settings this job's papers are drawn with: the switch off when it is no ZATCA paper.
    public static func settings(_ settings: [String: JSONValue], for order: JSONValue) -> [String: JSONValue] {
        guard JSSemantics.truthy(settings["enableZatca"]), !prints(order: order, settings: settings) else { return settings }
        return settings.merging(["enableZatca": .bool(false)]) { _, new in new }
    }
}

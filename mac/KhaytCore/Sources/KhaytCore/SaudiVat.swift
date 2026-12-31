import Foundation

/// "Is your shop registered for VAT?" answered YES by a shop in SAR: Saudi Arabia's tax with its 15%, in the
/// price, and ZATCA invoices (Dev Hub, Dec 25). lib/settings-edit.js `saudiVat`, held to the `saudi` cases of
/// `vat-shown-vectors.json`. Never the rate the shop had for another country: UK's 20% on top, or India's 9 + 9.
public enum SaudiVat {
    /// The shop is set to Saudi Arabia already, with 15% on its bills: it keeps its own profile (tax on top,
    /// its own name for it).
    public static func isOwn(_ settings: [String: JSONValue]) -> Bool {
        guard case .object(let tax)? = settings["tax"], case .string(let country)? = tax["country"],
              country.uppercased() == "SA" else { return false }
        return OrderFiguresRule.profileFromSettings(settings).rates.map(\.percent) == [15]
    }

    /// The settings to store.
    public static func on(_ settings: [String: JSONValue]) -> [String: JSONValue] {
        var out = settings
        if !isOwn(settings) {
            out["tax"] = .object([
                "country": .string("SA"), "name": .string("VAT"), "mode": .string("inclusive"),
                "registration": .string("VAT No."),
                "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])]),
            ])
        }
        out["enableVat"] = .bool(true); out["vatRate"] = .number(15); out["enableZatca"] = .bool(true)
        return out
    }

    /// What `on` writes, for a write that goes through the Settings form first.
    public static let keys = ["tax", "enableVat", "vatRate", "enableZatca"]
}

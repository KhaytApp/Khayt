import Foundation

/// May a ZATCA QR be drawn for this shop at all: lib/zatca-qr.js `readiness`, natively. A QR missing a
/// required tag SCANS and is invalid, so the paper names the missing field instead.
///
/// `sellerName` is passed in because the shop's name is in whichever language it writes, and only the
/// app knows how to resolve that.
public enum ZatcaReadiness {
    public static func missing(settings: [String: JSONValue], sellerName: String) -> [String] {
        var out: [String] = []
        if blank(first(settings["bizName"], settings["shopName"])), blank(.string(sellerName)) {
            out.append("inv.qr_missing_seller")
        }
        if blank(settings["vat"]) { out.append("inv.qr_missing_vat") }
        return out
    }

    /// `a || b`
    private static func first(_ a: JSONValue?, _ b: JSONValue?) -> JSONValue? { JSSemantics.truthy(a) ? a : b }

    /// `!String(v || '').trim()`
    private static func blank(_ v: JSONValue?) -> Bool {
        guard JSSemantics.truthy(v) else { return true }
        // JavaScript's `trim` takes the byte order mark as space too.
        let space = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))
        return JSSemantics.text(v).trimmingCharacters(in: space).isEmpty
    }
}

/// THE TAX QR OF AN INVOICE, AS ISSUED (`KhaytZatcaQr.invoiceQr`): what the Mac and the phone print.
public struct InvoiceQr: Decodable, Sendable, Equatable {
    public let ok: Bool
    /// The QR's content, finished (base64); empty when there is none.
    public let text: String
    /// Why there is none: message codes, which the paper prints in the QR's place.
    public let missing: [String]
    /// Write this on the job as `invoiceQr`, so a reprint says what the customer's copy says. Nil:
    /// there is nothing to write.
    public let keep: JSONValue?

    public init(ok: Bool, text: String, missing: [String], keep: JSONValue?) {
        self.ok = ok; self.text = text; self.missing = missing; self.keep = keep
    }
}

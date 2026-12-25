import Foundation

/// A material as it is shown: `KhaytInvoiceDocument.shownMaterial` (lib/invoice-document.js).
///
/// Up to 4.17.2 the calculator saved the text of its spool list as a part's material, and that list marks a
/// low spool with a warning sign: jobs hold "PLA Black \u{26A0}", and customers read it. The record is never
/// changed. Only that sign goes, and only at the end of a material: a job's own text joins its parts' with commas.
/// Cases: test/fixtures/material-words-vectors.json.
public enum MaterialWords {
    public static func shown(_ text: String) -> String {
        guard text.unicodeScalars.contains("\u{26A0}") else { return text }
        let all = Array(text.unicodeScalars)
        var out = String.UnicodeScalarView()
        var i = 0
        while i < all.count {
            // `\s*\u26a0\ufe0f?\s*(?=,|$)`
            var j = i
            while j < all.count, isSpace(all[j]) { j += 1 }
            if j < all.count, all[j] == "\u{26A0}" {
                j += 1
                if j < all.count, all[j] == "\u{FE0F}" { j += 1 }
                while j < all.count, isSpace(all[j]) { j += 1 }
                if j == all.count || all[j] == "," { i = j; continue }
            }
            out.append(all[i])
            i += 1
        }
        return String(out)
    }

    /// JavaScript's `\s`.
    private static func isSpace(_ s: Unicode.Scalar) -> Bool {
        switch s.value {
        case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
        default: false
        }
    }
}

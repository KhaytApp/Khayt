import Foundation

/// The rules behind "I have a licence to sell prints" and its "also for the
/// other models by this designer" option: which models one bought licence may
/// cover, why a proof cannot be saved, and what a saved proof writes.
///
/// `lib/model-licence.js` (designerKey, sameDesigner, licenceProofProblem,
/// applyLicenceProof) is the same rule, and both are held to
/// `test/fixtures/licence-proof-vectors.json` (LicenceProofVectorTests here,
/// test/licence-proof-vectors.test.js there). In KhaytCore, not the Mac app,
/// so the iPhone reads a licence the way the Mac does.
///
/// Written out character by character rather than through Foundation's
/// `.caseInsensitive` / `.diacriticInsensitive` compare, which folded far more
/// than a shop means by "the same designer" — ß and ss, ligatures, a final
/// sigma — and which JavaScript cannot reproduce (Fable on #3426, Dec 17).
extension ModelLicence {

    /// Invisible on screen, so never a difference: zero-width spaces and
    /// joiners, bidi marks and isolates, word joiners, the BOM, the soft hyphen.
    /// `INVISIBLE` in the JavaScript.
    static func isInvisible(_ u: Unicode.Scalar) -> Bool {
        switch u.value {
        case 0x00AD, 0x200B...0x200F, 0x202A...0x202E, 0x2060...0x2064, 0x2066...0x2069, 0xFEFF: return true
        default: return false
        }
    }

    /// Whitespace, the same set as the JavaScript's `SPACE` (its `\s`, plus NEL).
    static func isSpace(_ u: Unicode.Scalar) -> Bool {
        switch u.value {
        case 0x0009...0x000D, 0x0020, 0x0085, 0x00A0, 0x1680, 0x2000...0x200A,
             0x2028, 0x2029, 0x202F, 0x205F, 0x3000: return true
        default: return false
        }
    }

    /// The marks a designer's name is read without, and no others: the Latin
    /// accents, the Arabic vowel marks and dagger alif, and the tatweel. A
    /// dakuten, a Devanagari vowel sign or an Arabic hamza makes another name.
    static func isFolded(_ u: Unicode.Scalar) -> Bool {
        switch u.value {
        case 0x0300...0x036F, 0x064B...0x0652, 0x0670, 0x0640: return true
        default: return false
        }
    }

    /// A proof field as it is checked and kept: whitespace and invisible
    /// characters trimmed from both ends. `cleanProof` in the JavaScript.
    public static func cleanProof(_ s: String) -> String {
        let scalars = Array(s.unicodeScalars)
        let drop: (Unicode.Scalar) -> Bool = { isSpace($0) || isInvisible($0) }
        guard let first = scalars.firstIndex(where: { !drop($0) }),
              let last = scalars.lastIndex(where: { !drop($0) }) else { return "" }
        var out = String.UnicodeScalarView()
        out.append(contentsOf: scalars[first...last])
        return String(out)
    }

    /// Invisible characters removed everywhere, then cleaned.
    static func visible(_ s: String) -> String {
        var out = String.UnicodeScalarView()
        out.append(contentsOf: s.unicodeScalars.filter { !isInvisible($0) })
        return cleanProof(String(out))
    }

    /// A comparison key for a designer name: visible, lower-cased one scalar
    /// at a time (no context, so ΟΔΟΣ is οδοσ, never οδος), decomposed, and
    /// the folded marks removed. "" when nothing is left.
    public static func designerKey(_ s: String) -> String {
        var lowered = String.UnicodeScalarView()
        for u in visible(s).unicodeScalars { lowered.append(contentsOf: u.properties.lowercaseMapping.unicodeScalars) }
        var out = String.UnicodeScalarView()
        out.append(contentsOf: String(lowered).decomposedStringWithCanonicalMapping.unicodeScalars.filter { !isFolded($0) })
        return String(out)
    }

    /// The key of the designer a `source` names, or nil when it names none: no
    /// text, a web address, or a name with nothing left once read (marks only).
    public static func designer(of source: String?) -> String? {
        let named = visible(source ?? "")
        guard !named.isEmpty, !named.lowercased().hasPrefix("http") else { return nil }
        let key = designerKey(named)
        return key.isEmpty ? nil : key
    }

    /// Whether another model may share a licence bought for `source`'s designer:
    /// the same designer, and not the shop's own work (`licence: own`).
    public static func coveredBySameDesigner(_ source: String?, other: String?, otherLicence: String?) -> Bool {
        guard let key = designer(of: source) else { return false }
        let licence = (otherLicence ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return licence != "own" && designerKey(other ?? "") == key
    }

    /// The proof link pattern, character for character the JavaScript's
    /// `LINK_PATTERN` (LicenceProofVectorTests holds the two strings equal):
    /// http(s), a host of letter-or-digit labels, an optional port, a path with
    /// no space or invisible character, and never a user part.
    public static let linkPattern: String = {
        // Escapes as TEXT (a doubled backslash), so the pattern is the JavaScript's string exactly.
        let space = "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000"
        let invisible = "\\u00AD\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF"
        let label = #"[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?"#
        return "^https?://" + label + #"(?:\."# + label + #")*(?::[0-9]{1,5})?(?:[/?#][^"# + space + invisible + "]*)?$"
    }()

    static let link = try? NSRegularExpression(pattern: linkPattern, options: [.caseInsensitive])

    static func isLink(_ s: String) -> Bool {
        guard let link else { return false }
        return link.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// A real day, `YYYY-MM-DD` in ASCII digits, by arithmetic.
    static func isRealDay(_ s: String) -> Bool {
        let parts = s.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              parts.allSatisfy({ $0.unicodeScalars.allSatisfy { (0x30...0x39).contains($0.value) } }),
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              (1...12).contains(m), d >= 1 else { return false }
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    }

    /// Why a licence proof cannot be saved, or nil, in this order: the link,
    /// the date, then the proof a widening needs (`bad_link`, `bad_date`,
    /// `whole_needs_proof`). `widen` is how many OTHER models it would cover.
    public static func licenceProofProblem(code: String, url: String, expires: String, widen: Int) -> String? {
        let c = cleanProof(code), u = cleanProof(url), e = cleanProof(expires)
        if !u.isEmpty, !isLink(u) { return "bad_link" }
        if !e.isEmpty, !isRealDay(e) { return "bad_date" }
        if widen > 0, c.isEmpty, u.isEmpty { return "whole_needs_proof" }
        return nil
    }

    /// One record's share of a licence proof: it becomes `commercial` and
    /// carries the proof, each field cleaned. Empty fields are written as ""
    /// and never removed (DECIDED for Turki, Dec 17): an absent field is one a
    /// sync merge can bring back from an older copy. The caller stamps it.
    public static func applyLicenceProof(_ record: inout [String: JSONValue],
                                         code: String, url: String, expires: String) {
        record["licence"] = .string("commercial")
        record["licenceCode"] = .string(cleanProof(code))
        record["licenceUrl"] = .string(cleanProof(url))
        record["licenceExpires"] = .string(cleanProof(expires))
    }
}

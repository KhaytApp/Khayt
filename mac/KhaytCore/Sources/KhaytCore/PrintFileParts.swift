import Foundation

/// The files one print is made of: `lib/print-file-parts.js`, in Swift.
///
/// Spiderman is a head, two arms and a torso and it is ONE thing you print,
/// not four. A record carries its parts in `files`, primary first; an older
/// build's Identify writes `sourceFile` and never touches `files`, and sync
/// merges whole records last-writer-wins, so a record can arrive disagreeing
/// with itself. The rule keeps both: `files`, with a `sourceFile` they do not
/// already hold put in front of them.
///
/// The Mac's own port (Turki, Dec 4: "No JavaScript"), held to
/// `test/fixtures/print-file-parts-vectors.json`, which
/// `scripts/print-file-parts-vectors.js` writes from the lib. Where the lib
/// leans on JavaScript (truthiness, `String()`, `Number() || 0`) the port
/// spells the same thing out.
public enum PrintFileParts {

    // MARK: - The lib's seven

    /// `isFile`: an object whose `filename` is truthy.
    public static func isFile(_ f: JSONValue?) -> Bool {
        guard case .object(let o)? = f else { return false }
        return truthy(o["filename"])
    }

    /// `partsOf`: the record's files, primary first.
    public static func partsOf(_ rec: JSONValue?) -> [JSONValue] {
        guard case .object(let r)? = rec else { return [] }
        if case .array(let all)? = r["files"], !all.isEmpty {
            let files = all.filter { isFile($0) }
            if let source = r["sourceFile"], isFile(source), !files.contains(where: { name($0) == name(source) }) {
                return [source] + files
            }
            return files
        }
        return isFile(r["sourceFile"]) ? [r["sourceFile"]!] : []
    }

    /// `primaryOf`: the file the card speaks for, or nil.
    public static func primaryOf(_ rec: JSONValue?) -> JSONValue? { partsOf(rec).first }

    /// `isMultiPart`: more than one file.
    public static func isMultiPart(_ rec: JSONValue?) -> Bool { partsOf(rec).count > 1 }

    /// `totalSize`: every part's `Number(size) || 0`, added up.
    public static func totalSize(_ rec: JSONValue?) -> Double {
        partsOf(rec).reduce(0) { $0 + numberOrZero(object($1)["size"]) }
    }

    /// `addParts`: these files after the record's own, each filename once;
    /// `sourceFile` stays the first.
    public static func addParts(_ rec: JSONValue?, _ incoming: [JSONValue]) -> (files: [JSONValue], sourceFile: JSONValue) {
        var files = partsOf(rec)
        var seen = Set(files.map(name))
        for f in incoming where isFile(f) {
            let n = name(f)
            if seen.contains(n) { continue }
            seen.insert(n)
            files.append(f)
        }
        return (files, files.first ?? .null)
    }

    /// `removePart`: drop one file; removing the primary promotes the next.
    public static func removePart(_ rec: JSONValue?, _ filename: String) -> (files: [JSONValue], sourceFile: JSONValue) {
        let files = partsOf(rec).filter { name($0) != filename }
        return (files, files.first ?? .null)
    }

    /// `makePrimary`: make one of the parts the one the card speaks for.
    public static func makePrimary(_ rec: JSONValue?, _ filename: String) -> (files: [JSONValue], sourceFile: JSONValue) {
        let parts = partsOf(rec)
        guard let i = parts.firstIndex(where: { name($0) == filename }), i > 0 else { return (parts, parts.first ?? .null) }
        let files = [parts[i]] + parts[..<i] + parts[(i + 1)...]
        return (files, files[0])
    }

    // MARK: - What the library inspector shows

    /// A record's parts as the library inspector lists them (was
    /// `KhaytEngine.printParts`, the same reading through the engine).
    public struct Summary: Codable, Sendable, Hashable {
        public let parts: [Part]
        /// The file the card speaks for: what kind it is, what it opens in,
        /// what its thumbnail shows.
        public let primary: String?
        /// More than one file. What a screen should branch on, rather than
        /// `parts.count` — a record with none reports none, not one.
        public let multi: Bool
        /// Every part added up, in bytes. Nil when any part has no size: a
        /// total that silently skips the parts it could not measure is a
        /// smaller number presented as a complete one.
        public let totalSize: Double?

        public struct Part: Codable, Sendable, Hashable, Identifiable {
            public var id: String { filename }
            public let filename: String
            public let size: Double?
        }
    }

    public static func summary(_ rec: JSONValue?) -> Summary {
        let all = partsOf(rec)
        // `f.size > 0`, as JavaScript compares: a number, or a numeric string.
        let sizes = all.map { positive(object($0)["size"]) }
        let known = all.allSatisfy { (jsNumber(object($0)["size"]) ?? 0) > 0 }
        let primary = primaryOf(rec).flatMap { truthy(object($0)["filename"]) ? name($0) : nil }
        return Summary(
            parts: zip(all, sizes).map { f, s in
                Summary.Part(filename: object(f)["filename"].map { $0 == .null ? "" : jsString($0) } ?? "", size: s)
            },
            primary: primary,
            multi: isMultiPart(rec),
            totalSize: (!all.isEmpty && known) ? Optional(totalSize(rec)).flatMap { $0.isFinite ? $0 : nil } : nil)
    }

    // MARK: - JavaScript, spelt out

    static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }
    /// `String(f.filename)`.
    static func name(_ f: JSONValue) -> String { jsString(object(f)["filename"] ?? .null) }

    static func truthy(_ v: JSONValue?) -> Bool {
        switch v {
        case .string(let s)?: return !s.isEmpty
        case .number(let n)?: return n != 0 && !n.isNaN
        case .bool(let b)?: return b
        case .object?, .array?: return true
        default: return false
        }
    }

    /// `String(x)` for the values a record holds.
    static func jsString(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .number(let n): return jsNumberString(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .array(let a): return a.map { $0 == .null ? "" : jsString($0) }.joined(separator: ",")
        case .object: return "[object Object]"
        }
    }

    /// JavaScript's `Number.prototype.toString()`: the shortest digits that
    /// round-trip (Swift's `description` gives the same digits), laid out by
    /// the spec's rule — plain from 1e-7 to 1e21, `1e-7` / `1e+21` outside.
    static func jsNumberString(_ n: Double) -> String {
        if n.isNaN { return "NaN" }
        if n.isInfinite { return n > 0 ? "Infinity" : "-Infinity" }
        if n == 0 { return "0" }
        if n < 0 { return "-" + jsNumberString(-n) }
        // Swift's shortest round-trip form: "123.456", "1e-07", "1.5e+21".
        let text = "\(n)"
        let parts = text.lowercased().split(separator: "e", maxSplits: 1).map(String.init)
        var mantissa = parts[0]
        let exp = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
        var point = mantissa.firstIndex(of: ".").map { mantissa.distance(from: mantissa.startIndex, to: $0) } ?? mantissa.count
        mantissa.removeAll { $0 == "." }
        // Leading zeros move the point; trailing zeros are not digits.
        while mantissa.hasPrefix("0") && mantissa.count > 1 { mantissa.removeFirst(); point -= 1 }
        while mantissa.hasSuffix("0") && mantissa.count > 1 { mantissa.removeLast() }
        let digits = mantissa, k = digits.count
        let e = point + exp              // value = 0.digits × 10^e, the spec's n
        if k <= e && e <= 21 { return digits + String(repeating: "0", count: e - k) }
        if 0 < e && e <= 21 {
            let i = digits.index(digits.startIndex, offsetBy: e)
            return String(digits[..<i]) + "." + String(digits[i...])
        }
        if -6 < e && e <= 0 { return "0." + String(repeating: "0", count: -e) + digits }
        let lead = String(digits.prefix(1)), rest = String(digits.dropFirst())
        let shown = e - 1
        return lead + (rest.isEmpty ? "" : "." + rest) + "e" + (shown >= 0 ? "+" : "-") + String(abs(shown))
    }

    /// `Number(x)` for the values a size can hold, or nil for NaN. A string is
    /// read as JavaScript reads it: decimal and exponent, `0x`/`0o`/`0b`, and
    /// `Infinity` — not Swift's `Double("inf")` or `Double("nan")`.
    static func jsNumber(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isNaN ? nil : n
        case .bool(let b)?: return b ? 1 : 0
        case .null?: return 0
        case .string(let s)?:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return 0 }
            if t.range(of: #"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"#, options: .regularExpression) != nil {
                return Double(t)   // "1e400" overflows to Infinity, as in JS
            }
            for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] where t.hasPrefix(prefix) {
                // `{ Double($0) }`, not `Double.init`: that resolves to
                // `init(bitPattern:)` and reads 0b1 as 5e-324 (caught by the vectors).
                return UInt64(t.dropFirst(2), radix: radix).map { Double($0) }
            }
            switch t {
            case "Infinity", "+Infinity": return .infinity
            case "-Infinity": return -.infinity
            default: return nil
            }
        default: return nil   // undefined, an object, an array
        }
    }
    /// `Number(x) || 0`.
    static func numberOrZero(_ v: JSONValue?) -> Double { jsNumber(v) ?? 0 }
    /// `x > 0 ? Number(x) : null`.
    static func positive(_ v: JSONValue?) -> Double? {
        guard let n = jsNumber(v), n > 0, n.isFinite else { return nil }   // Infinity → JSON null
        return n
    }
}

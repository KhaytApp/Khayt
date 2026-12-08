import Foundation

/// The tax and the seller an invoice was ISSUED with (`order.invoiceTax`,
/// Electron #3120), read natively.
///
/// A port of two shared rules, line for line:
///
/// * `lib/tax.js` `issuedProfile(stamp)` — the stamp as untrusted data (it
///   syncs): a mode that is one of the two, at most ten rates each a finite
///   percent from 0 to 100 summing to at most 100, a VAT number that is text
///   of at most 40, and a seller object whose name and address keys are text.
///   Anything else is not used (nil), and the job is read in today's tax.
/// * `lib/invoice-document.js` `validTaxStamp` + `issuedSettings` — the live
///   settings with the stamped tax (`tax`), VAT number (`vat`) and seller name
///   and address keys laid over them, today's seller keys taken out.
///
/// Native so the invoice, the job card and the accountant's rows can read a
/// stamp without handing the whole settings (logo and all) to JavaScript.
/// `InvoiceTaxStampNativeTests` holds both functions to the bundled JS on the
/// 23 shared vectors and on hostile stamps.
///
/// JavaScript's `.slice(0, n)` and `.length` count UTF-16 code units, and so
/// do `cut` and the length checks here. One edge is not reproducible: a cut
/// through a surrogate pair leaves JS holding a lone surrogate, which a Swift
/// `String` cannot; it becomes U+FFFD here (what the JS bridge hands Swift
/// for that string too).
public enum InvoiceTaxStamp {

    /// `MODES` in `lib/tax.js`.
    static let modes: Set<String> = ["inclusive", "exclusive"]
    /// `MAX_STAMP_RATES` in `lib/tax.js`.
    static let maxStampRates = 10

    /// The stamped tax profile — `{ name, mode, registration, rates }` — or
    /// nil when the stamp is absent or not usable. `KhaytTax.issuedProfile`.
    /// The digits ONE job's money is worked to (#3122) — `lib/tax.js`
    /// `orderDigits`: its invoice stamp's when the stamp is usable (3 when it
    /// says so, else 2 — a stamp issued before #3122 stays at two), otherwise
    /// the job's own frozen `moneyDigits` (exactly 3, else 2). Never today's
    /// currency: what was priced, issued or paid never moves.
    public static func orderDigits(_ order: JSONValue?) -> Int {
        guard case .object(let o)? = order else { return 2 }
        if case .object(let p)? = issuedProfile(o["invoiceTax"]) { return p["digits"] == .number(3) ? 3 : 2 }
        return o["moneyDigits"] == .number(3) ? 3 : 2
    }

    /// A job's digits read as NOT issued — `lib/tax.js liveProfileForOrder`:
    /// its own frozen `moneyDigits` (exactly 3, else 2), never its stamp. For a
    /// proforma, which is not an issued invoice, so the Mac and the desktop
    /// agree even on a job that also carries a stamp.
    public static func liveDigits(_ order: JSONValue?) -> Int {
        guard case .object(let o)? = order else { return 2 }
        return o["moneyDigits"] == .number(3) ? 3 : 2
    }

    /// The tax a job's invoice was ISSUED with, as the `TaxProfile` the
    /// engine's credit-note wrapper takes (#3119/#3122): its stamp's profile,
    /// digits included, read natively. Nil when the job has no usable stamp.
    public static func issuedTaxProfile(_ order: JSONValue?) -> TaxProfile? {
        guard case .object(let o)? = order, let profile = issuedProfile(o["invoiceTax"]),
              let data = try? JSONEncoder().encode(profile) else { return nil }
        return try? JSONDecoder().decode(TaxProfile.self, from: data)
    }

    public static func issuedProfile(_ stamp: JSONValue?) -> JSONValue? {
        guard let p = profile(stamp) else { return nil }
        return .object(p)
    }

    /// The settings an issued invoice is drawn with, or nil when the order
    /// carries no usable stamp — then the caller draws with `settings`, the
    /// live ones, exactly as `issuedSettings` hands back the very object given.
    public static func issuedSettings(order: JSONValue, settings: [String: JSONValue]) -> [String: JSONValue]? {
        guard case .object(let o) = order, let stamp = o["invoiceTax"],
              let profile = profile(stamp),
              case .object(let st) = stamp,
              case .object(let given) = st["seller"],
              case .string(let vatNumber)? = st["vatNumber"] else { return nil }
        // validTaxStamp: the seller's known keys, cut to 500; any other dropped.
        // issuedProfile has already refused a known key that is not text.
        var seller: [String: JSONValue] = [:]
        for (k, v) in given where isSellerKey(k) {
            seller[k] = .string(cut(JSSemantics.text(v), 500))
        }
        var out: [String: JSONValue] = [:]
        for (k, v) in settings where !isSellerKey(k) { out[k] = v }
        for (k, v) in seller { out[k] = v }
        out["vat"] = .string(jsTrim(vatNumber))
        out["tax"] = .object(profile)
        return out
    }

    // MARK: - lib/tax.js issuedProfile

    static func profile(_ stamp: JSONValue?) -> [String: JSONValue]? {
        // `!stamp || typeof stamp !== 'object' || Array.isArray(stamp)`
        guard case .object(let st)? = stamp else { return nil }
        guard case .string(let mode)? = st["mode"], modes.contains(mode),
              case .array(let given)? = st["rates"], given.count <= maxStampRates else { return nil }
        guard case .string(let vatNumber)? = st["vatNumber"], vatNumber.utf16.count <= 40 else { return nil }
        guard case .object(let seller)? = st["seller"] else { return nil }
        for (k, v) in seller where isSellerKey(k) {
            guard case .string = v else { return nil }
        }
        var rates: [[String: JSONValue]] = []
        var sum = 0.0
        for r in given {
            // `!r || typeof r !== 'object' || typeof r.percent !== 'number'`:
            // an array is an object with no `percent`, so it fails the same.
            guard case .object(let rate) = r, case .number(let percent)? = rate["percent"] else { return nil }
            guard percent.isFinite, percent >= 0, percent <= 100 else { return nil }
            sum += percent
            rates.append([
                "id": .string(cut(nullable(rate["id"]), 40)),
                "label": .string(cut(nullable(rate["label"]), 60)),
                "percent": .number(percent),
                "compound": .bool(rate["compound"] == .bool(true)),
            ])
        }
        if sum > 100 { return nil }
        let name = cut(st["name"].flatMap { $0 == .null ? nil : JSSemantics.text($0) } ?? "Tax", 60)
        var profile: [String: JSONValue] = [
            "name": .string(name.isEmpty ? "Tax" : name),
            "mode": .string(mode),
            "registration": .string(cut(nullable(st["registration"]), 60)),
            "rates": .array(normalizeRates(rates).map(JSONValue.object)),
        ]
        // THE STAMP'S DIGITS (#3122): kept only when exactly the number 3 —
        // `stamp.digits === 3` in lib/tax.js issuedProfile. Anything else, or
        // no key, was issued at two, and the profile then has no `digits`.
        if case .number(let digits)? = st["digits"], digits == 3 { profile["digits"] = .number(3) }
        return profile
    }

    /// `String(x == null ? '' : x)`.
    static func nullable(_ v: JSONValue?) -> String {
        guard let v, v != .null else { return "" }
        return JSSemantics.text(v)
    }

    /// `normalizeRates` over rates `issuedProfile` has already built (each an
    /// object with a number `percent` from 0 to 100, text `id` and `label`, a
    /// boolean `compound`): `normalizeRate(r, i)` gives the empty id `t<i>`
    /// (i the position BEFORE filtering) and the blank label 'Tax'; then every
    /// rate of 0 is dropped.
    static func normalizeRates(_ rates: [[String: JSONValue]]) -> [[String: JSONValue]] {
        rates.enumerated().compactMap { i, r -> [String: JSONValue]? in
            guard case .number(let percent)? = r["percent"], percent.isFinite, percent >= 0 else { return nil }
            let id = JSSemantics.text(r["id"])
            let label = jsTrim(JSSemantics.text(r["label"]))
            let normal: [String: JSONValue] = [
                "id": .string(id.isEmpty ? "t\(i)" : id),
                "label": .string(label.isEmpty ? "Tax" : label),
                "percent": .number(percent),
                "compound": .bool(JSSemantics.truthy(r["compound"])),
            ]
            return percent > 0 ? normal : nil
        }
    }

    // MARK: - JavaScript string semantics

    /// `s.slice(0, n)`, by UTF-16 code units.
    static func cut(_ s: String, _ n: Int) -> String {
        let units = s.utf16
        guard units.count > n else { return s }
        return String(decoding: Array(units.prefix(n)), as: UTF16.self)
    }

    /// `String.prototype.trim`: Unicode space separators, tab, VT, FF, the
    /// line terminators and U+FEFF — not U+0085, which Foundation's
    /// `whitespacesAndNewlines` counts and JavaScript does not.
    static func jsTrim(_ s: String) -> String {
        s.trimmingCharacters(in: jsWhitespace)
    }

    static let jsWhitespace: CharacterSet = {
        var set = CharacterSet.whitespacesAndNewlines
        set.insert(charactersIn: "\u{FEFF}")
        set.remove(charactersIn: "\u{0085}")
        return set
    }()

    /// `STAMP_SELLER_KEY` / `SELLER_KEY`:
    /// `^(biz|addr)(En|Ar|_[a-z]{2,3}(-[A-Za-z]{2,4})?)?$` — matched by hand,
    /// because JavaScript's `$` (no `m` flag) is the end of the text only,
    /// where ICU's also matches before a final line break.
    static func isSellerKey(_ key: String) -> Bool {
        let u = Array(key.utf16)
        func ascii(_ c: Character) -> UInt16 { UInt16(c.asciiValue!) }
        func lower(_ c: UInt16) -> Bool { c >= ascii("a") && c <= ascii("z") }
        func letter(_ c: UInt16) -> Bool { lower(c) || (c >= ascii("A") && c <= ascii("Z")) }
        let rest: ArraySlice<UInt16>
        if u.starts(with: "biz".utf16) { rest = u[3...] }
        else if u.starts(with: "addr".utf16) { rest = u[4...] }
        else { return false }
        if rest.isEmpty || rest.elementsEqual("En".utf16) || rest.elementsEqual("Ar".utf16) { return true }
        guard rest.first == ascii("_") else { return false }
        let afterUnderscore = rest.dropFirst()
        let lang = afterUnderscore.prefix(while: lower)
        guard (2...3).contains(lang.count) else { return false }
        let tail = afterUnderscore.dropFirst(lang.count)
        if tail.isEmpty { return true }
        guard tail.first == ascii("-") else { return false }
        let region = tail.dropFirst()
        return (2...4).contains(region.count) && region.allSatisfy(letter)
    }
}

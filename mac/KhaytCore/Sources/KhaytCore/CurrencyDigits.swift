import Foundation

/// A currency's minor-unit digits: `lib/currencies.js minorDigits`. 2 unless
/// the table says otherwise (a dinar's fils are 3, a yen has none).
public enum CurrencyDigits {
    static let table: [String: Int] = ["KWD": 3, "BHD": 3, "OMR": 3, "TND": 3, "IQD": 3, "JOD": 3, "JPY": 0, "KRW": 0]

    public static func minor(_ code: String) -> Int { table[code.uppercased()] ?? 2 }

    /// The places that write `n` EXACTLY to the thousandth (the precision a
    /// cap is held in, `manualCap`), never fewer than the currency's own
    /// `minor`: 10.345 KWD → 3, 211.6 JPY → 1, 149.935 SAR → 3, 100 SAR → 2.
    /// A cap written rounded to the currency's digits (212, 149.94) is a
    /// figure the rule refuses as above it (#3147 review; the phone, #3142).
    public static func exactPlaces(_ n: Double, minor: Int) -> Int {
        let v = n.isFinite ? (n * 1000).rounded() / 1000 : 0
        var p = max(0, min(minor, 3))
        while p < 3 {
            let scale = pow(10.0, Double(p))
            if abs((v * scale).rounded() / scale - v) <= 1e-9 { break }
            p += 1
        }
        return p
    }

    /// `amount` rounded half away from zero to `code`'s minor digits.
    public static func round(_ amount: Double, _ code: String) -> Double {
        let scale = pow(10.0, Double(minor(code)))
        let n = (abs(amount) * scale).rounded() / scale
        return amount < 0 ? -n : n
    }
}

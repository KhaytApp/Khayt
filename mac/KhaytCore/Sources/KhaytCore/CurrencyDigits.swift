import Foundation

/// A currency's minor-unit digits: `lib/currencies.js minorDigits`. 2 unless
/// the table says otherwise (a dinar's fils are 3, a yen has none).
public enum CurrencyDigits {
    static let table: [String: Int] = ["KWD": 3, "BHD": 3, "OMR": 3, "TND": 3, "IQD": 3, "JOD": 3, "JPY": 0, "KRW": 0]

    public static func minor(_ code: String) -> Int { table[code.uppercased()] ?? 2 }

    /// `amount` rounded half away from zero to `code`'s minor digits.
    public static func round(_ amount: Double, _ code: String) -> Double {
        let scale = pow(10.0, Double(minor(code)))
        let n = (abs(amount) * scale).rounded() / scale
        return amount < 0 ? -n : n
    }
}

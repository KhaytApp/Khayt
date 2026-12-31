import Foundation

/// What is left after a payment, and the change to give for the cash handed over (decided Dec 24 2026).
///
/// A COUNTING HELP: nothing here is saved, and it never decides what is recorded. What is received
/// and the change are never written into the book.
///
/// THE RULE (`test/fixtures/cash-change-vectors.json`, shared with the desktop): each figure is
/// turned into whole minor units first (`lib/currencies.js toMinor`: half away from zero, on the
/// double), and everything is worked out in those.
/// - left: owed less the payment, never below 0.
/// - over: the payment above what is owed. What happens to it is the overpaid rule's.
/// - change: received less the payment. nil when nothing was typed or it is not enough.
/// - short: what is missing when the cash is not enough, else 0.
///
/// A figure below zero or one that is no number gives no answer at all, and so does a refund: money
/// goes out, so nothing is received, and what is owed after it is the refund rule's.
public struct CashChange: Sendable, Equatable {
    public let left: Double
    public let over: Double
    public let change: Double?
    public let short: Double

    /// `owed`: what the job still owes before this payment, from the shared money rule. `places`:
    /// the job currency's decimals (`CurrencyDigits.minor`). All figures are in the job's currency.
    public static func of(owed: Double?, payment: Double?, received: Double?, places: Int,
                          refund: Bool = false) -> CashChange? {
        guard !refund, let scale = scale(places),
              let owed = units(owed, scale), let payment = units(payment, scale) else { return nil }
        var cash: Int64?
        if let received {
            guard let n = units(received, scale) else { return nil }
            cash = n
        }
        func money(_ n: Int64) -> Double { Double(n) / scale }
        return CashChange(left: money(max(0, owed - payment)), over: money(max(0, payment - owed)),
                          change: cash.flatMap { $0 >= payment ? money($0 - payment) : nil },
                          short: money(cash.map { max(0, payment - $0) } ?? 0))
    }

    private static func scale(_ places: Int) -> Double? {
        switch places {
        case 0: return 1
        case 2: return 100
        case 3: return 1000
        default: return nil
        }
    }

    /// Whole minor units, or nil: no number, below zero, or past what a double counts exactly.
    private static func units(_ amount: Double?, _ scale: Double) -> Int64? {
        guard let amount, amount.isFinite, amount >= 0 else { return nil }
        let n = (amount * scale).rounded()
        return n <= 9_007_199_254_740_991 ? Int64(n) : nil
    }
}

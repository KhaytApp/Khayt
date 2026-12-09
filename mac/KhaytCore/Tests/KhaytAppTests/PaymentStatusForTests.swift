import Foundation
@testable import KhaytCore

extension KhaytEngine {
    /// Test-only: lib/order-payment.js `statusOf` (see KhaytCoreTests' copy).
    func paymentStatusForTests(of order: JSONValue, orders: [JSONValue] = []) throws -> String {
        try runtime.call2("KhaytOrderPayment.statusOf(ARG0, {orders: ARG1})",
                          [order, .array(orders)], as: String.self)
    }
}

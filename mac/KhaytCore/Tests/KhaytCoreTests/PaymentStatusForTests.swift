import Foundation
@testable import KhaytCore

extension KhaytEngine {
    /// Test-only: lib/order-payment.js `statusOf`, with the book (`orders`) so a
    /// carry onto the job counts as paid (#2981). The app reads a job's status
    /// through its own write paths; this was its only reader (#3145 review).
    func paymentStatusForTests(of order: JSONValue, orders: [JSONValue] = []) throws -> String {
        try runtime.call2("KhaytOrderPayment.statusOf(ARG0, {orders: ARG1})",
                          [order, .array(orders)], as: String.self)
    }
}

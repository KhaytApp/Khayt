import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, O2: the job header said «يستحق 24 ديسمبر» for the delivery date beside «مستحق 234.26»
/// in the money block. Same root, so the date read as "payment falls due". A job's date is its DELIVERY
/// («التسليم»), as the detail row already says («تاريخ التسليم»). Payment terms keep «يُستحق»: there it IS
/// money falling due.
@MainActor
struct ArabicDeliveryWordTests {

    @Test("the job header and Today's summary name the delivery, not money falling due")
    func deliveryNotOwed() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        let head = ar.callIt("queue.due", ["d": .string("24 ديسمبر")])
        #expect(head == "التسليم 24 ديسمبر", "\(head)")
        let today = ar.callIt("mac.today_summary", ["open": .number(3), "printing": .number(1), "due": .number(2)])
        #expect(!today.contains("تستحق") && !today.contains("يستحق") && today.contains("للتسليم"), "\(today)")
        // Payment terms are money falling due, and keep the word.
        #expect(ar.callIt("mac.terms_days", ["n": .number(30)]).contains("يُستحق"))
    }
}

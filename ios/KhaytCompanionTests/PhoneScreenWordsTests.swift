import XCTest

/// UI review Dec 13, B (the desktop's #3307 table): the phone's screens use the
/// Mac's words — Jobs, Customers, Today, Library, Total / Paid / Owed. "Order"
/// stays where it is not a shop job (a customer's order request, a reorder, an
/// online-store order, a work order, a credit note's referenced order) and in
/// text a customer reads.
final class PhoneScreenWordsTests: XCTestCase {

    private static let ios = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
    private static let repo = ios.deletingLastPathComponent()

    private func table(_ dir: String) throws -> [String: String] {
        let url = Self.ios.appending(path: "KhaytCompanion/Resources/\(dir).lproj/Localizable.strings")
        return try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], dir)
    }

    /// Where "order" is not a shop job, or a customer reads it.
    static let orderKept: Set<String> = [
        "PUSH_INTAKE", "New order requests", "focus.kind.intake", "feed.empty.sub",  // a customer's order request
        "wa.m.received",                                                              // WhatsApp to the customer
        "paper.work_order",                                                           // a work order
        "care.parts.order_by", "care.parts.late", "care.parts.hint",                  // buying parts
        "connectors.data.order.date",                                                 // a connector's order field
        "reversal.credit.ref", "reversal.credit.reason.placeholder",                  // the credit note (cn.* on the desktop)
        "paylink.note",                                                               // the customer's page
        // A purchase order: the shop buying from a supplier (the Mac's po.* words).
        "po.batch_done", "po.created_toast", "po.draft_an_order", "po.gone",
        "po.item_gone", "po.no_price", "po.on_order", "po.received_toast", "po.title", "po.unsafe_id",
        "po.wifi.receive", "po.wifi.draft", "po.old_computer", "po.old_mac", "po.receive_undid", "po.receive_not_saved", "waiting.kind.purchase_order",
        // The customer's order at the online store: what the STORE says of it (the desktop's words).
        "store.ask_cancelled", "store.ask_partly_paid", "store.ask_partly_refunded", "store.ask_refunded",
        "store.ask_reserved", "store.ask_unknown", "store.follow_up_gone", "store.follow_up_paid",
        "store.message_price", "store.paid_hint", "store.paid_not_q",
        "paper.statement.store",                                                      // and on the customer's own statement
    ]

    func testEnglishScreensSayJobAndCustomer() throws {
        let en = try table("en")
        let job = try NSRegularExpression(pattern: "\\b[Oo]rders?\\b")
        let client = try NSRegularExpression(pattern: "\\b[Cc]lients?\\b")
        func hits(_ re: NSRegularExpression, _ s: String) -> Bool {
            re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
        }
        let orders = en.filter { hits(job, $0.value) && !Self.orderKept.contains($0.key) }.map(\.key).sorted()
        XCTAssertEqual(orders, [], "a shop job is a job on screen")
        let clients = en.filter { hits(client, $0.value) }.map(\.key).sorted()
        XCTAssertEqual(clients, [], "Customers, as on the Mac")
    }

    /// The Mac's `mac.owed` (Words.swift, mac-words-*.json), pinned here: the
    /// iPhone job's path filter does not watch the Mac's word files.
    static let macOwed = ["en": "Owed", "ar": "مستحق", "de": "Ausstehend", "es": "Pendiente", "fr": "Dû",
                          "ja": "未収", "pt-BR": "Devido", "tr": "Alacak", "zh": "欠款"]

    /// The money card: Total / Paid / Owed, the desktop's `common.total` and
    /// the Mac's `mac.owed`, in every language.
    func testTheMoneyCardIsTotalPaidOwed() throws {
        let langs = ["en": "en", "ar": "ar", "de": "de", "es": "es", "fr": "fr", "ja": "ja", "pt-BR": "pt-BR", "tr": "tr", "zh-Hans": "zh"]
        for (dir, lang) in langs {
            let t = try table(dir)
            let locale = try String(contentsOf: Self.repo.appending(path: "renderer/locales/\(lang).js"), encoding: .utf8)
            let total = try XCTUnwrap(locale.firstMatch(of: /"common\.total": "([^"]*)"/)?.1, lang)
            XCTAssertEqual(t["job.money.price"], String(total), "\(dir): Total")
            XCTAssertEqual(t["pay.billed"], String(total), "\(dir): Total")
            XCTAssertEqual(t["job.money.owing"], Self.macOwed[lang], "\(dir): Owed")
        }
    }
}

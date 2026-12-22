import Testing
@testable import KhaytApp

/// UI review Dec 13, B (one vocabulary, desktop #3307): money kept for a customer is "Customer credit"
/// («رصيد العميل»), the desktop's `jp.owed_back`, in every app. The Mac's own last "owed back" was the
/// portal question's note (`portalq.overpaid_recorded`).
struct CustomerCreditWordTests {
    /// Each language's word for it, as #3307 set `jp.owed_back`.
    static let credit: [String: String] = [
        "en": "customer credit", "ar": "رصيد للعميل", "de": "Kundenguthaben", "es": "saldo a favor del cliente",
        "fr": "avoir client", "ja": "顧客の残高", "pt-BR": "crédito do cliente", "tr": "Müşteri bakiyesi",
        "zh": "客户余额",
    ]

    @Test("the portal note names customer credit in all nine languages, with its {amount}")
    func portalNote() {
        #expect(Set(Self.credit.keys) == Set(Words.supported))
        for (lang, word) in Self.credit {
            let said = Words.mine("portalq.overpaid_recorded", lang) ?? ""
            #expect(said.contains("{amount}"), "\(lang): \(said)")
            #expect(said.localizedCaseInsensitiveContains(word), "\(lang): \(said) does not say \(word)")
        }
    }

    @Test("no English word of the Mac's own says owed back")
    func noOwedBack() {
        let left = Words.own.filter { ($0.value["en"] ?? "").localizedCaseInsensitiveContains("owed back") }.map(\.key)
        #expect(left.isEmpty, "still owed back: \(left.sorted())")
    }
}

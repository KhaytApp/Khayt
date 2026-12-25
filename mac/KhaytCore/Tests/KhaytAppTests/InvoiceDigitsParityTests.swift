import Foundation
import Testing
import WebKit
@testable import KhaytApp
@testable import KhaytCore

/// The Swift digit rewrite (`DocumentDigits`) against the JavaScript pass it
/// replaced, on a real Arabic tax invoice, as WebKit draws them both.
///
/// The old pass is kept HERE, in the test, as the reference — the app runs no
/// script. The same invoice is drawn twice: once with Western digits and the
/// old pass run over the laid-out page, once with the Swift rewrite in the
/// HTML. The two pages must be the same DOM, character for character.
///
/// The invoice carries every figure a shop and ZATCA care about: the seller's
/// VAT and CR numbers, the IBAN, the buyer's CR and VAT, the totals, and an
/// inline QR SVG whose path coordinates are attributes (never text) next to a
/// `<text>` label that is text.
@MainActor
struct InvoiceDigitsParityTests {

    /// `InvoicePaper.digitPass` as it was before the port (947c9fa39^), verbatim.
    static func oldPass(_ selector: String) -> String {
        let quoted = (try? String(data: JSONEncoder().encode(selector), encoding: .utf8)) ?? "\"\""
        return """
        (function () {
          var A = '\u{0660}\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}\u{0667}\u{0668}\u{0669}';
          document.querySelectorAll(\(quoted)).forEach(function (el) {
            var walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (var n = walk.nextNode(); n; n = walk.nextNode()) {
              n.nodeValue = n.nodeValue.replace(/[0-9]/g, function (d) { return A[+d]; });
            }
          });
        })();
        """
    }

    static func invoice() async throws -> InvoiceDocument {
        let engine = try KhaytEngine()
        let settings: [String: JSONValue] = [
            "bizEn": .string("Tuwaiq Additive"), "bizAr": .string("تويق أدتف"),
            "currency": .string("SAR"), "vatEnabled": .bool(true), "vatRate": .number(15),
            "vat": .string("310123456700003"), "cr": .string("1010987654"),
            "bankName": .string("Al Rajhi"), "iban": .string("SA0380000000608010167519"),
            "accountHolder": .string("Tuwaiq Additive"),
            "phone": .string("+966 55 123 4567"), "useArabicNumerals": .bool(true),
            // ZATCA on: the invoice carries the real Phase 1 QR (lib/zatca-qr.js) and its labels.
            "enableZatca": .bool(true), "zatcaQr": .bool(true),
            // And VAT charged: a shop that charges none has no ZATCA paper (`ZatcaPaper`).
            "enableVat": .bool(true),
        ]
        let client: JSONValue = .object([
            "id": .string("C1"), "name": .string("شركة الرياض"),
            "cr": .string("2050012345"), "vat": .string("300987654300003"),
        ])
        let order: JSONValue = .object([
            "id": .string("ORD-01042"), "project": .string("Turbine bracket"), "clientId": .string("C1"),
            "price": .number(1150), "date": .string("2026-07-02"), "status": .string("completed"),
        ])
        let qr = #"<svg viewBox="0 0 29 29" width="120" height="120"><path d="M0 0h7v7H0z M22 22h7v7h-7z"/><text x="2" y="28">QR 2026</text></svg>"#
        return try await engine.invoiceHtml(
            order: order, settings: settings, clients: [client],
            currencies: ["SAR": .object(["code": .string("SAR"), "symbol": .string("﷼"), "decimals": .number(2)])],
            language: "ar",
            money: ["total": .string("1150.00"), "subtotal": .string("1000.00"),
                    "subtotalShown": .string("1000.00"), "vatAmount": .string("150.00"),
                    "vatRate": .number(15), "shipping": .number(0), "payQrSvg": .string(qr),
                    // The ZATCA QR as the Mac hands it over (Invoice.swift): a PNG data URL,
                    // whose base64 payload is an attribute and must keep every digit.
                    "qrSvg": .string(#"<img src="data:image/png;base64,iVBORw0KGgo1234567890AAAA" width="120" height="120" alt="ZATCA">"#)],
            sellerFields: ["biz": .string("Tuwaiq Additive")])
    }

    static func body(_ paper: InvoicePaper) async throws -> String {
        (try await paper.webView.evaluateJavaScript("document.body.innerHTML") as? String) ?? ""
    }

    @Test("VAT, CR, IBAN, totals and the QR: the same page as the old pass made")
    func sameAsTheOldPass() async throws {
        let doc = try await Self.invoice()
        #expect(doc.arabicNumerals, "the fixture asks for Arabic digits")
        for figure in ["310123456700003", "1010987654", "2050012345", "300987654300003", "6080 1016"] {
            #expect(doc.html.contains(figure), "the fixture invoice does not print \(figure)")
        }

        // The reference: Western digits drawn, then the old pass over the DOM.
        let western = InvoiceDocument(html: doc.html, arabicNumerals: false, selector: doc.selector)
        let before = InvoicePaper(document: western)
        try await InvoiceTests.waitUntilDrawn(before)
        _ = try await before.webView.evaluateJavaScript(Self.oldPass(doc.selector))
        let reference = try await Self.body(before)

        // The port: digits in the HTML, nothing run.
        let after = InvoicePaper(document: doc)
        try await InvoiceTests.waitUntilDrawn(after)
        let ported = try await Self.body(after)

        #expect(reference == ported, "the Swift rewrite and the old pass disagree")
        if reference != ported {
            let a = Array(reference), b = Array(ported)
            let i = (0..<min(a.count, b.count)).first { a[$0] != b[$0] } ?? min(a.count, b.count)
            let old = String(a[max(0, i - 60)..<min(a.count, i + 60)])
            let new = String(b[max(0, i - 60)..<min(b.count, i + 60)])
            Issue.record("first difference at \(i): old …\(old)… new …\(new)…")
        }
        // And the comparison is not vacuous: figures did turn, and the QR's geometry did not.
        #expect(ported.contains("٣١٠١٢٣٤٥٦٧٠٠٠٠٣") || ported.contains("١٠١٠٩٨٧٦٥٤"), "no seller number turned at all")
        // What the old pass did to each figure, written down so a reader of this test knows:
        // turned where it sits under the selector, untouched where it does not.
        for figure in ["310123456700003", "1010987654", "2050012345", "300987654300003", "6080 1016", "1150.00"] {
            let turned = String(figure.map { c in c.isASCII && c.isNumber ? Character(UnicodeScalar(0x0660 + Int(c.asciiValue! - 48))!) : c })
            print("parity: \(figure) → \(ported.contains(turned) ? "turned" : ported.contains(figure) ? "kept 0–9" : "absent")")
        }
        #expect(ported.contains("M0 0h7v7H0z"), "the QR's path data is markup and stays 0–9")
        #expect(doc.html.contains("iVBORw0KGgo1234567890AAAA"), "the fixture invoice carries the ZATCA QR")
        #expect(ported.contains("iVBORw0KGgo1234567890AAAA") && reference.contains("iVBORw0KGgo1234567890AAAA"),
                "the ZATCA QR's payload is markup: both passes keep its digits")
    }
}

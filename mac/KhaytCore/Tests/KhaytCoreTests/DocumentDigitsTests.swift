import Testing
import Foundation
@testable import KhaytCore

/// Arabic-Indic digits written into a document's HTML in Swift
/// (`DocumentDigits`), where a JavaScript pass in WebKit used to do it.
///
/// What the old pass did is the specification: the text under every element
/// the selector names, at any depth, and nothing that is markup.
struct DocumentDigitsTests {

    static let selector = ".amount, .v, .qty, td.center, td.amount, .biz-meta, .meta"
    static func ar(_ s: String) -> String { DocumentDigits.arabicIndic(s, selector: selector) }
    static func asciiDigits(_ s: String) -> Bool { s.unicodeScalars.contains { ("0"..."9").contains($0) } }

    @Test("the text under a match, at any depth, and only there")
    func textUnderMatches() {
        #expect(Self.ar(#"<span class="v">575.00</span>"#) == "<span class=\"v\">٥٧٥.٠٠</span>")
        // Nested markup keeps its shape: the old textContent bug flattened it.
        #expect(Self.ar(#"<td class="amount">1,250.50 <span class="cur">SAR</span><bdi>+966 55 123</bdi></td>"#)
                == #"<td class="amount">١,٢٥٠.٥٠ <span class="cur">SAR</span><bdi>+٩٦٦ ٥٥ ١٢٣</bdi></td>"#)
        // Outside a match: left alone.
        #expect(Self.ar(#"<p>Order 1042</p><span class="v">3</span><p>ref 77</p>"#)
                == #"<p>Order 1042</p><span class="v">٣</span><p>ref 77</p>"#)
        // `td.center` is a td's, not a div's.
        #expect(Self.ar(#"<div class="center">12</div><td class="center">12</td>"#)
                == #"<div class="center">12</div><td class="center">١٢</td>"#)
        // A class among others, any order, any case in the tag.
        #expect(Self.ar(#"<TD class="x amount  y">9</TD>"#) == #"<TD class="x amount  y">٩</TD>"#)
        // A class whose name only CONTAINS a wanted one is not it.
        #expect(Self.ar(#"<span class="value">5</span><span class="amounts">5</span>"#)
                == #"<span class="value">5</span><span class="amounts">5</span>"#)
    }

    @Test("markup keeps its digits: attributes, entities, styles, comments")
    func markupIsNotText() {
        let html = #"<div class="biz-meta" style="width:40px" data-n='12'><img src="data:image/png;base64,AB12"/>"#
            + #"&#8207;+966 &#x200F;&nbsp;5 <!-- 2026 --><br>7</div>"#
        let out = Self.ar(html)
        #expect(out.contains(#"style="width:40px""#) && out.contains(#"data-n='12'"#) && out.contains("AB12"))
        #expect(out.contains("&#8207;") && out.contains("&#x200F;"), "an entity's number is markup")
        #expect(out.contains("<!-- 2026 -->"))
        #expect(out.contains("+٩٦٦") && out.contains("&nbsp;٥") && out.contains("<br>٧"), "the text around them is turned")
        // A style or script block inside a match is not text a reader sees.
        #expect(Self.ar(#"<div class="meta"><style>.a{width:10px}</style>4</div>"#)
                == #"<div class="meta"><style>.a{width:10px}</style>٤</div>"#)
        // A ">" inside a quoted attribute does not end the tag.
        #expect(Self.ar(#"<span class="v" title="a>1">2</span>"#) == #"<span class="v" title="a>1">٢</span>"#)
    }

    @Test("a match ends at its own end tag, not at a nested one")
    func scopeEnds() {
        #expect(Self.ar(#"<div class="meta"><div>1</div>2</div>3"#) == #"<div class="meta"><div>١</div>٢</div>3"#)
        #expect(Self.ar(#"<span class="qty">1<br/>2</span>4"#) == #"<span class="qty">١<br/>٢</span>4"#)
    }

    /// The lib's own list, so a new form there (`#id`, `a b`) that this does
    /// not read fails here instead of quietly leaving 0–9 on a paper.
    @Test("every part of the desktop's selector is a form this reads")
    func selectorGrammar() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "lib/invoice-document.js")
        let text = try String(contentsOf: file, encoding: .utf8)
        let line = try #require(text.range(of: #"NUMERAL_SELECTOR = '([^']*)'"#, options: .regularExpression))
        let lib = String(text[line].split(separator: "'")[1])
        #expect(lib == Self.selector, "lib/invoice-document.js NUMERAL_SELECTOR changed: \(lib)")
        #expect(DocumentDigits.readsWhole(lib))
        #expect(!DocumentDigits.readsWhole(".v, #total"), "an id selector is not read, and says so")
    }

    /// An RTL Arabic invoice from the real document builder: every figure the
    /// selector names comes out Arabic-Indic, and the page is otherwise the
    /// same bytes (only digits changed).
    @Test("a real Arabic invoice: its figures turn, nothing else does")
    func realArabicInvoice() async throws {
        let html = try await InvoiceHijriTests.html(useHijri: false, language: "ar", arabicNumerals: false)
        #expect(html.contains("dir=\"rtl\"") || html.contains("dir='rtl'"), "the fixture is an RTL invoice")
        let out = Self.ar(html)
        #expect(out.contains("٥٦٠.٥١"), "the total turns")
        // Same length in scalars, and every changed scalar is a digit that became its Arabic-Indic twin.
        let a = Array(html.unicodeScalars), b = Array(out.unicodeScalars)
        #expect(a.count == b.count)
        var changed = 0
        for (x, y) in zip(a, b) where x != y {
            changed += 1
            #expect(("0"..."9").contains(x) && y.value == 0x0660 + (x.value - 0x30))
        }
        #expect(changed > 0)
    }

    @Test("an empty or unreadable selector changes nothing")
    func nothingToDo() {
        #expect(DocumentDigits.arabicIndic("<span class=\"v\">5</span>", selector: "") == "<span class=\"v\">5</span>")
        #expect(DocumentDigits.arabicIndic("<span class=\"v\">5</span>", selector: "#x") == "<span class=\"v\">5</span>")
    }
}

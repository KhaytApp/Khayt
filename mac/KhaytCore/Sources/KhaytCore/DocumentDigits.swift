import Foundation

/// A document's digits as Arabic-Indic (٠–٩), written into the HTML before
/// WebKit sees it.
///
/// ── WHY HERE, AND NOT IN THE PAGE ───────────────────────────────────────────
///
/// This was a JavaScript pass that `InvoicePaper` ran in WebKit after the page
/// loaded (`evaluateJavaScript`). Turki, Dec 4 2026: "any Apple tool is
/// allowed. No JavaScript." So the same rewrite is done in Swift, on the string,
/// and WebKit draws a page that already has the right digits. That also means
/// there is nothing to wait for: the paper is drawn when WebKit says so.
///
/// ── WHAT IT REWRITES, EXACTLY AS THE PASS DID ───────────────────────────────
///
/// The TEXT inside every element the selector names, at any depth (the old
/// pass walked text nodes under each match). Never markup: a tag, an
/// attribute (`style="width:40px"`, an image's data URL), an entity's number
/// (`&#8207;`, the mark that keeps a phone number the right way round), or the
/// contents of `<style>`, `<script>`, `<textarea>` and comments.
///
/// The selector is `lib/invoice-document.js NUMERAL_SELECTOR`: a list of
/// `.class` and `tag.class` (`.amount, .v, td.center, .biz-meta`). That is the
/// grammar read here; anything else in the list matches nothing, and the test
/// `DocumentDigitsTests.selectorGrammar` fails if the lib's list grows a form
/// this does not read.
public enum DocumentDigits {

    /// One `tag.class` / `.class` / `tag` from the list.
    struct Simple: Equatable {
        let tag: String?
        let classes: [String]
    }

    /// The selector list, or nil for a part this does not read.
    static func parse(_ selector: String) -> [Simple?] {
        selector.split(separator: ",").map { raw in
            let s = raw.trimmingCharacters(in: .whitespaces)
            guard !s.isEmpty, s.range(of: #"^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*$|^(?:\.[A-Za-z_][A-Za-z0-9_-]*)+$"#,
                                        options: .regularExpression) != nil else { return nil }
            let parts = s.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
            let tag = parts[0].isEmpty ? nil : parts[0].lowercased()
            return Simple(tag: tag, classes: Array(parts.dropFirst()))
        }
    }

    /// Every part of `selector` this reads (`parse` gives nil for none).
    public static func readsWhole(_ selector: String) -> Bool {
        !parse(selector).contains(nil)
    }

    static let arabic: [Character] = ["\u{0660}", "\u{0661}", "\u{0662}", "\u{0663}", "\u{0664}",
                                      "\u{0665}", "\u{0666}", "\u{0667}", "\u{0668}", "\u{0669}"]
    /// Elements with no end tag: never pushed.
    static let void: Set<String> = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link",
                                    "meta", "param", "source", "track", "wbr"]
    /// Elements whose contents are not text a reader sees.
    static let raw: Set<String> = ["style", "script", "textarea", "title"]

    /// The HTML with the digits of every matching element's text as Arabic-Indic.
    public static func arabicIndic(_ html: String, selector: String) -> String {
        let wanted = parse(selector).compactMap { $0 }
        guard !wanted.isEmpty else { return html }

        let s = Array(html.unicodeScalars)
        var out = String.UnicodeScalarView()
        out.reserveCapacity(s.count)
        /// Open elements: name, and whether it (or one above it) matched.
        var stack: [(name: String, inside: Bool)] = []
        var i = 0
        let n = s.count

        func lower(_ a: ArraySlice<Unicode.Scalar>) -> String {
            String(String.UnicodeScalarView(a)).lowercased()
        }
        func copy(_ from: Int, _ to: Int) { out.append(contentsOf: s[from..<to]) }
        func find(_ needle: String, from: Int) -> Int? {
            let k = Array(needle.unicodeScalars)
            var j = from
            while j + k.count <= n {
                if s[j..<(j + k.count)].elementsEqual(k, by: { $0.properties.lowercaseMapping == $1.properties.lowercaseMapping }) { return j }
                j += 1
            }
            return nil
        }

        while i < n {
            let c = s[i]
            if c == "<" {
                // A comment, a doctype or a processing instruction: copied whole.
                if i + 3 < n, s[i + 1] == "!", s[i + 2] == "-", s[i + 3] == "-" {
                    let end = find("-->", from: i + 4).map { $0 + 3 } ?? n
                    copy(i, end); i = end; continue
                }
                if i + 1 < n, s[i + 1] == "!" || s[i + 1] == "?" {
                    let end = find(">", from: i).map { $0 + 1 } ?? n
                    copy(i, end); i = end; continue
                }
                let closing = i + 1 < n && s[i + 1] == "/"
                var j = i + (closing ? 2 : 1)
                let nameStart = j
                while j < n, s[j].properties.isAlphabetic || ("0"..."9").contains(s[j]) || s[j] == "-" { j += 1 }
                let name = lower(s[nameStart..<j])
                if name.isEmpty { out.append(c); i += 1; continue }   // a bare "<" in text
                // The tag's end, past quoted attribute values (a ">" in a value is not the end).
                var quote: Unicode.Scalar? = nil
                while j < n {
                    let d = s[j]
                    if let q = quote { if d == q { quote = nil } }
                    else if d == "\"" || d == "'" { quote = d }
                    else if d == ">" { break }
                    j += 1
                }
                let end = min(j + 1, n)
                let tagText = String(String.UnicodeScalarView(s[i..<end]))
                copy(i, end); i = end
                if closing {
                    if let k = stack.lastIndex(where: { $0.name == name }) { stack.removeSubrange(k...) }
                    continue
                }
                let selfClosing = tagText.hasSuffix("/>")
                if raw.contains(name) {
                    // Copied as it is up to its own end tag.
                    let close = find("</" + name, from: i) ?? n
                    copy(i, close); i = close
                    continue
                }
                if void.contains(name) || selfClosing { continue }
                let classes = Self.classes(in: tagText)
                let matches = wanted.contains { w in
                    (w.tag == nil || w.tag == name) && w.classes.allSatisfy(classes.contains)
                }
                stack.append((name, (stack.last?.inside ?? false) || matches))
                continue
            }
            if c == "&" {
                // An entity is markup: `&#1234;`, `&#x1F;`, `&frac12;` keep their digits.
                var j = i + 1
                while j < n, j - i <= 32, s[j] != ";", s[j] != "<", s[j] != "&", !s[j].properties.isWhitespace { j += 1 }
                if j < n, s[j] == ";" { copy(i, j + 1); i = j + 1; continue }
                out.append(c); i += 1; continue
            }
            if stack.last?.inside == true, c.value >= 0x30, c.value <= 0x39 {
                out.append(contentsOf: arabic[Int(c.value - 0x30)].unicodeScalars)
            } else {
                out.append(c)
            }
            i += 1
        }
        return String(out)
    }

    /// The class tokens of one start tag.
    static func classes(in tag: String) -> Set<String> {
        guard let r = tag.range(of: #"\sclass\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#,
                                options: [.regularExpression, .caseInsensitive]) else { return [] }
        var v = String(tag[r])
        v = String(v[v.index(after: v.firstIndex(of: "=")!)...]).trimmingCharacters(in: .whitespaces)
        if let f = v.first, f == "\"" || f == "'" { v = String(v.dropFirst().dropLast()) }
        return Set(v.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" || $0 == "\u{0C}" }).map(String.init))
    }
}

import Foundation
import Testing
@testable import KhaytApp

/// One word for a job: «الطلب».
///
/// The desktop and the iPhone call a job «الطلب»; the Mac said «العمل» in some
/// places and «المهمة» in others, so the same record had three names across
/// the apps and two inside this one. Turki, Nov 28: "yes one word".
///
/// A string whose English says "job" must not call it «العمل», «المهمة» or any
/// of their forms. «العمل» stays where it means WORK or LABOUR (labour cost,
/// working hours, "keeps working"), and «المهمة» where it means a maintenance
/// TASK: those strings do not say "job" in English, so this does not read them.
/// A string that says "job" AND uses the word for work is named in `mixed`.
struct ArabicJobWordTests {

    /// The words for a job this app no longer uses, with their attached prefixes.
    static let retired: Set<String> = [
        "العمل", "عمل", "عملاً", "عملا", "عملان", "والعمل", "بالعمل",
        "الأعمال", "أعمال", "للأعمال", "والأعمال", "بالأعمال",
        "المهمة", "مهمة", "بمهمة", "المهام", "مهام",
    ]

    /// Strings that say "job" in English and ALSO use the word for work, or for
    /// a printer's own print history, which is not the shop's job record.
    static let mixed: [String: String] = [
        "mac.operators_hint": "«ساعات عمله» and «عمل كل شخص» are a person's working hours and work; the job is already «الطلب».",
        "mac.pw_no_history": "The PRINTER's own job history («سجل مهام»), not Khayt's job record.",
        "mac.pw_no_history_any": "The same, for a printer of unknown kind.",
        "mac.history_read": "Jobs read from the PRINTER's own history.",
        "mac.wab_hint": "«واتساب للأعمال» is the product's name, WhatsApp Business; the job is already «الطلب».",
    ]

    static func entries() throws -> [(key: String, en: String, ar: String)] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/Words.swift")
        let text = try String(contentsOf: file, encoding: .utf8)
        let pattern = try Regex(#""([a-z0-9_.]+)":\s*\[\s*"en":\s*"((?:[^"\\]|\\.)*)",\s*"ar":\s*"((?:[^"\\]|\\.)*)""#)
        return text.matches(of: pattern).compactMap { m in
            guard let k = m.output[1].substring, let e = m.output[2].substring, let a = m.output[3].substring else { return nil }
            return (String(k), String(e), String(a))
        }
    }

    static func arabicWords(_ s: String) -> Set<String> {
        var out: Set<String> = []
        var word = ""
        for scalar in s.unicodeScalars {
            if (0x0600...0x06FF).contains(scalar.value) { word.unicodeScalars.append(scalar) } else {
                if !word.isEmpty { out.insert(word); word = "" }
            }
        }
        if !word.isEmpty { out.insert(word) }
        return out
    }

    @Test("a string that says job in English says «الطلب» in Arabic")
    func oneWord() throws {
        let all = try Self.entries()
        #expect(all.count > 3000, "Words.swift moved or changed shape: this test is reading nothing")
        let job = try Regex(#"(?i)\bjobs?\b"#)
        var offences: [String] = []
        for (key, en, ar) in all where Self.mixed[key] == nil && en.contains(job) {
            let found = Self.arabicWords(ar).intersection(Self.retired)
            if !found.isEmpty { offences.append("\(key): \(found.sorted().joined(separator: ", ")) in «\(ar.prefix(80))»") }
        }
        #expect(offences.isEmpty, Comment(rawValue: """
            \(offences.count) Arabic string(s) call a job something other than «الطلب»:
            \(offences.joined(separator: "\n"))
            Use «الطلب» / «الطلبات», with the words around it agreeing (it is masculine). \
            If the string also means work or labour, name it in `mixed` with why.
            """))
    }

    /// The widget's strings live apart, in `.strings` files, English beside Arabic.
    @Test("the widget says «الطلب» too")
    func widget() throws {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytWidgets/Localization")
        func read(_ lang: String) throws -> [String: String] {
            let text = try String(contentsOf: dir.appending(path: "\(lang).lproj/Localizable.strings"), encoding: .utf8)
            let line = try Regex(#""([^"]+)"\s*=\s*"((?:[^"\\]|\\.)*)";"#)
            return Dictionary(text.matches(of: line).compactMap { m in
                m.output[1].substring.flatMap { k in m.output[2].substring.map { (String(k), String($0)) } }
            }, uniquingKeysWith: { a, _ in a })
        }
        let en = try read("en"), ar = try read("ar")
        #expect(!en.isEmpty && !ar.isEmpty, "the widget's strings moved")
        let job = try Regex(#"(?i)\bjobs?\b"#)
        let offences = en.filter { $0.value.contains(job) }.compactMap { key, _ -> String? in
            guard let a = ar[key], !Self.arabicWords(a).intersection(Self.retired).isEmpty else { return nil }
            return "\(key): «\(a)»"
        }
        #expect(offences.isEmpty, Comment(rawValue: offences.sorted().joined(separator: "\n")))
    }

    @Test("the strings named as mixed still exist and still say job")
    func mixedIsCurrent() throws {
        let all = Dictionary(try Self.entries().map { ($0.key, $0.en) }, uniquingKeysWith: { a, _ in a })
        for key in Self.mixed.keys {
            let en = try #require(all[key], "\(key) is gone: take it out of `mixed`")
            #expect(en.range(of: #"(?i)\bjobs?\b"#, options: .regularExpression) != nil, "\(key) no longer says job")
        }
    }

    @Test("the edit sheet's title is «تعديل الطلب»")
    func theTitle() throws {
        let all = Dictionary(try Self.entries().map { ($0.key, $0.ar) }, uniquingKeysWith: { a, _ in a })
        #expect(all["mac.edit_job"] == "تعديل الطلب")
        #expect(all["mac.job"] == "الطلب")
        #expect(all["mac.new_job"] == "طلب جديد")
    }
}

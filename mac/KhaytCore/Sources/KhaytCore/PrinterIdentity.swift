import Foundation

/// Is a file made for THIS printer? Asked before a project is sliced and after
/// Khayt sliced it: a Bambu A1's project, sliced as it stands, is the A1's own
/// start G-code and moves, and a U1 would run them (Dec 22 2026).
///
/// The Swift side of `lib/send-checks.js samePrinter`, step for step: the same printer
/// is written many ways ("Bambu Lab A1 0.4 nozzle", "snapmaker-u1", "MK4ISMMU3", "N2S",
/// "Bambu Lab A1 - left"), and an A1 is not an A1 mini. Three answers, because "not
/// sure" is neither: 'other' refuses a shop's file, so it is said only of two models
/// that are both known, or of two makers. `test/fixtures/send-rule-vectors.json`.
public enum PrinterIdentity {
    public enum Verdict: String, Sendable, Equatable { case same, other, unknown }

    struct Model: Equatable {
        var vendor: String?
        var core: String
        /// A model on the list.
        var known: Bool
        /// The maker was written, not worked out.
        var said: Bool
    }

    /// `file`: the names the file gives for its printer (its model, its preset).
    /// `machine`: what the shop recorded as the printer's MODEL. What it CALLS the
    /// printer is not asked: one named "A1" with no model recorded may be an A1 mini.
    public static func verdict(file: [String], machine: [String]) -> Verdict {
        // A machine recorded as "Generic FDM printer" has no model recorded.
        let mine = machine.filter { !blank($0) && parse($0) != nil }
        // Two different models on one machine: nobody can tell which it is.
        for (i, m) in mine.enumerated() where mine.dropFirst(i + 1).contains(where: { compare(m, $0) == .other }) { return .unknown }
        var same = false, differs = false
        for f in file where !blank(f) {
            let answers = mine.map { compare(f, $0) }
            if answers.contains(.same) { same = true } else if answers.contains(.other) { differs = true }
        }
        // The file's model and its preset disagree (a Creality K1 preset that says
        // K1 Max, or a preset renamed after another printer): not sure.
        if same, differs { return .unknown }
        return same ? .same : differs ? .other : .unknown
    }

    static func compare(_ a: String, _ b: String) -> Verdict {
        guard let x = parse(a), let y = parse(b) else { return .unknown }
        if x.vendor != y.vendor {
            if x.said, y.said { return .other }
            // "X1" is Bambu's by custom, not by what was written: it may be a Tronxy X1.
            return x.core != y.core && x.known && y.known ? .other : .unknown
        }
        if x.core == y.core { return .same }
        // "Voron 2.4" and "Voron 2.4 350": one of them does not say its size.
        let (short, long) = x.core.count < y.core.count ? (x.core, y.core) : (y.core, x.core)
        if long.hasPrefix(short), long.dropFirst(short.count).wholeMatch(of: /[0-9]{3}/) != nil { return .unknown }
        return x.known && y.known ? .other : .unknown
    }

    static func parse(_ raw: String) -> Model? {
        // A name is a few words; a longer one is not a name.
        var s = String(raw.prefix(200)).lowercased().replacing("_", with: " ")
        // "Prusa CORE One && CORE One+": the first names the printer.
        if let amp = s.firstIndex(of: "&") { s = String(s[..<amp]) }
        // In brackets, only a word that makes it another printer counts: "A1 (mini)".
        var aside: [String] = []
        for m in s.matches(of: /\(([^)]*)\)/) {
            aside += wordsOf(m.output.1).filter { variant.contains($0) || bare[$0] != nil }
        }
        s = s.replacing(/\([^)]*\)/, with: " ")
        // The nozzle, and whatever a preset adds after it.
        s = s.replacing(/(?:hf\s*|\b)[0-9]+(?:\.[0-9]+)?\s*(?:mm)?\s*nozzle.*$/.wordBoundaryKind(.simple), with: " ")
        // "0.4 HF nozzle", "0.4 High-Speed nozzle", "HS Nozzle".
        s = s.replacing(/\b[0-9]+\.[0-9]+\s+[a-z\-]+\s+nozzle.*$/.wordBoundaryKind(.simple), with: " ")
        s = s.replacing(/\bhs nozzle.*$/.wordBoundaryKind(.simple), with: " ")
        // The shop's own count: "A1 #2".
        s = s.replacing(/#\s*[0-9]+/, with: " ")
        // "Voron2 350", the slicer's id for a Voron 2.4 of 350 mm; "2.4r2", its revision.
        s = s.replacing(/^voron2 (?=[0-9])/, with: "voron 2.4 ").replacing(/^voron2 (?=[a-z])/, with: "voron ")
        s = s.replacing(/\b([0-9]\.[0-9])r[0-9]\b/.wordBoundaryKind(.simple)) { $0.output.1 }
        // After a spaced dash is the shop's own label.
        let dash = s.firstMatch(of: /\s[\-–—]\s/)?.range.lowerBound
        let head = wordsOf(s[..<(dash ?? s.endIndex)])
        let all = head + (dash.map { wordsOf(s[$0...]) } ?? []) + aside
        guard !all.isEmpty, !all.contains(where: unnamed.contains) else { return nil }
        let makers = Set(all.compactMap { vendors[$0] })
        let plain: (String) -> Bool = { vendors[$0] == nil && !noise.contains($0) && $0 != "+" }
        let words = all.filter(plain), label = head.filter(plain).count
        guard !words.isEmpty else { return nil }
        // Two makers in one name: nobody can tell whose it is.
        if makers.count > 1 { return Model(vendor: nil, core: words.joined(), known: false, said: false) }
        let said = makers.count == 1
        var vendor = makers.first
        if !said {
            let short = core(nil, words)
            if short.prefixMatch(of: /(?:mk[0-9]|mini(?:is|mmu)|xl|coreone)/) != nil { vendor = "prusa" }
            else if let maker = bare[short] { vendor = maker }
            else if short != "mini" {
                // Another model with one maker only ("KP3S"): enough to match, not to differ.
                let whose = models.keys.filter { isModel($0, core($0, words)) }
                if whose.count == 1 { return Model(vendor: whose[0], core: core(whose[0], words), known: false, said: said) }
            }
        }
        // Not named `core`: an older Swift compiler then takes the calls above for calls of this value.
        let own = core(vendor, words)
        if let vendor, isModel(vendor, own) { return Model(vendor: vendor, core: own, known: true, said: said) }
        if let within = modelWithin(vendor, words, label) { return Model(vendor: within.vendor, core: within.core, known: true, said: said) }
        return own.isEmpty ? nil : Model(vendor: vendor, core: own, known: false, said: said)
    }

    /// Some words of a name, joined and spelt one way.
    private static func core(_ vendor: String?, _ words: some Collection<String>) -> String {
        var core = words.joined().replacing(".", with: "")
        if vendor == "prusa" {
            // PrusaSlicer's codes: MK4ISMMU3, XL5IS, MINIIS; a "+" is the same printer.
            // How many heads an XL or an INDX has is the head checks' question.
            core = core.replacing("+", with: "").replacing(/mmu[0-9]?s?$/, with: "").replacing(/is$/, with: "")
                .replacing(/^i3/, with: "").replacing(/^xl(?:[0-9]t?)?$/, with: "xl")
                .replacing(/^coreoneindx[0-9]?t?$/, with: "coreoneindx")
        } else { core = core.replacing("+", with: "plus") }
        if vendor == "voron" { core = core.replacing(/^v(?=[0-9])/, with: "") }
        if vendor == "flashforge" { core = core.replacing(/series$/, with: "") }
        return aliases[core] ?? core
    }

    /// Is it a model on the list? A Voron's is its model and its size: "24350".
    private static func isModel(_ vendor: String, _ core: String) -> Bool {
        guard let set = models[vendor] else { return false }
        return set.contains(core) || (vendor == "voron" && set.contains(core.replacing(/[0-9]{3}$/, with: "")))
    }

    /// The one known model inside a name with more words ("Bambu Lab A1 - left"), or nil:
    /// none, two of them, or a word beside it that could make it another. `label`: where the
    /// words after a dash begin.
    private static func modelWithin(_ vendor: String?, _ words: [String], _ label: Int) -> (vendor: String, core: String)? {
        var runs: [(i: Int, j: Int, vendor: String, core: String)] = []
        for i in words.indices {
            for j in stride(from: words.count, to: i, by: -1) {
                let said = words[i..<j]
                guard let v = vendor ?? bare[core(nil, said)] else { continue }
                let c = core(v, said)
                if isModel(v, c) { runs.append((i, j, v, c)) }
            }
        }
        guard var best = runs.first else { return nil }
        // The longest wins, so an A1 mini is never read as an A1.
        for r in runs where r.j - r.i > best.j - best.i { best = r }
        if runs.contains(where: { ($0.i < best.i || $0.j > best.j) && $0.core != best.core }) { return nil }
        // With no maker said, a word in front may be one: "Chuanying X1" is not Bambu's.
        if vendor == nil, best.i > 0 { return nil }
        let plain = words.enumerated().allSatisfy { i, w in
            (i >= best.i && i < best.j) || harmless.contains(w) || w.wholeMatch(of: /[01]?\.[0-9]+(?:mm)?/) != nil
                || (i >= label && w.utf16.count > 1 && !w.unicodeScalars.contains { digit($0) || $0 == "+" } && !variant.contains(w))
        }
        return plain ? (best.vendor, best.core) : nil
    }

    private static func digit(_ c: Unicode.Scalar) -> Bool { ("0"..."9").contains(c) }

    /// A name's words, in one spelling. Letters of another script are words too: they may
    /// name a model ("A1 نانو").
    private static func wordsOf(_ s: some StringProtocol) -> [String] {
        let all = Array(s.unicodeScalars)
        func latin(_ c: Unicode.Scalar) -> Bool { ("a"..."z").contains(c) || digit(c) }
        var words: [String.UnicodeScalarView] = [.init()]
        for (i, c) in all.enumerated() {
            guard letter(c) || number(c) || mark(c) || c == "." || c == "+" else { words.append(.init()); continue }
            words[words.count - 1].append(c)
            guard i + 1 < all.count else { break }
            // "A1ميني" is two words.
            if c.isASCII ? !all[i + 1].isASCII : latin(all[i + 1]) { words.append(.init()) }
        }
        return words.filter { $0.contains { letter($0) || number($0) } }.map { let w = String($0); return spelt[w] ?? w }
    }
    private static func letter(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: true
        default: false
        }
    }
    private static func number(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .decimalNumber, .letterNumber, .otherNumber: true
        default: false
        }
    }
    private static func mark(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: true
        default: false
        }
    }

    /// Does the shop's tick "this file is for <printer>" answer for these names? `shown`:
    /// what was shown beside it ("This file says: …"). It answers for a file that names no
    /// printer, or only names that were shown, letter for letter; never for names that
    /// disagree with one another, or a model known to be another.
    public static func tickCovers(_ shown: [String]?, _ said: [String], machineRow row: JSONValue?) -> Bool {
        guard let shown else { return false }
        func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
        let seen = Set(shown.map(trim)), said = said.filter { !blank($0) }
        guard said.allSatisfy({ seen.contains(trim($0)) }) else { return false }
        for (i, a) in said.enumerated() where said.dropFirst(i + 1).contains(where: { compare(a, $0) == .other }) { return false }
        let mine = models(ofMachine: row).filter { parse($0) != nil }
        return !said.contains { n in !mine.isEmpty && mine.allSatisfy { compare(n, $0) == .other } }
    }

    // MARK: - What a file says

    static func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The printer names in a sliced file's comments (`lib/gcode-parse.js
    /// parsePrinterNames`): Orca, Bambu Studio and PrusaSlicer's model, then preset,
    /// then Cura's header. The first of each.
    public static func names(inGcode text: String) -> [String] {
        var model: String?, preset: String?, cura: String?
        text.enumerateLines { line, stop in
            if model == nil { model = value(line, "printer_model") }
            if preset == nil { preset = value(line, "printer_settings_id") }
            if cura == nil, line.hasPrefix(";TARGET_MACHINE.NAME:") { cura = String(line.dropFirst(21)) }
            if model != nil, preset != nil { stop = true }
        }
        var out: [String] = []
        for v in [model, preset, cura] { if let v { add(v, to: &out) } }
        return out
    }

    /// The printer MODEL a sliced file names, never its preset, which a shop may rename.
    public static func model(inGcode text: String) -> String? {
        var model: String?
        text.enumerateLines { line, stop in
            model = value(line, "printer_model")
            stop = model != nil
        }
        var out: [String] = []
        if let model { add(model, to: &out) }
        return out.first
    }

    /// The printer names in a project's settings: Orca and Bambu Studio's JSON.
    public static func names(inProject config: JSONValue?) -> [String] {
        guard case .object(let o)? = config else { return [] }
        var out: [String] = []
        for key in ["printer_model", "printer_settings_id"] {
            if case .string(let s)? = o[key] { add(s, to: &out) }
        }
        return out
    }

    private static func value(_ line: String, _ key: String) -> String? {
        let space: (Character) -> Bool = { $0 == " " || $0 == "\t" }
        var rest = line.drop(while: space)
        guard rest.first == ";" else { return nil }
        rest = rest.dropFirst().drop(while: space)
        guard rest.prefix(key.count).lowercased() == key else { return nil }
        rest = rest.dropFirst(key.count).drop(while: space)
        guard rest.first == "=" || rest.first == ":" else { return nil }
        return String(rest.dropFirst())
    }

    private static func add(_ raw: String, to out: inout [String]) {
        let v = String(raw.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\""))).prefix(200))
        if !v.isEmpty, !out.contains(v) { out.append(v) }
    }

    /// Whether Khayt can check files against what the shop recorded as the machine's model:
    /// nothing recorded, only names it does not know ("A1 workshop"), or a model it knows.
    public enum Recorded: Sendable { case none, unclear, known }
    public static func recorded(machineRow row: JSONValue?) -> Recorded {
        let all = models(ofMachine: row)
        return all.isEmpty ? .none : all.contains { parse($0)?.known == true } ? .known : .unclear
    }

    /// What the shop recorded as a machine's model, from its row.
    public static func models(ofMachine row: JSONValue?) -> [String] {
        guard case .object(let o)? = row else { return [] }
        return ["printerModelName", "printerModel", "model"].compactMap {
            if case .string(let s)? = o[$0], !blank(s) { return s }
            return nil
        }
    }
}

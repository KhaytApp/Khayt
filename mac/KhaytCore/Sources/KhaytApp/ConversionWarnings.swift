import SwiftUI
import AppKit
import KhaytCore

/// One thing the converter asks the shop to check, and the files it is about.
struct ConversionWarning: Equatable, Sendable {
    let text: String
    var files: [String]
}

extension Converter {

    /// Everything the shared rule's report asks the shop to check: the coded
    /// `notices` first, in the shop's language, then the `warnings`, in the
    /// English they are written in. "The slicer may ask, you can continue"
    /// (`gcode_expected`) asks for nothing, so it goes last: never above a
    /// warning, and never in the place of one the banner has room for.
    ///
    /// A notice's `text` is the same sentence among the warnings, so that one
    /// is said once. Whatever cannot be matched or read is shown as it was
    /// written: twice is better than not at all.
    static func warnings(_ report: JSONValue?, words: Words) -> [String] {
        guard case .object(let o)? = report else { return [] }
        func rows(_ key: String) -> [JSONValue] { if case .array(let a)? = o[key] { return a }; return [] }
        func written(_ row: JSONValue) -> String {
            if case .string(let s) = row { return s }
            return (try? JSONEncoder().encode(row)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        }
        var english = rows("warnings").map(written)
        var said: [String] = [], calm: [String] = []
        for row in rows("notices") {
            guard case .object(let notice) = row, case .string(let code)? = notice["code"] else {
                said.append(written(row)); continue
            }
            var vars: [String: JSONValue] = [:]
            if case .object(let v)? = notice["vars"] { vars = v }
            var text: String?
            if case .string(let t)? = notice["text"] { text = t }
            let key = "conv." + code, sentence = words.callIt(key, vars)
            // A code this app has no words for: its English, never the key.
            let line = sentence == key ? text ?? written(row) : sentence
            if code == "gcode_expected" { calm.append(line) } else { said.append(line) }
            if let text, let at = english.firstIndex(of: text) { english.remove(at: at) }
        }
        return said + english + calm
    }
}

/// ── EVERY CONVERSION GOES THROUGH THESE TWO ─────────────────────────────────
///
/// The report came back from the engine and all three ways to convert threw it
/// away: "the converted file could not be re-validated" was never on screen.
/// The warnings are kept here, where the conversion is run, so a caller has
/// nothing to remember (`ConversionWarningsTests` holds the callers to it).
extension Shop {

    /// `asks` where someone is there to answer (one file): a conversion that would leave out one
    /// of the file's own stops is asked about, and a yes converts again without it. A no throws
    /// `CancellationError`, with nothing written. Several files at once are never asked: the
    /// question is thrown, and is the reason that file was not converted.
    func runConversion(_ source: URL, into destination: URL, options: [String: JSONValue],
                       engine: KhaytEngine, asks: Bool = false) async throws {
        let result: Converter.Result
        do {
            result = try await Converter.convert(source, into: destination, options: options, engine: engine)
        } catch let question as Converter.Failure where asks && question.isQuestion {
            guard askLeaveOutStops(question.said(words), words) else { throw CancellationError() }
            result = try await Converter.convert(source, into: destination,
                                                 options: options.merging(["leaveOutStops": .bool(true)]) { $1 }, engine: engine)
        }
        keepWarnings(result.report, of: result.url)
    }

    /// "Leave this out?", asked as the save panel before it was.
    static func leaveOutStopsAlert(_ question: String, _ words: Words) -> Bool {
        leaveOutStopsBox(question, words).runModal() == .alertFirstButtonReturn
    }

    /// CANCEL IS THE DEFAULT (decided Dec 24): Return never drops a stop the file came with.
    static func leaveOutStopsBox(_ question: String, _ words: Words) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = words.callIt("conv.stop_lost_title")
        alert.informativeText = question
        alert.addButton(withTitle: words.callIt("conv.stop_lost_go")).keyEquivalent = ""
        let cancel = alert.addButton(withTitle: words.callIt("common.cancel"))
        cancel.keyEquivalent = "\r"
        // Escape cancels too. A button has one key, so an unseen one presses Cancel for it.
        let escape = NSButton(title: "", target: cancel, action: #selector(NSButton.performClick(_:)))
        escape.keyEquivalent = "\u{1b}"
        escape.isBordered = false
        escape.setAccessibilityElement(false)
        escape.frame = .zero
        alert.accessoryView = escape
        return alert
    }

    /// Why files of a batch were not converted, each by name. The first few: every row of the
    /// sheet has its own reason too.
    static func batchProblem(_ failed: [(name: String, why: String)]) -> String? {
        guard !failed.isEmpty else { return nil }
        let most = 5
        var lines = failed.prefix(most).map { "\u{2068}\($0.name)\u{2069}: \u{2068}\($0.why)\u{2069}" }
        if failed.count > most { lines.append("+" + Money.quantity(Double(failed.count - most), decimals: 0)) }
        return lines.joined(separator: "\n")
    }

    func runPlateSplit(_ source: URL, into folder: URL, options: [String: JSONValue],
                       bindMeshes: Bool, engine: KhaytEngine) async throws -> [Converter.PlateResult] {
        let results = try await Converter.convertPlates(source, into: folder, options: options,
                                                        bindMeshes: bindMeshes, engine: engine)
        for result in results { if let url = result.url { keepWarnings(result.report, of: url) } }
        return results
    }

    /// Added to what is there: a warning stays until the shop closes it, so
    /// `clearLastOutcome` leaves these alone. Each names its file, which is
    /// what keeps two conversions' warnings apart; one said of several files
    /// is said once.
    private func keepWarnings(_ report: JSONValue?, of url: URL) {
        let file = url.lastPathComponent
        for text in Converter.warnings(report, words: words) {
            if let at = convertWarnings.firstIndex(where: { $0.text == text }) {
                if !convertWarnings[at].files.contains(file) { convertWarnings[at].files.append(file) }
            } else {
                convertWarnings.append(ConversionWarning(text: text, files: [file]))
            }
        }
    }
}

/// "Check before you print": what a finished conversion warned about. The
/// heading is the shop's language, and so is every warning with a code; the
/// older ones are the shared rule's own English.
struct ConversionWarningsBanner: View {
    let shop: Shop
    @State private var all = false
    /// More than this and the rest wait behind a button that says how many.
    static let first = 5

    var body: some View {
        let warnings = shop.convertWarnings
        if !warnings.isEmpty {
            if all && warnings.count > Self.first {
                ScrollView { banner(warnings) }.frame(maxHeight: 260)
            } else {
                banner(Array(warnings.prefix(Self.first)))
            }
        }
    }

    private func banner(_ shown: [ConversionWarning]) -> some View {
        Banner(text: Self.said(shown, shop.words), symbol: "exclamationmark.triangle", tint: Khayt.attention) {
            if shown.count < shop.convertWarnings.count {
                Button(shop.words.callIt("mac.cv_check_all", [
                    "n": .string(Money.quantity(Double(shop.convertWarnings.count), decimals: 0))])) { all = true }
            }
            BannerClose(words: shop.words) { all = false; shop.convertWarnings = [] }
        }
    }

    /// Isolated (U+2068 … U+2069), or an English sentence in an Arabic window
    /// puts its full stop at the wrong end.
    static func said(_ warnings: [ConversionWarning], _ words: Words) -> String {
        ([words.callIt("mac.cv_check_first")] + warnings.map { w in
            "\u{2068}" + w.files.joined(separator: ", ") + "\u{2069}: \u{2068}" + w.text + "\u{2069}"
        }).joined(separator: "\n")
    }
}

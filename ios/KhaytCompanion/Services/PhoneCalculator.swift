import Foundation
import Observation
import KhaytCore

/// What should I charge for this? Answered on the phone.
///
/// ── WHY NOT THE MAC'S /api/quote ─────────────────────────────────────────
///
/// The first quote sheet (`QuoteSheet`) sent seven numbers to the Mac and
/// drew what came back, so it worked only within reach of the Mac, at
/// Khayt's opening rates, on whatever the shop typed for a spool's price. The
/// phone has carried the shop's book and the engine since the offline work:
/// its spools, printers, presets, consumables and settings. So this prices a
/// part exactly as the Mac's calculator does, with the same calls:
///
/// - the part is `CalculatorPart.input` (KhaytCore), which the Mac's
///   `CalculatorModel` builds through too;
/// - its cost is `lib/calculator-cost.js` through `KhaytEngine.costPart`, at
///   the rates `lib/print-rates.js` resolves for the preset and machine;
/// - its price is `lib/pricing.js` `quoteTotal`, given
///   `CalculatorPart.quoteInput`.
///
/// Not one line of arithmetic is written here. A figure typed into a rate is
/// sent as part of the part, where the shared rule already lets it win.
struct CalculatorShelf: Sendable, Equatable {
    struct Spool: Identifiable, Sendable, Equatable {
        var id: String { costing.id }
        let costing: CalculatorPart.Spool
        let label: String
        let hex: String?
        /// A spool with no price costs its filament at nothing; the screen says so.
        var hasPrice: Bool { (costing.cost ?? 0) > 0 }
    }

    struct Named: Identifiable, Sendable, Equatable {
        let id: String
        let name: String
    }

    var spools: [Spool] = []
    var machines: [Named] = []
    var presets: [Named] = []
    var consumables: [CalculatorPart.ShelfItem] = []
    var currency: String?

    /// Read out of a book. Spools are the store's spelling (`spoolWeight`, or
    /// the wire's `weightTotal`); a row with no id is skipped.
    ///
    /// A spool is costed at what it costs a JOB (`CalculatorPart.netCost`):
    /// net of the tax on its receipt when the shop reclaims tax, as the Mac,
    /// the desktop and the LAN and AI quotes cost it. Gross, a VAT-registered
    /// shop's every price carried the tax it gets back.
    static func from(_ store: [String: JSONValue], reclaimsTax: Bool) -> CalculatorShelf {
        func rows(_ key: String) -> [[String: JSONValue]] {
            guard case .array(let r)? = store[key] else { return [] }
            return r.compactMap { if case .object(let o) = $0 { return o } else { return nil } }
        }
        func text(_ v: JSONValue?) -> String? {
            guard case .string(let s)? = v else { return nil }
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        func number(_ v: JSONValue?) -> Double? {
            switch v {
            case .number(let n)? where n.isFinite: return n
            case .string(let s)?: return Double(s).flatMap { $0.isFinite ? $0 : nil }
            default: return nil
            }
        }
        var shelf = CalculatorShelf()
        shelf.spools = rows("inventory").compactMap { o in
            guard let id = text(o["id"]) else { return nil }
            let material = text(o["material"]) ?? text(o["materialType"]) ?? ""
            let paid = number(o["cost"])
            let cost = paid.map { CalculatorPart.netCost(paid: $0, vatAmount: number(o["vatAmount"]), reclaims: reclaimsTax) }
            let costing = CalculatorPart.Spool(id: id, material: material, cost: cost,
                                               spoolWeight: number(o["spoolWeight"]) ?? number(o["weightTotal"]),
                                               color: text(o["color"]))
            let label = [text(o["brand"]), material.isEmpty ? nil : material, text(o["colorName"])]
                .compactMap { $0 }.joined(separator: " ")
            return Spool(costing: costing, label: label.isEmpty ? id : label, hex: text(o["color"]))
        }
        shelf.machines = rows("machines").compactMap { o in
            text(o["id"]).map { Named(id: $0, name: text(o["name"]) ?? $0) }
        }
        shelf.presets = rows("printers").compactMap { o in
            text(o["id"]).map { Named(id: $0, name: text(o["name"]) ?? $0) }
        }
        shelf.consumables = rows("consumables").compactMap { o in
            text(o["id"]).map { CalculatorPart.ShelfItem(id: $0, name: text(o["name"]), cost: number(o["cost"])) }
        }
        if case .object(let s)? = store["settings"] { shelf.currency = text(s["currency"]) }
        return shelf
    }
}

/// One calculation, asked of the book.
struct CalculatorQuestion: Sendable, Equatable {
    var lines: [CalculatorPart.Line]
    var purge: Double
    var hours: Double
    var qty: Int
    var machineId: String?
    var presetId: String?
    /// Only the rates actually typed — see `PhoneCalculator.typedRates`.
    var rates: [String: Double]
    var pieces: [(id: String, qty: Double)]
    var margin: Double
    var discount: Double
    var rush: Bool

    static func == (a: Self, b: Self) -> Bool {
        a.lines == b.lines && a.purge == b.purge && a.hours == b.hours && a.qty == b.qty
            && a.machineId == b.machineId && a.presetId == b.presetId && a.rates == b.rates
            && a.pieces.map(\.id) == b.pieces.map(\.id) && a.pieces.map(\.qty) == b.pieces.map(\.qty)
            && a.margin == b.margin && a.discount == b.discount && a.rush == b.rush
    }
}

/// Why the calculator gives no price.
enum CalculatorProblem: LocalizedError, Equatable {
    /// The shop's overhead per print hour could not be worked out. A price
    /// without it would be lower than the Mac's, so none is shown.
    case overheadUnknown

    var errorDescription: String? {
        switch self {
        case .overheadUnknown: return L10n.tr("calc.overhead_unknown")
        }
    }
}

struct CalculatorAnswer: Sendable, Equatable {
    /// One piece's cost, its split, and the rates it was costed at.
    let costed: KhaytEngine.CostedPart
    let quoted: QuoteTotal
    let qty: Int

    /// What the whole order costs the shop to make.
    var cost: Double { costed.cost * Double(qty) }
    /// The shop's fixed costs this order's print hours carry: 0 unless the
    /// shop turned that line on (`lib/overhead-rate.js`). A cost, so it is
    /// not part of what the shop keeps.
    var overhead: Double { quoted.overhead ?? 0 }
    /// What the shop keeps once the job and its share of the rent are paid.
    var keeps: Double { quoted.subtotal - cost - overhead }
    /// What the customer pays for each piece.
    var perPiece: Double { quoted.total / Double(max(1, qty)) }
}

extension BookReader {

    /// What the calculator can choose from.
    func calculatorShelf() async throws -> CalculatorShelf { await shelf(try wholeBook()) }

    /// The shelf of `store`, costed by whether the shop reclaims tax.
    func shelf(_ store: [String: JSONValue]) async -> CalculatorShelf {
        var reclaims = false
        if case .object(let s)? = store["settings"], let engine = try? sharedEngine() {
            reclaims = (try? await engine.taxProfile(settings: s))?.isRegistered ?? false
        }
        return CalculatorShelf.from(store, reclaimsTax: reclaims)
    }

    /// What a part WOULD be costed at for this preset and machine, before
    /// anything is typed over it — `lib/print-rates.js`, never restated here.
    func calculatorRates(machineId: String?, presetId: String?) async throws -> [String: Double] {
        let store = try wholeBook()
        return try await sharedEngine().printRates(machine: Self.row(store, "machines", machineId),
                                                   preset: Self.row(store, "printers", presetId),
                                                   settings: Self.settings(store))
    }

    /// `now` is the day each machine's recent print hours are measured to,
    /// for the overhead rate; a parameter so a test can pin it. So is the rate
    /// itself (`overheadPerHour`), `lib/overhead-rate.js` through the engine
    /// unless a test hands in its own.
    ///
    /// The overhead FAILS CLOSED: a rate that cannot be worked out refuses the
    /// price (`CalculatorProblem.overheadUnknown`), never quotes one lower than
    /// the Mac's would be.
    func calculate(_ q: CalculatorQuestion, now: Date = Date(),
                   overheadPerHour: ((_ settings: [String: JSONValue], _ machines: [JSONValue],
                                      _ orders: [JSONValue], _ today: String) async throws -> Double)? = nil)
        async throws -> CalculatorAnswer {
        let store = try wholeBook()
        let shelf = await self.shelf(store)
        let settings = Self.settings(store)
        let pieces = CalculatorPart.consumableRows(q.pieces, shelf: shelf.consumables)
        // A part the calculator makes is new, so it is costed on Turki's rule
        // (#2586, Nov 19): prep ONCE for the line, post-processing per piece.
        // `labourPerLine: true` is lib's mark for that (`KhaytOrderMoney.
        // lineLabour`); without it lib keeps the old sum (prep on every piece),
        // which is right only for a part stored before the rule.
        var extra: [String: JSONValue] = q.rates.mapValues { .number($0) }
        extra["labourPerLine"] = .bool(true)
        let part = CalculatorPart.input(lines: q.lines, purge: q.purge, hours: q.hours, qty: q.qty,
                                        pieces: pieces, extra: extra)
        func list(_ key: String) -> [JSONValue] {
            if case .array(let r)? = store[key] { return r }
            return []
        }
        let engine = try sharedEngine()
        let costed = try await engine.costPart(part, inventory: list("inventory"), settings: settings,
                                               machine: Self.row(store, "machines", q.machineId),
                                               preset: Self.row(store, "printers", q.presetId),
                                               consumables: list("consumables"))
        let qty = max(1, q.qty)
        var input = CalculatorPart.quoteInput(
            baseCost: costed.cost * Double(qty), margin: q.margin, discountPct: q.discount,
            rush: q.rush, settings: settings)
        // The shop's fixed costs by the print hour, when it turned that on in
        // the Mac's Settings: `lib/overhead-rate.js` through the engine, at the
        // rate the Mac charges, on every piece's print hours (the Mac's
        // `CalculatorModel`). Sent only when there is something to charge, so
        // with the line off the input — and the price — is what it always was.
        let printHours = q.hours * Double(qty)
        if printHours > 0 {
            let resolve = overheadPerHour ?? { settings, machines, orders, today in
                try await engine.overhead(settings: .object(settings), machines: machines, orders: orders,
                                          today: today).perHour
            }
            let perHour: Double
            do {
                perHour = try await resolve(settings, list("machines"), list("printLog"), BookWriter.localDay(now))
            } catch {
                throw CalculatorProblem.overheadUnknown
            }
            if perHour > 0 {
                input["overheadPerHour"] = .number(perHour)
                input["printHours"] = .number(printHours)
            }
        }
        let quoted = try await engine.quoteTotal(input)
        return CalculatorAnswer(costed: costed, quoted: quoted, qty: qty)
    }

    static func settings(_ store: [String: JSONValue]) -> [String: JSONValue] {
        if case .object(let s)? = store["settings"] { return s }
        return [:]
    }

    private static func row(_ store: [String: JSONValue], _ key: String, _ id: String?) -> JSONValue? {
        guard let id, !id.isEmpty, case .array(let rows)? = store[key] else { return nil }
        return rows.first { if case .object(let o) = $0 { return o["id"] == .string(id) } else { return false } }
    }
}

/// Everything the calculator screen holds, and the one call that prices it.
/// Held apart from the view so a test can move each input and watch the
/// total move — the lesson of the Mac's `CalculatorModel`, whose tester
/// reported a total that "doesn't change no matter how I adjust the costs".
@MainActor @Observable
final class PhoneCalculator {

    struct FilamentLine: Identifiable, Equatable {
        let id = UUID()
        var spoolId: String?
        var grams = ""
    }

    struct PieceLine: Identifiable, Equatable {
        let id = UUID()
        var consumableId: String?
        var qty = 1
    }

    static let rateKeys = ["laborRate", "prepTime", "postTime", "wearRate", "powerDraw", "elecRate", "failureRate"]

    var shelf = CalculatorShelf()
    /// Never empty: the first line is the screen's Weight and Filament.
    var lines = [FilamentLine()]
    var purge = ""
    var hours = ""
    var qty = 1
    var machineId: String?
    var presetId: String?
    /// The seven rates as typed; empty means "what the preset and machine say".
    var rates: [String: String] = [:]
    /// What the preset and machine resolve to.
    private(set) var resolved: [String: Double] = [:]
    var margin = 30.0
    var discount = 0.0
    var rush = false
    var pieces: [PieceLine] = []

    private(set) var answer: CalculatorAnswer?
    private(set) var problem: String?

    init() {}

    // MARK: Reading what was typed

    /// A typed figure, or 0 when it reads as nothing — see `parse`.
    nonisolated static func number(_ text: String) -> Double {
        guard let n = parse(text) else { return 0 }
        return max(0, n)
    }

    /// The ONE reader for a figure typed on this phone. Western, Arabic-Indic
    /// (٠-٩) and Extended Arabic-Indic (۰-۹) digits all read, since the Arabic
    /// number keypad types the first two and a paste can bring the third.
    /// "." and "٫" are the decimal point. "," and "٬" are a THOUSANDS mark
    /// when exactly three digits follow ("1,500" is 1500), and a decimal comma
    /// otherwise ("75,50" is 75.5, the European keypad). Nil for empty or
    /// anything else, so a caller can tell "nothing typed" from "zero".
    nonisolated static func parse(_ text: String) -> Double? {
        let chars = Array(text.trimmingCharacters(in: .whitespacesAndNewlines))
        var out = ""
        var decimalSeen = false
        for (i, ch) in chars.enumerated() {
            if let d = ch.wholeNumberValue, ch.isNumber, ch.isASCII || "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".contains(ch) {
                out.append(String(d))
            } else if ch == "." || ch == "٫" {
                if decimalSeen { return nil }
                decimalSeen = true
                out.append(".")
            } else if ch == "," || ch == "٬" {
                var run = 0
                var j = i + 1
                while j < chars.count, let d = chars[j].wholeNumberValue, chars[j].isNumber, d >= 0 { run += 1; j += 1 }
                let intPart = out.split(separator: ".", omittingEmptySubsequences: false).first.map(String.init) ?? ""
                if run == 3, !decimalSeen, !intPart.isEmpty, intPart != "0" { continue }
                if decimalSeen { return nil }
                decimalSeen = true
                out.append(".")
            } else {
                return nil
            }
        }
        guard let n = Double(out), n.isFinite else { return nil }
        return n
    }

    /// A whole number typed the same way (grams, a quantity, a temperature).
    nonisolated static func wholeNumber(_ text: String) -> Int? {
        guard let n = parse(text), n >= 0, n == n.rounded(), n < 1e9 else { return nil }
        return Int(n)
    }

    var gramsValue: Double { lines.reduce(0) { $0 + Self.number($1.grams) } }
    var hasInput: Bool {
        gramsValue > 0 || Self.number(hours) > 0 || pieces.contains { $0.consumableId != nil }
    }

    /// A spool picked on a line with no price: its filament costs nothing.
    var unpricedSpool: Bool {
        lines.contains { line in
            guard Self.number(line.grams) > 0, let id = line.spoolId else { return false }
            return shelf.spools.first { $0.id == id }?.hasPrice == false
        }
    }

    /// Only the figures actually typed travel with the part, so an untouched
    /// rate keeps following the preset and machine.
    var typedRates: [String: Double] {
        var out: [String: Double] = [:]
        for key in Self.rateKeys {
            let said = (rates[key] ?? "").trimmingCharacters(in: .whitespaces)
            if !said.isEmpty { out[key] = Self.number(said) }
        }
        return out
    }

    var ratesEdited: Bool {
        typedRates.contains { key, value in abs(value - (resolved[key] ?? 0)) > 0.0001 }
    }

    func resetRates() { rates = [:] }

    /// Start from a model's figures. Written the way they would be typed, in
    /// Western digits, so the fields read back what the calculator prices.
    func apply(_ seed: CalculatorSeed) {
        func typed(_ v: Double) -> String { v.formatted(.number.precision(.fractionLength(0...1)).grouping(.never).locale(Locale(identifier: "en_US_POSIX"))) }
        if let g = seed.grams, g > 0 { lines[0].grams = typed(g) }
        if let h = seed.hours, h > 0 { hours = typed(h) }
        qty = max(1, seed.qty)
        if let material = seed.material?.trimmingCharacters(in: .whitespaces).lowercased(), !material.isEmpty,
           let spool = shelf.spools.first(where: { s in
               let m = s.costing.material.lowercased()
               return !m.isEmpty && (m == material || material.hasPrefix(m) || m.hasPrefix(material))
           }) {
            lines[0].spoolId = spool.id
        }
    }

    var question: CalculatorQuestion {
        CalculatorQuestion(
            lines: lines.map { line in
                CalculatorPart.Line(spool: line.spoolId.flatMap { id in shelf.spools.first { $0.id == id }?.costing },
                                    grams: Self.number(line.grams))
            },
            purge: Self.number(purge), hours: Self.number(hours), qty: max(1, qty),
            machineId: machineId, presetId: presetId, rates: typedRates,
            pieces: pieces.compactMap { p in p.consumableId.map { (id: $0, qty: Double(p.qty)) } },
            margin: margin, discount: discount, rush: rush)
    }

    // MARK: Lines

    /// A second colour SPLITS what was typed as the print's weight, so the
    /// slicer's total typed first is not charged twice (the Mac's rule).
    func addColour() {
        let used = Set(lines.compactMap(\.spoolId))
        var line = FilamentLine(spoolId: shelf.spools.first { !used.contains($0.id) }?.id ?? shelf.spools.first?.id)
        if lines.count == 1 {
            let typed = Self.number(lines[0].grams)
            if typed > 0 {
                let half = (typed / 2 * 100).rounded() / 100
                lines[0].grams = Self.figure(typed - half)
                line.grams = Self.figure(half)
            }
        }
        lines.append(line)
    }

    func removeColour(_ id: FilamentLine.ID) {
        guard lines.count > 1 else { return }
        lines.removeAll { $0.id == id }
    }

    func addPiece() {
        let used = Set(pieces.compactMap(\.consumableId))
        pieces.append(PieceLine(consumableId: shelf.consumables.first { !used.contains($0.id) }?.id
                                    ?? shelf.consumables.first?.id))
    }

    func removePiece(_ id: PieceLine.ID) { pieces.removeAll { $0.id == id } }

    static func figure(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e12 ? String(Int(n)) : String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), n)
    }

    // MARK: The answer

    /// Load what can be chosen from, and start the first line on a real spool —
    /// without one there is no cost per gram.
    func load(_ reader: BookReader) async {
        shelf = (try? await reader.calculatorShelf()) ?? CalculatorShelf()
        if lines.count == 1, lines[0].spoolId == nil {
            lines[0].spoolId = shelf.spools.first { $0.hasPrice }?.id ?? shelf.spools.first?.id
        }
        if presetId == nil, shelf.presets.count == 1 { presetId = shelf.presets[0].id }
        await resolveRates(reader)
    }

    func resolveRates(_ reader: BookReader) async {
        resolved = (try? await reader.calculatorRates(machineId: machineId, presetId: presetId)) ?? [:]
    }

    func recompute(_ reader: BookReader) async {
        guard hasInput else { answer = nil; problem = nil; return }
        do {
            answer = try await reader.calculate(question)
            problem = nil
        } catch {
            answer = nil
            problem = error.localizedDescription
        }
    }

    /// The quote, as a message the shop can send — what a customer asked for.
    func quoteText(currency: String?) -> String? {
        guard let a = answer else { return nil }
        var lines = [L10n.format("calc.share.price", Money.text(a.quoted.total, currency))]
        if a.qty > 1 {
            lines.append(L10n.format("calc.share.each", a.qty, Money.text(a.perPiece, currency)))
        }
        if a.quoted.rushFee > 0 { lines.append(L10n.tr("calc.share.rush")) }
        return lines.joined(separator: "\n")
    }
}

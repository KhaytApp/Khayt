import Foundation
import KhaytWidgetData
import UniformTypeIdentifiers
import AppKit
import Observation
import KhaytCore

extension Shop {

    // MARK: - A marketplace's cut

    /// The marketplaces a shop can sell through, named.
    ///
    /// Asked of the rule rather than listed here: `lib/integrations-registry.js`
    /// and `lib/platform-fees.js` already agree on what a platform is called,
    /// and a third list in Swift is how three things come to disagree.
    func platforms() async -> [KhaytEngine.Platform] {
        guard let engine else { return [] }
        let ids = (try? await engine.platformIds()) ?? []
        var out: [KhaytEngine.Platform] = []
        for id in ids {
            // `try?` on a call that already returns an optional flattens to
            // one level, so this is the platform or nothing.
            if let p = try? await engine.platform(id, settings: settingsDict) { out.append(p) }
        }
        return out
    }

    /// The quote lines a marketplace adds, ready for the form.
    func feeLines(for platformId: String) async -> [ExtraLine] {
        guard let engine,
              let rows = try? await engine.platformFeeLines(platformId, settings: settingsDict)
        else { return [] }
        return rows.compactMap { row in
            guard case .object(let o) = row,
                  let label = Self.plainString(o["label"]), !label.isEmpty else { return nil }
            var line = ExtraLine()
            line.label = label
            line.platformId = Self.plainString(o["platformId"])
            if case .number(let pct)? = o["pct"] { line.pct = pct }
            else if case .number(let amount)? = o["amount"] { line.amount = amount }
            return line
        }
    }

    /// The shop's own lines, in the order they were typed, followed by the
    /// picked marketplace's — or by nothing, when the picker is cleared.
    ///
    /// The shop's lines are never reordered and never dropped: somebody typed
    /// them, and a picker that quietly rewrote them would be a picker nobody
    /// could use twice.
    func applyingPlatform(_ platformId: String?, to lines: [ExtraLine]) async -> [ExtraLine] {
        let kept = lines.filter { $0.platformId == nil }
        guard let platformId, !platformId.isEmpty else { return kept }
        return kept + (await feeLines(for: platformId))
    }

    /// Which marketplace these lines already carry, if any.
    static func platformOn(_ lines: [ExtraLine]) -> String? {
        lines.compactMap(\.platformId).first
    }

    /// `overheadHours` are the print hours the cost-plus part of the job takes
    /// (`overheadHours(of:)` for a cart); they are charged the shop's fixed
    /// costs at `overheadPerHour`, which is 0 — and so changes nothing — unless
    /// the shop turned that line on in Settings.
    func previewQuote(baseCost: Double, margin: Double, discountPct: Double,
                      shippingCost: Double, rush: Bool,
                      agreedAmount: Double = 0, rule: PriceRule = PriceRule(),
                      extraLines: [ExtraLine] = [],
                      overheadHours: Double = 0) async -> QuoteTotal? {
        guard let engine else { return nil }
        var input = CalculatorPart.quoteInput(baseCost: baseCost, margin: margin, discountPct: discountPct,
                                              shippingCost: shippingCost, rush: rush,
                                              agreedAmount: agreedAmount, settings: settingsDict)
        // Sent only when there is something to charge, so with the line off
        // the input — and the price — is exactly what it always was.
        if overheadPerHour > 0, overheadHours > 0 {
            input["overheadPerHour"] = .number(overheadPerHour)
            input["printHours"] = .number(overheadHours)
        }
        // Half-written rows are dropped rather than sent as zeroes: a zero
        // amount is a line on the customer's invoice reading "Design fee 0.00".
        let charges = extraLines.filter(\.isWorthKeeping)
        if !charges.isEmpty { input["extraLines"] = .array(charges.map(\.row)) }
        for (key, value) in rule.fields { input[key] = value }
        return try? await engine.quoteTotal(input)
    }

    /// A new job's total while it is typed: `lib/order-new.js previewTotal`
    /// over the very input `createJob` hands `newOrder` (`newJobInput`), so
    /// the sheet shows what the book will hold and what the desktop shows.
    func previewNewJob(_ input: [String: JSONValue]) async -> KhaytEngine.NewOrderPreview? {
        guard let engine else { return nil }
        return try? await engine.previewNewOrder(input, settings: settingsDict,
                                                 consumables: consumableRows, clients: clientRows)
    }

    /// Whether the job can be taken as it stands (`canTake`): it has a part.
    func canTakeNewJob(_ input: [String: JSONValue]) async -> Bool {
        guard let engine else { return false }
        return (try? await engine.canTakeNewOrder(input))?.ok ?? false
    }

    /// The print hours a cart's overhead is charged on, counted by the rule
    /// the saved job is priced with (`KhaytOrderNew.overheadHours`: print time
    /// × quantity, agreed parts left out, none at all on a job taken from a
    /// catalogue product) so the preview and the record agree.
    func overheadHours(of parts: [NewJobSheet.Draft], productId: String? = nil) async -> Double {
        guard overheadPerHour > 0, let engine else { return 0 }
        let rows = Self.partRows(parts, spools: spools, reclaimsTax: reclaimsTax, unnamed: "")
        return (try? await engine.overheadHours(rows, productId: productId)) ?? 0
    }

    /// The cart and the money, in the shape `lib/order-new.js` takes.
    /// The parts of a job, as the book records them.
    ///
    /// Pulled out of `newJobInput` so a test can call THIS rather than restate
    /// it: what a saved part carries is the whole question, and the answer has
    /// to be checkable without standing up a window.
    /// Fields a part keeps from where it came from, as they were.
    static let carriedPartKeys = ["printFileId", "plate", "fileRef", "setupId",
                                  "purgeGrams", "supportWeight"]

    /// The mark a NEW part carries (#2586): its labour is prep once for its
    /// line and finishing per piece (`KhaytOrderMoney.lineLabour`), and its
    /// packaging is boxed by its `perBox`. Set where a part is made, as the
    /// desktop does (job sheet, calculator, quote import); a part already on
    /// a job keeps whatever it was costed with, so no stored job re-costs.
    static let newPartMark: [String: JSONValue] = ["labourPerLine": .bool(true)]

    /// The keys `partRows` decides itself. Taken off the part's record before
    /// it is written again, so a value the sheet removed (an agreed price, a
    /// spool) does not survive from the old record; every other key does.
    static let ownedPartKeys: Set<String> = Set(
        ["id", "name", "printWeight", "printTime", "qty", "unitCost", "baseCost", "agreedPrice",
         "consumables", "orderLevelCosts", "filamentId", "material", "spoolCost", "spoolWeight", "colours"]
        + ProductSheet.PartRow.rateKeys + carriedPartKeys)

    static func partRows(_ parts: [NewJobSheet.Draft], spools: [Spool],
                         reclaimsTax: Bool = false, unnamed: String) -> [JSONValue] {
        var rows: [JSONValue] = []
        for p in parts {
            // ── WHAT THIS DOES NOT OWN, IT KEEPS ─────────────────────────
            //
            // This used to write a fixed set of keys and drop the rest, so
            // anything another app (or a later rule) put on a part was lost
            // the first time the Mac saved it: a desktop part costed on the
            // new quantity rule (`labourPerLine`, #2586) came back unmarked,
            // on the old sum. Now the part's own record is the base, and only
            // the keys written below (and `id`, which a copied job must not
            // carry over) are taken from what the sheet says.
            // A part's RATES are only taken off when the sheet has its own to
            // write: a costing that failed (`rates` nil) keeps the rates the
            // part was costed at, rather than saving it with none (release
            // data review).
            let rateKeys = Set(ProductSheet.PartRow.rateKeys)
            var row: [String: JSONValue] = p.raw.filter {
                !Self.ownedPartKeys.contains($0.key) || (p.rates == nil && rateKeys.contains($0.key))
            }
            let owned: [String: JSONValue] = [
                "name": .string(p.name.isEmpty ? unnamed : p.name),
                // `TypedNumber.parse`, as the sheet's own costing and totals
                // use: `Double("١٥٠")` and `Double("1,5")` are nil, so a part
                // typed in Arabic digits or with a decimal comma was priced
                // right on screen and SAVED with 0 g and 0 h (beta.34
                // pre-release review).
                "printWeight": .number(TypedNumber.parse(p.grams) ?? 0),
                "printTime": .number(TypedNumber.parse(p.hours) ?? 0),
                "qty": .number(Double(max(1, p.qty))),
                // What the shared cost model said, frozen: a job priced today
                // must not re-cost itself at next year's filament prices.
                "unitCost": .number(p.cost),
                "baseCost": .number(p.cost * Double(max(1, p.qty))),
            ].filter { !p.uncosted || !["unitCost", "baseCost"].contains($0.key) }
            // (One with no cost is saved with none, so Recalculate still names it.)
            for (key, value) in owned { row[key] = value }
            // What the customer agreed for this part, per unit. The cost above
            // is still the cost: the shared rule charges the agreed figure
            // instead of cost plus margin, and measures the margin against
            // what it really cost. See lib/price-agreements.js.
            if let agreed = p.agreedPrice { row["agreedPrice"] = .number(agreed) }
            // The bought-in pieces the part uses (a product's magnets), so the
            // job is costed with them and completing it draws them off the
            // shelf. See `ModelConsumables.swift`.
            if case .array(let uses)? = p.raw["consumables"], !uses.isEmpty {
                row["consumables"] = .array(uses)
            }
            // A part of a product that charges its labour and packaging ONCE
            // (`productJobParts`, #2581) says so, and every later re-costing
            // (an edit here, the desktop's qty edit, product profit) leaves
            // those two out of it: they are on the job. Dropped, the part's
            // next edit put the labour back on every part.
            if p.raw["orderLevelCosts"] == .bool(true) { row["orderLevelCosts"] = .bool(true) }
            // The rates this part was costed at, written down beside the cost.
            //
            // Not bookkeeping. `renderer/build.js` reads them straight back into
            // its form — `$('#wearRate').value = part.wearRate || ''` — so a
            // part saved without them opens in Khayt's editor with every rate
            // field blank, and the next save re-costs the job at nothing. A job
            // taken here would have lost its price on somebody else's machine,
            // with nothing said on either.
            if let rates = p.rates {
                for (key, value) in rates.fields { row[key] = value }
            }
            if let spoolId = p.spoolId, let spool = spools.first(where: { $0.id == spoolId }) {
                CalculatorPart.put(spool.costing(reclaimsTax: reclaimsTax), on: &row, was: p.raw)
            }
            // ── WHAT A PART FROM A MODEL OR THE CALCULATOR BRINGS ─────────
            //
            // The file it prints (`printFileId`, the plate), so the job joins
            // the model for actuals and estimate calibration
            // (`lib/order-file-link.js`); and the purge it was costed with.
            for key in Self.carriedPartKeys { if let v = p.raw[key] { row[key] = v } }
            // A multicolour part is costed on its COLOURS, each drawn off its
            // own spool when the job completes (`lib/order-deduction.js`), and
            // its spool cost is the pre-summed blend `CalculatorPart.input`
            // wrote. The dominant spool's own price written above would
            // re-cost it as one colour the next time anybody saves it.
            if case .array(let colours)? = p.raw["colours"], !colours.isEmpty {
                row["colours"] = .array(colours)
                for key in ["spoolCost", "spoolWeight", "material"] {
                    if let v = p.raw[key] { row[key] = v }
                }
            }
            rows.append(.object(row))
        }
        return rows
    }

    /// What a product's components add to a job taken from it — the figure
    /// `lib/order-new.js` folds into the saved price, so the sheet's preview
    /// shows the price the job is saved at. Zero for a product with none.
    func jobComponentsCost(of product: Product, assemblyQty: Double? = nil) async -> Double {
        guard let components = product.rest["components"] else { return 0 }
        let qty = assemblyQty ?? Double(Self.assemblyQty(of: product))
        return await jobComponentsCost(components, assemblyQty: qty)
    }

    /// The same figure for components handed in directly — a copied job's.
    func jobComponentsCost(_ components: JSONValue, assemblyQty: Double) async -> Double {
        guard let engine else { return 0 }
        return (try? await engine.jobComponentsCost(components, assemblyQty: max(1, assemblyQty),
                                                    consumables: consumableRows)) ?? 0
    }

    /// How many assemblies a product's job makes, as a whole 1…999.
    static func assemblyQty(of product: Product) -> Int {
        guard let n = plainNumber(product.rest["assemblyQty"]), n.isFinite, n >= 1 else { return 1 }
        return min(999, Int(saturating: n.rounded()))
    }

    func newJobInput(parts: [NewJobSheet.Draft], project: String, clientId: String?,
                     margin: Double, discountPct: Double, shippingCost: Double,
                     deposit: Double, rush: Bool, asQuote: Bool,
                     fromProduct product: Product? = nil,
                     assemblyQty: Double? = nil,
                     rule: PriceRule = PriceRule(),
                     extraLines: [ExtraLine] = [],
                     overheadPerHour: Double = 0,
                     onceCosts: ProductOnceCosts = .none,
                     notes: String = "", dueDate: String? = nil,
                     priorityLevel: String = "normal",
                     carried: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var input: [String: JSONValue] = [
            "parts": .array(Self.partRows(parts, spools: spools, reclaimsTax: reclaimsTax,
                                          unnamed: words.callIt("mac.a_part"))),
            "project": .string(project),
            "margin": .number(margin),
            "discountPct": .number(discountPct),
            "shippingCost": .number(shippingCost),
            "depositAmount": .number(deposit),
            "rushEnabled": .bool(rush),
            "asQuote": .bool(asQuote),
        ]
        if let clientId { input["clientId"] = .string(clientId) }
        // What was said about the work when it was taken, and the day it was
        // promised for. Both were a second trip into the job until Nov 2026.
        let said = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if !said.isEmpty { input["notes"] = .string(said) }
        if let dueDate, !asQuote { input["dueDate"] = .string(dueDate) }
        // Only a job taken as high or urgent says so: `newOrder` writes a normal
        // job in the shape it always had.
        if priorityLevel == "high" || priorityLevel == "urgent" { input["priorityLevel"] = .string(priorityLevel) }
        // The charges that are not printing. Dropped when half-written, for
        // the reason `previewQuote` gives.
        let charges = extraLines.filter(\.isWorthKeeping)
        if !charges.isEmpty { input["extraLines"] = .array(charges.map(\.row)) }
        // The last word on the total — rounded to a step, or typed — travels
        // to the rule, which writes how the price was reached on the record.
        for (key, value) in rule.fields { input[key] = value }
        // The shop's fixed costs per print hour, as the sheet showed them. A
        // parameter rather than read off `self`, because only a screen that
        // SHOWED the price with them in may charge them: a shelf sale or an
        // online order is priced at what the catalogue published.
        if overheadPerHour > 0 { input["overheadPerHour"] = .number(overheadPerHour) }
        // A product's labour and packaging, once, at the job level (#2581):
        // `newOrder` prices them into the marked-up base and freezes them on
        // the job. Absent, as `newOrder` writes them, when 0.
        if onceCosts.labour > 0 { input["labourCost"] = .number(onceCosts.labour) }
        if onceCosts.packaging > 0 { input["packagingCost"] = .number(onceCosts.packaging) }
        // ── WHAT THE PRODUCT BRINGS WITH IT ───────────────────────────────
        //
        // The components (magnets, screws, a box) and the assembly count are
        // the product's, not the parts' — they are what turns printed pieces
        // into the thing the customer buys, and the shared rule prices and
        // deducts them. Carried here because a job taken from a product and
        // then missing its packaging would under-price every sale and leave
        // the consumable count wrong on the shelf.
        if let product {
            input["productId"] = .string(product.id)
            if let components = product.rest["components"] { input["components"] = components }
            if let qty = product.rest["assemblyQty"] { input["assemblyQty"] = qty }
            // The sheet's own count wins: it is what the shop saw priced.
            if let assemblyQty { input["assemblyQty"] = .number(assemblyQty) }
        }
        // ── WHAT A COPY OF A JOB CARRIES ──────────────────────────────────
        //
        // The fields `lib/record-duplicate.js` says another of a job keeps
        // that the sheet does not collect itself — the notes, the product
        // it came from, its components. Never over anything the sheet set:
        // what the shop saw on the sheet is what is saved.
        for (key, value) in carried where input[key] == nil { input[key] = value }
        if product == nil, carried["components"] != nil, let assemblyQty {
            input["assemblyQty"] = .number(assemblyQty)
        }
        return input
    }

    /// One saved preset, as a screen reads it.
    struct Preset: Identifiable, Hashable, Sendable {
        let id: String
        var name: String
        /// The seven figures, keyed as the book keys them.
        var rates: [String: Double] = [:]

        static let rateKeys = ["wearRate", "powerDraw", "elecRate",
                               "laborRate", "failureRate", "prepTime", "postTime"]

        @MainActor static func from(_ value: JSONValue) -> Preset? {
            guard case .object(let o) = value, case .string(let id)? = o["id"], !id.isEmpty else { return nil }
            var p = Preset(id: id, name: Shop.plainString(o["name"]) ?? id)
            for key in rateKeys { if let v = Shop.plainNumber(o[key]) { p.rates[key] = v } }
            return p
        }

        var record: JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "name": .string(name)]
            for key in Self.rateKeys { o[key] = .number(rates[key] ?? 0) }
            return .object(o)
        }
    }

    var presets: [Preset] { presetRows.compactMap(Preset.from) }

    /// A preset written over the stored row `was` — see `savePreset`.
    static func presetRow(_ preset: Preset, over was: [String: JSONValue]) -> [String: JSONValue] {
        guard case .object(let written) = preset.record else { return was }
        var out = was
        if let stored = Preset.from(.object(was)), case .object(let baseline) = stored.record {
            let kept = RoundTrip.keepUntouched(written: written, baseline: baseline, stored: was)
            for key in written.keys { out[key] = kept[key] }
        } else {
            for (key, value) in written { out[key] = value }
        }
        return out
    }

    /// Save a preset, matching the other app's rule: a name already in use is
    /// REPLACED rather than duplicated, compared without case, and the id is
    /// kept so anything pointing at it still does.
    func savePreset(name: String, rates: [String: Double]) async -> String? {
        guard permitted("settings", "edit") else { return moveProblem }
        let wanted = name.trimmingCharacters(in: .whitespaces)
        guard !wanted.isEmpty, let build = source.build else {
            moveProblem = words.callIt(source.build == nil ? "mac.move_sample" : "mac.product_need_name")
            return nil
        }
        do {
            // The async update: a preset is read through `Preset.from`, which
            // lives on the main actor. Only this closure runs here.
            var id = ""
            try await StoreWriter.updateAsync(build) { root in
                id = Self.writePreset(into: &root, name: wanted, rates: rates)
            }
            await load(source)
            return id
        } catch {
            moveProblem = self.said(error)
            return nil
        }
    }

    /// The preset write, against the book as it is on disk — the Calculator's
    /// "Save preset" and the first-run setup's electricity figure both land
    /// here. A name already in use (without case) is saved OVER that preset:
    /// in place, keeping every field of it this app does not model (the other
    /// app's presets carry more than the seven rates) and every rate that did
    /// not change, as the book spells it. Returns the preset's id.
    @discardableResult
    static func writePreset(into root: inout [String: JSONValue], name: String,
                            rates: [String: Double]) -> String {
        var rows: [JSONValue] = []
        if case .array(let had)? = root["printers"] { rows = had }
        let existing = rows.compactMap(Preset.from).first { $0.name.lowercased() == name.lowercased() }
        let id = existing?.id ?? "PRNTR-\(UUID().uuidString.prefix(8))"
        var preset = Preset(id: id, name: name)
        preset.rates = rates
        if let at = rows.firstIndex(where: { recordId($0) == id }),
           case .object(let was) = rows[at] {
            rows[at] = .object(presetRow(preset, over: was))
        } else {
            rows.append(preset.record)
        }
        root["printers"] = .array(rows)
        return id
    }

    /// The field marking the preset the first-run setup made — so running
    /// the setup again finds it whatever language its name was written in.
    static let setupPresetMarker = "khaytSetupPreset"

    /// The first-run setup's electricity tariff, into the preset it made.
    ///
    /// ── KEEPING AN OLD ONE IN STEP ───────────────────────────────────────
    ///
    /// The tariff is the shop's own now (`settings.elecRate`), and the setup
    /// calls this with `openers: nil`: it no longer makes a preset, it only
    /// updates one an earlier setup made, whose tariff would otherwise beat
    /// the new answer wherever that preset is picked.
    ///
    /// ── ONLY THE TARIFF ──────────────────────────────────────────────────
    ///
    /// The setup asks one question — what a kWh costs — and used to answer it
    /// by writing all seven rates: Khayt's openers plus the tariff, saved over
    /// the same-named preset. A shop that had since set its own labour rate
    /// and failure allowance on "Shop rates" and re-ran the setup had all six
    /// reset to the openers (#1675). So a preset already there keeps every
    /// rate it has and only `elecRate` changes; the openers are used only for
    /// a preset made fresh, where there is nothing else to start from.
    ///
    /// ── FOUND BY A MARKER, NOT BY ONE NAME ────────────────────────────────
    ///
    /// The name is the localised "Shop rates", so the setup run in English
    /// and then in Arabic made two presets. The preset carries
    /// `setupPresetMarker`; one without it (made before the marker existed)
    /// is matched by any of the names the setup has used (`aliases`), and
    /// gains the marker. Its name is left as it is.
    ///
    /// ── THE SAME BOUND AS EVERY OTHER READER ─────────────────────────────
    ///
    /// The preset's tariff BEATS the shop's wherever the preset is picked, so
    /// it is held to the rule the shop's own is read by (`shopTariff`): NaN,
    /// Infinity or negative writes nothing, and above `maxElecRate` is clamped
    /// to it — before, this wrote whatever it was handed.
    ///
    /// Returns the preset's id, or nil when there was none and the openers
    /// could not be read, or the tariff was refused.
    @discardableResult
    static func writeSetupPreset(into root: inout [String: JSONValue], name: String,
                                 aliases: [String], tariff raw: Double,
                                 openers: [String: Double]?) -> String? {
        guard let tariff = boundedTariff(raw) else { return nil }
        var rows: [JSONValue] = []
        if case .array(let had)? = root["printers"] { rows = had }
        let names = Set(([name] + aliases).map { $0.trimmingCharacters(in: .whitespaces).lowercased() })
        func marked(_ row: JSONValue) -> Bool {
            if case .object(let o) = row { return o[setupPresetMarker] == .bool(true) }
            return false
        }
        func named(_ row: JSONValue) -> Bool {
            guard let p = Preset.from(row) else { return false }
            return names.contains(p.name.trimmingCharacters(in: .whitespaces).lowercased())
        }
        if let at = rows.firstIndex(where: marked) ?? rows.firstIndex(where: named),
           case .object(let was) = rows[at], let id = Preset.from(rows[at])?.id {
            var row = withTariff(tariff, over: was)
            row[setupPresetMarker] = .bool(true)
            rows[at] = .object(row)
            root["printers"] = .array(rows)
            return id
        }
        guard let openers else { return nil }
        var preset = Preset(id: "PRNTR-\(UUID().uuidString.prefix(8))", name: name)
        preset.rates = openers
        preset.rates["elecRate"] = tariff
        guard case .object(var row) = preset.record else { return nil }
        row[setupPresetMarker] = .bool(true)
        rows.append(.object(row))
        root["printers"] = .array(rows)
        return preset.id
    }

    /// The most a kWh can cost — `KhaytPrintRates.MAX_ELEC_RATE`, the one
    /// bound every reader of a shop tariff clamps to (lib/print-rates.js says
    /// why 10,000). Swift needs it in a static, engine-less writer, so it is
    /// restated here and `ElecRateParityTests` pins it to the JavaScript.
    static let maxElecRate: Double = 10_000

    /// A tariff by `shopTariff`'s rules: nil for NaN, Infinity or negative;
    /// clamped to `maxElecRate` above it.
    static func boundedTariff(_ v: Double) -> Double? {
        guard v.isFinite, v >= 0 else { return nil }
        return min(v, maxElecRate)
    }

    /// A preset row with its tariff set to `tariff`, or REMOVED for nil —
    /// every other field exactly as the book spells it. Setting goes through
    /// `presetRow` (the #1676 round-trip rule); removing takes only the key
    /// away, because `Preset.record` writes an absent rate as 0, and 0 is a
    /// tariff (a free kWh) rather than "say nothing, use the shop's".
    static func withTariff(_ tariff: Double?, over was: [String: JSONValue]) -> [String: JSONValue] {
        guard let tariff else {
            var row = was
            row.removeValue(forKey: "elecRate")
            return row
        }
        guard var preset = Preset.from(.object(was)) else { return was }
        preset.rates["elecRate"] = tariff
        return presetRow(preset, over: was)
    }

    /// Keep the preset the first-run setup made (`setupPresetMarker`) in step
    /// with the shop's tariff, after the shop changes it in Settings ›
    /// Business.
    ///
    /// A setup before the shop-wide tariff saved the answer ONLY as that
    /// preset, and a preset's tariff beats the shop's — so a shop that later
    /// changed its price in Settings was still charged the old one wherever
    /// "Shop rates" was picked. A new price is written onto the preset; a
    /// cleared one takes the tariff off it, so it falls back to the shop's
    /// (and then to Khayt's). Only the MARKED preset: one the shop named
    /// "Shop rates" by hand is its own figure. No marked preset, no write.
    static func keepSetupPresetInStep(_ root: inout [String: JSONValue], tariff: Double?) {
        guard case .array(var rows)? = root["printers"],
              let at = rows.firstIndex(where: {
                  if case .object(let o) = $0 { return o[setupPresetMarker] == .bool(true) }
                  return false
              }),
              case .object(let was) = rows[at] else { return }
        let row = withTariff(tariff.flatMap(boundedTariff), over: was)
        guard row != was else { return }
        rows[at] = .object(row)
        root["printers"] = .array(rows)
    }

    static func lanBook(from root: [String: JSONValue]) -> [String: JSONValue] {
        ["printLog": root["printLog"] ?? .array([]),
         "waitingList": root["waitingList"] ?? .array([]),
         "settings": root["settings"] ?? .object([:]),
         "machines": root["machines"] ?? .array([])]
    }

    static func pricingBook(from root: [String: JSONValue]) -> [String: JSONValue] {
        ["settings": root["settings"] ?? .object([:]),
         "printers": root["printers"] ?? .array([]),
         "inventory": root["inventory"] ?? .array([]),
         "printLog": root["printLog"] ?? .array([]),
         // For the overhead per print hour: how many hours a month each
         // machine prints is part of the rate a public quote carries.
         "machines": root["machines"] ?? .array([])]
    }

    /// Every key the tier registry knows. Asked for by name so a feature this
    /// app has not heard of is simply never gated, rather than silently off.
    /// ── WHY `purchasing` JOINED THE LIST AND `loyalty` DID NOT ───────────
    ///
    /// Both are Professional features in `lib/feature-tiers.js`. What decides
    /// whether this app gates one is not the tier table but what the OTHER app
    /// actually shows: gating something Khayt draws for a Simple shop would
    /// hide it here and nowhere else, which is the same disagreement the modes
    /// exist to prevent, from the other end.
    ///
    /// `renderer/index.html` carries `pro-only` on the purchase-order section,
    /// the suppliers card and the auto-draft switch — so a Simple shop sees no
    /// purchase orders there, and saw all of them here. It does NOT carry it on
    /// the loyalty settings card, so a Simple shop CAN switch the rewards
    /// programme on in that window; hiding it here would take away something
    /// the shop has and is using.
    /// The Simple map rows (`SIMPLE_MAP`) this app draws a Professional-only
    /// surface for (S4, Nov 2026). A row the map does not have answers nil
    /// and is left as it is.
    static let simpleMapKeys = ["kiosk", "campaigns", "ai", "proforma", "paymentPlans", "team"]
    /// The rows Simple draws SMALLER on the Mac (S4 part 2): the board, the
    /// customer form.
    static let simpleReducedKeys = ["queue", "customers"]

    /// Simple draws this surface reduced (`SIMPLE_MAP` `reduced`).
    func reducedInSimple(_ key: String) -> Bool { simpleSurfaces[key] == .reduced }

    /// The four-column board's filing, asked of the shared rule for every job
    /// in the book — only when Simple draws that board. After the jobs are
    /// read (`load`), and after `readFeatures`, whose answer it needs.
    func readSimpleFiling() async {
        guard let engine, reducedInSimple("queue") else { simpleFiling = [:]; return }
        let ticket = loadGeneration
        var filing: [String: KhaytEngine.SimpleStage] = [:]
        for row in orderRows {
            guard case .object(let o) = row, let id = Self.plainString(o["id"]),
                  let s = try? await engine.simpleStage(of: row) else { continue }
            filing[id] = s
        }
        guard ticket == loadGeneration else { return }
        simpleFiling = filing
    }

    /// Simple leaves this out entirely: the shared map says `pro` for it.
    /// Every menu item, button and window that reaches it asks here, so
    /// "not in Simple" means it cannot be reached, not that one list omits it.
    func professionalOnly(_ key: String) -> Bool { simpleSurfaces[key] == .professionalOnly }

    static let gatedFeatures = ["analytics", "expenses", "maintenance", "purchasing", "zatca"]

    /// Does this shop's mode include it? Unknown keys are on: a screen this
    /// app added and forgot to classify must not vanish.
    func has(_ feature: String) -> Bool {
        Self.gatedFeatures.contains(feature) ? features.contains(feature) : true
    }

    /// How loudly a sync line should be said.
    ///
    /// A TONE rather than a colour, because `Shop` does not import SwiftUI and
    /// should not: the model says what the state IS and each window decides
    /// how it looks. That also stopped the two shells inheriting one file's
    /// private styling.
    enum SyncTone { case quiet, normal, attention }

    /// One line for every state sync can be in.
    ///
    /// ── LIFTED OUT OF THE RETIRED SHELL ───────────────────────────────────
    ///
    /// It was `Provenance.syncLine`, private to a type in `Sidebar.swift` —
    /// the window the app stopped opening with in 4.0.0-alpha.12. So the
    /// shipping shell showed no sync state at all, and nothing outside that
    /// one file read `syncStatus`.
    ///
    /// Locked is the one worth reading twice: it is not a fault, it is a shop
    /// that has not typed its passphrase since the app opened, and the data
    /// key deliberately lives no longer than that.
    var syncLine: (text: String, symbol: String, tone: SyncTone) {
        // A customer's yes that has waited an hour for its invoice number, because nothing here syncs.
        // Signing in again comes first: that is what lets it go.
        if syncStatus != .needsSignIn, syncStatus != .syncing,
           let waits = numbersStuckText("workbench.status.no_number", numbersStuck) {
            return (waits, "exclamationmark.icloud", .attention)
        }
        return switch syncStatus {
        case .off:
            (words.callIt("mac.sync_off"), "icloud.slash", .quiet)
        case .locked:
            (words.callIt("mac.sync_locked"), "lock.icloud", .normal)
        case .idle:
            (words.callIt("mac.sync_on"), "icloud", .quiet)
        case .syncing:
            (words.callIt("mac.sync_sending"), "icloud.and.arrow.up", .normal)
        case .waiting:
            (words.callIt("mac.sync_waiting"), "clock.arrow.circlepath", .quiet)
        case .synced(let when):
            (words.callIt("mac.sync_done", ["time": .string(Shop.clockText(when, words.locale))]),
             "checkmark.icloud", .quiet)
        case .failing:
            // ATTENTION, not late: it is going to be tried again and nothing
            // has been lost — the change is still in the book. Those two are
            // the difference between "this needs you when you have a moment"
            // and "this has failed".
            (words.callIt("mac.sync_retrying"), "exclamationmark.icloud", .attention)
        case .needsSignIn:
            // Not "trying again": nothing is, until the shop signs in.
            (words.callIt("mac.sync_sign_in"), "person.crop.circle.badge.exclamationmark", .attention)
        case .tooLarge:
            (words.callIt("mac.sync_too_large"), "exclamationmark.icloud", .attention)
        }
    }

    /// The time of day, in the shop's own locale.
    /// It was `Locale.current` — the Mac's, not the shop's — which put an
    /// English "5:13 PM" in the Arabic sync line and ١٢ digits in the English
    /// one on an Arabic-Indic Mac.
    static func clockText(_ when: Date, _ locale: Locale = Digits.macLocale) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.timeStyle = .short
        f.dateStyle = .none
        return f.string(from: when)
    }

    /// The feature a whole SCREEN needs, or nil for one everybody has.
    ///
    /// ── WHY THIS IS A FUNCTION AND NOT AN `if` IN THE SIDEBAR ─────────────
    ///
    /// It was two `if`s in the sidebar, and they were in the wrong sidebar.
    /// The gate was written for the shell the app used to open with; the
    /// redesigned one has shipped by default since 4.0.0-alpha.12 and asks
    /// nothing, so a Simple shop saw Expenses and Reports exactly as a
    /// Professional one did — while the rule, the book and the old shell's
    /// gate were all correct, which is what made it so hard to place.
    ///
    /// The menu bar and the restore path never asked either, so hiding the row
    /// alone would still have left ⌘-menu and a reopened window going straight
    /// to the screen. "Simple does not include this" has to mean it cannot be
    /// reached, not that one list omits it.
    ///
    /// So the answer lives here once, and everything that can navigate asks.
    /// The waste log is deliberately absent: it is not gated in
    /// `lib/feature-tiers.js` either.
    /// A screen that exists only while its feature's flag is on: Connected
    /// apps, dark like "Pair a slicer". Pure, so a test need not touch the
    /// flag every LAN suite shares.
    nonisolated static func flagAllows(_ shelf: Shelf, pairingOn: Bool) -> Bool {
        shelf != .connectedApps || pairingOn
    }

    static func gate(of shelf: Shelf) -> String? {
        switch shelf {
        case .expenses: "expenses"
        case .reports: "analytics"
        default: nil
        }
    }

    /// Can this shop reach that screen at all?
    /// The screen is there for this person, and the shop's MODE is what hides
    /// it: the lock allows it and its feature is not in Simple. `NotAllowed`
    /// asks, so a mode gate is not explained in the staff lock's words.
    func hiddenByMode(_ shelf: Shelf) -> Bool {
        if let area = Self.lockArea(of: shelf), !lockAllows(area, "view") { return false }
        guard let gate = Self.gate(of: shelf) else { return false }
        return !has(gate)
    }

    /// `pairingOn` is `LanConnectorPairing.enabled` in the app; a parameter
    /// so a test can ask both ways without writing the shared flag.
    func canShow(_ shelf: Shelf, pairingOn: Bool = LanConnectorPairing.enabled) -> Bool {
        // The operator lock first: a screen the person signed in may not see
        // is not reachable by ANY path that asks here — the sidebars, the menu
        // bar, a window restoring onto it, and the content switch itself.
        if let area = Self.lockArea(of: shelf), !lockAllows(area, "view") { return false }
        // Dark like the pairing itself. It was asked only in `hiddenByMode`,
        // where false means "not hidden", so Connected apps showed in the
        // sidebar, Go To and a restored window with a Pair button that did
        // nothing (beta.41 pre-cut review).
        if !Self.flagAllows(shelf, pairingOn: pairingOn) { return false }
        guard let gate = Self.gate(of: shelf) else { return true }
        return has(gate)
    }

    /// What this shop's mode includes, asked of the shared rule.
    ///
    /// Internal rather than private so a test can drive it with a mode the
    /// bundled sample book does not have. Nothing proved that Simple actually
    /// HID anything through this path: every test loaded the sample, which
    /// carries no mode at all and is therefore Professional, and asserted that
    /// everything was present. So the one thing the feature exists to do was
    /// the one thing untested, and someone reading the screen could not tell
    /// whether it worked.
    func readFeatures() async {
        guard let engine else { features = Set(Self.gatedFeatures); simpleSurfaces = [:]; simpleFiling = [:]; return }
        let mode = Self.plainString(settingsDict["mode"])
        let ticket = loadGeneration
        var on: Set<String> = []
        for key in Self.gatedFeatures {
            if (try? await engine.featureEnabled(key, mode: mode)) ?? true { on.insert(key) }
        }
        // S4: the rows of the shared Simple map the Mac has a surface for.
        var surfaces: [String: KhaytEngine.SimpleSurface] = [:]
        for key in Self.simpleMapKeys + Self.simpleReducedKeys {
            if let s = try? await engine.simpleSurface(key, mode: mode) { surfaces[key] = s }
        }

        // Not over a newer load's answer (`Shop.load`).
        guard ticket == loadGeneration else { return }
        features = on
        simpleSurfaces = surfaces
    }

    var settingsDict: [String: JSONValue] {
        if case .object(let s) = settingsValue { return s }
        return [:]
    }

    /// Take a new job, or quote for one.
    ///
    /// THE ORDER AND THE SETTINGS ARE WRITTEN TOGETHER. Creating a job consumes
    /// an invoice number from a counter the shop owns; saving the order without
    /// the counter hands the same number to the next job, and saving the counter
    /// without the order burns one for nothing. One swap, both records.
    ///
    /// ── ONCE, HOWEVER MANY TIMES IT IS PRESSED ────────────────────────────
    ///
    /// Turki, Nov 30: "I pressed take a job and it froze, I clicked twice
    /// thinking it didn't click, only to end up with two of the same job."
    /// Nothing stopped a second call: the button stayed live through the
    /// write and the reload after it, and each call wrote a new order. Now
    /// a call while one is under way is ignored (`creatingJob`, checked and
    /// set before anything is awaited, so two presses cannot both pass), and
    /// a sheet that already made its job (`sheetKey`, `createdBySheet`) makes
    /// nothing new — it is put back on the job it made.
    func createJob(_ input: [String: JSONValue], sheetKey: String? = nil) async {
        if let sheetKey, let made = createdBySheet[sheetKey] {
            selection = made
            return
        }
        guard !creatingJob else { return }
        creatingJob = true
        defer { creatingJob = false }
        moveProblem = nil
        moveNotices = []
        guard permitted("orders", "create") else { return }
        guard let build = source.build else {
            moveProblem = words.callIt("mac.move_sample"); return
        }
        guard let engine else {
            moveProblem = words.callIt("mac.move_no_engine"); return
        }

        var created: String?
        var quoted = false
        let actor = actorHere
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let orders = Self.rows(root, "printLog")
                // The shelf the product's components are costed from — the
                // catalogue prices them, so the job has to.
                let out = try await engine.newOrder(
                    input, orders: orders, settings: Self.settings(root), now: Date(),
                    tokens: (tracking: Self.randomBytes(16), quoteApproval: Self.randomBytes(16)),
                    consumables: Self.rows(root, "consumables"), clients: Self.rows(root, "clients"))

                guard case .object(let record) = out.order,
                      case .string(let id)? = record["id"] else {
                    throw MoveRefused(sentence: self.words.callIt("mac.move_refused"))
                }
                // Newest first, the way every screen reads the book.
                root["printLog"] = .array([out.order] + orders)
                root["settings"] = .object(out.settings)
                // A model on Print next that this JOB prints comes off the
                // list in this same write — never asked, never for a quote
                // (`clearPrintNext`).
                Self.clearPrintNext(&root, forJob: record)
                Self.appendActivity(&root,
                                    text: "\(id)" + (record["project"].flatMap(Self.plainString).map { $0.isEmpty ? "" : " · \($0)" } ?? ""),
                                    ref: id, root: root,
                                    action: Self.plainString(record["status"]) == "quote"
                                            ? "quote_created" : "order_created",
                                    actor: actor)
                created = id
                quoted = Self.plainString(record["status"]) == "quote"
            }
            lastCreated = created
            if let sheetKey, let created { createdBySheet[sheetKey] = created }
            if created != nil { Telemetry.feature(quoted ? .quoteCreated : .orderCreated, in: self) }
            // The job is IN THE BOOK now: the sheet closes here, not after the
            // reload below. On a 16,000-job book that reload is ~2 s, and the
            // sheet sat open with a spinner through it — Turki's "it froze, I
            // clicked twice" (Nov 30). `creatingJob` still holds until this
            // returns, so nothing can start a second create meanwhile.
            if created != nil { takingAJob = false }
            await load(source)
            // Put the person on the job they just took.
            if let created {
                selection = created
                shelf = .jobs(nil)
            }
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
    }

    nonisolated static func plainString(_ value: JSONValue?) -> String? {
        if case .string(let s)? = value { return s }
        return nil
    }

    /// Bytes for the tokens the shared rule cannot mint itself.
    static func randomBytes(_ n: Int) -> [UInt8] {
        (0..<n).map { _ in UInt8.random(in: 0...255) }
    }

    // MARK: - Money received

    /// The payment methods Khayt offers, in its own order.
    ///
    /// Not a Swift opinion about how a Saudi shop is paid: the list is
    /// `renderer/order-flows.js`'s, and the words are Khayt's own
    /// (`pay.method.*`), so the two apps offer one set of choices.
    static let paymentMethods = ["cash", "mada", "transfer", "stcpay", "applepay", "visa", "other"]

    /// Of everywhere a change would reach, the ones this app cannot carry.
    ///
    /// ONE ANSWER FOR BOTH DOORS. This lived inside the status-move path, and
    /// `recordPayment` had no equivalent — it refused whenever a payment would
    /// reach ANYBODY, including through the three channels this app sends on
    /// every move. So a shop with a webhook switched on could move a job and
    /// could not record the money for it, and the sentence it was given named
    /// a channel the app was perfectly able to use.
    ///
    /// A loop rather than a `filter`, because asking the module whether a
    /// provider can be carried is a call into the engine actor, and an `await`
    /// cannot happen inside a synchronous closure.
    static func channelsThisAppCannotSend(_ reaches: [Outbound],
                                          settings: [String: JSONValue],
                                          engine: KhaytEngine) async -> [Outbound] {
        let canSend: Set<String> = ["telegram", "webhooks", "event_webhook"]
        var out: [Outbound] = []
        for reach in reaches {
            if canSend.contains(reach.channel) { continue }
            // Email only where the provider is one this app has a door for.
            // `settings` is needed as well as the provider name because SMTP is
            // a door with a lock on it: `custom` with no relay typed in is a
            // shop that started configuring and stopped, and offering to send
            // through it would open a connection to the empty string.
            if reach.channel == "email",
               await canEmailThrough(reach.via ?? "", settings: settings, engine: engine) {
                continue
            }
            // The customer's tracking link. `PortalClient` PUTs it.
            if reach.channel == "portal" { continue }
            out.append(reach)
        }
        return out
    }

    /// Record what a customer has paid.
    ///
    /// One record changes, not three — but through the same door as a move, so
    /// the ownership check, the atomic swap and the undo are the ones already
    /// proven rather than a second set written for money.
    /// True when the payment is in the book. What follows the write — the
    /// email, the webhooks, the accounting push, the customer's page — can
    /// each fail and say so in `moveProblem` without the payment being any
    /// less recorded, so the sheet closes on this and not on a clean banner.
    @discardableResult
    /// `opening`/`key`/`keepExcess`: the Record payment sheet's (#3097, money fuzz r1 #3187). With an
    /// opening the save is read by its CHANGE from what the sheet opened at, and this app keeps money
    /// above the bill as owed back (`overpaidWrites`): the manual sheet only, as on the desktop. The
    /// portal's and the global flag stay off (`Shop.overpaidWrites`).
    /// `answer`: the shop's answer to the price-cut question the sheet showed (item 80 B: Keep, with the
    /// difference it showed), worked by lib's resolvePaidAboveBill; a moved difference is refused
    /// (`price_below_changed`) and nothing is written.
    func recordPayment(_ id: Order.ID, amount: Double, method: String, paidAt: Date,
                       opening: Double? = nil, key: String? = nil, keepExcess: Bool = false,
                       answer: KhaytEngine.PriceCutAnswer? = nil) async -> Bool {
        await recordPaymentDone(id, amount: amount, method: method, paidAt: paidAt, opening: opening,
                                key: key, keepExcess: keepExcess, answer: answer) != nil
    }

    /// `recordPayment`, answering with what the rule said (nil: nothing written): the price-cut answer
    /// reads its `refund` and `repeat` (#3333 review LOW 4).
    func recordPaymentDone(_ id: Order.ID, amount: Double, method: String, paidAt: Date,
                           opening: Double? = nil, key: String? = nil, keepExcess: Bool = false,
                           answer: KhaytEngine.PriceCutAnswer? = nil) async -> PaymentRecorded? {
        guard permitted("invoicing", "edit") else { return nil }
        // A voided invoice takes no payment, from any door — the menu, the
        // row's menu, Go To, the sheet (#2954 read). Asked again on the live
        // book inside the write below.
        if orders.first(where: { $0.id == id })?.voided == true {
            moveProblem = words.callIt("inv.already_voided")
            return nil
        }
        await storeOrderFirstSynced(id)
        var outward = PaymentOutward()
        var recorded: PaymentRecorded?
        let wrote = await writeToOneOrder(id, named: words.callIt("pay.modal_title"), as: .person("invoicing", "edit")) { order, engine, root in
            // An ANSWER to the price-cut card brings no new money (#3333 review MED 1): the job keeps its
            // own method and payment day, read here off the job as it is on disk, as the desktop's sheet
            // opens on them and the phone's answer keeps them (#3328, keptMethod/keptDay). The sheet's
            // cash and today only when the job has none. lib writes both onto the job and the receipt.
            let row = Self.asObject(order) ?? [:]
            let how = answer == nil ? method : Self.keptMethod(row, else: method)
            let day = answer == nil ? Self.localDay(paidAt) : (Self.keptDay(row) ?? Self.localDay(paidAt))
            // Typed by hand in the Record payment sheet: above what is owed is
            // refused, never silently kept as overpaid (#3055) — unless the sheet
            // asks to keep the rest as owed back (#3097, `keepExcess`).
            let (done, out) = try await self.paymentInWrite(order: order, amount: amount, method: how,
                                                            paidAt: day, refuseOverCap: true,
                                                            engine: engine, root: root,
                                                            overpaidWrites: opening != nil, keepExcess: keepExcess,
                                                            paymentKey: key, opening: opening, answer: answer)
            outward = out
            recorded = done
            return OneOrderEdit(order: done.order, settings: out.settings)
        }
        // After the write, like a move's: a delivery that went out for a
        // payment the book then refused to keep would be a lie told outward.
        guard wrote, let recorded else { return nil }
        await afterPayment(id, outward)
        return recorded
    }

    /// The job's own payment method, raw (even one the sheet's picker does not list), or `fallback`.
    nonisolated static func keptMethod(_ order: [String: JSONValue], else fallback: String) -> String {
        if case .string(let m)? = order["paymentMethod"], !m.isEmpty { return m }
        return fallback
    }

    /// The job's own payment day, or nil (today) when it has none.
    nonisolated static func keptDay(_ order: [String: JSONValue]) -> String? {
        if case .string(let d)? = order["paidAt"], !d.isEmpty { return d }
        return nil
    }

    /// The price-cut card's answer (item 80 B): Keep or Refund, with the difference the card SHOWED,
    /// at what is paid (no new money). Both keep it as owed back (lib's resolvePaidAboveBill); Refund
    /// then opens "Record a refund you made" with the refund LIB returned, as the desktop's
    /// openRecordRefund(res.refund) — nothing on a repeated answer, which keeps nothing new (#3333
    /// review LOW 4). False, nothing written, when the rule refused (the difference moved).
    /// `settle`: how long the payment sheet takes to go (a window shows one sheet at a time).
    func answerPriceCut(_ id: Order.ID, paid: Double, excess: Double, choice: KhaytEngine.PriceCutAnswer.Choice,
                        method: String, paidAt: Date, opening: Double, key: String, project: String,
                        settle: Duration = .milliseconds(350)) async -> Bool {
        guard let done = await recordPaymentDone(id, amount: paid, method: method, paidAt: paidAt,
                                                 opening: opening, key: key,
                                                 answer: .init(choice: choice, excess: excess)) else { return false }
        clearQuestion()
        if choice == .refund, done.`repeat` != true, let refund = done.refund, refund > 0 {
            await askRefund(id, project: project, amount: refund, settle: settle)
        }
        return true
    }

    /// What a recorded payment owes outward: the webhooks and the receipt
    /// email, built inside the write from the order as recorded.
    struct PaymentOutward {
        var owed: [KhaytEngine.WebhookDelivery] = []
        var mail: OrderEmail?
        /// The settings with the counter moved on, when the payment made a store order a numbered job.
        var settings: JSONValue?
    }

    /// Record payment's write, shared by every door that records money on a
    /// job here (the Record payment sheet, a plan's row): the voided refusal,
    /// what this app cannot carry, the rule (`KhaytEngine.recordPayment`: its
    /// clamp, its status, its payment log row) and what it owes outward.
    /// Inside the write; the caller returns `done.order` (or the job as it
    /// then changes it) and hands the outward part to `afterPayment`.
    /// `overpaidWrites`/`keepExcess`/`paymentKey`/`opening`: the Record payment sheet's (#3097); a
    /// plan row passes none of them (its figure is already capped at what is owed).
    func paymentInWrite(order: JSONValue, amount: Double, method: String, paidAt: String,
                        refuseOverCap: Bool, engine: KhaytEngine, root: [String: JSONValue],
                        overpaidWrites: Bool = false, keepExcess: Bool = false,
                        paymentKey: String? = nil, opening: Double? = nil,
                        answer: KhaytEngine.PriceCutAnswer? = nil) async throws -> (PaymentRecorded, PaymentOutward) {
        var out = PaymentOutward()
        if Self.invoiceVoided(order) {
            throw MoveRefused(sentence: self.words.callIt("inv.already_voided"))
        }
        let settings = Self.settings(root)
        let clients = Self.rows(root, "clients")
        let reaches = (try? await engine.paymentOutbound(
            order: order, settings: settings, clients: clients)) ?? []
        // ONLY what this app genuinely cannot carry — the same question a
        // move asks. It used to refuse on ANY reach, so a shop with a
        // webhook switched on could move a job and not record the money
        // for it.
        let cannotSend = await Self.channelsThisAppCannotSend(
            reaches, settings: settings, engine: engine)
        if !cannotSend.isEmpty {
            throw MoveRefused(sentence: self.words.outboundRefusal(cannotSend))
        }

        // A payment is not a status change and Khayt writes no log line for
        // one, so neither does this.
        let now = Date()
        var done = try await engine.recordPayment(
            order: order, amount: amount, method: method,
            paidAt: paidAt, today: Self.localDay(), settings: settings,
            orders: Self.rows(root, "printLog"),
            refuseOverCap: refuseOverCap, clients: Self.rows(root, "clients"),
            overpaidWrites: overpaidWrites, keepExcessAsOwedBack: keepExcess,
            paymentKey: paymentKey, answer: answer, opening: opening,
            now: now, computer: Self.linkedComputerId())
        // Refused by the rule: nothing is written, and the shop is told why.
        try Self.throwIfRefused(done, words: self.words, settings: settings)
        // A store order that waited for this money is a job now: numbered here, before anything goes out.
        if done.filed == true {
            let numbered = await Self.numberFiled(.accepted, done.order, in: root, engine: engine, now: now)
            done.order = numbered.order
            out.settings = numbered.settings
        }

        // ── AND WHAT THE PAYMENT OWES OUTWARD ─────────────────────────
        //
        // Built HERE, inside the write, for the reason a move builds its
        // own here: the settings, the subscriptions and the customer's
        // name are the ones on disk. Built from the order AS RECORDED, so
        // a consumer is told the balance after the money rather than
        // before it. Sending is the caller's job.
        //
        // Not sending these is why the refusal existed at all — letting
        // the payment through without them would trade a loud refusal for
        // a silent non-send, which is the worse of the two.
        if let asked = done.webhookEffects, !asked.isEmpty {
            out.owed = (try? await engine.webhookDeliveries(
                order: done.order, effects: asked, settings: DevConnectors.withDev(settings),
                shopName: Self.plainString(settings["bizEn"])
                    ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
                clientName: Self.emailClientName(for: Self.asObject(done.order) ?? [:],
                                                 in: clients),
                currency: PortalPaymentQuestion.jobCurrency(done.order, settings: settings, clients: clients),
                at: ISO8601DateFormatter().string(from: Date()),
                nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
        }
        // ── AND THE RECEIPT EMAIL ─────────────────────────────────────
        //
        // The refusal above lets a payment through when the shop's email
        // provider is one this app can send on — and then this sent only
        // the webhooks, so a shop with "a payment arrives" switched on was
        // never refused AND its customer was never written to (Oct 2026).
        // The rule asks for it as an `email` effect; it is built through
        // the same module a move's email is, from the order as recorded.
        out.mail = await Self.paymentEmail(
            after: done, settings: settings, clients: clients, engine: engine,
            statusLabel: self.words.callIt("mac.payment_received_label"))
        return (done, out)
    }

    /// After a payment's write: what it owes outward, sent only once the book
    /// kept it (a delivery for a payment the book then refused would be a lie
    /// told outward).
    func afterPayment(_ id: Order.ID, _ outward: PaymentOutward) async {
        paymentsAnnounced += 1
        Telemetry.feature(.paymentRecorded, in: self)
        if let mail = outward.mail { await post(mail) }
        if !outward.owed.isEmpty { await fire(outward.owed) }
        // An invoice this payment made PAID goes to the accounting system, if
        // the shop switched that on — the desktop's `maybePushAccounting`,
        // fired from the same moment (its payment dialog).
        await pushAccountingIfOwed(id)
        // The customer's page shows the balance. A payment is counted as one
        // this app CAN carry to the portal (`channelsThisAppCannotSend`
        // waves it through), and then nothing carried it: the page went on
        // asking for money already paid.
        await republishPortalIfPublished(id)
    }

    /// The email a recorded payment owes the customer, or nil when it owes
    /// none — the rule did not ask (nothing was paid), the shop has not switched
    /// "a payment arrives" on, or the customer has no address.
    static func paymentEmail(after done: PaymentRecorded, settings: [String: JSONValue],
                             clients: [JSONValue], engine: KhaytEngine,
                             statusLabel: String) async -> OrderEmail? {
        guard done.effects.contains("email") else { return nil }
        return try? await engine.orderEmail(
            order: done.order, newStatus: "payment_received",
            settings: settings, clients: clients,
            shopName: plainString(settings["bizEn"]) ?? plainString(settings["bizAr"]) ?? "Khayt",
            clientName: emailClientName(for: asObject(done.order) ?? [:], in: clients),
            statusLabel: statusLabel)
    }

    /// The priority a job is at, however old its record is.
    ///
    /// Read through the shared rule rather than off `order.priority`, because
    /// an older record carries only the boolean and a newer one only the level.
    func priorityOf(_ job: Order?) -> String {
        guard let job else { return "normal" }
        if let level = job.priorityLevel, Self.priorityLevels.contains(level) { return level }
        return job.priority ? "high" : "normal"
    }

    /// The priority levels, in the order a shop escalates.
    static let priorityLevels = ["normal", "high", "urgent"]

    /// Change a job's due date and priority.
    ///
    /// Two fields, not thirty: the ones a shop floor actually adjusts. Every
    /// other field the order editor writes is left exactly as it was, which the
    /// shared rule guarantees rather than this app promising it.
    ///
    /// `fields` holds only what the shop changed — `EditJobSheet.fields`.
    ///
    /// `nonBusiness` is the sheet's Not business box, when the shop moved it.
    /// It is part of the SAME write: as a second write after this one, a quit
    /// between the two (⌘Q holds for a write in flight, and none was) saved
    /// the fields and dropped the box. One write is also one undo.
    @discardableResult
    func editJob(_ id: Order.ID, fields: [String: JSONValue], nonBusiness: Bool? = nil) async -> Bool {
        guard permitted("orders", "edit") else { return false }
        return await writeToOneOrder(id, named: words.callIt("mac.edit_job"), as: .person("orders", "edit")) { order, engine, root in
            let owes = Flag()
            let out = try await Self.jobEdited(order, fields: fields, nonBusiness: nonBusiness,
                                               settings: Self.settings(root), engine: engine,
                                               now: Date(), editId: Self.uid("edit"), republish: owes)
            return OneOrderEdit(order: out, republish: owes.on)
        }
    }

    /// The job as Edit Job leaves it: the changed fields through
    /// `lib/order-edit.js applyEdit`, then the Not business mark through
    /// `lib/business-scope.js setNonBusiness` — both on one record, for one
    /// write. With nothing to change the order comes back untouched, so the
    /// write path finds no change, stamps nothing and syncs nothing.
    static func jobEdited(_ order: JSONValue, fields: [String: JSONValue], nonBusiness: Bool?,
                          settings: [String: JSONValue], engine: KhaytEngine,
                          now: Date, editId: String, republish: Flag? = nil) async throws -> JSONValue {
        var out = order
        if !fields.isEmpty {
            // The shop's settings, so a typed price caps the payment at the
            // new price plus its tax and paid/partial is read from that gross.
            let edited = try await engine.editJob(order: out, fields: fields, settings: settings,
                                                  now: now, editId: editId)
            out = edited.order
            // Price, discount or shipping moved: the page and its `due` follow (#85).
            if edited.republish == true { republish?.on = true }
        }
        if let nonBusiness { out = try await engine.setNonBusiness(out, on: nonBusiness) }
        return out
    }

    /// Mark a job as not business — a test, a gift, something for the shop
    /// itself — or as business again. It leaves revenue, order counts and the
    /// reports; it still wears the nozzle and still took the machine's time.
    func setNonBusiness(_ id: Order.ID, _ on: Bool) async {
        await writeToOneOrder(id, named: words.callIt("mac.not_business"), as: .person("orders", "edit")) { order, engine, _ in
            OneOrderEdit(order: try await engine.setNonBusiness(order, on: on))
        }
    }

    /// Mark many finished jobs Not business in ONE write and one undo — the
    /// Triage card "19 finished jobs were charged nothing".
    ///
    /// The ids are checked again inside the write against the rule that
    /// chose them (`selectUnpricedFinished`), so a job priced or voided on
    /// another machine since the card was drawn is left alone.
    func markNotBusiness(_ ids: [Order.ID]) async {
        moveProblem = nil
        guard permitted("orders", "edit") else { return }
        guard !ids.isEmpty else { return }
        guard let build = source.build else {
            moveProblem = words.callIt("mac.move_sample"); return
        }
        guard let engine else {
            moveProblem = words.callIt("mac.move_no_engine"); return
        }
        let actionName = words.callIt("mac.not_business")
        var undo: [ChangedRecord] = []
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                undo = []  // the book moved and this runs again: one entry, not two
                let orders = Self.rows(root, "printLog")
                let changed = try await Self.markedNotBusiness(orders, ids: ids, engine: engine)
                Self.write(&root, "printLog", changed: changed, before: orders, into: &undo)
            }
            registerMoveUndo(undo, named: actionName)
            await load(source)
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
        } catch {
            moveProblem = self.said(error)
        }
    }

    /// The patch `markNotBusiness` writes, with no store in it: the asked-for
    /// jobs that the rule STILL counts as finished and charged nothing, each
    /// marked by the shared setter. Anything else is left out.
    static func markedNotBusiness(_ orders: [JSONValue], ids: [Order.ID],
                                  engine: KhaytEngine) async throws -> [JSONValue] {
        let still = Set(try await engine.unpricedFinished(orders: orders).ids)
        let wanted = Set(ids).intersection(still)
        var changed: [JSONValue] = []
        for order in orders {
            guard let id = recordId(order), wanted.contains(id) else { continue }
            changed.append(try await engine.setNonBusiness(order, on: true))
        }
        return changed
    }

    /// Change one part of a job, and re-cost it.
    ///
    /// ── WHY THE RATES ARE WRITTEN BACK, NOT JUST THE COST ──────────────────
    ///
    /// The Electron calculator stores all seven rates on every part it saves and
    /// its editor reads them straight back into the form. A part saved without
    /// them opens there with every rate field blank and the next save re-costs
    /// it at nothing — so a part edited here and then opened in Khayt would lose
    /// its price, quietly, on somebody else's machine. `costPart` returns the
    /// rates for exactly this reason and they go back on the record.
    ///
    /// The cost is NOT taken from whatever was on the part before. A shop that
    /// corrects a weight has corrected the price of the job, and leaving the old
    /// figure there would be a job whose parts no longer add up to its total.
    ///
    /// `opened` is the sheet's fields as it opened the part. Only what differs
    /// from it is written, and the part is re-costed only when a figure the
    /// cost is made from changed — at the PART'S OWN RATES (its labour, power,
    /// wear and failure figures), not the shop's defaults: costing from grams
    /// and hours alone is the fault that re-priced the catalogue's portrait
    /// from 50 to 13.74, and this path did it to a job's part on every save.
    ///
    /// ── THE JOB FOLLOWS ITS PARTS NOW (S1 B3a) ───────────────────────────
    ///
    /// This used to write the part and stop: the job kept the price, the
    /// print time and the material it had before, with no lock checked and
    /// nothing in its history. The edited parts now go through the shared
    /// rule (`lib/order-edit.js applyJobEdit`): the price goes forward at the
    /// job's own margin, a finished job takes a new name and nothing else, a
    /// job whose invoice has left the shop takes nothing, and a change that
    /// would bring the bill below what was paid is refused. `keepPrice` is the
    /// shop's answer where the customer has already seen the price
    /// (`PartsLock.askPrice`). One write, so one undo puts the part, the
    /// price, the time and the material back together.
    ///
    /// Returns false when nothing was written; `moveProblem` says why.
    @discardableResult
    func editPart(_ orderId: Order.ID, partId: String, _ now: EditPartSheet.Opened,
                  opened: EditPartSheet.Opened?, keepPrice: Bool = false) async -> Bool {
        guard now != opened else { return true }
        let recost = Self.needsCost(rawPart(orderId, partId: partId), now, opened: opened)
        // Costed, and written, by the one call the sheet's preview makes — so
        // the figure on screen is the figure saved, and the spool fields the
        // cost was worked out from are the ones that land on the part.
        let (spool, costed): (Spool?, KhaytEngine.CostedPart?) = recost
            ? await partEditCost(raw: rawPart(orderId, partId: partId), now, opened: opened)
            : (nil, nil)
        // The new figures beside the old cost would be saved as if they agreed. With a price typed for
        // the job, a part whose filament has no price stands without a cost of its own instead.
        let uncost = recost && costed == nil
        if uncost {
            let why = withoutCost(now.name, spoolId: now.spoolId, grams: now.grams,
                                  raw: rawPart(orderId, partId: partId) ?? [:])
            guard !why.spools.isEmpty || why.noSpool, standsWithoutCosts(orderId, [:]) else {
                moveProblem = noCostText([why], other: "mac.part_not_costed")
                return false
            }
        }

        let refusals = Self.partsRefusalWords(words)
        let reclaims = reclaimsTax
        let place = partPlace(orderId, partId: partId)
        return await writeToOneOrder(orderId, named: words.callIt("mac.edit_part"), as: .person("orders", "edit")) { order, engine, root in
            // A part with no id in the book is lent this read's id for the
            // edit. One that cannot be found is REFUSED: the edit used to find
            // nothing, write nothing and close the sheet as if it had saved.
            let (found, lent) = Self.lendingPartId(order, partId: partId, at: place, named: opened?.name)
            guard case .array(let rows)? = Self.asObject(found)?["parts"],
                  rows.contains(where: { Self.recordId($0) == partId }) else {
                throw MoveRefused(sentence: refusals["missing"]!)
            }
            var edited = Self.orderWithPartEdited(
                found, partId: partId, now, opened: opened, spool: spool, costed: costed,
                reclaimsTax: reclaims)
            if uncost { edited = Self.withoutCost(edited, partId: partId) }
            if lent { edited = Self.returningLentId(edited, partId: partId) }
            return try await Self.jobWithParts(of: edited, on: order, keepPrice: keepPrice,
                                               clients: Self.rows(root, "clients"),
                                               settings: Self.settings(root), engine: engine, refusals: refusals)
        }
    }

    /// `order` with this part's own cost taken off: its new figures have none.
    nonisolated static func withoutCost(_ order: JSONValue, partId: String) -> JSONValue {
        guard case .object(var record) = order, case .array(let rows)? = record["parts"] else { return order }
        record["parts"] = .array(rows.map { row in
            guard recordId(row) == partId, case .object(var part) = row else { return row }
            part["baseCost"] = nil; part["unitCost"] = nil
            return .object(part)
        })
        return .object(record)
    }

    /// Take a part off a job, through the same rule: the price follows (or is
    /// kept, where the shop was asked), and the last part, a delivered part
    /// and a locked job are refused with the reason.
    @discardableResult
    func removePart(_ orderId: Order.ID, partId: String, keepPrice: Bool = false) async -> Bool {
        let refusals = Self.partsRefusalWords(words)
        let place = partPlace(orderId, partId: partId)
        return await writeToOneOrder(orderId, named: words.callIt("mac.parts_remove"), as: .person("orders", "edit")) { order, engine, root in
            // Lent an id first when the book holds it without one, so the one
            // filter below takes exactly that part; a part that is not there
            // is refused, never "removed" by writing the job back unchanged.
            let (found, _) = Self.lendingPartId(order, partId: partId, at: place, named: nil)
            guard case .object(var record) = found, case .array(let rows)? = record["parts"],
                  rows.contains(where: { Self.recordId($0) == partId }) else {
                throw MoveRefused(sentence: refusals["missing"]!)
            }
            record["parts"] = .array(rows.filter { Self.recordId($0) != partId })
            return try await Self.jobWithParts(of: .object(record), on: order, keepPrice: keepPrice,
                                               clients: Self.rows(root, "clients"),
                                               settings: Self.settings(root), engine: engine, refusals: refusals)
        }
    }

    /// `order` with the parts of `edited`, by the shared rule. Throws the
    /// rule's refusal in the shop's words; hands back the job untouched when
    /// nothing moved.
    ///
    /// `clients` is the book's customers: the rule reads the job's customer's
    /// message log to tell a draft quote from one that has gone out.
    nonisolated static func jobWithParts(of edited: JSONValue, on order: JSONValue, keepPrice: Bool,
                                         clients: [JSONValue] = [],
                                         settings: [String: JSONValue], engine: KhaytEngine,
                                         refusals: [String: String]) async throws -> OneOrderEdit {
        guard case .array(let parts)? = asObject(edited)?["parts"] else { return OneOrderEdit(order: order) }
        let r = try await engine.applyJobEdit(
            order: order, fields: ["parts": .array(parts)], clients: clients, settings: settings,
            keepPrice: keepPrice, marginPct: await markupForAddedParts(order, settings: settings, engine: engine),
            costUncosted: true, now: Date(), editId: uid("edit"), priceId: uid("edit"))
        guard r.ok else {
            throw MoveRefused(sentence: refusals[r.reason ?? ""] ?? refusals["unknown"]!, code: r.reason)
        }
        return OneOrderEdit(order: r.changed ? r.order : order)
    }

    /// Why a job's parts cannot be changed, in the shop's words — keyed by
    /// `lib/order-edit.js`'s reasons.
    static func partsRefusalWords(_ words: Words) -> [String: String] {
        ["zatca": words.callIt("mac.parts_locked_zatca"),
         // With `{currency}`, filled in where it is said.
         "no_rate": words.callIt("js.reprice_no_rate"),
         "voided": words.callIt("mac.parts_locked_voided"),
         "credited": words.callIt("mac.parts_locked_credited"),
         "cancelled": words.callIt("mac.parts_locked_cancelled"),
         "deducted": words.callIt("mac.parts_name_only"),
         "name_only": words.callIt("mac.parts_name_only"),
         "delivered_part": words.callIt("mac.parts_delivered_fixed"),
         "paid_exceeds_price": words.callIt("mac.parts_paid_exceeds"),
         "price_fixed": words.callIt("mac.js_markup_fixed"),
         "bad_markup": words.callIt("mac.js_markup_bad"),
         "ask_price": words.callIt("mac.js_markup_q"),
         "milestones_issued": words.callIt("mac.reprice_milestones_issued"),
         "no_parts": words.callIt("mac.parts_last"),
         "missing": words.callIt("mac.move_gone"),
         "not_costed": words.callIt("mac.part_not_costed"),
         "bad_price": words.callIt("oe.price_negative"),
         "unknown": words.callIt("mac.move_refused")]
    }

    /// The parts-lock codes that also shut the job's PRICE: its invoice has
    /// gone to ZATCA, it was voided or credited, or it is cancelled. Such a
    /// job's discount, typed price, shipping and extra charges are not
    /// offered for editing (beta.40 full review: they were, and the rule did
    /// not refuse them either). A finished job (`deducted`) keeps its price
    /// editable, as before.
    nonisolated static let priceLockCodes: Set<String> = ["zatca", "voided", "credited", "cancelled"]

    nonisolated static func priceShut(_ lock: KhaytEngine.PartsLock?) -> Bool {
        lock?.code.map { priceLockCodes.contains($0) } ?? false
    }

    /// A payment the rule refused, as the refusal the write path shows: the
    /// rule's own words (`refusedKey`, with the floor as `{amount}` when it
    /// gives one), else a plain "not recorded". Nothing is written.
    /// The currency a refusal names its figures in: the one the rule worked
    /// the job in (`orderCurrency`, its customer's when the job has none),
    /// else the job's own, else the shop's.
    static func refusalCurrency(_ done: PaymentRecorded, settings: [String: JSONValue]) -> String {
        if let c = done.currency, !c.isEmpty { return c }
        if let c = asObject(done.order).flatMap({ plainString($0["currency"]) }), !c.isEmpty { return c }
        return shopCurrencyOf(settings)
    }

    static func throwIfRefused(_ done: PaymentRecorded, words: Words,
                               settings: [String: JSONValue]) throws {
        guard let code = done.refused else { return }
        var params: [String: JSONValue] = [:]
        if let floor = done.floor {
            params["amount"] = .string(Money.text(floor, shopCurrencyOf(settings)))
            params["floor"] = .number(floor)
        }
        // below_kept (#3187): the money already kept as owed back, which the sentence names.
        if let kept = done.kept {
            params["kept"] = .string(Money.text(kept, Self.refusalCurrency(done, settings: settings)))
        }
        if let cap = done.cap {
            // In the job's currency, at its minor digits (#3142 review): the cap
            // is what this job is billed, and a dinar job's 10.345 read 10.35.
            let currency = Self.refusalCurrency(done, settings: settings)
            // EXACTLY (#3147 review): a yen cap of 211.6 said as 212 is a
            // figure Save refuses again.
            params["cap"] = .string(Money.text(cap, currency,
                                               digits: CurrencyDigits.exactPlaces(cap, minor: CurrencyDigits.minor(currency))))
        }
        // A price cut below what was paid (`paid_above_bill`, #3138): the
        // sentence names {paid}, {bill} and {excess}. In the JOB's currency, at
        // its minor digits: lib/order-payment.js `minorDigitsOf` (the job's
        // currency, else the shop's, through `KhaytCurrencies.minorDigits`), so
        // a dinar job reads 0.345, not 0.35.
        if done.paid != nil || done.bill != nil || done.excess != nil {
            let currency = Self.refusalCurrency(done, settings: settings)
            let digits = CurrencyDigits.minor(currency)
            for (name, value) in [("paid", done.paid), ("bill", done.bill), ("excess", done.excess)] {
                if let value { params[name] = .string(Money.text(value, currency, digits: digits)) }
            }
        }
        let fallback = words.callIt("mac.payment_refused")
        let sentence = done.refusedKey.map { key -> String in
            let said = words.callIt(key, fallback: fallback)
            return said == fallback ? fallback : words.callIt(key, params)
        } ?? fallback
        throw MoveRefused(sentence: sentence, code: code)
    }

    /// Why the price is shut, in the shop's words: the parts sentence's
    /// reason, with "its price" for "its parts".
    static func priceLockWords(_ words: Words) -> [String: String] {
        ["zatca": words.callIt("mac.price_locked_zatca"),
         "voided": words.callIt("mac.price_locked_voided"),
         "credited": words.callIt("mac.price_locked_credited"),
         "cancelled": words.callIt("mac.price_locked_cancelled")]
    }

    /// What may be done to this job's parts, for a sheet to say before the
    /// shop tries; nil without an engine or the job.
    func partsLock(_ id: Order.ID) async -> KhaytEngine.PartsLock? {
        guard let engine, let row = orderRow(id) else { return nil }
        // With the customers, so a message logged against this quote counts
        // as its having gone out (`quoteIsDraft`): the sheet then asks.
        return try? await engine.partsLock(row, clients: clientRows)
    }

    /// The spool an edited part is costed at — and whose four fields
    /// (`filamentId`, `material`, `spoolCost`, `spoolWeight`) the save then
    /// writes — or nil, to cost it at what the part already carries.
    ///
    /// - A spool CHOSEN in the sheet (or no sheet state at all): that spool.
    /// - The spool the part names, still on the shelf: that spool, at today's
    ///   price — and its price is written with the cost, so the part never
    ///   carries a `spoolCost` its own `unitCost` was not worked out from.
    /// - The spool the part names is GONE: the part's own stored
    ///   `spoolCost`/`spoolWeight`. The sheet opens such a part on the first
    ///   roll of the same material, for want of anything better to show; a
    ///   weight corrected there used to be costed at THAT roll's price while
    ///   the part went on naming the old one. A spool nobody picked is not
    ///   one to re-cost at.
    /// - It names none, and carries no price of its own: the spool the sheet
    ///   shows, written whole (id included), since there is nothing else to
    ///   cost at.
    static func partCostSpool(_ now: EditPartSheet.Opened, opened: EditPartSheet.Opened?,
                              raw: [String: JSONValue]?, spools: [Spool]) -> Spool? {
        guard let id = now.spoolId else { return nil }
        let shown = spools.first { $0.id == id }
        guard let opened, opened.spoolId == id else { return shown }
        if let named = plainString(raw?["filamentId"]), let spool = spools.first(where: { $0.id == named }) {
            return spool
        }
        if plainNumber(raw?["spoolCost"]) != nil { return nil }
        return shown
    }

    /// Does this edit work the part's cost out again? A part that never had one (a phone's
    /// link) takes one on any edit, once it has a weight or a print time; before that a cost
    /// would be the labour alone.
    static func needsCost(_ raw: [String: JSONValue]?, _ now: EditPartSheet.Opened, opened: EditPartSheet.Opened?) -> Bool {
        if let raw, !PartFigures.uncosted([.object(raw)]).isEmpty { return hasFigure(now) }
        guard let opened else { return true }
        return opened.grams != now.grams || opened.hours != now.hours || opened.qty != now.qty || opened.spoolId != now.spoolId
    }

    private static func hasFigure(_ now: EditPartSheet.Opened) -> Bool {
        (TypedNumber.parse(now.grams) ?? 0) > 0 || (TypedNumber.parse(now.hours) ?? 0) > 0
    }

    /// What an edited part will cost, worked out exactly as `editPart` saves
    /// it: the spool from `partCostSpool`, and the part's own rates (`raw`)
    /// beating the machine's. The sheet's preview calls THIS, so the price on
    /// the button cannot differ from the one written.
    func partEditCost(raw: [String: JSONValue]?, _ now: EditPartSheet.Opened,
                      opened: EditPartSheet.Opened?) async -> (spool: Spool?, costed: KhaytEngine.CostedPart?) {
        let spool = Self.partCostSpool(now, opened: opened, raw: raw, spools: spools)
        if let raw, !PartFigures.uncosted([.object(raw)]).isEmpty, !Self.hasFigure(now) { return (spool, nil) }
        // A spool without a price, or none chosen: no cost, rather than one without the filament.
        guard !lacksFilamentPrice(spoolId: now.spoolId, grams: now.grams, raw: raw ?? [:]) else { return (spool, nil) }
        let costed = await costedPart(spoolId: spool?.id, grams: TypedNumber.parse(now.grams) ?? 0,
                                      hours: TypedNumber.parse(now.hours) ?? 0, qty: now.qty,
                                      extra: raw ?? [:])
        return (spool, costed)
    }

    /// A part as the book holds it, every field.
    ///
    /// `index` finds a part the book holds WITHOUT an id. The desktop's
    /// calculator writes parts that way (`Order.Part.id` is made up on each
    /// read for those), so the id finds nothing; its place in the job does.
    /// Only a row that really has no id is taken by place.
    func rawPart(_ orderId: Order.ID, partId: String, at index: Int? = nil) -> [String: JSONValue]? {
        guard case .object(let order)? = orderRows.first(where: {
            if case .object(let o) = $0, case .string(let id)? = o["id"] { return id == orderId }
            return false
        }), case .array(let rows)? = order["parts"] else { return nil }
        for row in rows {
            if case .object(let part) = row, case .string(let id)? = part["id"], id == partId { return part }
        }
        if let index = index ?? partPlace(orderId, partId: partId), rows.indices.contains(index),
           case .object(let part) = rows[index], Self.plainString(part["id"]) == nil { return part }
        return nil
    }

    /// Where a part sits in its job, by the id the screen holds for it.
    ///
    /// For a part the book holds without an id, that id was made up when the
    /// book was last read, so it names the part only until the next read. A
    /// sheet opened before a reload finds nothing here, and its save is
    /// refused as "gone" instead of landing on whichever part moved into
    /// that place.
    func partPlace(_ orderId: Order.ID, partId: String) -> Int? {
        orders.first { $0.id == orderId }?.parts.firstIndex { $0.id == partId }
    }

    /// `order` with the id-less part at `place` LENT `partId`, so an edit made
    /// by id can find it. Nothing is lent when a part already carries that id,
    /// when the row at `place` has an id of its own, or when its name is not
    /// the one the sheet opened (`named`): the book moved under the sheet.
    nonisolated static func lendingPartId(_ order: JSONValue, partId: String, at place: Int?,
                                          named: String?) -> (order: JSONValue, lent: Bool) {
        guard case .object(var record) = order, case .array(var rows)? = record["parts"] else { return (order, false) }
        if rows.contains(where: { recordId($0) == partId }) { return (order, false) }
        guard let place, rows.indices.contains(place), case .object(var part) = rows[place],
              plainString(part["id"]) == nil else { return (order, false) }
        let stored = plainString(part["name"]) ?? ""
        if let named, !stored.isEmpty, stored != named { return (order, false) }
        part["id"] = .string(partId)
        rows[place] = .object(part)
        record["parts"] = .array(rows)
        return (.object(record), true)
    }

    /// The lent id taken back off, so the book never holds a made-up one.
    nonisolated static func returningLentId(_ order: JSONValue, partId: String) -> JSONValue {
        guard case .object(var record) = order, case .array(let rows)? = record["parts"] else { return order }
        record["parts"] = .array(rows.map { row in
            guard case .object(var part) = row, plainString(part["id"]) == partId else { return row }
            part.removeValue(forKey: "id")
            return .object(part)
        })
        return .object(record)
    }

    /// `orderWithPartEdited`, writing only the fields that differ from what
    /// the sheet opened with. A field the shop did not change stays as the
    /// book spells it — 12.34567 g is not rounded to the 12.35 the box shows.
    static func orderWithPartEdited(_ order: JSONValue, partId: String,
                                    _ now: EditPartSheet.Opened, opened: EditPartSheet.Opened?,
                                    spool: Spool?, costed: KhaytEngine.CostedPart?,
                                    reclaimsTax: Bool = false) -> JSONValue {
        guard let opened else {
            return orderWithPartEdited(order, partId: partId, name: now.name, spool: spool,
                                       grams: TypedNumber.parse(now.grams) ?? 0, hours: TypedNumber.parse(now.hours) ?? 0,
                                       qty: now.qty, costed: costed, reclaimsTax: reclaimsTax)
        }
        guard case .object(var record) = order,
              case .array(var rows)? = record["parts"] else { return order }
        for i in rows.indices {
            guard case .object(var part) = rows[i],
                  case .string(let id)? = part["id"], id == partId else { continue }
            if now.name != opened.name { part["name"] = .string(now.name) }
            if now.grams != opened.grams { part["printWeight"] = .number(max(0, TypedNumber.parse(now.grams) ?? 0)) }
            if now.hours != opened.hours { part["printTime"] = .number(max(0, TypedNumber.parse(now.hours) ?? 0)) }
            if now.qty != opened.qty { part["qty"] = .number(Double(max(1, now.qty))) }
            // `spool` is the one the cost was worked out from (`partCostSpool`),
            // so its fields go down whenever it is given — not only when the
            // choice changed, or a part re-costed at today's price kept the
            // price it was bought at beside a cost that did not use it.
            if let spool {
                CalculatorPart.put(spool.costing(reclaimsTax: reclaimsTax), on: &part, was: part)
            }
            if let costed {
                // `costed.cost` is ONE piece; `baseCost` is the line, as every
                // other path writes it (`partRows`) and the reports sum it.
                let pieces = max(1, Self.plainNumber(part["qty"]) ?? 1)
                part["unitCost"] = .number(costed.cost)
                part["baseCost"] = .number(costed.cost * pieces)
                for (key, value) in costed.rates.fields { part[key] = value }
            }
            rows[i] = .object(part)
        }
        record["parts"] = .array(rows)
        return .object(record)
    }

    /// The patch itself, with no store and no clock in it.
    ///
    /// Pulled out of `editPart` so it can be tested: a Shop write needs a real
    /// store on disk and an ownership record, and nothing in this suite has
    /// ever built one — which would have left the two things that lose money
    /// here (re-costing, and writing the rates back) with no test at all.
    static func orderWithPartEdited(_ order: JSONValue, partId: String, name: String,
                                    spool: Spool?, grams: Double, hours: Double, qty: Int,
                                    costed: KhaytEngine.CostedPart?, reclaimsTax: Bool = false) -> JSONValue {
        guard case .object(var record) = order,
              case .array(var rows)? = record["parts"] else { return order }

        for i in rows.indices {
            guard case .object(var part) = rows[i],
                  case .string(let id)? = part["id"], id == partId else { continue }

            part["name"] = .string(name)
            part["printWeight"] = .number(max(0, grams))
            part["printTime"] = .number(max(0, hours))
            part["qty"] = .number(Double(max(1, qty)))

            if let spool {
                CalculatorPart.put(spool.costing(reclaimsTax: reclaimsTax), on: &part, was: part)
            }
            if let costed {
                // `costed.cost` is ONE piece; `baseCost` is the line, as every
                // other path writes it (`partRows`) and the reports sum it.
                let pieces = max(1, Self.plainNumber(part["qty"]) ?? 1)
                part["unitCost"] = .number(costed.cost)
                part["baseCost"] = .number(costed.cost * pieces)
                for (key, value) in costed.rates.fields { part[key] = value }
            }
            rows[i] = .object(part)
        }
        record["parts"] = .array(rows)
        return .object(record)
    }

    /// How long one part took, from the record rather than the decoded model.
    ///
    /// `Order.Part` does not carry `printTime` — nothing on screen needed it
    /// until a part could be edited, and adding it to the model would change
    /// what every other reader of that type decodes. The record has always had
    /// it.
    func partHours(_ orderId: Order.ID, partId: String) async -> Double? {
        guard case .object(let order)? = orderRows.first(where: {
            if case .object(let o) = $0, case .string(let id)? = o["id"] { return id == orderId }
            return false
        }), case .array(let rows)? = order["parts"] else { return nil }

        for row in rows {
            guard case .object(let part) = row,
                  case .string(let id)? = part["id"], id == partId else { continue }
            if case .number(let hours)? = part["printTime"] { return hours }
            return nil
        }
        return nil
    }

    /// What the library file this part was printed from says it weighs and takes.
    ///
    /// Nil when the part was never linked to one — a job auto-logged from a
    /// printer's own history knows a filename and nothing about the library.
    func partSuggestion(fileId: String?) async -> KhaytEngine.PartFromFile? {
        guard let engine, let fileId, let rec = row(for: fileId) else { return nil }
        return try? await engine.partFromFile(rec)
    }

    /// Hand a finished job over.
    ///
    /// Not a status change: a delivered job stays `completed` and carries a
    /// `deliveredAt`. Setting a status here would take it out of the very
    /// column the action feeds — see `KhaytOrderStatus.stageOf`.
    func markDelivered(_ id: Order.ID) async {
        var before: JSONValue?
        let wrote = await writeToOneOrder(id, named: words.callIt("queue.delivered"), as: .person("orders", "edit")) { order, engine, _ in
            before = order
            let out = try await engine.markDelivered(order: order, now: Date())
            guard out.ok, let changed = out.order else {
                throw MoveRefused(sentence: self.words.callIt("mac.not_finished_yet"))
            }
            // The same line Khayt and Bed Ready write.
            return OneOrderEdit(order: changed, activity: "\(id) → delivered")
        }
        // Not a status move, so the move's own WhatsApp send never sees it.
        if wrote { await sendOwedWhatsApp(before: before, jobId: id) }
    }

    /// The parcel left the shop.
    ///
    /// Like `markDelivered`, this does not move the status — a job in the post
    /// is finished work, and giving it a status of its own would take it out of
    /// every figure that counts finished work. `lib/order-status.js` owns the
    /// rule; this is the same call Khayt makes.
    func markShipped(_ id: Order.ID) async {
        var owed: [KhaytEngine.WebhookDelivery] = []
        var before: JSONValue?
        let wrote = await writeToOneOrder(id, named: words.callIt("queue.shipped"), as: .person("orders", "edit")) { order, engine, root in
            before = order
            let out = try await engine.markShipped(order: order, now: Date())
            guard out.ok, let changed = out.order else {
                throw MoveRefused(sentence: self.words.callIt("mac.not_finished_yet"))
            }
            owed = await Self.shippedDeliveries(before: order, after: changed, root: root, engine: engine)
            return OneOrderEdit(order: changed, activity: "\(id) → shipped")
        }
        if wrote { await sendOwedWhatsApp(before: before, jobId: id) }
        if wrote, !owed.isEmpty { await fire(owed) }
    }

    /// The `order_shipped` webhook a parcel leaving owes, or none.
    ///
    /// The Mac shipped jobs and told no subscriber: Khayt's Ship dialog fires
    /// `order_shipped`, and a shop's fulfilment automation listening for it
    /// heard nothing from this app (Oct 2026). Only on the edge INTO shipped —
    /// a job already in the post, re-stamped, is not a second parcel, and a
    /// consumer counting parcels would count it twice.
    static func shippedDeliveries(before: JSONValue, after: JSONValue,
                                  root: [String: JSONValue],
                                  engine: KhaytEngine) async -> [KhaytEngine.WebhookDelivery] {
        if case .object(let was) = before, let at = was["shippedAt"], at != .null { return [] }
        let settings = Self.settings(root)
        return (try? await engine.webhookDeliveries(
            order: after,
            effects: [WebhookEffect(kind: "webhook", event: "order_shipped", newStatus: nil)],
            settings: DevConnectors.withDev(settings),
            shopName: plainString(settings["bizEn"]) ?? plainString(settings["bizAr"]) ?? "Khayt",
            clientName: emailClientName(for: asObject(after) ?? [:], in: rows(root, "clients")),
            currency: PortalPaymentQuestion.jobCurrency(after, settings: settings, clients: rows(root, "clients")),
            at: ISO8601DateFormatter().string(from: Date()),
            nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
    }

    /// Hand a finished job to a carrier: who, which service, and the tracking
    /// number — `lib/shipment.js`, the Electron Ship dialog's own rule.
    ///
    /// Only a finished job not yet handed over, which is `markShipped`'s gate:
    /// a parcel cannot leave before the thing in it is made.
    func ship(_ id: Order.ID, carrier: String, service: String?, trackingNumber: String) async {
        var owed: [KhaytEngine.WebhookDelivery] = []
        var before: JSONValue?
        let wrote = await writeToOneOrder(id, named: words.callIt("ship.title"), as: .person("orders", "edit")) { order, engine, root in
            before = order
            guard case .object(let o) = order, o["status"] == .string("completed"),
                  o["deliveredAt"] == nil || o["deliveredAt"] == .null else {
                throw MoveRefused(sentence: self.words.callIt("mac.not_finished_yet"))
            }
            let shipped = try await engine.shipmentCreate(order: order, carrier: carrier, service: service,
                                                          trackingNumber: trackingNumber, at: Date())
            owed = await Self.shippedDeliveries(before: order, after: shipped, root: root, engine: engine)
            return OneOrderEdit(order: shipped, activity: "\(id) → shipped")
        }
        if wrote { await sendOwedWhatsApp(before: before, jobId: id) }
        if wrote, !owed.isEmpty { await fire(owed) }
        // And the customer's page, which shows the parcel (order-flows.js
        // republishes after shipping, so the page shows the carrier and number).
        if wrote { await republishPortalIfPublished(id) }
    }

    /// A parcel already sent: a corrected tracking number, or a status picked
    /// by hand. Never moves it backwards — `carriers.advanceShippingStatus`.
    func updateShipment(_ id: Order.ID, status: String?, trackingNumber: String) async {
        let wrote = await writeToOneOrder(id, named: words.callIt("ship.manage_title"), as: .person("orders", "edit")) { order, engine, _ in
            OneOrderEdit(order: try await engine.shipmentUpdate(order: order, status: status,
                                                                trackingNumber: trackingNumber, at: Date()).order)
        }
        if wrote { await republishPortalIfPublished(id) }
    }

    /// The carriers the Ship sheet offers, Manual last and always there.
    func carriersToShipWith() async -> [KhaytEngine.CarrierChoice] {
        guard let engine else { return [] }
        return (try? await engine.carriersToShipWith(settings: .object(settingsDict))) ?? []
    }

    /// Undo a payment: the money was never received, or was recorded against
    /// the wrong job. Nothing leaves the shop; the one refusal is a payment
    /// plan with rows marked collected (`lib/order-payment.js` says why), and
    /// the sentence tells the shop to untick them first.
    func clearPayment(_ id: Order.ID) async {
        let wrote = await writeToOneOrder(id, named: words.callIt("mac.clear_payment"), as: .person("invoicing", "edit")) { order, engine, root in
            // The book: a kept excess that was carried to another job is never deleted (#3097 review).
            // Today: kept money cleared is a reversal dated today, never a removal (#3171).
            let out = try await engine.clearPayment(order: order, orders: Self.rows(root, "printLog"),
                                                    today: Self.localDay())
            // A voided or credited invoice (#2981 read): what was paid there
            // is owed back, so clearing it would erase that debt.
            if out.refused == "voided" {
                throw MoveRefused(sentence: self.words.callIt("pay.clear_voided"))
            }
            // Part of what the job kept above its bill as owed back was refunded or carried (#3097).
            if out.refused == "owed_back_moved" {
                throw MoveRefused(sentence: self.words.callIt("pay.clear_owed_back_moved"))
            }
            if out.refused != nil {
                throw MoveRefused(sentence: self.words.callIt("pay.clear_plan_first"))
            }
            return OneOrderEdit(order: out.order)
        }
        // The customer's page showed it paid, as recording it republished it.
        if wrote { await republishPortalIfPublished(id) }
    }

    /// The shape both money edits share: one order, changed by the shared rules,
    /// written and stamped inside the same swap every other edit uses.
    /// True when the edit reached the book — what lets a caller send what the
    /// edit owes outward only for a change that was actually kept.
    ///
    /// `gate` is REQUIRED: what the edit is, to the staff lock. Every money
    /// and order edit funnels through here, and before the alpha.62 review
    /// half of them asked nothing — a viewer could clear a payment.
    @discardableResult
    func writeToOneOrder(_ id: Order.ID, named actionName: String, as gate: LockGate,
                                 undoable: Bool = true,
                                 change: @escaping (JSONValue, KhaytEngine, [String: JSONValue])
                                 async throws -> OneOrderEdit) async -> Bool {
        moveProblem = nil
        moveNotices = []
        guard permitted(gate) else { return false }
        guard let build = source.build else {
            moveProblem = words.callIt("mac.move_sample"); return false
        }
        guard let engine else {
            moveProblem = words.callIt("mac.move_no_engine"); return false
        }

        var undo: [ChangedRecord] = []
        var republish = false
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                undo = []  // the book moved and this runs again: one entry, not two
                republish = false
                var orders = Self.rows(root, "printLog")
                guard let target = orders.first(where: { Self.recordId($0) == id }) else {
                    throw MoveRefused(sentence: self.words.callIt("mac.move_gone"))
                }
                // A `.system` write is not a person's (a payment the
                // provider confirmed): nobody at this Mac is credited for it.
                let actor = self.actor(for: gate)
                let edit = try await change(target, engine, root)
                // A number given in this write stays on the job when it is undone, as after a move.
                if edit.settings != nil, let at = orders.firstIndex(where: { Self.recordId($0) == id }),
                   case .object(var before) = target, case .object(let numbered) = edit.order {
                    Self.keepNumber(of: numbered, on: &before)
                    orders[at] = .object(before)
                }
                Self.write(&root, "printLog", changed: [edit.order], before: orders, into: &undo)
                if let settings = edit.settings { root["settings"] = settings }
                // The rule asked, OR what the job is billed moved: every sheet
                // that writes one job (Job, Order details, Recalculate…)
                // republishes the way the desktop's editor does (#3067 review 1).
                republish = !undo.isEmpty
                    && (edit.republish || Self.moneyOf(target) != Self.moneyOf(edit.order))
                // The shared rules ask for this and it is the app's to write. A
                // handover that reached the book but not the log would be the
                // one status change a shop most often has to explain later,
                // recorded nowhere.
                if let text = edit.activity {
                    Self.appendActivity(&root, text: text, ref: id, root: root, actor: actor)
                }
            }
            // `undoable: false` for a write whose undo would do harm: putting
            // back a portal payment's record without its key has the next
            // check record the payment all over again.
            if undoable { registerMoveUndo(undo, named: actionName) }
            await load(source)
            // The rule's `republish_portal`, honoured once the write has landed.
            if republish { await republishPortalIfPublished(id) }
            return true
        } catch let refusal as MoveRefused {
            moveProblem = refusal.sentence
            return false
        } catch {
            moveProblem = self.said(error)
            return false
        }
    }

    /// One order after a rule changed it, and the line it asked for in the log.
    struct OneOrderEdit {
        let order: JSONValue
        var activity: String? = nil
        /// The rule's `republish_portal`: the customer's page (and the `due`
        /// the cloud matches payments against) must be put up again (#85).
        var republish = false
        /// The settings, when the edit gave an invoice number and so moved the shop's counter.
        var settings: JSONValue? = nil
    }

    /// What a job is billed, as the desktop's order editor compares it before
    /// and after a save (`renderer/order-flows.js` moneyOf): price, discount,
    /// shipping, extra lines, gift card, currency. A change republishes the
    /// customer's page, whose `due` is built from these.
    nonisolated static func moneyOf(_ order: JSONValue) -> [JSONValue] {
        guard case .object(let o) = order else { return [] }
        func orNull(_ v: JSONValue?) -> JSONValue { v ?? .null }
        // `o.giftCardDiscount || 0` and `o.currency || null`: falsy reads as the default.
        let gift: JSONValue = {
            switch o["giftCardDiscount"] {
            case .number(let n)? where n != 0: return .number(n)
            case .string(let s)? where !s.isEmpty: return .string(s)
            default: return .number(0)
            }
        }()
        let currency: JSONValue = { if case .string(let s)? = o["currency"], !s.isEmpty { return .string(s) }; return .null }()
        return [orNull(o["price"]), orNull(o["discountPct"]), orNull(o["shippingCost"]),
                orNull(o["extraLines"]), gift, currency]
    }

    /// A flag a static rule sets for its caller. A write closure reruns when
    /// the book moves, so the caller resets it on each pass.
    final class Flag: @unchecked Sendable { var on = false }

    // MARK: - Money an old defect took off the book

    /// What the affected orders are understating by, one sum for each currency they are in:
    /// 100 USD and 50 SAR are not 150 of either.
    var depositsUnaccounted: String {
        Self.eachCurrency(erasedDeposits.map { (depositCurrency($0), $0.lost) })
    }

    nonisolated static func eachCurrency(_ amounts: [(code: String, lost: Double)]) -> String {
        var sums: [(code: String, lost: Double)] = []
        for one in amounts {
            if let at = sums.firstIndex(where: { $0.code == one.code }) { sums[at].lost += one.lost }
            else { sums.append(one) }
        }
        return sums.map { one in
            // At the currency's own decimals: 0.125 dinars is not 0.13.
            let unit = pow(10.0, Double(CurrencyDigits.minor(one.code)))
            return Money.text((one.lost * unit).rounded() / unit, one.code)
        }.joined(separator: " + ")
    }

    /// The currency an affected order's figures are in: its own, else its customer's, else the shop's.
    func depositCurrency(_ entry: KhaytEngine.ErasedDeposit) -> String {
        PortalPaymentQuestion.jobCurrency(entry.order, settings: settingsDict, clients: clientRows)
    }

    /// Put one order's paid figure back.
    ///
    /// Through `writeToOneOrder` like every other money edit, so it takes the
    /// same ownership check, the same atomic swap and the same undo — a repair
    /// a shop cannot take back would be a worse thing to offer than none.
    ///
    /// The REPAIR is the shared rule's: this app does not decide what the
    /// figure should be, and the rule refuses an order that no longer looks
    /// affected, which is what makes a list read a minute ago harmless.
    func restoreDeposit(_ id: Order.ID) async {
        await writeToOneOrder(id, named: words.callIt("dep.restore_btn"), as: .person("invoicing", "edit")) { _, engine, root in
            let out = try await engine.restoreDeposit(orders: Self.rows(root, "printLog"),
                                                      orderId: id, settings: Self.settings(root))
            guard out.ok, let repaired = out.order else {
                throw MoveRefused(sentence: self.words.callIt("mac.deposit_not_affected"))
            }
            // A money figure changing under a shop's feet is exactly what the
            // activity log is for.
            return OneOrderEdit(order: repaired,
                                activity: "\(id) → " + self.words.callIt("dep.restored"))
        }
    }

    // MARK: - Paying over months (Shop+PaymentPlan.swift)

    /// What one job still owes, by the rule every other owed figure uses.
    ///
    /// Asked of the engine rather than subtracted here: `orderOwedRaw` takes
    /// gift cards and credit notes off as well as the cash, and it is the same
    /// figure the masthead and the Spending screen already show — a second
    /// subtraction would give the plan sheet an opinion of its own about what a
    /// customer owes.
    /// What a payment against this job can be — `KhaytOrderPayment.cashDue`.
    func cashDue(_ id: Order.ID) async -> KhaytEngine.CashDue? {
        guard let engine,
              let raw = orderRows.first(where: { Self.recordId($0) == id }) else { return nil }
        return try? await engine.cashDue(order: raw, settings: settingsDict, orders: orderRows, clients: clientRows)
    }

    func owedOn(_ id: Order.ID) async -> Double? {
        guard let engine,
              let raw = orderRows.first(where: { Self.recordId($0) == id }) else { return nil }
        return try? await engine.owedRaw(order: raw, settings: settingsDict, orders: orderRows)
    }

    // MARK: - Gift cards

    /// A code somebody can read down a telephone: no I/O/0/1, nothing to
    /// mishear. Only a SUGGESTION — the sheet lets it be typed over, and the
    /// shared rule has the final say on whether it is allowed.
    static func giftCardCode() -> String {
        let alphabet = Array("ACDEFGHJKLMNPQRTUVWXY2346789")
        return String((0..<8).map { _ in alphabet.randomElement()! })
    }

    /// Issue one, through `lib/gift-card.js`.
    ///
    /// The rule builds the record and refuses the bad ones; this writes what it
    /// returns. Nothing is written when it refuses, so a rejected code leaves
    /// the book exactly as it was.
    /// Returns nil when the card was issued, or what to tell the shop.
    func issueGiftCard(code: String, balance: Double,
                       issuedTo: String?, expires: Date?) async -> String? {
        guard permitted("invoicing", "create") else { return moveProblem }
        guard let build = source.build, StoreLock.weOwnIt(build) else {
            return words.callIt("mac.read_only")
        }
        guard let engine else { return "the engine is not loaded" }

        var input: [String: JSONValue] = [
            "code": .string(code),
            "initialBalance": .number(balance),
        ]
        if let issuedTo {
            input["issuedTo"] = .string(issuedTo)
            input["issuedToName"] = .string(clientNames[issuedTo]?.name ?? "")
        }
        if let expires { input["expiresAt"] = .string(Self.localDay(expires)) }

        let made: KhaytEngine.IssuedCard
        do {
            made = try await engine.newGiftCard(input, id: Self.uid("GC"),
                                                now: Self.isoNow(), existing: giftCardRows)
        } catch {
            return self.said(error)
        }
        guard made.ok, let card = made.card else {
            // The rule answers with a key; the window owns the language.
            return words.callIt(made.error ?? "giftCardCodeInvalid")
        }

        do {
            try await StoreWriter.updateOffMain(build) { root in
                var rows: [JSONValue] = []
                if case .array(let existing)? = root["giftCards"] { rows = existing }
                rows.append(card)
                root["giftCards"] = .array(rows)
            }
        } catch {
            return self.said(error)
        }
        await load(source)
        return nil
    }

    /// The same, for a file that arrived some other way.
    func addModelToLibrary(_ url: URL) async {
        guard permitted("inventory", "create") else { return }
        importing = true
        defer { importing = false }
        do {
            let added = try await LibraryImport.add(url, shop: self)
            Telemetry.feature(.libraryImport, in: self)
            let key = added.movedIn ? "mac.model_moved" : "mac.model_added"
            importNote = added.measured
                ? words.callIt(key,
                               ["name": .string(added.name),
                                "n": .number(Double(added.triangleCount ?? 0))])
                : words.callIt(key + "_plain", ["name": .string(added.name)])
        } catch let refusal as LibraryImport.Failure {
            importProblem = refusal.said(words)
        } catch {
            importProblem = self.said(error)
        }
    }

    // MARK: - Points a customer has earned

    /// Whether the shop runs a rewards programme at all.
    ///
    /// Off unless the shop turned it on, and then nothing below is drawn. A
    /// points line on a customer who earns none is a screen inventing a
    /// programme the shop never agreed to.
    var loyaltyOn: Bool {
        if case .bool(true)? = settingsDict["loyaltyEnabled"] { return true }
        return false
    }

    /// Where one customer stands: earned, spent, and left to spend.
    ///
    /// ── WHY THIS APP COULD NOT ANSWER IT ──────────────────────────────────
    ///
    /// The sum lived in `renderer/clients.js`, so a customer's points existed
    /// only in the other window — while the programme went on accruing them
    /// for a shop working here. It is `lib/loyalty.js` now, and this asks it.
    func loyalty(of clientId: String) async -> KhaytEngine.LoyaltyStanding? {
        guard loyaltyOn, let engine, !clientId.isEmpty else { return nil }
        return try? await engine.loyalty(orders: orderRows, ledger: loyaltyRows,
                                         clientId: clientId, settings: settingsDict,
                                         clients: clientRows)
    }
}

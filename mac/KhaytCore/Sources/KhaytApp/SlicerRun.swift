import Foundation
import KhaytCore

/// Slicing a model to find out what it really takes.
///
/// ── WHY A GUESS IS NOT ENOUGH ─────────────────────────────────────────────
///
/// `Mesh` measures a model's geometry and `lib/stl-estimate.js` turns that
/// into a weight and a time. It is an estimate and says so: scored against a
/// real slicer, geometry in this range lands between +58% and -66%.
///
/// Measured on the shop's own articulated dragon, 2026-09-16: the mesh is
/// 19.79 cm³, so about 24.5 g solid, and the estimator said 12.7 g. The
/// slicer said 57.18 g across four colours. The difference is purge — every
/// colour change on a toolchanger flushes filament, and geometry cannot know
/// that. No estimator ever will.
///
/// So where the shop has a slicer, ask it. This runs the shop's own slicer
/// with the shop's own argument template, reads the G-code it produced, and
/// takes the slicer's figures — the same thing `runSlice` in `main.js` does,
/// through the same shared rules, so the two apps cannot disagree about what
/// a model costs.
///
/// ── WHAT IS SHARED AND WHAT IS HERE ───────────────────────────────────────
///
/// Shared, because both are security decisions on untrusted settings: which
/// binaries may be launched (`isAllowedSlicerBinary`) and how the argument
/// template is split (`sliceArgv`). Here, because it is plumbing: spawning,
/// the temporary directory, the timeout, and finding the file afterwards.
enum SlicerRun {

    /// A slice takes real time on a real model. Three minutes is what
    /// `main.js` allows, and this matches it rather than inventing a second
    /// patience.
    static let patience: TimeInterval = 180

    /// Where a shop's own slice runs (slice-and-send): serial, so two sends
    /// never race one slicer, and a dispatch queue rather than the cooperative
    /// pool, which a three-minute blocking slice would starve.
    static let queue = DispatchQueue(label: "khayt.slice", qos: .userInitiated)

    /// How much of the G-code is read. The slicer writes its totals in the
    /// header and the footer; the middle is a million moves nobody needs.
    static let window = 65_536

    enum Failure: Error, CustomStringConvertible, Equatable {
        case notAllowed(String)
        case noSlicer
        case missingModel
        case producedNothing(String)
        case tookTooLong(String)
        case failed(String)

        var description: String {
            switch self {
            case .notAllowed(let name): "That program is not allowed as a slicer: \(name)"
            case .noSlicer: "No slicer is set up."
            case .missingModel: "That model file is not there."
            case .producedNothing(let why): "The slicer produced no G-code. \(why)"
            case .tookTooLong(let name): "\(name) took too long."
            case .failed(let why): why
            }
        }

        /// The same, in the shop's language: Khayt's own sentences from the
        /// shared catalogue (`slicer.*`), the slicer's own words as it said them.
        @MainActor func said(_ words: Words) -> String {
            switch self {
            case .notAllowed(let name): words.callIt("slicer.not_allowed", ["name": .string(name)])
            case .noSlicer: words.callIt("slicer.not_set_up")
            case .missingModel: words.callIt("slicer.no_model")
            case .producedNothing(let why): words.callIt("slicer.no_gcode") + " " + why
            case .tookTooLong(let name): words.callIt("slicer.too_long", ["name": .string(name)])
            case .failed(let why): why
            }
        }
    }

    /// What the slicer said about the model.
    struct Sliced: Sendable, Equatable {
        var grams: Double?
        var hours: Double?
        /// Whether the weight is the slicer's own or was derived from the
        /// volume it reported and the shop's density. Carried out so nothing
        /// downstream shows a derived figure as one the slicer stood behind.
        var weighedBySlicer = true
        var slicer: String?
        var material: String?
    }

    /// Slice `model`. The G-code lands wherever `argv` told the slicer to put
    /// it — the caller's own scratch directory, which the caller removes.
    ///
    /// `allowed` is the caller's answer from `isAllowedSlicerBinary`, asked
    /// through the engine — passed in rather than asked here so this stays
    /// free of the runtime and testable on its own.
    ///
    /// BLOCKING for as long as the slicer runs (up to `timeout`): a caller on
    /// the main actor goes through `Task.detached`.
    ///
    /// It used to make a scratch directory of its own and hand it back, but the
    /// slicer never wrote there — `argv` already named the caller's directory —
    /// and nobody removed it, so every customer upload left an empty
    /// `khayt-slice-…` folder behind in the temporary directory.
    static func slice(_ model: URL, with slicer: KhaytEngine.Slicer, argv: [String],
                      allowed: Bool, timeout: TimeInterval = patience) throws {
        guard allowed else { throw Failure.notAllowed(slicer.name) }
        guard !slicer.path.isEmpty, FileManager.default.isExecutableFile(atPath: slicer.path) else {
            throw Failure.noSlicer
        }
        guard FileManager.default.fileExists(atPath: model.path) else { throw Failure.missingModel }
        try run(slicer.path, argv, timeout: timeout, name: slicer.name)
    }

    /// A STRANGER'S 3MF, REDUCED TO ITS SHAPES.
    ///
    /// A 3MF is a zip, and what a slicer reads from it is not only geometry:
    /// `Metadata/*.config` and `project_settings.config` carry the whole
    /// print profile, including `post_process`, a command the slicer RUNS
    /// when it exports G-code (the CVE-2023-47268 class). A customer's upload
    /// over the shop's Wi-Fi reached the slicer with its own settings, so a
    /// model could run a program on this Mac with no PIN. Rewritten in place
    /// from the content types, the relationships and the `3D/…model` parts
    /// only; the shop's own presets are applied to what is left, as for any
    /// bare model. Throws when there is no model part to keep.
    nonisolated static func keepOnlyTheModel(_ url: URL, limit: Int = 64 << 20) throws {
        let entries = try Zip.entries(of: url)
        var kept: [ZipWrite.Member] = []
        var total = 0
        for entry in entries {
            let name = entry.name.lowercased()
            guard !name.contains(".."), !name.hasPrefix("/") else { continue }
            let keep = name == "[content_types].xml" || name.hasPrefix("_rels/")
                || name.hasPrefix("3d/_rels/") || (name.hasPrefix("3d/") && name.hasSuffix(".model"))
            guard keep else { continue }
            total += entry.size
            guard total <= limit else { throw Failure.missingModel }
            kept.append(ZipWrite.Member(entry.name, try Zip.data(of: entry, in: url, limit: limit)))
        }
        guard kept.contains(where: { $0.name.lowercased().hasSuffix(".model") }) else { throw Failure.missingModel }
        try ZipWrite.archive(kept).write(to: url, options: .atomic)
    }

    /// What an Orca or Bambu Studio fork slices for a model with no settings of
    /// its own, run with the arguments Khayt chose: a PROJECT 3MF made from the
    /// model, carrying the printer the shop last used in that slicer and a print
    /// and filament profile it accepts (`SlicerProject`). Never preset flags:
    /// Snapmaker Orca's command line segfaults on `--load-settings`, with or
    /// without `--load-filaments` (reproduced Nov 27 2026, "signal 11" on every
    /// U1 STL sent from Khayt); the same presets inside the project slice.
    ///
    /// Every decision is the shared rule's: which family, whether the default
    /// arguments run, whether the model needs presets, where the slicer keeps
    /// them, which to take, what the project holds. This sequences them and
    /// does the file I/O. The model itself comes back when nothing is needed or
    /// nothing can be done (a slice is still attempted), with the reason.
    static func sliceInput(engine: KhaytEngine, slicer: KhaytEngine.Slicer,
                           template: String, model: URL,
                           outDir: URL, heads: SlicerProject.HeadTarget? = nil,
                           jobPrinter: String? = nil) async -> SlicerProject.Prepared {
        let asIs = SlicerProject.Prepared(model: model, problem: nil)
        guard (try? await engine.slicerFamily(path: slicer.path)) == "orca",
              (try? await engine.usesDefaultSliceArgs(template: template, slicer: slicer.path)) == true
        else { return asIs }
        let zipped = model.pathExtension.lowercased() == "3mf" ? (try? Zip.entries(of: model)) : nil
        let entries = zipped?.map(\.name)
        // A project's own settings, to tell one this slicer will refuse
        // (`foreignProject`): a BambuStudio project for a U1 with an H2D process.
        let config = Self.projectConfig(model, entries: zipped)
        let foreign = (try? await engine.foreignProject(config)) == true
        guard (try? await engine.needsPresets(model: model.path, entries: entries, projectConfig: config)) == true,
              let plan = try? await engine.slicerProjectPlan(model: model.path, entries: entries, foreign: foreign)
        else { return asIs }
        if plan == "unsupported" {
            return SlicerProject.Prepared(model: model, problem: "Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself.")
        }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        var isDir: ObjCBool = false
        guard let roots = (try? await engine.presetRoots(slicer: slicer.path, home: home))?
            .first(where: { FileManager.default.fileExists(atPath: $0.dir, isDirectory: &isDir) && isDir.boolValue })
        else {
            return SlicerProject.Prepared(model: model, problem: "Open the slicer once and pick your printer, so Khayt can use its settings.")
        }
        let conf = (try? String(contentsOfFile: roots.confFile, encoding: .utf8)) ?? ""
        // ── EACH FILAMENT ON A HEAD THAT HOLDS IT ────────────────────────
        //
        // P0, Nov 29: the Big U1 job was sliced for one filament on T0, and
        // head 1 (T0) was empty; it paused at 0.1% on "e0 filament runout".
        // Where Khayt writes the settings itself, the project's filaments (or
        // the job's material, for a bare model) are put on the heads that hold
        // them, one preset per head, the objects moved with them; and when no
        // head can take them — or only a far colour can — nothing is sliced.
        var want: JSONValue? = nil
        var colours: [String]? = nil
        var moved: String? = nil
        var substituted: [KhaytEngine.Substituted] = []
        if let heads, ["add-config", "replace-config", "stl"].contains(plan) {
            // ONE RULE (`lib/head-map.js forSlice`, the desktop's too): the
            // filaments (with the job's saved substitutes), their heads (the
            // shop's choices on the sheet win), one preset per head, the
            // objects moved. A problem the shop did not answer still stops it.
            let facts = Self.headFacts(model, entries: zipped, plan: plan)
            var input = Self.headInput(plan: plan, config: config, facts: facts, heads: heads)
            if case .object(var o) = input {
                o["baseSettings"] = .string(facts.base)
                o["chosen"] = .object(Dictionary(uniqueKeysWithValues: heads.chosen.map {
                    (String($0.key), JSONValue.number(Double($0.value))) }))
                input = .object(o)
            }
            guard let slice = try? await engine.headForSlice(input) else {
                return SlicerProject.Prepared(model: model, problem: nil, stops: true, said: "")
            }
            guard slice.ok, let filaments = slice.want, let xml = slice.modelSettings else {
                let said = (try? await engine.headSay(slice.verdict ?? .null, templates: heads.templates,
                                                      lang: heads.lang, printer: heads.printer)) ?? ""
                return SlicerProject.Prepared(model: model, problem: nil, stops: true, said: said)
            }
            want = filaments
            colours = slice.colours
            moved = xml
            substituted = slice.substituted ?? []
        }
        // WHICH printer (`printerFor`, the shared rule): the job's machine,
        // then the project's own printer, then the slicer's last one. A U1
        // project was sliced for whatever printer was last picked in the
        // slicer (Dev Hub, Nov 29).
        var from: [String: JSONValue] = [:]
        if let jobPrinter, !jobPrinter.isEmpty { from["jobPrinter"] = .string(jobPrinter) }
        if let config { from["projectConfig"] = config }
        guard let choice = try? await engine.choosePresets(conf: conf, user: roots.user,
                                                            system: roots.system, bundled: roots.bundled, want: want,
                                                            from: .object(from))
        else { return asIs }
        guard choice.ok, let machine = choice.machine, let process = choice.process,
              let filament = choice.filament else {
            return SlicerProject.Prepared(model: model, problem: choice.error,
                                          stops: Self.stops(choice.code) || heads != nil)
        }
        let presets: JSONValue = want != nil ? .array(choice.filaments ?? [filament]) : filament
        var prepared = await SlicerProject.prepare(model, plan: plan, machine: machine, process: process,
                                                   filament: presets, colours: want != nil ? colours : nil,
                                                   modelSettings: moved, engine: engine, outDir: outDir)
        prepared.printerSource = choice.printerSource
        prepared.substituted = substituted
        return prepared
    }

    /// What the shared head rules read from a 3MF: its own object settings
    /// (nil for none), whether it is painted, and the settings to move.
    struct HeadFacts { let settingsXml: String?; let painted: Bool; let base: String }

    static func headFacts(_ model: URL, entries zipped: [Zip.Entry]?, plan: String) -> HeadFacts {
        let settingsXml = zipped.flatMap { Self.member(model, entries: $0, name: SlicerProject.modelSettingsMember) }
        let painted = zipped.map { Self.painted(model, entries: $0) } ?? false
        let base = settingsXml ?? SlicerProject.modelSettings(
            objectIds: plan == "stl" ? ["1"] : zipped.map { Self.buildObjectIds(model, entries: $0) } ?? ["1"])
        return HeadFacts(settingsXml: settingsXml, painted: painted, base: base)
    }

    /// The input `proposal` and `forSlice` take, as main.js builds it.
    static func headInput(plan: String, config: JSONValue?, facts: HeadFacts,
                          heads: SlicerProject.HeadTarget) -> JSONValue {
        let loaded: [JSONValue] = heads.loaded.map { h in
            var o: [String: JSONValue] = ["slot": .number(Double(h.slot))]
            if let hex = h.hex { o["hex"] = .string(hex) }
            if let m = h.material { o["material"] = .string(m) }
            if let r = h.runout { o["runout"] = .bool(r) }
            return .object(o)
        }
        var o: [String: JSONValue] = [
            "plan": .string(plan), "painted": .bool(facts.painted), "loaded": .array(loaded),
            "count": .number(Double(heads.count)), "substitutes": heads.substitutes,
            "settingsXml": facts.settingsXml.map(JSONValue.string) ?? .null,
        ]
        if let config { o["projectConfig"] = config }
        if let material = heads.material { o["material"] = .string(material) }
        return .object(o)
    }

    // MARK: - The choice sheet's question

    /// What a Slice & print WOULD slice (`hub:slice-plan`): for which printer
    /// (and which rule chose it), with which process, and each filament's
    /// proposed head — or that the project is sliced as it is. Reads; slices
    /// nothing, writes nothing.
    struct SlicePlan: Sendable {
        /// Sliced with the project's own settings, on the heads it names.
        var asIs = false
        var proposal: KhaytEngine.HeadProposal? = nil
        var machine: String? = nil
        var process: String? = nil
        /// `printerFor`'s source: "job", "project" or "last-used".
        var printerFrom: String? = nil
        /// Why it cannot slice at all (no presets, packed profiles): said, and
        /// Slice & check stays off.
        var problem: String? = nil
    }

    static func slicePlan(engine: KhaytEngine, slicer: KhaytEngine.Slicer, template: String, model: URL,
                          heads: SlicerProject.HeadTarget?, jobPrinter: String?) async -> SlicePlan {
        guard (try? await engine.slicerFamily(path: slicer.path)) == "orca",
              (try? await engine.usesDefaultSliceArgs(template: template, slicer: slicer.path)) == true
        else { return SlicePlan(asIs: true) }
        let zipped = model.pathExtension.lowercased() == "3mf" ? (try? Zip.entries(of: model)) : nil
        let entries = zipped?.map(\.name)
        let config = Self.projectConfig(model, entries: zipped)
        let foreign = (try? await engine.foreignProject(config)) == true
        guard (try? await engine.needsPresets(model: model.path, entries: entries, projectConfig: config)) == true,
              let plan = try? await engine.slicerProjectPlan(model: model.path, entries: entries, foreign: foreign)
        else { return SlicePlan(asIs: true) }
        if plan == "unsupported" {
            return SlicePlan(problem: "Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself.")
        }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        var isDir: ObjCBool = false
        guard let roots = (try? await engine.presetRoots(slicer: slicer.path, home: home))?
            .first(where: { FileManager.default.fileExists(atPath: $0.dir, isDirectory: &isDir) && isDir.boolValue })
        else { return SlicePlan(problem: "Open the slicer once and pick your printer, so Khayt can use its settings.") }
        var out = SlicePlan()
        if let heads, !heads.loaded.isEmpty, ["add-config", "replace-config", "stl"].contains(plan) {
            let facts = Self.headFacts(model, entries: zipped, plan: plan)
            out.proposal = try? await engine.headProposal(Self.headInput(plan: plan, config: config, facts: facts, heads: heads))
        }
        let conf = (try? String(contentsOfFile: roots.confFile, encoding: .utf8)) ?? ""
        var from: [String: JSONValue] = [:]
        if let jobPrinter, !jobPrinter.isEmpty { from["jobPrinter"] = .string(jobPrinter) }
        if let config { from["projectConfig"] = config }
        if let choice = try? await engine.choosePresets(conf: conf, user: roots.user, system: roots.system,
                                                         bundled: roots.bundled, want: nil, from: .object(from)) {
            if choice.ok {
                out.machine = Self.presetName(choice.machine)
                out.process = Self.presetName(choice.process)
                out.printerFrom = choice.printerSource
            } else {
                out.problem = choice.error
            }
        }
        return out
    }

    /// A flattened preset's own name.
    nonisolated static func presetName(_ preset: JSONValue?) -> String? {
        guard case .object(let o)? = preset, case .string(let name)? = o["name"] else { return nil }
        return name
    }

    /// The preset rule's refusals that mean "do not run the slicer": the
    /// printer's settings are there and unreadable, so its defaults would be
    /// used instead (`lib/slicer-presets.js`, as main.js stops on it).
    nonisolated static func stops(_ code: String?) -> Bool { code == "packed-profiles" }

    /// One text member of a 3MF, capped at 8 MB; nil when absent or unreadable.
    static func member(_ model: URL, entries: [Zip.Entry], name: String) -> String? {
        guard let entry = entries.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }),
              let data = try? Zip.data(of: entry, in: model, limit: 8 << 20) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Is any model in this 3MF painted head by head? Its filament numbers live
    /// in its triangles (`paint_color`), which moving its objects does not
    /// change, so such a model must not be moved onto other heads.
    static func painted(_ model: URL, entries: [Zip.Entry]) -> Bool {
        let marks = [Data("paint_color".utf8), Data("mmu_segmentation".utf8)]
        for entry in entries where entry.name.lowercased().hasSuffix(".model") {
            guard let data = try? Zip.data(of: entry, in: model, limit: 512 << 20) else { continue }
            if marks.contains(where: { data.range(of: $0) != nil }) { return true }
        }
        return false
    }

    /// The objects a 3MF's build places (`<item objectid="N"`), for a project
    /// that carries no `model_settings.config`.
    static func buildObjectIds(_ model: URL, entries: [Zip.Entry]) -> [String] {
        guard let xml = member(model, entries: entries, name: "3D/3dmodel.model") else { return ["1"] }
        let ids = xml.matches(of: /<item\s[^>]*objectid="(\d+)"/).map { String($0.output.1) }
        return ids.isEmpty ? ["1"] : Array(NSOrderedSet(array: ids)) as? [String] ?? ids
    }

    /// A 3MF project's `Metadata/project_settings.config`, parsed; nil when it
    /// has none, or it is not JSON, or it is implausibly large.
    static func projectConfig(_ model: URL, entries: [Zip.Entry]?) -> JSONValue? {
        guard let entry = entries?.first(where: {
            $0.name.caseInsensitiveCompare(SlicerProject.configMember) == .orderedSame
        }), let data = try? Zip.data(of: entry, in: model, limit: 8 << 20) else { return nil }
        return try? JSONValue.decode(JSONValue.self, from: data)
    }

    /// A directory of our own to slice into, so nothing lands beside the model.
    static func scratch() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "khayt-slice-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// The G-code the slicer wrote: the name we asked for, else the newest one
    /// it chose for itself. Slicers rename output on their own more often than
    /// they admit, so "there is a .gcode in the directory" is the real test.
    static func gcode(in outDir: URL, expected: URL) -> URL? {
        if FileManager.default.fileExists(atPath: expected.path) { return expected }
        // Names, then rebuilt onto the caller's own base. `contentsOfDirectory`
        // hands back RESOLVED urls — the Mac's temporary directory is a symlink
        // into `/private`, so a url from the listing is not equal to one the
        // caller built even when both name the same file, and a caller
        // comparing them would quietly decide nothing was produced.
        let names = (try? FileManager.default.contentsOfDirectory(atPath: outDir.path)) ?? []
        guard let latest = names.filter({ $0.lowercased().hasSuffix(".gcode") }).sorted().last else {
            return nil
        }
        return outDir.appending(path: latest)
    }

    /// The head and the tail of a G-code file, which is where the totals are.
    ///
    /// Read as two windows rather than whole: a sliced plate is tens of
    /// megabytes of movement, and holding all of it to find two comment lines
    /// is how an app runs a shop's machine out of memory.
    static func totalsText(of gcode: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: gcode)
        defer { try? handle.close() }
        let size = (try? FileManager.default.attributesOfItem(atPath: gcode.path))
            .flatMap { $0[.size] as? Int } ?? 0
        let head = try handle.read(upToCount: window) ?? Data()
        var tail = Data()
        if size > window {
            try handle.seek(toOffset: UInt64(max(0, size - window)))
            tail = try handle.readToEnd() ?? Data()
        }
        return String(decoding: head, as: UTF8.self) + "\n" + String(decoding: tail, as: UTF8.self)
    }

    /// Run it, bounded, with no shell anywhere.
    ///
    /// `Process` with an argument ARRAY — never a command string — so a file
    /// name with a space, a quote or a semicolon in it is one argument and not
    /// an instruction. The same reasoning as `ModelInfo.run`, and the same
    /// library full of names like `Remb Studios - Articulated Dragon.3mf`.
    private static func run(_ path: String, _ arguments: [String],
                            timeout: TimeInterval, name: String) throws {
        // Both pipes drained while it runs and the deadline enforced on the
        // slicer itself — see `BoundedProcess` for the hang this used to be.
        // The TAIL of stdout is kept: an Orca or Bambu Studio fork prints why
        // it failed there, as an `[error]` line ("File Version 2.3.0.4 not
        // supported by current cli version"), and its stderr is only a usage
        // dump. Which line is the reason is `lib/slicers.js`
        // `sliceFailureReason` (`KhaytEngine.sliceFailureReason`); both tails
        // travel in the failure so a caller with the engine can ask it.
        let outcome: BoundedProcess.Outcome
        do {
            outcome = try BoundedProcess.run(path, arguments, timeout: timeout,
                                             keepOut: 16 << 10, tailOut: true)
        } catch { throw Failure.failed(error.localizedDescription) }
        if outcome.timedOut { throw Failure.tookTooLong(name) }
        if let sig = outcome.signal {
            // Killed, not failed: Snapmaker Orca's CLI segfaults on a U1 slice
            // handed presets, its own bundled ones included (#1778). "exit 11"
            // reads as Khayt's fault; `sliceFailureReason` words it, given the
            // signal.
            throw Failure.producedNothing("signal \(sig)")
        }
        if outcome.status != 0 {
            let err = String(decoding: outcome.stderr.suffix(400), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let out = String(decoding: outcome.stdout.suffix(400), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let why = [err, out].filter { !$0.isEmpty }.joined(separator: "\n")
            throw Failure.producedNothing(why.isEmpty ? "exit \(outcome.status)" : why)
        }
    }
}

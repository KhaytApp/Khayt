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
        /// The project has another printer's start code, or none (`StartCode`).
        case startCode(StartCode.Problem)
        /// The slicer refused the project's settings (an Orca fork's exit 238).
        case refusedSettings
        /// The slice prints its prime tower beside the bed (`StartCode.towerOffBed`).
        case towerOffBed
        /// The finished slice has another start code than the project the slicer was given (`FileStart.kept`).
        case startCodeLost
        /// The finished slice could not be read, so not checked.
        case unreadSlice
        /// Objects of the plate that are not in the slice, and their names (`PlateObjects`).
        case objectsLeftOut(Int, [String])
        /// PrusaSlicer (its name, here) would slice with its bare defaults (`StartCode.bareDefaults`).
        case noSettings(String)
        /// Bambu Studio's command line can't be trusted with this project (`BambuShortLists`).
        case studioLists(BambuShortLists)

        var description: String {
            switch self {
            case .notAllowed(let name): "That program is not allowed as a slicer: \(name)"
            case .noSlicer: "No slicer is set up."
            case .missingModel: "That model file is not there."
            case .producedNothing(let why): "The slicer produced no G-code. \(why)"
            case .tookTooLong(let name): "\(name) took too long."
            case .failed(let why): why
            case .startCode(let problem): "The project's start code is \(problem.rawValue)."
            case .refusedSettings: "The slicer refused the project's settings."
            case .towerOffBed: "The prime tower would print outside the bed."
            case .startCodeLost: "The finished slice doesn't have the start code of the printer's profile."
            case .objectsLeftOut(let n, let names): "The slicer left out \(n) object(s): \(names.joined(separator: ", "))"
            case .unreadSlice: "The finished slice could not be read."
            case .noSettings(let name): "\(name) has no printer settings to slice with."
            case .studioLists(.short): "The project lacks filament settings Bambu Studio needs."
            case .studioLists(.unread): "The project's settings can't be read."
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
            case .startCode(.lists): words.callIt("slicer.nozzle_lists")
            case .startCode(.missing): words.callIt("slicer.no_start_code")
            case .startCode(.foreign): words.callIt("slicer.foreign_start_code")
            case .refusedSettings: words.callIt("mac.sf_settings_refused")
            case .towerOffBed: words.callIt("slicer.tower_off_bed")
            case .startCodeLost: words.callIt("slicer.start_code_lost")
            case .objectsLeftOut(let n, let names):
                ([words.callIt("slicer.objects_left_out", ["n": .string(words.numeral(n))])] + Self.few(names)).joined(separator: " ")
            case .unreadSlice: words.callIt("mac.sf_unread_slice")
            case .noSettings(let name): words.callIt("mac.sf_no_settings", ["slicer": .string(name)])
            case .studioLists(let why): words.callIt(why.key)
            }
        }

        /// Names from a stranger's file: five at most, and not long ones.
        private static func few(_ names: [String]) -> [String] {
            if names.isEmpty { return [] }
            return [names.prefix(5).map { String($0.prefix(80)) }.joined(separator: ", ") + (names.count > 5 ? ", …" : "")]
        }
    }

    /// What was found in a finished slice, before it goes anywhere.
    struct Look: Sendable, Equatable {
        /// What keeps it off the printer.
        var problem: Failure?
        /// Khayt can't tell whether every object of the plate is in it.
        var unsure = false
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
                      allowed: Bool, figuresOnly: Bool = false, timeout: TimeInterval = patience) throws {
        guard allowed else { throw Failure.notAllowed(slicer.name) }
        guard !slicer.path.isEmpty, FileManager.default.isExecutableFile(atPath: slicer.path) else {
            throw Failure.noSlicer
        }
        guard FileManager.default.fileExists(atPath: model.path) else { throw Failure.missingModel }
        // THE LAST LOOK, at the very file the slicer is given, whoever asks for the slice.
        // `figuresOnly`: a customer's quote, whose G-code is weighed and thrown away.
        let project = model.pathExtension.lowercased() == "3mf"
        let entries = project ? try? Zip.entries(of: model) : nil
        let config = project ? projectConfig(model, entries: entries) : nil
        // A quote too: the weight is what comes out wrong.
        if let why = BambuShortLists.reason(config, members: project ? entries?.map(\.name) ?? [] : nil, slicer: slicer.path) {
            throw Failure.studioLists(why)
        }
        if !figuresOnly {
            let prusa = entries?.contains { $0.name.wholeMatch(of: /(?i)(?:.*\/)?Metadata\/Slic3r_PE\.config/) != nil } == true
            if let problem = StartCode.problem(config, slicer: slicer.path, args: slicer.args, prusa: prusa) {
                throw Failure.startCode(problem)
            }
            if StartCode.bareDefaults(slicer: slicer.path, args: slicer.args, settings: prusa) {
                throw Failure.noSettings(slicer.name)
            }
        }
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
    /// does the file I/O. The model itself comes back when nothing is needed.
    /// When settings are needed and none could be put in, it `stops`: the
    /// slicer would use its bare defaults, for no printer the shop has (Dev
    /// Hub, Dec 24: a Bambu's came out with no printer, no start code, 0 g).
    static func sliceInput(engine: KhaytEngine, slicer: KhaytEngine.Slicer,
                           template: String, model: URL,
                           outDir: URL, heads: SlicerProject.HeadTarget? = nil,
                           jobPrinter: String? = nil, nozzle: NozzleSize = .unknown, material: String? = nil,
                           home: String = FileManager.default.homeDirectoryForCurrentUser.path) async -> SlicerProject.Prepared {
        let asIs = SlicerProject.Prepared(model: model, problem: nil)
        let zipped = model.pathExtension.lowercased() == "3mf" ? (try? Zip.entries(of: model)) : nil
        let entries = zipped?.map(\.name)
        // A project's own settings, to tell one this slicer will refuse
        // (`foreignProject`): a BambuStudio project for a U1 with an H2D process.
        let config = Self.projectConfig(model, entries: zipped)
        // Not answered, or settings nobody could read, counts as yes: only a file known to carry
        // its own settings goes as it is.
        let asked = try? await engine.needsPresets(model: model.path, entries: entries, projectConfig: config)
        let needs = asked != false || config == nil
        // For a Bambu, only a project Bambu Studio saved itself (`BambuSliceStop`), whatever the
        // shop's own arguments and whoever signed the file. Asked again once the printer is chosen.
        let application = needs ? "" : zipped.map { Self.application(model, entries: $0) } ?? ""
        func bambu(_ printers: [String]) -> SlicerProject.Prepared? {
            BambuSliceStop.reason(slicer: slicer.path, args: template, needsSettings: needs,
                                  printers: printers + [jobPrinter ?? ""], application: application)
                .map { SlicerProject.Prepared(model: model, problem: nil, stops: true, key: $0.key) }
        }
        if let stop = bambu([]) { return stop }
        // Before any question about material or heads; `slice` asks once more.
        let members = model.pathExtension.lowercased() == "3mf" ? entries ?? [] : nil
        if let why = BambuShortLists.reason(config, members: members, slicer: slicer.path) {
            return SlicerProject.Prepared(model: model, problem: nil, stops: true, key: why.key)
        }
        let family = (try? await engine.slicerFamily(path: slicer.path)) ?? ""
        let own = (try? await engine.usesDefaultSliceArgs(template: template, slicer: slicer.path)) != true
        guard family == "orca", !own else {
            // Any slicer: never on its built-in defaults (`SlicerOwnSettings`).
            guard SlicerOwnSettings.missing(family: family, args: template, own: own, entries: entries, projectHasSettings: !needs)
            else {
                return SlicerProject.Prepared(model: model, problem: nil,
                                              unseenSettings: SlicerOwnSettings.unseen(family: family, args: template, own: own))
            }
            let name = slicer.name.isEmpty ? URL(fileURLWithPath: slicer.path).deletingPathExtension().lastPathComponent : slicer.name
            return SlicerProject.Prepared(model: model, problem: "\(name) has no settings for your printer here. Slice the file in \(name) and send the finished G-code.",
                                          stops: true, key: "mac.sf_no_settings", params: ["slicer": .string(name)])
        }
        guard needs else { return asIs }
        // The profile Khayt chooses must be for the nozzle that is in the printer.
        func wrongNozzle(_ sizes: [Double]) -> SlicerProject.Prepared {
            let a = JSSemantics.string(sizes.first ?? 0), b = JSSemantics.string(sizes.last ?? 0)
            let printer = jobPrinter ?? ""
            return SlicerProject.Prepared(model: model, problem: "Khayt has two nozzle sizes for “\(printer)”: \(a) mm and \(b) mm. Correct the wrong one, in “Edit Printer” or in the printer’s own settings, then slice again.",
                                          stops: true, key: "slicer.nozzle_differs",
                                          params: ["printer": .string(printer), "a": .string(a), "b": .string(b)])
        }
        if let sizes = nozzle.against(profile: nil) { return wrongNozzle(sizes) }
        let foreign = (try? await engine.foreignProject(config)) == true
        guard let plan = try? await engine.slicerProjectPlan(model: model.path, entries: entries, foreign: foreign)
        else { return SlicerProject.Prepared(model: model, problem: nil, stops: true) }
        if plan == "unsupported" {
            return SlicerProject.Prepared(model: model, problem: "Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself.", stops: true)
        }
        var isDir: ObjCBool = false
        guard let roots = (try? await engine.presetRoots(slicer: slicer.path, home: home))?
            .first(where: { FileManager.default.fileExists(atPath: $0.dir, isDirectory: &isDir) && isDir.boolValue })
        else {
            return SlicerProject.Prepared(model: model, problem: "Open the slicer once and pick your printer, so Khayt can use its settings.", stops: true, key: "slicer.no_profiles")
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
        if let heads, ["add-config", "replace-config", "stl"].contains(plan) {
            let settingsXml = zipped.flatMap { Self.member(model, entries: $0, name: SlicerProject.modelSettingsMember) }
            // No settings, or settings that name none: the first filament (`usedFilaments`).
            let used = (try? await engine.usedFilaments(modelSettings: settingsXml ?? "")) ?? [0]
            var filaments: [KhaytEngine.ProjectFilament] = []
            if plan == "replace-config", let config,
               let all = try? await engine.projectFilaments(config), !all.isEmpty {
                filaments = all.filter { used.contains($0.index) }
            }
            if filaments.isEmpty {
                filaments = used.map { .init(index: $0, type: heads.material ?? "PLA", colour: "", preset: "") }
            }
            let painted = zipped.map { Self.painted(model, entries: $0) } ?? false
            guard let check = try? await engine.headCheck(filaments: filaments, loaded: heads.loaded, painted: painted,
                                                          templates: heads.templates, lang: heads.lang,
                                                          printer: heads.printer)
            else { return SlicerProject.Prepared(model: model, problem: nil, stops: true, said: "") }
            guard check.ok, let map = check.map else {
                // "Load it, then send again" is no help for a name that says no material ("Silk").
                if let odd = check.map?.problems.first(where: { $0.code == "no-type" }),
                   let type = filaments.first(where: { $0.index == odd.index })?.type.trimmingCharacters(in: .whitespaces),
                   !type.isEmpty, SliceMaterial.kind(type).isEmpty {
                    return SlicerProject.Prepared(model: model, problem: nil, stops: true, key: "slicer.no_material_profile",
                                                  params: ["material": .string(type), "printer": .string(heads.printer)])
                }
                return SlicerProject.Prepared(model: model, problem: nil, stops: true, said: check.said)
            }
            let slots = (try? await engine.headSlots(map.assign, count: heads.count)) ?? []
            let byIndex = Dictionary(filaments.map { ($0.index, $0) }, uniquingKeysWith: { a, _ in a })
            want = .object(["filaments": .array(slots.map { slot in
                guard let i = slot, let f = byIndex[i] else { return .null }
                return .object(["type": .string(f.type), "preset": .string(f.preset)])
            })])
            // What each head is said to hold: the filament's own colour, or —
            // for a model that names none — the colour loaded on that head.
            colours = slots.enumerated().map { head, slot in
                if let i = slot, let c = byIndex[i]?.colour, !c.isEmpty { return c }
                return heads.loaded.first { $0.slot == head }?.hex ?? "#FFFFFF"
            }
            let base = settingsXml ?? SlicerProject.modelSettings(
                objectIds: plan == "stl" ? ["1"] : zipped.map { Self.buildObjectIds(model, entries: $0) } ?? ["1"])
            guard let remapped = try? await engine.remapExtruders(modelSettings: base, assign: map.assign, painted: painted),
                  remapped.ok, let xml = remapped.xml else {
                return SlicerProject.Prepared(model: model, problem: nil, stops: true, said: check.said)
            }
            moved = xml
        }
        // ── A PRINTER THAT REPORTS NO HEADS ──────────────────────────────
        //
        // The filament last used in the slicer, or the printer's default, came
        // in whatever the job is made of: PETG went out with PLA's nozzle and
        // bed (Dec 24). What it is made of is the project's own filament where
        // its settings are replaced, else the job's; the same rule then picks
        // for it, or refuses. Nothing known: chosen as before.
        if want == nil, ["add-config", "replace-config", "stl"].contains(plan) {
            var own: [KhaytEngine.ProjectFilament] = [], used = [0]
            if plan == "replace-config", let config {
                let xml = zipped.flatMap { Self.member(model, entries: $0, name: SlicerProject.modelSettingsMember) }
                own = (try? await engine.projectFilaments(config)) ?? []
                used = (try? await engine.usedFilaments(modelSettings: xml ?? "")) ?? [0]
            }
            let painted = !own.isEmpty && (zipped.map { Self.painted(model, entries: $0) } ?? false)
            if let need = SliceMaterial.withoutHeads(plan: plan, filaments: own, used: used, painted: painted, job: material) {
                want = .object(["filaments": .array([.object(["type": .string(need.type), "preset": .string(need.preset)])])])
            }
        }
        // WHICH printer (`printerFor`, the shared rule): the job's machine,
        // then the project's own printer, then the slicer's last one. A U1
        // project was sliced for whatever printer was last picked in the
        // slicer (Dev Hub, Nov 29).
        var from: [String: JSONValue] = [:]
        if let jobPrinter, !jobPrinter.isEmpty { from["jobPrinter"] = .string(jobPrinter) }
        if case .known(let size) = nozzle { from["nozzle"] = .number(size) }
        if let config { from["projectConfig"] = config }
        guard let choice = try? await engine.choosePresets(conf: conf, user: roots.user,
                                                            system: roots.system, bundled: roots.bundled, want: want,
                                                            from: .object(from))
        else { return SlicerProject.Prepared(model: model, problem: nil, stops: true) }
        guard choice.ok, let machine = choice.machine, let process = choice.process,
              let filament = choice.filament else {
            let said = Self.refusal(choice)
            return SlicerProject.Prepared(model: model, problem: choice.error, stops: true, key: said.key, params: said.params)
        }
        if case .object(let o) = machine,
           let stop = bambu(["name", "printer_model"].compactMap { if case .string(let name)? = o[$0] { name } else { nil } }) {
            return stop
        }
        // Whatever chose it, by name or as the last one used.
        if case .object(let o) = machine, let sizes = nozzle.against(profile: o["nozzle_diameter"]) { return wrongNozzle(sizes) }
        let presets: JSONValue = want != nil ? .array(choice.filaments ?? [filament]) : filament
        // The plate, named as the slicer's own window would; and no slice on a cold one (`PlateOnPrinter`).
        var plate = "", cold: String? = nil
        if case .object(let o) = machine {
            plate = PlateOnPrinter.name(machine: o, model: SlicerProject.printerModel(of: o, user: roots.user, system: roots.system, bundled: roots.bundled))
        }
        for case .object(let f) in want != nil ? choice.filaments ?? [filament] : [filament] where cold == nil && PlateOnPrinter.staysCold(f, on: plate) {
            if case .string(let name)? = f["name"] { cold = name } else { cold = "" }
        }
        if let cold {
            return SlicerProject.Prepared(model: model, problem: nil, stops: true, key: "slicer.bed_cold",
                                          params: ["plate": .string(plate), "filament": .string(cold)])
        }
        var prepared = await SlicerProject.prepare(model, plan: plan, machine: machine, process: process,
                                                   filament: presets, colours: want != nil ? colours : nil,
                                                   modelSettings: moved, plate: plate, engine: engine, outDir: outDir)
        prepared.printerSource = choice.printerSource
        return prepared
    }

    /// The preset rule's refusal as a sentence in the shop's language: its own, or by its code. The rule
    /// names the printer in quotes in its English only.
    nonisolated static func refusal(_ choice: KhaytEngine.PresetChoice) -> (key: String?, params: [String: JSONValue]) {
        if let key = choice.key { return (key, choice.params ?? [:]) }
        let keys = ["printer-missing": "slicer.no_printer_profile", "process-missing": "slicer.no_process_profile",
                    "filament-missing": "slicer.no_filament_profile", "no-printer": "slicer.no_printer_chosen"]
        let error = choice.error ?? ""
        var printer = ""
        if let a = error.firstIndex(of: "\""), let b = error.lastIndex(of: "\""), a < b { printer = String(error[error.index(after: a)..<b]) }
        return (keys[choice.code ?? ""], ["printer": .string(printer)])
    }

    /// The program a 3MF says it was saved by, from the start of its model.
    static func application(_ model: URL, entries: [Zip.Entry]) -> String {
        guard let entry = entries.first(where: { $0.name.wholeMatch(of: /(?i)\/?3D\/3dmodel\.model/) != nil }) else { return "" }
        var start = Data()
        try? Zip.stream(entry, in: model) { chunk in
            start.append(contentsOf: chunk)
            return start.count < 65536
        }
        let head = String(decoding: start.prefix(65536), as: UTF8.self)
        return head.firstMatch(of: /<metadata\s+name="Application"[^>]*>([^<]*)</).map { String($0.output.1) } ?? ""
    }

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

    /// The slice of `model`, looked at before anything is sent. One that cannot be read is not
    /// sent: nobody looked at where it prints.
    static func look(at gcode: URL, of model: URL, slicer: KhaytEngine.Slicer? = nil) -> Look {
        guard let made = try? Data(contentsOf: gcode, options: .mappedIfSafe) else { return Look(problem: .unreadSlice) }
        // No slicer's command line refuses a prime tower beside the bed.
        if StartCode.towerOffBed(made) { return Look(problem: .towerOffBed) }
        guard model.pathExtension.lowercased() == "3mf" else { return Look() }
        if let slicer, !keptStartCode(made, of: model, slicer: slicer) { return Look(problem: .startCodeLost) }
        // Not readable: no reason to refuse, but it is said.
        guard let parts = try? plateParts(model) else { return Look(unsure: true) }
        let plate = gcode.lastPathComponent.firstMatch(of: /(?i)plate_([0-9]+)\.gcode$/).flatMap { Int($0.output.1) } ?? 1
        let found = PlateObjects.leftOut(gcode: made, settings: parts.settings, build: parts.build, plate: plate)
        return Look(problem: found.left > 0 ? .objectsLeftOut(found.left, found.names) : nil, unsure: found.unsure)
    }

    /// Whether the start code in the project the slicer was given is the one that came out. If not, the
    /// slicer dropped the project's settings: the file is for no printer of the shop's, and its weight
    /// and time are another profile's, so it is no quote either. A shop's own arguments that load
    /// settings bring their own.
    static func keptStartCode(_ gcode: Data, of model: URL, slicer: KhaytEngine.Slicer) -> Bool {
        guard model.pathExtension.lowercased() == "3mf", StartCode.family(slicer: slicer.path) == .orca,
              slicer.args.firstMatch(of: /--load-settings(?![A-Za-z0-9_-])/) == nil else { return true }
        return FileStart.kept(projectConfig(model, entries: try? Zip.entries(of: model)), gcode: gcode)
    }

    /// A project's object list, and the `<build>` at the end of its model: the mesh before it may
    /// be hundreds of megabytes, so only the end is kept.
    private static func plateParts(_ model: URL) throws -> (settings: String, build: String) {
        let entries = try Zip.entries(of: model)
        func entry(_ name: String) -> Zip.Entry? { entries.first { ("/" + $0.name).lowercased().hasSuffix("/" + name) } }
        let settings = try entry("metadata/model_settings.config").map { String(decoding: try Zip.data(of: $0, in: model, limit: 64 << 20), as: UTF8.self) }
        var end = Data()
        let keep = 4 << 20
        if let root = entry("3d/3dmodel.model") {
            try Zip.stream(root, in: model) { chunk in
                end.append(contentsOf: chunk)
                if end.count > keep * 2 { end = Data(end.suffix(keep)) }
                return true
            }
        }
        let from = end.range(of: Data("<build".utf8), options: .backwards)?.lowerBound ?? end.startIndex
        return (settings ?? "", String(decoding: end[from...], as: UTF8.self))
    }

    /// A directory of our own to slice into, so nothing lands beside the model.
    static func scratch() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "khayt-slice-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Whether `dir` is a folder `scratch` made: one of its names, directly in the temporary
    /// folder. What is asked before a folder is deleted by its address.
    static func isScratch(_ dir: URL) -> Bool {
        let dir = dir.standardizedFileURL
        let name = dir.lastPathComponent, prefix = "khayt-slice-"
        return name.hasPrefix(prefix) && UUID(uuidString: String(name.dropFirst(prefix.count))) != nil
            && dir.deletingLastPathComponent().resolvingSymlinksInPath().path
                == FileManager.default.temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath().path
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
        // Snapmaker Orca and its kin: a value outside the range they take ("not in range").
        // The list they print is no sentence for a shop.
        if outcome.status == 238 { throw Failure.refusedSettings }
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

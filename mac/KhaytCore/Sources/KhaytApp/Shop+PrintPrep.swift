import Foundation
import KhaytCore

/// Getting a model onto a printer from the Mac: slicing it and sending the
/// result, and converting a 3MF with the desktop converter's options.
///
/// The desktop slices with `runSlice` in `main.js` and converts through
/// `hub:mf-convert`. Every decision in either is a shared rule —
/// `lib/slicers.js` builds the slicer's command line, `lib/printer-upload.js`
/// decides what a printer may be sent, `lib/mf-convert.js` and
/// `lib/printer-profiles.js` decide what a conversion does — and this file only
/// sequences them, with the file work off the main thread.
extension Shop {

    // MARK: - Slice and send

    /// A file a printer cannot run until it is sliced: a model, by the shared
    /// upload rule's own answer (`not_sliced`), not by a list of extensions
    /// kept here.
    func needsSlicing(_ file: URL, for machine: Machine) async -> Bool {
        guard let engine, let type = machine.printerApi?.type, !type.isEmpty else { return false }
        let fit = try? await engine.printerUploadCheck(type: type, fileName: file.lastPathComponent)
        return fit?.ok == false && fit?.code == "not_sliced"
    }

    /// The models of a job, for the Send sheet to offer beside its sliced
    /// files: what the shop slices when nothing has been sliced yet.
    func modelFiles(for job: Order) -> [URL] {
        var out: [URL] = []
        for part in job.parts {
            guard let id = part.printFileId, let file = libraryFile(id: id),
                  let url = modelFile(for: file), !out.contains(url) else { continue }
            out.append(url)
        }
        return out
    }

    /// Slice `model` with the shop's default slicer and send the G-code to
    /// `machineId`, starting it if asked — the desktop's `hub:slice-and-print`.
    ///
    /// The printer is asked first whether it can take G-code at all, so a
    /// three-minute slice is never spent on a send that was always going to be
    /// refused. The slice runs on `SlicerRun.queue`, never on the main thread
    /// nor the cooperative pool, and its scratch folder is removed afterwards
    /// whatever happened. While it runs, `slicingFor` names the machine and
    /// `sendNote` says so.
    /// What a printer with heads holds, for a slice that must land on the
    /// right one: from its last poll (`status.loaded`, run-out heads marked),
    /// for a machine that has more than one head or reports what it holds.
    /// nil for a one-head printer that reports nothing: sliced as before.
    func headTarget(for machine: Machine, jobId: String?) -> SlicerProject.HeadTarget? {
        let status = printers.readings[machine.id]?.status
        let live = status?.loaded ?? []
        let count = max(status?.heads ?? 0, live.map { $0.slot + 1 }.max() ?? 0)
        guard count > 1 || !live.isEmpty else { return nil }
        let material = jobMaterial(jobId)
        var templates: [String: String] = [:]
        for key in KhaytEngine.headCheckKeys { templates[key] = words.callIt(key) }
        return .init(loaded: live.map { .init(slot: $0.slot, hex: $0.hex, material: $0.material, runout: $0.runout) },
                     count: count, printer: machine.name, material: material,
                     lang: words.language, templates: templates)
    }

    /// What the job is made of, by its first part that says so.
    func jobMaterial(_ jobId: String?) -> String? {
        jobId.flatMap { id in orders.first { $0.id == id } }.flatMap { job in
            job.parts.lazy.map(\.material).first { !$0.isEmpty }
        }
    }

    /// The printer preset the target machine names, for `printerFor`'s first
    /// choice: its model, which Edit printer offers from the slicer's own
    /// list (as the desktop's `jobPrinterOf`). One the slicer has no preset
    /// by is passed over.
    func jobPrinter(of machine: Machine) -> String? {
        guard let row = machineRows.first(where: { Shop.asObject($0)?["id"] == .string(machine.id) }),
              let o = Shop.asObject(row) else { return nil }
        for key in ["printerModel", "printerModelName"] {
            if case .string(let s)? = o[key], !s.trimmingCharacters(in: .whitespaces).isEmpty {
                return s.trimmingCharacters(in: .whitespaces)
            }
        }
        return nil
    }

    /// The nozzle a slice for this printer has to be for, as far as Khayt knows it (`NozzleSize`).
    func nozzleSize(of machine: Machine) -> NozzleSize {
        machineRows.first { Shop.asObject($0)?["id"] == .string(machine.id) }
            .flatMap(Shop.asObject).map { NozzleSize.of(machine: $0) } ?? .unknown
    }

    func sliceAndSend(_ model: URL, machineId: String, startPrint: Bool, jobId: String? = nil,
                      sure: [String]? = nil) async {
        guard let engine else { return }
        guard let machine = sendablePrinters.first(where: { $0.id == machineId }) else {
            if let gone = machines.first(where: { $0.id == machineId }) {
                moveProblem = words.callIt("mac.life_send_refused", ["name": .string(gone.name)])
            }
            return
        }
        guard permittedPrinter("send") else { printerProblem[machine.id] = moveProblem; return }
        guard let type = machine.printerApi?.type, !type.isEmpty else { return }
        // Can this printer run what the slicer will write?
        let stem = model.deletingPathExtension().lastPathComponent
        let fit = try? await engine.printerUploadCheck(type: type, fileName: stem + ".gcode")
        guard fit?.ok == true, type != "bambu" else {
            sendNote = words.callIt(type == "bambu" ? "mac.send_unsupported" : "mac.send_wrong_kind",
                                    ["kind": .string("gcode")])
            return
        }
        // Which version of the model this is, before anything reads it.
        let stamp = await ForeignPrinter.stamp(model)
        // Whose project is it? One made for another printer is never sliced for this one.
        if let refused = ForeignPrinter.refusal(project: await ForeignPrinter.project(model), for: machine,
                                                sure: sure, in: self) {
            printerProblem[machine.id] = refused
            sendNote = refused
            return
        }
        guard let slicer = defaultSlicer,
              (try? await engine.mayLaunchAsSlicer(path: slicer.path)) == true else {
            sendNote = words.callIt("slicer.no_config"); return
        }
        guard let dir = try? SlicerRun.scratch() else { return }
        defer { try? FileManager.default.removeItem(at: dir) }

        sendNote = words.callIt("slicer.sending")
        printerProblem[machine.id] = nil
        slicingFor = machine.id
        defer { slicingFor = nil }

        let output = dir.appending(path: "out.gcode")
        // A bare mesh sliced by an Orca fork goes in as a PROJECT carrying the
        // fork's own presets, never with preset flags (`SlicerRun.sliceInput`).
        let input = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: slicer.args,
                                               model: model, outDir: dir,
                                               heads: headTarget(for: machine, jobId: jobId),
                                               jobPrinter: jobPrinter(of: machine), nozzle: nozzleSize(of: machine),
                                               material: jobMaterial(jobId))
        // The printer's heads cannot take this job (`KhaytEngine.headCheck`):
        // nothing is sliced or sent, and the shop is told why, in its words.
        if let said = input.said {
            let text = said.isEmpty ? words.callIt("slicer.fail") : said
            printerProblem[machine.id] = text
            sendNote = text
            return
        }
        // None of the slicer's settings fits this printer, or they can't be
        // read: the slicer is not run, and the shop is told why, rather than
        // sent G-code sliced for the slicer's default printer.
        if input.stops {
            // In the shop's language: the lib's `problem` is the English of
            // this same key (`lib/slicer-presets.js`, #2758).
            let worded = input.key.map { words.callIt($0, input.params) }
            let why = (worded == input.key ? nil : worded) ?? input.problem ?? ""
            let said = [words.callIt("slicer.fail"), why].filter { !$0.isEmpty }.joined(separator: " ")
            printerProblem[machine.id] = said
            sendNote = said
            return
        }
        guard let argv = try? await engine.sliceArgv(template: slicer.args, model: input.model.path,
                                                     output: output.path, outdir: dir.path,
                                                     slicer: slicer.path, presets: .null) else {
            sendNote = words.callIt("slicer.fail"); return
        }
        let sliced: Result<(gcode: URL, unsure: Bool), SlicerRun.Failure> = await withCheckedContinuation { done in
            SlicerRun.queue.async {
                do {
                    try SlicerRun.slice(input.model, with: slicer, argv: argv, allowed: true)
                    guard let gcode = SlicerRun.gcode(in: dir, expected: output) else {
                        done.resume(returning: .failure(.producedNothing(input.problem ?? ""))); return
                    }
                    // By the slicer's own name for it, which says the plate.
                    let look = SlicerRun.look(at: gcode, of: input.model, slicer: slicer)
                    if let problem = look.problem {
                        done.resume(returning: .failure(problem)); return
                    }
                    // Named after the model: the printer lists it, and the job
                    // records the file it ran (`recordPrintRun`).
                    let named = dir.appending(path: Self.slicedName(stem))
                    if (try? FileManager.default.moveItem(at: gcode, to: named)) != nil {
                        done.resume(returning: .success((named, look.unsure)))
                    } else {
                        done.resume(returning: .success((gcode, look.unsure)))
                    }
                } catch let failure as SlicerRun.Failure {
                    done.resume(returning: .failure(failure))
                } catch {
                    done.resume(returning: .failure(.failed(ErrorText.plain(error))))
                }
            }
        }
        switch sliced {
        case .failure(let failure):
            // A slicer killed by a signal is said to have CRASHED, in the
            // shared words (`lib/slicers.js sliceFailureReason`), not as
            // "produced no G-code. signal 11", which read as Khayt's fault
            // to the shop that saw it (Nov 27, Snapmaker Orca on a U1).
            // In the shop's language (`slicer.*` in the shared catalogue):
            // these sentences were English on every Mac (ISSUES item 17).
            var why = failure.said(words)
            if case .producedNothing(let raw) = failure, raw.hasPrefix("signal "),
               let worded = try? await engine.sliceFailure(stderr: "", stdout: "", code: 0, signal: raw) {
                why = worded.key.map { words.callIt($0, (worded.params ?? [:]).mapValues(JSONValue.string)) } ?? worded.text
            }
            let said = words.callIt("slicer.fail") + " " + why
            printerProblem[machine.id] = said
            sendNote = said
        case .success(let (gcode, unseen)):
            // The picture a headless slice leaves out, from the project's own
            // plate picture (`SlicerPicture`): the printer's screen and
            // Moonraker show it. A file that cannot take one goes without.
            await SlicerPicture.add(to: gcode, from: input.model, engine: engine)
            // Whose printer did the slicer make it for? Asked here too, to remember a file
            // nobody can tell about; `sendToPrinter` is the stop.
            let made = await ForeignPrinter.facts(gcode)
            if made.read {
                let open = made.carries == nil && ForeignPrinter.verdict(made.printerNames, for: machine, in: self) == .unknown
                unsureSends[Self.unsureKey(model, machine.id)] = open ? unsure(made.printerNames, stamp: stamp, for: machine) : nil
            }
            await sendToPrinter(gcode, machineId: machine.id, startPrint: startPrint, jobId: jobId, route: .ownSlice(sure: sure),
                                // Nobody is asked between the slice and the send here: sent, not started, and why.
                                waits: unseen ? words.callIt("sc.objects_unsure") + ". " + words.callIt("sc.objects_unsure_hint")
                                    + " " + words.callIt("mac.sf_label_objects") : nil)
            if input.unseenSettings, printerProblem[machine.id] == nil, let note = sendNote {
                sendNote = note + " " + words.callIt("mac.sf_unseen_settings")
            }
        }
    }

    /// `Dragon.3mf` → `Dragon.gcode`, kept to the characters a printer's own
    /// file list shows (the upload rule names the remote copy on top of this).
    nonisolated static func slicedName(_ stem: String) -> String {
        let cleaned = String(stem.unicodeScalars.map {
            CharacterSet.alphanumerics.contains($0) || "-_. ".unicodeScalars.contains($0) ? Character($0) : "_"
        }).trimmingCharacters(in: .whitespaces)
        return (cleaned.isEmpty ? "model" : String(cleaned.prefix(80))) + ".gcode"
    }

    // MARK: - The converter sheet

    struct ConvertRequest: Identifiable {
        let file: LibraryFile
        /// The printer the sheet opens on; nil for a standard 3MF.
        let targetId: String?
        var id: String { file.id }
    }

    /// Open the converter on a model, aimed at `targetId`. Converting adds a
    /// model to the library, so it asks what an import asks.
    func openConverter(_ file: LibraryFile, targetId: String?) {
        guard permitted("inventory", "create") else { return }
        clearLastOutcome()
        pendingConvert = ConvertRequest(file: file, targetId: targetId)
    }

    /// One of the shop's own printers as the desktop's manager wrote it
    /// (`settings.customPrinters`), for the converter's `targetProfile`. Its
    /// `id` is set to the one the shared rule listed it under, so the rule
    /// reads back the same printer.
    func customPrinterSpec(_ id: String) -> JSONValue? {
        guard printerProfiles.first(where: { $0.id == id })?.custom == true,
              case .array(let own)? = settingsDict["customPrinters"] else { return nil }
        for case .object(var spec) in own {
            let name = SettingsReader(settings: spec).text("name").trimmingCharacters(in: .whitespaces)
            let given = SettingsReader(settings: spec).text("id").trimmingCharacters(in: .whitespaces)
            let derived = String(("custom-" + name.lowercased()
                .replacing(/[^a-z0-9]+/, with: "-")).prefix(40))
            if given == id || (given.isEmpty && derived == id) {
                spec["id"] = .string(id)
                return .object(spec)
            }
        }
        return nil
    }

    /// The target as `convertMembers` and `convertPreview` take it.
    func convertTarget(_ id: String?) -> [String: JSONValue] {
        guard let id, !id.isEmpty else { return [:] }
        var out: [String: JSONValue] = ["targetId": .string(id)]
        if let spec = customPrinterSpec(id) { out["targetProfile"] = spec }
        return out
    }

    // MARK: - Converting several at once

    struct BatchConvertRequest: Identifiable {
        let files: [LibraryFile]
        let targetId: String?
        let id = UUID()
    }

    func openBatchConverter(_ files: [LibraryFile], targetId: String?) {
        guard permitted("inventory", "create") else { return }
        let threeMFs = files.filter { ($0.sourceFile?.ext ?? "").lowercased() == "3mf" }
        guard !threeMFs.isEmpty else { return }
        clearLastOutcome()
        pendingBatchConvert = BatchConvertRequest(files: threeMFs, targetId: targetId)
    }

    /// Convert every file for one target into `folder`, and into the library —
    /// the desktop's `runBatch`, rule for rule. `colourMode` is `merge`, `fs`,
    /// `band`, or empty for a printer that does not mix. Returns how many
    /// converted; `each` hears every file's outcome as it lands.
    func convertBatch(_ files: [LibraryFile], targetId: String?, colourMode: String, into folder: URL,
                      each: (String, _ whyNot: String?) -> Void) async -> Int {
        guard permitted("inventory", "create"), let engine else { return 0 }
        converting = true
        defer { converting = false }
        let target = convertTarget(targetId)
        let tag = String((targetId ?? "generic").filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(14))
        var ok = 0
        var failed: [(name: String, why: String)] = []
        func left(_ file: LibraryFile, _ why: String) { failed.append((file.title, why)); each(file.id, why) }
        var outputs: [ConversionOutput] = []
        for file in files {
            guard let source = modelFile(for: file) else { left(file, words.callIt("mac.not_found")); continue }
            var options = target
            if targetId == nil {
                options["mode"] = .string("normalize")
            } else if let p = try? await Converter.preview(source, target: target, bounds: nil, plans: false, engine: engine), p.ok {
                if p.cross == true {
                    // Another ecosystem: a Generic 3MF, never a retarget into
                    // settings the file cannot hold.
                    options = ["targetId": .string(targetId ?? ""), "mode": .string("normalize")]
                } else if p.fullSpectrumCapable == true {
                    // More colours than heads on a printer that mixes: the
                    // shop's choice. A file that fits its heads needs none.
                    switch colourMode {
                    case "fs": options["fullSpectrum"] = .bool(true)
                    case "band": options["bandSwap"] = .bool(true)
                    case "merge": options["mergeToSlots"] = .bool(true)
                    default: break
                    }
                }
            }
            let base = source.deletingPathExtension().lastPathComponent
            let destination = folder.appending(path: base + "-" + (tag.isEmpty ? "out" : tag) + ".3mf")
            do {
                try await runConversion(source, into: destination, options: options, engine: engine)
                if let added = try? await LibraryImport.add(destination, shop: self, keepOriginal: true) {
                    outputs.append(ConversionOutput(originalId: file.id, newId: added.id))
                }
                ok += 1
                each(file.id, nil)
            } catch let refusal as Converter.Failure {
                // A question nobody is asked here: said, with where it can be answered.
                left(file, refusal.said(words) + (refusal.isQuestion ? " " + words.callIt("mac.cv_batch_alone") : ""))
            } catch {
                left(file, said(error))
            }
        }
        // The originals' photos and details onto the copies, one reload for all.
        if await carryConversions(outputs, retargeted: targetId != nil) { await load(self.source) }
        convertNote = words.callIt("conv.batch_done", [
            "ok": .string(Money.quantity(Double(ok), decimals: 0)),
            "total": .string(Money.quantity(Double(files.count), decimals: 0))])
        if let why = Self.batchProblem(failed) { convertProblem = why }
        return ok
    }

    /// The machines that say what they have loaded — reported by the printer,
    /// or entered by hand — for "Match to loaded spools".
    var machinesWithLoadedSpools: [Machine] {
        machines.filter { !loadedSlots(for: $0.id).isEmpty }
    }
}

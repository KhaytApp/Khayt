import Foundation
import KhaytCore

/// A file made for one printer must not run on another (P0, Dec 22 2026): a Bambu
/// project sent to a U1 without converting was sliced as it stood, with the Bambu's
/// own start G-code and moves, and sent. `PrinterIdentity` says whose file it is;
/// this reads the file, and stops the send.
enum ForeignPrinter {

    /// Who is sending, which decides what "for another printer" does.
    enum Route: Equatable {
        /// A file the shop sliced itself, from the Mac's sheet: warned about there.
        case sheet
        /// Sliced by Khayt a moment ago: nobody has seen it. `sure`: what the
        /// file was said to say when the shop ticked that it is for this printer; nil: no tick.
        case ownSlice(sure: [String]?)
        /// From a phone, here or through the relay: nobody sees the Mac's sheet.
        case phone

        var rule: SendRule.Route {
            switch self {
            case .sheet: .window
            case .ownSlice: .ownSlice
            case .phone: .phone
            }
        }
        var sure: [String]? { if case .ownSlice(let sure) = self { sure } else { nil } }
    }

    /// The printer names a PROJECT carries. Nil for a model with no slicer settings
    /// (an STL, a plain 3MF), which is sliced with this printer's own; empty for a
    /// project that does not say, or whose settings cannot be read.
    nonisolated static func projectNames(_ url: URL) -> [String]? {
        guard url.pathExtension.lowercased() == "3mf" else { return nil }
        // Not a readable archive: the slicer would refuse it too, but nothing is known.
        guard let entries = try? Zip.entries(of: url) else { return [] }
        let prusa = ["Metadata/Slic3r_PE.config", "Metadata/PrusaSlicer.config", "Metadata/Prusa_Slicer.config"]
        func entry(_ name: String) -> Zip.Entry? { entries.first { $0.name.caseInsensitiveCompare(name) == .orderedSame } }
        var found = false
        var names: [String] = []
        if entry(SlicerProject.configMember) != nil {
            found = true
            names += PrinterIdentity.names(inProject: SlicerRun.projectConfig(url, entries: entries))
        }
        for name in prusa where entry(name) != nil {
            found = true
            names += PrinterIdentity.names(inGcode: SlicerRun.member(url, entries: entries, name: name) ?? "")
        }
        return found ? names : nil
    }

    /// Off the main thread: a project's settings may be megabytes.
    nonisolated static func project(_ url: URL) async -> [String]? {
        await withCheckedContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(returning: projectNames(url)) }
        }
    }

    /// What a file says of itself, read off the main thread: the printer it names, and for
    /// a .3mf whether there is G-code in it.
    nonisolated static func facts(_ url: URL) async -> SendRule.File {
        let name = url.lastPathComponent
        if url.pathExtension.lowercased() == "3mf" {
            return await withCheckedContinuation { done in
                DispatchQueue.global(qos: .userInitiated).async { done.resume(returning: projectFacts(url)) }
            }
        }
        guard let text = await SendChecks.gcodeText(url) else { return .init(name: name, read: false) }
        return await withCheckedContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async {
                guard let head = head(of: url) else { done.resume(returning: .init(name: name, read: false)); return }
                let model = PrinterIdentity.model(inGcode: text)
                done.resume(returning: .init(name: name, read: true, printerNames: PrinterIdentity.names(inGcode: text),
                                             carries: model.flatMap { StartCode.owner(of: text, model: $0) },
                                             startCode: FileStart.of(head, rest: text)))
            }
        }
    }

    /// The beginning of a plain file, for how it starts. Nil when it cannot be read.
    nonisolated private static func head(of url: URL) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        do { return String(decoding: try handle.read(upToCount: FileStart.headBytes) ?? Data(), as: UTF8.self) } catch { return nil }
    }

    /// Both ends of a G-code file inside an archive, as `SendChecks.read` takes them from a
    /// plain one, and its `beginning`. Nil when it cannot be read.
    nonisolated static func ends(of entry: Zip.Entry, in url: URL) -> (text: String, beginning: String)? {
        var head = Data(), tail = Data(), beginning = Data()
        do {
            try Zip.stream(entry, in: url) { chunk in
                beginning.append(contentsOf: chunk.prefix(max(0, FileStart.headBytes - beginning.count)))
                let rest = max(0, SendChecks.headBytes - head.count)
                head.append(contentsOf: chunk.prefix(rest))
                tail.append(contentsOf: chunk.dropFirst(rest))
                if tail.count > SendChecks.tailBytes * 2 { tail = Data(tail.suffix(SendChecks.tailBytes)) }
                return true
            }
        } catch { return nil }
        let cut = tail.count > SendChecks.tailBytes
        return (String(decoding: head, as: UTF8.self) + (cut ? "\n" : "") + String(decoding: tail.suffix(SendChecks.tailBytes), as: UTF8.self),
                String(decoding: beginning, as: UTF8.self))
    }

    /// Bambu's slicer keeps the G-code it made as `Metadata/plate_1.gcode`, and which
    /// printer it was made for in `slice_info.config` (an id: "N2S" is an A1), beside the
    /// project's own settings. When they disagree nobody can tell.
    nonisolated static func projectFacts(_ url: URL) -> SendRule.File {
        let name = url.lastPathComponent
        guard let entries = try? Zip.entries(of: url) else { return .init(name: name, read: false) }
        let plates = entries.filter { $0.size > 0 && $0.name.wholeMatch(of: /(?i)\/?Metadata\/plate_\d+\.gcode/) != nil }
        let sliced = !plates.isEmpty
        var names = projectNames(url) ?? []
        if sliced, let info = SlicerRun.member(url, entries: entries, name: "Metadata/slice_info.config") {
            for m in info.matches(of: /key="printer_model_id"\s+value="([^"]+)"/) {
                let id = String(m.output.1)
                if !names.contains(id) { names.append(id) }
            }
        }
        // The G-code itself is asked too: a project converted after it was sliced says the
        // new printer and still holds the old one's finished plates.
        var carries: String?, startCode: FileStart?
        let project = names.first
        for plate in plates {
            guard let (text, beginning) = ends(of: plate, in: url) else { return .init(name: name, read: false) }
            // Any plate without a start: all of them reach the printer.
            startCode = startCode ?? FileStart.of(beginning, rest: text)
            for own in PrinterIdentity.names(inGcode: text) where !names.contains(own) { names.append(own) }
            if carries == nil, let model = project ?? PrinterIdentity.model(inGcode: text) {
                carries = StartCode.owner(of: text, model: model)
            }
        }
        return .init(name: name, read: true, printerNames: names, sliced: sliced, carries: carries, startCode: startCode)
    }

    @MainActor
    static func row(_ machine: Machine, in shop: Shop) -> JSONValue? {
        shop.machineRows.first { Shop.asObject($0)?["id"] == .string(machine.id) }
    }

    /// What the Send sheet has to say before a file is sliced. `project`: `projectNames`.
    /// `left`: what an earlier slice of it called its printer, when nobody could tell.
    @MainActor
    static func before(project names: [String]?, left: [String]?, for machine: Machine, in shop: Shop) -> SendRule.Before {
        let row = row(machine, in: shop)
        let first = SendRule.beforeSlice(names, machine: row, route: .window)
        // Only while they still settle nothing: the slice is judged again anyway.
        guard first == .go, let left, PrinterIdentity.verdict(file: left, machineRow: row) == .unknown else { return first }
        return .notChecked(ask: PrinterIdentity.tickCovers(left, left, machineRow: row), says: left)
    }

    @MainActor
    static func verdict(_ names: [String], for machine: Machine, in shop: Shop) -> PrinterIdentity.Verdict {
        PrinterIdentity.verdict(file: names, machineRow: row(machine, in: shop))
    }

    /// Why this project may not be sliced for `machine`, in the shop's words; nil when it may.
    @MainActor
    static func refusal(project names: [String]?, for machine: Machine, sure: [String]?, in shop: Shop) -> String? {
        // Sliced here only from the Mac's own sheet (`sliceAndSend`).
        switch SendRule.beforeSlice(names, machine: row(machine, in: shop), route: .window, sure: sure) {
        case .go: return nil
        case .convertFirst(let model): return shop.words.callIt("mac.sf_convert_first", ["name": .string(machine.name), "model": .string(model)])
        case .notChecked(let ask, _): return cannotTell(canAsk: ask, for: machine, in: shop)
        }
    }

    /// "Khayt can't tell", with the lasting way out: the printer's model in its settings.
    @MainActor
    static func cannotTell(canAsk: Bool, route: Route = .sheet, for machine: Machine, in shop: Shop) -> String {
        let name: [String: JSONValue] = ["name": .string(machine.name)]
        // A phone has no tick to make.
        if route == .phone { return shop.words.callIt("mac.sf_unknown_phone", name) }
        let line = shop.words.callIt(canAsk ? "mac.sf_unknown" : "mac.sf_unmatched", name)
        guard let way = wayOut(recorded(machine, in: shop), canAsk: canAsk) else { return line }
        return line + " " + shop.words.callIt(way, name)
    }
    @MainActor
    static func recorded(_ machine: Machine, in shop: Shop) -> PrinterIdentity.Recorded {
        PrinterIdentity.recorded(machineRow: row(machine, in: shop))
    }
    /// Nil when a model cannot help: Khayt knows this printer's, or the file's own names disagree.
    static func wayOut(_ recorded: PrinterIdentity.Recorded, canAsk: Bool) -> String? {
        switch recorded {
        case .none: "mac.sf_no_model"
        case .unclear: canAsk ? "mac.sf_set_model" : nil
        case .known: nil
        }
    }

    /// Why the rule holds a send, in the shop's words. `canAsk`: the tick in the Send sheet
    /// could answer it.
    @MainActor
    static func said(_ f: KhaytEngine.SendFinding, route: Route, canAsk: Bool = true, for machine: Machine, in shop: Shop) -> String {
        let to: [String: JSONValue] = ["name": .string(machine.name), "model": .string(f.model ?? "")]
        if case .ownSlice = route, f.code == "sliced-for-other", f.model != nil { return shop.words.callIt("mac.sf_sliced_other", to) }
        if f.code == "not-checked" { return cannotTell(canAsk: canAsk, route: route, for: machine, in: shop) }
        let line = SendChecks.line(f, printer: machine.name, bounds: nil, bed: SendToPrinterSheet.bed(machine), words: shop.words)
        return [line?.title, line?.hint].compactMap { $0 }.joined(separator: ". ")
    }
}

extension ForeignPrinter {
    /// A copy of `file` as it is now, in a folder of its own: what is checked is what is
    /// uploaded. On one disk it costs nothing (a clone); from a network drive it is the
    /// read the upload needed anyway. A link is followed: a copied link would still move.
    nonisolated static func frozen(_ file: URL) async -> Result<URL, any Error> {
        // lock: system — deletes only the scratch folder it has just made, when the copy fails
        await PinWork.run {
            Result {
                let dir = try SlicerRun.scratch()
                do {
                    let copy = dir.appending(path: file.lastPathComponent)
                    try FileManager.default.copyItem(at: file.resolvingSymlinksInPath(), to: copy)
                    return copy
                } catch {
                    try? FileManager.default.removeItem(at: dir)
                    throw error
                }
            }
        }
    }

    /// Takes a `frozen` copy, and its folder, away. Any other file is left alone, and so is
    /// its folder: what is deleted here is the folder ABOVE what was handed in.
    nonisolated static func thaw(_ copy: URL) {
        // lock: system — housekeeping of the app's own scratch copy, never a shop's file
        let dir = copy.standardizedFileURL.deletingLastPathComponent()
        guard SlicerRun.isScratch(dir) else { return }
        try? FileManager.default.removeItem(at: dir)
    }

    /// Which version of a file this is: its size and when it was written. Nil: not reachable.
    nonisolated static func stamp(_ file: URL) async -> String? {
        await PinWork.run {
            guard let a = try? FileManager.default.attributesOfItem(atPath: file.resolvingSymlinksInPath().path),
                  let size = a[.size] as? NSNumber, let written = a[.modificationDate] as? Date else { return nil }
            return "\(size)|\(written.timeIntervalSinceReferenceDate)"
        }
    }
}

extension SendRule.Answer {
    /// The first thing found now that the shop was not shown, or nil: what a start from the
    /// window waits for. `shown`: the answer the Send sheet had on screen; nil when it had none.
    func unseen(after shown: Self?) -> KhaytEngine.SendFinding? {
        // Nobody could read it: a start goes only if that is what was said.
        guard let findings else { return shown != nil && shown?.findings == nil ? nil : .notChecked }
        let before = shown?.findings ?? []
        return findings.first { ($0.severity != "info" || $0.code == "not-checked") && !before.contains($0) }
    }
}

extension Shop {
    /// What a model's slice called its printer when nobody could tell, and what that was
    /// true of: this version of the file, the printer's model as recorded, the slicer.
    struct UnsureSend: Equatable {
        let says: [String]
        let file: String?
        let models: [String]
        let slicer: String
    }

    /// One file and one printer, for `unsureSends`.
    static func unsureKey(_ file: URL, _ machineId: String) -> String { machineId + "|" + file.standardizedFileURL.path }

    func unsure(_ says: [String], stamp: String?, for machine: Machine) -> UnsureSend {
        UnsureSend(says: says, file: stamp, models: PrinterIdentity.models(ofMachine: ForeignPrinter.row(machine, in: self)),
                   slicer: [defaultSlicer?.path, defaultSlicer?.args].compactMap { $0 }.joined(separator: "\n"))
    }

    /// What an earlier slice of `file` for `machine` said, while it still holds. Forgotten
    /// once the file, the printer's model or the slicer is another: the next slice may
    /// well say whose it is, and asking about the old one left Send off until a relaunch.
    func unsureSays(_ file: URL, for machine: Machine) async -> [String]? {
        let key = Self.unsureKey(file, machine.id)
        guard unsureSends[key] != nil else { return nil }
        let stamp = await ForeignPrinter.stamp(file)
        guard let kept = unsureSends[key] else { return nil }
        if stamp != nil, kept == unsure(kept.says, stamp: stamp, for: machine) { return kept.says }
        unsureSends[key] = nil
        return nil
    }

    /// The library's own record of a job's model, and the converter's target for this
    /// printer: what "Convert It…" in the Send sheet opens. Nil when either is missing.
    /// Off the main thread: each model is a look at every library folder, maybe on a NAS.
    func convertible(_ file: URL, for job: Order?, to machine: Machine) async -> (file: LibraryFile, target: String)? {
        guard let job, let target = printerProfiles.first(where: {
            ForeignPrinter.verdict([$0.name], for: machine, in: self) == .same
        }) else { return nil }
        let models = job.parts.compactMap { $0.printFileId.flatMap { libraryFile(id: $0) } }
        let roots = libraryRoots?.roots, trusted = linkedFolders
        let own = await PinWork.run { models.first { Shop.modelFile(for: $0, roots: roots, linked: trusted) == file } }
        return own.map { ($0, target.id) }
    }
}

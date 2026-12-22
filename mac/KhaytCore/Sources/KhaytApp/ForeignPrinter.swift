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
        /// Sliced by Khayt a moment ago: nobody has seen it. `sure`: the shop ticked
        /// that the file is for this printer, when Khayt could not tell.
        case ownSlice(sure: Bool)
        /// From a phone, here or through the relay: nobody sees the Mac's sheet.
        case phone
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

    /// The printer names in a sliced file's comments. Empty when it is not plain
    /// G-code or says none.
    nonisolated static func sliced(_ url: URL) async -> [String] {
        PrinterIdentity.names(inGcode: await SendChecks.gcodeText(url) ?? "")
    }

    @MainActor
    static func verdict(_ names: [String], for machine: Machine, in shop: Shop) -> PrinterIdentity.Verdict {
        let row = shop.machineRows.first { Shop.asObject($0)?["id"] == .string(machine.id) }
        return PrinterIdentity.verdict(file: names, machine: PrinterIdentity.models(ofMachine: row), name: machine.name)
    }

    /// Why this project may not be sliced for `machine`, in the shop's words; nil when it may.
    @MainActor
    static func refusal(project names: [String]?, for machine: Machine, sure: Bool, in shop: Shop) -> String? {
        guard let names else { return nil }
        let to: [String: JSONValue] = ["name": .string(machine.name)]
        switch verdict(names, for: machine, in: shop) {
        case .same: return nil
        case .other:
            return shop.words.callIt("mac.sf_convert_first", to.merging(["model": .string(names.first ?? "")]) { a, _ in a })
        case .unknown: return sure ? nil : shop.words.callIt("mac.sf_unknown", to)
        }
    }

    /// Why a file Khayt just sliced may not go to `machine`; nil when it may.
    @MainActor
    static func refusal(sliced names: [String], for machine: Machine, sure: Bool, in shop: Shop) -> String? {
        let to: [String: JSONValue] = ["name": .string(machine.name)]
        switch verdict(names, for: machine, in: shop) {
        case .same: return nil
        case .other:
            return shop.words.callIt("mac.sf_sliced_other", to.merging(["model": .string(names.first ?? "")]) { a, _ in a })
        case .unknown: return sure ? nil : shop.words.callIt("mac.sf_unknown", to)
        }
    }
}

extension Shop {
    /// One file and one printer, for `unsureSends`.
    static func unsureKey(_ file: URL, _ machineId: String) -> String { machineId + "|" + file.standardizedFileURL.path }

    /// The library's own record of a job's model, and the converter's target for this
    /// printer: what "Convert It…" in the Send sheet opens. Nil when either is missing.
    func convertible(_ file: URL, for job: Order?, to machine: Machine) -> (file: LibraryFile, target: String)? {
        guard let job, let target = printerProfiles.first(where: {
            ForeignPrinter.verdict([$0.name], for: machine, in: self) == .same
        }) else { return nil }
        for part in job.parts {
            guard let id = part.printFileId, let own = libraryFile(id: id), modelFile(for: own) == file else { continue }
            return (own, target.id)
        }
        return nil
    }
}

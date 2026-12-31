import Foundation
import KhaytCore
import os

/// The PDFs kept beside a LINKED model, in the shop's own folder.
///
/// A linked model is indexed where it sits, so its vault folder holds only its
/// picture and `Shop.guides(for:)` found nothing there. Its papers are beside
/// the original file.
///
/// ── NOT WHILE DRAWING ───────────────────────────────────────────────────
///
/// That folder can be a NAS or a cloud drive with thousands of files, and one
/// that has stopped answering holds whoever asks it anything, a real path or
/// an attribute as much as a listing. So all of it, the check that the folder
/// is trusted included, runs off the main actor (`PapersBeside.queue`), the
/// answer is kept for the model on show, and drawing only reads what is kept.
///
/// ── NAMES AND ATTRIBUTES ONLY ───────────────────────────────────────────
///
/// Nothing here opens, copies, moves or changes a file. A PDF that is only
/// online is listed like any other, and is not downloaded by being listed.
struct PapersBeside: Equatable, Sendable {
    let asked: Question
    let papers: [URL]

    /// What an answer depends on: the model, where the book says it is, and
    /// which folders this Mac may read. A change in any of them asks again,
    /// and an answer to an earlier question is never shown.
    struct Question: Equatable, Sendable {
        let id: String
        let path: String
        let gate: Gate
    }

    /// Everything `Shop.linkedFolders` decides from, taken on the main actor
    /// without touching a disk, so the same decision can be made off it.
    struct Gate: Equatable, Sendable {
        let inBook: [String]
        let trust: LinkedTrust
        let roots: [String]
        let system: LinkedFolderGuard.Folders
        let appData: String?

        /// `Shop.linkedFolders`: the folders this Mac READS, by the same rule
        /// (`PackGuidesTests` holds the two together).
        nonisolated func folders() -> [String] {
            inBook.filter {
                trust.holds($0)
                    && Shop.linkedRefusal($0, roots: roots, system: system, appData: appData) == nil
            }
        }
    }

    /// Few at a time: a drive that never answers holds its own thread here,
    /// and going through a list of its models must not use up the threads
    /// everything else in the app shares.
    nonisolated static let queue: OperationQueue = {
        let q = OperationQueue()
        q.name = "app.khayt.mac.papers-beside"
        q.maxConcurrentOperationCount = 4
        q.qualityOfService = .userInitiated
        return q
    }()

    /// `work` on that queue, or nothing at all when the asker has gone before
    /// its turn came.
    nonisolated static func run(_ work: @escaping @Sendable () -> [URL]) async -> [URL] {
        let gone = OSAllocatedUnfairLock(initialState: false)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { done in
                queue.addOperation {
                    done.resume(returning: gone.withLock { $0 } ? [] : work())
                }
            }
        } onCancel: {
            gone.withLock { $0 = true }
        }
    }
}

extension Shop {

    /// What to ask for this model, or nil when it has no folder of its own to
    /// look in: a vault model, or a member of a compressed file, whose copy
    /// sits in the cache.
    func papersQuestion(for file: LibraryFile) -> PapersBeside.Question? {
        guard file.isLinked, !file.inArchive, let path = file.externalPath else { return nil }
        return .init(id: file.id, path: path, gate: .init(
            inBook: linkedInBook, trust: linkedTrust,
            roots: libraryRoots.map { $0.roots + [$0.primary] } ?? [],
            system: linkedSystemFolders,
            appData: source.build.map { $0.storeURL.deletingLastPathComponent().path }))
    }

    /// Read the papers beside the model on show, off the main actor, and keep
    /// them. An answer that comes after another model was asked about, or
    /// after the inspector has gone, is dropped.
    func loadPapersBeside(_ file: LibraryFile) async {
        let question = papersQuestion(for: file)
        papersAsked = question
        if papersBeside != nil, papersBeside?.asked != question { papersBeside = nil }
        guard let question else { return }
        let read = readPapersBeside
        let found = await PapersBeside.run { read(file, question.gate) }
        guard !Task.isCancelled, papersAsked == question else { return }
        let answer = PapersBeside(asked: question, papers: found)
        if papersBeside != answer { papersBeside = answer }
    }

    /// The papers kept for this model, if they still answer today's question:
    /// a folder that is no longer trusted stops showing its papers at once.
    func heldPapersBeside(_ file: LibraryFile) -> [URL] {
        guard file.isLinked, let held = papersBeside, held.asked.id == file.id,
              held.asked == papersQuestion(for: file) else { return [] }
        return held.papers
    }

    /// The read itself. The model's path comes only from `modelFile(for:)`,
    /// which answers the REAL path of a plain file inside a trusted folder, so
    /// the folder listed is inside one too.
    nonisolated static func papersBeside(_ file: LibraryFile, gate: PapersBeside.Gate) -> [URL] {
        guard file.isLinked, !file.inArchive,
              let model = modelFile(for: file, roots: nil, linked: gate.folders()) else { return [] }
        return papersBeside(model)
    }

    /// The PDFs in this model's folder: all of them when it is the only model
    /// there, and otherwise those that carry its name, so a flat Downloads
    /// folder does not give one guide to everything.
    ///
    /// MODELS ARE COUNTED BY NAME, not by file: `Quba.3mf` beside `Quba.stl`
    /// is one model in two formats. A half-finished download is not a model
    /// yet, as in `soleModel`.
    nonisolated static func papersBeside(_ model: URL) -> [URL] {
        // Listed once: on a slow drive the second listing is a second wait.
        let all = listing(model.deletingLastPathComponent())
        let found = papers(among: all)
        guard !found.isEmpty else { return [] }
        let own = PapersBeside.modelName(model)
        let names = Set(all.filter {
            LibraryImport.kinds.contains($0.pathExtension.lowercased())
                && !$0.lastPathComponent.contains(".part-")
        }.map(PapersBeside.modelName)).union([own])
        guard names.count > 1 else { return found }
        return found.filter { PapersBeside.owner(of: $0, among: names) == own }
    }
}

extension PapersBeside {

    /// A name as it is compared: whatever its case, and however its accents
    /// are written (a Mac and a NAS can spell one é two ways).
    nonisolated static func fold(_ name: String) -> String {
        name.folding(options: [.caseInsensitive], locale: nil).precomposedStringWithCanonicalMapping
    }

    /// A model file's name without its format, both of them for a sliced
    /// `Quba.gcode.3mf`.
    nonisolated static func modelName(_ url: URL) -> String {
        var name = url.deletingPathExtension().lastPathComponent
        while LibraryImport.kinds.contains((name as NSString).pathExtension.lowercased()) {
            name = (name as NSString).deletingPathExtension
        }
        return fold(name)
    }

    /// Whose paper this is: the LONGEST model name it starts with, so
    /// `dragon head guide.pdf` is the dragon head's and not the dragon's. The
    /// name must end where a word does: `a.stl` does not take `assembly.pdf`.
    nonisolated static func owner(of paper: URL, among names: Set<String>) -> String? {
        let title = fold(paper.deletingPathExtension().lastPathComponent)
        return names.filter { name in
            guard !name.isEmpty, title.starts(with: name) else { return false }
            guard let next = title.dropFirst(name.count).first else { return true }
            return !next.isLetter && !next.isNumber
        }.max { $0.count < $1.count }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A creator pack's instructions used to be unzipped, ignored and deleted.
///
/// ── THE DEFECT ────────────────────────────────────────────────────────────
///
/// `ArchiveImport` walked the extracted archive keeping only files whose
/// extension is in `LibraryImport.kinds`, then removed the scratch directory.
/// So the assembly instructions and the colour guide — the two pieces of paper
/// a shop actually needs beside the print — were extracted, passed over and
/// thrown out, silently, on every single pack import. Nothing said so and
/// nothing was left on disk to find.
///
/// It went unnoticed because it is invisible from either end: the archive
/// still has its PDF and the library still has its models. Only somebody
/// looking for the guide afterwards would know, and by then there is nothing
/// to see.
@MainActor
struct PackGuidesTests {

    static func temp() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// A pack as a model site actually ships one: a model, the instructions,
    /// the licence text and a render. Built with the system zip so the fixture
    /// is the file format rather than a library's idea of it.
    static func makePack(in folder: URL) throws -> URL {
        let staging = folder.appending(path: "pack")
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        try Data("solid x\nendsolid x\n".utf8)
            .write(to: staging.appending(path: "bracket.stl"))
        try Data("%PDF-1.4 assembly".utf8)
            .write(to: staging.appending(path: "assembly-instructions.pdf"))
        try Data("%PDF-1.4 colours".utf8)
            .write(to: staging.appending(path: "colour-guide.pdf"))
        // The two things a pack carries that are NOT worth keeping.
        try Data("Creative Commons…".utf8).write(to: staging.appending(path: "LICENSE.txt"))
        try Data([0x89, 0x50, 0x4E, 0x47]).write(to: staging.appending(path: "render.png"))
        let out = folder.appending(path: "Bracket Pack.zip")
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
        zip.arguments = ["-q", "-r", out.path, "."]
        zip.currentDirectoryURL = staging
        try zip.run(); zip.waitUntilExit()
        return out
    }

    @Test("a pack's guides come out of the archive with its models")
    func guidesSurviveExpansion() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let pack = try Self.makePack(in: dir)

        let out = try await ArchiveImport.expand(pack, engine: try KhaytEngine())
        defer { try? FileManager.default.removeItem(at: out.scratch) }

        #expect(out.models.map(\.lastPathComponent) == ["bracket.stl"])
        #expect(out.documents.map(\.lastPathComponent).sorted()
                == ["assembly-instructions.pdf", "colour-guide.pdf"], """
                the guides were dropped again — they are \
                \(out.documents.map(\.lastPathComponent))
                """)
    }

    /// NOT "everything that is not a model". A pack also carries licence text,
    /// gallery renders and a slicer's leavings, and hoarding those would fill
    /// a shop's vault with things it cannot open beside a print.
    @Test("the licence text and the render are still left behind")
    func onlyDocumentsAreKept() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let pack = try Self.makePack(in: dir)

        let out = try await ArchiveImport.expand(pack, engine: try KhaytEngine())
        defer { try? FileManager.default.removeItem(at: out.scratch) }

        let kept = (out.models + out.documents).map(\.lastPathComponent)
        #expect(!kept.contains("LICENSE.txt"), "licence text is being hoarded")
        #expect(!kept.contains("render.png"), "gallery renders are being hoarded")
        #expect(ArchiveImport.documentKinds == ["pdf"], """
            the document list grew — every addition is something a shop will \
            find in its vault and have to ignore
            """)
    }

    /// And a pack with no papers in it is not a failure, and not a change.
    @Test("a pack with no guides imports exactly as it always did")
    func noGuidesIsNormal() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let staging = dir.appending(path: "plain")
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        try Data("solid x\nendsolid x\n".utf8).write(to: staging.appending(path: "part.stl"))
        let pack = dir.appending(path: "Plain.zip")
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
        zip.arguments = ["-q", "-r", pack.path, "."]
        zip.currentDirectoryURL = staging
        try zip.run(); zip.waitUntilExit()

        let out = try await ArchiveImport.expand(pack, engine: try KhaytEngine())
        defer { try? FileManager.default.removeItem(at: out.scratch) }
        #expect(out.models.count == 1)
        #expect(out.documents.isEmpty)
    }

    // MARK: - And they land where a shop can open them

    /// THE OTHER HALF. Keeping the PDF out of the archive is worth nothing if
    /// it is not put beside the model — and `guides(for:)` reads the model's
    /// folder off the disk, so this is what makes the inspector show anything.
    @Test("a guide is copied into the model's own folder")
    func theGuideLandsBesideTheModel() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let library = dir.appending(path: "print-files-vault")
        try FileManager.default.createDirectory(at: library, withIntermediateDirectories: true)
        let store = dir.appending(path: "khayt-store.json")
        try Data(#"{"printFiles":[],"settings":{}}"#.utf8).write(to: store)

        let pack = try Self.makePack(in: dir)
        let engine = try KhaytEngine()
        let out = try await ArchiveImport.expand(pack, engine: engine)
        defer { try? FileManager.default.removeItem(at: out.scratch) }

        let added = try await LibraryImport.add(
            out.models[0], storeURL: store, libraryRoot: library,
            knownHashes: [], nameOfExisting: { _ in nil }, engine: engine,
            keepOriginal: true, group: out.group, documents: out.documents,
            owns: { true }, whoHasIt: { nil })

        let folder = library.appending(path: added.id)
        let inside = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        #expect(inside.contains("assembly-instructions.pdf"), """
            the guide did not reach the model's folder — it holds \(inside)
            """)
        #expect(inside.contains("colour-guide.pdf"))
        #expect(inside.contains("bracket.stl"), "the model itself is missing")
    }

    /// Running an import twice must not end with two copies of one guide.
    @Test("a guide already there is not copied again")
    func noSecondCopy() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let folder = dir.appending(path: "model")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let paper = dir.appending(path: "guide.pdf")
        try Data("%PDF-1.4 one".utf8).write(to: paper)
        let already = folder.appending(path: "guide.pdf")
        try Data("%PDF-1.4 the one already here".utf8).write(to: already)

        // The importer's own rule, which is "skip if it exists".
        if !FileManager.default.fileExists(atPath: already.path) {
            try FileManager.default.copyItem(at: paper, to: already)
        }
        let kept = try String(contentsOf: already, encoding: .utf8)
        #expect(kept.contains("already here"), "the second import overwrote the first guide")
    }

    // MARK: - A linked model's guides, beside its own file

    /// A folder with these files in it, under a temporary one.
    static func folder(_ names: [String], in dir: URL, named: String = "Prints") throws -> URL {
        let out = dir.appending(path: named)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for name in names { try Data("x".utf8).write(to: out.appending(path: name)) }
        return out
    }

    static func linked(_ id: String, _ model: URL, member: String? = nil) throws -> LibraryFile {
        var o = ["id": id, "name": id, "externalPath": model.path]
        if let member { o["archiveMember"] = member }
        return try JSONDecoder().decode(LibraryFile.self, from: JSONSerialization.data(withJSONObject: o))
    }

    static func names(_ urls: [URL]) -> [String] { urls.map(\.lastPathComponent).sorted() }

    @Test("one model in the folder: every PDF beside it is its guide")
    func oneModelTakesEveryPaper() throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let both = ["Print Sheet.pdf", "Quba Assembly Guide.pdf"]
        let one = try Self.folder(["Quba.3mf", "Quba.jpg"] + both, in: dir)
        #expect(Self.names(Shop.papersBeside(one.appending(path: "Quba.3mf"))) == both)
        // The same model in two formats, and a download that is not finished.
        let two = try Self.folder(["Quba.3mf", "quba.stl", "Other.part-1.stl"] + both, in: dir, named: "Formats")
        #expect(Self.names(Shop.papersBeside(two.appending(path: "Quba.3mf"))) == both)
        #expect(Self.names(Shop.papersBeside(two.appending(path: "quba.stl"))) == both)
    }

    @Test("a sliced file beside its model is the same print, not a second one")
    func slicedFileIsTheSamePrint() throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let one = try Self.folder(["Quba.3mf", "Quba.gcode.3mf", "Quba.gcode", "instructions.pdf"], in: dir)
        #expect(Self.names(Shop.papersBeside(one.appending(path: "Quba.3mf"))) == ["instructions.pdf"])
    }

    @Test("a paper belongs to the longest name it starts with, and the name ends where a word does")
    func longestNameWins() throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let flat = try Self.folder(["dragon.stl", "Dragon Head.stl", "a.stl", "dragon guide.pdf", "DRAGON.pdf",
                                    "dragon head guide.pdf", "dragons.pdf", "dragon2.pdf", "assembly.pdf",
                                    "a_colours.pdf"], in: dir)
        #expect(Self.names(Shop.papersBeside(flat.appending(path: "dragon.stl"))) == ["DRAGON.pdf", "dragon guide.pdf"])
        #expect(Self.names(Shop.papersBeside(flat.appending(path: "Dragon Head.stl"))) == ["dragon head guide.pdf"])
        #expect(Self.names(Shop.papersBeside(flat.appending(path: "a.stl"))) == ["a_colours.pdf"])
    }

    @Test("names are compared whatever their case and however their accents are written, Arabic too")
    func namesInAnyForm() {
        func owner(_ paper: String, _ models: [String]) -> String? {
            PapersBeside.owner(of: URL(fileURLWithPath: "/x/" + paper),
                               among: Set(models.map { PapersBeside.modelName(URL(fileURLWithPath: "/x/" + $0)) }))
        }
        let one = "caf\u{E9}", two = "cafe\u{301}"
        #expect(PapersBeside.fold(one.uppercased()) == PapersBeside.fold(two))
        #expect(owner(two + " guide.pdf", [one + ".stl", "castle.stl"]) == PapersBeside.fold(one))
        #expect(owner(one.uppercased() + ".pdf", [two + ".stl"]) == PapersBeside.fold(one))
        #expect(owner(two + ".pdf", ["cafe.stl"]) == nil, "an accent is part of its letter")
        // Dragon, and dragon's head, in Arabic; the alef with its hamza in both forms.
        #expect(owner("تنين دليل.pdf", ["تنين.stl", "تنين رأس.stl"]) == PapersBeside.fold("تنين"))
        #expect(owner("تنين ر\u{627}\u{654}س دليل.pdf", ["تنين.stl", "تنين ر\u{623}س.stl"])
                == PapersBeside.fold("تنين ر\u{623}س"))
        #expect(owner("تنينات.pdf", ["تنين.stl"]) == nil, "another word")
    }

    @Test("several models in the folder: only the PDFs that start with the model's name")
    func severalModelsByName() throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let flat = try Self.folder(["dragon.stl", "castle.stl", "dragon guide.pdf", "invoice.pdf"], in: dir)
        #expect(Self.names(Shop.papersBeside(flat.appending(path: "dragon.stl"))) == ["dragon guide.pdf"])
        #expect(Shop.papersBeside(flat.appending(path: "castle.stl")).isEmpty)
    }

    @Test("a linked model in a trusted folder shows its PDFs, and the folder is left as it was")
    func trustedFolderIsRead() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let prints = try Self.folder(["Quba.3mf", "Quba.jpg", "b.pdf", "a.pdf"], in: dir)
        let before = try FileManager.default.contentsOfDirectory(atPath: prints.path).sorted()
        // A link named like a paper, and a folder that leads outside.
        let away = try Self.folder(["away.stl", "away.pdf"], in: dir, named: "Elsewhere")
        try FileManager.default.createSymbolicLink(at: prints.appending(path: "trap.pdf"),
                                                   withDestinationURL: away.appending(path: "away.pdf"))
        try FileManager.default.createSymbolicLink(at: prints.appending(path: "tunnel"), withDestinationURL: away)
        let shop = Shop()
        await shop.load(.sample)
        Snapshot.linkForScene(shop, prints)

        let quba = try Self.linked("PF-quba", prints.appending(path: "Quba.3mf"))
        #expect(shop.guides(for: quba).isEmpty, "nothing is read while drawing")
        await shop.loadPapersBeside(quba)
        #expect(shop.guides(for: quba).map(\.lastPathComponent) == ["a.pdf", "b.pdf"])
        #expect(shop.papersQuestion(for: quba)?.gate.folders() == shop.linkedFolders, "the one rule, off the main actor")
        #expect(shop.linkedFolders.count == 1)

        let through = try Self.linked("PF-away", prints.appending(path: "tunnel/away.stl"))
        await shop.loadPapersBeside(through)
        #expect(shop.guides(for: through).isEmpty, "a linked directory leads outside")

        let member = try Self.linked("PF-member", prints.appending(path: "Quba.3mf"), member: "Quba.stl")
        await shop.loadPapersBeside(member)
        #expect(shop.guides(for: member).isEmpty, "a member of a compressed file has no folder of its own")

        try FileManager.default.removeItem(at: prints.appending(path: "trap.pdf"))
        try FileManager.default.removeItem(at: prints.appending(path: "tunnel"))
        #expect(try FileManager.default.contentsOfDirectory(atPath: prints.path).sorted() == before)
    }

    @Test("the same model in a folder this Mac does not trust shows nothing, and trust withdrawn hides them at once")
    func untrustedFolderIsNotRead() async throws {
        let dir = try Self.temp()
        defer { try? FileManager.default.removeItem(at: dir) }
        let prints = try Self.folder(["Quba.3mf", "a.pdf"], in: dir)
        let quba = try Self.linked("PF-quba", prints.appending(path: "Quba.3mf"))
        let shop = Shop()
        await shop.load(.sample)

        await shop.loadPapersBeside(quba)
        #expect(shop.guides(for: quba).isEmpty, "not linked at all")

        Snapshot.linkForScene(shop, prints)
        await shop.loadPapersBeside(quba)
        #expect(shop.guides(for: quba).count == 1)
        // In the book still, but no longer picked on this Mac.
        shop.linkedTrustCache = (Shop.linkedTrustInMemory, LinkedTrust(adopted: true))
        #expect(shop.guides(for: quba).isEmpty, "held papers outlived the trust")
        await shop.loadPapersBeside(quba)
        #expect(shop.guides(for: quba).isEmpty)
    }

    @Test("an answer that comes after another model was chosen is dropped")
    func lateAnswerIsDropped() async throws {
        let shop = Shop()
        await shop.load(.sample)
        let slow = try Self.linked("PF-slow", URL(fileURLWithPath: "/Volumes/Made Up/slow.stl"))
        let quick = try Self.linked("PF-quick", URL(fileURLWithPath: "/Volumes/Made Up/quick.stl"))
        let answer = DispatchSemaphore(value: 0)
        let (started, start) = AsyncStream.makeStream(of: Void.self)
        shop.readPapersBeside = { file, _ in
            if file.id == "PF-slow" {
                start.yield()
                _ = answer.wait(timeout: .now() + 30)
            }
            return [URL(fileURLWithPath: "/Volumes/Made Up/\(file.id).pdf")]
        }
        let first = Task { await shop.loadPapersBeside(slow) }
        for await _ in started { break }        // the slow drive is being asked
        await shop.loadPapersBeside(quick)      // and another model is chosen
        #expect(shop.guides(for: quick).map(\.lastPathComponent) == ["PF-quick.pdf"])
        answer.signal()
        await first.value
        #expect(shop.papersBeside?.asked.id == "PF-quick", "the late answer replaced the one on show")
        #expect(shop.guides(for: quick).map(\.lastPathComponent) == ["PF-quick.pdf"])
        #expect(shop.guides(for: slow).isEmpty)
        // One paper found twice is shown once.
        shop.readPapersBeside = { _, _ in Array(repeating: URL(fileURLWithPath: "/Volumes/Made Up/one.pdf"), count: 2) }
        await shop.loadPapersBeside(quick)
        #expect(shop.guides(for: quick).count == 1)
        // A model with no folder of its own to look in lets go of the last answer.
        let vault = try JSONDecoder().decode(LibraryFile.self, from: Data(#"{"id":"PF-vault","name":"v"}"#.utf8))
        await shop.loadPapersBeside(vault)
        #expect(shop.papersBeside == nil)
    }

    @Test("the inspector reads them from a view that is always drawn, never while drawing")
    func inspectorLoadsThem() throws {
        let src = try LockRound3Tests.source("LibraryInspector.swift")
        let load = try #require(src.range(of: "await shop.loadPapersBeside(file)"))
        let page = try #require(src.range(of: "func page(_ file: LibraryFile"))
        #expect(load.upperBound < page.lowerBound, "on the page's own scroll view, not in the Guides section")
        #expect(!src.contains("Shop.papersBeside("))
    }
}

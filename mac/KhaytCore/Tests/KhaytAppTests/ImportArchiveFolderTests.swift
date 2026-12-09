import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #3043 review: a zip keeps its folders (a zipped collection is planned like
/// the same collection in a folder, renders and notes included), an
/// archive's member can never be written outside its scratch folder, a
/// folder's archives that hold no models say nothing, Stop is heard between
/// archives, and scratch left by a quit is swept at launch. Not store-backed
/// except the whole imports, which are in the serialized suite.
@MainActor
@Suite(.serialized)
struct ImportArchiveFolderTests {

    static func dir() throws -> URL {
        let d = FileManager.default.temporaryDirectory.appending(path: "khayt-archfolder-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    @Test("a member's path inside the scratch folder: kept as its folders, never escaping, never twice")
    func unpackedPaths() throws {
        let scratch = try Self.dir()
        defer { try? FileManager.default.removeItem(at: scratch) }
        #expect(ArchiveImport.unpackedPath("a//b/./c.stl", in: scratch)?.path == scratch.appending(path: "a/b/c.stl").standardizedFileURL.path)
        for evil in ["../x.stl", "a/../../x.stl", "/etc/x.stl", "a\\..\\x.stl", "..", ".", "", "a/\u{0}/x.stl"] {
            #expect(ArchiveImport.unpackedPath(evil, in: scratch) == nil, "\(evil)")
        }
        let once = try #require(ArchiveImport.unpackedPath("Knight/body.stl", in: scratch))
        try FileManager.default.createDirectory(at: once.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("x".utf8).write(to: once)
        #expect(ArchiveImport.unpackedPath("Knight/body.stl", in: scratch) == nil, "a member named twice keeps the first")
    }

    @Test("a zipped collection keeps its folders: two body.stl stay two models, renders and notes reach the plan")
    func zipKeepsFolders() async throws {
        let shop = Shop(source: .sample)
        await shop.load(.sample)
        let engine = try #require(shop.engine)
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        let zip = d.appending(path: "Collection.zip")
        try RawZip.write([
            .init(name: "Collection/Dragon/body.stl", data: RawZip.stl),
            .init(name: "Collection/Knight/body.stl", data: RawZip.stl),
            .init(name: "Collection/Knight/render.png", data: try MakerRunAppTests.png(8, 8)),
            .init(name: "Collection/Knight/settings.txt", data: Data("0.2 mm".utf8)),
            .init(name: "Collection/readme.txt", data: Data("Thanks".utf8)),
        ], to: zip)
        let out = try await ArchiveImport.expand(zip, engine: engine)
        defer { try? FileManager.default.removeItem(at: out.scratch) }
        let rel = { (u: URL) in String(u.standardizedFileURL.path.dropFirst(out.scratch.standardizedFileURL.path.count + 1)) }
        #expect(Set(out.models.map(rel)) == ["Collection/Dragon/body.stl", "Collection/Knight/body.stl"])
        #expect(Set(out.extras.map(rel)) == ["Collection/Knight/render.png", "Collection/Knight/settings.txt", "Collection/readme.txt"])
        // Planned as the same files in a folder would be: under the zip's name, folders kept.
        let unpacked = Shop.UnpackedArchive(prefix: "Collection", scratch: out.scratch, files: out.models + out.documents + out.extras)
        let named = try #require(Shop.importNames([zip], skippingAll: [], archives: [unpacked]))
        let paths = Set(named.files.map(\.path))
        #expect(paths.isSuperset(of: ["Collection/Collection/Dragon/body.stl", "Collection/Collection/Knight/body.stl",
                                      "Collection/Collection/Knight/render.png", "Collection/Collection/readme.txt"]))
        let plan = ImportPlanner.plan(named.files)
        let units = Set(plan.groups.map(\.unit))
        #expect(units.count >= 2, "a zipped collection became one group: \(units)")
    }

    @Test("an archive found in a folder that holds no models is passed over without a word")
    func quietWhenEmpty() async throws {
        let shop = Shop(source: .sample)
        await shop.load(.sample)
        let engine = try #require(shop.engine)
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        let zip = d.appending(path: "invoices.zip")
        try RawZip.write([.init(name: "invoice.pdf", data: Data(repeating: 0x25, count: 300))], to: zip)
        do {
            _ = try await ArchiveImport.expand(zip, engine: engine, quietIfEmpty: true)
            Issue.record("an archive with no models came back expanded")
        } catch let failure as ArchiveImport.Failure {
            guard case .noModels = failure else { Issue.record("\(failure)"); return }
        }
    }

    @Test("scratch left by a quit is swept at launch; a fresh one, and anything else, is left")
    func sweep() throws {
        let tmp = try Self.dir()
        defer { try? FileManager.default.removeItem(at: tmp) }
        let old = tmp.appending(path: "\(ArchiveImport.scratchPrefix)old")
        let fresh = tmp.appending(path: "\(ArchiveImport.scratchPrefix)fresh")
        let other = tmp.appending(path: "not-ours-old")
        for u in [old, fresh, other] { try FileManager.default.createDirectory(at: u, withIntermediateDirectories: true) }
        let twoDaysAgo = Date().addingTimeInterval(-2 * 86_400)
        for u in [old, other] { try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: u.path) }
        ArchiveImport.sweepStaleScratch(in: tmp)
        #expect(!FileManager.default.fileExists(atPath: old.path))
        #expect(FileManager.default.fileExists(atPath: fresh.path))
        #expect(FileManager.default.fileExists(atPath: other.path))
    }
}

extension LibraryEditPerfTests {

    @Test("a folder of many zips with no models: the import says nothing about them")
    @MainActor func folderOfNonModelZips() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Downloads")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        for i in 0..<12 {
            try RawZip.write([.init(name: "statement-\(i).pdf", data: Data(repeating: 0x25, count: 200))],
                             to: root.appending(path: "statement-\(i).zip"))
        }
        _ = try AddManyTests.stl(root, "bracket.stl", size: 10)
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            await shop.addModelsToLibrary([root], movesOriginals: false)
            #expect(shop.importProblem == nil, "a non-model zip in the folder was reported: \(shop.importProblem ?? "")")
            let rows = try diskRows(url)
            #expect(rows.count == 1, "the one model in the folder came in")
        }
    }

    @Test("Stop while the folder's archives open: the rest are not opened and nothing is written")
    @MainActor func stopWhileUnpacking() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Packs")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        for i in 0..<40 {
            try RawZip.write([.init(name: "pack-\(i)/part.stl", data: Data(repeating: 0x20, count: 400_000))],
                             to: root.appending(path: "pack-\(i).zip"))
        }
        let before = Set((try? FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path)) ?? [])
            .filter { $0.hasPrefix(ArchiveImport.scratchPrefix) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([root], movesOriginals: false) }
            // Stop the moment the import is under way: the archives are opened
            // after the folder walk, so this lands before (or between) them.
            for _ in 0..<400 where !shop.importing { try await Task.sleep(for: .milliseconds(1)) }
            shop.importCancelled = true          // Stop, from the banner
            await run.value
            let rows = try diskRows(url)
            #expect(rows.isEmpty, "Stop was ignored")
            #expect(shop.importNote == shop.words.callIt("mac.ir_stopped_none"))
            #expect(shop.pendingImportReview == nil)
        }
        let after = Set((try? FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path)) ?? [])
            .filter { $0.hasPrefix(ArchiveImport.scratchPrefix) }
        #expect(after.subtracting(before).isEmpty, "a scratch folder was left behind")
    }
}

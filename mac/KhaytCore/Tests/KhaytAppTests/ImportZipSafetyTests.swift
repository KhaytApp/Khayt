import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A zip written byte by byte, so a test can hand the import what a hostile
/// or broken archive really holds: a name with `..`, an absolute path, a
/// symbolic link, a size that lies. `/usr/bin/zip` will make none of those.
enum RawZip {
    struct Member {
        var name: String
        var data: Data
        /// Unix mode in the high half of the external attributes (0o100644 a
        /// file, 0o120777 a symbolic link).
        var mode: UInt32 = 0o100644
        /// What the zip CLAIMS it unpacks to; the real length when nil.
        var claimedSize: UInt32? = nil
    }

    static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        for byte in data {
            crc ^= UInt32(byte)
            for _ in 0..<8 { crc = (crc >> 1) ^ (0xEDB8_8320 & (0 &- (crc & 1))) }
        }
        return ~crc
    }

    static func write(_ members: [Member], to url: URL) throws {
        var out = Data(), central = Data()
        func u16(_ v: UInt16, _ d: inout Data) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u32(_ v: UInt32, _ d: inout Data) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        for m in members {
            let name = Data(m.name.utf8), crc = crc32(m.data)
            let size = UInt32(m.data.count), claimed = m.claimedSize ?? size
            let offset = UInt32(out.count)
            u32(0x0403_4B50, &out); u16(20, &out); u16(0, &out); u16(0, &out); u16(0, &out); u16(0, &out)
            u32(crc, &out); u32(size, &out); u32(claimed, &out); u16(UInt16(name.count), &out); u16(0, &out)
            out.append(name); out.append(m.data)
            u32(0x0201_4B50, &central); u16(0x0314, &central); u16(20, &central); u16(0, &central); u16(0, &central)
            u16(0, &central); u16(0, &central); u32(crc, &central); u32(size, &central); u32(claimed, &central)
            u16(UInt16(name.count), &central); u16(0, &central); u16(0, &central); u16(0, &central); u16(0, &central)
            u32(m.mode << 16, &central); u32(offset, &central); central.append(name)
        }
        let cdOffset = UInt32(out.count)
        out.append(central)
        u32(0x0605_4B50, &out); u16(0, &out); u16(0, &out)
        u16(UInt16(members.count), &out); u16(UInt16(members.count), &out)
        u32(UInt32(central.count), &out); u32(cdOffset, &out); u16(0, &out)
        try out.write(to: url)
    }

    static var stl: Data { Data(repeating: 0x20, count: 200) }
}

/// The archive guards the import relies on (#3016 follow-up 7, Dev Hub's
/// list): nothing written outside the scratch folder, a link never a model,
/// a bomb refused by name, one level of nesting. Not store-backed.
@MainActor
@Suite(.serialized)
struct ImportZipSafetyTests {

    static func engine() async throws -> KhaytEngine {
        let shop = Shop(source: .sample)
        await shop.load(.sample)
        return try #require(shop.engine)
    }

    static func dir() throws -> URL {
        let d = FileManager.default.temporaryDirectory.appending(path: "khayt-zipsafety-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    @Test("zip-slip: a member named with .. or an absolute path refuses the archive, by name, and writes nothing")
    func zipSlip() async throws {
        let engine = try await Self.engine()
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        for evil in ["../escape.stl", "a/../../escape.stl", "/tmp/escape.stl", "C:\\escape.stl"] {
            let zip = d.appending(path: "slip.zip")
            try RawZip.write([.init(name: "ok/good.stl", data: RawZip.stl), .init(name: evil, data: RawZip.stl)], to: zip)
            do {
                let out = try await ArchiveImport.expand(zip, engine: engine)
                try? FileManager.default.removeItem(at: out.scratch)
                Issue.record("\(evil): expanded")
            } catch {
                #expect("\(error)".contains("slip.zip"), "\(evil): \(error)")
            }
            #expect(!FileManager.default.fileExists(atPath: d.deletingLastPathComponent().appending(path: "escape.stl").path))
            #expect(!FileManager.default.fileExists(atPath: "/tmp/escape.stl"))
        }
    }

    @Test("a symbolic link in a zip is never a model: not followed, not written, not imported")
    func symlinkMember() async throws {
        let engine = try await Self.engine()
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        let zip = d.appending(path: "links.zip")
        // Long enough to pass any model-size floor if it were written as a file.
        let target = Data(("/Users/someone/Library/Application Support/Khayt/khayt-store.json" + String(repeating: "/x", count: 120)).utf8)
        try RawZip.write([.init(name: "real.stl", data: RawZip.stl),
                          .init(name: "link.stl", data: target, mode: 0o120777)], to: zip)
        let out = try await ArchiveImport.expand(zip, engine: engine)
        defer { try? FileManager.default.removeItem(at: out.scratch) }
        #expect(out.models.map(\.lastPathComponent) == ["real.stl"])
        let inScratch = (try? FileManager.default.contentsOfDirectory(atPath: out.scratch.path)) ?? []
        #expect(!inScratch.contains("link.stl"), "the link was written out")
    }

    @Test("a zip bomb is refused by name: a size that lies, and too many members")
    func bombs() async throws {
        let engine = try await Self.engine()
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        let liar = d.appending(path: "liar.zip")
        try RawZip.write([.init(name: "huge.stl", data: RawZip.stl, claimedSize: 400 * 1024 * 1024)], to: liar)
        await #expect(throws: (any Error).self) { _ = try await ArchiveImport.expand(liar, engine: engine) }
        do { _ = try await ArchiveImport.expand(liar, engine: engine) } catch { #expect("\(error)".contains("liar.zip"), "\(error)") }
        let many = d.appending(path: "many.zip")
        try RawZip.write((0..<2100).map { .init(name: "p\($0).stl", data: Data(repeating: 0x20, count: 90)) }, to: many)
        do {
            let out = try await ArchiveImport.expand(many, engine: engine)
            try? FileManager.default.removeItem(at: out.scratch)
            Issue.record("2,100 members were expanded")
        } catch {
            #expect("\(error)".contains("many.zip"), "\(error)")
        }
    }

    @Test("nesting is one level: a zip inside a zip is not opened")
    func nestedOnce() async throws {
        let engine = try await Self.engine()
        let d = try Self.dir()
        defer { try? FileManager.default.removeItem(at: d) }
        let inner = d.appending(path: "inner.zip")
        try RawZip.write([.init(name: "deep.stl", data: RawZip.stl)], to: inner)
        let outer = d.appending(path: "outer.zip")
        try RawZip.write([.init(name: "top.stl", data: RawZip.stl), .init(name: "inner.zip", data: try Data(contentsOf: inner))], to: outer)
        let out = try await ArchiveImport.expand(outer, engine: engine)
        defer { try? FileManager.default.removeItem(at: out.scratch) }
        #expect(out.models.map(\.lastPathComponent) == ["top.stl"])
        #expect(!out.documents.contains { $0.pathExtension == "zip" })
        // And the import's own walk never looks inside a scratch folder for more.
        #expect(Shop.archivesUnder([out.scratch.deletingLastPathComponent().appending(path: "nothing-here")], skippingAll: []).isEmpty)
    }

    @Test("a zip's members are planned under the zip's own name, and a version group can be kept separate")
    func plannedNames() throws {
        let base = URL(fileURLWithPath: "/tmp/Downloads")
        #expect(Shop.archivePrefix(URL(fileURLWithPath: "/tmp/Downloads/Shelf/Kit.zip"), base: base) == "Shelf/Kit")
        #expect(Shop.archivePrefix(URL(fileURLWithPath: "/elsewhere/Kit.zip"), base: base) == "Kit")
        let plan = ImportPlanner.plan([.init(path: "Shelf/Benchy/Benchy_v1.stl", size: 10),
                                       .init(path: "Shelf/Benchy/Benchy_v2.stl", size: 11),
                                       .init(path: "Shelf/Benchy/Benchy_v3.stl", size: 12)])
        let g = try #require(plan.groups.first)
        #expect(g.kind == "variants")
        var r = ImportReview(plan: plan, base: base, folder: "Shelf", fileCount: 3, rememberKey: "", choices: [:], names: [:])
        #expect(r.versionChoice(g) == "versions")
        guard case .variants? = Shop.importRoutes(r).first else { Issue.record("not kept as versions"); return }
        r.choices[g.key] = "separate"
        guard case .separate(let files, _, _, _, _)? = Shop.importRoutes(r).first else { Issue.record("not kept separate"); return }
        #expect(files.count == 3)
    }
}

/// Store-backed: in `LibraryEditPerfTests`, which is `@Suite(.serialized)`.
extension LibraryEditPerfTests {

    /// The archive scratch folders in the temp directory that hold THIS
    /// test's members (their folder carries `tag`). Every importer in the run
    /// shares the temp directory, so counting all `khayt-archive-*` folders
    /// read another suite's import, in flight, as left behind (#3057 flake).
    static func archiveScratches(holding tag: String) -> Set<String> {
        let tmp = FileManager.default.temporaryDirectory
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: tmp.path)) ?? [])
            .filter { $0.hasPrefix(ArchiveImport.scratchPrefix) }
        return Set(names.filter { name in
            let inside = (try? FileManager.default.subpathsOfDirectory(atPath: tmp.appending(path: name).path)) ?? []
            return inside.contains { $0.contains(tag) }
        })
    }

    /// Downloads/Shelf with a zipped two-part kit inside it. `tag` names the
    /// kit's folder inside the zip, so its scratch can be told from others'.
    static func shelfWithZippedKit(tag: String = "") throws -> (shelf: URL, zip: URL, cleanup: URL) {
        let root = FileManager.default.temporaryDirectory.appending(path: "ir-zip-\(UUID().uuidString)")
        let shelf = root.appending(path: "Downloads/Shelf")
        try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
        let zip = shelf.appending(path: "Kit.zip")
        try RawZip.write([.init(name: "Kit\(tag)/Kit_head.stl", data: RawZip.stl),
                          .init(name: "Kit\(tag)/Kit_body.stl", data: Data(repeating: 0x21, count: 220))], to: zip)
        return (shelf, zip, root)
    }

    @Test("a zip INSIDE a chosen folder is opened and planned: its two parts become one model; the zip stays")
    @MainActor func zipInFolderPlanned() async throws {
        let k = try Self.shelfWithZippedKit()
        defer { try? FileManager.default.removeItem(at: k.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([k.shelf], movesOriginals: true) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            guard let asked = shop.pendingImportReview else { Issue.record("no review for a zipped kit"); run.cancel(); return }
            #expect(asked.plan.groups.contains { $0.files.allSatisfy { $0.hasPrefix("Shelf/Kit/") } && $0.files.count == 2 })
            shop.answerImportReview(asked)
            await run.value
            let rows = try diskRows(url)
            #expect(rows.count == 1, "the kit did not become one model")
            if case .object(let rec)? = rows.first, case .array(let files)? = rec["files"] { #expect(files.count == 2) }
            #expect(FileManager.default.fileExists(atPath: k.zip.path), "the archive was consumed")
        }
    }

    @Test("scratch folders are removed on Cancel, on Stop, and when the write fails")
    @MainActor func zipScratchCleaned() async throws {
        for ending in ["cancel", "stop", "error"] {
            let tag = "-scratch-\(UUID().uuidString)"
            let k = try Self.shelfWithZippedKit(tag: tag)
            defer { try? FileManager.default.removeItem(at: k.cleanup) }
            try await withPerfBook(["printFiles": .array([])]) { shop, url in
                let run = Task { await shop.addModelsToLibrary([k.shelf], movesOriginals: false) }
                for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
                guard let asked = shop.pendingImportReview else { Issue.record("\(ending): no review"); run.cancel(); return }
                switch ending {
                case "cancel": shop.answerImportReview(nil)
                case "stop": shop.importCancelled = true; shop.answerImportReview(asked)
                default: _ = try Self.stealBook(url); shop.answerImportReview(asked)
                }
                await run.value
            }
            #expect(Self.archiveScratches(holding: tag).isEmpty, "\(ending): a scratch folder was left behind")
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Linked files stay right (Dec 23 2026). Temp folders and temp books only,
/// in the serialised suite that may point the app at one.
extension LibraryEditPerfTests {

    static func linkedRows(_ url: URL) throws -> [[String: JSONValue]] {
        try diskRows(url).compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    /// Dated apart from now, so no two readings are "the same date" by luck.
    static func dated(_ url: URL, _ seconds: Double) throws {
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: seconds)], ofItemAtPath: url.path)
    }

    static func withLinkedModel(_ body: (Shop, URL, URL, URL) async throws -> Void) async throws {
        let drive = tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let model = drive.appending(path: "Dragons/dragon.stl")
        try LinkedScanTests.model(model, size: 10)
        try LinkedScanTests.model(drive.appending(path: "Eggs/egg.stl"), size: 12)
        try dated(model, 1_700_000_000)
        let pause = Shop.linkedSettlePause
        Self.linkedWaits(settle: .milliseconds(60))
        defer { Self.linkedWaits(settle: pause) }
        try await withLinkedBook([drive]) { shop, url in
            shop.linkedIsOnline = { _ in false }
            await shop.rescanLinkedFolders()
            #expect(shop.files.count == 2, "\(shop.libraryMoveProblem ?? "")")
            try await body(shop, url, drive, model)
        }
    }

    @Test("a replaced file is read again: new figures, the same record, and what the shop chose stays")
    func replacedIsReadAgain() async throws {
        try await Self.withLinkedModel { shop, url, _, model in
            let file = try #require(shop.files.first { $0.externalPath == model.standardizedFileURL.path })
            shop.editFiles([file.id], named: "test") { r in
                r["name"] = .string("My dragon"); r["group"] = .string("Mine"); r["material"] = .string("PETG")
                r["tags"] = .array([.string("gift")])
            }
            await shop.settleLibraryWrites()
            // A saved job and a product that print from it.
            let part: JSONValue = .object(["id": .string("P1"), "name": .string("Dragon"), "printFileId": .string(file.id),
                                           "printWeight": .number(20), "printTime": .number(2), "unitCost": .number(7.5)])
            try await StoreWriter.updateOffMain(storeURL: url, owns: { true }, whoHasIt: { nil }) { b in
                b["printLog"] = .array([.object(["id": .string("J1"), "price": .number(40), "parts": .array([part])])])
                b["products"] = .array([.object(["id": .string("PR1"), "price": .number(55), "parts": .array([part])])])
            }
            await shop.load(.store(.shipped))
            let before = try Self.book(url)
            let was = try #require(try Self.linkedRows(url).first { $0["id"] == .string(file.id) })

            // The same size on purpose: only the date says it.
            try LinkedScanTests.model(model, size: 30)
            try Self.dated(model, 1_700_009_000)
            await shop.rescanLinkedFolders()

            let now = try #require(try Self.linkedRows(url).first { $0["id"] == .string(file.id) })
            #expect(now["contentHash"] != was["contentHash"], "the old file's content")
            #expect(now["geometryKey"] != was["geometryKey"], "the old file's shape")
            for k in ["name", "group", "material", "tags", "externalPath", "createdAt"] { #expect(now[k] == was[k], "\(k)") }
            let after = try Self.book(url)
            #expect(after["printLog"] == before["printLog"], "a saved job changed with the file")
            #expect(after["products"] == before["products"], "a saved product changed with the file")
            #expect(try Self.linkedRows(url).count == 2)
            #expect(shop.libraryMoveNote?.contains("1") == true)

            // And once: the next look finds nothing to write.
            let at = Shop.bookStamp(url)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at)
        }
    }

    @Test("only the date changed: nothing is written")
    func touchedWritesNothing() async throws {
        try await Self.withLinkedModel { shop, url, _, model in
            let at = Shop.bookStamp(url)
            try Self.dated(model, 1_700_009_000)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at)
        }
    }

    @Test("a moved and renamed file keeps its record, and comes in no second time")
    func movedKeepsItsRecord() async throws {
        try await Self.withLinkedModel { shop, url, drive, model in
            let file = try #require(shop.files.first { $0.externalPath == model.standardizedFileURL.path })
            let to = drive.appending(path: "Sold/red dragon.stl")
            try FileManager.default.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: model, to: to)
            await shop.rescanLinkedFolders()
            let rows = try Self.linkedRows(url)
            #expect(rows.count == 2)
            let now = try #require(rows.first { $0["id"] == .string(file.id) })
            #expect(now["externalPath"] == .string(to.standardizedFileURL.path))
            #expect(now["originalName"] == .string("red dragon.stl"))
            #expect(now["name"] == .string(file.name))
        }
    }

    @Test("a folder that is away, or suddenly empty, changes nothing")
    func awayChangesNothing() async throws {
        try await Self.withLinkedModel { shop, url, drive, _ in
            let at = Shop.bookStamp(url)
            let aside = drive.deletingLastPathComponent().appending(path: "aside")
            try FileManager.default.moveItem(at: drive, to: aside)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "the folder is away")
            try FileManager.default.createDirectory(at: drive, withIntermediateDirectories: true)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "the folder is empty")
            #expect(try Self.linkedRows(url).count == 2)
        }
    }

    @Test("a file still being copied waits, and comes in whole at the next look")
    func stillCopyingWaits() async throws {
        try await Self.withLinkedModel { shop, url, drive, _ in
            let slow = drive.appending(path: "Slow/slow.stl")
            let whole = MeshTests.binarySTL(MeshTests.boxFacets(17, 17, 17))
            try FileManager.default.createDirectory(at: slow.deletingLastPathComponent(), withIntermediateDirectories: true)
            try whole.prefix(200).write(to: slow)
            Self.linkedWaits(settle: .milliseconds(600))
            let scan = Task { await shop.rescanLinkedFolders() }
            // Written to all through both looks.
            for n in 1...40 {
                try whole.prefix(200 + n * 10).write(to: slow)
                try await Task.sleep(for: .milliseconds(50))
            }
            await scan.value
            #expect(try Self.linkedRows(url).count == 2, "half a file was indexed")

            try whole.write(to: slow)
            await shop.rescanLinkedFolders()
            let row = try #require(try Self.linkedRows(url).first { $0["externalPath"] == .string(slow.standardizedFileURL.path) })
            let hash = try #require(try LibraryImport.contentHash(of: slow))
            #expect(row["contentHash"] == .string(hash))
        }
    }

    /// The book as another computer left it: figures read from another copy.
    /// Another file, larger too: a box is the same number of bytes at any size.
    static func biggerFile(_ url: URL, size: Double) throws {
        try MeshTests.binarySTL(MeshTests.boxFacets(size, size, size) + MeshTests.boxFacets(2, 2, 2)).write(to: url)
    }

    static func readElsewhere(_ id: String, date: Double?, by: String? = "mac-other", in url: URL) async throws {
        try await StoreWriter.updateOffMain(storeURL: url, owns: { true }, whoHasIt: { nil }) { b in
            var rows = Shop.rows(b, "printFiles")
            for i in rows.indices {
                guard case .object(var o) = rows[i], o["id"] == .string(id) else { continue }
                o["contentHash"] = .string("read-elsewhere"); o["geometryKey"] = .string("shape-elsewhere")
                o["contentDate"] = date.map(JSONValue.number); o["contentBy"] = by.map(JSONValue.string)
                rows[i] = .object(o)
            }
            b["printFiles"] = .array(rows)
        }
    }

    @Test("two computers on one path: the one whose copy is behind writes nothing, and reads again when its file changes",
          arguments: [1_700_009_000_000.0, nil] as [Double?])
    func behindWritesNothing(date: Double?) async throws {
        try await Self.withLinkedModel { shop, url, _, model in
            let id = try #require(shop.files.first { $0.externalPath == model.standardizedFileURL.path }).id
            #expect(try Self.linkedRows(url).first { $0["id"] == .string(id) }?["contentDate"] == .number(1_700_000_000_000))
            try await Self.readElsewhere(id, date: date, in: url)
            await shop.load(.store(.shipped))
            let at = Shop.bookStamp(url)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "the old copy was written over the newer figures")

            // Nothing remembered, as on a computer that has just been linked.
            LinkedSeen.forget(beside: url)
            try Self.biggerFile(model, size: 20)
            try Self.dated(model, 1_700_000_000)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "never seen here, and not later than the figures")

            // The drive has caught up: another file, later.
            try LinkedScanTests.model(model, size: 30)
            try Self.dated(model, 1_700_020_000)
            await shop.rescanLinkedFolders()
            let now = try #require(try Self.linkedRows(url).first { $0["id"] == .string(id) })
            #expect(now["contentHash"] == .string(try #require(try LibraryImport.contentHash(of: model))))
            #expect(now["contentDate"] == .number(1_700_020_000_000))
        }
    }

    @Test("the only computer: a file that is not the one in the book is read, with nothing remembered or the book gone back",
          arguments: [true, false])
    func onlyComputer(remembered: Bool) async throws {
        try await Self.withLinkedModel { shop, url, _, model in
            let id = try #require(shop.files.first { $0.externalPath == model.standardizedFileURL.path }).id
            let hash = try #require(try LibraryImport.contentHash(of: model))
            // The book from before this was kept: other figures, no date, nobody named.
            try await Self.readElsewhere(id, date: nil, by: nil, in: url)
            if !remembered {
                // The first launch, or a restored backup: a replaced file differs in size.
                LinkedSeen.forget(beside: url)
                try Self.biggerFile(model, size: 30)
            }
            await shop.load(.store(.shipped))
            await shop.rescanLinkedFolders()
            let now = try #require(try Self.linkedRows(url).first { $0["id"] == .string(id) })
            #expect(now["contentHash"] == .string(remembered ? hash : try #require(try LibraryImport.contentHash(of: model))))
            #expect(now["contentBy"] == .string(Shop.linkedReaderId()))
            let at = Shop.bookStamp(url)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "read once, not at every look")
        }
    }

    @Test("a second look a minute later does not drop the first one's files")
    func bothLooksCount() async throws {
        try await Self.withLinkedModel { shop, url, drive, model in
            let was = Shop.linkedOnceMorePause
            Self.linkedWaits(onceMore: .seconds(1))
            defer { Self.linkedWaits(onceMore: was) }
            func seen(_ file: URL) throws -> LinkedRefresh.Seen {
                let path = file.standardizedFileURL.path, s = try #require(Shop.linkedStat(path))
                return .init(path: path, size: s.size, mtimeMs: s.mtimeMs, hash: nil)
            }
            shop.lookOnceMore([try seen(model)], storeURL: url)
            shop.lookOnceMore([try seen(drive.appending(path: "Eggs/egg.stl"))], storeURL: url)
            try LinkedScanTests.model(model, size: 40)
            try Self.dated(model, 1_700_009_900)
            let hash = try #require(try LibraryImport.contentHash(of: model))
            for _ in 0..<150 where try !Self.linkedRows(url).contains(where: { $0["contentHash"] == .string(hash) }) {
                try await Task.sleep(for: .milliseconds(100))
            }
            #expect(try Self.linkedRows(url).contains { $0["contentHash"] == .string(hash) })
        }
    }

    @Test("a file still written after it was read is read again a minute later")
    func lookedAtOnceMore() async throws {
        try await Self.withLinkedModel { shop, url, _, model in
            let was = Shop.linkedOnceMorePause
            Self.linkedWaits(onceMore: .milliseconds(500))
            defer { Self.linkedWaits(onceMore: was) }
            try LinkedScanTests.model(model, size: 30)
            try Self.dated(model, 1_700_009_000)
            await shop.rescanLinkedFolders()
            try LinkedScanTests.model(model, size: 40)
            try Self.dated(model, 1_700_009_900)
            let hash = try #require(try LibraryImport.contentHash(of: model))
            for _ in 0..<100 where try !Self.linkedRows(url).contains(where: { $0["contentHash"] == .string(hash) }) {
                try await Task.sleep(for: .milliseconds(100))
            }
            await shop.linkedOnceMore?.value
            #expect(try Self.linkedRows(url).contains { $0["contentHash"] == .string(hash) })
        }
    }

    @Test("a write that is refused leaves the picture as it was, and the file is read at the next look")
    func refusedKeepsThePicture() async throws {
        try await Self.withLinkedModel { shop, url, drive, model in
            let file = try #require(shop.files.first { $0.externalPath == model.standardizedFileURL.path })
            let roots = try #require(shop.libraryRoots), engine = try #require(shop.engine)
            let picture = Shop.vaultFolder(file.id, roots: roots).appending(path: try #require(file.thumbFile))
            try Data("the old picture".utf8).write(to: picture)
            try LinkedScanTests.model(model, size: 30)
            try Self.dated(model, 1_700_009_000)
            let stop = ScanStop()
            let walked = Shop.linkedWalk([drive], skippingAll: roots.roots, known: Set(shop.files.compactMap(\.externalPath)),
                                         settings: shop.settingsDict, knownNameSizes: LibraryImport.nameSizes(of: shop.files),
                                         isOnline: { _ in false }, stop: stop)
            let got = await shop.refreshLinked(walked, storeURL: url, engine: engine, owns: { false }, whoHasIt: { "another app" }, stop: stop)
            #expect(got.changed == 0)
            #expect(try Data(contentsOf: picture) == Data("the old picture".utf8))
            await shop.rescanLinkedFolders()
            #expect(try Data(contentsOf: picture) != Data("the old picture".utf8))
        }
    }

    @Test("what this Mac saw is under its own name, and goes at sign-out and restore")
    func seenIsThisMacs() throws {
        #expect(LinkedSeen.fileName("mac-a") != LinkedSeen.fileName("mac-b"))
        // One preference on two machines (Migration Assistant): two readers. And it says nothing of the hardware.
        #expect(!Shop.hardwareId.isEmpty)
        #expect(Shop.linkedReaderId("mac-a", hardware: "H1") == Shop.linkedReaderId("mac-a", hardware: "H1"))
        #expect(Shop.linkedReaderId("mac-a", hardware: "H1") != Shop.linkedReaderId("mac-a", hardware: "H2"))
        #expect(Shop.linkedReaderId("mac-a", hardware: "H1") != Shop.linkedReaderId("mac-b", hardware: "H1"))
        #expect(Shop.linkedReaderId("mac-a", hardware: "") == "mac-a")
        #expect(Shop.linkedReaderId("mac-a", hardware: "H1", salt: "s1") != Shop.linkedReaderId("mac-a", hardware: "H1", salt: "s2"))
        let suite = "khayt-salt-\(UUID().uuidString)", defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let salt = Shop.linkedReaderSalt(defaults)
        #expect(salt.count == 64 && Shop.linkedReaderSalt(defaults) == salt, "made once")
        #expect(!Shop.linkedReaderId().contains(Shop.hardwareId.prefix(8).lowercased()))
        let folder = FileManager.default.temporaryDirectory.appending(path: "khayt-seen-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = folder.appending(path: "khayt-store.json")
        let at = LinkedSeen.url(beside: store), since = LinkedSeen.forgets(at)
        LinkedSeen.write(LinkedSeen(), to: at, since: since)
        #expect(FileManager.default.fileExists(atPath: LinkedSeen.url(beside: store).path))
        let copied = folder.appending(path: LinkedSeen.fileName("mac-old"))
        try Data("{}".utf8).write(to: copied)
        LinkedSeen.forget(beside: store)
        #expect(!FileManager.default.fileExists(atPath: LinkedSeen.url(beside: store).path))
        #expect(!FileManager.default.fileExists(atPath: copied.path), "it holds paths too")
        // A pass that was under way holds what it read before: not written back.
        LinkedSeen.write(LinkedSeen(), to: at, since: since)
        #expect(!FileManager.default.fileExists(atPath: at.path))
        LinkedSeen.write(LinkedSeen(), to: at, since: LinkedSeen.forgets(at))
        #expect(FileManager.default.fileExists(atPath: at.path))
        #expect(try CloudSignOutTests.source("Shop+Cloud.swift").contains("LinkedSeen.forget(beside: build.storeURL)"))
        #expect(try CloudSignOutTests.source("Restore.swift").contains("LinkedSeen.forget(beside: build.storeURL)"))
    }
}

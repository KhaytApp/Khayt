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
        Shop.linkedSettlePause = .milliseconds(60)
        defer { Shop.linkedSettlePause = pause }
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
            Shop.linkedSettlePause = .milliseconds(600)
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
}

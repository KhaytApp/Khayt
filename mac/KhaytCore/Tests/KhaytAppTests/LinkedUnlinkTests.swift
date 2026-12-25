import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Linked folders: a deleted model stays deleted, an unlink takes only its
/// own folder's models and never runs under a scan, and the models a shop
/// made available offline are filled in a batch at a time.
///
/// In the serialised suite of the library timings: these point the app at a
/// temp book through the one global test seam (`PerfBook.install`).
extension LibraryEditPerfTests {

    /// A small book linking every folder in `linked`, with `rows` as its
    /// models and `library` laid into `settings.printLibrary`. `others` go
    /// first in the linked list: another computer's entries.
    static func withLinkedBook(_ linked: [URL], others: [JSONValue] = [], rows: [JSONValue] = [],
                               library: [String: JSONValue] = [:], cloud: JSONValue? = nil, trust: LinkedTrust? = nil,
                               system: LinkedFolderGuard.Folders = .init(exact: ["/"], tree: [], around: []),
                               _ body: (Shop, URL) async throws -> Void) async throws {
        var root = PerfBook.synthesize(models: 0)
        root["printFiles"] = .array(rows)
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = root["settings"] { settings = s }
        var lib = library
        lib["linked"] = .array(others + linked.map { .string($0.standardizedFileURL.path) })
        settings["printLibrary"] = .object(lib)
        if let cloud { settings["cloud"] = cloud }
        root["settings"] = .object(settings)
        let support = try await PerfBook.install(root)
        let spotlight = UserDefaults.standard.object(forKey: Spotlight.defaultsKey)
        UserDefaults.standard.set(false, forKey: Spotlight.defaultsKey)
        // A temporary folder is under /private/var, which the real system
        // list refuses: each test names what it guards (#3394).
        if let trust { try LinkedTrust.write(trust, to: LinkedTrust.url(for: .shipped)) }
        let shop = Shop()
        shop.linkedSystemFolders = system
        shop.linkedIsOnline = { _ in true }
        shop.linkedEvict = { _ in }
        shop.linkedScannedBooks.insert(StoreReader.Build.shipped.rawValue)
        shop.storageScannedBooks.insert(StoreReader.Build.shipped.rawValue)
        do {
            await shop.load(.store(.shipped))
            try await body(shop, StoreReader.Build.shipped.storeURL)
        } catch {
            Issue.record(error)
        }
        await shop.settleLibraryWrites()
        await shop.load(.sample)
        PerfBook.uninstall()
        UserDefaults.standard.set(spotlight, forKey: Spotlight.defaultsKey)
        try? FileManager.default.removeItem(at: support.deletingLastPathComponent())
    }

    static func tempDrive() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "khayt-linked-\(UUID().uuidString)/My Drive")
    }

    static func linkedRow(_ id: String, _ url: URL) -> JSONValue {
        .object(["id": .string(id), "name": .string(id), "externalPath": .string(url.standardizedFileURL.path),
                 "sourceFile": .object(["filename": .string(url.lastPathComponent), "ext": .string("stl")])])
    }

    static func book(_ url: URL) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    static func library(_ url: URL) throws -> [String: JSONValue] {
        guard case .object(let s)? = try book(url)["settings"],
              case .object(let l)? = s["printLibrary"] else { return [:] }
        return l
    }

    static func strings(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { s } else { nil } }
    }

    @Test("a model deleted from a linked folder is not indexed again by the next scan")
    func linkedDeleteStaysDeleted() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let a = drive.appending(path: "Dragons/dragon.stl"), b = drive.appending(path: "Eggs/egg.stl")
        try LinkedScanTests.model(a, size: 10)
        try LinkedScanTests.model(b, size: 12)
        try await Self.withLinkedBook([drive]) { shop, url in
            await shop.rescanLinkedFolders()
            #expect(shop.files.count == 2, "\(shop.libraryMoveProblem ?? "")")
            let dragon = try #require(shop.files.first { $0.externalPath == a.standardizedFileURL.path })
            await shop.deleteLibraryFiles([dragon])
            #expect(shop.files.count == 1)
            #expect(FileManager.default.fileExists(atPath: a.path), "the shop's file is never touched")

            await shop.rescanLinkedFolders()
            let paths = try diskRows(url).compactMap { row -> String? in
                if case .object(let o) = row, case .string(let p)? = o["externalPath"] { p } else { nil }
            }
            #expect(paths == [b.standardizedFileURL.path], "the deleted model came back: \(paths)")
        }
    }

    @Test("unlinking a folder keeps the models of a folder linked inside it, in one write")
    func unlinkKeepsNested() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let prints = drive.appending(path: "Prints")
        let outer = drive.appending(path: "loose.stl"), inner = prints.appending(path: "boat.stl")
        try LinkedScanTests.model(outer)
        try LinkedScanTests.model(inner)
        let forgotten = drive.appending(path: "deleted.stl").standardizedFileURL.path
        let keptForgotten = prints.appending(path: "deleted.stl").standardizedFileURL.path
        try await Self.withLinkedBook([drive, prints],
                                      rows: [Self.linkedRow("PF-outer", outer), Self.linkedRow("PF-inner", inner)],
                                      library: ["notAdopted": .array([.string(forgotten), .string(keptForgotten)])]) { shop, url in
            await shop.unlinkFolder(drive.standardizedFileURL.path)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(try diskIds(url) == ["PF-inner"], "the nested folder's model went with its parent")
            let lib = try Self.library(url)
            #expect(Self.strings(lib["linked"]) == [prints.standardizedFileURL.path])
            #expect(Self.strings(lib["notAdopted"]) == [keptForgotten],
                    "linking the folder again should index what is there")
            #expect(FileManager.default.fileExists(atPath: outer.path), "the shop's file is never touched")
        }
        // The list, the records and the ledger are one write: a second one
        // refused left the folder unlinked with its records still in the book.
        let source = try LockRound3Tests.source("LinkedFolders.swift")
        let start = try #require(source.range(of: "func unlinkFolder("))
        let end = try #require(source.range(of: "nonisolated static func unlink(", range: start.upperBound..<source.endIndex))
        let body = source[start.lowerBound..<end.lowerBound]
        #expect(body.components(separatedBy: "StoreWriter.").count - 1 == 1)
        #expect(!body.contains("writeLinked("))
    }

    /// The `"key":value` pairs of the linked-list entry holding `needle`, as
    /// the book on disk spells each one. A set, because the Mac's writer has
    /// never kept an object's key order — for any object in the book
    /// (`JSONValue.encode`) — so a pair's bytes are what can be kept.
    static func rawEntry(_ url: URL, _ needle: String) throws -> Set<String>? {
        let text = try String(contentsOf: url, encoding: .utf8)
        guard let at = text.range(of: needle),
              let open = text[..<at.lowerBound].lastIndex(of: "{"),
              let close = text[at.upperBound...].firstIndex(of: "}") else { return nil }
        // A flat entry: no commas inside its values.
        return Set(text[text.index(after: open)..<close].components(separatedBy: ","))
    }

    /// Parity item 7: the desktop links folders into the same book. Before,
    /// the Mac rewrote the list as its own paths, so its next link or unlink
    /// erased the desktop's entries in a shared book.
    @Test("a desktop's linked folder, and a shape this Mac does not know, survive a Mac link and unlink as they were")
    func desktopEntrySurvives() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        try LinkedScanTests.model(drive.appending(path: "a.stl"))
        let desk: JSONValue = .object(["path": .string("C:\\Prints"), "computer": .string("pc-9f8e7d6c5b4a3f2e"),
                                       "label": .string("Workshop PC")])
        let unknown: JSONValue = .object(["folder": .string("/x"), "v": .number(9)])
        try await Self.withLinkedBook([], others: [desk, unknown]) { shop, url in
            let before = try #require(try Self.rawEntry(url, "pc-9f8e7d6c5b4a3f2e"))
            #expect(before.count == 3, "\(before)")
            #expect(shop.linkedFolders.isEmpty, "another computer's folder is not this Mac's")

            await shop.linkFolder(drive)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            let path = drive.standardizedFileURL.path
            #expect(shop.linkedFolders == [path])
            guard case .array(let linked)? = try Self.library(url)["linked"] else { Issue.record("no list"); return }
            #expect(Array(linked.prefix(2)) == [desk, unknown], "kept, in place")
            #expect(linked.count == 3)
            if case .object(let mine)? = linked.last {
                #expect(mine["path"] == .string(path))
                #expect(mine["computer"] == .string(Shop.linkedComputerId()))
            } else { Issue.record("the Mac's entry is not an object") }
            #expect(try Self.rawEntry(url, "pc-9f8e7d6c5b4a3f2e") == before, "every key and value, byte for byte")

            await shop.unlinkFolder(path)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(shop.linkedFolders.isEmpty)
            #expect(try Self.library(url)["linked"] == .array([desk, unknown]))
            #expect(try Self.rawEntry(url, "pc-9f8e7d6c5b4a3f2e") == before, "every key and value, byte for byte")
        }
    }

    @Test("this Mac's linking id is its own, kept outside the book")
    func computerId() throws {
        let defaults = try #require(UserDefaults(suiteName: "khayt-linked-id-\(UUID().uuidString)"))
        let id = Shop.linkedComputerId(defaults)
        #expect(id.hasPrefix("mac-") && id.count == 20, "\(id)")
        #expect(Shop.linkedComputerId(defaults) == id, "made once")
        defaults.set("not an id!", forKey: Shop.linkedComputerKey)
        #expect(Shop.linkedComputerId(defaults) != "not an id!")
        let source = try LockRound3Tests.source("LinkedFolders.swift")
        #expect(!source.contains("root[\"linkedComputer"), "the id is never written into the book")
    }

    @Test("an unlink does nothing while a scan runs, and its button waits for the scan")
    func unlinkWaitsForTheScan() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let model = drive.appending(path: "a.stl")
        try LinkedScanTests.model(model)
        try await Self.withLinkedBook([drive], rows: [Self.linkedRow("PF-a", model)]) { shop, url async throws in
            shop.libraryMoveBusy = true
            await shop.unlinkFolder(drive.standardizedFileURL.path)
            shop.libraryMoveBusy = false
            #expect(shop.libraryMoveProblem == shop.words.callIt("mac.linked_unlink_busy"), "refused in silence")
            #expect(try diskIds(url) == ["PF-a"])
            #expect(Self.strings(try Self.library(url)["linked"]) == [drive.standardizedFileURL.path])
        }
        // And it holds the flag itself while it writes, so a Rescan waits.
        let linked = try LockRound3Tests.source("LinkedFolders.swift")
        let start = try #require(linked.range(of: "func unlinkFolder("))
        #expect(linked[start.upperBound...].prefix(1200).contains("libraryMoveBusy = true"))
        let settings = try LockRound3Tests.source("LibraryLocationSettings.swift")
        let at = try #require(settings.range(of: "{ unlinking = path }"))
        #expect(settings[at.upperBound...].prefix(200).contains(".disabled(shop.libraryMoveBusy)"))
    }

    /// One write per model was the whole book again for each one a shop made
    /// available offline: the number of writes must not grow with the models.
    @Test("models now on this Mac are filled in a batch, not one write each")
    func fillNowLocalBatches() async throws {
        func writes(models: Int) async throws -> Int {
            let drive = Self.tempDrive()
            defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
            var rows: [JSONValue] = []
            for i in 0..<models {
                let url = drive.appending(path: "m\(i).stl")
                try LinkedScanTests.model(url, size: Double(10 + i))
                rows.append(LibraryEditPerfTests.onlineRow("PF-\(i)", url))
            }
            final class Count: @unchecked Sendable { let lock = NSLock(); var n = 0 }
            let count = Count()
            var asked = 0
            try await Self.withLinkedBook([drive], rows: rows) { shop, url in
                shop.linkedIsOnline = { _ in false }
                let engine = try #require(shop.engine)
                await shop.fillNowLocal(storeURL: url, engine: engine,
                                        owns: { count.lock.withLock { count.n += 1 }; return true },
                                        whoHasIt: { nil }, stop: nil)
                let filled = try diskRows(url).filter {
                    if case .object(let o) = $0 { o["indexedOnline"] == nil } else { false }
                }
                #expect(filled.count == models, "every model now here is filled in")
                asked = count.lock.withLock { count.n }
            }
            return asked
        }
        let one = try await writes(models: 1)
        let five = try await writes(models: 5)
        #expect(one > 0)
        #expect(five == one, "one model asked the book \(one) time(s), five asked \(five)")
    }

    /// Signed out for now: what is written here is still sent later.
    static let pausedShop: JSONValue = .object(["shopId": .string("s-1"), "enabled": .bool(false)])

    static func tombstones(_ url: URL) throws -> [String] {
        Shop.rows(try book(url), "tombstones").compactMap {
            if case .object(let o) = $0, case .string(let id)? = o["id"] { id } else { nil }
        }
    }

    /// Another computer may link the same place, and no book says so (settings never sync).
    @Test("in a shop that syncs, an unlink keeps every model of the folder in the book, only hides them here, and Show again brings them back")
    func unlinkKeepsInAShopThatSyncs() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let a = drive.appending(path: "a.stl"), b = drive.appending(path: "b.stl")
        try LinkedScanTests.model(a)
        try LinkedScanTests.model(b)
        try await Self.withLinkedBook([drive], rows: [Self.linkedRow("PF-a", a), Self.linkedRow("PF-b", b)],
                                      cloud: Self.pausedShop) { shop, url async throws in
            await shop.unlinkFolder(drive.standardizedFileURL.path)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(shop.linkedFolders.isEmpty)
            #expect(Set(try diskIds(url)) == ["PF-a", "PF-b"])
            #expect(shop.files.isEmpty)
            #expect(Set(shop.hiddenModels.keys) == ["PF-a", "PF-b"])
            #expect(try Self.tombstones(url).isEmpty)
            #expect(shop.libraryMoveNote == shop.words.callIt("plib.linked_unlinked_stay", ["n": .number(2)]))
            let mine: JSONValue = .object(["computer": .string(Shop.linkedComputerId()), "ids": .array([.string("PF-a"), .string("PF-b")])])
            #expect(try Self.library(url)["forgottenHere"] == .array([mine]))
            await shop.showHiddenModels()
            #expect(Set(shop.files.map(\.id)) == ["PF-a", "PF-b"])
            #expect(shop.hiddenModels.isEmpty)
            #expect(try Self.library(url)["forgottenHere"] == .array([]))
        }
    }

    @Test("another computer's hidden models show here, and its row stays through a delete and Show again")
    func hiddenOnAnotherComputer() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let a = drive.appending(path: "a.stl"), b = drive.appending(path: "b.stl")
        try LinkedScanTests.model(a, size: 10)
        try LinkedScanTests.model(b, size: 12)
        let theirs: JSONValue = .object(["computer": .string("pc-1"), "ids": .array([.string("PF-a")])])
        try await Self.withLinkedBook([drive], rows: [Self.linkedRow("PF-a", a), Self.linkedRow("PF-b", b)],
                                      library: ["forgottenHere": .array([theirs])], cloud: Self.pausedShop) { shop, url in
            #expect(Set(shop.files.map(\.id)) == ["PF-a", "PF-b"])
            await shop.deleteLibraryFiles([try #require(shop.files.first { $0.id == "PF-b" })])
            #expect(shop.files.map(\.id) == ["PF-a"])
            guard case .array(let rows)? = try Self.library(url)["forgottenHere"] else { Issue.record("no list"); return }
            #expect(rows.count == 2 && rows.first == theirs)
            await shop.showHiddenModels()
            #expect(shop.files.count == 2)
            #expect(try Self.library(url)["forgottenHere"] == .array([theirs]))
        }
    }

    @Test("in a shop that syncs, a deleted linked model only leaves this Mac, and is back when its folder is linked again")
    func deleteForgetsInAShopThatSyncs() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let a = drive.appending(path: "a.stl"), b = drive.appending(path: "b.stl")
        try LinkedScanTests.model(a, size: 10)
        try LinkedScanTests.model(b, size: 12)
        try await Self.withLinkedBook([drive], rows: [Self.linkedRow("PF-a", a), Self.linkedRow("PF-b", b)],
                                      cloud: Self.pausedShop) { shop, url async throws in
            await shop.deleteLibraryFiles([try #require(shop.files.first { $0.id == "PF-a" })])
            #expect(shop.files.map(\.id) == ["PF-b"])
            #expect(Set(try diskIds(url)) == ["PF-a", "PF-b"], "the record stays for the other computers")
            #expect(try Self.tombstones(url).isEmpty)
            #expect(shop.importNote == shop.words.callIt("mac.lib_forgotten_here", ["n": .number(1)]))
            // A part that names it still finds it; the library's own lookup does not.
            #expect(shop.libraryFile(id: "PF-a") == nil)
            #expect(shop.namedModel(id: "PF-a")?.id == "PF-a")
            #expect(shop.namedModel(id: "PF-b")?.id == "PF-b")
            #expect(shop.namedModel(id: "PF-none") == nil)

            // Neither a reload nor a scan brings it back, nor adds it a second time.
            await shop.load(.store(.shipped))
            await shop.rescanLinkedFolders()
            #expect(shop.files.map(\.id) == ["PF-b"])
            #expect(shop.namedModel(id: "PF-a")?.id == "PF-a")
            #expect(try diskIds(url).count == 2)

            // An unlink doesn't show it again either; linking the folder does.
            let path = drive.standardizedFileURL.path
            await shop.unlinkFolder(path)
            #expect(shop.files.isEmpty)
            #expect(shop.libraryMoveNote == shop.words.callIt("plib.linked_unlinked_stay", ["n": .number(1)]))
            await shop.linkFolder(drive)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(Set(shop.files.map(\.id)) == ["PF-a", "PF-b"])
            #expect(try diskIds(url).count == 2, "the same records, not new ones")
        }
    }

    @Test("a model in Khayt's own folder is still deleted in a shop that syncs, and a linked copy is not merged away")
    func ownModelsStillGo() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        let a = drive.appending(path: "a.stl")
        try LinkedScanTests.model(a)
        let own: JSONValue = .object(["id": .string("PF-own"), "name": .string("own"),
                                      "sourceFile": .object(["filename": .string("own.stl"), "ext": .string("stl")])])
        try await Self.withLinkedBook([drive], rows: [own, Self.linkedRow("PF-a", a)], cloud: Self.pausedShop) { shop, url in
            let no = await shop.mergeDuplicates(keep: "PF-own", delete: ["PF-a"], confirmedOutside: true)
            #expect(no?.code == "linked_shared")
            await shop.deleteLibraryFiles(shop.files)
            let left = try diskIds(url)
            #expect(left == ["PF-a"])
            #expect(shop.files.isEmpty)
        }
    }
}

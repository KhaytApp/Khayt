import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The duplicates compare's Apply and Undo through the real `Shop` on a
/// store-backed book (Turki, Dec 3): one locked write relinks every job,
/// quote and product to the kept copy and takes the others out; Undo puts it
/// all back. The model folders are not on disk here, so nothing reaches the
/// Trash (a test must never fill the shop's real Trash); the rule itself is
/// pinned in `test/library-dedupe.test.js`. In `LibraryEditPerfTests`
/// (`@Suite(.serialized)`): a store-backed shop sets the support folder.
extension LibraryEditPerfTests {

    static func dedupeBook() -> [String: JSONValue] {
        func s(_ v: String) -> JSONValue { .string(v) }
        var root = MoveJobTests.book()
        root["printFiles"] = .array([
            .object(["id": s("M-A"), "name": s("Gear_housing_v3.3mf"), "contentHash": s("h1"), "tags": .array([s("gearbox")])]),
            .object(["id": s("M-B"), "name": s("Gear_housing_v3 (1).3mf"), "contentHash": s("h1"),
                     "tags": .array([s("PETG")]), "category": s("Mechanical")]),
        ])
        root["printLog"] = .array([
            .object(["id": s("J1"), "project": s("Bracket"), "status": s("completed"),
                     "parts": .array([.object(["printFileId": s("M-B"), "plate": .number(1)])])]),
            .object(["id": s("Q1"), "project": s("Ask"), "status": s("quote"),
                     "quoteFile": .object(["printFileId": s("M-B")]), "parts": .array([])]),
        ])
        root["products"] = .array([.object(["id": s("P1"), "parts": .array([.object(["printFileId": s("M-B")])])])])
        return root
    }

    @MainActor static func dedupeRead(_ url: URL) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
    }

    @Test("Apply relinks every job, quote and product to the kept copy in one write; Undo puts the book back")
    @MainActor func mergeAndUndo() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            let refused = await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"])
            #expect(refused == nil, Comment(rawValue: "\(String(describing: refused))"))
            var after = try Self.dedupeRead(url)
            // The delete's own tombstone names it, as every delete's does (it
            // is how the delete syncs); nothing ELSE may.
            after["tombstones"] = nil
            let text = String(decoding: try JSONEncoder().encode(JSONValue.object(after)), as: UTF8.self)
            #expect(!text.contains("\"M-B\""), "a reference to the deleted copy was left in the book")
            guard case .array(let models)? = after["printFiles"] else { Issue.record("no models"); return }
            #expect(models.count == 1)
            if case .object(let a)? = models.first {
                #expect(a["tags"] == .array([.string("gearbox"), .string("PETG")]), "tags were not brought across")
                #expect(a["category"] == .string("Mechanical"))
            }
            #expect(shop.lastLibraryMerge?.deleted == ["M-B"])

            #expect(await shop.undoLibraryMerge())
            let back = try Self.dedupeRead(url)
            guard case .array(let restored)? = back["printFiles"] else { Issue.record("no models"); return }
            // The copy comes back — under a NEW id: the write re-mints a record
            // whose id has a tombstone, so it cannot collide with the delete
            // that may already have synced. Found by its name, and every link
            // Undo put back names that new id.
            var backId: String?
            for case .object(let o) in restored where o["name"] == .string("Gear_housing_v3 (1).3mf") {
                if case .string(let id)? = o["id"] { backId = id }
            }
            let copyBack = try #require(backId, "Undo did not bring the deleted copy back")
            #expect(copyBack != "M-A")
            #expect(restored.count == 2)
            guard case .array(let jobs)? = back["printLog"], case .object(let j1)? = jobs.first,
                  case .array(let parts)? = j1["parts"], case .object(let p)? = parts.first else {
                Issue.record("no job"); return
            }
            #expect(p["printFileId"] == .string(copyBack), Comment(rawValue: "Undo did not put the job link back: \(p) in \(j1)"))
            guard case .array(let products)? = back["products"], case .object(let p1)? = products.first,
                  case .array(let pparts)? = p1["parts"], case .object(let pp)? = pparts.first else {
                Issue.record("no product"); return
            }
            #expect(pp["printFileId"] == .string(copyBack), "Undo did not put the product's link back on the copy")
            #expect(shop.lastLibraryMerge == nil)
            await shop.settleLibraryWrites()
        }
    }

    /// Points the merge's Trash at a scratch folder for one test, and back.
    @MainActor static func withScratchTrash(_ body: (URL) async throws -> Void) async throws {
        let trash = FileManager.default.temporaryDirectory.appending(path: "dedupe-trash-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: trash, withIntermediateDirectories: true)
        let real = Shop.mergeTrash
        Shop.mergeTrash = { url in
            let to = trash.appending(path: url.lastPathComponent + "-" + UUID().uuidString)
            try FileManager.default.moveItem(at: url, to: to)
            return to
        }
        defer { Shop.mergeTrash = real; try? FileManager.default.removeItem(at: trash) }
        try await body(trash)
    }

    static func dedupeModel(_ root: [String: JSONValue], _ id: String) -> [String: JSONValue]? {
        guard case .array(let rows)? = root["printFiles"] else { return nil }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return nil
    }

    static func dedupeJob(_ root: [String: JSONValue], _ id: String) -> [String: JSONValue]? {
        guard case .array(let rows)? = root["printLog"] else { return nil }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return nil
    }

    static func firstPartFile(_ job: [String: JSONValue]?) -> JSONValue? {
        guard case .array(let parts)? = job?["parts"], case .object(let p)? = parts.first else { return nil }
        return p["printFileId"]
    }

    @Test("Undo brings the folder back to the RESTORED id's folder: the record and its files agree (#2952 H1)")
    @MainActor func undoFilesFollowNewId() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            try await Self.withScratchTrash { trash in
                let primary = try #require(shop.libraryRoots?.primary)
                let folder = URL(fileURLWithPath: primary).appending(path: LibraryLocation.itemDirName("M-B"))
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try Data("solid b".utf8).write(to: folder.appending(path: "gear.3mf"))

                #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"]) == nil)
                #expect(!FileManager.default.fileExists(atPath: folder.path), "the deleted copy's folder stayed")
                #expect(try FileManager.default.contentsOfDirectory(atPath: trash.path).count == 1)

                #expect(await shop.undoLibraryMerge())
                let back = try Self.dedupeRead(url)
                guard case .array(let rows)? = back["printFiles"] else { Issue.record("no models"); return }
                var newId: String?
                for case .object(let o) in rows where o["name"] == .string("Gear_housing_v3 (1).3mf") {
                    if case .string(let id)? = o["id"] { newId = id }
                }
                let id = try #require(newId)
                #expect(id != "M-B", "restored under the tombstoned id")
                let restored = URL(fileURLWithPath: primary).appending(path: LibraryLocation.itemDirName(id))
                #expect(FileManager.default.fileExists(atPath: restored.appending(path: "gear.3mf").path),
                        "the files are not where the restored record looks for them")
                #expect(LibraryLocation.directory(for: id, roots: shop.libraryRoots?.roots ?? []) != nil)
                #expect(try FileManager.default.contentsOfDirectory(atPath: trash.path).isEmpty)
            }
        }
    }

    @Test("Undo after an edit to a touched record keeps the edit (#2952 H2)")
    @MainActor func undoKeepsLaterEdit() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"]) == nil)
            // Since the merge: J1 is paid; the kept copy gets a tag of its own.
            let build = try #require(shop.source.build)
            try await StoreWriter.updateAsync(build) { root in
                guard case .array(var jobs)? = root["printLog"] else { return }
                for i in jobs.indices {
                    if case .object(var o) = jobs[i], o["id"] == .string("J1") {
                        o["paidAmount"] = .number(500); jobs[i] = .object(o)
                    }
                }
                root["printLog"] = .array(jobs)
                guard case .array(var files)? = root["printFiles"] else { return }
                for i in files.indices {
                    if case .object(var o) = files[i], o["id"] == .string("M-A"), case .array(var tags)? = o["tags"] {
                        tags.append(.string("reviewed")); o["tags"] = .array(tags); files[i] = .object(o)
                    }
                }
                root["printFiles"] = .array(files)
            }
            await shop.load(shop.source)
            #expect(await shop.undoLibraryMerge())
            let back = try Self.dedupeRead(url)
            let j1 = Self.dedupeJob(back, "J1")
            #expect(j1?["paidAmount"] == .number(500), "Undo un-paid a job paid after the merge")
            #expect(Self.firstPartFile(j1) != .string("M-A"), "the job's link did not go back to the copy")
            #expect(Self.dedupeModel(back, "M-A")?["tags"] == .array([.string("gearbox"), .string("reviewed")]),
                    "Undo removed a tag added after the merge, or kept the one it brought")
            #expect(Self.dedupeModel(back, "M-A")?["category"] == nil, "the category the merge brought stayed")
        }
    }

    @Test("Undo is offered for ten minutes only")
    @MainActor func undoExpires() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"]) == nil)
            let bytes = try Data(contentsOf: url)
            #expect(await shop.undoLibraryMerge(now: Date().addingTimeInterval(11 * 60)) == false)
            #expect(shop.lastLibraryMerge == nil)
            #expect(try Data(contentsOf: url) == bytes, "an expired Undo wrote the book")
        }
    }

    @Test("a copy kept outside the library — adopted in place, or a ZIP member — needs the second yes, and its file is never touched (#2952 H3, M5)")
    @MainActor func outsideFilesStay() async throws {
        let primaryFor: (Shop) throws -> URL = { URL(fileURLWithPath: try #require($0.libraryRoots?.primary)) }
        for member in [false, true] {
            var root = Self.dedupeBook()
            try await withPerfBook(root) { shop, _ in
                // Written once the support folder exists, then the book reloaded.
                let primary = try primaryFor(shop)
                let shopFolder = primary.appending(path: "Shop")
                try FileManager.default.createDirectory(at: shopFolder, withIntermediateDirectories: true)
                let file = shopFolder.appending(path: member ? "pack.zip" : "gear.3mf")
                try Data("other models too".utf8).write(to: file)
                root = Self.dedupeBook()
                if case .array(var rows)? = root["printFiles"], case .object(var b) = rows[1] {
                    b["externalPath"] = .string(file.path)
                    if member { b["archiveMember"] = .string("gear.3mf") }
                    rows[1] = .object(b); root["printFiles"] = .array(rows)
                }
                let build = try #require(shop.source.build)
                let next = root
                try await StoreWriter.updateAsync(build) { r in r["printFiles"] = next["printFiles"] }
                await shop.load(shop.source)
                let url = build.storeURL

                try await Self.withScratchTrash { trash in
                    let bytes = try Data(contentsOf: url)
                    let no = await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"])
                    #expect(no?.code == "outside_needs_confirm")
                    #expect(try Data(contentsOf: url) == bytes, "merged without the second yes")

                    #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"], confirmedOutside: true) == nil)
                    #expect(FileManager.default.fileExists(atPath: file.path), "a file kept outside the library was moved")
                    #expect(try FileManager.default.contentsOfDirectory(atPath: trash.path).isEmpty)
                    let after = try Self.dedupeRead(url)
                    #expect(Self.dedupeModel(after, "M-B") == nil)
                    let notAdopted = String(decoding: try JSONEncoder().encode(after["settings"] ?? .null), as: UTF8.self)
                    #expect(notAdopted.contains("notAdopted"), "the next scan would take the file in again")

                    #expect(await shop.undoLibraryMerge())
                    let back = try Self.dedupeRead(url)
                    var listed: [JSONValue] = []
                    if case .object(let s)? = back["settings"], case .object(let l)? = s["printLibrary"],
                       case .array(let a)? = l["notAdopted"] { listed = a }
                    #expect(listed.isEmpty, "Undo left the restored copy's file on the never-adopt list")
                }
            }
        }
    }

    @Test("an owed online-delete list an earlier build left is dropped, and nothing is deleted (#2952 review)")
    @MainActor func owedListDropped() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, _ in
            let build = try #require(shop.source.build)
            let key = "library.dedupeOnlineOwed." + build.storeURL.path
            defer { UserDefaults.standard.removeObject(forKey: key) }
            let owed = [Shop.OwedOnlineDelete(id: "M-old", keys: ["bucket:print-files/M-old/x.3mf"], markerBuckets: [:])]
            UserDefaults.standard.set(try JSONEncoder().encode(owed), forKey: key)
            #expect(shop.owedOnlineDeletes() == owed)
            shop.dropOwedOnlineDeletes()
            #expect(shop.owedOnlineDeletes().isEmpty)
        }
    }

    /// #2952 review, blocker 1: Undo pressed twice made a phantom second copy
    /// and took the kept copy's count down twice.
    @Test("Undo runs once: a second press changes nothing")
    @MainActor func undoOnce() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"]) == nil)
            let merge = try #require(shop.lastLibraryMerge)
            #expect(merge.book == shop.source.build?.storeURL.path)
            #expect(await shop.undoLibraryMerge())
            let once = try Self.dedupeRead(url)
            #expect(await shop.undoLibraryMerge() == false, "the journal was still there to replay")
            // Replayed by hand (a second device's journal, say): the rule itself refuses.
            shop.lastLibraryMerge = merge
            #expect(await shop.undoLibraryMerge() == false)
            #expect(try Self.dedupeRead(url)["printFiles"] == once["printFiles"], "a second Undo changed the book")
            await shop.settleLibraryWrites()
        }
    }

    /// #2952 review, blocker 2: Undo was not bound to its book.
    @Test("Undo made in one book is refused in another, and writes nothing")
    @MainActor func undoBoundToItsBook() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"]) == nil)
            let merge = try #require(shop.lastLibraryMerge)
            let bytes = try Data(contentsOf: url)
            shop.lastLibraryMerge = LibraryMerge(book: "/elsewhere/khayt-store.json", keepId: merge.keepId, deleted: merge.deleted,
                                                 applied: merge.applied, trashed: merge.trashed, notAdopted: merge.notAdopted,
                                                 leftBehind: merge.leftBehind, at: merge.at)
            #expect(await shop.undoLibraryMerge() == false)
            #expect(try Data(contentsOf: url) == bytes, "another book's Undo wrote into this one")
            #expect(shop.lastLibraryMerge == nil)
            await shop.settleLibraryWrites()
        }
    }

    @Test("a copy in the Vault is refused, and nothing is written (#2952 H4)")
    @MainActor func vaultRefused() async throws {
        var root = Self.dedupeBook()
        if case .array(var rows)? = root["printFiles"], case .object(var b) = rows[1] {
            b["vaultFileId"] = .string("v-1"); rows[1] = .object(b); root["printFiles"] = .array(rows)
        }
        try await withPerfBook(root) { shop, url in
            let bytes = try Data(contentsOf: url)
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-B"])?.code == "vault_listing")
            #expect(try Data(contentsOf: url) == bytes)
        }
    }

    @Test("the rule's refusals reach the caller and write nothing: the last copy, and a copy the book lacks")
    @MainActor func mergeRefusals() async throws {
        try await withPerfBook(Self.dedupeBook()) { shop, url in
            let bytes = try Data(contentsOf: url)
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-A"])?.code == "keep_is_deleted")
            #expect(await shop.mergeDuplicates(keep: "M-A", delete: ["M-Z"])?.code == "delete_missing")
            #expect(try Data(contentsOf: url) == bytes, "a refused merge wrote the book")
            await shop.settleLibraryWrites()
        }
    }
}

import Foundation
import SwiftUI
import AppKit
import Testing
import KhaytCore
@testable import KhaytApp

/// The parts of one print, asked before anything is written (Turki, Dec 4;
/// Figma p36). The rule's own cases are `test/import-grouping.test.js`;
/// these are the Mac's: what each answer routes to, and a whole import.
extension LibraryEditPerfTests {

    static func review(_ plan: ImportPlanner.Plan, choices: [String: String] = [:]) -> ImportReview {
        ImportReview(plan: plan, base: URL(fileURLWithPath: "/tmp"), folder: "Downloads", fileCount: 9,
                     rememberKey: "k", choices: choices, names: [:])
    }

    @Test("routes: sure combines, unsure stays separate, an answer and a collection both turn it")
    @MainActor func routes() async throws {
        let plan = ImportPlanner.plan([
            .init(path: "Charmander/STLs/Charmander_head.stl", size: 1), .init(path: "Charmander/STLs/Charmander_tail.stl", size: 1),
            .init(path: "Keychain Pack/falcon.stl", size: 1), .init(path: "Keychain Pack/camel.stl", size: 1),
            .init(path: "City/A/A_body.stl", size: 1), .init(path: "City/B/B_body.stl", size: 1),
        ])
        let r = Self.review(plan)
        let routes = Shop.importRoutes(r)
        let combined = routes.compactMap { if case .combined(_, let name, let files, _, _, _, _, _) = $0 { return (name, files.count) }; return nil }
        #expect(combined.map(\.0).contains("Charmander"))
        // The pack is unsure: its two files go one model each, filed under its name.
        let separate = routes.compactMap { if case .separate(let f, let g, _, _, _) = $0 { return (f, g) }; return nil }
        #expect(separate.contains { $0.0.contains("Keychain Pack/falcon.stl") && $0.1 == "Keychain Pack" })
        let today = routes.compactMap { if case .asToday(let p, let g, _) = $0 { return (p, g) }; return nil }
        // The collection's prints are filed under it.
        #expect(today.contains { $0.0 == "City/A/A_body.stl" && $0.1 == "City" })
        #expect(r.modelCount == 1 + 2 + 2)

        // The shop combines the pack, and keeps the collection separate.
        let pack = try #require(plan.groups.first { $0.unit == "Keychain Pack" })
        let answered = Self.review(plan, choices: [pack.key: "combine", ImportReview.collectionKey("City"): "separate"])
        #expect(answered.modelCount == 1 + 1 + 2)
        let again = Shop.importRoutes(answered)
        #expect(again.contains { if case .combined(_, "Keychain Pack", let f, _, _, _, _, _) = $0 { return f.count == 2 }; return false })
        #expect(again.contains { if case .asToday("City/A/A_body.stl", nil, _) = $0 { return true }; return false })
    }

    @Test("a whole import: the sheet asks, Import makes ONE model of the parts, with its picture and notes")
    @MainActor func wholeImport() async throws {
        let downloads = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Downloads")
        let stls = downloads.appending(path: "Life Size Charmander/STLs")
        try FileManager.default.createDirectory(at: stls, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: downloads.deletingLastPathComponent()) }
        for (n, s) in [("Charmander_head.stl", 10.0), ("Charmander_tail.stl", 12.0), ("Charmander_leg_cut.stl", 14.0)] {
            _ = try AddManyTests.stl(stls, n, size: s)
        }
        let renders = downloads.appending(path: "Life Size Charmander/Renders")
        try FileManager.default.createDirectory(at: renders, withIntermediateDirectories: true)
        try MakerRunAppTests.png(8, 8).write(to: renders.appending(path: "front.png"))
        try Data("Updated the tail.".utf8).write(to: downloads.appending(path: "Life Size Charmander/We updated the STLs.txt"))
        try Data(repeating: 0x25, count: 20_000).write(to: downloads.appending(path: "Life Size Charmander/Guide.pdf"))
        let chosen = downloads.appending(path: "Life Size Charmander")

        let defaults = UserDefaults.standard
        let saved = defaults.dictionary(forKey: Shop.importChoicesKey)
        defer { defaults.set(saved, forKey: Shop.importChoicesKey) }

        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([chosen], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            let asked = try #require(shop.pendingImportReview, "the review sheet never came up")
            #expect(asked.modelCount == 1)
            #expect(asked.plan.groups.first?.name == "Life Size Charmander")
            shop.answerImportReview(asked)
            await run.value

            let rows = try diskRows(url)
            #expect(rows.count == 1, "one model, not three: \(rows.count)")
            guard case .object(let rec)? = rows.first else { Issue.record("no record"); return }
            #expect(rec["name"] == .string("Life Size Charmander"))
            if case .array(let files)? = rec["files"] { #expect(files.count == 3) } else { Issue.record("no files[]") }
            if case .string(let photo)? = rec["userPhoto"] { #expect(photo.hasPrefix("data:image/")) } else { Issue.record("no picture") }
            if case .string(let notes)? = rec["testedNotes"] {
                #expect(notes.contains("We updated the STLs.txt") && notes.contains("Updated the tail."))
            } else { Issue.record("no notes") }
            #expect(rec["importedFrom"] == .string("Life Size Charmander"))
            // Kept: the originals are where they were.
            #expect(FileManager.default.fileExists(atPath: stls.appending(path: "Charmander_tail.stl").path))
            // And the answer is remembered for this folder.
            #expect(defaults.dictionary(forKey: Shop.importChoicesKey)?[asked.rememberKey] != nil)
        }
    }

    @Test("Cancel on the review adds nothing")
    @MainActor func cancelAddsNothing() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Gojo")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        for n in ["Gojo_head.stl", "Gojo_body.stl"] { _ = try AddManyTests.stl(root, n) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([root], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            #expect(shop.pendingImportReview != nil)
            shop.answerImportReview(nil)
            await run.value
            #expect(try diskRows(url).isEmpty)
            #expect(shop.importNote == shop.words.callIt("mac.ir_cancelled"))
        }
    }

    // MARK: - #3016 review: Stop, failures, duplicates, counts, a big plan

    /// A folder of three Charmander parts under a fresh Downloads.
    static func charmander() throws -> (folder: URL, parts: [URL], cleanup: URL) {
        let downloads = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Downloads")
        let stls = downloads.appending(path: "Charmander")
        try FileManager.default.createDirectory(at: stls, withIntermediateDirectories: true)
        var parts: [URL] = []
        for (n, sz) in [("Charmander_head.stl", 10.0), ("Charmander_tail.stl", 12.0), ("Charmander_leg.stl", 14.0)] {
            parts.append(try AddManyTests.stl(stls, n, size: sz))
        }
        return (stls, parts, downloads.deletingLastPathComponent())
    }

    static func vaultFolders(_ shop: Shop) -> Set<String> {
        guard let root = shop.libraryRoots?.primary else { return [] }
        return Set((try? FileManager.default.contentsOfDirectory(atPath: root)) ?? [])
    }

    @Test("Stop pressed while the sheet is up: nothing is written")
    @MainActor func stopAtTheSheet() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([c.folder], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            let asked = try #require(shop.pendingImportReview)
            shop.importCancelled = true          // Stop, from the banner
            shop.answerImportReview(asked)
            await run.value
            #expect(try diskRows(url).isEmpty, "Stop was ignored: the sheet's answer was imported")
            #expect(shop.importNote == shop.words.callIt("mac.ir_stopped_none"))
        }
    }

    @Test("Stop pressed just after Import: caught before anything is written")
    @MainActor func stopAfterImport() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([c.folder], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            shop.answerImportReview(try #require(shop.pendingImportReview))
            shop.importCancelled = true
            await run.value
            #expect(try diskRows(url).isEmpty)
            #expect(shop.importNote == shop.words.callIt("mac.ir_stopped_none"))
        }
    }

    @Test("Stop during the combined writes: the print under way finishes, the next is not written, the note says so")
    @MainActor func stopDuringCombined() async throws {
        // Two prints in one collection, each in parts: two combined groups.
        let downloads = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Downloads")
        defer { try? FileManager.default.removeItem(at: downloads.deletingLastPathComponent()) }
        let city = downloads.appending(path: "City")
        for name in ["Tower", "Bridge"] {
            let dir = city.appending(path: name)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            _ = try AddManyTests.stl(dir, name + "_body.stl", size: 10)
            _ = try AddManyTests.stl(dir, name + "_top.stl", size: 12)
        }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([city], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            let asked = try #require(shop.pendingImportReview)
            #expect(Shop.importRoutes(asked).filter { if case .combined = $0 { return true }; return false }.count == 2)
            shop.answerImportReview(asked)
            // The banner shows the first group: its Stop check has passed.
            for _ in 0..<4000 where shop.importProgress == nil { try await Task.sleep(for: .milliseconds(1)) }
            #expect(shop.importProgress?.done == 0)
            shop.importCancelled = true
            await run.value
            #expect(try diskRows(url).count == 1, "the group after Stop was written (or the one under way was lost)")
            #expect(shop.importNote?.contains(shop.words.callIt("mac.ir_stopped_rest")) == true,
                    Comment(rawValue: shop.importNote ?? "nil"))
            #expect(shop.lastImportedIds.count == 1)
        }
    }

    @Test("a part that will not copy fails the whole group: no record, no folder, the reason said")
    @MainActor func copyFailureFailsTheGroup() async throws {
        let c = try Self.charmander()
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: c.parts[1].path)
            try? FileManager.default.removeItem(at: c.cleanup)
        }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let before = Self.vaultFolders(shop)
            try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: c.parts[1].path)
            do {
                _ = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                  unit: "Charmander", keepOriginal: false,
                                                  knownHashes: [], nameOfExisting: { _ in nil })
                Issue.record("a group with a part that would not copy was written")
            } catch {
                #expect("\(error)".contains("Charmander_tail.stl"), "the failure does not name the part: \(error)")
            }
            #expect(try diskRows(url).isEmpty)
            #expect(Self.vaultFolders(shop) == before, "the vault folder and its copies were left behind")
            for p in c.parts { #expect(FileManager.default.fileExists(atPath: p.path), "an original was moved: \(p.lastPathComponent)") }
        }
    }

    @Test("a store write that fails, in MOVE mode: nothing left half-made, no original moved")
    @MainActor func writeFailureRollsBack() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let before = Self.vaultFolders(shop)
            _ = try Self.stealBook(url)          // another app has the book: the write is refused
            do {
                _ = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                  unit: "Charmander", keepOriginal: false,
                                                  knownHashes: [], nameOfExisting: { _ in nil })
                Issue.record("a refused write returned a model")
            } catch {}
            #expect(try diskRows(url).isEmpty)
            #expect(Self.vaultFolders(shop) == before, "the copied parts were orphaned in the vault")
            for p in c.parts { #expect(FileManager.default.fileExists(atPath: p.path), "an original was consumed: \(p.lastPathComponent)") }
        }
    }

    @Test("move mode: one record with every part; an original goes only once its copy is recorded")
    @MainActor func moveMode() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let outcome = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                        unit: "Charmander", keepOriginal: false,
                                                        knownHashes: [], nameOfExisting: { _ in nil })
            guard case .made(let id, let trashed, _, _) = outcome else { Issue.record("not made: \(outcome)"); return }
            let rows = try diskRows(url)
            #expect(rows.count == 1)
            if case .object(let rec)? = rows.first, case .array(let files)? = rec["files"] {
                #expect(files.count == 3 && rec["id"] == .string(id))
            } else { Issue.record("no files[]") }
            // What the Trash took is gone from Downloads; what it did not take is still there.
            for p in c.parts {
                #expect(FileManager.default.fileExists(atPath: p.path) == !trashed.contains(p), Comment(rawValue: p.lastPathComponent))
            }
        }
    }

    @Test("the same folder imported again is a duplicate, not a second model, and its originals are kept")
    @MainActor func reimportIsADuplicate() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            _ = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                              unit: "Charmander", keepOriginal: true,
                                              knownHashes: [], nameOfExisting: { _ in nil })
            await shop.load(shop.source)
            let known = shop.libraryHashes()
            #expect(!known.isEmpty)
            let again = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                      unit: "Charmander", keepOriginal: false,
                                                      knownHashes: known, nameOfExisting: { _ in "Charmander" })
            guard case .duplicate = again else { Issue.record("not a duplicate: \(again)"); return }
            #expect(try diskRows(url).count == 1)
            for p in c.parts { #expect(FileManager.default.fileExists(atPath: p.path), "a duplicate consumed an original") }
        }
    }

    @Test("a combined model is counted in the note and handed to the backup")
    @MainActor func combinedCountedAndBackedUp() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([c.folder], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            shop.answerImportReview(try #require(shop.pendingImportReview))
            await run.value
            let rows = try diskRows(url)
            guard case .object(let rec)? = rows.first, case .string(let id)? = rec["id"] else { Issue.record("no record"); return }
            #expect(shop.lastImportedIds == [id], "the combined model was not handed to the backup")
            let said = shop.words.callIt("mac.import_done_kept", ["moved": .number(1), "duplicates": .number(0), "failed": .number(0)])
            #expect(shop.importNote?.hasPrefix(said) == true, "the note did not count it: \(shop.importNote ?? "nil")")
        }
    }

    @Test("a big plan: the sheet's lists are worked out once, fast")
    @MainActor func bigPlanSheet() throws {
        var files: [ImportPlanner.File] = []
        for i in 0..<1500 { for p in ["head", "body"] { files.append(.init(path: "Big/Model\(i)/Model\(i)_\(p).stl", size: 1)) } }
        let plan = ImportPlanner.plan(files)
        let review = Self.review(plan)
        let clock = ContinuousClock()
        let took = clock.measure { _ = ImportReviewSheet.Layout(review) }
        #expect(took < .milliseconds(500), "laying out \(plan.groups.count) groups took \(took)")
        // Rendered: lazily, so the first frame does not build 1,500 cards.
        let shop = Shop()
        let host = NSHostingView(rootView: ImportReviewSheet(shop: shop, review: review))
        host.frame = NSRect(x: 0, y: 0, width: 600, height: 700)
        let drew = clock.measure { host.layoutSubtreeIfNeeded() }
        #expect(drew < .seconds(3), "the sheet took \(drew) to lay out \(plan.groups.count) groups")
    }

    @Test("remembered answers: the oldest go first, never the one just saved")
    @MainActor func rememberedByAge() throws {
        let suite = "ir.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let shop = Shop()
        let plan = ImportPlanner.plan([.init(path: "A/a_head.stl", size: 1), .init(path: "A/a_body.stl", size: 1)])
        for i in 0..<Shop.importChoicesKept {
            let r = ImportReview(plan: plan, base: URL(fileURLWithPath: "/tmp"), folder: "x", fileCount: 2,
                                 rememberKey: "k\(i)", choices: [:], names: [:])
            shop.rememberImportChoices(r, defaults: defaults, now: Date(timeIntervalSince1970: Double(1000 + i)))
        }
        // "0000" sorts first by name, and is the NEWEST: it must stay.
        let newest = ImportReview(plan: plan, base: URL(fileURLWithPath: "/tmp"), folder: "x", fileCount: 2,
                                  rememberKey: "0000", choices: ["g": "combine"], names: [:])
        shop.rememberImportChoices(newest, defaults: defaults, now: Date(timeIntervalSince1970: 9999))
        #expect(shop.rememberedImportChoices("0000", defaults: defaults) == ["g": "combine"])
        #expect(shop.rememberedImportChoices("k0", defaults: defaults).isEmpty, "the oldest was not the one let go")
        #expect((defaults.dictionary(forKey: Shop.importChoicesKey) ?? [:]).count == Shop.importChoicesKept)
    }

    // MARK: - #3016 re-review: duplicates judged part by part

    /// The part filenames a record lists, in order.
    static func partNames(_ rec: [String: JSONValue]) -> [String] {
        guard case .array(let files)? = rec["files"] else { return [] }
        return files.compactMap { if case .object(let o) = $0, case .string(let n)? = o["originalName"] ?? o["filename"] { return n }; return nil }
    }

    /// The library as it stands: hashes, and a name for each.
    static func known(_ shop: Shop) async -> (Set<String>, [String: String]) {
        await shop.load(shop.source)
        var names: [String: String] = [:]
        for f in shop.files { if let h = f.contentHash { names[h] = f.title } }
        return (shop.libraryHashes(), names)
    }

    @Test("the FIRST part already in the library: the new parts still come in, as one model, the known one left out")
    @MainActor func firstPartKnown() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            // Imported before, on its own (the shop's case).
            _ = try await shop.importCombined([c.parts[0]], name: "Head", group: nil, pictures: [], notes: [],
                                              unit: "x", keepOriginal: true, knownHashes: [], nameOfExisting: { _ in nil })
            let (hashes, names) = await Self.known(shop)
            let outcome = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                        unit: "Charmander", keepOriginal: true,
                                                        knownHashes: hashes, nameOfExisting: { names[$0] })
            guard case .made(_, _, let added, let skipped) = outcome else { Issue.record("the new parts were dropped: \(outcome)"); return }
            #expect(skipped == 1 && added.count == 2)
            let rows = try diskRows(url)
            #expect(rows.count == 2)
            guard case .object(let rec)? = rows.first else { return }      // newest first
            #expect(Self.partNames(rec).count == 2 && !Self.partNames(rec).contains("Charmander_head.stl"),
                    "parts: \(Self.partNames(rec))")
        }
    }

    @Test("a LATER part already in the library: left out, never copied twice")
    @MainActor func laterPartKnown() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            _ = try await shop.importCombined([c.parts[1]], name: "Tail", group: nil, pictures: [], notes: [],
                                              unit: "x", keepOriginal: true, knownHashes: [], nameOfExisting: { _ in nil })
            let (hashes, names) = await Self.known(shop)
            let outcome = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                        unit: "Charmander", keepOriginal: true,
                                                        knownHashes: hashes, nameOfExisting: { names[$0] })
            guard case .made(_, _, _, let skipped) = outcome else { Issue.record("\(outcome)"); return }
            #expect(skipped == 1)
            guard case .object(let rec)? = try diskRows(url).first else { return }
            #expect(Set(Self.partNames(rec)) == ["Charmander_head.stl", "Charmander_leg.stl"], "parts: \(Self.partNames(rec))")
        }
    }

    @Test("two folders in ONE import with the same parts: one model, the other a duplicate")
    @MainActor func sameAcrossOneImport() async throws {
        let downloads = FileManager.default.temporaryDirectory.appending(path: "ir-\(UUID().uuidString)/Downloads")
        defer { try? FileManager.default.removeItem(at: downloads.deletingLastPathComponent()) }
        let shelf = downloads.appending(path: "Shelf")
        for copy in ["Bracket", "Bracket copy"] {
            let dir = shelf.appending(path: copy)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            _ = try AddManyTests.stl(dir, "Bracket_body.stl", size: 10)
            _ = try AddManyTests.stl(dir, "Bracket_arm.stl", size: 12)
        }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            let run = Task { await shop.addModelsToLibrary([shelf], movesOriginals: false) }
            for _ in 0..<400 where shop.pendingImportReview == nil { try await Task.sleep(for: .milliseconds(25)) }
            let asked = try #require(shop.pendingImportReview)
            #expect(Shop.importRoutes(asked).filter { if case .combined = $0 { return true }; return false }.count == 2)
            shop.answerImportReview(asked)
            await run.value
            #expect(try diskRows(url).count == 1, "the same parts became two models in one import")
            let said = shop.words.callIt("mac.import_done_kept", ["moved": .number(1), "duplicates": .number(1), "failed": .number(0)])
            #expect(shop.importNote?.hasPrefix(said) == true, Comment(rawValue: shop.importNote ?? "nil"))
        }
    }

    @Test("EVERY part already in the library, in move mode: a duplicate, and no original is consumed")
    @MainActor func allKnownMoveMode() async throws {
        let c = try Self.charmander()
        defer { try? FileManager.default.removeItem(at: c.cleanup) }
        try await withPerfBook(["printFiles": .array([])]) { shop, url in
            _ = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                              unit: "Charmander", keepOriginal: true,
                                              knownHashes: [], nameOfExisting: { _ in nil })
            let (hashes, names) = await Self.known(shop)
            let again = try await shop.importCombined(c.parts, name: "Charmander", group: nil, pictures: [], notes: [],
                                                      unit: "Charmander", keepOriginal: false,
                                                      knownHashes: hashes, nameOfExisting: { names[$0] })
            guard case .duplicate = again else { Issue.record("not a duplicate: \(again)"); return }
            #expect(try diskRows(url).count == 1)
            for p in c.parts { #expect(FileManager.default.fileExists(atPath: p.path), "a known part was consumed: \(p.lastPathComponent)") }
        }
    }

    @Test("a part that does not arrive intact fails the group (read back, like the first)")
    @MainActor func readBackEveryPart() async throws {
        // Source-level: every copied part is hashed back against its own hash.
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/Shop+ImportReview.swift")
        let src = try String(contentsOf: dir, encoding: .utf8)
        #expect(src.contains("guard (try? LibraryImport.contentHash(of: dest)) == hash else {"))
        #expect(src.contains("did not arrive intact"))
    }
}

import Foundation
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
        let combined = routes.compactMap { if case .combined(_, let name, let files, _, _, _, _) = $0 { return (name, files.count) }; return nil }
        #expect(combined.map(\.0).contains("Charmander"))
        // The pack is unsure: its two files go as today, filed under its name.
        let today = routes.compactMap { if case .asToday(let p, let g, _) = $0 { return (p, g) }; return nil }
        #expect(today.contains { $0.0 == "Keychain Pack/falcon.stl" && $0.1 == "Keychain Pack" })
        // The collection's prints are filed under it.
        #expect(today.contains { $0.0 == "City/A/A_body.stl" && $0.1 == "City" })
        #expect(r.modelCount == 1 + 2 + 2)

        // The shop combines the pack, and keeps the collection separate.
        let pack = try #require(plan.groups.first { $0.unit == "Keychain Pack" })
        let answered = Self.review(plan, choices: [pack.key: "combine", ImportReview.collectionKey("City"): "separate"])
        #expect(answered.modelCount == 1 + 1 + 2)
        let again = Shop.importRoutes(answered)
        #expect(again.contains { if case .combined(_, "Keychain Pack", let f, _, _, _, _) = $0 { return f.count == 2 }; return false })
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
}

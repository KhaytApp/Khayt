import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What Khayt opens through the system is an ALLOW-list (#3416 follow-up,
/// Fable's probe: the deny-list let `.terminal`, `.fileloc`, `.inetloc`,
/// `.webloc`, `.pkg`, `.scpt` and `.workflow` through). The Mac and the desktop
/// are held to one file of cases, `test/fixtures/attachment-openable-vectors.json`.
struct OpenAllowListTests {

    struct Vectors: Decodable {
        struct Case: Decodable { let name: String; let file: String; let openable: Bool }
        let allow: [String]
        let revealOnly: [String]
        let neverOpenable: [String]
        let cases: [Case]
    }

    static func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/attachment-openable-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    @Test("the Mac's list is the shared list, kind for kind, and its reveal-only kinds are the shared ones")
    func sameList() throws {
        let v = try Self.vectors()
        #expect(FileActions.openable == Set(v.allow),
                "Mac only: \(FileActions.openable.subtracting(v.allow).sorted()), shared only: \(Set(v.allow).subtracting(FileActions.openable).sorted())")
        #expect(FileActions.revealOnly == Set(v.revealOnly))
        #expect(FileActions.openable.isDisjoint(with: FileActions.revealOnly))
        #expect(FileActions.openable.isDisjoint(with: v.neverOpenable),
                "never: \(FileActions.openable.intersection(v.neverOpenable).sorted())")
    }

    @Test("every shared case: a name is opened only when its last extension is on the list")
    func everyCase() throws {
        let v = try Self.vectors()
        #expect(v.cases.count >= 40, "the shared file holds its cases")
        for c in v.cases {
            #expect(FileActions.openableName(c.file) == c.openable, "\(c.name): \(c.file)")
        }
    }

    @Test("a real file of a kind not on the list is shown in Finder, never opened, even a plain one")
    func realFilesRefused() throws {
        let base = FileManager.default.temporaryDirectory.appending(path: "oal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        for name in ["x.terminal", "x.fileloc", "x.inetloc", "x.webloc", "x.pkg", "x.scpt", "x.workflow", "x.svg", "x.html"] {
            let u = base.appending(path: name)
            try Data("x".utf8).write(to: u)
            #expect(FileActions.runsOnOpen(u), "\(name)")
        }
        for name in ["boat.stl", "photo.jpg", "receipt.pdf", "lapse.mp4", "plates.zip"] {
            let u = base.appending(path: name)
            try Data("x".utf8).write(to: u)
            #expect(!FileActions.runsOnOpen(u), "\(name)")
        }
    }

    @MainActor @Test("the linked card says a file with an Open With choice is skipped and not opened, in both languages")
    func cardSentence() async throws {
        for lang in ["en", "ar"] {
            let w = Words()
            await w.load(lang, engine: nil)
            #expect(!w.callIt("mac.linked_open_with").hasPrefix("mac."), "\(lang)")
        }
        let card = try LockRound3Tests.source("LibraryLocationSettings.swift")
        #expect(card.contains(#"shop.words.callIt("mac.linked_open_with")"#))
    }
}

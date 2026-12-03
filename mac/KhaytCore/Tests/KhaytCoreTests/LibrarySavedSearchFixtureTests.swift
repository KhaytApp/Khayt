import Foundation
import Testing
@testable import KhaytCore

/// The desktop and the Mac write ONE list, `settings.librarySavedSearches`
/// (parity item 8B). `test/fixtures/library-saved-searches.json` is shared:
/// the desktop's `lib/library-saved-searches.js` makes five edits to the Mac's
/// list and must arrive at `desktopWritten`; here the Mac makes the same five
/// edits with its own rules and must arrive at the same JSON. And the Mac reads
/// what the desktop wrote and writes it back unchanged.
struct LibrarySavedSearchFixtureTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/KhaytCoreTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/KhaytCore
            .deletingLastPathComponent()   // …/mac
            .deletingLastPathComponent()   // the repository root
            .appending(path: "test/fixtures/library-saved-searches.json")
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
        guard case .object(let o) = value else { throw CocoaError(.fileReadCorruptFile) }
        return o
    }

    static func list(_ v: JSONValue?) -> [LibrarySavedSearch] {
        LibrarySavedSearch.all(settings: [LibrarySavedSearch.settingsKey: v ?? .array([])])
    }

    @Test func theMacsListIsWhatTheMacWrites() throws {
        let fx = try Self.fixture()
        #expect(LibrarySavedSearch.encode(Self.list(fx["macWritten"])) == fx["macWritten"])
    }

    @Test func theMacReadsTheDesktopsListAndWritesItBackUnchanged() throws {
        let fx = try Self.fixture()
        #expect(LibrarySavedSearch.encode(Self.list(fx["desktopWritten"])) == fx["desktopWritten"])
    }

    /// The desktop's lib/search-text.js folds a saved search's text as `SearchText.fold`
    /// does, so "احمد" saved on the Mac finds "أحمد" on both. Same cases, both apps.
    @Test func bothAppsFoldSearchTextTheSameWay() throws {
        let fx = try Self.fixture()
        guard case .array(let cases)? = fx["fold"] else { Issue.record("no fold cases"); return }
        #expect(!cases.isEmpty)
        for case .array(let pair) in cases {
            guard pair.count == 2, case .string(let typed) = pair[0], case .string(let folded) = pair[1] else {
                Issue.record("bad fold case \(pair)"); continue
            }
            #expect(SearchText.fold(typed) == folded, "\(typed)")
        }
    }

    @Test func theSameFiveEditsGiveTheSameList() throws {
        let fx = try Self.fixture()
        var l = Self.list(fx["macWritten"])

        // 1. The desktop's bar {Ready anywhere, filament ≤ 80 g} over the Mac's own query.
        var q1 = l[0].query
        q1.readyAnywhere = true
        q1.ranges = LibraryQuery.Ranges()
        q1.ranges.grams.max = 80
        l = try #require(LibrarySavedSearch.replacing("LSS-a1b2c3d4", with: q1, in: l))
        // 2.
        l = try #require(LibrarySavedSearch.renaming("LSS-0f9e8d7c", to: "  Quick   prints ", in: l))
        // 3.
        var q3 = LibraryQuery()
        q3.text = "bust"; q3.category = "Busts"; q3.neverPrinted = true
        l = try #require(LibrarySavedSearch.saving("Never printed busts", q3, into: l,
                                                   id: "LSS-deadbeef", at: "2026-12-01T10:00:00.000Z"))
        // 4.
        l = try #require(LibrarySavedSearch.duplicating("LSS-11223344", in: l, newId: "LSS-cafef00d",
                                                        at: "2026-12-01T10:01:00.000Z") { "\($0) \($1)" })
        // 5.
        var q5 = LibraryQuery()
        q5.text = "bust"; q5.fitsOn = "M-2"
        l = try #require(LibrarySavedSearch.saving("busts 2", q5, into: l,
                                                   id: "LSS-unused00", at: "2026-12-01T10:02:00.000Z"))

        #expect(LibrarySavedSearch.encode(l) == fx["desktopWritten"])
    }
}

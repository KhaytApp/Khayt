import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #2865 re-read (Dec 2): a selection mixing this Mac's models with another
/// computer's linked ones never opened the confirmation. The question still
/// held the other computer's ids, so it never matched the plan (which leaves
/// them out), and only "kept" was said — as if the rest had been deleted.
/// Store-backed (`LibraryEditPerfTests`, serialized): with a library on disk,
/// `planDeletes` reaches the comparison the sample shop returns before.
extension LibraryEditPerfTests {

    @Test("a mixed selection asks about this Mac's models, with the others kept and said")
    @MainActor func mixedSelectionAsks() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 4)) { shop, _ in
            let own = Array(shop.files.prefix(3))
            #expect(own.count == 3, "the book has models of its own")
            let foreign = [try LibraryHealthAppTests.record("PF-pc", external: #"C:\Prints\bracket.stl"#),
                           try LibraryHealthAppTests.record("PF-other", external: "/Users/someone-else/Drive/lamp.stl")]
            let chosen = own + foreign
            shop.pendingLibraryDeletes = chosen
            await shop.planDeletes(chosen)
            let plan = try #require(shop.deletePlan, "the confirmation never opened")
            #expect(plan.ids == own.map(\.id))
            #expect(shop.pendingLibraryDeletes.map(\.id) == own.map(\.id), "the question still names the others")
            #expect(shop.importProblem == shop.words.callIt("mac.lib_elsewhere_kept", ["n": .number(2)]))
            await shop.settleLibraryWrites()
        }
    }

    @Test("one other computer's model asked about alone: no question, and it is said")
    @MainActor func foreignAloneAsksNothing() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 2)) { shop, _ in
            let pc = try LibraryHealthAppTests.record("PF-pc", external: #"C:\Prints\bracket.stl"#)
            shop.pendingLibraryDelete = pc
            await shop.planDeletes([pc])
            #expect(shop.deletePlan == nil && shop.pendingLibraryDelete == nil)
            #expect(shop.importProblem == shop.words.callIt("mac.lib_elsewhere_kept", ["n": .number(1)]))
            await shop.settleLibraryWrites()
        }
    }
}

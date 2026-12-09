import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Taking a job makes ONE job, however it is pressed (Turki, Nov 30: "I
/// pressed take a job and it froze, I clicked twice thinking it didn't click,
/// only to end up with two of the same job").
/// In `LibraryEditPerfTests`, which is `@Suite(.serialized)`: a store-backed
/// shop sets the support folder.
extension LibraryEditPerfTests {

    /// A one-part job, as the New Job sheet hands it over.
    @MainActor static func jobInput(_ shop: Shop) async -> [String: JSONValue] {
        ["project": .string("Bracket"), "status": .string("pending"), "price": .number(100),
         "currency": .string("SAR"), "parts": .array([.object(["name": .string("Bracket"), "qty": .number(1),
                                                              "grams": .number(20), "hours": .number(1)])])]
    }

    @MainActor static func jobCount(_ url: URL) throws -> Int {
        let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        return Shop.rows(root, "printLog").count
    }

    @Test("two presses while the first is being written make one job")
    @MainActor func doublePress() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 20)) { shop, url in
            await shop.settleLibraryWrites()
            let before = try Self.jobCount(url)
            let input = await Self.jobInput(shop)
            // Two presses, the second before the first has landed.
            let first = Task { await shop.createJob(input, sheetKey: "sheet-1") }
            let second = Task { await shop.createJob(input, sheetKey: "sheet-1") }
            await first.value
            await second.value
            #expect(try Self.jobCount(url) == before + 1, "a double press made two jobs")
            #expect(!shop.creatingJob)
            await shop.settleLibraryWrites()
        }
    }

    @Test("a press after the job landed, before the sheet closed, makes nothing new")
    @MainActor func lateSecondPress() async throws {
        try await withPerfBook(PerfBook.synthesize(models: 20)) { shop, url in
            await shop.settleLibraryWrites()
            let before = try Self.jobCount(url)
            let input = await Self.jobInput(shop)
            await shop.createJob(input, sheetKey: "sheet-2")
            let made = try #require(shop.lastCreated)
            await shop.createJob(input, sheetKey: "sheet-2")
            #expect(try Self.jobCount(url) == before + 1, "the sheet's second press made another job")
            #expect(shop.selection == made, "put back on the job it made")
            // Another sheet (another job) is not held back by the first.
            await shop.createJob(input, sheetKey: "sheet-3")
            #expect(try Self.jobCount(url) == before + 2)
            await shop.settleLibraryWrites()
        }
    }

    @Test("the New Job sheet's buttons are off while the job is written, and its save says which sheet")
    @MainActor func sheetWiring() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Sources/KhaytApp")
        let sheet = try String(contentsOf: dir.appending(path: "NewJobSheet.swift"), encoding: .utf8)
        #expect(sheet.components(separatedBy: "|| shop.creatingJob)").count - 1 == 2, "both buttons go off")
        #expect(sheet.contains("await shop.createJob(jobInput(asQuote: asQuote), sheetKey: sheetKey)"))
        #expect(sheet.contains("guard !priceNotRead, !shop.creatingJob else { return }"))
    }
}

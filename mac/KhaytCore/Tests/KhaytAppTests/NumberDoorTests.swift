import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// One door to an invoice number (`Shop.askForInvoiceNumber`): who comes through it, and who is
/// turned away. A road that asks elsewhere can give a job two computers are looking at two numbers.
struct NumberDoorTests {

    static let sources = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "Sources")

    /// The code lines of every source file with `ext` under `folder` that hold `text`, as "file: count".
    static func lines(with text: String, in folder: String, ext: String) throws -> [String] {
        let root = sources.appending(path: folder)
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var out: [String] = []
        for case let url as URL in files where url.pathExtension == ext {
            let n = try String(contentsOf: url, encoding: .utf8).split(separator: "\n")
                .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") && $0.contains(text) }.count
            if n > 0 { out.append("\(url.lastPathComponent): \(n)") }
        }
        return out.sorted()
    }

    @Test("every road that gives a job its number goes through the one door")
    func callers() throws {
        #expect(try Self.lines(with: ".ensureInvoiceNumber(", in: "KhaytApp", ext: "swift") == ["Shop+NumberDoor.swift: 1"],
                "ask through Shop.askForInvoiceNumber, with the road that asks")
        #expect(try Self.lines(with: "askForInvoiceNumber(", in: "KhaytApp", ext: "swift")
            == ["LanServer.swift: 1",             // the customer accepts on the shop's page
                "Shop+Jobs.swift: 2",             // a quote accepted here; an invoice drawn, or the accounts
                "Shop+NumberDoor.swift: 1",       // the door itself
                "Shop+NumberOnArrival.swift: 1"], // a phone's job arriving, or adopted here
            "a new road: add it here once it is right that it asks")
        // The engine's own crossing, and the shared Wi-Fi rules. This Mac's Wi-Fi approval does not use
        // the second (LanServer+Rest.swift calls `applyQuoteApproval`).
        #expect(try Self.lines(with: "ensureInvoiceNumber(", in: "KhaytCore", ext: "swift") == ["KhaytEngine.swift: 2"])
        #expect(try Self.lines(with: ".ensureInvoiceNumber(", in: "KhaytCore/JS", ext: "js") == ["lan-rest.js: 1"])
    }

    static let at = "2026-12-24T09:00:00.000Z"
    static func waiting(_ more: [String: JSONValue] = [:]) -> JSONValue {
        .object(["id": .string("QUO-2026-0001"), "status": .string("pending"), "price": .number(100),
                 "quoteAcceptedAt": .string("2026-12-24"), "pendingNumber": .bool(true),
                 "pendingNumberAt": .string(at), "pendingNumberBy": .string("PC-1")].merging(more) { $1 })
    }

    /// The desktop's `elsewhere` cases (store-paid-job-vectors.json), until that file is on main.
    @Test("another computer has the job for a day, or while its clock runs ahead")
    func heldElsewhere() throws {
        let start = try #require(CameraUpload.date(Self.at))
        func held(_ order: JSONValue, _ me: String?, _ hours: Double) -> Bool {
            InvoiceNumberOwed.heldElsewhere(order, computer: me, now: start.addingTimeInterval(hours * 3600))
        }
        #expect(held(Self.waiting(), "PC-2", 1))
        #expect(held(Self.waiting(), "PC-2", 23.99))
        #expect(!held(Self.waiting(), "PC-2", 24), "a day later")
        #expect(held(Self.waiting(), "PC-2", -24), "dated ahead")
        #expect(!held(Self.waiting(), "PC-1", 1), "its own")
        #expect(held(Self.waiting(), nil, 1), "this computer doesn't know its id")
        #expect(!held(Self.waiting(["pendingNumberBy": .null]), "PC-2", 1), "names nobody")
        #expect(!held(Self.waiting(["invoiceNumber": .string("INV-2026-0007")]), "PC-2", 1), "numbered meanwhile")
        #expect(!held(Self.waiting(["pendingNumber": .null]), "PC-2", 1), "not marked")
    }

    /// A quote another computer marked an hour ago.
    static func markedQuote() -> [String: JSONValue] {
        MacReviewFixesTests.quoteBook(extra: [
            "pendingNumber": .bool(true), "pendingNumberBy": .string("PC-1"),
            "pendingNumberAt": .string(StoreWriter.iso(Date().addingTimeInterval(-3600)))])
    }

    @Test("a customer's yes, or a phone's move, leaves the number to the computer that has the job")
    func automaticMovesWait() async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        for road in [Shop.NumberRoad.customerAccepted, .movedOverWifi, .accepted] {
            var root = Self.markedQuote()
            _ = try await Shop.applyMove(to: &root, id: "QUO-2026-0007", stage: .pending, engine: engine,
                                         words: words, numberFor: road)
            let job = try #require(MacReviewFixesTests.job(root))
            #expect(job["status"] == .string("pending"), "the job moves either way")
            let numbered = job["invoiceNumber"] == .string("INV-2026-0012")
            #expect(numbered == (road == .accepted), "\(road)")
            #expect(MacReviewFixesTests.counter(root) == .number(road == .accepted ? 13 : 12))
        }
        // The shop's own page.
        var root = Self.markedQuote()
        let yes = try await Shop.applyQuoteApproval(into: &root, engine: engine, jobId: "QUO-2026-0007",
                                                    nowIso: StoreWriter.iso(Date()))
        #expect(yes != nil)
        #expect(MacReviewFixesTests.job(root)?["invoiceNumber"] == .null)
        #expect(MacReviewFixesTests.counter(root) == .number(12))
    }

    @Test("Khayt leaves a job another computer has; a person who asks gets the number")
    func whoIsTurnedAway() async throws {
        let engine = try KhaytEngine()
        let now = try #require(CameraUpload.date(Self.at)).addingTimeInterval(3600)
        let settings: [String: JSONValue] = ["invNumNext": .number(12), "invNumYear": .number(2026)]
        for road in Shop.NumberRoad.allCases where road != .adopted {
            let out = try await Shop.askForInvoiceNumber(road, order: Self.waiting(), settings: settings,
                                                         orders: [Self.waiting()], clients: [], engine: engine,
                                                         computer: "PC-2", now: now)
            #expect((out.number == nil) == road.byItself, "\(road)")
            if road.byItself {
                #expect(out.order == Self.waiting())
                #expect(out.settings == .object(settings), "no number is spent")
            }
        }
    }
}

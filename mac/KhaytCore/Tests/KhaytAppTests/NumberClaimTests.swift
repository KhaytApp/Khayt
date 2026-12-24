import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Two computers see a customer accept one quote. Each marks and claims it, sends its book, and
/// asks for the number only after that: the job gets one number, whoever is first to the cloud.
@MainActor struct NumberClaimTests {
    static let start = CameraUpload.date("2026-12-24T09:00:00.000Z")!
    static func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }

    /// One computer: its book, and when its last completed send started.
    @MainActor struct Mac {
        let id: String
        var book: [String: JSONValue]
        var synced: Date?
        /// What this computer and the cloud last agreed on.
        var agreed = SyncBaseline(shopId: "s", revs: [:])
        var sync: NumberWait.Sync { NumberWait.Sync(on: true, syncedAt: synced.map { StoreWriter.iso($0) }) }
        var job: [String: JSONValue] { MacReviewFixesTests.job(book) ?? [:] }

        /// The customer's yes, seen here.
        mutating func accepted(_ engine: KhaytEngine, at now: Date) async throws {
            var o = job
            o["status"] = .string("pending"); o["quoteAcceptedAt"] = .string("2026-12-24")
            let out = try await Shop.askForInvoiceNumber(
                .customerAccepted, order: .object(o), settings: Shop.settings(book), orders: [.object(o)], clients: [],
                engine: engine, computer: id, now: now, sync: sync)
            #expect(out.number == nil, "nothing is asked before a send")
            guard case .object(var next) = out.order else { return }
            StoreWriter.stamp(&next)
            book["printLog"] = .array([.object(next)])
        }

        /// The cloud's copy comes in, as every round's does; nothing goes up.
        mutating func takeIn(_ cloud: [String: JSONValue], _ engine: KhaytEngine) async throws {
            let ask = Shop.ReplacedAsk(baseline: agreed)
            let keepAt = FileManager.default.temporaryDirectory.appendingPathComponent("claims-" + UUID().uuidString + "/x.json")
            defer { try? FileManager.default.removeItem(at: keepAt.deletingLastPathComponent()) }
            _ = try await Shop.mergeFromCloud(into: &book, server: cloud, ask: ask, engine: engine,
                                              giftSweep: false, today: "2026-12-24", keepAt: keepAt)
            agreed = agreed.agreeing(book: book, cloud: cloud)
        }

        /// What the shared rule would carry up, folded onto the cloud.
        mutating func up(_ cloud: inout [String: JSONValue], _ engine: KhaytEngine) async throws {
            let out = try await engine.changesToSend(local: book, server: cloud)
            guard !out.isEmpty else { return }
            cloud = try await engine.foldDeltas(base: cloud, deltas: [out.wire]).store
            agreed = agreed.agreeing(book: book, cloud: cloud)
        }

        /// A sync: the cloud's copy in, what is newer here up, and the turn looked at.
        mutating func send(_ cloud: inout [String: JSONValue], _ engine: KhaytEngine, at now: Date) async throws -> [String] {
            try await takeIn(cloud, engine)
            try await up(&cloud, engine)
            synced = now
            return try await Shop.tend(&book, engine: engine, synced: cloud, now: now.addingTimeInterval(1),
                                       computer: id, sync: sync).given
        }
    }

    static func mac(_ id: String, next: Double) -> Mac {
        var book = MacReviewFixesTests.quoteBook()
        book["settings"] = .object(["invNumNext": .number(next), "invNumYear": .number(2026)])
        return Mac(id: id, book: book)
    }

    @Test("two computers, one accepted quote: one number")
    func oneNumber() async throws {
        let engine = try KhaytEngine()
        var a = Self.mac("PC-A", next: 12), b = Self.mac("PC-B", next: 40)
        var cloud = MacReviewFixesTests.quoteBook()
        try await a.accepted(engine, at: Self.at(0))
        try await b.accepted(engine, at: Self.at(1))
        #expect(a.job["pendingNumberBy"] == .string("PC-A") && b.job["pendingNumberBy"] == .string("PC-B"))

        #expect(try await a.send(&cloud, engine, at: Self.at(10)) == ["QUO-2026-0007"])
        #expect(a.job["invoiceNumber"] == .string("INV-2026-0012") && a.job["pendingNumber"] == nil)

        // B reaches the cloud before A's number does: A's claim stands, B asks for nothing.
        #expect(try await b.send(&cloud, engine, at: Self.at(12)).isEmpty)
        #expect(b.job["pendingNumberBy"] == .string("PC-A") && b.job["invoiceNumber"] == .null)
        #expect(MacReviewFixesTests.counter(b.book) == .number(40), "no number spent")

        // A's number goes up; B takes it with its next send.
        _ = try await a.send(&cloud, engine, at: Self.at(20))
        _ = try await b.send(&cloud, engine, at: Self.at(30))
        #expect(b.job["invoiceNumber"] == .string("INV-2026-0012") && b.job["pendingNumber"] == nil)
        #expect(MacReviewFixesTests.counter(b.book) == .number(40))
    }

    @Test("the other computer never comes back: after a day this one claims the job, then numbers it")
    func afterADay() async throws {
        let engine = try KhaytEngine()
        var a = Self.mac("PC-A", next: 12), b = Self.mac("PC-B", next: 40)
        var cloud = MacReviewFixesTests.quoteBook()
        try await a.accepted(engine, at: Self.at(0))
        try await a.up(&cloud, engine)      // sent, and then never heard of again
        try await b.accepted(engine, at: Self.at(5))
        #expect(try await b.send(&cloud, engine, at: Self.at(10)).isEmpty)
        #expect(try await b.send(&cloud, engine, at: Self.at(86_000)).isEmpty, "not within the day")
        #expect(b.job["pendingNumberBy"] == .string("PC-A"))
        #expect(try await b.send(&cloud, engine, at: Self.at(86_500)).isEmpty, "its name first")
        #expect(b.job["pendingNumberBy"] == .string("PC-B"))
        #expect(try await b.send(&cloud, engine, at: Self.at(86_600)) == ["QUO-2026-0007"])
        #expect(b.job["invoiceNumber"] == .string("INV-2026-0040"))
    }

    /// Fable, Dec 24 (B2): the copy that lost the claim went up at the revision the number was given at, so the
    /// number never left its computer, and a day later the job got a second one.
    @Test("the computer that lost the claim sends first: the number still goes up, and there is one")
    func numberAtTheSameRevision() async throws {
        let engine = try KhaytEngine()
        var a = Self.mac("PC-A", next: 12), b = Self.mac("PC-B", next: 40)
        var cloud = MacReviewFixesTests.quoteBook()
        try await a.accepted(engine, at: Self.at(0))
        try await b.accepted(engine, at: Self.at(1))
        #expect(try await a.send(&cloud, engine, at: Self.at(10)) == ["QUO-2026-0007"])
        // B's copy, settled to A's claim, is at the revision of A's number, or above it.
        #expect(try await b.send(&cloud, engine, at: Self.at(12)).isEmpty)
        while BookRecords.rev(b.job) < BookRecords.rev(a.job) {
            var o = b.job; o["notes"] = .string("typed on B"); StoreWriter.stamp(&o); b.book["printLog"] = .array([.object(o)])
        }
        try await b.up(&cloud, engine)
        _ = try await a.send(&cloud, engine, at: Self.at(20))
        #expect(MacReviewFixesTests.job(cloud)?["invoiceNumber"] == .string("INV-2026-0012"))
        for later in [30.0, 86_500, 86_600, 172_000] {
            #expect(try await b.send(&cloud, engine, at: Self.at(later)).isEmpty)
        }
        #expect(b.job["invoiceNumber"] == .string("INV-2026-0012") && b.job["voidedNumbers"] == nil)
        #expect(MacReviewFixesTests.counter(b.book) == .number(40), "no number spent")
    }

    /// Fable, Dec 24 (M1): "a send went through" was taken for "the claim went up".
    @Test("a claim the cloud's copy doesn't carry is not asked for")
    func claimThatDidNotArrive() async throws {
        let engine = try KhaytEngine()
        var a = Self.mac("PC-A", next: 12)
        try await a.accepted(engine, at: Self.at(0))
        let without = MacReviewFixesTests.quoteBook()
        let sync = NumberWait.Sync(on: true, syncedAt: StoreWriter.iso(Self.at(10)))
        #expect(try await Shop.tend(&a.book, engine: engine, synced: without, now: Self.at(11), computer: "PC-A", sync: sync).given.isEmpty)
        #expect(try await Shop.tend(&a.book, engine: engine, synced: a.book, now: Self.at(11), computer: "PC-A", sync: sync).given
                == ["QUO-2026-0007"])
    }

    @Test("a shop that doesn't sync numbers it at once, as before")
    func withoutSync() async throws {
        let engine = try KhaytEngine()
        var o = MacReviewFixesTests.job(MacReviewFixesTests.quoteBook())!
        o["status"] = .string("pending"); o["quoteAcceptedAt"] = .string("2026-12-24")
        let out = try await Shop.askForInvoiceNumber(
            .customerAccepted, order: .object(o), settings: ["invNumNext": .number(12), "invNumYear": .number(2026)],
            orders: [.object(o)], clients: [], engine: engine, computer: "PC-A", now: Self.at(0))
        #expect(out.number == "INV-2026-0012")
    }

    @Test("a phone's stale copy never undoes a claim")
    func phoneKeepsTheMark() {
        let held: JSONValue = .object(["id": .string("J1"), "pendingNumber": .bool(true),
                                       "pendingNumberBy": .string("PC-A"), "pendingNumberClaim": .string("|x")])
        var payload: [String: JSONValue] = ["deltas": .array([.object([
            "collection": .string("printLog"), "record": .object(["id": .string("J1"), "status": .string("printing")])])])]
        #expect(InvoiceNumberOwed.phoneNeverNumbers(&payload, before: [held]) == ["J1"])
        guard case .array(let d)? = payload["deltas"], case .object(let first)? = d.first,
              case .object(let r)? = first["record"] else { Issue.record("no record"); return }
        #expect(r["pendingNumberBy"] == .string("PC-A") && r["pendingNumber"] == .bool(true))
    }

    /// The send settles first and confirms last, and somebody comes back for the jobs left waiting.
    @Test func wiring() throws {
        let cloud = try QuoteSheetStatusTests.source("Shop+Cloud.swift")
        #expect(cloud.components(separatedBy: "await numbersSynced(startedAt: startedAt, cloud: ").count == 4,
                "a send, a send with nothing to say, and a look with no news confirm the claims")
        // Every road that merges settles them in its own write.
        let takeIn = try QuoteSheetStatusTests.source("Shop+CloudTakeIn.swift")
        #expect(takeIn.contains("settleWaits(&store, held: "))
        for file in ["Shop+Cloud.swift", "Shop+CloudTakeIn.swift"] {
            #expect(try QuoteSheetStatusTests.source(file).components(separatedBy: "engine.mergeFromCloud(").count
                    == (file == "Shop+CloudTakeIn.swift" ? 2 : 1), "one merge, for every road")
        }
        // A wait that lasts is said: in the sync line, on hover, and on the job.
        #expect(try QuoteSheetStatusTests.source("Shop+Money.swift").contains("numbersStuckText(\"workbench.status.no_number\", numbersStuck)"))
        for file in ["Shell.swift", "Sidebar.swift", "OrderInspector.swift"] {
            #expect(try QuoteSheetStatusTests.source(file).contains("numbersStuckText(\"cloud.numbers_wait\""), "\(file)")
        }
        #expect(try QuoteSheetStatusTests.source("Shop+Integrations.swift").contains("await tendWaitingNumbers()"))
    }
}

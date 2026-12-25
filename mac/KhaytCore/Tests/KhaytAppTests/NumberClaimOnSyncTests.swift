import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The number claim on the road a sync really takes: this Mac is a real `Shop` on a book on disk, the other
/// computer runs the shared rule, and the stand-in cloud answers as the service does (`SendMergesFirstTests`).
@MainActor @Suite(.serialized) struct NumberClaimOnSyncTests {
    typealias Book = [String: JSONValue]
    typealias S = SendMergesFirstTests
    nonisolated static let id = "QUO-2026-0007"

    /// A quote its customer accepted, waiting for its number.
    nonisolated static func accepted(at: String? = nil, by: String? = nil) -> JSONValue {
        var o: Book = ["id": .string(id), "project": .string("Lamp"), "status": .string("pending"), "price": .number(100),
                       "quoteAcceptedAt": .string("2026-12-24"), "timestamp": .string(S.made), "updatedAt": .string(S.made),
                       "rev": .number(5), "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "parts": .array([]),
                       "invoiceNum": .null, "invoiceNumber": .null]
        if let at { NumberWait.mark(&o, at: at, computer: by) }
        return .object(o)
    }

    static func bench(_ job: JSONValue, _ body: (S.Bench) async throws -> Void) async throws {
        try await S.bench(adding: [job]) { b in
            defer { if let key = Shop.numberSyncKey(b.shop.settingsDict) { UserDefaults.standard.removeObject(forKey: key) } }
            try await body(b)
        }
    }

    /// This Mac writes its claim, as the door does.
    static func claim(_ b: S.Bench) async throws {
        let now = StoreWriter.iso(Date()), me = Shop.linkedComputerId()
        try await b.edit(id) { o in
            NumberWait.mark(&o, at: now, computer: nil)
            NumberWait.claim(&o, computer: me, at: now, syncedAt: nil)
        }
        await b.shop.load(b.shop.source)
    }

    @Test("another computer gives the waiting job its number and takes a payment: both are kept here",
          arguments: [1, 2])
    func numberAndPaymentFromElsewhere(edits: Int) async throws {
        try await Self.bench(Self.accepted()) { b in
            let a = try await b.other()
            let number: (inout Book) -> Void = { o in
                o["invoiceNumber"] = .string("INV-2026-0050"); o["invoiceNum"] = .string("INV-2026-0050")
                o["issuedAt"] = .string(S.early); o["numberedBy"] = .string("PC-B")
            }
            if edits == 1 { a.edit(Self.id, S.early) { number(&$0); S.pay(&$0) } }
            else { a.edit(Self.id, S.early, number); a.edit(Self.id, S.early, S.pay) }
            try await a.send()
            // Two writes of ours, by nobody: the claim, and its date.
            try await Self.claim(b)
            if edits == 1 { try await Self.claim(b) }
            #expect(await b.sync() == nil)

            let mine = S.job(await b.book, Self.id), cloud = S.job(try await b.cloud.book(b.engine), Self.id)
            for job in [mine, cloud] {
                #expect(job["paidAmount"] == S.paid, "the payment")
                #expect(job["invoiceNumber"] == .string("INV-2026-0050"))
                #expect(job["pendingNumber"] != .bool(true) && job["voidedNumbers"] == nil)
            }
            #expect(b.kept.isEmpty, "nothing was lost, so nothing is said")
        }
    }

    @Test("a payment taken elsewhere while this Mac gave the number: one job with both, at any revision, "
          + "right after a launch too", arguments: [1, 2, 3], [false, true])
    func paymentMeetsOurNumber(edits: Int, relaunched: Bool) async throws {
        try await Self.bench(Self.accepted()) { b in
            try await Self.claim(b)
            #expect(await b.sync() == nil)
            let number = try #require(NumberClaimOnSyncTests.text(S.job(await b.book, Self.id)["invoiceNumber"]), "claimed, sent, numbered")
            let a = try await b.other()
            #expect(S.job(a.book, Self.id)["pendingNumber"] == .bool(true), "the claim went up before the number was asked for")
            a.edit(Self.id, S.early, S.pay)
            for n in 1..<edits { a.edit(Self.id, S.early, S.note("\(n)")) }
            try await a.send()
            // What a launch starts without: the cloud as last merged, and the engine's own memory.
            if relaunched { b.shop.forgetCloud(); b.shop.syncEngine = nil }
            #expect(await b.sync() == nil)
            try await a.pull()
            for book in [await b.book, try await b.cloud.book(b.engine), a.book] {
                let job = S.job(book, Self.id)
                #expect(job["paidAmount"] == S.paid && job["invoiceNumber"] == .string(number))
                #expect(job["voidedNumbers"] == nil && job["pendingNumber"] != .bool(true))
            }
            #expect(b.kept.isEmpty, "\(b.kept.map(\.kind))")
        }
    }

    @Test("what somebody typed on a waiting job is an edit: it goes over an older copy, which is kept and named")
    func typedStillWins() async throws {
        try await Self.bench(Self.accepted()) { b in
            let a = try await b.other()
            a.edit(Self.id, S.early, S.pay)
            try await a.send()
            try await Self.claim(b)
            try await b.edit(Self.id) { $0["notes"] = .string("typed here") }
            #expect(await b.sync() == nil)
            #expect(S.job(await b.book, Self.id)["notes"] == .string("typed here"))
            #expect(b.kept.map(\.kind) == [.overTheirs])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
        }
    }

    /// Fable, Dec 24 (M2): a locked cloud, a sign-in that ran out: the job was never numbered and nothing said it.
    static func quote() -> JSONValue {
        guard case .object(let o) = accepted() else { return .null }
        return .object(o.merging(["status": .string("quote"), "quoteAcceptedAt": .null]) { $1 })
    }

    @Test("approved on another computer first: approving it here takes that number and gives no second one")
    func approvedElsewhereFirst() async throws {
        try await Self.bench(Self.quote()) { b in
            let a = try await b.other()
            a.edit(Self.id, S.early) { o in
                o["status"] = .string("printing"); o["quoteAcceptedAt"] = .string("2026-12-24")
                o["invoiceNum"] = .string("INV-2026-0099"); o["invoiceNumber"] = .string("INV-2026-0099")
            }
            try await a.send()
            await b.shop.moveJob(Self.id, to: .pending)
            let job = S.job(await b.book, Self.id)
            #expect(job["invoiceNumber"] == .string("INV-2026-0099"))
            #expect(job["status"] == .string("printing"), "a job that is printing must not go back")
            #expect(b.shop.moveNotices == [b.shop.words.callIt("mac.quote_moved_on")])
        }
    }

    @Test("a slow cloud: a second press does nothing, and a quote deleted elsewhere meanwhile is said to be gone")
    func slowCloud() async throws {
        try await Self.bench(Self.quote()) { b in
            let a = try await b.other(), cloud = b.cloud
            a.delete(Self.id)
            try await a.send()
            b.shop.cloudFetchForTests = { request in
                try await Task.sleep(for: .milliseconds(400))
                return try await cloud.answer(request)
            }
            async let first: Void = b.shop.moveJob(Self.id, to: .pending)
            while b.shop.quotesLooking.isEmpty { await Task.yield() }
            await b.shop.moveJob(Self.id, to: .printing)
            #expect(b.shop.quotesLooking == [Self.id], "the second press came back at once and the first still looks")
            await first
            #expect(b.shop.quotesLooking.isEmpty)
            let job = S.job(await b.book, Self.id)
            #expect(job.isEmpty)
            #expect(b.shop.moveProblem == b.shop.words.callIt("mac.move_gone"))
        }
    }

    @Test("several quotes that moved on: one notice names them all")
    func severalMovedOn() async throws {
        try await Self.bench(Self.quote()) { b in
            b.shop.sayMovedOn("INV-2026-0042")
            #expect(b.shop.moveNotices == [b.shop.words.callIt("mac.quote_moved_on")])
            b.shop.sayMovedOn(Self.id)
            #expect(b.shop.moveNotices.count == 1)
            let said = b.shop.moveNotices.first ?? ""
            #expect(said.contains("Desk sign") && said.contains("Lamp"), "\(said)")
        }
    }

    @Test("nothing new in the cloud, and a cloud that can't be reached: the approval goes through with a number",
          arguments: [true, false])
    func approvedHere(reachable: Bool) async throws {
        try await Self.bench(Self.quote()) { b in
            struct Offline: Error {}
            if !reachable { b.shop.cloudFetchForTests = { _ in throw Offline() } }
            await b.shop.moveJob(Self.id, to: .pending)
            let job = S.job(await b.book, Self.id)
            #expect(job["status"] == .string("pending"))
            #expect(InvoiceNumberOwed.hasNumber(job))
            b.shop.syncTask?.cancel()
        }
    }

    @Test("a job waits an hour while nothing syncs here: it is listed; a fresh sync, or no wait, lists nothing")
    func waitIsSaid() async throws {
        let old = StoreWriter.iso(Date().addingTimeInterval(-7200))
        try await Self.bench(Self.accepted(at: old, by: "PC-B")) { b in
            await b.shop.load(b.shop.source)
            #expect(b.shop.numbersStuck.isEmpty, "it has just synced")
            let key = try #require(Shop.numberSyncKey(b.shop.settingsDict))
            UserDefaults.standard.set(StoreWriter.iso(Date().addingTimeInterval(-4000)), forKey: key)
            #expect(b.shop.numbersStuck.compactMap { Shop.recordId($0) } == [Self.id])
            b.shop.cloudDek = nil
            #expect(b.shop.numbersStuck.count == 1, "locked is not syncing either")
        }
    }

    nonisolated static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v, !s.isEmpty { return s }; return nil }
}

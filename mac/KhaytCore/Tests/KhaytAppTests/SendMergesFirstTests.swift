import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A SEND NEVER GOES OVER WORK IT HAS NOT SEEN (Dec 24 2026).
///
/// This Mac is a real `Shop` on a book on disk; the other computers run the shared rule (`lib/sync.js`
/// through the engine); between them a stand-in cloud holds sealed copies and answers as the service does.
@MainActor @Suite(.serialized) struct SendMergesFirstTests {

    typealias Book = [String: JSONValue]
    nonisolated static let dek = Data(repeating: 7, count: 32)
    nonisolated static let made = "2026-12-01T08:00:00.000Z"

    // MARK: - The stand-in cloud

    @MainActor final class Cloud {
        enum Chain { case open, closed, full }
        var base: (rev: Int, blob: SyncCrypto.Blob)
        var chain: [(rev: Int, blob: SyncCrypto.Blob)] = []
        var state = Chain.open
        var log: [String] = []
        /// Run once, just before the next POST or PUT is judged: another device getting in between.
        var before: (() async throws -> Void)?
        /// The next accepted POST's answer never arrives.
        var loseAnswer = false
        /// The whole book is refused for its size, with this body; a change alone, with `changesTooLarge`.
        var bookTooLarge: String?
        var changesTooLarge = false
        var head: Int { chain.last?.rev ?? base.rev }

        init(_ book: Book) throws { base = (1, try SyncCrypto.seal(book, dek: SendMergesFirstTests.dek)) }

        struct Sent: Codable { let ciphertext: SyncCrypto.Blob; let baseRev: Int }
        struct Delta: Codable { let rev: Int; let ciphertext: SyncCrypto.Blob }
        struct Held: Codable { let rev: Int; let ciphertext: SyncCrypto.Blob?; let deltas: [Delta] }

        func answer(_ r: URLRequest) async throws -> (Data, URLResponse) {
            let url = r.url!, method = r.httpMethod ?? "GET", deltas = url.path.hasSuffix("/deltas")
            func reply(_ code: Int, _ json: String) -> (Data, URLResponse) {
                log.append("\(method)\(deltas ? "d" : "") \(code)")
                return (Data(json.utf8), HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil)!)
            }
            if method == "GET" {
                let since = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
                    .first { $0.name == "since" }?.value.flatMap(Int.init)
                let cold = since.map { $0 < base.rev } ?? true
                let held = Held(rev: head, ciphertext: cold ? base.blob : nil,
                                deltas: chain.filter { cold || $0.rev > since! }.map { Delta(rev: $0.rev, ciphertext: $0.blob) })
                let got = reply(200, "")
                return (try JSONEncoder().encode(held), got.1)
            }
            if let first = before { before = nil; try await first() }
            if deltas, changesTooLarge { return reply(413, "{\"error\":\"Body too large\"}") }
            if !deltas, let why = bookTooLarge { return reply(413, why) }
            let sent = try JSONDecoder().decode(Sent.self, from: r.httpBody!)
            if deltas, state == .closed { return reply(404, "{}") }
            if deltas, state == .full { return reply(409, "{\"rev\":\(head),\"compact\":true}") }
            if sent.baseRev != head { return reply(409, "{\"rev\":\(head)}") }
            let rev = head + 1
            if deltas { chain.append((rev, sent.ciphertext)) } else { base = (rev, sent.ciphertext); chain = [] }
            if loseAnswer { loseAnswer = false; _ = reply(0, ""); throw URLError(.networkConnectionLost) }
            return reply(200, "{\"rev\":\(rev)}")
        }

        func book(_ engine: KhaytEngine) async throws -> Book {
            var store = try SyncCrypto.store(base.blob, dek: SendMergesFirstTests.dek)
            for d in chain {
                store = try await engine.foldDeltas(base: store, deltas: [try SyncCrypto.store(d.blob, dek: SendMergesFirstTests.dek)]).store
            }
            return store
        }
    }

    /// Another computer, or a phone sending through the cloud: pulls, then sends, by the shared rule.
    @MainActor final class Other {
        var book: Book
        let cloud: Cloud, engine: KhaytEngine
        init(_ book: Book, _ cloud: Cloud, _ engine: KhaytEngine) { self.book = book; self.cloud = cloud; self.engine = engine }
        func pull() async throws {
            book = try await engine.mergeFromCloud(local: book, server: try await cloud.book(engine)).store
        }
        func send() async throws {
            let out = try await engine.changesToSend(local: book, server: try await cloud.book(engine))
            guard !out.isEmpty else { return }
            cloud.chain.append((cloud.head + 1, try SyncCrypto.seal(out.wire, dek: SendMergesFirstTests.dek)))
        }
        func edit(_ id: String, _ at: String, _ change: (inout Book) -> Void) {
            book["printLog"] = .array(SendMergesFirstTests.rows(book).map { row in
                guard row["id"] == .string(id) else { return .object(row) }
                var r = row
                change(&r)
                r["rev"] = .number(BookRecords.rev(row) + 1)
                r["updatedAt"] = .string(at)
                return .object(r)
            })
        }
        func delete(_ id: String) {
            guard let row = SendMergesFirstTests.rows(book).first(where: { $0["id"] == .string(id) }) else { return }
            book["printLog"] = .array(SendMergesFirstTests.rows(book).filter { $0["id"] != .string(id) }.map(JSONValue.object))
            book["tombstones"] = .array([.object(["collection": .string("printLog"), "id": .string(id),
                                                  "rev": .number(BookRecords.rev(row)), "deletedAt": .string("2099-01-01T00:00:00.000Z")])])
        }
    }

    // MARK: - The book

    nonisolated static func rows(_ b: Book) -> [Book] {
        guard case .array(let a)? = b["printLog"] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    nonisolated static func job(_ b: Book, _ id: String = "INV-2026-0042") -> Book { rows(b).first { $0["id"] == .string(id) } ?? [:] }
    nonisolated static func pay(_ r: inout Book) {
        r["paidAmount"] = .number(100); r["paymentStatus"] = .string("paid"); r["paidAt"] = .string("2026-12-24")
        r["paymentLog"] = .array([.object(["amount": .number(100), "at": .string("2026-12-24"), "method": .string("cash")])])
    }
    nonisolated static func note(_ s: String) -> (inout Book) -> Void { { $0["notes"] = .string(s) } }
    nonisolated static let paid: JSONValue = .number(100), early = "2026-12-24T08:00:00.000Z", late = "2099-01-01T00:00:00.000Z"

    static func start(_ shopId: String) -> Book {
        func job(_ id: String, _ name: String) -> JSONValue {
            .object(["id": .string(id), "invoiceNumber": .string(id), "project": .string(name), "status": .string("pending"),
                     "timestamp": .string(made), "updatedAt": .string(made), "rev": .number(5), "price": .number(100),
                     "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "notes": .string("")])
        }
        var b = PerfBook.synthesize(models: 2)
        b["printLog"] = .array([job("INV-2026-0042", "Desk sign"), job("INV-2026-0043", "Lamp")])
        if case .object(var s)? = b["settings"] {
            s["cloud"] = .object(["url": .string("https://cloud.example.com"), "shopId": .string(shopId),
                                  "token": .string("plain-token-for-tests"), "verified": .bool(true), "role": .string("owner")])
            b["settings"] = .object(s)
        }
        return b
    }

    struct Bench {
        let shop: Shop, cloud: Cloud, engine: KhaytEngine
        @MainActor func other() async throws -> Other { Other(try await cloud.book(engine), cloud, engine) }
        /// An edit on this Mac, through the write door (its rev and time are the door's).
        @MainActor func edit(_ id: String = "INV-2026-0042", _ change: @escaping @Sendable (inout Book) -> Void) async throws {
            _ = try await StoreWriter.updateRecordOffMain(.shipped, collection: "printLog", id: id) { change(&$0) }
        }
        @MainActor func edit(_ note: String) async throws { try await edit { $0["notes"] = .string(note) } }
        @MainActor func sync() async -> String? { await shop.sendToCloud(byPerson: false); return shop.cloudProblem }
        @MainActor var book: Book { get async { await Shop.readBookOffMain(StoreReader.Build.shipped.storeURL) } }
        /// Every copy kept on disk.
        @MainActor var kept: [SyncLoss] {
            SyncLosses.keptFiles(for: StoreReader.Build.shipped.storeURL).flatMap { SyncLosses.read($0)?.losses ?? [] }
        }
    }

    /// Both sides agreed on rev 5 first, as after any ordinary sync.
    static func bench(_ shape: (inout Book) -> Void = { _ in }, adding jobs: [JSONValue] = [],
                      _ body: (Bench) async throws -> Void) async throws {
        var book = start("shop_" + UUID().uuidString)
        if !jobs.isEmpty, case .array(let log)? = book["printLog"] { book["printLog"] = .array(log + jobs) }
        shape(&book)
        try await withPerfBook(book) { shop, url in
            let engine = try KhaytEngine()
            let cloud = try Cloud(try await engine.storeForCloud(book))
            shop.cloudDek = dek
            shop.cloudFetchForTests = { try await cloud.answer($0) }
            let b = Bench(shop: shop, cloud: cloud, engine: engine)
            #expect(await b.sync() == nil)
            #expect(b.kept.isEmpty, "nothing was lost by agreeing")
            cloud.log = []
            try await body(b)
        }
    }

    // MARK: - Ours replaces theirs

    @Test("a payment on another computer, two edits here: the payment is kept on disk and named, once")
    func paymentUnderTwoEdits() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await b.edit("one"); try await b.edit("two")
            #expect(await b.sync() == nil)

            let lost = try #require(b.kept.first)
            #expect(b.kept.count == 1)
            #expect(lost.kind == .overTheirs)
            #expect(lost.money?.map(\.amount) == [100])
            #expect(Self.job(try await b.cloud.book(b.engine))["notes"] == .string("two"), "which copy wins did not change")
            let said = SyncLossBanner.said(try #require(b.shop.syncLossNotice), b.shop.words, currency: "SAR")
            #expect(said.contains("Desk sign") && said.contains("100"), "\(said)")

            // Said once, however often it syncs, and an edit on top is not another loss.
            #expect(await b.sync() == nil)
            try await b.edit("three")
            #expect(await b.sync() == nil)
            #expect(b.kept.count == 1)
        }
    }

    @Test("the copy cannot be kept: nothing goes up, and it goes up once it can")
    func notKeptNotSent() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await b.edit("one"); try await b.edit("two")
            // A FILE where the folder goes.
            let folder = SyncLosses.directory(for: StoreReader.Build.shipped.storeURL)
            try? FileManager.default.removeItem(at: folder)
            try Data("in the way".utf8).write(to: folder)
            let why = await b.sync()
            #expect(why == b.shop.words.callIt("mac.sync_replaced_held", ["job": .string("Desk sign")]))
            #expect(Self.job(try await b.cloud.book(b.engine))["paidAmount"] == Self.paid, "the payment is still in the cloud")
            #expect(!b.cloud.log.contains { $0.hasPrefix("P") }, "\(b.cloud.log)")

            try FileManager.default.removeItem(at: folder)
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.kind) == [.overTheirs])
            #expect(Self.job(try await b.cloud.book(b.engine))["notes"] == .string("two"))
        }
    }

    @Test("this Mac's own copy, whose answer was lost, is not another device's edit")
    func lostAnswer() async throws {
        try await Self.bench { b in
            try await b.edit { Self.pay(&$0) }
            b.cloud.loseAnswer = true
            #expect(await b.sync() != nil)
            try await b.edit("on top")
            #expect(await b.sync() == nil)
            #expect(b.kept.isEmpty, "\(b.kept.map(\.kind))")
            #expect(Self.job(try await b.cloud.book(b.engine))["notes"] == .string("on top"))
        }
    }

    // MARK: - Theirs replaces ours

    @Test("a payment here, not sent, under another computer's newer copy: kept and named, base known or not",
          arguments: [true, false])
    func ourPaymentUnderTheirs(baseKnown: Bool) async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.note("one")); a.edit("INV-2026-0042", Self.early, Self.note("two"))
            try await a.send()
            try await b.edit { Self.pay(&$0) }
            if !baseKnown {
                try FileManager.default.removeItem(at: SyncBaseline.url(for: StoreReader.Build.shipped.storeURL))
                b.shop.cloudMerged = nil
                b.shop.syncEngine = nil
            }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("two"))
            #expect(b.kept.map(\.kind) == [.replaced])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
        }
    }

    // MARK: - One edit each

    @Test("one edit each, theirs later: taken, and this Mac's payment is kept")
    func tieTheirs() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.late, Self.note("theirs"))
            try await a.send()
            try await b.edit { Self.pay(&$0) }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("theirs"))
            #expect(b.kept.map(\.kind) == [.replaced])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
        }
    }

    @Test("one edit each, ours later: said here, and a tie won but never sent is not counted as sent")
    func tieOurs() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.note("theirs"))
            try await a.send()
            try await b.edit("ours")
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("ours"))
            #expect(b.kept.map(\.kind) == [.overTheirs])
            // The other computer never got ours, edits again and wins: that costs this Mac its edit.
            a.edit("INV-2026-0042", Self.early, Self.note("again"))
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["notes"] == .string("again"))
            #expect(b.kept.map(\.kind) == [.overTheirs, .replaced])
        }
    }

    // MARK: - Three computers, races, deletes

    @Test("nothing to send still brings the others' changes in; three computers end on one book")
    func bringsInByItself() async throws {
        try await Self.bench { b in
            let a = try await b.other(), c = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await c.pull()
            c.edit("INV-2026-0043", Self.early, Self.note("from C"))
            try await c.send()
            #expect(await b.sync() == nil)
            #expect(!b.cloud.log.contains { $0.hasPrefix("P") }, "nothing of ours to send: \(b.cloud.log)")
            #expect(Self.job(await b.book)["paidAmount"] == Self.paid)
            #expect(Self.job(await b.book, "INV-2026-0043")["notes"] == .string("from C"))
            #expect(b.kept.isEmpty)
            // And now an edit here is made ON the payment.
            try await b.edit("on top")
            #expect(await b.sync() == nil)
            try await a.pull(); try await c.pull()
            for book in [a.book, c.book, await b.book] {
                #expect(Self.job(book)["paidAmount"] == Self.paid)
                #expect(Self.job(book)["notes"] == .string("on top"))
                #expect(Self.job(book, "INV-2026-0043")["notes"] == .string("from C"))
            }
            #expect(b.kept.isEmpty)
        }
    }

    @Test("another computer sends between the merge and the send: merged again before trying again",
          arguments: [Cloud.Chain.open, .closed, .full])
    func refusedInBetween(chain: Cloud.Chain) async throws {
        try await Self.bench { b in
            b.cloud.state = chain
            let a = try await b.other()
            try await b.edit("one"); try await b.edit("two")
            b.cloud.before = {
                a.edit("INV-2026-0042", Self.early, Self.pay)
                a.edit("INV-2026-0043", Self.early, Self.note("from A"))
                try await a.send()
            }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book, "INV-2026-0043")["notes"] == .string("from A"))
            #expect(b.kept.map(\.kind) == [.overTheirs], "\(b.cloud.log)")
            #expect(b.kept.first?.money?.map(\.amount) == [100])
            let cloud = try await b.cloud.book(b.engine)
            #expect(Self.job(cloud)["notes"] == .string("two"))
            #expect(Self.job(cloud, "INV-2026-0043")["notes"] == .string("from A"))
        }
    }

    @Test("a closed or a full chain keeps the payment the same way", arguments: [Cloud.Chain.closed, .full])
    func wholeBookRoad(chain: Cloud.Chain) async throws {
        try await Self.bench { b in
            b.cloud.state = chain
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await b.edit("one"); try await b.edit("two")
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.kind) == [.overTheirs])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
        }
    }

    @Test("a change saved while the merge is being worked out is in the book, and in what is sent")
    func writeDuringTheMerge() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            let ours = StoreReader.Build.shipped.storeURL.standardizedFileURL.path
            StoreWriter.afterMutateForTests = { at in
                guard at.standardizedFileURL.path == ours else { return }
                StoreWriter.afterMutateForTests = nil
                do {
                    try StoreWriter.updateRecord(storeURL: at, owns: { true }, whoHasIt: { nil }, collection: "printLog",
                                                 id: "INV-2026-0043") { $0["notes"] = .string("typed meanwhile") }
                } catch { Issue.record(error) }
            }
            defer { StoreWriter.afterMutateForTests = nil }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["paidAmount"] == Self.paid)
            #expect(Self.job(await b.book, "INV-2026-0043")["notes"] == .string("typed meanwhile"))
            #expect(Self.job(try await b.cloud.book(b.engine), "INV-2026-0043")["notes"] == .string("typed meanwhile"))
        }
    }

    @Test("deleted here, paid there: stays deleted, and the payment is kept and named")
    func deletedHerePaidThere() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await StoreWriter.updateOffMain(.shipped) { root in
                root["printLog"] = .array(Self.rows(root).filter { $0["id"] != .string("INV-2026-0042") }.map(JSONValue.object))
            }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book).isEmpty)
            #expect(b.kept.map(\.kind) == [.keptDeleted])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
            #expect(await b.sync() == nil)
            #expect(b.kept.count == 1)
        }
    }

    @Test("deleted there, paid here: gone, and this Mac's copy is kept")
    func deletedTherePaidHere() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.delete("INV-2026-0042")
            try await a.send()
            try await b.edit { Self.pay(&$0) }
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book).isEmpty)
            let lost = try #require(b.kept.first)
            #expect(lost.kind == .removed)
            guard case .object(let copy) = lost.record else { Issue.record("no copy"); return }
            #expect(copy["paidAmount"] == Self.paid)
        }
    }

    @Test("a plain delete elsewhere comes in quietly; one of a paid job is kept and said")
    func quietDeletes() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            #expect(await b.sync() == nil)
            a.delete("INV-2026-0043")
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book, "INV-2026-0043").isEmpty)
            #expect(b.kept.map(\.quiet) == [true], "kept on disk")
            #expect(b.shop.syncLossNotice == nil && b.shop.unreviewedSyncLosses == 0, "and not told")
            a.delete("INV-2026-0042")
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.quiet) == [true, nil])
            #expect(b.shop.syncLossNotice?.removed == 1)
        }
    }

    @Test("a phone's change won a tie here, the app was opened again, then a delete elsewhere: told")
    func tieThenRelaunchThenDelete() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.note("theirs"))
            try await a.send()
            #expect(await b.sync() == nil)
            var phone = Self.job(await b.book)
            phone["notes"] = .string("from the phone")
            phone["updatedAt"] = .string(Self.late)
            _ = try await b.shop.foldFromPhone(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(phone)])]),
                                                "tombstones": .array([])])
            b.shop.forgetCloud()
            a.delete("INV-2026-0042")
            try await a.send()
            #expect(await b.sync() == nil)
            let gone = try #require(b.kept.last)
            #expect(gone.kind == .removed && gone.quiet != true)
        }
    }

    @Test("a payment taken off on purpose on another device is no loss: quiet", arguments: [true, false])
    func clearedElsewhere(logged: Bool) async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early) { Self.pay(&$0); if !logged { $0["paymentLog"] = nil } }
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["paidAmount"] == Self.paid)
            // The button's own rule, from the copy that has the payment.
            let out = try await b.engine.clearPayment(order: .object(Self.job(a.book)), orders: Self.rows(a.book).map(JSONValue.object),
                                                      today: "2026-12-24")
            #expect(out.refused == nil)
            guard case .object(let cleared) = out.order else { Issue.record("no job"); return }
            a.edit("INV-2026-0042", Self.late) { $0 = cleared }
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(Self.job(await b.book)["paidAmount"] == .number(0))
            #expect(b.kept.isEmpty, "\(b.kept.map(\.kind))")
            #expect(b.shop.syncLossNotice == nil)
        }
    }

    // MARK: - What beta.48 left behind, and a cloud that went back (review Dec 24: M1, M2, L1, L3, L6)

    @Test("a tie beta.48 noted as agreed: the payment under it is still found")
    func oldTie() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            try await b.edit("won the tie"); try await b.edit("and edited")
            // As beta.48 left it: 6 on both sides, "agreed", and no word of what was sent.
            let url = StoreReader.Build.shipped.storeURL
            var base = SyncBaseline.load(for: url, shopId: try #require(b.shop.cloudShopId))
            base.revs["printLog:INV-2026-0042"] = 6
            base.sent = nil
            base.save(for: url)
            b.shop.forgetCloud()
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.kind) == [.overTheirs])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
        }
    }

    @Test("a phone's change that won a tie here, then a delete elsewhere: kept and told")
    func tieThenDelete() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.note("theirs"))
            try await a.send()
            #expect(await b.sync() == nil)
            // The phone, still on rev 5, sends its own 6 over Wi-Fi; the later one wins here.
            var phone = Self.job(await b.book)
            phone["notes"] = .string("from the phone")
            phone["updatedAt"] = .string(Self.late)
            _ = try await b.shop.foldFromPhone(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(phone)])]),
                                                "tombstones": .array([])])
            #expect(Self.job(await b.book)["notes"] == .string("from the phone"))
            a.delete("INV-2026-0042")
            try await a.send()
            #expect(await b.sync() == nil)
            let gone = try #require(b.kept.last)
            #expect(gone.kind == .removed && gone.quiet != true)
            guard case .object(let copy) = gone.record else { Issue.record("no copy"); return }
            #expect(copy["notes"] == .string("from the phone"))
        }
    }

    @Test("a figure noted on another copy at the same rev is dropped, not kept")
    func tieIsUnknown() {
        let mine: Book = ["id": .string("J"), "rev": .number(8), "notes": .string("mine")]
        let theirs: Book = ["id": .string("J"), "rev": .number(8), "notes": .string("theirs")]
        func after(_ noted: Double) -> [String: Double] {
            SyncBaseline(shopId: "s", revs: ["printLog:J": noted]).agreeing(
                book: ["printLog": .array([.object(mine)])], cloud: ["printLog": .array([.object(theirs)])]).revs
        }
        #expect(after(8).isEmpty)
        #expect(after(7) == ["printLog:J": 7])
    }

    @Test("a cloud that went back and climbed to the same revision is merged again")
    func rollbackToTheSameRev() async throws {
        try await Self.bench { b in
            try await b.edit("sent")
            #expect(await b.sync() == nil)
            let rev = b.cloud.head
            let merged = try #require(b.shop.cloudMerged)
            #expect(merged.rev == rev)
            // Reset, accepted by the shop, then filled again by another computer up to the same revision.
            b.shop.forgetCloud()
            let a = try await b.other()
            a.edit("INV-2026-0043", Self.early, Self.pay)
            b.cloud.base = (rev, try SyncCrypto.seal(a.book, dek: Self.dek))
            b.cloud.chain = []
            try await b.edit("INV-2026-0043") { $0["notes"] = .string("one") }
            try await b.edit("INV-2026-0043") { $0["notes"] = .string("two") }
            #expect(await b.sync() == nil)
            #expect(b.kept.contains { $0.kind == .overTheirs && $0.money?.first?.amount == 100 })
        }
    }

    @Test("a look with no news reads nothing and writes nothing; with news it brings it in")
    func look() async throws {
        try await Self.bench { b in
            let file = StoreReader.Build.shipped.storeURL
            let before = try Data(contentsOf: file)
            // An unreadable book would fail any round that reads it.
            try Data("not a book".utf8).write(to: file)
            await b.shop.sendToCloud(byPerson: false, look: true)
            #expect(b.shop.cloudProblem == nil)
            #expect(try Data(contentsOf: file) == Data("not a book".utf8))
            try before.write(to: file)
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.pay)
            try await a.send()
            await b.shop.sendToCloud(byPerson: false, look: true)
            #expect(Self.job(await b.book)["paidAmount"] == Self.paid)
        }
    }

    @Test("merges nobody pressed for take one backup an hour")
    func backups() async throws {
        try await Self.bench { b in
            let folder = Backups.directory(for: .shipped)
            @MainActor func count() -> Int { Backups.all(in: folder).count }
            let a = try await b.other()
            let start = count()
            for _ in 0..<3 {
                a.edit("INV-2026-0042", Self.early, Self.note("again"))
                try await a.send()
                #expect(await b.sync() == nil)
            }
            #expect(count() == start + 1)
            try await b.shop.mergeBackup(.shipped, now: Date().addingTimeInterval(3700))
            #expect(count() == start + 2)
        }
    }

    @Test("signed in to another shop than the book last synced with: nothing goes by itself, a person's sync does")
    func anotherShop() async throws {
        try await Self.bench { b in
            let url = StoreReader.Build.shipped.storeURL
            SyncBaseline(shopId: "shop_other", revs: [:], sent: [:]).save(for: url)
            try await b.edit("mine")
            #expect(await b.sync() == b.shop.words.callIt("mac.sync_other_shop"))
            #expect(b.cloud.log.isEmpty, "\(b.cloud.log)")
            await b.shop.sendToCloud()
            #expect(b.shop.cloudProblem == nil)
            #expect(await b.sync() == nil)
        }
    }

    @Test("a payment of ours that is on the job again is not asked for twice")
    func enteredAgain() async throws {
        try await Self.bench { b in
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.early, Self.note("one")); a.edit("INV-2026-0042", Self.early, Self.note("two"))
            try await a.send()
            try await b.edit { Self.pay(&$0) }
            #expect(await b.sync() == nil)
            let notice = try #require(b.shop.syncLossNotice)
            @MainActor func said() -> String { SyncLossBanner.said(notice.asOf { b.shop.orderRow($0) }, b.shop.words) }
            #expect(said().contains("100"), "\(said())")
            try await b.edit { Self.pay(&$0) }
            await b.shop.load(.store(.shipped))
            #expect(!said().contains("100"), "\(said())")
        }
    }

    @Test("a phone's payment over the shop's Wi-Fi, under this Mac's newer copy, is kept and named once")
    func phoneOverWifi() async throws {
        try await Self.bench { b in
            var phone = Self.job(await b.book)
            Self.pay(&phone)
            phone["rev"] = .number(6)
            phone["updatedAt"] = .string(Self.early)
            try await b.edit("one"); try await b.edit("two")
            await b.shop.load(.store(.shipped))
            let payload: Book = ["deltas": .array([.object(["collection": .string("printLog"), "record": .object(phone)])]),
                                 "tombstones": .array([])]
            _ = try await b.shop.foldFromPhone(payload)
            #expect(Self.job(await b.book)["notes"] == .string("two"))
            #expect(b.kept.map(\.kind) == [.overTheirs])
            #expect(b.kept.first?.money?.map(\.amount) == [100])
            _ = try await b.shop.foldFromPhone(payload)
            #expect(b.kept.count == 1)
        }
    }

    // MARK: - The rule's own edges

    @Test("a mask in the cloud is not a difference; another job under the same id is not a loss")
    func edges() {
        let mine: Book = ["id": .string("m"), "key": .string("__enc__abc"), "rev": .number(2)]
        let theirs: Book = ["id": .string("m"), "key": .string("__KHAYT_MASKED__"), "rev": .number(2)]
        #expect(ReplacedByOurs.same(mine, theirs, collection: "machines"))
        #expect(SyncBaseline(shopId: "s", revs: [:]).agreeing(
            book: ["machines": .array([.object(mine)])], cloud: ["machines": .array([.object(theirs)])]).revs == ["machines:m": 2])
        #expect(SyncLosses.differentJob(["timestamp": .string(Self.made)], ["timestamp": .string(Self.early)]))
        #expect(!SyncLosses.differentJob(["timestamp": .string("2026-12-01T08:00:00Z")], ["timestamp": .string(Self.made)]))
        #expect(!SyncLosses.differentJob([:], ["timestamp": .string(Self.made)]))
    }
}

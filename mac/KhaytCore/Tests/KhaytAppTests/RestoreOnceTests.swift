import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Dev Hub's two questions about a restore in a shop that syncs (Dec 25): is a job, and its money, ever there
/// twice; and does a customer erased since the backup come back.
extension SendMergesFirstTests {

    static func backup(_ book: Book) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "once-\(UUID().uuidString).json")
        try JSONEncoder().encode(book).write(to: url)
        return url
    }

    static func putBack(_ url: URL, _ b: Bench) async throws {
        _ = try await Restore.restore(backup: url, for: .shipped, engine: b.engine)
        await b.shop.load(b.shop.source)
    }

    /// The lamp is there once, and its payment counts once.
    static func once(_ where_: Comment, _ book: Book) {
        let lamps = rows(book).filter { $0["project"] == .string("Lamp") }
        #expect(lamps.count == 1, where_)
        #expect(lamps.map { $0["invoiceNumber"] ?? .null } == [.string("INV-2026-0043")], where_)
        #expect(rows(book).compactMap { Shop.plainNumber($0["paidAmount"]) }.reduce(0, +) == 100, where_)
        #expect(Set(rows(book).map { "\($0["id"] ?? .null)" }).count == rows(book).count, where_)
    }

    /// Paid, backed up, deleted on another computer, and the delete is here.
    static func deletedPaidLamp(_ b: Bench) async throws -> (backup: URL, other: Other) {
        try await b.edit("INV-2026-0043") { Self.pay(&$0) }
        #expect(await b.sync() == nil)
        let url = try backup(await b.book)
        let a = try await b.other()
        a.delete("INV-2026-0043")
        try await a.send()
        #expect(await b.sync() == nil)
        let gone = !rows(await b.book).contains { $0["project"] == .string("Lamp") }
        #expect(gone)
        return (url, a)
    }

    @Test("the same backup put back twice, with a sync between: the job and its payment are there once")
    func sameBackupTwice() async throws {
        try await Self.bench { b in
            let (url, a) = try await Self.deletedPaidLamp(b)
            defer { try? FileManager.default.removeItem(at: url) }
            for round in 1...2 {
                try await Self.putBack(url, b)
                #expect(await b.sync() == nil)
                Self.once("this Mac, \(round)", await b.book)
                Self.once("the cloud, \(round)", try await b.cloud.book(b.engine))
            }
            try await a.pull()
            Self.once("the other computer", a.book)
        }
    }

    @Test("two computers put the same backup back, neither knowing of the other: once")
    func twoComputers() async throws {
        try await Self.bench { b in
            let (url, a) = try await Self.deletedPaidLamp(b)
            defer { try? FileManager.default.removeItem(at: url) }
            try await a.pull()
            // The other computer's restore, by the same rule, before it hears of this one.
            let held = try JSONValue.decode(Book.self, from: Data(contentsOf: url))
            a.book = RestoreGuard.carryTombstones(
                into: RestoreGuard.prevail(held, over: a.book, restored: BookRecords.keys(held)), from: a.book)
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            try await a.pull(); try await a.send()
            #expect(await b.sync() == nil)
            Self.once("this Mac", await b.book)
            Self.once("the cloud", try await b.cloud.book(b.engine))
            Self.once("the other computer", a.book)
        }
    }

    @Test("a third computer was off, still holds the original, and comes back: once")
    func thirdComputerComesBack() async throws {
        try await Self.bench { b in
            try await b.edit("INV-2026-0043") { Self.pay(&$0) }
            #expect(await b.sync() == nil)
            let off = try await b.other()
            let (url, _) = try await Self.deletedPaidLamp(b)
            defer { try? FileManager.default.removeItem(at: url) }
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            // It worked on the original while it was off.
            off.edit("INV-2026-0043", Self.late, Self.note("changed while off"))
            try await off.pull(); try await off.send()
            #expect(await b.sync() == nil)
            Self.once("this Mac", await b.book)
            Self.once("the cloud", try await b.cloud.book(b.engine))
            Self.once("the third computer", off.book)
        }
    }

    @Test("brought back by a version that chose ids at random, then the backup once more: once")
    func broughtBackBefore() async throws {
        try await Self.bench { b in
            let (url, a) = try await Self.deletedPaidLamp(b)
            defer { try? FileManager.default.removeItem(at: url) }
            try await a.pull()
            guard case .array(var log)? = a.book["printLog"] else { Issue.record("no jobs"); return }
            var lamp = try Self.job(JSONValue.decode(Book.self, from: Data(contentsOf: url)), "INV-2026-0043")
            lamp["id"] = .string("INV-Xk29sLqPz7Rt4")
            log.append(.object(lamp)); a.book["printLog"] = .array(log)
            try await a.send()
            #expect(await b.sync() == nil)
            Self.once("before the restore", await b.book)
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            Self.once("this Mac", await b.book)
            Self.once("the cloud", try await b.cloud.book(b.engine))
        }
    }

    @Test("deleted once more after it came back, and put back again: a new id each time, and once")
    func deletedAgain() async throws {
        try await Self.bench { b in
            let (url, a) = try await Self.deletedPaidLamp(b)
            defer { try? FileManager.default.removeItem(at: url) }
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            try await a.pull()
            let id = try #require(Self.rows(a.book).first { $0["project"] == .string("Lamp") }.flatMap { Shop.plainString($0["id"]) })
            let kept = a.book["tombstones"]
            a.delete(id)
            if case .array(let old)? = kept, case .array(let new)? = a.book["tombstones"] { a.book["tombstones"] = .array(old + new) }
            try await a.send()
            #expect(await b.sync() == nil)
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            Self.once("this Mac", await b.book)
            let now = Self.rows(await b.book).first { $0["project"] == .string("Lamp") }?["id"]
            #expect(now != .string(id) && now != .string("INV-2026-0043"))
        }
    }

    // MARK: - Erased customers

    nonisolated static let person = "Nouf Test"

    /// Three jobs of one customer: a quote, a paid one, and one of somebody else.
    static func withCustomer(_ book: inout Book) {
        func client(_ id: String, _ name: String, _ phone: String) -> JSONValue {
            .object(["id": .string(id), "nameEn": .string(name), "phone": .string(phone), "email": .string("\(id)@example.com"),
                     "rev": .number(1), "updatedAt": .string(made)])
        }
        func job(_ id: String, _ status: String, _ client: String, _ name: String, paid: Double) -> JSONValue {
            .object(["id": .string(id), "project": .string(id), "status": .string(status), "clientId": .string(client), "client": .string(name),
                     "timestamp": .string(made), "updatedAt": .string(made), "rev": .number(2), "price": .number(50),
                     "paidAmount": .number(paid), "notes": .string("")])
        }
        book["clients"] = .array([client("C-1", person, "0501111111"), client("C-2", "Hind Test", "0502222222")])
        if case .array(let log)? = book["printLog"] {
            book["printLog"] = .array(log + [job("J-QUOTE", "quote", "C-1", person, paid: 0), job("J-PAID", "printing", "C-1", person, paid: 40),
                                             job("J-HIND", "quote", "C-2", "Hind Test", paid: 0)])
        }
        book["waitingList"] = .array([.object(["id": .string("W-1"), "clientId": .string("C-1"), "name": .string(person),
                                               "phone": .string("0501111111"), "rev": .number(1), "updatedAt": .string(made)])])
    }

    static func text(_ book: Book) throws -> String { String(decoding: try JSONEncoder().encode(book), as: UTF8.self) }

    @Test("a customer erased since the backup stays erased, here and in the cloud", arguments: [true, false])
    func erasedStaysErased(full: Bool) async throws {
        try await Self.bench({ Self.withCustomer(&$0) }) { b in
            let url = try Self.backup(await b.book)
            defer { try? FileManager.default.removeItem(at: url) }
            let engine = b.engine
            try await StoreWriter.update(storeURL: StoreReader.Build.shipped.storeURL, owns: { true }, whoHasIt: { nil }) { root in
                _ = try await Shop.applyCustomerErase(to: &root, clientId: "C-1", full: full, engine: engine)
            }
            await b.shop.load(b.shop.source)
            #expect(await b.sync() == nil)
            let found = try await RestoreErased.look(backup: JSONValue.decode(Book.self, from: Data(contentsOf: url)),
                                                     book: await b.book, engine: engine)
            #expect(found.erased.map(\.id) == ["C-1"] && found.erased.map(\.full) == [full] && found.unmarked.isEmpty)

            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for (name, book) in [("this Mac", await b.book), ("the cloud", try await b.cloud.book(engine))] {
                let clients = Shop.rows(book, "clients").compactMap(Shop.asObject)
                #expect(clients.map { $0["nameEn"] ?? .null } == [.string("Hind Test")], "\(name)")
                let said = try Self.text(book)
                #expect(!said.contains("C-1@example.com"), "\(name)")
                let quote = Self.job(book, "J-QUOTE"), paid = Self.job(book, "J-PAID")
                #expect(quote["client"] == .string(full ? "" : Self.person), "\(name)")
                #expect(paid["client"] == .string(Self.person), "\(name): a paid job keeps its buyer")
                #expect(Shop.plainString(quote["clientId"]) == nil && Shop.plainString(paid["clientId"]) == nil, "\(name)")
                #expect(Shop.plainString(quote["clientErasedAt"]) != nil, "\(name)")
                #expect(Self.job(book, "J-HIND")["client"] == .string("Hind Test"), "\(name)")
                if full { #expect(!said.contains("0501111111"), "\(name): the phone on the request too") }
            }
        }
    }

    @Test("a customer only deleted, with nothing to say they were erased: the shop is told before the restore")
    func onlyDeleted() async throws {
        try await Self.bench({ book in
            Self.withCustomer(&book)
            book["printLog"] = .array(Self.rows(book).filter { $0["clientId"] != .string("C-1") }.map(JSONValue.object))
        }) { b in
            let held = await b.book
            try await StoreWriter.update(storeURL: StoreReader.Build.shipped.storeURL, owns: { true }, whoHasIt: { nil }) { root in
                root["clients"] = .array(Shop.rows(root, "clients").filter { Shop.recordId($0) != "C-1" })
            }
            await b.shop.load(b.shop.source)
            #expect(await b.sync() == nil)
            let ask = await b.shop.beforeRestore(held, build: .shipped)
            #expect(ask == [b.shop.words.counting(1, "mac.restore_deleted_customers")])
        }
    }

    // MARK: - The cloud first

    @Test("a restore asks the cloud first: what another computer deleted and changed is put back, what it added stays")
    func cloudFirst() async throws {
        try await Self.bench { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            let a = try await b.other()
            a.edit("INV-2026-0042", Self.late, Self.note("changed since"))
            a.delete("INV-2026-0043")
            try await a.send()
            // Not here yet, and nobody pressed Sync.
            let ask = await b.shop.beforeRestore(held, build: .shipped)
            #expect(ask.isEmpty)
            let gone = !Self.rows(await b.book).contains { $0["project"] == .string("Lamp") }
            #expect(gone, "the delete is here before the restore")
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for book in [await b.book, try await b.cloud.book(b.engine)] {
                #expect(Self.rows(book).filter { $0["project"] == .string("Lamp") }.count == 1)
                #expect(Self.job(book)["notes"] == .string(""))
            }
        }
    }

    @Test("the cloud cannot be reached, or is locked: it says so, and nothing is restored until the shop goes on")
    func cloudAway() async throws {
        try await Self.bench { b in
            let held = await b.book
            let say = b.shop.words.callIt("mac.restore_no_cloud")
            let answer = b.shop.cloudFetchForTests
            b.shop.cloudFetchForTests = { _ in throw URLError(.notConnectedToInternet) }
            #expect(await b.shop.beforeRestore(held, build: .shipped) == [say])
            b.shop.cloudFetchForTests = answer
            #expect(await b.shop.beforeRestore(held, build: .shipped).isEmpty)
            b.shop.cloudDek = nil
            #expect(await b.shop.beforeRestore(held, build: .shipped) == [say])

            // Through the button: asked, and the book is untouched.
            let shelf = Backups.directory(for: .shipped)
            try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
            var older = held
            older["printLog"] = .array([])
            try JSONEncoder().encode(older).write(to: shelf.appending(path: "2026-12-01.json"))
            let candidate = Restore.Candidate(filename: "2026-12-01.json", written: Date(), bytes: 1, insurance: nil)
            #expect(await b.shop.restore(candidate) == [say])
            let jobs = Self.rows(await b.book).count
            #expect(jobs == 2)
        }
    }
}

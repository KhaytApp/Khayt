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

    /// What the shop is told it earned, is owed and has, with each job named by its number, not its id.
    static func figures(_ book: Book, _ engine: KhaytEngine) async throws -> [String] {
        let jobs = Shop.rows(book, "printLog"), settings = Shop.settings(book), clients = Shop.rows(book, "clients")
        let vat = try await engine.vatReturn(orders: jobs, expenses: Shop.rows(book, "expenses"), settings: settings, clients: clients,
                                             currencies: [:], from: "2026-12-01", to: "2026-12-31", shopName: "Shop", periodTitle: "December")
        let owed = try await engine.receivables(orders: jobs, settings: settings, clients: clients, currencies: [:], language: "en",
                                                now: ISO8601DateFormatter().date(from: "2026-12-25T10:00:00Z")!)
        var out = [vat.html, "\(owed)"]
        for collection in ["printLog", "clients", "inventory", "giftCards", "loyaltyLedger", "expenses"] {
            out.append("\(collection) \(Shop.rows(book, collection).count)")
        }
        func sum(_ c: String, _ k: String) -> Double {
            Shop.rows(book, c).compactMap { Shop.plainNumber(Shop.asObject($0)?[k]) }.reduce(0, +)
        }
        out.append("stock \(sum("inventory", "weight")) cards \(sum("giftCards", "balance"))")
        for case .object(let row) in jobs {
            guard case .string(let id)? = row["id"], case .string(let number)? = row["invoiceNumber"] else { continue }
            out = out.map { $0.replacingOccurrences(of: id, with: number) }
        }
        return out
    }

    @Test("the same backup put back twice: VAT, what customers owe, stock and gift cards are what they were")
    func figuresOnce() async throws {
        try await Self.bench({ book in
            Self.withCustomer(&book)
            book["inventory"] = .array([.object(["id": .string("SP-1"), "material": .string("PLA"), "weight": .number(640), "cost": .number(90),
                                                 "rev": .number(1), "updatedAt": .string(Self.made)])])
            book["giftCards"] = .array([.object(["id": .string("GC-1"), "code": .string("GIFT-1"), "balance": .number(75), "amount": .number(75),
                                                 "issuedTo": .string("C-2"), "rev": .number(1), "updatedAt": .string(Self.made)])])
            if case .object(var s)? = book["settings"] {
                s["enableVat"] = .bool(true); s["vatPct"] = .number(15); s["currency"] = .string("SAR")
                book["settings"] = .object(s)
            }
        }) { b in
            // One paid bill, one still owed, both with a customer.
            try await b.edit("INV-2026-0043") { Self.pay(&$0); $0["clientId"] = .string("C-2"); $0["status"] = .string("completed"); $0["completedAt"] = .string("2026-12-20T09:00:00.000Z") }
            try await b.edit("INV-2026-0042") { $0["clientId"] = .string("C-2"); $0["status"] = .string("completed"); $0["completedAt"] = .string("2026-12-20T09:00:00.000Z") }
            #expect(await b.sync() == nil)
            let url = try Self.backup(await b.book)
            defer { try? FileManager.default.removeItem(at: url) }
            let was = try await Self.figures(await b.book, b.engine)
            let a = try await b.other()
            var tombs: [JSONValue] = []
            for (collection, id) in [("printLog", "INV-2026-0042"), ("printLog", "INV-2026-0043"), ("inventory", "SP-1"), ("giftCards", "GC-1"), ("clients", "C-2")] {
                a.book[collection] = .array(Shop.rows(a.book, collection).filter { Shop.recordId($0) != id })
                tombs.append(.object(["collection": .string(collection), "id": .string(id), "rev": .number(9),
                                      "deletedAt": .string("2099-01-01T00:00:00.000Z")]))
            }
            a.book["tombstones"] = .array(tombs)
            try await a.send()
            #expect(await b.sync() == nil)
            let without = try await Self.figures(await b.book, b.engine)
            #expect(without != was, "the deletes are here, and the figures show it")
            for round in 1...2 {
                try await Self.putBack(url, b)
                #expect(await b.sync() == nil)
                let here = try await Self.figures(await b.book, b.engine)
                let cloud = try await Self.figures(try await b.cloud.book(b.engine), b.engine)
                for (i, line) in was.enumerated() {
                    #expect(here[i] == line, "this Mac, \(round)")
                    #expect(cloud[i] == line, "the cloud, \(round)")
                }
            }
        }
    }

    @Test("two jobs without a number, taken at the same moment, are never joined: both stay, and the shop is told")
    func neverJoined() async throws {
        func bare(_ id: String, _ name: String) -> JSONValue {
            .object(["id": .string(id), "project": .string(name), "status": .string("pending"), "timestamp": .string(Self.made),
                     "updatedAt": .string(Self.made), "rev": .number(2), "price": .number(20), "paidAmount": .number(0), "notes": .string("")])
        }
        try await Self.bench({ _ in }, adding: [bare("ORD-a", "Hook")]) { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            let a = try await b.other()
            a.delete("ORD-a")
            if case .array(let log)? = a.book["printLog"] { a.book["printLog"] = .array(log + [bare("ORD-b", "Shelf")]) }
            try await a.send()
            #expect(await b.sync() == nil)
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [b.shop.words.counting(1, "mac.restore_maybe_twice")])
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for book in [await b.book, try await b.cloud.book(b.engine)] {
                #expect(Self.rows(book).filter { $0["project"] == .string("Hook") }.count == 1)
                #expect(Self.rows(book).filter { $0["project"] == .string("Shelf") }.count == 1, "the other job is not written over")
            }
        }
    }

    @Test("two jobs of the backup that fit the same one: neither is joined with it")
    func twoThatFit() {
        func job(_ id: String, _ number: String) -> [String: JSONValue] {
            ["id": .string(id), "invoiceNumber": .string(number), "timestamp": .string(Self.made)]
        }
        let old = job("J-1", "INV-1")
        let one = BookRecords.index(["printLog": .array([.object(job("J-x", "INV-1"))])])
        #expect(RestoreGuard.sameJob(old, id: "J-1", in: one)?["id"] == .string("J-x"))
        let two = BookRecords.index(["printLog": .array([.object(job("J-x", "INV-1")), .object(job("J-y", "INV-1"))])])
        #expect(RestoreGuard.sameJob(old, id: "J-1", in: two) == nil)
        let other = BookRecords.index(["printLog": .array([.object(job("J-x", "INV-2"))])])
        #expect(RestoreGuard.sameJob(old, id: "J-1", in: other) == nil)
        #expect(RestoreGuard.sameJob(old, id: "J-1", in: one, others: ["printLog:J-x"]) == nil, "the backup holds both: two jobs")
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

    @Test("an erase undone since the backup: the customer is there whole, once, and nothing is asked")
    func eraseUndone() async throws {
        try await Self.bench({ Self.withCustomer(&$0) }) { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            let engine = b.engine, store = StoreReader.Build.shipped.storeURL
            var erased: ErasedCustomer?
            try await StoreWriter.update(storeURL: store, owns: { true }, whoHasIt: { nil }) { root in
                erased = try await Shop.applyCustomerErase(to: &root, clientId: "C-1", full: true, engine: engine)
            }
            let taken = try #require(erased)
            await b.shop.load(b.shop.source)
            #expect(await b.sync() == nil)
            try StoreWriter.update(storeURL: store, owns: { true }, whoHasIt: { nil }) { root in
                Shop.applyCustomerUnerase(to: &root, taken)
            }
            await b.shop.load(b.shop.source)
            #expect(await b.sync() == nil)
            #expect(await b.shop.beforeRestore(held, build: .shipped).isEmpty)
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for book in [await b.book, try await b.cloud.book(engine)] {
                let nouf = Shop.rows(book, "clients").compactMap(Shop.asObject).filter { $0["nameEn"] == .string(Self.person) }
                #expect(nouf.count == 1)
                #expect(nouf.first?["phone"] == .string("0501111111"))
                for id in ["J-QUOTE", "J-PAID"] {
                    let job = Self.job(book, id)
                    #expect(job["client"] == .string(Self.person))
                    #expect(job["clientId"] == nouf.first?["id"])
                    #expect(Shop.plainString(job["clientErasedAt"]) == nil)
                }
                #expect(Shop.rows(book, "waitingList").count == 1)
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
            let ask = await b.shop.beforeRestore(held, build: .shipped).lines
            #expect(ask.count == 1 && ask.first?.contains(Self.person) == true && ask.first?.contains("{") == false, "named: \(ask)")
        }
    }

    @Test("the customers who come back are named: five at most, then how many more")
    func namesOfTheDeleted() async throws {
        try await Self.bench { b in
            let ids = (1...7).map { "K-\($0)" }
            let book: Book = ["clients": .array(ids.map { .object(["id": .string($0), "nameEn": .string("Buyer \($0)")]) })]
            let five = RestoreErased.names(Array(ids.prefix(5)), in: book, words: b.shop.words)
            #expect(five.contains("Buyer K-1") && five.contains("Buyer K-5") && !five.contains("more"))
            let seven = RestoreErased.names(ids, in: book, words: b.shop.words)
            #expect(seven.contains("Buyer K-5") && !seven.contains("Buyer K-6") && seven.contains("2 more"))
            // No name on the record: something to know them by.
            let bare: Book = ["clients": .array([.object(["id": .string("K-9"), "phone": .string("0503333333")])])]
            #expect(RestoreErased.names(["K-9"], in: bare, words: b.shop.words).contains("0503333333"))
        }
    }

    // MARK: - An erase elsewhere, or with no job left to say so

    /// C-1 erased on the other computer and sent. `marked` false: by an app from before the mark.
    static func erasedElsewhere(_ b: Bench, full: Bool = true, marked: Bool = true) async throws {
        let a = try await b.other()
        var theirs = a.book
        _ = try await Shop.applyCustomerErase(to: &theirs, clientId: "C-1", full: full, engine: b.engine)
        // What the write door does there: a changed job goes up one.
        let before = BookRecords.index(a.book)
        for list in ["printLog", "waitingList"] {
            theirs[list] = .array(Shop.rows(theirs, list).map { row in
                guard case .object(var o) = row, case .string(let id)? = o["id"], let was = before[list + ":" + id], was != o else { return row }
                o["rev"] = .number(BookRecords.rev(was) + 1)
                o["updatedAt"] = .string(late)
                return .object(o)
            })
        }
        if Shop.rows(theirs, "waitingList").isEmpty {
            theirs["tombstones"] = .array(Shop.rows(theirs, "tombstones") + [.object([
                "id": .string("W-1"), "collection": .string("waitingList"), "rev": .number(1), "deletedAt": .string(late)])])
        }
        if !marked {
            theirs["tombstones"] = .array(Shop.rows(theirs, "tombstones").map { row in
                guard case .object(var o) = row else { return row }
                o[ErasedMark.key] = nil
                return .object(o)
            })
        }
        a.book = theirs
        try await a.send()
    }

    @Test("erased on another computer while this Mac was offline, Restore Anyway, then a sync: they stay erased", arguments: [true, false])
    func erasedWhileAway(marked: Bool) async throws {
        try await Self.bench({ Self.withCustomer(&$0) }) { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            try await Self.erasedElsewhere(b, marked: marked)
            let answer = b.shop.cloudFetchForTests
            b.shop.cloudFetchForTests = { _ in throw URLError(.notConnectedToInternet) }
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [b.shop.words.callIt("mac.restore_no_cloud")])
            try await Self.putBack(url, b)
            let back = try Self.text(await b.book)
            #expect(back.contains("0501111111"), "nothing here could know yet")

            b.shop.cloudFetchForTests = answer
            #expect(await b.sync() == nil)
            #expect(await b.sync() == nil)
            for (name, book) in [("this Mac", await b.book), ("the cloud", try await b.cloud.book(b.engine))] {
                let names = Shop.rows(book, "clients").compactMap(Shop.asObject).map { $0["nameEn"] ?? .null }
                #expect(names == [.string("Hind Test")], "\(name)")
                for id in ["J-QUOTE", "J-PAID"] {
                    #expect(Shop.plainString(Self.job(book, id)["clientErasedAt"]) != nil, "\(name) \(id)")
                    #expect(Shop.plainString(Self.job(book, id)["clientId"]) == nil, "\(name) \(id)")
                }
                #expect(Self.job(book, "J-QUOTE")["client"] == .string(""), "\(name)")
                let said = try Self.text(book)
                #expect(!said.contains("0501111111") && !said.contains("C-1@example.com"), "\(name)")
                #expect(Self.job(book, "J-HIND")["client"] == .string("Hind Test"), "\(name)")
            }
        }
    }

    @Test("a job took nobody's name back: the cloud's erased copy stands where the customer can't be told")
    func erasedJobIsTheClouds() {
        let ours: Book = ["printLog": .array([.object(["id": .string("J"), "rev": .number(9), "clientId": .string("C"), "client": .string("Nouf Test")])])]
        let cloud: Book = ["printLog": .array([.object(["id": .string("J"), "rev": .number(9), "client": .string(""), "clientErasedAt": .string(Self.late)])])]
        var held = RestoreGuard.Pending(at: Self.late, records: ["printLog:J"])
        let out = RestoreGuard.hold(ours, over: cloud, pending: &held).book
        #expect(Self.job(out, "J")["client"] == .string("") && Self.job(out, "J")["rev"] == .number(9))
        // A living customer of this book on the job: the restore wins as for any other.
        var living = ours
        living["clients"] = .array([.object(["id": .string("C"), "nameEn": .string("Nouf Test")])])
        var again = RestoreGuard.Pending(at: Self.late, records: ["printLog:J"])
        #expect(Self.job(RestoreGuard.hold(living, over: cloud, pending: &again).book, "J")["client"] == .string("Nouf Test"))
    }

    @Test("erased, and their jobs deleted since: the mark on the deletion says it, and an older book's is asked about", arguments: [true, false])
    func erasedThenJobsDeleted(marked: Bool) async throws {
        try await Self.bench({ Self.withCustomer(&$0) }) { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            let engine = b.engine, store = StoreReader.Build.shipped.storeURL
            try await StoreWriter.update(storeURL: store, owns: { true }, whoHasIt: { nil }) { root in
                _ = try await Shop.applyCustomerErase(to: &root, clientId: "C-1", full: true, engine: engine)
            }
            try StoreWriter.update(storeURL: store, owns: { true }, whoHasIt: { nil }) { root in
                root["printLog"] = .array(Shop.rows(root, "printLog").filter { !["J-QUOTE", "J-PAID"].contains(Shop.recordId($0) ?? "") })
                if !marked {
                    root["tombstones"] = .array(Shop.rows(root, "tombstones").map { row in
                        guard case .object(var o) = row else { return row }
                        o[ErasedMark.key] = nil
                        return .object(o)
                    })
                }
            }
            let mark = ErasedMark.marks(await b.book)["C-1"]
            #expect((mark?.full == true) == marked)
            let tombs = try Self.text(["tombstones": (await b.book)["tombstones"] ?? .null])
            #expect(!tombs.contains(Self.person) && !tombs.contains("0501111111"), "no name in the mark")
            await b.shop.load(b.shop.source)
            #expect(await b.sync() == nil)
            if marked { #expect(ErasedMark.marks(try await b.cloud.book(engine))["C-1"]?.full == true, "the cloud has the mark") }

            let ask = await b.shop.beforeRestore(held, build: .shipped).lines
            if marked { #expect(ask.isEmpty) } else { #expect(ask.first?.contains(Self.person) == true) }
            guard marked else { return }
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for (name, book) in [("this Mac", await b.book), ("the cloud", try await b.cloud.book(engine))] {
                #expect(!(try Self.text(book)).contains("0501111111"), "\(name)")
                let quotes = Self.rows(book).filter { $0["project"] == .string("J-QUOTE") }
                #expect(quotes.count == 1 && quotes.first?["client"] == .string(""), "\(name)")
            }
        }
    }

    @Test("a customer who never had a job, erased: they stay erased")
    func erasedWithoutJobs() async throws {
        try await Self.bench({ book in
            Self.withCustomer(&book)
            book["printLog"] = .array(Self.rows(book).filter { $0["clientId"] != .string("C-1") }.map(JSONValue.object))
        }) { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            try await Self.erasedElsewhere(b)
            #expect(await b.sync() == nil)
            #expect(await b.shop.beforeRestore(held, build: .shipped).isEmpty)
            try await Self.putBack(url, b)
            #expect(await b.sync() == nil)
            for book in [await b.book, try await b.cloud.book(b.engine)] {
                #expect(!(try Self.text(book)).contains("0501111111"))
            }
        }
    }

    // MARK: - What was added since, the counters and the shelf

    @Test("jobs added since: the next invoice takes none of their numbers, and the shelf goes back to the backup's")
    func countersAndShelf() async throws {
        let year = Calendar.book.component(.year, from: Date())
        try await Self.bench({ book in
            guard case .object(var s)? = book["settings"] else { return }
            s["invNumNext"] = .number(44); s["invNumYear"] = .number(Double(year))
            s["storefront"] = .object(["stockQty": .object(["P-1": .number(8)])])
            book["settings"] = .object(s)
        }) { b in
            let url = try Self.backup(await b.book)
            defer { try? FileManager.default.removeItem(at: url) }
            let number = "INV-\(year)-0051"
            try await StoreWriter.updateOffMain(.shipped) { root in
                root["printLog"] = .array(Shop.rows(root, "printLog") + [.object([
                    "id": .string("J-LATER"), "project": .string("Later"), "status": .string("pending"), "invoiceNumber": .string(number),
                    "timestamp": .string(SendMergesFirstTests.made), "updatedAt": .string(SendMergesFirstTests.made), "rev": .number(1),
                    "price": .number(10), "paidAmount": .number(0)])])
                guard case .object(var s)? = root["settings"] else { return }
                s["invNumNext"] = .number(52)
                s["storefront"] = .object(["stockQty": .object(["P-1": .number(3)])])
                root["settings"] = .object(s)
            }
            await b.shop.load(b.shop.source)
            try await Self.putBack(url, b)
            let now = await b.book
            #expect(Restore.value(at: ["settings", "invNumNext"], in: now) == .number(52))
            #expect(Restore.value(at: ["settings", "storefront", "stockQty", "P-1"], in: now) == .number(8))
            #expect(Self.job(now, "J-LATER")["invoiceNumber"] == .string(number), "added since, and kept")
        }
    }

    @Test("added here and not sent, the cloud away, Restore Anyway: it is still in the book, once, and goes up later")
    func addedAndUnsent() async throws {
        try await Self.bench { b in
            let held = await b.book
            let url = try Self.backup(held)
            defer { try? FileManager.default.removeItem(at: url) }
            let answer = b.shop.cloudFetchForTests
            b.shop.cloudFetchForTests = { _ in throw URLError(.notConnectedToInternet) }
            try await StoreWriter.updateOffMain(.shipped) { root in
                root["printLog"] = .array(Shop.rows(root, "printLog") + [.object([
                    "id": .string("J-NEW"), "project": .string("Unsent"), "status": .string("pending"),
                    "timestamp": .string(SendMergesFirstTests.made), "updatedAt": .string(SendMergesFirstTests.made), "rev": .number(1),
                    "price": .number(10), "paidAmount": .number(0)])])
                root["clients"] = .array(Shop.rows(root, "clients") + [.object([
                    "id": .string("C-NEW"), "nameEn": .string("New Buyer"), "rev": .number(1)])])
            }
            await b.shop.load(b.shop.source)
            try await Self.putBack(url, b)
            b.shop.cloudFetchForTests = answer
            #expect(await b.sync() == nil)
            for book in [await b.book, try await b.cloud.book(b.engine)] {
                #expect(Self.rows(book).filter { $0["project"] == .string("Unsent") }.count == 1)
                #expect(Shop.rows(book, "clients").compactMap(Shop.asObject).filter { $0["nameEn"] == .string("New Buyer") }.count == 1)
            }
        }
    }

    @Test("a shop that syncs with nothing gets the backup as it was: what was added since goes")
    func unlinkedIsReplaced() async throws {
        var book = Self.start("unused")
        if case .object(var s)? = book["settings"] { s["cloud"] = nil; book["settings"] = .object(s) }
        try await withPerfBook(book) { shop, store in
            var old = try StoreWriter.readBook(store).1
            old["printLog"] = .array(Self.rows(old).filter { $0["project"] != .string("Lamp") }.map(JSONValue.object))
            let url = try Self.backup(old)
            defer { try? FileManager.default.removeItem(at: url) }
            _ = try await Restore.restore(backup: url, for: .shipped, engine: try KhaytEngine())
            await shop.load(shop.source)
            let now = try StoreWriter.readBook(store).1
            #expect(Self.rows(now).map { $0["project"] ?? .null } == [.string("Desk sign")])
        }
    }

    @Test("stopped after the note and before the book: nothing was restored, and the next sync changes nothing")
    func stoppedBetween() async throws {
        try await Self.bench { b in
            try await b.edit("after the backup")
            #expect(await b.sync() == nil)
            let before = Self.rows(await b.book)
            try RestoreGuard.markPending(["printLog:INV-2026-0042", "printLog:INV-2026-0043"], for: StoreReader.Build.shipped.storeURL)
            #expect(await b.sync() == nil)
            let after = Self.rows(await b.book)
            #expect(after == before)
            #expect(Self.rows(try await b.cloud.book(b.engine)).map { $0["notes"] ?? .null } == before.map { $0["notes"] ?? .null })
        }
    }

    static func setRole(_ role: String, _ b: Bench) async throws {
        try await StoreWriter.updateOffMain(.shipped) { root in
            guard case .object(var s)? = root["settings"], case .object(var c)? = s["cloud"] else { return }
            c["role"] = .string(role)
            s["cloud"] = .object(c)
            root["settings"] = .object(s)
        }
        await b.shop.load(b.shop.source)
    }

    @Test("a shop waiting to be deleted is told that nothing goes up, and not that the cloud is away")
    func deletingIsTold() async throws {
        try await Self.bench { b in
            defer { b.shop.forgetDeletionMemo() }
            let held = await b.book
            guard case .string(let id)? = Restore.value(at: ["settings", "cloud", "shopId"], in: held) else { Issue.record("no shop"); return }
            // Asked just now, so nothing asks the real cloud.
            UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: Shop.deletionMemoKey(url: "https://cloud.example.com", shopId: id) + ".asked")
            #expect(b.shop.restoreWhat("D") == b.shop.words.callIt("mac.restore_what_synced", ["date": .string("D")]))
            b.shop.cloudDeletionMemo = .init(deleteAfter: "2099-01-01T00:00:00.000Z", readOnly: true)
            #expect(b.shop.restoreWhat("D") == b.shop.words.callIt("mac.restore_what_here", ["date": .string("D")]))
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [b.shop.words.callIt("mac.restore_shop_deleting")])
        }
    }

    @Test("a view-only account is told so, and not that the cloud is away")
    func viewerIsTold() async throws {
        try await Self.bench { b in
            let held = await b.book
            try await Self.setRole("viewer", b)
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [b.shop.words.callIt("mac.restore_viewer")])
            #expect(b.shop.restoreWhat("D") == b.shop.words.callIt("mac.restore_what_here", ["date": .string("D")]))
            b.shop.cloudFetchForTests = { _ in throw URLError(.notConnectedToInternet) }
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [b.shop.words.callIt("mac.restore_no_cloud")])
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
            let ask = await b.shop.beforeRestore(held, build: .shipped).lines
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
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [say])
            b.shop.cloudFetchForTests = answer
            #expect(await b.shop.beforeRestore(held, build: .shipped).isEmpty)
            b.shop.cloudDek = nil
            #expect(await b.shop.beforeRestore(held, build: .shipped).lines == [say])

            // Through the button: asked, and the book is untouched.
            let shelf = Backups.directory(for: .shipped)
            try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
            var older = held
            older["printLog"] = .array([])
            try JSONEncoder().encode(older).write(to: shelf.appending(path: "2026-12-01.json"))
            let candidate = Restore.Candidate(filename: "2026-12-01.json", written: Date(), bytes: 1, insurance: nil)
            #expect(await b.shop.restore(candidate).lines == [say])
            let jobs = Self.rows(await b.book).count
            #expect(jobs == 2)
        }
    }

    @Test("a file that is no backup is refused before anything is asked, from this Mac's shelf and from off-site")
    func noBookIsRefusedFirst() async throws {
        try await Self.bench({ Self.withPeople(&$0) }) { b in
            // Asked about as an empty book, it would have said that the cloud is away.
            b.shop.cloudFetchForTests = { _ in throw URLError(.notConnectedToInternet) }
            let held = await b.book
            let shelf = Backups.directory(for: .shipped)
            try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
            let folder = FileManager.default.temporaryDirectory.appending(path: "khayt-no-book-\(UUID().uuidString)")
            let offsite = b.shop.offsite, was = offsite.settings
            defer { offsite.settings = was; try? FileManager.default.removeItem(at: folder) }
            offsite.settings = .init(enabled: false, destination: .folder, folderPath: folder.path)
            let failed = b.shop.words.callIt("mac.restore_failed")
            for text in ["{\"printLog\": [", "[]", "{\"name\": \"khayt\"}"] {
                try Data(text.utf8).write(to: shelf.appending(path: "2026-12-01.json"))
                let old = Restore.Candidate(filename: "2026-12-01.json", written: Date(), bytes: 1, insurance: nil)
                #expect(await b.shop.restore(old).isEmpty, "\(text)")
                #expect(b.shop.spendProblem?.hasPrefix(failed) == true, "\(text)")
                #expect(b.shop.spendNote == nil)

                let sent = try await OffsiteBackup.run(book: Data(text.utf8), dek: b.shop.cloudDek, day: "2026-12-01",
                                                       createdAt: "2026-12-01T01:00:00Z", to: FolderDestination(root: folder))
                var asked = RestoreQuestion.none
                let done = await b.shop.restoreOffsite(.init(name: sent.name, bytes: 1, modified: nil), asked: &asked)
                #expect(!done && asked.isEmpty, "\(text)")
                #expect(offsite.problem?.hasPrefix(failed) == true, "\(text)")
            }
            #expect(await b.book == held)
        }
    }

    // MARK: - The people of a backup

    /// Noura owns the shop (PIN 1111), Reem works in it (3333). The lock is off: the PIN is asked all the same.
    static func withPeople(_ book: inout Book) {
        book["operators"] = .array([OperatorLockTests.op("OP-o", "Noura", roleKey: "owner", pin: "1111"),
                                    OperatorLockTests.op("OP-x", "Reem", roleKey: "operator", pin: "3333")])
    }

    /// The book as it was when Noura's PIN was 9999, on the shelf.
    static func shelved(_ book: Book, _ change: (inout Book) -> Void) throws -> Restore.Candidate {
        var old = book
        change(&old)
        let shelf = Backups.directory(for: .shipped)
        try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
        try JSONEncoder().encode(old).write(to: shelf.appending(path: "2026-12-01.json"))
        return Restore.Candidate(filename: "2026-12-01.json", written: Date(), bytes: 1, insurance: nil)
    }

    static func otherPin(_ book: inout Book) {
        book["operators"] = .array([OperatorLockTests.op("OP-o", "Noura", roleKey: "owner", pin: "9999")])
    }

    @Test("a backup with other PINs: an owner's PIN of today, or everything but the people")
    func peopleAskOwner() async throws {
        try await Self.bench({ Self.withPeople(&$0) }) { b in
            b.shop.lockDefaults = UserDefaults(suiteName: "khayt.lock.test.\(UUID().uuidString)")!
            let held = await b.book
            let old = try Self.shelved(held, Self.otherPin)
            try await b.edit("after the backup")

            let ask = await b.shop.restore(old)
            #expect(ask.owner && ask.lines.isEmpty)
            #expect(Self.job(await b.book)["notes"] == .string("after the backup"), "asked, and nothing restored")

            // Without a PIN: the jobs come back, the people stay, and it is said.
            #expect(await b.shop.restore(old, goOn: true).isEmpty)
            var now = await b.book
            #expect(Self.job(now)["notes"] != .string("after the backup"))
            #expect(now["operators"] == held["operators"])
            #expect((b.shop.spendNote ?? "").contains(b.shop.words.callIt("mac.restore_people_kept")))

            // The PIN of the backup opens nothing, nor does somebody who isn't an owner.
            for typed in ["9999", "3333", ""] {
                let (result, proof) = await b.shop.proveOwner(typed, recovery: false)
                #expect(result == .wrong && proof == nil)
            }
            let (result, proof) = await b.shop.proveOwner("1111", recovery: false)
            #expect(result == .ok)
            let given = try #require(proof)
            #expect(await b.shop.restore(old, goOn: true, owner: given).isEmpty)
            now = await b.book
            let people = Shop.rows(now, "operators")
            #expect(people.count == 1)
            guard case .object(let noura)? = people.first, case .string(let hash)? = noura["pinHash"] else { Issue.record("no PIN"); return }
            #expect(PinHash.verify("1111", hash) && !PinHash.verify("9999", hash), "the PIN just given still opens it")
            #expect(!(b.shop.spendNote ?? "").contains(b.shop.words.callIt("mac.restore_people_kept")))
        }
    }

    @Test("an owner who was a manager in the backup: the level is the backup's, the PIN they gave stays theirs")
    func provenOwnerWasManager() async throws {
        try await Self.bench({ Self.withPeople(&$0) }) { b in
            b.shop.lockDefaults = UserDefaults(suiteName: "khayt.lock.test.\(UUID().uuidString)")!
            let old = try Self.shelved(await b.book) { book in
                book["operators"] = .array([OperatorLockTests.op("OP-o", "Noura", roleKey: "manager", pin: "9999"),
                                            OperatorLockTests.op("OP-b", "Basma", roleKey: "owner", pin: "7777")])
            }
            #expect(await b.shop.restore(old).owner)
            let (_, proof) = await b.shop.proveOwner("1111", recovery: false)
            let given = try #require(proof)
            #expect(await b.shop.restore(old, goOn: true, owner: given).isEmpty)
            let people = Shop.rows(await b.book, "operators").compactMap(Shop.asObject)
            #expect(people.count == 2)
            for (id, level, pin) in [("OP-o", "manager", "1111"), ("OP-b", "owner", "7777")] {
                guard let one = people.first(where: { $0["id"] == .string(id) }), case .string(let hash)? = one["pinHash"] else {
                    Issue.record("\(id) is missing"); continue
                }
                #expect(one["roleKey"] == .string(level), "\(id)")
                #expect(PinHash.verify(pin, hash), "\(id)")
            }
        }
    }

    @Test("the restore itself keeps the people, whoever calls it without a proof")
    func peopleStayByDefault() async throws {
        try await Self.bench({ Self.withPeople(&$0) }) { b in
            let held = await b.book
            var old = held
            Self.otherPin(&old)
            var kept = false
            _ = try await Restore.restore(backup: try Self.backup(old), for: .shipped, engine: b.engine) { kept = $0 }
            await b.shop.load(b.shop.source)
            #expect(kept)
            let now = await b.book
            #expect(now["operators"] == held["operators"])
        }
    }

    @Test("the same people, and the lock was on: nothing is asked, and it starts at the PIN screen")
    func lockComesBack() async throws {
        try await Self.bench({ Self.withPeople(&$0) }) { b in
            let old = try Self.shelved(await b.book) { book in
                guard case .object(var settings)? = book["settings"] else { return }
                settings["operatorLockEnabled"] = .bool(true)
                settings["activeOperatorId"] = .string("OP-o")
                book["settings"] = .object(settings)
            }
            #expect(await b.shop.restore(old).isEmpty)
            #expect(b.shop.lockSwitchedOn && b.shop.signedIn == nil)
            let now = await b.book
            #expect(Restore.value(at: ["settings", "activeOperatorId"], in: now) == .null)
        }
    }
}

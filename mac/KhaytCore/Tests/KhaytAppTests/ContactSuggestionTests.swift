import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// "Looks like <customer>?" on the Mac (#2961, Figma page 32): a typed request
/// whose email or phone is a customer's is filed on a customer of its OWN and
/// asked about; never linked by itself. Through the real import
/// (`putOnlineOrder`) and the shared rule (`contactSuggestionOf`).
extension QuoteFormImportTests {

    static let sara: JSONValue = .object([
        "id": .string("CLI-sara"), "nameEn": .string("Sara Al-Qahtani"),
        "email": .string("sara.q@example.com"), "phone": .string("0501231234"),
    ])

    static func typedRequest(email: String, phone: String = "") -> CloudIntake.Item {
        var p: [String: JSONValue] = ["title": .string("Quote request"), "source": .string("quote-form"),
                                      "name": .string("Sara A."), "email": .string(email)]
        if !phone.isEmpty { p["phone"] = .string(phone) }
        return CloudIntake.Item(id: "q-\(UUID().uuidString.prefix(6))", payload: .object(p), createdAt: nil)
    }

    /// Import one typed request into a scratch book that already has Sara.
    static func importBesideSara(_ item: CloudIntake.Item) async throws -> (Scratch, [String: JSONValue]) {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        try await StoreWriter.update(storeURL: scratch.store, owns: { true }, whoHasIt: { nil }) { root in
            root["clients"] = .array([Self.sara])
        }
        let order = try await Shop.onlineOrder(item, products: [], stock: .object([:]), engine: engine)
        try await StoreWriter.update(storeURL: scratch.store, owns: { true }, whoHasIt: { nil }) { root in
            _ = try await Shop.putOnlineOrder(order, input: Self.input, paid: false, into: &root,
                                              engine: engine, now: Date())
        }
        return (scratch, try #require(try scratch.jobs().first))
    }

    @Test("a stranger typing a customer's email gets a customer of their own, and the job asks — never linked")
    func strangerWithCustomersEmail() async throws {
        let (scratch, job) = try await Self.importBesideSara(Self.typedRequest(email: "Sara.Q@example.com"))
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        #expect(job["clientId"] != .string("CLI-sara"), "the quote was filed on Sara")
        guard case .object(let s)? = job["contactSuggestion"] else { Issue.record("no question on the job"); return }
        #expect(s["clientId"] == .string("CLI-sara"))
        #expect(s["matched"] == .string("email"))
        #expect(s["preselect"] == .bool(false), "only email AND phone pre-select Link")
        #expect(s["madeClientId"] == job["clientId"])
        // The made customer as written, for Link's "untouched" check: the
        // record without what the book moves, and it reads as untouched.
        guard case .object(let madeAs)? = s["madeAs"] else { Issue.record("no madeAs snapshot"); return }
        #expect(madeAs["id"] == nil && madeAs["rev"] == nil && madeAs["updatedAt"] == nil)
        let made = Shop.rows(try scratch.read(), "clients").first { Shop.recordId($0) == Shop.plainString(job["clientId"]) }
        let engine = try KhaytEngine()
        let untouched = try await engine.madeClientRemovable(
            store: ["clients": .array(Shop.rows(try scratch.read(), "clients")), "printLog": .array([.object(job)])],
            job: .object(job))
        #expect(untouched.ok, Comment(rawValue: "a fresh import's own customer should be removable: \(untouched.reason) \(String(describing: made))"))
        let clients = Shop.rows(try scratch.read(), "clients")
        #expect(clients.count == 2, "the request should have a customer of its own")
        // Chased by nobody until it is answered.
        let ids = Set(clients.compactMap(Shop.recordId))
        #expect(Shop.suggestionPending(.object(job), clientIds: ids))
    }

    @Test("the same stranger again, while the first request waits: the customer made then, not a second one")
    func repeatRequestReusesMadeCustomer() async throws {
        let engine = try KhaytEngine()
        let (scratch, first) = try await Self.importBesideSara(Self.typedRequest(email: "sara.q@example.com"))
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let order = try await Shop.onlineOrder(Self.typedRequest(email: "SARA.Q@example.com"),
                                               products: [], stock: .object([:]), engine: engine)
        try await StoreWriter.update(storeURL: scratch.store, owns: { true }, whoHasIt: { nil }) { root in
            _ = try await Shop.putOnlineOrder(order, input: Self.input, paid: false, into: &root,
                                              engine: engine, now: Date())
        }
        let jobs = try scratch.jobs()
        #expect(jobs.count == 2)
        let second = try #require(jobs.first { $0["id"] != first["id"] })
        #expect(second["clientId"] == first["clientId"], "a second customer was made for the same stranger")
        #expect(Shop.rows(try scratch.read(), "clients").count == 2, "Sara and one made customer, no more")
        guard case .object(let s)? = second["contactSuggestion"] else { Issue.record("the second request is not asked"); return }
        #expect(s["madeClientId"] == first["clientId"])
        #expect(s["madeAs"] != nil)
    }

    @Test("email and phone both a customer's: Link starts chosen, but it is still not linked")
    func bothPreselectButNotLinked() async throws {
        let (scratch, job) = try await Self.importBesideSara(
            Self.typedRequest(email: "sara.q@example.com", phone: "+966 50 123 1234"))
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        #expect(job["clientId"] != .string("CLI-sara"))
        guard case .object(let s)? = job["contactSuggestion"] else { Issue.record("no question"); return }
        #expect(s["matched"] == .string("both"))
        #expect(s["preselect"] == .bool(true))
    }

    @Test("a phone with another country's code looks like nobody, and the request is its own customer")
    func otherCountryIsNobody() async throws {
        let (scratch, job) = try await Self.importBesideSara(
            Self.typedRequest(email: "someone@example.com", phone: "+971 50 123 1234"))
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        #expect(job["contactSuggestion"] == nil)
        #expect(job["clientId"] != .string("CLI-sara"))
    }
}

/// Answering the question through the real `Shop` on a store-backed book.
extension LibraryEditPerfTests {

    /// The customer the import made, as it was made (`madeAs`).
    static let madeAs: [String: JSONValue] = [
        "nameEn": .string("Sara A."), "email": .string("sara.q@example.com"), "source": .string("online"),
    ]

    static func suggestionBook(edit: ((inout [String: JSONValue]) -> Void)? = nil) -> [String: JSONValue] {
        var root = MoveJobTests.book()
        var made = Self.madeAs
        made["id"] = .string("CLI-made")
        root["clients"] = .array([QuoteFormImportTests.sara, .object(made)])
        root["printLog"] = .array([.object([
            "id": .string("Q1"), "project": .string("Phone stand"), "status": .string("quote"),
            "clientId": .string("CLI-made"), "client": .string("Sara A."), "parts": .array([]),
            "contactSuggestion": .object(["clientId": .string("CLI-sara"), "name": .string("Sara Al-Qahtani"),
                                          "matched": .string("email"), "preselect": .bool(false),
                                          "madeClientId": .string("CLI-made"), "madeAs": .object(Self.madeAs)]),
        ])])
        edit?(&root)
        return root
    }

    /// Link on `book`: the made customer, kept or not, and what the shop was told.
    @MainActor static func linkAndRead(_ book: [String: JSONValue]) async throws -> (ids: [String], notices: [String]) {
        var out: (ids: [String], notices: [String]) = ([], [])
        try await withPerfBook(book) { shop, url in
            #expect(await shop.answerSuggestion("Q1", link: true) == nil)
            let back = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .array(let jobs)? = back["printLog"],
                  case .object(let q)? = jobs.first(where: { Shop.recordId($0) == "Q1" }) else { return }
            #expect(q["clientId"] == .string("CLI-sara"), "Link did not move the job")
            out = (Shop.rows(back, "clients").compactMap(Shop.recordId), shop.moveNotices)
            await shop.settleLibraryWrites()
        }
        return out
    }

    @Test("Link keeps a made customer the shop has EDITED since, and says so (#2961 MED)")
    @MainActor func linkKeepsEditedMadeCustomer() async throws {
        let r = try await Self.linkAndRead(Self.suggestionBook { root in
            guard case .array(var clients)? = root["clients"] else { return }
            for i in clients.indices {
                if case .object(var c) = clients[i], c["id"] == .string("CLI-made") {
                    c["notes"] = .string("Called her — not Sara Al-Qahtani"); clients[i] = .object(c)
                }
            }
            root["clients"] = .array(clients)
        })
        #expect(r.ids.contains("CLI-made"), "an edited customer was deleted")
        #expect(r.notices.contains { $0.contains("Sara A.") }, Comment(rawValue: "not said: \(r.notices)"))
    }

    @Test("Link keeps a made customer something else USES — another job, a gift card — and says so (#2961 MED)")
    @MainActor func linkKeepsUsedMadeCustomer() async throws {
        let usedByJob = try await Self.linkAndRead(Self.suggestionBook { root in
            guard case .array(var jobs)? = root["printLog"] else { return }
            jobs.append(.object(["id": .string("J2"), "project": .string("Keyring"), "status": .string("pending"),
                                 "clientId": .string("CLI-made"), "parts": .array([])]))
            root["printLog"] = .array(jobs)
        })
        #expect(usedByJob.ids.contains("CLI-made"), "a customer another job names was deleted")
        #expect(!usedByJob.notices.isEmpty)
        let usedByCard = try await Self.linkAndRead(Self.suggestionBook { root in
            root["giftCards"] = .array([.object(["id": .string("GC-1"), "code": .string("ABCD"),
                                                 "issuedTo": .string("CLI-made"), "balance": .number(50)])])
        })
        #expect(usedByCard.ids.contains("CLI-made"), "a customer with a gift card was deleted")
    }

    @Test("Link moves the job onto the customer and removes the one the import made; Keep separate only drops the question")
    @MainActor func answerSuggestion() async throws {
        try await withPerfBook(Self.suggestionBook()) { shop, url in
            let job = try #require(shop.orders.first { $0.id == "Q1" })
            #expect(shop.pendingSuggestion(job)?.clientId == "CLI-sara")
            #expect(await shop.answerSuggestion("Q1", link: true) == nil)
            let back = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .array(let jobs)? = back["printLog"], case .object(let q)? = jobs.first else { return }
            #expect(q["clientId"] == .string("CLI-sara"))
            #expect(q["client"] == .string("Sara Al-Qahtani"))
            #expect(q["contactSuggestion"] == nil)
            let ids = Shop.rows(back, "clients").compactMap(Shop.recordId)
            #expect(ids == ["CLI-sara"], "the customer the import made should go")
            await shop.settleLibraryWrites()
        }
        try await withPerfBook(Self.suggestionBook()) { shop, url in
            #expect(await shop.answerSuggestion("Q1", link: false) == nil)
            let back = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .array(let jobs)? = back["printLog"], case .object(let q)? = jobs.first else { return }
            #expect(q["clientId"] == .string("CLI-made"))
            #expect(q["contactSuggestion"] == nil)
            #expect(Shop.rows(back, "clients").count == 2, "Keep separate removed a customer")
            await shop.settleLibraryWrites()
        }
    }
}

/// Erasing a customer also takes off a "looks like <customer>?" question
/// that names them — it holds the requester's own name, email and phone
/// (`lib/privacy.js planClientErasure clearSuggestionOrderIds`, #2961). In
/// both modes, as the customer it looked like or the one made for it; Undo
/// puts it back.
extension CustomerPrivacyTests {

    static func bookWithAsk() -> [String: JSONValue] {
        var root = Self.book()
        guard case .array(var jobs)? = root["printLog"] else { return root }
        // A request filed on Hind's record (made for it) that looked like Nouf.
        jobs.append(.object([
            "id": .string("J-ASK"), "status": .string("quote"), "client": .string("N."),
            "clientId": .string("C2"), "project": .string("Bracket"),
            "contactSuggestion": .object([
                "clientId": .string("C1"), "name": .string("Nouf"), "matched": .string("email"),
                "preselect": .bool(false), "madeClientId": .string("C2"),
                "madeAs": .object(["nameEn": .string("Hind"), "email": .string("hind@example.com")]),
            ]),
        ]))
        root["printLog"] = .array(jobs)
        return root
    }

    @Test("erasing the customer a request LOOKED LIKE takes the question off, in both modes; Undo puts it back")
    func eraseClearsTheQuestion() async throws {
        for full in [false, true] {
            let url = try DeleteJobsAndCustomersTests.scratch(Self.bookWithAsk())
            defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            let erased = try #require(try await Self.erase("C1", full: full, at: url))
            #expect(erased.suggestions["J-ASK"] != nil)
            #expect(try Self.job(try DeleteJobsAndCustomersTests.onDisk(url), "J-ASK")["contactSuggestion"] == nil,
                    "the requester's details stayed on the job after the erase (full: \(full))")
            try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
                Shop.applyCustomerUnerase(to: &root, erased)
            }
            #expect(try Self.job(try DeleteJobsAndCustomersTests.onDisk(url), "J-ASK")["contactSuggestion"] != nil,
                    "Undo did not put the question back")
        }
    }

    @Test("erasing the customer MADE for a request takes its question off too")
    func eraseMadeCustomerClearsTheQuestion() async throws {
        let url = try DeleteJobsAndCustomersTests.scratch(Self.bookWithAsk())
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        _ = try #require(try await Self.erase("C2", full: false, at: url))
        #expect(try Self.job(try DeleteJobsAndCustomersTests.onDisk(url), "J-ASK")["contactSuggestion"] == nil)
    }
}

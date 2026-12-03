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
        let clients = Shop.rows(try scratch.read(), "clients")
        #expect(clients.count == 2, "the request should have a customer of its own")
        // Chased by nobody until it is answered.
        let ids = Set(clients.compactMap(Shop.recordId))
        #expect(Shop.suggestionPending(.object(job), clientIds: ids))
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

    static func suggestionBook() -> [String: JSONValue] {
        var root = MoveJobTests.book()
        root["clients"] = .array([
            QuoteFormImportTests.sara,
            .object(["id": .string("CLI-made"), "nameEn": .string("Sara A."), "email": .string("sara.q@example.com")]),
        ])
        root["printLog"] = .array([.object([
            "id": .string("Q1"), "project": .string("Phone stand"), "status": .string("quote"),
            "clientId": .string("CLI-made"), "client": .string("Sara A."), "parts": .array([]),
            "contactSuggestion": .object(["clientId": .string("CLI-sara"), "name": .string("Sara Al-Qahtani"),
                                          "matched": .string("email"), "preselect": .bool(false),
                                          "madeClientId": .string("CLI-made")]),
        ])])
        return root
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

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A paid web-store order becomes a job by itself — once, on the right
/// customer, with the shelf taken down — and its progress goes back out.
///
/// Every write here goes through `Shop.putOnlineOrder` inside a real
/// `StoreWriter.update` against a file, because the three things that matter
/// (never twice, the shelf, the customer) are all read-modify-writes of the
/// book, and a test on a dictionary would prove nothing about the chain.
@MainActor
struct WebStoreOrdersTests {

    static func book() -> [String: JSONValue] {
        [
            "printLog": .array([]),
            "inventory": .array([]),
            "machines": .array([]),
            "products": .array([
                .object(["id": .string("PRD-A"), "nameEn": .string("Flexi Dragon")]),
            ]),
            "clients": .array([
                .object(["id": .string("CLI-1"), "nameEn": .string("Nora"),
                         "email": .string("NORA@example.com"), "phone": .string("")]),
                .object(["id": .string("CLI-2"), "nameEn": .string("Fahad"),
                         "email": .string(""), "phone": .string("+966 50 123 4567")]),
            ]),
            "settings": .object([
                "currency": .string("SAR"),
                "invNumNext": .number(1),
                "storefront": .object([
                    "stockQty": .object(["PRD-A": .number(5)]),
                    "stockCountedAt": .object(["PRD-A": .string("2026-09-01T00:00:00.000Z")]),
                ]),
            ]),
        ]
    }

    /// A queue item as khayt-cloud's `mapPlatformOrder` files a Medusa order.
    /// `received`: what the store says it took for the whole order.
    static func payload(ref: String = "medusa:#1042", qty: Int = 2,
                        contact: String = "nora@example.com", name: String = "Nora Alqahtani",
                        source: String = "medusa", received: Double? = nil) -> JSONValue {
        .object((received.map { ["storePayment": .object(["state": .string("paid"), "received": .number($0),
                                                          "currency": .string("SAR")])] } ?? [:]).merging([
            "name": .string(name), "contact": .string(contact),
            "title": .string("Medusa order — \(ref)"),
            "description": .string("• Flexi Dragon × \(qty)"),
            "qty": .string(String(qty)), "source": .string(source), "ref": .string(ref),
        ]) { $1 })
    }

    /// A job input the way `onlineJobInput` hands one over: a priced part.
    static let input: [String: JSONValue] = [
        "project": .string("Medusa order — #1042"),
        "source": .string("medusa"),
        "sourceOrderId": .string("medusa:#1042"),
        "parts": .array([.object([
            "name": .string("Flexi Dragon"), "qty": .number(2),
            "printWeight": .number(40), "baseCost": .number(30), "unitCost": .number(30),
        ])]),
    ]

    struct Scratch {
        let url: URL
        let dir: URL
        func read() throws -> [String: JSONValue] {
            try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
        }
    }

    static func scratch() throws -> Scratch {
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "khayt-webstore-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appending(path: "khayt-store.json")
        try JSONEncoder().encode(book()).write(to: url)
        return Scratch(url: url, dir: dir)
    }

    /// Read the order against the book on disk, then put it in, in one write —
    /// the same two steps `writeOnlineOrder` takes.
    ///
    /// `meanwhile` changes the book on disk AFTER the order was read and
    /// before it is put — a counter sale, a recount, another Mac's sync.
    static func put(_ payload: JSONValue, intakeId: String, input: [String: JSONValue] = input,
                    into scratch: Scratch, engine: KhaytEngine,
                    meanwhile: ((inout [String: JSONValue]) -> Void)? = nil) async throws -> Shop.Recorded {
        let now = Date()
        let root = try scratch.read()
        let order = try await Shop.onlineOrder(
            CloudIntake.Item(id: intakeId, payload: payload, createdAt: now),
            products: Shop.rows(root, "products"),
            stock: Shop.stockCounts(Shop.settings(root)), engine: engine)
        if let meanwhile {
            var later = root
            meanwhile(&later)
            try JSONEncoder().encode(later).write(to: scratch.url)
        }
        var recorded: Shop.Recorded = .alreadyThere
        try await StoreWriter.update(storeURL: scratch.url, owns: { true }, whoHasIt: { nil }) { root in
            recorded = try await Shop.putOnlineOrder(order, input: input,
                                                     into: &root, engine: engine, now: now).recorded
        }
        return recorded
    }

    /// The shelf count for PRD-A, set on a book.
    static func setShelf(_ count: Int, in root: inout [String: JSONValue]) {
        var settings = Shop.settings(root)
        Shop.putStockCount(count, for: "PRD-A", into: &settings, at: Date())
        root["settings"] = .object(settings)
    }

    static func jobs(_ root: [String: JSONValue]) -> [[String: JSONValue]] {
        Shop.rows(root, "printLog").compactMap { if case .object(let o) = $0 { return o } else { return nil } }
    }

    // MARK: - Never twice

    @Test("the same platform order is one job, however many times it is put")
    func idempotent() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }

        let first = try await Self.put(Self.payload(), intakeId: "12", into: scratch, engine: engine)
        guard case .made = first else { Issue.record("the first put made nothing: \(first)"); return }
        // The same queue item again — a drain that failed last pass.
        #expect(try await Self.put(Self.payload(), intakeId: "12", into: scratch, engine: engine)
                == .alreadyThere)
        // The same platform order under a DIFFERENT queue item — the store
        // retried and the cloud filed it twice, or a webhook got there first.
        #expect(try await Self.put(Self.payload(), intakeId: "13", into: scratch, engine: engine)
                == .alreadyThere)

        let book = try scratch.read()
        #expect(Self.jobs(book).count == 1, "one platform order became \(Self.jobs(book).count) jobs")
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 3,
                "a repeat took the shelf down a second time")
    }

    // MARK: - Paid, and nobody said how much

    @Test("an order its store calls paid, with nothing to record, is marked on the job; one that was recorded is not")
    func paidUnknownIsMarked() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        // Nobody could price it, and the store sent no figure.
        var unpriced = Self.input
        unpriced["price"] = .number(0)
        unpriced["priceToSet"] = .bool(true)
        unpriced["parts"] = .array([])
        _ = try await Self.put(Self.payload(), intakeId: "1", input: unpriced, into: scratch, engine: engine)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect((Shop.plainNumber(job["paidAmount"]) ?? 0) == 0)
        #expect(job["storePaidUnknown"] == .bool(true), "paid at the store, and the job says nothing: \(job)")
        // One the store priced is recorded as paid, and has nothing left to answer.
        _ = try await Self.put(Self.payload(ref: "medusa:#1043", received: 80), intakeId: "2", into: scratch, engine: engine)
        let priced = try #require(Self.jobs(try scratch.read()).first { $0["sourceOrderId"] == .string("medusa:#1043") })
        #expect(Shop.plainNumber(priced["paidAmount"]) == 80)
        #expect(priced["storePaidUnknown"] == nil, "a payment that was recorded still waits for an answer")
    }

    @Test("the mark holds with a typed price, until a payment or \"It wasn't paid\"")
    func markHolds() {
        var o = StoreOrderPayment.mark(["id": .string("J"), "price": .number(0), "priceToSet": .bool(true)],
                                       .flag(.noAmount), recorded: false, payload: Self.payload())
        #expect(o["storePaidUnknown"] == .bool(true))
        o["price"] = .number(90); o["priceSource"] = .string("override"); o["priceToSet"] = nil
        #expect(StorePaymentAnswer.of(.object(o), act: .payLink).answer == .refuse)
        #expect(StorePaymentAnswer.of(.object(o), act: .auto).answer == .refuse)
        #expect(StorePaymentAnswer.of(.object(StorePaymentAnswer.notPaid(o)), act: .payLink).answer == .allow)
        o["paidAmount"] = .number(90)
        #expect(StorePaymentAnswer.of(.object(o), act: .payLink).answer == .allow)
    }

    // MARK: - The shelf

    @Test("what the shelf has is reserved, and an order it covers is already done")
    func reservesStock() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }

        _ = try await Self.put(Self.payload(qty: 2), intakeId: "1", into: scratch, engine: engine)
        var book = try scratch.read()
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 3)
        let sold = try #require(Self.jobs(book).first)
        #expect(sold["status"] == .string("completed"),
                "an order the shelf answered in full was left for a machine")

        // Four more, with three left: three come off, one is printed.
        _ = try await Self.put(Self.payload(ref: "medusa:#1043", qty: 4), intakeId: "2",
                               into: scratch, engine: engine)
        book = try scratch.read()
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 0)
        let printing = try #require(Self.jobs(book).first)
        #expect(printing["status"] != .string("completed"),
                "an order with printing left in it was marked done")
    }

    /// The order was read when the shelf held five. By the time it is put, a
    /// counter sale has left one. The stale reading said "all from the shelf"
    /// — so the job was marked completed and nothing was printed, and the
    /// customer's second piece was never made.
    @Test("the shelf is counted again inside the write, and what it no longer covers is printed")
    func staleShelfFallsBackToPrinting() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }

        var fromStock = Self.input
        fromStock["fromStock"] = .bool(true)   // what the screen built from the old reading
        _ = try await Self.put(Self.payload(qty: 2), intakeId: "1", input: fromStock,
                               into: scratch, engine: engine,
                               meanwhile: { Self.setShelf(1, in: &$0) })
        let book = try scratch.read()
        let job = try #require(Self.jobs(book).first)
        #expect(job["status"] != .string("completed"),
                "an order the shelf could no longer cover was marked done")
        #expect(job["fromStock"] == nil, "a job with printing in it is not a shelf sale")
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 0,
                "the one that was there is taken; never below nothing")
    }

    /// …and the other way: read when the shelf was empty, restocked since.
    @Test("a shelf restocked since the order was read sells from the shelf")
    func restockedShelfSells() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var root = try scratch.read()
        Self.setShelf(0, in: &root)
        try JSONEncoder().encode(root).write(to: scratch.url)

        _ = try await Self.put(Self.payload(qty: 2), intakeId: "1", into: scratch, engine: engine,
                               meanwhile: { Self.setShelf(4, in: &$0) })
        let book = try scratch.read()
        let job = try #require(Self.jobs(book).first)
        #expect(job["status"] == .string("completed"))
        #expect(job["fromStock"] == .bool(true))
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 2)
    }

    // MARK: - The customer

    @Test("the same email is the customer already in the book")
    func linksExistingCustomer() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }

        let made = try await Self.put(Self.payload(), intakeId: "1", into: scratch, engine: engine)
        guard case .made(_, let clientId, let newCustomer, _) = made else {
            Issue.record("nothing made"); return
        }
        #expect(clientId == "CLI-1")
        #expect(!newCustomer)
        let book = try scratch.read()
        #expect(Self.jobs(book).first?["clientId"] == .string("CLI-1"))
        #expect(Shop.rows(book, "clients").count == 2, "a known customer was made twice")
    }

    @Test("the same phone, written another way, is the same customer")
    func linksByPhone() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let made = try await Self.put(Self.payload(contact: "0501234567", name: "F"),
                                      intakeId: "1", into: scratch, engine: engine)
        guard case .made(_, let clientId, _, _) = made else { Issue.record("nothing made"); return }
        #expect(clientId == "CLI-2")
    }

    @Test("a new customer is created once, and the next order finds them")
    func createsCustomerOnce() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }

        let first = try await Self.put(Self.payload(contact: "sara@example.com", name: "Sara"),
                                       intakeId: "1", into: scratch, engine: engine)
        guard case .made(_, let created?, true, _) = first else {
            Issue.record("no new customer: \(first)"); return
        }
        var book = try scratch.read()
        let clients = Shop.rows(book, "clients")
        #expect(clients.count == 3)
        let record = try #require(clients.compactMap { row -> [String: JSONValue]? in
            if case .object(let o) = row, o["id"] == .string(created) { return o }
            return nil
        }.first)
        #expect(record["nameEn"] == .string("Sara"))
        #expect(record["email"] == .string("sara@example.com"))
        #expect(record["source"] == .string("online"))
        #expect(record["rev"] != nil, "a new customer was written without a revision, so it never syncs")

        let second = try await Self.put(Self.payload(ref: "medusa:#2000", contact: "SARA@example.com",
                                                     name: "Sara"),
                                        intakeId: "2", into: scratch, engine: engine)
        guard case .made(_, let again, let newAgain, _) = second else { Issue.record("nothing made"); return }
        #expect(again == created)
        #expect(!newAgain)
        book = try scratch.read()
        #expect(Shop.rows(book, "clients").count == 3, "a returning customer was made twice")
    }

    // MARK: - Paid

    @Test("a paid web-store order is recorded as paid, through the payment rule")
    func paid() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let made = try await Self.put(Self.payload(received: 90), intakeId: "1", into: scratch, engine: engine)
        guard case .made(_, _, _, let paid) = made else { Issue.record("nothing made"); return }
        #expect(paid)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect(job["paymentStatus"] == .string("paid"))
        #expect(Shop.plainNumber(job["paidAmount"]) == 90 && Shop.plainNumber(job["price"]) == 90)
        #expect(job["storePaidFrom"] == nil && job["storePaidUnknown"] == nil)
        #expect(job["sourceOrderId"] == .string("medusa:#1042"))
        #expect(job["intakeId"] == .string("1"))
    }

    /// A keyed import carries each line's price. That is the money that
    /// moved, and it is what the payment records — not the job's price.
    @Test("the platform's own paid total is the payment recorded")
    func platformPaidTotal() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        guard case .object(var payload) = Self.payload(qty: 3) else { return }
        payload["lines"] = .array([.object([
            "name": .string("Flexi Dragon"), "qty": .number(3), "productId": .string("PRD-A"),
            "unitPrice": .number(45),
        ])])
        var priced = Self.input
        priced["priceOverride"] = .number(150)    // the catalogue's 50 × 3
        _ = try await Self.put(.object(payload), intakeId: "1", input: priced,
                               into: scratch, engine: engine)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect(Shop.plainNumber(job["price"]) == 150)
        #expect(Shop.plainNumber(job["paidAmount"]) == 135, "what the customer paid: 3 × 45")
        #expect(job["storePaidFrom"] == .string("lines"), "added up here, and the job says so")
        #expect(job["paymentStatus"] == .string("partial"),
                "a job priced above what was paid shows the honest balance")
    }

    /// A book whose shop adds 8.25% sales tax on top of its prices.
    static func taxOnTopScratch() throws -> Scratch {
        let scratch = try Self.scratch()
        var root = try scratch.read()
        var settings = Shop.settings(root)
        settings["tax"] = .object([
            "name": .string("Sales Tax"), "mode": .string("exclusive"),
            "rates": .array([.object(["id": .string("st"), "label": .string("Sales tax"),
                                      "percent": .number(8.25)])]),
        ])
        root["settings"] = .object(settings)
        try JSONEncoder().encode(root).write(to: scratch.url)
        return scratch
    }

    /// On a shop that adds tax on top, the job's price is the pre-tax figure and the customer paid it
    /// PLUS the tax: 108.25 received is a job of 100, billed 108.25, and settled.
    @Test("tax on top: what the store received is the payment, and the price is that without the tax")
    func taxOnTopReceived() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.taxOnTopScratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        _ = try await Self.put(Self.payload(received: 108.25), intakeId: "1", into: scratch, engine: engine)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect(Shop.plainNumber(job["price"]) == 100)
        #expect(Shop.plainNumber(job["paidAmount"]) == 108.25)
        #expect(job["paymentStatus"] == .string("paid"), "a fully paid order could not settle")
    }

    /// Nothing says whether the store's own prices hold the tax, so nothing is worked out from them, and
    /// never from the job's own bill (Dev Hub, Dec 24).
    @Test("tax on top, and no total from the store: asked, not worked out")
    func taxOnTopPlatformLines() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.taxOnTopScratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        guard case .object(var payload) = Self.payload(qty: 2) else { return }
        payload["lines"] = .array([.object([
            "name": .string("Flexi Dragon"), "qty": .number(2), "productId": .string("PRD-A"),
            "unitPrice": .number(50),
        ])])
        var priced = Self.input
        priced["priceOverride"] = .number(100)
        _ = try await Self.put(.object(payload), intakeId: "1", input: priced, into: scratch, engine: engine)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect((Shop.plainNumber(job["paidAmount"]) ?? 0) == 0)
        #expect(job["storePaidUnknown"] == .bool(true))
    }

    /// `newOrder` keeps two decimals, so a price asked at the order's own total lost its third.
    @Test("dinars: the order's own total keeps its third decimal in the price")
    func dinarTotal() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var root = try scratch.read()
        var settings = Shop.settings(root)
        settings["currency"] = .string("KWD")
        root["settings"] = .object(settings)
        try JSONEncoder().encode(root).write(to: scratch.url)
        guard case .object(var payload) = Self.payload() else { return }
        payload["paidTotal"] = .number(12.345)
        #expect(StoreOrderPayment.totalPrice(.object(payload), settings: settings) == 12.345)
        var priced = Self.input
        priced["priceOverride"] = .number(12.345)
        _ = try await Self.put(.object(payload), intakeId: "1", input: priced, into: scratch, engine: engine)
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect(Shop.plainNumber(job["price"]) == 12.345)
        // Another price is somebody's own, and stays.
        priced["priceOverride"] = .number(14)
        payload["ref"] = .string("medusa:#1043")
        _ = try await Self.put(.object(payload), intakeId: "2", input: priced, into: scratch, engine: engine)
        let other = try #require(Self.jobs(try scratch.read()).first { $0["sourceOrderId"] == .string("medusa:#1043") })
        #expect(Shop.plainNumber(other["price"]) == 14)
    }

    @Test("a price of ours is never recorded as what the store was paid")
    func neverTheJobsOwnBill() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var priced = Self.input
        priced["priceOverride"] = .number(150)
        let made = try await Self.put(Self.payload(), intakeId: "1", input: priced, into: scratch, engine: engine)
        guard case .made(_, _, _, let paid) = made else { Issue.record("nothing made"); return }
        let job = try #require(Self.jobs(try scratch.read()).first)
        #expect(!paid && Shop.plainNumber(job["price"]) == 150 && (Shop.plainNumber(job["paidAmount"]) ?? 0) == 0)
        #expect(job["storePaidUnknown"] == .bool(true))
    }

    @Test("what the store says of the payment is on the job, and a day of its own on the payment")
    func storeStatesAndDay() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        func put(_ n: Int, _ said: [String: JSONValue]) async throws -> [String: JSONValue] {
            let ref = "medusa:#\(n)"
            guard case .object(var payload) = Self.payload(ref: ref) else { return [:] }
            payload["storePayment"] = .object(said)
            _ = try await Self.put(.object(payload), intakeId: String(n), into: scratch, engine: engine)
            return try #require(Self.jobs(try scratch.read()).first { $0["sourceOrderId"] == .string(ref) })
        }
        let back = try await put(1, ["state": .string("partly_refunded"), "received": .number(60), "currency": .string("SAR")])
        #expect(back["storePaymentState"] == .string("partly_refunded") && (Shop.plainNumber(back["paidAmount"]) ?? 0) == 0)
        let held = try await put(2, ["state": .string("authorized"), "currency": .string("SAR")])
        #expect(held["storePaidReserved"] == .bool(true) && held["storePaidUnknown"] == .bool(true))
        let dollars = try await put(3, ["state": .string("paid"), "received": .number(30), "currency": .string("USD")])
        #expect(dollars["storePaidUnknown"] == .bool(true) && (Shop.plainNumber(dollars["paidAmount"]) ?? 0) == 0)
        let paid = try await put(4, ["state": .string("paid"), "received": .number(30), "currency": .string("SAR"),
                                     "paidAt": .string("2026-09-03T12:00:00Z")])
        #expect(paid["paidAt"] == .string("2026-09-03") || paid["paidAt"] == .string("2026-09-04"), "\(String(describing: paid["paidAt"]))")
    }

    @Test("an order the store has not said is paid is left for a person")
    func unpaidWaits() async throws {
        let engine = try KhaytEngine()
        let salla = try await engine.webStoreDecision(Self.payload(ref: "salla:SL-1", source: "salla"))
        #expect(!salla.auto)
        #expect(salla.reason == "payment_unknown")
        let medusa = try await engine.webStoreDecision(Self.payload())
        #expect(medusa.auto && medusa.paid)
        let typed = try await engine.webStoreDecision(.object(["title": .string("A vase?")]))
        #expect(typed.reason == "hand_request")
    }

    // MARK: - Out

    @Test("progress is owed once per change, and remembered by fingerprint")
    func statusesOwed() async throws {
        let engine = try KhaytEngine()
        let log: [JSONValue] = [
            .object(["id": .string("J1"), "status": .string("printing"), "source": .string("medusa"),
                     "sourceOrderId": .string("medusa:#1042"),
                     "timestamp": .string("2026-09-26T08:00:00Z")]),
            .object(["id": .string("J2"), "status": .string("pending"), "source": .string("walk_in")]),
        ]
        let owed = try await engine.webStoreStatusesOwed(printLog: log, sent: [:], notBefore: "")
        #expect(owed.map(\.ref) == ["medusa:#1042"])
        #expect(owed.first?.status == "printing")
        let sent = [owed[0].ref: try await engine.webStoreFingerprint(owed[0])]
        #expect(try await engine.webStoreStatusesOwed(printLog: log, sent: sent, notBefore: "").isEmpty)
    }

    @Test("the update is POSTed to the contract's path, with the header sync depends on")
    func publisherRequest() async throws {
        let connection = CloudReader.Connection(url: "https://cloud.khaytapp.com",
                                                shopId: "shop_a1", storedToken: "")
        let update = try JSONDecoder().decode(KhaytEngine.WebStoreStatus.self, from: Data("""
            {"ref":"medusa:#1042","platform":"medusa","jobId":"J1","status":"shipped",
             "trackingNumber":"SM1","carrier":"smsa","carrierName":"SMSA",
             "trackingUrl":"https://example.com/t","shippedAt":"2026-09-27T10:00:00Z",
             "deliveredAt":null,"updatedAt":"2026-09-27T10:00:00Z"}
            """.utf8))
        var seen: URLRequest?
        try await WebStoreStatusPublisher.publish(connection, token: "t", updates: [update]) { request in
            seen = request
            return (Data(#"{"ok":true}"#.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let request = try #require(seen)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/shops/shop_a1/order-status")
        #expect(request.value(forHTTPHeaderField: "x-delta-capable") == "1")
        let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
        let updates = body?["updates"] as? [[String: Any]]
        #expect(updates?.first?["trackingNumber"] as? String == "SM1")
        #expect(updates?.first?["status"] as? String == "shipped")

        // A cloud without the route answers 404, which is "not yet", not a fault.
        await #expect(throws: WebStoreStatusPublisher.Failure.notOffered) {
            try await WebStoreStatusPublisher.publish(connection, token: "t", updates: [update]) { request in
                (Data(), HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!)
            }
        }
    }

    /// Five on the shelf, seven ordered: five go out of stock and TWO are
    /// printed. The job used to carry parts for all seven, so the shop
    /// printed — and the completion deducted filament for — five pieces it
    /// had already handed out of stock.
    @Test("a mixed order prints only what the shelf does not cover")
    func mixedOrderPrintsTheRest() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var tagged = Self.input
        tagged["parts"] = .array([.object([
            "name": .string("Flexi Dragon"), "qty": .number(7),
            "printWeight": .number(40), "baseCost": .number(210), "unitCost": .number(30),
            Shop.lineKey: .number(0), Shop.perPieceKey: .number(1),
        ])])
        let made = try await Self.put(Self.payload(qty: 7), intakeId: "40", input: tagged,
                                      into: scratch, engine: engine)
        guard case .made = made else { Issue.record("nothing was made: \(made)"); return }
        let book = try scratch.read()
        let job = try #require(Self.jobs(book).first)
        guard case .array(let parts)? = job["parts"], case .object(let part)? = parts.first else {
            Issue.record("the job has no part to print"); return
        }
        #expect(part["qty"] == .number(2), "the shelf's five were printed again")
        #expect(part["baseCost"] == .number(60))
        #expect(part[Shop.lineKey] == nil && part[Shop.perPieceKey] == nil,
                "this app's markers reached the book")
        #expect(Shop.stockCount(of: "PRD-A", in: .object(Shop.settings(book))) == 0)
    }
}

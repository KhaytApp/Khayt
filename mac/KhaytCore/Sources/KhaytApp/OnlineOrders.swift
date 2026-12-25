import Foundation
import UserNotifications
import KhaytCore

/// The orders a storefront has already sent, and what the shelf can answer.
///
/// ── WHAT THIS IS FOR ──────────────────────────────────────────────────────
///
/// The Integrations screen hands a shop the address its storefront posts orders
/// to. Every one of those orders is sitting in a queue in Khayt Cloud right
/// now, and until this the Mac had no way to look at it — `CloudIntake` is the
/// reading, this is what the shop does about it.
///
/// And it does one thing the desktop's Order requests screen does not: it looks
/// at the shelf first. A shop that keeps a stock of finished pieces sells them
/// online, and an order for something already printed is a SALE. Filed as a
/// pending job it goes to a machine that has nothing to make.
///
/// ── WHAT IT WILL NOT DO ───────────────────────────────────────────────────
///
/// It will not decide. Every incoming order is shown with what it matched and
/// what it did not, and nothing is written until the shop says so — because a
/// deduction is invisible once made: the number it leaves behind looks exactly
/// like a number somebody counted. `lib/shelf-sale.js` matches on the whole
/// name and refuses a near miss for the same reason.
@MainActor
extension Shop {

    /// One order off the queue, with the shelf already read against it.
    struct OnlineOrder: Identifiable, Sendable {
        let item: CloudIntake.Item
        let reading: JSONValue
        /// Whether it may become a job by itself, and why not — nil for an
        /// order read before this existed, or when the rule could not answer.
        var decision: KhaytEngine.WebStoreDecision? = nil

        var id: String { item.id }
        var title: String { item.title }
        var customer: String { item.customer }
        var source: String { item.source }

        var lines: [Line] {
            guard case .object(let fields) = reading,
                  case .array(let rows)? = fields["lines"] else { return [] }
            return rows.compactMap(Line.init(_:))
        }
        var fromShelf: Int { number("fromShelf") }
        var toPrint: Int { number("toPrint") }
        var unmatched: Int { number("unmatched") }
        /// Everything this order asked for is already made.
        var allFromShelf: Bool {
            guard case .object(let fields) = reading,
                  case .bool(let all)? = fields["allFromShelf"] else { return false }
            return all
        }

        private func number(_ key: String) -> Int {
            guard case .object(let fields) = reading,
                  case .number(let value)? = fields[key] else { return 0 }
            return OnlineOrder.count(value)
        }

        /// The most of one thing a line can ask for — `MAX_QTY` in
        /// `lib/shelf-sale.js`, which clamps first. Clamped here too because the
        /// order came from outside: `Int(1e20)` traps, and a paid order that
        /// traps while it is read crash-loops the app at every launch.
        static let maxCount = 100_000

        /// A count off the wire, never a trap: not a whole number in range is
        /// clamped, not a number at all is 0.
        static func count(_ n: Double) -> Int {
            guard n.isFinite else { return 0 }
            let whole = n.rounded(.down)
            if whole >= Double(maxCount) { return maxCount }
            if whole <= -Double(maxCount) { return -maxCount }
            return Int(exactly: whole) ?? 0
        }

        struct Line: Identifiable, Sendable {
            let name: String
            let qty: Int
            let productId: String?
            let onShelf: Int
            let fromShelf: Int
            let toPrint: Int
            /// What the platform says the customer was charged for one, when
            /// it said (a keyed import). Nil otherwise.
            let unitPrice: Double?
            /// What the customer chose — `Colour: Red` — sorted by name, so a
            /// line reads the same every time it is drawn.
            let options: [(String, String)]

            var id: String { name + "×" + String(qty) + (productId ?? "") + optionText }
            /// `Colour: Red, Size: L`, or empty.
            var optionText: String {
                options.map { "\($0.0): \($0.1)" }.joined(separator: ", ")
            }
            /// A line naming nothing this shop sells. Reported, never guessed.
            var unmatched: Bool { productId == nil }

            init?(_ value: JSONValue) {
                guard case .object(let f) = value,
                      case .string(let name)? = f["name"] else { return nil }
                self.name = name
                self.qty = Self.int(f["qty"])
                self.productId = { if case .string(let id)? = f["productId"] { return id }
                                   return nil }()
                self.onShelf = Self.int(f["onShelf"])
                self.fromShelf = Self.int(f["fromShelf"])
                self.toPrint = Self.int(f["toPrint"])
                self.unitPrice = { if case .number(let n)? = f["unitPrice"], n.isFinite, n >= 0 { return n }
                                   return nil }()
                if case .object(let chosen)? = f["options"] {
                    self.options = chosen.keys.sorted().compactMap { key in
                        if case .string(let value)? = chosen[key] { return (key, value) }
                        return nil
                    }
                } else {
                    self.options = []
                }
            }
            private static func int(_ value: JSONValue?) -> Int {
                if case .number(let n)? = value { return OnlineOrder.count(n) }
                return 0
            }
        }
    }

    // MARK: - Looking

    /// Ask the cloud what has arrived, and read each order against the shelf.
    ///
    /// Answers on `onlineOrders`. A cloud that is not connected is not an
    /// error and says nothing: a shop with no storefront should never be told
    /// about a queue it does not have.
    func readOnlineOrders(fetch: CloudIntake.Fetch? = nil) async {
        onlineProblem = nil
        // ASKED NOTHING, CHANGED NOTHING. A book with no cloud has no queue
        // and is told so by there being no button — clearing the list here as
        // well would mean this screen's content depended on a call that never
        // happened, which is how the photograph of it came back blank.
        guard cloudConnected, let build = source.build, let engine else { return }
        onlineBusy = true
        defer { onlineBusy = false }
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { throw CloudIntake.Failure.notConnected }
            let items = try await CloudIntake.list(connection, token: token,
                                                   fetch: fetch ?? Self.overTheNetwork)
            let stock = Self.stockCounts(settingsDict)
            var read: [OnlineOrder] = []
            for item in items {
                read.append(try await Self.onlineOrder(item, products: productRows,
                                                       stock: stock, engine: engine))
            }
            onlineOrders = read
            noteQuoteRequests(items)
        } catch {
            onlineOrders = []
            onlineProblem = (error as? LocalizedError)?.errorDescription
                ?? ErrorText.plain(error)
        }
    }

    /// One queue item, read against the shelf and against the rule that says
    /// whether it may become a job by itself.
    static func onlineOrder(_ item: CloudIntake.Item, products: [JSONValue], stock: JSONValue,
                            engine: KhaytEngine) async throws -> OnlineOrder {
        var order = OnlineOrder(
            item: item,
            reading: try await reading(item, products: products, stock: stock, engine: engine))
        order.decision = try? await engine.webStoreDecision(item.payload)
        return order
    }

    /// The order read against the shelf — except a quote-form request.
    ///
    /// ── A VISITOR'S REQUEST NEVER TOUCHES THE SHELF ──────────────────────
    ///
    /// The shelf reading turns every line of the description that starts
    /// with `-`, `•` or `*` into an order line and matches it by name — and
    /// trusts a `productId` in the payload. A visitor who wrote "- Phone
    /// stand" (or sent a real product id) had a stocked piece deducted and the
    /// request recorded as a COMPLETED job nobody priced. A quote-form request
    /// is one line, what the visitor asked for, to print: never a shelf sale.
    static func reading(_ item: CloudIntake.Item, products: [JSONValue], stock: JSONValue,
                        engine: KhaytEngine) async throws -> JSONValue {
        guard item.isQuoteForm else {
            return try await engine.shelfSaleReading(payload: item.payload, products: products, stock: stock)
        }
        var qty = 1.0
        if case .object(let p) = item.payload, case .number(let n)? = p["qty"], n.isFinite {
            qty = min(1000, max(1, n.rounded(.down)))
        }
        let name = item.title.isEmpty ? "Quote request" : item.title
        return .object([
            "lines": .array([.object(["name": .string(name), "qty": .number(qty),
                                      "onShelf": .number(0), "fromShelf": .number(0), "toPrint": .number(qty)])]),
            "fromShelf": .number(0), "toPrint": .number(qty), "unmatched": .number(1),
            "allFromShelf": .bool(false),
        ])
    }

    /// `settings.storefront.stockQty`, or an empty map.
    static func stockCounts(_ settings: [String: JSONValue]) -> JSONValue {
        guard case .object(let store)? = settings["storefront"],
              case .object(let counts)? = store["stockQty"] else { return .object([:]) }
        return .object(counts)
    }

    private static let overTheNetwork: CloudIntake.Fetch = { request in
        try await CloudReader.session.data(for: request)
    }

    // MARK: - Recording one

    /// What writing one order into the book did.
    enum Recorded: Equatable, Sendable {
        /// A new job, and the customer it was put on.
        case made(jobId: String, clientId: String?, newCustomer: Bool, paid: Bool)
        /// The book already held it: by the platform's reference, or by this
        /// queue item. Nothing was written.
        case alreadyThere
    }

    /// Write the order into the book, take what it used off the shelf, and
    /// only then drop it from the queue. The button on the Online orders sheet.
    ///
    /// ── THE ORDER OF THE THREE STEPS IS THE WHOLE DESIGN ──────────────────
    ///
    /// The queue in the cloud is the only copy of this order that exists. So
    /// the book is written FIRST and the queue is drained last: a failure
    /// between them leaves the order in both places, which a shop can see and
    /// fix, while the other order leaves it in neither.
    ///
    /// A drain that fails is reported and the write stands. It is not retried
    /// silently — see `never loop a destructive probe`.
    func recordOnlineOrder(_ order: OnlineOrder, fetch: CloudIntake.Fetch? = nil, withoutFile: Bool = false) async {
        guard permitted("orders", "create") else { return }
        guard case .store = source else { return }
        onlineProblem = nil
        onlineNotice = nil
        onlineMade = nil
        onlineBusy = true
        defer { onlineBusy = false }

        // A REQUEST CARRYING A FILE (the quote form) has one more step, and it
        // comes first: draining deletes the file on the cloud, so it is
        // downloaded, checked and filed before anything else — see
        // `QuoteFormFile`.
        if let meta = order.item.file {
            await recordQuoteFormOrder(order, meta: meta, fetch: fetch, withoutFile: withoutFile)
            return
        }

        // Paid only when the store says so (`StoreOrderPayment`, in the write):
        // a button press is not a payment.
        switch await writeOnlineOrder(order) {
        case .failure(let problem):
            onlineProblem = problem.sentence
            return
        case .success(.alreadyThere):
            onlineProblem = words.callIt("mac.online_already_recorded")
        case .success(.made(let jobId, _, _, _)):
            webStoreArrived.append(WebStoreArrival(
                intakeId: order.id, reference: order.item.reference, jobId: jobId,
                customer: order.customer, automatic: false))
            if order.item.isQuoteForm { onlineMade = (jobId, order.customer) }
        }
        defer { quoteRequestsWaiting = onlineOrders.filter(\.item.isQuoteForm).count }
        if let problem = await drainOnlineOrder(order, fetch: fetch) {
            onlineProblem = problem
        }
        await reload()
    }

    /// Take a recorded order out of the cloud's queue. Nil when it went, or
    /// the sentence to show when it did not.
    ///
    /// Only after the write — for an order already in the book, this is the
    /// step that failed last time.
    /// Delete a request without importing it — spam, or one the shop will
    /// not take. The cloud deletes its file with it (the privacy page says
    /// so). Asked first by the sheet, which names the request and the file.
    func deleteOnlineRequest(_ order: OnlineOrder, fetch: CloudIntake.Fetch? = nil) async {
        // lock: asks — `permitted` below; nothing is written to the book.
        guard permitted("orders", "create") else { return }
        onlineProblem = nil
        onlineNotice = nil
        onlineMade = nil
        onlineBusy = true
        defer { onlineBusy = false }
        if let problem = await drainOnlineOrder(order, fetch: fetch) {
            onlineProblem = problem
        } else {
            onlineNotice = words.callIt("mac.qfe_deleted")
            quoteRequestsWaiting = onlineOrders.filter(\.item.isQuoteForm).count
        }
    }

    /// The jobs list, on the quote an import just made.
    func openOnlineMade() {
        guard let made = onlineMade else { return }
        showingOnlineOrders = false
        shelf = .jobs(nil)
        selectJobs([made.jobId])
    }

    /// The Online orders sheet, from anywhere: it hangs off the catalogue.
    func openOnlineOrders() {
        shelf = .catalogue
        showingOnlineOrders = true
    }

    /// Count the waiting quote-form requests and announce the new ones.
    ///
    /// The first read only sets the baseline — a launch is not twenty
    /// notifications for requests the banner already counts.
    func noteQuoteRequests(_ items: [CloudIntake.Item]) {
        let waiting = items.filter(\.isQuoteForm)
        quoteRequestsWaiting = waiting.count
        let ids = Set(waiting.map(\.id))
        guard let seen = quoteRequestsSeen else { quoteRequestsSeen = ids; return }
        let fresh = waiting.filter { !seen.contains($0.id) }
        quoteRequestsSeen = seen.union(ids)
        guard !fresh.isEmpty, PrinterNotice.canDeliver else { return }
        let title = words.callIt("mac.qfe_notify_title")
        let bodies = fresh.map { item in
            words.callIt("mac.qfe_notify_body", ["name": .string(item.customer.isEmpty ? "—" : item.customer),
                                                 "title": .string(item.title)])
        }
        Task { await Self.notify(title: title, bodies: bodies, ids: fresh.map(\.id)) }
    }

    nonisolated static func notify(title: String, bodies: [String], ids: [String]) async {
        let centre = UNUserNotificationCenter.current()
        _ = try? await centre.requestAuthorization(options: [.alert, .sound])
        for (body, id) in zip(bodies, ids) {
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            content.threadIdentifier = "quote-requests"
            try? await centre.add(UNNotificationRequest(identifier: "quote-request:" + id,
                                                        content: content, trigger: nil))
        }
    }

    func drainOnlineOrder(_ order: OnlineOrder, fetch: CloudIntake.Fetch? = nil) async -> String? {
        guard let build = source.build else { return nil }
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            try await CloudIntake.drain(connection, token: token, id: order.id,
                                        fetch: fetch ?? Self.overTheNetwork)
            onlineOrders.removeAll { $0.id == order.id }
            return nil
        } catch {
            return words.callIt("mac.online_kept_in_queue") + " "
                + (ErrorText.plain(error))
        }
    }

    /// The write, for the button and for the automatic pass alike, so an
    /// order that arrives by itself is recorded exactly as one a person
    /// pressed for. Does not reload and does not drain; the caller does both.
    func writeOnlineOrder(_ order: OnlineOrder, now: Date = Date()) async -> Result<Recorded, OnlineWriteFailure> {
        guard case .store(let build) = source, let engine else {
            return .failure(OnlineWriteFailure(words.callIt("mac.move_sample")))
        }
        let (input, unpriced) = await onlineJob(order)
        var outcome: Recorded = .alreadyThere
        var owed: [KhaytEngine.WebhookDelivery] = []
        do {
            // lock: callers — recordOnlineOrder, recordPaidWebStoreOrders
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let put = try await Self.putOnlineOrder(order, input: input, into: &root, engine: engine, now: now)
                outcome = put.recorded
                owed = put.webhooks
            }
        } catch {
            return .failure(OnlineWriteFailure((error as? LocalizedError)?.errorDescription
                                               ?? ErrorText.plain(error)))
        }
        // After the write, like a payment's: a delivery that went out for a
        // payment the book then refused to keep would be a lie told outward.
        if !owed.isEmpty { await fire(owed) }
        if !unpriced.isEmpty, outcome != .alreadyThere {
            let said = onlineNoPrice(unpriced)
            // On the sheet itself when it is open: a notice behind it goes by unread.
            if showingOnlineOrders { onlineNotice = said } else { moveNotices.append(said) }
        }
        return .success(outcome)
    }

    /// A write that did not happen, in the shop's words.
    struct OnlineWriteFailure: Error, Equatable {
        let sentence: String
        init(_ sentence: String) { self.sentence = sentence }
    }

    /// What `putOnlineOrder` did, and the webhooks a payment it recorded owes.
    struct PutOnline {
        let recorded: Recorded
        var webhooks: [KhaytEngine.WebhookDelivery] = []
        /// A quote-form file was written into the book with the job.
        var fileFiled = false
    }

    /// The order, into a book already open for writing. INSIDE the chain,
    /// because every question it asks — is it already here, who is this
    /// customer, how many are on the shelf — has to be asked of the book as it
    /// is now, not as it was when the queue was read.
    ///
    /// Static and handed the book, so a test can run it against a file.
    ///
    /// ── IDEMPOTENT ────────────────────────────────────────────────────────
    ///
    /// Asked first, before anything is made: an order the book already holds
    /// — by the platform's own reference, or by the queue item this Mac
    /// recorded it from — changes nothing at all. That is what lets the
    /// automatic pass run every couple of minutes, and a failed drain be
    /// retried by simply running again, without a second job or a second
    /// deduction from the shelf.
    static func putOnlineOrder(_ order: OnlineOrder, input: [String: JSONValue],
                               into root: inout [String: JSONValue],
                               engine: KhaytEngine, now: Date,
                               file: QuoteFormFile.Attach? = nil) async throws -> PutOnline {
        let orders = rows(root, "printLog")
        let source = order.source.isEmpty ? "online" : order.source
        if await alreadyInBook(order, source: source, orders: orders, engine: engine) {
            return PutOnline(recorded: .alreadyThere)
        }

        // ── THE SHELF, COUNTED AGAIN, HERE ─────────────────────────────────
        //
        // `order.reading` was taken when the queue was read — minutes ago, or
        // longer for an order left on the sheet. Since then a piece can have
        // gone over the counter, a recount or another Mac's sync can have
        // landed. Trusting the old reading marked an order "all from the
        // shelf" — completed, nothing to print — when the shelf no longer held
        // it: the customer's pieces were never made. So the order is read
        // against the book as it is INSIDE this write, and whatever the shelf
        // cannot cover now goes to a machine.
        let fresh = OnlineOrder(
            item: order.item,
            reading: try await Self.reading(
                order.item, products: Self.rows(root, "products"),
                stock: Self.stockCounts(Self.settings(root)), engine: engine))
        let deductions = order.item.isQuoteForm ? []
            : Self.deductions(try await engine.shelfSaleEffects(fresh.reading, at: now))
        let allFromShelf = fresh.allFromShelf

        // ── THE CUSTOMER ───────────────────────────────────────────────────
        //
        // The same email or phone is the same customer; anybody else is a new
        // one, filed as having come from online. `lib/webstore-order.js`
        // decides, as the desktop's Order requests screen always has.
        var input = printOnly(input, reading: fresh)
        // The labour and packaging of the rated product lines, for the pieces
        // the FRESH reading says to make — the count `printOnly` just sized
        // the parts to. The queue-time figures could be for a different count.
        if let once = try await Self.onceCosts(fresh, root: root, engine: engine) {
            if once.labour > 0 { input["labourCost"] = .number(once.labour) } else { input.removeValue(forKey: "labourCost") }
            if once.packaging > 0 { input["packagingCost"] = .number(once.packaging) } else { input.removeValue(forKey: "packagingCost") }
        }
        if allFromShelf { input["fromStock"] = .bool(true) } else { input.removeValue(forKey: "fromStock") }
        var clients = rows(root, "clients")
        var clientId: String?
        var newCustomer = false
        if let who = try await engine.webStoreCustomer(order.item.payload, clients: clients) {
            clientId = who.clientId
            if clientId == nil, case .object(var record)? = who.create {
                let id = uid("CLI")
                record["id"] = .string(id)
                record["createdAt"] = .string(localDay(now))
                StoreWriter.stamp(&record)
                clients.append(.object(record))
                clientId = id
                newCustomer = true
            }
            if let clientId {
                input["clientId"] = .string(clientId)
                input["client"] = .string(who.name)
            }
        }
        if let shown = storeCurrency(input, isQuoteForm: order.item.isQuoteForm, settings: settings(root), clients: clients) {
            input["currency"] = .string(shown)
        }

        let out = try await engine.newOrder(
            input, orders: orders, settings: settings(root), now: now,
            tokens: (tracking: randomBytes(16), quoteApproval: randomBytes(16)),
            consumables: rows(root, "consumables"), clients: rows(root, "clients"))
        guard case .object(var record) = out.order,
              case .string(let jobId)? = record["id"] else {
            // NOT "already there": that answer lets the caller drain, which
            // deletes the request (and a quote-form file) with nothing saved.
            throw OnlineWriteFailure("The job could not be made from this request.")
        }
        // Which queue item this came from, so a second pass finds it — and
        // when the cloud filed it, so a queue that hands out an old id again
        // (a store restarted without its counter) is not mistaken for it.
        record["intakeId"] = .string(order.id)
        if let at = order.item.createdAt { record["intakeAt"] = .string(StoreWriter.iso(at)) }
        // ── A REQUEST NOBODY HAS ANSWERED IS NOT A SENT QUOTE ───────────
        //
        // `newOrder` dates a new quote as sent today and sets it to expire,
        // which starts the follow-up and expiry clocks (`lib/quote-followup.js`
        // reads `quoteExpiresAt`) on a request the shop has not replied to.
        // On every path, with a file or without. The desktop does the same.
        if order.item.isQuoteForm, Shop.plainString(record["status"]) == "quote" {
            record["quoteSentAt"] = .null
            record["quoteExpiresAt"] = .null
        }
        // AND WHICH PLATFORM ORDER. `lib/order-new.js` builds the record from
        // a fixed list of fields and keeps neither `source` nor
        // `sourceOrderId`, so until this they were handed in and dropped: the
        // reference check above could never match a job this Mac had made,
        // and a store retry filed under a new queue item became a second job.
        // Written on the record itself, the field the webhook path writes.
        record["source"] = .string(source)
        if !order.item.reference.isEmpty {
            record["sourceOrderId"] = .string(order.item.reference)
        }
        // WHICH PRODUCT EACH LINE IS, as the webhook's job keeps it
        // (`lib/store-order-job.js`): the reading matched by SKU, then exact
        // name, and a line it could not place is noted and left for the shop
        // to pick in the job inspector. A quote-form request is one model, not
        // a basket, and is left as it was.
        var toSet: [Int]?
        if case .array(let places)? = input[Self.unpricedKey] {
            toSet = places.compactMap { Self.plainNumber($0).map { Int($0) } }
        }
        if !order.item.isQuoteForm, let lines = try? await engine.storeOrderLines(reading: fresh.reading),
           case .array(let rows) = lines.storeLines, !rows.isEmpty {
            record["storeLines"] = .array(rows.enumerated().map { place, row in
                guard toSet?.contains(place) == true, case .object(var line) = row else { return row }
                line["unpriced"] = .bool(true)
                return .object(line)
            })
            if !lines.notes.isEmpty {
                let was = Shop.plainString(record["notes"]) ?? ""
                record["notes"] = .string(([was] + lines.notes).filter { !$0.isEmpty }.joined(separator: "\n"))
            }
        }
        // NOBODY HAS PRICED IT: no invoice, link or approval goes out at 0 until somebody does
        // (`PartFigures.priceNeeded`). A request without a cost is the same.
        if toSet != nil || (order.item.isQuoteForm && (Self.plainNumber(record["price"]) ?? 0) <= 0) {
            record["price"] = .number(0)
            record["priceToSet"] = .bool(true)
            for key in ["priceSource", "priceOverride"] { record.removeValue(forKey: key) }
        } else if !order.item.isQuoteForm,
                  let received = StoreOrderPayment.receivedPrice(order.item.payload, settings: out.settings) {
            // At its currency's own decimals: `newOrder` keeps two, and 12.345 dinars paid left 0.005 owed.
            record["price"] = .number(received)
        } else if !order.item.isQuoteForm, let had = Self.plainNumber(record["price"]),
                  let paid = StoreOrderPayment.totalPrice(order.item.payload, settings: out.settings), abs(paid - had) <= 0.0051 {
            // The order's own total, the price it was asked at: its third decimal back, too.
            record["price"] = .number(paid)
        }
        if allFromShelf {
            // Nothing about this waits on a machine. A shelf sale under
            // Pending is a job somebody goes looking for a free printer to
            // start.
            let at = StoreWriter.iso(now)
            record["status"] = .string("completed")
            record["completedAt"] = .string(at)
            record["statusHistory"] = .array([
                .object(["status": .string("completed"), "at": .string(at)]),
            ])
            record["queuePos"] = .null
            record["machineId"] = .null
            record["dueDate"] = .null
        }

        // ── THE VISITOR'S MODEL, WHEN THE QUOTE FORM CARRIED ONE ──────────
        //
        // In this same write: the library record (when the file is new to the
        // library) and the job pointing at it land together or not at all.
        // `QuoteFormFile` says why the drain waits for this.
        var fileFiled = false
        if let file {
            QuoteFormFile.stamp(file, on: &record)
            if case .filed(_, let newRecord?) = file.state {
                root["printFiles"] = .array([.object(newRecord)] + rows(root, "printFiles"))
            }
            fileFiled = true
        }

        var job: JSONValue = .object(record)
        var webhooks: [KhaytEngine.WebhookDelivery] = []
        let settingsNow = out.settings
        // ── PAID ONLINE ────────────────────────────────────────────────────
        //
        // WHAT THE STORE SAYS WAS PAID, and never what the job bills: a price
        // out of the catalogue is not the money that moved. Recorded through
        // the shared payment rule, not by setting a flag, which is how a book
        // ends up with a job that says paid and a balance that says owed.
        // `other`, because the store did not say which card. A payload of a
        // quote-form request is a visitor's: whatever it claims, nothing is paid.
        let said: StoreOrderPayment.Said = order.item.isQuoteForm ? .nothing
            : StoreOrderPayment.said(order.item.payload, order: job, settings: settingsNow, clients: clients)
        var recorded = false
        if case .record(let amount, _) = said {
            let today = localDay(now)
            // A NEW web order: nothing can have been carried onto it yet, so
            // there is no book to net (#2981).
            let done = try await engine.recordPayment(order: job, amount: amount, method: "other",
                                                      paidAt: StoreOrderPayment.day(order.item.payload, filedAt: record["intakeAt"], today: today),
                                                      today: today, settings: settingsNow,
                                                      orders: [], clients: clients)
            // A new web order has no plan to refuse against; if the rule ever
            // refuses, the job says the store was paid and asks how much.
            if done.refused == nil, done.ask == nil { job = done.order; recorded = true }
            if let asked = done.webhookEffects, !asked.isEmpty, case .object(let o) = job {
                webhooks = (try? await engine.webhookDeliveries(
                    order: job, effects: asked, settings: DevConnectors.withDev(settingsNow),
                    shopName: plainString(settingsNow["bizEn"])
                        ?? plainString(settingsNow["bizAr"]) ?? "Khayt",
                    clientName: emailClientName(for: o, in: clients),
                    currency: PortalPaymentQuestion.jobCurrency(job, settings: settingsNow, clients: clients),
                    at: ISO8601DateFormatter().string(from: now),
                    nowMs: now.timeIntervalSince1970 * 1000)) ?? []
            }
        }
        // What nobody could record is kept as a mark, not only as a note, so nothing here asks the
        // customer for it once somebody types a price.
        if !order.item.isQuoteForm, case .object(let o) = job {
            job = .object(StoreOrderPayment.mark(o, said, recorded: recorded, payload: order.item.payload))
        }
        root["printLog"] = .array([job] + orders)
        if newCustomer { root["clients"] = .array(clients) }

        // ONE settings write, and it starts from `out.settings`.
        //
        // `newOrder` advances the shop's invoice or quote counter and hands
        // the settings back with it advanced; the shelf is a different corner
        // of the same object. Writing the shelf first and the counter second
        // put the shelf back as it was, because `out.settings` was read before
        // the deduction — a bug that costs a customer-visible number and
        // nothing else notices.
        var settings = settingsNow
        for (productId, taken) in deductions {
            // Against the count THE BOOK holds now, not the one the screen was
            // drawn from — see `deductions`. Never below nothing, and a
            // product that has stopped being counted at all is left uncounted
            // rather than invented at zero.
            guard let onShelf = stockCount(of: productId, in: .object(settings)) else { continue }
            // Re-dated even when the figure lands where it already was: a
            // count carries the date it was taken, and this one is current as
            // of now.
            putStockCount(max(0, onShelf - taken), for: productId, into: &settings, at: now)
        }
        root["settings"] = .object(settings)
        return PutOnline(recorded: .made(jobId: jobId, clientId: clientId,
                                         newCustomer: newCustomer, paid: recorded),
                         webhooks: webhooks, fileFiled: fileFiled)
    }

    /// Is this queue item's order already a job in the book? By the
    /// platform's reference (the shared rule, so a webhook delivery and a
    /// queue item for the same order are one), or by the queue item's own id.
    static func alreadyInBook(_ order: OnlineOrder, source: String, orders: [JSONValue],
                              engine: KhaytEngine) async -> Bool {
        // A quote-form request's reference is the visitor's to write: matched
        // against the book it could pass for an order already recorded, and
        // be drained — deleted with its file — unimported.
        if !order.item.reference.isEmpty, !order.item.isQuoteForm,
           (try? await engine.storefrontOrderRecorded(printLog: .array(orders), source: source,
                                                      sourceOrderId: order.item.reference)) == true {
            return true
        }
        let filed = order.item.createdAt.map(StoreWriter.iso)
        return orders.contains { row in
            guard case .object(let o) = row, case .string(let id)? = o["intakeId"], id == order.id else { return false }
            // Same id, different filing time: a new request under a reused id.
            if let filed, case .string(let had)? = o["intakeAt"], had != filed { return false }
            return true
        }
    }

    /// Product id to HOW MANY this order takes, out of the effects list.
    ///
    /// ── `taken`, NOT `to`, AND THAT IS THE WHOLE POINT ───────────────────
    ///
    /// The effects list carries both: `taken` is how many came off, `to` is
    /// what would be left. `to` is an absolute figure worked out from the
    /// count as it was WHEN THE QUEUE WAS READ — which can be minutes ago, and
    /// a shop can have sold one over the counter, recounted, or had a sync
    /// arrive from another Mac since. Writing that figure would put the shelf
    /// back to a number that was true then and is not now, silently.
    ///
    /// The relative figure is applied against whatever the book says inside
    /// the write chain, which is the only place the current count can be read
    /// honestly. Same reason `lib/lan-server.js` does its deduction inside
    /// `updateStoreOnDisk` rather than before it.
    static func deductions(_ effects: [JSONValue]) -> [(String, Int)] {
        effects.compactMap { effect in
            guard case .object(let f) = effect,
                  case .string("deduct")? = f["type"],
                  case .string(let productId)? = f["productId"],
                  case .number(let taken)? = f["taken"], taken > 0 else { return nil }
            return (productId, Int(saturating: taken))
        }
    }

    /// Each line of the order at its price, by the shared rule — nil only when
    /// the rule could not be asked.
    /// Product id → the price the store LISTS it at, as last read back from
    /// Khayt Cloud — what a customer was shown. A re-price the store is holding
    /// for review (#1705) is in the book and not on the website, so an order
    /// is priced from this before the book. The held list's `was` fills in for
    /// a product the last read did not carry.
    var webStoreListedPrices: [String: Double] {
        var out: [String: Double] = [:]
        for change in webStorePricesHeld + webStoreLeavingHeld {
            if let n = Double(change.was), n.isFinite, n >= 0 { out[change.id] = n }
        }
        for (id, text) in webStoreHeld?.prices ?? [:] {
            if let n = Double(text), n.isFinite, n >= 0 { out[id] = n }
        }
        return out
    }

    func onlinePricing(_ order: OnlineOrder) async -> KhaytEngine.WebStorePricing? {
        guard let engine else { return nil }
        // A price in another currency isn't read: 30 dollars is not 30 riyals.
        let ours = StoreOrderPayment.linePricesCount(order.item.payload, settings: settingsDict)
        let lines: [JSONValue] = order.lines.map { line in
            var row: [String: JSONValue] = ["qty": .number(Double(max(1, line.qty)))]
            if let id = line.productId { row["productId"] = .string(id) }
            if ours, let paid = line.unitPrice { row["unitPrice"] = .number(paid) }
            return .object(row)
        }
        // What this app's catalogue prices each product at — the fallback for a
        // product the storefront was never given a price for. Only a real
        // figure: a product with nothing to price it is not free.
        var computed: [String: Double] = [:]
        // Nor one whose cost would leave its filament or its figures out.
        let unknown = Set(productRows.filter(AskingPrice.costUnknown).compactMap(Self.recordId))
        for row in catalogueRows where row.final > 0 && computed[row.id] == nil && !unknown.contains(row.id) {
            computed[row.id] = row.final
        }
        // A price of 0 nobody typed has no published price any more, but the store that sent
        // this order showed 0 for it (#3581 review, S2), and the calculated price would
        // charge for what was shown as free. What the store lists comes first, so it is read
        // when this Mac has not yet. If it can't be read, or does not list the product, nobody here
        // knows what was shown: no price is made up, a 0 included, and the job waits for one.
        let zero = Set((await webStoreReview())?.listings.filter { $0.issues.contains("zero_unconfirmed") }.map(\.id) ?? [])
            .intersection(order.lines.compactMap(\.productId))
        if !zero.isEmpty, webStoreHeld == nil { await refreshWebStore() }
        let listed = webStoreListedPrices
        for id in zero where listed[id] == nil { computed[id] = nil }
        return try? await engine.webStoreLinePrices(lines: lines, products: productRows,
                                                    settings: settingsValue, computed: computed,
                                                    listed: listed)
    }

    /// The job this order becomes, COSTED.
    ///
    /// ── THE BUG THIS EXISTS TO NOT REPEAT ────────────────────────────────
    ///
    /// The first cut handed `newOrder` a list of parts carrying a name and a
    /// quantity and nothing else. A part with no grams and no hours costs
    /// nothing, so every online order Khayt recorded would have landed in the
    /// book priced at **zero** — in the column the whole business is measured
    /// in, without throwing anywhere. That is not hypothetical: it is exactly
    /// what `lib/storefront-orders.js` was written for, where a Salla total
    /// read from a field that does not exist became `0` for every order the
    /// shop ever imported.
    ///
    /// So a line that names a product brings that product's OWN parts, at the
    /// rates the catalogue priced them with — the same `jobParts(from:)` the
    /// counter sale and the new-job sheet use — multiplied by how many were
    /// ordered.
    ///
    /// ── PRICED AT WHAT THE CATALOGUE PUBLISHED ───────────────────────────
    ///
    /// Each line at the price the shop's catalogue published for it, times the
    /// quantity (`onlinePricing`). The parts carry the COST; the price is the
    /// figure the customer was shown. When the store says what it RECEIVED for
    /// an order paid in full, that is the price instead: its discount and its
    /// shipping are in it, and the job owes nothing.
    ///
    /// A line that names nothing this shop sells is a part with the customer's
    /// own words and no cost, which is what a request is. It prices at zero
    /// because it genuinely is not priced yet, and the screen said so before
    /// the shop pressed the button.
    func onlineJobInput(_ order: OnlineOrder) async -> [String: JSONValue] {
        await onlineJob(order).input
    }

    /// What the order is asked for, whole or not at all (`AskingPrice`). nil for a quote-form
    /// request, which is priced from its model's figures.
    func onlineAsking(_ order: OnlineOrder) async -> AskingPrice.Asked? {
        guard !order.item.isQuoteForm else { return nil }
        // The money that moved comes first: a store discount or shipping is in it.
        if let got = StoreOrderPayment.receivedPrice(order.item.payload, settings: settingsDict) {
            return AskingPrice.Asked(price: got, unpriced: [])
        }
        guard let pricing = await onlinePricing(order) else { return nil }
        let ours = StoreOrderPayment.linePricesCount(order.item.payload, settings: settingsDict)
        return AskingPrice.of(pricing.lines.map { .init(unit: $0.unit, total: $0.total, source: $0.source) },
                              anyPaid: ours && order.lines.contains { $0.unitPrice != nil },
                              paid: StoreOrderPayment.totalPrice(order.item.payload, settings: settingsDict))
    }

    /// What `putOnlineOrder` reads off the input: the price waits, and for which lines.
    static let unpricedKey = "unpricedLines"

    /// `onlineJobInput`, and the lines on the order no price is known for.
    func onlineJob(_ order: OnlineOrder) async -> (input: [String: JSONValue], unpriced: [String]) {
        var drafts: [NewJobSheet.Draft] = []
        var onceCosts = ProductOnceCosts.none
        // For each draft: the line it came from and its count per ONE piece,
        // so `printOnly` can size it to what the shelf cannot cover.
        var origin: [(line: Int, perPiece: Int)?] = []
        var margin = defaultMargin
        var onlyProduct: Product?
        var products = 0

        // What the quote form showed the visitor, when the cloud signed it.
        let shown = order.item.isQuoteForm ? QuoteFormFile.Shown(order.item.payload) : nil

        for (index, line) in order.lines.enumerated() {
            guard let id = line.productId,
                  let product = await productForEditing(id) else {
                var unpriced = NewJobSheet.Draft()
                unpriced.name = line.name
                unpriced.qty = max(1, line.qty)
                // A quote-form request is one line, and the cloud measured its
                // model: grams and hours per piece. Costed here at THIS shop's
                // rates, so the quote opens at a real figure rather than zero;
                // what the visitor was shown goes in the notes beside it.
                if let shown, shown.grams > 0, shown.hours > 0 {
                    unpriced.grams = Money.fieldValue(shown.grams)
                    unpriced.hours = Money.fieldValue(shown.hours)
                    // At the quote sheet's own spool and printer — what the
                    // form priced with (`settings.lanApi.intakeQuote`), and what
                    // the desktop costs these at too.
                    var sheetSpool: String?, sheetPreset: String?
                    if case .object(let lan)? = settingsDict["lanApi"], case .object(let iq)? = lan["intakeQuote"] {
                        if case .string(let f)? = iq["filamentId"], !f.isEmpty { sheetSpool = f }
                        if case .string(let p)? = iq["presetId"], !p.isEmpty { sheetPreset = p }
                    }
                    unpriced.spoolId = sheetSpool
                    // A new part, as the desktop's intake makes it
                    // (`intakeQuotePart`): on the new quantity rule.
                    for (key, value) in Shop.newPartMark { unpriced.raw[key] = value }
                    unpriced.take(await costedPart(spoolId: sheetSpool, grams: shown.grams, hours: shown.hours,
                                                   qty: unpriced.qty, presetId: sheetPreset,
                                                   extra: Shop.newPartMark))
                }
                drafts.append(unpriced)
                origin.append(nil)
                continue
            }
            products += 1
            onlyProduct = products == 1 ? product : nil
            if products == 1 { margin = product.margin ?? defaultMargin }
            // ── ONE LINE OF N, AS THE STORE-ORDER RULE BUILDS IT ─────────
            //
            // A product with its own rates is the shared rule's line of
            // `line.qty` (#2586, `lib/store-order-job.js productLine`):
            // parts scaled, prep once for the line, finishing per piece,
            // packaging by the box, all from `productJobParts` with `units`.
            // It used to be one piece's labour and packaging times the qty.
            // A product saved before keeps its own sum, part by part.
            //
            // Built at the ORDERED count, every line, as before: this reading
            // is from queue time. Inside the write, `printOnly` cuts the parts
            // to what the shelf cannot cover NOW, and `onceCosts(fresh:)`
            // prices the labour and packaging for those same pieces.
            let units = max(1, line.qty)
            let built = await jobLine(product, units: units)
            onceCosts = onceCosts + built.once
            for var part in built.parts {
                if built.scaled {
                    // Already the line's count; per piece is that over units.
                    drafts.append(part)
                    origin.append((index, max(1, part.qty / units)))
                    continue
                }
                // The product's part count is PER ONE. Six hoods is six times
                // each of a hood's parts.
                let perPiece = max(1, part.qty)
                // Overflow-safe: both counts are clamped, but a product's own
                // part count is the shop's and is not.
                let (total, overflow) = perPiece.multipliedReportingOverflow(by: units)
                part.qty = overflow ? Int.max : total
                drafts.append(part)
                origin.append((index, perPiece))
            }
        }

        // ── EACH LINE AT ITS OWN PRICE, TIMES HOW MANY ────────────────────
        //
        // The parts above were multiplied by the quantity; the PRICE was not.
        // Handed the one product's rule, a product with a typed price brought
        // that price in as the whole job's total — three of a 50 product was a
        // job of 50, recorded as paid 50 — and a basket of two products lost
        // both typed prices and was priced at the first one's margin.
        //
        // So every line is priced by the shared rule
        // (`KhaytWebstoreOrder.linePrices`) at what the catalogue PUBLISHED for
        // it — the figure the customer was shown — else the product's typed
        // price, else what this app's catalogue computes it at; times the
        // line's quantity. The job's total is their sum, and travels as the
        // job's typed price so nothing re-derives it from a margin.
        var rule = onlyProduct.map(Self.priceRule(of:)) ?? PriceRule()
        var unpriced: [String] = []
        let asked = await onlineAsking(order)
        if let asked {
            unpriced = asked.unpriced.filter(order.lines.indices.contains).map { order.lines[$0].name }
            rule = PriceRule(override: asked.price ?? 0)
        }
        var noPrice = unpriced.isEmpty ? "" : onlineNoPrice(unpriced)
        // Paid, and nobody said how much: no payment of 0 is recorded, and the job says why it is open.
        if let asked, asked.price == nil, order.decision?.paid == true {
            noPrice = [noPrice, words.callIt("mac.online_paid_unknown")].filter { !$0.isEmpty }.joined(separator: "\n")
        }

        // Partly paid, refunded, cancelled or not paid at the store: what the shop must look at there.
        if !order.item.isQuoteForm, let key = StoreNotes.key(for: order.item.payload) {
            noPrice = [noPrice, words.callIt(key)].filter { !$0.isEmpty }.joined(separator: "\n")
        }

        var input = newJobInput(
            parts: drafts, project: order.title, clientId: nil,
            margin: margin, discountPct: 0, shippingCost: 0, deposit: 0,
            // A quote-form request is a QUOTE on every path — with a file
            // (`recordQuoteForm`) or without one (`writeOnlineOrder`): nothing
            // was agreed or paid, so it takes no invoice number.
            rush: false, asQuote: order.item.isQuoteForm,
            // Only when the whole order IS that product. A basket of three
            // different things is not one of them, and stamping it with a
            // productId would report the sale against the wrong catalogue row
            // — and bring that product's packaging and assembly with it.
            fromProduct: onlyProduct,
            rule: rule, onceCosts: onceCosts)
        // The product's components are PER ONE assembled piece, and the shared
        // deduction draws `qtyPerUnit × assemblyQty`. Six hoods take six sets
        // of magnets, not one.
        if let onlyProduct {
            let ordered = order.lines.filter { $0.productId == onlyProduct.id }
                .reduce(0) { $0 + max(1, $1.qty) }
            if ordered > 1 {
                let perOne = Self.plainNumber(onlyProduct.rest["assemblyQty"]).map { max(1, $0) } ?? 1
                input["assemblyQty"] = .number(perOne * Double(ordered))
            }
        }

        if let asked, asked.price == nil {
            input[Self.unpricedKey] = .array(asked.unpriced.map { .number(Double($0)) })
        }
        input["source"] = .string(order.source.isEmpty ? "online" : order.source)
        // WHAT THE CUSTOMER CHOSE, where the person at the printer reads. A
        // product's parts say what to print; only the order says it was the
        // red one. Said after the description, one line per chosen line.
        let chosen = order.lines.filter { !$0.options.isEmpty }
            .map { "\($0.name) × \($0.qty) — \($0.optionText)" }
        let shownNote = shown.map { $0.note(words) } ?? ""
        // The visitor's link (the form asks for one when it could not keep the
        // file — it can be the only copy) and how to reach them.
        var reach: [String] = []
        if order.item.isQuoteForm {
            if let link = order.item.text("link"), let url = URL(string: link),
               url.scheme?.lowercased() == "https" || url.scheme?.lowercased() == "http" {
                reach.append(words.callIt("mac.qfe_note_link", ["link": .string(link)]))
            }
            if let contact = order.item.text("contact"), !contact.isEmpty {
                reach.append(words.callIt("mac.qfe_note_contact", ["contact": .string(contact)]))
            }
        }
        // The shop's own to-do. `notes` prints on the packing slip the customer opens.
        if !noPrice.isEmpty { input["internalNotes"] = .string(noPrice) }
        input["notes"] = .string(([order.item.text("description") ?? ""] + chosen + reach + [shownNote])
            .filter { !$0.isEmpty }.joined(separator: "\n"))
        // The platform's own reference, structured rather than only quoted in
        // the notes — it is the identity a retried delivery shares with its
        // first attempt. Same field `lib/lan-server.js` writes.
        if !order.item.reference.isEmpty {
            input["sourceOrderId"] = .string(order.item.reference)
        }
        // Whether it all comes off the shelf is decided again inside the write
        // (`putOnlineOrder`), against the count the book holds then; this is
        // what the screen showed.
        if order.allFromShelf { input["fromStock"] = .bool(true) }
        // Each product part remembers its line and its count per piece, so the
        // write can print only what the shelf does not cover (`printOnly`).
        if case .array(var rows)? = input["parts"], rows.count == origin.count {
            for (i, from) in origin.enumerated() {
                guard let from, case .object(var row) = rows[i] else { continue }
                row[Self.lineKey] = .number(Double(from.line))
                row[Self.perPieceKey] = .number(Double(from.perPiece))
                rows[i] = .object(row)
            }
            input["parts"] = .array(rows)
        }
        return (input, unpriced)
    }

    private func onlineNoPrice(_ products: [String]) -> String {
        words.callIt("mac.online_no_price", ["products": .string(products.joined(separator: ", "))])
    }

    /// `notes` without the sentences above, in whichever language they were written: they are
    /// about that order, and its copy or reprint was not paid at the store.
    nonisolated static func withoutOnlineToDo(_ notes: String) -> String {
        let paid = Set(Words.supported.compactMap { Words.mine("mac.online_paid_unknown", $0) })
        let noPrice = Words.supported.compactMap { Words.mine("mac.online_no_price", $0) }
            .map { $0.components(separatedBy: "{products}") }.filter { $0.count == 2 }
        return notes.components(separatedBy: "\n").filter { line in
            !paid.contains(line) && !StoreNotes.sentences.contains(line) && !noPrice.contains {
                line.count > $0[0].count + $0[1].count && line.hasPrefix($0[0]) && line.hasSuffix($0[1])
            }
        }.joined(separator: "\n")
    }

    /// How many pieces of a product line the job makes: all of them when
    /// the shelf covers the whole order (that job is recorded from stock),
    /// else those still to print. `lib/store-order-job.js` build's count.
    static func lineUnits(_ order: OnlineOrder, _ line: OnlineOrder.Line) -> Int {
        let ordered = max(1, line.qty)
        return order.allFromShelf ? ordered : max(0, min(ordered, line.toPrint))
    }

    /// The labour and packaging, once per line (#2581, #2586), of every product
    /// line with its own rates, at the pieces `reading` says to make
    /// (`lineUnits`), through `productJobParts` with `units` — the store-order
    /// rule's `build`. Nil when the order has no such line, so nothing is
    /// touched. Run inside the write, on the reading taken there.
    static func onceCosts(_ reading: OnlineOrder, root: [String: JSONValue],
                          engine: KhaytEngine) async throws -> ProductOnceCosts? {
        let products = rows(root, "products")
        var total = ProductOnceCosts.none
        var any = false
        for line in reading.lines {
            guard let id = line.productId,
                  case .object(let product)? = products.first(where: { recordId($0) == id }),
                  ProductRates.usesOwn(product), !ProductRates.labourPerPart(product),
                  case .array(let parts)? = product["parts"] else { continue }
            any = true
            let units = lineUnits(reading, line)
            if units == 0 { continue }
            var record: [String: JSONValue] = ["parts": .array(parts)]
            for (k, v) in ProductRates.pricingFields(product) { record[k] = v }
            let built = try await engine.productJobParts(.object(record), inventory: rows(root, "inventory"),
                                                         settings: settings(root),
                                                         consumables: rows(root, "consumables"), units: units)
            total = total + ProductOnceCosts(labour: built.labourCost, packaging: built.packagingCost)
        }
        return any ? total : nil
    }

    /// The currency to write on a web order's job, or nil to leave it to `newOrder`.
    ///
    /// The store shows, and is paid in, the shop's currency. A buyer matched to a customer kept
    /// in another one would have the order's total read as THEIR money: 50 SAR became a 50 USD
    /// job. So the job stays in what the buyer was shown, and its deposit, tax and payment links
    /// follow the job's own currency. A quote request with no price yet is worked out from cost,
    /// which `newOrder` converts.
    static func storeCurrency(_ input: [String: JSONValue], isQuoteForm: Bool,
                              settings: [String: JSONValue], clients: [JSONValue]) -> String? {
        guard !isQuoteForm || input["priceOverride"] != nil else { return nil }
        let shop = JobCurrency.shopCode(settings)
        let money = JobCurrency.of(clientId: plainString(input["clientId"]), settings: settings, clients: clients)
        return money.code == shop && money.withoutRate == nil ? nil : shop
    }

    static let lineKey = "_onlineLine"
    static let perPieceKey = "_onlinePerPiece"

    /// The job's parts sized to what the shelf does NOT cover.
    ///
    /// A mixed order — two from the shelf, one to print — took the shelf's two
    /// AND got parts for all three, so the shop printed (and the completion
    /// deducted filament for) pieces it had already handed out of stock. Each
    /// product line now prints `toPrint` pieces, as the reading taken INSIDE
    /// the write counts them; a line the shelf covers whole prints nothing. An
    /// order the shelf covers entirely keeps its parts — that job is recorded
    /// finished from stock, and its parts are what it cost.
    ///
    /// The markers are removed either way: they are this app's bookkeeping,
    /// not the book's.
    static func printOnly(_ input: [String: JSONValue], reading fresh: OnlineOrder) -> [String: JSONValue] {
        guard case .array(let rows)? = input["parts"] else { return input }
        var out = input
        var kept: [JSONValue] = []
        let lines = fresh.lines
        var scaledLines: [Int: (ordered: Int, toPrint: Int)] = [:]
        for row in rows {
            guard case .object(var part) = row else { kept.append(row); continue }
            let line = plainNumber(part[lineKey]).map { OnlineOrder.count($0) }
            let perPiece = plainNumber(part[perPieceKey]).map { OnlineOrder.count($0) }
            part.removeValue(forKey: lineKey)
            part.removeValue(forKey: perPieceKey)
            if !fresh.allFromShelf, let line, let perPiece, lines.indices.contains(line) {
                let l = lines[line]
                let ordered = max(1, l.qty)
                let toPrint = max(0, min(ordered, l.toPrint))
                scaledLines[line] = (ordered, toPrint)
                if toPrint == 0 { continue }
                let qty = Double(perPiece * toPrint)
                part["qty"] = .number(qty)
                if let unit = plainNumber(part["unitCost"]) { part["baseCost"] = .number(unit * qty) }
            }
            kept.append(.object(part))
        }
        out["parts"] = .array(kept)
        // The assembly count goes with it: a set of magnets per piece MADE.
        if scaledLines.count == 1, let only = scaledLines.values.first,
           let assembly = plainNumber(out["assemblyQty"]), only.toPrint < only.ordered {
            let perOne = max(1, assembly / Double(only.ordered))
            out["assemblyQty"] = .number(perOne * Double(max(1, only.toPrint)))
        }
        return out
    }
}

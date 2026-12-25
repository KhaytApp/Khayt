import Combine
import CryptoKit
import Foundation
import os
import KhaytCore

@MainActor
final class KhaytAPIClient: ObservableObject {
    let settings: ConnectionSettings
    private let session: URLSession

    /// When the data currently on screen was last true, if it came from the
    /// cache rather than the desktop. `nil` means what you are looking at is
    /// live. Published so the UI can say so instead of quietly showing old
    /// numbers as though they were current.
    @Published private(set) var servingCachedSince: Date?

    /// True while the screens are reading this phone's own book rather than
    /// asking the desktop. Not a degraded mode — it is the normal one once a
    /// shop has paired with a Mac that can hand the book over.
    @Published private(set) var servingFromBook = false

    /// Edits made on this phone that the Mac has not taken yet.
    ///
    /// Zero is the normal state, including when there is no book at all — a
    /// phone with nothing to send and a phone that cannot send are different
    /// things, but neither has anything waiting.
    @Published private(set) var pendingCount = 0
    /// Edits handed to the owner on the Mac, waiting for a decision (item 12,
    /// `ImportHold`). Not in `pendingCount`: nothing sends them.
    @Published var heldForOwnerCount = 0
    /// What the owner decided, said once and dismissed (`ImportHold`).
    @Published var ownerDecided: String?
    /// Edits held for a Mac this phone is no longer paired with: offered to the new one.
    @Published var heldForAnotherMac = 0
    /// Of `unsentBeforeSignOut`'s count, how many are with the owner on the Mac.
    @Published var heldAtSignOut = 0
    /// Edits are held but the Mac answering has not been confirmed yet, so
    /// nothing is asked: the waiting strip says so.
    @Published var heldWaitsForTheMac = false
    /// Changes the Mac refused by its own rule (#87), with what each held
    /// (amount, day, what it was for) so a refused new expense can be entered
    /// again. Kept across launches; only dismissing the strip drops it (or a
    /// wipe of the shop: Sign out, another book).
    /// One change the Mac refused for good: the line shown, the FULL record
    /// as it was sent (every field, so it can be entered again; Fable review
    /// of #3070), and the Mac it was refused by.
    struct NotSaved: Codable, Equatable, Sendable {
        let line: String
        let record: JSONValue?
        let shop: String
        /// A payment or refund of this phone's that the computer's copy took
        /// the place of (`MoneyNotKept.swift`).
        var money: MoneyMade? = nil
    }
    @Published private(set) var notSaved: [NotSaved] = KhaytAPIClient.storedNotSaved() {
        didSet { if let data = try? JSONEncoder().encode(notSaved) { UserDefaults.standard.set(data, forKey: Self.notSavedKey) } }
    }
    nonisolated static let notSavedKey = "khayt.notSavedOnMac.v2"
    nonisolated static func storedNotSaved() -> [NotSaved] {
        guard let data = UserDefaults.standard.data(forKey: notSavedKey) else { return [] }
        return (try? JSONDecoder().decode([NotSaved].self, from: data)) ?? []
    }
    /// This Mac's refused changes, as the strip says them. Setting nil is the
    /// person dismissing them; a wipe forgets every shop's (`forgetNotSaved`).
    var notSavedOnMac: String? {
        get {
            let mine = notSaved.filter { $0.shop == settings.macIdentityKey && $0.money == nil }
            return mine.isEmpty ? nil : mine.map(\.line).joined(separator: "\n")
        }
        set { if newValue == nil { notSaved.removeAll { $0.shop == settings.macIdentityKey && $0.money == nil } } }
    }
    func forgetNotSaved() { notSaved = [] }
    /// Payments and refunds that were not kept: a strip and a Done of their
    /// own, so none goes unseen with a refused expense (Fable, #3597 F5).
    var moneyNotKept: String? {
        let mine = notSaved.filter { $0.shop == settings.macIdentityKey && $0.money != nil }
        return mine.isEmpty ? nil : mine.map(\.line).joined(separator: "\n")
    }
    func dismissMoneyNotKept() { notSaved.removeAll { $0.shop == settings.macIdentityKey && $0.money != nil } }
    /// How many are still listed, whichever name the shop had: what leaving it asks about.
    var moneyListed: Int { notSaved.filter { $0.money != nil }.count }
    /// For the message of a question that ends in wiping them. Empty: none.
    var moneyListedLine: String { Self.moneyListedLine(moneyListed) }
    nonisolated static func moneyListedLine(_ n: Int) -> String {
        n > 0 ? "\n\n" + L10n.format("pay.not_kept_listed", n) : ""
    }
    /// The same shop under a new name (a re-keyed Mac, one paired after the cloud).
    func keepMoneyLinesWithTheShop() {
        let shop = settings.macIdentityKey
        guard notSaved.contains(where: { $0.money != nil && $0.shop != shop }) else { return }
        notSaved = notSaved.map { $0.money == nil ? $0 : NotSaved(line: $0.line, record: $0.record, shop: shop, money: $0.money) }
    }
    func addNotSaved(_ lines: [NotSaved]) { notSaved += lines }
    /// One line of the same money, recorded again now.
    func dropNotSaved(money: MoneyMade) {
        let shop = settings.macIdentityKey
        if let at = notSaved.firstIndex(where: { $0.shop == shop && $0.money?.isAgain(money) == true }) { notSaved.remove(at: at) }
    }
    /// Said already, so a second comparison of the same loss is quiet.
    var moneySaid: Set<String> = []
    /// Above 0 while a refused job's copy is being taken from the computer.
    var takingTheComputersCopy = 0
    /// Above 0 while a payment or refund is being written into the book.
    var moneyBeingRecorded = 0
    /// How long Save waits for the computer's copy before it says so.
    var moneyWait: Duration = .seconds(5)
    /// Save is waiting for it: the sheet says so.
    @Published var checkingTheJob = false
    /// Every field of this Mac's refused records, for "Copy details".
    var notSavedDetails: String {
        notSaved.filter { $0.shop == settings.macIdentityKey }.compactMap { Self.details($0.record) }.joined(separator: "\n\n")
    }
    nonisolated static func details(_ record: JSONValue?) -> String? {
        guard case .object(let r)? = record else { return nil }
        func s(_ k: String) -> String? {
            switch r[k] {
            case .string(let v)?: return v.isEmpty ? nil : v
            case .number(let n)?: return n.formatted(.number.locale(L10n.locale).grouping(.never))
            default: return nil
            }
        }
        var rows: [String] = []
        for (label, key) in [("exp.date.label", "date"), ("exp.amount", "amount"), ("exp.vat", "vatAmount"),
                             ("exp.category", "category"), ("exp.note", "note"), ("exp.receipt_ref", "receiptRef")] {
            if let v = s(key) { rows.append(L10n.tr(label) + ": " + v) }
        }
        return rows.isEmpty ? nil : rows.joined(separator: "\n")
    }
    /// Expenses the Mac could not judge yet (its settings lost or missing, a
    /// reason this build does not know): kept pending and sent again later.
    @Published var waitingForMacCheck = 0
    /// The reasons that are a FINAL no: the expense will never be taken as it
    /// is. Anything else may pass next time, so the expense waits.
    nonisolated static let finalRefusals: Set<String> = ["filed_period", "bad_date"]

    /// The Mac paired now is another shop's, and this phone still holds the
    /// last shop's unsent edits (sync audit P1b): nothing is sent until a
    /// counted Sign out deletes them, or that shop's Mac is paired again.
    @Published var otherShopEdits: Bool = UserDefaults.standard.bool(forKey: KhaytAPIClient.otherShopKey) {
        didSet { UserDefaults.standard.set(otherShopEdits, forKey: Self.otherShopKey) }
    }
    nonisolated static let otherShopKey = "khayt.otherShopEdits"

    /// Whether this phone holds unsent or held edits that belong to another
    /// Mac than the one answering. Both books' `settings.bookId`, when both
    /// have one, decide; otherwise the Mac the book was last pulled from
    /// (`bookMacIdentity`) against the Mac paired now. Unknown on either side
    /// (an install from before this, a PIN pairing): the bookId check in
    /// `BookReader.adopt` is all there is.
    func editsBelongElsewhere(upstream: [String: JSONValue], reader: BookReader) async throws -> ShopMatch {
        guard let book, book.exists else { return .same }
        let held = try ImportHold.read(book)
        let outbox = try await reader.pendingChanges()
        // Lost payments still listed are this shop's too: another shop's book
        // takes its place only after the question that names them (#3597 F5).
        guard !(outbox?.isEmpty ?? true) || !ImportHold.heldKeys(held).isEmpty || moneyListed > 0 else { return .same }
        return Self.shopMatch(local: try book.read(), upstream: upstream,
                              origin: settings.bookMacIdentity, now: settings.macIdentityKey,
                              justPaired: settings.pullBeforeSend)
    }

    /// Whether two books are the same shop (review of #3076). A book's own id
    /// decides when both have one, then Khayt Cloud's shop id; then the Mac
    /// the book came from, but only to say SAME: a different or unknown Mac
    /// may be the same shop re-keyed or reinstalled, so it is "can't tell",
    /// which blocks and asks the owner (`confirmSameShop`), never "same".
    enum ShopMatch: Equatable { case same, different, unknown }

    ///
    /// With no record of where the book came from (an install from before
    /// this), the phone is still on the pairing it always had unless a Mac
    /// was paired since the last pull (`justPaired`): then it cannot tell.
    nonisolated static func shopMatch(local: [String: JSONValue], upstream: [String: JSONValue],
                                      origin: String, now: String, justPaired: Bool) -> ShopMatch {
        if let mine = BookReader.bookId(local), let theirs = BookReader.bookId(upstream) {
            return mine == theirs ? .same : .different
        }
        if let mine = cloudShopId(local), let theirs = cloudShopId(upstream) { return mine == theirs ? .same : .different }
        if !origin.isEmpty { return origin == now ? .same : .unknown }
        return justPaired ? .unknown : .same
    }

    nonisolated static func cloudShopId(_ store: [String: JSONValue]) -> String? {
        guard case .object(let s)? = store["settings"], case .object(let c)? = s["cloud"],
              case .string(let id)? = c["shopId"], !id.isEmpty else { return nil }
        return id
    }

    nonisolated static func shopName(_ store: [String: JSONValue]?) -> String? {
        guard case .object(let s)? = store?["settings"] else { return nil }
        // Nothing writes `shopName`: the name a shop types is `bizEn`/`bizAr`
        // (lib/lan-pages.js `shopNameOf`, the same order).
        var n = ShopFields.value("biz", s)
        if case .string(let own)? = s["shopName"], !own.isEmpty { n = own }
        let t = n.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : ImportOnce.stripBidi(String(t.prefix(80)))
    }

    /// The owner said the Mac paired now keeps the SAME shop (frame 395:2):
    /// the edits are its, the next pull folds them and they go. Only offered
    /// when the books could not tell (`otherShopMayConfirm`), never when their
    /// ids differ.
    func confirmSameShop() {
        guard otherShopEdits, otherShopMayConfirm else { return }
        if !settings.macIdentityKey.isEmpty { settings.bookMacIdentity = settings.macIdentityKey }
        sameShopConfirmed = true
        settings.pullBeforeSend = false
        otherShopEdits = false
    }

    /// Whether the block may be lifted by the owner's "same shop" (the books
    /// could not tell), or only by Sign out (their ids differ).
    @Published var otherShopMayConfirm: Bool = UserDefaults.standard.bool(forKey: "khayt.otherShopMayConfirm") {
        didSet { UserDefaults.standard.set(otherShopMayConfirm, forKey: "khayt.otherShopMayConfirm") }
    }
    /// The shop the Mac paired now keeps, as its book names it.
    @Published var otherShopName: String = UserDefaults.standard.string(forKey: "khayt.otherShopName") ?? "" {
        didSet { UserDefaults.standard.set(otherShopName, forKey: "khayt.otherShopName") }
    }
    /// Said once by the owner; the next pull that would have asked folds.
    var sameShopConfirmed: Bool {
        get { UserDefaults.standard.bool(forKey: "khayt.sameShopConfirmed") }
        set { UserDefaults.standard.set(newValue, forKey: "khayt.sameShopConfirmed") }
    }
    /// Edits the cloud push held back: made from an older copy than the one
    /// now here, they wait for the Mac's own route to judge them.
    @Published var waitingForTheMac = 0
    /// A round with the owner's Mac is running (`settleWithOwner`).
    var settlingWithOwner = false
    /// What forgetting the shop's traces does (`forgetBookForFloorMode`); a test counts it.
    var forgetTraces: () -> Void = { ShopTraces.forget() }
    /// The phone writes the paired Mac serves for THIS phone beyond its role's
    /// scopes (`can` on `/api/devices/self`): today `network-switch`. Empty
    /// until the Mac says so, signed; never kept between launches.
    @Published private(set) var macCan: Set<String> = []
    #if DEBUG
    /// Tests and `-KhaytGrants` screenshots: what the Mac listed, set by hand.
    func debugSetMacCan(_ can: Set<String>) { macCan = can }
    /// `-KhaytGrants a,b`: a manager's phone without the book, the Mac listing these.
    nonisolated(unsafe) static var debugGrants: Set<String>?
    #endif
    /// The Mac identity this launch already asked `/api/devices/self` whether
    /// it signs its deltas answers (`learnSignsDeltas`).
    var askedSignsDeltas: String?

    /// What this phone holds of the order history, when it holds only part.
    @Published private(set) var historyWindow: HeldWindow?
    /// When to ask the shop for live printers again, after it did not answer.
    private var lanLiveRetryAt: Date?

    /// This phone's own Khayt Cloud sign-in, when it has one — see `CloudSession`.
    @Published private(set) var cloud: CloudSession? = CloudSession.load() {
        didSet { gateEdits() }
    }

    // MARK: - A viewer's sign-in

    /// Whether this phone may edit the shop. Not when its only way to the
    /// shop is a VIEWER's cloud sign-in: the cloud takes no writes from one,
    /// and with no Mac paired an edit kept here would be lost at the next
    /// pull. A paired Mac takes the phone's edits whatever the cloud role.
    var canWrite: Bool {
        #if DEBUG
        if Self.debugReadOnly { return false }
        #endif
        // A viewer phone paired by number changes nothing (no write scope);
        // the Mac refuses it too, this keeps the buttons from being offered.
        if !settings.isSampleShop, settings.pairedByCode, !settings.can("orders:write") { return false }
        return Self.mayEdit(cloudRole: cloud?.role, macPaired: macPaired, sample: settings.isSampleShop)
    }

    // ── ONLY THE OWNER'S PHONE WRITES THE BOOK ─────────────────────────────
    //
    // The Mac takes a phone's book edits (`POST /api/store/deltas`, a whole
    // record per change) only with `book:write`, the owner's (lib/device-
    // roles.js). A manager holds the book to READ. Its edits used to go into
    // the book all the same, were refused 403 on every send, and each pull
    // folded them back on top: saved on the phone, never on the Mac (audit
    // Dec 2, sync H1). So a phone without `book:write` writes through the
    // role-checked routes (orders, inventory, waste, expense, the waiting
    // list), field by field, and an edit with no route says it is the
    // owner's. A PIN-paired phone is the owner; a phone with no Mac (cloud
    // only) keeps the cloud's own rule.

    /// Whether this phone writes its edits into its book.
    var mayWriteBook: Bool {
        #if DEBUG
        if Self.debugGrants != nil { return false }
        #endif
        return settings.isSampleShop || !settings.pairedByCode || settings.can("book:write")
    }

    /// May this phone send its book's edits up the Khayt Cloud chain?
    ///
    /// The chain reaches the Mac's book (it merges the cloud about every 15
    /// minutes), so it is a way into the book like `POST /api/store/deltas`,
    /// and the same grant decides. A phone paired with a Mac by number: only
    /// with that Mac's `book:write`. Before, the cloud role alone decided, so
    /// a manager phone the Mac refuses (H1) sent the same edits through the
    /// cloud and the Mac folded them in. A phone paired by the owner PIN is
    /// the owner, and a phone with no Mac has no grant to ask: there the
    /// cloud role decides, as before. A phone that may not push still pulls,
    /// and its edits stay pending (item 12, the owner's import, takes them).
    ///
    /// Paired by number is `pairedByCode`, OR a Mac role still held (#3035
    /// review): a wrong PIN typed later clears `pairedByCode` but leaves the
    /// role, and that phone is no owner. A role not known yet (a phone the
    /// Mac revoked) reads as viewer: no push.
    func mayPushBookToCloud(_ session: CloudSession) -> Bool {
        guard session.canWrite else { return false }
        if settings.pairedByCode || settings.deviceRole != nil { return settings.can("book:write") }
        return true
    }

    /// Whether a cloud pull settles a price cut that arrived (#120, item 105;
    /// `CloudSync.settleArrived`): only a phone that writes its book AND may
    /// send it up the chain. One that may not would keep the settle as an
    /// edit it can never send; the device that writes the book settles it.
    func settlesAboveBill(_ session: CloudSession) -> Bool {
        mayWriteBook && mayPushBookToCloud(session)
    }

    /// The book, when this phone may write it.
    var writableBook: CompanionBook? { mayWriteBook ? book : nil }

    /// What the Mac lists in `can` (`GET /api/devices/self`, signed) for the
    /// three moves a phone without the book makes by route (J11 B2). Each is
    /// present only when the Mac serves the route AND this pairing holds the
    /// scope: `cancel-job` = the owner ticked `orders:cancel` for this manager
    /// (a per-pairing grant no role carries), `decline-quote` = `quote:write`,
    /// `mark-delivered` = `orders:write`. An older Mac lists none of them.
    enum RouteGrant {
        static let cancelJob = "cancel-job"
        static let declineQuote = "decline-quote"
        static let markDelivered = "mark-delivered"
        /// `POST /api/orders/:id/qc-fail`, served for a role with
        /// `orders:write` (Windows/Linux first; the Mac's follows).
        static let qcFail = "qc-fail"
    }

    /// Whether this phone writes the book itself (the shop's rule runs here).
    private var holdsWritableBook: Bool { writableBook?.exists ?? false }

    /// May this phone decline a quote? Decline CANCELS it (`QuoteAnswer`). On
    /// the phone that writes the book the shop's status rule runs here
    /// (`engine.moveJob`); elsewhere only when the Mac says it takes the
    /// decline from this phone (`decline-quote`): `PATCH /api/orders/:id
    /// {status:"cancelled"}` under `quote:write`. Otherwise not offered.
    var mayDeclineQuote: Bool { holdsWritableBook || macCan.contains(RouteGrant.declineQuote) }

    /// May this phone cancel a job (J11, Figma 497:244)? On the book: a cancel
    /// is `engine.moveJob` to `cancelled` (`cancelledAt`, VAT out of its
    /// period, timer stopped, payments kept), the Mac's own Cancel Job.
    /// Elsewhere only with the owner's `orders:cancel` grant (`cancel-job`):
    /// the same PATCH, where the Mac runs that rule. Otherwise "Cancel on the
    /// Mac", greyed (497:297).
    var mayCancelJob: Bool { holdsWritableBook || macCan.contains(RouteGrant.cancelJob) }

    /// Whether the book holds this job as handed over (`deliveredAt` set).
    func deliveredInBook(_ orderId: String) -> Bool {
        guard let book, book.exists, case .array(let rows)? = try? book.read()["printLog"] else { return false }
        for case .object(let o) in rows where o["id"] == .string(orderId) {
            if case .string(let at)? = o["deliveredAt"], !at.isEmpty { return true }
        }
        return false
    }

    /// A job as the book holds it now, for a confirmed Cancel to look again
    /// before it writes: its status, and whether its invoice was voided. Nil
    /// when the book does not hold it.
    ///
    /// A phone with no book at all has nothing to look in: `shown`, the job
    /// as its page holds it, and the Mac's rule decides on the PATCH.
    func cancelSnapshot(orderId: String, shown: (status: String, voided: Bool)? = nil) -> (status: String, voided: Bool)? {
        guard let book, book.exists else { return shown }
        guard case .array(let rows)? = try? book.read()["printLog"] else { return nil }
        for case .object(let o) in rows where o["id"] == .string(orderId) {
            guard case .string(let status)? = o["status"] else { return nil }
            var voided = false
            if case .string(let at)? = o["voidedAt"], !at.isEmpty { voided = true }
            return (status, voided)
        }
        return nil
    }

    /// May this phone mark a finished job Delivered? On the book, or by
    /// `POST /api/orders/:id/delivered` when the Mac lists `mark-delivered`
    /// (`orders:write`). Otherwise Delivered is shown and not set.
    var mayMarkDelivered: Bool { holdsWritableBook || macCan.contains(RouteGrant.markDelivered) }

    /// For an edit that only the book can carry: refused on a phone that may
    /// not write it, before anything is written.
    func requireBookWrite() throws {
        guard mayWriteBook else { throw KhaytAPIError.server(L10n.tr("role.needs_owner_phone")) }
    }

    // ── A MANAGER'S EDITS GO BY ROUTE (manager-routes-contract.md, #2941) ──
    //
    // An edit a phone without `book:write` used to refuse goes to its
    // role-checked route instead: the rule runs on the Mac against its live
    // book (`lib/lan-rest.js`), the Mac checks the role (`lib/device-roles.js`),
    // and this phone's copy is pulled after. Each carries an Idempotency-Key
    // per action: a retry after a lost answer resends the same key, and the
    // Mac replays its first answer (`lib/lan-idempotency.js`).
    //
    // #2975 read (HIGH, MED): the key is let go ONLY on a definitive answer —
    // a 2xx, or a 4xx refusal other than `idempotency_in_flight`. Still
    // running on the Mac (409 in flight), a 5xx or no answer at all keep it,
    // and so does quitting the app: an unanswered action is kept on disk
    // (`PendingRoutes`) per job and action, and until it is answered only the
    // SAME request may go again. A different amount after a lost reply could
    // be a second payment.

    /// The shop an unanswered route action belongs to: the Mac's identity
    /// (its address before one is known). See `PendingRoutes`.
    var routeShop: String { settings.macIdentityKey.isEmpty ? settings.host : settings.macIdentityKey }

    /// An action sent and not answered, on this shop.
    func pendingRoute(form: String) -> PendingRoutes.Entry? { PendingRoutes.entry(shop: routeShop, form: form) }

    /// "It's saved — discard": the person says the Mac has it.
    func discardPendingRoute(form: String) { PendingRoutes.clear(shop: routeShop, form: form) }

    /// A manager's payment sent and not answered.
    func pendingPayment(orderId: String) -> PendingRoutes.Entry? { pendingRoute(form: "pay:\(orderId)") }

    enum PaymentCheck: Equatable {
        /// The Mac's paid total holds this payment: it was saved, and is let go.
        case landed
        /// The Mac's copy, pulled, without it: Resend is the way on.
        case notLanded(BookWriter.PaymentState?)
        /// The Mac did not answer: unknown.
        case unreachable
    }

    /// "Check first" (#2975 reads): the Mac's book pulled now, and the
    /// payment looked for exactly. The Mac writes a `paymentAudit` line for
    /// every phone payment (#2941: the verified device, the amount added);
    /// this one landed when the job holds a line from THIS device, for this
    /// amount, that this phone did not know of when it sent, stamped at or
    /// after then. Another phone's payment in between is not this one.
    ///
    /// No such line is not landed: a Mac that took the payment wrote it, and
    /// one without the route (before #2941) never took it at all. Only a
    /// phone that does not know its own device id (enrolled before ids) falls
    /// back to the paid total: what it saw before, plus the amount.
    ///
    /// Landed lets it go, so a Resend after the Mac forgot the key can never
    /// record it twice.
    func checkPayment(orderId: String) async -> PaymentCheck {
        guard let book, book.exists, (try? await pullBook(into: book)) != nil else { return .unreachable }
        let state = await paymentState(orderId: orderId)
        guard let held = pendingPayment(orderId: orderId) else { return .landed }
        let landed: Bool
        if let device = settings.device?.deviceId {
            landed = Self.auditHolds(Self.paymentAudit(orderId: orderId, in: try? book.read()), device: device,
                                     held: held)
        } else {
            landed = (state?.paid ?? 0) >= (held.paidBefore ?? 0) + (held.amount ?? 0) - 0.005
        }
        if landed {
            discardPendingRoute(form: held.form)
            return .landed
        }
        return .notLanded(state)
    }

    /// A job's `paymentAudit` lines, as the book holds them.
    nonisolated static func paymentAudit(orderId: String, in store: [String: JSONValue]?) -> [[String: JSONValue]] {
        guard case .array(let rows)? = store?["printLog"],
              case .object(let order)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .array(let lines)? = order["paymentAudit"] else { return [] }
        return lines.compactMap { if case .object(let l) = $0 { return l }; return nil }
    }

    /// Two minutes' allowance for the Mac's clock being behind this phone's.
    nonisolated static let auditClockSlack: TimeInterval = 120

    /// Whether the audit holds the pending payment: a line from `device` for
    /// its amount, new since it was sent.
    nonisolated static func auditHolds(_ audit: [[String: JSONValue]], device: String,
                                       held: PendingRoutes.Entry) -> Bool {
        let seen = Set(held.auditSeen ?? [])
        let since = held.sentAt.map { $0.addingTimeInterval(-auditClockSlack) }
        return audit.contains { line in
            guard line["device"] == .string(device), case .number(let added)? = line["added"],
                  abs(added - (held.amount ?? -1)) < 0.005 else { return false }
            if case .string(let id)? = line["id"], seen.contains(id) { return false }
            if let since, case .string(let at)? = line["at"],
               let when = ISO8601DateFormatter.withFractions.date(from: at) ?? ISO8601DateFormatter().date(from: at),
               when < since { return false }
            return true
        }
    }

    /// Saved on the Mac, but the pull after did not come back: said, so no
    /// one sends it again (#2975 read, LOW). Cleared by the next pull.
    @Published var savedNotShown = false

    /// Whether this phone may record a payment: into its book (the owner's),
    /// or by the route (`invoicing:write`, a manager). An operator may not.
    var mayTakePayment: Bool { mayWriteBook || settings.can("invoicing:write") }

    /// POST `path` as a manager's edit. Returns the Mac's answer.
    /// `payment`: what a payment's pending entry keeps for "Check".
    @discardableResult
    func managerRoute(_ path: String, method: String = "POST", body: [String: JSONValue] = [:], form: String,
                      already: String? = nil, currency: String? = nil, notFound: String? = nil,
                      signedReply: Bool = false, landed: (() -> Bool)? = nil,
                      refusal: ((Int, Data) -> KhaytAPIError?)? = nil,
                      payment: (amount: Double, method: String, paidBefore: Double, auditSeen: [String])? = nil)
        async throws -> Data {
        let bytes = try Self.sortedEncoder.encode(JSONValue.object(body))
        let digest = PendingRoutes.digest(bytes)
        let shop = routeShop
        let key: String
        if let held = PendingRoutes.entry(shop: shop, form: form) {
            // Sent before and never answered: only the same request again.
            guard held.digest == digest else { throw KhaytAPIError.server(L10n.tr("route.pending_differs")) }
            key = held.key
        } else {
            key = UUID().uuidString
            PendingRoutes.hold(.init(shop: shop, form: form, key: key, digest: digest, amount: payment?.amount,
                                     method: payment?.method, paidBefore: payment?.paidBefore,
                                     sentAt: payment == nil ? nil : Date(), auditSeen: payment?.auditSeen))
        }
        let signing = Signing()
        let (data, response) = try await request(path: path, method: method, body: bytes, requiresPin: true,
                                                 headers: [Self.idempotencyHeader: key], signing: signing)
        guard let http = response as? HTTPURLResponse else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        // `signedReply` (J11 B2, Fable review of #3408): believed only when
        // the Mac signed it, under this phone's key over this request's
        // nonce. Anything on the shop's Wi-Fi can answer "cancelled" or
        // "delivered"; an unsigned or forged answer is NO answer. The key is
        // kept (the same request goes again and the Mac replays), the book is
        // pulled, and only the pulled book can say it landed. Never success.
        if signedReply, !signing.verifies(http, data) {
            if let book, book.exists {
                do {
                    try await pullBook(into: book)
                    if landed?() == true {
                        PendingRoutes.clear(shop: shop, form: form)
                        return Data()
                    }
                } catch { savedNotShown = true }
            }
            throw KhaytAPIError.server(L10n.tr("route.reply_unchecked"))
        }
        let status = http.statusCode
        if status == 409, Self.errorCode(data) == "idempotency_in_flight" {
            throw KhaytAPIError.server(L10n.tr("route.in_flight"))
        }
        if status >= 500 { throw try decodeAPIError(data, status: status) }
        // Definitive: the action is over, and the next is a new one.
        PendingRoutes.clear(shop: shop, form: form)
        guard (200...299).contains(status) else {
            if status == 404, let notFound { throw KhaytAPIError.server(notFound) }
            // J11 B2 (#3409): a job the Mac does not know, asked by a phone
            // that is not the owner's, is a signed 403 `required:"owner"` —
            // with no job to judge, the rule makes it the owner's. On these
            // routes that means the job is gone, not "update the Mac".
            if let notFound, DeviceRole.refusedScope(status: status, body: data) == "owner" {
                throw KhaytAPIError.server(notFound)
            }
            // The route's own codes first, where it has words of its own.
            if let said = refusal?(status, data) { throw said }
            if let said = Self.managerRefusal(data, status: status, already: already, currency: currency) { throw said }
            throw try decodeAPIError(data, status: status)
        }
        if let book, book.exists {
            do { try await pullBook(into: book) } catch { savedNotShown = true }
        }
        return data
    }

    /// The `error` (or `code`) of a JSON answer.
    nonisolated static func errorCode(_ data: Data) -> String? {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        if case .string(let e)? = o["error"] { return e }
        if case .string(let c)? = o["code"] { return c }
        return nil
    }

    /// A route's refusal in this app's words, where the code has some. Nil:
    /// the Mac's own sentence (`decodeAPIError`).
    /// `already`: what to say to a 409 `already` (a request taken, a supplier
    /// on the book), which means something different on each route.
    /// `currency`: the job's, for a balance.
    nonisolated static func managerRefusal(_ data: Data, status: Int, already: String? = nil,
                                           currency: String? = nil) -> KhaytAPIError? {
        if let scope = DeviceRole.refusedScope(status: status, body: data) {
            // A Mac before #2941 lists no such route and keeps it the owner's:
            // the Mac needs updating, not the phone's role (#2975 read).
            if scope == "owner" { return .server(L10n.tr("route.mac_update")) }
            // The owner's grant was taken back since the Mac listed it.
            if scope == "orders:cancel" { return .server(L10n.tr("job.cancel.not_granted")) }
            // A manager's phone declines too: not "the owner's phone".
            if scope == "quote:write" { return .server(L10n.tr("quote.decline.needs_manager")) }
            return .server(L10n.tr("role.needs_owner_phone"))
        }
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .string(let code)? = o["code"] else { return nil }
        switch code {
        case "over_balance":
            var balance = 0.0
            if case .number(let n)? = o["balance"] { balance = n }
            return .server(L10n.format("pay.over_balance", Money.text(balance, currency)))
        case "positive_only": return .server(L10n.tr("pay.positive_only"))
        case "not_payable": return .server(L10n.tr("pay.not_payable"))
        case "not_shippable": return .server(L10n.tr("alert.print.not_shippable"))
        // J11 B2: the Mac's status gate, said in words.
        case "qc_fail_not_cancel": return .server(L10n.tr("job.cancel_qc.why"))
        case "not_cancellable": return .server(L10n.tr("job.cancel.not_cancellable"))
        case "not_completed": return .server(L10n.tr("job.handover.refused"))
        case "already": return already.map(KhaytAPIError.server)
        default: return nil
        }
    }

    /// A path segment, as the routes take it.
    nonisolated static func routeSegment(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id
    }

    /// A Mac this phone can deliver to: an address, and a PIN or an enrolment.
    private var macPaired: Bool {
        settings.isConfigured && (settings.device != nil || !settings.pin.isEmpty)
    }

    #if DEBUG
    /// `-KhaytReadOnly YES` on the launch line: the read-only state, for a
    /// screenshot. Debug builds only.
    static var debugReadOnly = false
    /// `-KhaytAwayShot N`: the strip of a phone working from its book with N
    /// changes waiting for the Mac, for a help-article screenshot.
    nonisolated(unsafe) static var debugPendingShot: Int?
    #endif

    nonisolated static func mayEdit(cloudRole: String?, macPaired: Bool, sample: Bool) -> Bool {
        sample || macPaired || cloudRole.map { $0 != "viewer" } ?? true
    }

    /// Tell the book whether edits are refused, and why. Every edit on the
    /// phone, whichever screen or intent makes it, goes through the book.
    private func gateEdits() {
        CompanionBook.editsRefused = canWrite ? nil : L10n.tr("cloud.read_only.refused")
    }

    private var settingsWatch: AnyCancellable?
    /// Set by `PrintActivities`; its tokens are registered again after a sign-in.
    weak var liveActivityPush: LiveActivityPush?
    /// Which way the book last went home, and when. Said on screen because a
    /// phone that synced through the cloud has reached the Mac only if the Mac
    /// has synced since.
    @Published private(set) var lastSync: SyncMark?
    /// Why the last cloud sync did not finish, in a sentence, or nil.
    @Published private(set) var cloudProblem: String?
    /// Khayt Cloud takes no single changes until a computer has sent the whole
    /// book. Stays through a round that never got an answer, so it is still
    /// said when the phone is offline; gone once nothing waits.
    @Published private(set) var cloudNeedsComputer = false
    /// Beside `cloudNeedsComputer`: it is the size of what waits, which no
    /// computer's sync changes. Said with its own sentence.
    @Published private(set) var cloudTooLarge = false
    /// "Is this your shop?", waiting for an answer: signed in, and nothing
    /// adopted or sent (Figma 589:2).
    @Published private(set) var cloudQuestion: CloudShopQuestion?
    /// The cloud shop a person said is this one. Kept in memory until the
    /// first pull that adopts it: a launch before that asks again.
    private var confirmedCloudShop: String?
    /// The last round found another shop than this phone's (`.wrongShop`).
    private var cloudShopRefused = false
    /// When a round last asked "Is this your shop?".
    private var cloudAskedAt: Date?
    /// Khayt Cloud has refused this phone's token — revoked from the shop's
    /// device list, most often, which the cloud answers with the same plain
    /// 401 as any bad token (khayt-cloud `docs/api-contract.md`). Nothing but
    /// signing in again fixes it, so Settings offers exactly that.
    @Published private(set) var cloudNeedsSignIn = false
    /// When this phone last read the Mac's settings — a settings read
    /// (`refreshMacSettings`) or a whole `/api/store` pull — or nil if it never
    /// has. Kept across launches; Unpair forgets it. A phone that reads its
    /// book from the cloud and has no date here has never seen the Mac's
    /// connectors (`ConnectorLaunch.showsMacHint`).
    @Published private(set) var macSettingsAt: Date? =
        UserDefaults.standard.object(forKey: KhaytAPIClient.macSettingsAtKey) as? Date
    nonisolated static let macSettingsAtKey = "khayt.mac.settingsAt"

    private func noteMacSettings(at date: Date = Date()) {
        macSettingsAt = date
        UserDefaults.standard.set(date, forKey: Self.macSettingsAtKey)
        pruneConnectorTraces(now: date)
    }

    #if DEBUG
    /// Tests only: the time a Mac settings read is stamped with.
    var testNow: Date?
    #endif

    private var settingsNow: Date {
        #if DEBUG
        if let testNow { return testNow }
        #endif
        return Date()
    }

    /// After the Mac's settings land (a settings read or a whole pull), the
    /// keys and confirmations of a connector the Mac removed go too, once it
    /// has stayed missing long enough (`ConnectorTraces.prune`). Only
    /// then: the cloud never hands settings down, so a cloud round says
    /// nothing about which connectors the shop has. Never in the sample shop,
    /// whose book is not the shop's.
    func pruneConnectorTraces(now: Date = Date()) {
        guard !isSampleShop, let book, book.exists, let store = try? book.read(),
              case .object(let settings)? = store["settings"] else { return }
        ConnectorTraces.prune(settings: settings, shop: self.settings.macIdentityKey, now: now)
    }

    /// Changes whenever a sync lands — a round home, or the Mac's settings
    /// read after it — for a view that reloads from the book then.
    var syncLanded: [Date] { [lastSync?.at, macSettingsAt].compactMap { $0 } }

    /// An answer that is not the Mac's (unsigned where it signs, or under a
    /// wrong reply MAC): said in the pending banner as well as thrown, since
    /// a background round (`deliverPendingOnce`, `moveOnMac`) drops the
    /// error and would otherwise show only the count (#3253 review).
    private func unreadableReply() -> KhaytAPIError {
        macRefused = L10n.tr("sync.unreadable_reply")
        return KhaytAPIError.server(L10n.tr("sync.unreadable_reply"))
    }

    /// The Mac answered a send but did not take some of the changes in it,
    /// in a sentence, or nil. Those changes stay pending (`sendPendingChanges`).
    @Published private(set) var macRefused: String?
    /// Edits this phone made that the Mac's copy outranked: the pull kept the
    /// Mac's, so they are gone from the phone too. Said until the person
    /// dismisses it, not only while something is pending (#2914 D3).
    ///
    /// A count, kept on disk and added to (#2914 N4): a relaunch does not
    /// lose it and a second loss does not overwrite the first.
    @Published private(set) var notKeptCount: Int = KhaytAPIClient.storedNotKept() {
        didSet { UserDefaults.standard.set(notKeptCount, forKey: Self.notKeptKey) }
    }
    nonisolated static let notKeptKey = "khayt.notKeptCount"
    var notKeptOnMac: String? {
        guard notKeptCount > 0 else { return nil }
        // By name when the Mac said which (a stale send, 409): what to redo.
        if !notKeptNames.isEmpty, notKeptNamesShop == settings.macIdentityKey {
            return L10n.format("sync.mac_newer.named", notKeptNames.formatted(.list(type: .and).locale(L10n.locale)))
        }
        return L10n.format("sync.mac_newer", notKeptCount)
    }
    /// What the person calls each record a stale send dropped an edit from
    /// (review Dec 4: a count alone sends them hunting). Kept with the count,
    /// on disk, until dismissed; the newest few.
    @Published private(set) var notKeptNames: [String] = UserDefaults.standard.stringArray(forKey: KhaytAPIClient.notKeptNamesKey) ?? [] {
        didSet { UserDefaults.standard.set(notKeptNames, forKey: Self.notKeptNamesKey) }
    }
    nonisolated static let notKeptNamesKey = "khayt.notKeptNames"
    /// Whose names they are: the paired Mac's identity when they were said.
    /// Names are shown only to the same shop (review Dec 4): one shop's
    /// customers never appear on another's banner, whatever path changed it.
    private var notKeptNamesShop: String {
        get { UserDefaults.standard.string(forKey: Self.notKeptNamesShopKey) ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: Self.notKeptNamesShopKey) }
    }
    nonisolated static let notKeptNamesShopKey = "khayt.notKeptNamesShop"
    nonisolated static let notKeptNamesCeiling = 12
    /// Named, every one; counted only where not already counted (the
    /// pull's own fold counts the records it took the Mac's copy of).
    func noteNotKept(_ dropped: [BookReader.Dropped]) {
        guard !dropped.isEmpty else { return }
        let named = dropped.map { $0.deleted ? L10n.format("sync.deleted_on_mac", $0.name) : $0.name }
        let shop = settings.macIdentityKey
        let kept = notKeptNamesShop == shop ? notKeptNames : []
        notKeptNames = Array((kept + named).suffix(Self.notKeptNamesCeiling))
        notKeptNamesShop = shop
        let counted = saidNotKept ?? []
        noteNotKept(Set(dropped.map(\.key)).subtracting(counted))
    }
    func noteNotKept(_ lost: Int) { if lost > 0 { notKeptCount = min(notKeptCount + lost, Self.notKeptCeiling) } }
    /// The records (`collection/id`) whose loss was said, by pull or cloud
    /// round, since the current send started listening: the stale-on-Mac
    /// branch then says only the records not said already (#2933 follow-up).
    /// Listening starts at the top of `sendPendingChanges`, so a loss a cloud
    /// round (the live channel's, say) says while the deltas are on their way
    /// is in it too (#2965 read). Nil: no send is listening.
    private var saidNotKept: Set<String>?
    func noteNotKept(_ keys: Set<String>) {
        saidNotKept?.formUnion(keys)
        noteNotKept(keys.count)
    }
    /// A count is a sentence on screen, not a ledger: past this it says this
    /// much (#2933 D3), and a corrupt stored value cannot overflow the sum.
    nonisolated static let notKeptCeiling = 9_999
    /// Read back clamped: what was stored by an older build, or by hand.
    nonisolated static func storedNotKept(_ defaults: UserDefaults = .standard) -> Int {
        min(max(defaults.integer(forKey: notKeptKey), 0), notKeptCeiling)
    }
    func dismissNotKept() { notKeptCount = 0; notKeptNames = []; notKeptNamesShop = "" }

    /// Edits this phone handed to the Mac to check because its sync notes
    /// could not be read (Dev Hub review of #3089): said until dismissed.
    @Published private(set) var syncNotesRecovered = 0
    var syncNotesRecoveredLine: String? {
        syncNotesRecovered > 0 ? L10n.format("sync.notes_recovered", syncNotesRecovered) : nil
    }
    func dismissSyncNotesRecovered() { book?.dismissSyncNotesRecovered(); syncNotesRecovered = 0 }

    struct SyncMark: Equatable {
        enum Route: Equatable { case mac, cloud }
        let route: Route
        let at: Date
    }

    /// The book, and the reader that turns it into what the screens decode.
    ///
    /// Optional because a build without its App Group container has neither, and
    /// because the companion still has to work against the Electron desktop,
    /// which does not serve `/api/store` and so never fills one.
    // Internal, not private: the WhatsApp extension (WhatsAppUpdates.swift) reads the book too.
    let book: CompanionBook?
    let reader: BookReader?
    /// Guards against a burst of screens each starting their own refresh.
    private var refreshing = false
    private var lastRefresh: Date?

    var isConfigured: Bool { settings.isConfigured }

    /// Whether this phone has any way home at all — a Mac it is paired with, a
    /// Khayt Cloud sign-in, or both. A phone set up from the cloud alone, while
    /// the Mac is out of reach or not yet reachable, is a working phone.
    var canSync: Bool { settings.isConfigured || cloud != nil }

    /// Does this phone hold a book at all? Published, so a screen gated on
    /// it redraws when a book arrives (a pull, a cloud round, the sample shop)
    /// or goes (unpair) without a relaunch. Kept by `refreshHoldsBook()`.
    @Published private(set) var holdsBook: Bool = false

    /// The same question asked of the disk, now: for a gate that must not
    /// trust a value that waits for its next refresh.
    nonisolated var holdsBookOnDisk: Bool { reader?.holdsAnyBook ?? false }

    /// Recompute `holdsBook` from the disk. Called after every path that can
    /// create or delete the book; assigns only on a change, so it never
    /// redraws a screen for nothing.
    func refreshHoldsBook() {
        let now = holdsBookOnDisk
        if holdsBook != now { holdsBook = now }
        refreshShopMode()
    }

    /// Simple or Professional, as the book on this phone says (`ShopMode`).
    /// Published, so a screen redraws when the Mac's settings change the mode.
    /// Professional with no book.
    @Published private(set) var shopMode: ShopMode = .professional
    private var shopModeTask: Task<Void, Never>?

    /// Read the mode again. Called with `refreshHoldsBook()`, which every path
    /// that makes, replaces or deletes the book (and every refresh round) calls.
    func refreshShopMode() {
        shopModeTask?.cancel()
        guard let reader else {
            if shopMode != .professional { shopMode = .professional }
            return
        }
        shopModeTask = Task { [weak self] in
            let next = await reader.shopMode()
            guard !Task.isCancelled, let self else { return }
            if self.shopMode != next { self.shopMode = next }
        }
    }

    /// Whether the book on this phone holds ALL of a collection, so a total
    /// drawn from it is the shop's total and not the phone's.
    func holdsAll(_ collection: String) -> Bool { reader?.holdsAll(collection) ?? false }

    /// The book's scope, when there is a book. See `BookReader.scope()`.
    var bookScope: BookScope.Taken? { holdsBookOnDisk ? reader?.scope() : nil }

    /// How old the book is: the later of its last pull and the last sync.
    var bookAsOf: Date? {
        let pulled = book?.scope().flatMap { ISO8601DateFormatter.withFractions.date(from: $0.takenAt) }
        return [pulled, lastSync?.at].compactMap { $0 }.max()
    }

    /// One cheap question to the Mac itself — the public `/api/status` — for a
    /// strip that has to say whether the Mac is there, not whether the book is.
    func macAnswers() async -> Bool {
        guard settings.isConfigured,
              let (_, response) = try? await request(path: "/api/status?format=json", method: "GET",
                                                     body: nil, requiresPin: false),
              let http = response as? HTTPURLResponse else { return false }
        return (200...299).contains(http.statusCode)
    }

    /// `protocols` is for tests: URL protocols that answer in place of the Mac.
    /// `withBook: false` is for tests too: a client that holds no book always
    /// asks the Mac, whatever the simulator's shared container holds.
    /// `book` is for tests as well: a book in a folder of the test's own.
    init(settings: ConnectionSettings, protocols: [AnyClass] = [], withBook: Bool = true,
         book injected: CompanionBook? = nil) {
        self.settings = settings
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 30
        // No HTTP cache: the phone keeps its own book and answer cache, which
        // Sign out deletes. The system's would keep the Mac's answers (the
        // whole book from `/api/store`, the library's pictures) on disk where
        // Sign out never looked (privacy ticket Dec 5, #3029).
        config.urlCache = nil
        // No cookies either: the Mac sets `khayt_lan` and `khayt_intake` for
        // its browser pages, which this app never opens; every request here
        // carries the PIN or this phone's signature. Kept in the shared store,
        // a cookie outlived Sign out (Dec 10 review), and one could land after
        // it from a request still under way.
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        if !protocols.isEmpty { config.protocolClasses = protocols + (config.protocolClasses ?? []) }
        // Every request to the Mac carries the PIN or this phone's signature,
        // so none may follow a redirect to another host — see `NoRedirects`.
        self.session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        let opened = injected ?? (withBook ? try? CompanionBook.inSharedContainer() : nil)
        self.book = opened
        self.reader = opened.map(BookReader.init(book:))
        _holdsBook = Published(initialValue: opened?.exists ?? false)
        gateEdits()
        refreshShopMode()
        // Pairing a Mac (or letting it go) changes whether edits have
        // somewhere to go. `objectWillChange` fires before the change lands.
        settingsWatch = settings.objectWillChange.sink { [weak self] _ in
            Task { @MainActor in self?.gateEdits() }
        }
        // Closed while one shop's book took another's place: finished now.
        if let opened, let store = opened.replacedButNotCleaned() {
            try? takeThePlaceOfTheLastShop(opened, store, scope: nil)
        }
    }

    /// Read from this phone's own records when it has them, and ask the desktop
    /// when it does not.
    ///
    /// ── WHY THE BOOK COMES FIRST, NOT SECOND ─────────────────────────────
    ///
    /// The obvious arrangement is to ask the desktop and fall back to local data
    /// when it cannot be reached. That is what `CompanionCache` does, and for a
    /// cache it is right. It is wrong here for two reasons.
    ///
    /// The native Mac serves `/api/status`, `/api/queue` and `/api/store` and
    /// nothing else. Orders, inventory, clients, machines and the waiting list
    /// have no endpoint on it at all, so "ask the desktop first" is not a slower
    /// path for those screens, it is a broken one.
    ///
    /// And a screen fed live while its neighbour is fed locally is a phone whose
    /// two screens disagree about the same shop. One source at a time.
    ///
    /// Freshness is kept by refreshing the BOOK in the background rather than by
    /// reading past it — see `refreshBookIfConnected`.
    private func fromBook<T>(_ read: (BookReader) async throws -> T) async -> T? {
        guard let reader, reader.holdsAnyBook else { return nil }
        guard let value = try? await read(reader) else { return nil }
        servingFromBook = true
        servingCachedSince = nil
        historyWindow = reader.orderHistoryWindow()
        refreshBookIfConnected()
        return value
    }

    /// Bring the book up to date, at most once a minute, without blocking a read.
    ///
    /// Deliberately fire-and-forget: a screen must never wait on the network to
    /// draw records this phone already holds. If the Mac is out of reach this
    /// fails silently, which is correct — the screens are still right, they are
    /// just as of the last pull.
    private func refreshBookIfConnected() {
        guard let book, canSync, !refreshing else { return }
        if let lastRefresh, Date().timeIntervalSince(lastRefresh) < 60 { return }
        refreshing = true
        Task { [weak self] in
            defer { Task { @MainActor in self?.refreshing = false } }
            // Send first: what the Mac takes now does not need carrying
            // through the pull. `adopt` keeps whatever it did not take.
            await self?.refreshEverywhere(book)
            await MainActor.run { self?.lastRefresh = Date() }
        }
    }

    /// `fromMac`: the Mac's own answer, now, or an error; never the book's
    /// status nor a remembered answer. For "Test connection" and pairing,
    /// which say whether the Mac answers.
    func fetchStatus(fromMac: Bool = false) async throws -> ShopStatus {
        if !fromMac, let local = await fromBook({ try await $0.status() }) { return local }
        // A phone with no book (a floor phone) learns the shop's internet
        // switch from this answer (#2640, H1). The Mac includes `network` only
        // for a request whose device signature verified, and signs its answer
        // with `x-khayt-reply-mac` over this nonce; the phone believes the
        // block only when that verifies (`PhoneOutbound.StatusNetwork.read`).
        if let device = usableDevice, let url = try? makeURL(path: Self.statusPath) {
            let started = ShopGate.generation
            let nonce = MacIdentity.nonce()
            if let (data, response) = try? await send(url, method: "GET", body: nil, auth: .device(device), nonce: nonce),
               let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
               let status = try? JSONDecoder().decode(ShopStatus.self, from: data) {
                PhoneOutbound.statusAnswer(.read(device, nonce: nonce, status: http.statusCode, body: data,
                                                 replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac")))
                await CompanionCache.shared.store(status, for: Self.statusPath, startedUnder: started)
                servingCachedSince = nil
                return status
            }
            // Refused or unreadable: the plain read below, as before. Nothing
            // it says touches the gate.
        }
        return try await get(Self.statusPath, requiresPin: false, as: ShopStatus.self, remembers: !fromMac)
    }

    static let statusPath = "/api/status?format=json"

    func fetchQueue() async throws -> [QueueOrder] {
        if let local = await fromBook({ try await $0.queue() }) { return local }
        return try await get("/api/queue", requiresPin: true, as: [QueueOrder].self)
    }

    func fetchRecentOrders(limit: Int = 40, status: String? = nil) async throws -> [OrderLogEntry] {
        var path = "/api/orders?limit=\(min(max(limit, 1), 200))"
        if let status, !status.isEmpty {
            let encoded = status.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? status
            path += "&status=\(encoded)"
        }
        if let local = await fromBook({ try await $0.recentOrders(limit: limit, status: status) }) {
            return local
        }
        return try await get(path, requiresPin: true, as: [OrderLogEntry].self).map {
            // Still to be set: no 0 beside it, as from the book.
            guard $0.priceToSet?.on == true else { return $0 }
            var job = $0
            job.price = nil
            return job
        }
    }

    /// The shop's currency, when this phone holds its book. A price field
    /// labelled with a currency the app assumed is worse than an unlabelled one.
    func shopCurrency() async -> String? {
        guard let reader, reader.holdsAnyBook else { return nil }
        return try? await reader.shopCurrency()
    }

    /// The currency one order's money is in (its own, its customer's, then
    /// the shop's). A job priced in dollars must not read, or be paid, as riyals.
    func orderCurrency(orderId: String) async -> String? {
        guard let reader, reader.holdsAnyBook else { return nil }
        return try? await reader.orderCurrency(orderId: orderId)
    }

    /// Shop Pulse, from this phone's book. Nil with no book: the figures are
    /// the book's, and a phone that holds none has only the live counts.
    /// Filament and quantity per order, when this phone holds its book; empty
    /// otherwise. See `BookReader.orderFacts()`.
    func fetchOrderFacts() async -> [String: OrderFacts] {
        await fromBook { try await $0.orderFacts() } ?? [:]
    }

    /// What the book just copied holds, for pairing's last step.
    func fetchPairingSummary() async -> PairingSummary? {
        await fromBook { try await $0.pairingSummary() }
    }

    /// Today's End of Day figures; nil with no book.
    func fetchEndOfDay() async -> DayReport? {
        await fromBook { try await $0.endOfDay() }
    }

    /// One customer's page, from this phone's book; nil with no book.
    func fetchCustomer(id: String) async -> CustomerSummary? {
        await fromBook { try await $0.customer(id: id) } ?? nil
    }

    func fetchPulse() async -> ShopPulse? {
        await fromBook { try await $0.pulse() }
    }

    /// Who owes, from this phone's book; nil with no book.
    func fetchOwing() async -> [OwedLine]? {
        await fromBook { try await $0.owing() }
    }

    func fetchInventory() async throws -> [InventorySpool] {
        if let local = await fromBook({ try await $0.inventory() }) { return local }
        return try await get("/api/inventory", requiresPin: true, as: [InventorySpool].self)
    }

    func fetchMachines() async throws -> [MachineInfo] {
        if let local = await fromBook({ try await $0.machines() }) { return local }
        return try await get("/api/machines", requiresPin: true, as: [MachineInfo].self)
    }

    /// Live printer status: from the shop when it is in reach, and relayed by
    /// Khayt Cloud when it is not. Throws when neither answers.
    ///
    /// A LAN request that cannot reach the Mac takes its whole timeout to say
    /// so. Away from the shop that would be fifteen seconds before every cloud
    /// read, so once the shop has not answered, the next half-minute of polls
    /// go straight to the cloud and only then is the shop asked again.
    // MARK: - The sample shop

    /// Open the built-in sample shop: its book written to this phone like a
    /// pulled one, with nothing to pull it from and nowhere to send to.
    /// The sample shop from the pairing screen: never over edits this phone
    /// has not delivered (sync audit P1b). Its book replaces this one, so
    /// anything unsent, held for the owner or waiting on a route would go
    /// uncounted: refused, and the person is told to deliver them or use the
    /// counted Sign out.
    func openSampleShopIfNothingUnsent(now: Date = Date()) async throws {
        let unsent = await unsentBeforeSignOut()
        guard unsent == 0 else {
            throw KhaytAPIError.server(unsent.map { L10n.count("pair.sample.unsent", $0) } ?? L10n.tr("pair.sample.unsent_unknown"))
        }
        // Lost payments still listed go with the shop: Sign out names them first.
        guard moneyListed == 0 else { throw KhaytAPIError.server(L10n.format("pay.not_kept_count", moneyListed)) }
        try openSampleShop(now: now)
    }

    func openSampleShop(now: Date = Date()) throws {
        guard let book else { throw KhaytAPIError.notConfigured }
        let store = SampleShop.forScreenshots(SampleShop.book(now: now, mode: SampleShop.debugMode()))
        try book.replace(with: store, scope: SampleShop.scope(now: now))
        // Another book: no unanswered route action of the last one goes on.
        PendingRoutes.clearAll()
        // Another book: what the last one did not keep is not this one's (#2933 D3).
        dismissNotKept()
        forgetNotSaved()
        try book.replaceBaseline(with: store)
        try book.replaceLibrary(SampleShop.library())
        settings.host = ""
        settings.pin = ""
        settings.shopLabel = SampleShop.label
        settings.serviceName = ""
        settings.isSampleShop = true
        settings.isPaired = true
        refreshHoldsBook()
    }

    func fetchLivePrinters(now: Date = Date()) async throws -> LiveSnapshot {
        // The sample shop's printers run on the clock, so live tracking can be
        // seen without a printer.
        if settings.isSampleShop {
            return LiveSnapshot(printers: SampleShop.liveReadings(now: now), source: .shop, reportedAt: nil)
        }
        var lanError: Error?
        if lanLiveRetryAt.map({ now >= $0 }) ?? true {
            do {
                let rows = try await fetchMachinesLive()
                lanLiveRetryAt = nil
                return LiveSnapshot(printers: rows, source: .shop, reportedAt: nil)
            } catch {
                lanError = error
                lanLiveRetryAt = now.addingTimeInterval(30)
            }
        }
        guard let session = cloudShop, let book, let reader else {
            throw lanError ?? KhaytAPIError.notConfigured
        }
        let sync = CloudSync(book: book, engine: try await reader.sharedEngine())
        guard let snap = try await sync.livePrinters(session) else {
            throw lanError ?? KhaytAPIError.server(L10n.tr("machines.not_published"))
        }
        return snap
    }

    /// Only an answer the Mac gave NOW. Never the remembered one: off the
    /// shop's Wi-Fi, `get` handed back the last answer the phone had stored,
    /// hours old, and it went out as the shop's own live reading ("LIVE 5 s
    /// ago", Big U1 still at 7 % of an earlier job). It even counted as a
    /// success, so the relay was never asked (Dec 18).
    func fetchMachinesLive() async throws -> [MachineLiveStatus] {
        try await get("/api/machines/live", requiresPin: true, as: [MachineLiveStatus].self, remembers: false)
    }

    /// One job by id — open or among the recent finished ones — for a screen
    /// that only knows its id (a tapped alert, a feed line). Nil if gone.
    func findOrder(id: String) async -> QueueOrder? {
        if let open = (try? await fetchQueue())?.first(where: { $0.id == id }) { return open }
        if let done = (try? await fetchRecentOrders(limit: 200))?.first(where: { $0.id == id }) {
            return QueueOrder(entry: done)
        }
        return nil
    }

    func fetchClients() async throws -> [Client] {
        if let local = await fromBook({ try await $0.clients() }) { return local }
        return try await get("/api/clients", requiresPin: true, as: [Client].self)
    }

    func fetchWaitingList() async throws -> [WaitingListItem] {
        if let local = await fromBook({ try await $0.waitingList() }) { return local }
        return try await get("/api/waiting-list", requiresPin: true, as: [WaitingListItem].self)
    }

    /// The computer serves no book (`/api/store` answers 404): the Electron
    /// desktop. Not a failed copy; the words are the old ones.
    struct BookNotServed: LocalizedError {
        var errorDescription: String? { L10n.format("api.request_failed", 404) }
    }

    /// Fetch the working set of the shop's book and keep it, so this phone can
    /// work without asking again.
    ///
    /// NOT the whole book. `printLog` is half a real shop's store and
    /// `printFiles` another quarter, all of it history no companion screen has
    /// ever shown, so the Mac cuts it down to `BookScope.workingSet` and says in
    /// the same breath what it left out. The phone keeps that description beside
    /// the records, because a partial book that reads as a complete one is worse
    /// than no book at all.
    ///
    /// ── NOT THROUGH `get`, AND THAT IS THE POINT ─────────────────────────
    ///
    /// Every other call here ends in `CompanionCache.store`, which is right for
    /// an answer to a question — a screenful of queue, kept so the screen is not
    /// blank next time. The book is not an answer to a question. Putting it
    /// through the same path would leave a second copy of the shop's whole
    /// client list on the phone, in a different file, with its own lifetime and
    /// its own thing to remember to delete at unpair. One copy, in the book.
    ///
    /// It also does not fall back to the cache on failure, for a harder reason:
    /// the fallback in `get` exists so a screen can show something slightly old
    /// rather than nothing. A pull that quietly "succeeded" with an older book
    /// would be telling this phone it is up to date with a Mac it never reached,
    /// and everything downstream — what to send, what to keep — measures against
    /// that. A pull either happened or it did not.
    ///
    /// Returns how many records arrived, so the screen that asked can say
    /// something true rather than "done".
    ///
    /// `store`, when given, is handed the Mac's working set once it is known
    /// to be a book (a stale skip measures edits the cloud took against it).
    ///
    /// `replacingLastShop`: the person was told what the last shop still has
    /// waiting here and said remove it (the pairing screen). Its book, edits
    /// and traces go only once this Mac's book is in hand.
    @discardableResult
    func pullBook(into book: CompanionBook, holder: UUID? = nil, replacingLastShop: Bool = false,
                  store seen: (([String: JSONValue]) -> Void)? = nil) async throws -> Int {
        // Another shop's book takes the last one's place: whatever is still
        // out for the last shop writes nothing into it.
        if replacingLastShop { ShopGate.forget {}; ShopGate.signedOutOfCloud() }
        // Tagged: a pull that comes back after Sign out writes nothing
        // (`ShopGate`, #3029 review).
        return try await ShopGate.$startedUnder.withValue(ShopGate.startedUnder ?? ShopGate.generation) {
            try await pullBookTagged(into: book, holder: holder, replacingLastShop: replacingLastShop, store: seen)
        }
    }

    private func pullBookTagged(into book: CompanionBook, holder: UUID?, replacingLastShop: Bool,
                                store seen: (([String: JSONValue]) -> Void)?) async throws -> Int {
        guard mayUseBook(holder) else { throw KhaytAPIError.server(L10n.tr("reversal.busy")) }
        bookTraffic += 1
        defer { bookTraffic -= 1 }
        // A floor phone (operator or viewer, D-P6 a) keeps no book and does
        // not ask for one: the Mac would answer 403 role-scope anyway.
        guard settings.mayHoldBook else {
            forgetBookForFloorMode()
            // Not `.unauthorized`: the pairing screen reads that as a refused PIN.
            throw KhaytAPIError.notConfigured
        }
        let (data, http) = try await storeAnswer()
        // The Mac says this phone's role does not reach the book: whatever the
        // phone believed, it is a floor phone now, and a book it holds is one
        // it may no longer have.
        // NOT acted on by itself: replies to a phone carry no MAC, so anyone on
        // the Wi-Fi could send this 403. The role is asked again with a signed
        // request instead, and only a code-paired phone's role ever moves.
        if DeviceRole.refusedScope(status: http.statusCode, body: data) == "book:read" {
            if settings.pairedByCode { Task { await self.refreshDeviceRole() } }
            throw KhaytAPIError.notConfigured
        }
        // No book served here (404: the Electron desktop has no /api/store).
        // Said as before, but typed, so pairing can tell it from a failure.
        // Such a computer never takes this phone's edits over the Wi-Fi either
        // (`maySendToThisMac` waits for a pull), so no purchase orders.
        if http.statusCode == 404 {
            noteTakesOrders(nil)
            throw BookNotServed()
        }
        guard (200...299).contains(http.statusCode) else {
            throw try decodeAPIError(data, status: http.statusCode)
        }
        // A whole working set, decoded off the main actor (`OffMain`).
        let envelope = try await OffMain.run { try JSONDecoder().decode(BookPull.self, from: data) }
        let store = envelope.store

        // A book with nothing in it is not a shop, it is a route that answered
        // the wrong thing — and replacing a book this phone already has with
        // that would lose everything on it. The Mac answers 500 rather than
        // `{}` for the same reason; this is the other half of that agreement,
        // because the phone must not depend on the Mac being the version that
        // keeps it.
        guard !store.isEmpty else {
            throw KhaytAPIError.server(L10n.tr("error.empty_book"))
        }
        seen?(store)

        // Adopted, not replaced: edits made here and not sent yet survive the
        // pull and stay pending. See `BookReader.adopt`.
        if replacingLastShop {
            try book.noteReplacing(with: store)
            #if DEBUG
            if Self.closesAfterReplacingForTesting { try book.replace(with: store, scope: envelope.scope); throw CancellationError() }
            #endif
            do { try takeThePlaceOfTheLastShop(book, store, scope: envelope.scope) } catch {
                // Not landed: nothing is owed. Landed: the next launch finishes.
                _ = book.replacedButNotCleaned()
                throw error
            }
        } else if let reader {
            // Whose edits these are: the Mac the book came from. A different
            // Mac while edits wait is another shop (or a re-keyed Mac) until a
            // counted Sign out or that Mac again (review of #3076, item 2).
            let match = try await editsBelongElsewhere(upstream: store, reader: reader)
            if match == .different || (match == .unknown && !sameShopConfirmed) {
                otherShopEdits = true
                otherShopMayConfirm = match == .unknown
                otherShopName = Self.shopName(store) ?? ""
                throw KhaytAPIError.server(L10n.tr("sync.other_shop_edits"))
            }
            let money = moneyWaiting()
            do {
                let (lost, waited) = try await reader.adoptNamingMoney(store, scope: envelope.scope)
                sayMoneyNotKept(lost, before: money.with(waited))
                // The fold may have taken the Mac's copy of part of a delivery,
                // or of a spool a finished job drew from.
                // Busy: asked again before anything is sent.
                let whole = try? await keepWhole(in: book, reader: reader)
                noteNotKept(lost.subtracting(whole?.said ?? []))
            } catch is BookReader.OtherShopEdits {
                // Another shop's Mac, and this phone still holds the last
                // shop's edits: nothing folded, nothing sent to it, said
                // until a counted Sign out deletes them (sync audit P1b).
                otherShopEdits = true
                throw KhaytAPIError.server(L10n.tr("sync.other_shop_edits"))
            }
            otherShopEdits = false
            sameShopConfirmed = false
            settings.pullBeforeSend = false
            settings.bookMacIdentity = settings.macIdentityKey
            keepMoneyLinesWithTheShop()
        } else {
            try book.replace(with: store, scope: envelope.scope)
        }
        noteTakesOrders(envelope.scope)
        book.writeMacHours(envelope.recentMonthlyHours)
        refreshHoldsBook()
        // The whole book carries the Mac's settings: as good as a settings read.
        noteMacSettings(at: settingsNow)
        let count = Self.recordCount(in: store)
        SyncDiagnostics.record(.macStore, records: count)
        // The Mac's copy is shown now, with whatever a manager saved by route.
        savedNotShown = false
        await refreshPendingCount()
        return count
    }

    /// What `GET /api/store` sends: the records, and what was left behind.
    ///
    /// `whole` is what a caller asking `?scope=whole` gets and the phone never
    /// does. It is decoded anyway so that a build of this app pointed at a Mac
    /// answering that way does not fail to read a perfectly good reply.
    private struct BookPull: Decodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
        /// Machine id → hours printed a month lately, from the Mac's whole
        /// history (`CompanionBook.macHours`). Absent from an older Mac.
        let recentMonthlyHours: [String: Double]?
    }

    /// Send what this phone has changed, and say how much arrived.
    ///
    /// `POST /api/store/deltas` — the outbox computed by the shop's own push
    /// rule, folded on the Mac by the shop's own pull rule. Returns nil when
    /// there is nothing to send or no book to send from.
    ///
    /// ── THE BASELINE MOVES ONLY ON SUCCESS ───────────────────────────────
    ///
    /// After the Mac has taken the changes, this phone and that Mac agree, so
    /// the baseline becomes the book THE OUTBOX WAS MEASURED FROM — not the
    /// book as it is after the reply, which may hold an edit made during the
    /// send. Doing it before the reply, or after a failure, would tell the
    /// next outbox that edits already went which never did — and they would
    /// never be sent again. A write that is silently dropped is worse than one
    /// that visibly fails.
    @discardableResult
    func sendPendingChanges(holder: UUID? = nil, strict: Bool = false) async throws -> Int? {
        guard mayUseBook(holder) else { return nil }
        bookTraffic += 1
        defer { bookTraffic -= 1 }
        // Tagged: its writes after the send (`markSynced`, a stale rebase)
        // are refused if Sign out lands meanwhile (`ShopGate`).
        await learnSignsDeltas()
        tooBigHeld = []
        let sent = try await ShopGate.$startedUnder.withValue(ShopGate.startedUnder ?? ShopGate.generation) {
            try await sendPendingChanges(staleRound: 0, holder: holder, strict: strict)
        }
        // A change too big alone was held back while the rest went (M3): it
        // is kept on this phone, and said once the send is done.
        if !tooBigHeld.isEmpty {
            tooBigHeld = []
            await refreshPendingCount()
            throw KhaytAPIError.server(L10n.tr("sync.too_big"))
        }
        return sent
    }

    /// Changes this send holds back because the Mac's unsigned 413 refused
    /// each one alone: kept here, never set aside (nothing unsigned drops a
    /// change), and out of the rest of this send so they cannot hold it up.
    private var tooBigHeld: Set<String> = []
    /// Orders whose delivery was taken back, each with what was said, for the
    /// sheet that is receiving one.
    var receivesTakenBack: [String: String] = [:]

    /// The stock ledger's collections, which the Mac's ledger door judges (M3).
    nonisolated static let ledgerCollections: Set<String> = ["stockMoves", "stockSuperseded"]
    /// The most one ledger row's JSON may be (LedgerDoor: 1,024,000 UTF-8 bytes).
    nonisolated static let ledgerRowLimit = 1_024_000

    /// Ledger rows in the outbox the Mac's door could never take, by this
    /// phone's own count (`ledgerRowLimit`). Only ledger rows: a record a
    /// person can shorten is never set aside, only held and said.
    nonisolated static func oversizeLedgerKeys(_ outbox: KhaytEngine.Outbox) -> Set<String> {
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes]
        var out = Set<String>()
        for d in outbox.deltas {
            guard case .object(let o) = d, case .string(let c)? = o["collection"], ledgerCollections.contains(c),
                  let record = o["record"], let key = outboxKey(d, record: true),
                  ((try? enc.encode(record).count) ?? 0) > ledgerRowLimit else { continue }
            out.insert(key)
        }
        return out
    }

    /// Rounds of "stale, take the Mac's copy, send the rest" one send makes
    /// before it stops and says so: each round drops only what the Mac named,
    /// so it always moves, but a Mac being edited all the while must not keep
    /// this phone sending forever.
    nonisolated static let staleRoundsCap = 2

    /// The records a 409 `stale` names (`lib/sync.js staleDeltas`, the Mac's
    /// delta route): `collection/id`, and whether the Mac no longer has it.
    struct StaleRecord: Equatable, Sendable {
        let key: String
        let gone: Bool
    }

    nonisolated static func staleRecords(_ data: Data, status: Int) -> [StaleRecord]? {
        guard status == 409, errorCode(data) == "stale",
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = o["stale"] else { return nil }
        var out: [StaleRecord] = []
        for case .object(let r) in rows {
            guard case .string(let c)? = r["collection"], case .string(let id)? = r["id"], !c.isEmpty, !id.isEmpty else { continue }
            out.append(StaleRecord(key: c + "/" + id, gone: r["rev"] == nil || r["rev"] == .null))
        }
        return out
    }

    private func sendPendingChanges(staleRound: Int, holder: UUID?, strict: Bool,
                                    withholding: Set<String> = [], batch: Int = 0) async throws -> Int? {
        guard let book, let reader else { return nil }
        // Listening from here, nested: a send inside another (a round that
        // sends again) sees what the outer one heard, and hands back what it
        // heard, rather than clearing it.
        let outer = saidNotKept
        saidNotKept = outer ?? []
        defer { saidNotKept = outer.map { $0.union(saidNotKept ?? []) } }
        // Never to another shop's Mac (sync audit P1b): after a new pairing,
        // nothing goes until a pull has shown whose book that Mac keeps.
        // The original Mac paired again: its edits are its own (review of #3076, item 3).
        if otherShopEdits, !settings.macIdentityKey.isEmpty, settings.macIdentityKey == settings.bookMacIdentity {
            otherShopEdits = false
        }
        if otherShopEdits { throw KhaytAPIError.server(L10n.tr("sync.other_shop_edits")) }
        // Before every batch, a round that sends again included: never part
        // of a delivery.
        if try await keepWhole(in: book, reader: reader).changed { await refreshPendingCount() }
        if !settings.maySendToThisMac {
            // A floor phone cannot pull to show whose book this Mac keeps: its
            // edits wait for the Mac they came from, said, not silently.
            if !settings.mayHoldBook, (try? await reader.pendingChanges())?.isEmpty == false {
                otherShopEdits = true
                otherShopMayConfirm = true
                otherShopName = ""
                throw KhaytAPIError.server(L10n.tr("sync.other_shop_edits"))
            }
            return nil
        }
        // What this send holds back: the caller's, and any change the Mac's
        // 413 refused alone (`tooBigHeld`), so it does not go again this send.
        var held = withholding.union(tooBigHeld)
        // A Mac before #3500 books a delivery's spool and expense and drops
        // its order: a purchase-order edit waits until a pull has shown that
        // this Mac takes them (#3545 R1). And never beside a strict send: a
        // void or a credit note is one change, and goes by itself.
        if strict || macTakesOrders != true, let baseline = book.baseline() {
            held.formUnion(PurchaseOrderBook.lanOnlyKeys(local: try book.read(), baseline: baseline,
                                                         journal: EditJournal.read(book)))
        }
        guard let pending = try await reader.pendingSnapshot(withholding: held), !pending.outbox.isEmpty else { return nil }
        let (outbox, measuredBook, baseRevs) = pending
        // `var`: a row the Mac's doors left out is set aside in it (M3), so
        // the baseline marked below holds what the Mac holds for that row.
        var measured = measuredBook
        // A ledger row no Mac will ever take (over the door's 1,024,000
        // bytes): set aside before it is sent, by this phone's own count,
        // and the rest measured again.
        let oversize = strict ? [] : Self.oversizeLedgerKeys(outbox)
        if !oversize.isEmpty {
            try setAside(Dictionary(uniqueKeysWithValues: oversize.map { ($0, "ledger_too_large") }), measured: &measured, in: book)
            return try await sendPendingChanges(staleRound: staleRound, holder: holder, strict: strict,
                                                withholding: withholding, batch: batch + 1)
        }

        let body = try JSONEncoder().encode(JSONValue.object(Self.deltaBody(outbox, baseRevs: baseRevs)))
        // ── IN BATCHES THE MAC TAKES (security review, Dec 9) ──────────────
        // The Mac refuses a body over 1 MB (LanServer), so a long offline
        // session sent whole was refused every round and never went. What
        // does not fit under `deltaBodyLimit` is held back this round and
        // sent next, batch after batch, until the outbox is empty. A strict
        // send (a void, a credit note) is one change and never split.
        if body.count > Self.deltaBodyLimit, !strict, batch < Self.batchesCap {
            let over = Self.overflowKeys(outbox, baseRevs: baseRevs, limit: Self.deltaBodyLimit)
            let overflow = over.isEmpty ? over
                : PurchaseOrderBook.waitingWhole(over, of: Self.outboxKeys(outbox), journal: EditJournal.read(book))
            if !overflow.isEmpty {
                guard let sent = try await sendPendingChanges(staleRound: staleRound, holder: holder, strict: strict,
                                                              withholding: withholding.union(overflow),
                                                              batch: batch + 1) else { return nil }
                let rest = try await sendPendingChanges(staleRound: staleRound, holder: holder, strict: strict,
                                                        withholding: withholding, batch: batch + 1)
                return sent + (rest ?? 0)
            }
        }
        let signing = Signing()
        // From here the Mac may hold these edits, whatever comes back: no
        // Undo for them (#3376 3), unless the request provably never left.
        // Not marked, not sent: the edits wait for the next round.
        let attempted = try EditJournal.markAttempted(book, carrying: BookReader.sentKeys(of: outbox))
        let carried = EditJournal.markCarried(book, BookReader.sentKeys(of: outbox))
        let data: Data, response: URLResponse
        do {
            (data, response) = try await request(path: "/api/store/deltas", method: "POST",
                                                 body: body, requiresPin: true, signing: signing)
        } catch {
            if EditJournal.neverLeft(error) {
                EditJournal.unmarkAttempted(attempted, in: book)
                EditJournal.takeBackCarried(carried, in: book)
            }
            throw error
        }
        guard let http = response as? HTTPURLResponse else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        // The Mac's own answer to THIS request (M3): signed over its nonce,
        // under this phone's key. Only a signed answer may set a change aside.
        let signed = signing.verifies(http, data)
        // A 409 takes changes back (`refused` undoes an expense, `stale` takes
        // the Mac's copy over this phone's edit). From a Mac that signs its
        // deltas answers, an unsigned one is not the Mac's: nothing is taken
        // back, the changes stay pending and go again (Dev Hub, Dec 10).
        // A reply MAC that is THERE but wrong is forged, whatever the Mac has
        // said about signing (#3248 review LOW-3): no Mac sends one, so the
        // answer is read as no answer, as the revoked path reads it.
        let forged = signing.device != nil && !signed
            && http.value(forHTTPHeaderField: "x-khayt-reply-mac") != nil
        if forged || (http.statusCode == 409 && macSignsDeltas && signing.device != nil && !signed) {
            await refreshPendingCount()
            throw unreadableReply()
        }
        // STALE (409): the Mac applied NOTHING, because records in the batch
        // changed there since this phone's base (a payment taken on the Mac
        // after the pull). The same batch would be refused forever. The Mac's
        // copy comes down; each named record takes it (this phone's edit to it
        // dropped, and said by name); the rest goes again.
        // REFUSED (409, #87): the Mac's own rule refused an expense in the
        // batch (a filed VAT period, a date that is not a day, settings lost)
        // and applied NOTHING. Never rebased: each refused change is undone
        // here (a new one leaves the phone's outbox, an edit or delete takes
        // the Mac's copy) and said by name with its reason; stale ones in the
        // same answer are taken as for a stale 409; the rest goes again.
        if let (refused, alsoStale) = Self.refusedRecords(data, status: http.statusCode) {
            // A receive is one edit: its expense refused, the order and the
            // spool or consumable it wrote go back with it, never a delivery
            // landing without its cost (#3500, PO phone writes).
            let refused = Self.withTheirPurchaseOrderEdit(refused, journal: EditJournal.read(book))
            // A strict send (a void, a credit note) is one change; refused, it
            // is handed back whole for its caller to undo, said with the reason.
            if strict { throw KhaytAPIError.server(refused.first.map { Self.notSavedLine(Self.refusedName($0.key, in: (try? book.read()) ?? [:]), $0) }
                                                  ?? L10n.format("expense.not_saved.other", "")) }
            EditJournal.takeBackCarried(carried, in: book)
            return try await undoRefused(refused, stale: alsoStale, sent: BookReader.sentKeys(of: outbox), measured: measured,
                                         in: book, reader: reader, round: staleRound, holder: holder)
        }
        if let stale = Self.staleRecords(data, status: http.statusCode) {
            // A strict send (a void, a credit note) is one change made on the
            // Mac's copy a moment ago. Refused stale, the Mac changed that job
            // since: not rebased and sent again, but handed back whole, so the
            // caller undoes it and says so (`withTheMac`).
            if strict { throw ChangedOnMac() }
            EditJournal.takeBackCarried(carried, in: book)
            return try await rebaseStale(stale, sent: BookReader.sentKeys(of: outbox), in: book, reader: reader,
                                         round: staleRound, holder: holder)
        }
        // THE PO GATE (#3500), NOTHING APPLIED. A batch that writes a purchase
        // order is checked whole: `po_unchecked` `no_base_rev` names records
        // this phone sent without the rev it started from, which the Mac reads
        // as changed there since (taken as stale: the Mac's copy, said by
        // name, the rest again); `no_handles` is never this phone's (every
        // send says it handles both), so read as no answer and kept;
        // `unsafe_id` names ids no Mac can carry: set aside with the rest of
        // their PO edit, by name, only when SIGNED, and the rest goes again.
        if let po = Self.poUnchecked(data, status: http.statusCode) {
            guard let keys = po else {
                await refreshPendingCount()
                throw unreadableReply()
            }
            if strict { throw ChangedOnMac() }
            EditJournal.takeBackCarried(carried, in: book)
            return try await rebaseStale(keys.map { StaleRecord(key: $0, gone: false) }, sent: BookReader.sentKeys(of: outbox),
                                         in: book, reader: reader, round: staleRound, holder: holder)
        }
        if http.statusCode == 409, Self.errorCode(data) == "unsafe_id", !strict {
            let named = signed ? Self.doorRefusedKeys(data, sent: BookReader.sentKeys(of: outbox)) : [:]
            guard !named.isEmpty, staleRound < Self.staleRoundsCap else {
                await refreshPendingCount()
                throw unreadableReply()
            }
            let whole = Self.withTheirPurchaseOrderEdit(
                named.map { RefusedRecord(key: $0.key, reason: $0.value, period: nil) }, journal: EditJournal.read(book))
            try setAside(Dictionary(whole.map { ($0.key, $0.reason) }, uniquingKeysWith: { a, _ in a }),
                         measured: &measured, in: book)
            await refreshPendingCount()
            return try await sendPendingChanges(staleRound: staleRound + 1, holder: holder, strict: strict,
                                                withholding: withholding, batch: batch)
        }
        // 413, NOTHING APPLIED (M3, #3237). Two kinds. The Mac's ledger door,
        // SIGNED, `ledger-too-large`: one ledger collection carried more than
        // one write takes (50,000 rows), or one row was over 1,024,000 bytes.
        // And the body cap, refused from the request's head before anything
        // is read, so never signed (`too-large`), which anything on the
        // Wi-Fi could also send. Either way the batch is halved and sent half
        // after half. A single change still refused: only a SIGNED ledger
        // refusal sets it aside (it can never land); an unsigned one holds it
        // back from this send, kept here and said, while the rest goes, so a
        // forged answer loses nothing and nothing real holds up the outbox.
        // A strict send (a void) is one change: said, as before.
        if http.statusCode == 413, !strict {
            let keys = Self.outboxKeys(outbox)
            if keys.count > 1, batch < Self.batchesCap {
                let later = PurchaseOrderBook.waitingWhole(Set(keys[(keys.count / 2)...]), of: keys, journal: EditJournal.read(book))
                // One delivery, too big as it is: kept here whole, and said.
                guard !later.isEmpty else {
                    tooBigHeld.formUnion(keys)
                    return 0
                }
                guard let sent = try await sendPendingChanges(staleRound: staleRound, holder: holder, strict: strict,
                                                              withholding: withholding.union(later),
                                                              batch: batch + 1) else { return nil }
                let rest = try await sendPendingChanges(staleRound: staleRound, holder: holder, strict: strict,
                                                        withholding: withholding, batch: batch + 1)
                return sent + (rest ?? 0)
            }
            if keys.count == 1 {
                if signed, Self.isLedgerTooLarge(data) {
                    try setAside([keys[0]: "ledger_too_large"], measured: &measured, in: book)
                    try book.markSynced(measured, keepingNotesOf: held)
                    await refreshPendingCount()
                    return 0
                }
                tooBigHeld.insert(keys[0])
                return 0
            }
        }
        // One change alone over what the Mac takes: said plainly, kept here.
        if http.statusCode == 413 {
            await refreshPendingCount()
            throw KhaytAPIError.server(L10n.tr("sync.too_big"))
        }
        guard (200...299).contains(http.statusCode) else {
            // The Mac says this phone's role cannot write the book: said, not
            // retried in silence (sync H1), and the role asked again — the
            // owner may have changed it.
            if DeviceRole.refusedScope(status: http.statusCode, body: data) == "book:write" {
                // From a Mac that signs its deltas answers, an unsigned role
                // refusal is not the Mac's (#3248 review LOW-2): it would hand
                // this phone's edits to the owner on anything's word.
                if macSignsDeltas, signing.device != nil, !signed {
                    await refreshPendingCount()
                    throw unreadableReply()
                }
                if settings.pairedByCode { Task { await self.refreshDeviceRole() } }
                // A manager's or operator's edits the Mac will never take
                // (item 12): handed to the owner once, held here until they
                // decide. Not a strict send: a void is undone by its caller.
                // Only to a Mac this phone has proven (`macIdentityKey`):
                // unknown, the edits stay pending and the refusal is said, as
                // before, rather than held for an owner nobody can reach.
                if !strict, settings.pairedByCode, !settings.macIdentityKey.isEmpty {
                    try await handOverToOwner(outbox: outbox, baseRevs: baseRevs, local: measured)
                    await refreshPendingCount()
                    // A Mac without the route withdrew it: pending, and said, as before.
                    if pendingCount > 0 { macRefused = L10n.tr("role.needs_owner_phone") }
                    return nil
                }
                macRefused = L10n.tr("role.needs_owner_phone")
            }
            throw try decodeAPIError(data, status: http.statusCode)
        }
        // A 200 is not "all of it landed". The Mac answers 200 for changes it
        // did not take (a collection it does not accept from a phone, counted
        // as skipped), and marking those synced lost them without a word. So
        // nothing is marked delivered unless the Mac says it took everything;
        // otherwise it stays pending for the next send or the cloud.
        // A 2xx is not a receipt by itself (sync audit P2-1): an answer that
        // is not the Mac's delta acknowledgement (cut short, a captive portal,
        // something else on the shop's Wi-Fi) marks nothing delivered.
        guard Self.isDeltaAck(data) else {
            await refreshPendingCount()
            throw unreadableReply()
        }
        // NOT THE MAC'S WORD (M3, Dev Hub Dec 10): a Mac that said, signed,
        // that it signs every deltas answer (`signs-deltas`) answers a signed
        // request signed. An unsigned or forged 2xx is then something else on
        // the Wi-Fi, and believing it would mark changes delivered that never
        // landed, then lose them at the next pull. Nothing is marked; the
        // changes stay pending and go again, as after a network fault. A
        // request that went with the PIN cannot be answered signed, and a Mac
        // that never said so is read as before.
        if macSignsDeltas, signing.device != nil, !signed {
            await refreshPendingCount()
            throw unreadableReply()
        }
        let refused = Self.refusedByMac(data, strict: strict)
        guard refused == 0 else {
            macRefused = L10n.format("sync.mac_refused", refused)
            await refreshPendingCount()
            throw KhaytAPIError.server(L10n.format("sync.mac_refused", refused))
        }
        // THE MAC'S DOORS (M3, #3237): a row whose id is not safe to carry, or
        // a ledger row the shared rule refuses, was left out of a write the
        // Mac otherwise took, named in `idRefused` / `ledgerRefused` and
        // counted in `skipped`, never `dropped`. It will never land, so it is
        // set aside: said once by name on the "Not saved" strip (every field
        // kept, so it can be entered again), and no longer a change, so it is
        // never resent. Read by key, never from the counts: a refused NEW row
        // has no copy on the Mac to become the baseline, so left pending it
        // would go again, silently, at every send.
        let doorRefused = signed ? Self.doorRefusedKeys(data, sent: BookReader.sentKeys(of: outbox)) : [:]
        if !doorRefused.isEmpty { try setAside(doorRefused, measured: &measured, in: book) }
        // A record the Mac's newer copy outranked is skipped, even with
        // nothing dropped. Part of an edit (a job's completion: the job, its
        // spools) may then have landed without the rest (audit Dec 2, sync
        // H3): not marked delivered in silence. Kept pending, said, and the
        // next pull brings the Mac's copy to redo it on.
        //
        // The reply cannot say whether the Mac's copy was NEWER or the same
        // (it skips at an equal rev too: a resend after a lost reply), so the
        // phone does not guess (#2914 D2). Not marked delivered; the Mac's book
        // is pulled now, and `BookReader.notKept` compares what this phone
        // changed with what the Mac holds: an edit already there just stops
        // being pending, one the Mac outranked is said (`notKeptOnMac`).
        //
        // Signed in to the cloud, the cloud round runs first (#2914 N2): the
        // edits pending go there, and what the cloud already holds is folded.
        // But a cloud round does not settle THIS skip (#2933 D1). The Mac
        // merges with the cloud about every 15 minutes, so the cloud may not
        // hold the Mac's newer copy yet: the round sends the outranked edit,
        // marks it delivered, and the loss was never said. And a round that
        // sent nothing (`.needsTheMac`, `.readOnly`) left the edit to skip
        // again, silently, at every send. The skip proves the Mac answers and
        // holds a copy at least as new, so its book is pulled whatever the
        // cloud did. When the round SENT the edits they are no longer pending,
        // so the pull's own count cannot see them: they are measured against
        // the Mac's copy here, from the outbox and baseline the send used —
        // all but the records the round or the pull already said (their fold
        // found the Mac's copy), which would be counted twice. Per record: a
        // loss said for one edit does not hide another's (#2933 follow-up).
        if Self.staleOnMac(data, listsTrusted: signed) > 0 {
            let before = notKeptCount
            let baselineSent = book.baseline() ?? [:], money = moneyWaiting()
            var round: CloudSync.Pushed?
            if cloud != nil { round = await cloudRoundUnlessAsked() }
            var macStore: [String: JSONValue] = [:]
            do { _ = try await pullBook(into: book, holder: holder, store: { macStore = $0 }) } catch {
                await refreshPendingCount()
                throw error
            }
            if case .sent? = round {
                let only = BookReader.countable(baseline: baselineSent, held: baseRevs)
                let lost: Set<String> = only?.isEmpty == true ? []
                    : BookReader.notKeptKeys(outbox, baseline: baselineSent, result: macStore, only: only)
                // The round sent them, so the Mac may hold them by way of the cloud.
                sayMoneyNotKept(lost, before: money.carried())
                // A row set aside above is said already, as not saved.
                noteNotKept(lost.subtracting(saidNotKept ?? []).subtracting(doorRefused.keys))
            }
            await refreshPendingCount()
            if notKeptCount > before {
                throw KhaytAPIError.server(L10n.format("sync.mac_newer", notKeptCount - before))
            }
            if pendingCount > 0 { return nil }
            macRefused = nil
            return outbox.count
        }
        macRefused = nil
        // The Mac has it. Only now do the two agree — up to what was sent.
        // A change held back this round (`withholding`) keeps its note.
        try book.markSynced(measured, keepingNotesOf: held)
        await refreshPendingCount()
        return outbox.count
    }

    /// The most one `POST /api/store/deltas` carries: under the Mac's 1 MB
    /// body cap (`LanServer` 413), with room for the headers and the bases.
    nonisolated static let deltaBodyLimit = 900_000
    /// Batches one send makes before it stops: each takes at least one
    /// change, so this only bounds a book of thousands of huge records.
    nonisolated static let batchesCap = 200

    /// The changes held back so the rest of the outbox fits in `limit` bytes:
    /// the deltas then the deletions, in the outbox's order, until one would
    /// not fit; every one after it waits for the next batch. At least one
    /// change always goes, so a send always moves (one change over the limit
    /// alone is sent, and the Mac's 413 is said).
    nonisolated static func overflowKeys(_ outbox: KhaytEngine.Outbox, baseRevs: [String: Double], limit: Int) -> Set<String> {
        let enc = JSONEncoder()
        let empty = KhaytEngine.Outbox(deltas: [], tombstones: [], cursor: outbox.cursor, settingsDiffer: outbox.settingsDiffer)
        var size = (try? enc.encode(JSONValue.object(deltaBody(empty, baseRevs: [:]))).count) ?? 0
        var over = Set<String>()
        var took = 0
        let items = outbox.deltas.map { ($0, true) } + outbox.tombstones.map { ($0, false) }
        for (item, isRecord) in items {
            guard let k = outboxKey(item, record: isRecord) else { continue }
            // Its JSON, a comma, and its base rev beside it.
            let n = ((try? enc.encode(item).count) ?? 0) + 64
            if !over.isEmpty || (took > 0 && size + n > limit) { over.insert(k); continue }
            size += n; took += 1
        }
        return over
    }

    /// `collection/id` of one outbox item: a delta (`record`) or a tombstone.
    nonisolated static func outboxKey(_ v: JSONValue, record: Bool) -> String? {
        guard case .object(let d) = v, case .string(let c)? = d["collection"] else { return nil }
        if record, case .object(let r)? = d["record"], case .string(let id)? = r["id"] { return c + "/" + id }
        if !record, case .string(let id)? = d["id"] { return c + "/" + id }
        return nil
    }

    /// Every change in the outbox, in the order it is sent: the deltas, then the deletions.
    nonisolated static func outboxKeys(_ outbox: KhaytEngine.Outbox) -> [String] {
        outbox.deltas.compactMap { outboxKey($0, record: true) } + outbox.tombstones.compactMap { outboxKey($0, record: false) }
    }

    // ── THE MAC'S DOORS (M3, #3237; docs/LAN_API.md, POST /api/store/deltas) ──

    /// A 413 for a ledger collection over what one write takes (nothing applied),
    /// as opposed to a body over the Mac's 1 MB cap.
    nonisolated static func isLedgerTooLarge(_ reply: Data) -> Bool {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: reply) else { return false }
        return o["reason"] == .string("ledger-too-large")
    }

    /// The entries of `idRefused` and `ledgerRefused`: `{collection, id: String|null, reason}`.
    nonisolated static func doorRefusals(_ reply: Data) -> [(collection: String, id: String?, reason: String, idDoor: Bool)] {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: reply) else { return [] }
        var out: [(collection: String, id: String?, reason: String, idDoor: Bool)] = []
        for (list, idDoor) in [("idRefused", true), ("ledgerRefused", false)] {
            guard case .array(let rows)? = o[list] else { continue }
            for case .object(let r) in rows {
                guard case .string(let c)? = r["collection"], !c.isEmpty else { continue }
                var id: String?
                if case .string(let s)? = r["id"] { id = s }
                var reason = idDoor ? "unsafe_id" : "refused"
                if case .string(let s)? = r["reason"], !s.isEmpty { reason = s }
                out.append((c, id, reason, idDoor))
            }
        }
        return out
    }

    /// The changes this phone SENT that the doors refused, `collection/id` → reason.
    /// An id the Mac names in full matches its key. `idRefused` cuts an id to 64
    /// UTF-16 units (`LedgerDoor.idForReply`), so a cut one matches only a sent
    /// key in the same collection whose own id is ALSO unsafe and cuts to the
    /// same: a safe record sharing the prefix is never settled by mistake. An
    /// entry naming nothing this phone sent (`id` null, or no match) settles nothing.
    nonisolated static func doorRefusedKeys(_ reply: Data, sent: Set<String>) -> [String: String] {
        var out: [String: String] = [:]
        for r in doorRefusals(reply) {
            guard let id = r.id else { continue }
            let key = r.collection + "/" + id
            if sent.contains(key) { out[key] = r.reason; continue }
            guard r.idDoor, id.utf16.count == 64 else { continue }
            let prefix = r.collection + "/"
            for k in sent where k.hasPrefix(prefix) {
                let theirs = String(k.dropFirst(prefix.count))
                if !LedgerDoor.isSafeRecordId(.string(theirs)), LedgerDoor.idForReply(.string(theirs)) == id {
                    out[k] = r.reason
                }
            }
        }
        return out
    }

    /// Set aside what the Mac's doors refused: each row goes back to what the
    /// Mac holds (the baseline: the copy before this phone's edit, or nothing
    /// for a new row), in the book and in `measured`, so it is no longer a
    /// change and the baseline marked after holds the same. Said once on the
    /// "Not saved" strip with every field it had. A row edited again while
    /// the send was out is a new edit: left pending, and judged again.
    private func setAside(_ refused: [String: String], measured: inout [String: JSONValue], in book: CompanionBook) throws {
        guard !refused.isEmpty else { return }
        let baseline = book.baseline() ?? [:]
        var keys: Set<String> = []
        var swapped = false
        for _ in 1...3 where !swapped {
            let local = try book.read()
            keys = Set(refused.keys.filter {
                ImportHold.row(local, $0) == ImportHold.row(measured, $0)
                    && ImportHold.tombstoned(local, $0) == ImportHold.tombstoned(measured, $0)
            })
            let next = ImportHold.overlay(local, from: baseline, keys: keys)
            if try next == local || book.swap(from: local, to: next) { swapped = true }
        }
        guard swapped else { throw CompanionBook.Failure.busy }
        let sent = measured
        // EVERY refused key goes back to the baseline in `measured`, the row
        // edited again too (#3248 review LOW-1): the Mac holds none of what was
        // sent, so the baseline marked after must not hold the refused copy,
        // or the new edit would be diffed against a row the Mac never took.
        measured = ImportHold.overlay(measured, from: baseline, keys: Set(refused.keys))
        guard !keys.isEmpty else { return }
        var revs = try book.baseRevs()
        for key in keys { revs[key] = nil }
        try book.writeBaseRevs(revs)
        let lines = keys.sorted().map { key in
            let source = ImportHold.row(sent, key) != nil ? sent : baseline
            return NotSaved(line: Self.notSavedLine(Self.refusedName(key, in: source), RefusedRecord(key: key, reason: refused[key] ?? "", period: nil)),
                            record: ImportHold.row(source, key).map(JSONValue.object), shop: settings.macIdentityKey)
        }
        notSaved += lines
        // Said here, as not saved: never counted again as "changed on the Mac first".
        saidNotKept?.formUnion(keys)
    }

    /// An edit in several records stays one edit, whatever upstream's copy
    /// took: a delivery comes back whole, a finished job's stock is drawn
    /// again (`DeductAgain`). What could not be is said by name. `said`: the
    /// records that are settled or named here, so not to be counted as lost.
    private func keepWhole(in book: CompanionBook, reader: BookReader) async throws -> (changed: Bool, said: Set<String>) {
        let back = try takeBackSplitReceives(in: book)
        let again = try await DeductAgain.run(in: book, engine: { try await reader.sharedEngine() })
        noteNotKept(again.check)
        // Made again: never counted as "changed on the Mac first" later.
        saidNotKept?.formUnion(again.redone)
        let said = again.redone.union(again.check.map(\.key))
        return (back || !said.isEmpty, said)
    }

    /// Deliveries that no longer stand whole come back whole, and are said on
    /// the "Not saved" strip (`PurchaseOrderBook.takingBackSplitReceives`).
    /// True when any did.
    @discardableResult
    private func takeBackSplitReceives(in book: CompanionBook) throws -> Bool {
        for _ in 1...3 {
            let journal = EditJournal.read(book)
            guard journal.contains(where: { $0.kind == BookEdit.Kind.receiveGoods.rawValue }),
                  let baseline = book.baseline() else { return false }
            let local = try book.read(), revs = try book.baseRevs()
            let (next, taken) = PurchaseOrderBook.takingBackSplitReceives(
                local: local, baseline: baseline, journal: journal,
                held: ImportHold.heldKeys(try ImportHold.read(book)), noted: revs)
            if taken.isEmpty { return false }
            // Said first, unsaid if the write does not land: an app closed
            // between the two says it twice, never not at all (#3545 F5).
            let saidBefore = notSaved
            let said = taken.map { back in
                let line = L10n.format("po.receive_not_saved", ImportOnce.stripBidi(back.name))
                let also = back.undone.map(ImportOnce.stripBidi).joined(separator: ", ")
                return NotSaved(line: also.isEmpty ? line : line + " " + L10n.format("po.receive_undid", also),
                                record: back.record, shop: settings.macIdentityKey)
            }
            notSaved += said
            do {
                guard try next == local || book.swap(from: local, to: next) else { notSaved = saidBefore; continue }
            } catch {
                notSaved = saidBefore
                throw error
            }
            for (back, words) in zip(taken, said) { receivesTakenBack[back.orderId] = words.line }
            EditJournal.remove(Set(taken.map(\.entry)), from: book)
            // Another edit still waiting on one of these records keeps the rev
            // it started from, so the Mac can still see it stale.
            let keys = taken.reduce(into: Set<String>()) { $0.formUnion($1.keys) }
                .filter { ImportHold.row(next, $0) == ImportHold.row(baseline, $0) }
            try book.writeBaseRevs(revs.filter { !keys.contains($0.key) })
            // Said here: not also counted as "changed on the Mac first" later.
            saidNotKept?.formUnion(keys)
            return true
        }
        throw CompanionBook.Failure.busy
    }

    /// The body of `POST /api/store/deltas`: the outbox with its bases, and
    /// `handlesStale`, which tells the Mac this phone takes a 409 `stale`
    /// (`rebaseStale`). A Mac refuses stale only for a phone that says so
    /// (#3017): a phone from before it, which sends bases but cannot read the
    /// 409, gets the old fold, not every edit stuck. LAN only: the cloud
    /// chain shares `BookReader.wire` and has no such refusal.
    nonisolated static func deltaBody(_ outbox: KhaytEngine.Outbox, baseRevs: [String: Double]) -> [String: JSONValue] {
        var body = BookReader.wire(outbox, baseRevs: baseRevs)
        body["handlesStale"] = .bool(true)
        // This phone takes the 409 `refused` (#87): without it the Mac applies
        // a refused expense and keeps a sync loss instead.
        body["handlesRefused"] = .bool(true)
        return body
    }

    /// The PO gate's 409 `po_unchecked` (#3500): the keys `no_base_rev`
    /// names, or nil inside for any other reason (`no_handles`). Nil: not one.
    nonisolated static func poUnchecked(_ data: Data, status: Int) -> [String]?? {
        guard status == 409, errorCode(data) == "po_unchecked",
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        guard o["reason"] == .string("no_base_rev"), case .array(let rows)? = o["records"] else { return .some(nil) }
        var keys: [String] = []
        for case .object(let r) in rows {
            guard case .string(let c)? = r["collection"], case .string(let id)? = r["id"], !c.isEmpty, !id.isEmpty else { continue }
            keys.append(c + "/" + id)
        }
        return keys.isEmpty ? .some(nil) : .some(keys)
    }

    /// Refused records and, for any a purchase-order edit wrote (a receive's
    /// expense), every other record of that edit, refused for the same reason:
    /// one delivery is undone or set aside whole.
    nonisolated static func withTheirPurchaseOrderEdit(_ refused: [RefusedRecord], journal: [EditJournal.Entry]) -> [RefusedRecord] {
        let kinds: Set<String> = [BookEdit.Kind.draftOrder.rawValue, BookEdit.Kind.closeOrder.rawValue,
                                  BookEdit.Kind.receiveGoods.rawValue]
        var out = refused
        var seen = Set(refused.map(\.key))
        for r in refused {
            for entry in journal where kinds.contains(entry.kind) && entry.keys.contains(r.key) {
                for key in entry.keys.sorted() where !key.hasPrefix("@") && seen.insert(key).inserted {
                    out.append(RefusedRecord(key: key, reason: r.reason, period: r.period))
                }
            }
        }
        return out
    }

    /// A strict send the Mac refused `stale`: the records changed there since
    /// this phone's copy. Nothing of it was applied.
    struct ChangedOnMac: Error {}

    /// A record the Mac refused: `collection/id`, the shared rule's reason,
    /// and the filed period when that is the reason.
    struct RefusedRecord: Equatable, Sendable {
        let key: String
        let reason: String
        let period: String?
    }

    /// The Mac's 409 `refused` (#87): every refused record, and the stale
    /// ones it named in the same answer. Nil for any other answer.
    nonisolated static func refusedRecords(_ data: Data, status: Int) -> ([RefusedRecord], [StaleRecord])? {
        guard status == 409, errorCode(data) == "refused",
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = o["refused"] else { return nil }
        var refused: [RefusedRecord] = []
        for case .object(let r) in rows {
            guard case .string(let c)? = r["collection"], case .string(let id)? = r["id"], !c.isEmpty, !id.isEmpty else { continue }
            var reason = "", period: String?
            if case .string(let s)? = r["reason"] { reason = s }
            if case .string(let p)? = r["period"] { period = p }
            // The contract covers expenses only: a refusal naming anything
            // else is not one this phone acts on (review of #87, finding 3).
            guard c == "expenses" else { return nil }
            refused.append(RefusedRecord(key: c + "/" + id, reason: reason, period: period))
        }
        var stale: [StaleRecord] = []
        if case .array(let srows)? = o["stale"] {
            for case .object(let r) in srows {
                guard case .string(let c)? = r["collection"], case .string(let id)? = r["id"], !c.isEmpty, !id.isEmpty else { continue }
                stale.append(StaleRecord(key: c + "/" + id, gone: r["rev"] == nil || r["rev"] == .null))
            }
        }
        return (refused, stale)
    }

    /// The line for a change the Mac refused: its name, and why.
    nonisolated static func notSavedLine(_ name: String, _ r: RefusedRecord) -> String {
        switch r.reason {
        case "filed_period":
            if let p = r.period, p.range(of: #"^[0-9]{4}(-(Q[1-4]|H[12]|[0-9]{2}))?$"#, options: .regularExpression) != nil {
                // Isolated, so "2026-Q3" keeps its order inside Arabic text.
                return L10n.format("expense.not_saved.filed_period", name, "\u{2066}" + p + "\u{2069}")
            }
            return L10n.format("expense.not_saved.filed", name)
        case "bad_date": return L10n.format("expense.not_saved.bad_date", name)
        case "settings_lost", "no_settings": return L10n.format("expense.not_saved.settings", name)
        default: return L10n.format("expense.not_saved.other", name)
        }
    }

    /// What a person calls a refused record, from `store`. An expense is
    /// told by what it held, so it can be entered again: its amount in the
    /// shop's currency, its day, and what it was for.
    nonisolated static func refusedName(_ key: String, in store: [String: JSONValue]) -> String {
        if key.hasPrefix("expenses/"), let row = ImportHold.row(store, key) {
            var currency: String?
            if case .object(let s)? = store["settings"], case .string(let c)? = s["currency"] { currency = c }
            var parts: [String] = []
            if case .number(let n)? = row["amount"], n.isFinite { parts.append(Money.text(n, currency)) }
            if case .string(let d)? = row["date"], !d.isEmpty { parts.append(d) }
            func text(_ k: String) -> String? {
                if case .string(let v)? = row[k] { let t = v.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? nil : t }
                return nil
            }
            if let note = text("note") { parts.append(String(note.prefix(60))) }
            else if let cat = text("category") { parts.append(L10n.tr("exp.cat.\(cat)")) }
            if !parts.isEmpty { return ImportOnce.stripBidi(parts.joined(separator: " · ")) }
        }
        let slash = key.firstIndex(of: "/") ?? key.endIndex
        let collection = String(key[..<slash])
        let id = slash < key.endIndex ? String(key[key.index(after: slash)...]) : key
        return ImportOnce.stripBidi(BookReader.recordName(collection, ImportHold.row(store, key), id: id))
    }

    /// Undo what the Mac refused, take what it named stale, send the rest.
    /// Only keys this phone SENT are touched. A new record the Mac never had
    /// leaves the phone (it was only ever in this phone's outbox, never in
    /// anything the Mac holds); an edit or delete takes the Mac's copy.
    private func undoRefused(_ refused: [RefusedRecord], stale: [StaleRecord], sent: Set<String>,
                             measured: [String: JSONValue], in book: CompanionBook,
                             reader: BookReader, round: Int, holder: UUID?) async throws -> Int? {
        guard round < Self.staleRoundsCap else {
            let said = L10n.tr("sync.mac_stale_cap")
            macRefused = said
            await refreshPendingCount()
            throw KhaytAPIError.server(said)
        }
        // Until the computer's copy is in place, Save on a payment waits.
        takingTheComputersCopy += 1
        var taking = true
        func taken() { if taking { taking = false; takingTheComputersCopy -= 1 } }
        defer { taken() }
        await moneyIsWritten()
        let money = moneyWaiting()
        let before = try await reader.beforePull()
        var macStore: [String: JSONValue] = [:]
        do { _ = try await pullBook(into: book, holder: holder, store: { macStore = $0 }) } catch {
            await refreshPendingCount()
            throw error
        }
        let sentRefused = refused.filter { sent.contains($0.key) }
        // Only a final no undoes anything. A reason that may pass next time
        // (settings lost or missing, one this build does not know) keeps the
        // expense pending: held out of this round, said as waiting, and sent
        // again later (Fable review of #3070, finding 1).
        var mine = sentRefused.filter { Self.finalRefusals.contains($0.reason) }
        let waiting = Set(sentRefused.filter { !Self.finalRefusals.contains($0.reason) }.map(\.key))
        waitingForMacCheck = waiting.count
        var lines: [NotSaved] = []
        var keys: Set<String> = []
        var swapped = mine.isEmpty
        for _ in 1...3 where !swapped {
            let local = try book.read()
            // Edited again while the send was out (a date fixed into Q4): the
            // new edit is not the one refused. Left as it is, it goes on the
            // resend and is judged again (review of #87, finding 2).
            // Compared with the book as the send measured it (`measured`), not
            // after: what was refused is what was sent.
            let untouched = mine.filter {
                ImportHold.row(local, $0.key) == ImportHold.row(measured, $0.key)
                    && ImportHold.tombstoned(local, $0.key) == ImportHold.tombstoned(measured, $0.key)
            }
            keys = Set(untouched.map(\.key))
            let next = ImportHold.overlay(local, from: macStore, keys: keys)
            if try next == local || book.swap(from: local, to: next) { swapped = true; mine = untouched }
        }
        guard swapped else { throw CompanionBook.Failure.busy }
        if !keys.isEmpty {
            var revs = try book.baseRevs()
            for key in keys { revs[key] = nil }
            try book.writeBaseRevs(revs)
            for r in mine {
                let source = ImportHold.row(measured, r.key) != nil ? measured : before.baseline
                // The whole record as sent, kept with the line: every field
                // (the full note, VAT, receipt id) so it can be entered again.
                lines.append(NotSaved(line: Self.notSavedLine(Self.refusedName(r.key, in: source), r),
                                      record: ImportHold.row(source, r.key).map(JSONValue.object),
                                      shop: settings.macIdentityKey))
            }
            // Added to what is already said: a later refusal never hides an
            // earlier one the person has not dismissed.
            notSaved += lines
        }
        // A key both refused and named stale is said once, as refused.
        let staleOnly = stale.filter { !keys.contains($0.key) }
        var dropped: [BookReader.Dropped] = []
        if !staleOnly.isEmpty {
            let named = Dictionary(staleOnly.map { ($0.key, $0.gone) }, uniquingKeysWith: { $0 && $1 })
            let judged = try await reader.takeUpstream(named, sent: sent, from: macStore, before: before)
            dropped = judged.dropped
            sayMoneyNotKept(judged.landed.union(dropped.map(\.key)), before: money)
            let said = try await keepWhole(in: book, reader: reader).said
            dropped.removeAll { said.contains($0.key) }
            noteNotKept(dropped)
            book.pruneJournal()
        }
        taken()
        await refreshPendingCount()
        // The refusal is said on the strip (`notSavedOnMac`), NOT thrown once
        // the rest has gone: a caller flushing first (a void) must not stop
        // over an unrelated expense (review of #87, finding 1).
        let resent = try await sendPendingChanges(staleRound: round + 1, holder: holder, strict: false,
                                                  withholding: waiting)
        // Thrown only when a stale edit was really dropped, as `rebaseStale`.
        if !dropped.isEmpty, let said = notKeptOnMac { throw KhaytAPIError.server(said) }
        return resent
    }

    private func rebaseStale(_ stale: [StaleRecord], sent: Set<String>, in book: CompanionBook, reader: BookReader,
                             round: Int, holder: UUID?) async throws -> Int? {
        guard round < Self.staleRoundsCap else {
            let said = L10n.tr("sync.mac_stale_cap")
            macRefused = said
            await refreshPendingCount()
            throw KhaytAPIError.server(said)
        }
        // Until the computer's copy is in place, Save on a payment waits.
        takingTheComputersCopy += 1
        var taking = true
        func taken() { if taking { taking = false; takingTheComputersCopy -= 1 } }
        defer { taken() }
        await moneyIsWritten()
        let money = moneyWaiting()
        let before = try await reader.beforePull()
        var macStore: [String: JSONValue] = [:]
        do { _ = try await pullBook(into: book, holder: holder, store: { macStore = $0 }) } catch {
            await refreshPendingCount()
            throw error
        }
        // The Mac's word on each: gone means its rev is null; a record left out
        // of the pull may still be there, newer (#3013 review).
        let named = Dictionary(stale.map { ($0.key, $0.gone) }, uniquingKeysWith: { $0 && $1 })
        let judged = try await reader.takeUpstream(named, sent: sent, from: macStore, before: before)
        var dropped = judged.dropped
        sayMoneyNotKept(judged.landed.union(dropped.map(\.key)), before: money)
        taken()
        let said = try await keepWhole(in: book, reader: reader).said
        dropped.removeAll { said.contains($0.key) }
        noteNotKept(dropped)
        book.pruneJournal()
        await refreshPendingCount()
        let sent = try await sendPendingChanges(staleRound: round + 1, holder: holder, strict: false)
        if !dropped.isEmpty, let said = notKeptOnMac { throw KhaytAPIError.server(said) }
        return sent
    }

    /// How many of the changes sent the Mac's delta reply says it did not
    /// take: `dropped` when the Mac names it, else `skipped` — which is
    /// conservative, since a stale edit the Mac's newer copy outranks is
    /// skipped too. Kept pending, that one goes at the next pull, when the
    /// Mac's copy becomes the baseline and the edit is no longer a change.
    /// A reply that cannot be read counts as nothing refused, as before.
    /// Records the Mac skipped beyond those it dropped: its own copy was
    /// newer (`skipped` counts both, LanServer's delta reply).
    nonisolated static func staleOnMac(_ reply: Data, listsTrusted: Bool = true) -> Int {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: reply) else { return 0 }
        func count(_ key: String) -> Int {
            if case .number(let n)? = o[key], n.isFinite { return Self.count(n) }
            return 0
        }
        guard o["dropped"] != nil else { return 0 }   // an older Mac: `skipped` is already read as refused
        // A row the doors left out is counted in `skipped` too (M3), and set
        // aside by name (`doorRefusedKeys`): not a newer copy on the Mac.
        return max(0, count("skipped") - count("dropped") - (listsTrusted ? doorRefusals(reply).count : 0))
    }

    /// A count from a reply, clamped first: `Int(1e300)` traps (#2914 D4).
    nonisolated static func count(_ n: Double) -> Int {
        Int(min(max(n, 0), 1_000_000_000).rounded(.down))
    }

    ///
    /// `strict`: every change NOT applied counts, skipped included (the Mac's
    /// `skipped` is a stale record its newer copy outranked, plus `dropped`).
    /// A void or credit note must land as sent or not at all (review Dec 2,
    /// #2854): a skipped job means the Mac kept its own copy, and the next
    /// pull would take the note back after its paper was shared.
    /// The Mac's delta acknowledgement: a JSON object counting what it
    /// applied (`applied`, a number), as every Mac and desktop delta route
    /// answers. Anything else is not proof the changes landed.
    nonisolated static func isDeltaAck(_ reply: Data) -> Bool {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: reply),
              case .number(let n)? = o["applied"], n.isFinite, n >= 0 else { return false }
        return true
    }

    nonisolated static func refusedByMac(_ reply: Data, strict: Bool = false) -> Int {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: reply) else { return strict ? 1 : 0 }
        func count(_ key: String) -> Int? {
            if case .number(let n)? = o[key], n.isFinite { return Self.count(n) }
            return nil
        }
        if strict { return max(count("dropped") ?? 0, count("skipped") ?? 0) }
        return count("dropped") ?? count("skipped") ?? 0
    }

    // ── ONE WAY THROUGH THE BOOK WHILE A VOID OR CREDIT RUNS ───────────────
    //
    // A void or credit reads the Mac's copy, writes, sends and judges the
    // Mac's answer (`withTheMac`). A background send, pull or cloud round in
    // between would send its change for it (so its own send finds nothing
    // and reads "no answer", and undoes a change that landed) or carry it to
    // the Mac by the cloud later. So while one holds the book, the others
    // pass (a send or round does nothing, a pull is refused), and it waits
    // for any already under way before it starts.

    /// Who holds the book's traffic, if anyone.
    private(set) var bookHolder: UUID?
    /// Sends, pulls and cloud rounds under way.
    // Set also by `macStore` (KhaytAPIClient+ImportOnce.swift).
    var bookTraffic = 0 {
        didSet { if (bookTraffic > 0) != bookBusy { bookBusy = bookTraffic > 0 } }
    }
    /// A send, pull or cloud round is under way: the Sync sheet's Undo waits (B2).
    @Published private(set) var bookBusy = false

    func mayUseBook(_ holder: UUID?) -> Bool { bookHolder == nil || bookHolder == holder }

    /// A refused send that was then undone leaves nothing refused to say.
    func forgetMacRefusal() { macRefused = nil }

    /// Hold the book's traffic for `body`, once what is under way has finished.
    /// Nil (nothing run) if it does not finish within `wait`.
    func holdingTheBook<T>(wait: Duration = .seconds(15),
                           _ body: (UUID) async throws -> T) async throws -> T? {
        guard bookHolder == nil else { return nil }
        let me = UUID()
        bookHolder = me
        defer { bookHolder = nil }
        let clock = ContinuousClock(), until = clock.now.advanced(by: wait)
        while bookTraffic > 0 {
            guard clock.now < until else { return nil }
            // Cancelled (the screen went): not done, and no spinning on the main actor.
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return nil }
        }
        return try await body(me)
    }

    // MARK: - Two ways home: the Mac, then the cloud

    /// Bring the book up to date, by whichever way home is open.
    ///
    /// ── WITH A CLOUD SIGN-IN, THE CLOUD IS WHERE THE PHONE READS FROM ────
    ///
    /// Edits go to the Mac directly when it answers — it is the quicker way —
    /// but the book is REFRESHED from the cloud. The two are not the same copy
    /// at every moment: an edit this phone sent through the cloud is in the
    /// cloud before the Mac has pulled it, and adopting the Mac's book then
    /// would show the edit undone until the Mac caught up. The cloud has
    /// everything the Mac has sent and everything the phone has, so it is the
    /// copy that is never behind this phone. The Mac's book is taken only when
    /// the cloud cannot be reached.
    ///
    /// ── SETTINGS COME FROM THE MAC ───────────────────────────────────────
    ///
    /// A cloud change carries records, never `settings` (`changesToSend` has
    /// nowhere to put them), so a phone refreshed from the cloud never learnt
    /// of a connector installed on the Mac. After the round, a phone paired
    /// with a Mac reads the Mac's settings alone (`refreshMacSettings`) —
    /// unless the Mac's whole book came down in this round, which has them.
    /// It runs AFTER the cloud round on purpose: a whole cloud pull (a cold
    /// phone — just re-paired or signed in) adopts the cloud's store, whose
    /// settings hold no `plugins`, and the Mac's read must be the one that wins.
    func refreshEverywhere(_ book: CompanionBook) async {
        // The Mac may have changed this phone's role since: ask before deciding
        // whether there is a book to keep (a code-paired phone only).
        if settings.pairedByCode { await refreshDeviceRole() }
        // Through the one sender, so a refresh and an edit's delivery never
        // send the same outbox twice at once (#2942 read, D3).
        // Edits with the owner (item 12): what the Mac decided is cleared
        // before anything else is sent or pulled.
        if settings.isConfigured { await settleWithOwner() }
        if settings.isConfigured { await deliverPending(throughCloud: false) }
        // A phone moved to the floor kept its book only for unsent edits: once
        // they are sent, it goes now rather than at the next round (M2).
        followRole()
        var cloudDone = false
        if cloud != nil {
            // A refused round adopted nothing: the Mac's book still comes down.
            let round = await cloudRoundUnlessAsked()
            if case .refused? = round { cloudDone = false } else { cloudDone = round != nil }
        }
        var pulled = false
        if !cloudDone, settings.isConfigured, (try? await pullBook(into: book)) != nil {
            lastSync = SyncMark(route: .mac, at: Date())
            pulled = true
        }
        if !settings.isConfigured {
            SyncDiagnostics.record(.skipped(.notConfigured))
        } else if pulled {
            SyncDiagnostics.record(.skipped(.pulled))
        } else {
            await refreshMacSettings(into: book)
        }
        refreshHoldsBook()
    }

    /// Settings ▸ Diagnostics' "Refresh now": one round at once, whatever the
    /// once-a-minute throttle says.
    func refreshNow() async {
        guard let book, canSync else { return }
        await refreshEverywhere(book)
        lastRefresh = Date()
    }

    /// The Diagnostics sheet's rows (`BookDiagnostics`): counts and states only.
    func diagnostics() async -> BookDiagnostics {
        BookDiagnostics.make(holdsBook: holdsBookOnDisk, book: book, connectors: await connectors(),
                             recorded: SyncDiagnostics.recorded(), isPaired: settings.isPaired,
                             isConfigured: settings.isConfigured, cloudSignedIn: cloud != nil,
                             isSampleShop: settings.isSampleShop, cloudShopId: cloud?.shopId)
    }

    /// What `GET /api/store/settings` sends: the shop's settings, masked as
    /// `/api/store` masks them, and when the Mac served them.
    private struct MacSettingsReply: Decodable {
        let settings: [String: JSONValue]?
        let servedAt: String?
    }

    /// The Mac's settings, alone: `GET /api/store/settings`, with the same
    /// PIN or signature as `/api/store`. Empty when the reply holds none.
    /// Throws for anything but a 2xx — an older Mac answers 404.
    func fetchMacSettings() async throws -> [String: JSONValue] {
        let (status, data) = try await getMacSettings()
        guard (200...299).contains(status) else { throw try decodeAPIError(data, status: status) }
        return try JSONDecoder().decode(MacSettingsReply.self, from: data).settings ?? [:]
    }

    private func getMacSettings() async throws -> (status: Int, data: Data) {
        let (data, http) = try await storeAnswer(path: "/api/store/settings")
        return (http.statusCode, data)
    }

    /// Read the Mac's settings into the book and its baseline
    /// (`CompanionBook.adoptSettings`). Silent: a 404 (an older Mac), a 500, no
    /// answer or an empty reply leaves the book exactly as it was. True when
    /// settings landed.
    @discardableResult
    func refreshMacSettings(into book: CompanionBook) async -> Bool {
        // Tagged: settings that come back after Sign out are not written (`ShopGate`).
        await ShopGate.$startedUnder.withValue(ShopGate.startedUnder ?? ShopGate.generation) {
            await refreshMacSettingsTagged(into: book)
        }
    }

    private func refreshMacSettingsTagged(into book: CompanionBook) async -> Bool {
        func done(_ outcome: SyncDiagnostics.SettingsOutcome) -> Bool {
            SyncDiagnostics.record(outcome)
            return outcome == .ok
        }
        guard settings.isConfigured else { return done(.skipped(.notConfigured)) }
        guard !settings.isSampleShop else { return done(.skipped(.sampleShop)) }
        guard book.exists else { return done(.skipped(.noBook)) }
        // Not another shop's settings over this shop's book: taken whole, they
        // would make the next pull look like the same shop, and fold and send
        // the last shop's edits (Dev Hub's review of #3076, item 1).
        guard !otherShopEdits, settings.maySendToThisMac else { return done(.skipped(.otherShop)) }
        let status: Int, data: Data
        do {
            (status, data) = try await getMacSettings()
        } catch KhaytAPIError.unauthorized {
            return done(.http(401))
        } catch {
            return done(.transport)
        }
        guard (200...299).contains(status) else { return done(.http(status)) }
        guard let fetched = try? JSONDecoder().decode(MacSettingsReply.self, from: data).settings,
              !fetched.isEmpty else { return done(.empty) }
        guard (try? await OffMain.run({ try book.adoptSettings(fetched) })) == true else { return done(.unwritten) }
        noteMacSettings(at: settingsNow)
        SyncDiagnostics.record(.macSettings)
        return done(.ok)
    }

    /// After an edit: to the Mac if it takes it, otherwise through the cloud.
    /// Never required — the edit is safe on the phone before either is tried.
    ///
    /// One round at a time: an edit's own delivery, the network coming back,
    /// a background refresh and a screen's refresh can all ask at once
    /// (`OutboxDelivery`, `refreshEverywhere`), and two sends of the same
    /// outbox would each move the baseline the other measured.
    ///
    /// A caller that arrives while a round runs joins ONE follow-up round,
    /// queued to start when it ends — so it covers an edit the caller made
    /// meanwhile (#2942 read, D5) — and every later caller joins that same
    /// follow-up rather than queueing a round each: three quick edits with the
    /// Mac asleep wait out two rounds, not three (#2942 read, a).
    ///
    /// Cancelling the caller (iOS ending the background time) cancels the
    /// round's requests, so it ends at once instead of being killed (D2).
    /// `throughCloud: false` is the Mac only: `refreshEverywhere` runs its
    /// own cloud round after (D3); a follow-up goes through the cloud if any
    /// caller that joined it asked for that.
    func deliverPending(throughCloud: Bool = true) async {
        if let next = followUp {
            followUpCloud = followUpCloud || throughCloud
            await Self.wait(next)
            return
        }
        if let running = delivering {
            followUpCloud = throughCloud
            let next = SharedRound {
                await running.task.value
                self.followUp = nil
                await self.runRound(throughCloud: self.followUpCloud)
            }
            followUp = next
            await Self.wait(next)
            return
        }
        await runRound(throughCloud: throughCloud)
    }

    /// One round, started once none is in flight; awaited, cancellably.
    private func runRound(throughCloud: Bool) async {
        while let running = delivering { await running.task.value }
        let token = UUID()
        deliveringToken = token
        let round = SharedRound {
            await self.deliverPendingOnce(throughCloud: throughCloud)
            // Cleared by the round itself, before any waiter resumes.
            if self.deliveringToken == token { self.delivering = nil }
        }
        delivering = round
        await Self.wait(round)
    }

    private static func wait(_ shared: SharedRound<Void>) async { await shared.join() }

    private var delivering: SharedRound<Void>?
    private var deliveringToken: UUID?
    private var followUp: SharedRound<Void>?
    #if DEBUG
    /// Callers waiting on the queued follow-up round (0 when none is queued).
    var followUpWaitingForTesting: Int { followUp?.waitingForTesting ?? 0 }
    #endif
    private var followUpCloud = false

    private func deliverPendingOnce(throughCloud: Bool) async {
        await refreshPendingCount()
        guard pendingCount > 0, !Task.isCancelled else { return }
        if settings.isConfigured, (try? await sendPendingChanges()) != nil {
            lastSync = SyncMark(route: .mac, at: Date())
        }
        if throughCloud, pendingCount > 0, cloud != nil, !Task.isCancelled { _ = await cloudRoundUnlessAsked() }
    }

    /// Edits waiting that this phone can deliver at all. A floor phone or a
    /// manager's (no `book:write`) can send none of its stranded ones, and a
    /// background refresh asked for them would come back forever (D6).
    var sendablePending: Int { mayWriteBook ? pendingCount : 0 }

    /// One round through Khayt Cloud: pull what changed, send what is pending.
    /// A viewer's sign-in only pulls. See `CloudSync` for what is never done.
    ///
    /// One round at a time. A pull reads the baseline, waits on the network
    /// and the engine, and writes it back; two rounds interleaved (a screen's
    /// refresh, the live channel and an edit's delivery, all at once) each
    /// wrote a baseline the other had not seen, and could fold the same
    /// changes twice or mark a send against a stale `seenRev`. A caller that
    /// arrives while a round is running waits for that round and gets its
    /// answer; an edit made meanwhile stays pending for the next one.
    ///
    /// `byHand`: "Sync now". A batch the cloud refused for its size goes up
    /// again at once (`TooLargeHold`); every other round leaves it 15 minutes.
    @discardableResult
    func syncThroughCloud(byHand: Bool = false) async -> CloudSync.Pushed? {
        guard byHand else { return await sharedCloudRound() }
        tooLargeHold.byHand = true
        defer { tooLargeHold.byHand = false }
        let result = await sharedCloudRound()
        // It joined a round that had already left the batch out: one more.
        guard result == .tooLarge, tooLargeHold.byHand, !Task.isCancelled else { return result }
        return await sharedCloudRound()
    }

    private func sharedCloudRound() async -> CloudSync.Pushed? {
        // A floor phone (operator or viewer) keeps no book, from the cloud
        // either (D-P6 a). Every caller comes through here.
        guard settings.mayHoldBook else { return nil }
        // A void or credit holds the book (`holdingTheBook`): no round now.
        guard mayUseBook(nil) else { return nil }
        // The caller's cancellation (iOS ending the background time) reaches
        // the round's requests (#2942 read, N3).
        if let running = cloudRound { return await running.join() }
        let round = SharedRound { await self.oneCloudRound() }
        cloudRound = round
        cloudRoundRunning = true
        let result = await round.join()
        if cloudRound === round { cloudRound = nil; cloudRoundRunning = false }
        return result
    }

    /// A round nobody tapped for. While "Is this your shop?" waits, the shop
    /// asked about is read again only every few minutes: each round takes its
    /// whole book. The sheet and "Sync now" always ask.
    private func cloudRoundUnlessAsked(now: Date = Date()) async -> CloudSync.Pushed? {
        if let cloudQuestion, let session = cloud, !isConfirmed(session), let cloudAskedAt,
           now.timeIntervalSince(cloudAskedAt) < 300 {
            return .refused(.whichShop(cloudQuestion))
        }
        return await syncThroughCloud()
    }

    let tooLargeHold = TooLargeHold()

    /// The round `syncThroughCloud` callers share while it runs.
    private var cloudRound: SharedRound<CloudSync.Pushed?>?
    /// A cloud round is out: the Sign out buttons wait for it (#3029 review).
    /// The gate (`ShopGate`) is what makes a late round harmless; this keeps
    /// the person from racing one in the first place.
    @Published private(set) var cloudRoundRunning = false

    private func oneCloudRound() async -> CloudSync.Pushed? {
        // Tagged, and checked again before anything is kept: a round that
        // comes back after Sign out must not save the session or the shop
        // (#3029 review, blocker 1; `ShopGate`).
        let started = ShopGate.generation, cloudStarted = ShopGate.cloudGeneration
        return await ShopGate.$startedUnder.withValue(started) { await oneCloudRoundTagged(started, cloudStarted) }
    }

    private func oneCloudRoundTagged(_ started: Int, _ cloudStarted: Int) async -> CloudSync.Pushed? {
        // The round's Task may start after a hold began (`holdingTheBook`).
        guard mayUseBook(nil) else { return nil }
        bookTraffic += 1
        defer { bookTraffic -= 1 }
        guard var session = cloud, let book, let reader else { return nil }
        // "Use this shop instead" is for a phone with no Mac: a paired phone
        // takes the Mac's shop or none, whatever was stored.
        if session.adoptOtherShop, settings.isMacLinked { session.adoptOtherShop = false }
        SyncDiagnostics.cloudRound(shopId: session.shopId)
        do {
            var sync = CloudSync(book: book, engine: try await reader.sharedEngine())
            let money = moneyWaiting()
            sync.moneyNotKept = { [weak self] keys, waited in self?.sayMoneyNotKept(keys, before: money.with(waited)) }
            sync.notKept = { [weak self] keys in self?.noteNotKept(keys) }
            sync.notKeptNamed = { [weak self] dropped in self?.noteNotKept(dropped) }
            sync.macPaired = settings.isMacLinked
            sync.tooLargeHold = tooLargeHold
            sync.editsAreAMacs = !settings.isMacLinked && (settings.signedOutByMac || !settings.bookMacIdentity.isEmpty)
            sync.asksWhichShop = settings.isMacLinked && !isConfirmed(session)
            sync.withheldForMac = { [weak self] keys in self?.waitingForTheMac = keys.count }
            // A price cut from another device is settled here as the Mac's LAN
            // server settles a phone's write (#120, item 105).
            sync.settlesAboveBill = settlesAboveBill(session)
            // The names go with the count: another shop's must not come back (a
            // PIN-paired Mac's identity is "", so the shop check cannot tell).
            sync.switchedShop = { [weak self] in self?.dismissNotKept(); self?.forgetNotSaved(); PendingRoutes.clearAll() }
            var saves = true
            #if DEBUG
            if let fake = cloudFetchForTesting { sync.fetch = fake; saves = cloudSavesForTesting }
            #endif
            // Signed out while the round was out: no further request leaves. An
            // answer already here is folded whole (`ShopGate.signedOutOfCloud`);
            // `dataNotAllowed` says it never left, so its edits stay undoable.
            let ask = sync.fetch
            sync.fetch = { request in
                guard ShopGate.isCurrent(started), ShopGate.cloudIsCurrent(cloudStarted) else { throw URLError(.dataNotAllowed) }
                return try await ask(request)
            }
            var next = session
            var pushed: CloudSync.Pushed?
            if session.canWrite {
                let result = try await sync.push(session, holdsAGrant: mayPushBookToCloud(session))
                next = result.0; pushed = result.1
            } else {
                let result = try await sync.pull(session)
                next = result.0
                if case .refused(let why) = result.1 { pushed = .refused(why) } else { pushed = .readOnly }
            }
            // Signed out (of the shop, or of the cloud) while the round was
            // out: its session is not kept.
            guard ShopGate.isCurrent(started), ShopGate.cloudIsCurrent(cloudStarted) else { return nil }
            if saves { next.save() }
            cloud = next
            // A whole pull can be this phone's first book.
            refreshHoldsBook()
            // As after the Mac's own pull: the round may have folded part of a delivery.
            if let book = self.book { _ = try? await keepWhole(in: book, reader: reader) }
            if case .refused(let why) = pushed {
                // Nothing was adopted or sent: not a sync, and said as such.
                cloudProblem = Self.refusalText(why)
                if case .whichShop(let question) = why { cloudQuestion = question; cloudAskedAt = Date() } else { cloudQuestion = nil }
                if case .wrongShop = why { cloudShopRefused = true }
                cloudNeedsSignIn = false
                // Another reason than the last round's: its line goes.
                cloudNeedsComputer = false
                cloudTooLarge = false
                return pushed
            }
            cloudQuestion = nil
            cloudShopRefused = false
            if session.seenRev == nil, next.seenRev != nil {
                confirmedCloudShop = nil
                // Held back while the shop was in question.
                if saves, pushRegistered == nil {
                    Task { await registerForPush(); await liveActivityPush?.sendAll() }
                }
            }
            lastSync = SyncMark(route: .cloud, at: Date())
            cloudTooLarge = pushed == .tooLarge
            cloudNeedsComputer = pushed == .needsTheMac || cloudTooLarge
            cloudProblem = cloudNeedsComputer ? L10n.tr(cloudTooLarge ? "cloud.too_large" : "cloud.needs_mac") : nil
            cloudNeedsSignIn = false
            await refreshPendingCount()
            return pushed
        } catch let error where !ShopGate.isCurrent(started) || !ShopGate.cloudIsCurrent(cloudStarted) {
            // Signed out meanwhile (its writes refused): not a problem to show.
            _ = error
            return nil
        } catch CloudReader.Failure.unauthorised {
            cloudNeedsSignIn = true
            cloudProblem = L10n.tr("cloud.signed_out")
            return nil
        } catch CloudReader.Failure.http(429, _) {
            // Back off and try again — never "signed out".
            cloudProblem = L10n.tr("cloud.busy")
            return nil
        } catch is BookReader.OtherShopEdits {
            // Another book, with changes waiting here that must not go to it.
            // Asked again, so the question says so before the next Yes.
            confirmedCloudShop = nil
            cloudProblem = settings.isMacLinked
                ? cloudQuestion?.otherBookWords ?? L10n.tr("cloud.ask.other_book_unnamed") : L10n.tr("cloud.unsure_shop")
            return nil
        } catch {
            cloudProblem = Self.say(error)
            return nil
        }
    }

    // MARK: - Push (APNs), relayed by Khayt Cloud

    /// This phone's APNs device token, once iOS has handed it over — kept on
    /// disk too, so a sign-out right after launch (before iOS hands it over
    /// again) still withdraws it from the cloud.
    private var pushToken: Data? = PushRegistration.savedToken() {
        didSet { PushRegistration.save(token: pushToken) }
    }

    /// Why this phone's alerts may not be reaching it, in a sentence, or nil.
    /// Shown as a quiet row in Settings; never a pop-up (push review, Nov 13).
    @Published private(set) var pushProblem: String?
    /// When the cloud last accepted this phone's token, for which shop and
    /// token — so a foreground re-register can be skipped while it is fresh.
    private var pushRegistered: (shopId: String, token: Data, at: Date)?

    /// "sandbox" for a build run from Xcode, "production" for TestFlight and
    /// the App Store — the APNs environment the token belongs to.
    nonisolated static var pushEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    /// iOS gave us a token: tell the shop's cloud where to reach this phone.
    func didReceivePushToken(_ token: Data) async {
        pushToken = token
        await registerForPush()
    }

    /// iOS could not give this phone a token at all.
    func pushTokenFailed(_ error: Error) {
        PushRegistration.log.error("APNs registration failed: \(String(describing: error), privacy: .public)")
        // The simulator and builds without Push have no token, and that is
        // not news to anyone; only a signed-in phone is told.
        if cloud != nil { pushProblem = L10n.tr("push.not_connected") }
    }

    /// Hand the token to the cloud again unless it was accepted for this shop
    /// within `PushRegistration.fresh` — on every opening, and at once
    /// (`force`) when the person changes what the phone may alert them with.
    /// A token registered late is alerts lost: on Nov 13 a phone signed in at
    /// 11:20 registered only at 12:05, and two print endings reached nobody.
    func refreshPushRegistration(force: Bool = false, now: Date = Date()) async {
        guard let session = cloud, let token = pushToken else { return }
        if !force, let r = pushRegistered, r.shopId == session.shopId, r.token == token,
           now.timeIntervalSince(r.at) < PushRegistration.fresh { return }
        await registerForPush(now: now)
    }

    /// `POST /v1/shops/{id}/push/apns` (khayt-cloud "Push: APNs"). Owner,
    /// manager and operator; a viewer has nothing to be alerted about and is
    /// not registered. Registering again is harmless — it makes the token the
    /// newest — so it is done on every launch and after every sign-in: a
    /// sign-out drops the registrations made with that sign-in.
    func registerForPush(now: Date = Date()) async {
        guard let session = cloudShop, session.canWrite, let token = pushToken else { return }
        let hex = token.map { String(format: "%02x", $0) }.joined()
        guard var request = try? CloudReader.request(
            CloudReader.Connection(url: session.url, shopId: session.shopId, storedToken: ""),
            token: session.token, method: "POST", tail: "/push/apns") else { return }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "token": hex, "bundleId": Bundle.main.bundleIdentifier ?? "com.khaytapp.companion",
            "env": Self.pushEnvironment,
            // The kinds switched off in Settings: the cloud does not send them
            // to this token (spec to khayt-cloud, Dec 6). A cloud that does not
            // know the field ignores it, and the extension redacts them.
            "notifyOff": settings.notifyOff])
        // Said, not swallowed: an answer that is not 2xx used to be dropped
        // silently, and the phone looked set up while nothing reached it.
        do {
            let (_, response) = try await pushSession.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(code) else { throw PushRegistration.Refused(status: code) }
            guard cloud?.shopId == session.shopId else { return }
            pushRegistered = (session.shopId, token, now)
            pushProblem = nil
        } catch {
            PushRegistration.log.error("push register refused: \(String(describing: error), privacy: .public)")
            guard cloud?.shopId == session.shopId else { return }
            pushRegistered = nil
            pushProblem = L10n.tr("push.not_connected")
        }
    }

    /// True while the cloud holds this phone's token for the signed-in shop,
    /// so Apple will deliver its alerts.
    var receivesPush: Bool { pushRegistered != nil && pushRegistered?.shopId == cloud?.shopId }

    /// The session push registration goes through — a test sets its own.
    var pushSession: URLSession = .shared

    /// A shop to count for: a Mac paired or a cloud sign-in.
    var hasShop: Bool { settings.isPaired || cloud != nil }

    #if DEBUG
    /// Tests: sign in without the network.
    func setCloudForTesting(_ session: CloudSession?) { cloud = session }
    /// Tests: a cloud round answered by a fake instead of the network. While
    /// set, the round's session is NOT saved, so a test never writes over the
    /// simulator's own sign-in (Keychain and shared defaults).
    var cloudFetchForTesting: ((URLRequest) async throws -> (Data, URLResponse))?
    /// Tests: the answer to signing in, instead of the network's.
    var cloudSignInForTesting: (() async throws -> CloudSession)?
    /// The remote camera's cloud calls, faked (RemoteCameraTests).
    var remoteCameraFetchForTesting: ((URLRequest) async throws -> (Data, URLResponse))?
    /// Tests that check the session is NOT saved again (#3029 race) let the
    /// faked round save, on a simulator whose sign-in they set aside first.
    var cloudSavesForTesting = false
    #endif

    /// Stop the shop's alerts reaching this phone — before signing out, while
    /// the credential that registered it still works.
    func unregisterForPush(_ session: CloudSession) async {
        if pushRegistered?.shopId == session.shopId { pushRegistered = nil }
        guard let token = pushToken else { return }
        let hex = token.map { String(format: "%02x", $0) }.joined()
        guard let request = try? CloudReader.request(
            CloudReader.Connection(url: session.url, shopId: session.shopId, storedToken: ""),
            token: session.token, method: "DELETE", tail: "/push/apns/" + hex) else { return }
        do {
            let (_, response) = try await pushSession.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if !(200..<300).contains(code) && code != 404 { throw PushRegistration.Refused(status: code) }
        } catch {
            PushRegistration.log.error("push unregister failed: \(String(describing: error), privacy: .public)")
        }
    }

    /// The live stream was refused as signed out — the same answer a sync
    /// gets, reached from the other side.
    func cloudSaysSignedOut() {
        cloudNeedsSignIn = true
        cloudProblem = L10n.tr("cloud.signed_out")
    }

    /// An error as a sentence. `CloudReader.Failure` explains itself through
    /// `description`, and `localizedDescription` ignores that: the screen said
    /// "The operation couldn't be completed. (KhaytCore.CloudReader.Failure
    /// error 4.)", which named neither the status code nor the reason.
    nonisolated static func say(_ error: Error) -> String {
        if error is LocalizedError { return error.localizedDescription }
        if let told = error as? CustomStringConvertible { return told.description }
        return error.localizedDescription
    }

    /// Sign this phone in to the shop's cloud, and take its first pull.
    ///
    /// Returns why that pull was refused, if it was (`CloudSync.Refusal`), so
    /// the sign-in sheet can say so and offer a way out. A sign-in whose shop
    /// is not the one the book is linked to is caught here, before any pull,
    /// push registration or Live Activity token reaches that other shop.
    @discardableResult
    func signInToCloud(url: String, email: String, password: String, passphrase: String) async throws
        -> CloudSync.Refusal? {
        guard let reader else { throw KhaytAPIError.notConfigured }
        // Signed out while the sign-in was out: its answer is dropped, or the
        // shop just left came back whole with its first pull.
        var shop = ShopGate.generation, cloudCount = ShopGate.cloudGeneration
        func stillWanted() throws {
            guard ShopGate.isCurrent(shop), ShopGate.cloudIsCurrent(cloudCount) else { throw CancellationError() }
        }
        let engine = try await reader.sharedEngine()
        let session: CloudSession
        #if DEBUG
        if let fake = cloudSignInForTesting { session = try await fake() } else {
            session = try await CloudSync.signIn(url: url, email: email, password: password,
                                                 passphrase: passphrase, engine: engine)
        }
        #else
        session = try await CloudSync.signIn(url: url, email: email, password: password,
                                             passphrase: passphrase, engine: engine)
        #endif
        try stillWanted()
        // From the sample shop, a real sign-in leaves it first (#3029 review):
        // otherwise the real shop was adopted over the sample book while the
        // phone still called itself the sample, and signing out of the cloud
        // then kept the real shop, counting nothing unsent. Synchronous up to
        // `cloud = session` below, so the screen never passes through pairing.
        if settings.isSampleShop {
            unpair()
            (shop, cloudCount) = (ShopGate.generation, ShopGate.cloudGeneration)
        }
        // A PIN typed on the pairing screen and abandoned for the cloud would
        // read as a paired Mac once this sign-in marks the phone paired.
        if !settings.isPaired, !settings.pin.isEmpty { settings.pin = "" }
        // Signing in again — to another shop, or as someone else — withdraws
        // this phone from the old sign-in FIRST, while its credential still
        // works: otherwise the old shop kept alerting a phone that had moved
        // on, and a tap opened a job of the wrong shop (push review P2).
        if let old = cloud, old.shopId != session.shopId || old.token != session.token {
            await unregisterForPush(old)
            if old.shopId != session.shopId {
                await liveActivityPush?.forgetShop(session: old)
                // The old shop's count is not this shop's.
                await ShopBadge.shared.clear()
            }
        }
        try stillWanted()
        // A round of the last sign-in still out would save that one over this.
        let old = cloudRound
        if let old { old.task.cancel(); ShopGate.signedOutOfCloud() }
        // Signing in again to the shop this phone already follows: not a question.
        confirmedCloudShop = cloud.flatMap { $0.shopId == session.shopId && $0.seenRev != nil ? answer(for: session) : nil }
        session.save()
        cloud = session
        cloudNeedsSignIn = false
        cloudProblem = nil
        cloudQuestion = nil
        cloudShopRefused = false
        if let refusal = signedInToAnotherShop(session) {
            SyncDiagnostics.refused(.wrongShop, cloudShopId: session.shopId)
            cloudProblem = Self.refusalText(refusal)
            return refusal
        }
        // Neither reaches a shop that may not be this one: they follow the
        // first pull, once it is adopted.
        if cloudShop != nil {
            await registerForPush()
            await liveActivityPush?.sendAll()
        }
        // Cancelled, so this waits on no network. Joined, it would be this
        // sign-in's first pull, and bring nothing.
        if let old {
            _ = await old.join()
            if cloudRound === old { cloudRound = nil; cloudRoundRunning = false }
        }
        if case .refused(let why)? = await syncThroughCloud() { return why }
        return nil
    }

    /// `.wrongShop` when the book on this phone is linked to a different
    /// shop than `session` — the check `CloudSync.pull` makes before adopting,
    /// made at sign-in too.
    func signedInToAnotherShop(_ session: CloudSession) -> CloudSync.Refusal? {
        guard let book, book.exists, let store = try? book.read() else { return nil }
        return CloudSync.shopRefusal(book: store, cloudShop: session.shopId)
    }

    /// Might the first pull of this sign-in ask which shop it is
    /// (`CloudSync.asksWhichShop`)? Known before anything reaches the shop.
    func mayAskWhichShop(_ session: CloudSession) -> Bool {
        guard settings.isMacLinked, session.seenRev == nil, !isConfirmed(session),
              let book, book.exists, let store = try? book.read() else { return false }
        return CloudSync.linkedShop(store).shopId == nil
    }

    /// The sign-in, for anything that reaches the shop itself: a printer
    /// command, a token, a message, a photo, its live readings. Nil while that
    /// shop may not be this phone's, so nothing goes there before the person
    /// has answered; the round that asks is the one thing that uses `cloud`.
    var cloudShop: CloudSession? {
        guard let session = cloud, cloudQuestion == nil, !cloudShopRefused, !mayAskWhichShop(session) else { return nil }
        return session.seenRev == nil && signedInToAnotherShop(session) != nil ? nil : session
    }

    /// Why `cloudShop` is nil, in a sentence.
    var cloudShopWords: String {
        guard cloud != nil else { return L10n.tr("cloud.signed_out") }
        return cloudProblem ?? L10n.tr("cloud.ask.pending_unnamed")
    }

    /// An answer is about one cloud shop beside one Mac's book: pairing with
    /// another Mac asks again.
    private func answer(for session: CloudSession) -> String {
        session.shopId + "\n" + settings.macIdentityKey + "\n" + settings.host
    }

    private func isConfirmed(_ session: CloudSession) -> Bool { confirmedCloudShop == answer(for: session) }

    /// "Yes, use this shop": the shop in the question is the one on this
    /// phone, so the next first pull takes its book. The caller runs the round.
    func confirmCloudShop() {
        guard cloudQuestion != nil, let session = cloud else { return }
        confirmedCloudShop = answer(for: session)
        cloudProblem = nil
    }

    /// May "Use this shop instead" be offered? Only with no Mac paired: a
    /// paired phone signs in with the Mac's account or unpairs.
    var mayAdoptOtherShop: Bool { cloud != nil && !settings.isMacLinked }

    /// "Use this shop instead", confirmed: the NEXT whole pull adopts the
    /// signed-in shop over the book, once. False, and nothing changed, when a
    /// Mac is paired or no one is signed in. The caller runs the round.
    @discardableResult
    func useThisCloudShop() -> Bool {
        guard mayAdoptOtherShop, var session = cloud else { return false }
        session.adoptOtherShop = true
        session.save()
        cloud = session
        cloudProblem = nil
        return true
    }

    /// A refused pull, as the sentence a person reads.
    static func refusalText(_ refusal: CloudSync.Refusal) -> String {
        switch refusal {
        case .wrongShop("", nil): return L10n.tr("cloud.unsure_shop")
        case .wrongShop(_, let email?): return L10n.format("cloud.wrong_shop.as", email)
        case .wrongShop: return L10n.tr("cloud.wrong_shop")
        case .emptyShop: return L10n.tr("cloud.empty_shop")
        case .whichShop(let q):
            return q.cloud.name.map { L10n.format("cloud.ask.pending", $0) } ?? L10n.tr("cloud.ask.pending_unnamed")
        }
    }

    func signOutOfCloud() {
        // A cloud round still out must not save this sign-in again (#3029
        // re-review): the cloud's count moves on. Not the shop's: a phone
        // paired with a Mac keeps its book, and a fold already under way
        // finishes whole (`ShopGate.signedOutOfCloud`).
        ShopGate.signedOutOfCloud()
        NotificationCenter.default.post(name: .khaytSignedOut, object: self)
        if let session = cloud { Task { await unregisterForPush(session) } }
        pushProblem = nil
        Task { await ShopBadge.shared.clear() }
        CloudSession.forget()
        cloud = nil
        cloudQuestion = nil
        confirmedCloudShop = nil
        cloudShopRefused = false
        cloudProblem = nil
        cloudNeedsSignIn = false
        if lastSync?.route == .cloud { lastSync = nil }
        cloudNeedsComputer = false
        cloudTooLarge = false
        tooLargeHold.clear()
    }

    /// Unpair, from Settings or the sample shop's banner: everything
    /// `ConnectionSettings.unpair` deletes, AND the cloud sign-in this client
    /// holds in memory.
    ///
    /// `settings.unpair()` alone forgot the stored sign-in but left `cloud`
    /// set, so the phone kept syncing, kept its push registration, and kept
    /// the shop's prints on its Lock Screen until the app was killed. Now it
    /// goes through the same sign-out a person can choose on its own. The
    /// Live Activity tokens are withdrawn with the session taken beforehand —
    /// the one that registered them — so the phone is unpaired at once and
    /// the network catches up behind it.
    func unpair() {
        // A sync still out stops here: cancelled, and whatever it brings back
        // is refused by the gate `settings.unpair()` moves on (`ShopGate`).
        cloudRound?.task.cancel()
        delivering?.task.cancel()
        followUp?.task.cancel()
        // Every request still out to the Mac, too: nothing it brings back is the phone's any more.
        self.session.getAllTasks { $0.forEach { $0.cancel() } }
        dismissNotKept()
        forgetNotSaved()
        UserDefaults.standard.removeObject(forKey: Self.signsDeltasKey)
        askedSignsDeltas = nil
        otherShopEdits = false
        otherShopMayConfirm = false
        otherShopName = ""
        sameShopConfirmed = false
        let session = cloud
        let push = liveActivityPush
        signOutOfCloud()
        settings.unpair()
        // `settings.unpair()` deleted the book.
        refreshHoldsBook()
        // Spotlight, the feed, the widgets, delivered alerts, shared papers.
        ShopTraces.forget()
        // What the session kept in memory, and the MakerRun link: nothing of
        // this shop survives Sign out (security review, Dec 9, LOW 6).
        thumbs.removeAllObjects()
        ThumbnailCache.clear()
        MakerRunCover.forget()
        Task { await PhoneMakerRun.client.unlink() }
        floorTracesForgotten = false
        pendingCount = 0
        historyWindow = nil
        lastSync = nil
        macSettingsAt = nil
        Task { await push?.forgetShop(session: session) }
    }

    /// This Mac's book instead of the last shop's, and nothing of the last
    /// shop's left. Run again at launch when the app was closed part-way
    /// (`CompanionBook.replacedButNotCleaned`).
    private func takeThePlaceOfTheLastShop(_ book: CompanionBook, _ store: [String: JSONValue], scope: BookScope.Taken?) throws {
        try book.replace(with: store, scope: scope)
        try ImportHold.write([], to: book)
        forgetLastShopsTraces(book)
        otherShopEdits = false
        otherShopMayConfirm = false
        otherShopName = ""
        sameShopConfirmed = false
        settings.pullBeforeSend = false
        settings.bookMacIdentity = settings.macIdentityKey
        book.doneReplacing()
    }

    #if DEBUG
    /// Tests: the app closed just after the new shop's book was written.
    nonisolated(unsafe) static var closesAfterReplacingForTesting = false
    #endif

    /// What Sign out clears besides the book, the pairing and the sign-in, for
    /// a phone that goes on to another shop's Mac (`pullBook(replacingLastShop:)`).
    private func forgetLastShopsTraces(_ book: CompanionBook) {
        PendingRoutes.clearAll()
        dismissNotKept()
        forgetNotSaved()
        book.removeLibrary()
        LibraryShelf.shared.drop()
        // The write that put the new shop's book in place kept the last one as
        // its rollback copy (#3547 F5).
        book.forgetRollback()
        SyncDiagnostics.forget()
        UserDefaults.standard.removeObject(forKey: Self.picturesKeptAtKey)
        ShopTraces.forget()
        ConnectorTraces.forget()
        thumbs.removeAllObjects()
        ThumbnailCache.clear()
        MakerRunCover.forget()
        Task { await PhoneMakerRun.client.unlink() }
        Task { await CompanionCache.shared.clear() }
        Task { await LibraryThumbs.shared.clear() }
        historyWindow = nil
        lastSync = nil
    }

    /// A shop left on a phone that is connected to nothing (review of Dec 22,
    /// M7): signed out by the Mac with changes waiting, or left behind by an
    /// earlier version. The pairing screen offers both ways on (584:2).
    var holdsLeftShop: Bool { !settings.isPaired && !settings.isSampleShop && holdsBookOnDisk }

    /// The name of the shop whose book is on this phone, if it says one.
    var heldShopName: String? { book.flatMap { try? $0.read() }.flatMap { Self.shopName($0) } }

    /// Whether "Sign out of Khayt Cloud" is this phone leaving the shop. With
    /// no Mac paired, the cloud is its only link: signing out and keeping the
    /// book would leave the shop on the phone with no way to it, the same leak
    /// as an unpair that kept it (privacy ticket Dec 5). With a Mac paired too,
    /// the book is the Mac link's, and stays.
    ///
    /// Paired means a CREDENTIAL for a Mac (a device key, or the owner PIN),
    /// not an address (#3029 review): an address field cleared or half typed
    /// does not unpair a phone, and an address left from an abandoned pairing
    /// or a Mac that signed this phone out is no link at all.
    var cloudSignOutLeavesShop: Bool {
        !settings.isMacLinked && !settings.isSampleShop
    }

    /// "Sign out of Khayt Cloud": the whole unpair when that leaves the shop,
    /// the sign-in alone otherwise. `saidItWipes`: what the question just
    /// answered said. The Mac can sign this phone out while it is on screen,
    /// and then nothing is deleted that it did not say (#3547 F4): the phone,
    /// linked to nothing now, goes to the pairing screen, which counts what is
    /// left and offers to remove it.
    func leaveCloud(saidItWipes: Bool) {
        guard cloudSignOutLeavesShop else { return signOutOfCloud() }
        if saidItWipes { return unpair() }
        signOutOfCloud()
        settings.isPaired = false
    }

    /// What Sign out would delete that has not reached the shop yet: this
    /// phone's book outbox, counted fresh, and a manager's route actions still
    /// unanswered (`PendingRoutes`: a payment among them, perhaps), which the
    /// unpair clears too (#3029 review). None in the sample shop. Nil when
    /// the outbox cannot be read: not "nothing", so the dialog warns anyway.
    func unsentBeforeSignOut() async -> Int? {
        guard !settings.isSampleShop else { heldAtSignOut = 0; return 0 }
        let routes = PendingRoutes.all().count
        // Edits with the owner (item 12) are deleted with the rest: counted
        // in, and said on their own line (`heldAtSignOut`). Unreadable: unknown.
        heldAtSignOut = 0
        var held: Set<String> = []
        if let book {
            guard let requests = try? ImportHold.read(book) else { return nil }
            held = ImportHold.heldKeys(requests)
            heldAtSignOut = held.count
        }
        // A phone holding edits for the owner has no `book:write`, and its
        // later edits are as unsent as the held ones: counted too.
        // Every unsent edit, whatever the role now: a phone demoted after
        // editing still holds them (review of #3076, item 3).
        guard holdsBookOnDisk, let reader else { return routes + held.count }
        do {
            // With no baseline to compare with, the outbox is empty whatever was
            // edited here: unknown, not nothing (#3547 F3).
            if let book, !(try await OffMain.run({ if case .held = book.readBaseline() { return true }; return false })) {
                return nil
            }
            let outbox = try await reader.pendingChanges()
            pendingCount = outbox?.count ?? 0
            // Each record once: one edited again after the handover is one change lost.
            let pending = outbox.map(BookReader.sentKeys(of:)) ?? []
            return routes + held.union(pending).count + max(0, pendingCount - pending.count)
        } catch {
            return nil
        }
    }

    /// How many edits are waiting to reach the Mac, for a screen that says so.
    func refreshPendingCount() async {
        #if DEBUG
        if let shot = Self.debugPendingShot { pendingCount = shot; return }
        #endif
        guard let reader else { return }
        let recoveredBefore = book?.syncNotesRecovered ?? 0
        // After the snapshot below, which heals a corrupt notes file first,
        // handing its edits to the owner: posted to the Mac now.
        defer {
            if let book {
                syncNotesRecovered = book.syncNotesRecovered
                if syncNotesRecovered > recoveredBefore { Task { await settleWithOwner() } }
            }
        }
        // A failed read is not an empty outbox: the last count stands, so a
        // background refresh is not withdrawn over it (#2942 read, N4).
        let outbox: KhaytEngine.Outbox?
        do { outbox = try await reader.pendingChanges() } catch { return }
        pendingCount = outbox?.count ?? 0
        // Nothing left that the refusal was about (#2914 D3).
        if pendingCount == 0 { macRefused = nil; waitingForTheMac = 0; waitingForMacCheck = 0; cloudNeedsComputer = false; cloudTooLarge = false }
        await refreshHeld()
    }

    /// Do a write locally when this phone keeps a book, and send it on.
    ///
    /// The send is attempted but never required: the whole point is that the
    /// edit is safe on the phone before the network is involved. A failure here
    /// leaves it in the outbox, counted, and the next successful send carries
    /// it.
    ///
    /// The write itself runs off the main actor (`OffMain`): it decodes,
    /// changes and writes the whole book, which on a shop with a history is
    /// a stall a tap should not wait in. Writes still go one at a time —
    /// every `StoreWriter.update` passes through its serial write chain,
    /// whatever thread it is called from.
    func writeLocally(_ change: @escaping @Sendable (BookWriter) throws -> Void) async throws -> Bool {
        // Not this phone's to write: the caller's route carries it (sync H1).
        guard let book = writableBook, book.exists else { return false }
        do {
            try await OffMain.run { try change(BookWriter(book: book)) }
        } catch is BookWriter.Refusal {
            // The book cannot represent this one. Fall through to the desktop,
            // which either does it properly or fails honestly.
            return false
        }
        await refreshPendingCount()
        await deliverPending()
        return true
    }

    /// How many records a book holds, counting only what is actually a list of
    /// them. `settings` is one object, not a collection, and counting its keys
    /// would inflate the number the screen shows.
    ///
    /// `nonisolated` so it can be tested without a client, a PIN or a network.
    nonisolated static func recordCount(in store: [String: JSONValue]) -> Int {
        store.values.reduce(0) { total, value in
            if case .array(let rows) = value { return total + rows.count }
            return total
        }
    }

    /**
     * Ask the desktop what a part costs and what to charge for it.
     *
     * Deliberately NOT cached, unlike every other read. A quote is a live
     * question about the shop's current material prices and settings, and a
     * stale answer given to a customer standing in front of you is a number the
     * shop then has to honour. Offline, this fails — which is the correct
     * outcome, and why the write-shaped `request` path is used rather than
     * `get`.
     */
    func requestQuote(_ input: QuoteRequest) async throws -> QuoteResult {
        let body = try JSONEncoder().encode(input)
        let (data, response) = try await request(path: "/api/quote", method: "POST",
                                                 body: body, requiresPin: true)
        guard let http = response as? HTTPURLResponse else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        // The native Mac serves no /api/quote yet (only the Windows/Linux app
        // does): its 404 is "Not found" in English, which says nothing.
        if http.statusCode == 404 { throw KhaytAPIError.server(L10n.tr("quote.needs_mac")) }
        guard (200...299).contains(http.statusCode) else {
            throw try decodeAPIError(data, status: http.statusCode)
        }
        return try JSONDecoder().decode(QuoteResult.self, from: data)
    }

    func updateSpoolRemaining(id: String, grams: Int) async throws {
        if try await writeLocally({ try $0.setSpoolRemaining(spoolId: id, grams: grams) }) { return }
        let encodedId = try encodeOrderIdForPath(id)
        let body = try JSONEncoder().encode(["remaining": max(0, grams)])
        let (data, response) = try await request(
            path: "/api/inventory/\(encodedId)", method: "PATCH", body: body, requiresPin: true
        )
        try ensureOK(data, response)
    }

    /// The ± buttons on a spool, in this phone's book (`BookWriter.adjustSpool`).
    /// Returns what the spool holds after, or nil on a phone that doesn't write
    /// the book: there `spoolWeightNow` is asked and the total sent.
    func adjustSpool(id: String, by delta: Int, held: Int = 0) async throws -> Int? {
        guard let book = writableBook, book.exists else { return nil }
        let left = try await OffMain.run { try BookWriter(book: book).adjustSpool(spoolId: id, by: delta, held: held) }
        await refreshPendingCount()
        await deliverPending()
        return left
    }

    /// What the shop's computer says the spool holds now, `delta` added.
    func spoolWeightNow(id: String, by delta: Int, held: Int = 0) async throws -> Int {
        let shelf = try await get("/api/inventory", requiresPin: true, as: [InventorySpool].self)
        guard let spool = shelf.first(where: { $0.id == id }) else {
            throw CompanionBook.RecordGone(collection: "inventory")
        }
        return SpoolWeightEdit.adjusted(spool, by: delta, held: held)
    }

    /// File an expense, with an optional photographed receipt.
    ///
    /// Into the book when there is no receipt — see `BookWriter.addExpense`.
    /// A receipt is a file the desk stores and points at, so one with a photo
    /// still needs a desktop that serves `/api/expense`.
    func addExpense(_ draft: ExpenseDraft, form: String? = nil) async throws {
        // One read off a receipt's QR goes into the book whatever else it has:
        // its VAT and its identity are what the shop's tax return and the
        // duplicate check need, and `/api/expense` carries neither.
        if draft.receiptBase64 == nil || draft.receiptRef != nil,
           try await writeLocally({ try $0.addExpense(draft) }) { return }
        // With a receipt it goes to the computer, which checks it too; asked
        // here first when this phone holds the book, so a day in a filed
        // return is refused before the photo travels.
        guard let day = BookWriter.expenseDay(draft.date) else { throw BookWriter.dayRefusal(draft.date) }
        // Read off the main actor. A book that is there but cannot be read is
        // said, not skipped: the check would otherwise pass in silence.
        if let book, book.exists {
            let store: [String: JSONValue]
            do { store = try await OffMain.run { try book.read() } } catch {
                throw KhaytAPIError.server(L10n.tr("expense.check_unreadable"))
            }
            try BookWriter.refuseExpense(day: day, store: store)
        }
        let body = try Self.sortedEncoder.encode(draft)
        let (data, response) = try await request(
            path: "/api/expense", method: "POST", body: body, requiresPin: true,
            headers: idempotency(form: form, body: body)
        )
        // The native Mac serves no /api/expense yet: say so, and the sheet
        // keeps the draft (it closes only on success).
        if (response as? HTTPURLResponse)?.statusCode == 404 { throw KhaytAPIError.server(L10n.tr("expense.needs_mac")) }
        if let refused = Self.expenseRefusal(data, status: (response as? HTTPURLResponse)?.statusCode ?? 0) {
            throw refused
        }
        try ensureOK(data, response)
        forgetIdempotency(form: form)
    }

    /// The computer's 409 `expense_refused` (#3006), in this app's words: the
    /// day falls in a VAT return it has already filed, or its settings were
    /// reset after a load problem. Nothing was saved, and the sheet keeps the
    /// draft. The period is shown only when it looks like one (`2026-Q4`,
    /// `2026-11`, `2026`), never as whatever text came back.
    nonisolated static func expenseRefusal(_ data: Data, status: Int) -> KhaytAPIError? {
        guard status == 409, errorCode(data) == "expense_refused",
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        var reason = "", period: String?
        if case .string(let r)? = o["reason"] { reason = r }
        if case .string(let p)? = o["period"] { period = p }
        return expenseRefused(reason: reason, period: period)
    }

    /// A refusal's reason in this app's words: the computer's 409, or the
    /// phone's own check before it writes (`ExpenseRefusals.add`, the shared
    /// rule both apps run, held to `expense-refusal-vectors.json`).
    nonisolated static func expenseRefused(reason: String, period: String?) -> KhaytAPIError {
        switch reason {
        case "filed_period":
            if let period,
               period.range(of: #"^\d{4}(-(Q[1-4]|H[12]|\d{2}))?$"#, options: .regularExpression) != nil {
                return .server(L10n.format("expense.refused.filed_period", period))
            }
            return .server(L10n.tr("expense.refused.filed"))
        case "bad_date":
            return .server(L10n.tr("expense.refused.bad_date"))
        case "settings_lost", "no_settings":
            return .server(L10n.tr("expense.refused.settings"))
        default:
            return .server(L10n.tr("expense.refused.other"))
        }
    }

    /// Keep a receipt's seller as a supplier, in the book, and send it on like
    /// any other edit (see `BookWriter.addSupplier`). No desktop route takes
    /// this, so a phone that keeps no book cannot do it.
    func addSupplier(name: String, vatNumber: String) async throws {
        if !mayWriteBook {
            try await managerRoute("/api/suppliers", body: ["name": .string(name), "vatNumber": .string(vatNumber)],
                                   form: "supplier")
            return
        }
        guard try await writeLocally({ try $0.addSupplier(name: name, vatNumber: vatNumber) }) else {
            throw BookWriter.Refusal.recordHasNoId
        }
    }

    /**
     * Record a failed print where it happened.
     *
     * A phone that keeps the book and takes filament off a spool sends it to
     * the Mac when the Mac answers (`wasteOnMac`): the Mac takes the grams off
     * its own figure and the phone pulls, so two phones never send whole-spool
     * weights over each other (Fable on #3433, M3). Into the book otherwise,
     * deduction and all, and sent on like any edit — see `BookWriter.logWaste`.
     * Over the wire for a phone without the book, where the desktop stamps the
     * SHOP'S calendar day, so the phone sends none.
     */
    func logWaste(_ entry: WasteEntry, form: String? = nil) async throws {
        if let book = writableBook, book.exists, macTakesMoves, entry.deduct, entry.weight > 0,
           try await wasteOnMac(entry, form: form, book: book) {
            return
        }
        // A send whose answer never came is not ALSO written here: that would
        // be the second deduction. Its retry goes to the Mac with the same key.
        if let form, unconfirmedWaste.contains(form) { throw WasteUnconfirmed() }
        if try await writeLocally({ try $0.logWaste(entry) }) { return }
        let body = try Self.sortedEncoder.encode(entry)
        let (data, response) = try await request(
            path: "/api/waste", method: "POST", body: body, requiresPin: true,
            headers: idempotency(form: form, body: body)
        )
        try ensureOK(data, response)
        forgetIdempotency(form: form)
    }

    /// Into the book when this phone keeps one: the removal leaves a tombstone
    /// that carries it home — see `BookWriter.deleteSpool`. The native Mac
    /// serves no `DELETE /api/inventory`, so for a shop on it this is the only
    /// way a spool deleted here is deleted at all.
    func deleteSpool(id: String) async throws {
        if try await writeLocally({ try $0.deleteSpool(id: id) }) { return }
        let encodedId = try encodeOrderIdForPath(id)
        let (data, response) = try await request(
            path: "/api/inventory/\(encodedId)", method: "DELETE", body: nil, requiresPin: true
        )
        try ensureOK(data, response)
    }

    func updateWaitingStatus(id: String, status: String, reminderDate: String? = nil) async throws {
        if try await writeLocally({ try $0.setWaitingStatus(id: id, to: status, reminderDate: reminderDate) }) { return }
        let encodedId = try encodeOrderIdForPath(id)
        var fields = ["status": status]
        if let reminderDate { fields["reminderDate"] = reminderDate }
        let body = try JSONEncoder().encode(fields)
        let (data, response) = try await request(
            path: "/api/waiting-list/\(encodedId)", method: "PATCH", body: body, requiresPin: true
        )
        try ensureOK(data, response)
    }

    /// "Take it": a walk-in becomes a pending job, and the request leaves the
    /// waiting list as `converted` — the desktop's own two writes.
    ///
    /// Only from the book. The LAN endpoint accepts `active`, `reminded` and
    /// `declined`, not `converted`, so without a book the phone could make the
    /// order but not say where the request went; a request left sitting there
    /// would be taken twice.
    ///
    /// Once only. The job and the request's conversion are written together,
    /// with nothing awaited between them, and only then sent on. It used to
    /// create the job, wait a whole round to the Mac, and convert after: the
    /// request still read as waiting all that time, so a reload offered Take
    /// again and a second tap made a second job (the Mac's double "take a
    /// job", Nov 30). A request no longer waiting in the book is refused.
    func takeWaiting(_ item: WaitingListItem) async throws {
        if !mayWriteBook {
            // One write on the Mac: the job and the request leaving the list;
            // a request already taken is 409 `already` (`waitingTake`).
            try await managerRoute("/api/waiting-list/\(Self.routeSegment(item.id))/take", form: "take:\(item.id)",
                                   already: L10n.tr("intake.take.already"))
            return
        }
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("intake.take.needs_book")) }
        var draft = NewOrderDraft()
        draft.project = item.displayTitle
        draft.client = item.clientName ?? ""
        draft.material = item.material ?? ""
        if let est = item.estValue, est > 0 { draft.price = String(est) }
        guard !draft.project.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KhaytAPIError.server(L10n.tr("error.project_required"))
        }
        let machines = (try? await reader.machines()) ?? []
        // One write, checked inside it, and off the main actor: a large book
        // froze the screen, and two writes could leave a job whose request
        // still read as waiting (review Dec 2, L12).
        let writer = BookWriter(book: book), id = item.id, order = draft, owner = invoiceNumberOwner
        do {
            _ = try await OffMain.run { try writer.takeWaiting(id: id, draft: order, machines: machines, owner: owner) }
        } catch BookWriter.Refusal.notWaiting {
            throw KhaytAPIError.server(L10n.tr("intake.take.already"))
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// Whether a request is still on the book's waiting list. Taking or
    /// declining one moves it to `waitingListHistory`.
    nonisolated static func stillWaiting(_ id: String, in store: [String: JSONValue]) -> Bool {
        guard case .array(let rows)? = store["waitingList"] else { return false }
        return rows.contains { if case .object(let o) = $0 { return o["id"] == .string(id) } else { return false } }
    }

    /// Mark a finished job as sent: `shippedAt`, by the shop's own
    /// `KhaytOrderStatus.markShipped`, which leaves the status `completed` and
    /// refuses a job that is not finished or has already arrived.
    ///
    /// From the book only. No LAN route takes this, and a rule this phone
    /// cannot run is a move it does not make.
    func markShipped(orderId: String, now: Date = Date()) async throws {
        if !mayWriteBook {
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/shipped", form: "shipped:\(orderId)")
            return
        }
        guard let book, book.exists, let reader else {
            throw KhaytAPIError.server(L10n.tr("alert.print.needs_book"))
        }
        let engine = try await reader.sharedEngine()
        try await stampOverWhatWasRead(BookEdit(.markShipped, orderId), orderId: orderId, book: book,
                                       field: "shippedAt", refusal: "alert.print.not_shippable",
                                       alreadyDone: { _ in false }) { order in
            let out = try await engine.markShipped(order: order, now: now)
            guard out.ok, case .object(let shipped)? = out.order else { return nil }
            return shipped
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// The fields a hand-over rule reads and writes: a record changed in any
    /// of them since it was read is not written over (follow-up 4 of the
    /// #3404 review).
    nonisolated static let handoverFields = ["status", "shippedAt", "deliveredAt", "statusHistory"]

    /// Read the job, run `rule` on it, and write `field` plus `statusHistory`
    /// only over the record AS IT WAS READ — a compare-and-swap. Between the
    /// read and the write a pull or another edit can land; written blind,
    /// the rule's history (computed from the old one) would erase a line the
    /// other edit added, or stamp a job that moved meanwhile. A record that
    /// changed is read again and the rule run again, three times at most.
    ///
    /// `alreadyDone` says, on the record read, that there is nothing to do.
    /// `rule` returns the record it would make, or nil when it refuses.
    func stampOverWhatWasRead(_ edit: BookEdit, orderId: String, book: CompanionBook,
                              field: String, refusal: String,
                              alreadyDone: ([String: JSONValue]) -> Bool,
                              rule: (JSONValue) async throws -> [String: JSONValue]?) async throws {
        for _ in 0..<Self.stampTries {
            guard case .array(let rows)? = try book.read()["printLog"],
                  case .object(let read)? = rows.first(where: {
                      if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                      return false
                  }) else {
                throw KhaytAPIError.server(L10n.tr("alert.print.no_order"))
            }
            if alreadyDone(read) { return }
            guard let made = try await rule(.object(read)) else {
                throw KhaytAPIError.server(L10n.tr(refusal))
            }
            var raced = false
            try book.updateRecord(edit, collection: "printLog", id: orderId) { record in
                guard Self.handoverFields.allSatisfy({ record[$0] == read[$0] }) else { raced = true; return }
                record[field] = made[field]
                if let history = made["statusHistory"] { record["statusHistory"] = history }
            }
            if !raced { return }
        }
        throw KhaytAPIError.server(L10n.tr(refusal))
    }

    nonisolated static let stampTries = 3

    /// Hand a finished job over: `deliveredAt`, by the shop's own
    /// `KhaytOrderStatus.markDelivered` (`engine.markDelivered`), which leaves
    /// the status `completed` and refuses a job that is not finished. The
    /// stage track then rings Delivered (J11, Figma 497:368).
    ///
    /// From the book only (`mayMarkDelivered`): no LAN route takes it yet.
    func markDelivered(orderId: String, now: Date = Date()) async throws {
        // J11 B2: without the book, by the keyed route when the Mac lists it.
        // "Already delivered" is the Mac's 200 `unchanged`: nothing to say.
        if !holdsWritableBook, macCan.contains(RouteGrant.markDelivered) {
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/delivered", form: "delivered:\(orderId)",
                                   notFound: L10n.tr("route.order_gone"), signedReply: true,
                                   landed: { [weak self] in self?.deliveredInBook(orderId) == true })
            return
        }
        guard mayMarkDelivered, let book, let reader else {
            throw KhaytAPIError.server(L10n.tr("alert.print.needs_book"))
        }
        let engine = try await reader.sharedEngine()
        // Written only over the job the rule read (`stampOverWhatWasRead`):
        // one that moved since (another phone, a pull) is read again, and a
        // job no longer finished is refused by the rule itself.
        try await stampOverWhatWasRead(BookEdit(.markDelivered, orderId), orderId: orderId, book: book,
                                       field: "deliveredAt", refusal: "job.handover.refused",
                                       alreadyDone: { o in
            // Already handed over: a second tap writes nothing (the rule would
            // stamp it again, moving the day it was delivered).
            if case .string(let at)? = o["deliveredAt"], !at.isEmpty { return true }
            return false
        }) { order in
            let out = try await engine.markDelivered(order: order, now: now)
            guard out.ok, case .object(let delivered)? = out.order else { return nil }
            return delivered
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// What the Edit sheet starts from: the job's due day, priority level and
    /// price, as the shared rule reads them. Nil without a book, or for a
    /// cancelled job.
    struct OrderEditState: Equatable {
        var dueDate: String?
        var priorityLevel: String
        var price: Double
        /// The decimal places this job's money is written in (KWD has three).
        var places = 2
        /// Nobody has set its price (`PriceToSet`): the box opens empty, and
        /// whatever is typed is sent, 0 included.
        var priceToSet = false
    }

    func editState(orderId: String) async -> OrderEditState? {
        guard let book, book.exists, let reader, let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              let row = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let o) = row, o["status"] != .string("cancelled"),
              let engine = try? await reader.sharedEngine() else { return nil }
        var due: String?
        if case .string(let d)? = o["dueDate"], !d.isEmpty { due = String(d.prefix(10)) }
        var price = 0.0
        if case .number(let n)? = o["price"] { price = n }
        let level = (try? await engine.priority(of: row)) ?? "normal"
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        return OrderEditState(dueDate: due, priorityLevel: level, price: price,
                              places: BookWriter.moneyPlaces(order: o, settings: settings, clients: clients),
                              priceToSet: PriceToSet.isNeeded(o))
    }

    /// An edit to a job — `lib/order-edit.js` `applyJobEdit` through
    /// KhaytCore, the rule the Mac's job sheet runs: only the fields named,
    /// the edit written down in the job's history, and a typed price below
    /// what was paid refused (`BookWriter.JobEditRefused`). Returns whether
    /// anything changed.
    @discardableResult
    func editOrder(orderId: String, fields: [String: JSONValue], priceSeenOk: Bool = false,
                   now: Date = Date()) async throws -> Bool {
        // No role-checked route takes this yet (PATCH /api/orders is status
        // and machine only): a manager's phone says it is the owner's (#2914 D1).
        try requireBookWrite()
        guard let book, book.exists, let reader else {
            throw KhaytAPIError.server(L10n.tr("alert.print.needs_book"))
        }
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"],
              let row = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let before) = row else {
            throw KhaytAPIError.server(L10n.tr("alert.print.no_order"))
        }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        // The job's customer is read from these: a quote they were messaged
        // about is not a draft (`quoteIsDraft`, #2528).
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        // The shared edit (`applyJobEdit`), all or nothing: a typed price
        // below what was paid is REFUSED with its reason, never settled by
        // capping what was paid, and nothing is written.
        let edited = try await reader.sharedEngine().applyJobEdit(
            order: row, fields: fields, clients: clients, settings: settings, priceSeenOk: priceSeenOk, now: now,
            editId: BookWriter.lanId("edit", now: now), priceId: BookWriter.lanId("price", now: now))
        guard edited.ok else { throw BookWriter.JobEditRefused(reason: edited.reason, step: edited.step) }
        guard edited.changed, case .object(let after) = edited.order else { return false }
        try book.updateRecord(BookEdit(.editJob, orderId), collection: "printLog", id: orderId) { record in
            for (key, value) in after where before[key] != value { record[key] = value }
            for key in before.keys where after[key] == nil { record[key] = nil }
        }
        await refreshPendingCount()
        await deliverPending()
        return true
    }

    // MARK: - Printer care

    /// Each machine's care tasks and the parts to buy, from this phone's book
    /// (`CareBook`). Nil with no book: care is never asked of the desktop.
    /// Read and worked out off the main actor (`OffMain`): the whole book and
    /// its baseline are decoded for it.
    func printerCare(now: Date = Date()) async -> CareBook? {
        guard let book, book.exists else { return nil }
        return try? await OffMain.run { () -> CareBook? in
            guard let store = try? book.read() else { return nil }
            return CareBook(store: store, baseline: book.baseline(), scope: book.scope(), now: now)
        }
    }

    // MARK: - Shopping list and a print's energy

    /// Every filament at or under its reorder point, by supplier, from this
    /// phone's book (`ShopShoppingList`). Nil with no book: the list needs the
    /// suppliers, which only the book carries.
    func shoppingList(shopName: String) -> ShopShoppingList? {
        guard let book, book.exists, let store = try? book.read() else { return nil }
        return ShopShoppingList(store: store, shopName: shopName)
    }

    /// The shared rule's answer for one job (`lib/order-next-step.js`), from
    /// this phone's book. Nil with no book.
    ///
    /// The rule runs over the job itself plus every job in a working stage —
    /// not the whole book. Its gate reads other jobs only to count a WIP
    /// column (`order-status.wouldExceedWipLimit`, jobs IN that stage) and
    /// reads assembly from the job alone, so this gives the whole book's
    /// answer at a fraction of the cost (`JobStepsParityTests` proves it on
    /// the sample book). Late comes from the attention rule's own list, as
    /// the dashboard counts it.
    func nextSteps(orderId: String, now: Date = Date()) async -> KhaytEngine.NextSteps? {
        guard let book, book.exists, let reader, let store = try? book.read(),
              let engine = try? await reader.sharedEngine() else { return nil }
        let all = JSRead.rows(store, "printLog")
        guard let order = all.first(where: { if case .object(let o) = $0 { return o["id"] == .string(orderId) }; return false })
        else { return nil }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        let working: Set<String> = ["pending", "printing", "post", "qc", "on_hold"]
        let orders = [order] + all.filter {
            guard case .object(let o) = $0, o["id"] != .string(orderId), case .string(let st)? = o["status"] else { return false }
            return working.contains(st)
        }
        let late = (try? await engine.lateOrders(all, machines: JSRead.rows(store, "machines"), settings: settings, now: now)) ?? []
        let answer = try? await engine.orderNextSteps(orders, settings: settings,
                                                lateIds: late.contains(orderId) ? [orderId] : [], canWrite: canWrite)
        return answer?[orderId]
    }

    /// The share sheet for a quote's link closed. A share it reports done (a
    /// send, or Copy Link) stamps the quote as sent; a cancelled one does
    /// nothing. Returns whether it stamped.
    @discardableResult
    func quoteShareEnded(orderId: String, completed: Bool, now: Date = Date()) async throws -> Bool {
        guard JobSteps.shareCounts(completed: completed) else { return false }
        try await markQuoteShared(orderId: orderId, now: now)
        return true
    }

    /// The quote was shared from this phone (its customer link sent or
    /// copied): `quoteSharedAt` stamped in the book, then sent on. The shared
    /// rule then leads with Take job.
    func markQuoteShared(orderId: String, now: Date = Date()) async throws {
        if !mayWriteBook {
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/shared", form: "shared:\(orderId)")
            return
        }
        guard let book, book.exists else { throw KhaytAPIError.server(L10n.tr("quote.needs_book")) }
        try await BookWriter(book: book).markQuoteShared(orderId: orderId, now: now)
        await refreshPendingCount()
        await deliverPending()
    }

    /// What a job's print drew from a metering plug, when one measured enough
    /// of it (`JobEnergy`). Nil otherwise, and with no book.
    func jobEnergy(orderId: String) -> JobEnergy? {
        guard let book, book.exists, let store = try? book.read() else { return nil }
        return JobEnergy.of(store: store, orderId: orderId)
    }

    /// A care task done, in the book (`BookWriter.markCareTaskDone`), then sent on.
    func markCareTaskDone(taskId: String, now: Date = Date()) async throws {
        if !mayWriteBook {
            try await managerRoute("/api/machines/care/\(Self.routeSegment(taskId))/done", form: "care:\(taskId)")
            return
        }
        guard let book, book.exists else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        try BookWriter(book: book).markCareTaskDone(taskId: taskId, now: now)
        await refreshPendingCount()
        await deliverPending()
    }

    /// A care task inspected and not needed yet (`BookWriter.deferCareTask`), then sent on.
    func deferCareTask(taskId: String, now: Date = Date()) async throws {
        if !mayWriteBook {
            try await managerRoute("/api/machines/care/\(Self.routeSegment(taskId))/defer", form: "care:\(taskId)")
            return
        }
        guard let book, book.exists else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        try BookWriter(book: book).deferCareTask(taskId: taskId, now: now)
        await refreshPendingCount()
        await deliverPending()
    }

    /// The carriers to ship a job with — the Mac's Ship sheet list (Manual
    /// last, always there) — or nil when the job is not one to ship now:
    /// unfinished, already sent or already delivered.
    func shipChoices(orderId: String) async -> [KhaytEngine.CarrierChoice]? {
        guard let book, book.exists, let reader, let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              case .object(let o)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }),
              o["status"] == .string("completed"),
              o["deliveredAt"] == nil || o["deliveredAt"] == .null,
              o["shippedAt"] == nil || o["shippedAt"] == .null else { return nil }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        return try? await reader.sharedEngine().carriersToShipWith(settings: .object(settings))
    }

    /// Hand a finished job to a carrier, with the number off the courier's
    /// receipt — `lib/shipment.js`'s `create`, as the Mac's `Shop.ship` does —
    /// so the customer's page has something to follow.
    func ship(orderId: String, carrier: String, service: String?, tracking: String, now: Date = Date()) async throws {
        if !mayWriteBook {
            var body: [String: JSONValue] = ["carrier": .string(carrier), "tracking": .string(tracking)]
            if let service, !service.isEmpty { body["service"] = .string(service) }
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/ship", body: body, form: "ship:\(orderId)")
            return
        }
        guard let book, book.exists, let reader else {
            throw KhaytAPIError.server(L10n.tr("alert.print.needs_book"))
        }
        guard case .array(let rows)? = try book.read()["printLog"],
              let row = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }), case .object(let before) = row else {
            throw KhaytAPIError.server(L10n.tr("alert.print.no_order"))
        }
        guard before["status"] == .string("completed"),
              before["deliveredAt"] == nil || before["deliveredAt"] == .null else {
            throw KhaytAPIError.server(L10n.tr("alert.print.not_shippable"))
        }
        let shipped = try await reader.sharedEngine().shipmentCreate(order: row, carrier: carrier, service: service,
                                                                      trackingNumber: tracking, at: now)
        guard case .object(let after) = shipped else { throw KhaytAPIError.server(L10n.tr("alert.print.not_shippable")) }
        try book.updateRecord(BookEdit(.ship, orderId), collection: "printLog", id: orderId) { record in
            for (key, value) in after where before[key] != value { record[key] = value }
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// Where an order stands for money, by the shop's own `cashDue`. Nil
    /// without a book, for a voided or free job, or one this phone lacks.
    func paymentState(orderId: String) async -> BookWriter.PaymentState? {
        guard let book, book.exists, let reader,
              let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              case .object(let order)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { return nil }
        // One read: the job, the shop's settings and its customers from the
        // same copy of the book.
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        // The customer's currency (lib orderCurrency) decides the job's
        // digits, as the Mac's cashDue passes them.
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        guard let engine = try? await reader.sharedEngine(),
              let due = try? await engine.cashDue(order: .object(order), settings: settings,
                                                  orders: rows, clients: clients) else { return nil }
        guard var state = BookWriter.paymentState(order: order, gross: due.gross, cash: due.cash, cap: due.cap,
                                       places: BookWriter.moneyPlaces(order: order, settings: settings, clients: clients),
                                       status: due.status, aboveBill: due.aboveBill,
                                       question: .of(due.ask, aboveNow: due.aboveNow, owedBack: due.owedBack),
                                       owedBack: due.owedBack) else { return nil }
        // Red Owing is money past its PAYMENT date, the Mac's Today count's
        // rule, on the shop's own day: not the job's delivery date (#3329).
        let today = Calendar.book.dayString(Date())
        state.pastPaymentDate = BookWriter.pastPaymentDate(order: order, owed: state.owed, settings: settings,
                                                           clients: clients, today: today)
        if state.pastPaymentDate {
            state.daysPastPayment = BookWriter.daysPastPayment(order: order, clients: clients, today: today)
        }
        // C1: the tax inside the Total, as the invoice states it.
        if let profile = try? await engine.taxProfile(settings: settings), profile.isRegistered,
           let summary = try? await engine.invoiceSummary(order: .object(order), settings: settings),
           summary.taxTotal > 0 {
            state.vat = summary.taxTotal
            state.vatLabel = BookWriter.vatLabel(name: profile.name, percent: profile.totalPercent)
        }
        return state
    }

    /// The margin a job was priced at (`lib/order-edit.js marginOf`), from
    /// this phone's book. Nil with no book or no such job; a `JobMargin`
    /// whose `percent` is nil when the rule cannot say (a typed price, no
    /// parts, another currency), which the money card shows as "—".
    func jobMargin(orderId: String) async -> BookWriter.JobMargin? {
        guard let book, book.exists, let reader,
              case .array(let rows)? = try? book.read()["printLog"],
              let row = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }),
              let engine = try? await reader.sharedEngine() else { return nil }
        // Not `try?`: it would fold "the rule cannot say" into "no answer".
        do { return BookWriter.JobMargin(percent: try await engine.marginOf(row)) } catch { return nil }
    }

    /// The job's markup as Edit job offers it (Mac #2494): the percentage
    /// `marginOf` reads, and whether the customer has seen the price
    /// (`partsLock.askPrice`, asked before it moves). Nil where the rule would
    /// not take a new one, so the sheet shows no field: no book, a typed
    /// price or another currency (`marginOf` is nil), or parts that may no
    /// longer change (finished, deducted, cancelled, the invoice gone).
    struct MarkupState: Equatable {
        let percent: Double
        let askPrice: Bool

        /// As the box shows it to be edited: "25", "12.5", "33.33".
        var typed: String {
            let r = (percent * 100).rounded() / 100
            if r == r.rounded(), abs(r) < 1e15 { return String(Int(r)) }
            return String(format: "%g", locale: Locale(identifier: "en_US_POSIX"), r)
        }
    }

    func markupState(orderId: String) async -> MarkupState? {
        guard let (row, _, clients) = bookOrder(orderId), let reader,
              let engine = try? await reader.sharedEngine(),
              // With the book's customers, so "asked first" matches the save
              // (a quote its customer was messaged about is not a draft).
              let lock = try? await engine.partsLock(row, clients: clients), lock.edit, !lock.nameOnly else { return nil }
        guard let pct = (try? await engine.marginOf(row)) ?? nil, pct.isFinite else { return nil }
        return MarkupState(percent: pct, askPrice: lock.askPrice)
    }

    /// What an edit would come to, without writing it: the same rule
    /// (`applyJobEdit`) on a copy, so Edit job can show the new total a
    /// markup makes before it is saved. As if the price question were
    /// answered yes — it is asked on Save. Throws the rule's refusal.
    func previewJobEdit(orderId: String, fields: [String: JSONValue], now: Date = Date()) async throws -> Double? {
        guard let (row, settings, clients) = bookOrder(orderId), let reader else { return nil }
        let r = try await reader.sharedEngine().applyJobEdit(
            order: row, fields: fields, clients: clients, settings: settings, priceSeenOk: true, now: now,
            editId: "preview", priceId: "preview")
        guard r.ok else { throw BookWriter.JobEditRefused(reason: r.reason, step: r.step) }
        guard case .object(let o) = r.order, case .number(let price)? = o["price"] else { return nil }
        return price
    }

    /// A job's row in this phone's book, the book's settings, and its
    /// customers (the shared rule reads the job's customer from them: a quote
    /// whose customer was messaged about it is not a draft, #2528).
    private func bookOrder(_ orderId: String) -> (JSONValue, [String: JSONValue], [JSONValue])? {
        guard let book, book.exists, let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              let row = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { return nil }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        return (row, settings, clients)
    }

    /// The models behind a job that may not be sold today (`LibraryCopy.saleProblems`).
    /// Empty without a book: unknown is not no.
    func saleProblems(orderId: String, now: Date = Date()) async -> [ModelLicence.SaleProblem] {
        guard let book else { return [] }
        return await LibraryCopy.saleProblems(orderId: orderId, book: book, now: now)
    }

    /// Record a payment — into the book on the owner's phone, by the shop's
    /// rule (`BookWriter.recordPayment`). `totalPaid` is the job's new total.
    /// A manager's phone records the money RECEIVED instead
    /// (`recordPaymentReceived`): it cannot write the book.
    func recordPayment(orderId: String, totalPaid: Double, method: String) async throws {
        _ = try await recordPayment(orderId: orderId, totalPaid: totalPaid, method: method, sheetKey: nil, answer: nil)
    }

    /// The owner's Record payment sheet (item 80 B): `sheetKey` lets the rule
    /// ASK about a price cut below what was paid (`.asked`, nothing written);
    /// the sheet saves again with the shop's `answer`.
    func recordPayment(orderId: String, totalPaid: Double, method: String, sheetKey: String?,
                       answer: KhaytEngine.PriceCutAnswer?) async throws -> BookWriter.PaymentOutcome {
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        let outcome = try await recordingMoney(orderId) {
            try await BookWriter(book: book).recordPayment(orderId: orderId, totalPaid: totalPaid, method: method,
                                                           engine: try await reader.sharedEngine(), sheetKey: sheetKey, answer: answer)
        }
        if case .asked = outcome { return outcome }   // nothing written, nothing to send
        await refreshPendingCount()
        await deliverPending()
        return outcome
    }

    /// "This payment" on the owner's sheet (Dec 13): the money in hand today,
    /// added to what the book holds at Save (`BookWriter.recordThisPayment`).
    func recordThisPayment(orderId: String, thisPayment: Double, shown: BookWriter.PaymentState, method: String,
                           sheetKey: String, answer: KhaytEngine.PriceCutAnswer?) async throws -> BookWriter.PaymentOutcome {
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        let outcome = try await recordingMoney(orderId) {
            try await BookWriter(book: book).recordThisPayment(orderId: orderId, thisPayment: thisPayment, shown: shown,
                                                               method: method, engine: try await reader.sharedEngine(), sheetKey: sheetKey,
                                                               answer: answer)
        }
        if case .asked = outcome { return outcome }   // nothing written, nothing to send
        await refreshPendingCount()
        await deliverPending()
        return outcome
    }

    /// The price-cut question for the sheet to open on, never written
    /// (`BookWriter.priceCutQuestion`).
    func priceCutQuestion(orderId: String, shown: BookWriter.PaymentState, method: String,
                          sheetKey: String) async throws -> BookWriter.PriceCutQuestion? {
        guard let book, book.exists, let reader else { return nil }
        return try await BookWriter(book: book).priceCutQuestion(orderId: orderId, shown: shown, method: method,
                                                                 engine: try await reader.sharedEngine(),
                                                                 sheetKey: sheetKey)
    }

    /// The money card's answer to a cut made on this phone
    /// (`BookWriter.answerPriceCut`): asked on `fresh`, written only as the answer.
    func answerPriceCut(orderId: String, fresh: BookWriter.PaymentState, shown: Double,
                        choice: KhaytEngine.PriceCutAnswer.Choice,
                        sheetKey: String) async throws -> BookWriter.PaymentOutcome? {
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        let outcome = try await recordingMoney(orderId) {
            // The job's own method is kept (MED 2); cash only without one.
            try await BookWriter(book: book).answerPriceCut(orderId: orderId, fresh: fresh, shown: shown, choice: choice,
                                                            method: "cash", engine: try await reader.sharedEngine(), sheetKey: sheetKey)
        }
        guard outcome != nil else { return nil }   // no question: nothing written
        await refreshPendingCount()
        await deliverPending()
        return outcome
    }

    #if DEBUG
    /// Screenshots only (`-KhaytThisPayment`, the sample shop): the job paid `paid`.
    func debugSetPaid(orderId: String, paid: Double) async throws {
        guard settings.isSampleShop, let book else { return }
        try book.updateRecord(BookEdit(.sampleShop, orderId), collection: "printLog", id: orderId) { job in
            job["paidAmount"] = .number(paid); job["paidGross"] = .bool(true)
            job["paymentMethod"] = .string("cash"); job["paidAt"] = .string("2026-12-01")
            job["paymentStatus"] = .string("partial")
        }
    }

    /// Screenshots only (`-KhaytPriceCut`, the sample shop): the job paid
    /// `by` above `price`, as after a price cut.
    func debugPayAbovePrice(orderId: String, by: Double, price: Double) async throws {
        guard settings.isSampleShop, let book else { return }
        try book.updateRecord(BookEdit(.sampleShop, orderId), collection: "printLog", id: orderId) { job in
            job["paidAmount"] = .number(price + by); job["paidGross"] = .bool(true)
            job["paymentMethod"] = .string("cash"); job["paidAt"] = .string("2026-12-01")
            job["paymentStatus"] = .string("paid")
        }
    }
    #endif

    /// Answer the question a price cut from another device left on a job
    /// (#120, item 105): "keep", or "refund" recorded by `method`. The owner's
    /// phone only; lib's `answerAboveBill` decides everything.
    func answerAboveBill(orderId: String, answer: String, method: String? = nil,
                         shown: (key: String, amount: Double)) async throws {
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        // A refused answer may still have written (the question asked again,
        // the job settled): sent either way, never left for the next sync.
        do {
            try await recordingMoney(orderId) {
                try await BookWriter(book: book).answerAboveBill(orderId: orderId, answer: answer, method: method,
                                                                 shown: shown, engine: try await reader.sharedEngine(),
                                                                 settles: settlesAboveBillHere)
            }
        } catch {
            await refreshPendingCount()
            await deliverPending()
            throw error
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// The pull's gate for a settle done on this phone (`settlesAboveBill`):
    /// with a cloud session, its rule; a phone paired only on the LAN that
    /// writes the book sends the settle to the Mac with its other edits.
    var settlesAboveBillHere: Bool { cloud.map { settlesAboveBill($0) } ?? mayWriteBook }

    /// Record a refund the shop has made of money a job keeps owed back. The
    /// owner's phone only: it is written to the book like a payment.
    func recordRefund(orderId: String, amount: Double, method: String) async throws {
        try requireBookWrite()
        guard let book, book.exists, let reader else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        try await recordingMoney(orderId) {
            try await BookWriter(book: book).recordRefund(orderId: orderId, amount: amount, method: method, engine: try await reader.sharedEngine())
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// What a job keeps owed back to its customer now (lib `owedBackOf`,
    /// through `carryFacts`: net of refunds and carries). 0 with no book.
    func owedBack(orderId: String) async -> Double {
        guard let book, book.exists, let reader, let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              let engine = try? await reader.sharedEngine() else { return 0 }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        let mine = rows.filter {
            if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
            return false
        }
        guard !mine.isEmpty else { return 0 }
        // The whole book: what is owed back nets the carries other jobs point at.
        let facts = try? await engine.carryFacts(rows, settings: settings, clients: clients)
        return max(0, facts?[orderId]?.owedBack ?? 0)
    }

    /// A manager's payment: `POST /api/orders/:id/payment {amount, method}`,
    /// the money received NOW, added on the Mac to what its live book holds
    /// (#2941 D2). Never a total worked out from this phone's copy: two
    /// phones holding stale copies would each overwrite the other's.
    func recordPaymentReceived(orderId: String, amount: Double, method: String,
                               currency: String? = nil) async throws {
        // On lib's thousandths grid, not cents (#3509): the Mac keeps the money
        // to the job currency's own places, so a KWD job owing 10.345 takes
        // 10.345 (cents sent 10.35, a fils over). The Mac rounds the rest.
        let cents = (amount * 1000).rounded() / 1000
        guard cents > 0 else { throw KhaytAPIError.server(L10n.tr("pay.positive_only")) }
        // What this phone saw paid before it sent: "Check" reads a landing by it.
        let paidBefore = await paymentState(orderId: orderId)?.paid ?? 0
        // And the audit lines it already knows of: "Check" looks for a new one.
        let seen = Self.paymentAudit(orderId: orderId, in: try? book?.read()).compactMap { line -> String? in
            if case .string(let id)? = line["id"] { return id }
            return nil
        }
        try await managerRoute("/api/orders/\(Self.routeSegment(orderId))/payment",
                               body: ["amount": .number(cents), "method": .string(method)],
                               form: "pay:\(orderId)", currency: currency,
                               payment: (cents, method, paidBefore, seen))
    }

    // MARK: - Printer cameras

    /// A machine's still camera, as the phone can show it.
    struct CameraSource: Equatable {
        let url: URL
        let rotate: Int
        let flipH: Bool
        let flipV: Bool
    }

    enum CameraAnswer: Equatable {
        /// No camera set up for this machine.
        case none
        case available(CameraSource)
        /// Set up, but not something this phone can show; the sentence says why.
        case refused(String)
    }

    /// A machine's camera, decided by `lib/webcam.js` — the same rules the
    /// desktops' snapshot proxy runs: the SNAPSHOT url only (a stream never
    /// ends), and only from the printer's own host or a LAN address
    /// (`assertWebcamHostAllowed`). The phone fetches it itself, on the shop's
    /// Wi-Fi; it is not a proxy, so it adds no reach the shop did not set up.
    ///
    /// A camera that needs the printer's key (OctoPrint, PrusaLink, Bambu) is
    /// refused here: the phone's copy of the book carries credentials MASKED,
    /// and the key stays on the Mac. Moonraker's camera needs none.
    func camera(machineId: String) async -> CameraAnswer {
        guard let book, let reader, case .array(let rows)? = try? book.read()["machines"],
              case .object(let machine)? = rows.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(machineId) { return true }
                  return false
              }), let engine = try? await reader.sharedEngine() else { return .none }
        let json = { (v: JSONValue) -> String in
            (try? String(decoding: JSONEncoder().encode(v), as: UTF8.self)) ?? "null"
        }
        let m = json(.object(machine))
        guard let urlText = try? await engine.raw("KhaytWebcam.snapshotUrlFor(\(m))", as: String.self),
              !urlText.isEmpty else { return .none }
        if urlText.lowercased().hasPrefix("rtsp:") { return .refused(L10n.tr("camera.rtsp")) }
        struct Allowed: Decodable { let ok: Bool; let reason: String? }
        let api = json(machine["printerApi"] ?? .null)
        guard let allowed = try? await engine.raw("KhaytWebcam.assertWebcamHostAllowed(\(json(.string(urlText))), \(api))",
                                                  as: Allowed.self), allowed.ok,
              let url = URL(string: urlText) else { return .refused(L10n.tr("camera.refused")) }
        if case .object(let p)? = machine["printerApi"], case .string(let t)? = p["type"],
           ["octoprint", "prusalink", "bambu"].contains(t.lowercased()) {
            return .refused(L10n.tr("camera.needs_key"))
        }
        var w: [String: JSONValue] = [:]
        if case .object(let o)? = machine["webcam"] { w = o }
        func int(_ k: String) -> Int { if case .number(let n)? = w[k] { return Int(held: n) }; return 0 }
        func bool(_ k: String) -> Bool { w[k] == .bool(true) }
        return .available(CameraSource(url: url, rotate: int("rotate"), flipH: bool("flipH"), flipV: bool("flipV")))
    }

    /// What the Mac said to "keep this camera awake" (`POST
    /// /api/machines/{id}/camera/awake`, agreed with the Mac lane Dec 18).
    /// A Snapmaker U1 rewrites its still only while a Snapmaker client holds
    /// `camera.start_monitor`, a call its socket takes beside firmware
    /// upgrades: the Mac makes it, never the phone. One lease per machine,
    /// 90 s, renewed while the page is open; never a stop.
    enum CameraAwake: Equatable, Sendable {
        /// Held awake for the next 90 s.
        case kept
        /// The Mac tried and the printer did not answer: ask again later.
        case unreachable
        /// Not a camera that needs waking: stop asking for this page.
        case notNeeded
        /// An older Mac, the desktop, an unknown machine, or a role that may
        /// not: stop asking for this page.
        case unsupported
        /// No answer at all (off the Wi-Fi, the Mac not at its address, or
        /// a move not yet proven): ask again later.
        case unanswered
        /// This phone cannot sign a call to the Mac at all: the sample shop,
        /// no address, or no device key from this Mac (paired by PIN only).
        /// Nothing on the page changes that, so stop asking for this page.
        case cannotSign(String)

        /// Worth asking again on the next round.
        var asksAgain: Bool { self == .kept || self == .unreachable || self == .unanswered }

        /// For the log and `lastCameraAwake`.
        var word: String {
            switch self {
            case .kept: "kept"
            case .unreachable: "printer-unreachable"
            case .notNeeded: "not-needed"
            case .unsupported: "unsupported"
            case .unanswered: "unanswered"
            case .cannotSign(let why): "cannot-sign:" + why
            }
        }
    }

    /// The last awake call: when, to which address, what came of it, and
    /// for a call that never got an answer, why (a URLError code, or the
    /// status of an answer that was not one). Before this, a call that never
    /// reached the Mac was asked again every 45 s and said nothing anywhere
    /// (Big U1 test, Dec 19).
    struct CameraAwakeNote: Equatable, Sendable {
        let at: Date
        let address: String
        let result: CameraAwake
        let detail: String

        /// This phone can't wake the Mac's camera until it is paired again:
        /// no device key from this Mac, or a move made by hand not yet proven.
        /// The camera page says so in one line (Dev Hub, Dec 19).
        var phoneCannotWake: Bool { result == .cannotSign("no-device-key") || detail == "move-unproven" }

        /// One line for Diagnostics: "12:04:31 · 192.168.68.61:3219 · unanswered · URLError -1004".
        var diagnosticsLine: String {
            let time = at.formatted(Date.FormatStyle(date: .omitted, time: .standard).locale(L10n.locale).gregorian())
            return [time, address, result.word, detail].filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }
    private(set) var lastCameraAwake: CameraAwakeNote?
    nonisolated static let awakeLog = Logger(subsystem: "com.khaytapp.companion", category: "camera-awake")

    /// Why this phone cannot sign a call to the Mac, or nil when it can.
    /// A move made by hand is not here: it is proven in the background, and
    /// the page asks again once it is.
    var cameraAwakeBlocker: String? {
        if settings.isSampleShop { return "sample-shop" }
        if settings.baseURL == nil { return "no-address" }
        if settings.moveUnproven { return nil }
        guard let device = settings.device, !device.identityKey.isEmpty else { return "no-device-key" }
        return device.identityKey == settings.macIdentityKey ? nil : "key-from-another-mac"
    }

    /// A failed call, in a few words: the URLError's code where there is one.
    nonisolated static func awakeMiss(_ error: Error) -> String {
        var inner: Error = error
        if case KhaytAPIError.transport(let wrapped) = error { inner = wrapped }
        if let url = inner as? URLError { return "URLError \(url.code.rawValue)" }
        if let api = inner as? KhaytAPIError { return "\(api)" }
        return String(describing: type(of: inner))
    }

    /// Asked every `CameraPoll.awakeEvery` while a camera page is open.
    func cameraAwake(machineId: String, now: Date = Date()) async -> CameraAwake {
        let address = settings.baseURL.map { "\($0.host() ?? "?"):\($0.port ?? 0)" } ?? "none"
        let result: CameraAwake
        var detail = ""
        if let why = cameraAwakeBlocker {
            result = .cannotSign(why)
        } else if settings.moveUnproven || usableDevice == nil {
            result = .unanswered; detail = "move-unproven"
        } else {
            do {
                let answer = try await signedLanCall(path: "/api/machines/\(Self.routeSegment(machineId))/camera/awake",
                                                     method: "POST")
                result = Self.cameraAwake(status: answer.status, body: answer.body)
                detail = "status \(answer.status)"
            } catch {
                result = .unanswered; detail = Self.awakeMiss(error)
            }
        }
        lastCameraAwake = CameraAwakeNote(at: now, address: address, result: result, detail: detail)
        let line = "awake \(machineId) via \(address): \(result.word) \(detail)"
        switch result {
        case .kept, .notNeeded: Self.awakeLog.info("\(line, privacy: .public)")
        default: Self.awakeLog.error("\(line, privacy: .public)")
        }
        return result
    }

    /// The answer's meaning, from its status and body alone (for the tests).
    nonisolated static func cameraAwake(status: Int, body: Data) -> CameraAwake {
        if status == 404 || status == 403 || status == 405 { return .unsupported }
        guard status == 200, let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
            return .unanswered
        }
        if o["needed"] as? Bool == false { return .notNeeded }
        return o["ok"] as? Bool == true ? .kept : .unreachable
    }

    /// Is this response a frame worth reading? `checkSnapshotHeaders`, asked
    /// BEFORE the body is kept: a redirect, a non-image or anything over the
    /// rule's size limit is refused, and 204/503 mean "no frame yet", not broken.
    func snapshotHeadersOK(status: Int, contentType: String?, length: Int64) async -> (ok: Bool, reason: String?) {
        guard let reader, let engine = try? await reader.sharedEngine() else { return (false, nil) }
        struct Verdict: Decodable { let ok: Bool; let reason: String? }
        let type = (try? String(decoding: JSONEncoder().encode(contentType ?? ""), as: UTF8.self)) ?? "\"\""
        let v = try? await engine.raw("KhaytWebcam.checkSnapshotHeaders(\(status), \(type), \(length < 0 ? "null" : String(length)))",
                                      as: Verdict.self)
        return (v?.ok ?? false, v?.reason)
    }

    /// A floor phone's engine for reading labels: it has no book's.
    private var labelEngine: KhaytEngine?

    /// What a scanned Khayt label names, found in this phone's book.
    enum LabelTarget {
        case order(QueueOrder)
        case spool(InventorySpool)
        /// Not a Khayt label, or one whose record this phone does not hold.
        case refused(String)
    }

    /// Follow a scanned label to its record. The MEANING of the code is
    /// `lib/scan.js` (`KhaytEngine.scanCode`) — the module that reads what
    /// `lib/labels.js` writes — so the phone reads labels from either desktop.
    /// A tracking link is matched by its token, which is what the parcel
    /// carries: the link names an order without exposing its id.
    ///
    /// A spool tag's link (`https://khaytapp.com/s/<id>` or `khayt://spool/<id>`)
    /// and a job's (`khayt://job/<id>`) are followed as such. A floor phone
    /// keeps no book (D-P6 a): it reads the code with an engine of its own and
    /// finds the record in what the Mac sends it (Dec 3 review).
    func followLabel(_ text: String) async -> LabelTarget {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: trimmed), let link = OrdersNavigationState.link(url) {
            switch link {
            case .spool(let id):
                let spools = (try? await fetchInventory()) ?? []
                if let s = spools.first(where: { $0.id == id }) { return .spool(s) }
                return .refused(L10n.tr("scan.label.missing"))
            case .job(let id):
                if let open = ((try? await fetchQueue()) ?? []).first(where: { $0.id == id }) { return .order(open) }
                if let done = ((try? await fetchRecentOrders(limit: 500)) ?? []).first(where: { $0.id == id }) {
                    return .order(QueueOrder(entry: done))
                }
                return .refused(L10n.tr("scan.label.missing"))
            case .tab, .orders: return .refused(L10n.tr("scan.label.unknown"))
            }
        }
        let engine: KhaytEngine? = await {
            if let reader { return try? await reader.sharedEngine() }
            return labelEngine ?? { labelEngine = try? KhaytEngine(); return labelEngine }()
        }()
        guard let engine, let read = try? await engine.scanCode(trimmed) else { return .refused(L10n.tr("scan.label.unknown")) }
        switch read.type {
        case "spool":
            let spools = (try? await fetchInventory()) ?? []
            if let id = read.id, let s = spools.first(where: { $0.id == id }) { return .spool(s) }
        case "order", "track":
            var id = read.id
            if read.type == "track", let token = read.token, let book, case .array(let rows)? = try? book.read()["printLog"] {
                id = rows.compactMap { row -> String? in
                    guard case .object(let o) = row, o["trackingToken"] == .string(token),
                          case .string(let oid)? = o["id"] else { return nil }
                    return oid
                }.first
            }
            guard let id else { break }
            if let open = ((try? await fetchQueue()) ?? []).first(where: { $0.id == id }) { return .order(open) }
            if let done = ((try? await fetchRecentOrders(limit: 500)) ?? []).first(where: { $0.id == id }) {
                return .order(QueueOrder(entry: done))
            }
        default:
            return .refused(L10n.tr("scan.label.unknown"))
        }
        return .refused(L10n.tr("scan.label.missing"))
    }

    // MARK: - Quoting a model file

    /// What the Mac's estimate route answers (`POST /api/intake/estimate`).
    struct ModelEstimate: Decodable, Equatable {
        let ok: Bool
        let reason: String?
        let price: Double?
        let currency: String?
        let qty: Int?
        let grams: Double?
        let hours: Double?
        /// True when a slicer measured it; false for an estimate off the geometry.
        let exact: Bool?
        /// False when the geometry estimate is outside the range it is good
        /// for — a figure to check before sending.
        var reliable: Bool? = nil
        /// With `not-configured`: what the shop has not set up yet.
        var missing: String? = nil
        /// With `several-files`: how many files the print is made of.
        var files: Int? = nil
        /// Worked out on this phone from the library copy, not by the Mac.
        var onPhone: Bool? = nil

        /// No price, said by the phone itself.
        static func refusedHere(_ reason: String, files: Int? = nil) -> ModelEstimate {
            ModelEstimate(ok: false, reason: reason, price: nil, currency: nil, qty: nil, grams: nil, hours: nil,
                          exact: false, files: files, onPhone: true)
        }
    }

    /// The Mac's 32 MB ceiling (`LanServer.maxUpload`), checked here so a big
    /// file is refused on the phone instead of after the upload.
    nonisolated static let maxModelBytes = 32 * 1024 * 1024
    nonisolated static let modelExtensions: Set<String> = ["stl", "obj", "3mf", "gcode", "gco"]

    /// Ask the Mac what a model would cost — the same estimate its intake form
    /// gives a customer, opened to the owner PIN (Mac #1803). The model is
    /// measured on the Mac and priced by the shop's own settings.
    ///
    /// Only the estimate: the intake SUBMISSION records the customer's own
    /// privacy consent, which a shop filing from its phone cannot give for
    /// them, so the price becomes a quote order instead.
    func estimate(file url: URL, qty: Int) async throws -> ModelEstimate {
        let ext = url.pathExtension.lowercased()
        guard Self.modelExtensions.contains(ext) else {
            return ModelEstimate(ok: false, reason: "unsupported", price: nil, currency: nil, qty: nil,
                                 grams: nil, hours: nil, exact: nil)
        }
        let data = try Data(contentsOf: url)
        guard data.count <= Self.maxModelBytes else {
            return ModelEstimate(ok: false, reason: "too-large", price: nil, currency: nil, qty: nil,
                                 grams: nil, hours: nil, exact: nil)
        }
        var q = URLComponents()
        q.queryItems = [URLQueryItem(name: "name", value: "model." + ext),
                        URLQueryItem(name: "qty", value: String(max(1, min(1000, qty))))]
        let (body, response) = try await request(path: "/api/intake/estimate?" + (q.percentEncodedQuery ?? ""),
                                                 method: "POST", body: data, requiresPin: true)
        guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
        if http.statusCode == 401 || http.statusCode == 404 { throw KhaytAPIError.server(L10n.tr("quote.file.needs_mac")) }
        // Refusals come back as { ok: false, reason } with a 4xx/5xx; read them.
        if let answer = try? JSONDecoder().decode(ModelEstimate.self, from: body) { return answer }
        throw try decodeAPIError(body, status: http.statusCode)
    }

    // MARK: - The catalogue

    /// What the shop sells, from the book this phone keeps: the Mac's prices,
    /// the small picture each product carries, and counted stock.
    func fetchCatalogue() async throws -> CataloguePage {
        guard let reader, holdsBookOnDisk else { throw KhaytAPIError.server(L10n.tr("catalogue.no_book")) }
        return try await reader.catalogue(language: L10n.contentLanguage)
    }

    // MARK: - Invoices

    /// A job's invoice, built from the book this phone keeps — or why not.
    /// Looking at a paper is no edit: nothing is written.
    func invoice(orderId: String, proforma: Bool = false) async -> InvoiceShown {
        guard let reader, holdsBookOnDisk else { return InvoiceShown(build: .refused(.missing)) }
        guard let drawn = try? await reader.drawnInvoice(orderId: orderId, language: L10n.contentLanguage, proforma: proforma)
        else { return InvoiceShown(build: .refused(.failed)) }
        return InvoiceShown(build: drawn.build, customerMissing: drawn.customerMissing)
    }

    /// The invoice as it leaves the phone, its tax QR kept on the job first,
    /// so every later paper carries the same one.
    ///
    /// The paper given back is drawn from the job AFTER the write, so it holds
    /// exactly the QR that is kept, another device's included. The shop's
    /// computer, when it answers, gives its copy of the job just before the
    /// write and gets the QR at once, as a void does. Out of reach, the QR
    /// waits here like any edit. A phone that may not write the book gives the
    /// paper and keeps nothing.
    func invoiceToShare(orderId: String) async -> InvoiceShown {
        guard let reader, holdsBookOnDisk else { return InvoiceShown(build: .refused(.missing)) }
        func draw() async -> (build: InvoiceBuild, keep: InvoiceQrKeep?, customerMissing: Bool) {
            (try? await reader.drawnInvoice(orderId: orderId, language: L10n.contentLanguage)) ?? (.refused(.failed), nil, false)
        }
        let now = await draw()
        guard now.keep != nil, let book = writableBook else {
            return InvoiceShown(build: now.build, customerMissing: now.customerMissing)
        }
        func keepAndDraw(sendingAs holder: UUID?) async -> InvoiceShown {
            var drawn = await draw()
            for _ in 1...4 {
                guard case .paper = drawn.build, let keep = drawn.keep else {
                    return InvoiceShown(build: drawn.build, customerMissing: drawn.customerMissing)
                }
                // Could not be written at all: the paper as drawn, and said.
                guard let saved = try? await OffMain.run({ try keep.write(to: book) }) else {
                    return InvoiceShown(build: drawn.build, qrNotKept: keep.isQr)
                }
                if saved, let holder {
                    await refreshPendingCount()
                    // Refused stale, the computer's copy is here now: drawn from it below.
                    _ = try? await sendPendingChanges(holder: holder)
                }
                drawn = await draw()
            }
            return InvoiceShown(build: drawn.build, qrNotKept: drawn.keep?.isQr ?? false, customerMissing: drawn.customerMissing)
        }
        defer { Task { await refreshPendingCount(); await deliverPending() } }
        if !isSampleShop, await macAnswersSoon() {
            let done = try? await holdingTheBook(wait: .seconds(5)) { me in
                await refreshPendingCount()
                if pendingCount > 0 { _ = try? await sendPendingChanges(holder: me) }
                let pulled = (try? await pullBook(into: book, holder: me)) != nil
                return await keepAndDraw(sendingAs: pulled ? me : nil)
            }
            if let done { return done }
        }
        return await keepAndDraw(sendingAs: nil)
    }

    // MARK: - The shop's library

    /// The built-in sample shop is open: nothing here talks to a Mac.
    var isSampleShop: Bool { settings.isSampleShop }

    /// One page of the library (`GET /api/library`). The library stays on the
    /// Mac — ten thousand models in a real shop — so searching and paging
    /// happen there.
    func fetchLibrary(query: String, folder: String, offset: Int = 0, limit: Int = 50,
                      filter: LibraryFilter = LibraryFilter()) async throws -> LibraryPage {
        if settings.isSampleShop {
            return SampleLibrary.page(query: query, folder: folder, offset: offset, limit: limit, filter: filter)
        }
        do {
            return try await libraryFromMac(query: query, folder: folder, offset: offset, limit: limit, filter: filter)
        } catch {
            // A search typed over: the screen asked again and dropped this
            // one. Not "away from the shop", and no page from the copy.
            if Self.isCancellation(error) { throw CancellationError() }
            // Away from the shop: the copy that came with the cloud sync.
            guard Self.isUnreachable(error) || isMissingRoute(error) else { throw error }
            guard let book, var page = try await LibraryShelf.shared.page(of: book, query: query, folder: folder,
                                                                          offset: offset, limit: limit, filter: filter)
            else {
                throw Self.isUnreachable(error) ? KhaytAPIError.server(L10n.tr("library.no_copy")) : error
            }
            page.fromCopy = true
            // The pictures the Mac already sent, kept on the phone.
            let kept = await thumbShelf.kept(page.items.map(\.id))
            for i in page.items.indices where kept.contains(page.items[i].id) { page.items[i].thumb = true }
            return page
        }
    }

    /// When the Mac last failed to answer: for a minute after, the library
    /// goes straight to the phone's copy rather than wait on every letter typed.
    private var libraryMacDownSince: Date?
    /// Whether the last picture asked of the Mac failed (no answer, or an
    /// answer other than the picture or "it has none").
    private var lastThumbFailed = false
    /// The pause between two pictures while keeping the whole library.
    static var picturePause: Duration = .milliseconds(100)
    /// The pause between two pages of the list on the same walk.
    static var folderPause: Duration = .milliseconds(50)
    /// After two failed pictures in a row, the next try is this much later.
    static let picturesRetry: TimeInterval = 600

    private func isMissingRoute(_ error: Error) -> Bool {
        if case KhaytAPIError.server(let said) = error { return said == L10n.tr("library.needs_mac") }
        return false
    }

    private func libraryFromMac(query: String, folder: String, offset: Int, limit: Int,
                                filter: LibraryFilter = LibraryFilter()) async throws -> LibraryPage {
        if let down = libraryMacDownSince, Date().timeIntervalSince(down) < 60, book?.showsLibrary == true {
            throw KhaytAPIError.transport(URLError(.cannotConnectToHost))
        }
        do {
            let page = try await libraryPage(query: query, folder: folder, offset: offset, limit: limit, filter: filter)
            libraryMacDownSince = nil
            return page
        } catch {
            // A cancelled question says nothing about the Mac: marking it
            // down sent every search for the next minute to the phone's copy.
            if Self.isUnreachable(error), !Self.isCancellation(error) { libraryMacDownSince = Date() }
            throw error
        }
    }

    private func libraryPage(query: String, folder: String, offset: Int, limit: Int,
                             filter: LibraryFilter = LibraryFilter()) async throws -> LibraryPage {
        var q = URLComponents()
        q.queryItems = LibraryFilter.queryItems(query: query, folder: folder, offset: offset, limit: limit, filter: filter)
        let (data, response) = try await request(path: "/api/library?" + (q.percentEncodedQuery ?? ""),
                                                 method: "GET", body: nil, requiresPin: true)
        guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
        if http.statusCode == 404 { throw KhaytAPIError.server(L10n.tr("library.needs_mac")) }
        guard (200...299).contains(http.statusCode) else { throw try decodeAPIError(data, status: http.statusCode) }
        return try JSONDecoder().decode(LibraryPage.self, from: data)
    }

    private let thumbs = NSCache<NSString, NSData>()
    var thumbShelf = LibraryThumbs.shared

    /// A model's thumbnail, or nil when it has none. Kept in memory for the
    /// session, since a list scrolls back over the same ones, and on disk
    /// (`LibraryThumbs`) for away from the shop. One the Mac sent within the
    /// day (its `max-age`) is not asked for again.
    func libraryThumb(id: String) async -> Data? {
        lastThumbFailed = false
        if let hit = thumbs.object(forKey: id as NSString) { return hit as Data }
        let kept = await thumbShelf.get(id)
        func use(_ data: Data) -> Data { thumbs.setObject(data as NSData, forKey: id as NSString); return data }
        if let kept, kept.age < 86_400 { return use(kept.data) }
        // The Mac did not answer a moment ago: do not wait on it once per row.
        if let down = libraryMacDownSince, Date().timeIntervalSince(down) < 60 { return kept.map { use($0.data) } }
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) else { return nil }
        let answer: (Data, URLResponse)
        let started = ShopGate.generation
        do {
            answer = try await request(path: "/api/library/\(encoded)/thumb", method: "GET", body: nil, requiresPin: true)
        } catch {
            // A row scrolled away drops its picture's question. That says
            // nothing about the Mac (#2815's rule for searches): marking it
            // down skipped every picture for a minute, and a failure counted
            // towards stopping the walk that keeps the whole library.
            if Self.isCancellation(error) { return kept.map { use($0.data) } }
            lastThumbFailed = true
            if Self.isUnreachable(error) { libraryMacDownSince = Date() }
            return kept.map { use($0.data) }
        }
        let (data, response) = answer
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200? where !data.isEmpty && data.count < 4_000_000:
            let small = LibraryThumbs.shrink(data) ?? data
            await thumbShelf.put(id, small, startedUnder: started)
            return use(small)
        case 404?:
            // The model has no picture any more.
            await thumbShelf.remove(id)
            return nil
        default:
            lastThumbFailed = true
            return kept.map { use($0.data) }
        }
    }

    /// While the Mac answers: every library picture it has, kept small on the
    /// phone, so the library looks the same away from the shop. Once every
    /// twelve hours at most, one picture at a time, only the ones not kept
    /// yet; it stops at the first sign the Mac has gone.
    ///
    /// Folder by folder: `/api/library` with no search lists ONE folder's
    /// models and the folders under it, on the Mac and on the desktop alike,
    /// so asking for folder "" alone kept the top folder's pictures and no
    /// others. A walk that reaches the end also lets go of every picture the
    /// Mac no longer lists — a model archived, deleted or left without one.
    ///
    /// A library bigger than the phone's room for pictures: the walk stops
    /// fetching when the room is full, and goes on listing to the end. It used
    /// to fetch them all, push out the first half, and fetch those again
    /// twelve hours later.
    ///
    /// A walk cut short goes on where it stopped: a large library takes longer
    /// than anyone keeps the app open, and each visit began again at the first
    /// folder.
    private var keepingPictures = false
    static let picturesKeptAtKey = "khayt.library.picturesKeptAt"

    /// How far a walk has come. In memory only, and for one sign-in.
    private struct PictureWalk {
        let shop: Int
        let began: Date
        var folders = [""]
        var walked: Set<String> = []
        var pictured: Set<String> = []
        /// The folder being listed, and the model it had come to.
        var here: (folder: String, offset: Int)?
    }
    private var pictureWalk: PictureWalk?

    @discardableResult
    func keepAllLibraryPictures(now: Date = Date(), defaults: UserDefaults = .standard) async -> Int {
        guard !settings.isSampleShop, !keepingPictures else { return 0 }
        if let last = defaults.object(forKey: Self.picturesKeptAtKey) as? Date, now.timeIntervalSince(last) < 12 * 3600 { return 0 }
        keepingPictures = true
        defer { keepingPictures = false }
        let shop = ShopGate.generation
        var walk = pictureWalk.flatMap { $0.shop == shop && now.timeIntervalSince($0.began) < 12 * 3600 ? $0 : nil }
            ?? PictureWalk(shop: shop, began: now)
        pictureWalk = nil
        var finished = false
        defer { if !finished, ShopGate.isCurrent(shop) { pictureWalk = walk } }
        var fetched = 0
        var failedInARow = 0
        while true {
            if walk.here == nil {
                guard let folder = walk.folders.popLast() else { break }
                guard walk.walked.insert(folder).inserted else { continue }
                walk.here = (folder, 0)
            }
            guard let (folder, offset) = walk.here else { break }
            if Task.isCancelled || !ShopGate.isCurrent(shop) { return fetched }
            guard let page = try? await libraryPage(query: "", folder: folder, offset: offset, limit: 200) else { return fetched }
            let want = page.items.filter(\.thumb).map(\.id)
            let kept = await thumbShelf.kept(want)
            for id in want where !kept.contains(id) {
                if Task.isCancelled || !ShopGate.isCurrent(shop) { return fetched }
                guard await thumbShelf.hasRoom else { break }
                if await libraryThumb(id: id) != nil { fetched += 1 }
                // The Mac stopped answering: try again on the next visit.
                if let down = libraryMacDownSince, Date().timeIntervalSince(down) < 60 { return fetched }
                // Two refusals in a row: the Mac is struggling, so leave
                // it be and come back in ten minutes, not on the next poll.
                failedInARow = lastThumbFailed ? failedInARow + 1 : 0
                if failedInARow >= 2 {
                    defaults.set(now.addingTimeInterval(Self.picturesRetry - 12 * 3600), forKey: Self.picturesKeptAtKey)
                    return fetched
                }
                // A short pause between pictures: a library of hundreds
                // was a burst of hundreds of requests on the Mac (U1 run,
                // Nov 27: 317 connections in 65 s).
                try? await Task.sleep(for: Self.picturePause)
            }
            // This page is done: only now is it left behind, so a walk cut
            // short in the middle of it lists it again.
            walk.pictured.formUnion(want)
            if offset == 0 { walk.folders += page.folders.map(\.path) }
            let next = offset + page.items.count
            walk.here = page.items.isEmpty || next >= page.total ? nil : (folder, next)
            // Between folders too: a real shop has 1,511 of them.
            if walk.here != nil || !walk.folders.isEmpty { try? await Task.sleep(for: Self.folderPause) }
        }
        finished = true
        await thumbShelf.keepOnly(walk.pictured)
        defaults.set(now, forKey: Self.picturesKeptAtKey)
        return fetched
    }

    /// What a library model would cost: measured and priced on the Mac, or —
    /// away from the shop — worked out here from the library copy.
    func estimate(libraryId id: String, qty: Int, plate: Int?) async throws -> ModelEstimate {
        // No Mac to measure with: the screen offers the calculator instead.
        if settings.isSampleShop { throw KhaytAPIError.server(L10n.tr("library.needs_mac")) }
        // Before the computer is asked: one not updated yet would answer with
        // the FIRST file's price. A model the copy does not know is its to say.
        if let book, let files = try? await LibraryShelf.shared.severalFiles(id, of: book), files > 0 {
            return .refusedHere("several-files", files: files)
        }
        do {
            if let down = libraryMacDownSince, Date().timeIntervalSince(down) < 60, book?.showsLibrary == true {
                throw KhaytAPIError.transport(URLError(.cannotConnectToHost))
            }
            return try await estimateOnMac(libraryId: id, qty: qty, plate: plate)
        } catch {
            guard Self.isUnreachable(error) || isMissingRoute(error),
                  let local = await estimateHere(libraryId: id, qty: qty, plate: plate) else { throw error }
            return local
        }
    }

    /// The same question, answered on this phone from the library copy and the
    /// book's spools, rates and margin. Nil when the copy cannot answer it.
    func estimateHere(libraryId id: String, qty: Int, plate: Int?) async -> ModelEstimate? {
        guard let reader, let book, let row = (try? await LibraryShelf.shared.rows([id], of: book))?.first,
              let store = try? await reader.wholeBook(), let engine = try? await reader.sharedEngine() else { return nil }
        let settings: [String: JSONValue] = { if case .object(let o)? = store["settings"] { return o } else { return [:] } }()
        let orders: [JSONValue] = { if case .array(let r)? = store["printLog"] { return r } else { return [] } }()
        let refused = { (why: String) in ModelEstimate.refusedHere(why) }
        let files = SeveralFiles.count(row)
        if files > 0 { return .refusedHere("several-files", files: files) }
        guard let figures = await LibraryCopy.figures(row, plate: plate, engine: engine, settings: settings, orders: orders)
        else { return refused("no-numbers") }
        let shelf = await reader.shelf(store)
        let spool = LibraryCopy.spool(for: figures.material, among: shelf.spools)
        let pieces = max(1, min(1000, qty))
        let question = CalculatorQuestion(
            lines: [CalculatorPart.Line(spool: spool?.costing, grams: figures.grams)],
            purge: 0, hours: figures.hours, qty: pieces, machineId: nil,
            presetId: shelf.presets.count == 1 ? shelf.presets[0].id : nil,
            rates: [:], pieces: [], margin: LibraryCopy.defaultMargin(settings), discount: 0, rush: false)
        guard let answer = try? await reader.calculate(question), answer.quoted.total > 0 else { return refused("no-price") }
        return ModelEstimate(ok: true, reason: nil, price: answer.quoted.total, currency: shelf.currency,
                             qty: pieces, grams: figures.grams, hours: figures.hours, exact: figures.exact,
                             reliable: figures.reliable, onPhone: true)
    }

    private func estimateOnMac(libraryId id: String, qty: Int, plate: Int?) async throws -> ModelEstimate {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) else {
            throw KhaytAPIError.invalidURL
        }
        var q = URLComponents()
        q.queryItems = [URLQueryItem(name: "qty", value: String(max(1, min(1000, qty))))]
            + (plate.map { [URLQueryItem(name: "plate", value: String($0))] } ?? [])
        let (body, response) = try await request(path: "/api/library/\(encoded)/estimate?" + (q.percentEncodedQuery ?? ""),
                                                 method: "POST", body: nil, requiresPin: true)
        guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
        if let answer = try? JSONDecoder().decode(ModelEstimate.self, from: body) { return answer }
        if http.statusCode == 404 { throw KhaytAPIError.server(L10n.tr("library.needs_mac")) }
        throw try decodeAPIError(body, status: http.statusCode)
    }

    /// Move a job — the order page's stage picker, the queue's advance
    /// button, a notification's action, Siri, a quote's Approve or Decline.
    ///
    /// With a book, by the shop's own status rule (`BookWriter.setOrderStatus`):
    /// the filament comes off the shelf and the completion is dated, as on the
    /// Mac. A move the rule refuses throws its sentence and is NOT sent to the
    /// desktop instead. Without a book, the desktop's PATCH, as it always was.
    ///
    /// Returns what the rule has to say about the move — filament taken, a
    /// spool running low, a due date pushed back — as sentences to show. The
    /// desktop's PATCH says nothing, so that route returns none.
    ///
    /// H3 step A: a move that takes stock goes to the Mac while it answers
    /// (`moveOnMac`), not into the book as deltas. Offline, or with only the
    /// cloud, it is written here as before.
    @discardableResult
    func updateOrderStatus(orderId: String, status: String) async throws -> [String] {
        if let book = writableBook, book.exists, let reader {
            let engine = try await reader.sharedEngine()
            do {
                if macTakesMoves {
                    let plan = try await BookWriter(book: book).planOrderStatus(orderId: orderId, to: status, engine: engine)
                    if plan.deducts, let said = try await moveOnMac(orderId: orderId, status: status,
                                                                      book: book, engine: engine) {
                        return said
                    }
                }
                let notices = try await BookWriter(book: book).setOrderStatus(orderId: orderId, to: status, engine: engine)
                await refreshPendingCount()
                await deliverPending()
                return notices.map(BookWriter.sentence(for:))
            } catch is BookWriter.Refusal {
                // Not in this book. Fall through to the desktop, which either
                // does it properly or fails honestly — as `writeLocally` does.
            }
        }
        // A cancel is the book's alone until the route takes it (J11 B2): the
        // PATCH would be refused 400 "Invalid status" anyway. A job missing
        // from this book, or no engine to run the rule, says so here rather
        // than send a request bound to fail (Fable review of #3404).
        //
        // J11 B2: a phone the Mac lists for it sends the cancel (a job's, or a
        // quote's decline) by the keyed route, where the Mac runs that rule;
        // the Mac picks the scope (`quote:write` for a quote, `orders:cancel`
        // for a job) and refuses in words (`managerRefusal`).
        if status == "cancelled" {
            guard macCan.contains(RouteGrant.cancelJob) || macCan.contains(RouteGrant.declineQuote) else {
                throw KhaytAPIError.server(L10n.tr("job.cancel_on_mac.why"))
            }
            try await managerRoute("/api/orders/\(Self.routeSegment(orderId))", method: "PATCH",
                                   body: ["status": .string("cancelled")], form: "cancel:\(orderId)",
                                   notFound: L10n.tr("route.order_gone"), signedReply: true,
                                   landed: { [weak self] in self?.cancelSnapshot(orderId: orderId)?.status == "cancelled" })
            return []
        }
        let encodedId = try encodeOrderIdForPath(orderId)
        let body = try JSONEncoder().encode(["status": status])
        let data: Data, response: URLResponse
        do {
            (data, response) = try await request(
                path: "/api/orders/\(encodedId)",
                method: "PATCH",
                body: body,
                requiresPin: true
            )
        } catch where Self.mayHaveLanded(error) {
            // The PATCH went out and no answer came back: the Mac may well
            // have moved it (it answers before sending the shop's messages,
            // #2803, but a slow Wi-Fi still loses replies). Ask the Mac what
            // the job says now rather than call a saved move a failure.
            // A "no" may be the Mac answering the read before the slow write
            // had saved (review Dec 2, L18): ask once more, a moment later.
            var moved = await movedOnMac(orderId: orderId, to: status)
            if moved == false, (try? await Task.sleep(for: Self.moveRecheckPause)) != nil {
                moved = await movedOnMac(orderId: orderId, to: status)
            }
            switch moved {
            case true?: return []
            case false?: throw MoveUnconfirmed.notMoved
            case nil: throw MoveUnconfirmed.unknown
            }
        }
        // A refusal (locked pairing, bad stage) must surface, not look saved.
        // The shop's rule refusing the move says why, in this app's words.
        if let http = response as? HTTPURLResponse,
           let refused = BookWriter.MoveRefused.fromWire(status: http.statusCode, body: data) {
            throw refused
        }
        try ensureOK(data, response)
        return []
    }

    /// A paired Mac to send a stock-taking move to: not the sample shop, not
    /// a cloud-only phone.
    var macTakesMoves: Bool { settings.isConfigured && !settings.isSampleShop }

    /// H3 step A. A move that takes stock, made by the Mac: `PATCH
    /// /api/orders/:id {status}`, then the Mac's book pulled as the baseline,
    /// so the spool's new weight is the Mac's one figure and never a second
    /// phone's delta on top of it (the two-phones, one-spool double
    /// deduction). Returns the sentences to show, or nil for "write it here
    /// instead", as today.
    ///
    /// Nil, and nothing sent, when the request never left:
    /// - the Mac did not answer a short question first (`macAnswersSoon`):
    ///   away from the shop, or the Mac asleep, a PATCH would wait out its
    ///   timeout and then be "unknown", and the move could never be made
    ///   off-site (#2940 second read);
    /// - this job, or a spool or consumable it takes from, is still among the
    ///   edits waiting after they were sent (the Mac would move its older
    ///   copy, or 404 a job made offline). An edit to anything else that the
    ///   Mac refused does not stop it;
    /// - the connection was refused outright (`neverSent`).
    /// Once the PATCH may have gone out, the move is NEVER also written here —
    /// that is the double deduction itself — so a lost or odd answer asks the
    /// Mac whether the job moved.
    ///
    /// The Idempotency-Key is sent for a Mac that dedupes PATCH; today's Mac
    /// takes it on POST only, and a repeat is safe because a job moved to the
    /// stage it is at is a no-op on the Mac (`lanStatusMove`).
    func moveOnMac(orderId: String, status: String, book: CompanionBook,
                   engine: KhaytEngine) async throws -> [String]? {
        guard await macAnswersSoon() else { return nil }
        await refreshPendingCount()
        if pendingCount > 0 { _ = try? await sendPendingChanges() }
        // Worked out again on the book after the send.
        let plan = try await BookWriter(book: book).planOrderStatus(orderId: orderId, to: status, engine: engine)
        guard plan.deducts else { return nil }
        if let reader, let outbox = try await reader.pendingChanges(), !outbox.isEmpty,
           !Self.keys(of: outbox).isDisjoint(with: plan.touches) {
            return nil
        }
        // Already there on the Mac (another phone, the Mac itself): the PATCH
        // would be a no-op that takes nothing, so it is not sent, and that is
        // what is said, not the filament this phone's book would have taken.
        if await movedOnMac(orderId: orderId, to: status) == true {
            _ = try? await pullBook(into: book)
            return [L10n.tr("move.already_on_mac")]
        }
        let encodedId = try encodeOrderIdForPath(orderId)
        let body = try Self.sortedEncoder.encode(["status": status])
        let form = "move:\(orderId)"
        let data: Data, response: URLResponse
        do {
            (data, response) = try await request(path: "/api/orders/\(encodedId)", method: "PATCH", body: body,
                                                 requiresPin: true, headers: idempotency(form: form, body: body))
        } catch where Self.neverSent(error) {
            forgetIdempotency(form: form)
            return nil
        } catch {
            // Timed out, dropped, cancelled, a TLS failure: it may have landed.
            switch await movedOnMac(orderId: orderId, to: status) {
            case true?:
                forgetIdempotency(form: form)
                _ = try? await pullBook(into: book)
                return plan.notices.map(BookWriter.sentence(for:))
            case false?: throw MoveUnconfirmed.notMoved
            case nil: throw MoveUnconfirmed.unknown
            }
        }
        forgetIdempotency(form: form)
        if let http = response as? HTTPURLResponse,
           let refused = BookWriter.MoveRefused.fromWire(status: http.statusCode, body: data) {
            throw refused
        }
        try ensureOK(data, response)
        // A pull that fails leaves the book for the next refresh: the job
        // moved, and the screen catches up.
        _ = try? await pullBook(into: book)
        return plan.notices.map(BookWriter.sentence(for:))
    }

    /// A failed print that takes filament, logged by the Mac: `POST
    /// /api/waste` (the Mac deducts on its own figure, `lib/lan-rest.js`
    /// wasteCreate), then the Mac's book pulled. Nil-free: true when the Mac
    /// took it; false to write it here (no Mac right now, or the request never
    /// left). A send that may have landed is asked once more with the same
    /// Idempotency-Key, which the Mac replays rather than log twice; with
    /// still no answer it throws `WasteUnconfirmed` and writes nothing here.
    func wasteOnMac(_ entry: WasteEntry, form: String?, book: CompanionBook) async throws -> Bool {
        guard await macAnswersSoon() else { return false }
        await refreshPendingCount()
        if pendingCount > 0 { _ = try? await sendPendingChanges() }
        let body = try Self.sortedEncoder.encode(entry)
        let key = form ?? "waste:" + UUID().uuidString
        // Changed after a send with no answer (Dev Hub, Dec 17): the edited
        // form would go with a NEW key, so a first send that did land would
        // leave two rows and two deductions. Ask the Mac's book first.
        if let first = unconfirmedFirst[key], first.body != body {
            do { try await pullBook(into: book) } catch { throw WasteUnconfirmed() }
            let landed = Self.wasteLanded(first.entry, in: try book.read(), seen: first.seen)
            unconfirmedWaste.remove(key)
            unconfirmedFirst[key] = nil
            forgetIdempotency(form: key)
            if landed { throw WasteAlreadyLogged() }
            // Not on the Mac: the first never landed, and this is a new send.
        }
        let seen = Self.wasteIds(try book.read())
        func send() async throws -> (Data, URLResponse) {
            try await request(path: "/api/waste", method: "POST", body: body, requiresPin: true,
                              headers: idempotency(form: key, body: body))
        }
        let data: Data, response: URLResponse
        do {
            (data, response) = try await send()
        } catch where Self.neverSent(error) {
            forgetIdempotency(form: key)
            return false
        } catch {
            do {
                (data, response) = try await send()
            } catch {
                unconfirmedWaste.insert(key)
                if unconfirmedFirst[key] == nil { unconfirmedFirst[key] = (entry, body, seen) }
                throw WasteUnconfirmed()
            }
        }
        unconfirmedWaste.remove(key)
        unconfirmedFirst[key] = nil
        forgetIdempotency(form: key)
        try ensureOK(data, response)
        _ = try? await pullBook(into: book)
        return true
    }

    /// How long the Mac has to answer before a stock-taking move is written
    /// here instead. Its LAN replies take milliseconds; a phone off-site, or a
    /// Mac asleep, only ever times out.
    nonisolated(unsafe) static var probeTimeout: TimeInterval = 3

    /// `/api/status`, with a short timeout: is the Mac there right now?
    func macAnswersSoon() async -> Bool {
        guard settings.isConfigured, let url = try? makeURL(path: Self.statusPath) else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = Self.probeTimeout
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (_, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse else { return false }
        return (200...299).contains(http.statusCode)
    }

    /// The request never reached the Mac: no connection was made, so nothing
    /// it says can have been done. Every other failure may have landed.
    nonisolated static func neverSent(_ error: Error) -> Bool {
        let inner: Error = { if case KhaytAPIError.transport(let e) = error { return e }; return error }()
        guard let url = inner as? URLError else { return false }
        return [.cannotConnectToHost, .cannotFindHost, .notConnectedToInternet, .dnsLookupFailed,
                .internationalRoamingOff, .dataNotAllowed].contains(url.code)
    }

    /// `collection/id` of every change in an outbox.
    nonisolated static func keys(of outbox: KhaytEngine.Outbox) -> Set<String> {
        var out: Set<String> = []
        for case .object(let d) in outbox.deltas {
            if case .string(let c)? = d["collection"], case .object(let r)? = d["record"], case .string(let id)? = r["id"] {
                out.insert(c + "/" + id)
            }
        }
        for case .object(let t) in outbox.tombstones {
            if case .string(let c)? = t["collection"], case .string(let id)? = t["id"] { out.insert(c + "/" + id) }
        }
        return out
    }

    /// A write that went out with no answer back: timed out, or the
    /// connection dropped mid-way. Unlike "could not connect", the Mac may
    /// have done it.
    nonisolated static func mayHaveLanded(_ error: Error) -> Bool {
        guard case KhaytAPIError.transport(let inner) = error, let url = inner as? URLError else { return false }
        return url.code == .timedOut || url.code == .networkConnectionLost
    }

    /// How long a "not moved" waits before it is asked again. Shortened by tests.
    static var moveRecheckPause: Duration = .milliseconds(1500)

    /// After a move with no answer: is the job at `status` on the Mac now?
    /// Read fresh from the Mac, never the cached queue, which still holds the
    /// stage from before the move. True or false when the Mac answered; nil
    /// when it did not, or the job is in neither the queue nor the log.
    private func movedOnMac(orderId: String, to status: String) async -> Bool? {
        func fresh<T: Decodable>(_ path: String, as: T.Type) async -> T? {
            guard let (data, response) = try? await request(path: path, method: "GET", body: nil, requiresPin: true),
                  let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else { return nil }
            return try? JSONDecoder().decode(T.self, from: data)
        }
        guard let queue = await fresh("/api/queue", as: [QueueOrder].self) else { return nil }
        if let job = queue.first(where: { $0.id == orderId }) { return job.status == status }
        // Done or cancelled leaves the queue: the order log still has it.
        guard let log = await fresh("/api/orders?limit=200", as: [OrderLogEntry].self),
              let job = log.first(where: { $0.id == orderId }) else { return nil }
        return job.status == status
    }

    /// `onlyWhilePrinting` is "Printing on": written only to a job that is
    /// still printing — checked inside the book's write, or, with no book, on
    /// a fresh read of the job just before the `PATCH`, because `orderPatch`
    /// itself does not look at the status.
    func assignMachine(orderId: String, machineId: String?, onlyWhilePrinting: Bool = false) async throws {
        if let reader, let book, book.exists {
            let machines = (try? await reader.machines()) ?? []
            if try await writeLocally({
                try $0.assignMachine(orderId: orderId, machineId: machineId, machines: machines,
                                     onlyWhilePrinting: onlyWhilePrinting)
            }) { return }
        }
        if onlyWhilePrinting {
            guard machineId?.isEmpty == false,
                  let fresh = try await fetchQueue().first(where: { $0.id == orderId }),
                  fresh.status == OrderStatus.printing.rawValue else { throw BookWriter.NotPrinting() }
        }
        let encodedId = try encodeOrderIdForPath(orderId)
        // [String: String?] encodes a nil value as JSON null (unassign).
        let body = try JSONEncoder().encode(["machineId": machineId])
        let (data, response) = try await request(
            path: "/api/orders/\(encodedId)", method: "PATCH", body: body, requiresPin: true
        )
        try ensureOK(data, response)
    }

    // MARK: - Idempotency-Key (docs/LAN_API.md)

    /// The key each open form sends with what it creates, kept while the
    /// form sends the same bytes. Tapping Save again after a timeout resends
    /// the same key, and a Mac or desktop that saw it replays its first answer
    /// instead of creating a second job, roll, waste row or expense. A form
    /// edited since gets a new key: the server answers 422 to the same key
    /// with a different body. Nothing is kept once the app quits.
    ///
    /// Kept by the body's SHA-256, not the body: a receipt is megabytes, and
    /// was held for the life of the app (review Dec 2, L11). And every body a
    /// form has sent keeps its own key, so a field edited and changed back
    /// sends the first key again — that first attempt may have landed.
    private var formKeys: [String: [Data: String]] = [:]

    /// Waste forms whose send got no answer: their retry goes to the Mac (the
    /// same key), never into this book as a second deduction.
    var unconfirmedWaste: Set<String> = []

    /// The first send of each unconfirmed form: what it said, and the waste
    /// rows the book held before it, so a changed retry can look for it.
    var unconfirmedFirst: [String: (entry: WasteEntry, body: Data, seen: Set<String>)] = [:]

    /// The ids of the book's waste rows.
    nonisolated static func wasteIds(_ store: [String: JSONValue]) -> Set<String> {
        guard case .array(let rows)? = store["wasteLog"] else { return [] }
        var ids = Set<String>()
        for case .object(let o) in rows { if case .string(let id)? = o["id"] { ids.insert(id) } }
        return ids
    }

    /// Whether the Mac's book holds `entry` as a row it did not hold before
    /// the send (`seen`): the same material, failure, grams, reason, notes
    /// and machine, as `lib/lan-rest.js` wasteCreate writes them.
    nonisolated static func wasteLanded(_ entry: WasteEntry, in store: [String: JSONValue], seen: Set<String>) -> Bool {
        guard case .array(let rows)? = store["wasteLog"] else { return false }
        func text(_ o: [String: JSONValue], _ k: String) -> String {
            if case .string(let v)? = o[k] { return v }; return ""
        }
        for case .object(let o) in rows {
            guard case .string(let id)? = o["id"], !seen.contains(id) else { continue }
            guard case .number(let w)? = o["weight"], abs(w - entry.weight) < 0.0005 else { continue }
            if text(o, "material") == entry.material, text(o, "failureType") == entry.failureType,
               text(o, "reason") == entry.reason, text(o, "notes") == entry.notes,
               text(o, "machineId") == (entry.machineId ?? "") { return true }
        }
        return false
    }

    func idempotency(form: String?, body: Data) -> [String: String] {
        guard let form, !form.isEmpty else { return [:] }
        let digest = Data(SHA256.hash(data: body))
        if let kept = formKeys[form]?[digest] { return [Self.idempotencyHeader: kept] }
        let key = UUID().uuidString
        formKeys[form, default: [:]][digest] = key
        return [Self.idempotencyHeader: key]
    }


    static let idempotencyHeader = "Idempotency-Key"

    /// The action is over (the server answered it): the next one gets a new key.
    func forgetIdempotency(form: String?) {
        guard let form else { return }
        formKeys[form] = nil
    }

    /// Sorted keys, so the same draft always encodes to the same bytes.
    nonisolated static var sortedEncoder: JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }

    /// `priceIn`: the currency shown beside the price field, nil when none was.
    /// It goes with the price: a computer that got the number alone read 100
    /// typed as riyals as 100 dollars for a customer kept in dollars.
    func createOrder(_ draft: NewOrderDraft, form: String? = nil, priceIn: String? = nil) async throws {
        let project = draft.project.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !project.isEmpty else { throw KhaytAPIError.server(L10n.tr("error.project_required")) }
        // The computer refuses such a price; in the phone's own book it would
        // come back refused later, away from the form.
        if let why = PriceToSet.rangeProblem(draft.price) { throw KhaytAPIError.server(why) }

        // Into the phone's own book when it keeps one, and sent on — see
        // `BookWriter.addOrder`. A machine the shop does not have is refused
        // here exactly as the endpoint's 404 refuses it.
        if let book = writableBook, book.exists, let reader {
            let machines = (try? await reader.machines()) ?? []
            _ = try BookWriter(book: book).addOrder(draft, machines: machines, owner: invoiceNumberOwner)
            await refreshPendingCount()
            await deliverPending()
            return
        }

        var payload: [String: Any] = [
            "project": InputLimits.clamp(project, max: InputLimits.maxMaterial),
            "status": draft.isQuote ? "quote" : "pending"
        ]
        let client = draft.client.trimmingCharacters(in: .whitespacesAndNewlines)
        if !client.isEmpty { payload["client"] = InputLimits.clamp(client) }
        let material = draft.material.trimmingCharacters(in: .whitespacesAndNewlines)
        if !material.isEmpty { payload["material"] = InputLimits.clamp(material, max: InputLimits.maxMaterial) }
        // The same reading of the price as the offline path — a comma or an
        // Arabic keypad's digits are a price, not nothing.
        // 0 is a price; left empty, no price is sent and it is still to be set.
        if let price = PriceToSet.typed(draft.price) {
            payload["price"] = price
            if let priceIn, !priceIn.isEmpty { payload["currency"] = priceIn }
        }
        if !draft.dueDate.isEmpty { payload["dueDate"] = draft.dueDate }
        if let machineId = draft.machineId, !machineId.isEmpty { payload["machineId"] = machineId }
        if let clientId = draft.clientId, !clientId.isEmpty { payload["clientId"] = clientId }

        // Sorted keys: the same form sends the same bytes, so a retry keeps its key.
        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        let (responseData, response) = try await request(
            path: "/api/orders", method: "POST", body: data, requiresPin: true,
            headers: idempotency(form: form, body: data)
        )
        try ensureOK(responseData, response)
        forgetIdempotency(form: form)
    }

    func addSpool(from tag: NFCFilamentTag) async throws -> InventorySpool {
        try await addSpool(draft: SpoolDraft.from(tag: tag))
    }

    func addSpool(material: String, weight: Int, color: String = "#888888", brand: String? = nil) async throws -> InventorySpool {
        var draft = SpoolDraft()
        draft.material = material
        draft.weightGrams = weight
        draft.colorHex = color
        draft.brand = brand ?? ""
        draft.sourceNote = L10n.tr("spool.source.manual")
        return try await addSpool(draft: draft)
    }

    func addSpool(draft: SpoolDraft) async throws -> InventorySpool {
        var one = draft
        one.quantity = 1
        return try await addSpools(draft: one)[0]
    }

    /// Book in `draft.quantity` identical rolls — each its own spool.
    ///
    /// Into the phone's book it is one write: all of them or none. Against a
    /// desktop with no book on the phone it is one request per roll, because
    /// that is all `POST /api/inventory` takes; a failure part-way says how
    /// many made it rather than leaving the count to be guessed.
    @discardableResult
    func addSpools(draft: SpoolDraft, form: String? = nil) async throws -> [InventorySpool] {
        let material = draft.material.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !material.isEmpty else {
            throw KhaytAPIError.server(L10n.tr("error.material_required"))
        }
        let count = min(SpoolDraft.maxQuantity, max(1, draft.quantity))

        // Booked into this phone's own book when it keeps one, and sent on.
        // The native Mac has no `/api/inventory` at all, so for a shop on it
        // this is the only way a roll booked in here reaches the shelf.
        if let book = writableBook, book.exists, let reader {
            let records = try await reader.newSpools(from: draft, count: count)
            try BookWriter(book: book).addSpools(records)
            await refreshPendingCount()
            await deliverPending()
            return try records.map { record in
                let data = try JSONEncoder().encode(JSONValue.object(record))
                return try JSONDecoder().decode(InventorySpool.self, from: data)
            }
        }

        var added: [InventorySpool] = []
        for roll in 0..<count {
            do {
                added.append(try await postSpool(draft: draft, material: material, form: form, roll: roll))
            } catch where !added.isEmpty {
                throw KhaytAPIError.server(L10n.format("error.partial_add", added.count, count, error.localizedDescription))
            }
        }
        return added
    }

    private func postSpool(draft: SpoolDraft, material: String, form: String?, roll: Int) async throws -> InventorySpool {
        // `id`, `purchasedAt` and `remaining` are not sent: the server decides
        // the first two (the shop's calendar, not this phone's UTC one) and
        // derives the third, and `pickLanSpoolFields` drops all of them.
        var payload: [String: Any] = [
            "material": InputLimits.clamp(material, max: InputLimits.maxMaterial),
            "brand": InputLimits.clamp(draft.brand.trimmingCharacters(in: .whitespacesAndNewlines)),
            "color": InputLimits.clamp(draft.colorHex.isEmpty ? "#888888" : draft.colorHex, max: 32),
            "weight": draft.weightGrams,
            "weightTotal": draft.weightGrams,
            "weightRemaining": draft.weightGrams,
            "materialType": "fdm"
        ]
        if let cost = draft.costValue { payload["cost"] = cost }

        let sku = InputLimits.clamp(draft.sku.trimmingCharacters(in: .whitespacesAndNewlines))
        if !sku.isEmpty { payload["sku"] = sku }
        if let code = ProductBarcode.normalize(draft.barcode) { payload["barcode"] = code }

        let lot = InputLimits.clamp(draft.lot.trimmingCharacters(in: .whitespacesAndNewlines))
        if !lot.isEmpty { payload["lot"] = lot }

        let printTrim = draft.printTemp.trimmingCharacters(in: .whitespacesAndNewlines)
        if let printTemp = PhoneCalculator.wholeNumber(printTrim), printTemp > 0 { payload["printTemp"] = printTemp }

        let bedTrim = draft.bedTemp.trimmingCharacters(in: .whitespacesAndNewlines)
        if let bedTemp = PhoneCalculator.wholeNumber(bedTrim), bedTemp > 0 { payload["bedTemp"] = bedTemp }

        let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        // Each roll its own key: a retry after a timeout part-way through
        // replays the rolls that landed and adds only the rest.
        let (responseData, response) = try await request(
            path: "/api/inventory",
            method: "POST",
            body: data,
            requiresPin: true,
            headers: idempotency(form: form.map { "\($0)-\(roll)" }, body: data)
        )
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw try decodeAPIError(responseData, status: (response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        struct AddResponse: Codable { let spool: InventorySpool? }
        if let decoded = try? JSONDecoder().decode(AddResponse.self, from: responseData), let spool = decoded.spool {
            return spool
        }
        throw KhaytAPIError.server(L10n.tr("error.unexpected_spool"))
    }

    func validatePairing() async throws -> ShopStatus {
        guard settings.isConfigured else { throw KhaytAPIError.notConfigured }
        let status: ShopStatus
        do {
            // The Mac itself: off its Wi-Fi, the book's status or a remembered
            // answer read "Connected. 3 jobs in the queue" (Dec 18 sweep).
            status = try await fetchStatus(fromMac: true)
        } catch let err as KhaytAPIError {
            switch err {
            case .transport, .notConfigured, .invalidURL:
                throw KhaytAPIError.server(
                    L10n.format("connection.error.reach_status", settings.displayURL)
                )
            default:
                throw err
            }
        } catch {
            throw KhaytAPIError.server(
                L10n.format("connection.error.reach_status", settings.displayURL)
            )
        }
        do {
            _ = try await get("/api/queue", requiresPin: true, as: [QueueOrder].self, remembers: false)
        } catch let err as KhaytAPIError {
            if case .unauthorized = err {
                throw KhaytAPIError.unauthorized
            }
            throw err   // `.pinTooShort` included: it says what to do
        }
        return status
    }

    func probeConnection() async throws -> ShopStatus {
        try await validatePairing()
    }

    // MARK: - HTTP

    /**
     * Every read goes through here, so this is where the app stops being blank
     * when the desktop is out of reach: a successful answer is remembered, and a
     * request that cannot reach the desktop falls back to the last one.
     *
     * The fallback is restricted to TRANSPORT failures on purpose. A 401 or a
     * 500 is the desktop answering, and serving cached data over it would hide a
     * real problem behind stale numbers — the shop would read a wrong PIN, or a
     * broken server, as "everything is fine, just a bit old". Only genuine
     * unreachability is papered over, and even then the staleness is published
     * rather than pretended away.
     */
    ///
    /// `remembers: false` is for what is only true NOW (the printers' live
    /// readings): neither stored nor served from the store.
    private func get<T: Codable>(_ path: String, requiresPin: Bool, as type: T.Type,
                                 remembers: Bool = true) async throws -> T {
        let started = ShopGate.generation
        do {
            let (data, response) = try await request(path: path, method: "GET", body: nil, requiresPin: requiresPin)
            guard let http = response as? HTTPURLResponse else { throw KhaytAPIError.transport(URLError(.badServerResponse)) }
            guard (200...299).contains(http.statusCode) else {
                throw try decodeAPIError(data, status: http.statusCode)
            }
            let value = try JSONDecoder().decode(T.self, from: data)
            guard remembers else { return value }
            await CompanionCache.shared.store(value, for: path, startedUnder: started)
            servingCachedSince = nil
            return value
        } catch {
            guard remembers, Self.isUnreachable(error),
                  let cached = await CompanionCache.shared.load(T.self, for: path) else { throw error }
            servingCachedSince = cached.storedAt
            return cached.value
        }
    }

    /// The asking task was cancelled (a screen that asked again, or went
    /// away), which `send` hands on as a transport error like any other.
    nonisolated static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if case KhaytAPIError.transport(let inner) = error { return isCancellation(inner) }
        return (error as? URLError)?.code == .cancelled
    }

    /// Could not reach the desktop at all — as opposed to reaching it and being
    /// told something. Decoding failures are excluded too: a payload we cannot
    /// read is a contract problem, and hiding it behind cached data is how it
    /// stays unnoticed (see scripts/ios-contract.sh).
    /// `nonisolated` because it inspects nothing but the error — the class is
    /// @MainActor, and inheriting that would make the rule untestable off the
    /// main actor for no reason.
    nonisolated static func isUnreachable(_ error: Error) -> Bool {
        if case KhaytAPIError.transport = error { return true }
        return error is URLError
    }

    func encodeOrderIdForPath(_ orderId: String) throws -> String {
        let trimmed = orderId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.count <= 128,
              !trimmed.contains("/"),
              !trimmed.contains("..") else {
            throw KhaytAPIError.server(L10n.tr("error.invalid_order_id"))
        }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_")
        guard let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: allowed) else {
            throw KhaytAPIError.server(L10n.tr("error.invalid_order_id"))
        }
        return encoded
    }

    // MARK: - The Mac's identity

    private struct IdentityAnswer: Decodable { let alg: String?; let publicKey: String }
    private struct ProofAnswer: Decodable { let alg: String?; let sig: String }

    /// The Mac's public key, asked with the PIN at the address the phone
    /// already uses. Nil when the Mac has none to give (a desktop without the
    /// route, a 503) or sends something that is not a key.
    func fetchIdentityKey() async -> String? {
        guard let (data, response) = try? await request(path: "/api/identity", method: "GET",
                                                         body: nil, requiresPin: true),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let answer = try? JSONDecoder().decode(IdentityAnswer.self, from: data),
              answer.alg == MacIdentity.algorithm,
              MacIdentity.publicKey(answer.publicKey) != nil else { return nil }
        return answer.publicKey
    }

    /// Whether whatever answers at `host:port` holds `key`. No PIN is sent:
    /// only a fresh nonce, and the signature is checked here.
    func proves(host: String, port: Int, key: String) async -> Bool {
        guard let base = ConnectionSettings.baseURL(host: host, port: port),
              var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return false }
        let nonce = MacIdentity.nonce()
        parts.path = "/api/proof"
        parts.queryItems = [URLQueryItem(name: "nonce", value: nonce)]
        guard let url = parts.url else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = 5
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await session.data(for: req),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let answer = try? JSONDecoder().decode(ProofAnswer.self, from: data) else { return false }
        return MacIdentity.verify(signature: answer.sig, alg: answer.alg, nonce: nonce, key: key)
    }

    private func makeURL(path: String) throws -> URL {
        guard let base = settings.baseURL else { throw KhaytAPIError.notConfigured }
        guard path.hasPrefix("/") else { throw KhaytAPIError.invalidURL }
        var components = URLComponents()
        components.scheme = base.scheme ?? "http"
        components.host = base.host
        components.port = base.port
        // Split path from query — otherwise URLComponents percent-encodes the
        // "?" into the path (%3F), breaking ?format=json and ?status= filters.
        let parts = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        components.path = String(parts[0])
        if parts.count > 1, !parts[1].isEmpty {
            components.percentEncodedQuery = String(parts[1])
        }
        guard let url = components.url else { throw KhaytAPIError.invalidURL }
        return url
    }

    /// A signed request to the Mac whose answer the caller reads whatever its
    /// status — the printer route says why in its body.
    func lanRequest(path: String, method: String) async throws -> (Data, URLResponse) {
        try await request(path: path, method: method, body: nil, requiresPin: true)
    }

    @discardableResult
    func request(path: String, method: String, body: Data?, requiresPin: Bool,
                         contentType: String = "application/json",
                         headers: [String: String] = [:], signing: Signing? = nil) async throws -> (Data, URLResponse) {
        guard headers[Self.idempotencyHeader] != nil else {
            return try await requestOnce(path: path, method: method, body: body, requiresPin: requiresPin,
                                         contentType: contentType, headers: headers, signing: signing)
        }
        // A keyed create the server is still working on answers 409 with
        // Retry-After: the same request, a moment later, gets its answer.
        var waits = 0
        while true {
            let answer = try await requestOnce(path: path, method: method, body: body, requiresPin: requiresPin,
                                               contentType: contentType, headers: headers, signing: signing)
            guard let wait = Self.inFlightWait(answer.1), waits < Self.inFlightTries else { return answer }
            waits += 1
            try await Task.sleep(for: .seconds(wait))
        }
    }

    /// How many times a keyed create waits on one still in flight before it
    /// hands the 409 on, which then reads as the server's own error.
    static let inFlightTries = 5

    /// Seconds to wait when the server says the same key is still in flight
    /// (409 with Retry-After); nil for any other answer. At most 5 seconds.
    nonisolated static func inFlightWait(_ response: URLResponse) -> Double? {
        guard let http = response as? HTTPURLResponse, http.statusCode == 409,
              let after = http.value(forHTTPHeaderField: "Retry-After"),
              let seconds = Double(after.trimmingCharacters(in: .whitespaces)), seconds.isFinite else { return nil }
        return min(5, max(0.2, seconds))
    }

    /// What a request was signed with, filled in by `request`: the device key,
    /// the nonce of the try that was ANSWERED (a retry draws a fresh one) and
    /// the request-target exactly as signed, so its answer can be checked.
    /// All nil for a request that went with the PIN or unsigned.
    final class Signing: @unchecked Sendable {
        var device: DeviceKey.Credential?
        var nonce: String?
        var target: String?
        /// Whether `data` is the Mac's signed answer to THIS request (`DeviceKey.verifiesReply`),
        /// under the nonce of the try that was answered.
        func verifies(_ http: HTTPURLResponse, _ data: Data) -> Bool {
            guard let device, let nonce else { return false }
            return DeviceKey.verifiesReply(device, nonce: nonce, status: http.statusCode, body: data,
                                           replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"))
        }
    }

    private func requestOnce(path: String, method: String, body: Data?, requiresPin: Bool,
                             contentType: String, headers: [String: String], signing: Signing? = nil) async throws -> (Data, URLResponse) {
        let url = try makeURL(path: path)
        guard requiresPin else { return try await send(url, method: method, body: body, auth: .none, contentType: contentType, headers: headers) }
        // Moved by hand to an address not proved yet: no request that needs
        // the phone's credentials goes there, signed or not (#3149 Fable, 1).
        if settings.moveUnproven, !(await proveTheMove()) {
            throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
        }
        guard let device = usableDevice else { return try await send(url, method: method, body: body, auth: .pin, contentType: contentType, headers: headers) }

        // This request's nonce, kept: a signed refusal (#2643) is signed over it.
        let nonce = MacIdentity.nonce()
        signing?.device = device
        signing?.nonce = nonce
        signing?.target = DeviceKey.requestTarget(url)
        let (data, response) = try await send(url, method: method, body: body, auth: .device(device),
                                              contentType: contentType, headers: headers, nonce: nonce)
        let status = (response as? HTTPURLResponse)?.statusCode
        if let status, (200...299).contains(status), settings.needsPairAgain {
            // A signed request went through: whatever said this phone was
            // unknown was not the Mac, or the Mac has taken it back.
            settings.needsPairAgain = false
        }
        guard status == 401 else { return (data, response) }
        switch DeviceKey.refusal(data) {
        case .unknown?:
            // ── NEVER THE PIN IN ANSWER TO A 401 ─────────────────────────
            //
            // Removed on the Mac (its PIN changed, or it was let go) — or so
            // says a reply nobody signed, which anything on the shop's Wi-Fi
            // can send. Answering it with the PIN, as this once did, handed
            // the PIN in the clear to whoever asked.
            //
            // So the answerer first proves it holds the PINNED Mac key
            // (`/api/proof`, a fresh nonce, no PIN). Proven: the Mac really
            // forgot this phone, the request fails and the phone says it needs
            // pairing again — only the person, typing the PIN, sends it. Not
            // proven, or no answer: an impostor or a network fault. Nothing
            // changes, no PIN goes anywhere, and the enrolment is kept.
            let key = settings.macIdentityKey
            if !key.isEmpty, await proves(host: settings.host, port: settings.port, key: key) {
                settings.needsPairAgain = true
                throw KhaytAPIError.unauthorized
            }
            throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
        case .clock(let now)?:
            // Believed in full only when the Mac signed it (`x-khayt-reply-mac`
            // over this request's nonce, as a signed refusal is); unsigned,
            // at most `clockOffsetLimit` (security review, Dec 9, LOW 3).
            let phoneNow = Date().timeIntervalSince1970
            if let replyMac = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "x-khayt-reply-mac"),
               DeviceKey.verifiesReply(device, nonce: nonce, status: 401, body: data, replyMac: replyMac) {
                clockOffset = TimeInterval(now) - phoneNow
            } else {
                clockOffset = Self.clockOffset(macSays: TimeInterval(now), phone: phoneNow)
            }
            // A fresh nonce for the retry, and the one its answer is signed over.
            let again = MacIdentity.nonce()
            signing?.nonce = again
            return try await send(url, method: method, body: body, auth: .device(device), contentType: contentType,
                                  headers: headers, nonce: again)
        case .replay?:
            // A fresh nonce for the retry, and the one its answer is signed over.
            let again = MacIdentity.nonce()
            signing?.nonce = again
            return try await send(url, method: method, body: body, auth: .device(device), contentType: contentType,
                                  headers: headers, nonce: again)
        case .revoked?:
            // Signed out on the Mac: never back to the PIN, never enrol.
            //
            // ── BUT ONLY WHEN THE MAC SAYS SO ────────────────────────────
            //
            // A 401 is unsigned: anything on the shop's Wi-Fi can send
            // `device-revoked`, and acting on it forgot the PIN, the
            // enrolment and the pinned key, so one forged reply signed the
            // phone out for good. As with `.unknown`, the answerer first
            // proves it holds the PINNED Mac key (`/api/proof`). Proven: the
            // Mac really signed this phone out. Not proven, or no answer:
            // nothing changes and the request fails as a network fault.
            //
            // SIGNED BY THE MAC (#2643): a Mac that has it signs the refusal
            // with `x-khayt-reply-mac` over THIS request's nonce, the status
            // and the body, under this phone's key, as /api/devices/self does.
            // That closes what the proof alone leaves open (an attacker in the
            // middle relaying /api/proof to the real Mac). A signature that is
            // present is believed only when it verifies; it is never "repaired"
            // by the proof. No signature (an older Mac, a sign-out over 256
            // ago): the /api/proof check below, as before.
            //
            // The proof alone shows the real Mac is reachable, not that it sent
            // this refusal (Opus review), which is why the signature wins.
            let replyMac = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "x-khayt-reply-mac")
            if let replyMac {
                guard DeviceKey.verifiesReply(device, nonce: nonce, status: 401, body: data, replyMac: replyMac) else {
                    throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
                }
            } else {
                // Unsigned. A Mac with #2643 refuses a LARGE upload (a photo
                // over 1 MB, a big estimate file) from its headers, before the
                // body, and that refusal carries no signature (docs/LAN_API.md).
                // So ask the small signed route and act on ITS answer.
                switch await signedRevocation(device) {
                case .revoked:
                    break   // signed and verified: signed out, below
                case .notRevoked:
                    // The Mac took a signed request: the unsigned refusal was
                    // not the Mac's word about this phone.
                    throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
                case .noSignedAnswer:
                    // An older Mac (it never signs), or an impostor. NEVER a
                    // wipe on unsigned words alone (Dev Hub, from #2643's
                    // review): the answerer proves the pinned key, and then the
                    // phone stops showing the book as live and asks to pair
                    // again, as for `.unknown`, keeping its PIN, enrolment and
                    // key. A good signed request later clears it.
                    let key = settings.macIdentityKey
                    if !key.isEmpty, await proves(host: settings.host, port: settings.port, key: key) {
                        settings.needsPairAgain = true
                        throw KhaytAPIError.unauthorized
                    }
                    throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
                }
            }
            await signedOutByTheMac(device)
            enrolNotBefore = nil
            throw KhaytAPIError.server(L10n.tr("pair.signed_out"))
        case nil:
            return (data, response)
        }
    }

    /// The Mac's verified word that it signed this phone out. With Khayt Cloud
    /// signed in, the phone keeps the shop through it. Without, the shop leaves
    /// this phone as Sign out would take it: the owner removed it, and Settings,
    /// where "Sign out" is, cannot be reached any more (review of Dec 22, M7).
    /// Changes that never reached the Mac are not thrown away unasked: then
    /// everything stays, and the pairing screen offers both ways on.
    private func signedOutByTheMac(_ device: DeviceKey.Credential) async {
        let unsent = cloud == nil ? await unsentBeforeSignOut() : nil
        // Answered twice, or paired again while that was counted: not this pairing.
        guard settings.device == device else { return }
        guard cloud == nil, unsent == 0, moneyListed == 0, !settings.isSampleShop else {
            settings.forgetMac(keepShop: cloud != nil, keepUnanswered: cloud == nil)
            // The Mac's name is gone, the shop is not: its lost payments stay listed.
            keepMoneyLinesWithTheShop()
            return
        }
        let name = heldShopName ?? "", held = holdsBookOnDisk
        unpair()
        settings.signedOutByMac = true
        // It went without being asked about, so it is said (#3547 F6).
        if held { settings.removedShop = name }
    }

    private enum Revocation { case revoked, notRevoked, noSignedAnswer }

    /// After an UNSIGNED `device-revoked`: one small signed request
    /// (`GET /api/devices/self`), whose refusal a Mac with #2643 signs over
    /// its nonce. `.revoked` only for a 401 `device-revoked` whose reply MAC
    /// verifies; `.notRevoked` when the Mac took the signed request (2xx);
    /// anything else (an older Mac's unsigned 401 or 404, no answer) is
    /// `.noSignedAnswer`.
    private func signedRevocation(_ device: DeviceKey.Credential) async -> Revocation {
        guard let url = try? makeURL(path: "/api/devices/self") else { return .noSignedAnswer }
        let nonce = MacIdentity.nonce()
        guard let (data, response) = try? await send(url, method: "GET", body: nil, auth: .device(device), nonce: nonce),
              let http = response as? HTTPURLResponse else { return .noSignedAnswer }
        if (200...299).contains(http.statusCode) { return .notRevoked }
        guard http.statusCode == 401, DeviceKey.refusal(data) == .revoked,
              DeviceKey.verifiesReply(device, nonce: nonce, status: 401, body: data,
                                      replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"))
        else { return .noSignedAnswer }
        return .revoked
    }

    private enum Auth { case none, pin, device(DeviceKey.Credential) }

    /// The enrolment, while the identity that signed it is still the pinned one.
    /// The Mac identity asked about "store-seal" this launch (`learnStoreSeal`).
    private var askedStoreSeal: String?

    private var usableDevice: DeviceKey.Credential? {
        guard let device = settings.device, !device.identityKey.isEmpty,
              device.identityKey == settings.macIdentityKey, !settings.moveUnproven else { return nil }
        return device
    }

    /// When the moved-to address was last asked to prove the pinned key.
    private var lastMoveProof: Date?

    /// After a move by hand (`moveUnproven`): ask the new address for
    /// `/api/proof` against the pinned key, at most every 30 s. Proven, the
    /// phone signs again and "Pair again" clears; not, nothing signed goes.
    func proveTheMove(now: Date = Date()) async -> Bool {
        guard settings.moveUnproven else { return true }
        let key = settings.macIdentityKey
        guard !key.isEmpty else { return false }
        if let last = lastMoveProof, now.timeIntervalSince(last) < 30 { return false }
        lastMoveProof = now
        guard await proves(host: settings.host, port: settings.port, key: key),
              settings.macIdentityKey == key else { return false }
        settings.moveUnproven = false
        settings.needsPairAgain = false
        return true
    }

    /// The Mac's clock minus this phone's, once the Mac has said (`device-clock`).
    private var clockOffset: TimeInterval = 0

    /// The most a `device-clock` answer may move this phone's signing clock.
    /// The answer is unsigned: anything on the shop's Wi-Fi can send one, and
    /// an unbounded offset let it push every signature hours out, into a
    /// window it could replay later (security review, Dec 9, LOW 3).
    nonisolated static let clockOffsetLimit: TimeInterval = 5 * 60

    nonisolated static func clockOffset(macSays mac: TimeInterval, phone: TimeInterval) -> TimeInterval {
        let offset = mac - phone
        guard offset.isFinite else { return 0 }
        return min(max(offset, -clockOffsetLimit), clockOffsetLimit)
    }

    private func send(_ url: URL, method: String, body: Data?, auth: Auth,
                      contentType: String = "application/json",
                      headers: [String: String] = [:], nonce: String? = nil) async throws -> (Data, URLResponse) {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        for (name, value) in headers { req.setValue(value, forHTTPHeaderField: name) }
        if body != nil {
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        switch auth {
        case .none:
            break
        case .pin:
            // Item 67: after the Mac's 401 pair-by-number-required the PIN
            // stays on the phone; one request an hour goes as the probe.
            if settings.pinHeld() { throw KhaytAPIError.pairByNumberRequired }
            let pin = settings.pin.trimmingCharacters(in: .whitespacesAndNewlines)
            if !pin.isEmpty { req.setValue(pin, forHTTPHeaderField: "x-khayt-pin") }
        case .device(let device):
            guard let h = DeviceKey.headers(device, method: method, url: url, body: body,
                                            now: Date().addingTimeInterval(clockOffset),
                                            nonce: nonce ?? MacIdentity.nonce()) else {
                throw KhaytAPIError.unauthorized
            }
            req.setValue(h.device, forHTTPHeaderField: "x-khayt-device")
            req.setValue(h.time, forHTTPHeaderField: "x-khayt-time")
            req.setValue(h.nonce, forHTTPHeaderField: "x-khayt-nonce")
            req.setValue(h.mac, forHTTPHeaderField: "x-khayt-mac")
            if let hash = DeviceKey.contentHash(body) { req.setValue(hash, forHTTPHeaderField: DeviceKey.contentHashHeader) }
        }

        do {
            let answer = try await session.data(for: req)
            SyncDiagnostics.macAnswered()
            // Item 67: the Mac's date for phones still on the PIN, from any
            // answer to a request that carried it (success or refusal).
            if case .pin = auth, !settings.pin.isEmpty, let http = answer.1 as? HTTPURLResponse {
                if http.statusCode == 401, KhaytAPIClient.pairingReason(answer.0) == PinPhoneGrace.reason {
                    settings.pinRefusedForPairByNumber(PinPhoneGrace.pairBy(http, body: answer.0))
                } else {
                    if (200...299).contains(http.statusCode) { settings.pinLetIn() }
                    if let date = PinPhoneGrace.pairBy(http, body: answer.0) { settings.learnPairBy(date) }
                }
            }
            return answer
        } catch {
            SyncDiagnostics.macFailed()
            throw KhaytAPIError.transport(error)
        }
    }

    // MARK: - A signed question, a signed answer

    /// One request to the paired Mac, signed by this phone, with whether the
    /// Mac SIGNED its answer (`x-khayt-reply-mac` over this request's nonce).
    /// For answers the phone shows as the shop's own facts: one nobody signed
    /// is not believed. Nil with no device key, on the sample shop, or with
    /// no answer.
    func signedLanAnswer(path: String, method: String, body: Data? = nil,
                         headers: [String: String] = [:]) async -> (status: Int, body: Data, signed: Bool)? {
        try? await signedLanCall(path: path, method: method, body: body, headers: headers)
    }

    /// `signedLanAnswer`, saying why there was no answer: `notConfigured`
    /// when this phone cannot sign, else the transport's own error.
    func signedLanCall(path: String, method: String, body: Data? = nil,
                       headers: [String: String] = [:]) async throws -> (status: Int, body: Data, signed: Bool) {
        guard !settings.isSampleShop, let device = usableDevice else { throw KhaytAPIError.notConfigured }
        let url = try makeURL(path: path)
        let nonce = MacIdentity.nonce()
        let (data, response) = try await send(url, method: method, body: body, auth: .device(device),
                                              headers: headers, nonce: nonce)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        let signed = DeviceKey.verifiesReply(device, nonce: nonce, status: http.statusCode, body: data,
                                             replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"))
        return (http.statusCode, data, signed)
    }

    // MARK: - The print's time-lapse (frame 7b)

    /// What the Mac says about a job's time-lapse, and whether the Mac SIGNED
    /// that answer (`x-khayt-reply-mac` over this request's nonce). The
    /// answer carries an address the phone may open in Safari ("Open on the
    /// printer"); anything on the shop's Wi-Fi can answer for the Mac, so an
    /// address from an unsigned answer is never offered (review of #2701).
    /// `keep`: the POST that asks the Mac to copy it ("Keep as proof").
    func jobTimelapseAnswer(orderId: String, keep: Bool = false) async -> (status: Int, body: Data, signed: Bool)? {
        // `/` would reach another route (review Dec 2, L17).
        guard let id = try? encodeOrderIdForPath(orderId) else { return nil }
        guard !settings.isSampleShop, let device = usableDevice,
              let url = try? makeURL(path: "/api/orders/\(id)/timelapse" + (keep ? "/keep" : "")) else { return nil }
        let nonce = MacIdentity.nonce()
        guard let (data, response) = try? await send(url, method: keep ? "POST" : "GET", body: nil, auth: .device(device), nonce: nonce),
              let http = response as? HTTPURLResponse else { return nil }
        let signed = DeviceKey.verifiesReply(device, nonce: nonce, status: http.statusCode, body: data,
                                             replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"))
        return (http.statusCode, data, signed)
    }

    // MARK: - A photo of the print, from this phone

    /// The Mac takes a job photo only from a phone it enrolled (signed), never
    /// on the PIN alone: `POST /api/orders/{id}/photos` (docs/LAN_API.md).
    var canAddJobPhoto: Bool { usableDevice != nil && !settings.isSampleShop && settings.can("orders:write") }

    /// Send one photo of the finished print to the Mac, which keeps it full
    /// size beside the book, makes the small copy every app shows, and adds it
    /// to the job. Then the book is pulled, so it shows here too.
    func addJobPhoto(orderId: String, jpeg: Data) async -> JobPhotoUpload {
        guard canAddJobPhoto else { return .refused("device-key-required") }
        guard let id = try? encodeOrderIdForPath(orderId),
              let (data, response) = try? await request(path: "/api/orders/\(id)/photos", method: "POST",
                                                         body: jpeg, requiresPin: true, contentType: "image/jpeg"),
              let http = response as? HTTPURLResponse else { return .refused("unreachable") }
        let reply = JobPhotoUpload.read(status: http.statusCode, body: data)
        if case .added = reply, let book { _ = try? await pullBook(into: book) }
        return reply
    }

    // MARK: - Enrolling this phone

    /// `closed`: the Mac takes a new phone only while its owner has clicked
    /// "Pair a phone" (Settings ▸ Online), and that window is shut.
    /// `locked`: this phone gave too many wrong PINs while the window was open
    /// (429 `pairing-locked`); it waits for the next window, like `closed`.
    /// `retired`: the Mac pairs phones by number only (410 `pin-pairing-retired`,
    /// `PinPairingRetired`); the PIN is never tried with it again.
    enum Enrolment: Equatable { case enrolled, unsupported, failed, closed, locked, retired }

    private struct EnrolAnswer: Decodable { let deviceId: String; let publicKey: String; let sig: String }

    /// Not before then: a Mac without the route is asked again a day later,
    /// a failed try an hour later.
    private(set) var enrolNotBefore: Date?

    /// Whether this phone should enrol now: paired, the identity pinned, no
    /// enrolment for it yet, and not asked too recently.
    func wantsEnrolment(now: Date = Date()) -> Bool {
        guard settings.isPaired, !settings.pin.isEmpty, !settings.isSampleShop, !settings.macIdentityKey.isEmpty,
              usableDevice == nil, !settings.pairsByNumberOnly else { return false }
        return enrolNotBefore.map { now >= $0 } ?? true
    }

    /// Enrol with the PIN, once, so later requests are signed instead.
    /// Needs the Mac's identity key pinned first: that is what proves the
    /// answer came from the Mac.
    @discardableResult
    func enrolDevice(name: String, now: Date = Date(), background: Bool = false) async -> Enrolment {
        let result = await enrol(name: name)
        lastEnrolment = result
        switch result {
        case .enrolled: enrolNotBefore = nil
        case .unsupported: enrolNotBefore = now.addingTimeInterval(86_400)
        // A shut window waits as long as a failure. Every try carries the PIN,
        // in the clear, and a window may stay shut for good: retrying each
        // minute would send it sixty times as often as before. Settings offers
        // "Secure this phone" for when the owner opens the window.
        case .failed, .closed, .locked: enrolNotBefore = now.addingTimeInterval(3600)
        // Never again in this pairing: the flag stops `wantsEnrolment`, and
        // `unpair()` clears it. A paired phone still on the PIN, asked in the
        // background, is offered once to pair again by number; its PIN keeps
        // working meanwhile.
        case .retired:
            enrolNotBefore = now.addingTimeInterval(3600)
            settings.markPairsByNumberOnly()
            if background { settings.offerPairingByNumberOnce() }
        }
        return result
    }

    /// How the last enrolment went, for Settings: `.closed` means the phone
    /// still signs in with the PIN until the owner opens the Mac's window.
    @Published private(set) var lastEnrolment: Enrolment?

    /// Settings' "Secure this phone": enrol now, whatever the wait.
    func secureThisPhone(name: String) async -> Enrolment {
        // The PIN is never sent to pair in a pairing whose Mac pairs by number.
        if settings.pairsByNumberOnly { return .retired }
        if settings.macIdentityKey.isEmpty, let key = await fetchIdentityKey() { settings.macIdentityKey = key }
        guard !settings.macIdentityKey.isEmpty else { return .failed }
        return await enrolDevice(name: name)
    }

    private func enrol(name: String) async -> Enrolment {
        // Whatever asks (background, typed, Secure this phone): no PIN goes out
        // to pair once this pairing's Mac has said it pairs by number.
        if settings.pairsByNumberOnly { return .retired }
        let identity = settings.macIdentityKey
        guard !identity.isEmpty, let url = try? makeURL(path: "/api/devices") else { return .failed }
        let phone = Curve25519.KeyAgreement.PrivateKey()
        let ask: [String: String] = [
            "publicKey": phone.publicKey.rawRepresentation.base64EncodedString(),
            "name": String(name.prefix(60)),
        ]
        guard let body = try? JSONEncoder().encode(ask),
              let (data, response) = try? await send(url, method: "POST", body: body, auth: .pin),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .failed }
        if PinPairingRetired.answered(status: status, body: data) { return .retired }
        if [404, 405, 503].contains(status) { return .unsupported }
        if status == 403, Self.pairingClosed(data) { return .closed }
        if status == 429, Self.pairingReason(data) == "pairing-locked" { return .locked }
        guard status == 200,
              let answer = try? JSONDecoder().decode(EnrolAnswer.self, from: data),
              // The PIN or the Mac may have changed while this was in flight.
              settings.macIdentityKey == identity,
              let credential = DeviceKey.credential(deviceId: answer.deviceId, macPublic: answer.publicKey,
                                                    sig: answer.sig, phonePrivate: phone,
                                                    identityKey: identity) else { return .failed }
        settings.device = credential
        // Enrolled on the owner PIN: the owner, as before roles (D-P1).
        settings.pairedByCode = false
        settings.deviceRole = nil
        // Signed from here on: the PIN is not kept for a reply to ask for.
        settings.dropPinAfterEnrolment()
        return .enrolled
    }

    /// After the person typed the PIN (pairing, or "Pair again"): pin the
    /// Mac's key, then enrol. Nil when the Mac has no key to give or no
    /// device route: the phone pairs on the PIN, as an older desktop needs.
    /// A shut or locked pairing window lets the pinned key go again, so the
    /// next try starts clean.
    func enrolWithTypedPin(name: String) async -> Enrolment? {
        if settings.pairsByNumberOnly { settings.macIdentityKey = ""; return .retired }
        if settings.macIdentityKey.isEmpty, let key = await fetchIdentityKey() {
            settings.macIdentityKey = key
        }
        guard !settings.macIdentityKey.isEmpty else { return nil }
        let result = await enrolDevice(name: name)
        if result == .closed || result == .locked || result == .retired { settings.macIdentityKey = "" }
        return result
    }

    /// "Pair again", from the banner: the Mac no longer knows this phone, or
    /// it moved to an address that could not prove itself. The PIN is the
    /// one just typed, sent where the person chose to send it — never one
    /// the phone kept.
    func pairAgain(pin: String, name: String) async throws -> Enrolment? {
        // Not even to check it: after a move nobody proved, the address may
        // not be the Mac at all (security review of #3104, item 1).
        if settings.pairsByNumberOnly { return .retired }
        // Proved again right before the PIN goes (#3149 Fable, follow-up):
        // the sheet's proof came before the owner typed, and the address may
        // have changed hands since. A pinned key that is not proved here gets
        // no PIN.
        let pinned = settings.macIdentityKey
        if !pinned.isEmpty, !(await proves(host: settings.host, port: settings.port, key: pinned)) {
            throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
        }
        // A new PIN lets the old enrolment and pinned key go (see
        // `ConnectionSettings.pin`), so this asks with the PIN itself — and
        // asks the Mac, not the book, which would say yes to any PIN.
        settings.pin = pin.trimmingCharacters(in: .whitespacesAndNewlines)
        let (data, response) = try await request(path: "/api/queue", method: "GET", body: nil, requiresPin: true)
        try ensureOK(data, response)
        return await enrolWithTypedPin(name: name)
    }

    private func ensureOK(_ data: Data, _ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        guard (200...299).contains(http.statusCode) else {
            throw try decodeAPIError(data, status: http.statusCode)
        }
    }

    private func decodeAPIError(_ data: Data, status: Int) throws -> KhaytAPIError {
        if status == 401 { return Self.unauthorizedKind(data) }
        // Locked out of the Mac's pairing window, on ANY PIN-checked route
        // while it is open: say what to do, in this app's words.
        if status == 429, Self.pairingReason(data) == "pairing-locked" { return .server(L10n.tr("pair.window_locked")) }
        if let decoded = try? JSONDecoder().decode(APIErrorResponse.self, from: data),
           let msg = decoded.error, !msg.isEmpty {
            return .server(msg)
        }
        return .server(L10n.format("api.request_failed", status))
    }
}

extension KhaytAPIClient {
    /// The Mac's "no pairing window is open" answer to `POST /api/devices`.
    nonisolated static func pairingClosed(_ body: Data) -> Bool { pairingReason(body) == "pairing-closed" }

    /// The `reason` of a refusal, when it carries one.
    nonisolated static func pairingReason(_ body: Data) -> String? {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let reason)? = o["reason"] else { return nil }
        return reason
    }

    /// Which 401 this is. The native Mac refuses an owner PIN shorter than 8
    /// characters with its own reason (#1713); that is not a wrong PIN, and
    /// telling a shop "that PIN was refused" would send it hunting for a typo.
    /// A `reason` code is preferred; the sentence is the fallback for a Mac
    /// that does not send one.
    nonisolated static func unauthorizedKind(_ body: Data) -> KhaytAPIError {
        if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body) {
            if case .string(let reason)? = o["reason"], reason == PinPhoneGrace.reason { return .pairByNumberRequired }
            if case .string(let reason)? = o["reason"], reason == "pin-too-short" { return .pinTooShort }
            if case .string(let error)? = o["error"], error.lowercased().contains("too short") { return .pinTooShort }
        }
        return .unauthorized
    }
}

extension ISO8601DateFormatter {
    /// `new Date().toISOString()` — what `StoreWriter.iso` writes.
    static let withFractions: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

/// Where this phone's APNs token is kept between launches, and how long a
/// registration counts as fresh.
enum PushRegistration {
    static let log = Logger(subsystem: "com.khaytapp.companion", category: "push")
    static let tokenKey = "khayt.push.token"
    /// Opening the app re-registers no more often than this.
    static let fresh: TimeInterval = 10 * 60

    struct Refused: Error, CustomStringConvertible {
        let status: Int
        var description: String { "HTTP \(status)" }
    }

    static func savedToken(_ defaults: UserDefaults = .standard) -> Data? {
        defaults.data(forKey: tokenKey)
    }

    static func save(token: Data?, _ defaults: UserDefaults = .standard) {
        if let token { defaults.set(token, forKey: tokenKey) } else { defaults.removeObject(forKey: tokenKey) }
    }
}

// MARK: - Pairing by a number approved on the Mac (C1 + C9)

extension KhaytAPIClient {
    /// How starting a code pairing went.
    enum CodePairStart: Equatable {
        /// Show `check` (6 digits) and poll until someone at the Mac decides.
        case number(CodePairTicket)
        /// The Mac has no code pairing (404/405, or a v1 answer): offer the PIN.
        case unsupported
        /// No "Pair a phone" window is open on the Mac.
        case closed
        /// The Mac is pairing something else; try again in a moment.
        case busy
        /// The Mac's answer did not check out (signature, key, ids), or the
        /// reveal was refused. Nothing is shown; start again.
        case refused
        /// A Mac signed the offer, but not the one this phone knows: set up
        /// again, most likely. Pairing with it means signing out first.
        case otherMac
        case unreachable
    }

    /// One code pairing in flight: the phone's key, the Mac's offer and the number.
    struct CodePairTicket: Equatable, Sendable {
        let pairing: CodePairing
        let offer: PairOffer
        let check: String
        static func == (a: Self, b: Self) -> Bool { a.offer == b.offer && a.check == b.check }
    }

    enum CodePairState: Equatable { case waiting, approved, denied, expired, unknown, unreachable }

    /// Steps 1–3: commit, check the Mac's signed offer, reveal. No PIN.
    func startCodePairing(name: String, version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0") async -> CodePairStart {
        guard !settings.isSampleShop, let url = try? makeURL(path: "/api/devices/pair") else { return .unreachable }
        let pairing = CodePairing()
        guard let body = try? JSONEncoder().encode(pairing.startBody(name: name, version: version)),
              let (data, response) = try? await send(url, method: "POST", body: body, auth: .none),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .unreachable }
        // Only an answer that is recognisably the route's marks this pairing as
        // by number (review of #3104, item 2): a desktop before v4.12.0 answers
        // from its PIN gate, 401/403, and keeps its PIN link. Anything else is
        // unknown: refused, nothing remembered.
        switch status {
        case 404, 405: return .unsupported
        case 400 where Self.pairingReason(data) == "pairing-upgrade": return .unsupported
        case 403 where Self.pairingReason(data) == "pairing-closed":
            settings.markPairsByNumberOnly(); return .closed
        case 409 where Self.pairingReason(data) == "pairing-busy":
            settings.markPairsByNumberOnly(); return .busy
        case 200: break
        default: return .refused
        }
        guard let offer = try? JSONDecoder().decode(PairOffer.self, from: data),
              case .success(let check) = pairing.accept(offer) else { return .refused }
        // Pairing again over a phone that knows its Mac's key (review item 4):
        // only that Mac. Another key is something else answering.
        guard settings.macIdentityKey.isEmpty || offer.identity == settings.macIdentityKey else { return .otherMac }
        settings.markPairsByNumberOnly()
        guard let revealURL = try? makeURL(path: "/api/devices/pair/\(offer.pairId)/reveal"),
              let reveal = try? JSONEncoder().encode(pairing.revealBody),
              let (answer, revealed) = try? await send(revealURL, method: "POST", body: reveal, auth: .none,
                                                        headers: ["x-khayt-poll": offer.pollSecret]),
              (revealed as? HTTPURLResponse)?.statusCode == 200,
              Self.pairState(answer) == .waiting else { return .refused }
        return .number(CodePairTicket(pairing: pairing, offer: offer, check: check))
    }

    /// Step 4: what the Mac decided so far.
    func pollCodePairing(_ ticket: CodePairTicket) async -> CodePairState {
        guard let url = try? makeURL(path: "/api/devices/pair/\(ticket.offer.pairId)"),
              let (data, response) = try? await send(url, method: "GET", body: nil, auth: .none,
                                                     headers: ["x-khayt-poll": ticket.offer.pollSecret]),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .unreachable }
        if status == 404 { return .unknown }
        return status == 200 ? (Self.pairState(data) ?? .unknown) : .unknown
    }

    /// What giving a number up told the Mac (`DELETE /api/devices/pair/<pairId>`, #2631).
    enum CodePairCancel: Equatable {
        /// The Mac dropped the request and went back to waiting.
        case cancelled
        /// Too late: someone at the Mac had already approved this phone. An
        /// approval is not undone by a cancel, so the phone finishes it.
        case approved
        /// Already denied or run out: nothing to give up.
        case denied, expired
        /// A wrong id or secret (404), or an answer that is not the route's.
        case unknown
        case unreachable
    }

    /// Gives this phone's own pairing request up, so the Mac stops showing
    /// the number (Cancel, Use the PIN, or the screen going away). Unsigned,
    /// like the poll: the poll secret is what says the request is this phone's.
    func cancelCodePairing(_ ticket: CodePairTicket) async -> CodePairCancel {
        guard let url = try? makeURL(path: "/api/devices/pair/\(ticket.offer.pairId)"),
              let (data, response) = try? await send(url, method: "DELETE", body: nil, auth: .none,
                                                     headers: ["x-khayt-poll": ticket.offer.pollSecret]),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .unreachable }
        return Self.cancelAnswer(status: status, body: data)
    }

    nonisolated static func cancelAnswer(status: Int, body: Data) -> CodePairCancel {
        var state: String?
        if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
           case .string(let s)? = o["state"] { state = s }
        switch (status, state) {
        case (200, "cancelled"?): return .cancelled
        case (409, "approved"?): return .approved
        case (409, "denied"?): return .denied
        case (409, "expired"?): return .expired
        default: return .unknown
        }
    }

    /// Step 5, after `.approved`. The poll is unsigned, so the approval is
    /// PROVED first, with one request signed by the new key (`GET
    /// /api/devices/self`): only a Mac that enrolled this exact key answers it.
    /// Nothing in the settings changes until then. Then: the PIN goes (without
    /// the PIN's didSet throwing the new enrolment away), the identity that
    /// signed the offer is pinned, the key kept, the role taken.
    @discardableResult
    /// `stillWanted` is asked after the Mac answers and before anything is
    /// written: a person who cancelled meanwhile keeps the phone as it was.
    func finishCodePairing(_ ticket: CodePairTicket, markPaired: Bool = true,
                           stillWanted: () -> Bool = { true }) async -> Bool {
        // The same Mac as the phone already knows, or none yet (review item 4).
        guard settings.macIdentityKey.isEmpty || ticket.offer.identity == settings.macIdentityKey,
              let credential = ticket.pairing.credential(ticket.offer),
              case .some(let role) = await deviceSelf(credential),
              !Task.isCancelled, stillWanted() else { return false }
        settings.dropPinAfterEnrolment()
        settings.signedOutByMac = false
        settings.needsPairAgain = false
        // Identity first: changing it drops any older enrolment (its didSet).
        settings.macIdentityKey = ticket.offer.identity
        settings.device = credential
        settings.pairedByCode = true
        settings.deviceRole = role
        // Nothing is sent to a Mac just paired before a pull has shown whose
        // book it keeps (sync audit P1b).
        settings.pullBeforeSend = true
        // The approved screen says which role first; its Continue marks the
        // phone paired (frame "Pair 2 · Approved").
        if markPaired { settings.isPaired = true }
        // A new pairing is a new demotion, if it is one: forget anything held.
        floorTracesForgotten = false
        followRole()
        return usableDevice == credential
    }

    /// The role the Mac holds for `credential`, from a signed request: nil when
    /// the Mac did not answer 200 (not enrolled, unreachable), `.some(nil)` for
    /// an answer with no role. A role that is not text reads as "viewer".
    private func deviceSelf(_ credential: DeviceKey.Credential) async -> String?? {
        guard let answer = await deviceSelfAnswer(credential) else { return nil }
        switch answer["role"] {
        case .string(let r)?: return .some(r)
        case nil, .null?: return .some(nil)
        default: return .some("viewer")
        }
    }

    /// The whole signed `/api/devices/self` answer, or nil when the Mac did
    /// not answer 200 with a reply MAC that verifies.
    private func deviceSelfAnswer(_ credential: DeviceKey.Credential) async -> [String: JSONValue]? {
        // The role is believed only when the Mac signed this very answer
        // (`x-khayt-reply-mac` over this request's nonce): a forged "owner"
        // from something else on the Wi-Fi would otherwise make this phone
        // ask for the book and show prices it was never meant to hold.
        let nonce = MacIdentity.nonce()
        guard let url = try? makeURL(path: "/api/devices/self"),
              let (data, response) = try? await send(url, method: "GET", body: nil, auth: .device(credential),
                                                     nonce: nonce),
              let http = response as? HTTPURLResponse, http.statusCode == 200,
              DeviceKey.verifiesReply(credential, nonce: nonce, status: 200, body: data,
                                      replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac")),
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        // Verified: the Mac's own word on whether it signs its deltas answers,
        // under the identity the verifying key was enrolled with.
        let can = PhoneNetworkSwitch.can(.object(o))
        noteSignsDeltas(can.contains(Self.signsDeltasCapability), identity: credential.identityKey)
        // Verified: whether the host builds a copy of a job for this phone.
        noteDuplicates(can.contains(DuplicateAsk.capability), identity: credential.identityKey)
        // Verified: the Mac's own word that it seals the book. Only ever SET,
        // and under the identity the verifying key was enrolled with.
        if can.contains(Self.storeSealCapability) {
            noteStoreSeal(identity: credential.identityKey)
        }
        // Verified: the computer that owns the invoice counter, named on the
        // jobs this phone makes (InvoiceOwner), under the identity the
        // verifying key was enrolled with.
        if credential.identityKey == settings.macIdentityKey {
            let was = InvoiceOwner.owner(for: credential.identityKey)
            InvoiceOwner.note(o, identity: credential.identityKey)
            if let was, let now = InvoiceOwner.owner(for: credential.identityKey), now != was {
                await remarkOwnJobs(from: was, to: now)
            }
        }
        return o
    }

    /// The paired host named a new computer id: this phone's own jobs still owed by the old one
    /// name the new one (InvoiceOwner.remark), written as a shop rule applying itself.
    private func remarkOwnJobs(from old: String, to new: String) async {
        guard invoiceNumberOwner == new, let book = writableBook, book.exists else { return }
        for _ in 0..<3 {
            guard let store = try? book.read() else { return }
            var copy = store
            let own = InvoiceOwner.ownJobs(EditJournal.read(book))
            guard !InvoiceOwner.remark(&copy, own: own, from: old, to: new).isEmpty else { return }
            if (try? book.swap(from: store, to: copy, as: BookEdit(.settle))) == true {
                await refreshPendingCount()
                return
            }
        }
    }

    /// The computer that numbers the jobs this phone makes (InvoiceOwner): the
    /// paired host's own id, from its signed answer. Nil when there is none to
    /// name (Khayt Cloud only, an older host, the sample shop): nothing is marked.
    ///
    /// Only for the book this host's own pull made (Fable, #3493 PR C MED 6): a phone just paired
    /// to another computer, still holding the old one's book (`pullBeforeSend`), names nobody.
    var invoiceNumberOwner: String? {
        Self.numberOwner(sample: settings.isSampleShop, identity: settings.macIdentityKey,
                         bookIdentity: settings.bookMacIdentity, pullBeforeSend: settings.pullBeforeSend)
    }

    nonisolated static func numberOwner(sample: Bool, identity: String, bookIdentity: String,
                                        pullBeforeSend: Bool) -> String? {
        guard !sample, !pullBeforeSend, !identity.isEmpty, identity == bookIdentity else { return nil }
        return InvoiceOwner.owner(for: identity)
    }

    // MARK: - Signed deltas answers (M3, #3237)

    /// In the signed `can` of `/api/devices/self` when the Mac signs every
    /// `/api/store/deltas` answer to a key-paired phone (docs/LAN_API.md).
    nonisolated static let signsDeltasCapability = "signs-deltas"
    /// The Mac identity that said so, verified. Sticky: only a VERIFIED answer
    /// without the capability clears it, so an answer stripped or forged on
    /// the way can never turn the check below off again.
    nonisolated static let signsDeltasKey = "khayt.macSignsDeltas"

    /// Whether the paired Mac signs its deltas answers: then an unsigned one
    /// is not the Mac's, and marks nothing delivered.
    var macSignsDeltas: Bool {
        let key = settings.macIdentityKey
        return !key.isEmpty && UserDefaults.standard.string(forKey: Self.signsDeltasKey) == key
    }

    /// Recorded (or cleared) for `identity`, the identity key of the credential
    /// whose reply MAC verified, and only while that is still the Mac pinned now.
    private func noteSignsDeltas(_ signs: Bool, identity: String) {
        let key = settings.macIdentityKey
        guard !key.isEmpty, identity == key else { return }
        if signs { UserDefaults.standard.set(key, forKey: Self.signsDeltasKey) }
        else if UserDefaults.standard.string(forKey: Self.signsDeltasKey) == key {
            UserDefaults.standard.removeObject(forKey: Self.signsDeltasKey)
        }
    }

    // MARK: - Duplicate a job (duplicate-job-lan.md §5)

    /// The host identity that said, verified, that it serves
    /// `POST /api/orders/:id/duplicate`. Sticky as `signs-deltas`: only a
    /// VERIFIED answer without it clears it; another host never matches.
    nonisolated static let duplicatesKey = "khayt.macDuplicates"

    var macDuplicates: Bool {
        let key = settings.macIdentityKey
        return !key.isEmpty && UserDefaults.standard.string(forKey: Self.duplicatesKey) == key
    }

    private func noteDuplicates(_ serves: Bool, identity: String) {
        let key = settings.macIdentityKey
        guard !key.isEmpty, identity == key else { return }
        if serves { UserDefaults.standard.set(key, forKey: Self.duplicatesKey) }
        else if UserDefaults.standard.string(forKey: Self.duplicatesKey) == key {
            UserDefaults.standard.removeObject(forKey: Self.duplicatesKey)
        }
    }

    /// The host this launch already asked whether it duplicates.
    var askedDuplicates: String? {
        get { Self.askedDuplicatesStore }
        set { Self.askedDuplicatesStore = newValue }
    }
    private static var askedDuplicatesStore: String?

    /// Once per launch per host, before the menu offers Duplicate: the signed
    /// `/api/devices/self`. A dropped or forged answer leaves it open.
    func learnDuplicates() async {
        guard !settings.isSampleShop, let device = usableDevice,
              askedDuplicates != settings.macIdentityKey else { return }
        let identity = settings.macIdentityKey
        if await deviceSelfAnswer(device) != nil { askedDuplicates = identity }
    }

    /// Before a send: once per launch per Mac, a key-paired phone asks the
    /// signed `/api/devices/self`, which records `signs-deltas`.
    private func learnSignsDeltas() async {
        guard !settings.isSampleShop, let device = usableDevice, !macSignsDeltas,
              askedSignsDeltas != settings.macIdentityKey else { return }
        let identity = settings.macIdentityKey
        // Settled for this launch only by a VERIFIED answer (as learnStoreSeal):
        // a dropped or forged one leaves the question open for the next send.
        if await deviceSelfAnswer(device) != nil { askedSignsDeltas = identity }
    }


    // MARK: - The sealed book (#3151, #3225)

    /// In the signed `can` of `/api/devices/self` when the Mac answers
    /// `GET /api/store?seal=1` signed and sealed (docs/LAN_API.md).
    nonisolated static let storeSealCapability = "store-seal"
    /// The Mac identity that said so, verified. STICKY: a later answer
    /// without it is a downgrade, never a reason to ask for the book in the
    /// clear again. Cleared only on unpair or when the Mac signs this phone
    /// out; a different Mac identity never matches it.
    nonisolated static let storeSealKey = "khayt.macSealsStore"

    /// Whether the paired Mac has said, signed, that it seals the book.
    var macSealsStore: Bool {
        let key = settings.macIdentityKey
        return !key.isEmpty && UserDefaults.standard.string(forKey: Self.storeSealKey) == key
    }

    /// Recorded for `identity`, the identity key of the credential whose reply
    /// MAC verified, and only while that is still the Mac pinned now.
    private func noteStoreSeal(identity: String) {
        guard !identity.isEmpty, identity == settings.macIdentityKey else { return }
        UserDefaults.standard.set(identity, forKey: Self.storeSealKey)
    }

    /// Before a book read: once per launch per Mac, a key-paired phone that
    /// has not seen "store-seal" asks the signed `/api/devices/self`. Never
    /// mDNS: its TXT is unsigned and strippable.
    private func learnStoreSeal() async {
        guard !settings.isSampleShop, let device = usableDevice, !macSealsStore,
              askedStoreSeal != settings.macIdentityKey else { return }
        let identity = settings.macIdentityKey
        // Settled for this launch only by a VERIFIED answer: a dropped or
        // forged one leaves the question open for the next read.
        if await deviceSelfAnswer(device) != nil { askedStoreSeal = identity }
    }

    /// `GET /api/store` (or `/api/store/settings`), sealed once the Mac has
    /// said it seals. Returns the book's bytes (opened) with the answer, or the answer as it came from a
    /// Mac that does not seal yet. Once asked with `seal=1` there is NO
    /// FALLBACK: only a signed envelope that opens is taken; the Mac's signed
    /// 401/403 goes on to the usual refusal handling; anything else (unsigned,
    /// plain, a signed 400 or 500, an envelope that does not open) is a
    /// network fault, and is never asked again without `seal=1`.
    func storeAnswer(path: String = "/api/store") async throws -> (Data, HTTPURLResponse) {
        await learnStoreSeal()
        // Decided from the sticky flag ALONE (#3241 review, MED). Not from
        // `usableDevice`, which is nil while a hand move waits on its proof:
        // `request` proves the move and then signs, and a plain request there
        // was a signed plain book handed through whoever the move pointed at.
        let sealed = macSealsStore
        if sealed {
            // The Mac seals, and this phone holds no key enrolled with it: a
            // fault. Never the book in the clear, and never the PIN with seal.
            guard let device = settings.device, device.identityKey == settings.macIdentityKey else {
                Self.sealLog.error("sealed book refused: no-key")
                throw KhaytAPIError.transport(URLError(.userAuthenticationRequired))
            }
        }
        let signing = Signing()
        let (data, response) = try await request(path: sealed ? path + "?seal=1" : path, method: "GET",
                                                 body: nil, requiresPin: true, signing: signing)
        guard let http = response as? HTTPURLResponse else {
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
        guard sealed else { return (data, http) }
        switch Self.storeVerdict(signing, status: http.statusCode,
                                 replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"), body: data) {
        case .accept(_, let book):
            return (book, http)
        case .refusal:
            return (data, http)
        case .refuse(let why):
            Self.sealLog.error("sealed book refused: \(why, privacy: .public)")
            throw KhaytAPIError.transport(URLError(.badServerResponse))
        }
    }

    nonisolated static let sealLog = Logger(subsystem: "com.khaytapp.companion", category: "store-seal")

    /// The phone's verdict (KhaytCore `LanStoreSeal.phoneVerdict`) on the
    /// answer to the request `signing` describes. Whether seal was asked is
    /// read from the target the phone SIGNED, never from `x-khayt-sealed`.
    /// Not signed with a device key (it went with the PIN): refused.
    nonisolated static func storeVerdict(_ signing: Signing, status: Int, replyMac: String?,
                                         body: Data) -> LanStoreSeal.Verdict {
        guard let device = signing.device, let nonce = signing.nonce, let target = signing.target,
              let key = Data(base64Encoded: device.key), key.count == 32 else { return .refuse("unsigned") }
        return LanStoreSeal.phoneVerdict(deviceKey: key, method: "GET", target: target, nonce: nonce,
                                         status: status, replyMacHeader: replyMac, body: body)
    }


    // MARK: - The shop's "Make no internet calls", from the owner's phone (1B)

    /// Ask the Mac what else it serves for this phone (`can`, signed). No
    /// device key, no answer or an unsigned one: nothing, so the page stays
    /// read-only. Asked when Settings › Internet use opens.
    func refreshMacCan() async {
        #if DEBUG
        if let grants = Self.debugGrants { macCan = grants; return }
        #endif
        guard !settings.isSampleShop, let device = usableDevice,
              let answer = await deviceSelfAnswer(device) else { macCan = []; return }
        macCan = PhoneNetworkSwitch.can(.object(answer))
        let computer: String? = if case .string(let c)? = answer["computer"] { c } else { nil }
        PrinterSend.remember(can: macCan, computer: computer, identity: settings.macIdentityKey)
    }

    /// Flip the shop's switch through the Mac. Signed by this phone's key;
    /// the answer is believed only with the Mac's reply MAC over this nonce.
    /// On done the Mac's settings are read again, so the gate follows at once.
    func setShopOffline(_ offline: Bool, showing: PhoneNetworkSwitch.Showing) async -> PhoneNetworkSwitch.Outcome {
        guard !settings.isSampleShop else { return .readOnly }
        guard let device = usableDevice, let url = try? makeURL(path: PhoneNetworkSwitch.path) else { return .unsupported }
        let nonce = MacIdentity.nonce()
        let body = PhoneNetworkSwitch.body(offline: offline, showing: showing)
        var outcome = PhoneNetworkSwitch.Outcome.failed
        if let (data, response) = try? await send(url, method: "POST", body: body, auth: .device(device), nonce: nonce),
           let http = response as? HTTPURLResponse {
            let verified = DeviceKey.verifiesReply(device, nonce: nonce, status: http.statusCode, body: data,
                                                   replyMac: http.value(forHTTPHeaderField: "x-khayt-reply-mac"))
            outcome = PhoneNetworkSwitch.outcome(status: http.statusCode, body: data, verified: verified)
        }
        switch outcome {
        case .unsupported, .notOwner:
            await refreshMacCan()
        case .readOnly, .busy:
            break
        default:
            // Done, changed, not saved, and also no answer or an unsigned
            // one: the Mac may have made the change even when the phone
            // never heard so, so its settings are read again every time.
            if let book { await refreshMacSettings(into: book) }
        }
        return outcome
    }

    /// Keep the screens in step with the role the Mac holds (a role change on
    /// the Mac takes effect at its next request anyway). Only a code-paired
    /// phone has a role to read: a phone enrolled on the owner PIN is the
    /// owner, and no reply can make it less.
    ///
    /// The answer is believed only with a reply MAC that verifies over this
    /// request's nonce (`deviceSelf`): something else on the Wi-Fi cannot
    /// raise this phone to owner, nor push it down to a floor phone.
    func refreshDeviceRole() async {
        guard settings.pairedByCode, let device = usableDevice,
              case .some(let role) = await deviceSelf(device) else { return }
        settings.deviceRole = role
        followRole()
    }

    /// After the role may have changed: a floor phone forgets its book, and a
    /// phone raised back to manager or owner may be demoted (and forget its
    /// traces) again later.
    func followRole() {
        if settings.mayHoldBook { floorTracesForgotten = false } else { forgetBookForFloorMode() }
    }

    /// Whether the shop's traces were forgotten for the current demotion. Kept
    /// on disk, so a relaunch while edits still wait does not wipe again.
    nonisolated static let floorTracesForgottenKey = "khayt.floorTracesForgotten"
    var floorTracesForgotten: Bool {
        get { UserDefaults.standard.bool(forKey: Self.floorTracesForgottenKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.floorTracesForgottenKey) }
    }
    /// D-P6 a: an operator or viewer phone keeps no book, nor anything taken
    /// from one: the book with its rollback copy, the cached answers (clients,
    /// orders, stock), the library pictures and the shop's traces (Spotlight,
    /// the feed, widgets), as unpairing clears them. Never while edits are
    /// waiting to be sent: those are the person's work, not the shop's book.
    func forgetBookForFloorMode() {
        // Only on the way down (a book is held): a floor phone's own cached
        // answers are what it is allowed to see, and clearing them each round
        // would leave its screens blank offline.
        guard settings.pairedByCode, !settings.mayHoldBook, !settings.isSampleShop,
              holdsBookOnDisk || holdsBook else { return }
        // What the book left behind outside it goes at once, edits waiting or
        // not (M2): Spotlight, the feed and the widgets name customers, and a
        // floor phone shows none of them. ONCE per demotion: while edits wait
        // (a floor phone cannot send them: /api/store/deltas needs
        // `book:write`), this runs every round, and each run would also
        // delete the print alerts and reminders the phone has posted since.
        if !floorTracesForgotten {
            floorTracesForgotten = true
            forgetTraces()
            // Names customers too, and a floor phone shows none of them.
            notKeptNames = []
        }
        // The book itself waits for its edits to be sent, and goes the moment
        // they are (`refreshEverywhere` asks again right after a send).
        guard pendingCount == 0 else { return }
        // Nor while edits are with the owner (item 12): they are not counted
        // as pending (nothing sends them), but they are still this person's
        // work, kept until the Mac confirms each was cleared. An unreadable
        // hold file keeps the book too.
        if let book, (try? ImportHold.read(book))?.isEmpty != true { return }
        book?.forget()
        Task { await CompanionCache.shared.clear() }
        Task { await LibraryThumbs.shared.clear() }
        refreshHoldsBook()
    }

    nonisolated static func pairState(_ body: Data) -> CodePairState? {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .string(let s)? = o["state"] else { return nil }
        switch s {
        case "waiting": return .waiting
        case "approved": return .approved
        case "denied": return .denied
        case "expired": return .expired
        default: return .unknown
        }
    }
}

/// A stage move the Mac did not answer (`updateOrderStatus`), after asking
/// it what the job says now.
/// A failed print sent to the Mac with no answer back: it may be logged
/// there. Tapping Log again sends the same key, which the Mac replays.
struct WasteUnconfirmed: Error, LocalizedError, Equatable {
    var errorDescription: String? { L10n.tr("waste.unconfirmed") }
}

/// A changed retry after an unanswered send, when the Mac's book shows the
/// first one did land: nothing more is sent (no second row, no second
/// deduction); a change is made on the Mac.
struct WasteAlreadyLogged: Error, LocalizedError, Equatable {
    var errorDescription: String? { L10n.tr("waste.first_logged") }
}

enum MoveUnconfirmed: Error, LocalizedError, Equatable {
    /// The Mac answered the re-read: the job is not at the new stage.
    case notMoved
    /// The Mac did not answer that either: the move may have saved.
    case unknown

    var errorDescription: String? {
        switch self {
        case .notMoved: return L10n.tr("move.unconfirmed.not_moved")
        case .unknown: return L10n.tr("move.unconfirmed.unknown")
        }
    }
}

import Foundation
import os
import KhaytCore

/**
 * Syncing this phone's book through Khayt Cloud, for when the Mac is not on
 * the same Wi-Fi.
 *
 * ── THE SAME CLIENT AS THE MAC ────────────────────────────────────────────
 *
 * Every request goes through `CloudReader.request` in KhaytCore — the Mac's
 * own client, moved there so this phone would not grow a second one. It sends
 * `x-delta-capable` on every call, which is not a detail: khayt-cloud records
 * the capability per device, and ONE device that omits it closes the delta
 * gate for the whole shop and sends every Mac back to uploading its entire
 * book on each save (`docs/api-contract.md`, "Common headers").
 *
 * ── THIS PHONE NEVER UPLOADS A WHOLE STORE ────────────────────────────────
 *
 * `PUT /store` replaces the cloud's copy and drops the delta chain. The phone
 * holds a SLICE of the shop (`BookScope`), so a whole store from here would
 * be the slice — every older order the phone never carried would be gone for
 * every device. So this file appends (`POST /deltas`) and nothing else. When
 * the chain is full (`409 compact`) or the shop takes no deltas (404), the
 * changes stay on the phone, counted, and the Mac — which holds everything —
 * is the one that compacts.
 *
 * ── ONE BOOK, ONE BASELINE, TWO WAYS HOME ─────────────────────────────────
 *
 * What is pending is `changesToSend(book, baseline)`, whichever way it goes.
 * A pull folds the cloud's changes into the book AND the baseline, so what
 * arrived from the cloud is never mistaken for an edit made here and sent
 * straight back. A send that the cloud accepts makes the baseline the book,
 * as a send the Mac accepts does.
 */
@MainActor
struct CloudSync {

    let book: CompanionBook
    let engine: KhaytEngine
    var fetch: (URLRequest) async throws -> (Data, URLResponse) = { try await ShopHTTP.session.data(for: $0) }

    /// `fetch`, with this phone's word that it settles ties safely, on every
    /// request for the shop's book.
    ///
    /// Two copies of one record can meet at the same rev. A device that keeps
    /// one of them there, unsent, strands an edit when others raise the copy
    /// they kept (`stampTies`), so the cloud lets them do that only once EVERY
    /// device has said this (khayt-cloud `docs/api-contract.md`, X-Tie-Stamp),
    /// and one request without it closes that for months. This phone keeps
    /// nothing at the cloud's rev: its own edit goes one above it
    /// (`BookReader.keepConflicts`) and waits for the computer or is named as
    /// lost, never sent over a copy it was not made from (`staleEdits`), and
    /// a copy raised with nothing else changed moves the edit onto it
    /// (`BookReader.pageOnly`). So `tieStamp` in a reply changes nothing here.
    private func fetchBook(_ request: URLRequest) async throws -> (Data, URLResponse) {
        var r = request
        r.setValue("1", forHTTPHeaderField: "x-tie-stamp")
        return try await fetch(r)
    }
    /// Told which of this phone's unsent edits (`collection/id`) a pull
    /// replaced with the cloud's copy (`BookReader.notKeptKeys`), so the phone
    /// can say so as it does for the Mac's pull (#2914 follow-up), and not say
    /// the same record twice (#2933 follow-up).
    var notKept: (Set<String>) -> Void = { _ in }
    /// The same records, before any are settled another way: a payment or a
    /// refund among them is said with its figure (`MoneyNotKept.swift`).
    /// With what waited as the book was swapped (the swap prunes the journal).
    var moneyNotKept: (Set<String>, MoneyWaiting) -> Void = { _, _ in }
    /// A Mac is paired: an edit made from an older copy waits for its route
    /// (`withheldForMac`). With none, nothing would ever judge it, so the
    /// cloud's copy is taken and the loss said by name (`notKept`).
    var macPaired = true
    /// The book came from a Mac this phone is no longer paired with, so its
    /// waiting changes are that shop's (`pull`).
    var editsAreAMacs = false
    /// A Mac is paired and nobody has said on this phone that the shop signed
    /// in to is the Mac's (`KhaytAPIClient.confirmCloudShop`): a first pull
    /// that cannot tell asks, and adopts nothing (`Refusal.whichShop`).
    var asksWhichShop = false
    /// The most sealed bytes the cloud takes as one change: three quarters of
    /// its database's 16 MB statement (khayt-cloud `changeRoom`).
    var oneChangeLimit = 12 * 1024 * 1024
    /// Keeps a batch the cloud refused for its size from going up every round.
    var tooLargeHold = TooLargeHold()
    /// Edits replaced with the cloud's copy, by name (no Mac to judge them).
    var notKeptNamed: ([BookReader.Dropped]) -> Void = { _ in }
    /// The edits a push held back for the Mac (empty when none).
    var withheldForMac: (Set<String>) -> Void = { _ in }
    /// Called when a whole pull adopted ANOTHER shop over the book.
    var switchedShop: () -> Void = {}
    /// Whether a pull settles the jobs it brought (`settleArrived`): only on a
    /// phone that writes its book and sends it up the chain
    /// (`KhaytAPIClient.mayWriteBook`, `mayPushBookToCloud`). A phone that
    /// may not would keep the settle as an edit it can never send; the device
    /// that writes the book settles the same merge, under the same key.
    var settlesAboveBill = false
    #if DEBUG
    /// Runs after the settle's rule and before its writes: a test lands a
    /// payment here, as the main actor is free there in the app.
    var afterSettleRuleForTesting: (() throws -> Void)?
    #endif

    enum Pulled: Equatable {
        /// The shop has never pushed anything to the cloud.
        case nothingYet
        /// A first pull: the cloud's book, sliced to what a phone carries.
        case whole(records: Int)
        /// Changes since the last pull, folded in.
        case changes(Int)
        /// A whole pull that was NOT adopted: the book, baseline, library and
        /// scope are as they were, and `seenRev` is unchanged.
        case refused(Refusal)
    }

    /// Why a whole pull was not adopted. Adopting REPLACES the phone's book,
    /// and a sign-in to the wrong account once replaced a paired Mac's book —
    /// every job, client and connector — with another account's empty shop.
    enum Refusal: Equatable, Sendable {
        /// The book says it is linked to a different shop (`settings.cloud.shopId`,
        /// the Mac's own) than this sign-in. `email` is that shop's owner
        /// email, MASKED (`maskedEmail`), when the book holds one.
        case wrongShop(macShop: String, email: String?)
        /// The cloud's copy holds no orders, customers, spools or machines
        /// (`CompanionAPIRecordCount.core`), and the book does.
        case emptyShop
        /// The two books cannot show they are one shop: the phone's names no
        /// cloud shop and they do not carry the same book id. The person says
        /// (Figma 589:2).
        case whichShop(CloudShopQuestion)
    }

    enum Pushed: Equatable {
        case nothingToSend
        case sent(count: Int, rev: Int)
        /// The cloud will not take changes one at a time right now — its chain
        /// is full, or the shop takes no deltas. Only a device holding the
        /// whole book can fix that, and this phone does not.
        case needsTheMac
        /// What waits is more than the cloud takes as one change. A computer
        /// that syncs does not make it smaller; the computer's own
        /// route on the Wi-Fi takes it in parts. Nothing is dropped.
        case tooLarge
        /// A viewer's sign-in: it reads and never sends.
        case readOnly
        /// A phone the Mac it is paired with does not let write the book
        /// (`KhaytAPIClient.mayPushBookToCloud`): it reads, and its edits wait
        /// on the phone for the owner, never sent up the chain.
        case heldForOwner
        /// The pull before the send was refused (`Refusal`): nothing was sent.
        case refused(Refusal)
    }

    // MARK: - Signing in

    /// Sign this phone in: email and password for a device token, then the
    /// shop's passphrase to open its data key. Nothing is saved here — the
    /// caller saves the session once it has worked.
    static func signIn(url: String, email: String, password: String, passphrase: String,
                       engine: KhaytEngine, session: URLSession? = nil) async throws -> CloudSession {
        let signedIn = try await CloudSignIn.logIn(url: url, email: email, password: password,
                                                   engine: engine, session: session)
        guard case .object(let keyset)? = signedIn.keyset else { throw CloudSignIn.Failure.noKeyset }
        let dek = try Self.openKey(keyset: keyset, passphrase: passphrase)
        return CloudSession(url: try await engine.cloudBaseUrl(url), shopId: signedIn.shopId,
                            token: signedIn.token, dek: dek, role: signedIn.role, seenRev: nil)
    }

    /// The keyset's passphrase-wrapped key, opened with the stretching the
    /// keyset itself names — the Mac's own steps (`Shop.connectCloud`).
    static func openKey(keyset: [String: JSONValue], passphrase: String) throws -> Data {
        guard case .object(let fields)? = keyset["wrappedByPassphrase"],
              let wrapped = try? JSONDecoder().decode(SyncCrypto.Blob.self,
                                                      from: JSONEncoder().encode(JSONValue.object(fields)))
        else { throw CloudReader.Failure.malformed("the keyset has no passphrase-wrapped key") }
        return try SyncCrypto.unwrapDek(secret: passphrase, wrapped: wrapped,
                                        kdf: SyncCrypto.Kdf.from(keyset["kdf"]))
    }

    private func connection(_ s: CloudSession) -> CloudReader.Connection {
        CloudReader.Connection(url: s.url, shopId: s.shopId, storedToken: "")
    }

    // MARK: - Live printers

    /// The printers' latest status as the Mac published it to Khayt Cloud
    /// (`GET /v1/shops/{id}/live/printers`, "Live channel & live printers" in
    /// khayt-cloud's `docs/api-contract.md`).
    ///
    /// Sealed with the shop's DEK in the store's own envelope, so it opens
    /// with the store's own `SyncCrypto` — no second cipher on this phone.
    /// `receivedAt` is the SERVER's clock: how stale a snapshot is does not
    /// depend on whether the Mac's clock is right.
    ///
    /// Nil when the Mac has never published (404) — the contract promises a
    /// 404 there, never an empty list, and an empty list would read as a shop
    /// with no printers.
    func livePrinters(_ session: CloudSession) async throws -> LiveSnapshot? {
        let request = try CloudReader.request(connection(session), token: session.token,
                                              method: "GET", tail: "/live/printers")
        let (data, response) = try await fetch(request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 { return nil }
        guard status == 200 else { throw URLError(.badServerResponse) }

        return try Self.liveSnapshot(from: data, dek: session.dek)
    }

    /// `{ at, receivedAt, ciphertext }` — the body `GET /live/printers`
    /// answers AND the data of a `printers` event on the live stream, which
    /// the contract makes the same shape so one reader serves both.
    nonisolated static func liveSnapshot(from data: Data, dek: Data) throws -> LiveSnapshot {
        struct Envelope: Decodable {
            let at: String?
            let receivedAt: String
            let ciphertext: SyncCrypto.Blob
        }
        struct Plain: Decodable {
            let printers: [MachineLiveStatus]
        }
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        let plain = try SyncCrypto.openStore(envelope.ciphertext, dek: dek)
        let snapshot = try JSONDecoder().decode(Plain.self, from: plain)
        let received = ISO8601DateFormatter().date(from: envelope.receivedAt)
        return LiveSnapshot(printers: snapshot.printers, source: .cloud, reportedAt: received)
    }

    // MARK: - Shop events

    struct ShopEvent: Sendable {
        let id: String
        let kind: String
        let at: String
        /// The sealed details; nil for a kind the cloud raises itself.
        let ciphertext: Data?
    }

    /// An event's id as a string. The cloud sends an INTEGER (its events
    /// table's row id); reading only strings dropped every event, so the feed
    /// never caught up. A whole number keeps its digits ("7"); a string is
    /// kept as it is; anything else (a fraction, past 2^53, a bool) is no id.
    static func eventId(_ value: JSONValue?) -> String? {
        switch value {
        case .string(let s)?: return s.isEmpty ? nil : s
        case .number(let d)?:
            guard d.isFinite, d == d.rounded(), abs(d) <= 9_007_199_254_740_991 else { return nil }
            return Int64(exactly: d).map { String($0) }
        default: return nil
        }
    }

    /// `GET /v1/shops/{id}/events?since=` — the cloud keeps a shop's newest
    /// fifty for a day ("Shop events" in khayt-cloud's contract).
    static func events(_ session: CloudSession, since: String,
                       fetch: (URLRequest) async throws -> (Data, URLResponse) = { try await ShopHTTP.session.data(for: $0) })
        async throws -> [ShopEvent] {
        let tail = "/events?since=" + (since.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? since)
        let request = try CloudReader.request(CloudReader.Connection(url: session.url, shopId: session.shopId, storedToken: ""),
                                              token: session.token, method: "GET", tail: tail)
        let (data, response) = try await fetch(request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = root["events"] else { return [] }
        return rows.compactMap { row in
            guard case .object(let e) = row, let id = Self.eventId(e["id"]),
                  case .string(let kind)? = e["kind"], case .string(let at)? = e["at"] else { return nil }
            var sealed: Data?
            if let ct = e["ciphertext"], ct != .null { sealed = try? JSONEncoder().encode(ct) }
            return ShopEvent(id: id, kind: kind, at: at, ciphertext: sealed)
        }
    }

    // MARK: - Pulling

    func pull(_ session: CloudSession, now: Date = Date()) async throws -> (CloudSession, Pulled) {
        var s = session
        // A killed pull settled, a corrupt notes file put right (#3089 review).
        if book.exists { try await BookReader(book: book).healSyncNotes() }
        // A phone with no library copy yet takes the whole book once, which is
        // the only pull that carries all of `printFiles`. So does one whose
        // scope predates the cut's day and meter snapshot (`scopeIsCurrent`):
        // a warm pull never rewrites the scope, so without this a phone signed
        // in to the cloud would keep the old one for good.
        // Not while the phone was just too full to keep the copy (`libraryWaits`).
        let warm = s.seenRev != nil && book.exists
            && (book.libraryWaits(at: now) || (book.hasLibrary && Self.scopeIsCurrent(book.scope())))
        let reply: CloudReader.Reply
        do {
            reply = try await CloudReader.pull(connection(s), token: s.token,
                                               since: warm ? s.seenRev : nil, fetch: fetchBook)
        } catch CloudReader.Failure.noStoreYet {
            s.adoptOtherShop = false
            return (s, .nothingYet)
        }

        // Behind the base — the chain was compacted since this phone last
        // looked, or this is the first pull. Either way the base came down.
        if reply.base != nil || !warm {
            // "Use this shop instead" is good for this one pull, whatever it
            // brings; the caller saves the session this returns.
            let override = s.adoptOtherShop
            s.adoptOtherShop = false
            // What the phone holds now, read before anything replaces it.
            let current = book.exists ? (try? book.read()) : nil
            if !override, let current, let refusal = Self.shopRefusal(book: current, cloudShop: s.shopId) {
                SyncDiagnostics.refused(.wrongShop, cloudShopId: s.shopId, at: now)
                return (s, .refused(refusal))
            }
            let whole = try await CloudReader.store(reply, dek: s.dek, engine: engine)
            // The cut and the library copy go over the WHOLE book, off the
            // main actor (`OffMain`); this type is @MainActor.
            let store = whole.store
            // The time log (staff pay, `BookScope.ownerOnly`) is kept only on an
            // OWNER's phone (#2934 read): a manager's sign-in opens the whole
            // book too, but its phone keeps what a manager's book holds.
            let owner = s.role == "owner"
            let taken = try await OffMain.run { BookScope.take(from: store, now: now, owner: owner) }
            // Changes made for a Mac this phone is no longer paired with, on
            // the first pull of a new sign-in: folded in, they would go up to
            // this shop next. Only for the shop they were made in, so a book
            // that cannot show it is the same one is asked about first.
            if !override, editsAreAMacs, s.seenRev == nil, let current,
               try await editsWait(), !Self.isSameShop(current, store, cloudShop: s.shopId) {
                SyncDiagnostics.refused(.wrongShop, cloudShopId: s.shopId, at: now)
                return (s, .refused(.wrongShop(macShop: "", email: nil)))
            }
            // An empty copy over a book that holds something is data loss
            // whichever shop it is, so the same shop is refused it too.
            // "Empty" is the shop's core collections only (`core`): a new
            // shop's default category or settings do not make it a shop.
            if !override, let current, CompanionAPIRecordCount.core(taken.store) == 0,
               CompanionAPIRecordCount.core(current) > 0 {
                SyncDiagnostics.refused(.empty, cloudShopId: s.shopId, at: now)
                return (s, .refused(.emptyShop))
            }
            // Two shops can carry one name, and nothing here says these books
            // are one shop. Folded in, a wrong one replaces the Mac's book and
            // takes this phone's next edits (review of Dec 22, M13). Asked
            // with edits waiting too: they would go up in this same round.
            if !override, asksWhichShop, s.seenRev == nil, let current,
               CompanionAPIRecordCount.core(current) > 0,
               !Self.isSameShop(current, store, cloudShop: s.shopId) {
                SyncDiagnostics.refused(.unanswered, cloudShopId: s.shopId, at: now)
                return (s, .refused(.whichShop(.init(
                    here: .init(store: current, scope: book.scope()),
                    cloud: .init(store: taken.store, scope: taken.taken),
                    waiting: try await changesWaiting(),
                    otherBook: Self.isOtherBook(current, store)))))
            }
            // "Use this shop instead" REPLACES the book, never folds into it:
            // the old shop's unsent and held edits must not be pushed into
            // this one (sync audit P2-2). Confirmed with them counted
            // (`CloudSignInSheet`); they are deleted here with the old book.
            let lost: Set<String>
            var money = MoneyWaiting()
            if override {
                try book.replace(with: taken.store, scope: taken.taken)
                try ImportHold.write([], to: book)
                PendingRoutes.clearAll()
                lost = []
            } else {
                do {
                    let kept = try await BookReader(book: book).adoptNamingMoney(taken.store, scope: taken.taken)
                    lost = kept.lost
                    money = kept.money
                } catch {
                    if CompanionBook.isDiskFull(error) { book.noteLibrary(failedAt: now) }
                    throw error
                }
            }
            // "Use this shop instead": the book is another shop's now. Edits
            // the old shop did not keep are not this shop's to report, and
            // the count so far goes with it (#2933 D3).
            if override { switchedShop() } else { try await say(lost, money) }
            // Every job came down: each is settled, as the desktop's first
            // pass over the whole book (a settled job is left as it is).
            await settleArrived(nil, now: now)
            let book = book
            do {
                try await OffMain.run { try book.replaceLibrary(LibraryCopy.slimAll(store["printFiles"])) }
                book.noteLibrary(failedAt: nil)
            } catch {
                // Only for a full disk: a write cut short in the background,
                // or a sign-out, is asked for again next round.
                if CompanionBook.isDiskFull(error) { book.noteLibrary(failedAt: now) }
            }
            s.seenRev = reply.rev
            let records = CompanionAPIRecordCount.of(taken.store)
            SyncDiagnostics.record(.cloudWhole, records: records)
            return (s, .whole(records: records))
        }

        s.adoptOtherShop = false
        guard !reply.deltas.isEmpty else {
            // Nothing came, but a job left for later is settled now.
            await settleArrived([], now: now)
            s.seenRev = reply.rev
            SyncDiagnostics.record(.cloudDelta)
            return (s, .changes(0))
        }
        let payloads = try reply.deltas.map { try SyncCrypto.store($0.blob, dek: s.dek) }
        // The book is a working set (`BookScope`), and a change to any other
        // collection — an expense from 2023, a print file, an audit line —
        // folded in grew the cut book by everything the shop touched. Only
        // the working set and what this phone writes itself go in. The
        // library copy below takes `printFiles` from the full payloads.
        let forBook = payloads.map { Self.within(Self.foldable(owner: s.role == "owner"), $0) }
        // Checked before the book is touched: changes folded into the book but
        // not the baseline would read as this phone's own, and be sent back.
        if case .unreadable = book.readBaseline() { throw CompanionBook.Failure.baselineUnreadable }
        // The library copy takes the same changes, by the same rule.
        try? await Self.foldLibrary(payloads, into: book, engine: engine)
        // Into the book, where edits made here win or lose by rev as usual —
        // swapped in only if nothing was written here while the engine folded.
        // See `CompanionBook.swap`.
        var folded: KhaytEngine.Folded?
        var lost: Set<String> = []
        var money = MoneyWaiting()
        let baseline = book.baseline()
        let before = baseline ?? [:]
        // The baseline's fold first, so the book and the baseline are then
        // written back to back, with no await between (#3029 review): read
        // between the two, the cloud's changes looked like this phone's own.
        var seen: [String: JSONValue]?
        if let baseline {
            seen = BookScope.trimmed(try await engine.foldDeltas(base: baseline, deltas: forBook).store)
        }
        for _ in 1...3 {
            let local = try book.read()
            let attempt = try await engine.foldDeltas(base: local, deltas: forBook)
            // An edit handed to the owner (item 12) stays as this phone has
            // it: the cloud's copy does not outrank what the owner has not seen.
            let held = try ImportHold.read(book)
            let outbox = try await BookReader.outbox(engine, local: local, server: before)
            // An unsent edit kept over a different incoming copy at the same
            // rev stays pending, from the rev it was made from (sync audit P1a).
            let edited = BookReader.sentKeys(of: outbox), incoming = seen ?? attempt.store
            let gaveWay = BookReader.qrGivesWay(edited, local: local, baseline: before, upstream: incoming,
                                                held: ImportHold.heldKeys(held))
            // The computer only published the page meanwhile: no conflict.
            let page = BookReader.pageOnly(edited.subtracting(gaveWay), local: local, baseline: before, upstream: incoming,
                                           held: ImportHold.heldKeys(held), noted: try book.baseRevs())
            let kept = page.onto(BookReader.keepConflicts(
                ImportHold.overlay(ImportHold.keep(attempt.store, local: local, held: held), from: incoming, keys: gaveWay),
                upstream: incoming, local: local, edited: edited))
            // Each unsent edit's base, noted from the baseline it was made
            // from BEFORE that baseline moves up to the cloud's copy below:
            // never the incoming rev (sync audit P1a).
            let notes = BookReader.baseRevs(of: outbox, baseline: before, held: try book.baseRevs())
            // This phone's unsent edits that the cloud's newer copy replaced in
            // the fold. With no baseline, only those noted as edited (N1).
            var replaced: Set<String> = []
            let only = BookReader.countable(baseline: before, held: try book.baseRevs())
            if only?.isEmpty != true, !outbox.isEmpty {
                replaced = BookReader.notKeptKeys(outbox, baseline: before, result: kept, only: only)
                    .subtracting(page.bases.keys)
            }
            // A change carries the whole record, file paths and all: off again.
            // A handover meanwhile: folded again from the start (Fable review #4).
            guard try ImportHold.read(book) == held else { continue }
            // The notes and the baseline (the cloud's changes folded in, so
            // none of them reads as pending) FIRST, then the book, kill-safe
            // (sync audit P2-4, Dev Hub review of #3089, 3).
            // The money just before (`BookReader.adoptNamingMoney`).
            let waited = MoneyWaiting.read(book, baseline: before)
            if try book.swapWithBaseline(from: local, to: BookScope.trimmed(kept), baseline: seen,
                                         notes: try book.baseRevs().merging(notes) { held, _ in held }
                                             .merging(page.bases) { $1 }
                                             .filter { !gaveWay.contains($0.key) }) {
                folded = attempt; lost = replaced; money = waited; break
            }
        }
        guard let folded else { throw CompanionBook.Failure.busy }
        try await say(lost, money)
        await settleArrived(Self.arrivedJobs(forBook), now: now)
        s.seenRev = reply.rev
        SyncDiagnostics.record(.cloudDelta)
        return (s, .changes(folded.applied + folded.removed))
    }

    // MARK: - A price cut that arrived (#120, item 105)

    /// The jobs a pull's changes carry: the ids of their `printLog` records.
    nonisolated static func arrivedJobs(_ payloads: [[String: JSONValue]]) -> Set<String> {
        var ids: Set<String> = []
        for p in payloads {
            guard case .array(let rows)? = p["deltas"] else { continue }
            for case .object(let d) in rows where d["collection"] == .string("printLog") {
                if case .object(let r)? = d["record"], case .string(let id)? = r["id"] { ids.insert(id) }
            }
        }
        return ids
    }

    /// A job that arrived by cloud pull is settled as a LAN or local write is
    /// (lib/lan-server.js settleChangedJobs, the desktop's afterMerge): lib's
    /// `settleAboveBill`, through the engine. Paid above the bill after a cut
    /// elsewhere is kept owed back and the shop asked; a payment plan's
    /// question is refreshed to what is above the bill NOW, under the key the
    /// merge computes, so the line the job page shows (`aboveBillNow`) is the
    /// amount the book records and an answer bound to it (`BookWriter.
    /// answerAboveBill`) is not refused `changed` for a stale record.
    ///
    /// `arrived`: the jobs this pull brought; nil, every job. Jobs not settled
    /// on an earlier round (`SettleRetry`) go again with them. Each changed
    /// job is written as an edit (stamped), so the settle goes up with this
    /// round's push, as a LAN settle travels with the write.
    ///
    /// WRITTEN ONLY OVER THE COPY IT WAS WORKED OUT FROM (#3278 review HIGH):
    /// the engine is awaited with the main actor free, and a payment taken
    /// meanwhile (the sheet, a LAN adopt) must not be overwritten by the
    /// settle's older paid and log and pushed as newest. A job changed since
    /// the read is left as it is now and settled next round, from that copy.
    /// So is one whose write failed, and every one when the rule could not run
    /// (#3278 review MED 3): a phone-only shop has nobody else to settle it.
    /// Never blocks the pull.
    func settleArrived(_ arrived: Set<String>?, now: Date) async {
        guard settlesAboveBill else { return }
        let book = book
        let tries = SettleRetry.read(book)
        let retry = Set(tries.keys)
        var ids: Set<String>? = arrived
        if retry.contains(SettleRetry.all) { ids = nil } else if let a = arrived { ids = a.union(retry) }
        guard ids?.isEmpty != true else { return }
        var later: Set<String> = []
        do {
            // The whole printLog, off the main actor (#3278 review LOW 6).
            let store = try await OffMain.run { try book.read() }
            if case .array(let rows)? = store["printLog"] {
                var settings: [String: JSONValue] = [:]
                if case .object(let st)? = store["settings"] { settings = st }
                var clients: [JSONValue] = []
                if case .array(let c)? = store["clients"] { clients = c }
                let done = try await engine.settleAboveBill(orders: rows, ids: ids.map { $0.sorted() }, settings: settings,
                                                            clients: clients, today: Self.settleDay(now))
                #if DEBUG
                try afterSettleRuleForTesting?()
                #endif
                for changed in done.changed {
                    guard case .object(let after) = changed, case .string(let id)? = after["id"],
                          case .object(let before)? = rows.first(where: {
                              if case .object(let o) = $0, o["id"] == .string(id) { return true }
                              return false
                          }) else { continue }
                    do {
                        if try !Self.writeSettle(from: before, to: after, id: id, book: book) { later.insert(id) }
                    } catch {
                        later.insert(id)
                    }
                }
            }
        } catch {
            later = ids ?? [SettleRetry.all]
        }
        SettleRetry.write(SettleRetry.next(later, after: tries), to: book)
    }

    /// The settle's day: the LOCAL day of `now`, as lib's correctionDay stamps
    /// it from the desktop's and the LAN server's `now` (dayOnly reads the
    /// device's zone: Riyadh at 21:30Z is already the next day; #3278 re-check).
    nonisolated static func settleDay(_ now: Date, in zone: TimeZone = .current) -> String {
        BookWriter.localDay(now, in: zone)
    }

    /// The settle's changes onto the job, only while it is still the copy the
    /// rule read (its rev and stamp aside). False: it changed meanwhile and
    /// nothing was written. A job gone since is nothing to settle (true).
    nonisolated static func writeSettle(from before: [String: JSONValue], to after: [String: JSONValue],
                                        id: String, book: CompanionBook) throws -> Bool {
        try writeUnchanged(from: before, to: after, id: id, book: book, as: BookEdit(.settle, id))
    }

    /// `writeSettle`'s write, for any change a shop rule makes by itself.
    nonisolated static func writeUnchanged(from before: [String: JSONValue], to after: [String: JSONValue],
                                           id: String, book: CompanionBook, as edit: BookEdit) throws -> Bool {
        func content(_ r: [String: JSONValue]) -> [String: JSONValue] {
            var c = r; c["rev"] = nil; c["updatedAt"] = nil; return c
        }
        var moved = false
        do {
            try book.updateRecord(edit, collection: "printLog", id: id) { record in
                guard content(record) == content(before) else { moved = true; return }
                for (key, value) in after where before[key] != value { record[key] = value }
                for key in before.keys where after[key] == nil { record[key] = nil }
            }
        } catch is CompanionBook.RecordGone {
            // Nobody's edit: a job gone since has nothing left to change.
        }
        return !moved
    }

    /// The shop a book says it is linked to — `settings.cloud.shopId`, which
    /// the Mac writes when it connects — and the owner email beside it.
    /// A masked value (`__KHAYT_MASKED__`) is no email.
    nonisolated static func linkedShop(_ store: [String: JSONValue]) -> (shopId: String?, email: String?) {
        guard case .object(let settings)? = store["settings"],
              case .object(let cloud)? = settings["cloud"] else { return (nil, nil) }
        var id: String?
        if case .string(let v)? = cloud["shopId"], !v.isEmpty { id = v }
        var email: String?
        if case .string(let v)? = cloud["email"], !v.isEmpty, v != Self.secretMask { email = v }
        return (id, email)
    }

    nonisolated static let secretMask = "__KHAYT_MASKED__"

    /// Whether this phone holds changes that never reached a shop.
    private func editsWait() async throws -> Bool { try await changesWaiting() != .nothing }

    private func changesWaiting() async throws -> CloudShopQuestion.Waiting {
        let held = try ImportHold.heldKeys(ImportHold.read(book)).count
        // Nothing to compare the book with: it may hold some (#3547 F3).
        guard case .held = book.readBaseline() else { return .init(unsent: nil, held: held) }
        return .init(unsent: try await BookReader(book: book).pendingChanges()?.count ?? 0, held: held)
    }

    /// The two books SAY they are one shop: the phone's names this cloud shop,
    /// or both carry the same book id. Not knowing is not the same shop.
    nonisolated static func isSameShop(_ mine: [String: JSONValue], _ theirs: [String: JSONValue], cloudShop: String) -> Bool {
        if let linked = linkedShop(mine).shopId { return linked == cloudShop }
        guard let a = BookReader.bookId(mine), let b = BookReader.bookId(theirs) else { return false }
        return a == b
    }

    /// Both carry a book id and they differ. Changes made in the one are never
    /// folded into the other (`BookReader.OtherShopEdits`).
    nonisolated static func isOtherBook(_ mine: [String: JSONValue], _ theirs: [String: JSONValue]) -> Bool {
        guard let a = BookReader.bookId(mine), let b = BookReader.bookId(theirs) else { return false }
        return a != b
    }

    /// `.wrongShop` when the book names a shop and it is not `cloudShop`;
    /// nil when they match or the book names none.
    nonisolated static func shopRefusal(book store: [String: JSONValue], cloudShop: String) -> Refusal? {
        let linked = linkedShop(store)
        guard let mac = linked.shopId, mac != cloudShop else { return nil }
        return .wrongShop(macShop: mac, email: maskedEmail(linked.email))
    }

    /// An email as a hint, never the address: `someone@example.com` is
    /// `s***@e***.com`. Nil for no email, a masked one, or one that is not
    /// an address.
    nonisolated static func maskedEmail(_ email: String?) -> String? {
        guard let email = email?.trimmingCharacters(in: .whitespacesAndNewlines), email != secretMask,
              let at = email.lastIndex(of: "@") else { return nil }
        let local = email[..<at], domain = email[email.index(after: at)...]
        guard let l = local.first, let d = domain.first, d != "." else { return nil }
        let parts = domain.split(separator: ".", omittingEmptySubsequences: true)
        guard parts.count >= 2, let tld = parts.last else { return nil }
        return "\(l)***@\(d)***.\(tld)"
    }

    /// Does this scope say where its job history was cut, and what the jobs
    /// it held counted on each meter? A whole one needs neither.
    nonisolated static func scopeIsCurrent(_ scope: BookScope.Taken?) -> Bool {
        guard let scope else { return false }
        if scope.isWhole("printLog") { return true }
        return scope.collections["printLog"]?.keptAfter != nil && scope.metersHeld != nil
    }

    /// The collections a cloud change may fold into the phone's book.
    nonisolated static func foldable(owner: Bool) -> Set<String> {
        Set(BookScope.collections(owner: owner).map(\.collection)).union(BookWriter.writesOutsideWorkingSet)
    }

    /// Fold a pull's changes into the copy, by the sync's own rule. A pull
    /// that names no model leaves the file alone, and one that does hands the
    /// engine those models only, not the whole library: each pull used to
    /// rebuild and rewrite all of it, whatever had changed.
    static func foldLibrary(_ payloads: [[String: JSONValue]], into book: CompanionBook, engine: KhaytEngine) async throws {
        let ids = LibraryCopy.touched(payloads)
        // Never into the last version's copy: written back under this one's
        // name it would pass for whole, with the files of no print in it.
        guard !ids.isEmpty, book.hasLibrary, let rows = try await OffMain.run({ book.library() }) else { return }
        let before = rows.filter { LibraryCopy.id($0).map(ids.contains) ?? false }
        let folded = try await engine.foldDeltas(base: ["printFiles": .array(before), "tombstones": .array([])],
                                                 deltas: payloads.map { within(["printFiles"], $0) })
        let after = LibraryCopy.slimAll(folded.store["printFiles"])
        guard after != before else { return }
        try await OffMain.run { try book.replaceLibrary(LibraryCopy.merged(rows, touched: ids, after: after)) }
    }

    /// A delta payload with only the changes and deletes to `collections`.
    nonisolated static func within(_ collections: Set<String>, _ payload: [String: JSONValue]) -> [String: JSONValue] {
        func kept(_ rows: JSONValue?) -> JSONValue? {
            guard case .array(let list)? = rows else { return rows }
            return .array(list.filter {
                if case .object(let o) = $0, case .string(let c)? = o["collection"] { return collections.contains(c) }
                return false
            })
        }
        var out = payload
        if let d = kept(payload["deltas"]) { out["deltas"] = d }
        if let t = kept(payload["tombstones"]) { out["tombstones"] = t }
        return out
    }

    // MARK: - Pushing

    /// Send this phone's changes. Pulls first, so the send is measured against
    /// the cloud as it is; a race is pulled again and retried once.
    ///
    /// `holdsAGrant`: whether this phone may write the book at all, which the
    /// cloud role alone does not say (`KhaytAPIClient.mayPushBookToCloud`).
    /// Asked for at every call, so no caller can send without deciding it.
    /// The edits whose noted base rev is below the rev the baseline now
    /// holds for that record: made from a copy the Mac has changed since.
    nonisolated static func staleEdits(_ revs: [String: Double], baseline: [String: JSONValue]) -> Set<String> {
        var out: Set<String> = []
        for (key, base) in revs {
            guard let row = ImportHold.row(baseline, key), case .number(let now)? = row["rev"] else { continue }
            if base < now { out.insert(key) }
        }
        return out
    }

    /// The cloud's own answer that a send stored nothing. Any other failure
    /// (a 5xx, a reply that cannot be read) leaves it unknown.
    private static func storedNothing(_ error: Error) -> Bool {
        switch error as? CloudWriter.Failure {
        case .moved?, .chainFull?, .notAccepted?, .readOnly?, .unauthorised?, .shopDeleting?: return true
        default: return false
        }
    }

    /// What a fold took from this phone's edits, said; but a spool a finished
    /// job drew from is drawn from again on the copy that came (`DeductAgain`).
    private func say(_ lost: Set<String>, _ money: MoneyWaiting) async throws {
        moneyNotKept(lost, money)
        let engine = engine
        let again: DeductAgain.Done
        do { again = try await DeductAgain.run(in: book, engine: { engine }) } catch {
            // Said all the same, and nothing goes up this round.
            if !lost.isEmpty { notKept(lost) }
            throw error
        }
        let left = lost.subtracting(again.redone).subtracting(again.check.map(\.key))
        if !left.isEmpty { notKept(left) }
        if !again.check.isEmpty { notKeptNamed(again.check) }
    }

    /// The cloud answers one change over its limit (12 MB sealed by default)
    /// as it answers a full chain, so the phone tells them apart by the size.
    /// Asked only after such a refusal; a size that cannot be read is small.
    private func isTooLarge(_ payload: KhaytEngine.Outbox) -> Bool {
        guard let blob = try? SyncCrypto.seal(payload.wire, dek: Data(count: 32)) else { return false }
        return blob.ct.utf8.count > oneChangeLimit
    }

    func push(_ session: CloudSession, holdsAGrant: Bool) async throws -> (CloudSession, Pushed) {
        guard session.canWrite else { return (session, .readOnly) }
        var (s, pulled) = try await pull(session)
        // Nothing goes up over a pull that was refused: `seenRev` would be
        // the other shop's, or none.
        if case .refused(let why) = pulled { return (s, .refused(why)) }
        guard holdsAGrant else { return (s, .heldForOwner) }
        var movedOnce = false, redrew = false
        for _ in 0..<3 {
            guard let baseline = book.baseline() else { return (s, .nothingToSend) }
            // Measured from a snapshot, and that snapshot is what `markSynced`
            // records as sent: an edit made during the send stays pending.
            // Held for the owner (item 12): measured as the baseline has them,
            // so the cloud never carries them and `markSynced` keeps them pending.
            let mine = try book.read(), held = try ImportHold.read(book)
            var measured = ImportHold.sendable(mine, baseline: baseline, held: held)
            // Purchase orders go by the Mac's own route only (Dev Hub, Dec 20):
            // measured at the baseline, as a held edit is, so they are not
            // sent and `markSynced` leaves them pending for the LAN send.
            let lanOnly = PurchaseOrderBook.lanOnlyKeys(local: measured, baseline: baseline,
                                                        journal: EditJournal.read(book))
            if !lanOnly.isEmpty { measured = ImportHold.overlay(measured, from: baseline, keys: lanOnly) }
            let outbox = try await BookReader.outbox(engine, local: measured, server: baseline)
            guard !outbox.isEmpty else { return (s, .nothingToSend) }
            guard let base = s.seenRev else { return (s, .needsTheMac) }
            // The rev each edit started from, on each delta, as the Mac's own
            // route gets it (see `CompanionBook.baseRevsURL`).
            let revs = BookReader.baseRevs(of: outbox, baseline: baseline, held: try book.baseRevs())
            try book.writeBaseRevs(ImportHold.withHeldRevs(revs, noted: try book.baseRevs(),
                                                       frozen: ImportHold.frozen(mine, held: held)))
            // An edit made from an older copy than the one now here would
            // replace the newer one: the cloud merge goes by rev and has no
            // stale check (a payment taken on the Mac since would be lost).
            // Only the Mac's own route refuses it and says so: it waits for
            // the Mac (Fable review of #3053, #1).
            // Only those edits: the rest go (Fable re-review of #3053).
            var stale = Self.staleEdits(revs, baseline: baseline)
            // A job waits for the Mac with the stock it drew, never without.
            if macPaired, !stale.isEmpty {
                stale = PurchaseOrderBook.grown(stale, in: BookReader.sentKeys(of: outbox), journal: EditJournal.read(book))
            }
            var sending = measured, payload = outbox
            if !stale.isEmpty {
                if !macPaired {
                    // No Mac to judge them, ever: the cloud's copy stands, and
                    // the loss is said by name, never silent.
                    let named = stale.sorted().map { key -> BookReader.Dropped in
                        let slash = key.firstIndex(of: "/") ?? key.endIndex
                        let collection = String(key[..<slash])
                        let id = slash < key.endIndex ? String(key[key.index(after: slash)...]) : key
                        return BookReader.Dropped(key: key, name: BookReader.recordName(collection, ImportHold.row(mine, key), id: id),
                                                  deleted: false)
                    }
                    // Put back only if a swap lands: otherwise the edits are
                    // still in the book, and dropping their notes and naming
                    // them lost would let them go up later, measured from a
                    // baseline that moved, over the newer copy (release
                    // review Dec 7, 3a). The next round tries again.
                    var putBack = false
                    var money = MoneyWaiting()
                    for _ in 1...3 {
                        let now = try book.read()
                        money = MoneyWaiting.read(book, baseline: baseline)
                        let next = ImportHold.overlay(now, from: baseline, keys: stale)
                        if try next == now || book.swap(from: now, to: next) { putBack = true; break }
                    }
                    guard putBack else { throw CompanionBook.Failure.busy }
                    var notes = try book.baseRevs()
                    for key in stale { notes[key] = nil }
                    try book.writeBaseRevs(notes)
                    moneyNotKept(stale, money)
                    // The stock a finished job drew is drawn again on the cloud's copy, and they go together.
                    let engine = engine
                    let again = try await DeductAgain.run(in: book, engine: { engine })
                    let settled = again.redone.union(again.check.map(\.key))
                    notKeptNamed(named.filter { !settled.contains($0.key) } + again.check)
                    book.pruneJournal()
                    if !again.redone.isEmpty, !redrew { redrew = true; continue }
                }
                // Measured at the baseline, as `sendable` does: not sent, and
                // `markSynced` does not move past them.
                sending = ImportHold.overlay(measured, from: baseline, keys: stale)
                payload = try await BookReader.outbox(engine, local: sending, server: baseline)
            }
            if macPaired { withheldForMac(stale) }
            guard !payload.isEmpty else { return (s, macPaired && !stale.isEmpty ? .needsTheMac : .nothingToSend) }
            // Refused for its size a moment ago, and nothing has changed since.
            let batch = TooLargeHold.Batch(shopId: s.shopId, payload)
            guard tooLargeHold.mayTry(batch) else { return (s, .tooLarge) }
            // The cloud may hold these edits from here (#3376 3): no Undo.
            // Not marked, not sent: the edits wait for the next round.
            let attempted = try EditJournal.markAttempted(book, carrying: BookReader.sentKeys(of: payload))
            let carried = EditJournal.markCarried(book, BookReader.sentKeys(of: payload))
            do {
                let sent: CloudWriter.Sent
                do {
                    sent = try await CloudWriter.send(connection(s), token: s.token,
                                                      payload: BookReader.annotated(payload, baseRevs: revs),
                                                      dek: s.dek, baseRev: base, fetch: fetchBook)
                } catch {
                    if EditJournal.neverLeft(error) { EditJournal.unmarkAttempted(attempted, in: book) }
                    // The cloud's own word that it stored nothing.
                    if EditJournal.neverLeft(error) || Self.storedNothing(error) { EditJournal.takeBackCarried(carried, in: book) }
                    throw error
                }
                // A withheld edit keeps the rev it was made from, so the Mac still sees it stale.
                try book.markSynced(sending, keepingNotesOf: macPaired ? stale : [])
                s.seenRev = sent.rev
                tooLargeHold.clear()
                return (s, .sent(count: sent.count, rev: sent.rev))
            } catch CloudWriter.Failure.moved where !movedOnce {
                movedOnce = true
                (s, pulled) = try await pull(s)
                if case .refused(let why) = pulled { return (s, .refused(why)) }
            } catch CloudWriter.Failure.chainFull, CloudWriter.Failure.notAccepted {
                guard tooLargeHold.isTooLarge(batch, measure: { isTooLarge(payload) }) else { return (s, .needsTheMac) }
                tooLargeHold.wasRefused(batch)
                return (s, .tooLarge)
            } catch CloudWriter.Failure.http(413, _) {
                tooLargeHold.wasRefused(batch)
                return (s, .tooLarge)
            } catch CloudWriter.Failure.readOnly {
                return (s, .readOnly)
            }
        }
        return (s, .needsTheMac)
    }
}

/// Jobs a pull's settle left for the next round (`CloudSync.settleArrived`),
/// each with the rounds it has failed: beside the book, never in it (as
/// `CompanionBook.scopeURL`), and erased with it (`CompanionBook.forget`).
/// `all`: the whole book, when a whole pull's settle could not run.
///
/// CAPPED (#3278 re-check): a job left `cap` rounds running is dropped and
/// logged, never tried for ever; it settles again when a pull next brings it
/// (or, for `all`, at the next whole pull), as before this note existed.
enum SettleRetry {
    static let all = "*"
    static let cap = 5
    nonisolated static let log = Logger(subsystem: "com.khaytapp.companion", category: "above-bill-settle")

    static func url(_ book: CompanionBook) -> URL { book.directory.appending(path: "above-bill-settle-later.json") }

    /// Id → rounds failed so far.
    static func read(_ book: CompanionBook) -> [String: Int] {
        guard let data = try? Data(contentsOf: url(book)),
              let ids = try? JSONDecoder().decode([String: Int].self, from: data) else { return [:] }
        return ids
    }

    /// The note after a round: what was left this round, one more round
    /// counted; what reached the cap dropped, and said in the log.
    static func next(_ left: Set<String>, after tries: [String: Int]) -> [String: Int] {
        var out: [String: Int] = [:]
        for id in left {
            let n = (tries[id] ?? 0) + 1
            if n >= cap {
                log.error("above-bill settle gave up on \(id, privacy: .private(mask: .hash)) after \(n, privacy: .public) rounds")
            } else {
                out[id] = n
            }
        }
        return out
    }

    /// Best effort: a note not written settles nothing late, as before it.
    static func write(_ ids: [String: Int], to book: CompanionBook) {
        let file = url(book)
        if ids.isEmpty {
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            try? ShopGate.write(requiring: book.url) { try FileManager.default.removeItem(at: file) }
            return
        }
        guard let data = try? JSONEncoder().encode(ids) else { return }
        try? ShopGate.write(requiring: book.url) { try data.write(to: file, options: .atomic) }
    }
}

/// How many records a store holds, for a sentence about a pull.
enum CompanionAPIRecordCount {
    static func of(_ store: [String: JSONValue]) -> Int {
        store.values.reduce(0) { total, value in
            if case .array(let rows) = value { return total + rows.count }
            return total
        }
    }

    /// The collections that make a shop a shop: orders, customers, spools
    /// and machines. What the empty-pull guard counts, in the cloud's copy
    /// and in the book alike.
    static let coreCollections = ["printLog", "clients", "inventory", "machines"]

    /// Records in `coreCollections` alone.
    static func core(_ store: [String: JSONValue]) -> Int {
        coreCollections.reduce(0) { total, key in
            if case .array(let rows)? = store[key] { return total + rows.count }
            return total
        }
    }
}

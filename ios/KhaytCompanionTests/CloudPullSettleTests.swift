import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A price cut that ARRIVES BY CLOUD PULL is settled as a LAN or local write
/// is (#120, item 105; lib/lan-server.js settleChangedJobs, the desktop's
/// afterMerge): lib's `settleAboveBill`, through the engine, on each job the
/// pull brought (`CloudSync.settleArrived`). The excess kept owed back and the
/// shop asked; a payment plan's question refreshed — key and amount — to what
/// is above the bill now, so the amount the job page shows is the amount the
/// book records, and an answer bound to it goes through.
///
/// The stories are `test/fixtures/synced-above-bill-vectors.json`'s, where a
/// pull can tell them: each case whose steps are all a merge's (`settle`,
/// `arrive`), job A arriving through a real pull from a fake cloud.
@MainActor
final class CloudPullSettleTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!
    /// The vectors' clock: the settle's day is the merge's.
    private let now = ISO8601DateFormatter().date(from: "2026-12-09T10:00:00Z")!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "pull-settle-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                               dek: key, role: "owner", seenRev: nil)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private func sync(settles: Bool = true) -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        s.settlesAboveBill = settles
        return s
    }

    private func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/synced-above-bill-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { throw CocoaError(.fileReadCorruptFile) }
        return rows.compactMap { if case .object(let o) = $0 { return o } else { return nil } }
    }

    private func vector(_ name: String) throws -> [String: JSONValue] {
        guard let v = try vectors().first(where: { $0["name"] == .string(name) }) else { throw CocoaError(.fileNoSuchFile) }
        return v
    }

    private func isA(_ row: JSONValue) -> Bool {
        if case .object(let o) = row, o["id"] == .string("A") { return true }
        return false
    }

    private func change(_ record: [String: JSONValue]) throws {
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(record)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    /// The book before job A arrives (the vector's book without A, its
    /// settings), pulled whole; then A arrives as a change at rev 2.
    private func arrive(_ v: [String: JSONValue], settles: Bool = true) async throws -> CloudSession {
        guard case .array(let rows)? = v["book"], case .object(var a)? = rows.first(where: isA) else {
            throw CocoaError(.coderReadCorrupt)
        }
        let others = rows.filter { !isA($0) }.map { row -> JSONValue in
            guard case .object(var o) = row else { return row }
            o["rev"] = .number(1)
            return .object(o)
        }
        try cloud.setBase(["settings": v["settings"] ?? .object([:]), "printLog": .array(others),
                           "inventory": .array([]), "clients": .array([])], rev: 1)
        var (s, _) = try await sync(settles: settles).pull(session, now: now)
        a["rev"] = .number(2)
        try change(a)
        (s, _) = try await sync(settles: settles).pull(s, now: now)
        return s
    }

    private func jobA() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let a)? = rows.first(where: isA) else {
            throw CocoaError(.coderReadCorrupt)
        }
        return a
    }

    /// Job A as the vectors' `read` has it: paid, kept receipts, the question
    /// and the lowering rows (what a pull can change).
    private func read() throws -> [String: JSONValue] {
        let a = try jobA()
        func r3(_ v: JSONValue?) -> JSONValue {
            if case .number(let n)? = v { return .number((n * 1000).rounded() / 1000) }
            return .number(0)
        }
        var out: [String: JSONValue] = ["paid": r3(a["paidAmount"])]
        var kept: [JSONValue] = []
        if case .object(let op)? = a["overpaid"], case .array(let rs)? = op["receipts"] {
            for case .object(let x) in rs { kept.append(.object(["key": x["key"] ?? .null, "amount": r3(x["amount"])])) }
        }
        out["kept"] = .array(kept)
        if case .object(let q)? = a["aboveBillAsk"] {
            var ask: [String: JSONValue] = ["key": q["key"] ?? .null, "amount": r3(q["amount"]), "at": q["at"] ?? .null]
            if q["planHeld"] == .bool(true) { ask["planHeld"] = .bool(true) }
            if q["repeated"] == .bool(true) { ask["repeated"] = .bool(true) }
            out["ask"] = .object(ask)
        } else {
            out["ask"] = .null
        }
        var lowering: [JSONValue] = []
        if case .array(let log)? = a["paymentLog"] {
            for case .object(let e) in log {
                guard case .number(let n)? = e["amount"], n < 0 else { continue }
                lowering.append(.object(["at": e["at"] ?? .null, "amount": r3(e["amount"]),
                                         "why": e["why"] ?? .null, "key": e["key"] ?? .null]))
            }
        }
        out["loweringRows"] = .array(lowering)
        return out
    }

    private func compare(_ want: JSONValue, _ name: String, step: Int) throws {
        guard case .object(let w) = want else { return XCTFail(name) }
        let got = try read()
        for key in ["paid", "kept", "ask", "loweringRows"] {
            XCTAssertEqual(got[key], w[key] ?? (key == "ask" ? .null : .array([])), "\(name) step \(step): \(key)")
        }
    }

    // MARK: - The vectors, through a pull

    /// Every case a pull can tell: steps all `settle` (job A arriving), and
    /// `arrive` (a later change to A arriving over the phone's settled copy).
    func testEveryMergeStoryThroughAPull() async throws {
        let all = try vectors()
        var told = 0
        for v in all {
            guard case .string(let name)? = v["name"], case .array(let steps)? = v["steps"],
                  case .array(let after)? = v["after"] else { XCTFail("a malformed vector"); continue }
            let kinds = steps.compactMap { s -> String? in
                if case .object(let st) = s, case .string(let k)? = st["step"] { return k } else { return nil }
            }
            // A merge read twice (settle_twice_is_a_no_op) is the same record
            // pulled again: a pull brings it once, so only its first step.
            guard kinds.first == "settle", kinds.dropFirst().allSatisfy({ $0 == "arrive" || $0 == "settle" }) else { continue }
            try await setUp()
            var s = try await arrive(v)
            try compare(after[0], name, step: 1)
            for (i, step) in steps.enumerated().dropFirst() {
                guard case .object(let st) = step, st["step"] == .string("arrive"),
                      case .object(let ch)? = st["change"] else { continue }
                // Another device's copy of A: the phone's, with the change, newer.
                var a = try jobA()
                for (k, x) in ch { a[k] = x }
                if case .number(let r)? = a["rev"] { a["rev"] = .number(r + 5) }
                try change(a)
                (s, _) = try await sync().pull(s, now: now)
                try compare(after[i], name, step: i + 1)
            }
            told += 1
            try await tearDown()
        }
        XCTAssertEqual(told, 22, "the merge stories a pull can tell (every case whose steps are a merge's)")
    }

    // MARK: - A plan's question, refreshed and bound

    /// plan_keep_second_cut through pulls: the plan's question held at 150,
    /// then a second cut to 900 arrives with the OLD question on it (the other
    /// device never settled it). The pull refreshes it to 250 under
    /// synced:900.00:1150.00; the page reads 250 (cashDue's aboveNow, the
    /// shown amount) and that is what the book records, so Keep at 250 goes
    /// through, and the old question's 150 is refused `changed`.
    func testAPlansQuestionArrivingStaleIsRefreshedAndTheShownAmountIsTheRecordedOne() async throws {
        let v = try vector("plan_keep_second_cut")
        var s = try await arrive(v)
        var a = try jobA()
        XCTAssertEqual(a["aboveBillAsk"], .object(["key": .string("synced:1000.00:1150.00"), "amount": .number(150),
                                                   "at": .string("2026-12-09"), "planHeld": .bool(true)]))
        // The second cut, from a device that kept the old question on it.
        a["price"] = .number(900)
        if case .number(let r)? = a["rev"] { a["rev"] = .number(r + 5) }
        try change(a)
        (s, _) = try await sync().pull(s, now: now)
        _ = s

        guard case .object(let ask)? = try jobA()["aboveBillAsk"] else { return XCTFail("the question stays") }
        XCTAssertEqual(ask["key"], .string("synced:900.00:1150.00"), "the key the merge computes")
        XCTAssertEqual(ask["amount"], .number(250), "what is above the bill now")
        XCTAssertEqual(ask["at"], .string("2026-12-09"), "the day asked stays")

        // What the page shows (cashDue, the plan's line at aboveNow) is what is recorded.
        let store = try book.read()
        guard case .object(let settings)? = store["settings"], case .array(let rows)? = store["printLog"],
              let row = rows.first(where: isA) else { return XCTFail() }
        let due = try await engine.cashDue(order: row, settings: settings, orders: rows)
        XCTAssertEqual(due.ask?.key, "synced:900.00:1150.00")
        XCTAssertEqual(due.ask?.amount, 250)
        XCTAssertEqual(due.aboveNow, 250)

        // The old question's figures: refused, nothing written.
        do {
            try await BookWriter(book: book).answerAboveBill(orderId: "A", answer: "keep",
                                                             shown: ("synced:1000.00:1150.00", 150), engine: engine, now: now)
            XCTFail("a stale question is refused")
        } catch BookWriter.Refusal.paymentRefused(let code, _) {
            XCTAssertEqual(code, "changed")
        }
        XCTAssertEqual(try jobA()["paidAmount"], .number(1150), "nothing written")

        // The amount shown: kept, as the vector's answer.
        try await BookWriter(book: book).answerAboveBill(orderId: "A", answer: "keep",
                                                         shown: ("synced:900.00:1150.00", 250), engine: engine, now: now)
        let done = try read()
        XCTAssertEqual(done["paid"], .number(900))
        XCTAssertEqual(done["ask"], .null)
        XCTAssertEqual(done["kept"], .array([.object(["key": .string("synced:900.00:1150.00"), "amount": .number(250)])]))
    }

    // MARK: - Where the settle goes, and where it does not

    /// The settle is written as an edit: it goes up with the round's push, as
    /// a LAN settle travels with the write, and once sent it is not pending.
    func testTheSettleGoesUpWithThePush() async throws {
        let v = try vector("cut_synced_below_paid")
        let s = try await arrive(v)
        var waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(waiting, 1, "the settled job waits to go up")
        let (_, pushed) = try await sync().push(s, holdsAGrant: true)
        guard case .sent(let count, _) = pushed else { return XCTFail("sent: \(pushed)") }
        XCTAssertEqual(count, 1)
        waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(waiting, 0)
        // The cloud's copy carries the settle.
        guard let blob = cloud.chain.last?.blob,
              case .array(let deltas)? = try SyncCrypto.store(blob, dek: session.dek)["deltas"],
              case .object(let d)? = deltas.first, case .object(let rec)? = d["record"],
              case .object(let ask)? = rec["aboveBillAsk"] else { return XCTFail("the settle went up") }
        XCTAssertEqual(ask["key"], .string("synced:1000.00:1150.00"))
        XCTAssertEqual(rec["paidAmount"], .number(1000))
    }

    /// A phone that does not write its book (or may not send it) leaves the
    /// job as it came: the device that writes the book settles it.
    func testAPhoneThatDoesNotWriteTheBookLeavesItAsItCame() async throws {
        let v = try vector("cut_synced_below_paid")
        _ = try await arrive(v, settles: false)
        let a = try jobA()
        XCTAssertNil(a["aboveBillAsk"])
        XCTAssertEqual(a["paidAmount"], .number(1150))
        let waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(waiting, 0)
    }

    /// Only the jobs the pull brought are settled on a warm pull: a job
    /// already in the book, above its bill, is not touched by a change to
    /// another job (the desktop's afterMerge: `merged.touched`).
    func testAWarmPullSettlesOnlyTheJobsItBrought() async throws {
        let v = try vector("cut_synced_below_paid")
        guard case .array(let rows)? = v["book"], case .object(var a)? = rows.first(where: isA) else { return XCTFail() }
        a["rev"] = .number(1)
        try cloud.setBase(["settings": v["settings"] ?? .object([:]), "printLog": .array([]),
                           "inventory": .array([]), "clients": .array([])], rev: 1)
        var (s, _) = try await sync(settles: false).pull(session, now: now)
        try change(a)                                   // A arrives on a phone that did not settle then
        (s, _) = try await sync(settles: false).pull(s, now: now)
        try change(["id": .string("B"), "status": .string("pending"), "date": .string("2026-12-01"), "rev": .number(1)])
        (s, _) = try await sync().pull(s, now: now)
        _ = s
        XCTAssertNil(try jobA()["aboveBillAsk"], "a job the pull did not bring is left alone")
    }

    /// A whole pull settles every job, as the desktop's first pass over the
    /// whole book.
    func testAWholePullSettlesEveryJob() async throws {
        let v = try vector("plan_floor_holds")
        guard case .array(let rows)? = v["book"] else { return XCTFail() }
        try cloud.setBase(["settings": v["settings"] ?? .object([:]), "printLog": .array(rows),
                           "inventory": .array([]), "clients": .array([])], rev: 1)
        _ = try await sync().pull(session, now: now)
        guard case .array(let after)? = v["after"] else { return XCTFail() }
        try compare(after[0], "plan_floor_holds (whole)", step: 1)
    }

    // MARK: - #3278 review

    /// HIGH: a payment taken while the rule runs (the main actor is free over
    /// the engine call) is never overwritten by the settle's older copy. The
    /// job is left as it is now, and the next round settles it from that copy.
    func testAPaymentTakenWhileTheRuleRunsIsKeptAndSettledNextRound() async throws {
        let v = try vector("cut_synced_below_paid")
        guard case .array(let rows)? = v["book"], case .object(var a)? = rows.first(where: isA) else { return XCTFail() }
        try cloud.setBase(["settings": v["settings"] ?? .object([:]), "printLog": .array([]),
                           "inventory": .array([]), "clients": .array([])], rev: 1)
        var (s, _) = try await sync().pull(session, now: now)
        a["rev"] = .number(2)
        try change(a)
        var during = sync()
        let book = book!
        during.afterSettleRuleForTesting = {
            // 50 more taken on the phone, on the copy the rule did not see.
            try book.updateRecord(.test, collection: "printLog", id: "A") { r in
                r["paidAmount"] = .number(1200)
                if case .array(var log)? = r["paymentLog"] {
                    log.append(.object(["at": .string("2026-12-09"), "amount": .number(50), "method": .string("cash")]))
                    r["paymentLog"] = .array(log)
                }
            }
        }
        (s, _) = try await during.pull(s, now: now)
        var got = try jobA()
        XCTAssertEqual(got["paidAmount"], .number(1200), "the payment stands")
        XCTAssertNil(got["aboveBillAsk"], "nothing written over it")
        XCTAssertNil(got["overpaid"])
        XCTAssertEqual(SettleRetry.read(book), ["A": 1], "left for the next round")

        // The next round, with nothing new from the cloud: settled from the copy with the payment.
        (s, _) = try await sync().pull(s, now: now)
        _ = s
        got = try jobA()
        XCTAssertEqual(got["paidAmount"], .number(1000))
        guard case .object(let ask)? = got["aboveBillAsk"] else { return XCTFail("asked") }
        XCTAssertEqual(ask["key"], .string("synced:1000.00:1200.00"))
        XCTAssertEqual(ask["amount"], .number(200), "the 50 taken meanwhile is in what is kept")
        XCTAssertEqual(SettleRetry.read(book), [:])
    }

    /// MED 3: one job left for later does not hold back the others; the
    /// others are written this round, and the one left is the only one noted.
    func testOneJobLeftForLaterDoesNotHoldBackTheOthers() async throws {
        let v = try vector("cut_synced_below_paid")
        guard case .array(let rows)? = v["book"], case .object(let a0)? = rows.first(where: isA) else { return XCTFail() }
        try cloud.setBase(["settings": v["settings"] ?? .object([:]), "printLog": .array([]),
                           "inventory": .array([]), "clients": .array([])], rev: 1)
        var (s, _) = try await sync().pull(session, now: now)
        var a = a0, b = a0
        a["rev"] = .number(2); b["id"] = .string("B"); b["rev"] = .number(2)
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(a)]),
                                            .object(["collection": .string("printLog"), "record": .object(b)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
        var during = sync()
        let book = book!
        during.afterSettleRuleForTesting = {
            try book.updateRecord(.test, collection: "printLog", id: "A") { $0["notes"] = .string("changed here") }
        }
        (s, _) = try await during.pull(s, now: now)
        _ = s
        guard case .array(let all)? = try book.read()["printLog"],
              case .object(let gotB)? = all.first(where: { if case .object(let o) = $0 { o["id"] == .string("B") } else { false } })
        else { return XCTFail() }
        XCTAssertNotNil(gotB["aboveBillAsk"], "B settled this round")
        XCTAssertNil(try jobA()["aboveBillAsk"])
        XCTAssertEqual(SettleRetry.read(book), ["A": 1])
    }

    /// The settle's day is the LOCAL day, as lib's correctionDay stamps the
    /// desktop's and the LAN server's `now` (node under TZ=Asia/Riyadh: 21:30Z,
    /// 23:30Z and 00:30Z all give the 10th).
    func testTheSettleDayIsTheDesktopsDay() {
        let riyadh = TimeZone(identifier: "Asia/Riyadh")!
        let f = ISO8601DateFormatter()
        for t in ["2026-12-09T21:30:00Z", "2026-12-09T23:30:00Z", "2026-12-10T00:30:00Z"] {
            XCTAssertEqual(CloudSync.settleDay(f.date(from: t)!, in: riyadh), "2026-12-10", t)
        }
        XCTAssertEqual(CloudSync.settleDay(f.date(from: "2026-12-09T21:30:00Z")!, in: TimeZone(identifier: "America/Los_Angeles")!),
                       "2026-12-09")
    }

    /// The note is capped: a job left `cap` rounds running is dropped, never
    /// tried for ever; one settled is dropped at once.
    func testALeftOverJobIsNotTriedForEver() {
        var tries: [String: Int] = [:]
        for round in 1..<SettleRetry.cap {
            tries = SettleRetry.next(["A"], after: tries)
            XCTAssertEqual(tries["A"], round)
        }
        XCTAssertEqual(SettleRetry.next(["A"], after: tries), [:], "dropped at the cap")
        XCTAssertEqual(SettleRetry.next([], after: ["A": 2, SettleRetry.all: 1]), [:], "settled: nothing left")
    }

    /// The note goes with the book on sign-out.
    func testTheNoteIsErasedWithTheBook() throws {
        try book.replace(with: ["settings": .object([:]), "printLog": .array([])], scope: nil)
        SettleRetry.write(["A": 1], to: book)
        XCTAssertEqual(SettleRetry.read(book), ["A": 1])
        book.forget()
        XCTAssertFalse(FileManager.default.fileExists(atPath: SettleRetry.url(book).path))
    }

    /// LOW 5: the phone's own settle, pulled back (a phone that sees the
    /// chain again), settles nothing more and leaves nothing pending.
    func testThePhonesOwnSettlePulledBackChangesNothing() async throws {
        let v = try vector("plan_keep_second_cut_asks")
        let s = try await arrive(v)
        let (sent, pushed) = try await sync().push(s, holdsAGrant: true)
        guard case .sent = pushed else { return XCTFail("sent: \(pushed)") }
        let settled = try jobA()
        var again = sent
        again.seenRev = 2                        // the settle's own change comes down again
        var lost: [Int] = []
        var round = sync()
        round.notKept = { lost.append($0.count) }
        (again, _) = try await round.pull(again, now: now)
        var a = try jobA(); var b = settled
        a["updatedAt"] = nil; b["updatedAt"] = nil
        XCTAssertEqual(a, b, "the same job")
        let waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertEqual(waiting, 0)
        XCTAssertEqual(lost, [])
    }
}

/// MED 2: the gate in production (`KhaytAPIClient.settlesAboveBill`, what a
/// cloud round sets), through a real round: a phone that writes its book and
/// sends it settles; one paired by number without `book:write`, or signed in
/// to the cloud as a viewer, leaves the job as it came.
@MainActor
final class CloudPullSettleGateTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "settle-gate-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
    }

    override func tearDownWithError() throws {
        CompanionBook.editsRefused = nil
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    /// Job A paid 1150 on a bill cut to 1000 elsewhere, in the cloud's book.
    private static let shop: [String: JSONValue] = [
        "settings": .object(["currency": .string("SAR"), "shopName": .string("S")]),
        "printLog": .array([.object(["id": .string("A"), "status": .string("completed"), "date": .string("2026-12-01"),
                                     "price": .number(1000), "paidAmount": .number(1150), "paidGross": .bool(true),
                                     "paidAt": .string("2026-12-02"), "paymentMethod": .string("cash"),
                                     "paymentLog": .array([.object(["at": .string("2026-12-02"), "amount": .number(1150),
                                                                    "method": .string("cash")])]),
                                     "rev": .number(1)])]),
        "clients": .array([]), "inventory": .array([]),
    ]

    private func phone(macRole: String?, cloudRole: String) throws -> KhaytAPIClient {
        CompanionBook.editsRefused = nil
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.isSampleShop = false
        if let role = macRole {
            s.host = "khayt-gate.invalid"; s.pin = ""; s.isPaired = true; s.pairedByCode = true; s.deviceRole = role
        } else {
            s.host = ""; s.pin = ""; s.isPaired = false; s.pairedByCode = false; s.deviceRole = nil
        }
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let cloud = CloudSyncTests.FakeCloud(dek: key)
        try cloud.setBase(Self.shop, rev: 1)
        let api = KhaytAPIClient(settings: s, book: book)
        api.setCloudForTesting(CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                                            dek: key, role: cloudRole, seenRev: nil))
        api.cloudFetchForTesting = { try cloud.answer($0) }
        return api
    }

    private func askOnA() throws -> JSONValue? {
        guard case .array(let rows)? = try book.read()["printLog"],
              case .object(let a)? = rows.first else { return nil }
        return a["aboveBillAsk"]
    }

    func testAPhoneThatWritesAndSendsItsBookSettles() async throws {
        let api = try phone(macRole: nil, cloudRole: "owner")
        defer { api.setCloudForTesting(nil) }
        _ = await api.syncThroughCloud()
        XCTAssertNotNil(try askOnA(), "settled and asked")
    }

    func testAPhonePairedByNumberWithoutBookWriteLeavesItAsItCame() async throws {
        let api = try phone(macRole: "manager", cloudRole: "owner")
        defer { api.setCloudForTesting(nil) }
        XCTAssertFalse(api.mayWriteBook)
        _ = await api.syncThroughCloud()
        XCTAssertNil(try askOnA())
    }

    func testACloudViewerLeavesItAsItCame() async throws {
        let api = try phone(macRole: nil, cloudRole: "viewer")
        defer { api.setCloudForTesting(nil) }
        XCTAssertTrue(api.mayWriteBook, "the book is the phone's; the cloud role is what stops it")
        _ = await api.syncThroughCloud()
        XCTAssertNil(try askOnA())
    }

    /// The rule, case by case.
    func testTheRule() throws {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        let api = KhaytAPIClient(settings: s, book: book)
        func session(_ role: String) -> CloudSession {
            CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "t", dek: Data(count: 32), role: role, seenRev: nil)
        }
        s.isSampleShop = false
        s.pairedByCode = true
        for (role, may) in [("owner", true), ("manager", false), ("operator", false), ("viewer", false)] {
            s.deviceRole = role
            XCTAssertEqual(api.settlesAboveBill(session("owner")), may, "Mac role \(role)")
        }
        s.deviceRole = nil
        XCTAssertFalse(api.settlesAboveBill(session("owner")), "a Mac role not known yet")
        s.pairedByCode = false
        XCTAssertTrue(api.settlesAboveBill(session("owner")))
        XCTAssertTrue(api.settlesAboveBill(session("manager")), "a cloud-only manager writes and sends")
        XCTAssertFalse(api.settlesAboveBill(session("viewer")), "a cloud viewer never sends")
    }

}

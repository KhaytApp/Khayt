import XCTest
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/// `test/fixtures/synced-above-bill-vectors.json` (#120; a payment plan's,
/// item 105) on the phone, every case and every step. The shop's answers go
/// through the phone's own bridge (`KhaytEngine.answerAboveBill`, what
/// `BookWriter.answerAboveBill` calls); the steps the phone never takes (a
/// merge's settle, another device, a credit note, a price edit) run the same
/// rule in the same engine, as the vectors' script runs them. After each step
/// job A is read as the script reads it, less the journal and the cash flow,
/// which are the desktop's libraries (the vectors pin them there).
final class AboveBillQuestionTests: XCTestCase {
    private static let sharedEngine = Result { try KhaytEngine() }
    private static let today = "2026-12-09"

    /// The script's `likeNoPlan` cases (scripts/write-synced-above-bill-vectors.js,
    /// not carried in the file): Keep on a plan's question ends where the same
    /// job with no plan ends.
    static let likeNoPlan: Set<String> = [
        "plan_keep_owed_back", "plan_keep_then_refund", "plan_keep_across_two_rows", "plan_keep_newest_by_date",
        "plan_keep_with_base", "plan_keep_kwd", "plan_keep_jpy_whole_yen", "plan_keep_foreign_job",
        "plan_keep_skips_legacy_tick", "plan_keep_money_outside_plan", "plan_keep_cents", "plan_keep_credit_note",
        "plan_keep_twin", "plan_keep_rows_finer_than_places", "plan_keep_fourth_place", "plan_keep_jpy_fractional_row",
        "plan_keep_jpy_carry_unrounded", "plan_keep_jpy_to_nothing", "plan_keep_same_day_two_ways",
    ]

    private func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/synced-above-bill-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { throw CocoaError(.fileReadCorruptFile) }
        return rows.compactMap { if case .object(let o) = $0 { return o } else { return nil } }
    }

    private func json(_ v: JSONValue) -> String { String(data: try! JSONEncoder().encode(v), encoding: .utf8)! }

    private func indexOfA(_ book: [JSONValue]) -> Int? {
        book.firstIndex { if case .object(let o) = $0, o["id"] == .string("A") { return true } else { return false } }
    }

    /// One step the phone does not take, as the vectors' script runs it.
    private func otherStep(_ step: JSONValue, book: [JSONValue], original: [JSONValue], settings: JSONValue,
                           engine: KhaytEngine) async throws -> (book: [JSONValue], said: JSONValue) {
        let script = """
            (function (book, st, settings, original) {
              var P = KhaytOrderPayment, ED = KhaytOrderEdit, R = KhaytInvoiceReversal;
              var NOW = Date.parse('2026-12-09T10:00:00.000Z');
              var clone = function (v) { return JSON.parse(JSON.stringify(v)); };
              var r3 = function (n) { return Math.round((+n || 0) * 1000) / 1000; };
              var a = book.find(function (o) { return o.id === 'A'; });
              var ctx = function () { return { settings: settings, clients: [], orders: book, now: NOW, today: '2026-12-09' }; };
              var said = null;
              if (st.step === 'settle') said = { kept: r3(P.settleAboveBill(a, ctx())) };
              else if (st.step === 'credit') { var c = R.creditNote(a, { amount: st.amount, reason: 'returned', now: '2026-12-09T10:00:00.000Z', id: st.id, settings: settings, orders: book, clients: [] }); said = { ok: !!(c && c.ok) }; }
              else if (st.step === 'refund') said = P.recordRefund(a, { amount: st.amount, at: '2026-12-09', method: 'cash' }, book, ctx());
              else if (st.step === 'edit') said = { ok: ED.applyJobEdit(a, st.change, { now: NOW, id: 'e', settings: settings, clients: [] }).ok };
              else if (st.step === 'arrive') { Object.assign(a, clone(st.change)); said = { kept: r3(P.settleAboveBill(a, ctx())) }; }
              else if (st.step === 'twin') {
                var other = clone(original), b = other.find(function (o) { return o.id === 'A'; });
                var octx = { settings: settings, clients: [], orders: other, now: NOW, today: '2026-12-09' };
                P.settleAboveBill(b, octx);
                if (st.answer) P.answerAboveBill(b, st.answer, octx);
                // Key order is lost crossing Swift's dictionaries, so the two jobs
                // are compared with their keys sorted: the same content.
                var canon = function (v) { return Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
                  ? Object.keys(v).sort().reduce(function (o, k) { o[k] = canon(v[k]); return o; }, {}) : v; };
                said = { identical: JSON.stringify(canon(b)) === JSON.stringify(canon(a)) };
              } else throw new Error('step ' + st.step);
              return { book: book, said: said };
            })(\(json(.array(book))), \(json(step)), \(json(settings)), \(json(.array(original))))
            """
        guard case .object(let out) = try await engine.raw(script, as: JSONValue.self),
              case .array(let next)? = out["book"] else { throw CocoaError(.coderReadCorrupt) }
        return (next, out["said"] ?? .null)
    }

    /// Job A as the script's `read` reads it, without the journal and cash flow.
    private func read(_ book: [JSONValue], settings: JSONValue, engine: KhaytEngine) async throws -> [String: JSONValue] {
        let script = """
            (function (book, settings) {
              var P = KhaytOrderPayment, r3 = function (n) { return Math.round((+n || 0) * 1000) / 1000; };
              var a = book.find(function (o) { return o.id === 'A'; }), op = a.overpaid || {}, q = a.aboveBillAsk;
              var out = {
                paid: r3(a.paidAmount),
                kept: (op.receipts || []).map(function (x) { return { key: x.key, amount: r3(x.amount) }; }),
                refunded: r3((op.refunds || []).reduce(function (s, x) { return s + (+x.amount || 0); }, 0)),
                owedBack: r3(P.owedBackOf(a, book, { settings: settings, clients: [] })),
                ask: q ? Object.assign({ key: q.key, amount: r3(q.amount), at: q.at }, q.planHeld ? { planHeld: true } : {}, q.repeated ? { repeated: true } : {}) : null,
                loweringRows: (a.paymentLog || []).filter(function (e) { return e.amount < 0; })
                  .map(function (e) { return { at: e.at, amount: r3(e.amount), why: e.why || null, key: e.key || null }; })
              };
              if (Array.isArray(a.instalments)) out.rows = a.instalments.map(function (r) {
                return Object.assign({ id: r.id, paid: !!r.paid }, r.taken != null ? { taken: r3(r.taken) } : {}); });
              return out;
            })(\(json(.array(book))), \(json(settings)))
            """
        guard case .object(let o) = try await engine.raw(script, as: JSONValue.self) else { throw CocoaError(.coderReadCorrupt) }
        return o
    }

    /// Every step of one story; the reads after each. The shop's answers go
    /// through the phone's bridge.
    private func run(_ v: [String: JSONValue], steps: [JSONValue], engine: KhaytEngine)
        async throws -> [(said: JSONValue, read: [String: JSONValue], book: [JSONValue])] {
        guard case .array(var book)? = v["book"] else { throw CocoaError(.coderReadCorrupt) }
        let original = book
        let settings = v["settings"] ?? .object([:])
        var settingsDict: [String: JSONValue] = [:]
        if case .object(let s) = settings { settingsDict = s }
        var out: [(JSONValue, [String: JSONValue], [JSONValue])] = []
        for step in steps {
            guard case .object(let st) = step, case .string(let kind)? = st["step"] else { throw CocoaError(.coderReadCorrupt) }
            var said: JSONValue
            if kind == "answer", case .string(let answer)? = st["answer"], let i = indexOfA(book) {
                let done = try await engine.answerAboveBill(order: book[i], answer: answer, orders: book,
                                                            settings: settingsDict, today: Self.today)
                book[i] = done.order
                var s: [String: JSONValue] = ["ok": .bool(done.ok)]
                if let r = done.refused { s["refused"] = .string(r) }
                if let k = done.kept { s["kept"] = .number(k) }
                if let r = done.refunded { s["refunded"] = .number(r) }
                said = .object(s)
            } else if kind == "settle" || kind == "arrive", let i = indexOfA(book) {
                // A merge's settle, through the phone's bridge (what a cloud pull
                // runs, `CloudSync.settleArrived`): an arriving change first.
                if kind == "arrive", case .object(let change)? = st["change"], case .object(var a) = book[i] {
                    for (k, v) in change { a[k] = v }
                    book[i] = .object(a)
                }
                let done = try await engine.settleAboveBill(orders: book, ids: ["A"], settings: settingsDict,
                                                            today: Self.today)
                // What it kept: the receipts it added (lib's return, read off the job).
                func receipts(_ row: JSONValue) -> Double {
                    guard case .object(let o) = row, case .object(let op)? = o["overpaid"],
                          case .array(let rs)? = op["receipts"] else { return 0 }
                    return rs.reduce(0) { n, r in if case .object(let x) = r, case .number(let a)? = x["amount"] { n + a } else { n } }
                }
                var kept = 0.0
                if let job = done.changed.first { kept = receipts(job) - receipts(book[i]); book[i] = job }
                settles += 1
                said = .object(["kept": .number((kept * 1000).rounded() / 1000)])
            } else {
                (book, said) = try await otherStep(step, book: book, original: original, settings: settings, engine: engine)
            }
            out.append((said, try await read(book, settings: settings, engine: engine), book))
        }
        return out
    }

    /// Settle steps that went through the phone's bridge (`settleAboveBill`).
    private var settles = 0

    private static let readKeys = ["paid", "kept", "refunded", "owedBack", "ask", "rows", "loweringRows"]

    func testEveryStoryStepByStepThroughThePhonesAnswer() async throws {
        let engine = try Self.sharedEngine.get()
        let all = try vectors()
        XCTAssertEqual(all.count, 55, "every vector in the file")
        var answers = 0
        for v in all {
            guard case .string(let name)? = v["name"], case .array(let steps)? = v["steps"],
                  case .array(let after)? = v["after"] else { XCTFail("a malformed vector"); continue }
            let got = try await run(v, steps: steps, engine: engine)
            XCTAssertEqual(got.count, after.count, name)
            for (i, pair) in zip(got, after).enumerated() {
                guard case .object(let want) = pair.1 else { continue }
                for key in Self.readKeys {
                    XCTAssertEqual(pair.0.read[key] ?? .null, want[key] ?? .null, "\(name) step \(i + 1): \(key)")
                }
                // What lib said: in full for the steps the phone does not take;
                // for an answer, the parts the phone acts on.
                if case .object(let st) = steps[i], st["step"] == .string("answer") {
                    answers += 1
                    guard case .object(let w)? = want["said"], case .object(let g) = pair.0.said else { XCTFail(name); continue }
                    for key in ["ok", "refused", "kept", "refunded"] where w[key] != nil || g[key] != nil {
                        XCTAssertEqual(g[key] ?? .null, w[key] ?? .null, "\(name) step \(i + 1): said.\(key)")
                    }
                } else {
                    XCTAssertEqual(pair.0.said, want["said"] ?? .null, "\(name) step \(i + 1): said")
                }
                // The phone's read of the question (`cashDue`) is the book's.
                if let i = indexOfA(pair.0.book), case .object(let settings)? = v["settings"] {
                    let due = try await engine.cashDue(order: pair.0.book[i], settings: settings, orders: pair.0.book)
                    if case .object(let ask)? = want["ask"] {
                        XCTAssertEqual(due.ask?.key, ask["key"].flatMap { if case .string(let s) = $0 { s } else { nil } }, name)
                        XCTAssertEqual(due.ask?.planHeld ?? false, ask["planHeld"] == .bool(true), name)
                        XCTAssertEqual(due.ask?.repeated ?? false, ask["repeated"] == .bool(true), name)
                    } else {
                        XCTAssertNil(due.ask, "\(name) step \(i + 1): no question")
                    }
                }
            }
        }
        XCTAssertEqual(answers, 42, "every answer step went through the phone's bridge")
        XCTAssertEqual(settles, Self.settleSteps(all), "every settle and arrive step went through the phone's bridge")
    }

    private static func settleSteps(_ all: [[String: JSONValue]]) -> Int {
        all.reduce(0) { n, v in
            guard case .array(let steps)? = v["steps"] else { return n }
            return n + steps.filter { if case .object(let st) = $0 { st["step"] == .string("settle") || st["step"] == .string("arrive") } else { false } }.count
        }
    }

    /// Item 105: Keep on a plan's question ends EXACTLY where the same job with
    /// no plan ends (settled, then Keep), the plan's rows aside.
    func testKeepingFromAPlanEndsLikeNoPlan() async throws {
        let engine = try Self.sharedEngine.get()
        let all = try vectors()
        let named = Set(all.compactMap { if case .string(let n)? = $0["name"] { n } else { nil } })
        XCTAssertEqual(Self.likeNoPlan.subtracting(named), [], "every likeNoPlan story is in the file")
        for v in all {
            guard case .string(let name)? = v["name"], Self.likeNoPlan.contains(name),
                  case .array(let steps)? = v["steps"], case .array(let book)? = v["book"] else { continue }
            var plain = v
            plain["book"] = .array(book.map { row in
                guard case .object(var o) = row else { return row }
                o["instalments"] = nil; o["instalmentBase"] = nil
                return .object(o)
            })
            let kept = steps.filter { s in
                guard case .object(let st) = s else { return false }
                return st["step"] != .string("twin") && !(st["step"] == .string("answer") && st["answer"] == .string("refund"))
            }
            let a = try await run(v, steps: steps, engine: engine).last!.read
            let b = try await run(plain, steps: kept, engine: engine).last!.read
            for key in ["paid", "kept", "owedBack", "refunded", "loweringRows"] {
                XCTAssertEqual(a[key], b[key], "\(name): \(key), the same job with no plan")
            }
        }
    }

    /// The job page's line, as the desktop's decides it: a plan's while still
    /// above the bill, an ordinary one at most what is owed back, a repeated
    /// one whole; none with nothing to say.
    func testTheLineTheJobPageSays() {
        typealias Q = BookWriter.AboveQuestion
        let plain = KhaytEngine.AboveBillAsk(key: "k", amount: 150, at: "2026-12-09")
        XCTAssertEqual(Q.of(plain, aboveNow: 0, owedBack: 150)?.kind, .asked)
        XCTAssertEqual(Q.of(plain, aboveNow: 0, owedBack: 100)?.amount, 100, "at most what is owed back")
        XCTAssertNil(Q.of(plain, aboveNow: 0, owedBack: 0), "refunded since: nothing to ask")
        var again = plain; again.repeated = true
        XCTAssertEqual(Q.of(again, aboveNow: 150, owedBack: 0)?.kind, .again)
        XCTAssertEqual(Q.of(again, aboveNow: 150, owedBack: 0)?.amount, 150)
        var plan = plain; plan.planHeld = true
        XCTAssertEqual(Q.of(plan, aboveNow: 150, owedBack: 0)?.kind, .plan)
        XCTAssertNil(Q.of(plan, aboveNow: 0, owedBack: 0), "a stale plan mark is not said")
        // #3275 review MED 1: a plan's and a repeated question say what is
        // above the bill NOW (what lib keeps or refunds), not the mark's figure.
        XCTAssertEqual(Q.of(plan, aboveNow: 250, owedBack: 0)?.amount, 250)
        XCTAssertEqual(Q.of(again, aboveNow: 250, owedBack: 0)?.amount, 250)
        XCTAssertEqual(Q.of(again, aboveNow: 0, owedBack: 100)?.amount, 100, "nothing above: at most what is owed back")
        XCTAssertNil(Q.of(again, aboveNow: 0, owedBack: 0), "settled elsewhere already: nothing to ask")
        XCTAssertNil(Q.of(KhaytEngine.AboveBillAsk(key: "k", amount: 0, at: nil), aboveNow: 0, owedBack: 150))
    }

    /// The money card's three questions (Figma 422:3), drawn. With
    /// `TEST_RUNNER_KHAYT_SHOTS=<dir>` each is written there as a PNG for the PR.
    @MainActor
    func testTheQuestionsDraw() throws {
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        let order = QueueOrder(id: "A", project: "Drone arm set", client: "Acme Trading", status: "completed",
                               machine: nil, machineId: nil, dueDate: nil, priority: nil)
        func state(_ paid: Double, _ q: BookWriter.AboveQuestion) -> BookWriter.PaymentState {
            BookWriter.PaymentState(billed: 1000, cashDue: 0, paid: paid, question: q)
        }
        let looks: [(String, BookWriter.PaymentState, Double, Bool)] = [
            ("asked", state(1000, .init(kind: .asked, amount: 150, at: "2026-12-09", key: "k")), 150, false),
            ("again", state(1150, .init(kind: .again, amount: 150, at: "2026-12-09", key: "k")), 0, false),
            ("plan", state(1150, .init(kind: .plan, amount: 150, at: "2026-12-09", key: "k")), 0, false),
            ("plan-later", state(1150, .init(kind: .plan, amount: 150, at: "2026-12-09", key: "k")), 0, true),
        ]
        for lang in [AppLanguage.en, .ar] {
            L10n.setLanguage(lang)
            defer { L10n.setLanguage(.system) }
            for (name, payment, owed, folded) in looks {
                let card = JobMoneyCard(order: order, payment: payment, currency: "SAR", owedBack: owed,
                                        onAnswer: { _ in }, questionFolded: folded)
                let framed = card.padding(16).frame(width: 393).background(KhaytDesign.ground)
                    .environment(\.layoutDirection, lang == .ar ? .rightToLeft : .leftToRight)
                let r = ImageRenderer(content: framed)
                r.scale = 3
                let image = try XCTUnwrap(r.uiImage, name)
                if let out, let png = image.pngData() {
                    try png.write(to: out.appending(path: "above-\(name)-\(lang.rawValue).png"))
                }
            }
        }
    }

    /// A refused answer is said in the desktop's words (renderer/job-page.js).
    func testRefusalsAreTheDesktopsWords() {
        XCTAssertEqual(BookWriter.aboveRefusalKey("plan_recorded", answer: "keep"), "above.plan_recorded")
        XCTAssertEqual(BookWriter.aboveRefusalKey("base_above_bill", answer: "keep"), "above.plan_base")
        XCTAssertEqual(BookWriter.aboveRefusalKey("not_kept", answer: "keep"), "above.not_kept")
        XCTAssertEqual(BookWriter.aboveRefusalKey("not_kept", answer: "refund"), "above.not_kept")
        XCTAssertEqual(BookWriter.aboveRefusalKey("nothing_owed_back", answer: "refund"), "pay.refund_refused")
    }

    /// The phone's `above.*` words are the desktop's `jp.above_*` (and
    /// `pay.plan_recorded`), in all nine languages: they cannot drift.
    func testTheWordsAreTheDesktopsInEveryLanguage() async throws {
        let engine = try Self.sharedEngine.get()
        let map = ["above.ask": "jp.above_ask", "above.ask_again": "jp.above_ask_again", "above.refund": "jp.above_refund",
                   "above.keep": "jp.above_keep", "above.not_kept": "jp.above_not_kept", "above.plan_held": "jp.above_plan_held",
                   "above.plan_keep": "jp.above_plan_keep", "above.plan_not_now": "jp.above_plan_not_now",
                   "above.plan_base": "jp.above_plan_base", "above.plan_recorded": "pay.plan_recorded"]
        let res = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Resources")
        for (dir, engineLang) in ["en": "en", "ar": "ar", "de": "de", "es": "es", "fr": "fr", "ja": "ja",
                                  "pt-BR": "pt-BR", "tr": "tr", "zh-Hans": "zh"] {
            let table = try XCTUnwrap(NSDictionary(contentsOf: res.appending(path: "\(dir).lproj/Localizable.strings"))
                as? [String: String], dir)
            let words = try await engine.translations(language: engineLang)
            for (mine, theirs) in map {
                XCTAssertEqual(table[mine], words[theirs], "\(dir): \(mine)")
            }
        }
    }
}

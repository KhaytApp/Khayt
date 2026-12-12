import Foundation
import Testing
@testable import KhaytCore

/// THE ORACLE, for these tests only (never app code): the bundled lib run in the engine, so the
/// native rules can be held to it record for record, and the two things nothing native computes yet
/// (the journal, and the steps that are not above-bill rules: a credit note, a price edit).
extension KhaytEngine {
    /// lib/journal-rows.js is not in the Mac's bundle: the repo's own file is read into this test's engine.
    func aboveBillLoadJournal(_ source: String) throws {
        try runtime.evaluate(source)
    }

    /// One step of scripts/write-synced-above-bill-vectors.js `run`, by lib: `{ said, a }`.
    func aboveBillLibStep(book: [JSONValue], settings: [String: JSONValue], step: JSONValue) throws -> [String: JSONValue] {
        try runtime.call2(#"""
            (function (book, settings, st) {
              var P = KhaytOrderPayment, NOW = 1796810400000;
              var a = book.find(function (o) { return o.id === 'A'; });
              var ctx = { settings: settings, clients: [], orders: book, now: NOW, today: '2026-12-09' };
              var said = null;
              if (st.step === 'settle') said = { kept: P.settleAboveBill(a, ctx) };
              else if (st.step === 'answer') said = P.answerAboveBill(a, st.answer, ctx);
              else if (st.step === 'credit') {
                var r = KhaytInvoiceReversal.creditNote(a, { amount: st.amount, reason: 'returned', now: '2026-12-09T10:00:00.000Z',
                  id: st.id, settings: settings, orders: book, clients: [] });
                said = { ok: !!(r && r.ok) };
              }
              else if (st.step === 'refund') said = P.recordRefund(a, { amount: st.amount, at: '2026-12-09', method: 'cash' }, book, ctx);
              else if (st.step === 'edit') said = { ok: KhaytOrderEdit.applyJobEdit(a, st.change, { now: NOW, id: 'e', settings: settings, clients: [] }).ok };
              else if (st.step === 'arrive') { Object.assign(a, st.change); said = { kept: P.settleAboveBill(a, ctx) }; }
              else throw new Error('step ' + st.step);
              return { said: said, a: a };
            })(ARG0, ARG1, ARG2)
            """#, [.array(book), .object(settings), step], as: [String: JSONValue].self)
    }

    /// The generator's `journalOf` + `acct` over the whole book: A/R, Customer Credit, Cash / Bank.
    func aboveBillJournal(book: [JSONValue], settings: [String: JSONValue]) throws -> [String: Double] {
        try runtime.call2(#"""
            (function (book, settings) {
              var Tax = KhaytTax, M = KhaytOrderMoney, J = KhaytJournalRows, rows = [];
              book.forEach(function (o) {
                var profile = Tax.profileForOrder ? Tax.profileForOrder(o, settings) : Tax.profileFromSettings(settings);
                J.journalRowsFor(o, { orders: book, settings: settings, clients: [],
                  currency: M.orderCurrency(o, { settings: settings, clients: [] }),
                  net: function (p) { var t = Tax.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } })
                  .forEach(function (r) { rows.push(r); });
              });
              var r3 = function (n) { return Math.round((+n || 0) * 1000) / 1000; };
              var acct = function (a) {
                return r3(rows.filter(function (r) { return r[4] === a; }).reduce(function (s, r) { return s + (+r[5] || 0) - (+r[6] || 0); }, 0));
              };
              return { ar: acct('Accounts Receivable'), customerCredit: acct('Customer Credit'), journalCash: acct('Cash / Bank') };
            })(ARG0, ARG1)
            """#, [.array(book), .object(settings)], as: [String: Double].self)
    }
}

/// `AboveBill` against `test/fixtures/synced-above-bill-vectors.json`
/// (`scripts/write-synced-above-bill-vectors.js`, from lib/order-payment.js settleAboveBill and
/// answerAboveBill): all 64 stories, replayed step by step as the generator runs them, every field
/// of `after` asserted.
///
/// NATIVE: settle, answer (keep | refund), refund, arrive and twin, and of `after`: paid, kept,
/// refunded, owedBack, the question, the plan's rows and the lowering log rows. After every native
/// step the WHOLE job is also compared to what lib writes for the same step (the oracle above).
///
/// BY THE ORACLE (nothing native computes them yet): the book-wide journal (A/R, Customer Credit,
/// Cash / Bank: lib/journal-rows.js, read from the repo into the test's engine), the cash flow total
/// (`KhaytEngine.cashFlow`), and two steps that are other rules' (`credit`: lib/invoice-reversal.js
/// creditNote, one story; `edit`: lib/order-edit.js applyJobEdit, one story).
struct AboveBillVectorTests {

    typealias R = AboveBill

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    static let vectors: [[String: JSONValue]] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/synced-above-bill-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root["vectors"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }()

    /// The stories the generator holds to the no-plan answer (`likeNoPlan: true`). The fixture does not
    /// carry the flag, so it is read from the generator's own cases.
    static let likeNoPlan: [String] = {
        guard let text = try? String(contentsOf: repo.appending(path: "scripts/write-synced-above-bill-vectors.js"), encoding: .utf8) else { return [] }
        return text.split(separator: "\n").compactMap { line -> String? in
            guard line.contains("likeNoPlan: true"), let m = line.firstMatch(of: /\{ name: '([a-z0-9_]+)'/) else { return nil }
            return String(m.output.1)
        }
    }()

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    /// The generator's `r3`: `Math.round((+n || 0) * 1000) / 1000`.
    static func r3(_ n: Double) -> Double { R.milli(n) }
    static func r3(_ v: JSONValue?) -> JSONValue { .number(R.milli(R.num(v))) }

    static let now = Date(timeIntervalSince1970: 1_796_810_400)   // 2026-12-09T10:00:00.000Z
    static func ctx(_ settings: [String: JSONValue], _ book: [JSONValue]) -> R.Context {
        R.Context(settings: settings, clients: [], orders: book, today: "2026-12-09", now: now)
    }
    static func indexOfA(_ book: [JSONValue]) -> Int? { book.firstIndex { obj($0)["id"] == .string("A") } }

    static func said(_ a: R.Answer) -> JSONValue {
        var out: [String: JSONValue] = ["ok": .bool(a.ok)]
        if let refused = a.refused { out["refused"] = .string(refused) }
        if let kept = a.kept { out["kept"] = .number(kept) }
        if let refunded = a.refunded { out["refunded"] = .number(refunded) }
        if let above = a.above { out["above"] = .number(above) }
        if let short = a.short {
            out["short"] = .array(short.map { row in
                var o: [String: JSONValue] = ["taken": .number(row.taken)]
                if let id = row.id { o["id"] = id }
                return .object(o)
            })
        }
        return .object(out)
    }

    /// The generator's `read`, natively: job A after a step.
    static func read(_ a: [String: JSONValue], book: [JSONValue], settings: [String: JSONValue]) throws -> [String: JSONValue] {
        let op = obj(a["overpaid"])
        var out: [String: JSONValue] = [
            "paid": r3(a["paidAmount"]),
            "kept": .array(arr(op["receipts"]).map { .object(["key": obj($0)["key"] ?? .null, "amount": r3(obj($0)["amount"])]) }),
            "refunded": .number(r3(arr(op["refunds"]).reduce(0) { $0 + R.num(obj($1)["amount"]) })),
            "owedBack": .number(r3(try R.owedBack(a, orders: book, R.Context(settings: settings, clients: [])))),
        ]
        if JSSemantics.truthy(a["aboveBillAsk"]) {
            let q = obj(a["aboveBillAsk"])
            var ask: [String: JSONValue] = ["key": q["key"] ?? .null, "amount": r3(q["amount"]), "at": q["at"] ?? .null]
            if JSSemantics.truthy(q["planHeld"]) { ask["planHeld"] = .bool(true) }
            if JSSemantics.truthy(q["repeated"]) { ask["repeated"] = .bool(true) }
            out["ask"] = .object(ask)
        } else {
            out["ask"] = .null
        }
        if case .array(let rows)? = a["instalments"] {
            out["rows"] = .array(rows.map { row in
                let r = obj(row)
                var o: [String: JSONValue] = ["id": r["id"] ?? .null, "paid": .bool(JSSemantics.truthy(r["paid"]))]
                if let taken = r["taken"], taken != .null { o["taken"] = r3(taken) }
                return .object(o)
            })
        }
        out["loweringRows"] = .array(arr(a["paymentLog"]).filter { R.num(obj($0)["amount"]) < 0 }.map { e in
            let x = obj(e)
            return .object(["at": x["at"] ?? .null, "amount": r3(x["amount"]),
                            "why": JSSemantics.truthy(x["why"]) ? x["why"]! : .null,
                            "key": JSSemantics.truthy(x["key"]) ? x["key"]! : .null])
        })
        return out
    }

    struct Tally { var steps = 0; var native = 0; var byLib = 0; var fields = 0 }

    /// The generator's `run`: the story's steps on its book. With `want` (the fixture's `after`) every
    /// field is asserted and every native step is compared whole to lib's. Returns `after`.
    static func run(_ name: String, settings: [String: JSONValue], book start: [JSONValue], steps: [JSONValue],
                    want: [JSONValue]?, engine: KhaytEngine, tally: inout Tally) async throws -> [[String: JSONValue]] {
        var book = start
        var after: [[String: JSONValue]] = []
        for (n, raw) in steps.enumerated() {
            let st = obj(raw)
            let step = str(st["step"]) ?? "?"
            let at = "\(name) step \(n + 1) (\(step))"
            guard let i = indexOfA(book) else { Issue.record("\(at): no job A"); return after }
            var a = obj(book[i])
            var said: JSONValue = .null
            var native = true
            switch step {
            case "settle":
                said = .object(["kept": .number(r3(try R.settle(&a, ctx(settings, book))))])
            case "answer":
                said = Self.said(try R.answer(&a, str(st["answer"]) ?? "", ctx(settings, book)))
            case "refund":
                let refused = try R.recordRefund(&a, amount: R.num(st["amount"]), at: .string("2026-12-09"), method: .string("cash"),
                                                 orders: book, ctx(settings, book))
                #expect(refused == nil, "\(at): refused \(refused ?? "")")
                said = .object(["notices": .array([]), "effects": .array([.object(["type": .string("save")]), .object(["type": .string("render")])])])
            case "arrive":
                for (k, v) in obj(st["change"]) { a[k] = v }
                said = .object(["kept": .number(r3(try R.settle(&a, ctx(settings, book))))])
            case "twin":
                // Another device, from the same incoming record, settles (and answers) on its own.
                var other = start
                guard let j = indexOfA(other) else { Issue.record("\(at): no job A"); return after }
                var b = obj(other[j])
                try R.settle(&b, ctx(settings, other))
                other[j] = .object(b)
                if let answer = str(st["answer"]) { _ = try R.answer(&b, answer, ctx(settings, other)) }
                said = .object(["identical": .bool(b == a)])
            case "credit", "edit":
                // Other rules' steps (a credit note, a price edit): lib's own, through the oracle.
                native = false
                let lib = try await engine.aboveBillLibStep(book: book, settings: settings, step: raw)
                a = obj(lib["a"])
                said = lib["said"] ?? .null
            default:
                Issue.record("\(at): a step this test does not know")
                return after
            }
            tally.steps += 1
            if native { tally.native += 1 } else { tally.byLib += 1 }
            // THE WHOLE JOB, as lib writes it for the same step on the same book (asserted stories only).
            if want != nil, native, step != "twin" {
                let lib = try await engine.aboveBillLibStep(book: book, settings: settings, step: raw)
                #expect(JSONValue.object(a) == (lib["a"] ?? .null), "\(at): the job is not the one lib writes")
            }
            book[i] = .object(a)

            var got = try read(a, book: book, settings: settings)
            got["step"] = .string(step)
            got["said"] = said
            let journal = try await engine.aboveBillJournal(book: book, settings: settings)
            for k in ["ar", "customerCredit", "journalCash"] { got[k] = .number(journal[k] ?? .nan) }
            let flow = try await engine.cashFlow(orders: book, expenses: [], endMonth: "2026-12", months: 3,
                                                 settings: settings, clients: [])
            got["cashFlowTotal"] = .number(r3(flow.totals.collected - flow.totals.paidOut + flow.totals.undated - flow.totals.undatedOut))
            after.append(got)

            if let want {
                guard n < want.count else { Issue.record("\(at): the fixture has no `after` for it"); continue }
                let w = obj(want[n])
                #expect(Set(got.keys) == Set(w.keys), "\(at): fields \(got.keys.sorted()) against \(w.keys.sorted())")
                for k in w.keys.sorted() {
                    tally.fields += 1
                    #expect(got[k] == w[k], "\(at): \(k) is \(String(describing: got[k])), the vectors say \(String(describing: w[k]))")
                }
            }
        }
        return after
    }

    /// The vectors' day is 2026-12-09 at 10:00 UTC and one void is stamped 09:00 UTC: the same day
    /// from UTC-9 to UTC+13. The cash flow and a `now` read a day in this Mac's zone.
    static func zoneHolds() -> Bool {
        let hours = Double(TimeZone.current.secondsFromGMT(for: now)) / 3600
        guard hours >= -9, hours <= 13 else {
            Issue.record("run these stories in a zone between UTC-9 and UTC+13 (this Mac is at \(hours))")
            return false
        }
        return true
    }

    static func engine() async throws -> KhaytEngine {
        let engine = try KhaytEngine()
        let source = try String(contentsOf: repo.appending(path: "lib/journal-rows.js"), encoding: .utf8)
        try await engine.aboveBillLoadJournal(source)
        return engine
    }

    @Test("the vectors are there: 64 stories, and the generator's likeNoPlan list")
    func theVectorsAreThere() {
        #expect(Self.vectors.count == 64)
        #expect(Self.likeNoPlan.count >= 19, "the generator lost likeNoPlan stories")
        let names = Set(Self.vectors.compactMap { Self.str($0["name"]) })
        #expect(names.count == 64)
        for name in Self.likeNoPlan { #expect(names.contains(name), "\(name) is likeNoPlan in the generator and not in the vectors") }
    }

    @Test("all 64 stories, step by step: every field of `after`, and the whole job against lib")
    func stories() async throws {
        guard Self.zoneHolds() else { return }
        let engine = try await Self.engine()
        var tally = Tally()
        var ran = 0
        for v in Self.vectors {
            let name = Self.str(v["name"]) ?? "?"
            let steps = Self.arr(v["steps"]), want = Self.arr(v["after"])
            #expect(steps.count == want.count, "\(name): steps and after")
            let after = try await Self.run(name, settings: Self.obj(v["settings"]), book: Self.arr(v["book"]), steps: steps,
                                           want: want, engine: engine, tally: &tally)
            #expect(after.count == steps.count, "\(name): stopped after \(after.count) of \(steps.count) steps")
            ran += 1
        }
        #expect(ran == 64, "every story is replayed: \(ran) of 64")
        // Nothing skipped in silence: every step of the file ran, and all but the three that are other rules' ran natively.
        #expect(tally.steps == Self.vectors.reduce(0) { $0 + Self.arr($1["steps"]).count })
        #expect(tally.steps == 131 && tally.byLib == 3 && tally.native == 128, "steps \(tally.steps), native \(tally.native), by lib \(tally.byLib)")
        #expect(tally.fields > 1400, "fields asserted: \(tally.fields)")
    }

    /// ITEM 105: Keep on a plan's question ends EXACTLY where the same job with no plan ends (settled,
    /// then Keep): the same paid, kept receipts, owed back, refunded, A/R, Customer Credit, cash, cash
    /// flow and lowering rows. Only the plan's rows differ. As the generator checks it: the plan taken
    /// off every job of the book, the twin and the Refund answers dropped.
    @Test("likeNoPlan: a plan job, once kept, ends the same as the no-plan job")
    func aPlanJobEndsLikeTheNoPlanJob() async throws {
        guard Self.zoneHolds() else { return }
        let engine = try await Self.engine()
        var tally = Tally()
        var held = 0
        for v in Self.vectors {
            guard let name = Self.str(v["name"]), Self.likeNoPlan.contains(name) else { continue }
            let settings = Self.obj(v["settings"])
            let with = try await Self.run(name, settings: settings, book: Self.arr(v["book"]), steps: Self.arr(v["steps"]),
                                          want: nil, engine: engine, tally: &tally)
            let plainBook = Self.arr(v["book"]).map { job -> JSONValue in
                var o = Self.obj(job)
                o["instalments"] = nil
                o["instalmentBase"] = nil
                return .object(o)
            }
            let plainSteps = Self.arr(v["steps"]).filter { s in
                let st = Self.obj(s)
                return st["step"] != .string("twin") && !(st["step"] == .string("answer") && st["answer"] == .string("refund"))
            }
            let plain = try await Self.run(name + " (no plan)", settings: settings, book: plainBook, steps: plainSteps,
                                           want: nil, engine: engine, tally: &tally)
            guard let a = with.last, let b = plain.last else { Issue.record("\(name): nothing ran"); continue }
            #expect(a["rows"] != nil && b["rows"] == nil, "\(name): the plan is on one and not the other")
            for k in ["paid", "kept", "owedBack", "refunded", "ar", "customerCredit", "journalCash", "cashFlowTotal", "loweringRows"] {
                #expect(a[k] != nil && a[k] == b[k],
                        "\(name): \(k) is \(String(describing: a[k])), the same job with no plan \(String(describing: b[k]))")
            }
            held += 1
        }
        #expect(held == Self.likeNoPlan.count && held >= 19, "likeNoPlan held for \(held) of \(Self.likeNoPlan.count)")
    }

    // MARK: - The answer, bound to what the shop saw (the iPhone's BookWriter.answerAboveBill, #3275 / #3276)

    static func story(_ name: String) -> (settings: [String: JSONValue], book: [JSONValue]) {
        let v = vectors.first { str($0["name"]) == name } ?? [:]
        return (obj(v["settings"]), arr(v["book"]))
    }

    /// Job A of a story after a settle (and, for the second cut, the record arriving again).
    static func settled(_ name: String, arrive: [String: JSONValue] = [:]) throws -> (a: [String: JSONValue], c: R.Context) {
        let s = story(name)
        var a = obj(s.book.first { obj($0)["id"] == .string("A") })
        try R.settle(&a, ctx(s.settings, s.book))
        if !arrive.isEmpty {
            for (k, v) in arrive { a[k] = v }
            try R.settle(&a, ctx(s.settings, s.book))
        }
        return (a, ctx(s.settings, s.book))
    }

    @Test("bound: what was shown is what is done, and the job comes back answered")
    func boundAnswers() throws {
        let (a, c) = try Self.settled("answer_refund")
        let done = try R.answerShown(a, "refund", shown: (key: "synced:1000.00:1150.00", amount: 150), c)
        #expect(done.answer == R.Answer(ok: true, refunded: 150))
        #expect(done.order["aboveBillAsk"] == nil && done.order != a)
        let kept = try R.answerShown(a, "keep", shown: (key: "synced:1000.00:1150.00", amount: 150), c)
        #expect(kept.answer == R.Answer(ok: true) && kept.order["aboveBillAsk"] == nil)
    }

    @Test("bound: another question now, or another amount, is `changed` with nothing touched")
    func boundChanged() throws {
        let (a, c) = try Self.settled("answer_refund")
        let otherKey = try R.answerShown(a, "refund", shown: (key: "synced:900.00:1150.00", amount: 150), c)
        #expect(otherKey.answer == R.Answer(ok: false, refused: "changed") && otherKey.order == a)
        let otherAmount = try R.answerShown(a, "refund", shown: (key: "synced:1000.00:1150.00", amount: 100), c)
        #expect(otherAmount.answer == R.Answer(ok: false, refused: "changed") && otherAmount.order == a)
        // A plan's question read at 150, then a second cut synced in and a settle refreshed it to 250
        // under a new key: the old line's Keep is `changed`. Had the key stayed, the amount would say so.
        let (cut, cc) = try Self.settled("plan_keep_second_cut", arrive: ["price": .number(900)])
        let stale = try R.answerShown(cut, "keep", shown: (key: "synced:1000.00:1150.00", amount: 150), cc)
        #expect(stale.answer.refused == "changed" && stale.order == cut)
        let sameKey = try R.answerShown(cut, "keep", shown: (key: "synced:900.00:1150.00", amount: 150), cc)
        #expect(sameKey.answer.refused == "changed" && sameKey.order == cut)
        let right = try R.answerShown(cut, "keep", shown: (key: "synced:900.00:1150.00", amount: 250), cc)
        #expect(right.answer.ok && right.answer.kept == 250 && right.order["paidAmount"] == .number(900))
    }

    @Test("bound: the question is gone: Keep has nothing left to do, a Refund says it changed")
    func boundGone() throws {
        let (settled, c) = try Self.settled("answer_refund")
        var a = settled
        let first = try R.answer(&a, "keep", c)
        #expect(first.ok && a["aboveBillAsk"] == nil)
        let keep = try R.answerShown(a, "keep", shown: (key: "synced:1000.00:1150.00", amount: 150), c)
        #expect(keep.answer == R.Answer(ok: true) && keep.order == a)
        let refund = try R.answerShown(a, "refund", shown: (key: "synced:1000.00:1150.00", amount: 150), c)
        #expect(refund.answer == R.Answer(ok: false, refused: "changed") && refund.order == a)
    }

    @Test("bound: lib's own refusal is said as lib says it, and nothing is written")
    func boundRefusals() throws {
        let (a, c) = try Self.settled("plan_floor_holds")
        let refund = try R.answerShown(a, "refund", shown: (key: "synced:800.00:1000.00", amount: 200), c)
        #expect(refund.answer == R.Answer(ok: false, refused: "plan_recorded") && refund.order == a)
        let (b, bc) = try Self.settled("plan_keep_base_above_bill")
        let keep = try R.answerShown(b, "keep", shown: (key: "synced:800.00:1200.00", amount: 400), bc)
        #expect(keep.answer == R.Answer(ok: false, refused: "base_above_bill") && keep.order == b)
        var none = b
        none["aboveBillAsk"] = nil
        let noQuestion = try R.answer(&none, "keep", bc)
        #expect(noQuestion == R.Answer(ok: false, refused: "no_question"))
        var bad = b
        let badAnswer = try R.answer(&bad, "maybe", bc)
        #expect(badAnswer == R.Answer(ok: false, refused: "bad_answer") && bad == b)
    }

    // MARK: - The pieces

    @Test("the day: today as given, else the moment's own day, never UTC's cut")
    func theDay() {
        #expect(R.correctionDay(R.Context(settings: [:], today: "2026-12-09", now: Self.now)) == "2026-12-09")
        #expect(R.correctionDay(R.Context(settings: [:], now: Self.now)) == CashFlow.dayOnly(.string("2026-12-09T10:00:00.000Z")))
    }

    @Test("the key's figures are at the job's places, as toFixed prints them")
    func theKeyFigures() {
        #expect(R.fixed(1000, 2) == "1000.00" && R.fixed(100.125, 3) == "100.125" && R.fixed(10005, 0) == "10005")
        #expect(R.fixed(-0.0, 2) == "0.00" && R.fixed(1150.3, 2) == "1150.30")
    }

    @Test("only on the shop's own settings: none, the counters alone, or seen lost are not")
    func theShopsSettings() {
        #expect(!R.settingsAreTheShops([:]))
        #expect(!R.settingsAreTheShops(["invNumNext": .number(4), "cnNumYear": .number(2026)]))
        #expect(!R.settingsAreTheShops(["currency": .string("SAR"), "settingsLostAt": .string("2026-12-01")]))
        #expect(R.settingsAreTheShops(["currency": .string("SAR")]))
    }

    @Test("a voided job's refund is not this file's: said, never recorded wrong")
    func refundAfterVoidIsNotHere() {
        var a: [String: JSONValue] = ["id": .string("A"), "voidedAt": .string("2026-12-01"), "paidAmount": .number(100)]
        let before = a
        var said = false
        do {
            _ = try R.recordRefund(&a, amount: 10, at: .string("2026-12-09"), method: .null, orders: [.object(before)],
                                   R.Context(settings: ["currency": .string("SAR")]))
        } catch is R.RefundAfterVoidIsNotNative {
            said = true
        } catch {
            Issue.record("another error: \(error)")
        }
        #expect(said && a == before)
    }
}

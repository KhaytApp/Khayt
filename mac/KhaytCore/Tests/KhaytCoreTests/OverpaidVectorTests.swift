import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/overpaid-vectors.json` (#3055), written from the lib by
/// `scripts/write-overpaid-vectors.js`, replayed through the MAC's own bridges:
/// every step goes through the call the Mac's screens make, so a bridge that
/// drops `orders` or the flag fails here, not on a shop's job.
///
/// The portal step passes `overpaidWrites` unless the story pins the Mac before
/// its port (`withoutFlag`); its stories prove the off position is unchanged.
@Suite struct OverpaidVectorTests {

    struct File: Decodable { let vectors: [Story] }
    struct Story: Decodable {
        let name: String
        let book: [JSONValue]
        let steps: [JSONValue]
        let results: [JSONValue]
        let after: [After]
        /// What a host must have ported to replay this story (scripts/write-overpaid-vectors.js).
        let needs: [String]?
    }

    /// Rules this app has NOT ported yet. A story that needs one is skipped and COUNTED as a known
    /// issue, never silently: "keepExcess" is #3097's typed-excess rule (stories 30–49). Remove it from
    /// here when the Mac ports #3097, and every one of those stories runs.
    static let notPortedYet: Set<String> = []
    struct After: Decodable, Equatable {
        let paid: Double
        let overpaidIn: Double
        let overpaidRefunded: Double
        let owedBack: Double
        let unresolved: [Mismatch]?
    }
    struct Mismatch: Decodable, Equatable { let key: String; let amount: Double; let paidIn: String }

    static func stories() throws -> [Story] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/overpaid-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
    }

    static let settings: [String: JSONValue] = ["currency": .string("SAR")]
    static let now = ISO8601DateFormatter().date(from: "2026-11-12T09:00:00Z")!

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func num(_ v: JSONValue?) -> Double? {
        switch v { case .number(let n)?: return n; case .string(let s)?: return Double(s); default: return nil }
    }
    static func idOf(_ v: JSONValue) -> String? { if case .object(let o) = v { return str(o["id"]) }; return nil }
    /// JS `String(n)`: 50 → "50", 0.125 → "0.125".
    static func jsNumber(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
    }
    static func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 0.0005 }

    @Test("every overpaid story, step by step, through the Mac's bridges")
    func stories() async throws {
        // The vectors' payments are at 10:00 UTC on 3 Nov: the same day from
        // UTC-10 to UTC+13, and the engine reads a day in this Mac's zone.
        let hours = Double(TimeZone.current.secondsFromGMT()) / 3600
        // Said, never skipped in silence (#3098 review): a run outside this
        // range proves nothing about the stories, so it fails and says why.
        guard hours >= -10, hours <= 13 else {
            Issue.record("run these stories in a zone between UTC-10 and UTC+13 (this Mac is at \(hours)): the engine reads a payment's day in its own zone")
            return
        }
        let engine = try KhaytEngine()
        let all = try Self.stories()
        #expect(all.count >= 30, "the file lost stories")
        var skipped: [String] = []
        for story in all {
            if let needs = story.needs, !Set(needs).isDisjoint(with: Self.notPortedYet) { skipped.append(story.name); continue }
            try await Self.replay(story, engine)
        }
        // Loud, not silent: each run says how many stories wait for a port, as a known issue.
        if !skipped.isEmpty {
            withKnownIssue("\(skipped.count) overpaid stories need a rule the Mac has not ported yet (\(Self.notPortedYet.sorted().joined(separator: ", "))): port #3097, then empty notPortedYet") {
                Issue.record("not replayed: \(skipped.joined(separator: " | "))")
            }
        }
    }

    static func replay(_ story: Story, _ engine: KhaytEngine) async throws {
        var book = story.book
        let withoutFlag = story.name.contains("WITHOUT the")
        func index(_ id: String) -> Int { book.firstIndex { idOf($0) == id }! }
        for (i, raw) in story.steps.enumerated() {
            guard case .object(let st) = raw, let kind = str(st["step"]) else { continue }
            let a = book[index("A")]
            var got: [String: JSONValue] = [:]
            switch kind {
            case "portal":
                let items: JSONValue = .array([.object(["token": .string("tok"), "payment": st["payment"] ?? .null])])
                let r = try await engine.portalRecordPayment(
                    items: items, pubToken: "tok", order: a, today: "2026-11-03", settings: settings,
                    clients: [], another: st["another"] == .bool(true), orders: book,
                    overpaidWrites: !withoutFlag)
                book[index("A")] = r.order
                got = ["outcome": .string(r.outcome), "amount": .number(r.amount), "overpaid": .number(r.overpaid ?? 0)]
                if r.outcome == "currency_mismatch" { got["repeat"] = .bool(r.repeat == true) }
            case "refund":
                let r = try await engine.recordRefundAfterVoid(order: a, amount: num(st["amount"]) ?? 0,
                                                               at: str(st["at"]) ?? "2026-11-10", method: "",
                                                               orders: book)
                if let why = r.refused { got = ["refused": .string(why)] } else {
                    book[index("A")] = r.order; got = ["ok": .bool(true)]
                }
            case "carry":
                let to = str(st["to"]) ?? "B", amount = num(st["amount"]) ?? 0
                let r = try await engine.carryAfterVoid(from: a, to: book[index(to)],
                                                        id: "c-\(to)-\(jsNumber(amount))", amount: amount,
                                                        at: "2026-11-11", orders: book, settings: settings, clients: [])
                if let why = r.refused { got = ["refused": .string(why)] } else {
                    book[index(to)] = r.order; got = ["carried": .number(r.carried ?? 0)]
                }
            case "undo":
                let r = try await engine.portalUndoPayment(order: a, key: "ref:moyasar:" + (str(st["ref"]) ?? ""),
                                                           settings: settings, now: now, orders: book)
                if r.ok { book[index("A")] = r.order; got = ["ok": .bool(true), "amount": .number(r.amount)] }
                else { got = ["ok": .bool(false), "refused": r.refused.map { .string($0) } ?? .null] }
            case "void":
                let r = try await engine.voidInvoice(a, reason: "x", now: now, logWaste: false,
                                                     wasteId: "", today: "2026-11-12", wasteNote: "")
                book[index("A")] = r.order; got = ["ok": .bool(r.ok)]
            case "credit":
                let r = try await engine.creditNote(a, amount: num(st["amount"]) ?? 0, reason: "x", now: now, id: "CN-1")
                book[index("A")] = r.order; got = ["ok": .bool(r.ok)]
            case "setCurrency":
                if case .object(var o) = a { o["currency"] = st["currency"] ?? .null; book[index("A")] = .object(o) }
                got = ["ok": .bool(true)]
            case "dismiss":
                let r = PortalMismatches.dismiss(a, key: str(st["key"]) ?? "", amount: num(st["amount"]) ?? 0,
                                                 paidIn: str(st["paidIn"]) ?? "", now: "2026-11-03T12:00:00.000Z")
                book[index("A")] = r.order; got = ["ok": .bool(r.ok)]
            case "manual":
                // The SHEET and the RULE agree: the cap the Record payment
                // sheet reads (cashDue's manualCap, one crossing) says "over"
                // exactly when recordPayment's refuseOverCap refuses (#3055).
                // Only for a PLAIN save without the flag: with the keep option, or on a host that keeps
                // overpaid money, a figure above the cap can be accepted (kept, or the same total), and
                // the sheet's own preflight (KeptMoneyOnceVectorTests) is what agrees with the rule there.
                if st["refuseOverCap"] == .bool(true), st["keepExcess"] != .bool(true), st["flag"] != .bool(true) {
                    let due = try await engine.cashDue(order: a, settings: settings, orders: book)
                    let typed = num(st["amount"]) ?? 0
                    let sheetSaysOver = due.cap.map { typed > $0 + 0.0005 } ?? false
                    let wantRefused = { if case .object(let w) = story.results[i] { return w["refused"] == .string("over_owed") }; return false }()
                    #expect(sheetSaysOver == wantRefused,
                            "\(story.name) · step \(i + 1): the sheet's cap \(due.cap ?? -1) says over=\(sheetSaysOver) for \(typed)")
                }
                // As the writer plays it: `keepExcess` is the sheet's "Record {cap} and keep {rest}"
                // (keepExcessAsOwedBack, under the sheet's key); `flag` a save WITH overpaidWrites but
                // without the keep; `withoutFlag` a host that keeps nothing (both flags off).
                let keep = st["keepExcess"] == .bool(true)
                let writes = (keep || st["flag"] == .bool(true)) && st["withoutFlag"] != .bool(true)
                let r = try await engine.recordPayment(order: a, amount: num(st["amount"]) ?? 0,
                                                       method: str(st["method"]) ?? "cash",
                                                       paidAt: str(st["paidAt"]) ?? "2026-11-03", today: "2026-11-03",
                                                       settings: settings, orders: book,
                                                       refuseOverCap: st["refuseOverCap"] == .bool(true),
                                                       overpaidWrites: writes, keepExcessAsOwedBack: keep,
                                                       paymentKey: str(st["key"]))
                if let why = r.refused {
                    got = ["refused": .string(why), "cap": r.cap.map { .number($0) } ?? .null]
                    if let kept = r.kept { got["kept"] = .number(kept) }
                } else {
                    book[index("A")] = r.order
                    got = ["ok": .bool(true)]
                    if let over = r.overpaid { got["overpaid"] = .number(over) }
                    if r.repeat == true { got["repeat"] = .bool(true); got["effects"] = .number(Double(r.effects.count)) }
                    if st["showEffects"] == .bool(true) {
                        got["effects"] = .array(r.effects.map { .string($0) })
                        if case .object(let o) = r.order {
                            got["paidAt"] = o["paidAt"] ?? .null
                            got["method"] = o["paymentMethod"] ?? .null
                        }
                    }
                }
            case "clear", "clearNoBook", "clearEmptyBook", "clearOtherBook":
                // The Mac's Clear payment passes the whole book; the others prove the rule FAILS CLOSED
                // without one, with an empty one, or with one that does not hold this job.
                let shape: [JSONValue]? = kind == "clear" ? book : kind == "clearNoBook" ? nil
                    : kind == "clearEmptyBook" ? [] : book.filter { idOf($0) != "A" }
                let r = try await engine.clearPayment(order: a, orders: shape)
                if let why = r.refused { got = ["refused": .string(why)] } else {
                    book[index("A")] = r.order; got = ["ok": .bool(true)]
                }
            case "setPrice":
                if case .object(var o) = a { o["price"] = st["price"] ?? .null; book[index("A")] = .object(o) }
                got = ["ok": .bool(true)]
            default:
                Issue.record("\(story.name): step \(kind) is new, and this test does not know it"); continue
            }
            Self.expectSame(got, story.results[i], "\(story.name) · step \(i + 1) (\(kind))")

            // The job's money after the step, read the way the Mac's screens read it.
            let after = book[index("A")]
            let facts = try await engine.carryFacts(book, settings: settings, clients: [])["A"]
            let want = story.after[i]
            var paid = 0.0
            if case .object(let o) = after { paid = num(o["paidAmount"]) ?? 0 }
            let where_ = "\(story.name) · after step \(i + 1)"
            #expect(close(paid, want.paid), "\(where_): paid \(paid), want \(want.paid)")
            #expect(close(facts?.overpaidIn ?? 0, want.overpaidIn), "\(where_): overpaidIn")
            #expect(close(facts?.overpaidRefunded ?? 0, want.overpaidRefunded), "\(where_): overpaidRefunded")
            #expect(close(facts?.owedBack ?? 0, want.owedBack), "\(where_): owedBack \(facts?.owedBack ?? 0), want \(want.owedBack)")
            if let unresolved = want.unresolved {
                let mine = PortalMismatches.unresolved(after)
                    .map { Mismatch(key: $0.key, amount: $0.amount, paidIn: $0.paidIn) }
                #expect(mine == unresolved, "\(where_): unresolved \(mine)")
            }
        }
    }

    /// Every field the vector states is what the Mac said. Numbers to the fils.
    static func expectSame(_ got: [String: JSONValue], _ want: JSONValue, _ where_: String) {
        guard case .object(let w) = want else { Issue.record("\(where_): no result"); return }
        for (k, v) in w {
            let g = got[k]
            switch (g, v) {
            case (.number(let a)?, .number(let b)): #expect(close(a, b), "\(where_): \(k) \(a), want \(b)")
            case (nil, .null): break
            default: #expect(g == v, "\(where_): \(k) \(String(describing: g)), want \(v)")
            }
        }
    }
}

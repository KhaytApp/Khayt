import Foundation
import Testing
@testable import KhaytCore

/// `ImportOnce` against `test/fixtures/import-once-vectors.json`, which
/// `scripts/import-once-vectors.js` writes from `lib/import-once.js`.
///
/// The orchestration is Swift. Its five steps are the engine's EXISTING
/// wrappers — `changeCustomer`, `editJob`, `lanRest` — the same calls the
/// app makes, so the book a vector expects is the book the Mac would write.
/// If this fails, the Mac would take a phone's edit differently from the
/// desktop: the finding, not the test.
struct ImportOnceVectorTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/import-once-vectors.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func steps(_ engine: KhaytEngine) -> ImportOnce.Steps {
        ImportOnce.Steps(
            customer: { order, clientId, clients, settings, ctx in
                let r = try await engine.changeCustomer(order: order, clientId: clientId, clients: clients, settings: settings,
                                                        now: Date(timeIntervalSince1970: ctx.now / 1000), editId: ctx.editId)
                return (r.ok, r.order, r.reason)
            },
            tracked: { order, fields, settings, ctx in
                try await engine.editJob(order: order, fields: fields, settings: settings,
                                         now: Date(timeIntervalSince1970: ctx.now / 1000), editId: ctx.editId).order
            },
            rest: { op, root, args in
                let r = try await engine.lanRest(op, store: .object(root), args: args)
                return ImportOnce.RestAnswer(status: r.status, body: r.body, store: r.changed)
            })
    }

    static func obj(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }
    static func arr(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }
    static func str(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v { return s }
        return nil
    }
    static func num(_ v: JSONValue?) -> Double {
        if case .number(let n)? = v { return n }
        return .nan
    }

    @Test("the lists are the lib's")
    func listsAgree() throws {
        let c = Self.obj(try Self.fixture()["constants"])
        let strings: (String) -> [String] = { Self.arr(c[$0]).compactMap(Self.str) }
        #expect(strings("PHONE_WRITABLE") == ImportOnce.phoneWritable)
        #expect(strings("NEVER_OFFERED") == ImportOnce.neverOffered)
        #expect(strings("EDIT_RULE_FIELDS") == ImportOnce.editRuleFields)
        #expect(strings("REPRICE_FIELDS") == ImportOnce.repriceFields)
        #expect(strings("CUSTOMER_MESSAGES") == ImportOnce.customerMessages)
        #expect(strings("WEBHOOKS") == ImportOnce.webhooks)
        let money = Self.obj(c["PHONE_MONEY_FIELDS"]).mapValues { Self.arr($0).compactMap(Self.str) }
        #expect(money == ImportOnce.phoneMoneyFields)
        let stock = Self.obj(c["STOCK_FIELDS"]).mapValues { Self.arr($0).compactMap(Self.str) }
        #expect(stock == ImportOnce.stockFields)
        #expect(Self.num(c["KEEP_REQUEST_DAYS"]) == ImportOnce.keepRequestDays)
        #expect(Self.num(c["KEEP_STUB_DAYS"]) == ImportOnce.keepStubDays)
        // The Mac's own list of what a phone may write is the same list.
        #expect(Set(ImportOnce.phoneWritable).count == ImportOnce.phoneWritable.count)
    }

    @Test("every plan row is the lib's")
    func plansAgree() throws {
        let cases = Self.arr(try Self.fixture()["apply"])
        #expect(cases.count >= 15)
        for case .object(let c) in cases {
            let plan = ImportOnce.plan(root: Self.obj(c["root"]), request: Self.obj(c["request"]))
            #expect(plan == c["plan"], "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("every apply leaves the lib's book, outcome and losses")
    func appliesAgree() async throws {
        let engine = try KhaytEngine()
        let steps = Self.steps(engine)
        for case .object(let c) in Self.arr(try Self.fixture()["apply"]) {
            let name = Self.str(c["name"]) ?? ""
            let o = Self.obj(c["opts"])
            let out = Self.obj(c["out"])
            let r = try await ImportOnce.apply(root: Self.obj(c["root"]), request: Self.obj(c["request"]),
                                               ticks: Self.obj(c["ticks"]), now: Self.num(o["now"]),
                                               today: Self.str(o["today"]), device: Self.str(o["device"]), steps: steps)
            #expect(r.outcomeJSON == out["outcome"], "\(name)")
            #expect(JSONValue.array(r.losses) == out["losses"], "\(name)")
            #expect(JSONValue.object(r.root) == out["root"], "\(name)")
        }
    }

    @Test("what reaches a host: no customer messages, webhooks only when asked")
    func effectsAgree() throws {
        for case .object(let c) in Self.arr(try Self.fixture()["effects"]) {
            let notify = Self.obj(c["opts"])["notifyApps"] == .bool(true)
            #expect(JSONValue.array(ImportOnce.hostEffects(Self.arr(c["effects"]), notifyApps: notify)) == c["out"],
                    "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("the stub, a restore that lost the decision, and pruning")
    func stubAgrees() throws {
        let s = Self.obj(try Self.fixture()["stub"])
        let i = Self.obj(s["inputs"])
        let committed = Self.obj(i["committedRoot"])
        let restored = Self.obj(i["restoredRoot"])
        let outcome = Self.obj(i["outcome"]).mapValues { Self.arr($0).compactMap(Self.str) }
        let stamp = ImportOnce.bookStamp(root: committed, taken: outcome["taken"] ?? [])
        #expect(stamp == s["stamp"])
        #expect(ImportOnce.stub(request: Self.obj(i["request"]), outcome: outcome, stamp: stamp, now: Self.num(i["now"])) == s["stub"])
        let answer = ImportOnce.prunedAnswer(stub: s["stub"]!)
        #expect(answer.status == 410)
        #expect(answer.body == Self.obj(s["prunedAnswer"])["body"])
        #expect(ImportOnce.stampSurvives(root: committed, stamp: stamp) == true)
        #expect(ImportOnce.stampSurvives(root: restored, stamp: stamp) == false)
        #expect(ImportOnce.stampSurvives(root: restored, stamp: i["lostRemovalStamp"]) == false)
        let days = Self.obj(i["days"])
        let check: (JSONValue?, [JSONValue], [String: JSONValue], Double) -> Void = { want, entries, root, now in
            let got = ImportOnce.prune(entries: entries, root: root, now: now)
            #expect(JSONValue.array(got.entries) == Self.obj(want)["entries"])
            #expect(JSONValue.array(got.reopened) == Self.obj(want)["reopened"])
        }
        check(s["pruneDay1"], [i["entry"]!], committed, Self.num(days["d1"]))
        check(s["pruneDay91"], Self.arr(Self.obj(s["pruneDay1"])["entries"]), committed, Self.num(days["d91"]))
        check(s["pruneDay366"], Self.arr(Self.obj(s["pruneDay91"])["entries"]), committed, Self.num(days["d366"]))
        check(s["reopenRestored"], [i["entry"]!], restored, Self.num(days["d2"]))
        check(s["reopenAfterRequestPruned"], Self.arr(Self.obj(s["pruneDay91"])["entries"]), restored, Self.num(days["d100"]))
    }

    @Test("bidi controls never reach the sheet")
    func bidi() {
        #expect(ImportOnce.stripBidi("\u{202E}evil\u{202C} \u{2066}receipt\u{2069}") == "evil receipt")
    }
}

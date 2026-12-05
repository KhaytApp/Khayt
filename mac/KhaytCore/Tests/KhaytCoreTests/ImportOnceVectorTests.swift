import Foundation
import Testing
@testable import KhaytCore

/// `ImportOnce` against `test/fixtures/import-once-vectors.json`, which
/// `scripts/import-once-vectors.js` writes from `lib/import-once.js`.
///
/// The orchestration is Swift. Its steps here are the engine's EXISTING
/// wrappers — `applyJobEdit`, `lanRest`, `deleteOrders` / `deleteClients`,
/// `deleteVerdicts` — the rules the desktop runs, so the book a vector expects
/// is the book these steps leave. (The app's own steps make a status move the
/// Mac's real move, which also deducts inside the write: `ImportStepsTests`.)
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

    static func rows(_ root: [String: JSONValue], _ key: String) -> [JSONValue] {
        if case .array(let a)? = root[key] { return a }
        return []
    }

    /// The engine's own rules as steps. Effects are the lib's (`JSONValue`).
    static func steps(_ engine: KhaytEngine) -> ImportOnce.Steps<JSONValue> {
        ImportOnce.Steps<JSONValue>(
            jobEdit: { root, id, fields, ctx in
                var list = rows(root, "printLog")
                guard let at = list.firstIndex(where: { ImportOnce.idOf($0) == id }) else { return .init(ok: false, code: "gone") }
                let settings: [String: JSONValue] = { if case .object(let s)? = root["settings"] { return s }; return [:] }()
                let r = try await engine.applyJobEdit(order: list[at], fields: fields, clients: rows(root, "clients"),
                                                      settings: settings, now: Date(timeIntervalSince1970: ctx.now / 1000),
                                                      editId: ctx.editId, priceId: ctx.editId)
                guard r.ok else { return .init(ok: false, code: r.reason ?? "refused") }
                guard r.changed else { return .init(ok: true, root: root, changed: false) }
                list[at] = r.order
                var out = root
                out["printLog"] = .array(list)
                return .init(ok: true, root: out)
            },
            rest: { op, root, args in
                let r = try await engine.lanRest(op, store: .object(root), args: args)
                guard r.status == 200 || r.status == 201 else {
                    let code: String? = { if case .object(let b) = r.body, case .string(let c)? = b["code"] { return c }; return nil }()
                    return .init(ok: false, code: code ?? "\(op)_refused")
                }
                return .init(ok: true, root: r.changed ?? root)
            },
            remove: { root, collection, id in
                let r = collection == "printLog" ? try await engine.deleteOrders(book: root, ids: [id])
                                                 : try await engine.deleteClients(book: root, ids: [id])
                if let skip = r.skipped.first { return .init(ok: false, code: skip.reason) }
                var out = root
                for (k, v) in r.book { out[k] = v }
                return .init(ok: true, root: out)
            },
            refusal: { root, collection, id in
                let v = try await verdicts(engine, root)
                return collection == "printLog" ? v.orders[id] : v.clients[id]
            })
    }

    static func verdicts(_ engine: KhaytEngine, _ root: [String: JSONValue]) async throws -> ImportOnce.Verdicts {
        let v = try await engine.deleteVerdicts(orders: rows(root, "printLog"), clients: rows(root, "clients"),
                                                giftCards: rows(root, "giftCards"))
        return ImportOnce.Verdicts(orders: v.orders, clients: v.clients.mapValues(\.reason))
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
    static func strings(_ v: JSONValue?) -> [String] { arr(v).compactMap(str) }

    @Test("the lists are the lib's")
    func listsAgree() throws {
        let c = Self.obj(try Self.fixture()["constants"])
        #expect(Self.strings(c["PHONE_WRITABLE"]) == ImportOnce.phoneWritable)
        #expect(Self.obj(c["IMPORTABLE"]).mapValues(Self.strings) == ImportOnce.importable)
        #expect(Self.strings(c["CREATABLE"]) == ImportOnce.creatable)
        #expect(Self.strings(c["REMOVABLE"]) == ImportOnce.removable)
        #expect(Self.obj(c["CREATE"]).mapValues(Self.strings) == ImportOnce.create)
        #expect(Self.strings(c["CREATE_ELSEWHERE"]) == ImportOnce.createElsewhere)
        #expect(Self.obj(c["TYPES"]).mapValues { Self.obj($0).compactMapValues(Self.str) } == ImportOnce.types)
        #expect(Self.strings(c["MOVABLE"]) == ImportOnce.movable)
        #expect(Self.obj(c["PHONE_MONEY_FIELDS"]).mapValues(Self.strings) == ImportOnce.phoneMoneyFields)
        #expect(Self.obj(c["STOCK_FIELDS"]).mapValues(Self.strings) == ImportOnce.stockFields)
        #expect(Self.strings(c["NEVER_SHOWN"]) == ImportOnce.neverShown)
        #expect(Self.strings(c["JOB_SHOWN_ELSEWHERE"]) == ImportOnce.jobShownElsewhere)
        #expect(Self.str(c["MASK"]) == ImportOnce.mask)
        #expect(Self.strings(c["CUSTOMER_MESSAGES"]) == ImportOnce.customerMessages)
        #expect(Self.strings(c["WEBHOOKS"]) == ImportOnce.webhooks)
        #expect(Self.num(c["KEEP_REQUEST_DAYS"]) == ImportOnce.keepRequestDays)
        #expect(Self.num(c["KEEP_STUB_DAYS"]) == ImportOnce.keepStubDays)
    }

    @Test("every plan row is the lib's")
    func plansAgree() async throws {
        let engine = try KhaytEngine()
        let cases = Self.arr(try Self.fixture()["apply"])
        #expect(cases.count >= 20)
        for case .object(let c) in cases {
            let root = Self.obj(c["root"])
            let plan = ImportOnce.plan(root: root, request: Self.obj(c["request"]), verdicts: try await Self.verdicts(engine, root))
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
                                               today: Self.str(o["today"]), device: Self.str(o["device"]),
                                               hostDevice: Self.str(o["hostDevice"]), approvedBy: Self.str(o["approvedBy"]),
                                               steps: steps)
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

    @Test("the stub, a restore that lost the decision (only on evidence), and pruning")
    func stubAgrees() throws {
        let s = Self.obj(try Self.fixture()["stub"])
        let i = Self.obj(s["inputs"])
        let committed = Self.obj(i["committedRoot"])
        let outcome = Self.obj(i["outcome"]).mapValues(Self.strings)
        let stamp = ImportOnce.bookStamp(root: committed, taken: outcome["taken"] ?? [])
        #expect(stamp == s["stamp"], "the fingerprint is the lib's")
        #expect(ImportOnce.stub(request: Self.obj(i["request"]), outcome: outcome, stamp: stamp, now: Self.num(i["now"])) == s["stub"])
        let answer = ImportOnce.prunedAnswer(stub: s["stub"]!)
        #expect(answer.status == 410)
        #expect(answer.body == Self.obj(s["prunedAnswer"])["body"])
        let lost = Self.obj(s["lost"])
        for (name, rootKey) in [("committed", "committedRoot"), ("restored", "restoredRoot"),
                                ("sameRevOtherContent", "sameRevOtherContent"), ("deletedSince", "deletedSince"),
                                ("movedOn", "movedOn"), ("otherBook", "otherBook")] {
            #expect(JSONValue.bool(ImportOnce.stampLost(root: Self.obj(i[rootKey]), stamp: stamp)) == lost[name], "\(name)")
        }
        #expect(JSONValue.bool(ImportOnce.stampLost(root: Self.obj(i["restoredRoot"]), stamp: i["lostRemovalStamp"])) == lost["removalUndone"])
        let days = Self.obj(i["days"])
        let check: (String, [JSONValue], [String: JSONValue], Double) -> Void = { want, entries, root, now in
            let got = ImportOnce.prune(entries: entries, root: root, now: now)
            #expect(JSONValue.array(got.entries) == Self.obj(s[want])["entries"], "\(want)")
            #expect(JSONValue.array(got.reopened) == Self.obj(s[want])["reopened"], "\(want)")
        }
        check("pruneDay1", [i["entry"]!], committed, Self.num(days["d1"]))
        check("pruneDay91", Self.arr(Self.obj(s["pruneDay1"])["entries"]), committed, Self.num(days["d91"]))
        check("pruneDay366", Self.arr(Self.obj(s["pruneDay91"])["entries"]), committed, Self.num(days["d366"]))
        check("reopenRestored", [i["entry"]!], Self.obj(i["restoredRoot"]), Self.num(days["d2"]))
        check("reopenAfterRequestPruned", Self.arr(Self.obj(s["pruneDay91"])["entries"]), Self.obj(i["restoredRoot"]), Self.num(days["d100"]))
        check("pruneUnreadable", [i["unreadable"]!], committed, Self.num(days["d1"]))
    }

    @Test("a reopened request offers no payment again")
    func reopenedPlan() throws {
        let s = Self.obj(try Self.fixture()["stub"])
        let i = Self.obj(s["inputs"])
        let plan = ImportOnce.plan(root: Self.obj(i["restoredRoot"]), request: Self.obj(i["reopenedRequest"]),
                                   verdicts: ImportOnce.Verdicts())
        #expect(plan == s["reopenedPlan"])
        #expect(Self.arr(Self.obj(plan)["rows"]).allSatisfy { Self.obj($0)["payment"] == .null })
    }

    @Test("the split is the lib's")
    func splitAgrees() throws {
        let sp = Self.obj(try Self.fixture()["split"])
        let entries = Self.arr(sp["entries"])
        #expect(JSONValue.array(ImportOnce.splitKeys(entries, maxRecords: 2).map(JSONValue.array)) == sp["byTwo"])
        #expect(JSONValue.array(ImportOnce.splitKeys(entries, maxRecords: 100, maxBytes: 150).map(JSONValue.array)) == sp["byBytes"])
    }

    @Test("bidi controls never reach the sheet; a surrogate pair is never cut in half")
    func bidi() {
        #expect(ImportOnce.stripBidi("\u{202E}evil\u{202C} \u{2066}receipt\u{2069}") == "evil receipt")
        #expect(ImportOnce.cut(String(repeating: "a", count: 199) + "\u{1F600}", 200) == String(repeating: "a", count: 199))
    }
}

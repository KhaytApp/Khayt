import Foundation
import Testing
@testable import KhaytCore

/// The stock ledger's Swift twin (item 14 Phase 0.1) replays every vector
/// lib/stock-ledger.js writes (test/fixtures/stock-ledger-vectors.json): the
/// same fingerprints byte for byte, the same validation reasons, the same
/// winners, the same grams left on every spool, and the same records written.
struct StockLedgerVectorTests {
    static func vectors() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/stock-ledger-vectors.json")
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else { return [:] }
        return v
    }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func text(_ v: JSONValue?) -> String { JSSemantics.text(v) }
    static func ctx(_ v: JSONValue?) -> StockLedger.Ctx {
        let o = obj(v)
        return StockLedger.Ctx(by: text(o["by"]), n: Int(JSSemantics.number(o["n"])), localDate: text(o["localDate"]), at: text(o["at"]))
    }
    static func epoch(_ v: JSONValue?) -> StockLedger.Epoch? {
        let e = obj(obj(v)["epoch"])
        guard !e.isEmpty else { return nil }
        return StockLedger.Epoch(epochN: Int(JSSemantics.number(e["epochN"])), epochId: text(e["epochId"]))
    }
    static func reason(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func key(_ r: JSONValue) -> String {
        let o = obj(r)
        return "\(text(o["id"]))|\(text(o["by"]))|\(text(o["n"]))"
    }

    @Test("rounding, fingerprints and validation are the rule's, byte for byte")
    func basics() throws {
        let v = try Self.vectors()
        let rounding = Self.list(v["rounding"])
        #expect(rounding.count >= 10)
        for r in rounding {
            let o = Self.obj(r)
            #expect(StockLedger.toDg(o["grams"]) == JSSemantics.number(o["dg"]), Comment(rawValue: Self.text(o["grams"])))
        }
        for f in Self.list(v["fingerprints"]) {
            let o = Self.obj(f)
            let rec = Self.obj(o["record"])
            #expect(StockLedger.canonical(StockLedger.content(rec)) == Self.text(o["canonical"]), Comment(rawValue: Self.text(rec["id"])))
            #expect(StockLedger.fingerprint(rec) == Self.text(o["fp"]), Comment(rawValue: Self.text(rec["id"])))
        }
        let cases = Self.list(v["validation"])
        #expect(cases.count >= 20)
        for c in cases {
            let o = Self.obj(c)
            #expect(StockLedger.validate(o["record"] ?? .null) == Self.reason(o["reason"]), Comment(rawValue: Self.text(o["name"])))
        }
    }

    @Test("fold: one winner per id whatever the arrival order; losers leave stubs; invalid records are named")
    func fold() throws {
        for c in Self.list(try Self.vectors()["fold"]) {
            let o = Self.obj(c), want = Self.obj(o["expect"])
            let out = StockLedger.fold(Self.obj(o["book"]), Self.list(o["incoming"]))
            let name = Comment(rawValue: Self.text(o["name"]))
            #expect(out.stockMoves.map(Self.key) == Self.list(want["moves"]).map(Self.text), name)
            #expect(out.stockSuperseded.map { Self.text(Self.obj($0)["id"]) } == Self.list(want["stubs"]).map(Self.text), name)
            #expect(out.dropped == Self.list(want["dropped"]), name)
        }
    }

    @Test("every story: what is left on each spool, its latest checkpoint, the frontier, what counts, and every fingerprint")
    func stories() throws {
        let stories = Self.list(try Self.vectors()["stories"])
        #expect(stories.count >= 19)
        for s in stories {
            let o = Self.obj(s), book = Self.obj(o["book"]), want = Self.obj(o["expect"])
            let name = Comment(rawValue: Self.text(o["name"]))
            for (spool, w) in Self.obj(want["spools"]) {
                let st = StockLedger.spoolState(book, spool, epoch: Self.epoch(o["opts"]))
                let ww = Self.obj(w)
                #expect(st.dg == JSSemantics.number(ww["dg"]), name)
                #expect(st.latest.map { Self.text($0["id"]) } == Self.reason(ww["latest"]), name)
                #expect(st.frontier.map { Self.text($0["id"]) } == Self.list(ww["frontier"]).map(Self.text), name)
                #expect(st.ancestors.map { Self.text($0["id"]) } == Self.list(ww["ancestors"]).map(Self.text), name)
                #expect(st.counted.map { Self.text($0["id"]) }.sorted(by: StockLedger.less) == Self.list(ww["counted"]).map(Self.text), name)
            }
            for r in Self.list(book["stockMoves"]) where StockLedger.validate(r) == nil {
                #expect(StockLedger.fingerprint(Self.obj(r)) == Self.text(Self.obj(want["fps"])[Self.key(r)]), name)
            }
        }
    }

    @Test("writers: exactly the records the rule writes, from the same book")
    func writers() throws {
        let v = try Self.vectors()
        let shared = Self.obj(v["writerBook"])
        let writers = Self.list(v["writers"])
        #expect(writers.count >= 15)
        for w in writers {
            let o = Self.obj(w), args = Self.list(o["args"]), c = Self.ctx(o["ctx"]), ep = Self.epoch(o["opts"])
            let book = o["book"] == nil ? shared : Self.obj(o["book"])
            let a = args.first ?? .null
            let out: StockLedger.Written
            switch Self.text(o["fn"]) {
            case "jobFinish": out = StockLedger.jobFinish(book, a, c, epoch: ep)
            case "jobReturn": out = StockLedger.jobReturn(book, a, c, epoch: ep)
            case "waste": out = StockLedger.waste(book, a, c, epoch: ep)
            case "wasteUndo": out = StockLedger.wasteUndo(book, a, c, epoch: ep)
            case "receipt": out = StockLedger.receipt(book, a, c, epoch: ep)
            case "spoolReceipt": out = StockLedger.spoolReceipt(book, a, c, epoch: ep)
            case "checkpoint": out = StockLedger.checkpoint(book, a, c, epoch: ep)
            default: Issue.record(Comment(rawValue: "unknown writer \(Self.text(o["fn"]))")); continue
            }
            let want = Self.obj(o["expect"])
            let name = Comment(rawValue: Self.text(o["name"]))
            #expect((out.record ?? .null) == (want["record"] ?? .null), name)
            #expect(out.reason == Self.reason(want["reason"]), name)
        }
    }

    @Test("the switch-on, legacy conversion and the checker")
    func openingLegacyChecker() throws {
        let v = try Self.vectors()
        let op = Self.obj(v["opening"]), opWant = Self.obj(op["expect"])
        let e = Self.obj(op["epoch"])
        let opened = StockLedger.openings(Self.obj(op["book"]),
                                          StockLedger.Epoch(epochN: Int(JSSemantics.number(e["epochN"])), epochId: Self.text(e["epochId"])),
                                          Self.ctx(op["ctx"]))
        #expect(opened.records == Self.list(opWant["records"]))
        #expect(opened.skipped == Self.list(opWant["skipped"]))
        #expect(opened.reason == Self.reason(opWant["reason"]))

        let lg = Self.obj(v["legacy"])
        for c in Self.list(lg["cases"]) {
            let o = Self.obj(c), want = Self.obj(o["expect"])
            let out = StockLedger.legacyFromWrite(Self.obj(lg["book"]), o["write"] ?? .null, Self.ctx(lg["ctx"]))
            let name = Comment(rawValue: Self.text(o["name"]))
            #expect((out.record ?? .null) == (want["record"] ?? .null), name)
            #expect((out.checker ?? .null) == (want["checker"] ?? .null), name)
            #expect(out.reason == Self.reason(want["reason"]), name)
        }

        let ck = Self.obj(v["checker"]), ckWant = Self.obj(ck["expect"])
        let out = StockLedger.check(Self.obj(ck["book"]))
        #expect(out.differs == Self.list(ckWant["differs"]))
        #expect(out.concurrent == Self.list(ckWant["concurrent"]))
        #expect(out.unweighed == Self.list(ckWant["unweighed"]))
        #expect(out.dropped == Self.list(ckWant["dropped"]))
    }

    @Test("a partial book holding keepFor reads as the whole; without the latest weigh-in's ancestors it does not")
    func slices() throws {
        let s = Self.obj(try Self.vectors()["slices"])
        let book = Self.obj(s["book"]), spool = Self.text(s["spool"])
        #expect(StockLedger.keepFor(book, spool) == Self.list(s["keep"]).map(Self.text))
        #expect(StockLedger.remaining(book, spool) == JSSemantics.number(s["wholeDg"]))
        let partials = Self.list(s["partials"])
        #expect(partials.count == 2)
        for p in partials {
            let po = Self.obj(p), ids = Set(Self.list(po["ids"]).map(Self.text))
            var part = book
            part["stockMoves"] = .array(Self.list(book["stockMoves"]).filter { ids.contains(Self.text(Self.obj($0)["id"])) })
            #expect(StockLedger.remaining(part, spool) == JSSemantics.number(po["dg"]))
        }
    }

    @Test("SHA-256 is SHA-256 (CryptoKit), and the canonical string escapes as JSON.stringify does")
    func hashing() {
        #expect(StockLedger.sha256Hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(StockLedger.canonical(.string("a\"b\\c\n\u{01}\u{2028}é🧵")) == "\"a\\\"b\\\\c\\n\\u0001\u{2028}é🧵\"")
        #expect(StockLedger.canonical(.object(["b": .number(-3), "a": .array([.number(1), .null, .bool(true)])])) == "{\"a\":[1,null,true],\"b\":-3}")
    }
}

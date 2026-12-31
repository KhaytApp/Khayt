import Foundation
import Testing
@testable import KhaytCore

/// The desktop's shared cases (`test/fixtures/model-parts-vectors.json`), run through the Swift.
@Suite("Files of a model: the shared cases")
struct ModelPartsVectorTests {
    typealias M = ModelParts

    static func cases() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("test/fixtures/model-parts-vectors.json")
        let read: JSONValue = try JSONValue.parse(Data(contentsOf: url))
        guard case .object(let root) = read, case .array(let all)? = root["cases"] else { return [] }
        return all.compactMap { if case .object(let c) = $0 { return c }; return nil }
    }

    static func gate(_ v: JSONValue?) -> M.Gate? {
        guard let g = M.object(v) else { return nil }
        return M.Gate(open: g["open"] == .bool(true), why: M.said(g["why"]))
    }
    static func list(_ all: [String]) -> JSONValue { .array(all.map(JSONValue.string)) }
    static func rows(_ all: [M.Record]) -> JSONValue { .array(all.map(JSONValue.object)) }
    static func strays(_ all: [M.Stray]) -> JSONValue {
        .array(all.map {
            var o: M.Record = ["model": .string($0.model), "part": .string($0.part)]
            if let f = $0.filename { o["filename"] = .string(f) }
            if let p = $0.path { o["path"] = .string(p) }
            return .object(o)
        })
    }
    static func outcome(_ o: M.Outcome) -> JSONValue {
        switch o {
        case .write(let r): return .object(["ok": .bool(true), "write": rows(r)])
        case .refused(let why): return .object(["ok": .bool(false), "code": .string(why)])
        case .strays(let all): return .object(["ok": .bool(false), "code": .string("strays"), "strays": strays(all)])
        }
    }

    /// What the Swift answers, in the shape of the JavaScript's answer; nil for an `op` it doesn't know.
    static func run(_ c: [String: JSONValue]) -> JSONValue? {
        let ix = M.Index(book: M.object(c["book"]) ?? [:]), args = M.array(c["args"])
        func arg(_ i: Int) -> JSONValue? { args.indices.contains(i) ? args[i] : nil }
        func said(_ i: Int) -> String { M.said(arg(i)) ?? "" }
        func link(_ i: Int) -> M.Link { M.Link(M.object(arg(i)) ?? [:]) }
        switch M.said(c["op"]) {
        case "resolve": return M.resolve(ix, link(0)).json
        case "placeOf": return M.placeOf(ix, model: said(0), part: M.said(arg(1))).json
        case "hidden": return .bool(M.hidden(ix, said(0)))
        case "totals": return M.totals(ix, said(0))?.json ?? .null
        case "historyKeys": return list(M.historyKeys(ix, link(0)))
        case "knownPaths": return list(M.knownPaths(ix))
        case "undoUntil": return M.undoUntil(ix, run: said(0)).map(JSONValue.string) ?? .null
        case "linkFor":
            switch M.linkFor(ix, model: said(0), part: M.said(arg(1)), gate: gate(arg(2))) {
            case .gone: return .object(["ok": .bool(false), "code": .string("gone")])
            case .closed: return .object(["ok": .bool(false), "code": .string("closed")])
            case .write(let l): return .object(["ok": .bool(true), "fields": .object([
                "printFileId": l.printFileId.map(JSONValue.string) ?? .null, "modelPart": l.modelPart?.json ?? .null])])
            }
        case "partsOf":
            return .array(M.parts(M.object(arg(0))).map { p in
                var at: JSONValue = .null
                switch p.at {
                case .path(let path)?: at = .object(["path": .string(path)])
                case .record(let r, let part)?:
                    var o: M.Record = ["record": .string(r)]
                    if let part { o["part"] = .string(part) }
                    at = .object(o)
                case nil: break
                }
                return .object(["part": .string(p.part), "at": at, "file": .object(p.file)])
            })
        case "removable":
            func wanted(_ v: JSONValue) -> M.Wanted {
                if let o = M.object(v) { return M.Wanted(M.said(o["record"]) ?? "", part: M.said(o["part"])) }
                return M.Wanted(M.said(v) ?? "")
            }
            func back(_ w: M.Wanted) -> JSONValue { w.part.map { .object(["record": .string(w.record), "part": .string($0)]) } ?? .string(w.record) }
            let r = M.removable(ix, M.array(arg(0)).map(wanted))
            return .object(["free": .array(r.free.map(back)), "blocked": .array(r.blocked.map {
                var o: M.Record = ["item": back($0.item), "models": list($0.models)]
                if !$0.strays.isEmpty { o["strays"] = strays($0.strays) }
                return .object(o)
            })])
        case "filesOf":
            return .array(M.filesOf(ix).map { .object(["record": .string($0.record), "part": .string($0.part),
                                                       "contentHash": .string($0.contentHash), "shownIn": .string($0.shownIn)]) })
        case "foundAgain":
            return .array(M.foundAgain(ix).map { .object(["model": .string($0.model), "part": .string($0.part), "sure": .bool($0.sure),
                                                          "choices": list($0.choices), "proposed": $0.proposed.map(JSONValue.string) ?? .null]) })
        case "strays":
            return strays(M.strays(ix))
        case "reidentified": return rows(M.reidentified(ix, incoming: M.array(arg(0))))
        case "repointed":
            let r = M.repointed(ix, from: said(0), to: said(1), gate: gate(arg(2)))
            var o: M.Record = ["write": rows(r.write), "back": .array(r.back.map(\.json))]
            if r.badTarget { o["code"] = .string("target") }
            if let why = r.closed { o["closed"] = .string(why) }
            return .object(o)
        case "repointBack": return .object(["write": rows(M.repointBack(ix, M.array(arg(0)).compactMap { M.Back($0) }))])
        case "addTo": return outcome(M.addTo(ix, model: said(0), record: said(1), gate: gate(arg(2))))
        case "undo":
            let how = M.object(arg(0)) ?? [:]
            return outcome(M.undo(ix, run: M.said(how["run"]), model: M.said(how["model"]), at: M.said(how["at"]) ?? ""))
        case "join":
            let how = M.object(arg(1)) ?? [:]
            let groups = M.array(arg(0)).compactMap { M.object($0) }.map { g in
                M.Group(name: M.said(g["name"]), named: g["named"] == .bool(true), group: M.said(g["group"]), ids: M.array(g["ids"]).map { M.said($0) ?? "" })
            }
            let r = M.join(ix, groups, run: M.said(how["run"]) ?? "", at: M.said(how["at"]) ?? "", gate: gate(how["gate"]))
            var o: M.Record = ["write": rows(r.write), "left": .array(r.left.map {
                .object(["name": .string($0.name), "ids": list($0.ids), "why": .string($0.why)])
            })]
            if let why = r.closed { o["closed"] = .string(why) }
            return .object(o)
        case "withChoices":
            let saved = M.object(arg(1)) ?? [:]
            return .array(M.array(arg(0)).compactMap { M.object($0) }.map { g in
                let kept = M.object(saved[M.said(g["key"]) ?? ""]).map { k in
                    M.Choices(together: k["together"] == .bool(true), name: M.said(k["name"]), out: M.array(k["out"]).map { M.said($0) ?? "" },
                              seen: M.array(k["seen"]).map { M.said($0) ?? "" })
                }
                let r = M.reviewed(ids: M.array(g["ids"]).map { M.said($0) ?? "" }, name: M.said(g["name"]), saved: kept)
                var o = g
                o["out"] = list(r.out); o["changed"] = .bool(r.changed); o["chosen"] = .bool(r.chosen)
                if let t = r.together { o["together"] = .bool(t) }
                if let n = r.name { o["name"] = .string(n) }
                return .object(o)
            })
        default: return nil
        }
    }

    @Test("every shared case")
    func shared() throws {
        let all = try Self.cases()
        #expect(all.count >= 161)
        for c in all {
            let op = M.said(c["op"]) ?? "", why = M.said(c["why"]) ?? ""
            let got = Self.run(c)
            #expect(got != nil, "\(op): not known here. \(why)")
            #expect(got == c["want"], "\(op): \(why)\ngot  \(String(describing: got))\nwant \(String(describing: c["want"]))")
        }
    }

    @Test("texts are answered as they came, also where Swift would call two of them equal")
    func texts() {
        let composed = "caf\u{E9}", apart = "cafe\u{301}"
        func one(_ id: String) -> JSONValue { .object(["id": .string(id), "files": .array([.object(["filename": .string(id + ".stl")])])]) }
        let ix = M.Index(book: ["printFiles": .array([one(composed), one(apart)])])
        #expect(ix.records.count == 2, "two ids that only look the same are two records")
        #expect(M.parts(M.object(one(composed))).first?.part != nil)
        guard case .file(let model, _, _) = M.resolve(ix, M.Link(printFileId: apart)) else { Issue.record("not found"); return }
        #expect(model.unicodeScalars.count == apart.unicodeScalars.count)
    }

    @Test("a record put in its own place stays: nothing is written, nothing lost")
    func ownPlace() {
        let a: M.Record = ["id": .string("A"), "files": .array([.object(["filename": .string("a.stl")])])]
        let m: M.Record = ["id": .string("M"), "files": .array([.object(["partId": .string("A"), "at": .object(["record": .string("A")]), "filename": .string("a.stl")])]),
                           "join": .object(["run": .string("r"), "at": .string("2026-12-28T10:00:00.000Z")])]
        let ix = M.Index(book: ["printFiles": .array([.object(a), .object(m)])])
        #expect(M.repointed(ix, from: "A", to: "A", gate: M.Gate(open: true)) == M.Change())
    }

    @Test("a moment is read only as a full date and time with a zone")
    func moments() {
        func ms(_ s: String) -> Double { M.time(.string(s)) }
        let at = 1_798_452_000_000.0
        #expect(ms("2026-12-28T10:00:00Z") == at)
        #expect(ms("2026-12-28T10:00:00.5Z") == at + 500)
        #expect(ms("2026-12-28T10:00:00.123456789Z") == at + 123)
        #expect(ms("2026-12-28T13:00:00+03:00") == at)
        #expect(ms("2026-12-28T07:30:00.000-02:30") == at)
        for bad in ["", "2026-12-28", "2026-12-28T10:00:00", "2026-12-28T10:00Z", "2026-12-28T10:00:00.Z", "2026-12-28T10:00:00.1234567890Z",
                    "2026-12-28T10:00:00Z ", "2026-02-30T10:00:00Z", "2026-12-28T24:00:00Z", "2026-12-28T10:00:00+0300", "2026-12-28t10:00:00Z",
                    "٢٠٢٦-12-28T10:00:00Z", "+026-12-28T10:00:00Z"] {
            #expect(ms(bad) == .infinity, "\(bad)")
        }
    }

    /// Measured in release, where the figure counts; here only that it's one read for all questions.
    @Test("18,000 records: asked about every one after one read")
    func large() {
        var files: [JSONValue] = []
        for i in 0..<18_000 { files.append(.object(["id": .string("R\(i)"), "files": .array([.object(["filename": .string("\(i).stl")])])])) }
        for k in 0..<900 {
            files.append(.object(["id": .string("M\(k)"), "join": .object(["run": .string("r"), "at": .string("2026-12-28T10:00:00.000Z")]),
                                  "files": .array((0..<10).map { .object(["partId": .string("R\(k * 10 + $0)"), "at": .object(["record": .string("R\(k * 10 + $0)")]), "filename": .string("x.stl")]) })]))
        }
        let ix = M.Index(book: ["printFiles": .array(files)])
        #expect((0..<18_000).filter { M.hidden(ix, "R\($0)") }.count == 9_000)
    }
}

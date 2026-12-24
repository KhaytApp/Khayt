import Foundation
import Testing
@testable import KhaytCore

/// `LinkedRefresh` against the cases `lib/linked-refresh.js` is held to.
struct LinkedRefreshVectorTests {
    typealias Row = [String: JSONValue]

    static func cases(_ name: String) throws -> [Row] {
        let url = BetaThanksVectorTests.repo.appending(path: "test/fixtures/linked-refresh-vectors.json")
        guard case .object(let all) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = all[name] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }
    static func s(_ v: JSONValue?) -> String? { if case .string(let s)? = v { s } else { nil } }
    static func n(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { n } else { nil } }
    static func rows(_ v: JSONValue?) -> [Row] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }
    static func strings(_ v: JSONValue?) -> [String] { if case .array(let a)? = v { a.compactMap(s) } else { [] } }
    static func platform(_ c: Row) -> LinkedFolderList.Platform { s(c["platform"]) == "win" ? .win : .mac }

    @Test("what a walk means for the records")
    func look() throws {
        let all = try Self.cases("look")
        #expect(all.count >= 20)
        for c in all {
            var seen: [String: LinkedRefresh.Seen] = [:]
            if case .object(let r)? = c["remembered"] {
                for (id, v) in r {
                    guard case .object(let o) = v else { continue }
                    seen[id] = .init(path: Self.s(o["path"])!, size: Self.n(o["size"])!, mtimeMs: Self.n(o["mtimeMs"])!, hash: Self.s(o["hash"]))
                }
            }
            let got = LinkedRefresh.look(
                records: Self.rows(c["records"]).map {
                    .init(id: Self.s($0["id"])!, path: Self.s($0["path"])!, size: Self.n($0["size"]), hash: Self.s($0["hash"]),
                          several: $0["several"] == .bool(true), date: Self.n($0["date"]), other: $0["other"] == .bool(true))
                },
                files: Self.rows(c["files"]).map {
                    .init(path: Self.s($0["path"])!, size: Self.n($0["size"])!, mtimeMs: Self.n($0["mtimeMs"])!, online: $0["online"] == .bool(true))
                },
                roots: Self.strings(c["roots"]), remembered: seen, unreadable: Self.strings(c["unreadable"]),
                stopped: c["stopped"] == .bool(true), platform: Self.platform(c))
            guard case .object(let w)? = c["want"] else { Issue.record("no answer"); continue }
            var want = LinkedRefresh.Answer()
            want.reread = Self.strings(w["reread"]); want.remember = Self.strings(w["remember"])
            want.fresh = Self.strings(w["fresh"]); want.missing = Self.strings(w["missing"])
            #expect(got == want, "\(Self.s(c["name"]) ?? "")")
        }
    }

    @Test("has a file stopped changing")
    func settled() throws {
        func side(_ v: JSONValue?) -> (size: Double, mtimeMs: Double)? {
            guard case .object(let o)? = v else { return nil }
            return (Self.n(o["size"])!, Self.n(o["mtimeMs"])!)
        }
        let all = try Self.cases("settled")
        #expect(all.count >= 6)
        for c in all {
            #expect(LinkedRefresh.settled(side(c["first"]), side(c["second"])) == (c["want"] == .bool(true)), "\(Self.s(c["name"]) ?? "")")
        }
    }

    @Test("did another computer read what the book says")
    func elsewhere() throws {
        let all = try Self.cases("elsewhere")
        #expect(all.count >= 14)
        for c in all {
            guard case .object(let r)? = c["record"], case .object(let me)? = c["computer"], let path = Self.s(r["path"]),
                  case .array(let links)? = c["links"] else { Issue.record("no record"); continue }
            #expect(LinkedRefresh.elsewhere(path: path, by: Self.s(r["by"]), links: links, computer: Self.s(me["id"])!, reader: Self.s(me["reader"])!,
                                            label: Self.s(me["label"])!, platform: Self.platform(c)) == (c["want"] == .bool(true)),
                    "\(Self.s(c["name"]) ?? "")")
        }
    }

    @Test("is the copy here the one that is behind")
    func behind() throws {
        func side(_ v: JSONValue?, path: String) -> LinkedRefresh.Seen? {
            guard case .object(let o)? = v else { return nil }
            return .init(path: Self.s(o["path"]) ?? path, size: Self.n(o["size"])!, mtimeMs: Self.n(o["mtimeMs"])!, hash: Self.s(o["hash"]))
        }
        let all = try Self.cases("behind")
        #expect(all.count >= 22)
        for c in all {
            guard case .object(let r)? = c["record"], let path = Self.s(r["path"]), let now = side(c["now"], path: path) else { Issue.record("no record"); continue }
            let record = LinkedRefresh.Record(id: "A", path: path, size: nil, hash: Self.s(r["hash"]), date: Self.n(r["date"]), other: r["other"] == .bool(true))
            #expect(LinkedRefresh.behind(record, was: side(c["was"], path: path), now: now, platform: Self.platform(c)) == (c["want"] == .bool(true)),
                    "\(Self.s(c["name"]) ?? "")")
        }
    }

    @Test("which record a new file belongs to")
    func moved() throws {
        let all = try Self.cases("moved")
        #expect(all.count >= 10)
        for c in all {
            let got = LinkedRefresh.moved(
                missing: Self.rows(c["missing"]).map { (Self.s($0["id"])!, Self.s($0["path"])!, Self.s($0["hash"])) },
                fresh: Self.rows(c["fresh"]).map { (Self.s($0["path"])!, Self.s($0["hash"])) },
                taken: Self.strings(c["taken"]), platform: Self.platform(c))
            #expect(got.map { [$0.id, $0.path] } == Self.rows(c["want"]).map { [Self.s($0["id"])!, Self.s($0["path"])!] }, "\(Self.s(c["name"]) ?? "")")
        }
    }

    @Test("the record at a new path, and after a fresh reading")
    func records() throws {
        for c in try Self.cases("relocated") {
            guard case .object(let r)? = c["record"], case .object(let want)? = c["want"] else { Issue.record("no record"); continue }
            #expect(LinkedRefresh.relocated(r, path: Self.s(c["path"])!, platform: Self.platform(c)) == want, "\(Self.s(c["name"]) ?? "")")
        }
        let all = try Self.cases("refreshed")
        #expect(all.count >= 12)
        for c in all {
            guard case .object(let r)? = c["record"], case .object(let read)? = c["read"] else { Issue.record("no record"); continue }
            let got = LinkedRefresh.refreshed(r, read: read)
            if case .object(let want)? = c["want"] { #expect(got == want, "\(Self.s(c["name"]) ?? "")") }
            else { #expect(got == nil, "\(Self.s(c["name"]) ?? "")") }
        }
    }
}

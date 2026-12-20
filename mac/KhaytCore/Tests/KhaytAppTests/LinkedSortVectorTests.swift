import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// test/fixtures/linked-sort-vectors.json through the Mac's own sort: `PrintSort`,
/// `LooseSort`, `ImportGrouping` and `PrintSort.plan` (LinkedSort.swift), and
/// `LinkedRegroup` (LinkedOnline.swift). Every expectation in the file was the
/// Mac's answer when it was written (#3477), and the desktop's lib/print-sort.js,
/// lib/loose-sort.js and lib/linked-regroup.js are held to it
/// (test/linked-sort.test.js). Until now nothing held the Swift to it: a change to
/// the Mac's sort passed every Mac test and left the desktop answering differently.
/// A case that fails here is the Mac moving away from what both apps agreed.
///
/// Strings compare canonically, as Swift's `==` and dictionary keys do: a name
/// written as e + accent and as é is one name (the file's "compare in NFC").
/// "settle" is each regroup case's book as the Mac wrote it, refiled again:
/// nothing may move. The linked folder is /linked/Root unless a case names its own.
@Suite struct LinkedSortVectorTests {

    /// The file's reader (test targets don't share theirs).
    enum V {
        static let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        static let file: [String: JSONValue] = {
            guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/linked-sort-vectors.json")),
                  case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
            return root
        }()
        static func section(_ name: String) -> [[String: JSONValue]] {
            arr(file[name]).compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
        static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
        static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
        static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
        static func strings(_ v: JSONValue?) -> [String] { arr(v).compactMap(str) }
        static func bool(_ v: JSONValue?) -> Bool { if case .bool(let b)? = v { return b }; return false }
        static func texts(_ v: JSONValue?) -> [String: String] { obj(v).compactMapValues(str) }
        static func numbers(_ v: JSONValue?) -> [String: Double] {
            obj(v).compactMapValues { if case .number(let n) = $0 { return n }; return nil }
        }
    }

    // MARK: - Swift answers, written the way the file writes them

    static func j(_ s: String?) -> JSONValue { s.map(JSONValue.string) ?? .null }
    static func j(_ a: [String]) -> JSONValue { .array(a.map(JSONValue.string)) }
    static func j(_ m: [String: [String]]) -> JSONValue { .object(m.mapValues { j($0) }) }
    static func j(_ m: [String: String]) -> JSONValue { .object(m.mapValues(JSONValue.string)) }

    static func j(_ c: LooseSort.Cluster) -> JSONValue {
        .object(["name": .string(c.name), "members": j(c.members), "pictures": j(c.pictures),
                 "byAssistant": .bool(c.byAssistant)])
    }

    static func j(_ s: LooseSort.Suggestion) -> JSONValue {
        let target: JSONValue
        switch s.target {
        case .print(let p): target = .object(["print": .string(p)])
        case .model(let m): target = .object(["model": .string(m)])
        }
        return .object(["image": .string(s.image), "target": target, "reason": .string(s.reason.rawValue),
                        "ticked": .bool(s.ticked)])
    }

    static func j(_ p: PrintSort.Placement) -> JSONValue {
        .object(["group": j(p.group), "title": j(p.title), "collection": j(p.collection), "print": j(p.print)])
    }

    static func j(_ c: LinkedRegroup.Change) -> JSONValue {
        .object(["id": .string(c.id), "group": .string(c.group), "name": j(c.name), "tag": j(c.tag)])
    }

    static let defaultRoot = "/linked/Root"

    /// A case's relative paths as the files a walk of its linked folder finds.
    static func urls(_ rels: [String], under root: String) -> [URL] {
        rels.map { URL(fileURLWithPath: root + "/" + $0) }
    }

    /// The assistant's answers a case carries (`roles`, `names`, `loose`).
    static func answers(_ c: [String: JSONValue]) -> PrintSort.Answers {
        PrintSort.Answers(roles: V.texts(c["roles"]).compactMapValues(PrintSort.Role.init(rawValue:)),
                          names: V.texts(c["names"]), loose: V.texts(c["loose"]))
    }

    static func plan(_ c: [String: JSONValue]) -> PrintSort.Plan {
        let root = V.str(c["root"]) ?? defaultRoot
        return PrintSort.plan(root: URL(fileURLWithPath: root),
                              models: urls(V.strings(c["models"]), under: root),
                              images: urls(V.strings(c["images"]), under: root),
                              answers: answers(c), births: V.numbers(c["births"]))
    }

    /// What the Mac answers for one `sort` case — the same op list the desktop's
    /// test runs (`run` in test/linked-sort.test.js).
    static func run(_ c: [String: JSONValue]) -> JSONValue? {
        let name = V.str(c["name"]) ?? ""
        let printCore = Set(V.strings(c["printCore"]))
        switch V.str(c["op"]) ?? "" {
        case "words": return j(ImportGrouping.words(name))
        // A set: order is no part of the answer.
        case "core": return j(PrintSort.core(name).sorted())
        case "strip": return .string(ImportGrouping.strip(name))
        case "meaningful": return j(ImportGrouping.meaningful(name))
        case "display": return .string(ImportGrouping.display(name))
        case "isWrapper": return .bool(ImportGrouping.isWrapper(name))
        case "isAssetName": return .bool(PrintSort.isAssetName(name))
        case "isFormatName": return .bool(PrintSort.isFormatName(name, printCore: printCore))
        case "isCollectionName": return .bool(PrintSort.isCollectionName(name))
        case "isPartName": return .bool(PrintSort.isPartName(name, printCore: printCore))
        case "isNumbered": return .bool(PrintSort.isNumbered(name))
        case "cleanName": return .string(PrintSort.cleanName(name, keepWrapping: V.bool(c["keepWrapping"])))
        case "fit": return .string(PrintSort.fit(name))
        case "assistantName": return j(PrintSort.assistantName(name))
        case "isDistinctive": return .bool(LooseSort.isDistinctive(V.strings(c["tokens"])))
        case "order": return j(LooseSort.order(V.strings(c["rels"]), births: V.numbers(c["births"])))
        case "read":
            guard let r = LooseSort.read(V.str(c["file"]) ?? "") else { return .null }
            return .object(["tokens": j(r.tokens), "text": .string(r.text)])
        case "tokens": return j(LooseSort.tokenize(V.str(c["text"]) ?? "").map(\.0))
        case "stripped": return .string(LooseSort.stripped(V.str(c["file"]) ?? ""))
        case "loose":
            let r = LooseSort.sort(models: V.strings(c["models"]), images: V.strings(c["images"]),
                                   births: V.numbers(c["births"]), assistant: V.texts(c["assistant"]))
            return .object(["clusters": .array(r.clusters.map { j($0) }), "singles": j(r.singles),
                            "own": j(r.own), "suggestions": .array(r.suggestions.map { j($0) }),
                            "unattached": j(r.unattached)])
        case "plan":
            let p = plan(c)
            return .object([
                "roles": .object(p.roles.mapValues { .string($0.rawValue) }),
                "placed": .object(p.placed.mapValues { j($0) }),
                "loose": .object(p.loose.mapValues { j($0) }),
                "looseSingles": j(p.looseSingles),
                "looseOwn": j(p.looseOwn),
                "looseUnattached": j(p.looseUnattached),
                "suggestions": .array(p.suggestions.map { j($0) }),
                "pictures": .object(Dictionary(uniqueKeysWithValues: p.prints.map { ($0, j(p.pictures(ofPrint: $0))) })),
                "groups": .object(Dictionary(uniqueKeysWithValues: p.prints.map { ($0, j(p.group(ofPrint: $0))) })),
            ])
        default: return nil
        }
    }

    /// The changes one regroup case's linked folder needs, and its book with them written.
    static func regroup(_ c: [String: JSONValue]) -> (changes: [LinkedRegroup.Change], book: [String: JSONValue]) {
        var book = V.obj(c["book"])
        let changes = LinkedRegroup.changes(rows: V.arr(book["printFiles"]), plan: plan(c))
        LinkedRegroup.apply(changes, to: &book)
        return (changes, book)
    }

    /// The first few failures in full, so a broken rule says which case and how.
    static func report(_ bad: [String]) -> Comment {
        Comment(rawValue: "\(bad.count) case(s) differ:\n" + bad.prefix(8).joined(separator: "\n"))
    }

    // MARK: - The file

    @Test func theFileIsTheOneBothAppsAreHeldTo() {
        let sort = V.section("sort"), regroup = V.section("regroup"), settle = V.section("settle")
        #expect(sort.count >= 400, "\(sort.count)")
        #expect(regroup.count >= 80, "\(regroup.count)")
        #expect(settle.count >= 25, "\(settle.count)")
        for op in ["plan", "loose", "cleanName", "read", "isDistinctive", "order", "fit"] {
            #expect(sort.contains { V.str($0["op"]) == op }, "\(op)")
        }
        #expect(regroup.contains { V.str($0["name"])?.hasPrefix("markers:") == true })
        #expect(settle.contains { V.str($0["name"])?.hasPrefix("markers:") == true })
    }

    // MARK: - sort

    @Test func everySortCaseAnswersAsTheFileSays() {
        let cases = V.section("sort")
        var bad: [String] = []
        for (i, c) in cases.enumerated() {
            let op = V.str(c["op"]) ?? "?"
            guard let got = Self.run(c) else { bad.append("#\(i) no such op: \(op)"); continue }
            let want = c["expect"] ?? .null
            if got != want {
                bad.append("#\(i) \(op) (\(V.str(c["from"]) ?? "")) \(V.str(c["name"]) ?? V.str(c["file"]) ?? "")\n"
                           + "  want \(want)\n  got  \(got)")
            }
        }
        #expect(bad.isEmpty, Self.report(bad))
        #expect(cases.count >= 400)
    }

    // MARK: - regroup

    @Test func everyRegroupCaseRefilesAsTheFileSays() {
        let cases = V.section("regroup")
        var bad: [String] = []
        for c in cases {
            let name = V.str(c["name"]) ?? "?"
            let got: JSONValue
            switch V.str(c["op"]) ?? "" {
            case "apply":
                let changes = V.arr(c["changes"]).compactMap { v -> LinkedRegroup.Change? in
                    let o = V.obj(v)
                    guard let id = V.str(o["id"]), let group = V.str(o["group"]) else { return nil }
                    return LinkedRegroup.Change(id: id, group: group, name: V.str(o["name"]), tag: V.str(o["tag"]))
                }
                var book = V.obj(c["book"])
                LinkedRegroup.apply(changes, to: &book)
                got = .object(book)
            case "sharedGroup":
                got = Self.j(LinkedRegroup.sharedGroup(Set(V.strings(c["paths"]))))
            case "regroup":
                let r = Self.regroup(c)
                got = .object(["changes": .array(r.changes.map { Self.j($0) }), "book": .object(r.book)])
            default:
                bad.append("no such op: \(name)"); continue
            }
            let want = c["expect"] ?? .null
            if got != want { bad.append("\(name)\n  want \(want)\n  got  \(got)") }
        }
        #expect(bad.isEmpty, Self.report(bad))
        #expect(cases.count >= 80)
    }

    // MARK: - settle

    @Test func aBookTheMacWroteRefiledAgainMovesNothing() {
        let cases = V.section("settle")
        var bad: [String] = []
        for c in cases {
            let r = Self.regroup(c)
            if !r.changes.isEmpty || .object(r.book) != (c["book"] ?? .null) {
                bad.append("\(V.str(c["name"]) ?? "?"): \(r.changes.map { "\($0.id)→\($0.group)" })")
            }
        }
        #expect(bad.isEmpty, Self.report(bad))
        #expect(cases.count >= 25)
    }

    /// And each regroup case's own answer, refiled once more: the Mac's refile
    /// settles on what it wrote, as the desktop's does on its own.
    @Test func everyRegroupAnswerRefiledAgainMovesNothing() {
        var bad: [String] = []
        var n = 0
        for var c in V.section("regroup") where V.str(c["op"]) == "regroup" {
            c["book"] = .object(Self.regroup(c).book)
            let twice = Self.regroup(c)
            if !twice.changes.isEmpty { bad.append("\(V.str(c["name"]) ?? "?"): \(twice.changes.map(\.id))") }
            n += 1
        }
        #expect(bad.isEmpty, Self.report(bad))
        #expect(n >= 80, "\(n)")
    }
}

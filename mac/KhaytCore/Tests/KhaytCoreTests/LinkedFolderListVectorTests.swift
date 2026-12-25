import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/linked-folders-vectors.json`, the cases the Mac and the
/// desktop share for `settings.printLibrary.linked` (parity item 7). The
/// desktop's lib side is proved against the same file.
struct LinkedFolderListVectorTests {

    static func vectors() throws -> [String: JSONValue] {
        let data = try Data(contentsOf: CrossAppFixtureTests.fixture("linked-folders-vectors.json"))
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return o
    }

    static func cases(_ v: [String: JSONValue], _ key: String) -> [[String: JSONValue]] {
        guard case .array(let a)? = v[key] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { s } else { nil } }
    static func bool(_ v: JSONValue?) -> Bool? { if case .bool(let b)? = v { b } else { nil } }
    static func strings(_ v: JSONValue?) -> [String] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { if case .string(let s) = $0 { s } else { nil } }
    }
    static func rows(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { a } else { [] } }
    static func platform(_ c: [String: JSONValue]) -> LinkedFolderList.Platform {
        LinkedFolderList.Platform(rawValue: str(c["platform"]) ?? "") ?? .mac
    }

    @Test("every section is there, every case named, every platform named")
    func shape() throws {
        let v = try Self.vectors()
        for (key, least) in [("under", 15), ("linkedHere", 10), ("notVault", 6), ("own", 4), ("write", 6)] {
            let cs = Self.cases(v, key)
            #expect(cs.count >= least, "\(key) lost cases")
            for c in cs {
                #expect(!(Self.str(c["name"]) ?? "").isEmpty, "\(key): a case has no name")
                #expect(LinkedFolderList.Platform(rawValue: Self.str(c["platform"]) ?? "") != nil,
                        "\(Self.str(c["name"]) ?? key): platform")
            }
        }
    }

    @Test("under: whole path parts; Windows ignores case and takes either separator")
    func under() throws {
        for c in Self.cases(try Self.vectors(), "under") {
            let got = LinkedFolderList.under(Self.str(c["path"]) ?? "", Self.str(c["folder"]) ?? "",
                                             platform: Self.platform(c))
            #expect(got == Self.bool(c["under"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("linkedHere: an absolute path on this platform, inside one of this computer's folders")
    func linkedHere() throws {
        for c in Self.cases(try Self.vectors(), "linkedHere") {
            let got = LinkedFolderList.linkedHere(Self.str(c["path"]), linked: Self.strings(c["linked"]),
                                                  platform: Self.platform(c))
            #expect(got == Self.bool(c["here"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("notVault: a folder inside the library's own, or around it, is refused")
    func notVault() throws {
        for c in Self.cases(try Self.vectors(), "notVault") {
            let got = LinkedFolderList.refusedAsVault(Self.str(c["folder"]) ?? "", roots: Self.strings(c["roots"]),
                                                      platform: Self.platform(c))
            #expect(got == Self.bool(c["refused"]), "\(Self.str(c["name"]) ?? "")")
            let why = LinkedFolderList.vaultRefusal(Self.str(c["folder"]) ?? "", roots: Self.strings(c["roots"]),
                                                    platform: Self.platform(c))
            #expect(why?.rawValue == Self.str(c["why"]), "why: \(Self.str(c["name"]) ?? "")")
        }
    }

    @Test("own: a plain string is the Mac's; an object is the computer's whose id it carries")
    func own() throws {
        for c in Self.cases(try Self.vectors(), "own") {
            let got = LinkedFolderList.own(Self.rows(c["rows"]), computer: Self.str(c["computer"]) ?? "",
                                           platform: Self.platform(c))
            #expect(got == Self.strings(c["paths"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    static func copy(_ v: JSONValue?) -> LinkedFolderList.LinkedCopy {
        guard case .object(let o)? = v else { return .init(platform: .mac, link: nil, path: nil, hash: nil) }
        return .init(platform: LinkedFolderList.Platform(rawValue: str(o["platform"]) ?? "") ?? .mac,
                     link: o["link"], path: str(o["path"]), hash: str(o["hash"]))
    }

    @Test("sameModel: one NAS on two computers is one set of models; no hash is never the same")
    func sameModel() throws {
        let cs = Self.cases(try Self.vectors(), "sameModel")
        #expect(cs.count >= 20, "sameModel lost cases")
        for c in cs {
            let a = Self.copy(c["a"]), b = Self.copy(c["b"])
            let want = Self.bool(c["same"])
            #expect(want != nil, "\(Self.str(c["name"]) ?? ""): same")
            #expect(LinkedFolderList.sameModel(a, b) == want, "\(Self.str(c["name"]) ?? "")")
            #expect(LinkedFolderList.sameModel(b, a) == want, "\(Self.str(c["name"]) ?? ""), either way round")
        }
    }

    @Test("write: everything not this computer's stays where it was, as it was")
    func write() throws {
        for c in Self.cases(try Self.vectors(), "write") {
            let got = LinkedFolderList.written(Self.rows(c["rows"]), computer: Self.str(c["computer"]) ?? "",
                                               label: Self.str(c["label"]) ?? "", paths: Self.strings(c["paths"]),
                                               platform: Self.platform(c))
            #expect(got == Self.rows(c["out"]), "\(Self.str(c["name"]) ?? "")")
        }
    }

    private static func records(_ v: JSONValue?) -> [(id: String, path: String, found: Bool)] {
        rows(v).compactMap { r in
            guard case .object(let o) = r, let id = str(o["id"]), let path = str(o["path"]) else { return nil }
            return (id, path, bool(o["found"]) ?? false)
        }
    }

    @Test("unlinked, hide, hiddenHere, showAgain, showAll: hidden on one computer only")
    func hiddenHere() throws {
        typealias L = LinkedFolderList
        let v = try Self.vectors()
        for c in Self.cases(v, "unlinked") {
            guard case .object(let want)? = c["want"] else { Issue.record("no want"); continue }
            let got = L.unlinked(Self.records(c["records"]), folder: Self.str(c["folder"]) ?? "", platform: Self.platform(c),
                                 cloud: c["cloud"], hidden: Self.strings(c["hidden"]), still: Self.strings(c["still"]))
            #expect(got.leave == Self.strings(want["leave"]), "\(Self.str(c["name"]) ?? "")")
            #expect(got.hide == Self.strings(want["hide"]), "\(Self.str(c["name"]) ?? "")")
        }
        for key in ["hide", "hiddenHere", "showAgain", "showAll"] {
            let cs = Self.cases(v, key)
            #expect(cs.count >= 3, "\(key) lost cases")
            for c in cs {
                let list = Self.rows(c["list"]), me = Self.str(c["computer"]) ?? ""
                let got: [JSONValue] = switch key {
                case "hide": L.hide(list, Self.strings(c["more"]), computer: me)
                case "hiddenHere": L.hiddenHere(list, computer: me).map(JSONValue.string)
                case "showAgain": L.showAgain(list, records: Self.records(c["records"]).map { (id: $0.id, path: $0.path) },
                                              folder: Self.str(c["folder"]) ?? "", platform: Self.platform(c), computer: me)
                default: L.showAll(list, computer: me, some: c["some"].map { Self.strings($0) })
                }
                #expect(got == Self.rows(c["want"]), "\(key): \(Self.str(c["name"]) ?? "")")
            }
        }
        // The Mac's own test version wrote plain ids: read once, as this computer's.
        #expect(L.adoptingPlainIds([.string("B"), .string("A")], computer: "c1")
                == [.object(["computer": .string("c1"), "ids": .array([.string("A"), .string("B")])])])
    }
}

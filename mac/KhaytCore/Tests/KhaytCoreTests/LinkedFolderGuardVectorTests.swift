import Foundation
import Testing
@testable import KhaytCore

/// `lib/linked-folders.js` `linkRefusal`, `systemFolders` and `openableName`
/// (#3394's guard), held on the cases node runs too
/// (`test/fixtures/linked-folders-vectors.json`).
struct LinkedFolderGuardVectorTests {
    typealias V = LinkedFolderListVectorTests

    @Test("the guard's sections are there and not thin")
    func shape() throws {
        let v = try V.vectors()
        for (key, least) in [("linkRefusal", 18), ("systemFolders", 4), ("openableName", 12)] {
            #expect(V.cases(v, key).count >= least, "\(key) lost cases")
        }
    }

    @Test("linkRefusal: inside the library, then system, then around it; by the path and its real path")
    func linkRefusal() throws {
        for c in V.cases(try V.vectors(), "linkRefusal") {
            guard case .object(let g)? = c["guard"] else { Issue.record("\(V.str(c["name"]) ?? ""): no guard"); continue }
            let folders = LinkedFolderGuard.Folders(exact: V.strings(g["exact"]), tree: V.strings(g["tree"]),
                                                    around: V.strings(g["around"]))
            let got = LinkedFolderGuard.linkRefusal(V.strings(c["forms"]), library: V.strings(g["library"]),
                                                    guarding: folders, platform: V.platform(c))
            #expect(got?.rawValue == V.str(c["why"]), "\(V.str(c["name"]) ?? "")")
        }
    }

    @Test("systemFolders: each platform guards its own, and where a NAS is mounted stays linkable")
    func systemFolders() throws {
        for c in V.cases(try V.vectors(), "systemFolders") {
            var env: [String: String] = [:]
            if case .object(let e)? = c["env"] { for (k, val) in e { if case .string(let s) = val { env[k] = s } } }
            let got = LinkedFolderGuard.systemFolders(V.platform(c), home: V.str(c["home"]) ?? "", env: env)
            func list(_ k: String) -> [String] { k == "exact" ? got.exact : k == "tree" ? got.tree : got.around }
            let name = V.str(c["name"]) ?? ""
            if case .object(let want)? = c["contains"] {
                for (k, ps) in want { for p in V.strings(ps) { #expect(list(k).contains(p), "\(name): \(k) holds \(p)") } }
            }
            if case .object(let never)? = c["excludes"] {
                for (k, ps) in never { for p in V.strings(ps) { #expect(!list(k).contains(p), "\(name): \(k) never \(p)") } }
            }
        }
    }

    @Test("openableName: a model by name; never an app, a script, a shortcut or a picture")
    func openableName() throws {
        for c in V.cases(try V.vectors(), "openableName") {
            #expect(LinkedFolderGuard.openableName(V.str(c["path"]) ?? "") == V.bool(c["ok"]), "\(V.str(c["name"]) ?? "")")
        }
    }
}

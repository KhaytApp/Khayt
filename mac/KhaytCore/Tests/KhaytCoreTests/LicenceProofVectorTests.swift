import Foundation
import Testing
@testable import KhaytCore

/// The Swift half of `test/fixtures/licence-proof-vectors.json`: KhaytCore's
/// `ModelLicence` designer key, proof checks and proof write on every case, the
/// same cases `lib/model-licence.js` is held to (test/licence-proof-vectors.test.js).
/// Fable on #3426 found the Mac accepting links the file refuses and folding
/// names the desktop does not, with no Swift test loading the file; this is it.
@MainActor
@Suite struct LicenceProofVectorTests {
    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    static let root: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/licence-proof-vectors.json")),
              case .object(let o)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return o
    }()

    static func list(_ key: String) -> [[String: JSONValue]] {
        guard case .array(let a)? = root[key] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { return s }; return "" }
    static func name(_ c: [String: JSONValue]) -> String { text(c["name"]) }

    @Test func theFileIsThereWithNoDivergences() {
        #expect(Self.list("sameDesigner").count >= 19)
        #expect(Self.list("proofProblem").count >= 50)
        #expect(Self.list("applyProof").count >= 6)
        guard case .array(let d)? = Self.root["knownDivergences"] else { Issue.record("no knownDivergences"); return }
        #expect(d.isEmpty, "the Mac and the desktop agree on every case")
    }

    @Test func sameDesignerEveryCase() {
        let library = Self.list("library")
        #expect(!library.isEmpty)
        for c in Self.list("sameDesigner") {
            guard let me = library.first(where: { Self.text($0["id"]) == Self.text(c["of"]) }) else {
                Issue.record("no record \(Self.text(c["of"]))"); continue
            }
            // Shop.sameDesigner's filter, on the library rows.
            let found: [String] = ModelLicence.designer(of: Self.text(me["source"])) == nil ? [] : library.filter {
                Self.text($0["id"]) != Self.text(me["id"])
                    && ModelLicence.coveredBySameDesigner(Self.text(me["source"]), other: Self.text($0["source"]),
                                                          otherLicence: Self.text($0["licence"]))
            }.map { Self.text($0["id"]) }
            guard case .array(let want)? = c["expect"] else { Issue.record("no expect"); continue }
            #expect(found == want.map { Self.text($0) }, Comment(rawValue: Self.name(c)))
        }
    }

    @Test func proofProblemEveryCase() {
        for c in Self.list("proofProblem") {
            guard case .object(let i)? = c["input"] else { Issue.record("no input"); continue }
            let widen: Int = { if case .number(let n)? = i["widen"] { return Int(n) }; return 0 }()
            let got = ModelLicence.licenceProofProblem(code: Self.text(i["code"]), url: Self.text(i["url"]),
                                                       expires: Self.text(i["expires"]), widen: widen)
            let want: String? = { if case .string(let s)? = c["expect"] { return s }; return nil }()
            #expect(got == want, Comment(rawValue: Self.name(c)))
        }
    }

    @Test func applyProofEveryCase() {
        for c in Self.list("applyProof") {
            guard case .object(var record)? = c["record"], case .object(let proof)? = c["proof"],
                  case .object(var want)? = c["expect"] else { Issue.record("bad case"); continue }
            ModelLicence.applyLicenceProof(&record, code: Self.text(proof["code"]), url: Self.text(proof["url"]),
                                           expires: Self.text(proof["expires"]))
            want.removeValue(forKey: "updatedAt")   // the JavaScript's own stamp; the Mac stamps in its edit step
            #expect(record == want, Comment(rawValue: Self.name(c)))
        }
    }

    @Test func theLinkPatternIsTheJavaScriptsCharacterForCharacter() throws {
        let js = try JSModule(["model-licence"])
        let theirs = try js.value("KhaytModelLicence.LINK_PATTERN", [])
        #expect(theirs == .string(ModelLicence.linkPattern), Comment(rawValue: "JS \(theirs) SWIFT \(ModelLicence.linkPattern)"))
        #expect(ModelLicence.link != nil, "the pattern compiles")
    }

    @Test func theMacAppSavesThroughTheseRules() {
        let shop = (try? String(contentsOf: Self.repo.appending(path: "mac/KhaytCore/Sources/KhaytApp/Shop+Library.swift"), encoding: .utf8)) ?? ""
        #expect(!shop.isEmpty)
        #expect(shop.contains("ModelLicence.licenceProofProblem(code: code, url: url, expires: expires,"))
        #expect(shop.contains("ModelLicence.applyLicenceProof(&record, code: code, url: url, expires: expires)"))
        #expect(shop.contains("ModelLicence.coveredBySameDesigner(file.source, other: $0.source, otherLicence: $0.licence)"))
        #expect(!shop.contains(".diacriticInsensitive]) == .orderedSame"), "the old compare is back")
    }
}

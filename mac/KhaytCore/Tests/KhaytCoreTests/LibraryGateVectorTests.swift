import Foundation
import Testing
@testable import KhaytCore

/// The desktop's shared cases (`test/fixtures/library-gate-vectors.json`), run through the Swift.
@Suite("May files be joined: the shared cases")
struct LibraryGateVectorTests {
    static func cases() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("test/fixtures/library-gate-vectors.json")
        let read: JSONValue = try JSONValue.parse(Data(contentsOf: url))
        guard case .object(let root) = read else { return [] }
        return ModelParts.array(root["cases"]).compactMap(ModelParts.object)
    }

    /// As the JavaScript reads the state: missing `cloud` is "with the cloud", and only a plain true is signed in.
    static func answer(_ c: [String: JSONValue]) -> JSONValue {
        let s = ModelParts.object(c["state"]) ?? [:]
        var now: String?
        if case .string(let t)? = s["now"] { now = t }
        let a = LibraryGate.openFor(.init(now: now, cloud: s["cloud"] != .bool(false), signedIn: s["signedIn"] == .bool(true),
                                          online: s["online"] == .bool(true), list: ModelParts.object(s["list"]) ?? [:],
                                          book: ModelParts.object(s["book"]) ?? [:]))
        return .object(["open": .bool(a.open), "why": a.why.map { .string($0.rawValue) } ?? .null,
                        "waiting": .array(a.waiting.map(JSONValue.object)), "mayConfirm": .bool(a.mayConfirm)])
    }

    @Test("every shared case")
    func shared() throws {
        let all = try Self.cases()
        #expect(all.count >= 51)
        for c in all {
            let got = Self.answer(c)
            #expect(got == c["want"], "\(ModelParts.said(c["why"]) ?? "")\ngot  \(got)\nwant \(String(describing: c["want"]))")
        }
    }

    @Test("a closed answer closes every writer, with its reason")
    func passedOn() {
        let shut = LibraryGate.openFor(.init(now: "2027-02-10T08:00:00Z", cloud: true, signedIn: false, online: false, list: [:], book: [:]))
        #expect(shut.gate == ModelParts.Gate(open: false, why: "signed-out"))
        #expect(ModelParts.join(ModelParts.Index(book: [:]), [], run: "r", at: "2027-02-10T08:00:00Z", gate: shut.gate).closed == "signed-out")
    }
}

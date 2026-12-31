import Foundation
import Testing
@testable import KhaytCore

/// `RelayQuiet` against test/fixtures/relay-quiet-vectors.json, the file the desktop's
/// lib/main/cloud-printer-relay.js is held to (test/cloud-printer-relay.test.js).
struct RelayQuietTests {
    typealias V = PhonePrinterSendVectorTests
    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/relay-quiet-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()
    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.map { V.obj($0) }
    }

    @Test("when an answer is said, held or left to another computer")
    func cases() throws {
        #expect(Self.section("cases").count == 13)
        for v in Self.section("cases") {
            let note = Comment(rawValue: V.str(v["name"]) ?? "?")
            let kind = try #require(V.str(v["kind"]).flatMap(RelayQuiet.Kind.init(rawValue:)), note)
            let when = RelayQuiet.when(kind, ok: v["ok"] == .bool(true), heardAgo: RelayedSendTurnTests.num(v["heardAgo"]).map { $0 / 1000 },
                                       unsure: v["unsure"] == .bool(true))
            #expect(when.rawValue == V.str(v["answer"]), note)
        }
    }

    @Test("how long a failure is held")
    func waits() {
        #expect(Self.section("waits").count == 5)
        for v in Self.section("waits") {
            let wait = RelayQuiet.failureWait(saidAgo: RelayedSendTurnTests.num(v["saidAgo"]).map { $0 / 1000 })
            #expect(wait * 1000 == RelayedSendTurnTests.num(v["wait"]), Comment(rawValue: V.str(v["name"]) ?? "?"))
        }
        #expect(RelayQuiet.failureWait(saidAgo: nil) == 20)
    }
}

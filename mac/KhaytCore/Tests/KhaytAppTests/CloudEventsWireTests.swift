import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `GET /events` as khayt-cloud actually answers it: row ids are INTEGERS
/// (`id: Number(r.id)`, listShopEvents), which the unit tests never sent (their
/// events were built in Swift with string ids). Integer ids already read, through
/// LenientDecoding's String overload; what did not hold was one unreadable row
/// (here, the capture's placeholder ciphertexts) dropping the whole page.
///
/// The pages are khayt-cloud's own capture (test/fixtures/shop-events-stamps-vectors.json,
/// cloud f1a9b96f8d65, a local server and a throwaway shop); only READ here.
@MainActor
struct CloudEventsWireTests {

    static let file: [String: JSONValue] = {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<4 { dir.deleteLastPathComponent() }
        guard let data = try? Data(contentsOf: dir.appending(path: "test/fixtures/shop-events-stamps-vectors.json")),
              case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()

    static func json(_ v: JSONValue?) throws -> Data { try JSONEncoder().encode(try #require(v)) }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test("the server's own page decodes: integer ids, now, by and receivedAt")
    func serverPage() throws {
        let page = try #require(CloudPrinterCommands.decodePage(try Self.json(Self.file["getPage1"])),
                                "a real GET /events page must decode")
        #expect(page.events.map(\.id) == ["1", "2", "3"])
        #expect(page.events.map(\.kind) == ["print-finished", "cmd-printer", "job-done"])
        #expect(page.now == "2026-12-21T04:43:00Z")
        #expect(page.events[1].by == .init(role: "owner", account: "shop"))
        #expect(page.events[1].receivedAt == "2026-12-21T04:42:59Z")
        // The overlapping second page decodes too.
        let second = try #require(CloudPrinterCommands.decodePage(try Self.json(Self.obj(Self.file["getPage2_overlapping"])["answer"])))
        #expect(second.events.count >= 3)
    }

    @Test("a sealed command behind an INTEGER row id is run; its replay (a new row id) is not")
    func integerIdCommandRuns() throws {
        let dek = Data(repeating: 7, count: 32)
        let now = Date(timeIntervalSince1970: 1_793_000_000)
        let at = ShopEventPublisher.stamp(now.addingTimeInterval(-5))
        let blob = try SyncCrypto.seal(["id": .string("cmd-A1"), "machineId": .string("M1"),
                                        "verb": .string("pause"), "at": .string(at)], dek: dek)
        let sealed = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(blob))
        func row(_ id: Int) -> JSONValue {
            .object(["id": .number(Double(id)), "kind": .string("cmd-printer"), "at": .string(at), "ciphertext": sealed,
                     "receivedAt": .string(at), "by": .object(["role": .string("owner"), "account": .string("shop")])])
        }
        // As the capture's replay: ids 2 and 4, one sealed command.
        let data = try JSONEncoder().encode(JSONValue.object(["events": .array([row(2), row(4)]), "stampsBy": .bool(true),
                                                              "now": .string(ShopEventPublisher.stamp(now))]))
        let page = try #require(CloudPrinterCommands.decodePage(data))
        let run = CloudPrinterCommands.commands(page.events, dek: dek, now: now, handled: [])
        #expect(run.map(\.id) == ["cmd-A1"], "run once, by the command id inside the seal")
    }

    @Test("one row the Mac cannot read is skipped, never the page")
    func oddRowSkipped() throws {
        let data = Data("""
        {"events": [
          {"id": 1, "kind": "print-finished", "at": "2026-12-21T04:42:53Z", "ciphertext": {"v": 1, "ct": "x"}},
          {"id": 2, "at": "2026-12-21T04:42:54Z"},
          {"id": "3", "kind": "job-done", "at": "2026-12-21T04:42:55Z", "by": "not an object"},
          {"id": 4.5, "kind": "job-done", "at": "2026-12-21T04:42:56Z"}
        ], "now": "2026-12-21T04:43:00Z"}
        """.utf8)
        let page = try #require(CloudPrinterCommands.decodePage(data))
        #expect(page.events.map(\.kind) == ["print-finished", "job-done", "job-done"], "the row with no kind is left out")
        #expect(page.events.map(\.id) == ["1", "3", nil])
        #expect(page.events[0].ciphertext == nil, "a placeholder blob is no blob, not a failed page")
        #expect(CloudPrinterCommands.decodePage(Data("<html>".utf8)) == nil ? true : false)
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// `ReplacedByOurs` against `test/fixtures/replaced-by-ours-vectors.json`, which
/// `test/replaced-by-ours.test.js` holds `lib/sync.js` to.
struct ReplacedByOursVectorTests {
    typealias Record = [String: JSONValue]
    struct Expect: Decodable, Equatable { let key: String; let id: String?; let money: [ReplacedByOurs.Money] }
    struct Case: Decodable {
        let name: String; let collection: String; let base: Double?; let held: Bool?
        let ours: Record; let theirs: Record; let expect: Expect?
    }
    struct Deleted: Decodable {
        let name: String; let tombRev: Double; let collection: String; let base: Double?; let held: Bool?
        let theirs: Record; let expect: Expect?
    }
    struct Wifi: Decodable { let name: String; let book: Record; let payload: Record; let expect: [Expect] }
    struct Taken: Decodable { let name: String; let ours: Record; let theirs: Record; let expect: Expect? }
    struct Still: Decodable { let name: String; let ours: Record; let now: Record?; let expect: [ReplacedByOurs.Money]? }
    struct File: Decodable { let cases: [Case]; let deleted: [Deleted]; let wifi: [Wifi]; let taken: [Taken]; let still: [Still] }

    static func file() throws -> File {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: root.appending(path: "test/fixtures/replaced-by-ours-vectors.json")))
    }

    @Test("a newer copy here against another device's edit")
    func replaced() throws {
        let cases = try Self.file().cases
        #expect(cases.count == 31)
        for c in cases {
            let got = ReplacedByOurs.lost(ours: c.ours, theirs: c.theirs, collection: c.collection, base: c.base, held: c.held)
            #expect(got?.key == c.expect?.key, "\(c.name)")
            #expect(got?.money == c.expect?.money, "\(c.name)")
        }
    }

    @Test("a record deleted here against another device's edit")
    func deleted() throws {
        let cases = try Self.file().deleted
        #expect(cases.count == 8)
        for c in cases {
            let got = ReplacedByOurs.refused(byDeleteAt: c.tombRev, theirs: c.theirs, collection: c.collection, base: c.base, held: c.held)
            #expect(got?.key == c.expect?.key, "\(c.name)")
            #expect(got?.money == c.expect?.money, "\(c.name)")
        }
    }

    @Test("a phone's push over Wi-Fi")
    func wifi() throws {
        let cases = try Self.file().wifi
        #expect(cases.count == 5)
        for c in cases {
            let got = ReplacedByOurs.overWifi(book: c.book, payload: c.payload).map { Expect(key: $0.lost.key, id: $0.id, money: $0.lost.money) }
            #expect(got == c.expect, "\(c.name)")
        }
    }

    @Test("this book's copy replaced by another device's (R1), and asked again later")
    func taken() throws {
        let file = try Self.file()
        #expect(file.taken.count == 13 && file.still.count == 4)
        for c in file.taken {
            let got = ReplacedByOurs.taken(ours: c.ours, theirs: c.theirs)
            #expect(got?.key == c.expect?.key, "\(c.name)")
            #expect(got?.money == c.expect?.money, "\(c.name)")
        }
        for c in file.still {
            let first = ReplacedByOurs.taken(ours: c.ours, theirs: ["id": .string("J1")])?.money
            let got = c.now.map { ReplacedByOurs.taken(ours: c.ours, theirs: $0)?.money } ?? first
            #expect(got == c.expect, "\(c.name)")
        }
    }

    /// The vectors do not hold this one: the job's own payment, known when it was deleted, is not named.
    @Test("a paid job deleted here: only money it did not have is named")
    func hadWhenDeleted() throws {
        func job(_ rev: Double, _ log: [Double]) -> Record {
            ["id": .string("J1"), "rev": .number(rev), "paidAmount": .number(log.reduce(0, +)),
             "paymentLog": .array(log.map { .object(["at": .string("2026-12-24"), "amount": .number($0), "method": .string("cash")]) })]
        }
        let had = ReplacedByOurs.rows(job(7, [40]))
        func ask(_ theirs: Record, _ had: [ReplacedByOurs.Row]?) -> [Double]? {
            ReplacedByOurs.refused(byDeleteAt: 7, theirs: theirs, collection: "printLog", base: 7, held: nil, had: had)?.money.map(\.amount)
        }
        #expect(ask(job(8, [40]), had) == [])
        #expect(ask(job(8, [40, 25]), had) == [25])
        #expect(ask(job(8, [40]), nil) == [40])
    }
}

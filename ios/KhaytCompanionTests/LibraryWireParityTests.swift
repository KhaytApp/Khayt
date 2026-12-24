import KhaytCore
import XCTest
@testable import KhaytCompanion

/// The phone's own answer to `GET /api/library` (its cloud copy and the
/// sample shop: `SampleLibrary.page`) against the server's, case by case, on
/// the shared fixture `test/fixtures/library-wire/` (`printFiles.json`, and
/// `answers.json` written from `lib/lan-library.js`). The two libraries away
/// from the shop and at it must list, count and filter the same models.
///
/// The fixture lands with the Mac's half (#2444). Missing, this FAILS — a
/// parity test that skips is a parity test nobody runs.
@MainActor
final class LibraryWireParityTests: XCTestCase {
    private var dir: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../test/fixtures/library-wire").standardizedFileURL
    }

    private struct Case { let name: String; let opts: [String: Any]; let answer: Any }

    private func cases() throws -> [Case] {
        let raw = try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("answers.json")))
        func one(_ name: String, _ c: Any) -> Case? {
            guard let c = c as? [String: Any], let answer = c["answer"] else { return nil }
            return Case(name: (c["name"] as? String) ?? name, opts: (c["opts"] as? [String: Any]) ?? [:], answer: answer)
        }
        if let byName = raw as? [String: Any] {
            return byName.sorted { $0.key < $1.key }.compactMap { one($0.key, $0.value) }
        }
        if let list = raw as? [Any] { return list.enumerated().compactMap { one("case \($0.offset)", $0.element) } }
        return []
    }

    private func items() throws -> [KhaytCompanion.LibraryItem] {
        let rows = try JSONDecoder().decode([JSONValue].self, from: Data(contentsOf: dir.appendingPathComponent("printFiles.json")))
        return LibraryCopy.items(rows)
    }

    private func phone(_ items: [KhaytCompanion.LibraryItem], _ opts: [String: Any]) -> LibraryPage {
        let filter = LibraryFilter(colours: LibraryFilter.keys(opts["colour"] as? String, among: LibraryFilter.colourKeys),
                                   types: LibraryFilter.keys(opts["type"] as? String, among: LibraryFilter.typeKeys))
        return LibraryIndex(items).page(query: (opts["q"] as? String) ?? "", folder: (opts["folder"] as? String) ?? "",
                                  limit: 200, filter: filter)
    }

    func testTheFixtureIsThere() {
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent("answers.json").path),
                      "test/fixtures/library-wire/ is missing: it comes with the Mac's half (#2444)")
    }

    func testThePhoneAgreesWithTheServerOnEveryCase() throws {
        let items = try items()
        XCTAssertEqual(items.count, 12)
        let all = try cases()
        XCTAssertGreaterThanOrEqual(all.count, 13)
        var report: [String] = []
        for c in all {
            let server = try JSONDecoder().decode(LibraryPage.self, from: JSONSerialization.data(withJSONObject: c.answer))
            let phone = phone(items, c.opts)
            func line(_ what: String, _ a: Any, _ b: Any) { report.append("\(c.name) \(what): server=\(a) phone=\(b)") }
            if server.total != phone.total { line("total", server.total, phone.total) }
            if server.matchedTotal != phone.matchedTotal { line("matchedTotal", server.matchedTotal as Any, phone.matchedTotal as Any) }
            if server.unfilteredTotal != phone.unfilteredTotal {
                line("unfilteredTotal", server.unfilteredTotal as Any, phone.unfilteredTotal as Any)
            }
            if server.facets != phone.facets { line("facets", server.facets as Any, phone.facets as Any) }
            let sf = server.folders.map { "\($0.path):\($0.count)" }.sorted()
            let pf = phone.folders.map { "\($0.path):\($0.count)" }.sorted()
            if sf != pf { line("folders", sf, pf) }
            if Set(server.items.map(\.id)) != Set(phone.items.map(\.id)) {
                line("items", server.items.map(\.id).sorted(), phone.items.map(\.id).sorted())
            }
        }
        XCTAssertEqual(report, [], report.joined(separator: "\n"))
    }

    /// The figures the Mac lane stated, pinned so a regenerated fixture that
    /// drifts from the agreed scope is noticed on this side too.
    func testThePinnedCases() throws {
        let items = try items()
        let none = phone(items, [:])
        XCTAssertEqual(none.total, 2, "two models filed at the top")
        XCTAssertEqual(none.matchedTotal, 12)
        XCTAssertEqual(none.unfilteredTotal, 12, "the menus reach the whole library")
        XCTAssertEqual(none.facets, LibraryFilter().facets(items), "counted over the whole library")

        let red = phone(items, ["colour": "red"])
        XCTAssertEqual(red.total, 0)
        XCTAssertEqual(red.matchedTotal, 2)
        XCTAssertEqual(red.unfilteredTotal, 12)
        XCTAssertTrue(red.items.isEmpty)
        XCTAssertEqual(red.folders.map { "\($0.path):\($0.count)" }, ["Home:2"])
        XCTAssertEqual(red.facets?.colour["red"], 2)
    }

    // MARK: newest first (`newest.json`, from the same server)

    /// The phone's copy reads each record's date, sorts, pages and lists the
    /// groups' models as the computer does, to the order of every id.
    func testNewestFirstAsTheServer() throws {
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("newest.json"))) as? [String: Any])
        let rows = try JSONDecoder().decode([JSONValue].self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(raw["printFiles"])))
        let at = try XCTUnwrap(raw["at"] as? [String: Any])
        XCTAssertGreaterThan(at.count, 15)
        for case .object(let o) in rows {
            guard case .string(let id)? = o["id"], let said = at[id] else { continue }
            XCTAssertEqual(LibrarySort.addedAt(o["createdAt"]), said as? Double, id)
        }
        let index = LibraryIndex(LibraryCopy.items(rows))
        let all = try XCTUnwrap(raw["cases"] as? [String: [String: Any]])
        XCTAssertGreaterThanOrEqual(all.count, 11)
        for (name, c) in all.sorted(by: { $0.key < $1.key }) {
            let opts = try XCTUnwrap(c["opts"] as? [String: Any]), answer = try XCTUnwrap(c["answer"] as? [String: Any])
            let page = index.page(query: (opts["q"] as? String) ?? "", folder: (opts["folder"] as? String) ?? "",
                                  offset: (opts["offset"] as? Int) ?? 0, limit: (opts["limit"] as? Int) ?? 200,
                                  filter: LibraryFilter(colours: LibraryFilter.keys(opts["colour"] as? String, among: LibraryFilter.colourKeys), types: []),
                                  sort: LibrarySort(rawValue: (opts["sort"] as? String) ?? "") ?? .name, deep: opts["deep"] as? String == "1")
            XCTAssertEqual(page.items.map(\.id), answer["items"] as? [String], name)
            XCTAssertEqual(page.total, answer["total"] as? Int, name)
            XCTAssertEqual(page.unfilteredTotal, answer["unfilteredTotal"] as? Int, name)
            XCTAssertEqual(page.matchedTotal, answer["matchedTotal"] as? Int, name)
            XCTAssertEqual(page.sort?.rawValue, answer["sort"] as? String, name)
            XCTAssertEqual(page.deep, answer["deep"] as? Bool, name)
        }
    }

    /// An older computer names no order: none is offered, and its groups are
    /// the way to its models.
    func testAnOlderComputerOffersNoOrder() throws {
        let old = try JSONDecoder().decode(LibraryPage.self, from: Data(#"{"total":0,"offset":0,"folders":[],"items":[]}"#.utf8))
        XCTAssertNil(old.sort)
        XCTAssertFalse(old.deep)
        let query = LibraryFilter.queryItems(query: "", folder: "", offset: 0, limit: 50, filter: LibraryFilter(), sort: .newest, deep: true)
        XCTAssertTrue(query.contains(URLQueryItem(name: "sort", value: "newest")))
        XCTAssertTrue(query.contains(URLQueryItem(name: "deep", value: "1")))
        let plain = LibraryFilter.queryItems(query: "", folder: "", offset: 0, limit: 50, filter: LibraryFilter())
        XCTAssertFalse(plain.contains { ["sort", "deep"].contains($0.name) })
    }

    func testDatesAreReadStrictly() {
        for bad in ["2026-02-31", "2026-12-24T10:00:00", "24.12.2026", "2026-12-24T24:00:00Z", "2026-12-24T10:00:00+0300", ""] {
            XCTAssertNil(LibrarySort.addedAt(.string(bad)), bad)
        }
        XCTAssertEqual(LibrarySort.addedAt(.string("2026-01-02T03:04:05.1239Z")), 1_767_323_045_123)
        XCTAssertEqual(LibrarySort.addedAt(.string("2026-01-02T06:04:05+03:00")), 1_767_323_045_000)
        XCTAssertEqual(LibrarySort.addedAt(.number(1_767_323_045)), 1_767_323_045_000)
        XCTAssertNil(LibrarySort.addedAt(.number(0)))
    }
}

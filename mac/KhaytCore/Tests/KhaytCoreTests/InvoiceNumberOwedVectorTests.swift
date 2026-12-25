import Testing
import Foundation
@testable import KhaytCore

/// `InvoiceNumberOwed` against test/fixtures/invoice-number-owed-vectors.json, the file
/// lib/order-new.js is held to (test/invoice-number-owed.test.js), case by case as that
/// test runs it. NATIVE: owed, the arrival walk (which jobs, in which order, the counter
/// carried from one to the next), keepNumbers. BY THE ONE RULE: the number itself and its
/// issue stamp (`KhaytEngine.ensureInvoiceNumber` with this computer's id and adopt).
struct InvoiceNumberOwedVectorTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/invoice-number-owed-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()

    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func byId(_ log: [JSONValue], _ id: String) -> [String: JSONValue]? {
        for case .object(let o) in log where o["id"] == .string(id) { return o }
        return nil
    }

    @Test("a copy without a number keeps the book's, with its stamp whole: the shared cases")
    func keptFromDisk() throws {
        let data = try Data(contentsOf: Self.repo.appending(path: "test/fixtures/issue-stamp-vectors.json"))
        let cases = Self.arr(Self.obj(try JSONValue.decode(JSONValue.self, from: data))["vectors"])
            .map(Self.obj).filter { $0["op"] == .string("disk") }
        #expect(cases.count == 2)
        for c in cases {
            let got = InvoiceNumberOwed.keepIssuedFromDisk(Self.obj(c["job"]), disk: Self.obj(c["disk"]))
            let want = Self.obj(c["expect"])
            for key in ["invoiceNumber"] + InvoiceNumberOwed.issueStampFields {
                #expect((got[key] ?? .null) == (want[key] ?? .null), Comment(rawValue: "\(Self.str(c["name"]) ?? ""): \(key)"))
            }
        }
    }

    static func numberer(_ engine: KhaytEngine, computer: String?, adopt: Bool = false) -> InvoiceNumberOwed.Numberer {
        { order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: settings, year: year, orders: orders,
                                                 clients: clients, computer: computer, adopt: adopt)
        }
    }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(Self.section("owed").count == 10)
        #expect(Self.section("arrival").count == 4)
        #expect(Self.section("keep").count == 8)
        #expect(Self.section("ensure").count == 6)
        #expect(Self.section("document").count == 10)
        #expect(Self.section("accounting").count == 5)
    }

    @Test func owed() {
        for v in Self.section("owed") {
            let name = Self.str(v["name"]) ?? "?"
            #expect(InvoiceNumberOwed.owed(v["order"] ?? .null, settings: [:]) == (v["owed"] == .bool(true)),
                    Comment(rawValue: name))
        }
    }

    @Test func arrival() async throws {
        let engine = try KhaytEngine()
        for v in Self.section("arrival") {
            let name = Self.str(v["name"]) ?? "?"
            var book = Self.obj(v["book"])
            let year = Int(JSSemantics.number(v["year"]))
            let computer = Self.str(v["computer"]) ?? ""
            let given = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer,
                                                                    number: Self.numberer(engine, computer: computer))
            #expect(given == Self.arr(v["numbered"]).compactMap(Self.str), Comment(rawValue: name))
            let log = Self.arr(book["printLog"])
            for (id, n) in Self.obj(v["numbers"]) {
                let o = try #require(Self.byId(log, id), Comment(rawValue: name))
                #expect(o["invoiceNumber"] == n && o["invoiceNum"] == n, Comment(rawValue: "\(name): \(id)"))
                #expect(o["numberOwed"] == nil, "the marker goes with the number")
                #expect(o["numberedOnArrival"] == .bool(true), "and the flag the paper prints by stays")
            }
            #expect(Self.obj(book["settings"])["invNumNext"] == v["invNumNext"], Comment(rawValue: name))
            let again = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer,
                                                                    number: Self.numberer(engine, computer: computer))
            #expect(again.isEmpty, "a second pass gives nothing: \(name)")
        }
    }

    struct Refused: Error {}

    @Test("a job that cannot be numbered is left marked for the next pass; the walk goes on")
    func aThrowLeavesThatJobForTheNextPass() async throws {
        let engine = try KhaytEngine()
        let me = "pc-0a1b2c3d4e5f6a7b"
        let year = 2026
        // Newest first: P2 is newer, so P1 is asked first, and refused.
        var book: [String: JSONValue] = [
            "settings": .object(["invNumNext": .number(7), "invNumYear": .number(Double(year))]),
            "printLog": .array([
                .object(["id": .string("P2"), "status": .string("pending"), "numberOwed": .string(me)]),
                .object(["id": .string("P1"), "status": .string("pending"), "numberOwed": .string(me)]),
            ]),
        ]
        let real = Self.numberer(engine, computer: me)
        var failed: [String] = []
        let given = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: me,
                                                            failed: { failed.append($0) }) { o, s, y, log, c in
            if case .object(let job) = o, job["id"] == .string("P1") { throw Refused() }
            return try await real(o, s, y, log, c)
        }
        #expect(failed == ["P1"] && given == ["P2"])
        let log = Self.arr(book["printLog"])
        #expect(Self.byId(log, "P1")?["numberOwed"] == .string(me), "still marked, for the next pass")
        #expect(Self.byId(log, "P1")?["invoiceNumber"] == nil)
        #expect(Self.byId(log, "P2")?["invoiceNumber"] == .string("INV-2026-0007"))
    }

    @Test func keep() {
        for v in Self.section("keep") {
            let name = Self.str(v["name"]) ?? "?"
            var log = Self.arr(v["log"])
            let kept = InvoiceNumberOwed.keepNumbers(&log, held: Self.arr(v["held"]))
            #expect(kept == Self.arr(v["kept"]).compactMap(Self.str), Comment(rawValue: name))
            for (id, want) in Self.obj(v["expect"]) {
                let o = Self.byId(log, id) ?? [:]
                for (k, x) in Self.obj(want) {
                    #expect((o[k] ?? .null) == x, Comment(rawValue: "\(name): \(id).\(k)"))
                }
            }
        }
    }

    @Test func ensure() async throws {
        let engine = try KhaytEngine()
        for v in Self.section("ensure") {
            let name = Self.str(v["name"]) ?? "?"
            let order = v["order"] ?? .null
            let settings: [String: JSONValue] = ["invNumNext": .number(3), "invNumYear": .number(2026)]
            let out = try await engine.ensureInvoiceNumber(order: order, settings: settings, year: 2026, orders: [order],
                                                           clients: [], computer: Self.str(v["computer"]),
                                                           adopt: v["adopt"] == .bool(true))
            #expect(out.number.map(JSONValue.string) ?? .null == (v["number"] ?? .null), Comment(rawValue: name))
            #expect(Self.obj(out.settings)["invNumNext"] == .number(out.number == nil ? 3 : 4),
                    "the counter moves only with a number: \(name)")
            if out.number != nil { #expect(Self.obj(out.order)["numberOwed"] == nil, Comment(rawValue: name)) }
            #expect((Self.obj(out.order)["numberedOnArrival"] == .bool(true)) == (v["numberedOnArrival"] == .bool(true)),
                    "numberedOnArrival: \(name)")
        }
    }

    /// What the accountant sees: a phone job still owed its number is no invoice yet (Fable, #3493).
    @Test func accounting() {
        for v in Self.section("accounting") {
            #expect(AccountingRows.isInvoice(Self.obj(v["order"])) == (v["isInvoice"] == .bool(true)),
                    Comment(rawValue: Self.str(v["name"]) ?? "?"))
        }
    }

    /// What the paper prints (PR C found the gap): natively (`AccountingRows.documentNumber`)
    /// and by the one rule the sheet and the PDF ask (`KhaytEngine.documentNumber`).
    @Test func document() async throws {
        let engine = try KhaytEngine()
        for v in Self.section("document") {
            let name = Self.str(v["name"]) ?? "?"
            let order = Self.obj(v["order"])
            let settings = Self.obj(v["settings"])
            let prints = Self.str(v["prints"])
            #expect(AccountingRows.documentNumber(order, settings: settings) == prints, Comment(rawValue: "native: \(name)"))
            #expect(try await engine.documentNumber(order: .object(order), settings: settings) == prints,
                    Comment(rawValue: "engine: \(name)"))
        }
    }

    /// The pieces the vectors reach only through the fold: an edit that ADDS a marker to a job
    /// the book held unmarked has it dropped; one new to the book, or already marked, keeps it.
    @Test func aMarkerAddedByAnEditIsDropped() {
        let held: [JSONValue] = [.object(["id": .string("OLD")]),
                                 .object(["id": .string("MARKED"), "numberOwed": .string("mac-1")])]
        var log: [JSONValue] = [.object(["id": .string("OLD"), "numberOwed": .string("mac-1")]),
                                .object(["id": .string("MARKED"), "numberOwed": .string("mac-1")]),
                                .object(["id": .string("NEW"), "numberOwed": .string("mac-1")])]
        #expect(InvoiceNumberOwed.dropAddedMarkers(&log, held: held) == ["OLD"])
        #expect(Self.byId(log, "OLD")?["numberOwed"] == nil)
        #expect(Self.byId(log, "MARKED")?["numberOwed"] == .string("mac-1"))
        #expect(Self.byId(log, "NEW")?["numberOwed"] == .string("mac-1"))
    }

    @Test func onlyTheNumberDiffersComparesNestedValues() {
        let a: JSONValue = .object(["id": .string("J1"), "rev": .number(2), "parts": .array([.object(["qty": .number(2)])])])
        let b: JSONValue = .object(["id": .string("J1"), "rev": .number(3), "invoiceNumber": .string("INV-2026-0008"),
                                    "numberedOnArrival": .bool(true), "parts": .array([.object(["qty": .number(2)])])])
        let c: JSONValue = .object(["id": .string("J1"), "parts": .array([.object(["qty": .number(1)])])])
        #expect(InvoiceNumberOwed.onlyTheNumberDiffers(a, b))
        #expect(!InvoiceNumberOwed.onlyTheNumberDiffers(a, c), "an older qty is a real loss")
    }
}

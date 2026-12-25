import Testing
import Foundation
@testable import KhaytCore

/// ONE PHONE JOB, ONE INVOICE NUMBER, EVEN WHEN TWO COMPUTERS NUMBER IT (Dev Hub for Turki,
/// Dec 21; the beta.48 review's HIGH). `InvoiceNumberOwed` against
/// test/fixtures/number-on-arrival-vectors.json, the file lib/order-new.js is held to
/// (test/number-on-arrival.test.js), case by case as that test runs it:
///   merge        keepNumbers: two numbers on one job keep the FIRST ISSUED, the other voided,
///                with the copy the write brought (`brought`) and the jobs it reports (`settled`);
///   merge3       three computers, every order of arrival and both groupings, one result;
///   allocate     the counter moves past every voided and replaced number (bundled JavaScript);
///   phone_write  a phone never numbers: its copy carries the book's number fields;
///   dates        the PRINTED day (paperDate) and the tax period (invoiceDate) apart;
///   arrival      numberOnArrival with `only` and `now`: only the jobs a write brought in, and a
///                late number issued, dated and counted in the year of the day it was given;
///   adopt_return adopt on B, a stale A numbering the same job, merged both ways;
///   tax_point    a job still owed its number is no invoice (AccountingRows, natively; the
///                P&L and order-edit halves are the bundled JavaScript, held by the JS test).
/// The number itself stays the one rule (`KhaytEngine.ensureInvoiceNumber`).
struct NumberOnArrivalVectorTests {

    static let cases: [[String: JSONValue]] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/number-on-arrival-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root["cases"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }()

    static func kind(_ k: String) -> [[String: JSONValue]] { cases.filter { $0["kind"] == .string(k) } }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func ids(_ v: JSONValue?) -> [String] { arr(v).compactMap(str) }

    /// The test's `view`: the id and only the number fields (`issuedAt` left out for a local `now`).
    static let fields = ["invoiceNumber", "invoiceNum", "numberOwed", "numberedOnArrival", "issueDate",
                         "issuedAt", "numberedBy", "voidedNumbers", "renumberedFrom"]
    static func view(_ v: JSONValue, noIssuedAt: Bool = false) -> JSONValue {
        guard case .object(let o) = v else { return v }
        var out: [String: JSONValue] = ["id": o["id"] ?? .null]
        for k in fields where !(noIssuedAt && k == "issuedAt") { if let x = o[k] { out[k] = x } }
        // A local moment: the voided rows' issue moments are left out too (they depend on the zone).
        if noIssuedAt, case .array(let vs)? = out["voidedNumbers"] {
            out["voidedNumbers"] = .array(vs.map { v in
                guard case .object(var r) = v else { return v }
                r.removeValue(forKey: "issuedAt")
                return .object(r)
            })
        }
        return .object(out)
    }

    /// `new Date(now)`: a time with a zone as written; one WITHOUT a zone is this computer's
    /// own local time, as JavaScript reads it (the year-boundary case depends on it).
    static func moment(_ v: JSONValue?) -> Date? {
        guard case .string(let s)? = v else { return nil }
        if let d = Calendar.instant(s) { return d }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        for format in ["yyyy-MM-dd'T'HH:mm:ss.SSS", "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm"] {
            f.dateFormat = format
            if let d = f.date(from: s) { return d }
        }
        return nil
    }

    /// `toISOString()`: UTC, milliseconds, Z.
    static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: d)
    }

    static func numberer(_ engine: KhaytEngine, computer: String? = nil, adopt: Bool = false,
                         now: Date?, by: String? = nil) -> InvoiceNumberOwed.Numberer {
        { order, settings, year, orders, clients in
            try await engine.ensureInvoiceNumber(order: order, settings: settings, year: year, orders: orders,
                                                 clients: clients, computer: computer, adopt: adopt, now: now, by: by)
        }
    }

    /// The test's `m(held, inc)`: `inc` taken in over `held`.
    static func m(_ held: JSONValue, _ inc: JSONValue) -> JSONValue {
        var log = [inc]
        InvoiceNumberOwed.keepNumbers(&log, held: [held])
        return log[0]
    }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(Self.cases.count == 65)
        #expect(Self.kind("merge").count == 34)
        #expect(Self.kind("merge3").count == 1)
        #expect(Self.kind("arrival").count == 7)
        #expect(Self.kind("allocate").count == 5)
        #expect(Self.kind("adopt_return").count == 1)
        #expect(Self.kind("phone_write").count == 7)
        #expect(Self.kind("phone_fold").count == 2)
        #expect(Self.kind("dates").count == 4)
        #expect(Self.kind("tax_point").count == 4)
        let known: Set<String> = ["merge", "merge3", "arrival", "allocate", "adopt_return", "phone_write", "phone_fold", "dates", "tax_point"]
        #expect(Self.cases.allSatisfy { known.contains(Self.str($0["kind"]) ?? "") }, "a kind this test does not run")
    }

    @Test func merge() {
        for c in Self.kind("merge") {
            let name = Self.str(c["name"]) ?? "?"
            var log: [JSONValue] = [c["incoming"] ?? .null]
            var settled: [String] = []
            let kept = InvoiceNumberOwed.keepNumbers(&log, held: [c["held"] ?? .null],
                                                     incoming: Self.arr(c["brought"]), settled: &settled)
            let expect = Self.obj(c["expect"])
            #expect(kept == Self.ids(expect["kept"]), Comment(rawValue: name))
            #expect(settled == Self.ids(expect["settled"]), Comment(rawValue: "settled: \(name)"))
            #expect(Self.view(log[0]) == expect["job"], Comment(rawValue: "\(name)\n got \(Self.view(log[0]))"))
        }
    }

    @Test func mergeOfThree() {
        for c in Self.kind("merge3") {
            let name = Self.str(c["name"]) ?? "?"
            let cp = Self.arr(c["copies"])
            let want = Self.obj(c["expect"])["job"]
            let (a, b, d) = (cp[0], cp[1], cp[2])
            for (x, y, z) in [(a, b, d), (a, d, b), (b, a, d), (b, d, a), (d, a, b), (d, b, a)] {
                #expect(Self.view(Self.m(Self.m(x, y), z)) == want, Comment(rawValue: "((x y) z) \(name)"))
                #expect(Self.view(Self.m(x, Self.m(y, z))) == want, Comment(rawValue: "(x (y z)) \(name)"))
            }
        }
    }

    @Test func allocate() async throws {
        let engine = try KhaytEngine()
        for c in Self.kind("allocate") {
            let name = Self.str(c["name"]) ?? "?"
            let book = Self.obj(c["book"])
            let expect = Self.obj(c["expect"])
            // A job owed to this computer: numbered from the counter, past every number the log
            // voided or replaced (lib/order-new.js allocateInvoiceNumber, bundled).
            let r = try await engine.ensureInvoiceNumber(
                order: .object(["id": .string("NEW"), "status": .string("completed"), "numberOwed": .string("compA")]),
                settings: Self.obj(book["settings"]), year: Int(JSSemantics.number(c["year"])),
                orders: Self.arr(book["printLog"]), computer: "compA")
            #expect(r.number == Self.str(expect["number"]), Comment(rawValue: name))
            let s = Self.obj(r.settings)
            #expect(JSSemantics.number(s["invNumNext"]) == JSSemantics.number(expect["invNumNext"]), Comment(rawValue: name))
            #expect(JSSemantics.number(s["invNumYear"]) == JSSemantics.number(expect["invNumYear"]), Comment(rawValue: name))
        }
    }

    @Test func arrival() async throws {
        let engine = try KhaytEngine()
        for c in Self.kind("arrival") {
            let name = Self.str(c["name"]) ?? "?"
            var book = Self.obj(c["book"])
            let year = Int(JSSemantics.number(c["year"]))
            let computer = Self.str(c["computer"]) ?? ""
            let only: Set<String>? = c["only"].map { Set(Self.ids($0)) }
            let now = Self.moment(c["now"])
            let local = c["localNow"] == .bool(true)
            let expect = Self.obj(c["expect"])
            let given = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer, only: only,
                                                                number: Self.numberer(engine, computer: computer, now: now))
            #expect(given == Self.ids(expect["given"]), Comment(rawValue: name))
            let again = await InvoiceNumberOwed.numberOnArrival(&book, year: year, computer: computer, only: only,
                                                                number: Self.numberer(engine, computer: computer, now: now))
            #expect(again == Self.ids(expect["again"]), "a second run numbers nothing: \(name)")
            let settings = Self.obj(book["settings"])
            #expect(JSSemantics.number(settings["invNumNext"]) == JSSemantics.number(expect["invNumNext"]), Comment(rawValue: name))
            #expect(JSSemantics.number(settings["invNumYear"]) == JSSemantics.number(expect["invNumYear"]), Comment(rawValue: name))
            let log = Self.arr(book["printLog"])
            let seen = log.map { Self.view($0, noIssuedAt: local) }
            #expect(seen == Self.arr(expect["jobs"]), Comment(rawValue: "\(name)\n got \(seen)"))
            let tax: [JSONValue] = log.map { .string(PaymentTerms.invoiceDate(Self.obj($0))) }
            #expect(tax == Self.arr(expect["taxDates"]), Comment(rawValue: "tax period: \(name)"))
            let paper: [JSONValue] = log.map { .string(PaymentTerms.paperDate(Self.obj($0))) }
            #expect(paper == Self.arr(expect["paperDates"]), Comment(rawValue: "printed: \(name)"))
            if let now {
                for case .object(let o) in log where Self.ids(expect["given"]).contains(Self.str(o["id"]) ?? "") {
                    #expect(o["issuedAt"] == .string(Self.iso(now)), "issuedAt is the moment: \(name)")
                }
            }
        }
    }

    @Test func adoptReturn() async throws {
        let engine = try KhaytEngine()
        for c in Self.kind("adopt_return") {
            let name = Self.str(c["name"]) ?? "?"
            let job = c["job"] ?? .null
            let id = Self.str(Self.obj(job)["id"]) ?? ""
            let expect = Self.obj(c["expect"])
            var bookB: [String: JSONValue] = ["settings": Self.obj(c["bookB"])["settings"] ?? .null,
                                              "printLog": .array([job]), "clients": .array([])]
            var seen: [String: Double] = [:]
            for (k, v) in Self.obj(c["seen"]) { seen[k] = JSSemantics.number(v) }
            let adoptAt = try #require(Self.moment(c["adoptAt"]))
            let adopted = try await OwedAdopt.adopt(&bookB, me: "compB", computer: "compA", ids: [id], year: 2026,
                                                    now: (adoptAt.timeIntervalSince1970 * 1000).rounded(), seen: seen,
                                                    number: Self.numberer(engine, adopt: true, now: adoptAt, by: "compB"))
            let wantAdopted: [OwedAdopt.Given] = Self.arr(expect["adopted"]).map {
                let o = Self.obj($0)
                return .init(id: Self.str(o["id"]) ?? "", number: Self.str(o["number"]) ?? "")
            }
            #expect(adopted == wantAdopted, Comment(rawValue: name))
            var bookA: [String: JSONValue] = ["settings": Self.obj(c["bookA"])["settings"] ?? .null,
                                              "printLog": .array([job]), "clients": .array([])]
            let arriveAt = try #require(Self.moment(c["arriveAt"]))
            let givenA = await InvoiceNumberOwed.numberOnArrival(&bookA, year: 2026, computer: "compA", only: [id],
                                                                 number: Self.numberer(engine, computer: "compA", now: arriveAt))
            #expect(givenA == Self.ids(expect["givenA"]), Comment(rawValue: name))
            let local = c["localNow"] == .bool(true)
            let atB = Self.arr(bookB["printLog"])[0], atA = Self.arr(bookA["printLog"])[0]
            #expect(Self.view(atB, noIssuedAt: local) == expect["atB"], Comment(rawValue: "atB \(Self.view(atB, noIssuedAt: local))"))
            #expect(Self.view(atA, noIssuedAt: local) == expect["atA"], Comment(rawValue: "atA \(Self.view(atA, noIssuedAt: local))"))
            #expect(Self.obj(atA)["issuedAt"] == .string(Self.iso(arriveAt)), "issuedAt is the arrival's moment")
            var two = [atB]; InvoiceNumberOwed.keepNumbers(&two, held: [atA])
            var one = [atA]; InvoiceNumberOwed.keepNumbers(&one, held: [atB])
            #expect(Self.view(two[0], noIssuedAt: local) == expect["mergedAintoB"], Comment(rawValue: "A into B \(Self.view(two[0]))"))
            #expect(Self.view(one[0], noIssuedAt: local) == expect["mergedBintoA"], Comment(rawValue: "B into A \(Self.view(one[0]))"))
            let toCheck: [InvoiceNumberOwed.VoidedToCheck] = Self.arr(expect["toCheck"]).map {
                let o = Self.obj($0)
                return .init(id: Self.str(o["id"]) ?? "", kept: Self.str(o["kept"]) ?? "",
                             number: Self.str(o["number"]) ?? "", by: Self.str(o["by"]), used: o["used"] == .bool(true),
                             accounts: o["accounts"] == .bool(true), zatca: o["zatca"] == .bool(true))
            }
            #expect(InvoiceNumberOwed.voidedToCheck(one) == toCheck)
            let next = try await engine.ensureInvoiceNumber(
                order: .object(["id": .string("NEXT"), "status": .string("completed"), "numberOwed": .string("compA")]),
                settings: Self.obj(bookA["settings"]), year: 2026, orders: [one[0]], computer: "compA")
            #expect(next.number == Self.str(expect["nextOnA"]), "the voided number is never given again")
        }
    }

    @Test func phoneWrite() {
        for c in Self.kind("phone_write") {
            let name = Self.str(c["name"]) ?? "?"
            var payload: [String: JSONValue] = ["deltas": .array([.object([
                "collection": .string("printLog"), "record": c["record"] ?? .null, "baseRev": .number(3)])])]
            let stamped = InvoiceNumberOwed.phoneNeverNumbers(&payload, before: c["held"].map { [$0] } ?? [])
            #expect(stamped == Self.ids(Self.obj(c["expect"])["stamped"]), Comment(rawValue: "stamped: \(name)"))
            let rec = Self.obj(Self.arr(payload["deltas"]).first)["record"]
            #expect(rec == Self.obj(c["expect"])["record"], Comment(rawValue: "\(name)\n got \(String(describing: rec))"))
        }
    }

    /// The fold's number half, natively (the Mac's LAN fold runs this order: phoneNeverNumbers,
    /// the apply, keepNumbers; `numbered` is kept + restored on the book). The rev the window
    /// stamps to is the Mac fold's (PhoneJobNumberedOnArrivalTests), held here as the fold leaves it.
    @Test func phoneFold() {
        for c in Self.kind("phone_fold") {
            let name = Self.str(c["name"]) ?? "?"
            let expect = Self.obj(c["expect"])
            let held: [JSONValue] = c["held"].map { [$0] } ?? []
            var payload: [String: JSONValue] = ["deltas": .array([.object([
                "collection": .string("printLog"), "record": c["record"] ?? .null])])]
            let restored = InvoiceNumberOwed.phoneNeverNumbers(&payload, before: held)
            let rec = Self.obj(Self.arr(payload["deltas"]).first)["record"] ?? .null
            // The apply: the phone's copy is newer (rev 4 over 3), so it is taken.
            var log: [JSONValue] = [rec]
            let kept = InvoiceNumberOwed.keepNumbers(&log, held: held)
            var numbered: [String] = []
            for id in kept + restored where !numbered.contains(id) { numbered.append(id) }
            #expect(numbered == Self.ids(expect["numbered"]), Comment(rawValue: "numbered: \(name)"))
            #expect(Self.view(log[0], noIssuedAt: true) == expect["job"], Comment(rawValue: "\(name)\n got \(Self.view(log[0], noIssuedAt: true))"))
            #expect(JSSemantics.number(Self.obj(log[0])["rev"]) == JSSemantics.number(expect["rev"]), Comment(rawValue: name))
        }
    }

    @Test func dates() async throws {
        let engine = try KhaytEngine()
        for c in Self.kind("dates") {
            let name = Self.str(c["name"]) ?? "?"
            let order = Self.obj(c["order"])
            let expect = Self.obj(c["expect"])
            #expect(PaymentTerms.invoiceDate(order) == Self.str(expect["taxDate"]), Comment(rawValue: "tax: \(name)"))
            #expect(PaymentTerms.invoiceDate(order) == Self.str(expect["taxPointDate"]), Comment(rawValue: "tax point: \(name)"))
            #expect(PaymentTerms.paperDate(order) == Self.str(expect["paperDate"]), Comment(rawValue: "paper: \(name)"))
            // The credit note's snapshot of the invoice it reverses names the PRINTED day.
            let r = try await engine.creditNote(.object(order), amount: 10, reason: "test",
                                          now: Date(timeIntervalSince1970: 1_798_000_000), id: "CN1",
                                          issued: ["customer": "Test"])
            let issued = Self.obj(Self.obj(r.note)["issued"])
            #expect(issued["invoiceDate"] == expect["creditNoteSnapshotDate"],
                    Comment(rawValue: "snapshot: \(name) got \(String(describing: issued["invoiceDate"]))"))
        }
    }

    @Test func taxPoint() {
        for c in Self.kind("tax_point") {
            let name = Self.str(c["name"]) ?? "?"
            let want = Self.obj(c["expect"])["isInvoice"] == .bool(true)
            #expect(AccountingRows.isInvoice(Self.obj(c["order"])) == want, Comment(rawValue: name))
        }
    }

    @Test("a window's unnumbered copy keeps the number, its issue day and the void; the owner's OK marks it once")
    func keepIssuedAndOk() {
        let disk: [String: JSONValue] = [
            "id": .string("P1"), "invoiceNumber": .string("INV-2026-0042"), "invoiceNum": .string("INV-2026-0042"),
            "numberedOnArrival": .bool(true), "issueDate": .string("2026-12-20"),
            "issuedAt": .string("2026-12-20T08:00:00.000Z"), "numberedBy": .string("compB"),
            "voidedNumbers": .array([.object(["number": .string("INV-2026-0009"), "reason": .string("duplicate")])]),
        ]
        let kept = InvoiceNumberOwed.keepIssued(["id": .string("P1"), "numberOwed": .string("compA"),
                                                 "notes": .string("edited")], from: disk)
        #expect(kept["invoiceNumber"] == .string("INV-2026-0042"))
        #expect(kept["issueDate"] == .string("2026-12-20"))
        #expect(kept["numberedBy"] == .string("compB"))
        #expect(kept["voidedNumbers"] == disk["voidedNumbers"])
        #expect(kept["notes"] == .string("edited"))
        #expect(kept["numberOwed"] == nil)
        var o = disk
        #expect(InvoiceNumberOwed.voidedToCheck([.object(o)]).count == 1)
        #expect(InvoiceNumberOwed.okVoided(&o, number: "INV-2026-0009"))
        #expect(!InvoiceNumberOwed.okVoided(&o, number: "INV-2026-0009"))
        #expect(InvoiceNumberOwed.voidedToCheck([.object(o)]).isEmpty)
    }
}

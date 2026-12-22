import KhaytCore
import XCTest
@testable import KhaytCompanion

/// Phone jobs numbered on arrival, the phone's half (PR C): the jobs this phone
/// makes name the computer that owns the counter, the phone never numbers one,
/// and it refuses to share or print an invoice until the numbered copy arrives.
/// Held to test/fixtures/invoice-number-owed-vectors.json, as the desktop and the Mac are.
@MainActor
final class InvoiceOwnerTests: XCTestCase {
    private var dir: URL!
    private var defaults: UserDefaults!
    private let suite = "InvoiceOwnerTests-\(UUID().uuidString)"
    private static let pc = "pc-0a1b2c3d4e5f6a7b"

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("owner-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: dir)
    }

    // MARK: - The vectors

    private func vectors() throws -> [String: JSONValue] {
        let data = try Data(contentsOf: Self.root.appending(path: "test/fixtures/invoice-number-owed-vectors.json"))
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: data) else {
            throw XCTSkip("vectors unreadable")
        }
        return o
    }

    private func cases(_ key: String) throws -> [[String: JSONValue]] {
        guard case .array(let rows)? = try vectors()[key] else { XCTFail("no \(key) vectors"); return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    private static func name(_ c: [String: JSONValue]) -> String {
        if case .string(let n)? = c["name"] { return n }
        return "?"
    }

    /// The sample shop with `rows` added to its log (each given what an
    /// invoice needs to be drawn), behind a reader.
    private func reader(_ rows: [[String: JSONValue]]) throws -> BookReader {
        var store = SampleShop.book()
        guard case .array(var log)? = store["printLog"] else { throw XCTSkip("no log") }
        for fields in rows {
            var o: [String: JSONValue] = ["client": .string("Maya Chen"), "clientId": .string("C-3"),
                                          "date": .string("2026-12-18"), "price": .number(115),
                                          "project": .string("Bracket"),
                                          "parts": .array([.object(["qty": .number(1)])]), "rev": .number(1)]
            o.merge(fields) { _, new in new }
            log.append(.object(o))
        }
        store["printLog"] = .array(log)
        let folder = dir.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let book = CompanionBook(directory: folder)
        try book.replace(with: store, scope: SampleShop.scope())
        return BookReader(book: book)
    }

    private func id(_ o: [String: JSONValue]) -> String {
        if case .string(let s)? = o["id"] { return s }
        return ""
    }

    /// Every `owed` vector: the phone's own question (the engine's, as the Mac
    /// asks it), and the invoice page refused exactly when the job is owed.
    func testThePhoneRefusesExactlyTheJobsTheVectorsSayAreOwed() async throws {
        let all = try cases("owed")
        XCTAssertGreaterThanOrEqual(all.count, 10)
        let engine = try BookReader.appWideEngine()
        for c in all {
            guard case .object(let order)? = c["order"], case .bool(let owed)? = c["owed"] else {
                XCTFail("malformed: \(Self.name(c))"); continue
            }
            let asked = try await engine.invoiceNumberOwed(order: .object(order), settings: [:])
            XCTAssertEqual(asked, owed, Self.name(c))
            let built = try await reader([order]).invoice(orderId: id(order), language: "en")
            if owed {
                guard case .refused(.notNumbered) = built else {
                    XCTFail("\(Self.name(c)): expected refused, got \(built)"); continue
                }
            } else if case .refused(.notNumbered) = built {
                XCTFail("\(Self.name(c)): refused a job that is owed nothing")
            }
        }
    }

    /// `dropMarkers`: what a computer sends back after the merge is what the
    /// phone shows. A marker the host kept still refuses the invoice; one it
    /// dropped (stamped, so the cleared copy reaches the phone) frees it.
    func testTheHostsAnswerAfterDropMarkersIsWhatThePhoneRefuses() async throws {
        let all = try cases("dropMarkers")
        XCTAssertGreaterThanOrEqual(all.count, 7)
        for c in all {
            guard case .object(let expect)? = c["expect"], case .array(let incoming)? = c["incoming"],
                  case .array(let held)? = c["book"] else { XCTFail("malformed: \(Self.name(c))"); continue }
            var byId: [String: [String: JSONValue]] = [:]
            for row in held + incoming { if case .object(let o) = row { byId[id(o), default: [:]].merge(o) { _, n in n } } }
            for (jid, fields) in expect {
                guard case .object(let want) = fields else { continue }
                // The host's copy: what it held or took, with the expected fields.
                var row: [String: JSONValue] = byId[jid] ?? ["id": .string(jid)]
                if let held = held.first(where: { if case .object(let o) = $0 { return id(o) == jid }; return false }),
                   case .object(let h) = held, case .number(let hr)? = h["rev"],
                   let inc = incoming.first(where: { if case .object(let o) = $0 { return id(o) == jid }; return false }),
                   case .object(let i) = inc, case .number(let ir)? = i["rev"], ir < hr {
                    row = h     // the incoming copy lost on rev: the host keeps its own
                }
                for (k, v) in want { if v == .null { row.removeValue(forKey: k) } else { row[k] = v } }
                let marked = InvoiceNumberOwed.owedTo(row) != nil && !InvoiceNumberOwed.hasNumber(row)
                    && row["status"] != .string("cancelled") && row["status"] != .string("quote")
                let built = try await reader([row]).invoice(orderId: jid, language: "en")
                if case .refused(.notNumbered) = built {
                    XCTAssertTrue(marked, "\(Self.name(c)) \(jid): refused without a kept marker")
                } else {
                    XCTAssertFalse(marked, "\(Self.name(c)) \(jid): a kept marker must refuse, got \(built)")
                }
            }
        }
    }

    /// The first `arrival` vector, end to end: the phone's two marked jobs are
    /// refused; once the computer's numbered copies arrive (a higher rev, no
    /// marker) the same pages show those numbers. The phone gave none itself.
    func testTheJobClearsWhenTheNumberedCopyArrives() async throws {
        let first = try XCTUnwrap(try cases("arrival").first)
        guard case .object(let book)? = first["book"], case .array(let log)? = book["printLog"],
              case .object(let numbers)? = first["numbers"] else { return XCTFail("malformed arrival vector") }
        let marked = log.compactMap { row -> [String: JSONValue]? in
            if case .object(let o) = row, o["numberOwed"] != nil { return o }
            return nil
        }
        XCTAssertEqual(marked.count, 2)
        let before = try reader(marked)
        for o in marked {
            guard case .refused(.notNumbered) = try await before.invoice(orderId: id(o), language: "en") else {
                return XCTFail("\(id(o)) should be refused until numbered")
            }
        }
        // The computer's own pass (`numberOnArrival` with its id, by the one rule), as the Mac's
        // fold and the desktop's run it; the phone only receives what it gives.
        var host = book
        let engine = try BookReader.appWideEngine()
        guard case .string(let computer)? = first["computer"] else { return XCTFail("no computer") }
        guard case .number(let yearValue)? = first["year"] else { return XCTFail("no year") }
        let year = Int(yearValue)
        let given = await InvoiceNumberOwed.numberOnArrival(&host, year: year, computer: computer) { o, s, y, log, c in
            try await engine.ensureInvoiceNumber(order: o, settings: s, year: y, orders: log, clients: c,
                                                 computer: computer, adopt: false)
        }
        XCTAssertEqual(given.count, 2)
        guard case .array(let hostLog)? = host["printLog"] else { return XCTFail("no log") }
        let numbered = hostLog.compactMap { row -> [String: JSONValue]? in
            guard case .object(var o) = row, numbers[id(o)] != nil else { return nil }
            XCTAssertNil(o["numberOwed"], "the marker went with the number")
            o["rev"] = .number(2)
            return o
        }
        XCTAssertEqual(numbered.count, 2)
        let after = try reader(numbered)
        for o in numbered {
            guard case .string(let num)? = numbers[id(o)] else { return XCTFail("no number for \(id(o))") }
            guard case .paper(let doc, let filename) = try await after.invoice(orderId: id(o), language: "en") else {
                return XCTFail("\(id(o)) should show once numbered")
            }
            XCTAssertTrue(doc.html.contains(num))
            XCTAssertEqual(filename, "\(num).pdf")
        }
    }

    // MARK: - Which computer

    func testTheOwnerIsTheComputerTheVerifiedHostNamed() {
        let mac = "identity-A"
        XCTAssertNil(InvoiceOwner.owner(for: mac, defaults: defaults), "nothing heard yet: nothing marked")
        InvoiceOwner.note(["computer": .string(Self.pc)], identity: mac, defaults: defaults)
        XCTAssertEqual(InvoiceOwner.owner(for: mac, defaults: defaults), Self.pc)
        XCTAssertNil(InvoiceOwner.owner(for: "identity-B", defaults: defaults), "another host's owner never matches")
        XCTAssertNil(InvoiceOwner.owner(for: "", defaults: defaults))

        // Another host's answer without a computer leaves this one's kept.
        InvoiceOwner.note([:], identity: "identity-B", defaults: defaults)
        XCTAssertEqual(InvoiceOwner.owner(for: mac, defaults: defaults), Self.pc)
        // Not a computer id: kept as nothing.
        InvoiceOwner.note(["computer": .string("not an id!")], identity: mac, defaults: defaults)
        XCTAssertNil(InvoiceOwner.owner(for: mac, defaults: defaults), "a malformed id forgets, never marks with it")
        InvoiceOwner.note(["computer": .string(Self.pc)], identity: mac, defaults: defaults)
        // The same host answering without one (an older build) forgets it.
        InvoiceOwner.note(["role": .string("owner")], identity: mac, defaults: defaults)
        XCTAssertNil(InvoiceOwner.owner(for: mac, defaults: defaults))
    }

    func testAQuoteIsNeverMarkedAndNoOwnerMarksNothing() {
        let job: [String: JSONValue] = ["id": .string("J"), "status": .string("pending")]
        XCTAssertEqual(InvoiceOwner.mark(job, owner: Self.pc)["numberOwed"], .string(Self.pc))
        XCTAssertNil(InvoiceOwner.mark(job, owner: nil)["numberOwed"])
        XCTAssertNil(InvoiceOwner.mark(job, owner: "bad id")["numberOwed"])
        XCTAssertNil(InvoiceOwner.mark(["id": .string("Q"), "status": .string("quote")], owner: Self.pc)["numberOwed"])
    }

    // MARK: - The jobs this phone makes

    private func emptyBook() throws -> CompanionBook {
        let folder = dir.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let book = CompanionBook(directory: folder)
        try book.replace(with: [
            "settings": .object(DuplicateOfflineTests.shopSettings),
            "printLog": .array([DuplicateOfflineTests.job, DuplicateOfflineTests.quote]),
            "clients": .array([.object(["id": .string("C1"), "name": .string("Faisal")])]),
            "machines": .array([]), "inventory": .array([]), "consumables": .array([]),
        ], scope: nil)
        return book
    }

    func testANewJobNamesItsComputerAndAQuoteDoesNot() throws {
        let book = try emptyBook()
        let settingsBefore = try book.read()["settings"]
        var draft = NewOrderDraft()
        draft.project = "Bracket"; draft.price = "50"
        let job = try BookWriter(book: book).addOrder(draft, machines: [], owner: Self.pc)
        XCTAssertEqual(job["numberOwed"], .string(Self.pc))
        XCTAssertNil(job["invoiceNumber"], "the phone never numbers it")
        draft.isQuote = true
        let quote = try BookWriter(book: book).addOrder(draft, machines: [], owner: Self.pc)
        XCTAssertNil(quote["numberOwed"], "a quote waits for its yes")
        draft.isQuote = false
        let unowned = try BookWriter(book: book).addOrder(draft, machines: [])
        XCTAssertNil(unowned["numberOwed"], "no computer to name: its id stays its number")
        XCTAssertEqual(try book.read()["settings"], settingsBefore, "no counter moved")
    }

    /// A job taken from the waiting list never got its invoice number: it named
    /// no computer to number it (review of Dec 22, M5).
    func testAJobTakenFromTheWaitingListNamesItsComputer() throws {
        let book = try emptyBook()
        try book.edit(BookEdit(.test)) { $0["waitingList"] = .array([.object(["id": .string("W-1"), "project": .string("Bracket")])]) }
        var draft = NewOrderDraft()
        draft.project = "Bracket"; draft.price = "50"
        let job = try BookWriter(book: book).takeWaiting(id: "W-1", draft: draft, machines: [], owner: Self.pc)
        XCTAssertEqual(job["numberOwed"], .string(Self.pc))
        guard case .array(let log)? = try book.read()["printLog"], case .object(let kept)? = log.first else { return XCTFail("no job") }
        XCTAssertEqual(kept["numberOwed"], .string(Self.pc), "and the book's copy")
        XCTAssertNil(kept["invoiceNumber"])
    }

    func testADuplicateNamesItsComputerAndAQuoteCopyDoesNot() async throws {
        let book = try emptyBook()
        let engine = try BookReader.appWideEngine()
        _ = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: Data(), engine: engine, owner: Self.pc)
        guard case .array(let log)? = try book.read()["printLog"], case .object(let copy) = log[0] else {
            return XCTFail("no copy")
        }
        XCTAssertEqual(copy["numberOwed"], .string(Self.pc))
        XCTAssertEqual(copy["invoiceNumber"], .null, "the phone never numbers it")
        _ = try await BookWriter(book: book).duplicate("QUO-2026-0006-cd34", body: Data(), engine: engine, owner: Self.pc)
        guard case .array(let log2)? = try book.read()["printLog"], case .object(let quote) = log2[0] else {
            return XCTFail("no quote copy")
        }
        XCTAssertEqual(quote["status"], .string("quote"))
        XCTAssertNil(quote["numberOwed"])
    }

    func testMarkingTheReprintInTheBookTouchesOnlyIt() {
        var book: [String: JSONValue] = ["printLog": .array([
            .object(["id": .string("R1"), "status": .string("pending")]),
            .object(["id": .string("J1"), "status": .string("qc")]),
        ])]
        InvoiceOwner.mark(&book, id: "R1", owner: Self.pc)
        guard case .array(let log)? = book["printLog"], case .object(let r) = log[0], case .object(let j) = log[1] else {
            return XCTFail()
        }
        XCTAssertEqual(r["numberOwed"], .string(Self.pc))
        XCTAssertNil(j["numberOwed"])
        var untouched = book
        InvoiceOwner.mark(&untouched, id: "nope", owner: Self.pc)
        XCTAssertEqual(untouched, book)
    }

    // MARK: - Fable's PR C fixes

    /// MED 6: a job is marked only for the book this host's own pull made.
    func testOnlyTheBookThisHostPulledIsMarked() {
        UserDefaults.standard.set(["identity": "host-A", "computer": Self.pc], forKey: InvoiceOwner.storeKey)
        defer { UserDefaults.standard.removeObject(forKey: InvoiceOwner.storeKey) }
        XCTAssertEqual(KhaytAPIClient.numberOwner(sample: false, identity: "host-A", bookIdentity: "host-A",
                                                  pullBeforeSend: false), Self.pc)
        XCTAssertNil(KhaytAPIClient.numberOwner(sample: false, identity: "host-A", bookIdentity: "host-B",
                                                pullBeforeSend: false), "another host's book")
        XCTAssertNil(KhaytAPIClient.numberOwner(sample: false, identity: "host-A", bookIdentity: "host-A",
                                                pullBeforeSend: true), "just paired: the old book is still here")
        XCTAssertNil(KhaytAPIClient.numberOwner(sample: false, identity: "host-A", bookIdentity: "",
                                                pullBeforeSend: false))
        XCTAssertNil(KhaytAPIClient.numberOwner(sample: true, identity: "host-A", bookIdentity: "host-A",
                                                pullBeforeSend: false), "the sample shop")
    }

    /// MED 5: the same host names a new computer id: this phone's own still-owed jobs follow it.
    func testOwnStillOwedJobsFollowANewComputerId() {
        let new = "mac-9f8e7d6c5b4a3f2e"
        var book: [String: JSONValue] = ["printLog": .array([
            .object(["id": .string("MINE"), "status": .string("pending"), "numberOwed": .string(Self.pc)]),
            .object(["id": .string("NUMBERED"), "status": .string("pending"), "numberOwed": .string(Self.pc),
                     "invoiceNumber": .string("INV-2026-0003")]),
            .object(["id": .string("OTHERS"), "status": .string("pending"), "numberOwed": .string(Self.pc)]),
            .object(["id": .string("ELSEWHERE"), "status": .string("pending"), "numberOwed": .string("pc-1111111111111111")]),
        ])]
        let moved = InvoiceOwner.remark(&book, own: ["MINE", "NUMBERED", "ELSEWHERE"], from: Self.pc, to: new)
        XCTAssertEqual(moved, ["MINE"])
        guard case .array(let log)? = book["printLog"] else { return XCTFail() }
        func marker(_ id: String) -> JSONValue? {
            for case .object(let o) in log where o["id"] == .string(id) { return o["numberOwed"] }
            return nil
        }
        XCTAssertEqual(marker("MINE"), .string(new))
        XCTAssertEqual(marker("NUMBERED"), .string(Self.pc), "numbered: owed nothing")
        XCTAssertEqual(marker("OTHERS"), .string(Self.pc), "another device's job: the computers' adopt")
        XCTAssertEqual(marker("ELSEWHERE"), .string("pc-1111111111111111"), "owed by another computer")
        var same = book
        XCTAssertTrue(InvoiceOwner.remark(&same, own: ["MINE"], from: new, to: new).isEmpty)
    }

    /// MED 7 and LOW 8: no void, credit note or proforma on a job owed its number.
    func testNoVoidCreditOrProformaWhileOwed() async throws {
        let owed: [String: JSONValue] = ["id": .string("INV-2026-1766000000001-aaaa"), "status": .string("completed"),
                                         "price": .number(100), "numberOwed": .string(Self.pc)]
        let state = InvoiceReversalState.read(owed, room: 100)
        XCTAssertFalse(state.mayVoid)
        XCTAssertFalse(state.mayCredit)
        var numbered = owed
        numbered.removeValue(forKey: "numberOwed")
        numbered["invoiceNumber"] = .string("INV-2026-0012")
        numbered["numberedOnArrival"] = .bool(true)
        XCTAssertTrue(InvoiceReversalState.read(numbered, room: 100).mayVoid)
        XCTAssertTrue(InvoiceReversalState.read(numbered, room: 100).mayCredit)

        var pending = owed
        pending["status"] = .string("printing")
        XCTAssertFalse(BookReader.offersProforma(pending), "no proforma on an owed job")
        var unmarked = pending
        unmarked.removeValue(forKey: "numberOwed")
        XCTAssertTrue(BookReader.offersProforma(unmarked))

        let folder = dir.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let book = CompanionBook(directory: folder)
        try book.replace(with: ["settings": .object([:]), "printLog": .array([.object(owed)]),
                                "wasteLog": .array([])], scope: nil)
        let before = try book.read()
        let engine = try BookReader.appWideEngine()
        do {
            try await BookWriter(book: book).voidInvoice(orderId: "INV-2026-1766000000001-aaaa", reason: "x",
                                                        logWaste: false, engine: engine, wasteNote: "", refused: "no")
            XCTFail("a void of an invoice never issued")
        } catch let r as BookWriter.ReversalRefused {
            XCTAssertEqual(r.sentence, L10n.tr("invoice.refused.not_numbered"))
        }
        do {
            _ = try await BookWriter(book: book).issueCreditNote(orderId: "INV-2026-1766000000001-aaaa", amount: 10,
                                                                 reason: "x", engine: engine, nothingLeft: "none")
            XCTFail("a credit note against an invoice never issued")
        } catch let r as BookWriter.ReversalRefused {
            XCTAssertEqual(r.sentence, L10n.tr("invoice.refused.not_numbered"))
        }
        XCTAssertEqual(try book.read(), before, "nothing written")
    }

    /// The reprint path asks the client for its owner: held in source, as the
    /// signed answer it comes from cannot be forged in a unit test.
    func testTheReprintAndTheClientUseTheVerifiedOwner() throws {
        let services = Self.root.appending(path: "ios/KhaytCompanion/Services")
        let qc = try String(contentsOf: services.appending(path: "KhaytAPIClient+QcFailure.swift"), encoding: .utf8)
        XCTAssertTrue(qc.contains("InvoiceOwner.mark(&copy, id: reprint, owner: invoiceNumberOwner)"))
        let client = try String(contentsOf: services.appending(path: "KhaytAPIClient.swift"), encoding: .utf8)
        XCTAssertTrue(client.contains("InvoiceOwner.note(o, identity: credential.identityKey)"),
                      "the owner is learned only from the verified answer")
        XCTAssertTrue(client.contains("addOrder(draft, machines: machines, owner: invoiceNumberOwner)"))
        XCTAssertTrue(client.contains("owner = invoiceNumberOwner\n"))
        XCTAssertTrue(client.contains("takeWaiting(id: id, draft: order, machines: machines, owner: owner)"))
        let dup = try String(contentsOf: services.appending(path: "KhaytAPIClient+Duplicate.swift"), encoding: .utf8)
        XCTAssertTrue(dup.contains("owner: invoiceNumberOwner"))
        XCTAssertTrue(client.contains("InvoiceOwner.ownJobs(EditJournal.read(book))"),
                      "a new computer id moves only this phone's own jobs")
        XCTAssertTrue(client.contains("BookEdit(.settle)"), "a shop rule applying itself, never journalled")
    }
}

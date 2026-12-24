import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The tax QR kept when an invoice is shared, against a shop's computer whose
/// copy of the job moved: the computer's copy always stands, and a QR the
/// phone could not keep is never said as a person's lost change.
@MainActor
final class InvoiceQrShareTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?
    private let notKeptKeys = [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey, KhaytAPIClient.notKeptNamesShopKey]

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "qrshare-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for key in notKeptKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
        try book.replace(with: store(job()), scope: BookScope.take(from: store(job())).taken)
        try book.markSynced(try book.read())
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in notKeptKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        return api
    }

    private func job(rev: Double = 1, _ more: [String: JSONValue] = [:]) -> [String: JSONValue] {
        ["id": .string("J-1"), "status": .string("completed"), "project": .string("Signage"),
         "clientId": .string("C-1"), "client": .string("Sara"), "date": .string("2026-12-01"),
         "price": .number(115), "invoiceNumber": .string("INV-2026-0007"),
         "parts": .array([.object(["qty": .number(1)])]), "rev": .number(rev)].merging(more) { _, b in b }
    }

    private func store(_ job: [String: JSONValue]) -> [String: JSONValue] {
        ["settings": .object(["currency": .string("SAR"), "enableZatca": .bool(true), "vat": .string("300000000000003"),
                              "shopName": .string("Ward Signs"), "bizNameEn": .string("Ward Signs")]),
         "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "rev": .number(1)])]),
         "printLog": .array([.object(job)])]
    }

    private func macHolds(_ job: [String: JSONValue]) throws {
        struct Pull: Encodable { let whole: Bool; let scope: BookScope.Taken; let store: [String: JSONValue] }
        let taken = BookScope.take(from: store(job))
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    private func local() throws -> [String: JSONValue] {
        try XCTUnwrap(ImportHold.row(try book.read(), "printLog/J-1"))
    }

    private func image(_ html: String) -> String? {
        html.range(of: "<img src=\"[^\"]+\" width=\"120\"", options: .regularExpression).map { String(html[$0]) }
    }

    /// The QR written here with the computer out of reach, not sent yet.
    private func keepHere() async throws -> InvoiceQrKeep {
        let drawn = try await BookReader(book: book).drawnInvoice(orderId: "J-1", language: "en")
        let keep = try XCTUnwrap(drawn.keep)
        XCTAssertTrue(try keep.write(to: book))
        return keep
    }

    /// Paid on the computer since the last pull: its copy comes down first,
    /// so the payment is still there and the QR goes up on top of it.
    func testTheComputersCopyComesFirstAndTheQrGoesUp() async throws {
        try macHolds(job(rev: 2, ["paidAmount": .number(115)]))
        StaleMac.up = true
        let api = client()
        let made = await api.invoiceToShare(orderId: "J-1")
        guard case .paper(let doc, _) = made.build else { return XCTFail("no paper") }
        XCTAssertFalse(made.qrNotKept)
        XCTAssertNotNil(image(doc.html))
        let now = try local()
        XCTAssertEqual(now["paidAmount"], .number(115))
        XCTAssertNotNil(now["invoiceQr"])
        XCTAssertEqual(StaleMac.posted.count, 1)
        XCTAssertTrue(StaleMac.posted.first?.contains("invoiceQr") == true && StaleMac.posted.first?.contains("paidAmount") == true)
        XCTAssertNil(api.notKeptOnMac)
    }

    /// Another device's QR is on the computer: the paper shared carries it,
    /// and the phone writes none.
    func testAnotherDevicesQrIsTheOneShared() async throws {
        let mine = try await BookReader(book: book).drawnInvoice(orderId: "J-1", language: "en")
        guard case .paper(let first, _) = mine.build, case .object(var theirs)? = mine.keep?.qr else { return XCTFail("no paper") }
        theirs["text"] = .string(try await KhaytEngine().zatcaPayload(
            sellerName: "Another device", vatNumber: "300000000000003", timestamp: "2026-12-01", total: "115.00", vatAmount: "15.00"))
        try macHolds(job(rev: 2, ["invoiceQr": .object(theirs)]))
        StaleMac.up = true
        let made = await client().invoiceToShare(orderId: "J-1")
        guard case .paper(let doc, _) = made.build else { return XCTFail("no paper") }
        XCTAssertNotNil(image(doc.html))
        XCTAssertNotEqual(image(doc.html), image(first.html))
        XCTAssertEqual(try local()["invoiceQr"], .object(theirs))
        XCTAssertEqual(StaleMac.posted, [])
    }

    /// Kept while out of reach, refused stale later: the computer's copy is
    /// taken and nothing is said.
    func testARefusedQrIsNotSaidAsALostChange() async throws {
        _ = try await keepHere()
        try macHolds(job(rev: 2, ["paidAmount": .number(115)]))
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":2}]}"#)]
        let api = client()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(try local()["paidAmount"], .number(115))
        XCTAssertNil(try local()["invoiceQr"])
        XCTAssertNil(api.notKeptOnMac)
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// The same when a pull comes before the send, at the same rev: the
    /// computer's copy, nothing waiting, and no old base left on the job.
    func testAPullTakesTheComputersCopyOverAWaitingQr() async throws {
        _ = try await keepHere()
        try macHolds(job(rev: 2, ["paidAmount": .number(115)]))
        let api = client()
        _ = try await api.pullBook(into: book)
        await api.refreshPendingCount()
        XCTAssertEqual(try local()["paidAmount"], .number(115))
        XCTAssertNil(api.notKeptOnMac)
        XCTAssertEqual(api.pendingCount, 0)
        XCTAssertNil(try book.baseRevs()["printLog/J-1"])
    }

    /// A pull that brings nothing new for the job leaves the QR waiting.
    func testAPullWithNothingNewKeepsTheWaitingQr() async throws {
        let keep = try await keepHere()
        try macHolds(job())
        let api = client()
        _ = try await api.pullBook(into: book)
        await api.refreshPendingCount()
        XCTAssertEqual(try local()["invoiceQr"], keep.qr)
        XCTAssertEqual(api.pendingCount, 1)
    }

    /// A payment recorded while the book comes down after a refused QR: the
    /// computer's copy is taken, and the payment is named, never dropped quietly.
    func testAPaymentDuringThePullAfterARefusedQrIsNamed() async throws {
        _ = try await keepHere()
        try macHolds(job(rev: 2, ["notes": .string("on the computer")]))
        StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":2}]}"#)]
        let here = book!
        StaleMac.whilePulling = {
            try? here.updateRecord(.test, collection: "printLog", id: "J-1") { $0["paidAmount"] = .number(115) }
        }
        let api = client()
        do { _ = try await api.sendPendingChanges(); XCTFail("a dropped payment must be said") } catch {}
        XCTAssertNil(StaleMac.whilePulling, "it was recorded during the pull")
        XCTAssertEqual(api.notKeptNames, ["Signage · Sara"])
        XCTAssertEqual(try local()["notes"], .string("on the computer"))
    }

    /// A person's change to the same job, made after the QR was kept or
    /// before it, is never dropped quietly: refused on a send, or outranked
    /// by a pull, it is said; at the same rev it still waits.
    func testAPersonsChangeBesideTheQrIsNeverDroppedQuietly() async throws {
        let api = client()
        func edit() throws {
            try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string("call first") }
        }
        for qrFirst in [true, false] {
            for (route, rev) in [("send", 3.0), ("pull", 9.0), ("pull", 3.0)] {
                let name = "\(qrFirst ? "QR first" : "change first"), \(route), rev \(rev)"
                try book.replace(with: store(job()), scope: BookScope.take(from: store(job())).taken)
                try book.markSynced(try book.read())
                try book.writeBaseRevs([:])
                api.dismissNotKept()
                StaleMac.reset()
                if qrFirst { _ = try await keepHere(); try edit() } else { try edit(); _ = try await keepHere() }
                XCTAssertEqual(try local()["rev"], .number(3), name)
                try macHolds(job(rev: rev, ["paidAmount": .number(115)]))
                if route == "send" {
                    StaleMac.replies = [(409, #"{"error":"stale","stale":[{"collection":"printLog","id":"J-1","baseRev":1,"rev":3}]}"#)]
                    do { _ = try await api.sendPendingChanges(); XCTFail(name) } catch {}
                    XCTAssertEqual(api.notKeptNames, ["Signage · Sara"], name)
                    XCTAssertEqual(try local()["paidAmount"], .number(115), name)
                } else {
                    _ = try await api.pullBook(into: book)
                    await api.refreshPendingCount()
                    if try local()["notes"] == .string("call first") {
                        XCTAssertEqual(api.pendingCount, 1, "\(name): still waiting")
                        XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 1, "\(name): from the rev it was made from")
                    } else {
                        XCTAssertEqual(api.notKeptCount, 1, "\(name): said")
                        XCTAssertEqual(try local()["paidAmount"], .number(115), name)
                    }
                }
            }
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A store order that waited for its payment is a job once it is paid in full (lib/order-payment.js
/// filedAsJob). On this Mac its invoice number is given in that same write, by the one door.
extension LibraryEditPerfTests {

    static func storeQuoteBook(_ more: [String: JSONValue] = [:],
                                           settings: [String: JSONValue] = [:]) -> [String: JSONValue] {
        var root = MoveJobTests.book(settings: ["currency": .string("SAR"), "invNumNext": .number(12),
                                                "invNumYear": .number(Double(Calendar.book.component(.year, from: Date())))]
            .merging(settings) { $1 })
        let quote: [String: JSONValue] = [
            "id": .string("QUO-2026-0007"), "project": .string("Store order"), "client": .string("Acme"),
            "date": .string("2026-12-20"), "status": .string("quote"), "price": .number(100), "currency": .string("SAR"),
            "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "intakeId": .string("i1"),
            "source": .string("salla"), "storePaidUnknown": .bool(true), "rev": .number(2), "parts": .array([]),
        ]
        root["printLog"] = .array([.object(quote.merging(more) { $1 })])
        return root
    }
    static let synced: [String: JSONValue] = ["cloud": .object([
        "shopId": .string("shop-filed-test"), "verified": .bool(true), "url": .string("https://cloud.example.com")])]

    static func filedJob(_ root: [String: JSONValue]) -> [String: JSONValue]? {
        MoveJobTests.rowValues(root, "printLog").first.flatMap(Shop.asObject)
    }
    static func numberOf(_ job: [String: JSONValue]) -> String {
        Shop.plainString(job["invoiceNumber"]) ?? ""
    }
    static func nextNumber(_ root: [String: JSONValue]) -> JSONValue? {
        Shop.settings(root)["invNumNext"]
    }

    @Test("a waiting store order paid in full here is a job with its invoice number, in one write")
    @MainActor func storeOrderPaidHere() async throws {
        try await withPerfBook(Self.storeQuoteBook()) { shop, url in
            Self.offline(shop)
            let took = await shop.recordPayment("QUO-2026-0007", amount: 100, method: "card", paidAt: Date())
            #expect(took, Comment(rawValue: shop.moveProblem ?? ""))
            let root = try StoreWriter.readBook(url).1
            let job = try #require(Self.filedJob(root))
            #expect(job["status"] == .string("pending"))
            #expect(Self.numberOf(job).hasSuffix("0012"), Comment(rawValue: Self.numberOf(job)))
            #expect(job["pendingNumber"] == nil)
            #expect(job["storePaidUnknown"] == nil)
            #expect(Self.nextNumber(root) == .number(13), "the number is spent in the same write")
            await shop.settleLibraryWrites()
        }
    }

    @Test("undoing that payment puts the quote back and leaves its number on it; paid again, it takes no second one")
    @MainActor func undoneStorePaymentKeepsItsNumber() async throws {
        try await withPerfBook(Self.storeQuoteBook()) { shop, url in
            Self.offline(shop)
            let undo = UndoManager()
            undo.groupsByEvent = false
            shop.undoManager = undo
            defer { shop.undoManager = nil }
            undo.beginUndoGrouping()
            _ = await shop.recordPayment("QUO-2026-0007", amount: 100, method: "card", paidAt: Date())
            undo.endUndoGrouping()
            let numbered = try #require(Self.filedJob(try StoreWriter.readBook(url).1))
            #expect(!Self.numberOf(numbered).isEmpty)

            undo.undo()
            var job = numbered
            for _ in 0..<500 where job["status"] != .string("quote") {
                try await Task.sleep(for: .milliseconds(20))
                job = try #require(Self.filedJob(try StoreWriter.readBook(url).1))
            }
            #expect(job["status"] == .string("quote"))
            #expect(job["paidAmount"] == .number(0))
            #expect(job["storePaidUnknown"] == .bool(true), "it waits for its payment again")
            for key in ["invoiceNumber", "issuedAt", "numberedBy"] { #expect(job[key] == numbered[key], "\(key)") }
            #expect(job["pendingNumber"] == nil)

            shop.undoManager = nil
            await shop.load(shop.source)
            _ = await shop.recordPayment("QUO-2026-0007", amount: 100, method: "card", paidAt: Date())
            let root = try StoreWriter.readBook(url).1
            let again = try #require(Self.filedJob(root))
            #expect(again["status"] == .string("pending"))
            #expect(again["invoiceNumber"] == numbered["invoiceNumber"])
            #expect(Self.nextNumber(root) == .number(13), "no second number, and no gap")
            await shop.settleLibraryWrites()
        }
    }

    /// Undo is a copy of the job from before: what the shared rule says of such a copy.
    @Test("an undone move leaves a number that came in meanwhile, from a sync or the timer")
    @MainActor func numberFromElsewhereStaysThroughUndo() throws {
        let was: [String: JSONValue] = ["id": .string("Q1"), "status": .string("quote"), "rev": .number(1)]
        var now = was
        now["status"] = .string("pending"); now["pendingNumber"] = .bool(true); now["rev"] = .number(2)
        var current = now
        current["pendingNumber"] = nil
        current["invoiceNumber"] = .string("INV-2026-0012"); current["invoiceNum"] = .string("INV-2026-0012")
        current["issuedAt"] = .string("2026-12-24T09:00:00.000Z"); current["numberedBy"] = .string("PC-2")
        var root: [String: JSONValue] = ["printLog": .array([.object(current)])]
        _ = Shop.undoing([Shop.ChangedRecord(collection: "printLog", id: "Q1", was: was, now: now)], in: &root)
        let job = try #require(Self.filedJob(root))
        #expect(job["status"] == .string("quote"))
        #expect(job["invoiceNumber"] == .string("INV-2026-0012"))
        #expect(job["issuedAt"] == current["issuedAt"])
        #expect(job["numberedBy"] == .string("PC-2"))
        #expect(job["pendingNumber"] == nil)
    }

    @Test("money on an ordinary quote is a deposit: it stays a quote and takes no number")
    @MainActor func ordinaryQuoteStays() async throws {
        try await withPerfBook(Self.storeQuoteBook(["storePaidUnknown": .null, "source": .null])) { shop, url in
            Self.offline(shop)
            _ = await shop.recordPayment("QUO-2026-0007", amount: 100, method: "card", paidAt: Date())
            let root = try StoreWriter.readBook(url).1
            let job = try #require(Self.filedJob(root))
            #expect(job["status"] == .string("quote"))
            #expect(Self.numberOf(job).isEmpty)
            #expect(Self.nextNumber(root) == .number(12))
            await shop.settleLibraryWrites()
        }
    }

    @Test("a phone's payment files it too: numbered here in a shop that doesn't sync, waiting its turn in one that does",
          arguments: [false, true])
    @MainActor func storeOrderPaidOverWifi(syncs: Bool) async throws {
        let engine = try KhaytEngine()
        let words = Words()
        await words.load("en", engine: engine)
        var root = Self.storeQuoteBook(settings: syncs ? Self.synced : [:])
        let pay: JSONValue = .object(["amount": .number(100), "method": .string("cash")])
        let out = try await Shop.applyLanOwedWrite(into: &root, engine: engine, words: words, op: "orderPayment",
                                                   args: [.string("QUO-2026-0007"), pay, Self.lanCtx("ab12")])
        #expect(out.outcome.status == 200, Comment(rawValue: "\(out.outcome.body)"))
        let job = try #require(Self.filedJob(root))
        #expect(job["status"] == .string("pending"))
        #expect(job["paidAmount"] == .number(100))
        #expect(MoveJobTests.rowValues(["a": job["paymentAudit"] ?? .null], "a").count == 1, "who took it is kept")
        #expect(Self.numberOf(job).isEmpty == syncs, "two computers must not both give one")
        #expect(job["pendingNumber"] == (syncs ? .bool(true) : nil))
        #expect(Self.nextNumber(root) == .number(syncs ? 12 : 13))
        // The phone is told what the job really got.
        let said = Shop.asObject(out.outcome.body)?["order"].flatMap { Shop.asObject($0) } ?? [:]
        #expect(said["status"] == .string("pending"))
        #expect(said["invoiceNumber"] == (syncs ? .null : job["invoiceNumber"]))
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #92 through the Shop on a book on disk (#3099 review 8): "Same" against the
/// live figure re-checked inside the write, the question asked again when the
/// figure moved, the note written with no money, its undo offered, and a
/// deleted job's question dismissed only when the job is really gone.
extension LibraryEditPerfTests {

    static func portalJob(paid: Double) -> JSONValue {
        .object(["id": .string("J1"), "project": .string("Lamp"), "status": .string("completed"),
                 "price": .number(1000), "paidAmount": .number(paid), "paymentStatus": .string("partial"),
                 "paidAt": .string("2026-11-01"), "trackingToken": .string("tok1"), "rev": .number(1)])
    }

    static func question(jobId: String = "J1", paidNow: Double?) -> PortalQuestions.Entry {
        let payment: JSONValue = .object(["status": .string("paid"), "amount": .string("300"),
                                          "ref": .string("moyasar:p1"), "at": .number(1793700000000)])
        var e = PortalQuestions.Entry(jobId: jobId, token: "tok1", key: "ref:moyasar:p1", amount: 300, currency: "SAR",
                                      day: "2026-11-03", recordedOn: "2026-11-01",
                                      item: .object(["token": .string("tok1"), "payment": payment]),
                                      askedAt: "2026-11-03T10:00:00Z")
        e.paidNow = paidNow
        e.paidNowCurrency = paidNow == nil ? nil : "SAR"
        return e
    }

    @Test("Same re-checks the agreed figure on disk; asked again when it moved; noted with no money; undo offered")
    func portalSameOnTheShop() async throws {
        var book = PerfBook.synthesize(models: 1)
        book["printLog"] = .array([Self.portalJob(paid: 600)])
        try await withPerfBook(book) { shop, url in
            let asked = Self.question(paidNow: 600)
            try PortalQuestions.save(PortalQuestions.File(entries: [asked]), beside: url)
            shop.portalQuestions = [asked]

            // Another writer moved the paid figure since the button was drawn.
            try Self.elsewhere(url) { root in Self.setField(&root, "printLog", "J1") { $0["paidAmount"] = .number(700) } }
            let first = await shop.notePortalSame(asked)
            #expect(first == shop.words.callIt("portalq.changed", ["amount": .string(Money.text(300, "SAR"))]))
            let disk1 = try #require(try Self.diskRecord(url, "printLog", "J1"))
            #expect(disk1["portalPayments"] == nil, "nothing noted against a figure that moved")
            let again = try #require(PortalQuestions.load(beside: url).entries.first)
            #expect(again.paidNow == 700, "asked again with the live figure")

            // Same against the live figure: noted, no money. While the write is
            // in flight the question is still held on disk, so a timer look (or
            // the next launch after a crash) would ask, never record.
            var heldDuringWrite: [Bool] = []
            shop.portalSameDuringWriteForTests = {
                heldDuringWrite.append(shop.portalQuestionHeld(jobId: "J1", key: "ref:moyasar:p1"))
                shop.refreshPortalQuestions()
                heldDuringWrite.append(PortalQuestions.load(beside: url).entries.count == 1)
            }
            let second = await shop.notePortalSame(again)
            shop.portalSameDuringWriteForTests = nil
            #expect(heldDuringWrite == [true, true], "the question stays held until the note is written")
            #expect(second?.contains("300") == true)
            let disk2 = try #require(try Self.diskRecord(url, "printLog", "J1"))
            #expect(disk2["paidAmount"] == .number(700), "Same never adds money")
            guard case .array(let notes)? = disk2["portalPayments"], case .object(let note)? = notes.first else {
                Issue.record("no note"); return
            }
            #expect(note["outcome"] == .string("matched") && note["byOwner"] == .bool(true))
            #expect(PortalQuestions.load(beside: url).entries.isEmpty && shop.portalQuestions.isEmpty)
            #expect(!shop.moveNotices.contains { $0.contains(shop.words.callIt("portalq.already")) })
            #expect(shop.undoablePortalDeposit("J1") == "ref:moyasar:p1", "the owner's Same can be taken back")

            // Undo of the owner's Same: the note comes off AND the question is
            // held again, so the next look asks rather than records (lib vector 6).
            await shop.undoPortalDeposit("J1", key: "ref:moyasar:p1")
            let disk3 = try #require(try Self.diskRecord(url, "printLog", "J1"))
            let left: [JSONValue] = { if case .array(let a)? = disk3["portalPayments"] { return a }; return [] }()
            #expect(!left.contains { if case .object(let o) = $0 { return o["key"] == .string("ref:moyasar:p1") }; return false })
            #expect(disk3["paidAmount"] == .number(700), "undoing a Same moves no money")
            #expect(shop.portalQuestionHeld(jobId: "J1", key: "ref:moyasar:p1"), "asked again, not recorded")
        }
    }

    @Test("A book with no jobs can still Dismiss a question whose job is gone; a book not loaded cannot")
    func portalDismissOnAnEmptyBook() async throws {
        var book = PerfBook.synthesize(models: 1)
        book["printLog"] = .array([])
        try await withPerfBook(book) { shop, url in
            let gone = Self.question(jobId: "GONE", paidNow: nil)
            try PortalQuestions.save(PortalQuestions.File(entries: [gone]), beside: url)
            shop.portalQuestions = [gone]
            #expect(shop.lastLoadReadBook)
            #expect(shop.portalQuestionJobGone(gone))
            shop.lastLoadReadBook = false   // as during a load, or after one that failed
            #expect(!shop.portalQuestionJobGone(gone))
            shop.lastLoadReadBook = true
            shop.dismissPortalQuestion(gone)
            #expect(PortalQuestions.load(beside: url).entries.isEmpty)
        }
    }

    @Test("Same is never offered against nothing paid; Dismiss only for a job gone from the book on disk")
    func portalDismissOnlyWhenGone() async throws {
        var book = PerfBook.synthesize(models: 1)
        book["printLog"] = .array([Self.portalJob(paid: 600)])
        try await withPerfBook(book) { shop, url in
            // Nothing paid: Same does nothing.
            #expect(await shop.notePortalSame(Self.question(paidNow: 0)) == nil)
            // A job that is in the book: Dismiss does nothing.
            let here = Self.question(paidNow: nil)
            try PortalQuestions.save(PortalQuestions.File(entries: [here]), beside: url)
            shop.portalQuestions = [here]
            #expect(!shop.portalQuestionJobGone(here))
            shop.dismissPortalQuestion(here)
            #expect(PortalQuestions.load(beside: url).entries.count == 1)
            // A job that is gone: dismissed, nothing recorded anywhere.
            let gone = Self.question(jobId: "GONE", paidNow: nil)
            try PortalQuestions.save(PortalQuestions.File(entries: [here, gone]), beside: url)
            shop.portalQuestions = [here, gone]
            #expect(shop.portalQuestionJobGone(gone))
            shop.dismissPortalQuestion(gone)
            #expect(PortalQuestions.load(beside: url).entries.map(\.jobId) == ["J1"])
        }
    }
}

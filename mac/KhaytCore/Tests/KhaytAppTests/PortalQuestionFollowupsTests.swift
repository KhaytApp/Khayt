import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #92, the portal question's follow-ups (#3058 review): asked again with the
/// live figure after "Same" found the job changed, "Same: it's already in the
/// {paid}" noted natively, a deleted job's question dismissed, the buttons kept
/// while a question waits, and the job read again after an abandoned write.
@Suite struct PortalQuestionFollowupsTests {

    static func entry(key: String = "ref:moyasar:p1", paidNow: Double? = nil) -> PortalQuestions.Entry {
        var e = PortalQuestions.Entry(jobId: "J1", token: "tok1", key: key, amount: 300, currency: "SAR",
                                      day: "2026-11-03", recordedOn: "2026-11-03",
                                      item: .object(["token": .string("tok1")]), askedAt: "2026-11-03T10:00:00Z")
        e.paidNow = paidNow
        return e
    }

    @Test("a questions file written before #92 still reads, with no live figure")
    func oldFileDecodes() throws {
        let old = #"{"entries":[{"jobId":"J1","token":"tok1","key":"ref:a","amount":300,"currency":"SAR","day":"2026-11-03","item":{},"askedAt":"x"}]}"#
        let file = try JSONDecoder().decode(PortalQuestions.File.self, from: Data(old.utf8))
        #expect(file.entries.count == 1 && file.entries[0].paidNow == nil)
        let again = try JSONDecoder().decode(PortalQuestions.File.self, from: JSONEncoder().encode(
            PortalQuestions.File(entries: [Self.entry(paidNow: 600)])))
        #expect(again.entries[0].paidNow == 600, "the live figure survives a save")
    }

    @Test("asked again replaces that question only, and nothing when it is gone")
    func replacing() {
        let a = Self.entry(key: "ref:a"), b = Self.entry(key: "ref:b")
        let file = PortalQuestions.File(entries: [a, b])
        var changed = b
        changed.paidNow = 600
        let next = PortalQuestions.replacing(file, changed)
        #expect(next.entries.map(\.paidNow) == [nil, 600])
        #expect(PortalQuestions.replacing(file, Self.entry(key: "ref:gone")) == file)
    }

    static var sources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
    }

    @Test("the view keeps the buttons while the question waits, and offers the live Same and the gone job's Dismiss")
    func viewWiring() throws {
        let view = try String(contentsOf: Self.sources.appending(path: "PortalQuestionViews.swift"), encoding: .utf8)
        #expect(view.contains("if let q = current {"), "the buttons follow the question, not the last answer")
        #expect(!view.contains("} else {\n                Text(Self.line(entry"), "an answer no longer hides the buttons for good")
        #expect(view.contains("shop.notePortalSame(q)") && view.contains("portalq.same_live"))
        #expect(view.contains("shop.dismissPortalQuestion(q)") && view.contains("portalq.dismiss"))
    }

    @Test("an abandoned write reads the book again before asking from it")
    func reloadAfterAbort() throws {
        let owner = try String(contentsOf: Self.sources.appending(path: "PortalOwner.swift"), encoding: .utf8)
        let reload = try #require(owner.range(of: "if holdInstead || changedSince {"))
        let ask = try #require(owner.range(of: "if let live = portalRecord(id) {"))
        #expect(reload.lowerBound < ask.lowerBound)
        #expect(owner[reload.lowerBound...].prefix(400).contains("await load(source)"))
        let q = try String(contentsOf: Self.sources.appending(path: "Shop+PortalQuestions.swift"), encoding: .utf8)
        #expect(q.contains("again.paidNow = PortalPaymentQuestion.number(live[\"paidAmount\"])"))
        #expect(q.contains("PortalPaymentQuestion.noteSame(order: order, key: entry.key"))
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// `QcFailureBook.record`: the one way a QC failure is recorded, on the Mac
/// and the iPhone. The gate first, on the book's own copy of the job, and
/// nothing written when it says no.
@Suite struct QcFailureBookRecordTests {
    static let now = Date(timeIntervalSince1970: 1_797_400_000)

    static func book(status: String = "qc", scrapped: Bool = false) -> [String: JSONValue] {
        var job: [String: JSONValue] = [
            "id": .string("J-1"), "project": .string("Cable clips"), "status": .string(status),
            "machineId": .string("M-1"), "material": .string("PLA"), "printTime": .number(3),
            "actualPrintTime": .number(2), "price": .number(164.04), "rev": .number(1),
        ]
        if scrapped { job["scrapped"] = .bool(true) }
        return [
            "printLog": .array([.object(job)]),
            "machines": .array([.object(["id": .string("M-1"), "name": .string("Prusa"),
                                         "powerDraw": .number(120), "wearRate": .number(1.5)])]),
            "inventory": .array([]),
            "wasteLog": .array([]),
            "settings": .object(["elecRate": .number(0.25), "currency": .string("SAR")]),
        ]
    }

    static func record(_ root: inout [String: JSONValue], next: QcFailureBook.Next? = nil,
                       lastEnds: [String: QcFailureBook.LastEnd] = [:],
                       attempt: KhaytEngine.EnergyReading? = nil,
                       offlineIdTag: [UInt8]? = nil, engine: KhaytEngine? = nil) async throws -> QcFailureBook.Recorded {
        try await QcFailureBook.record(
            &root, jobId: "J-1",
            failure: .init(failureType: "layer_shift", severity: "minor", reason: "lid shifted",
                           weight: 0, inspector: "Sara"),
            then: next.map { .next($0) } ?? .toPending({ _ in }),
            engine: try engine ?? KhaytEngine(), now: now, today: "2026-12-16",
            wasteId: "W-1", defaultReason: "Fail QC", lastEnds: lastEnds, attempt: attempt,
            tokens: (tracking: Array(repeating: 1, count: 16), quoteApproval: Array(repeating: 2, count: 16)),
            partIdBase: "PRT-x", offlineIdTag: offlineIdTag)
    }

    static func job(_ root: [String: JSONValue], _ id: String = "J-1") -> [String: JSONValue] {
        guard case .array(let a)? = root["printLog"] else { return [:] }
        for row in a { if case .object(let o) = row, o["id"] == .string(id) { return o } }
        return [:]
    }

    /// `test/fixtures/qc-fail-allowed-vectors.json`, shared with the desktop
    /// (test/qc-fail-allowed-vectors.test.js runs its `qcFailOrder` on it).
    static let allowedCases: [[String: JSONValue]] = {
        let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/qc-fail-allowed-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data),
              case .array(let list)? = root["cases"] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }()

    @Test("the shared vectors: check() says yes to a job in QC, and no, for the right reason, to every other")
    func sharedVectors() throws {
        #expect(Self.allowedCases.count >= 12)
        for c in Self.allowedCases {
            let name: String = { if case .string(let n)? = c["name"] { return n }; return "?" }()
            guard case .object(let order)? = c["order"] else { Issue.record("no order: \(name)"); continue }
            let said = QcFailureBook.check(order)
            if c["allowed"] == .bool(true) {
                #expect(said == nil, "\(name)")
            } else if c["refusal"] == .string("scrapped") {
                #expect(said == .scrapped, "\(name)")
            } else if c["refusal"] == .string("already_failed") {
                #expect(said == .alreadyFailed, "\(name)")
                #expect(QcFailureBook.failedThisRound(order), "\(name)")
            } else {
                let status: String = { if case .string(let s)? = order["status"] { return s }; return "" }()
                #expect(said == .notInQc(status: status), "\(name)")
            }
        }
    }

    @Test("a job that is not in QC is refused, and nothing is written", arguments: ["pending", "printing", "completed", "cancelled", ""])
    func notInQc(_ status: String) async throws {
        var root = Self.book(status: status)
        let before = root
        await #expect(throws: QcFailureBook.Refusal.notInQc(status: status)) {
            _ = try await Self.record(&root)
        }
        #expect(root == before)
    }

    @Test("a job already scrapped is refused, and nothing is written")
    func scrapped() async throws {
        var root = Self.book(scrapped: true)
        let before = root
        await #expect(throws: QcFailureBook.Refusal.scrapped) { _ = try await Self.record(&root) }
        #expect(root == before)
    }

    @Test("a job whose failure at THIS inspection is recorded is refused, and nothing is written: no second waste row")
    func alreadyFailed() async throws {
        var root = Self.book()
        _ = try await Self.record(&root)
        // As an older build left it: failed (at `now`, 05:53 UTC), not
        // scrapped, still in QC since 05:00, the move back never written.
        guard case .array(var orders)? = root["printLog"], case .object(var job)? = orders.first else {
            Issue.record("no job"); return
        }
        job["statusHistory"] = .array([.object(["status": .string("qc"), "at": .string("2026-12-16T05:00:00.000Z")])])
        orders[0] = .object(job); root["printLog"] = .array(orders)
        #expect(Self.job(root)["status"] == .string("qc"))
        let before = root
        await #expect(throws: QcFailureBook.Refusal.alreadyFailed) { _ = try await Self.record(&root) }
        #expect(root == before)
    }

    @Test("QC reprints off: the webhook's copy is read BEFORE the move, so it says qc as the desktop's does")
    func webhookCopyBeforeMove() async throws {
        var root = Self.book()
        let made = try await QcFailureBook.record(
            &root, jobId: "J-1",
            failure: .init(failureType: "layer_shift", severity: "major", reason: "x", weight: 0, inspector: nil),
            then: .toPending({ root in
                guard case .array(var orders)? = root["printLog"], case .object(var job)? = orders.first else { return }
                job["status"] = .string("pending"); orders[0] = .object(job); root["printLog"] = .array(orders)
            }),
            engine: try KhaytEngine(), now: Self.now, today: "2026-12-16", wasteId: "W-1", defaultReason: "Fail QC",
            tokens: (tracking: Array(repeating: 1, count: 16), quoteApproval: Array(repeating: 2, count: 16)),
            partIdBase: "PRT-x")
        #expect(Self.job(root)["status"] == .string("pending"), "the move ran")
        guard case .object(let sent)? = made.failed else { Issue.record("no webhook copy"); return }
        #expect(sent["status"] == .string("qc"))
        #expect(sent["qcStatus"] == .string("fail"))
    }

    @Test("a job not in the book is gone")
    func gone() async throws {
        var root = Self.book()
        root["printLog"] = .array([])
        await #expect(throws: QcFailureBook.Refusal.gone) { _ = try await Self.record(&root) }
    }

    @Test("a job in QC: the failure, the defect and a costed waste row, in one write")
    func records() async throws {
        var root = Self.book()
        let made = try await Self.record(&root)
        let job = Self.job(root)
        #expect(job["qcStatus"] == .string("fail"))
        #expect(job["inspector"] == .string("Sara"))
        guard case .array(let defects)? = job["defects"], case .object(let d)? = defects.first else {
            Issue.record("no defect"); return
        }
        #expect(d["severity"] == .string("minor"), "the sheet's severity reaches the defect")
        guard case .array(let waste)? = root["wasteLog"], case .object(let w)? = waste.first else {
            Issue.record("no waste row"); return
        }
        #expect(w["id"] == .string("W-1"))
        #expect(w["costMachine"] == .number(3), "2 h of the job's own time × 1.5")
        #expect(made.reprintId == nil)
        #expect(made.usedAttempt == false)
        #expect(made.changes.contains(.created(collection: "wasteLog", id: "W-1")))
    }

    @Test("the finish seam counts only when the last print on the machine was THIS job's")
    func lastEndIsThisJobs() async throws {
        var mine = Self.book()
        _ = try await Self.record(&mine, lastEnds: ["M-1": .init(orderId: "J-1", end: .init(durationS: 3 * 3600, progress: 100))])
        guard case .array(let a)? = mine["wasteLog"], case .object(let w)? = a.first else { return }
        #expect(w["costMachine"] == .number(4.5), "the printer's 3 h")

        var other = Self.book()
        _ = try await Self.record(&other, lastEnds: ["M-1": .init(orderId: "J-OTHER", end: .init(durationS: 3 * 3600, progress: 100))])
        guard case .array(let b)? = other["wasteLog"], case .object(let x)? = b.first else { return }
        #expect(x["costMachine"] == .number(3), "another job's print: the job's own 2 h")
    }

    @Test("a kept meter attempt is used, and said to be spent")
    func attemptUsed() async throws {
        var root = Self.book()
        let reading = KhaytEngine.EnergyReading(wh: 310, coveredS: 3300, spanS: 3400, coverage: 0.97, samples: 55, gaps: 1)
        let made = try await Self.record(&root, attempt: reading)
        #expect(made.usedAttempt)
    }

    @Test("reprint: the failed job is scrapped and a linked job made, in the same write")
    func reprint() async throws {
        var root = Self.book()
        let made = try await Self.record(&root, next: .reprint(cost: "shop"))
        #expect(Self.job(root)["scrapped"] == .bool(true))
        let id = try #require(made.reprintId)
        #expect(Self.job(root, id)["reprintOf"] == .string("J-1"))

        // And a scrapped job cannot fail again.
        await #expect(throws: QcFailureBook.Refusal.scrapped) { _ = try await Self.record(&root) }
    }

    @Test("a billable reprint nobody can price: the failure is saved whole, only the reprint waits, with the part named")
    func reprintWaits() async throws {
        let engine = try KhaytEngine()
        _ = try await engine.madeUpReprintRefusal()
        var root = Self.book()
        let settings = root["settings"]
        let made = try await Self.record(&root, next: .reprint(cost: "billable"), engine: engine)
        #expect(made.reprintId == nil && made.reprintUncosted == ["Hook"])
        let job = Self.job(root)
        #expect(job["scrapped"] == .bool(true) && job["qcStatus"] == .string("fail") && job["reprintedInto"] == nil)
        guard case .array(let waste)? = root["wasteLog"], case .array(let log)? = root["printLog"] else { Issue.record("no book"); return }
        #expect(waste.count == 1 && log.count == 1 && root["settings"] == settings, "nothing made, linked or numbered")
        let asked = try await engine.reprintUncosted(.object(job), settings: [:], inventory: [], consumables: [])
        #expect(asked == ["Hook"])

        // One the shop pays for is made, as ever.
        var free = Self.book()
        let given = try await Self.record(&free, next: .reprint(cost: "shop"), engine: engine)
        #expect(given.reprintId != nil && given.reprintUncosted.isEmpty)
    }

    /// The iPhone's reprint (`offlineIdTag`): the phone's copy of the settings
    /// travels no outbox, so a number taken from it would be handed out again
    /// by the Mac — a duplicated tax invoice number. No number, no counter
    /// moved, and the counter-free id the phone's offline jobs always had.
    @Test("a reprint made offline takes no invoice number and moves no counter")
    func reprintOffline() async throws {
        var mac = Self.book()
        let onMac = try #require(try await Self.record(&mac, next: .reprint(cost: "shop")).reprintId)
        #expect(Self.job(mac, onMac)["jobNumber"] != nil, "the Mac numbers it")

        var phone = Self.book()
        let settingsBefore = phone["settings"]
        let made = try await Self.record(&phone, next: .reprint(cost: "shop"), offlineIdTag: [0xab, 0xcd])
        let id = try #require(made.reprintId)
        #expect(phone["settings"] == settingsBefore, "no counter moved")
        #expect(Self.job(phone, id)["jobNumber"] == nil, "no number taken")
        #expect(id.hasSuffix("-abcd"), "the counter-free offline id: \(id)")
        #expect(Self.job(phone, id)["reprintOf"] == .string("J-1"))
    }
}

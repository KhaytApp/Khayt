import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A QC failure with QC reprints off is ONE write: the failure and the move
/// back to Pending land together, or nothing does (Fable on #3421). As two
/// writes, a move the gate refused (a hard WIP limit) left the job in QC,
/// failed and not scrapped; it could fail again, and every retry logged
/// another waste row and took the filament off the shelf once more.
@MainActor
struct QcFailOneWriteTests {

    /// J1 in QC, J2 already Pending; a spool of PLA.
    static func book(pendingLimit: Int? = nil) -> [String: JSONValue] {
        var settings: [String: JSONValue] = ["autoDeduct": .bool(true)]
        if let pendingLimit {
            settings["wipLimits"] = .object(["pending": .number(Double(pendingLimit))])
            settings["wipEnforceHardLimit"] = .bool(true)
        }
        return [
            "printLog": .array([
                .object(["id": .string("J1"), "project": .string("Bracket"), "status": .string("qc"),
                         "material": .string("PLA"), "price": .number(400), "rev": .number(2),
                         "parts": .array([.object(["filamentId": .string("S1"), "printWeight": .number(200),
                                                   "qty": .number(1), "baseCost": .number(30)])])]),
                .object(["id": .string("J2"), "project": .string("Lamp"), "status": .string("pending"),
                         "material": .string("PLA"), "price": .number(90), "rev": .number(1)]),
            ]),
            "inventory": .array([.object(["id": .string("S1"), "material": .string("PLA"),
                                          "weight": .number(1000), "cost": .number(90), "rev": .number(4)])]),
            "consumables": .array([]), "machines": .array([]), "clients": .array([]),
            "wasteLog": .array([]),
            "settings": .object(settings),
        ]
    }

    static func fail(_ url: URL, engine: KhaytEngine) async throws {
        let words = Words()
        try await StoreWriter.update(storeURL: url, owns: { true }, whoHasIt: { nil }) { root in
            _ = try await Shop.recordQcFailure(
                in: &root, id: "J1",
                failure: .init(failureType: "warping", severity: "major", reason: "Lifted", weight: 80, inspector: nil),
                next: nil, engine: engine, words: words, actor: nil, lastEnds: [:], attempt: nil)
        }
    }

    @Test("a move back to Pending the gate refuses writes nothing: not the failure, not the waste, not the shelf")
    func refusedMoveWritesNothing() async throws {
        let engine = try KhaytEngine()
        let url = try MoveJobOnDiskTests.freshCopy(Self.book(pendingLimit: 1))
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let before = try Data(contentsOf: url)

        await #expect(throws: Shop.MoveRefused.self) { try await Self.fail(url, engine: engine) }
        #expect(try Data(contentsOf: url) == before, "the book is byte for byte as it was")

        // And so a second try is no second waste row: still nothing.
        await #expect(throws: Shop.MoveRefused.self) { try await Self.fail(url, engine: engine) }
        let after = try MoveJobOnDiskTests.read(url)
        #expect(Shop.rows(after, "wasteLog").isEmpty)
        #expect(MoveJobTests.number(MoveJobTests.row(after, "inventory", "S1")?["weight"]) == 1000)
    }

    @Test("allowed, the failure and the move land in one write, and one Undo takes back both")
    func oneWriteOneUndo() async throws {
        let engine = try KhaytEngine()
        var root = Self.book()
        let asFound = root
        let wrote = try await Shop.recordQcFailure(
            in: &root, id: "J1",
            failure: .init(failureType: "warping", severity: "major", reason: "Lifted", weight: 80, inspector: nil),
            next: nil, engine: engine, words: Words(), actor: nil, lastEnds: [:], attempt: nil)
        #expect(wrote.moved != nil)
        let job = try #require(MoveJobTests.row(root, "printLog", "J1"))
        #expect(job["status"] == .string("pending"))
        #expect(job["qcStatus"] == .string("fail"))
        #expect(Shop.rows(root, "wasteLog").count == 1)
        #expect(MoveJobTests.number(MoveJobTests.row(root, "inventory", "S1")?["weight"]) == 920)

        _ = Shop.undoing(wrote.undo, in: &root)
        let back = try #require(MoveJobTests.row(root, "printLog", "J1"))
        #expect(back["status"] == .string("qc"), "back in QC, not left in Pending")
        #expect(back["qcStatus"] == MoveJobTests.row(asFound, "printLog", "J1")?["qcStatus"])
        #expect(Shop.rows(root, "wasteLog").isEmpty)
        #expect(MoveJobTests.number(MoveJobTests.row(root, "inventory", "S1")?["weight"]) == 1000)
    }

    @Test("a scrapped job is told it was scrapped, not that it left inspection")
    func scrappedSentence() {
        #expect(Shop.qcFailRefusalKey(.scrapped) == "mac.qc_fail_scrapped")
        #expect(Shop.qcFailRefusalKey(.notInQc(status: "pending")) == "mac.qc_fail_not_in_qc")
        #expect(Shop.qcFailRefusalKey(.gone) == "mac.move_gone")
        #expect(Shop.qcFailRefusalKey(.alreadyFailed) == "mac.qc_fail_already_failed")
    }

    @Test("the already-failed sentence is said in every language")
    func alreadyFailedWords() async throws {
        let engine = OperatorLockTests.sharedEngine
        for lang in Words.supported.sorted() {
            let w = Words()
            await w.load(lang, engine: engine)
            #expect(w.callIt("mac.qc_fail_already_failed") != "mac.qc_fail_already_failed", "\(lang)")
        }
    }

    static func order(_ fields: String) throws -> Order {
        try JSONDecoder().decode(Order.self, from: Data(#"{"id":"J1","project":"Bracket",\#(fields)}"#.utf8))
    }

    @Test("a job left in QC with its failure at THIS inspection recorded is told apart from one failed in an earlier round")
    func failedThisRound() throws {
        let history = #""statusHistory":[{"status":"qc","at":"2026-12-16T05:00:00.000Z"}]"#
        #expect(try Self.order(#""status":"qc","qcStatus":"fail","qcFailedAt":"2026-12-16T06:00:00.000Z",\#(history)"#).failedQcThisRound)
        #expect(try !Self.order(#""status":"qc","qcStatus":"fail","qcFailedAt":"2026-12-15T06:00:00.000Z",\#(history)"#).failedQcThisRound,
                "failed in an earlier round: this inspection may still fail it")
        #expect(try !Self.order(#""status":"qc","qcStatus":"fail","qcFailedAt":"2026-12-16T06:00:00.000Z""#).failedQcThisRound,
                "no history entry: not counted (the shared vectors' answer)")
        #expect(try !Self.order(#""status":"pending","qcStatus":"fail","qcFailedAt":"2026-12-16T06:00:00.000Z",\#(history)"#).failedQcThisRound)
        #expect(try !Self.order(#""status":"qc","statusHistory":"not a list""#).failedQcThisRound, "a stray value reads as not failed")
    }

    @Test("the move gate lets such a job leave QC as a plain move: the fail sheet is not opened to book it twice")
    func moveGateReadsIt() throws {
        let jobs = try LockRound3Tests.source("Shop+Jobs.swift")
        #expect(jobs.contains("if Stage.of(job) == .qc, !job.failedQcThisRound { return { self.pendingQcFail = subject } }"))
    }
}

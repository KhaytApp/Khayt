import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A backup put back in a shop that syncs (Dev Hub's question, Dec 25): the sync after it must not
/// delete a job made since the backup, and what the restore brought back must stay.
extension SendMergesFirstTests {

    @Test("after a restore, the sync deletes no newer job, and what was put back stays",
          arguments: [Cloud.Chain.open, .full], [true, false])
    func restoreThenSync(chain: Cloud.Chain, seenHere: Bool) async throws {
        try await Self.bench { b in
            let backup = FileManager.default.temporaryDirectory.appending(path: "restore-\(UUID().uuidString).json")
            try JSONEncoder().encode(await b.book).write(to: backup)
            defer { try? FileManager.default.removeItem(at: backup) }

            // Since the backup, another computer took a new job, deleted one and changed another.
            let a = try await b.other()
            guard case .array(var log)? = a.book["printLog"], case .object(var new)? = log.first else {
                Issue.record("no jobs"); return
            }
            new["id"] = .string("NEW-1"); new["project"] = .string("Made since"); new["invoiceNumber"] = .string("INV-2026-0044"); new["rev"] = .number(1)
            log.append(.object(new))
            a.book["printLog"] = .array(log)
            a.edit("INV-2026-0042", Self.late, Self.note("changed since"))
            a.delete("INV-2026-0043")
            let old = Self.job(await b.book, "INV-2026-0043")["project"]
            try await a.send()
            if seenHere {
                let said = await b.sync()
                #expect(said == nil)
                let has = Self.job(await b.book, "NEW-1").isEmpty
                #expect(!has, "this Mac held the new job before the restore")
            }

            _ = try await Restore.restore(backup: backup, for: .shipped, engine: b.engine)
            await b.shop.load(b.shop.source)
            b.cloud.state = chain
            let said = await b.sync()
            #expect(said == nil)

            func check(_ where_: Comment, _ book: Book, notes: String = "") {
                let jobs = Self.rows(book)
                #expect(jobs.contains { $0["id"] == .string("NEW-1") }, where_)
                #expect(jobs.filter { $0["project"] == old }.count == 1, where_)
                #expect(Self.job(book)["notes"] == .string(notes), where_)
                #expect(!BookRecords.tombstoneKeys(book).contains("printLog:NEW-1"), where_)
            }
            check("this Mac's book", await b.book)
            b.cloud.state = .open
            check("the cloud's book", try await b.cloud.book(b.engine))
            try await a.pull()
            check("the other computer", a.book)
            // And once more, now that nothing holds the restore any longer.
            try await b.edit("later")
            _ = await b.sync()
            check("this Mac after another sync", await b.book, notes: "later")
        }
    }
}

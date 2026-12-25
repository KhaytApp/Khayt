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
            var said = await b.sync()
            #expect(said == nil)
            if !seenHere {
                // Restored before this Mac had heard of the changes: the backup put nothing back, so they arrive now.
                let jobs = Self.rows(await b.book), notes = Self.job(await b.book)["notes"]
                #expect(jobs.contains { $0["id"] == .string("NEW-1") })
                #expect(!jobs.contains { $0["project"] == old })
                #expect(notes == .string("changed since"))
                // Put back once more, now that they are here: it holds.
                b.cloud.state = .open
                _ = try await Restore.restore(backup: backup, for: .shipped, engine: b.engine)
                await b.shop.load(b.shop.source)
                b.cloud.state = chain
                said = await b.sync()
                #expect(said == nil)
            }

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

    /// "Clear all records" on another computer: every job's delete travels. A Mac that puts back a backup from
    /// before brings them all back, under new ids, with their own numbers and the links that name them.
    @Test("forty jobs cleared on another computer, a backup put back here: all forty come back everywhere",
          arguments: [Cloud.Chain.open, .full], [true, false])
    func clearedThenRestored(chain: Cloud.Chain, seenHere: Bool) async throws {
        let jobs: [JSONValue] = (100..<140).map { n in
            .object(["id": .string("INV-2026-0\(n)"), "invoiceNumber": .string("INV-2026-0\(n)"), "project": .string("Job \(n)"),
                     "status": .string("completed"), "timestamp": .string(Self.made), "updatedAt": .string(Self.made), "rev": .number(5),
                     "price": .number(100), "paidAmount": .number(100), "paymentStatus": .string("paid"),
                     "trackingToken": .string("tok-\(n)"), "notes": .string("")])
        }
        try await Self.bench({ book in
            book["expenses"] = .array([.object(["id": .string("EXP-link"), "rev": .number(1), "updatedAt": .string(Self.made),
                                                "amount": .number(5), "orderId": .string("INV-2026-0100")])])
        }, adding: jobs) { b in
            let backup = FileManager.default.temporaryDirectory.appending(path: "cleared-\(UUID().uuidString).json")
            try JSONEncoder().encode(await b.book).write(to: backup)
            defer { try? FileManager.default.removeItem(at: backup) }
            let before = Self.rows(await b.book)

            let a = try await b.other()
            a.book["tombstones"] = .array(Self.rows(a.book).map { row in
                .object(["collection": .string("printLog"), "id": row["id"] ?? .null, "rev": row["rev"] ?? .null,
                         "deletedAt": .string("2099-01-01T00:00:00.000Z")])
            })
            a.book["printLog"] = .array([])
            try await a.send()
            if seenHere {
                let said = await b.sync()
                #expect(said == nil)
                let left = Self.rows(await b.book).count
                #expect(left == 0, "the clear reached this Mac")
            }

            _ = try await Restore.restore(backup: backup, for: .shipped, engine: b.engine)
            await b.shop.load(b.shop.source)
            b.cloud.state = chain
            var said = await b.sync()
            #expect(said == nil)
            if !seenHere {
                // Restored before the clear had reached this Mac: it still arrives, and the jobs go.
                let left = Self.rows(await b.book).count
                #expect(left == 0)
                // The same backup once more brings them all back.
                b.cloud.state = .open
                _ = try await Restore.restore(backup: backup, for: .shipped, engine: b.engine)
                await b.shop.load(b.shop.source)
                b.cloud.state = chain
                said = await b.sync()
                #expect(said == nil)
            }

            func check(_ where_: Comment, _ book: Book) {
                let now = Self.rows(book)
                #expect(now.count == before.count, where_)
                for field in ["invoiceNumber", "project", "trackingToken", "paidAmount", "status"] {
                    let had = before.map { "\($0[field] ?? .null)" }.sorted(), has = now.map { "\($0[field] ?? .null)" }.sorted()
                    #expect(had == has, "\(where_): \(field)")
                }
                let old = Set(before.map { "\($0["id"] ?? .null)" })
                #expect(now.allSatisfy { !old.contains("\($0["id"] ?? .null)") }, "\(where_): each has a new id")
                let hundred = now.first { $0["project"] == .string("Job 100") }?["id"]
                var linked: JSONValue?
                if case .array(let rows)? = book["expenses"] {
                    for case .object(let e) in rows where e["id"] == .string("EXP-link") { linked = e["orderId"] }
                }
                #expect(linked != nil && linked == hundred, "\(where_): the expense follows its job")
            }
            check("this Mac's book", await b.book)
            b.cloud.state = .open
            check("the cloud's book", try await b.cloud.book(b.engine))
            try await a.pull()
            check("the computer that cleared them", a.book)
            _ = await b.sync()
            check("this Mac after another sync", await b.book)
        }
    }
}

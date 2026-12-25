import Foundation
import KhaytCore

/// A CUSTOMER ERASED SINCE THE BACKUP STAYS ERASED (Dec 25 2026).
///
/// A backup from before an erase holds the person's name, phone and address, on their record, on their jobs and
/// on their requests. A restore brought all of it back, here and on every device, because an erase leaves the same
/// tombstone as a plain delete. What tells them apart is the mark an erase leaves on the customer's jobs
/// (`clientErasedAt`), so the erase is made again on the backup before anything of it is written.
enum RestoreErased {

    /// What the book says of the customers it no longer has.
    struct Found: Equatable {
        /// Erased: made again on the backup. `full` is false for one only taken off their jobs.
        var erased: [(id: String, full: Bool)] = []
        /// Deleted, with no job to say whether they had asked to be erased: they come back.
        var unmarked: [String] = []
        static func == (a: Found, b: Found) -> Bool {
            a.unmarked == b.unmarked && a.erased.map(\.id) == b.erased.map(\.id) && a.erased.map(\.full) == b.erased.map(\.full)
        }
    }

    static func look(backup: [String: JSONValue], book: [String: JSONValue], engine: KhaytEngine) async throws -> Found {
        var out = Found()
        let gone = BookRecords.tombstoneKeys(book), here = BookRecords.keys(book)
        let jobsNow = BookRecords.index(book), held = BookRecords.keys(backup)
        for row in Shop.rows(backup, "clients") {
            guard let id = Shop.recordId(row), gone.contains("clients:" + id), !here.contains("clients:" + id) else { continue }
            // Put back already, by Undo or a restore: not erased, and not coming back either.
            let back = StoreWriter.revivedId(id, in: "clients") { gone.contains("clients:" + $0) }
            if here.contains("clients:" + back) { continue }
            var marked = false, unlinkedOnly = false
            var asOpen: [JSONValue] = []
            for case .object(let old) in Shop.rows(backup, "printLog") where old["clientId"] == .string(id) {
                guard case .string(let jobId)? = old["id"], let now = RestoreGuard.sameJob(old, id: jobId, in: jobsNow, dead: gone, others: held),
                      case .string(let at)? = now["clientErasedAt"], !at.isEmpty else { continue }
                marked = true
                // Another customer was chosen since: this job says nothing about how the first one went.
                if case .string(let next)? = now["clientId"], !next.isEmpty { continue }
                if !(Shop.plainString(now["client"]) ?? "").isEmpty {
                    var linked = now
                    linked["clientId"] = .string(id)
                    asOpen.append(.object(linked))
                }
            }
            guard marked else { out.unmarked.append(id); continue }
            // A name a full erase would have taken is still there: they were only taken off the jobs.
            if !asOpen.isEmpty {
                let plan = try await engine.planClientErasure(
                    clientId: id, collections: ["clients": .array([row]), "printLog": .array(asOpen)], full: true)
                unlinkedOnly = !plan.blankNameOrderIds.isEmpty
            }
            out.erased.append((id, !unlinkedOnly))
        }
        return out
    }

    /// The erases made again on the backup, each job keeping the day it was marked.
    static func apply(to backup: inout [String: JSONValue], book: [String: JSONValue], engine: KhaytEngine) async throws {
        let found = try await look(backup: backup, book: book, engine: engine)
        guard !found.erased.isEmpty else { return }
        let jobsNow = BookRecords.index(book), gone = BookRecords.tombstoneKeys(book), held = BookRecords.keys(backup)
        for person in found.erased {
            guard let done = try await Shop.applyCustomerErase(to: &backup, clientId: person.id, full: person.full,
                                                               engine: engine) else { continue }
            let theirs = Set(done.jobs.map(\.id))
            backup["printLog"] = .array(Shop.rows(backup, "printLog").map { row in
                guard case .object(var o) = row, case .string(let id)? = o["id"], theirs.contains(id),
                      let at = RestoreGuard.sameJob(o, id: id, in: jobsNow, dead: gone, others: held)?["clientErasedAt"], at != .null else { return row }
                o["clientErasedAt"] = at
                return .object(o)
            })
        }
    }
}

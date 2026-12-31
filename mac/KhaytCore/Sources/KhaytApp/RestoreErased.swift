import Foundation
import KhaytCore

/// A CUSTOMER ERASED SINCE THE BACKUP STAYS ERASED (Dec 25 2026).
///
/// A backup from before an erase holds the person's name, phone and address, on their record, on their jobs and
/// on their requests. A restore brought all of it back, here and on every device, because an erase leaves the same
/// tombstone as a plain delete. What tells them apart is the mark on that tombstone (`ErasedMark`), and for an erase
/// made before there was one the mark on the customer's jobs (`clientErasedAt`). So the erase is made again on the
/// backup before anything of it is written, and against the cloud once it can be asked (`heard`).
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
        let jobsNow = BookRecords.index(book), held = BookRecords.keys(backup), marks = ErasedMark.marks(book)
        for row in Shop.rows(backup, "clients") {
            guard let id = Shop.recordId(row), gone.contains("clients:" + id), !here.contains("clients:" + id) else { continue }
            // Put back already, by Undo or a restore: not erased, and not coming back either.
            var last = id
            let back = StoreWriter.revivedId(id, in: "clients") { next in
                guard gone.contains("clients:" + next) else { return false }
                last = next
                return true
            }
            if here.contains("clients:" + back) { continue }
            // How they last went, whatever became of their jobs since.
            if let mark = marks[last] { out.erased.append((id, mark.full)); continue }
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
                                                               marking: false, engine: engine) else { continue }
            let theirs = Set(done.jobs.map(\.id))
            backup["printLog"] = .array(Shop.rows(backup, "printLog").map { row in
                guard case .object(var o) = row, case .string(let id)? = o["id"], theirs.contains(id),
                      let at = RestoreGuard.sameJob(o, id: id, in: jobsNow, dead: gone, others: held)?["clientErasedAt"], at != .null else { return row }
                o["clientErasedAt"] = at
                return .object(o)
            })
        }
    }

    /// AN ERASE THIS MAC HAD NOT HEARD OF WHEN IT RESTORED (Dec 25 2026). With the cloud away the shop may go on, and
    /// a customer erased on another computer came back over it: the restore wins against the cloud's copies, the
    /// blanked ones too. So it is made on the restored book first, and wins with that.
    static func heard(from cloud: [String: JSONValue], into book: inout [String: JSONValue],
                      engine: KhaytEngine, now: Date = Date()) async throws {
        let before = BookRecords.index(book)
        let erased = Set(try await look(backup: book, book: cloud, engine: engine).erased.map(\.id))
        guard !erased.isEmpty else { return }
        try await apply(to: &book, book: cloud, engine: engine)
        // Where the cloud's copy still names them, a job another device took for them since, this one goes up.
        let theirs = BookRecords.index(cloud), at = StoreWriter.iso(now)
        for (collection, link) in [("printLog", "clientId"), ("giftCards", "issuedTo")] {
            let rows = Shop.rows(book, collection)
            guard !rows.isEmpty else { continue }
            book[collection] = .array(rows.map { row in
                guard case .object(var o) = row, case .string(let id)? = o["id"], let was = before[collection + ":" + id],
                      BookRecords.content(was) != BookRecords.content(o), let them = theirs[collection + ":" + id],
                      case .string(let who)? = them[link], erased.contains(who),
                      BookRecords.rev(them) >= BookRecords.rev(o) else { return row }
                o["rev"] = .number(BookRecords.rev(them) + 1)
                o["updatedAt"] = .string(at)
                return .object(o)
            })
        }
    }

    /// The customers who come back because nothing says whether they were erased, by name: at most five.
    @MainActor static func names(_ ids: [String], in backup: [String: JSONValue], words: Words) -> String {
        let wanted = Set(ids), arabic = words.language == "ar"
        let all = Shop.rows(backup, "clients").compactMap { row -> String? in
            guard case .object(let o) = row, case .string(let id)? = o["id"], wanted.contains(id) else { return nil }
            let names = ["nameEn", "nameAr", "phone", "email"].map {
                (Shop.plainString(o[$0]) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            }
            let name = (arabic ? [names[1], names[0], names[2], names[3]] : names).first { !$0.isEmpty }
            return Figure.isolated(name ?? id)
        }
        let comma = arabic ? "، " : ["ja", "zh"].contains(words.language) ? "、" : ", "
        let list = all.prefix(5).joined(separator: comma)
        guard all.count > 5 else { return list }
        return words.callIt("mac.sync_and_more", ["list": .string(list), "n": .string(words.numeral(all.count - 5))])
    }
}

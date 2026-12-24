import KhaytCore

/// The customer's page of a published job, after an edit made on this phone.
///
/// ── WHY ──────────────────────────────────────────────────────────────────
///
/// A computer publishes the page; the phone never does. Over the shop's Wi-Fi
/// the computer sees the edit arrive and publishes. Through Khayt Cloud nothing
/// told it: a payment recorded on the phone left the customer's page asking for
/// the balance (found Dec 24). So the job says, in the same write as the edit,
/// that its page is owed one (`portalRepublishOwed`), and the computer that
/// takes the edit publishes it and removes the mark (`portal-refresh.js`). The
/// other `portalRepublish*` fields are the computer's own count of tries.
///
/// ── WHICH EDITS ──────────────────────────────────────────────────────────
///
/// Every one but to the fields the page never shows. Marking one too many
/// publishes the same page again; missing one asks a customer for money they
/// have paid. `CompanionBook.storeUpdate` asks here for every person's edit, so
/// a new one cannot forget to.
enum PortalMark {
    /// The shop's own notes, its machine and order of work, and what stamps a
    /// record. The desktop checked these against the page it builds (Dec 24).
    static let unseen: Set<String> = ["notes", "internalNotes", "machine", "machineId", "priority", "rev", "updatedAt"]

    static func owes(_ edit: BookEdit) -> Bool {
        switch edit.kind {
        case .sampleShop, .invoiceQr: return false
        // Put back exactly as it was: the computer never had the void, so its page never moved.
        case .voidUndone: return false
        default: return true
        }
    }

    static func published(_ order: [String: JSONValue]) -> Bool {
        guard order["cloudPublished"] == .bool(true), case .string(let token)? = order["trackingToken"] else { return false }
        return !token.isEmpty
    }

    static func moved(from before: [String: JSONValue], to after: [String: JSONValue]) -> Bool {
        guard published(after), before != after else { return false }
        return Set(before.keys).union(after.keys).contains { !unseen.contains($0) && before[$0] != after[$0] }
    }

    /// The job as it is written after an edit: with the mark when its page is owed.
    static func marked(_ job: [String: JSONValue], from before: [String: JSONValue]) -> [String: JSONValue] {
        moved(from: before, to: job) ? job.merging(["portalRepublishOwed": .bool(true)]) { $1 } : job
    }

    /// Mark the published jobs that differ between the two books.
    static func mark(from before: [String: JSONValue], to after: inout [String: JSONValue]) {
        guard case .array(let was)? = before["printLog"], case .array(var rows)? = after["printLog"], was != rows else { return }
        var old: [String: [String: JSONValue]] = [:]
        for case .object(let o) in was where published(o) { if case .string(let id)? = o["id"] { old[id] = o } }
        guard !old.isEmpty else { return }
        for (i, row) in rows.enumerated() {
            guard case .object(let o) = row, case .string(let id)? = o["id"], let b = old[id] else { continue }
            rows[i] = .object(marked(o, from: b))
        }
        after["printLog"] = .array(rows)
    }
}

import Foundation
import KhaytCore

/// "Import once" on this Mac: the steps `ImportOnce.apply` runs, as THIS Mac's
/// own write path makes each change, inside the one write the owner's Apply
/// makes. Nothing here is a new rule; each step is the path the Mac already
/// uses for that change:
///
///   a job's fields       `jobSaved` — the job sheet's `applyJobEdit` (a bill
///                        below what was paid, a job whose invoice has left
///                        the shop: refused, never capped)
///   a job's stage        `applyLanRestWrite` "orderPatch" — the Mac's REAL
///                        move: `applyMove` inside the write (the filament and
///                        packaging off the shelf ONCE, the invoice number a
///                        quote earns, the log), then the rule for the reply
///   anything else REST   `applyLanRest` — the shared rule alone (`orderPayment`
///                        adds to the live total; `orderImport`,
///                        `inventoryCreate`, `waitingListPatch`). A payment's
///                        receipt and webhooks are NOT built here: an import
///                        sends no customer message, and the host decides
///                        webhooks from the owner's "Also notify" (PR 2)
///   a removal            `applyJobDeletes` / `applyCustomerDeletes`
///
/// What each step owes after the write commits travels as `ImportOwed`, per
/// key; `ImportOnce.apply` drops a key's owed with the key when it is put back.
extension Shop {

    /// What one import step owes once the write commits.
    struct ImportOwed: Sendable {
        let op: String
        let jobId: String?
        /// A status move: what `applyMove` did (its deductions, its log, its sends).
        let move: LanRestMove?
        /// A payment: its id, for the accounting push and the portal balance.
        let paymentId: String?
    }

    nonisolated static func importSteps(engine: KhaytEngine, words: Words) -> ImportOnce.Steps<ImportOwed> {
        ImportOnce.Steps<ImportOwed>(
            jobEdit: { root, id, fields, ctx in
                var list = rows(root, "printLog")
                guard let at = list.firstIndex(where: { recordId($0) == id }) else { return .init(ok: false, code: "gone") }
                var save = JobSave()
                save.fields = fields
                do {
                    let after = try await jobSaved(list[at], save, clients: rows(root, "clients"), settings: settings(root),
                                                   engine: engine, refusals: await jobSaveRefusalWords(words),
                                                   now: Date(timeIntervalSince1970: ctx.now / 1000))
                    guard after != list[at] else { return .init(ok: true, root: root, changed: false) }
                    list[at] = after
                    var out = root
                    out["printLog"] = .array(list)
                    return .init(ok: true, root: out)
                } catch let refused as MoveRefused {
                    return .init(ok: false, code: refused.code ?? "refused")
                }
            },
            rest: { op, root, args in
                var book = root
                let jobId: String? = { if case .string(let s)? = args.first { return s }; return nil }()
                if op == "orderPatch", let body = args.dropFirst().first, case .object(let b) = body, b["status"] != nil {
                    // The Mac's real move, as a phone's status over the LAN is made.
                    let done = try await applyLanRestWrite(into: &book, engine: engine, words: words, op: op, args: args)
                    guard done.outcome.status == 200 || done.outcome.status == 201 else {
                        return .init(ok: false, code: code(done.outcome.body) ?? "move_refused")
                    }
                    return .init(ok: true, root: book,
                                 effects: [ImportOwed(op: op, jobId: jobId, move: done.move, paymentId: nil)])
                }
                let out = try await applyLanRest(into: &book, engine: engine, op: op, args: args)
                guard out.status == 200 || out.status == 201 else {
                    return .init(ok: false, code: code(out.body) ?? "\(op)_refused")
                }
                var paymentId: String?
                if op == "orderPayment", case .object(let b) = out.body, case .string(let p)? = b["paymentId"] { paymentId = p }
                return .init(ok: true, root: book,
                             effects: [ImportOwed(op: op, jobId: jobId, move: nil, paymentId: paymentId)])
            },
            remove: { root, collection, id in
                var book = root
                let out = collection == "printLog"
                    ? try await applyJobDeletes(to: &book, ids: [id], engine: engine)
                    : try await applyCustomerDeletes(to: &book, ids: [id], engine: engine)
                if let skip = out.skipped.first { return .init(ok: false, code: skip.reason) }
                return .init(ok: true, root: book)
            },
            refusal: { root, collection, id in
                // The delete itself, on a copy: its refusal is the verdict.
                var copy = root
                let out = collection == "printLog"
                    ? try await applyJobDeletes(to: &copy, ids: [id], engine: engine)
                    : try await applyCustomerDeletes(to: &copy, ids: [id], engine: engine)
                return out.skipped.first?.reason
            })
    }

    nonisolated private static func code(_ body: JSONValue) -> String? {
        if case .object(let b) = body, case .string(let c)? = b["code"] { return c }
        return nil
    }
}

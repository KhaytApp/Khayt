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
        /// The connected apps' deliveries this step would make: fired after
        /// commit ONLY when the owner ticked "Also notify connected apps".
        var webhooks: [KhaytEngine.WebhookDelivery] = []
    }

    /// The owed kinds that reach a CUSTOMER (or the shop's chat), struck from
    /// what an imported move records: an import sends no message, its events
    /// are old (`lib/import-once.js CUSTOMER_MESSAGES`; design §4). The
    /// portal's republish and every deduction stay owed.
    nonisolated static let importSilenced: Set<String> = ["email", "telegram", "customer_update", "whatsapp", "sms",
                                                          "ensure_survey_token"]

    /// `settings.lanOwed` with the customer messages of entries this step ADDED
    /// struck out; an entry left owing nothing goes. Entries already owed
    /// before the import are untouched: they are another move's.
    nonisolated static func silencingNewOwed(_ root: [String: JSONValue], before: Set<String>) -> [String: JSONValue] {
        guard case .object(var settings)? = root["settings"], case .array(let list)? = settings["lanOwed"] else { return root }
        var kept: [JSONValue] = []
        for item in list {
            guard case .object(var entry) = item, let id = plainString(entry["id"]), !before.contains(id),
                  case .array(let effects)? = entry["effects"] else { kept.append(item); continue }
            let left = effects.filter { e in
                guard case .object(let o) = e, let t = plainString(o["type"]) else { return true }
                return !importSilenced.contains(t)
            }
            if left.isEmpty { continue }
            entry["effects"] = .array(left)
            kept.append(.object(entry))
        }
        settings["lanOwed"] = .array(kept)
        var out = root
        out["settings"] = .object(settings)
        return out
    }

    nonisolated static func owedIds(_ root: [String: JSONValue]) -> Set<String> {
        guard case .object(let settings)? = root["settings"], case .array(let list)? = settings["lanOwed"] else { return [] }
        return Set(list.compactMap { if case .object(let o) = $0 { return plainString(o["id"]) }; return nil })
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
                    let owedBefore = owedIds(book)
                    let done = try await applyLanRestWrite(into: &book, engine: engine, words: words, op: op, args: args)
                    guard done.outcome.status == 200 || done.outcome.status == 201 else {
                        return .init(ok: false, code: code(done.outcome.body) ?? "move_refused")
                    }
                    // The move recorded what it owes the customer in THIS write:
                    // struck here, so no drain ever sends it (an import is silent).
                    book = silencingNewOwed(book, before: owedBefore)
                    return .init(ok: true, root: book,
                                 effects: [ImportOwed(op: op, jobId: jobId, move: done.move, paymentId: nil,
                                                      webhooks: done.move?.outcome.webhooks ?? [])])
                }
                let jobBefore = jobId.flatMap { id in rows(book, "printLog").first { recordId($0) == id } }
                let out = try await applyLanRest(into: &book, engine: engine, op: op, args: args)
                guard out.status == 200 || out.status == 201 else {
                    return .init(ok: false, code: code(out.body) ?? "\(op)_refused")
                }
                var paymentId: String?
                var hooks: [KhaytEngine.WebhookDelivery] = []
                if op == "orderPayment", case .object(let b) = out.body, case .string(let p)? = b["paymentId"] { paymentId = p }
                if op == "orderPayment", let id = jobId, let before = jobBefore,
                   let after = rows(book, "printLog").first(where: { recordId($0) == id }) {
                    hooks = await importPaymentWebhooks(before: before, after: after, args: args, root: book, engine: engine)
                }
                return .init(ok: true, root: book,
                             effects: [ImportOwed(op: op, jobId: jobId, move: nil, paymentId: paymentId, webhooks: hooks)])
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

    /// A payment's webhooks, as the owner path builds them (`applyLanOwedWrite`,
    /// `Shop.recordPayment`) on the job as it was, at the total now recorded,
    /// dated the day the owner confirmed. No receipt is built: an import sends
    /// the customer nothing. Fired only if the owner asks.
    nonisolated static func importPaymentWebhooks(before: JSONValue, after: JSONValue, args: [JSONValue],
                                                  root: [String: JSONValue], engine: KhaytEngine) async -> [KhaytEngine.WebhookDelivery] {
        var day = localDay()
        if args.count > 2, case .object(let c) = args[2], case .string(let d)? = c["today"] { day = d }
        return (try? await paymentOwed(before: before, after: after, args: args, day: day, root: root, engine: engine))?.1 ?? []
    }

    nonisolated private static func code(_ body: JSONValue) -> String? {
        if case .object(let b) = body, case .string(let c)? = b["code"] { return c }
        return nil
    }
}

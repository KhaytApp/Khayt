import Foundation
import KhaytCore

/// ── SEVERAL JOBS AT ONCE (Figma page 33, Dec 3) ──────────────────────────
///
/// The jobs table's bulk bar — the desktop's batch bar (`renderer/logs.js`),
/// on the Mac. Every action is the single-job path run over the chosen jobs:
///
///   Move to       each job through the shared move (`applyMove`, the same
///                 order-status gate, effects and customer messages as one
///                 move), all in ONE write and ONE Undo. A job the rule
///                 refuses is skipped and said, with its reason, BEFORE
///                 anything changes (`previewMove`). Done and On hold ask a
///                 question per job (actuals, a reason) and are not offered.
///   Assign printer `machineId` and the printer's name on each, one write,
///                 one Undo — as the desktop's `batchAssignMachine`.
///   Add to kit    `fileJobs` / `unfileJobs` (Shop+Catalogue).
///   Save PDFs     `exportInvoices(ids:)` (Shop+Papers).
///   WhatsApp      the message sheet, once per job.
///   Delete        `askToDeleteJobs` (Shop+Delete): its own confirm and Undo.
extension Shop {

    /// The stages a bulk move offers: every destination but the two that
    /// ask a question of each job.
    static let bulkMoveStages: [Stage] = Stage.destinations.filter { $0 != .completed }

    /// What moving `ids` to `stage` would do, asked of the book as it is now,
    /// under the lock and never written.
    struct BulkMovePlan: Equatable {
        var moving: [Order.ID] = []
        /// Each skipped job, with the rule's own sentence (or "already there").
        var skipped: [(id: Order.ID, why: String)] = []
        static func == (a: BulkMovePlan, b: BulkMovePlan) -> Bool {
            a.moving == b.moving && a.skipped.map(\.id) == b.skipped.map(\.id) && a.skipped.map(\.why) == b.skipped.map(\.why)
        }
    }

    /// Runs the move over a copy of the book, one job at a time, keeping each
    /// one's result only when the shared rule took it.
    static func applyBulkMove(to root: inout [String: JSONValue], ids: [Order.ID], stage: Stage,
                                      engine: KhaytEngine, words: Words, actor: (id: String, name: String)?)
    async -> (plan: BulkMovePlan, outcomes: [(id: Order.ID, was: JSONValue?, out: MoveOutcome)]) {
        var plan = BulkMovePlan()
        var outcomes: [(id: Order.ID, was: JSONValue?, out: MoveOutcome)] = []
        for id in ids {
            let was = rows(root, "printLog").first { recordId($0) == id }
            guard let was else { plan.skipped.append((id, words.callIt("mac.move_gone"))); continue }
            if case .object(let o) = was, plainString(o["status"]) == stage.rawValue {
                plan.skipped.append((id, words.callIt("mac.bulk_already_there"))); continue
            }
            // On a copy: a job the rule refuses leaves nothing half-done.
            var trial = root
            do {
                let out = try await applyMove(to: &trial, id: id, stage: stage, engine: engine, words: words, actor: actor)
                clearPrintNext(&trial, acceptedFrom: was, now: rows(trial, "printLog").first { recordId($0) == id })
                root = trial
                plan.moving.append(id)
                outcomes.append((id, was, out))
            } catch let refusal as MoveRefused {
                plan.skipped.append((id, refusal.sentence))
            } catch {
                plan.skipped.append((id, error.localizedDescription))
            }
        }
        return (plan, outcomes)
    }

    /// ONE Undo for a bulk move, from each job's own. Undo is FIELD-LEVEL by
    /// delta (`FieldUndo.undoFields`: a quantity goes back by `now − was`,
    /// and the usage lines `now` added come out), so a record two jobs both
    /// touched — a spool both drew on — must span the WHOLE batch: its FIRST
    /// `was` (before job 1) and its LAST `now` (after the last job). First-wins
    /// on both put back only job 1's draw (#2966 read, D1).
    nonisolated static func mergeBulkUndo(_ perJob: [[ChangedRecord]]) -> [ChangedRecord] {
        var order: [String] = []
        var merged: [String: ChangedRecord] = [:]
        for records in perJob {
            for r in records {
                let key = r.collection + "|" + r.id
                if var first = merged[key] {
                    first.now = r.now
                    // A record the batch created and then changed is still created.
                    if r.kind == .deleted { first.kind = .deleted }
                    merged[key] = first
                } else {
                    merged[key] = r
                    order.append(key)
                }
            }
        }
        return order.compactMap { merged[$0] }
    }

    /// The move sheet's question: which would move, which would not and why.
    func previewMove(_ ids: [Order.ID], to stage: Stage) async -> BulkMovePlan? {
        guard let build = source.build, let engine else { return nil }
        struct Answer: Error { let plan: BulkMovePlan }
        let words = self.words
        do {
            try await StoreWriter.updateAsync(build) { root in
                // lock: system — a preview: it reads the book under the lock and always throws, so nothing is ever written
                var copy = root
                let (plan, _) = await Self.applyBulkMove(to: &copy, ids: ids, stage: stage,
                                                         engine: engine, words: words, actor: nil)
                // Thrown so nothing is written: a preview only reads.
                throw Answer(plan: plan)
            }
        } catch let answer as Answer {
            return answer.plan
        } catch {
            moveProblem = said(error)
        }
        return nil
    }

    /// Move the chosen jobs, in one write and one Undo. Says how many moved
    /// and which were skipped.
    func moveJobs(_ ids: [Order.ID], to stage: Stage) async {
        moveProblem = nil
        moveNotices = []
        guard permitted("orders", "edit") else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        guard let engine else { moveProblem = words.callIt("mac.move_no_engine"); return }
        let pending = pendingMoveUndo(named: words.callIt("mac.bulk_move_action"))
        defer { pending.drop() }
        var plan = BulkMovePlan()
        var outcomes: [(id: Order.ID, was: JSONValue?, out: MoveOutcome)] = []
        let words = self.words, actor = actorHere
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                (plan, outcomes) = await Self.applyBulkMove(to: &root, ids: ids, stage: stage,
                                                            engine: engine, words: words, actor: actor)
                if plan.moving.isEmpty { throw MoveRefused(sentence: words.callIt("mac.bulk_none_moved")) }
            }
        } catch let refusal as MoveRefused {
            moveProblem = plan.skipped.first?.why ?? refusal.sentence
            return
        } catch {
            moveProblem = said(error)
            return
        }
        pending.keepUnlessEmpty(Self.mergeBulkUndo(outcomes.map(\.out.undo)))
        Telemetry.feature(.orderMoved, in: self)
        await load(source)
        // What the moves owe outside the book, after the write: the
        // customers' messages through the owed list (each move recorded its
        // own), and the webhooks.
        await drainOwedMessages()
        let hooks = outcomes.flatMap(\.out.webhooks)
        if !hooks.isEmpty { await fire(hooks) }
        moveNotices = [words.callIt("mac.bulk_moved", ["n": .number(Double(plan.moving.count))])]
            + outcomes.flatMap(\.out.notices)
        if !plan.skipped.isEmpty {
            let refs = plan.skipped.map { s in orders.first { $0.id == s.id }?.reference ?? s.id }
            moveProblem = words.callIt("mac.bulk_skipped", ["n": .number(Double(plan.skipped.count)),
                                                            "ids": .string(refs.joined(separator: ", "))])
        }
    }

    /// Put the chosen jobs on one printer (or none), as the desktop's batch
    /// bar does: `machineId` and the printer's name, one write, one Undo.
    func assignPrinter(_ ids: [Order.ID], machineId: String?) async {
        moveProblem = nil
        moveNotices = []
        guard permitted("orders", "edit") else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        let name: String? = machineId.flatMap { id in
            guard case .object(let m)? = machineRow(id) else { return nil }
            return Self.plainString(m["name"])
        }
        let wanted = Set(ids)
        let pending = pendingMoveUndo(named: words.callIt("mac.bulk_assign_action"))
        defer { pending.drop() }
        var undo: [ChangedRecord] = []
        var changed = 0
        do {
            try await StoreWriter.updateAsync(build) { root in
                undo = []
                let before = Self.rows(root, "printLog")
                var edited: [JSONValue] = []
                for row in before {
                    guard case .object(var o) = row, let id = Self.plainString(o["id"]), wanted.contains(id),
                          Self.plainString(o["machineId"]) != machineId else { continue }
                    if let machineId { o["machineId"] = .string(machineId) } else { o.removeValue(forKey: "machineId") }
                    if let name { o["machine"] = .string(name) } else { o.removeValue(forKey: "machine") }
                    edited.append(.object(o))
                }
                changed = edited.count
                Self.write(&root, "printLog", changed: edited, before: before, into: &undo)
            }
        } catch {
            moveProblem = said(error)
            return
        }
        pending.keepUnlessEmpty(undo)
        await load(source)
        moveNotices = [words.callIt("mac.bulk_assigned", ["n": .number(Double(changed)),
                                                          "printer": .string(name ?? "—")])]
    }
}

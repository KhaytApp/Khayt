import Foundation
import KhaytCore

/// The edits waiting to send, one by one, with Undo (B2 part b; frame 491:3).
extension KhaytAPIClient {

    /// The waiting edits as the Sync sheet lists them. A job an edit created
    /// is asked of the shared delete rule (`lib/record-delete.js
    /// canDeleteOrder`): undoing it is deleting it, so an invoiced, paid or
    /// carried one is voided instead, never taken out.
    func waitingEdits() async -> EditJournal.Listing {
        guard let book, settings.mayHoldBook else { return EditJournal.Listing() }
        var jobs: [JSONValue] = []
        if let local = try? book.read() {
            let here = EditJournal.records(local)
            jobs = EditJournal.read(book).flatMap(\.created).compactMap { here[$0]?.value }
        }
        return book.waitingEdits(keeps: await deleteVerdicts(jobs))
    }

    /// Words when the shop's delete rule keeps a job this phone created, by
    /// the job exactly as asked about. An engine that could not be reached or
    /// could not answer KEEPS it (fail closed, #3376 4): `unchecked`.
    nonisolated static let unchecked = "unchecked"

    func deleteVerdicts(_ jobs: [JSONValue]) async -> (JSONValue) -> String? {
        var verdicts: [String: String?] = [:]
        let engine = try? await reader?.sharedEngine()
        for job in jobs {
            let print = EditJournal.fingerprint(job)
            guard verdicts[print] == nil else { continue }
            guard let engine else { verdicts[print] = .some(Self.unchecked); continue }
            do { verdicts[print] = .some(try await engine.deleteReason(order: job)) } catch {
                verdicts[print] = .some(Self.unchecked)
            }
        }
        return { job in
            // A job not asked about is kept, never let go unasked.
            guard let verdict = verdicts[EditJournal.fingerprint(job)] else { return Self.unchecked }
            return verdict
        }
    }

    /// Why an Undo did not happen, in the person's words.
    enum UndoProblem: Error, Equatable {
        /// A send, pull or cloud round did not finish in time.
        case busy
        case changed
        case sent
        /// Money, or a job the delete rule keeps: never undone here.
        case kept
        case failed(String)

        var message: String {
            switch self {
            case .busy: return L10n.tr("waiting.undo.busy")
            case .changed: return L10n.tr("waiting.undo.changed")
            case .sent: return L10n.tr("waiting.undo.sent")
            case .kept: return L10n.tr("waiting.undo.kept")
            case .failed(let why): return why
            }
        }
    }

    /// Undo one waiting edit, with the book's traffic held: no send measures
    /// the book while it is put back, so a send can never carry half of it,
    /// nor see the undo as a NEW edit reversing the Mac (B2 plan, "the race").
    /// Checked again inside the write (`CompanionBook.undo`).
    func undoWaitingEdit(_ row: EditJournal.Row, wait: Duration = .seconds(5)) async -> UndoProblem? {
        guard row.state == .undoable, let book else { return .changed }
        let problem: UndoProblem?
        do {
            let done: Bool? = try await holdingTheBook(wait: wait) { _ in
                // Asked again with the book held: the jobs as they are now.
                let here = EditJournal.records(try book.read())
                let keeps = await deleteVerdicts(row.entry.created.compactMap { here[$0]?.value })
                try book.undo(row.entry, keeps: keeps)
                return true
            }
            problem = done == nil ? .busy : nil
        } catch CompanionBook.UndoRefused.changed {
            problem = .changed
        } catch CompanionBook.UndoRefused.sent {
            problem = .sent
        } catch CompanionBook.UndoRefused.money {
            problem = .kept
        } catch CompanionBook.UndoRefused.keeps {
            problem = .kept
        } catch {
            problem = .failed(error.localizedDescription)
        }
        await refreshPendingCount()
        return problem
    }
}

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
        var verdicts: [String: String] = [:]
        if let local = try? book.read(), let engine = try? await reader?.sharedEngine() {
            let here = EditJournal.records(local)
            for entry in EditJournal.read(book) {
                for key in entry.created {
                    guard let job = here[key]?.value, verdicts[key] == nil else { continue }
                    if let why = try? await engine.deleteReason(order: job) { verdicts[key] = why }
                }
            }
        }
        let keeps: (JSONValue) -> String? = { job in
            guard case .object(let o) = job, case .string(let id)? = o["id"] else { return nil }
            return verdicts["printLog/" + id]
        }
        return book.waitingEdits(keeps: keeps)
    }

    /// Why an Undo did not happen, in the person's words.
    enum UndoProblem: Error, Equatable {
        /// A send, pull or cloud round did not finish in time.
        case busy
        case changed
        case sent
        case failed(String)

        var message: String {
            switch self {
            case .busy: return L10n.tr("waiting.undo.busy")
            case .changed: return L10n.tr("waiting.undo.changed")
            case .sent: return L10n.tr("waiting.undo.sent")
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
                try book.undo(row.entry)
                return true
            }
            problem = done == nil ? .busy : nil
        } catch CompanionBook.UndoRefused.changed {
            problem = .changed
        } catch CompanionBook.UndoRefused.sent {
            problem = .sent
        } catch {
            problem = .failed(error.localizedDescription)
        }
        await refreshPendingCount()
        return problem
    }
}

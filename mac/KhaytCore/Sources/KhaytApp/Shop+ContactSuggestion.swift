import Foundation
import KhaytCore

/// ── "LOOKS LIKE <CUSTOMER>?" (Figma page 32, #2961) ──────────────────────
///
/// A request typed into a quote or order form is filed on a customer of its
/// own, with the contact it gave, even when its email or phone belongs to a
/// customer already in the book: anybody can type anybody's email. The job
/// remembers who it looks like (`contactSuggestion`, from
/// `lib/webstore-order.js contactSuggestionOf`) and the shop answers:
///
///   Link           the job moves onto that customer; the customer the import
///                  made for it goes, when nothing else uses it.
///   Keep separate  the question goes; the job stays where it is.
///
/// Nothing is ever linked without a press, and automatic follow-ups wait for
/// the answer. Store orders are never asked about. The desktop's
/// `renderer/integrations.js` does the same with the same record.
extension Shop {

    /// The suggestion still waiting on `job`: it names a customer the book
    /// still has, and the job is not on that customer already.
    func pendingSuggestion(_ job: Order) -> Order.ContactSuggestion? {
        guard let s = job.contactSuggestion, s.clientId != job.clientId,
              clients.contains(where: { $0.id == s.clientId }) else { return nil }
        return s
    }

    /// The same question on a stored row, for code that reads the book: the
    /// row has a suggestion, it names a customer in `clientIds`, and the row
    /// is not on it. A job like that is chased by nobody — no automatic
    /// follow-up — until the shop answers.
    nonisolated static func suggestionPending(_ row: JSONValue, clientIds: Set<String>) -> Bool {
        guard case .object(let o) = row, case .object(let s)? = o["contactSuggestion"],
              case .string(let target)? = s["clientId"], clientIds.contains(target) else { return false }
        return plainString(o["clientId"]) != target
    }

    /// Answer the question: `link` true moves the job onto the customer it
    /// looks like; false keeps it separate. Nil when it was written, else why
    /// not.
    @discardableResult
    func answerSuggestion(_ jobId: Order.ID, link: Bool) async -> String? {
        guard permitted("orders", "edit") else { return words.callIt("mac.lock_not_allowed") }
        guard let build = source.build, let engine else { return words.callIt("mac.move_sample") }
        clearLastOutcome()
        // Kept because it was used or edited: said, with whose name.
        var keptWhy: (key: String, name: String)?
        do {
            try await StoreWriter.updateAsync(build) { root in
                var jobs = Self.rows(root, "printLog")
                guard let i = jobs.firstIndex(where: { Self.recordId($0) == jobId }),
                      case .object(var job) = jobs[i],
                      case .object(let s)? = job["contactSuggestion"],
                      case .string(let target)? = s["clientId"] else { return }
                job.removeValue(forKey: "contactSuggestion")
                var clients = Self.rows(root, "clients")
                if link, let at = clients.first(where: { Self.recordId($0) == target }) {
                    let old = Self.plainString(job["clientId"])
                    job["clientId"] = .string(target)
                    if case .object(let c) = at {
                        let name = Self.plainString(c["nameEn"]) ?? Self.plainString(c["nameAr"])
                            ?? Self.plainString(c["name"]) ?? ""
                        if !name.isEmpty { job["client"] = .string(name) }
                    }
                    // The customer the import made for this request goes only
                    // when the shared rule says nobody used or edited it
                    // (`madeClientRemovable`: the erase plan's references and
                    // the `madeAs` snapshot). Otherwise it stays, and is said.
                    if case .string(let made)? = s["madeClientId"], made == old {
                        var store: [String: JSONValue] = [:]
                        for key in ["clients", "printLog", "waitingList", "waitingListHistory",
                                    "giftCards", "loyaltyLedger"] {
                            store[key] = root[key] ?? .array([])
                        }
                        // The job as it was, still holding its suggestion.
                        let verdict = try await engine.madeClientRemovable(store: store, job: jobs[i])
                        if verdict.ok {
                            clients.removeAll { Self.recordId($0) == made }
                        } else if verdict.reason != "none" && verdict.reason != "gone" {
                            var madeName = ""
                            if let c = clients.first(where: { Self.recordId($0) == made }), case .object(let o) = c {
                                madeName = Self.plainString(o["nameEn"]) ?? Self.plainString(o["nameAr"]) ?? ""
                            }
                            keptWhy = (verdict.reason == "edited" ? "intake.looks_like_kept_edited"
                                                                  : "intake.looks_like_kept_used", madeName)
                        }
                    }
                }
                StoreWriter.stamp(&job)
                jobs[i] = .object(job)
                root["printLog"] = .array(jobs)
                root["clients"] = .array(clients)
            }
        } catch {
            let said = said(error)
            moveProblem = said
            await load(source)
            return said
        }
        await load(source)
        if let keptWhy { moveNotices.append(words.callIt(keptWhy.key, ["name": .string(keptWhy.name)])) }
        return nil
    }
}

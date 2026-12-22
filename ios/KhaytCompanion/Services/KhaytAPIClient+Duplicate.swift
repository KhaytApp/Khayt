import Foundation
import KhaytCore

/// Duplicate a job through the host (duplicate-job-lan.md §5). The phone that
/// keeps the book makes the copy in it instead (§6, `BookWriter.duplicate`).
extension KhaytAPIClient {

    /// Whether the menu offers Duplicate on this job. The phone that keeps the
    /// book makes the copy itself, as it raises a new job. Any other: the host
    /// said, signed, that it builds copies, and this phone's role may make one
    /// (a quote's copy is a new quote: `quote:write`). Not the sample shop.
    func mayDuplicate(isQuote: Bool) -> Bool {
        #if DEBUG
        if Self.debugDuplicateShot != nil { return true }
        #endif
        guard !settings.isSampleShop else { return false }
        if let book = writableBook, book.exists { return true }
        guard settings.device != nil, macDuplicates, !mayWriteBook else { return false }
        return settings.can(isQuote ? "quote:write" : "orders:write")
    }

    #if DEBUG
    /// `-KhaytDuplicateShot sheet|made|held|old` with the sample shop: the job page
    /// offers Duplicate and opens its sheet (as typed, or as the host answered),
    /// for screenshots. Debug builds only.
    nonisolated(unsafe) static var debugDuplicateShot: String?
    #endif

    enum DuplicateProblem: Error, Equatable {
        /// Signed refusal: nothing was made.
        case refused(String)
        /// It may have been made: the same request goes again with the same key.
        case unknown

        var message: String {
            switch self {
            case .refused(let words): return words
            case .unknown: return L10n.tr("dup.unknown")
            }
        }
    }

    /// How many times an unknown or busy answer is tried again before the
    /// sheet says so. The key is kept either way.
    nonisolated static let duplicateTries = 3

    /// Ask the host for a copy of `id`. One Idempotency-Key per copy, kept on
    /// disk until a definitive answer (`PendingRoutes`, form `dup:<id>`): a
    /// retry, even after the app restarts, replays the first answer and never
    /// makes a second job. Every try is signed with a fresh nonce, and only a
    /// reply MAC over that nonce is believed.
    func duplicateJob(_ id: String, change: DuplicateAsk.Change, isQuote: Bool,
                      pause: (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) })
        async throws -> DuplicateAsk.Made {
        let body: [String: JSONValue]
        do { body = try DuplicateAsk.body(change, isQuote: isQuote) } catch let p as DuplicateAsk.Problem {
            throw DuplicateProblem.refused(p.message)
        }
        let bytes = try Self.sortedEncoder.encode(JSONValue.object(body))
        // The phone that keeps the book: the copy is made in it, and sent on (§6).
        if let book = writableBook, book.exists {
            let out: DuplicateJob.Outcome
            do {
                out = try await BookWriter(book: book).duplicate(id, body: bytes, engine: BookReader.appWideEngine(),
                                                                  owner: invoiceNumberOwner)
            } catch BookWriter.Refusal.noSuchOrder {
                // Gone from the book between the rule and the write: nothing was added.
                throw DuplicateProblem.refused(L10n.tr("dup.gone"))
            } catch {
                // The rules (its overhead included) or the write failed: refused, the book unchanged.
                throw DuplicateProblem.refused(L10n.tr("error.record_not_added"))
            }
            // The route's own answer, read as the host's would be: the same words for the same refusal.
            let said = DuplicateAsk.outcome(status: out.status, body: try Self.sortedEncoder.encode(out.body),
                                            verified: true, retryAfter: nil)
            guard case .made(let made) = said else {
                if case .refused(let words) = said { throw DuplicateProblem.refused(words) }
                // Made here, so never "maybe made": the rules or the write failed, and nothing was added.
                throw DuplicateProblem.refused(L10n.tr("error.record_not_added"))
            }
            await refreshPendingCount()
            await deliverPending()
            return made
        }
        guard settings.device != nil else { throw DuplicateProblem.refused(L10n.tr("dup.needs_key")) }
        let shop = routeShop, form = DuplicateAsk.form(id)
        let digest = PendingRoutes.digest(bytes)
        let key: String
        if let held = PendingRoutes.entry(shop: shop, form: form) {
            // Sent before and never answered: only the same request again.
            guard held.digest == digest else { throw DuplicateProblem.refused(L10n.tr("route.pending_differs")) }
            guard DuplicateAsk.mayAskAgain(held) else { throw DuplicateProblem.refused(L10n.tr("dup.held.old")) }
            key = held.key
        } else {
            key = UUID().uuidString
            PendingRoutes.hold(.init(shop: shop, form: form, key: key, digest: digest, sentAt: Date(), body: bytes))
        }
        return try await sendDuplicate(id, bytes: bytes, key: key, shop: shop, pause: pause)
    }

    /// "Ask again": the held try's own bytes under its own key, so a copy
    /// already made is answered, never made twice.
    func duplicateAgain(_ id: String,
                        pause: (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) })
        async throws -> DuplicateAsk.Made {
        guard settings.device != nil else { throw DuplicateProblem.refused(L10n.tr("dup.needs_key")) }
        let shop = routeShop
        guard let held = PendingRoutes.entry(shop: shop, form: DuplicateAsk.form(id)), let bytes = held.body,
              DuplicateAsk.mayAskAgain(held) else { throw DuplicateProblem.refused(L10n.tr("dup.held.old")) }
        return try await sendDuplicate(id, bytes: bytes, key: held.key, shop: shop, pause: pause)
    }

    private func sendDuplicate(_ id: String, bytes: Data, key: String, shop: String,
                               pause: (Double) async -> Void) async throws -> DuplicateAsk.Made {
        let form = DuplicateAsk.form(id)
        for attempt in 0..<Self.duplicateTries {
            let signing = Signing()
            var outcome = DuplicateAsk.Outcome.unknown
            if let (data, response) = try? await request(path: DuplicateAsk.path(id), method: "POST", body: bytes,
                                                         requiresPin: true,
                                                         headers: [Self.idempotencyHeader: key], signing: signing),
               let http = response as? HTTPURLResponse {
                outcome = DuplicateAsk.outcome(status: http.statusCode, body: data, verified: signing.verifies(http, data),
                                               retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
            }
            switch outcome {
            case .made(let made):
                PendingRoutes.clear(shop: shop, form: form)
                if let book, book.exists {
                    do { try await pullBook(into: book) } catch { savedNotShown = true }
                }
                return made
            case .refused(let words):
                PendingRoutes.clear(shop: shop, form: form)
                throw DuplicateProblem.refused(words)
            case .keyReused:
                PendingRoutes.clear(shop: shop, form: form)
                throw DuplicateProblem.refused(L10n.tr("dup.key_reused"))
            case .wait(let seconds):
                if attempt + 1 < Self.duplicateTries { await pause(seconds) }
            case .unknown:
                break
            }
        }
        // Kept: Ask again sends this same request, and the host replays.
        throw DuplicateProblem.unknown
    }
}

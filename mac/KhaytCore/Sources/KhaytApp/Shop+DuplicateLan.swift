import Foundation
import KhaytCore

/// The copy was refused on the book as it is inside the write: nothing written.
private struct CopyRefused: Error {}

/// `POST /api/orders/{id}/duplicate` from a paired phone: another of a job,
/// built HERE by the shop's own rule (`DuplicateJob`, the vectors the desktop
/// writes), never from figures the phone sends. The route (`LanServer`)
/// takes a signed, enrolled phone only, and signs every answer.
extension Shop {

    /// The shop's own name for a customer id (`KhaytContentLanguages`'
    /// answer, resolved when the book loaded), as a plain lookup the rule
    /// can call from off the main actor.
    var lanClientName: @Sendable (JSONValue) -> String? {
        let names = clientNames.mapValues(\.name)
        return { id in
            guard case .string(let key) = id, let name = names[key], !name.isEmpty else { return nil }
            return name
        }
    }

    /// The answer as the phone reads it: `(status, JSON text)`.
    func phoneDuplicate(_ jobId: String, body: Data, viaToken: Bool) async -> (Int, String) {
        // lock: system — a paired phone's "Duplicate job"; the LAN route takes a signed enrolled device whose role allows orders:write (quote:write for a quote's copy), and the price is the shop's rule, never the phone's.
        // Not read yet: say so, and let the retry run (never kept for its key).
        guard let engine, !lanRestBook.isEmpty else { return (503, #"{"ok":false,"reason":"busy"}"#) }
        guard let build = source.build, canWrite else {
            return (409, Self.lanText(["error": .string("This Mac cannot write its book right now"), "code": .string("read-only")]))
        }
        let money = engine.duplicateMoney
        let overhead = overheadPerHour
        // The REST book and the shelf a product's components are costed from.
        var held = lanRestBook
        held["consumables"] = .array(consumableRows)
        // Decided on the held book first: a refusal writes nothing.
        let probe: DuplicateJob.Outcome
        do {
            probe = try await DuplicateJob.answer(book: held, id: jobId, body: body, viaToken: viaToken,
                                                  overheadPerHour: overhead, newOrder: Self.duplicateTokens(),
                                                  clientName: lanClientName, money: money)
        } catch {
            return (500, Self.lanText(["error": .string("The order rules could not be loaded")]))
        }
        guard probe.status == 201 else { return (probe.status, Self.lanText(probe.body)) }
        // Then again INSIDE the write, on the book as it is then: the number
        // `newOrder` gives is the next one at the moment of writing.
        var outcome: DuplicateJob.Outcome?
        let names = lanClientName
        let tokens = Self.duplicateTokens()
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let out = try await DuplicateJob.answer(book: root, id: jobId, body: body,
                                                        viaToken: viaToken, overheadPerHour: overhead,
                                                        newOrder: tokens, clientName: names, money: money)
                outcome = out
                guard out.status == 201, var order = out.order, let settings = out.settings else {
                    throw CopyRefused()
                }
                if case .object(var o) = order, let said = Self.plainString(o["internalNotes"]) {
                    o["internalNotes"] = .string(Self.withoutOnlineToDo(said))
                    order = .object(o)
                }
                root["printLog"] = .array([order] + Self.rows(root, "printLog"))
                root["settings"] = .object(settings)
            }
        } catch is CopyRefused {
            // Refused on the book as it is now (the job left it meanwhile).
        } catch {
            return (500, Self.lanText(["error": .string("The book could not be written")]))
        }
        guard let outcome else { return (500, Self.lanText(["error": .string("The book could not be written")])) }
        if outcome.status == 201 { await load(source) }
        return (outcome.status, Self.lanText(outcome.body))
    }

    /// A new job's random bytes, as `newOrder` takes them on any create here.
    static func duplicateTokens() -> DuplicateJob.NewOrderBook {
        DuplicateJob.NewOrderBook(orders: [], settings: [:], consumables: [], clients: [], now: Date(),
                                  tracking: randomBytes(16), quoteApproval: randomBytes(16), idTag: randomBytes(4))
    }

    nonisolated static func lanText(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? #"{"error":"encode"}"#
    }

    nonisolated static func lanText(_ object: [String: JSONValue]) -> String { lanText(.object(object)) }
}

extension LanServer {
    /// `/api/orders/{id}/duplicate` → the job; nil for any other path.
    nonisolated static func duplicatePath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0].isEmpty, parts[1] == "api", parts[2] == "orders", parts[4] == "duplicate",
              let id = String(parts[3]).removingPercentEncoding, !id.isEmpty else { return nil }
        return id
    }
}

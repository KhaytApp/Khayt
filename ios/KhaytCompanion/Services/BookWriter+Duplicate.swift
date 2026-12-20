import Foundation
import Security
import KhaytCore

/// "Duplicate job" on the phone that keeps the book (duplicate-job-lan.md §6):
/// the copy is made HERE, in the phone's own book, and travels by deltas like
/// an offline new job.
///
/// Nothing in this file computes a price, a cost, a currency or a number. The
/// route itself is KhaytCore's `DuplicateJob.answer`, the Mac's LAN route on
/// this book: the body's fields, its refusals, `jobInput`, and the engine's
/// money (`KhaytEngine.duplicateMoney`). `newOrder` runs `offline` (#3392):
/// the phone never writes `settings` back, so no invoice or quote number is
/// taken from its copy of the counters and the copy gets the counter-free id
/// every job made offline here gets. The Mac numbers it the existing way.
extension BookWriter {

    /// The copy of `id`, as `POST /api/orders/:id/duplicate` would answer.
    /// `body` is the request's bytes (`DuplicateAsk.body`). A refusal writes
    /// nothing; a copy is written first in `printLog` and nothing else changes.
    ///
    /// `overheadPerHour` is the shop's rate today, `lib/overhead-rate.js` through
    /// the engine unless a test hands in its own. It FAILS CLOSED: a copy is
    /// priced with the overhead the Mac and the desktop include, or not made.
    func duplicate(_ id: String, body: Data, engine: KhaytEngine, now: Date = Date(),
                   language: String = Locale.current.language.languageCode?.identifier ?? "en",
                   zone: TimeZone = .current,
                   owner: String? = nil,
                   overheadPerHour: ((_ settings: [String: JSONValue], _ machines: [JSONValue],
                                      _ orders: [JSONValue], _ today: String) async throws -> Double)? = nil)
        async throws -> DuplicateJob.Outcome {
        let store = try book.read()
        func rows(_ key: String) -> [JSONValue] {
            if case .array(let r)? = store[key] { return r }
            return []
        }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        // The shop's overhead per print hour today, as the Mac's route charges a copy. No `try?`:
        // a rate that cannot be worked out refuses the copy, never prices it without overhead.
        let rate = overheadPerHour ?? { settings, machines, orders, today in
            try await engine.overhead(settings: .object(settings), machines: machines, orders: orders, today: today).perHour
        }
        let overhead = try await rate(settings, rows("machines"), rows("printLog"), Self.localDay(now, in: zone))
        // The shop's own name for each customer (`lib/content-languages.js`).
        let records = rows("clients").compactMap { row -> [String: JSONValue]? in
            if case .object(let o) = row { return o }
            return nil
        }
        var names: [String: String] = [:]
        if let said = try? await engine.clientNames(records, settings: settings, language: language),
           said.count == records.count {
            for (row, name) in zip(records, said) where !name.isEmpty {
                if case .string(let cid)? = row["id"] { names[cid] = name }
            }
        }
        let held = names
        let tokens = DuplicateJob.NewOrderBook(orders: [], settings: [:], consumables: [], clients: [], now: now,
                                               tracking: Self.randomBytes(16), quoteApproval: Self.randomBytes(16),
                                               idTag: Self.randomBytes(4), offline: true)
        let out = try await DuplicateJob.answer(book: store, id: id, body: body, viaToken: false,
                                                overheadPerHour: overhead, newOrder: tokens,
                                                clientName: { cid in
                                                    if case .string(let k) = cid { return held[k] }
                                                    return nil
                                                },
                                                money: engine.duplicateMoney)
        guard out.status == 201, case .object(let order)? = out.order else { return out }
        // Offline, `newOrder` moves no counter: the settings come back as they went in,
        // and the phone writes none (they travel no outbox).
        try book.insertRecord(BookEdit(.newJob), collection: "printLog", atFront: true, check: { root in
            // The job it copies is still in the book at the moment of writing.
            guard case .array(let log)? = root["printLog"], log.contains(where: {
                if case .object(let o) = $0 { return o["id"] == .string(id) }
                return false
            }) else { throw Refusal.noSuchOrder }
        }, make: { _ in InvoiceOwner.mark(order, owner: owner) })
        return out
    }

    /// Random bytes for a new job's tokens and id tag, as `newOrder` takes them.
    nonisolated static func randomBytes(_ n: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: n)
        if SecRandomCopyBytes(kSecRandomDefault, n, &bytes) != errSecSuccess {
            bytes = (0..<n).map { _ in UInt8.random(in: .min ... .max) }
        }
        return bytes
    }
}

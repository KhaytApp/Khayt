import Foundation
import KhaytCore

/// FAIL QC FROM A PAIRED PHONE: `POST /api/orders/{id}/qc-fail`.
///
/// The desktop's route (`lib/lan-rest.js orderQcFail`) on this Mac, so a phone
/// paired here offers Fail QC as it does against the desktop. What may happen
/// is `QcFailureBook.plan` (the Swift twin of `lib/qc-failure.js plan`, held
/// to `test/fixtures/qc-fail-route-vectors.json`), decided INSIDE the write on
/// the book as it is then. What is written is this Mac's own Fail QC
/// (`Shop.recordQcFailure(in:…)`, the one way in shared with the iPhone): the
/// failure on the job, its waste row costed as an inspected print, the grams
/// off the shelf, and the ending the shop's QC setting decides — QC on, kept
/// as a scrapped record; QC off, back to Pending by this Mac's own move, its
/// gate and its effects, in the SAME write. A move refused writes nothing and
/// answers the gate's 409. Never a cancel; never a reprint (a new job is
/// priced, and pricing stays at the computer).
///
/// After the write commits, as the Mac's own sheet does: the `qc_failed`
/// webhook, then what the move back to Pending owes — sent after the reply.
extension Shop {

    /// `{ ok, ending, order: { id, status, qcStatus, scrapped }, waste, deducted }`,
    /// or a refusal `{ error, code, params? }`, or 503 busy before the book is read.
    func phoneQcFail(_ orderId: String, body raw: Data, now: Date = Date()) async -> (Int, String) {
        // lock: system — a paired phone's Fail QC; the LAN route takes a signed enrolled device whose role allows orders:write
        guard let engine, let build = source.build else { return (503, #"{"ok":false,"reason":"busy"}"#) }
        let body: JSONValue
        if raw.allSatisfy({ $0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 }) {
            body = .object([:])
        } else if let parsed = LanServer.body(raw) {
            body = parsed
        } else {
            return (400, Self.qcJSON(["error": .string("Invalid JSON"), "code": .string("bad_body")]))
        }

        // This Mac's finish seam and the plug meter's kept attempt, read here
        // on the main actor, as the Mac's own sheet reads them.
        let lastEnds = lastEnds()
        let attempt = energyMeter()?.attempt(for: orderId)
        var refusal: (Int, JSONValue)?
        var ending: QcFailureBook.Ending = .scrap
        var wrote: QcFailWrite?
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                guard let order = Self.rows(root, "printLog").first(where: { Self.recordId($0) == orderId }) else {
                    refusal = (404, .object(["error": .string("Order not found"), "code": .string("gone")]))
                    throw QcFailRefused()
                }
                switch QcFailureBook.plan(order: order, body: body, settings: Self.settings(root),
                                           roster: QcFailureBook.roster(of: root)) {
                case .failure(let no):
                    refusal = (no.status, Self.qcRefusal(no.code, no.params))
                    throw QcFailRefused()
                case .success(let planned):
                    ending = planned.ending
                    do {
                        wrote = try await Self.recordQcFailure(
                            in: &root, id: orderId, failure: planned.failure,
                            next: planned.ending == .scrap ? .scrap : nil,
                            engine: engine, words: self.words,
                            // Over the LAN: nobody at this Mac did this.
                            actor: nil, lastEnds: lastEnds, attempt: attempt, now: now)
                    } catch let moved as MoveRefused {
                        // QC off, the move back to Pending refused: the gate's code, as the desktop answers it.
                        refusal = (409, Self.qcRefusal(moved.code ?? "move_refused", moved.params))
                        throw QcFailRefused()
                    }
                }
            }
        } catch is QcFailRefused {
            if let refusal { return (refusal.0, Self.qcJSON(refusal.1)) }
            return (500, Self.qcJSON(["error": .string("The failure could not be saved.")]))
        } catch {
            return (500, Self.qcJSON(["error": .string("The failure could not be saved.")]))
        }
        guard let done = wrote else {
            return (500, Self.qcJSON(["error": .string("The failure could not be saved.")]))
        }
        await load(source)
        // The waste row is saved: a kept meter reading it used is spent.
        if done.recorded.usedAttempt { energyMeter()?.consumeAttempt(for: orderId) }

        let failed = done.recorded.failed
        let moved = done.moved, beforeMove = done.beforeMove
        sendLanOutward { shop in
            // `qc_failed` first, as the desk fires it; then what the move owes.
            if let failed {
                let owed = await shop.qcFailedDeliveries(failed)
                if !owed.isEmpty { await shop.fire(owed) }
            }
            if let moved {
                await shop.deliverMove(telegram: moved.telegram, email: moved.email, portal: moved.portal,
                                       webhooks: moved.webhooks, before: beforeMove, jobId: orderId)
            }
        }

        var job: [String: JSONValue] = ["id": .string(orderId)]
        if case .object(let o)? = failed {
            job["status"] = o["status"] ?? .null
            if let qc = o["qcStatus"] { job["qcStatus"] = qc }
            job["scrapped"] = .bool(o["scrapped"] == .bool(true))
        }
        return (200, Self.qcJSON([
            "ok": .bool(true), "ending": .string(ending.rawValue), "order": .object(job),
            "waste": done.recorded.waste ?? .null, "deducted": .number(done.recorded.deducted),
        ]))
    }

    /// `{ error, code, params? }`, as `lib/lan-rest.js orderQcFail` refuses.
    nonisolated static func qcRefusal(_ code: String, _ params: [String: JSONValue]?) -> JSONValue {
        var body: [String: JSONValue] = ["error": .string("This job cannot be failed."), "code": .string(code)]
        if let params { body["params"] = .object(params) }
        return .object(body)
    }

    nonisolated static func qcJSON(_ value: JSONValue) -> String {
        (try? String(decoding: JSONEncoder().encode(value), as: UTF8.self)) ?? #"{"ok":false,"reason":"encode"}"#
    }

    nonisolated static func qcJSON(_ object: [String: JSONValue]) -> String { qcJSON(.object(object)) }
}

/// A Fail QC refused inside the write: nothing is written.
private struct QcFailRefused: Error {}

extension LanServer {
    /// `/api/orders/{id}/qc-fail` → the job's id. Nil for any other shape.
    nonisolated static func qcFailPath(_ path: String) -> String? {
        guard let (id, rest) = restSegment(path, under: "/api/orders/"), rest == "qc-fail", !id.isEmpty else { return nil }
        return id
    }
}

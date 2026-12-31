import Foundation
import KhaytCore

/// THE ONE DOOR TO AN INVOICE NUMBER on this Mac (Dev Hub, Dec 24).
///
/// Two computers that ask at once give one job two numbers, so who may ask is decided in one
/// place. Every road that gives a job its first number comes through `askForInvoiceNumber`,
/// inside its own write; `NumberDoorTests` lists the callers, and a new one fails it.
///
/// Not here: the renumber tool, which replaces a number a person can see is a duplicate.
extension Shop {

    /// Who asks.
    enum NumberRoad: String, CaseIterable, Sendable {
        /// Somebody at this Mac approved a quote, or moved it on by hand.
        case accepted
        /// The customer accepted it: on the shop's own page, or online. Every open computer sees
        /// an online answer, so this is nobody at this Mac, "Check response" included.
        case customerAccepted
        /// A phone or a script moved it, over Wi-Fi.
        case movedOverWifi
        /// Somebody prints, shares or sends the invoice.
        case drawn
        /// The shop chose this Mac to number another computer's phone jobs.
        case adopted
        /// A phone's job naming this Mac arrived.
        case arrived
        /// The accounts are about to get the job.
        case accounts
        /// A job that was left waiting is looked at again.
        case waited

        /// Nobody at this Mac asked: the number waits for the computer whose turn it is. A person
        /// is only someone acting here: print, share, a payment link, Approve, a move by hand, a
        /// payment recorded here (Dev Hub, Dec 24).
        var byItself: Bool {
            switch self {
            case .accepted, .drawn, .adopted: false
            case .customerAccepted, .movedOverWifi, .arrived, .accounts, .waited: true
            }
        }
    }

    /// Give a job the number it is owed, or nothing (`number` nil) when none is owed, or when
    /// Khayt asks by itself and it isn't this computer's turn: then the order may come back marked,
    /// claimed or dated (`NumberWait`), to be written all the same. `synced`: a send has just gone
    /// through; in a shop that syncs, Khayt asks by itself only then. Pure: the caller runs it INSIDE
    /// the store write, on the newest book, and writes the order and the settings back.
    nonisolated static func askForInvoiceNumber(
        _ road: NumberRoad, order: JSONValue, settings: [String: JSONValue], orders: [JSONValue],
        clients: [JSONValue], engine: KhaytEngine, computer: String? = nil, by: String? = nil,
        year: Int? = nil, now: Date = Date(), synced: Bool = false, sync: NumberWait.Sync? = nil
    ) async throws -> KhaytEngine.InvoiceNumbered {
        let left = { (o: JSONValue) in KhaytEngine.InvoiceNumbered(order: o, settings: .object(settings), number: nil) }
        let ms = Self.nowMs(now)
        if road.byItself, NumberWait.heldElsewhere(order, computer: computer, nowMs: ms) {
            // Dated by a clock that runs ahead: dated now, so it holds a day at most.
            guard case .object(var o) = order, NumberWait.turn(order, computer: computer, nowMs: ms,
                                                               sync: sync ?? numberSync(settings)) == .date
            else { return left(order) }
            o["pendingNumberAt"] = .string(StoreWriter.iso(now))
            return left(.object(o))
        }
        // A phone's job goes by the computer it names, and a job owed none is not marked.
        if road.byItself, road != .arrived, case .object(var o) = order, InvoiceNumberOwed.owedTo(o) == nil {
            guard InvoiceNumberOwed.owed(order, settings: settings) else {
                if road == .waited { NumberWait.clear(&o) }
                return left(.object(o))
            }
            let sync = sync ?? numberSync(settings)
            let at = StoreWriter.iso(now)
            if sync.on { NumberWait.mark(&o, at: at, computer: nil) }
            if o["pendingNumber"] == .bool(true) {
                switch NumberWait.turn(.object(o), computer: computer, nowMs: ms, sync: sync) {
                case .ask where synced || !sync.on: break
                case .ask, .none: return left(.object(o))
                case .claim:
                    // `turn` claims only for a computer that knows its id.
                    if let computer { NumberWait.claim(&o, computer: computer, at: at, syncedAt: sync.syncedAt) }
                    return left(.object(o))
                case .date:
                    o["pendingNumberAt"] = .string(at)
                    return left(.object(o))
                }
            }
        }
        let numbered = try await engine.ensureInvoiceNumber(
            order: order, settings: settings, year: year ?? Calendar.book.component(.year, from: now),
            orders: orders, clients: clients, computer: computer, adopt: road == .adopted, now: now, by: by)
        // Numbered: nothing waits any more.
        guard numbered.number != nil, case .object(var o) = numbered.order else { return numbered }
        NumberWait.clear(&o)
        return KhaytEngine.InvoiceNumbered(order: .object(o), settings: numbered.settings, number: numbered.number)
    }
}

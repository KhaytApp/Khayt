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

        /// Nobody at this Mac asked: the number waits for the computer whose turn it is. A person
        /// is only someone acting here: print, share, a payment link, Approve, a move by hand, a
        /// payment recorded here (Dev Hub, Dec 24).
        var byItself: Bool {
            switch self {
            case .accepted, .drawn, .adopted: false
            case .customerAccepted, .movedOverWifi, .arrived, .accounts: true
            }
        }
    }

    /// Give a job the number it is owed, or nothing (`number` nil) when none is owed, or when
    /// Khayt asks by itself and another computer has the job. Pure: the caller runs it INSIDE
    /// the store write, on the newest book, and writes the order and the settings back.
    nonisolated static func askForInvoiceNumber(
        _ road: NumberRoad, order: JSONValue, settings: [String: JSONValue], orders: [JSONValue],
        clients: [JSONValue], engine: KhaytEngine, computer: String? = nil, by: String? = nil,
        year: Int? = nil, now: Date = Date()
    ) async throws -> KhaytEngine.InvoiceNumbered {
        if road.byItself, NumberWait.heldElsewhere(order, computer: computer, nowMs: Self.nowMs(now)) {
            return KhaytEngine.InvoiceNumbered(order: order, settings: .object(settings), number: nil)
        }
        return try await engine.ensureInvoiceNumber(
            order: order, settings: settings, year: year ?? Calendar.book.component(.year, from: now),
            orders: orders, clients: clients, computer: computer, adopt: road == .adopted, now: now, by: by)
    }
}

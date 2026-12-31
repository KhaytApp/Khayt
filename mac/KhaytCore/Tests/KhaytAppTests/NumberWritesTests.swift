import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Numbering is run, and every field it wrote must be on the one list that a merge reads (Fable N1, Dec 25).
@MainActor struct NumberWritesTests {
    @Test("nothing numbering writes on a job is missing from its list", arguments: Shop.NumberRoad.allCases)
    func everyField(road: Shop.NumberRoad) async throws {
        let engine = try KhaytEngine()
        let computer = "mac-0123456789abcdef"
        let books: [[String: JSONValue]] = [
            ["currency": .string("SAR")],
            ["currency": .string("SAR"), "enableZatca": .bool(true), "enableVat": .bool(true), "vatRate": .number(15),
             "bizEn": .string("A shop"), "vat": .string("300000000000003")],
            ["currency": .string("SAR"), "settingsLostAt": .string("2026-12-01T00:00:00Z")],
        ]
        let client: JSONValue = .object(["id": .string("C1"), "nameEn": .string("Buyer"), "vatNumber": .string("310000000000003")])
        let jobs: [[String: JSONValue]] = [
            ["id": .string("QUO-2026-0003"), "status": .string("pending"), "quoteAcceptedAt": .string("2026-12-02"),
             "clientId": .string("C1"), "price": .number(115)],
            // Stamped early, on the quote: the first number drops and writes the stamp again.
            ["id": .string("QUO-2026-0004"), "status": .string("pending"), "quoteAcceptedAt": .string("2026-12-02"),
             "price": .number(115), "invoiceQr": .string("x"), "invoiceTaxHeld": .bool(true), "invoiceType": .string("standard")],
            ["id": .string("ORD-phone"), "status": .string("pending"), "numberOwed": .string(computer), "price": .number(20)],
        ]
        var numbered = 0
        for settings in books {
            for job in jobs {
                for sync in [NumberWait.Sync(on: false, syncedAt: nil), NumberWait.Sync(on: true, syncedAt: "2026-12-25T08:00:00.000Z")] {
                    for synced in [false, true] {
                        let out = try await Shop.askForInvoiceNumber(
                            road, order: .object(job), settings: settings, orders: [.object(job)], clients: [client],
                            engine: engine, computer: computer, by: "Sam", synced: synced, sync: sync)
                        guard case .object(let after) = out.order else { Issue.record("no job"); continue }
                        if out.number != nil { numbered += 1 }
                        let wrote = Set(job.keys).union(after.keys).filter { job[$0] != after[$0] }
                        let missing = wrote.subtracting(Shop.numberWrites)
                        #expect(missing.isEmpty, "\(road) wrote \(missing.sorted()), which numberingWrites leaves out")
                    }
                }
            }
        }
        #expect(numbered > 0 || road == .accounts || road == .waited || road == .customerAccepted || road == .movedOverWifi || road == .arrived)
    }
}

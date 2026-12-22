import Foundation
import Testing
@testable import KhaytCore

/// A job in QC is failed, never set straight to cancelled: the Mac's
/// `KhaytEngine.moveJob` refuses the move the same way the desktop's gate
/// does, held to `test/fixtures/qc-no-cancel-vectors.json` (the desktop reads
/// it in `test/qc-no-cancel.test.js`). The Mac's board never asks for it, it
/// opens the QC-fail sheet instead, so this is the engine below every host.
@Suite struct QcNoCancelTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    struct Case: Decodable, Sendable {
        let name: String; let from: String; let to: String; let ok: Bool
        let code: String?; let scrapped: Bool?; let invoiced: Bool?
    }
    struct File: Decodable { let cases: [Case] }

    static let cases: [Case] = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/qc-no-cancel-vectors.json")),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return [] }
        return file.cases
    }()

    static func job(_ c: Case) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string("J-1"), "project": .string("Bracket"),
                                      "status": .string(c.from),
                                      "price": .number(100), "parts": .array([])]
        if c.scrapped == true { o["scrapped"] = .bool(true) }
        if c.invoiced == true {
            o["invoiceNum"] = .string("INV-0007")
            o["payments"] = .array([.object(["amount": .number(100), "at": .string("2026-12-01")])])
        }
        return .object(o)
    }

    @Test("the vectors are there, and refuse something")
    func loaded() {
        #expect(Self.cases.count >= 5)
        #expect(Self.cases.contains { !$0.ok })
    }

    @Test("moveJob answers each case as the desktop's gate does")
    func moves() async throws {
        let engine = try KhaytEngine()
        let now = Date(timeIntervalSince1970: 1_797_000_000)
        for c in Self.cases {
            let order = Self.job(c)
            let move = try await engine.moveJob(order: order, to: c.to,
                                                orders: [order], settings: [:],
                                                inventory: [], consumables: [], machines: [],
                                                now: now, today: "2026-12-16")
            #expect(move.ok == c.ok, "\(c.name)")
            if !c.ok {
                #expect(move.gate.block?.code == c.code, "\(c.name)")
                #expect(move.order == nil, "\(c.name): nothing written")
            } else {
                #expect(move.gate.block?.code != "qc_fail_not_cancel", "\(c.name)")
            }
        }
    }
}

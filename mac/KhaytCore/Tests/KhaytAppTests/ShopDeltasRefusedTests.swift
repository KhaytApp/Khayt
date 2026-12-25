import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// `test/fixtures/expense-deltas-refused.json` (#87): a phone's expenses
/// judged by the filed-return rules inside the fold, replayed through the
/// Mac's own check; then the fold itself on a real book.
struct ShopDeltasRefusedTests {

    static func fixture() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/expense-deltas-refused.json")
        guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return o
    }

    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }

    @Test("every case of the wire fixture is what this Mac answers")
    func wire() throws {
        let f = try Self.fixture()
        let book = Self.obj(f["book"])
        guard case .array(let cases)? = f["cases"] else { Issue.record("no cases"); return }
        #expect(cases.count >= 19)
        for case .object(let c) in cases {
            let why: String = { if case .string(let s)? = c["why"] { return s }; return "" }()
            let payload = Self.obj(c["payload"])
            let expect = Self.obj(c["expect"])
            do {
                try Shop.refuseIfRefusedOrStale(payload, root: book)
                #expect(expect["status"] == .number(200), "\(why): folded, expected a refusal")
            } catch let refused as Shop.RefusedPhoneWrite {
                #expect(expect["status"] == .number(409), "\(why)")
                let got = try JSONDecoder().decode(JSONValue.self, from: Data(refused.body.utf8))
                #expect(got == expect["body"], "\(why): \(refused.body)")
            } catch let stale as Shop.StalePhoneWrite {
                Issue.record("\(why): answered stale \(stale.body)")
            }
        }
    }

    @Test("without handlesRefused nothing is refused: an older phone folds as before")
    func olderPhone() throws {
        let f = try Self.fixture()
        let book = Self.obj(f["book"])
        let payload: [String: JSONValue] = ["deltas": .array([.object([
            "collection": .string("expenses"),
            "record": .object(["id": .string("E-NEW"), "date": .string("2026-09-30"), "amount": .number(40), "rev": .number(1)]),
        ])]), "tombstones": .array([])]
        #expect(throws: Never.self) { try Shop.refuseIfRefusedOrStale(payload, root: book) }
        // …but the check still sees it, for the log.
        #expect(Shop.refusedExpenses(payload, root: book).map(\.id) == ["E-NEW"])
    }
}

/// The fold on a real book: a refused batch writes nothing; an older phone's
/// is folded with the Mac's copy kept and the fact logged.
extension LibraryEditPerfTests {

    static func deltasBook() throws -> [String: JSONValue] {
        var b = ShopDeltasRefusedTests.obj(try ShopDeltasRefusedTests.fixture()["book"])
        b["printFiles"] = .array([])
        // The ZATCA switch is said: a VAT book without one gets it written at load (`writeZatcaSwitch`),
        // and that write would look like the refused batch's.
        var settings = ShopDeltasRefusedTests.obj(b["settings"])
        settings["enableZatca"] = .bool(true)
        b["settings"] = .object(settings)
        return b
    }

    @Test("a refused batch from a phone that reads the answer writes nothing")
    @MainActor func refusedWritesNothing() async throws {
        try await withPerfBook(try Self.deltasBook()) { shop, url in
            let (before, _) = try StoreWriter.readBook(url)
            let payload: [String: JSONValue] = ["handlesRefused": .bool(true), "deltas": .array([
                .object(["collection": .string("expenses"),
                         "record": .object(["id": .string("E-OK"), "date": .string("2026-10-20"), "amount": .number(5), "rev": .number(1)])]),
                .object(["collection": .string("expenses"),
                         "record": .object(["id": .string("E-NEW"), "date": .string("2026-09-30"), "amount": .number(40), "rev": .number(1)])]),
            ]), "tombstones": .array([])]
            await #expect(throws: Shop.RefusedPhoneWrite.self) { _ = try await shop.foldFromPhone(payload) }
            let (after, _) = try StoreWriter.readBook(url)
            #expect(before == after, "a refused batch changed the book")
        }
    }

    @Test("an older phone's change inside the filed quarter is folded, the Mac's copy kept, the fact logged")
    @MainActor func olderPhoneKeptAndLogged() async throws {
        try await withPerfBook(try Self.deltasBook()) { shop, url in
            let payload: [String: JSONValue] = ["deltas": .array([.object([
                "collection": .string("expenses"),
                "record": .object(["id": .string("E-Q3"), "date": .string("2026-08-10"), "amount": .number(90),
                                   "vatAmount": .number(15), "category": .string("filament"), "rev": .number(4)]),
            ])]), "tombstones": .array([])]
            _ = try await shop.foldFromPhone(payload)
            let (_, root) = try StoreWriter.readBook(url)
            let e = Shop.rows(root, "expenses").first { Shop.recordId($0) == "E-Q3" }
            if case .object(let o)? = e { #expect(o["amount"] == .number(90)) } else { Issue.record("gone") }
            let kept = shop.syncLossNotice?.losses.filter { $0.recordId == "E-Q3" } ?? []
            #expect(kept.count == 1, "the Mac's copy was not kept")
            guard case .array(let log)? = root["auditLog"] else { Issue.record("no log"); return }
            #expect(log.contains { if case .object(let o) = $0, case .string(let d)? = o["detail"] { return d.contains("E-Q3") && d.contains("filed_period") }; return false })
        }
    }
}

extension LibraryEditPerfTests {
    @Test("an older phone's delta the Mac's newer copy outranks is skipped, and logged as nothing (#3061 review 2)")
    @MainActor func olderPhoneSkippedLogsNothing() async throws {
        try await withPerfBook(try Self.deltasBook()) { shop, url in
            // rev 2 against the Mac's rev 3: the fold keeps the Mac's copy.
            let payload: [String: JSONValue] = ["deltas": .array([.object([
                "collection": .string("expenses"),
                "record": .object(["id": .string("E-Q3"), "date": .string("2026-08-10"), "amount": .number(90),
                                   "vatAmount": .number(15), "category": .string("filament"), "rev": .number(2)]),
            ])]), "tombstones": .array([])]
            _ = try await shop.foldFromPhone(payload)
            let (_, root) = try StoreWriter.readBook(url)
            let e = Shop.rows(root, "expenses").first { Shop.recordId($0) == "E-Q3" }
            if case .object(let o)? = e { #expect(o["amount"] == .number(115)) } else { Issue.record("gone") }
            #expect((shop.syncLossNotice?.losses ?? []).allSatisfy { $0.recordId != "E-Q3" }, "a skipped delta was kept as a loss")
            let logged: Bool = {
                guard case .array(let log)? = root["auditLog"] else { return false }
                return log.contains { if case .object(let o) = $0, case .string(let d)? = o["detail"] { return d.contains("E-Q3") }; return false }
            }()
            #expect(!logged, "a skipped delta was logged")
        }
    }
}

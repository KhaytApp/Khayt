import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// THE CLOUD WAS PUT BACK FROM A BACKUP, and the shop trusts the older copy. What this Mac had sent since
/// the backup is no longer there, so it goes up again: "synced" must be true of the cloud as it is now.
/// Desktop 4.17.1 measured against what it remembered sending, and left it missing (Dec 24 2026).
extension SendMergesFirstTests {

    @Test("the cloud went back to a backup: once trusted, everything sent since goes up again")
    func restoredCloudGetsEverythingBack() async throws {
        try await Self.bench { b in
            let backup = (base: b.cloud.base, chain: b.cloud.chain)
            try await b.edit("after the backup")
            #expect(await b.sync() == nil)
            try await StoreWriter.updateOffMain(.shipped) { root in
                var added = Self.job(root, "INV-2026-0042")
                added["id"] = .string("INV-2026-0044"); added["invoiceNumber"] = .string("INV-2026-0044")
                added["project"] = .string("Made after the backup"); added["notes"] = .string("")
                root["printLog"] = .array(Self.rows(root).filter { $0["id"] != .string("INV-2026-0043") }.map(JSONValue.object)
                                          + [.object(added)])
            }
            #expect(await b.sync() == nil)
            let there = try await b.cloud.book(b.engine)
            #expect(Self.job(there)["notes"] == .string("after the backup"))
            #expect(!Self.job(there, "INV-2026-0044").isEmpty && Self.job(there, "INV-2026-0043").isEmpty)

            // The backup is put back.
            b.cloud.base = backup.base; b.cloud.chain = backup.chain
            b.cloud.log = []
            #expect(await b.sync() != nil, "a cloud that went backwards is said")
            #expect(b.shop.cloudRollbackRefused != nil)
            #expect(!b.cloud.log.contains { $0.hasPrefix("P") }, "nothing is sent until the shop has answered")

            // "Trust the cloud's older copy".
            b.shop.acceptCloudRollback()
            #expect(b.shop.cloudRollbackRefused == nil)
            #expect(await b.sync() == nil)
            let now = try await b.cloud.book(b.engine)
            #expect(Self.job(now)["notes"] == .string("after the backup"), "an edit sent after the backup")
            #expect(Self.job(now, "INV-2026-0044")["project"] == .string("Made after the backup"))
            #expect(Self.job(now, "INV-2026-0043").isEmpty, "a delete sent after the backup")
            #expect(b.kept.isEmpty, "the backup's older copies are nobody's lost work")

            // And this Mac's own book lost nothing by trusting it.
            let mine = await b.book
            #expect(Self.job(mine)["notes"] == .string("after the backup"))
            #expect(!Self.job(mine, "INV-2026-0044").isEmpty && Self.job(mine, "INV-2026-0043").isEmpty)
        }
    }

    @Test("restored by the guide, which raises every revision by a million: no question, and all of it goes up again")
    func restoredCloudWithRaisedRevisions() async throws {
        try await Self.bench { b in
            let backup = (base: b.cloud.base, chain: b.cloud.chain)
            try await b.edit("after the backup")
            #expect(await b.sync() == nil)
            try await b.edit("INV-2026-0043") { $0["notes"] = .string("this too") }
            #expect(await b.sync() == nil)

            b.cloud.base = (backup.base.rev + 1_000_000, backup.base.blob)
            b.cloud.chain = backup.chain.map { ($0.rev + 1_000_000, $0.blob) }
            // The same app, still open, with its memory of the cloud as it was.
            #expect(b.shop.cloudSeen != nil)
            #expect(await b.sync() == nil)
            #expect(b.shop.cloudRollbackRefused == nil)
            let now = try await b.cloud.book(b.engine)
            #expect(Self.job(now)["notes"] == .string("after the backup"))
            #expect(Self.job(now, "INV-2026-0043")["notes"] == .string("this too"))
            #expect(Self.job(await b.book)["notes"] == .string("after the backup"))
            #expect(b.kept.isEmpty)
        }
    }
}

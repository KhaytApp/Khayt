import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// Settings ▸ Khayt Cloud's export and delete (cloud #267/#268; Figma page 45): the client's reading of
/// the contract, and the rules the sheet and pane keep.
struct CloudShopDeletionTests {
    static func response(_ status: Int, headers: [String: String] = [:]) -> HTTPURLResponse {
        HTTPURLResponse(url: URL(string: "https://cloud.example/v1")!, statusCode: status, httpVersion: nil, headerFields: headers)!
    }

    @Test("the status reads leniently: pending with its date, or not pending")
    func statusDecodes() throws {
        let pending = try JSONDecoder().decode(CloudShopDeletion.Status.self, from: Data(#"""
        {"pending":true,"shopName":"Najd Prints","requestedAt":"2026-12-09T10:00:00.000Z","deleteAfter":"2026-12-23T10:00:00.000Z","canCancel":true}
        """#.utf8))
        #expect(pending.pending && pending.canCancel)
        #expect(pending.deletesOn != nil)
        let none = try JSONDecoder().decode(CloudShopDeletion.Status.self, from: Data(#"{"pending":false}"#.utf8))
        #expect(!none.pending && !none.canCancel && none.deletesOn == nil)
        // An odd field never loses the answer.
        let odd = try JSONDecoder().decode(CloudShopDeletion.Status.self, from: Data(#"{"pending":true,"canCancel":"yes","deleteAfter":7}"#.utf8))
        #expect(odd.pending && !odd.canCancel && odd.deleteAfter == nil)
    }

    @Test("a 423 shop-deleting is recognised with its date; anything else is not")
    func recognises423() {
        let body = Data(#"{"error":"Shop is waiting to be deleted","reason":"shop-deleting","deleteAfter":"2026-12-23T10:00:00.000Z"}"#.utf8)
        let yes = CloudShopDeletion.deletingSince(status: 423, body: body)
        #expect(yes.isDeleting && yes.deleteAfter == "2026-12-23T10:00:00.000Z")
        #expect(!CloudShopDeletion.deletingSince(status: 409, body: body).isDeleting)
        #expect(!CloudShopDeletion.deletingSince(status: 423, body: Data(#"{"reason":"locked"}"#.utf8)).isDeleting)
        #expect(!CloudShopDeletion.deletingSince(status: 423, body: Data("not json".utf8)).isDeleting)
    }

    @Test("the export's filename is the cloud's when plain, a dated default otherwise")
    func exportFilename() {
        let named = Self.response(200, headers: ["Content-Disposition": #"attachment; filename="khayt-cloud-shop-2026-12-09.json""#])
        #expect(CloudShopDeletion.filename(from: named) == "khayt-cloud-shop-2026-12-09.json")
        let now = Date(timeIntervalSince1970: 1_796_803_200)   // 9 Dec 2026
        for bad in [#"attachment; filename="../../etc/passwd""#, #"attachment; filename=".hidden.json""#,
                    #"attachment; filename="evil.sh""#, "inline"] {
            let name = CloudShopDeletion.filename(from: Self.response(200, headers: ["Content-Disposition": bad]), now: now)
            // Safe, whatever the header says: a plain *.json name, no folder, not hidden.
            #expect(name.hasSuffix(".json") && !name.contains("/") && !name.hasPrefix(".") && !name.contains(".."),
                    Comment(rawValue: "\(bad) → \(name)"))
        }
        // A header with no usable name falls back to the dated default.
        #expect(CloudShopDeletion.filename(from: Self.response(200, headers: ["Content-Disposition": #"attachment; filename="evil.sh""#]),
                                           now: now).hasPrefix("khayt-cloud-export-"))
        #expect(CloudShopDeletion.filename(from: Self.response(200), now: now).hasPrefix("khayt-cloud-export-"))
    }

    @Test("the delete button needs both names alike and a password")
    func sheetReady() {
        #expect(!DeleteShopSheet.ready(name: "", again: "", password: "x"))
        #expect(!DeleteShopSheet.ready(name: "Najd Prints", again: "Najd Print", password: "x"))
        #expect(!DeleteShopSheet.ready(name: "Najd Prints", again: "Najd Prints", password: ""))
        #expect(DeleteShopSheet.ready(name: "Najd Prints ", again: " Najd Prints", password: "x"))
    }

    /// The cloud's reasons, in the shop's words. A wrong password is a 401 with the reason "password":
    /// said as "Wrong password.", never as "sign in again".
    @Test("every refusal reason has its own words; a wrong password is not sign-in-again")
    @MainActor func refusalWords() async throws {
        try await withPerfBook([:]) { shop, _ in
            let words: [String: String] = [
                "shop-name": "mac.cdel_err_names", "confirm-name": "mac.cdel_err_names", "password": "mac.cdel_err_password",
                "owner-only": "mac.cdel_err_owner_only", "account-required": "mac.cdel_err_account_required",
                "already-pending": "mac.cdel_err_already_pending", "payment-open": "mac.cdel_err_payment_open",
                "shop-delete-rate": "mac.cdel_err_rate", "deleting-now": "mac.cdel_err_deleting_now",
                "not-pending": "mac.cdel_err_not_pending",
            ]
            for (reason, key) in words {
                let said = shop.deletionProblem(CloudPlans.Refusal(status: reason == "password" ? 401 : 409, reason: reason, error: "x"))
                #expect(said == shop.words.callIt(key), Comment(rawValue: reason))
                #expect(said != shop.words.callIt("mac.cloud_sign_in_again"), Comment(rawValue: reason))
            }
        }
    }

    /// A book connected to a made-up shop, so the memo has a key (server + shop id). Each test uses its
    /// own shop id and forgets its memo after, so nothing crosses tests or reaches this Mac's real shops.
    static func connected(_ shopId: String) -> [String: JSONValue] {
        ["settings": .object(["cloud": .object([
            "enabled": .bool(true), "url": .string("https://cloud.example.test"),
            "email": .string("owner@example.test"), "shopId": .string(shopId), "verified": .bool(true),
        ])])]
    }

    /// The sync path, by the shared rule: a 423 pauses pushes and says read-only (not an error, not
    /// sign-in); the pause holds until its date; an accepted WRITE forgets it; the memo is this Mac's,
    /// in its preferences, never the book's.
    @Test("a 423 pauses pushes until its date and says read-only; an accepted write forgets it")
    @MainActor func shopDeletingPauses() async throws {
        try await withPerfBook(Self.connected("test-cdel-pause")) { shop, _ in
            defer { shop.forgetDeletionMemo() }
            let now = Date(timeIntervalSince1970: 1_796_803_200)            // 9 Dec 2026
            let date = "2026-12-23T00:00:00.000Z"
            await shop.noteShopDeleting(deleteAfter: date, now: now)
            #expect(shop.cloudDeletionMemo == .init(deleteAfter: date, readOnly: true))
            #expect(shop.cloudShopReadOnly && !shop.cloudNeedsSignIn)
            #expect(shop.cloudProblem == shop.words.callIt("mac.cdel_read_only"))
            shop.cloudProblem = nil
            #expect(await shop.cloudPushesPaused(now: now))
            #expect(shop.cloudProblem == shop.words.callIt("mac.cdel_read_only"))
            // An accepted READ does not forget it: a shop waiting to be deleted still answers reads.
            shop.noteCloudReadAccepted()
            #expect(shop.cloudDeletionMemo.deleteAfter == date)
            // Past the date (no hold: it came before its date), pushes are tried again.
            #expect(!(await shop.cloudPushesPaused(now: now.addingTimeInterval(15 * 86_400))))
            shop.noteCloudAccepted()
            #expect(shop.cloudDeletionMemo == .blank && !shop.cloudShopReadOnly)
            #expect(!(await shop.cloudPushesPaused(now: now)))
        }
    }

    @Test("a 401 is sign-in-again, and never 'deleted' without the check refusing past the date")
    @MainActor func refusedIsSignInUnlessChecked() async throws {
        try await withPerfBook(Self.connected("test-cdel-401")) { shop, _ in
            defer { shop.forgetDeletionMemo() }
            let now = Date(timeIntervalSince1970: 1_796_803_200)
            // Nothing remembered: plain sign-in-again.
            await shop.noteCloudRefused(now: now)
            #expect(shop.cloudNeedsSignIn && !shop.cloudShopSeemsDeleted)
            #expect(shop.cloudProblem == shop.words.callIt("mac.cloud_sign_in_again"))
            // A date that has passed, but the check could not be asked (no session here): not proof.
            shop.cloudDeletionMemo = .init(deleteAfter: "2026-12-01T00:00:00.000Z", readOnly: true)
            await shop.noteCloudRefused(now: now)
            #expect(shop.cloudNeedsSignIn && !shop.cloudShopSeemsDeleted)
            #expect(shop.cloudDeletionMemo.deleteAfter == "2026-12-01T00:00:00.000Z")   // nothing local cleared
        }
    }

    @Test("the memo belongs to the cloud shop, not the book's path; sign-out forgets it")
    @MainActor func memoKeyedByShop() async throws {
        // Another shop at the same server, or the same shop on another server, is another key.
        let a = Shop.deletionMemoKey(url: "https://Cloud.Example.test/", shopId: "s1")
        #expect(a == Shop.deletionMemoKey(url: "https://cloud.example.test", shopId: "s1"))
        #expect(a != Shop.deletionMemoKey(url: "https://cloud.example.test", shopId: "s2"))
        #expect(a != Shop.deletionMemoKey(url: "https://own.example.test", shopId: "s1"))
        #expect(!a.contains("/Users") && !a.contains(".json"))
        // A book that is not connected remembers nothing.
        try await withPerfBook([:]) { shop, _ in
            shop.cloudDeletionMemo = .init(deleteAfter: "2026-12-23T00:00:00.000Z", readOnly: true)
            #expect(shop.cloudDeletionMemo == .blank)
        }
        try await withPerfBook(Self.connected("test-cdel-key")) { shop, _ in
            defer { shop.forgetDeletionMemo() }
            shop.cloudDeletionMemo = .init(deleteAfter: "2026-12-23T00:00:00.000Z", readOnly: true)
            #expect(shop.cloudShopReadOnly)
            shop.forgetDeletionMemo()
            #expect(shop.cloudDeletionMemo == .blank && !shop.cloudShopReadOnly && !shop.cloudShopSeemsDeleted)
        }
    }

    @Test("the pane's GET remembers its date (rule 2); pending:false forgets everything")
    @MainActor func paneStatusRemembered() async throws {
        try await withPerfBook(Self.connected("test-cdel-get")) { shop, _ in
            defer { shop.forgetDeletionMemo() }
            let date = "2026-12-23T00:00:00.000Z"
            shop.noteDeletionStatus(.init(pending: true, deleteAfter: date, canCancel: true))
            // The date, but not read-only: only a refused write makes it read-only.
            #expect(shop.cloudDeletionMemo == .init(deleteAfter: date, readOnly: false))
            shop.noteDeletionStatus(.init(pending: false))
            #expect(shop.cloudDeletionMemo == .blank)
        }
    }

    @Test("the export file is the owner's alone (0600)")
    func exportIsPrivate() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "cdel-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appending(path: "khayt-cloud-export.json")
        try Shop.writePrivately(Data("{}".utf8), to: url)
        let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber
        #expect(mode?.int16Value == 0o600)
        // Over an existing, world-readable file too.
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
        try Shop.writePrivately(Data("{\"a\":1}".utf8), to: url)
        let again = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber
        #expect(again?.int16Value == 0o600)
    }
}

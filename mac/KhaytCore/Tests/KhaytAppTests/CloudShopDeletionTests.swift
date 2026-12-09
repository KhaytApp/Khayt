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
}

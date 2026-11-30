import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The recovery code on a real book (#2782): the new PIN for the person who
/// forgot is saved, their old PIN stops working, and only then is the owner
/// the code vouched for signed in.
/// In `LibraryEditPerfTests`: it sets the test support folder.
extension LibraryEditPerfTests {
    @Test("after the recovery code, saving the new PIN replaces the old one and signs the owner in")
    @MainActor func recoveryNewPinOnABook() async throws {
        let code = try #require(Shop.generateRecoveryCode())
        var root = PerfBook.synthesize(models: 5)
        root["operators"] = .array(OperatorLockTests.staff())
        if case .object(var settings)? = root["settings"] {
            settings["operatorLockEnabled"] = .bool(true)
            settings["recoveryCodeHash"] = .string(OperatorLockTests.hash(Shop.normalizeRecoveryCode(code)))
            root["settings"] = .object(settings)
        }
        try await withPerfBook(root) { shop, url in
            shop.lockDefaults = UserDefaults(suiteName: "khayt.lock.test.\(UUID().uuidString)")!
            #expect(await shop.signInWithRecovery(code) == .ok)
            #expect(shop.signedIn == nil)
            // Reem (an operator) forgot hers.
            let done = await shop.finishRecovery(newPin: "8642", again: "8642", for: "OP-x")
            #expect(done == nil, Comment(rawValue: done ?? ""))
            #expect(shop.signedIn?.id == "OP-o", "the owner the code vouched for is signed in, after the save")
            #expect(shop.recoveredOwner == nil)
            let written = try JSONValue.decode([String: JSONValue].self, from: Data(contentsOf: url))
            let reem = Shop.rows(written, "operators").first { Shop.recordId($0) == "OP-x" }
            guard case .object(let r)? = reem, case .string(let hash)? = r["pinHash"] else {
                Issue.record("Reem's PIN was not written"); return
            }
            #expect(PinHash.verify("8642", hash))
            #expect(!PinHash.verify("3333", hash), "the old PIN still works")
            shop.lockNow()
            #expect(await shop.signIn("OP-x", pin: "3333") == .wrong)
            #expect(await shop.signIn("OP-x", pin: "8642") == .ok)
        }
    }
}

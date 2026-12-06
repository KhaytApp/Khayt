import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Cloud #256: a 401 from Khayt Cloud means the shop's sign-in was reset.
/// The Mac says "sign in again", keeps the changes, and does NOT retry on a
/// backoff: every try would be refused the same way.
@MainActor
@Suite struct CloudSignInAgainTests {

    static func shop() async -> Shop {
        let shop = Shop()
        await shop.load(.sample)
        var settings = shop.settingsDict
        settings["cloud"] = .object(LiveActivityPushTests.connected)
        await shop.useLockFixture(operators: shop.operatorRows, settings: settings)
        shop.pretendsControl = true
        shop.cloudDek = Data(repeating: 7, count: 32)
        return shop
    }

    @Test func refusedSignInStopsRetrying() async {
        let shop = await Self.shop()
        var sends = 0
        shop.sendToCloudForTests = { s in
            sends += 1
            s.cloudNeedsSignIn = true
            s.cloudProblem = s.words.callIt("mac.cloud_sign_in_again")
        }
        await shop.autoSyncNow()
        #expect(sends == 1)
        guard case .needsSignIn = shop.syncStatus else {
            Issue.record("expected needsSignIn, got \(shop.syncStatus)"); return
        }
        #expect(shop.syncLine.tone == .attention)
        #expect(shop.syncLine.text == shop.words.callIt("mac.sync_sign_in"))

        // An edit does not knock again, and the backoff counter is untouched.
        shop.bookChanged()
        guard case .needsSignIn = shop.syncStatus else {
            Issue.record("an edit re-armed sync: \(shop.syncStatus)"); return
        }
        #expect(shop.syncFailures == 0)
        shop.refreshSyncStatus()
        guard case .needsSignIn = shop.syncStatus else {
            Issue.record("refresh lost the state: \(shop.syncStatus)"); return
        }
        #expect(sends == 1)
    }

    @Test func otherFailuresStillRetry() async {
        let shop = await Self.shop()
        shop.sendToCloudForTests = { s in s.cloudProblem = "Khayt Cloud answered 503" }
        await shop.autoSyncNow()
        // A backoff is armed: scheduleSync turns failing into waiting at once.
        guard case .waiting = shop.syncStatus else {
            Issue.record("expected a scheduled retry, got \(shop.syncStatus)"); return
        }
        #expect(shop.syncTask != nil)
        shop.syncTask?.cancel()
        #expect(!shop.cloudNeedsSignIn)
        #expect(shop.syncFailures == 1)
    }

    @Test func aSyncThatGoesThroughClearsIt() async {
        let shop = await Self.shop()
        // What sendToCloud does first: asks afresh (pinned below).
        shop.cloudNeedsSignIn = true
        shop.sendToCloudForTests = { s in s.cloudNeedsSignIn = false; s.cloudProblem = nil }
        await shop.autoSyncNow()
        #expect(!shop.cloudNeedsSignIn)
        guard case .synced = shop.syncStatus else {
            Issue.record("expected synced, got \(shop.syncStatus)"); return
        }
    }

    /// The real send and pull clear the flag before they ask, so a token that
    /// works again is believed; only a 401 sets it back.
    @Test func sendAndPullAskAfresh() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/KhaytApp/Shop+Cloud.swift")
        let code = try String(contentsOf: file, encoding: .utf8)
        for name in ["func sendToCloud(", "func pullFromCloud("] {
            let start = try #require(code.range(of: name))
            let head = code[start.lowerBound...].prefix(600)
            #expect(head.contains("cloudNeedsSignIn = false"), "\(name) does not ask afresh")
        }
    }

    @Test func everyReaderFailureIsInTheShopsWords() async throws {
        let words = try await ArabicDualTests.words("ar")
        let failures: [CloudReader.Failure] = [
            .notConnected, .badAddress("http://x"), .unauthorised, .noStoreYet,
            .http(500, "boom"), .malformed("no rev"), .noBase, .wentBackwards(seen: 5, got: 3),
        ]
        for f in failures {
            #expect(words.cloudFailure(f) != f.description, "\(f) is still in English")
        }
        #expect(words.cloudFailure(.unauthorised) == words.callIt("mac.cloud_sign_in_again"))
    }
}

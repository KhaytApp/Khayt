import XCTest
@testable import KhaytCompanion

/// C4 B (Figma 455:249): one chip sums up the connection strips. It must say
/// the loudest one, in the banner's order, count the Mac's refusals, and say
/// nothing when the banner had nothing to say.
@MainActor
final class SyncChipTests: XCTestCase {
    func testNothingToSayIsNoChip() {
        XCTAssertNil(SyncSummary.make(SyncItem.list(SyncInputs())))
    }

    func testAwayWithEditsWaitingIsOneQuietLine() {
        let s = SyncSummary.make(SyncItem.list(SyncInputs(macInReach: false, pendingCount: 3)))
        XCTAssertEqual(s?.tone, .quiet)
        XCTAssertEqual(s?.line.hasPrefix(String(L10n.tr("connection.as_of").prefix(8))), true, "the as-of words")
        XCTAssertEqual(s?.waiting, 3, "the waiting edits as a badge")
        XCTAssertEqual(s?.refusals, 0)
    }

    func testNoBookAndNoMacIsTheOnlyRed() {
        let s = SyncSummary.make(SyncItem.list(SyncInputs(holdsBook: false, macInReach: false)))
        XCTAssertEqual(s?.tone, .alarm)
        XCTAssertEqual(s?.line, L10n.tr("connection.unreachable"))
    }

    /// No book and no Mac, with the Mac's last answers on screen: their age
    /// is said, never left to read as now (Dec 18 sweep).
    func testNoBookShowingTheMacsLastAnswerSaysItsAge() {
        let at = Date(timeIntervalSinceNow: -3 * 3600)
        let items = SyncItem.list(SyncInputs(holdsBook: false, macInReach: false, answerAsOf: at))
        XCTAssertEqual(items.first?.tone, .alarm)
        XCTAssertEqual(items.map(\.title).last, L10n.format("connection.answer_as_of", ConnectionBanner.asOfWhen(at)))
        XCTAssertEqual(SyncItem.list(SyncInputs(holdsBook: false, macInReach: false)).count, 1, "nothing stored: no age line")
    }

    func testTheLoudestStripLeadsAndRefusalsAreCounted() {
        let s = SyncSummary.make(SyncItem.list(SyncInputs(
            macInReach: false, pendingCount: 2,
            notSavedOnMac: "Expense refused\nsecond line", notKeptOnMac: "Not kept")))
        XCTAssertEqual(s?.tone, .warn)
        XCTAssertEqual(s?.line, "Expense refused", "the first of the loudest, its first line")
        XCTAssertEqual(s?.waiting, 2)
        XCTAssertEqual(s?.refusals, 2)
    }

    func testAMacRefusalOnTheWaitingEditsIsAmberAndBadged() {
        let s = SyncSummary.make(SyncItem.list(SyncInputs(pendingCount: 1, macRefused: "refused")))
        XCTAssertEqual(s?.tone, .warn)
        XCTAssertEqual(s?.line, L10n.count("sync.pending", 1), "the waiting edits are its words")
        XCTAssertEqual(s?.waiting, 0, "so not badged again")
        XCTAssertEqual(s?.refusals, 1)
    }

    /// Khayt Cloud takes nothing until a computer has synced: the first thing
    /// the chip says, away from the shop too, and only while something waits
    /// that has no line of its own.
    func testChangesOnlyAComputerCanGetHomeAreSaidFirst() {
        let s = SyncSummary.make(SyncItem.list(SyncInputs(macInReach: false, pendingCount: 3, cloudNeedsComputer: true)))
        XCTAssertEqual(s?.tone, .warn)
        XCTAssertEqual(s?.line, L10n.tr("cloud.needs_mac.title"))
        XCTAssertEqual(s?.waiting, 3)
        XCTAssertFalse(SyncInputs(pendingCount: 0, cloudNeedsComputer: true).saysOpenAComputer, "nothing waits")
        XCTAssertFalse(SyncInputs(pendingCount: 2, waitingForTheMac: 2, cloudNeedsComputer: true).saysOpenAComputer, "said already")
        XCTAssertTrue(SyncInputs(pendingCount: 3, waitingForTheMac: 2, cloudNeedsComputer: true).saysOpenAComputer)
    }

    /// The urgent strips stand alone in the banner; so in the chip.
    func testAnUrgentStripStandsAlone() {
        let items = SyncItem.list(SyncInputs(needsPairAgain: true, macInReach: false, pendingCount: 4))
        XCTAssertEqual(items, [SyncItem(tone: .warn, title: L10n.tr("pair.again.title"))])
        XCTAssertEqual(SyncItem.list(SyncInputs(state: .unauthorized)).first?.title, L10n.tr("connection.unauthorized"))
    }

    func testEveryLanguageHasTheSheetTitle() throws {
        let bundle = Bundle(for: KhaytAPIClient.self)
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let path = try XCTUnwrap(bundle.path(forResource: lang, ofType: "lproj"), lang)
            let words = try XCTUnwrap(Bundle(path: path)).localizedString(forKey: "sync.title", value: "∅", table: nil)
            XCTAssertNotEqual(words, "∅", lang)
        }
    }
}

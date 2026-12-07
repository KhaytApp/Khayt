import Testing
import Foundation
import KhaytCore
@testable import KhaytApp

/// The help articles' Mac screenshot run (`SnapshotHelp.swift`).
///
/// An environment variable can be set on any Mac, so the run must not exist
/// in a release build at all: these hold its file and its dispatch inside
/// `#if DEBUG`, the slot table to the twelve the articles have room for, and
/// the made-up printer to a documentation address. Windowless.
@MainActor
struct HelpScreenshotsTests {

    static let sources = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "Sources/KhaytApp")

    @Test func theSlotTableIsTheTwelveTheArticlesAskFor() {
        let keys = Snapshot.helpSlots.map(\.key)
        #expect(keys == ["setup/mac", "sample/mac", "job/mac", "order-flow/stages", "quote/ways",
                         "payment/mac", "vat/mac", "printer/mac", "spools/add", "cost/where",
                         "iphone/pair", "backup/offsite"])
        #expect(Set(keys).count == 12)
        #expect(Snapshot.helpSlots.first?.file == "setup-mac.png")
        #expect(Snapshot.helpSlots.first?.article == "help/setup")
    }

    @Test func theRunnerIsADebugBuildOnly() throws {
        let text = try String(contentsOf: Self.sources.appending(path: "SnapshotHelp.swift"), encoding: .utf8)
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        let code = lines.filter { !$0.isEmpty }
        #expect(code.first == "#if DEBUG", "SnapshotHelp.swift must open with #if DEBUG")
        #expect(code.last == "#endif", "SnapshotHelp.swift must close with #endif")

        let app = try String(contentsOf: Self.sources.appending(path: "KhaytApp.swift"), encoding: .utf8)
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        let at = try #require(app.firstIndex { $0.contains("\"KHAYT_SNAPSHOT_HELP\"") })
        // The nearest conditional above the dispatch is `#if DEBUG`, and it is
        // closed only after it.
        let opener = app[..<at].lastIndex { $0.hasPrefix("#if") || $0.hasPrefix("#endif") || $0.hasPrefix("#else") }
        #expect(opener.map { app[$0] } == "#if DEBUG")
        let closer = app[at...].firstIndex { $0.hasPrefix("#endif") || $0.hasPrefix("#else") || $0.hasPrefix("#if") }
        #expect(closer.map { app[$0] } == "#endif")
    }

    @Test func theMadeUpPrinterIsAtADocumentationAddress() throws {
        let printer = try #require(Snapshot.helpPrinter())
        #expect(printer.host.hasPrefix("192.0.2."))
        #expect(printer.serial == nil)
        #expect(printer.name.contains("example"))
    }

    @Test func thePairingCardsAddressIsADocumentationAddress() {
        // The card says "enter the address below"; the runner has no LAN
        // server, so it shows a TEST-NET address (RFC 5737), never a real one,
        // and only while that slot is photographed.
        #expect(Snapshot.helpPairAddress.hasPrefix("http://192.0.2."))
        #expect(Shop.pretendLanURL == nil)
    }
}

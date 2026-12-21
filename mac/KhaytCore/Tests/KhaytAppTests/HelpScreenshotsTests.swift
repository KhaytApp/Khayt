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

    /// khaytapp.com's main-window pictures (hero and board Dec 14, calculator and inventory Dec 21):
    /// taken in the same run, kept apart from the twelve so the articles' table does not grow, and
    /// named as the site files them.
    @Test func theWebsiteSlotsAreRealWindowsApartFromTheTwelve() throws {
        #expect(Snapshot.siteSlots.map(\.key) == ["site/home-hero", "site/board", "site/calculator", "site/inventory"])
        #expect(Snapshot.siteSlots.map(\.file) == ["site-home-hero.png", "site-board.png",
                                                     "site-calculator.png", "site-inventory.png"])
        #expect(Set(Snapshot.siteSlots.map(\.key)).isDisjoint(with: Snapshot.helpSlots.map(\.key)))
        // The hero's 1920 × 1172 shape, within a pixel.
        #expect(abs(Snapshot.siteWindow.width / Snapshot.siteWindow.height - 1920.0 / 1172.0) < 0.002)
        let text = try String(contentsOf: Self.sources.appending(path: "SnapshotHelp.swift"), encoding: .utf8)
        // Each new one is the real main window at the website's size, never an offscreen render.
        for key in ["site/calculator", "site/inventory"] {
            let at = try #require(text.range(of: "case \"\(key)\":"))
            #expect(text[at.upperBound...].prefix(400).contains("await siteWindow(to: url)"), Comment(rawValue: key))
        }
        #expect(text.contains("for slot in helpSlots + siteSlots {"), "the run takes both")
        #expect(text.contains("? \"site\" : slot.article"), "the manifest marks them for the site")
        #expect(text.contains("case \"site/home-hero\":") && text.contains("case \"site/board\":"))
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

    /// The website hero (Dec 20, run 50532301830): Today said "5 printing" (the
    /// book's jobs) over a Machines card saying "Nothing is printing" (the
    /// printers' own readings, which the made-up sample printers never send).
    /// The hero now puts a reading on each machine the book prints on, so the
    /// card the hero shows lists exactly those machines, and the run clears them.
    @Test func theHeroShowsTheSamplesPrintingMachinesAsPrinting() async throws {
        let shop = Shop(source: .sample)
        await shop.load(.sample)
        let printingJobs = shop.orders.filter { $0.status == "printing" }
        #expect(!printingJobs.isEmpty, "the sample has printing jobs for Today to count")
        let busy = Set(printingJobs.compactMap(\.machineId))
        let readings = Snapshot.helpLiveReadings(shop)
        #expect(Set(readings.keys) == busy, "a reading on every machine the book prints on, and no other")
        #expect(readings.values.allSatisfy { PrinterWatch.isPrinting($0.status?.state ?? "") })
        // What the Machines card lists: the machines in use whose reading is printing.
        for (id, reading) in readings { shop.printers.setReadingForTesting(id, reading) }
        let listed = shop.siteMachinesInUse.filter {
            PrinterWatch.isPrinting(shop.printers.readings[$0.id]?.status?.state ?? "")
        }
        #expect(!listed.isEmpty, "the card no longer says nothing is printing")
        #expect(Set(listed.map { $0.id }) == busy.intersection(shop.siteMachinesInUse.map { $0.id }))
        shop.printers.clearReadingsForTesting()

        let text = try String(contentsOf: Self.sources.appending(path: "SnapshotHelp.swift"), encoding: .utf8)
        #expect(text.contains("for (id, reading) in helpLiveReadings(shop) { shop.printers.setReadingForTesting(id, reading) }"))
        #expect(text.components(separatedBy: "shop.printers.clearReadingsForTesting()").count - 1 >= 2,
                "cleared after the picture, and when the run ends")
    }
}

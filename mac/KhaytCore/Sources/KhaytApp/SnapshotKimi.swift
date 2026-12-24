#if DEBUG
import AppKit
import SwiftUI
import KhaytCore

/// NEVER MERGED (branch mac/kimi-pictures): each main screen of the Mac app once, for an outside UI review.
/// The sample shop, in memory. `<screen>-en.png`, `-ar.png`, and `-dark-en.png` from the workflow's third
/// run, whose German is made English and dark in `main.swift`: a process must not change its appearance.
extension Snapshot {
    static func captureKimi(_ shop: Shop, into dir: URL) async {
        let lang = Direction.shopLanguage()
        let rtl = Direction.rtlLanguages.contains(lang)
        let dark = ProcessInfo.processInfo.environment["KHAYT_SNAPSHOT_DARK"] == "1"
        let tail = dark ? "dark-\(lang)" : lang
        func say(_ line: String) { FileHandle.standardError.write(Data("kimi: \(line)\n".utf8)) }
        var files: [String: String] = [:]
        await shop.load(.sample)
        shop.pretendsControl = true
        await settle()
        guard let main = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil }) else { say("no main window"); return }
        main.setContentSize(NSSize(width: siteWindow.width, height: siteWindow.height))
        main.setFrameOrigin(NSPoint(x: 0, y: 0))
        await settle()
        for (id, reading) in helpLiveReadings(shop) { shop.printers.setReadingForTesting(id, reading) }
        defer {
            shop.printers.clearReadingsForTesting()
            shop.pretendsControl = false
            shop.pretendHealthPresence = nil
            Calculator.pretendOpening = nil
        }

        func place(_ name: String) -> URL { dir.appending(path: "\(name)-\(tail).png") }
        func log(_ name: String, _ ok: Bool) {
            say("\(name)-\(tail) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(name)-\(tail).png" }
        }
        func screen(_ name: String, wait: Double = 0) async {
            main.makeKeyAndOrderFront(nil)
            await settle(); await settle()
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            log(name, await helpScreencapture(main.windowNumber, to: place(name)))
        }
        func sheet<V: View>(_ name: String, _ view: V, _ size: CGSize) async {
            log(name, await helpHosted(view.background(Khayt.surface), shop: shop, rtl: rtl, size: size, to: place(name)))
        }

        shop.shelf = .dashboard
        await screen("today", wait: 1)

        shop.shelf = .jobs(nil)
        shop.jobsLayout = .list
        shop.selectJobs([])
        await screen("jobs")
        shop.jobsLayout = .board
        await screen("jobs-board")
        shop.jobsLayout = .page
        shop.selectJobs(["ORD-01041"])
        await screen("job")
        shop.selectJobs([])

        if let row = shop.orderRow("ORD-01000") { shop.jobFromModel = await shop.duplicateSeed(of: row) }
        await sheet("new-job", NewJobSheet(shop: shop), CGSize(width: NewJobSheet.width, height: 700))
        shop.jobFromModel = nil

        Calculator.pretendOpening = (presetId: shop.presets.first?.id ?? "", grams: "120", hours: "4.5")
        shop.shelf = .calculator
        await screen("calculator")
        Calculator.pretendOpening = nil

        shop.clearLibraryFilter()
        shop.libraryFlat = true
        shop.fileSelection = []
        shop.shelf = .library(nil)
        await shop.settleLibraryFacets()
        await screen("library", wait: 1)
        shop.fileSelection = ["PF-sample-falcon"]
        await screen("library-model")
        shop.fileSelection = []

        let (rows, presence) = healthRows(shop.libraryRows)
        shop.pretendLibrary(rows)
        shop.libraryRows = rows
        shop.pretendHealthPresence = presence
        shop.recountLibrarySoon()
        await shop.settleLibraryFacets()
        shop.openLibraryHealth()
        await shop.checkLibraryHealth()
        await screen("library-health", wait: 1)
        shop.libraryHealthOpen = false
        shop.pretendHealthPresence = nil
        await shop.load(.sample)
        shop.pretendsControl = true
        for (id, reading) in helpLiveReadings(shop) { shop.printers.setReadingForTesting(id, reading) }

        shop.shelf = .machines
        await screen("printers")
        if let printer = shop.machines.first {
            await sheet("printer", MachineSheet(shop: shop, existing: printer), CGSize(width: MachineSheet.width, height: 700))
        } else { say("printer: the sample has none") }

        shop.shelf = .inventory
        await screen("filament")

        shop.shelf = .customers
        shop.customerSelection = shop.shownCustomers.max { $0.owed < $1.owed }?.id
        await screen("customers")
        shop.customerSelection = nil

        if let job = shop.orders.first(where: { $0.owesAtAll && $0.paidAmount > 0.005 }) {
            await sheet("invoice", InvoiceSheet(shop: shop, subject: Shop.PendingHold(id: job.id, project: job.project)),
                        CGSize(width: 680, height: 700))
        } else { say("invoice: the sample has no part-paid job") }

        shop.shelf = .reports
        await screen("reports", wait: 2)

        for pane in [SettingsPane.general, .pricing] {
            shop.settingsPane = pane
            await sheet(pane == .general ? "settings" : "settings-pricing", SettingsWindow(shop: shop), CGSize(width: 860, height: 700))
        }
        shop.shelf = .dashboard

        let url = dir.appending(path: "manifest.json")
        var all = (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        all[tail] = files
        if let data = try? JSONSerialization.data(withJSONObject: all, options: [.prettyPrinted, .sortedKeys]) {
            // lock: system — the DEBUG-only picture runner's own manifest in KHAYT_SNAPSHOT_DIR.
            try? data.write(to: url)
        }
    }
}
#endif

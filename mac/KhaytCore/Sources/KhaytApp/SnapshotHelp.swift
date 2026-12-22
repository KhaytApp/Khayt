#if DEBUG
// Exempt from AssembledSentenceTests (WordsTests.swift): this DEBUG-only runner's
// manifest notes are written for the Website lane in English, never shown in the app,
// and are not translated on purpose.
import AppKit
import SwiftUI
import KhaytCore

/// The help articles' Mac screenshots (khayt-website draft #210).
///
///   KHAYT_SNAPSHOT_HELP=1   the twelve help slots below, on the sample shop,
///                           in the language KHAYT_LANG names, written to
///                           `$KHAYT_SNAPSHOT_DIR/<lang>/<slug>.png`, with
///                           `$KHAYT_SNAPSHOT_DIR/manifest.json` merged.
///
/// ── A DEBUG BUILD ONLY ───────────────────────────────────────────────────
///
/// An environment variable can be set on any Mac, a customer's included. So
/// this file, its dispatch in `Snapshot.run` and every hook it uses
/// (`Shop.pretendFound`, `Shop.pretendPresets`, `SpoolSheet.pretendNew`,
/// `Calculator.pretendOpening`) sit inside `#if DEBUG`: a release build does
/// not contain them (`HelpScreenshotsTests`).
///
/// ── WHY `screencapture`, NOT `capture(named:)` ───────────────────────────
///
/// The app's own capture (`cacheDisplay`) drops SwiftUI's words. The system
/// tool photographs a window by its number and keeps them — on GitHub's macOS
/// runner, where the workflow `mac-help-screenshots.yml` runs this. Each
/// sheet or settings pane is put in a plain window of its own; the Settings
/// scene is never opened (it hangs the runner).
///
/// ── ONLY MADE-UP DATA ────────────────────────────────────────────────────
///
/// The sample shop, in memory, and a printer invented here at a TEST-NET
/// documentation address (192.0.2.0/24, RFC 5737) with no serial. Nothing is
/// written to any book.
extension Snapshot {

    struct HelpSlot: Equatable {
        let key: String
        let caption: String
        /// `help/<first part of the key>`.
        var article: String { "help/" + (key.split(separator: "/").first.map(String.init) ?? key) }
        /// `setup/mac` → `setup-mac.png`.
        var file: String { key.replacingOccurrences(of: "/", with: "-") + ".png" }
    }

    /// The twelve slots the help articles have room for, in their order.
    static let helpSlots: [HelpSlot] = [
        HelpSlot(key: "setup/mac", caption: "\u{201C}Set up your shop\u{201D}, step 1 of 4: Your shop"),
        HelpSlot(key: "sample/mac", caption: "Book \u{25B8} Open, with Sample shop and This Mac \u{2014} Khayt"),
        HelpSlot(key: "job/mac", caption: "A new job, with a customer, a part and its price"),
        HelpSlot(key: "order-flow/stages", caption: "A job page, with its next-step button"),
        HelpSlot(key: "quote/ways", caption: "A quote\u{2019}s send options: link, PDF, message"),
        HelpSlot(key: "payment/mac", caption: "Record payment, with the total paid so far"),
        HelpSlot(key: "vat/mac", caption: "Settings \u{25B8} Pricing & Tax \u{25B8} Regional & Currency"),
        HelpSlot(key: "printer/mac", caption: "Find printers, with a printer found on the network"),
        HelpSlot(key: "spools/add", caption: "New Spool, filled in"),
        HelpSlot(key: "cost/where", caption: "The calculator\u{2019}s Cost rates, with a printer preset"),
        HelpSlot(key: "iphone/pair", caption: "Settings \u{25B8} Online, with the phone pairing details"),
        HelpSlot(key: "backup/offsite",
                 caption: "Settings \u{25B8} Khayt Cloud: Back up the book off this Mac every night"),
    ]

    /// The website's Mac windows (khaytapp.com: hero and board Dec 14, calculator and inventory Dec 21),
    /// taken in the same run and listed in the same manifest with `"article": "site"`. Kept apart from `helpSlots`, which are the twelve the help articles
    /// have room for. Both are the REAL main window photographed by `screencapture`, never an offscreen
    /// render: the old hero was one, and its selected sidebar row came out blue with no icon and no label.
    static let siteSlots: [HelpSlot] = [
        HelpSlot(key: "site/home-hero", caption: "The main window on Today, with the sample shop"),
        HelpSlot(key: "site/board", caption: "The production board, with the sample shop's jobs"),
        HelpSlot(key: "site/calculator", caption: "The calculator, pricing a 120 g, 4.5-hour print"),
        HelpSlot(key: "site/inventory", caption: "Inventory: what to order, consumables and the price on the shelf"),
    ]

    /// The main window's size for the website's pictures, in points: the hero's 1920 × 1172 shape.
    static let siteWindow = CGSize(width: 1280, height: 781)

    /// The made-up printer's address: TEST-NET-1, reserved for documentation.
    static let helpPrinterHost = "192.0.2.10"
    /// The Mac's address the pairing card shows (TEST-NET, RFC 5737).
    static let helpPairAddress = "http://192.0.2.20:3219/"

    /// A printer that does not exist, as a scan would report one. Decoded,
    /// because `FoundPrinter`'s memberwise initialiser is not public.
    static func helpPrinter() -> KhaytEngine.FoundPrinter? {
        let row: [String: Any] = [
            "name": "Workshop Printer (example)",
            "host": helpPrinterHost,
            "port": 7125,
            "connection": "moonraker",
            "service": "_moonraker._tcp.local",
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: row) else { return nil }
        return try? JSONDecoder().decode(KhaytEngine.FoundPrinter.self, from: data)
    }

    /// The website's pictures show the sample shop at work: Today counts the
    /// book's printing jobs ("5 printing"), while its Machines card lists only
    /// what the printers themselves report, and the sample's printers are made
    /// up and never answer, so the hero said "Nothing is printing" under
    /// "5 printing". This puts a reading in place on each machine the book has
    /// a printing job on, so both say the same thing. Only those machines: the
    /// rest stay quiet, as a real floor's do. Cleared after each picture.
    static func helpLiveReadings(_ shop: Shop, at now: Date = Date()) -> [Machine.ID: PrinterWatch.Reading] {
        var out: [Machine.ID: PrinterWatch.Reading] = [:]
        let jobs = TodayMachinesCard.printingJobs(shop)
        for (i, id) in jobs.keys.sorted().enumerated() {
            out[id] = PrinterWatch.Reading(
                status: KhaytEngine.PrinterStatus(
                    state: "printing", progress: [64, 27, 88, 41, 12][i % 5], progressSource: "layers",
                    filename: "", timeRemaining: [1.4, 3.2, 0.6, 2.1, 4.5][i % 5] * 3600,
                    tempNozzle: 215, tempBed: 60, type: "moonraker"),
                problem: nil, at: now)
        }
        return out
    }

    /// A preset the sample does not have, for the calculator's Cost rates.
    static let helpPreset: JSONValue = .object([
        "id": .string("PRE-help-example"),
        "name": .string("Example preset"),
        "wearRate": .number(0.5),
        "powerDraw": .number(150),
        "elecRate": .number(0.18),
        "laborRate": .number(40),
        "failureRate": .number(5),
        "prepTime": .number(0.25),
        "postTime": .number(0.25),
    ])

    /// Step 1 of the setup, filled in (as `ShopSetupTests.filledIn`).
    static var helpSetup: ShopSetup {
        var s = ShopSetup()
        s.currency = "SAR"
        s.electricity = 0.18
        s.chargesVat = true
        s.vatRate = 15
        let bought = Calendar(identifier: .gregorian)
            .date(from: DateComponents(year: 2026, month: 2, day: 14, hour: 12))
        s.printer = ShopSetup.Printer(name: "Bambu Lab X1 Carbon", powerDraw: 350, price: 5999,
                                      bought: bought, lifeHours: 5000)
        s.filament = ShopSetup.Filament(material: "PLA", cost: 89, weight: 1000)
        return s
    }

    // MARK: - The run

    static func captureHelp(_ shop: Shop, into dir: URL) async {
        let lang = Direction.shopLanguage()
        let rtl = Direction.rtlLanguages.contains(lang)
        let langDir = dir.appending(path: lang)
        try? FileManager.default.createDirectory(at: langDir, withIntermediateDirectories: true)
        await shop.load(.sample)
        shop.pretendsControl = true
        await settle()
        let main = NSApp.windows.first { $0.isVisible && $0.contentView != nil }
        var done: [String: (file: String, width: Int, height: Int)] = [:]
        var notes: [String] = []
        defer {
            shop.pretendsControl = false
            Shop.pretendFound = nil
            SpoolSheet.pretendNew = nil
            Calculator.pretendOpening = nil
            PairAPhone.pretendReachable = false
            shop.printers.clearReadingsForTesting()
        }

        func say(_ line: String) { FileHandle.standardError.write(Data("help: \(line)\n".utf8)) }
        func note(_ slot: HelpSlot, _ text: String) { notes.append("[\(lang)] \(slot.key): \(text)") }
        func host<V: View>(_ view: V, size: CGSize? = nil, to url: URL) async -> Bool {
            await helpHosted(view, shop: shop, rtl: rtl, size: size, to: url)
        }
        func mainWindow(to url: URL) async -> Bool {
            guard let main else { return false }
            main.makeKeyAndOrderFront(nil)
            await settle()
            await settle()
            return await helpScreencapture(main.windowNumber, to: url)
        }
        /// The main window at the website's size, on one place in the app.
        func siteWindow(to url: URL, place: () -> Void) async -> Bool {
            guard let main else { return false }
            let was = main.frame
            main.setContentSize(NSSize(width: Self.siteWindow.width, height: Self.siteWindow.height))
            place()
            await settle()
            let ok = await mainWindow(to: url)
            main.setFrame(was, display: true)
            await settle()
            return ok
        }

        for slot in helpSlots + siteSlots {
            let url = langDir.appending(path: slot.file)
            // lock: system — the DEBUG-only help runner replacing its own picture in
            // KHAYT_SNAPSHOT_DIR before retaking it; never the book or the shop's files.
            try? FileManager.default.removeItem(at: url)
            var ok = false
            switch slot.key {
            case "setup/mac":
                ok = await host(ShopSetupSheet(shop: shop, step: .shop, prefill: helpSetup), to: url)

            case "sample/mac":
                let menu = HelpBookOpenMenu(shop: shop)
                ok = await host(menu, to: url)
                note(slot, "a stand-in for the menu, which cannot be photographed: titled \u{201C}\(menu.title)\u{201D}, "
                     + "entries \(menu.entries.map { "\u{201C}\($0)\u{201D}" }.joined(separator: " and ")), "
                     + "the first ticked")

            case "job/mac":
                if let row = shop.orderRow("ORD-01000") {
                    shop.jobFromModel = await shop.duplicateSeed(of: row)
                }
                if shop.jobFromModel == nil { note(slot, "ORD-01000 could not be copied; the sheet opened empty") }
                ok = await host(NewJobSheet(shop: shop), to: url)
                shop.jobFromModel = nil

            case "order-flow/stages", "quote/ways":
                let id = slot.key == "quote/ways" ? "ORD-01005" : "ORD-01041"
                shop.shelf = .jobs(nil)
                shop.jobsLayout = .page
                shop.selectJobs([id])
                ok = await mainWindow(to: url)
                if slot.key == "quote/ways" {
                    note(slot, "the job page of quote ORD-01005 as the main window shows it; no menu is opened")
                }

            case "payment/mac":
                if let job = shop.orders.first(where: { $0.id == "ORD-01041" }) {
                    ok = await host(PaymentSheet(shop: shop, subject: Shop.PendingHold(id: job.id, project: job.project)),
                                    to: url)
                } else {
                    note(slot, "ORD-01041 is not in the sample")
                }

            case "vat/mac":
                shop.pretendVat()
                await settle()
                ok = await host(PricingPane(shop: shop), size: CGSize(width: 640, height: 700), to: url)
                await shop.load(.sample)
                shop.pretendsControl = true

            case "printer/mac":
                guard let printer = helpPrinter() else { note(slot, "the made-up printer did not decode"); break }
                Shop.pretendFound = [printer]
                ok = await host(FindPrintersSheet(shop: shop), to: url)
                Shop.pretendFound = nil

            case "spools/add":
                SpoolSheet.pretendNew = shop.spools.first
                if shop.spools.isEmpty { note(slot, "the sample has no spool; the form opened blank") }
                ok = await host(SpoolSheet(shop: shop, existing: nil), to: url)
                SpoolSheet.pretendNew = nil

            case "cost/where":
                shop.pretendPresets([helpPreset])
                Calculator.pretendOpening = (presetId: "PRE-help-example", grams: "120", hours: "4.5")
                shop.shelf = .calculator
                await settle()
                ok = await mainWindow(to: url)
                Calculator.pretendOpening = nil
                shop.shelf = .jobs(nil)
                note(slot, "the main window; the Cost rates group may sit below the fold on a short window")

            case "iphone/pair":
                PairAPhone.pretendReachable = true
                // The card says "enter the address below": a made-up one
                // (TEST-NET, RFC 5737), as the runner has no LAN server.
                Shop.pretendLanURL = Self.helpPairAddress
                defer { Shop.pretendLanURL = nil }
                shop.openPairing()
                await settle()
                ok = await host(Form { PairedPhones(shop: shop) }.formStyle(.grouped),
                                size: CGSize(width: 620, height: 520), to: url)
                shop.closePairing()
                PairAPhone.pretendReachable = false

            case "site/home-hero":
                for (id, reading) in helpLiveReadings(shop) { shop.printers.setReadingForTesting(id, reading) }
                ok = await siteWindow(to: url) { shop.shelf = .dashboard }
                shop.printers.clearReadingsForTesting()

            case "site/board":
                ok = await siteWindow(to: url) {
                    shop.shelf = .jobs(nil)
                    shop.jobsLayout = .board
                    shop.selectJobs([])
                }
                note(slot, "every job, laid out as the board")

            case "site/calculator":
                // The sample's own presets, a part filled in, so the price is worked out.
                Calculator.pretendOpening = (presetId: shop.presets.first?.id ?? "", grams: "120", hours: "4.5")
                ok = await siteWindow(to: url) { shop.shelf = .calculator }
                Calculator.pretendOpening = nil
                shop.shelf = .jobs(nil)
                if shop.presets.isEmpty { note(slot, "the sample has no preset; the calculator's own rates") }

            case "site/inventory":
                ok = await siteWindow(to: url) { shop.shelf = .inventory }
                shop.shelf = .jobs(nil)
                note(slot, "the Inventory page from its top; the sample's \(shop.spools.count) spools")

            case "backup/offsite":
                ok = await host(Form { OffsiteBackupSettings(shop: shop) }.formStyle(.grouped),
                                size: CGSize(width: 620, height: 520), to: url)
                let words = shop.words
                note(slot, "only the \u{201C}\(words.callIt("mac.offsite_title"))\u{201D} section of the Khayt Cloud pane; "
                     + "the sample is signed out of Khayt Cloud (signed in: \(shop.cloudConnected)). The nightly switch "
                     + "\u{201C}\(words.callIt("mac.offsite_on"))\u{201D} is shown, "
                     + (shop.offsite.settings.enabled ? "on" : "off") + ".")

            default:
                note(slot, "no capture written for this slot")
            }
            if ok, let size = pngSize(url) {
                done[slot.key] = (file: "\(lang)/\(slot.file)", width: size.width, height: size.height)
                say("wrote \(lang)/\(slot.file) \(size.width)x\(size.height)")
            } else {
                note(slot, "capture failed")
                say("FAILED \(slot.key)")
            }
        }
        writeHelpManifest(in: dir, lang: lang, done: done, notes: notes)
    }

    // MARK: - Photographing

    /// `view` in a plain window of its own, photographed by `screencapture`.
    /// Sized to what it holds unless `size` says, within 980 × 700.
    static func helpHosted<V: View>(_ view: V, shop: Shop, rtl: Bool, size: CGSize?, to url: URL) async -> Bool {
        let root = view
            .environment(shop)
            .environment(\.locale, shop.words.locale)
            .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
        let host = NSHostingView(rootView: root)
        let start = size ?? CGSize(width: 520, height: 400)
        let window = NSWindow(contentRect: NSRect(x: 60, y: 60, width: min(start.width, 980), height: min(start.height, 700)),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSApp.appearance
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        await settle()
        if size == nil {
            let fit = host.fittingSize
            if fit.width > 10, fit.height > 10 {
                window.setContentSize(NSSize(width: min(fit.width, 980), height: min(fit.height, 700)))
            }
        }
        await settle()
        // No field focused: a sheet opening on its first field shows that
        // field's text selected in the accent colour, which reads in an
        // article as something the reader is meant to have done.
        window.makeFirstResponder(nil)
        await settle()
        let titleBar = Int(((window.frame.height - window.contentLayoutRect.height) * window.backingScaleFactor).rounded())
        var ok = await helpScreencapture(window.windowNumber, to: url)
        // The plain window's empty title bar is not part of any sheet, and a
        // grouped Form leaves the window's blank height below its last row.
        if ok { ok = helpTrim(url, top: titleBar) }
        window.orderOut(nil)
        window.contentView = nil
        await settle()
        return ok
    }

    /// `/usr/sbin/screencapture` of one window, waited for.
    static func helpScreencapture(_ windowNumber: Int, to url: URL) async -> Bool {
        let exited: Bool = await withCheckedContinuation { done in
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            process.arguments = ["-x", "-o", "-l", String(windowNumber), url.path]
            process.terminationHandler = { done.resume(returning: $0.terminationStatus == 0) }
            do { try process.run() } catch { done.resume(returning: false) }
        }
        return exited && FileManager.default.fileExists(atPath: url.path)
    }

    /// Cut `top` pixels (the title bar) off a captured PNG, and the rows at the
    /// bottom that are all one colour (the window's background below the
    /// content), keeping a 16-pixel margin. Rewrites the file in place.
    static func helpTrim(_ url: URL, top: Int) -> Bool {
        guard let data = try? Data(contentsOf: url), let rep = NSBitmapImageRep(data: data),
              let image = rep.cgImage else { return false }
        let width = image.width, height = image.height
        guard top >= 0, top < height - 1 else { return true }
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn: Bool = pixels.withUnsafeMutableBytes { raw in
            guard let context = CGContext(data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return false }
        // Rows in the buffer run top to bottom. The window's corners are
        // rounded and transparent, so the background is read mid-width a few
        // rows up, and the 40 columns at each side are not looked at (macOS 26
        // rounds a window's bottom corners 24 pixels in, measured). A row
        // is blank when every other pixel is within 3 of the background.
        func px(_ x: Int, _ y: Int) -> (Int, Int, Int) {
            let i = (y * width + x) * 4
            return (Int(pixels[i]), Int(pixels[i + 1]), Int(pixels[i + 2]))
        }
        guard width > 120, height > 8 else { return true }
        let background = px(width / 2, height - 5)
        func blank(_ y: Int) -> Bool {
            for x in 40..<(width - 40) {
                let p = px(x, y)
                if abs(p.0 - background.0) > 3 || abs(p.1 - background.1) > 3 || abs(p.2 - background.2) > 3 { return false }
            }
            return true
        }
        var last = height - 1
        while last > top, blank(last) { last -= 1 }
        let bottom = min(height, last + 1 + 16)
        guard top > 0 || bottom < height else { return true }
        guard let cut = image.cropping(to: CGRect(x: 0, y: top, width: width, height: bottom - top)) else { return false }
        let out = NSBitmapImageRep(cgImage: cut)
        guard let png = out.representation(using: .png, properties: [:]) else { return false }
        return (try? png.write(to: url)) != nil
    }

    /// A PNG's size in pixels.
    static func pngSize(_ url: URL) -> (width: Int, height: Int)? {
        guard let data = try? Data(contentsOf: url), let rep = NSBitmapImageRep(data: data),
              rep.pixelsWide > 0, rep.pixelsHigh > 0 else { return nil }
        return (rep.pixelsWide, rep.pixelsHigh)
    }

    // MARK: - The manifest

    /// Merge this language's files into `manifest.json`. EN and AR are two
    /// processes, so what the other wrote is kept; a slot this run failed has
    /// no file for this language, and a note says so.
    static func writeHelpManifest(in dir: URL, lang: String,
                                  done: [String: (file: String, width: Int, height: Int)], notes: [String]) {
        let url = dir.appending(path: "manifest.json")
        var manifest = (try? Data(contentsOf: url))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let old = manifest["slots"] as? [[String: Any]] ?? []
        var slots: [[String: Any]] = []
        for slot in helpSlots + siteSlots {
            var entry = old.first { $0["key"] as? String == slot.key } ?? [:]
            entry["key"] = slot.key
            entry["article"] = siteSlots.contains { $0.key == slot.key } ? "site" : slot.article
            entry["screen"] = slot.caption
            var files = entry["files"] as? [String: Any] ?? [:]
            if let d = done[slot.key] {
                files[lang] = ["file": d.file, "width": d.width, "height": d.height] as [String: Any]
            } else {
                files.removeValue(forKey: lang)
            }
            entry["files"] = files
            slots.append(entry)
        }
        manifest["generatedAt"] = ISO8601DateFormatter().string(from: Date())
        manifest["app"] = "mac"
        manifest["slots"] = slots
        let kept = (manifest["notes"] as? [String] ?? []).filter { !$0.hasPrefix("[\(lang)] ") }
        manifest["notes"] = kept + notes
        guard let data = try? JSONSerialization.data(withJSONObject: manifest,
                                                     options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        else { return }
        try? data.write(to: url)
        FileHandle.standardError.write(Data("help: wrote manifest.json (\(done.count) of \(helpSlots.count + siteSlots.count) in \(lang))\n".utf8))
    }
}

/// Book ▸ Open, drawn as a menu: a real menu cannot be photographed by window
/// number. The words are the app's own (`mac.menu_book`, `mac.open_book`,
/// `mac.book_sample`, `mac.book_khayt`), the sample ticked.
struct HelpBookOpenMenu: View {
    let shop: Shop

    var title: String { shop.words.callIt("mac.menu_book") + " \u{25B8} " + shop.words.callIt("mac.open_book") }
    var sources: [Shop.Source] { [.sample, .store(.shipped)] }
    var entries: [String] { sources.map { $0.title(shop.words) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.headline)
                .padding(.horizontal, 14).padding(.vertical, 10)
            Divider()
            VStack(alignment: .leading, spacing: 2) {
                ForEach(sources) { source in
                    HStack(spacing: 8) {
                        Image(systemName: "checkmark")
                            .opacity(source == .sample ? 1 : 0)
                            .frame(width: 14)
                        Image(systemName: source.symbol).frame(width: 18)
                        Text(source.title(shop.words))
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 5)
                }
            }
            .padding(.vertical, 6)
        }
        .frame(width: 300, alignment: .leading)
        .background(.background)
    }
}
#endif

#if DEBUG
import AppKit
import SwiftUI
import KhaytCore

/// Capture pass for the UI review frames, on the sample book, in memory.
/// Nothing is written and no button is pressed.
///
///   KHAYT_SNAPSHOT_REVIEW=1   each approved frame's states as the app draws
///                             them, photographed by `screencapture` the way
///                             the help pass is (`SnapshotHelp.swift`), into
///                             `$KHAYT_SNAPSHOT_DIR/<lang>/review-*.png` with a
///                             `manifest.json`.
///
/// Run on GitHub's runner by `mac-help-screenshots.yml` with `pass: review`,
/// so a PR can set its frame beside a capture without opening anything on a
/// desk Mac.
extension Snapshot {

    static func captureReview(_ shop: Shop, into dir: URL) async {
        let lang = Direction.shopLanguage()
        let rtl = Direction.rtlLanguages.contains(lang)
        let langDir = dir.appending(path: lang)
        try? FileManager.default.createDirectory(at: langDir, withIntermediateDirectories: true)
        await shop.load(.sample)
        shop.pretendsControl = true
        await settle()
        defer { shop.pretendsControl = false }
        var files: [String: String] = [:]
        var notes: [String] = []
        func say(_ line: String) { FileHandle.standardError.write(Data("review: \(line)\n".utf8)) }

        // C1 (Figma 409:224): the money block's four states. The sample's own
        // jobs where it has one; "paid above the bill" is a fully paid job with
        // 50 more received, in memory only, as the frame's sample is.
        let live = shop.orders.filter { $0.owesAtAll }
        var scenes: [(name: String, job: Order?)] = [
            ("c1-part-paid", live.first { $0.paidAmount > 0.005 && !$0.isSettled }),
            ("c1-paid-in-full", live.first { $0.paidAmount > 0.005 && $0.isSettled }),
            ("c1-quote", shop.orders.first { $0.status == "quote" }),
        ]
        if var above = live.first(where: { $0.paidAmount > 0.005 && $0.isSettled }) {
            above.paidAfterVoid = 50
            above.overpaidIn = 50
            scenes.append(("c1-above-bill", above))
        } else {
            scenes.append(("c1-above-bill", nil))
        }
        for (name, job) in scenes {
            guard let job else { notes.append("[\(lang)] \(name): the sample has no such job"); continue }
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner replacing its own picture in
            // KHAYT_SNAPSHOT_DIR before retaking it; never the book or the shop's files.
            try? FileManager.default.removeItem(at: url)
            let split = await Invoice.cardSplit(for: job, shop: shop)
            let block = MoneyBlock(shop: shop, job: job, split: split)
                .padding(19)
                .frame(width: 380)
                .background(Khayt.surface)
            let ok = await helpHosted(block, shop: shop, rtl: rtl, size: nil, to: url)
            say("\(name) \(job.reference) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): \(job.reference), state \(MoneyBlock.state(of: job))")
        }

        // C3 (Figma 410:223): Today, with three machines printing (the menu
        // bar pass's `.several` readings, in memory), wide and then narrow
        // enough that Money and Machines stack.
        plant(.several, on: shop)
        await settle()
        for (name, width) in [("c3-today", 1280.0), ("c3-today-narrow", 860.0)] {
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let ok = await helpHosted(Dashboard(shop: shop), shop: shop, rtl: rtl,
                                      size: CGSize(width: width, height: 700), to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): Today at \(Int(width)) pt, \(TodayMoneyCard.pastPayment(shop)) past payment date")
        }
        // C2b (Figma 409:310), screen 2: the shop floor on the type roles —
        // Machines with the same three printing, and Inventory.
        let floor: [(name: String, view: AnyView)] = [
            ("c2b-machines", AnyView(Machines(shop: shop).environment(shop.cameras))),
            ("c2b-inventory", AnyView(Inventory(shop: shop))),
        ]
        for (name, view) in floor {
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let ok = await helpHosted(view, shop: shop, rtl: rtl, size: CGSize(width: 1280, height: 800), to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): \(shop.machines.count) machines, \(shop.spools.count) spools")
        }
        shop.printers.clearReadingsForTesting()

        // C2b, screen 3: the Library — its grid, and the inspector on one
        // model (the sample's falcon), as the help pass selects it.
        shop.clearLibraryFilter()
        shop.libraryFlat = true
        shop.shelf = .library(nil)
        shop.fileSelection = ["PF-sample-falcon"]
        await shop.settleLibraryFacets()
        await settle(); await settle()
        let library: [(name: String, view: AnyView, size: CGSize)] = [
            ("c2b-library-grid", AnyView(LibraryGrid(shop: shop)), CGSize(width: 1000, height: 700)),
            ("c2b-library-inspector", AnyView(LibraryInspector(shop: shop).background(Khayt.surface)),
             CGSize(width: 340, height: 1000)),
        ]
        for (name, view, size) in library {
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let ok = await helpHosted(view, shop: shop, rtl: rtl, size: size, to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): \(shop.selectedFile?.id ?? "no model selected")")
        }
        shop.fileSelection = []

        // C4 (Figma 410:327): the job page's bar, and its three menus drawn
        // open from the same items (a real menu cannot be photographed
        // offscreen). A job being worked on with an invoice, then one whose
        // invoice is voided, so the greyed items and their reasons show.
        let open = shop.orders.first {
            !$0.voided && Shop.hasInvoice($0) && $0.status == "pending" && Shop.offersProforma($0)
        } ?? shop.orders.first { !$0.voided && Shop.hasInvoice($0) }
        // The sample voids nothing, so the voided scene is that same job with
        // `voidedAt` set, decoded in memory only — the book is not touched.
        var voided = shop.orders.first { $0.voided && Shop.hasInvoice($0) }
        if voided == nil, let open, case .object(var row)? = shop.orderRow(open.id) {
            row["voidedAt"] = .string(Calendar.book.dayString(Date()))
            voided = try? JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(row)))
        }
        let c4: [(name: String, job: Order?)] = [("c4-job-actions", open), ("c4-job-actions-voided", voided)]
        for (name, job) in c4 {
            guard let job else { notes.append("[\(lang)] \(name): the sample has no such job"); continue }
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let scene = VStack(alignment: .leading, spacing: 18) {
                NextStepBar(job: job, steps: shop.pageSteps(for: job), shop: shop)
                    .padding(16)
                    .background(Khayt.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                JobActionMenusPreview(job: job, shop: shop)
            }
            .padding(20)
            .frame(width: 900, alignment: .leading)
            .background(Khayt.ground)
            let ok = await helpHosted(scene, shop: shop, rtl: rtl, size: nil, to: url)
            say("\(name) \(job.reference) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): \(job.reference), \(job.status)\(job.voided ? ", voided" : "")")
        }

        // C2b (Figma 409:310), screen 4: Reports on the type roles. The cards
        // load from the sample book themselves; the machine rows are drawn
        // from a made-up report, in memory (the page's own scroll view
        // photographs blank, so its rows are drawn alone).
        func machine(_ id: String, _ name: String, _ colour: String, jobs: Int, hours: Double, net: Double) -> String {
            let revenue = net / 0.9
            return #"{"machineId":"\#(id)","name":"\#(name)","color":"\#(colour)","jobs":\#(jobs),"revenue":\#(revenue),"materialCost":\#(revenue * 0.1),"#
                + #""linkedExpenses":0,"maintenance":0,"net":\#(net),"marginPct":\#(net > 0 ? 90 : 0),"hours":\#(hours),"measured":\#(jobs),"targetHoursPerDay":8,"utilisationPct":\#(min(120, hours / 2.4))}"#
        }
        let plRows = [machine("M1", "Workshop U1", "#0A84FF", jobs: 41, hours: 212, net: 6880),
                      machine("M2", "Bench CORE One", "#FF9F0A", jobs: 29, hours: 148, net: 4310),
                      machine("M3", "New Bambu", "#30D158", jobs: 3, hours: 0, net: 0)]
        let plText = #"{"rows":["# + plRows.joined(separator: ",")
            + #"],"totals":{"jobs":73,"revenue":12433,"materialCost":1243,"linkedExpenses":0,"maintenance":0,"net":11190,"hours":360,"measured":73}}"#
        let plReport = try? JSONDecoder().decode(KhaytEngine.MachineProfitReport.self, from: Data(plText.utf8))
        // C2b screen 5: the two densest analytics tables, from made-up
        // reports (no engine calls: the scene adds nothing to the JS ceiling).
        // Long names in both languages beside six-figure money, which is
        // where a role change would cut first.
        func product(_ id: String, _ name: String, jobs: Int, revenue: Double, hours: Double) -> String {
            let cost = revenue * 0.38, profit = revenue - cost
            return #"{"productId":"\#(id)","name":"\#(name)","jobs":\#(jobs),"revenue":\#(revenue),"cost":\#(cost),"hours":\#(hours),"profit":\#(profit),"marginPct":62,"profitPerHour":\#(hours > 0 ? profit / hours : 0)}"#
        }
        let ppRows = [product("P1", "Museum replica — Kings (full set, painted)", jobs: 12, revenue: 184_250.75, hours: 410),
                      product("P2", "مجسم الكعبة للمكتب — نسخة فاخرة", jobs: 31, revenue: 47_310.5, hours: 96),
                      product("P3", "HVAC duct adapter", jobs: 4, revenue: 2_100, hours: 18),
                      product("P4", "Untagged", jobs: 2, revenue: 0, hours: 0)]
        let ppText = #"{"rows":["# + ppRows.joined(separator: ",")
            + #"],"totals":{"revenue":233661.25,"cost":88791.28,"hours":524,"profit":144869.97,"jobs":49,"marginPct":62,"profitPerHour":276.47,"bestPerHour":null}}"#
        func client(_ id: String, _ name: String, value: Double, jobs: Int, days: Int?, quiet: Bool, share: Double) -> String {
            #"{"clientId":"\#(id)","name":"\#(name)","value":\#(value),"jobs":\#(jobs),"averageJob":\#(value / Double(max(jobs, 1))),"daysSince":\#(days.map(String.init) ?? "null"),"quiet":\#(quiet),"shareOfRevenue":\#(share),"inFlight":\#(quiet ? 0 : 12_400.5)}"#
        }
        let cvRows = [client("C1", "مؤسسة الأفق للتصميم والطباعة ثلاثية الأبعاد", value: 312_480.9, jobs: 58, days: 3, quiet: false, share: 0.41),
                      client("C2", "Northwind Architecture & Model Studio", value: 96_115, jobs: 22, days: 120, quiet: true, share: 0.13),
                      client("C3", "Sara", value: 840, jobs: 1, days: nil, quiet: false, share: 0.001)]
        let cvText = #"{"rows":["# + cvRows.joined(separator: ",")
            + #"],"totals":{"earned":760000,"clients":3,"topShare":0.41,"quiet":1}}"#
        let earns = try? JSONDecoder().decode(KhaytEngine.ProductProfit.self, from: Data(ppText.utf8))
        let worth = try? JSONDecoder().decode(KhaytEngine.ClientValue.self, from: Data(cvText.utf8))
        let reports: [(name: String, view: AnyView)] = [
            ("c2b-reports-analytics", AnyView(VStack(alignment: .leading, spacing: 18) {
                ClientValueTable(shop: shop, report: worth)
                ProductProfitTable(shop: shop, report: earns)
            }.padding(20).frame(width: 1000, alignment: .topLeading).background(Khayt.ground))),
            ("c2b-reports-cards", AnyView(VStack(alignment: .leading, spacing: 18) {
                BestUseOfPrinterCard(shop: shop, report: shop.profitPerHour)
                RevenueTrendCards(shop: shop)
                FilamentReportCards(shop: shop)
                CompletionHeatmapCard(shop: shop)
            }.padding(20).frame(width: 1000, alignment: .topLeading).background(Khayt.ground))),
            ("c2b-reports-machines", AnyView(Group {
                if let plReport { MachineProfitPage(shop: shop, report: plReport).rows(plReport) }
            }.padding(20).frame(width: 1100, alignment: .topLeading).background(Khayt.ground))),
        ]
        for (name, view) in reports {
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let ok = await helpHosted(view, shop: shop, rtl: rtl, size: nil, to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            let what = name.hasSuffix("machines")
                ? (plReport == nil ? "the made-up report did not decode" : "three made-up machines")
                : name.hasSuffix("analytics")
                ? (earns == nil || worth == nil ? "a made-up report did not decode" : "made-up customers and products")
                : "\(shop.orders.count) sample jobs"
            notes.append("[\(lang)] \(name): \(what)")
        }

        // C2b batch 6: Settings. The panes' densest sections in a grouped
        // Form of their own, at a fixed size (a Form left to size itself
        // photographs blank), as the help pass shoots the backup section.
        let settings: [(name: String, size: CGSize, view: AnyView)] = [
            ("c2b-settings-money", CGSize(width: 680, height: 1100), AnyView(Form {
                Section { ExchangeRatesSection(shop: shop) }
                Section { InvoiceNumberingSection(shop: shop) }
                Section { LoyaltyTiersSection(shop: shop) }
                Section { FixedCostsSettings(shop: shop) }
            }.formStyle(.grouped))),
            ("c2b-settings-team", CGSize(width: 680, height: 760), AnyView(Form {
                Section { TeamSettings(shop: shop) }
                Section { ApiTokensSection(shop: shop) }
            }.formStyle(.grouped))),
            // The money scene's exchange-rate list fills its frame (#3391's
            // shots), so the sections under it have one of their own.
            ("c2b-settings-numbering", CGSize(width: 680, height: 900), AnyView(Form {
                Section { InvoiceNumberingSection(shop: shop) }
                Section { LoyaltyTiersSection(shop: shop) }
                Section { FixedCostsSettings(shop: shop) }
            }.formStyle(.grouped))),
            // C2b batch 7: online. The two panes whole, as Settings shows them.
            ("c2b-online-pane", CGSize(width: 680, height: 1400), AnyView(OnlinePane(shop: shop))),
            ("c2b-online-integrations", CGSize(width: 680, height: 1100), AnyView(IntegrationsPane(shop: shop))),
        ]
        // C2b batch 8: the catalogue's densest view, a product's sheet, laid
        // flat (a scroll view photographs only what is in view).
        var flat = settings
        if case .string(let id)? = shop.productRows.first.flatMap({ row -> JSONValue? in
               if case .object(let o) = row { return o["id"] } else { return nil } }),
           let product = await shop.productForEditing(id) {
            flat.append(("c2b-catalogue-product", CGSize(width: ProductSheet.width, height: 2000),
                         AnyView(ProductSheet(shop: shop, existing: product).environment(\.photographFlat, true))))
        } else {
            notes.append("[\(lang)] c2b-catalogue-product: the sample has no product")
        }
        // C2b batch 9: the new job sheet's cost row at the sheet's width,
        // with seven- and six-figure amounts (made up, no engine), and small
        // ones beside it. The figure must never be the part that is cut.
        flat.append(("c2b-money-chips", CGSize(width: NewJobSheet.width, height: 150), AnyView(
            VStack(alignment: .leading, spacing: 14) {
                CostBreakdownRow(shop: shop, material: 1_234_567.89, machine: 987_654.32, labour: 456_789.12, buffer: 123_456.78)
                CostBreakdownRow(shop: shop, material: 245_830.50, machine: 18_420.75, labour: 96_300, buffer: 4_015.25)
                CostBreakdownRow(shop: shop, material: 12.5, machine: 3.2, labour: 0, buffer: 1.1)
            }
            .padding(20)
            .frame(width: NewJobSheet.width, alignment: .leading)
            .background(Khayt.surface))))
        // Use this Mac for cameras (Figma 386:151 A–E): the row's states, from made-up
        // values in memory; no cloud is asked and nothing is sent.
        let w = shop.words
        let machine = shop.machines.first?.name ?? "Prusa CORE One"
        let since = "2026-12-18T14:05:00.000Z"
        let camScenes: [(String, CloudCameraRow)] = [
            ("cam-up-a-this", CloudCameraRow(words: w, owner: true, on: true, known: true, busy: false,
                caption: CloudCameraSettings.caption(w, owner: true, on: true, holder: .thisComputer(since: since)),
                sending: [machine], problem: nil, set: { _ in }, flat: true)),
            ("cam-up-b-another", CloudCameraRow(words: w, owner: true, on: false, known: true, busy: false,
                caption: CloudCameraSettings.caption(w, owner: true, on: false,
                                                     holder: .another(device: "a1b2c3d4e5f6", since: since)),
                sending: [], problem: nil, set: { _ in }, flat: true)),
            ("cam-up-c-nobody", CloudCameraRow(words: w, owner: true, on: false, known: true, busy: false,
                caption: CloudCameraSettings.caption(w, owner: true, on: false, holder: .nobody),
                sending: [], problem: nil, set: { _ in }, flat: true)),
            ("cam-up-d-member", CloudCameraRow(words: w, owner: false, on: false, known: true, busy: false,
                caption: CloudCameraSettings.caption(w, owner: false, on: false, holder: .nobody),
                sending: [], problem: nil, set: { _ in }, flat: true)),
            ("cam-up-e-taken", CloudCameraRow(words: w, owner: true, on: false, known: true, busy: false,
                caption: CloudCameraSettings.caption(w, owner: true, on: false,
                                                     holder: .another(device: "a1b2c3d4e5f6", since: since)),
                sending: [], problem: "mac.cam_up_taken", set: { _ in }, flat: true)),
        ]
        for (name, row) in camScenes {
            flat.append((name, CGSize(width: 620, height: 200), AnyView(
                VStack(alignment: .leading, spacing: 8) {
                    Text(w.callIt("mac.cam_up_title")).font(TypeScale.body(weight: .semibold))
                    row
                }
                .padding(20)
                .frame(width: 620, alignment: .leading)
                .background(Khayt.surface))))
        }
        // Team: change a member's role, and Leave this shop (Figma 392:235 A, B, D).
        // A made-up team in memory, seen as the owner, a manager and a viewer;
        // the cloud is not asked. The Leave sheet empty and refused.
        func member(_ email: String, _ role: String, verified: Bool = true) -> CloudTeam.Member {
            CloudTeam.Member(email: email, role: role, verified: verified,
                             canWatchCameras: role == "viewer" ? false : true)
        }
        let team = [member("owner@sample.shop", "owner"), member("sara@sample.shop", "manager"),
                    member("lead@sample.shop", "manager"), member("floor@sample.shop", "operator"),
                    member("family@sample.shop", "viewer", verified: false)]
        let teamScenes: [(String, TeamSettings.Staged)] = [
            ("team-a-owner", .init(members: team, role: "owner", me: "owner@sample.shop")),
            ("team-b-manager", .init(members: team, role: "manager", me: "sara@sample.shop")),
            ("team-d-viewer", .init(members: team, role: "viewer", me: "family@sample.shop")),
        ]
        for (name, staged) in teamScenes {
            flat.append((name, CGSize(width: 680, height: 520), AnyView(Form {
                TeamSettings(shop: shop, staged: staged)
            }.formStyle(.grouped))))
        }
        // Team › Can watch cameras (Figma 398:151 A, B, C, D): viewer switches
        // as the owner and a manager see them, refusals under their rows, and
        // a cloud that does not send canWatchCameras.
        func viewer(_ email: String, _ on: Bool?, verified: Bool = true) -> CloudTeam.Member {
            CloudTeam.Member(email: email, role: "viewer", verified: verified, canWatchCameras: on)
        }
        let camTeam = [member("owner@sample.shop", "owner"), member("sara@sample.shop", "manager"),
                       member("floor@sample.shop", "operator"), viewer("store@sample.shop", false),
                       viewer("family@sample.shop", true, verified: false)]
        let refusedTeam = [member("owner@sample.shop", "owner"), viewer("store@sample.shop", false),
                           viewer("kiosk@sample.shop", false), viewer("tv@sample.shop", true)]
        let olderTeam = [CloudTeam.Member(email: "owner@sample.shop", role: "owner", verified: true),
                         CloudTeam.Member(email: "store@sample.shop", role: "viewer", verified: true)]
        let camScenesTeam: [(String, TeamSettings.Staged)] = [
            ("team-cam-a-owner", .init(members: camTeam, role: "owner", me: "owner@sample.shop")),
            ("team-cam-b-manager", .init(members: camTeam, role: "manager", me: "sara@sample.shop")),
            ("team-cam-c-refused", .init(members: refusedTeam, role: "owner", me: "owner@sample.shop",
                                         refusals: ["store@sample.shop": .ownerOnly, "kiosk@sample.shop": .signedOut,
                                                    "tv@sample.shop": .offline],
                                         gone: true)),
            ("team-cam-d-older", .init(members: olderTeam, role: "owner", me: "owner@sample.shop")),
        ]
        for (name, staged) in camScenesTeam {
            flat.append((name, CGSize(width: 680, height: 560), AnyView(Form {
                TeamSettings(shop: shop, staged: staged)
            }.formStyle(.grouped))))
        }
        // Adopt (Figma 399:151): phone jobs waiting on another computer, made up and in
        // memory. Frame 1 the list; 3 after a run; 4 a role that may not; the ask is an
        // alert and is the system's own.
        let adoptRows: [OwedAdopt.Row] = [
            .init(computer: "pc-workshop", label: "Workshop PC", waiting: 3,
                  ready: [.string("P1"), .string("P2"), .string("P3")], since: "2026-12-12T09:00:00.000Z"),
            .init(computer: "k7f2a9e1", label: nil, waiting: 2, ready: [.string("X1")], since: "2026-12-02T08:00:00.000Z"),
            .init(computer: "pc-front", label: "Front desk iMac", waiting: 2, ready: [], since: nil),
        ]
        let adoptScenes: [(String, InvoiceAdoptBlock.Line?, InvoiceAdoptBlock.Staged)] = [
            ("adopt-a-waiting", nil, .init(rows: adoptRows)),
            ("adopt-b-done", .done(3, w.callIt("mac.adopt_range", ["first": .string("INV-2026-0042"),
                                                                    "last": .string("INV-2026-0044")])),
             .init(rows: [adoptRows[1]])),
            ("adopt-c-changed", .changed, .init(rows: [adoptRows[1]])),
            ("adopt-c-failed", .failed, .init(rows: [adoptRows[1]])),
            ("adopt-d-refused", nil, .init(rows: [adoptRows[0]], refused: w.callIt("mac.lock_not_allowed"))),
        ]
        // Frame 2, the ask: an app sheet with Cancel the default (Fable on #3501).
        flat.append(("adopt-e-ask", CGSize(width: 480, height: 240), AnyView(
            AdoptAskSheet(words: w, ask: .init(row: adoptRows[0], name: "Workshop PC",
                                               numbers: ["INV-2026-0042", "INV-2026-0043", "INV-2026-0044"]),
                          cancel: {}, confirm: {}).background(Khayt.surface))))
        for (name, line, staged) in adoptScenes {
            flat.append((name, CGSize(width: 680, height: 380), AnyView(Form {
                InvoiceAdoptBlock(shop: shop, line: line, staged: staged)
            }.formStyle(.grouped))))
        }
        flat.append(("team-d-leave", CGSize(width: 420, height: 240), AnyView(
            LeaveShopSheet(shop: shop).background(Khayt.surface))))
        flat.append(("team-d-leave-wrong", CGSize(width: 420, height: 280), AnyView(
            LeaveShopSheet(shop: shop, password: "made-up", problem: w.callIt("mac.team_leave_wrong_password"))
                .background(Khayt.surface))))
        // J11 B2: "May cancel jobs" on the paired phones (Figma 318:310 off,
        // 318:348 on, 318:388 Arabic on). The frames' four phones, made up and
        // in memory; the tick under the manager's row only, as the owner sees it.
        let now = Date()
        func phone(_ id: String, _ name: String, code: Bool, role: String?, days: Double) -> LanDevices.Listed {
            var p = LanDevices.Listed(id: id, name: name, createdAt: now.addingTimeInterval(-86_400 * 20),
                                      lastSeenAt: now.addingTimeInterval(-86_400 * days))
            p.codePaired = code; p.role = role; p.rolesVersion = code ? 1 : nil
            return p
        }
        let phones: [(LanDevices.Listed, String)] = [
            (phone("p1", "Turki's iPhone", code: false, role: nil, days: 0), "owner"),
            (phone("p2", "Reem's iPhone", code: true, role: "operator", days: 0), "operator"),
            (phone("p3", "Workshop iPad", code: true, role: "viewer", days: 27), "viewer"),
            (phone("p4", "Faisal's iPhone", code: true, role: "manager", days: 26), "manager"),
        ]
        let roles = ["viewer", "operator", "manager", "owner"]
        for (name, ticked) in [("j11-phones-may-cancel-off", false), ("j11-phones-may-cancel-on", true)] {
            flat.append((name, CGSize(width: 680, height: 560), AnyView(
                VStack(alignment: .leading, spacing: 10) {
                    Text(shop.words.callIt("mac.phones_title")).font(TypeScale.title())
                    ForEach(phones, id: \.0.id) { phone, role in
                        PairedPhoneRow(phone: phone, role: role, settable: phone.codePaired ? roles : ["owner"],
                                       mayRemove: true, words: shop.words)
                        if role == "manager" { PhoneCancelGrantRow(ticked: ticked, words: shop.words) }
                        Divider()
                    }
                    Text(shop.words.callIt("mac.phones_roles_note"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(24)
                .frame(width: 680, alignment: .topLeading)
                .background(Khayt.surface)
                .environment(\.photographFlat, true))))
        }
        // C2b batch 10: the money sheets themselves, on the sample's part-paid
        // job, as they open (nothing typed, nothing pressed), so a cut figure
        // in payment, plan, invoice or reversal shows in a shot.
        if let job = live.first(where: { $0.paidAmount > 0.005 && !$0.isSettled }) {
            let hold = Shop.PendingHold(id: job.id, project: job.project)
            flat.append(("c2b-sheet-payment", CGSize(width: PaymentSheet.width, height: 560),
                         AnyView(PaymentSheet(shop: shop, subject: hold).background(Khayt.surface))))
            flat.append(("c2b-sheet-plan", CGSize(width: 640, height: 520),
                         AnyView(PaymentPlanSheet(shop: shop, job: job).background(Khayt.surface))))
            flat.append(("c2b-sheet-invoice", CGSize(width: 620, height: 520),
                         AnyView(InvoiceSheet(shop: shop, subject: hold).background(Khayt.surface))))
            flat.append(("c2b-sheet-void", CGSize(width: VoidInvoiceSheet.width, height: 380),
                         AnyView(VoidInvoiceSheet(shop: shop, subject: hold).background(Khayt.surface))))
            flat.append(("c2b-sheet-credit-note", CGSize(width: CreditNoteSheet.width, height: 420),
                         AnyView(CreditNoteSheet(shop: shop, subject: hold).background(Khayt.surface))))
        } else {
            notes.append("[\(lang)] c2b-sheet-*: the sample has no part-paid job")
        }
        // 4b (Figma 268:151 frame C): the larger live view PLAYING a camera's
        // MJPEG stream. A made-up crowsnest camera with a stream and no still,
        // so the shared rule must pick the stream (said in a note if it does
        // not). Its frame is a drawn picture sent through the player's own
        // frame cutter as MJPEG bytes; nothing is dialled.
        if let cam = Self.streamCamera() {
            if case .stream? = CameraFeed.feed(machine: Camera.feedRecord(cam), place: .live) {} else {
                notes.append("[\(lang)] camera-live-stream: the rule did not pick the stream")
            }
            var bytes = Data("--frame\r\nContent-Type: image/jpeg\r\n\r\n".utf8) + Self.streamFrame() + Data("\r\n--frame\r\n".utf8)
            if let frame = MjpegStream.frames(&bytes).first {
                shop.cameras.setFrameForTesting(cam.id, .picture(frame))
                flat.append(("camera-live-stream", CGSize(width: 762, height: 600),
                             AnyView(CameraLiveView(machine: cam, shop: shop, close: {}).background(Khayt.surface))))
            } else {
                notes.append("[\(lang)] camera-live-stream: no frame came out of the stream bytes")
            }
        }
        // QC severity (Figma 324:151: QC-A English, QC-AR Arabic): the Fail QC
        // sheet as it opens, Major chosen, on a sample job. Nothing is pressed.
        if let job = shop.orders.first {
            flat.append(("qc-fail-severity", CGSize(width: QcFailSheet.width, height: shop.qcReprintFlow ? 470 : 300),
                         AnyView(QcFailSheet(shop: shop, subject: Shop.PendingHold(id: job.id, project: job.project))
                            .background(Khayt.surface))))
        }
        // Report a problem or idea (Figma 356:151): R-A the first report, R-A2
        // on the list with a GitHub link waiting for its code, R-B not signed
        // in, R-D sent. Made-up answers; nothing asks the cloud.
        let reportText = "The Jobs board scrolls back to the top every time a printer finishes."
        flat.append(("report-a", CGSize(width: ReportSheet.width, height: 820),
                     AnyView(ReportSheet(shop: shop, start: .form, text: reportText).environment(\.photographFlat, true).background(Khayt.surface))))
        let listed = BetaThanks.Me(handle: "Reem P.", showGithub: true, points: 14, rank: 3,
                                   githubPending: "reem-prints", githubCode: "7KQ2M9XD", githubVerified: false)
        flat.append(("report-a2", CGSize(width: ReportSheet.width, height: 920),
                     AnyView(ReportSheet(shop: shop, start: .form, me: listed, text: reportText).environment(\.photographFlat, true).background(Khayt.surface))))
        flat.append(("report-b", CGSize(width: ReportSheet.width, height: 260),
                     AnyView(ReportSheet(shop: shop, start: .web(.signedOut)).environment(\.photographFlat, true).background(Khayt.surface))))
        flat.append(("report-d", CGSize(width: ReportSheet.width, height: 300),
                     AnyView(ReportSheet(shop: shop, start: .sent(.init(id: "KR-2F81"), listed)).environment(\.photographFlat, true).background(Khayt.surface))))
        for (name, size, view) in flat {
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let ok = await helpHosted(view, shop: shop, rtl: rtl, size: size, to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): the sample shop's settings")
        }
        // Unlock with the recovery key (Figma 402:151 frames 2 and 3): the form
        // filled in, then refused with the wrong key. Made-up text in fields that
        // show only dots; nothing is sent, and the refusal is put back after.
        let recoverScenes: [(String, String?)] = [
            ("recover-a-filled", nil),
            ("recover-b-wrong-key", shop.words.callIt(Shop.RecoverRefusal.wrongKey.wordKey)),
        ]
        for (name, problem) in recoverScenes {
            shop.cloudProblem = problem
            let url = langDir.appending(path: "review-\(name).png")
            // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
            try? FileManager.default.removeItem(at: url)
            let form = CloudRecoverForm(shop: shop, email: .constant("owner@sample.shop"), password: .constant("sample-pass"),
                                        recoveryKey: .constant("SAMP-LEKE-YNOT-REAL"), newPassphrase: .constant("sample-new"),
                                        newPassphraseAgain: .constant("sample-new"), ready: true, cancel: {}, save: {},
                                        clearsProblem: false)
                .environment(\.photographFlat, true).background(Khayt.surface)
            let ok = await helpHosted(AnyView(form), shop: shop, rtl: rtl, size: CGSize(width: 480, height: problem == nil ? 420 : 460), to: url)
            say("\(name) \(ok ? "ok" : "FAILED")")
            if ok { files[name] = "\(lang)/review-\(name).png" }
            notes.append("[\(lang)] \(name): Figma 402:151, made-up fields, nothing sent")
        }
        shop.cloudProblem = nil

        // A web order without a known price: the job list, the job, the Online orders sheet
        // and the arrival banner's sentence. The sample's newest open job, changed in memory only.
        if let unpriced = shop.orders.filter({ $0.owesAtAll && $0.paidAmount <= 0.005 }).max(by: { $0.date < $1.date }) {
            shop.pretendWebOrderWithoutPrice(unpriced.id, reference: "#1042")
            shop.shelf = .jobs(nil)
            await settle()
            let job = shop.orders.first { $0.id == unpriced.id } ?? unpriced
            let said = shop.webStoreArrivedText([WebStoreArrival(intakeId: "1042", reference: "#1042", jobId: job.id,
                                                                 customer: job.client, automatic: true)])
            let priceless: [(name: String, view: AnyView, size: CGSize?)] = [
                ("price-to-set-list", AnyView(OrdersTable(shop: shop)), CGSize(width: 980, height: 600)),
                ("price-to-set-job", AnyView(MoneyBlock(shop: shop, job: job, split: nil)
                    .padding(19).frame(width: 380).background(Khayt.surface)), nil),
                ("price-to-set-sheet", AnyView(OnlineOrdersSheet(shop: shop).background(Khayt.surface)),
                 CGSize(width: 520, height: 420)),
                ("price-to-set-banner", AnyView(Text(said).font(TypeScale.body()).padding(19)
                    .frame(width: 520, alignment: .leading).background(Khayt.surface)), nil),
            ]
            for (name, view, size) in priceless {
                let url = langDir.appending(path: "review-\(name).png")
                // lock: system — the DEBUG-only review runner's own picture in KHAYT_SNAPSHOT_DIR.
                try? FileManager.default.removeItem(at: url)
                let ok = await helpHosted(view, shop: shop, rtl: rtl, size: size, to: url)
                say("\(name) \(ok ? "ok" : "FAILED")")
                if ok { files[name] = "\(lang)/review-\(name).png" }
                notes.append("[\(lang)] \(name): \(job.reference), price to be set, in memory")
            }
        } else {
            notes.append("[\(lang)] price-to-set: the sample has no unpaid open job")
        }

        let url = dir.appending(path: "manifest.json")
        var manifest = (try? Data(contentsOf: url))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        var all = manifest["files"] as? [String: [String: String]] ?? [:]
        all[lang] = files
        manifest["app"] = "mac"
        manifest["pass"] = "review"
        manifest["generatedAt"] = ISO8601DateFormatter().string(from: Date())
        manifest["files"] = all
        manifest["notes"] = (manifest["notes"] as? [String] ?? []).filter { !$0.hasPrefix("[\(lang)] ") } + notes
        if let data = try? JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys]) {
            // lock: system — the DEBUG-only review runner's own manifest in KHAYT_SNAPSHOT_DIR.
            try? data.write(to: url)
        }
    }

    /// A crowsnest camera on a Klipper printer: a stream, no still. Made up,
    /// in memory, never dialled (the review runner starts no poller).
    static func streamCamera() -> Machine? {
        try? JSONDecoder().decode(Machine.self, from: Data(#"""
            {"id":"MACH-voron","name":"Voron 2.4","status":"printing",
             "printerApi":{"type":"moonraker","host":"192.168.1.52"},
             "webcam":{"enabled":true,"streamUrl":"http://192.168.1.52/webcam/?action=stream","streamType":"mjpeg"}}
            """#.utf8))
    }

    /// One 16:9 frame of a print in progress, as a JPEG: a bed, a part on it, the gantry above.
    static func streamFrame() -> Data {
        let size = NSSize(width: 1280, height: 720)
        let image = NSImage(size: size)
        image.lockFocus()
        NSColor(calibratedRed: 0.16, green: 0.18, blue: 0.21, alpha: 1).setFill()
        NSRect(origin: .zero, size: size).fill()
        NSColor(calibratedWhite: 0.32, alpha: 1).setFill()
        NSRect(x: 160, y: 60, width: 960, height: 300).fill()
        NSColor(calibratedRed: 0.86, green: 0.42, blue: 0.16, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 520, y: 200, width: 240, height: 180), xRadius: 18, yRadius: 18).fill()
        NSColor(calibratedWhite: 0.72, alpha: 1).setFill()
        NSRect(x: 0, y: 560, width: 1280, height: 26).fill()
        NSRect(x: 600, y: 470, width: 80, height: 90).fill()
        image.unlockFocus()
        guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { return Data() }
        return jpeg
    }
}
#endif

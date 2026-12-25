import SwiftUI
import AppKit
import KhaytCore

/// Writing a printer down, or correcting one.
///
/// The record is `lib/machine-edit.js`'s, and so is what picking a model fills
/// in — the bed, the colours, the power, and what the nozzle is made of, which
/// is the point of Khayt's catalogue knowing it: an X1C ships hardened steel
/// and an MK4S ships brass, a ten-fold difference in expected life.
///
/// ── THE CONNECTION, WHICH THIS SHEET USED TO REFUSE TO OFFER ─────────────
///
/// This header used to say the printer's API belonged "with the polling this
/// app does not do yet". That stopped being true: the app polls, watches,
/// raises alerts and draws a band off live readings. What had not changed was
/// that there was nowhere to TYPE an address — so a shop could add a printer
/// and had no way at all to link it, and the machines that did work only did
/// so because Electron had written them.
///
/// The old sentence carried one condition worth keeping: "a screen that writes
/// connection settings it cannot test is worse than one that does not offer
/// them". So this one tests them, against the printer, before the shop leaves.
///
/// The camera is here too, under the connection, because it depends on it: the
/// address is normalised against the printer's host, the credential that
/// fetches a still is the printer's, and a snapshot may only be fetched from
/// that same host at all.
///
/// The downtime blocks are still carried through untouched.
struct MachineSheet: View {
    /// How wide this sheet is. A CONSTANT rather than a number in the body,
    /// because `SnapshotTests` photographs the sheet at a size of its own and
    /// the two silently disagreed: the sheet grew and the picture kept the old
    /// width, so the render came back cropped down the middle with no failure.
    static let width: CGFloat = 480

    let shop: Shop
    let existing: Machine?
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    /// What kind of machine this is. `fdm` because every machine recorded
    /// before Khayt could ask genuinely is one — see `lib/machine-kinds.js`.
    @State private var kind = "fdm"
    @State private var kinds: [KhaytEngine.MachineKind] = []
    // The colour a new machine starts with, before the shop picks one. The
    // app's own, so a printer added and left alone still looks like it belongs
    // to Khayt rather than to whatever SwiftUI's `.blue` happens to be.
    @State private var swatch = Khayt.brand
    /// Which of the shop's sites it stands in; empty for none.
    @State private var locationId = ""
    @State private var model = ""
    @State private var search = ""
    @State private var nozzleDiameter: Double = 0.4
    @State private var powerDraw: Double = 0
    /// What the machine's plug measured it drawing, over its recent prints —
    /// offered beside the typed wattage, never applied without "Use this".
    @State private var measuredPower: KhaytEngine.PowerSuggestion?
    @State private var targetHours: Double = 0
    @State private var clearsOwnBed = false
    @State private var nozzleMaterial = "brass"
    @State private var nozzleInstalled: Date?
    @State private var nozzleThreshold: Double = 0
    @State private var nozzleAtInstall: Double = 0
    // ── The connection ───────────────────────────────────────────────────
    @State private var apiType = ""
    @State private var apiHost = ""
    @State private var apiPort = 0
    /// What the shop has TYPED. Empty means "leave what is stored alone" —
    /// the plaintext is never loaded into this sheet, so blank cannot mean
    /// "no key". `forgetKey` is how a shop says that on purpose.
    @State private var apiKey = ""
    /// Which pane is open. Not `@SceneStorage`: two machines edited in one
    /// session are two different questions, and reopening on "Upkeep" because
    /// the last machine needed a nozzle is answering the wrong one.
    @State private var pane = MachineSheet.opensOn
    /// Which tab the sheet opens on. Always the printer's, except for the
    /// snapshot run, which photographs the Connection tab as well — the only
    /// way the camera and plug sections there are ever seen before they ship.
    static var opensOn = "printer"
    /// What the snapshot runner opens the camera section with: an offer a
    /// look would have found. Nil outside it.
    static var pretendOffer: CameraOffer?
    static var pretendNote: String?

    // The camera. `camSnapshot` may be typed as a path — `/webcam/?action=snapshot`
    // — and the shared rule makes it absolute against the printer's host.
    @State private var camEnabled = false
    @State private var camSnapshot = ""
    @State private var camRotate = 0
    @State private var camFlipH = false
    @State private var camFlipV = false
    /// What a probe found, or why it did not. Cleared by the next attempt.
    @State private var camNote: String? = MachineSheet.pretendNote
    @State private var camLooking = false
    /// A camera a look found that is not the one saved — offered, never applied.
    @State private var camOffer: CameraOffer? = MachineSheet.pretendOffer
    /// The look in flight, so the sheet's own quiet look can give way to Find
    /// and neither outlives the sheet.
    @State private var camLook: Task<Void, Never>?
    /// The quiet look runs once per sheet, not on every `.task` re-run.
    @State private var camLookedOnce = false

    /// When this machine is out of action. Loaded from the record and written
    /// back through the shared rule, which drops a window that cannot be read.
    @State private var downtime: [Shop.DowntimeBlock] = []
    // The smart plug. Secrets typed here are sealed on save; blank keeps what
    // is stored, as the printer's key does.
    @State private var plugType = "none"
    @State private var plugHost = ""
    @State private var plugEntity = ""
    @State private var plugUser = ""
    @State private var plugToken = ""
    @State private var plugPassword = ""
    @State private var plugAutoOff = false
    @State private var plugDelay: Double = 10
    /// What is in each head, typed by the shop. See `LoadedRow`.
    @State private var loadedRows: [LoadedRow] = []
    @State private var hasStoredKey = false
    @State private var forgetKey = false
    /// What a Bambu or an Elegoo is addressed by on its own transport — the
    /// serial on a Bambu, the mainboard id on SDCP. Not a secret.
    @State private var apiSerial = ""
    /// Which printer, on a Repetier-Server running several.
    @State private var apiSlug = ""
    /// A Bambu's LAN access code, as TYPED — the same rules as the key.
    @State private var accessCode = ""
    @State private var hasStoredCode = false
    @State private var forgetCode = false
    @State private var testing = false
    /// What the printer said, or why it could not be reached.
    @State private var testSaid: String?
    @State private var testWorked = false
    /// Why the last Save did not happen, said in the sheet — which stays open.
    @State private var saveProblem: String?
    /// A save in flight, so a second press does not race the first.
    @State private var saving = false
    /// Under service, retire or delete, asked from the footer's Status menu.
    /// Held here rather than on the shop: a sheet is up, and the window's own
    /// dialogs cannot be shown over it.
    @State private var lifeAsk: MachineAsk?
    @FocusState private var focused: Bool

    // ── What it cost, and how long it should last ───────────────────────
    //
    // `lib/depreciation.js`. A price of nothing means no depreciation at all,
    // and the machine is quoted at its flat wear rate as it always was.
    @State private var depPrice: Double = 0
    @State private var depBought: Date?
    @State private var depLife: Double = 0
    /// `hours` or `years` — the shop's choice of how to say it.
    @State private var depUnit = "hours"
    @State private var depResidual: Double = 0
    /// `perHour` or `straightLine`.
    @State private var depMethod = "perHour"
    @State private var depMonthly: Double = 0
    /// What the rule makes of the figures on screen, as they are typed.
    @State private var depPreview: KhaytEngine.MachineValue?
    /// The fields `depPreview` was worked out for; while it trails
    /// `depSignature`, the preview is still being asked for.
    @State private var depPreviewFor: String?

    private var isNew: Bool { existing == nil }

    /// The catalogue, narrowed by what has been typed. Everything when nothing
    /// has: a shop that has not typed yet is browsing, not searching.
    private var matches: [CatalogPrinter] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return shop.catalog }
        return shop.catalog.filter { $0.name.lowercased().contains(q) }
    }

    var body: some View {
        // The tallest sheet in the app — 36 fields. A sheet cannot be moved, so
        // without this its buttons sit below the screen. See `SheetFrame`.
        SheetFrame(width: Self.width) {
            Text(said(isNew ? "mach.add" : "mach.edit",
                       isNew ? "mac.mach_add_machine" : "mac.mach_edit_machine")).font(TypeScale.title())

            // §6: TABS ABOVE TWELVE FIELDS, AND NEVER AT OR BELOW.
            //
            // Both halves apply here and this sheet moves between them: a
            // filament printer Khayt can talk to asks sixteen questions and
            // earns panes; the same sheet for a laser cutter asks seven — no
            // protocol in this repo, no nozzle to wear — and panes over seven
            // fields would be §6 failing in the other direction, a short form
            // pretending to be a preferences window.
            if tabbed {
                SheetPanes(panes: panesForKind, chosen: $pane, words: shop.words) { id in
                    VStack(alignment: .leading, spacing: 14) {
                        switch id {
                        case "connection": connectionPane
                        case "upkeep":     upkeepPane
                        case "value":      valuePane
                        default:           printerPane
                        }
                    }
                    .padding(.top, 14)
                }
            } else {
                printerPane
                if polled { LayerRule(); connectionPane }
                LayerRule()
                upkeepPane
                LayerRule()
                valuePane
            }
        } footer: {
            HStack {
                // The printer's working life, for one already in the book.
                // Each acts on the book straight away and closes the sheet —
                // anything typed above and not saved is not part of it.
                if let existing, shop.canMoveJobs {
                    Menu(shop.words.callIt("mac.life_status")) {
                        MachineLifeItems(machine: shop.machines.first { $0.id == existing.id } ?? existing,
                                         shop: shop, acted: { dismiss() }) { kind in
                            Task { lifeAsk = await shop.question(kind, about: existing) }
                        }
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                }
                if let saveProblem {
                    Text(saveProblem)
                        .font(TypeScale.caption()).foregroundStyle(Khayt.late)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save"), action: commit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .task {
            await shop.readCatalog()
            kinds = await shop.machineKindChoices()
            if let existing { measuredPower = await shop.measuredPowerDraw(existing.id) }
            // A machine opened with no working camera saved is looked at once,
            // quietly: the shop's U1 has a dead `:8080` address switched off,
            // and its camera is one GET away. Only on a real book — the sample
            // shop's printers are not on this network.
            if !camLookedOnce, existing != nil, shop.source.build != nil, !(camEnabled && !camSnapshot.isEmpty),
               ["moonraker", "octoprint", "prusalink"].contains(apiType),
               !apiHost.trimmingCharacters(in: .whitespaces).isEmpty {
                camLookedOnce = true
                findCamera(quiet: true)
            }
        }
        .onAppear(perform: fill)
        // A look still running when the sheet goes would write into a sheet
        // nobody is looking at, and keep asking the printer for nothing.
        .onDisappear { camLook?.cancel(); camLook = nil; camLooking = false }
        .machineLifeDialogs(shop: shop, ask: $lifeAsk) { dismiss() }
    }

    /// The catalogue model this sheet is about to apply, if any.
    @State private var chosen: String?

    // MARK: - The three panes — §6, and the design's own names

    /// Printer · Connection · Upkeep, in the order a shop meets them.
    static let panes: [Pane] = [
        .init(id: "printer", titleKey: "mac.pane_printer"),
        .init(id: "connection", titleKey: "mac.pane_connection"),
        .init(id: "upkeep", titleKey: "mac.pane_upkeep"),
        .init(id: "value", titleKey: "mac.pane_value"),
    ]

    /// The same panes, the first one named for what the machine is.
    private var panesForKind: [Pane] {
        Self.panes.map { $0.id == "printer" && !Self.isPrinter(kind)
            ? Pane(id: $0.id, titleKey: "mac.pane_machine", problems: $0.problems) : $0 }
    }

    /// Is a machine of this kind a PRINTER? A laser cutter and a CNC router
    /// are not (`lib/machine-kinds.js`), and the sheet called a laser "Edit
    /// Printer", "Printer name", "Printer model" (alpha.56 review). Filament,
    /// resin and UV are all printers.
    static func isPrinter(_ kind: String) -> Bool { ["fdm", "resin", "uv"].contains(kind) }

    /// The printer's word, or the machine's, by the kind being edited.
    private func said(_ printerKey: String, _ machineKey: String) -> String {
        shop.words.callIt(Self.isPrinter(kind) ? printerKey : machineKey)
    }

    /// What this sheet is actually asking, which is not a constant.
    ///
    /// The design's table counted 13. That is the filament-printer-with-a-
    /// protocol case; `lib/machine-kinds.js` says a laser cutter has no
    /// protocol here and nothing on it wears like a nozzle, so the same sheet
    /// asks seven. §6's rule is about the form in front of the person, so the
    /// count has to be too.
    private var fieldCount: Int {
        var n = 6                                // name, kind, model, colour, power, target hours
        if shows("nozzleDiameter") { n += 1 }    // nozzle size
        if polled { n += 5 }                     // protocol, host, port, key, and the camera block
        n += 1                                   // the downtime log
        if shows("nozzleDiameter") { n += 3 }    // fitment, installed on, replace after
        n += 1                                   // what it cost — one block, like the camera
        return n
    }

    private var tabbed: Bool { SheetMap.Sheet.earnsTabs(fieldCount) }

    /// What the machine IS.
    @ViewBuilder private var printerPane: some View {

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(said("mach.name", "mac.mach_name_machine")).foregroundStyle(.secondary)
                    TextField(said("mach.name_ph", "mac.mach_name_ph_machine"), text: $name)
                        .textFieldStyle(.roundedBorder).focused($focused)
                }
                // FIRST, because it decides what the rest of this sheet is
                // asking about. A nozzle diameter is a question for a filament
                // printer and nonsense for a laser cutter, and a form that asks
                // it anyway is a form that records nonsense.
                GridRow {
                    Text(shop.words.callIt("mach.kind")).foregroundStyle(.secondary)
                    Picker("", selection: $kind) {
                        ForEach(kinds) { choice in
                            Text(shop.words.callIt(choice.nameKey)).tag(choice.kind)
                        }
                    }
                    .labelsHidden()
                    .fixedSize()
                }
                GridRow {
                    Text(said("mach.printer_model", "mac.mach_model_machine")).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            TextField(said("mach.printer_model_ph", "mac.mach_model_ph_machine"), text: $search)
                                .textFieldStyle(.roundedBorder)
                            Menu {
                                if matches.isEmpty {
                                    Text(shop.words.callIt("mac.not_found"))
                                } else {
                                    // Capped: a menu of two hundred printers is
                                    // a list nobody scrolls. Typing narrows it.
                                    ForEach(matches.prefix(40)) { printer in
                                        Button(printer.name) { pick(printer) }
                                    }
                                }
                            } label: { Image(systemName: "list.bullet") }
                                .menuStyle(.borderlessButton).fixedSize()
                                .help(shop.words.callIt("mac.pick_from_list"))
                                .accessibilityLabel(shop.words.callIt("mac.pick_from_list"))
                        }
                        // What the catalogue has checked about the model —
                        // and, by what is missing, what it has not.
                        Text(model.isEmpty ? said("mach.printer_model_hint", "mac.mach_model_hint_machine") : model)
                            .font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mach.color")).foregroundStyle(.secondary)
                    ColorPicker("", selection: $swatch, supportsOpacity: false).labelsHidden()
                }
                // Only for a shop that has sites — or a machine still naming
                // one, so the sheet can say so and offer None.
                if !shop.locations.isEmpty || !locationId.isEmpty {
                    GridRow {
                        Text(shop.words.callIt("mach.location")).foregroundStyle(.secondary)
                        Picker("", selection: $locationId) {
                            Text(shop.words.callIt("mac.location_none")).tag("")
                            ForEach(shop.locations) { loc in Text(loc.name).tag(loc.id) }
                            // An id the book no longer has (a location deleted
                            // by an older build) is a real value of the field,
                            // and a Picker with no tag for its selection draws
                            // blank. Shown, so None is a choice and not a guess.
                            if !locationId.isEmpty && shop.locationName(locationId) == nil {
                                Text(shop.words.callIt("mac.location_gone")).tag(locationId)
                            }
                        }
                        .labelsHidden()
                        .fixedSize()
                    }
                }
                // WHAT EACH HEAD HOLDS, for a printer that CAN say (a Snapmaker
                // U1's spool tags, or its own word for what is loaded), and
                // which of the shop's spools that is (page 25, frames 1 and 2).
                // It shows nothing for a printer that reports neither. Its
                // buttons write at once, apart from this sheet's Save: a link
                // is a note on the machine, not an edit of the form.
                if let existing, existing.printerApi?.type == "moonraker" {
                    GridRow(alignment: .top) {
                        Text(shop.words.callIt("mach.heads_title")).foregroundStyle(.secondary)
                        MachineHeadsSection(shop: shop, machineId: existing.id)
                    }
                }
                // WHAT IS LOADED, for a printer that cannot say. The library's
                // "Ready on" chip reads it; a printer that reports its spools
                // (a U1) is read instead, so for those this is only a fallback.
                if kind == "fdm" {
                    GridRow(alignment: .top) {
                        Text(shop.words.callIt("mach.loaded")).foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach($loadedRows.byID) { $row in
                                HStack(spacing: 8) {
                                    Toggle(shop.words.callIt("mach.head_n", ["n": .number(Double(row.id + 1))]),
                                           isOn: $row.on)
                                        // One width for every head, or "Head 1"
                                        // is narrower and its row's fields sit
                                        // out of line with the rest.
                                        .frame(minWidth: 90, alignment: .leading)
                                    ColorPicker("", selection: $row.colour, supportsOpacity: false)
                                        .labelsHidden().disabled(!row.on)
                                    TextField("PLA", text: $row.material)
                                        .textFieldStyle(.roundedBorder).frame(width: 110)
                                        .disabled(!row.on)
                                }
                            }
                            Text(shop.words.callIt("mach.loaded_hint"))
                                .font(TypeScale.body()).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                // A nozzle diameter is a question for a filament printer and
                // nonsense for a laser cutter. A form that asks it anyway is a
                // form that records nonsense.
                if shows("nozzleDiameter") {
                    GridRow {
                        Text(shop.words.callIt("mac.nozzle")).foregroundStyle(.secondary)
                        HStack(spacing: 4) {
                            TextField("", value: $nozzleDiameter,
                                      format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                                .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 70)
                            Text(shop.words.callIt("mac.unit_mm")).foregroundStyle(.secondary)
                        }
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mac.power")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $powerDraw, format: .number.locale(Money.digits).precision(.fractionLength(0)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 70)
                        Text(shop.words.callIt("mac.unit_watts")).foregroundStyle(.secondary)
                    }
                }
                if let measured = measuredPower, Int(saturating: measured.watts) != Int(saturating: powerDraw) {
                    GridRow {
                        Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                        HStack(spacing: 8) {
                            Text(shop.words.callIt("mac.power_measured", [
                                "watts": .number(measured.watts),
                                "prints": .string(shop.words.counting(measured.basedOn, "mac.acc_prints")),
                            ]))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            Button(shop.words.callIt("mac.power_use")) { powerDraw = measured.watts }
                                .controlSize(.small)
                        }
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mach.target_hours")).foregroundStyle(.secondary)
                    TextField("", value: $targetHours, format: .number.locale(Money.digits).precision(.fractionLength(0...1)))
                        .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 70)
                }
                // A belt printer, a plate changer, or a slicer profile whose end
                // routine pushes the part off: the next job may go straight on
                // without anybody saying the bed is clear (lib/auto-dispatch.js).
                // Off by default, and said plainly, because a wrong yes drags a
                // nozzle through yesterday's part.
                // Only a printer has a plate to clear: a laser cutter's sheet
                // showed this toggle with the belt-printer explanation (B9).
                if Self.isPrinter(kind) {
                GridRow {
                    Toggle(shop.words.callIt("mac.clears_own_bed"), isOn: $clearsOwnBed)
                        .gridCellColumns(2)
                }
                }
                if Self.isPrinter(kind) {
                GridRow {
                    Text(shop.words.callIt("mac.clears_own_bed_hint"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .gridCellColumns(2)
                }
                }
            }
    }

    /// How Khayt reaches it — and the camera, which the design folds in here
    /// because "a URL and a toggle are a connection, not a subject".
    @ViewBuilder private var connectionPane: some View {
        // ── HOW KHAYT REACHES IT ─────────────────────────────────────
        //
        // Only for a kind something here can actually ask.
        // `lib/machine-kinds.js` says a laser cutter has no protocol in
        // this repo, and offering it a host field would be inviting a shop
        // to fill in a form that can never do anything.
            Connection(
                shop: shop, type: $apiType, host: $apiHost, port: $apiPort,
                key: $apiKey, hasStoredKey: $hasStoredKey, forgetKey: $forgetKey,
                serial: $apiSerial, slug: $apiSlug,
                code: $accessCode, hasStoredCode: $hasStoredCode, forgetCode: $forgetCode,
                testing: $testing, said: $testSaid, worked: $testWorked,
                unverified: existing.map { BambuWatch.shared.unverified.contains($0.id) } ?? false,
                test: test)

            // ── AND THE CAMERA ───────────────────────────────────────
            //
            // Under the connection because it depends on it: the address is
            // normalised against the printer's host, the credential that
            // fetches a still is the printer's, and a snapshot may only be
            // fetched from that same host at all.
            // ── AND THE PLUG IT SITS ON ──────────────────────────────
            LayerRule()
            plugSection
            LayerRule()
            CameraSettings(
                shop: shop, enabled: $camEnabled, snapshot: $camSnapshot,
                rotate: $camRotate, flipH: $camFlipH, flipV: $camFlipV,
                note: $camNote, looking: $camLooking, offer: $camOffer,
                find: findCamera, accept: acceptCamera)
            // The picture and the chamber light, for a printer already saved:
            // both are read from the printer as it is on record, never from
            // the unsaved fields above (Figma 181:223).
            if let existing {
                CameraAndLight(machine: shop.machines.first { $0.id == existing.id } ?? existing,
                               shop: shop)
            }
    }

    /// The smart plug: which kind, where, and whether to switch it off after a
    /// print. The rule that it never cuts a print is said under it, because
    /// that is the question a shop has before trusting a plug with a printer.
    @ViewBuilder private var plugSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The Connection section's own heading style, directly above it.
            Text(shop.words.callIt("plug.title"))
                .font(TypeScale.caption(weight: .semibold))
                .textCase(.uppercase).tracking(Words.spaced(0.5)).foregroundStyle(.secondary)
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(shop.words.callIt("mach.kind")).foregroundStyle(.secondary)
                    Picker("", selection: $plugType) {
                        Text(shop.words.callIt("plug.none")).tag("none")
                        Text(shop.words.callIt("plug.kind_shelly")).tag("shelly")
                        // Product names, the same in every language: shown as
                        // they are, not run through the word table.
                        Text(verbatim: "Shelly Plus / Pro").tag("shelly-rpc")
                        Text(verbatim: "Tasmota").tag("tasmota")
                        Text(verbatim: "Home Assistant").tag("homeassistant")
                    }
                    .labelsHidden().fixedSize()
                }
                if plugType != "none" {
                    GridRow {
                        Text(shop.words.callIt("plug.host")).foregroundStyle(.secondary)
                        TextField(plugType == "homeassistant" ? "http://homeassistant.local:8123" : "192.168.1.40",
                                  text: $plugHost)
                            .textFieldStyle(.roundedBorder)
                    }
                    if plugType == "homeassistant" {
                        GridRow {
                            Text(shop.words.callIt("plug.entity")).foregroundStyle(.secondary)
                            TextField("switch.printer", text: $plugEntity).textFieldStyle(.roundedBorder)
                        }
                        GridRow {
                            Text(shop.words.callIt("plug.token")).foregroundStyle(.secondary)
                            SecureField(existing?.smartPlug?.token?.isEmpty == false
                                        ? shop.words.callIt("common.secret_unchanged") : "",
                                        text: $plugToken).textFieldStyle(.roundedBorder)
                        }
                    }
                    if plugType == "tasmota" {
                        GridRow {
                            Text(shop.words.callIt("plug.user")).foregroundStyle(.secondary)
                            TextField("", text: $plugUser).textFieldStyle(.roundedBorder)
                        }
                        GridRow {
                            Text(shop.words.callIt("plug.password")).foregroundStyle(.secondary)
                            SecureField(existing?.smartPlug?.password?.isEmpty == false
                                        ? shop.words.callIt("common.secret_unchanged") : "",
                                        text: $plugPassword).textFieldStyle(.roundedBorder)
                        }
                    }
                    GridRow {
                        Toggle(shop.words.callIt("plug.auto_off"), isOn: $plugAutoOff)
                            .gridCellColumns(2)
                    }
                    if plugAutoOff {
                        GridRow {
                            Text(shop.words.callIt("plug.delay")).foregroundStyle(.secondary)
                            HStack(spacing: 4) {
                                TextField("", value: $plugDelay, format: .number.locale(Money.digits).precision(.fractionLength(0)))
                                    .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 60)
                                Text(shop.words.callIt("plug.minutes")).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if Self.plugSendsCredentialInClear(type: plugType, host: plugHost,
                                               user: plugUser) {
                // A token or password sent over plain http is readable by
                // anything else on the network. Said, not refused: most plugs
                // speak nothing but http, and the shop's own LAN is the place
                // the shop decides what to trust.
                Label(shop.words.callIt("plug.cleartext"), systemImage: "exclamationmark.triangle")
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if plugType != "none" {
                Text(shop.words.callIt("plug.why"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// Will this plug's credential go over plain http? Home Assistant always
    /// sends its token; Tasmota sends a user and password when one is set.
    /// A host with no scheme is spoken to over http (`lib/smart-plug.js`).
    static func plugSendsCredentialInClear(type: String, host: String, user: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespaces).lowercased()
        guard !h.isEmpty, !h.hasPrefix("https://") else { return false }
        switch type {
        case "homeassistant": return true
        case "tasmota": return !user.trimmingCharacters(in: .whitespaces).isEmpty
        default: return false
        }
    }

    /// What the shop goes looking for when the machine needs attention.
    @ViewBuilder private var upkeepPane: some View {
            // ── WHEN IT IS OUT OF ACTION ─────────────────────────────────
            //
            // OUTSIDE the `polled` block, for every kind of machine: a laser is
            // booked out for a lens change the same way a printer is booked out
            // for a belt, and the band, the scheduler and the delivery promise
            // read these whatever the machine is.
            DowntimeEditor(shop: shop, blocks: $downtime)

            // The whole wear block belongs to the nozzle, and only a filament
            // printer has one. What wears on a resin printer is its FEP film
            // and its screen, on two different clocks; on a laser it is the
            // tube and the lens. `lib/machine-kinds.js` names all of them —
            // recording them is the next piece of work, and asking a laser
            // when its nozzle went in until then is worse than asking nothing.
            if shows("nozzleDiameter") {
            Divider()

            // The nozzle, as a block: what it is made of, when it went in, and
            // what it had printed by then. Half of that written down is a wear
            // figure that lies.
            Text(shop.words.callIt("mac.nozzle_wear")).font(TypeScale.caption(weight: .semibold))
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("mach.nozzle_material")).foregroundStyle(.secondary)
                    Picker("", selection: $nozzleMaterial) {
                        // The fitments the wear data knows, with its own
                        // labels. A list written here said "steel" where the
                        // data says "stainless", so a stainless nozzle matched
                        // nothing and the picker came out blank.
                        ForEach(shop.nozzleMaterials) { m in
                            Text(m.label).tag(m.key)
                        }
                        // Whatever this machine actually carries, if the data
                        // has never heard of it — so an unknown fitment is
                        // shown rather than silently replaced by the first
                        // one on the list.
                        if !shop.nozzleMaterials.contains(where: { $0.key == nozzleMaterial }) {
                            Text(nozzleMaterial.capitalized).tag(nozzleMaterial)
                        }
                    }
                    .labelsHidden()
                }
                GridRow {
                    Text(shop.words.callIt("mach.nozzle_installed")).foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Toggle("", isOn: Binding(
                            get: { nozzleInstalled != nil },
                            set: { nozzleInstalled = $0 ? (nozzleInstalled ?? Date()) : nil }))
                            .labelsHidden()
                        if let installed = nozzleInstalled {
                            DatePicker("", selection: Binding(get: { installed }, set: { nozzleInstalled = $0 }),
                                       in: ...Date(), displayedComponents: .date)
                                .labelsHidden()
                        }
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mach.nozzle_threshold")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $nozzleThreshold, format: .number.locale(Money.digits).precision(.fractionLength(0)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 90)
                        Text(shop.words.callIt("common.grams")).foregroundStyle(.secondary)
                    }
                }
            }
            }
    }

    /// What the machine cost and how long it should last — and so what its
    /// wear costs a quote. `lib/depreciation.js` does every sum; this pane only
    /// asks, and shows the rule's answer under the fields as they are typed.
    @ViewBuilder private var valuePane: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(shop.words.callIt("mac.dep_title")).font(TypeScale.caption(weight: .semibold))
            Text(said("mac.dep_what", "mac.dep_what_machine"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
                GridRow {
                    Text(shop.words.callIt("mac.dep_price")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $depPrice, format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 100)
                        Text(Money.mark(shop.currency)).foregroundStyle(.secondary)
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mac.dep_bought")).foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Toggle("", isOn: Binding(
                            get: { depBought != nil },
                            set: { depBought = $0 ? (depBought ?? Date()) : nil }))
                            .labelsHidden()
                        if let bought = depBought {
                            DatePicker("", selection: Binding(get: { bought }, set: { depBought = $0 }),
                                       in: ...Date(), displayedComponents: .date)
                                .labelsHidden()
                        }
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mac.dep_life")).foregroundStyle(.secondary)
                    HStack(spacing: 6) {
                        TextField("", value: $depLife, format: .number.locale(Money.digits).precision(.fractionLength(0...1)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 80)
                        Picker("", selection: $depUnit) {
                            Text(shop.words.callIt("mac.dep_unit_hours")).tag("hours")
                            Text(shop.words.callIt("mac.dep_unit_years")).tag("years")
                        }
                        .labelsHidden().fixedSize()
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mac.dep_residual")).foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        TextField("", value: $depResidual, format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                            .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 100)
                        Text(Money.mark(shop.currency)).foregroundStyle(.secondary)
                    }
                }
                GridRow {
                    Text(shop.words.callIt("mac.dep_method")).foregroundStyle(.secondary)
                    Picker("", selection: $depMethod) {
                        Text(shop.words.callIt("mac.dep_per_hour")).tag("perHour")
                        Text(shop.words.callIt("mac.dep_straight")).tag("straightLine")
                    }
                    .labelsHidden().fixedSize()
                }
                // Only where it changes the answer (`lib/depreciation.js`
                // `hourlyRate`): a life in years is turned into hours with it,
                // and an even spread divides the month by it. Per print hour
                // over a life in print hours never reads it.
                if monthlyHoursMatter {
                    GridRow {
                        Text(shop.words.callIt("mac.dep_monthly_hours")).foregroundStyle(.secondary)
                        HStack(spacing: 4) {
                            TextField("", value: $depMonthly, format: .number.locale(Money.digits).precision(.fractionLength(0...1)))
                                .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 80)
                            Text(shop.words.callIt("mac.dep_unit_hours")).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            Text(shop.words.callIt(depMethod == "perHour" ? "mac.dep_per_hour_hint" : "mac.dep_straight_hint"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if depPrice > 0 {
                if depPreviewFor != depSignature {
                    // The rule has not answered for these fields yet: saying
                    // "not enough" now is a warning about a sum still running.
                    Text(shop.words.callIt("mac.dep_working"))
                        .font(TypeScale.body()).foregroundStyle(.secondary)
                } else if let rate = depPreview?.hourlyRate {
                    Text(shop.words.callIt("mac.dep_rate_line", ["rate": .string(Money.text(rate, shop.currency))]))
                        .font(TypeScale.body(weight: .semibold)).monospacedDigit()
                } else {
                    Text(shop.words.callIt("mac.dep_rate_missing"))
                        .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .task(id: depSignature) { await previewDepreciation() }
    }

    /// The fields as the record keeps them.
    private var depreciationInput: JSONValue { form.depreciation }

    private var depSignature: String {
        "\(depPrice)|\(depBought.map { Shop.today($0) } ?? "")|\(depLife)|\(depUnit)|\(depResidual)|\(depMethod)|\(depMonthly)"
    }

    /// Whether "Hours a month" feeds the hourly figure — the same test
    /// `hourlyRate` makes.
    static func monthlyHoursMatter(method: String, unit: String) -> Bool {
        method == "straightLine" || unit == "years"
    }
    private var monthlyHoursMatter: Bool { Self.monthlyHoursMatter(method: depMethod, unit: depUnit) }

    private func previewDepreciation() async {
        let asked = depSignature
        guard depPrice > 0, let engine = shop.engine else {
            depPreview = nil; depPreviewFor = asked; return
        }
        let id = existing?.id ?? "MACH-draft"
        var record: [String: JSONValue] = ["id": .string(id), "depreciation": depreciationInput,
                                           "targetHoursPerDay": .number(targetHours)]
        if let recent = shop.machineValue[id]?.recentMonthlyHours { record["recentMonthlyHours"] = .number(recent) }
        let answer = try? await engine.depreciationStatus(
            machine: .object(record), today: Shop.today(),
            hoursRun: shop.machineValue[id]?.hoursRun ?? 0)
        // An answer for fields that have since changed is dropped: the task
        // for the new ones is already running and will answer for them.
        guard asked == depSignature else { return }
        depPreview = answer
        depPreviewFor = asked
    }

    /// The form's fields as one value — so opening a machine and saving it
    /// are ONE mapping, which `Shop.saveMachine` also runs over the machine
    /// as it opened to tell what the shop changed from what the form merely
    /// re-spelled: a colour name no swatch can show, a `lifeUnit` the menu
    /// does not offer, an install date stamped with a time, `"150"` watts.
    struct Form: Equatable {
        var name = ""
        var kind = "fdm"
        var swatch = Khayt.brand
        var nozzleDiameter: Double = 0.4
        var powerDraw: Double = 0
        var targetHours: Double = 0
        var nozzleMaterial = "brass"
        var nozzleInstalled: Date?
        var nozzleThreshold: Double = 0
        var nozzleAtInstall: Double = 0
        var apiType = ""
        var apiHost = ""
        var apiPort = 0
        var apiSerial = ""
        var apiSlug = ""
        var camEnabled = false
        var camSnapshot = ""
        var camRotate = 0
        var camFlipH = false
        var camFlipV = false
        var downtime: [Shop.DowntimeBlock] = []
        var plugType = "none"
        var plugHost = ""
        var plugEntity = ""
        var plugUser = ""
        var plugAutoOff = false
        var plugDelay: Double = 10
        var loadedRows: [LoadedRow] = []
        var depPrice: Double = 0
        var depBought: Date?
        var depLife: Double = 0
        var depUnit = "hours"
        var depResidual: Double = 0
        var depMethod = "perHour"
        var depMonthly: Double = 0
        var locationId = ""
        var clearsOwnBed = false

        /// A machine as the sheet opens it. `kind` is the module's answer —
        /// for every machine recorded before Khayt could ask, a filament
        /// printer.
        @MainActor static func opening(_ machine: Machine, kind: String) -> Form {
            var f = Form()
            f.loadedRows = LoadedRow.rows(for: machine)
            f.name = machine.name
            f.kind = kind
            f.swatch = Color(nsColor: NSColor(hex: machine.color ?? "#5b9cf0") ?? .systemBlue)
            f.nozzleDiameter = machine.nozzleDiameter ?? 0.4
            f.powerDraw = machine.powerDraw ?? 0
            f.nozzleMaterial = machine.nozzle?.material ?? "brass"
            f.nozzleInstalled = Order.day(machine.nozzle?.installedAt)
            f.nozzleThreshold = machine.nozzle?.gramsThreshold ?? 0
            f.nozzleAtInstall = machine.nozzle?.gramsAtInstall ?? 0
            f.downtime = DowntimeEditor.windows(of: machine)
            f.plugType = machine.smartPlug?.type.flatMap { $0.isEmpty ? nil : $0 } ?? "none"
            f.plugHost = machine.smartPlug?.host ?? ""
            f.plugEntity = machine.smartPlug?.entity ?? ""
            f.plugUser = machine.smartPlug?.user ?? ""
            f.plugAutoOff = machine.smartPlug?.autoOff ?? false
            f.plugDelay = machine.smartPlug?.delayMin ?? 10
            f.camEnabled = machine.webcam?.enabled ?? false
            f.camSnapshot = machine.webcam?.snapshotUrl ?? ""
            f.camRotate = machine.webcam?.rotate ?? 0
            f.camFlipH = machine.webcam?.flipH ?? false
            f.camFlipV = machine.webcam?.flipV ?? false
            // "none" — what Electron writes for no link — opens as "", the
            // picker's own "None"; see `Shop.connectionType`.
            f.apiType = Shop.connectionType(machine.printerApi?.type)
            f.apiHost = machine.printerApi?.host ?? ""
            f.apiPort = machine.printerApi?.port ?? 0
            f.apiSerial = machine.printerApi?.serial ?? ""
            f.apiSlug = machine.printerApi?.printerSlug ?? ""
            f.targetHours = machine.targetHoursPerDay ?? 0
            f.clearsOwnBed = machine.clearsOwnBed == true
            f.locationId = machine.locationId ?? ""
            if let d = machine.depreciation {
                f.depPrice = d.price ?? 0
                f.depBought = Order.day(d.purchaseDate)
                f.depLife = d.life ?? 0
                f.depUnit = d.lifeUnit == "years" ? "years" : "hours"
                f.depResidual = d.residual ?? 0
                f.depMethod = d.method == "straightLine" ? "straightLine" : "perHour"
                f.depMonthly = d.monthlyHours ?? 0
            }
            return f
        }

        @MainActor var depreciation: JSONValue {
            .object([
                "price": .number(depPrice),
                "purchaseDate": .string(depBought.map { Shop.localDay($0) } ?? ""),
                "life": .number(depLife),
                "lifeUnit": .string(depUnit),
                "residual": .number(depResidual),
                "method": .string(depMethod),
                "monthlyHours": .number(depMonthly),
            ])
        }

        /// What Save hands the shared rule, the secrets aside (they are sealed
        /// by the sheet and added only when typed) and the camera not yet
        /// through `sanitizeWebcam` (the shop does that, for this input and
        /// the opened one alike).
        @MainActor func input() -> [String: JSONValue] {
            var nozzle: [String: JSONValue] = [
                "material": .string(nozzleMaterial),
                "installedAt": .string(nozzleInstalled.map { Shop.localDay($0) } ?? ""),
                "gramsThreshold": .number(nozzleThreshold),
                "gramsAtInstall": .number(nozzleAtInstall),
            ]
            // A threshold left at zero is one nobody has chosen; the rule fills it
            // from what that material is expected to last.
            if nozzleThreshold <= 0 { nozzle["gramsThreshold"] = .number(0) }
            var input: [String: JSONValue] = [
                "name": .string(name),
                "color": .string(NSColor(swatch).hexString ?? "#5b9cf0"),
                "kind": .string(kind),
                "nozzleDiameter": .number(nozzleDiameter),
                "powerDraw": .number(powerDraw),
                "targetHoursPerDay": .number(targetHours),
                "clearsOwnBed": .bool(clearsOwnBed),
                "nozzle": .object(nozzle),
                // Through the shared rule, which drops the whole block when there
                // is no price — so clearing the price is how a shop takes it off.
                "depreciation": depreciation,
                // `lib/machine-edit.js` writes '' for none, as the other app's
                // sheet does. A machine that never had one opens as '' and
                // saves as '', so `keepUntouched` leaves it absent.
                "locationId": .string(locationId),
            ]
            let serial = apiSerial.trimmingCharacters(in: .whitespaces)
            let slug = apiSlug.trimmingCharacters(in: .whitespaces)
            var api: [String: JSONValue] = [
                "type": .string(apiType),
                "host": .string(apiHost.trimmingCharacters(in: .whitespaces)),
                "port": .number(Double(apiPort)),
            ]
            // The identifier each transport addresses a machine by. Sent only
            // for the protocols that use it, so switching a Bambu to Moonraker
            // does not write an empty serial over the one it had.
            if ["bambu", "sdcp"].contains(apiType) { api["serial"] = .string(serial) }
            if apiType == "repetier" { api["printerSlug"] = .string(slug) }
            input["printerApi"] = .object(api)
            // Through the shared rule like everything else here: it drops a
            // window that runs backwards or cannot be read, sorts them and caps
            // the list. A row typed wrongly is refused in ONE place rather than
            // by two apps with two opinions.
            input["downtimeBlocks"] = DowntimeEditor.payload(downtime)
            // THROUGH THE SHARED RULE, not written as typed — `Shop.saveMachine`
            // hands this to `sanitizeWebcam`, which makes a path absolute
            // against the printer's host, bounds the rotation to the four it
            // allows, and drops anything that is not an http(s) URL.
            input["webcam"] = .object([
                "enabled": .bool(camEnabled),
                "snapshotUrl": .string(camSnapshot.trimmingCharacters(in: .whitespaces)),
                "rotate": .number(Double(camRotate)),
                "flipH": .bool(camFlipH), "flipV": .bool(camFlipV),
            ])
            // Through the shared rule, which drops a colour it cannot read.
            if kind == "fdm" {
                input["loaded"] = LoadedRow.input(loadedRows)
            }
            // The plug through the shared rule. Its secrets are the sheet's
            // to add: absent keeps what is stored.
            input["smartPlug"] = .object([
                "type": .string(plugType), "host": .string(plugHost.trimmingCharacters(in: .whitespaces)),
                "entity": .string(plugEntity.trimmingCharacters(in: .whitespaces)),
                "user": .string(plugUser.trimmingCharacters(in: .whitespaces)),
                "autoOff": .bool(plugAutoOff), "delayMin": .number(plugDelay),
            ])
            return input
        }
    }

    /// The form as it opened, for `Shop.saveMachine` to compare the save with.
    @State private var opened: Form?

    private var form: Form {
        Form(name: name, kind: kind, swatch: swatch, nozzleDiameter: nozzleDiameter,
             powerDraw: powerDraw, targetHours: targetHours, nozzleMaterial: nozzleMaterial,
             nozzleInstalled: nozzleInstalled, nozzleThreshold: nozzleThreshold,
             nozzleAtInstall: nozzleAtInstall, apiType: apiType, apiHost: apiHost,
             apiPort: apiPort, apiSerial: apiSerial, apiSlug: apiSlug,
             camEnabled: camEnabled, camSnapshot: camSnapshot, camRotate: camRotate,
             camFlipH: camFlipH, camFlipV: camFlipV, downtime: downtime,
             plugType: plugType, plugHost: plugHost, plugEntity: plugEntity,
             plugUser: plugUser, plugAutoOff: plugAutoOff, plugDelay: plugDelay,
             loadedRows: loadedRows, depPrice: depPrice, depBought: depBought,
             depLife: depLife, depUnit: depUnit, depResidual: depResidual,
             depMethod: depMethod, depMonthly: depMonthly, locationId: locationId,
             clearsOwnBed: clearsOwnBed)
    }

    private func fill() {
        loadedRows = LoadedRow.rows(for: existing)
        guard let machine = existing else { focused = true; return }
        let f = Form.opening(machine, kind: shop.kind(of: machine)?.kind ?? "fdm")
        name = f.name
        kind = f.kind
        swatch = f.swatch
        model = machine.printerModelName ?? ""
        nozzleDiameter = f.nozzleDiameter
        powerDraw = f.powerDraw
        nozzleMaterial = f.nozzleMaterial
        nozzleInstalled = f.nozzleInstalled
        nozzleThreshold = f.nozzleThreshold
        nozzleAtInstall = f.nozzleAtInstall
        downtime = f.downtime
        plugType = f.plugType
        plugHost = f.plugHost
        plugEntity = f.plugEntity
        plugUser = f.plugUser
        plugAutoOff = f.plugAutoOff
        plugDelay = f.plugDelay
        camEnabled = f.camEnabled
        camSnapshot = f.camSnapshot
        camRotate = f.camRotate
        camFlipH = f.camFlipH
        camFlipV = f.camFlipV
        apiType = f.apiType
        apiHost = f.apiHost
        apiPort = f.apiPort
        // Whether there IS one, never what it is. Opening a credential to put
        // it in a text field is how a secret ends up in a screenshot.
        hasStoredKey = !(machine.printerApi?.apiKey ?? "").isEmpty
        hasStoredCode = !(machine.printerApi?.accessCode ?? "").isEmpty
        apiSerial = f.apiSerial
        apiSlug = f.apiSlug
        targetHours = f.targetHours
        clearsOwnBed = f.clearsOwnBed
        depPrice = f.depPrice
        depBought = f.depBought
        depLife = f.depLife
        depUnit = f.depUnit
        depResidual = f.depResidual
        depMethod = f.depMethod
        depMonthly = f.depMonthly
        locationId = f.locationId
        loadedRows = f.loadedRows
        opened = f
        focused = true
    }

    /// Picking a model fills the fields in front of the shop, so what will be
    /// saved is what is on screen — the rule is applied again at save time.
    private func pick(_ printer: CatalogPrinter) {
        chosen = printer.id
        model = printer.specs
        search = printer.name
        if name.trimmingCharacters(in: .whitespaces).isEmpty { name = printer.name }
        let filled = Self.picked(printer, into: form)
        powerDraw = filled.powerDraw
        nozzleDiameter = filled.nozzleDiameter
        nozzleMaterial = filled.nozzleMaterial
    }

    /// What picking a model puts on screen, beyond its name.
    ///
    /// ── INCLUDING THE POWER AND THE NOZZLE ────────────────────────────────
    ///
    /// Picking used to set the model's name and stop. The model was applied
    /// at save — and then the fields on screen were applied OVER it, so a new
    /// machine picked as a Bambu X1C was written with the sheet's 0 W (which
    /// `applyEdit` stores as no power at all) and a brass nozzle where the
    /// catalogue says hardened steel. Static so the first-run setup
    /// (`ShopSetup`) fills its form the same way.
    static func picked(_ printer: CatalogPrinter, into form: Form) -> Form {
        var f = form
        if let watts = printer.powerDraw, watts > 0 { f.powerDraw = watts }
        if let size = printer.nozzleDiameter, size > 0 { f.nozzleDiameter = size }
        if let fitted = printer.nozzleMaterial, !fitted.isEmpty { f.nozzleMaterial = fitted }
        return f
    }

    /// Whether a field belongs to the kind being edited. The module decides;
    /// nil is the instant before the choices have loaded, and everything shows.
    private func shows(_ field: String) -> Bool {
        kinds.first { $0.kind == kind }?.shows(field) ?? true
    }

    /// Can anything in this repo ask a machine of this kind what it is doing?
    private var polled: Bool { kinds.first { $0.kind == kind }?.polled ?? true }

    /// Ask the printer, now, with what is on screen.
    ///
    /// ── WHY THIS BUTTON IS THE POINT ──────────────────────────────────────
    ///
    /// The sheet's old header refused to offer connection settings on the
    /// grounds that "a screen that writes connection settings it cannot test
    /// is worse than one that does not offer them", and it was right. A host
    /// typed wrong, a port that is someone else's, a key the printer refuses —
    /// none of it shows up until the shop wonders why the band is empty, hours
    /// later, with nothing on screen ever having said no.
    ///
    /// So this asks the real printer over the real network before the shop
    /// leaves the sheet, and prints what came back.

    /// Look for a camera on this printer, and say what was found.
    ///
    /// ── ONE GUESS IS NOT ENOUGH, AND THAT IS MEASURED ────────────────────
    ///
    /// `webcamCandidates` returns every address a printer of this family might
    /// serve one on, best first, because a Snapmaker U1 on stock firmware
    /// answers nothing at all on the derived `:8080/?action=snapshot` while the
    /// nginx on port 80 does have a `/webcam/` route. Both conventions are
    /// real, and nothing in the printer's answer says which it uses. So each is
    /// tried until one returns an image.
    ///
    /// A camera that answers 204 or 503 COUNTS AS FOUND. PrusaLink documents
    /// those as "no frame yet" and "temporarily unavailable" — a registered
    /// camera warming up is a camera, and refusing it here would tell a shop it
    /// has none.
    ///
    /// ── ASKED IN ORDER, AND OFFERED, NEVER APPLIED ───────────────────────
    ///
    /// `discoverySteps` decides the order: the camera already saved, what the
    /// printer says it has, a vendor's known file (a Snapmaker U1 announces no
    /// camera and serves its still as `camera/monitor.jpg`), then the guesses.
    /// Whatever answers first is OFFERED — "Found a camera", with a button — and
    /// the saved address is not touched until the owner takes it. A probe that
    /// overwrote a camera the shop set up would be the app deciding on a guess.
    ///
    /// `quiet` is the look the sheet takes by itself when it opens on a machine
    /// with no working camera saved: it offers what it finds and says nothing
    /// when it finds nothing.
    private func findCamera() { findCamera(quiet: false) }

    private func findCamera(quiet: Bool) {
        // Find wins: a quiet look still running gives way, and its answer is
        // never written over Find's (every write below asks `isCancelled`).
        // A quiet look never interrupts a Find.
        if quiet, camLook != nil { return }
        camLook?.cancel()
        if !quiet { camNote = nil }
        camOffer = nil
        camLooking = true
        let host = apiHost.trimmingCharacters(in: .whitespaces)
        let type = apiType
        let typed = apiKey
        let build = shop.source.build
        let savedUrl = camSnapshot.trimmingCharacters(in: .whitespaces)
        let savedOn = camEnabled
        camLook = Task {
            defer {
                if !Task.isCancelled { camLooking = false; camLook = nil }
            }
            guard let engine = shop.engine, !host.isEmpty else {
                if !quiet { camNote = shop.words.callIt("mac.cam_needs_host") }
                return
            }
            var api: [String: JSONValue] = ["type": .string(type), "host": .string(host)]
            if apiPort > 0 { api["port"] = .number(Double(apiPort)) }
            // The key as typed if the shop has just entered one, otherwise the
            // stored one opened for this single use. A probe that cannot
            // authenticate reports "no camera" for a camera that is there.
            var key = ""
            if !typed.isEmpty {
                key = typed
            } else if let sealed = existing?.printerApi?.apiKey, !sealed.isEmpty, let build,
                      let opened = try? await Secrets.open(sealed, for: build) {
                key = opened
            }
            if !key.isEmpty { api["apiKey"] = .string(key) }
            let row = JSONValue.object(api)
            // The saved address as the shared rule reads it, so a path typed
            // here is the same camera as the absolute URL a probe finds.
            let savedAbs = savedUrl.isEmpty ? "" :
                ((try? await engine.normalizeWebcamUrl(savedUrl, printerApi: row)) ?? "")
            let saved = JSONValue.object(["enabled": .bool(savedOn), "snapshotUrl": .string(savedAbs)])
            let found = await Self.discoverCamera(printerApi: row, saved: saved, key: key, type: type, engine: engine)
            if Task.isCancelled { return }
            guard let found else {
                if !quiet { camNote = shop.words.callIt("mac.cam_none") }
                return
            }
            if found.kind == "same" {
                if !quiet {
                    camNote = shop.words.callIt(found.answer == .paused ? "mac.cam_saved_paused" : "mac.cam_saved_answered")
                }
                return
            }
            camOffer = found
        }
    }

    /// The owner took the camera on offer. Only now does the sheet change —
    /// and the book only when the sheet is saved.
    private func acceptCamera() {
        guard let offer = camOffer else { return }
        camSnapshot = offer.url
        camEnabled = true
        camOffer = nil
        camNote = shop.words.callIt(offer.answer == .warming ? "mac.cam_warming"
                                    : offer.answer == .paused ? "mac.cam_found_paused" : "mac.cam_found")
    }

    /// The first camera this printer answers on, asked in `lib/webcam.js
    /// discoverySteps` order — the camera saved, what the printer says it has,
    /// a vendor's known file (a Snapmaker U1's `camera/monitor.jpg`), then the
    /// guesses — with `kind` from `suggestionFor` (`same` when it is the
    /// camera already saved). Nil when nothing answers. READS ONLY: each list
    /// is fetched on the printer's own pinned host and each still once; the
    /// sheet's Find and the card's "Camera found" both ask through here.
    /// `list` and `probe` are seams for tests.
    ///
    /// `ownHostOnly`: for the card's look nobody asked for, a candidate on any
    /// host but the printer's own is dropped BEFORE it is fetched — a printer's
    /// webcam list could otherwise point a background GET at another device
    /// on the network (#3161 review). The sheet's Find, which the owner asked
    /// for, keeps the shared rule's wider host allowance.
    static func discoverCamera(printerApi row: JSONValue, saved: JSONValue, key: String, type: String,
                               engine: KhaytEngine, ownHostOnly: Bool = false,
                               list: (@Sendable (URL) async -> [String: JSONValue]?)? = nil,
                               probe: (@Sendable (String) async -> CameraOffer.Answer?)? = nil) async -> CameraOffer? {
        guard let steps = try? await engine.cameraDiscoverySteps(printerApi: row, webcam: saved),
              !steps.isEmpty else { return nil }
        for step in steps {
            if Task.isCancelled { return nil }
            var candidate: KhaytEngine.CameraCandidate?
            if let listUrl = step.listUrl {
                // A list the printer keeps — on the printer's own host, by the
                // same pin as everything else that carries its key.
                guard (try? await engine.assertWebcamHost(listUrl, printerApi: row)) != nil,
                      let url = URL(string: listUrl) else { continue }
                var body: [String: JSONValue]?
                if let list {
                    body = await list(url)
                } else if let aimed = await PrinterWatch.pinned(url, engine: engine) {
                    body = try? await PrinterWatch.get(aimed, path: "", key: key, type: type, timeout: 4)
                }
                guard let body else { continue }
                candidate = try? await engine.cameraCandidate(step: step, body: .object(body), printerApi: row)
            } else {
                candidate = try? await engine.cameraCandidate(step: step, body: .null, printerApi: row)
            }
            guard let candidate else { continue }
            if ownHostOnly {
                guard let u = URL(string: candidate.snapshotUrl), Camera.samePrinterHost(u, printerApi: row) else { continue }
            }
            let answer: CameraOffer.Answer?
            if let probe { answer = await probe(candidate.snapshotUrl) }
            else { answer = await Self.probeStill(candidate.snapshotUrl, printerApi: row, engine: engine) }
            guard let answer else { continue }
            let kind = (try? await engine.cameraSuggestion(saved: saved, found: candidate.snapshotUrl)) ?? "new"
            return CameraOffer(url: candidate.snapshotUrl, kind: kind, answer: answer)
        }
        return nil
    }

    /// One still, fetched once, to prove an address is a camera — or nil.
    static func probeStill(_ candidate: String, printerApi row: JSONValue,
                           engine: KhaytEngine) async -> CameraOffer.Answer? {
        guard (try? await engine.assertWebcamHost(candidate, printerApi: row)) != nil,
              let url = URL(string: candidate) else { return nil }
        // The host rule above passes ANY address equal to the printer's own —
        // and the printer's own was typed into this sheet a moment ago and
        // never checked. The key goes nowhere the poller's LAN rule would
        // refuse. Resolved, and aimed at the address that was checked, as the
        // camera tile does (`PrinterWatch.pinned`).
        guard let aimed = await PrinterWatch.pinned(url, engine: engine) else { return nil }
        guard OutboundGate.shared.allows(.lan, host: aimed.host()) else { return nil }
        var request = URLRequest(url: aimed)
        request.timeoutInterval = 4
        if Camera.samePrinterHost(url, printerApi: row),
           let headers = try? await engine.webcamAuthHeaders(printerApi: row) {
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        }
        // The poller's session: ephemeral, and no redirect carries the
        // printer's key to an address `assertWebcamHost` never saw.
        guard let (data, response) = try? await PrinterWatch.session.data(for: request) else { return nil }
        let http = response as? HTTPURLResponse
        let refusal = try? await engine.checkSnapshot(
            status: http?.statusCode ?? 0,
            contentType: http?.value(forHTTPHeaderField: "Content-Type"),
            contentLength: data.count)
        if refusal == "no_frame_yet" { return .warming }
        guard refusal == nil else { return nil }
        let age = try? await engine.stillAge(lastModified: http?.value(forHTTPHeaderField: "Last-Modified"),
                                             date: http?.value(forHTTPHeaderField: "Date"), now: Date())
        return age?.paused == true ? .paused : .live
    }

    private func test() {
        testing = true
        testSaid = nil
        guard let draft = Self.draft(id: existing?.id, name: name, type: apiType, host: apiHost,
                                     port: apiPort, serial: apiSerial, slug: apiSlug) else {
            testing = false
            testSaid = shop.words.callIt("mach.test_bad_draft")
            testWorked = false
            return
        }
        let typed = apiKey, typedCode = accessCode
        let build = shop.source.build
        // A stored credential the shop has just asked to forget is not one
        // to test with: Save is about to clear it.
        let stored = forgetKey ? "" : (existing?.printerApi?.apiKey ?? "")
        let storedCode = forgetCode ? "" : (existing?.printerApi?.accessCode ?? "")
        let words = shop.words
        Task {
            defer { testing = false }
            guard let engine = shop.engine else {
                testSaid = words.callIt("mac.move_no_engine"); testWorked = false; return
            }
            do {
                // The typed key if there is one, else the stored one opened at
                // the point of use — which is the only place this app opens a
                // credential at all. The access code the same way, and only
                // for the protocol that sends one.
                var key = typed
                if key.isEmpty, !stored.isEmpty, let build {
                    key = (try? await Secrets.open(stored, for: build)) ?? ""
                }
                var code = ""
                if draft.printerApi?.type == "bambu" {
                    code = typedCode
                    if code.isEmpty, !storedCode.isEmpty, let build {
                        code = (try? await Secrets.open(storedCode, for: build)) ?? ""
                    }
                }
                // The poller's own branches — Bambu over MQTT, Elegoo over
                // SDCP, the rest over HTTP — so the button proves what the
                // card will actually do.
                // The poller's session, named here: no redirect carries the
                // key to an address `baseURL` never saw.
                let status = try await PrinterWatch.ask(draft, engine: engine, key: key, accessCode: code,
                                                        fetch: { try await PrinterWatch.session.data(for: $0) })
                testWorked = true
                testSaid = Self.answered(status, words)
            } catch {
                testWorked = false
                testSaid = PrinterWatch.say(error, words)
            }
        }
    }

    /// What a printer that answered the Test button said: its state in the
    /// card's words, and the file when there is one.
    static func answered(_ status: KhaytEngine.PrinterStatus, _ words: Words) -> String {
        let state = status.state.isEmpty ? "—" : PrinterWatch.stateWord(status.state, words)
        return status.filename.isEmpty ? state : "\(state) · \(status.filename)"
    }

    /// The machine as the form currently describes it, for the test above.
    /// Built by decoding, because `Machine` is the store's shape and this sheet
    /// must not become a second definition of it.
    ///
    /// The serial (a Bambu's, or an Elegoo's mainboard id) and the Repetier
    /// slug come too: without them the Bambu and SDCP branches refuse before
    /// asking, and a Repetier is asked about the wrong printer. Secrets do NOT
    /// go on the draft — they are opened at the point of use and handed over.
    static func draft(id: String?, name: String, type: String, host: String, port: Int,
                      serial: String, slug: String) -> Machine? {
        var api: [String: JSONValue] = [
            "type": .string(type),
            "host": .string(host.trimmingCharacters(in: .whitespaces)),
        ]
        // A blank port is the protocol's default, as the poller reads a record
        // with none — not port 0, which `baseURL` refuses as "not a port".
        if port > 0 { api["port"] = .number(Double(port)) }
        let serial = serial.trimmingCharacters(in: .whitespaces)
        let slug = slug.trimmingCharacters(in: .whitespaces)
        if !serial.isEmpty { api["serial"] = .string(serial) }
        if !slug.isEmpty { api["printerSlug"] = .string(slug) }
        let record: JSONValue = .object([
            "id": .string(id ?? "MACH-draft"),
            "name": .string(name),
            "printerApi": .object(api),
        ])
        guard let data = try? JSONEncoder().encode(record),
              let machine = try? JSONDecoder().decode(Machine.self, from: data) else { return nil }
        return machine
    }

    /// Seal, save, and only then close.
    ///
    /// ── THE SHEET STAYS OPEN UNTIL THE BOOK HAS SAID YES ─────────────────
    ///
    /// This used to `dismiss()` first and seal and save afterwards, so a key
    /// that could not be sealed, a sample book, or a save the book refused
    /// closed the sheet anyway and took everything typed in it — the refusal
    /// landed on a screen behind it, if anywhere. Now a refusal is said here,
    /// under the buttons, with the form still filled in.
    private func commit() {
        var input = form.input()
        let was = opened?.input()
        let id = existing?.id
        let catalogId = chosen
        let clearing = forgetKey
        let clearingCode = forgetCode
        let serial = apiSerial.trimmingCharacters(in: .whitespaces)
        let host = apiHost.trimmingCharacters(in: .whitespaces)
        let type = apiType
        // What was TYPED, by where it goes. Blank means "keep what is
        // stored", so a blank one is not sealed and not written.
        let typed = [
            "apiKey": clearing ? "" : apiKey,
            "accessCode": type == "bambu" && !clearingCode ? accessCode : "",
            "token": plugToken,
            "password": plugPassword,
        ].filter { !$0.value.isEmpty }
        let build = shop.source.build
        let words = shop.words
        saveProblem = nil
        saving = true
        Task {
            defer { saving = false }
            guard case .object(var api)? = input["printerApi"],
                  case .object(var plug)? = input["smartPlug"] else {
                saveProblem = words.callIt("mac.mach_not_saved"); return
            }
            // ── EVERY SECRET IS SEALED HERE OR NOT WRITTEN AT ALL ─────────
            //
            // `apiKey` is a registered secret path, so what belongs on the
            // record is `__enc__` + OSCrypt under the book's own Keychain key
            // — the same bytes Electron writes and reads. Absent means the
            // shared rule carries the stored one through untouched.
            //
            // A secret that cannot be sealed is REFUSED rather than written in
            // the clear: this file syncs, backs up and exports. That includes
            // the plug's token and password, which used to be dropped on a
            // failed seal while the rest saved — "saved", about a token that
            // was never written.
            var sealed: [String: String] = [:]
            if !typed.isEmpty {
                guard let build else { saveProblem = words.callIt("mac.move_sample"); return }
                do { sealed = try await Self.sealEach(typed) { typed in try await Secrets.seal(typed, for: build) } }
                catch { saveProblem = shop.said(error); return }
            }
            if clearing { api["apiKey"] = .string("") }
            else if let key = sealed["apiKey"] { api["apiKey"] = .string(key) }
            // A Bambu's access code: sealed exactly as the key above — it is
            // the MQTT password and a registered secret path.
            if type == "bambu" {
                if clearingCode { api["accessCode"] = .string("") }
                else if let code = sealed["accessCode"] { api["accessCode"] = .string(code) }
            }
            input["printerApi"] = .object(api)
            if let token = sealed["token"] { plug["token"] = .string(token) }
            if let password = sealed["password"] { plug["password"] = .string(password) }
            input["smartPlug"] = .object(plug)
            guard await shop.saveMachine(input, id: id, catalogId: catalogId, opened: was) else {
                saveProblem = shop.spendProblem ?? shop.moveProblem ?? words.callIt("mac.mach_not_saved")
                return
            }
            // A new access code re-trusts the printer's certificate: this is
            // how a replaced or reset Bambu is let back in. After the save, so
            // a refused one leaves the old trust where it was.
            if sealed["accessCode"] != nil { BambuPin.forget(serial: serial, host: host) }
            shop.loadedChanged()
            dismiss()
        }
    }

    /// Every typed secret sealed, or a throw — never some of them.
    ///
    /// All-or-nothing on purpose: a save that went ahead with one secret
    /// missing would tell the shop it had saved what it had not.
    static func sealEach(_ typed: [String: String],
                         with seal: (String) async throws -> String) async throws -> [String: String] {
        var out: [String: String] = [:]
        for (field, plain) in typed where !plain.isEmpty {
            out[field] = try await seal(plain)
        }
        return out
    }
}

/// One head in the sheet's "Loaded now" rows.
struct LoadedRow: Identifiable, Equatable {
    let id: Int
    var on: Bool
    var colour: Color
    var material: String

    /// One row per head: as many as the machine has, or as it has rows for,
    /// with what it last had typed in them.
    static func rows(for machine: Machine?) -> [LoadedRow] {
        let kept = machine?.loadedByHand ?? []
        let heads = min(16, max(1, machine?.maxColors ?? 1, (kept.map(\.slot).max() ?? -1) + 1))
        return (0..<heads).map { slot in
            if let row = kept.first(where: { $0.slot == slot }) {
                return LoadedRow(id: slot, on: true,
                                 colour: Color(nsColor: NSColor(hex: row.hex) ?? .white),
                                 material: row.material)
            }
            return LoadedRow(id: slot, on: false, colour: .white, material: "PLA")
        }
    }

    /// The rows as the shared rule takes them (`lib/machine-edit.js`), only the heads that hold something.
    static func input(_ rows: [LoadedRow]) -> JSONValue {
        .array(rows.filter(\.on).map {
            .object(["slot": .number(Double($0.id)),
                     "hex": .string(NSColor($0.colour).hexString ?? ""),
                     "material": .string($0.material.trimmingCharacters(in: .whitespaces))])
        })
    }

    /// The same for a machine as the book holds it now; nil when it can't be read.
    static func input(of machine: JSONValue) -> JSONValue? {
        guard let data = try? JSONEncoder().encode(machine),
              let read = try? JSONDecoder().decode(Machine.self, from: data) else { return nil }
        return input(rows(for: read))
    }
}

/// Address, protocol, credential — and a button that proves them.
private struct Connection: View {
    let shop: Shop
    @Binding var type: String
    @Binding var host: String
    @Binding var port: Int
    @Binding var key: String
    @Binding var hasStoredKey: Bool
    @Binding var forgetKey: Bool
    @Binding var serial: String
    @Binding var slug: String
    @Binding var code: String
    @Binding var hasStoredCode: Bool
    @Binding var forgetCode: Bool
    @Binding var testing: Bool
    @Binding var said: String?
    @Binding var worked: Bool
    /// The printer was let in by the first-use pin, not by Bambu Lab's CAs.
    var unverified: Bool = false
    let test: () -> Void

    /// Only what this app can actually speak. A menu offering Bambu or Duet
    /// would be a menu whose choices quietly do nothing.
    private var protocols: [String] { PrinterWatch.spoken.sorted() }

    private var reachable: Bool {
        !type.isEmpty && !host.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(shop.words.callIt("mach.connection"))
                .font(TypeScale.caption(weight: .semibold))
                .textCase(.uppercase).tracking(Words.spaced(0.5)).foregroundStyle(.secondary)

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(shop.words.callIt("mach.protocol")).foregroundStyle(.secondary)
                    Picker("", selection: $type) {
                        Text(shop.words.callIt("mach.protocol_none")).tag("")
                        ForEach(protocols, id: \.self) { Text($0).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                    .onChange(of: type) { _, now in
                        // The default port for the protocol, so a shop that
                        // picks Moonraker does not have to know it is 7125.
                        if port == 0, !now.isEmpty { port = PrinterWatch.defaultPort(now) }
                        said = nil
                    }
                }
                if !type.isEmpty {
                    GridRow {
                        Text(shop.words.callIt("mac.address")).foregroundStyle(.secondary)
                        HStack(spacing: 6) {
                            TextField("192.168.1.40", text: $host)
                                .textFieldStyle(.roundedBorder)
                                .onChange(of: host) { _, _ in said = nil }
                            Text(":").foregroundStyle(Khayt.faint)
                            TextField("", value: $port, format: .number.locale(Money.digits).grouping(.never))
                                .textFieldStyle(.roundedBorder).monospacedDigit().frame(width: 62)
                                .onChange(of: port) { _, _ in said = nil }
                        }
                    }
                    if type == "bambu" || type == "sdcp" {
                        // One field, two meanings, as the other app has it: the
                        // string each transport addresses a machine by.
                        GridRow {
                            Text(shop.words.callIt(type == "bambu" ? "mac.mach_serial" : "mac.mach_mainboard"))
                                .foregroundStyle(.secondary)
                            TextField(type == "bambu" ? "00M00A000000000" : "", text: $serial)
                                .textFieldStyle(.roundedBorder).monospaced()
                                .onChange(of: serial) { _, _ in said = nil }
                        }
                    }
                    if type == "repetier" {
                        GridRow {
                            Text(shop.words.callIt("mac.mach_slug")).foregroundStyle(.secondary)
                            TextField("default", text: $slug)
                                .textFieldStyle(.roundedBorder)
                                .onChange(of: slug) { _, _ in said = nil }
                        }
                    }
                    if type == "bambu" {
                        GridRow {
                            Text(shop.words.callIt("mac.mach_access_code")).foregroundStyle(.secondary)
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    SecureField(hasStoredCode && !forgetCode
                                                ? shop.words.callIt("mach.key_kept") : "", text: $code)
                                        .textFieldStyle(.roundedBorder)
                                        .disabled(forgetCode)
                                        .onChange(of: code) { _, _ in said = nil }
                                    if hasStoredCode {
                                        Button(shop.words.callIt(forgetCode ? "common.undo" : "mach.key_forget")) {
                                            forgetCode.toggle()
                                            if forgetCode { code = "" }
                                            said = nil
                                        }
                                        .buttonStyle(.link).font(TypeScale.caption())
                                    }
                                }
                                // What makes it answer at all, which is the
                                // question every Bambu owner asks first.
                                Text(shop.words.callIt("mac.mach_bambu_hint"))
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                                    .fixedSize(horizontal: false, vertical: true)
                                // Quietly: it works, and is trusted the way it
                                // was before, but Bambu Lab's CAs did not vouch
                                // for it (`BambuMqtt.trustDecision`).
                                if unverified {
                                    Text(shop.words.callIt("mac.mach_cert_unverified"))
                                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                    }
                    // A Bambu and an Elegoo take no API key: the access code and
                    // nothing at all, respectively. A key field there is one a
                    // shop would fill in for nothing.
                    if type != "bambu" && type != "sdcp" {
                        GridRow {
                            Text(shop.words.callIt("mach.api_key")).foregroundStyle(.secondary)
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    SecureField(hasStoredKey && !forgetKey
                                                ? shop.words.callIt("mach.key_kept")
                                                : shop.words.callIt("mach.key_ph"), text: $key)
                                        .textFieldStyle(.roundedBorder)
                                        .disabled(forgetKey)
                                        .onChange(of: key) { _, _ in said = nil }
                                    if hasStoredKey {
                                        Button(shop.words.callIt(forgetKey ? "common.undo" : "mach.key_forget")) {
                                            forgetKey.toggle()
                                            if forgetKey { key = "" }
                                            said = nil
                                        }
                                        .buttonStyle(.link).font(TypeScale.caption())
                                    }
                                }
                                // WHAT HAPPENS TO IT, in a sentence. A field that
                                // takes a credential and says nothing about where
                                // it goes is one a shop is right to distrust.
                                Text(shop.words.callIt(forgetKey ? "mach.key_will_clear" : "mach.key_where"))
                                    .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }

            if !type.isEmpty {
                HStack(spacing: 8) {
                    Button(shop.words.callIt("mach.test")) { test() }
                        .disabled(!reachable || testing)
                    if testing { ProgressView().controlSize(.small) }
                    if let said {
                        HStack(spacing: 5) {
                            Image(systemName: worked ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                .foregroundStyle(worked ? Khayt.done : Khayt.attention)
                            Text(said)
                                .font(TypeScale.caption()).foregroundStyle(worked ? Khayt.done : Khayt.attention)
                                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

/// The camera half of the machine sheet.
///
/// Deliberately short. A shop sets a camera up once, and the fields that matter
/// are whether it is on, where it is, and which way up — the rest of what
/// `lib/webcam.js` carries (stream type, timelapse mode, cloud relay) belongs
/// to features this app does not have, and offering them would be asking for
/// answers nothing here reads.
private struct CameraSettings: View {
    let shop: Shop
    @Binding var enabled: Bool
    @Binding var snapshot: String
    @Binding var rotate: Int
    @Binding var flipH: Bool
    @Binding var flipV: Bool
    @Binding var note: String?
    @Binding var looking: Bool
    @Binding var offer: CameraOffer?
    let find: () -> Void
    let accept: () -> Void

    var body: some View {
        let words = shop.words
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Toggle(words.callIt("mac.camera"), isOn: $enabled)
                Spacer()
                // A shop should not have to know that its camera lives on
                // `/webcam/?action=snapshot`. This asks the printer.
                Button(words.callIt("mac.cam_find"), action: find)
                    .disabled(looking)
                if looking { ProgressView().controlSize(.small) }
            }

            if enabled {
                VStack(alignment: .leading, spacing: 4) {
                    Text(words.callIt("mac.cam_still")).font(TypeScale.caption()).foregroundStyle(.secondary)
                    // NO PLACEHOLDER. An example address is not English and
                    // not translatable, but it would be the one literal on this
                    // screen that never went through `Words` — and the guard
                    // that catches those is right to be blunt. The shape is in
                    // the caption below, which is a sentence and has an Arabic.
                    TextField("", text: $snapshot)
                        .textFieldStyle(.roundedBorder)
                    // A PATH IS ENOUGH. The shared rule makes it absolute
                    // against the printer's host, which is also the only host it
                    // may ever be fetched from.
                    Text(words.callIt("mac.cam_same_host"))
                        .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 14) {
                    Picker(words.callIt("mac.cam_rotate"), selection: $rotate) {
                        ForEach([0, 90, 180, 270], id: \.self) { Text("\($0)°").tag($0) }
                    }
                    .pickerStyle(.segmented).fixedSize()
                    Toggle(words.callIt("mac.cam_flip_h"), isOn: $flipH)
                    Toggle(words.callIt("mac.cam_flip_v"), isOn: $flipV)
                }
            }

            if let offer {
                OfferBox(words: words, offer: offer, accept: accept) { self.offer = nil }
            }

            if let note {
                Text(note).font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// "Found a camera" — the address, what taking it would change, and the
    /// owner's two answers.
    private struct OfferBox: View {
        let words: Words
        let offer: CameraOffer
        let accept: () -> Void
        let dismiss: () -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                Label(words.callIt("mac.cam_offer_title"), systemImage: "camera")
                    .font(TypeScale.body(weight: .semibold))
                Text(offer.url)
                    .font(TypeScale.caption().monospaced())
                    .textSelection(.enabled)
                    .lineLimit(2).truncationMode(.middle)
                    // An address reads left to right in Arabic too.
                    .environment(\.layoutDirection, .leftToRight)
                Text(words.callIt(offer.kind == "replace" ? "mac.cam_offer_replace"
                                  : offer.kind == "enable" ? "mac.cam_offer_enable" : "mac.cam_offer_new"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if offer.answer == .paused {
                    Text(words.callIt("mac.cam_offer_paused"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack {
                    Button(words.callIt("mac.cam_offer_use"), action: accept)
                    Button(words.callIt("mac.cam_offer_not_now"), action: dismiss)
                        .buttonStyle(.link)
                }
                .padding(.top, 2)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.quaternary.opacity(0.5)))
        }
    }
}

/// A camera a look found, offered to the owner rather than applied.
struct CameraOffer: Equatable {
    enum Answer: Equatable { case live, paused, warming }
    let url: String
    /// `new` | `replace` | `enable` — `lib/webcam.js suggestionFor`.
    let kind: String
    let answer: Answer
}

/// When a machine is out of action, and why.
///
/// ── THE MAC COULD HONOUR THESE AND NOT SET ONE ───────────────────────────
///
/// The band draws the window, the scheduler counts it against the machine's
/// load, and the delivery promise stops offering those hours — all three read
/// `downtimeBlocks`, and only Khayt could write one. A shop working on the Mac
/// could see that a printer was booked out and had to open the other app to
/// say so.
///
/// ── LOCAL WALL-CLOCK, THE SHAPE KHAYT WRITES ─────────────────────────────
///
/// `YYYY-MM-DDTHH:mm`, no zone, which is what a `datetime-local` input
/// produces. "Thursday 2pm" is what a shop means by a maintenance window, and
/// both apps have to write one shape or a window set here and read there would
/// be a different four hours.
struct DowntimeEditor: View {
    let shop: Shop
    @Binding var blocks: [Shop.DowntimeBlock]

    var body: some View {
        let words = shop.words
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(words.callIt("mach.downtime")).font(TypeScale.body(weight: .medium))
                Spacer()
                Button(words.callIt("mach.downtime_add")) {
                    // Tomorrow morning to tomorrow afternoon: a shape to edit
                    // rather than four empty fields to fill.
                    let start = Calendar.book.date(byAdding: .day, value: 1, to: Date()) ?? Date()
                    blocks.append(.init(from: Self.stamp(Self.at(start, hour: 9)),
                                        to: Self.stamp(Self.at(start, hour: 13)),
                                        reason: ""))
                }
            }
            if blocks.isEmpty {
                Text(words.callIt("mac.downtime_none"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            // ── BY IDENTITY, NOT BY POSITION ─────────────────────────────
            //
            // This was `ForEach(blocks.indices)` with `remove(at:)`: removing
            // a row while SwiftUI still held a binding to the last index read
            // past the end of the array, and an index is not an identity — the
            // rows below a removed one were redrawn as each other.
            ForEach($blocks.byID) { $block in
                // ── TWO LINES: WHEN, THEN WHY ─────────────────────────────
                //
                // One line held two date-and-time pickers, the reason and the
                // remove button, and two pickers are most of a 480-point
                // sheet: the reason was left about 80 points ("Lens clean, mi"
                // for "Lens clean, mirror check"), and in Arabic, where the
                // date is spelled longer, the second picker ran under the
                // sheet's edge (Nov 11 2026 review, B10). The reason is a
                // sentence, so it has the line under the dates to itself.
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        DatePicker("", selection: Self.date($block.from), displayedComponents: [.date, .hourAndMinute])
                            .labelsHidden().datePickerStyle(.compact)
                        // A symbol, not a typed "→": the symbol turns round in a
                        // right-to-left window and the character does not, so the
                        // Arabic row pointed from the end back to the start.
                        Image(systemName: "arrow.forward").foregroundStyle(Khayt.faint)
                        DatePicker("", selection: Self.date($block.to), displayedComponents: [.date, .hourAndMinute])
                            .labelsHidden().datePickerStyle(.compact)
                        Spacer(minLength: 0)
                        Button {
                            let gone = block.id
                            blocks.removeAll { $0.id == gone }
                        } label: { Image(systemName: "minus.circle") }
                            .buttonStyle(.borderless)
                            .help(words.callIt("common.delete"))
                            .accessibilityLabel(words.callIt("common.delete"))
                    }
                    TextField(words.callIt("mach.downtime_reason"), text: $block.reason)
                        .textFieldStyle(.roundedBorder)
                }
                // The pickers read in the SHOP's language, as every date this
                // app writes does (`Words.say`) — they took this Mac's, so an
                // Arabic sheet showed an English date and AM/PM.
                .environment(\.locale, words.locale)
                // A window that reads backwards is dropped on save by the
                // shared rule, silently — which would be a shop typing
                // something and finding nothing there. It is said here instead,
                // while it can still be corrected.
                if !block.isReadable {
                    Text(words.callIt("mac.downtime_backwards"))
                        .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                }
            }
        }
    }

    /// One end of a window as the picker's date, written back through
    /// `edited` so a picker reporting the minute it already shows is not an
    /// edit.
    static func date(_ stamp: Binding<String>) -> Binding<Date> {
        Binding(
            get: { parse(stamp.wrappedValue) ?? Date() },
            set: { stamp.wrappedValue = edited(stamp.wrappedValue, picked: $0) })
    }

    /// The windows a machine opens with — exactly as the book holds them.
    static func windows(of machine: Machine) -> [Shop.DowntimeBlock] {
        (machine.downtimeBlocks ?? []).map {
            .init(from: $0.from ?? "", to: $0.to ?? "", reason: $0.words)
        }
    }

    /// What the sheet hands the shared rule on save.
    static func payload(_ windows: [Shop.DowntimeBlock]) -> JSONValue {
        .array(windows.map {
            .object(["from": .string($0.from), "to": .string($0.to),
                     "reason": .string($0.reason)])
        })
    }

    /// One end of a window after the picker reports `picked`. Only a real
    /// change rewrites the field: a window Khayt wrote as `…T08:00:00.000Z`
    /// stays byte-for-byte what it was unless the shop moves it — a picker
    /// reporting the minute it already shows is not an edit.
    static func edited(_ was: String, picked: Date) -> String {
        if let old = parse(was), stamp(old) == stamp(picked) { return was }
        return stamp(picked)
    }

    /// `2026-09-10T14:00` — no zone, no seconds, matching Khayt's own field,
    /// on the book's clock (`Calendar.book`: Gregorian, this Mac's zone).
    static func stamp(_ date: Date) -> String {
        local("yyyy-MM-dd'T'HH:mm").string(from: date)
    }

    /// Every shape a real book holds, not only the one this sheet writes.
    ///
    /// ── A WINDOW KHAYT WROTE AS AN INSTANT MUST OPEN AS ITSELF ───────────
    ///
    /// `lib/downtime.js` and the shared save rule accept anything
    /// `new Date()` reads, and books do hold `2026-07-05T08:00:00.000Z` (the
    /// bundled sample shop does). Reading only the local form made such a
    /// window open as now→now, flagged "ends before it starts", and DROPPED
    /// on save — a shop lost a maintenance window by opening a printer and
    /// pressing Save (Sep 2026).
    ///
    /// A stamp with `Z` or an offset is an absolute instant; one without a
    /// zone is the shop's wall clock, read in the book's time zone.
    static func parse(_ text: String) -> Date? {
        let t = text.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty else { return nil }
        if let instant = Calendar.instant(t) { return instant }
        for shape in ["yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm:ss.SSS"] {
            if let d = local(shape).date(from: t) { return d }
        }
        return nil
    }

    private static func local(_ shape: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar.book
        f.timeZone = Calendar.book.timeZone
        f.dateFormat = shape
        return f
    }

    private static func at(_ day: Date, hour: Int) -> Date {
        Calendar.book.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
    }
}

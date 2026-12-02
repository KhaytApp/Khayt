import SwiftUI

/// Whether this screen is inside the old shell, which owns a real toolbar.
///
/// Default true, so a screen rendered on its own — a preview, a snapshot of one
/// table — keeps the buttons it has always had. Only the new shell says false,
/// and it says it once, for the whole content region.
private struct ClassicShellKey: EnvironmentKey { static let defaultValue = true }

extension EnvironmentValues {
    var classicShell: Bool {
        get { self[ClassicShellKey.self] }
        set { self[ClassicShellKey.self] = newValue }
    }
}

/// A screen's toolbar, which only the old shell has somewhere to put.
///
/// `.toolbar` does not ask where it is: it goes to the window's title bar, and
/// in the new shell the window has no title bar — see `WindowChrome`. Declaring
/// one there brought the system's bar back, which is the "big header above the
/// header" the shop saw on Jobs and the Board.
///
/// Every screen that had a toolbar calls this instead, and `ShellChromeTests`
/// fails if a bare `.toolbar` reappears in one.
extension View {
    func screenToolbar<C: ToolbarContent>(@ToolbarContentBuilder _ items: @escaping () -> C) -> some View {
        modifier(ScreenToolbar(items: items))
    }
}

private struct ScreenToolbar<C: ToolbarContent>: ViewModifier {
    @Environment(\.classicShell) private var classic
    @ToolbarContentBuilder let items: () -> C

    @ViewBuilder func body(content: Content) -> some View {
        if classic { content.toolbar(content: items) } else { content }
    }
}

/// What the screen in front of you can do, drawn in the app's own strip.
///
/// ── THE SAME ACTIONS, A DIFFERENT BAR ─────────────────────────────────────
///
/// These are not new buttons. Each one is the item its screen used to declare
/// as `ToolbarContent`, moved from the window's title bar into ours, because
/// the new shell has no window title bar to put them in. The conditions are the
/// screen's own — `canMoveJobs` still refuses on a sample book, the schedule
/// suggestion still needs something to schedule — so a button that was disabled
/// is disabled here.
///
/// The order follows `ShopWindow.classicScreens`, which is the order the app
/// decides what to show. Anything not listed simply has no actions: the
/// Dashboard and the calculator. (The customers were on that list too, and a
/// shop could not add one before its first job — see the customers branch.) (The inventory was on that list
/// and should not have been — see the New Spool item below.)
struct ScreenActions: View {
    @Bindable var shop: Shop
    /// The detail panel's switch, shared with `ShopWindow` through the same
    /// scene key rather than a second piece of state.
    @SceneStorage("inspector.showing") private var showInspector = true
    /// The catalogue's list-or-grid switch. The same scene key the screen
    /// itself reads, so the two are one control in two places rather than two
    /// controls disagreeing.
    @SceneStorage("catalogue.layout") private var catalogueLayout: Catalogue.Layout = .table

    var body: some View {
        // NOTHING while the lock stands in front of the screen, or the screen
        // is one this person may not open: the title strip's buttons opened
        // New Job, gift cards, Spoolman, Add printer and the scheduler as
        // sheets OVER the sign-in screen (alpha.62 re-check).
        if shop.needsSignIn || !shop.canShow(shop.shelf) {
            EmptyView()
        } else {
            actions
        }
    }

    private var actions: some View {
        HStack(spacing: Space.sm) {
            if shop.showingBoard || isJobs {
                JobsLayoutPicker(shop: shop).navyMenu()
                if !shop.showingBoard { JobsStageMenu(shop: shop).navyMenu() }
                plus("mac.new_job", enabled: shop.canMoveJobs) { shop.takingAJob = true }
            } else if shop.showingLibrary {
                // IMPORT, ON THE SCREEN IT IMPORTS INTO — the reason the old
                // toolbar grew this item. It exists in the Book menu as well,
                // and a shop with a folder of models that has not read the
                // menus has no way in that it can see.
                // THE ORDER moved to the library's own filter row, beside
                // grid-or-list and the tile size (`LibraryViewControls`).
                //
                // GROUP, CATEGORY, WHERE IT CAME FROM — the three menus that
                // CHANGE the selection — are one "Edit" menu now
                // (`EditSelectionMenu`): side by side with the sort they read
                // as three more filters.
                EditSelectionMenu(shop: shop)
                    .font(TypeScale.body(11.5))
                    .foregroundStyle(Role.onNavy2)
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .navyMenu()
                NavyAction(label: shop.words.callIt("mac.import_models"),
                           symbol: "square.and.arrow.down",
                           enabled: shop.canMoveJobs && !shop.importing, titled: true) {
                    Task { await shop.addModelToLibrary() }
                }
                // WHAT A SLICER SENT — only once the shop has switched it on,
                // or something is waiting.
                if shop.slicersAccepting || !shop.slicerUploads.isEmpty {
                    NavyAction(label: shop.words.callIt("mac.su_button")
                               + (shop.slicerUploads.isEmpty ? "" : " (\(Figure.isolated(Format.count(shop.slicerUploads.count))))"),
                               symbol: "tray.and.arrow.down") { shop.showingSlicerInbox = true }
                }
                // WHAT IS ALREADY IN THE FOLDER. A model dropped into the
                // library's folder from the Finder, another Mac or a phone is
                // adopted where it sits — see `LibraryStorage`. Runs on load
                // too; this is the "look now".
                NavyAction(label: shop.words.callIt("mac.storage_rescan"),
                           symbol: "arrow.triangle.2.circlepath",
                           enabled: shop.canMoveJobs && !shop.importing && !shop.libraryMoveBusy
                               && shop.libraryRoots != nil) {
                    Task { await shop.rescanStorage() }
                }
                // THE SHOP'S SHARE LINKS, only when the library is in the
                // vault, the one remote a link can share from.
                if shop.libraryOnVault {
                    NavyAction(label: shop.words.callIt("mac.vl_links"), symbol: "link") {
                        shop.showingVaultLinks = true
                    }
                    // Whether the vault is over its plan, for the banner above
                    // the library (`VaultLapseBanner`); at most every ten minutes.
                    .task {
                        await shop.refreshVaultLapse()
                        // Another Mac's vault changes, on coming back to the
                        // library (`Shop+VaultApply`); at most once a minute.
                        await shop.applyVaultChangesIfDue()
                    }
                    // Vault files listed for sale on makerrun.com.
                    NavyAction(label: shop.words.callIt("mac.vp_products"), symbol: "tag") {
                        shop.showingVaultProducts = true
                    }
                }
            } else if shop.showingCatalogue {
                layoutSwitch
                // THE CLOUD'S TWO WAYS IN. They were declared as toolbar items
                // only, and this shell draws no toolbar — so a shop could not
                // reach its web store or its storefront orders at all.
                if shop.cloudConnected {
                    // With how many quote requests wait, so the button says it.
                    NavyAction(label: shop.words.callIt("mac.online_orders")
                               + (shop.quoteRequestsWaiting > 0 ? " (\(Figure.isolated(Format.count(shop.quoteRequestsWaiting))))" : ""),
                               symbol: "tray.and.arrow.down") { shop.showingOnlineOrders = true }
                    NavyAction(label: shop.words.callIt("mac.ws_button"),
                               symbol: "storefront") { shop.showingWebStore = true }
                }
                plus("mac.new_product", enabled: shop.canMoveJobs) {
                    shop.editingProduct = shop.newProduct()
                }
            } else if shop.showingMachines {
                NavyAction(label: shop.words.callIt("sched.suggest_btn"),
                           symbol: "wand.and.stars",
                           enabled: !shop.schedulableRows.isEmpty && !shop.workingMachines.isEmpty) {
                    shop.forgetSchedule()
                    shop.schedulingWork = true
                }
                plus("mac.add_printer", enabled: shop.canMoveJobs) { shop.addingMachine = true }
            } else if shop.showingInventory {
                // THE SHELF HAD NO WAY TO PUT ANYTHING ON IT.
                //
                // `SpoolSheet` has always handled a spool that is not on the
                // shelf yet — its own heading, the catalogue lookup that only
                // makes sense for a new one — and `Shop.saveSpool(id: nil)`
                // has always written it, with a test. `addingSpool` was
                // declared, bound to the sheet, and reset on save. Nothing
                // ever set it to TRUE, so none of that was reachable and a
                // shop could correct a spool here but never add one.
                //
                // The comment above this struct listed the inventory among
                // the screens that "simply have no actions", which is how it
                // stayed unnoticed: the absence read as a decision.
                // Every roll a shop already keeps in Spoolman, in one go
                // rather than one form at a time.
                Button(shop.words.callIt("mac.spoolman_import") + "…") { shop.importingSpoolman = true }
                    .disabled(!shop.canMoveJobs)
                    // ON NAVY. A system button draws its text for a light
                    // surface, and on this strip that was dark grey on navy —
                    // readable only by someone who already knew it was there.
                    // Forcing the dark scheme then left it faint in dark mode,
                    // so the ink is the strip's own — see `WellButtonStyle`.
                    .buttonStyle(WellButtonStyle(onNavy: true))
                plus("mac.new_spool", enabled: shop.canMoveJobs) { shop.addingSpool = true }
            } else if shop.showingExpenses {
                period
                // A supplier's receipt read off its QR, beside the typed one.
                Button(shop.words.callIt("mac.receipt_add") + "\u{2026}") { shop.startReadingReceipt() }
                    .disabled(!shop.canMoveJobs)
                    .buttonStyle(WellButtonStyle(onNavy: true))
                plus("exp.add_title", enabled: shop.canMoveJobs) { shop.addingExpense = true }
            } else if shop.showingWaste {
                period
                plus("waste.add", enabled: shop.canMoveJobs) { shop.loggingWaste = true }
            } else if shop.showingGiftCards {
                plus("mac.issue_gift_card", enabled: true) { shop.issuingGiftCard = true }
            } else if shop.showingCustomers {
                // A CUSTOMER BEFORE THEIR FIRST JOB. The only way in was File ▸
                // New Customer, and the empty screen said a customer appears
                // "once a job is billed to them" — so a shop wanting to write
                // down who it is quoting had no button it could see.
                plus("mac.new_customer", enabled: shop.canMoveJobs) {
                    shop.editingCustomer = Shop.newCustomer()
                }
            } else if shop.showingReports, shop.reportPage == .best {
                period
            } else if shop.showingReports, shop.reportPage == .profit {
                // Which period the P&L covers, and the file it is exported as.
                PnlPeriodMenu(shop: shop)
                    .font(TypeScale.body(11.5))
                    .foregroundStyle(Role.onNavy2)
                    .fixedSize()
                    .navyMenu()
                PnlExportMenu(shop: shop)
                    .foregroundStyle(Role.onNavy2)
                    .fixedSize()
                    .navyMenu()
                // The P&L's grain: by quarter, the table's word, or by month.
                Picker("", selection: $shop.pnlByMonth) {
                    Text(shop.words.callIt("mac.by_quarter")).tag(false)
                    Text(shop.words.callIt("mac.by_month")).tag(true)
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                // On navy, like the button above: the segmented control's
                // labels were dark grey on the strip.
                .navyMenu()
            }

            // THE PANEL'S SWITCH, on every screen that has a panel.
            //
            // The old toolbar carried it and the new strip did not, so with the
            // panel closed there was no way to open it again — the menu item
            // reads a focused value, which needs the window key and does not
            // help a shop looking for the button it had yesterday.
            if wantsPanel {
                NavyAction(label: shop.words.callIt(showInspector ? "mac.hide_details"
                                                                 : "mac.show_details"),
                           symbol: "sidebar.trailing") {
                    showInspector.toggle()
                }
            }
        }
    }

    /// Whether this screen has a panel at all — the same list `ShopWindow`
    /// keeps, minus the switch itself, because a button that says "show" and
    /// shows nothing is worse than no button.
    private var wantsPanel: Bool {
        !shop.showingDashboard && !shop.showingBoard
            && !shop.showingMachines && !shop.showingInventory
            && !shop.showingExpenses && !shop.showingWaste && !shop.showingReports
            && !shop.showingCatalogue && !shop.showingColour && !shop.showingPortfolio
            && !shop.showingCalculator && !shop.showingGiftCards && !shop.showingConnectedApps
    }

    /// The jobs table: the screen the app falls through to, so it is named by
    /// everything else being off rather than by a flag of its own.
    private var isJobs: Bool {
        !shop.showingDashboard && !shop.showingLibrary && !shop.showingBoard
            && !shop.showingMachines && !shop.showingInventory && !shop.showingExpenses
            && !shop.showingWaste && !shop.showingReports && !shop.showingCatalogue
            && !shop.showingCalculator && !shop.showingColour && !shop.showingPortfolio
            && !shop.showingGiftCards && !shop.showingCustomers && !shop.showingConnectedApps
    }

    /// The screen's primary action — the one thing it exists to add — which
    /// says its word on the strip rather than only in a tooltip.
    private func plus(_ key: String, enabled: Bool, act: @escaping () -> Void) -> some View {
        NavyAction(label: shop.words.callIt(key), symbol: "plus", enabled: enabled, titled: true,
                   whyNot: shop.lockedReason, act: act)
    }

    private var period: some View {
        PeriodMenu(shop: shop)
            .font(TypeScale.body(11.5))
            .foregroundStyle(Role.onNavy2)
            .fixedSize()
            .navyMenu()
    }

    private var layoutSwitch: some View {
        HStack(spacing: 2) {
            layoutChoice(.table, "list.bullet", "mac.view_list")
            layoutChoice(.grid, "square.grid.2x2", "mac.view_grid")
        }
        .padding(2)
        .background(Color.white.opacity(0.1), in:
                        RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
    }

    private func layoutChoice(_ which: Catalogue.Layout, _ symbol: String, _ key: String) -> some View {
        let on = catalogueLayout == which
        return Button { catalogueLayout = which } label: {
            Image(systemName: symbol)
                .font(.system(size: 10.5, weight: .semibold))
                .frame(width: 22, height: 18)
                .background(on ? Color.white.opacity(0.16) : .clear, in:
                                RoundedRectangle(cornerRadius: 4, style: .continuous))
        }
        .buttonStyle(.plain)
        .foregroundStyle(on ? Role.onNavy : Role.onNavy3)
        .help(shop.words.callIt(key))
        .accessibilityLabel(shop.words.callIt(key))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }
}

/// A worded action in a soft well, in the app's own ink — on navy or on a card.
///
/// ── WHY NOT THE SYSTEM BUTTON ────────────────────────────────────────────
///
/// "Import from Spoolman…" on the navy strip and "Add supplier" on the
/// suppliers card were system push buttons, and in dark mode both drew as
/// faint grey text that read as switched off whether or not they were (alpha.51
/// review). The system's ink is chosen for its own grounds, not for navy or
/// `Role.surf`. So the ink is ours: full `onNavy` / `text` when the action can
/// be taken, the third ink when it cannot — the disabled state still says so,
/// and an enabled one can no longer be mistaken for it.
struct WellButtonStyle: ButtonStyle {
    var onNavy = false
    @Environment(\.isEnabled) private var enabled

    static func ink(onNavy: Bool, enabled: Bool) -> Color {
        switch (onNavy, enabled) {
        case (true, true):   Role.onNavy
        case (true, false):  Role.onNavy3
        case (false, true):  Role.text
        case (false, false): Role.text3
        }
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(TypeScale.body(11.5))
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .foregroundStyle(Self.ink(onNavy: onNavy, enabled: enabled))
            .background(onNavy ? AnyShapeStyle(Color.white.opacity(configuration.isPressed ? 0.18 : 0.1))
                               : AnyShapeStyle(configuration.isPressed ? Role.line2 : Role.surf3),
                        in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .contentShape(Rectangle())
    }
}

/// One action, on navy.
///
/// A symbol in a soft well rather than a bordered button: navy is a ground, and
/// a system-bordered control on it draws its own light grey capsule. The word
/// is not lost with the border — it is the help text AND the accessibility
/// label, which is what the toolbar item carried too.
///
/// ── THE PRIMARY ACTION SAYS ITS WORD ─────────────────────────────────────
///
/// Every action here was a 26×22 symbol, so "New Job", "New product" and
/// "Import models" were a plus or an arrow a shop had to hover to read. The
/// one action a screen exists for (`titled`) now draws the word beside its
/// symbol; the secondary ones stay a symbol with a tooltip. When the window is
/// too narrow for the word — 900pt in Arabic, with a long title — it falls back
/// to the symbol alone rather than squeezing the search field or the status.
struct NavyAction: View {
    let label: String
    let symbol: String
    var enabled = true
    var titled = false
    /// Why it is off, said on hover — a greyed "New Customer" on a book this
    /// Mac may only read gave no reason at all.
    var whyNot: String? = nil
    let act: () -> Void

    /// The catalogue's "+ Add Printer" carries its own plus; the symbol already
    /// draws one, so the word drops it.
    var word: String {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        return trimmed.hasPrefix("+") ? String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces)
                                      : trimmed
    }

    var body: some View {
        Button(action: act) {
            if titled {
                ViewThatFits(in: .horizontal) {
                    worded
                    bare
                }
            } else {
                bare
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(enabled ? Role.onNavy : Role.onNavy3)
        .disabled(!enabled)
        .help(enabled ? word : (whyNot.map { word + " \u{2014} " + $0 } ?? word))
        .accessibilityLabel(word)
        .accessibilityHint(enabled ? "" : (whyNot ?? ""))
    }

    private var bare: some View {
        Image(systemName: symbol)
            .font(.system(size: 11.5, weight: .semibold))
            .frame(width: 26, height: 22)
            .background(Color.white.opacity(0.1), in:
                            RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .contentShape(Rectangle())
    }

    private var worded: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol)
                .font(.system(size: 10.5, weight: .semibold))
            Text(word)
                .font(TypeScale.body(11.5, weight: .medium))
                .lineLimit(1)
        }
        .fixedSize()
        .padding(.horizontal, 9)
        .frame(height: 22)
        .background(Color.white.opacity(0.1), in:
                        RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .contentShape(Rectangle())
    }
}

extension View {
    /// A system menu or picker drawn on the navy strip.
    ///
    /// A borderless `Menu` ignores `foregroundStyle` for its title and draws
    /// it in the system's ink for the CURRENT appearance — so in light mode
    /// "This month", Group, Category and the sort order were dark grey on navy,
    /// and the Library's Group menu was as good as invisible. The strip is
    /// navy in both appearances, so its controls are always drawn as on a dark
    /// ground; `NavyAction` and `WellButtonStyle(onNavy:)` already ink
    /// themselves with `Role.onNavy*` for the same reason.
    func navyMenu() -> some View {
        environment(\.colorScheme, .dark)
    }
}

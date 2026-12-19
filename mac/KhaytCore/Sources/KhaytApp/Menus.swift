import SwiftUI
import KhaytCore

/// The menu bar.
///
/// Everything this app can do is here, with a key for it. A menu you have to
/// know is there is a feature for the person who wrote it — and on a Mac the
/// menu bar is the one surface where a person can go looking for what an app
/// does without having to guess which thing is right-clickable.
///
/// ── THE ITEMS ARE VIEWS, AND THE SHOP IS HANDED TO THEM ─────────────────────
///
/// Two problems, and the fix for the second is what fixes the first.
///
/// A `Commands` body does not re-run when an `@Observable` it read changes, so
/// items built straight into `Commands` freeze in whatever enabled state they
/// had at launch. The developer forums' answer is to put the items in a `View`,
/// and that is right: a View body does re-run.
///
/// `focusedSceneValue` / `@FocusedValue` is the documented way to tell those
/// views WHICH shop to act on, and it delivers nil here. Tried under `Window`
/// and under `WindowGroup`, declared with `@Entry` and with an explicit
/// `FocusedValueKey`, read from a `Commands` type and from a `View`. Nil every
/// time — visible structurally, because the Book menu's picker is inside an
/// `if let shop` and simply is not built.
///
/// So the shop is handed down. This app has one window and one book; the
/// indirection would start paying for itself at the second window, and can be
/// put back then.
struct KhaytCommands: Commands {
    let shop: Shop

    var body: some Commands {
        // ── NOTHING FROM THE MENU BAR WHILE NOBODY IS SIGNED IN ───────────
        //
        // The sign-in screen replaced the window's content and nothing else:
        // the menus stayed live behind it, so a person at a locked Mac could
        // export the book, set the shop up again, or sign it in to a cloud
        // server of their choosing (alpha.62 review). Every command that
        // touches the book is disabled while `needsSignIn` — a disabled item's
        // shortcut does not fire either — and each write it reaches is gated
        // on its own as well (`LockGate`). About and Check for Updates stay.
        // ⌘N takes a job. It IS the new-document gesture for this app: the
        // thing a shop makes is an order, and the File menu is where a Mac user
        // looks for "new".
        CommandGroup(replacing: .newItem) { NewJobCommand().environment(shop).disabled(shop.needsSignIn) }

        // ── THE MAC'S OWN FILE COMMANDS ────────────────────────────────────
        //
        // Duplicate (⌘D), Delete (⌘⌫), Share and Print (⌘P), where every Mac
        // app keeps them, acting on what is in front — see
        // `Shop+Conventions.swift`, where each one is a door onto a path the
        // app already had. Greyed, not hidden, when there is nothing in front
        // for them to act on.
        // In a Group: a `Commands` body takes at most ten children, and these
        // two made it twelve (fine in a debug build here, "extra argument in
        // call" in CI's app build).
        //
        // AFTER `.saveItem`, never replacing it: on macOS that group holds
        // File ▸ Close (⌘W) too. Replacing it took Close away, and ⌘W closed
        // nothing (alpha.78, reported by the shop).
        Group {
            CommandGroup(after: .saveItem) { EditCommands().environment(shop).disabled(shop.needsSignIn) }
            CommandGroup(replacing: .printItem) { PrintCommands().environment(shop).disabled(shop.needsSignIn) }
            // One model out as a `.khaytbundle`, and back in (`Shop+ModelBundle`).
            CommandGroup(after: .importExport) { ModelBundleCommands().environment(shop).disabled(shop.needsSignIn) }
            // File ▸ Khayt Cloud: the account, where a document app keeps
            // what happens to its document (Nov 2026 review).
            CommandGroup(after: .importExport) {
                Menu(Words.upfront("mac.nav_cloud")) { CloudMenuItems(withSettings: true) }
                    .environment(shop).disabled(shop.needsSignIn)
            }
        }

        CommandGroup(replacing: .appInfo) {
            Button(shop.words.callIt("mac.about_khayt")) { About.show() }
            // Under About, above Settings — where macOS puts it in every app
            // that has one, so nobody has to look for it.
            Divider()
            CheckForUpdatesCommand(shop: shop)
        }

        // Into the View menu AppKit already puts there, beside Show Sidebar,
        // rather than a menu of our own: a shop looking for how a list is
        // ordered looks under View.
        CommandGroup(after: .sidebar) {
            DetailsCommand()
            Divider()
            SortMenu().environment(shop).disabled(shop.needsSignIn)
            // Grid or list, and the tile size — `LibraryDisplay`.
            LibraryViewCommands().environment(shop).disabled(shop.needsSignIn)
            // The inspector's viewer: iso, front, top, side (⌥⌘1–4).
            ModelViewCommands().environment(shop).disabled(shop.needsSignIn)
            Divider()
            if !shop.professionalOnly("kiosk") { KioskCommand().disabled(shop.needsSignIn) }
        }

        // Find, where every Mac app keeps it. `.searchable` puts the field in
        // the toolbar and wires nothing to it — a search box you can only reach
        // with the mouse is a search box in the wrong app.
        CommandGroup(after: .pasteboard) {
            Divider()
            FindCommand().disabled(shop.needsSignIn)
        }

        // `Words.upfront`, not `shop.words`: these titles are built with the
        // scene, before a book is open, and a menu title is never rewritten
        // afterwards. The catalogue is already warm — see `Words.preload`.
        // THE HELP MENU, which macOS supplies empty and which stays empty
        // unless something is put in it. An app whose Help menu holds nothing
        // is an app that has told you it has no help.
        CommandGroup(replacing: .help) {
            HelpCommand()
            // A tester's report, with what it takes to reproduce it — see `Feedback`.
            Button(Words.upfront("mac.feedback_menu")) { shop.askForFeedback() }.disabled(shop.needsSignIn)
            // The beta thank-you: a report to Khayt Cloud, or khaytapp.com — see `ReportSheet`.
            Button(Words.upfront("mac.report_menu")) { shop.askToReport() }.disabled(shop.needsSignIn)
            // The Khayt community on Discord: a web page, so it needs no open book.
            Button(Words.upfront("mac.community_menu")) { Shop.openCommunity() }
        }

        // In a Group: a `Commands` body takes at most ten children, and the
        // Tools menu made it eleven.
        Group {
            CommandMenu(Text(Words.upfront("mac.menu_book"))) { BookMenu().environment(shop).disabled(shop.needsSignIn) }
            CommandMenu(Text(Words.upfront("mac.menu_go"))) { GoMenu().environment(shop).disabled(shop.needsSignIn) }
            CommandMenu(Text(Words.upfront("mac.menu_job"))) { JobMenu().environment(shop).disabled(shop.needsSignIn) }
            CommandMenu(Text(Words.upfront("mac.menu_model"))) { ModelMenu().environment(shop).disabled(shop.needsSignIn) }
            // The Bed Ready tools — HueForge, calibration, Orca filaments —
            // which open a window of their own (`StudioWindow`).
            CommandMenu(Text(Words.upfront("mac.menu_tools"))) { ToolsMenu().environment(shop).disabled(shop.needsSignIn) }
        }
    }
}

/// Show or hide the details pane.
///
/// ⌥⌘I, which is where macOS puts an inspector. The state belongs to the
/// window, so this reads it through the focused scene value and disables itself
/// when there is no window — rather than being a live menu item that does
/// nothing.
private struct DetailsCommand: View {
    @FocusedValue(\.inspectorShowing) private var showing

    var body: some View {
        Button(Words.upfront(showing?.wrappedValue == false ? "mac.show_details" : "mac.hide_details")) {
            showing?.wrappedValue.toggle()
        }
        .keyboardShortcut("i", modifiers: [.option, .command])
        .disabled(showing == nil)
    }
}

/// ⌃⌘K opens the kiosk — see `KioskWindow`.
private struct KioskCommand: View {
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Button(Words.upfront("mac.kiosk_open")) { openWindow(id: KioskWindow.id) }
            .keyboardShortcut("k", modifiers: [.control, .command])
    }
}

/// ⌘F puts the caret in the toolbar's search field.
private struct FindCommand: View {
    @FocusedValue(\.searchWanted) private var wanted

    var body: some View {
        Button(Words.upfront("mac.find")) { wanted?.wrappedValue = true }
            .keyboardShortcut("f")
            // Enabled wherever a screen offers a search field. It used to be
            // switched off on macOS 14 as well, because `searchFocused` arrived
            // in 15 and there was no way to move focus into a `.searchable`
            // field before it — so ⌘F was a menu item that could not work. The
            // app's floor is 26 now and it always can.
            .disabled(wanted == nil)
    }
}

/// Each menu's items, as a View so the focused value arrives and the enabled
/// state keeps up. See the note on `KhaytCommands`.
private struct BookMenu: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        // Sign out, so the next person signs in. Only while the lock is in
        // force and somebody is signed in — otherwise there is nothing to lock.
        Button(Words.upfront("mac.lock_now")) { shop.lockNow() }
            .keyboardShortcut("l", modifiers: [.control, .command])
            .disabled(!shop.lockInForce || shop.signedIn == nil)
        Divider()
        Button(Words.upfront("mac.reload")) { shop.reload() }
            .keyboardShortcut("r")
        // The first-run setup, again — for a shop that closed it, or wants to
        // add a printer's price the quick way. On a Mac with no book yet this
        // is how one is started.
        Button(Words.upfront("mac.setup_menu") + "\u{2026}") { shop.settingUpShop = true }
            .disabled(!shop.canRunSetup)

        Divider()
        // A backup is taken once a day on its own; this is for the shop that
        // is about to do something it might want to undo.
        Button(Words.upfront("mac.back_up_now")) {
            Task { await shop.backUpNow() }
        }
        .disabled(!shop.canMoveJobs)
        Button(Words.upfront("mac.reveal_backups")) { shop.revealBackups() }
            .disabled(shop.source.build == nil)
        // The other half of a backup. Listed rather than opened through a file
        // picker: the backups a shop should be choosing between are the ones in
        // its own folder, and a picker invites choosing something else.
        Menu(Words.upfront("mac.restore_backup")) {
            let shelf = Array(shop.restorable.prefix(12))
            if shelf.isEmpty {
                Text(Words.upfront("mac.restore_none"))
            } else {
                ForEach(shelf) { backup in
                    Button(backup.filename) { shop.restoring = backup }
                }
            }
        }
        .disabled(!shop.canMoveJobs)
        // Not a backup, and named so nobody reaches for it as one: this is the
        // copy that leaves, and it has had the shop's credentials taken out.
        // Read only — it counts the difference and sends nothing.
        // Adding models. In the File menu with the other things that bring
        // something into the book, and disabled while one is running — a second
        // panel over a running import is two records for one file.
        Button(Words.upfront("mac.add_model") + "\u{2026}") {
            Task { await shop.addModelToLibrary() }
        }
        .disabled(!shop.canMoveJobs || shop.importing)
        .keyboardShortcut("i", modifiers: [.command, .shift])

        // A supplier's expense, read off the ZATCA QR on its receipt.
        Button(Words.upfront("mac.receipt_add") + "\u{2026}") { shop.startReadingReceipt() }
            .disabled(!shop.canMoveJobs)

        // The whole rack, from the menu; one spool from its own context menu on
        // the shelf. Not a write, so it does not wait on `canMoveJobs` — a
        // read-only book can still print labels for the rack it describes —
        // but an empty shelf has nothing to label.
        Button(Words.upfront("mac.print_labels")) {
            Task { await shop.askForShelfLabels() }
        }
        .disabled(shop.spools.isEmpty)

        // Today's figures on one page. A read, like the labels: a read-only
        // book can still be reported on. Behind the analytics lock, because
        // it is the day's revenue.
        Button(Words.upfront("mac.eod_menu")) {
            Task { await shop.askForEndOfDay() }
        }
        .disabled(shop.engine == nil || !shop.lockAllows("analytics", "view"))

        // Who did what: the team activity log this app has always written
        // and never shown. A read, behind the lock's `logs` area as the
        // desktop's Activity button is.
        Button(Words.upfront("audit.btn_title") + "\u{2026}") { shop.showingActivityLog = true }
            .disabled(!shop.lockAllows("logs", "view"))

        // Only where the shop has agreed to it. A menu item offering to send a
        // summary of the book to a vendor, on a shop that has switched the
        // feature off, is an advertisement in a menu.
        // In Simple neither is there at all (S4: `ai` and `campaigns` are
        // Professional in the shared map).
        if shop.aiAssistantAllowed {
            if !shop.professionalOnly("ai") {
                Button(Words.upfront("mac.ask_the_book") + "\u{2026}") { shop.askingTheBook = true }
                    .disabled(!shop.lockAllows("analytics", "view"))
            }
            if !shop.professionalOnly("campaigns") {
                Button(Words.upfront("camp.title") + "\u{2026}") { shop.planningCampaign = true }
            }
        }

        // The cloud account. Also under File ▸ Khayt Cloud and in Settings ›
        // Khayt Cloud (Nov 2026 review); kept here for one release so a shop
        // that learned it here still finds it. One view, so the two menus
        // cannot drift apart.
        CloudMenuItems()
        Button(Words.upfront("mac.export_copy")) {
            Task { await shop.exportForSharing() }
        }
        .disabled(shop.source.build == nil)
        // One item per accounting package, rather than a format picker in a
        // sheet. A shop uses one of these and uses it every quarter; the
        // choice is a property of the shop, not a question to be asked each
        // time, and a submenu remembers nothing but costs nothing either.
        // The shop's own copy of everything, in a form a spreadsheet opens.
        // Beside the other two exports because the question a shop is asking
        // when it reaches this menu is "get my data out", and which of the
        // three it wants is the next question rather than a different screen.
        Button(Words.upfront("mac.export_csv")) {
            Task { await shop.exportEverythingAsCsv() }
        }
        .disabled(shop.source.build == nil)
        Menu(Words.upfront("mac.export_accounting")) {
            ForEach(Shop.accountingFormats, id: \.0) { key, name in
                Button(name) { Task { await shop.exportForAccounting(format: key) } }
            }
        }
        .disabled(shop.orders.isEmpty && shop.expenses.isEmpty)
        // The profit and loss over the period chosen on the Reports page — the
        // figures that page draws, as a spreadsheet or a page to send. Here as
        // well as on the page, because "get my numbers out" is asked from this
        // menu; the period is the page's, and the file's name says which.
        Menu(Words.upfront("pnl.export")) {
            Button(Words.upfront("pnl.export_csv")) { Task { await shop.exportPnl(.csv) } }
            Button(Words.upfront("pnl.export_pdf")) { Task { await shop.exportPnl(.pdf) } }
        }
        .disabled(shop.engine == nil)

        Divider()
        Picker(Words.upfront("mac.open_book"), selection: Binding(get: { shop.source }, set: { shop.open($0) })) {
            ForEach(Shop.available) { Text($0.title(shop.words)).tag($0) }
        }
    }
}

private struct GoMenu: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        // ⌘K, "Go to…": anything in the book by name or number, and every
        // screen below — see `GoToPalette`. Plain ⌘K: ⌃⌘K is the kiosk and
        // ⇧⌘K the calculator, and `MenuCoverageTests` holds all three apart.
        Button(Words.upfront("mac.goto") + "\u{2026}") { shop.goingTo = true }
            .keyboardShortcut("k")
            .disabled(!shop.canGoToAnything)
        // ⌘J, "Jump to in Library…": the library alone — models, folders,
        // compressed files, tags, saved searches — see `LibraryJumpPalette`.
        // ⌘J was free: checked against every `keyboardShortcut` in the app
        // (`MenuCoverageTests.shortcutsAreUnique` holds it so).
        Button(Words.upfront("mac.jump") + "\u{2026}") { shop.jumping = true }
            .keyboardShortcut("j")
            .disabled(!shop.canJumpInLibrary)
        Divider()
        Button(Words.upfront("mac.nav_today")) { shop.shelf = .dashboard }
            .keyboardShortcut("1", modifiers: .command)
        Button(Words.upfront("mac.all_jobs")) { shop.shelf = .jobs(nil) }
            .keyboardShortcut("2", modifiers: .command)
        SavedFiltersMenu()

        Button(Words.upfront("mac.board")) { shop.shelf = .board }
            .keyboardShortcut("7", modifiers: .command)
        Button(Words.upfront("mac.customers")) { shop.shelf = .customers }
            .keyboardShortcut("3", modifiers: .command)
            
        Button(Words.upfront("mac.library")) { shop.shelf = .library(nil) }
            .keyboardShortcut("4", modifiers: .command)
        Button(Words.upfront("mac.machines")) { shop.shelf = .machines }
            .keyboardShortcut("5", modifiers: .command)
        Button(Words.upfront("mac.inventory")) { shop.shelf = .inventory }
            .keyboardShortcut("8", modifiers: .command)
        Button(Words.upfront("cat.title")) { shop.shelf = .catalogue }
            .keyboardShortcut("6", modifiers: .command)
        // ⇧⌘K, not a digit: ⌘0 through ⌘9 are all taken, and SwiftUI does not
        // warn about a clash — it drops the shortcut on the second claimant, so
        // adding a second ⌘9 here would have quietly cost Expenses its key and
        // given this nothing. Checked the whole app's shortcuts rather than
        // guessing at a free one.
        Button(Words.upfront("mac.calc_title")) { shop.shelf = .calculator }
            .keyboardShortcut("k", modifiers: [.command, .shift])

        // ⇧⌘S, checked against every shortcut in the app rather than guessed
        // at — SwiftUI drops a clashing one silently, and the note above says
        // what that cost last time.
        //
        // A scanner types and presses Return, so the useful thing a keyboard
        // shortcut does here is put the cursor where the typing will land.
        Button(Words.upfront("mac.scan_title") + "\u{2026}") { shop.scanning = true }
            .keyboardShortcut("s", modifiers: [.command, .shift])

        Divider()
        // Three screens the sidebar has always had and this menu never listed,
        // so the only way to reach them was to click. "Use the menu bar to give
        // people easy access to all the commands they need to do things in your
        // app" — and a screen you cannot get to from the menu bar is a screen
        // with no keyboard route at all.
        // GATED LIKE THE SIDEBAR ROW. Hiding the row while ⌘9 still opens the
        // screen is half a gate — and the shortcut is the half nobody would
        // find by looking.
        if shop.canShow(.expenses) {
            Button(Words.upfront("exp.title")) { shop.shelf = .expenses }
                .keyboardShortcut("9", modifiers: .command)
        }
        Button(Words.upfront("waste.title")) { shop.shelf = .waste }
        if shop.canShow(.reports) {
            Button(Words.upfront("mac.pnl_title")) { shop.shelf = .reports }
                .keyboardShortcut("0", modifiers: .command)
        }
    }
}

/// View ▸ as Grid / as List, and the tile size with ⌘+ and ⌘−.
///
/// ⌥⌘0 for the middle size rather than ⌘0, which Go ▸ Reports has held since
/// long before the library had sizes.
private struct LibraryViewCommands: View {
    @Environment(Shop.self) private var shop
    private var display: LibraryDisplay { LibraryDisplay.shared }

    var body: some View {
        Picker(Words.upfront("mac.lg_view"), selection: Binding(
            get: { display.layout }, set: { display.layout = $0 })) {
            ForEach(LibraryLayout.allCases) { layout in
                Text(Words.upfront(layout.wordKey)).tag(layout)
            }
        }
        .disabled(!shop.showingLibrary)
        Button(Words.upfront("mac.lg_larger")) { display.larger() }
            .keyboardShortcut("+", modifiers: .command)
            .disabled(!shop.showingLibrary || display.layout != .grid || display.tileSize.larger == nil)
        Button(Words.upfront("mac.lg_smaller")) { display.smaller() }
            .keyboardShortcut("-", modifiers: .command)
            .disabled(!shop.showingLibrary || display.layout != .grid || display.tileSize.smaller == nil)
        Button(Words.upfront("mac.lg_default_size")) { display.resetSize() }
            .keyboardShortcut("0", modifiers: [.command, .option])
            .disabled(!shop.showingLibrary || display.layout != .grid || display.tileSize == .medium)
        Divider()
        // LIBRARY HEALTH: what is wrong with the library, and the fixes
        // (`LibraryHealthView`). From any screen — it opens the library.
        // No shortcut: it is looked at now and then, not every day.
        Button(Words.upfront("mac.lh_title")) { shop.openLibraryHealth() }
            .disabled(shop.files.isEmpty)
    }
}

private struct SortMenu: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        @Bindable var shop = shop
        // A Picker rather than five buttons, so the current order carries a
        // tick and the menu says what is true as well as what is possible.
        Picker(Words.upfront("mac.sort_by"), selection: $shop.librarySort) {
            ForEach(LibrarySort.allCases) { sort in
                Text(Words.upfront(sort.key)).tag(sort)
            }
        }
        .disabled(!shop.showingLibrary)
    }
}

private struct NewJobCommand: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        Button(Words.upfront("mac.new_job")) { shop.takingAJob = true }
            .keyboardShortcut("n")
            .disabled(!shop.canMoveJobs)
        // A write, like New Job beside it: on the sample shop or a book another
        // app holds, the sheet would open and its Save could not land.
        // ⌥⌘N: a customer is the other thing a shop writes down most, and
        // with no shortcut and no button on the Customers screen once one
        // existed, Turki found no way to add one (Nov 10).
        Button(Words.upfront("mac.new_customer")) { shop.editingCustomer = Shop.newCustomer() }
            .disabled(!shop.canMoveJobs)
            .keyboardShortcut("n", modifiers: [.command, .option])
        // The catalogue could be read on this Mac and not added to.
        Button(Words.upfront("mac.new_product") + "\u{2026}") {
            shop.editingProduct = shop.newProduct()
        }
        .disabled(!shop.canMoveJobs)
            .keyboardShortcut("n", modifiers: [.command, .shift])
            .disabled(!shop.canMoveJobs)
        // THE OTHER THINGS A SHOP ADDS, which had only their screen's "+":
        // no menu item, so no keyboard path and nothing for somebody looking
        // in File ▸ New. Each goes to its screen first, because that is where
        // its sheet lives, and is offered only where that screen is.
        Divider()
        if shop.canShow(.inventory) {
            Button(Words.upfront("mac.new_spool") + "\u{2026}") { shop.shelf = .inventory; shop.addingSpool = true }
                .disabled(!shop.canMoveJobs)
        }
        if shop.canShow(.machines) {
            Button(Words.upfront("mac.add_printer") + "\u{2026}") { shop.shelf = .machines; shop.addingMachine = true }
                .disabled(!shop.canMoveJobs)
        }
        if shop.canShow(.expenses) {
            Button(Words.upfront("exp.add_title") + "\u{2026}") {
                shop.shelf = .expenses
                DispatchQueue.main.async { shop.addingExpense = true }
            }
            .disabled(!shop.canMoveJobs)
        }
        if shop.canShow(.waste) {
            Button(Words.upfront("waste.add") + "\u{2026}") {
                shop.shelf = .waste
                DispatchQueue.main.async { shop.loggingWaste = true }
            }
            .disabled(!shop.canMoveJobs)
        }
    }
}

/// File ▸ Duplicate and Delete.
///
/// ⌘D copies the selected job — into the new-job sheet, nothing written until
/// Save — or the selected catalogue product, into the product sheet. ⌘⌫ asks to
/// delete what is in front through the right-click menu's own question: the
/// library's VISIBLE selection, or the chosen jobs or customers — only those
/// the rule allows (`Shop+Delete.swift`).
private struct EditCommands: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        Button(Words.upfront("mac.duplicate")) { Task { await shop.duplicateFrontmost() } }
            .keyboardShortcut("d")
            .disabled(shop.duplicateTarget == nil)
        // Whatever is in front: the library's visible models, the chosen jobs
        // or the chosen customers (`Shop.deleteTarget`). Greyed when none of
        // them may go; ⌫ on the list itself says why.
        Button(Words.upfront("common.delete") + "\u{2026}") { shop.askToDeleteFrontmost() }
            .keyboardShortcut(.delete, modifiers: .command)
            .disabled(shop.deleteTarget == nil)
    }
}

/// File ▸ Export Model Bundle… and Import Model Bundle….
///
/// Export is the one selected model whose file is on this Mac; Import makes a
/// new model, so it waits on a book this app may write. No shortcuts: neither
/// is something a shop does every hour.
private struct ModelBundleCommands: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        Divider()
        Button(Words.upfront("mac.mb_export") + "\u{2026}") { Task { await shop.exportModelBundle() } }
            .disabled(!shop.showingLibrary || !shop.selectionIsOnThisMac)
        Button(Words.upfront("mac.mb_import_menu") + "\u{2026}") { Task { await shop.chooseModelBundle() } }
            .disabled(!shop.canMoveJobs || shop.importing)
        // File ▸ Import CSV ▸ Spools / Clients / Products — the desktop's
        // three importers, by `lib/csv-import.js`, with a preview first.
        Menu(Words.upfront("mac.import_csv")) {
            ForEach(Shop.CsvKind.allCases) { kind in
                Button(Words.upfront(kind.titleKey) + "\u{2026}") { shop.importingCsv = kind }
            }
        }
        .disabled(!shop.canWrite)
    }
}

/// File ▸ Share… and Print….
///
/// Print is the DOCUMENT in front — a job's invoice or quotation, the P&L on
/// Reports — never a picture of the window. Not a write, so it does not wait on
/// `canMoveJobs`: the sample's invoice prints like any other.
private struct PrintCommands: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        Button(Words.upfront("mac.share") + "\u{2026}") { Task { await shop.shareFrontmost() } }
            .disabled(shop.shareTarget == nil)
        Button(Words.upfront("mac.print") + "\u{2026}") { Task { await shop.printFrontmost() } }
            .keyboardShortcut("p")
            .disabled(shop.printTarget == nil)
    }
}

/// Moving the job that is selected, from wherever it is selected.
///
/// The board can drag; a table cannot, and the table is where somebody reads
/// one job and decides it is done. Without this, "mark this finished" meant
/// switching to the board, finding the card again and dragging it — for a
/// decision that was already made on the screen they were looking at.
///
/// EVERY STAGE IS OFFERED, and a move the rules refuse is refused with a
/// reason rather than greyed out. AppKit validates a menu against a responder
/// chain, and asking `gate()` per item on every menu draw would run the WIP
/// arithmetic seven times for a menu nobody opened. The refusal already says
/// exactly why — a disabled item says nothing at all.
private struct JobMenu: View {
    @Environment(Shop.self) private var shop

    private var job: Order? { shop.selection.flatMap { id in shop.orders.first { $0.id == id } } }
    private var canMove: Bool { shop.canMoveJobs && job != nil }

    var body: some View {
        ForEach(Stage.destinations) { stage in
            Button(Words.upfront(stage.key)) {
                guard let id = shop.selection else { return }
                // The same two questions the board asks. A move made from a
                // menu must leave the same record as a move made by dragging,
                // or which screen it was started from changes what is written
                // down.
                if let ask = shop.questionFor(id, moving: stage) { ask(); return }
                Task { await shop.moveJob(id, to: stage) }
            }
            // ⌘1…⌘7 belong to Go, and a rival wins nothing. The stages are
            // reached by name, which is also how they are read on the board.
            .disabled(!canMove || Stage.of(job!) == stage)
        }
        Divider()
        // ── ALONG AND BACK, WITHOUT NAMING THE STAGE ─────────────────────
        //
        // The stages above are reached by name, which is right when a shop
        // knows where a job should go. Most of the time it does not need to:
        // the job is simply further on than it was. That is one gesture, and
        // until now the only ways to make it were dragging the card across the
        // board or reading the list and picking the right word.
        //
        // ⌘→ / ⌘← rather than a letter: the arrows say direction, so they
        // point the way the board reads. In Arabic the board is mirrored and
        // the next stage is to the LEFT — and the SYSTEM turns these keys with
        // it: arrow-key equivalents are mirrored in a right-to-left interface
        // (`KeyboardShortcut.Localization.automatic`, NSMenuItem's
        // `allowsAutomaticKeyEquivalentMirroring`, macOS 12+), so "along" shows
        // and acts as ⌘← there. Written as ⌘→ here; flipping it by hand as
        // well would turn it back (beta.1 review).
        //
        // Both go through `questionFor` and `moveJob` exactly as the stage
        // buttons above do. Nothing about what a move means is decided here.
        Button(Words.upfront("mac.move_along")) { step(by: 1) }
            .keyboardShortcut(.rightArrow, modifiers: .command, localization: .automatic)
            .disabled(stepTarget(1) == nil)
        Button(Words.upfront("mac.move_back")) { step(by: -1) }
            .keyboardShortcut(.leftArrow, modifiers: .command, localization: .automatic)
            .disabled(stepTarget(-1) == nil)

        Divider()
        // Delivered sits with the stages because that is what it answers —
        // where the job is — even though it is not one. Everything below the
        // divider is something you DO to a job rather than somewhere you put it.
        // In the post, then arrived. Both stamp a date on a completed job
        // rather than moving its status — see lib/order-status.js.
        Button(Words.upfront("queue.mark_shipped")) {
            if let id = shop.selection { Task { await shop.markShipped(id) } }
        }
        .disabled(!canMove || job?.status != "completed"
                  || job?.shippedAt != nil || job?.deliveredAt != nil)
        // A sliced plate straight onto a machine, instead of a USB stick.
        Button(Words.upfront("mac.send_title") + "…") {
            if let one = job { shop.pendingSend = Shop.PendingHold(id: one.id, project: one.project) }
        }
        .disabled(!canMove || shop.sendablePrinters.isEmpty)
        // Who took it and under what number — or, for a parcel already sent,
        // where it has got to. "Shipped" above only stamps the date.
        Button(Words.upfront(job?.shippingStatus != nil ? "ship.manage_title" : "ship.title") + "…") {
            if let one = job { shop.pendingShipment = Shop.PendingHold(id: one.id, project: one.project) }
        }
        .disabled(!canMove || job?.status != "completed"
                  || (job?.deliveredAt != nil && job?.shippingStatus == nil))
        Button(Words.upfront("queue.delivered")) {
            if let id = shop.selection { Task { await shop.markDelivered(id) } }
        }
        .disabled(!(job.map(shop.canMarkDelivered) ?? false))

        Divider()
        // THE FLOOR, not one job — but reached for while looking at the board,
        // which is what this menu is beside. The shared rule refuses a move to
        // printing while production is paused, and until now this app could
        // only translate that refusal.
        //
        // ONE item that changes its mind, not two — `MenuCoverageTests` reads
        // the source for shortcut clashes and cannot tell a pair of mutually
        // exclusive branches from two commands fighting over ⌘⇧P. It is also
        // the better item: the same key stops the floor and starts it again.
        Button(Words.upfront(shop.productionPaused ? "prod.resume" : "prod.pause")
               + (shop.productionPaused ? "" : "\u{2026}")) {
            if shop.productionPaused { Task { await shop.resumeProduction() } }
            else { shop.pausingProduction = true }
        }
        // ⌘⇧P is Record payment and ⌘P is File ▸ Print. ⌘⇧. reads as "stop" on a Mac,
        // which is what this is.
        .keyboardShortcut(".", modifiers: [.command, .shift])
        .disabled(!shop.canMoveJobs)

        // WHAT CAN RUN TOGETHER. Beside the scheduler because they are the
        // same question at two distances: that one picks the printer, this one
        // picks the session. A shop with one machine only ever needs this half.
        Button(Words.upfront("batch.title") + "\u{2026}") { shop.planningBatch = true }
        .disabled(!shop.canMoveJobs)

        Divider()
        Button(Words.upfront("mac.edit_job")) {
            guard let one = job else { return }
            shop.pendingEdit = Shop.PendingHold(id: one.id, project: one.project)
        }
        .keyboardShortcut("e", modifiers: [.command, .shift])
        .disabled(!canMove)
        // THE WHOLE ORDER EDITOR, beside the quick one: notes, tags, discount,
        // shipping, extra charges, the address and who is on it.
        Button(Words.upfront("mac.order_details") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingDetails = Shop.PendingHold(id: one.id, project: one.project)
        }
        .disabled(!canMove)
        Button(Words.upfront("ord.timeline") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingHistory = Shop.HistoryRequest(id: one.id, project: one.project)
        }
        .disabled(job == nil)
        Button(Words.upfront("ord.edit_history") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingHistory = Shop.HistoryRequest(id: one.id, project: one.project, edits: true)
        }
        .disabled(job == nil)
        Button(Words.upfront("oe.reprint") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingReprint = Shop.PendingHold(id: one.id, project: one.project)
        }
        .disabled(!canMove || job?.status == "quote")
        Button(Words.upfront("qc.rma_title") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingRma = Shop.PendingHold(id: one.id, project: one.project)
        }
        .disabled(!canMove || job?.deliveredAt == nil)
        // Enquiries that are not jobs yet — what the LAN intake form and the
        // other app's waiting list hold.
        Button(Words.upfront("waiting.title") + "\u{2026}") { shop.showingIntake = true }
        .disabled(!shop.source.isReal)
        // A LABEL FOR THE BOX. The shelf could be labelled from here and a job
        // could not, so a parcel going out of the door had to be labelled from
        // the other app.
        Button(Words.upfront("ord.label_btn") + "\u{2026}") {
            guard let id = shop.selection else { return }
            Task { await shop.askForOrderLabels([id]) }
        }
        .disabled(job == nil)
        // The other papers that go with the work (`Shop+Papers.swift`).
        JobPaperItems(shop: shop, job: job, upfront: true)
        // A quote's answers besides Approve (`Shop+Quotes.swift`). Always
        // listed, greyed off a quote: a menu bar's items are built once.
        Divider()
        QuoteItems(shop: shop, job: job, upfront: true)

        // WHAT THE CUSTOMER THOUGHT. Offered on finished work only, the way
        // the other app offers it — a rating on a job still on the bench would
        // be counted by every reader as the finished job's.
        Button(Words.upfront("ord.record_survey") + "\u{2026}") {
            if let one = job { shop.ratingFor = one }
        }
        .disabled(!canMove || !(job.map { RatingTrend.finishedStatuses.contains($0.status) } ?? false))
        Button(Words.upfront("pay.modal_title")) {
            guard let one = job else { return }
            shop.pendingPayment = Shop.PendingHold(id: one.id, project: one.project)
        }
        .keyboardShortcut("p", modifiers: [.command, .shift])
        .disabled(!canMove || job?.voided == true)
        // A Tabby / Tamara pay-later link, beside Record payment: the money
        // the customer will pay, and the app records it when they have.
        if shop.offersBnpl(job) {
            Button(Words.upfront("mac.bnpl_title") + "\u{2026}") {
                guard let one = job else { return }
                shop.pendingBnpl = Shop.PendingHold(id: one.id, project: one.project)
            }
            .disabled(!canMove)
        }
        // PAYING OVER MONTHS. Beside Record payment because it is the same
        // question at a different distance: one is cash that has arrived, the
        // other is what was agreed about the cash still to come. No shortcut —
        // a plan is set up once in a job's life, and the two keys either side
        // of this one are used every day.
        if !shop.professionalOnly("paymentPlans") {
            Button(Words.upfront("inst.title") + "\u{2026}") {
                if let one = job { shop.planFor = one }
            }
            .disabled(!canMove)
        }
        Button(Words.upfront("ord.hold_btn")) {
            guard let one = job else { return }
            shop.pendingHold = Shop.PendingHold(id: one.id, project: one.project)
        }
        .keyboardShortcut("h", modifiers: [.command, .shift])
        .disabled(!canMove || job?.status == "on_hold")

        Divider()
        // The one item here that does not need the book to be ours: showing a
        // shop what it would hand a customer changes nothing, and refusing to
        // draw the sample's invoice would hide the thing this app is for.
        // ⌥⌘P: ⌘P is File ▸ Print…, which prints this same document. This
        // item SHOWS it, with Save as PDF beside it.
        Button(Words.upfront("doc.invoice")) {
            if let one = job { shop.showInvoice(one.id) }
        }
        .keyboardShortcut("p", modifiers: [.option, .command])
        .disabled(job == nil)
        Button(Words.upfront("cn.title") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingCredit = Shop.PendingHold(id: one.id, project: one.project)
        }
        .disabled(!shop.canReverseInvoices || !(job.map(Shop.hasInvoice) ?? false)
                  || job?.voided == true || job?.credited == true)
        Button(Words.upfront("inv.void_btn") + "\u{2026}") {
            guard let one = job else { return }
            shop.pendingVoid = Shop.PendingHold(id: one.id, project: one.project)
        }
        .disabled(!shop.canReverseInvoices || !(job.map(Shop.hasInvoice) ?? false) || job?.voided == true)
    }

    /// Where "along" or "back" would put the selected job, or nil when there
    /// is nowhere to go — the ends of the progression, a job on hold, or no
    /// selection at all. Drives both the action and whether it is offered.
    /// Move Along / Move Back's rule and path live on `Shop` (`Shop+NextStep`),
    /// so the job inspector's "Next: ‹stage›" button is the same move.
    private func stepTarget(_ delta: Int) -> Stage? {
        guard canMove else { return nil }
        return shop.moveAlongTarget(shop.selection, by: delta)
    }

    private func step(by delta: Int) {
        shop.moveAlong(shop.selection, by: delta)
    }

}

private struct ModelMenu: View {
    @Environment(Shop.self) private var shop

    /// A model is selected, the library is showing, and the book is ours.
    private var canEdit: Bool { shop.showingLibrary && shop.canEditSelection }
    /// …and its file is on this Mac.
    private var canReach: Bool { shop.showingLibrary && shop.selectionIsOnThisMac }

    /// A 3MF is the only thing there is anything to convert IN: an STL carries
    /// no printer settings to rewrite, so offering it would be offering to do
    /// nothing.
    private var canConvert: Bool {
        canReach && !shop.printerProfiles.isEmpty
            && (shop.selectedFile?.sourceFile?.ext ?? "").lowercased() == "3mf"
    }

    var body: some View {
        // "Favourite", not "Add to Favourites" / "Remove from Favourites".
        //
        // It used to be the second, computed from the selection, and it never
        // once said either: a SwiftUI menu item's TITLE is baked when the menu
        // bar is built and is never rewritten — not on a change, not on
        // `NSMenu.update()`, not with the items in their own View or the model
        // injected through the environment. Every one of those was tried. So the
        // dynamic title read "Favourite" — its own no-selection fallback —
        // for every model, in every state, since the menu was added.
        //
        // The item toggles, and now it says so. Enablement is evaluated when the
        // menu is shown and does keep up; only the words are frozen.
        // ⇧⌘D. It was ⌘D, which every Mac app spends on Duplicate — and
        // File ▸ Duplicate has it now.
        Button(Words.upfront("mac.favourite")) { shop.toggleFavouriteOnSelection() }
            .keyboardShortcut("d", modifiers: [.command, .shift])
            .disabled(!canEdit)
        // ⌘B — "bookmark", the badge it puts on the tile. Free across the
        // whole app (checked against every `keyboardShortcut`, not guessed:
        // SwiftUI drops a clashing one silently). Toggles, for the reason
        // Favourite above does: a menu title cannot change.
        Button(Words.upfront("mac.print_next")) { shop.togglePrintNextOnSelection() }
            .keyboardShortcut("b")
            .disabled(!canEdit)
        // The inspector's title field, opened on the one selected model.
        Button(Words.upfront("mac.rename_model") + "\u{2026}") {
            if let one = shop.selectedFile { shop.beginRename(one) }
        }
            .disabled(!canEdit || shop.selectedFile == nil)
        // Two items rather than one that toggles: a frozen title cannot say
        // which it would do (see above), and Archive and Restore are not the
        // same act. Each is enabled only when the selection holds a model it
        // would change.
        Button(Words.upfront("mac.archive_model")) { shop.archive(shop.selectedArchiveIds(false)) }
            .disabled(!canEdit || shop.selectedArchiveIds(false).isEmpty)
        Button(Words.upfront("mac.unarchive_model")) { shop.unarchive(shop.selectedArchiveIds(true)) }
            .disabled(!canEdit || shop.selectedArchiveIds(true).isEmpty)
        // VARIANTS OF ONE MODEL AS ONE TILE (`LibraryStacks`). Two items, as
        // Archive and Restore are: a frozen title cannot say which it would
        // do. No shortcut — ⌘G is Find Next on every Mac.
        Button(Words.upfront("mac.stk_stack")) { shop.stackSelection() }
            .disabled(!shop.showingLibrary || !shop.canStackSelection)
        Button(Words.upfront("mac.stk_unstack")) { shop.unstackSelection() }
            .disabled(!canEdit || shop.selectedStacks.isEmpty)
        Divider()
        // ⌘Y, and Space in the grid — the two gestures Finder uses, because a
        // library of print files is a Finder window in everything but name.
        Button(Words.upfront("mac.quick_look")) { shop.quickLookSelection() }
            .keyboardShortcut("y")
            .disabled(!canReach)
        Button(Words.upfront("mac.reveal_in_finder")) { shop.revealSelection() }
            .keyboardShortcut("r", modifiers: [.command, .shift])
        // The models most like the selected one, as a focus on the grid.
        Button(Words.upfront("mac.sim_find")) { shop.findSimilarToSelection() }
            .disabled(!shop.showingLibrary || shop.selectedFile == nil)
        Divider()
        // The library knew what a model weighs and how long it takes; the
        // catalogue asked a shop to type both in. This is the door between them.
        Button(Words.upfront("mac.product_from_model") + "\u{2026}") {
            Task { await shop.productFromSelection() }
        }
            .disabled(!canReach)
        Button(Words.upfront("mac.open")) { shop.openSelection() }
            .keyboardShortcut("o")
            .disabled(!canReach)
        // CONVERT, in the menu bar as well as the right-click menu.
        //
        // It reached the library as a context menu only, which is a feature a
        // shop finds by accident or not at all — and a context menu cannot be
        // photographed by the snapshot runner, so it was also the one screen
        // nobody could check. The menu bar is printed on every run.
        // ALWAYS THERE, greyed when it cannot be used — a menu whose items come
        // and go is one a shop cannot learn, and Apple's own menus keep an item
        // and disable it. It is also the only way this can be checked: the
        // snapshot runner prints the menu bar, and an item that vanishes when
        // nothing is selected is an item no run ever sees.
        Menu(Words.upfront("mac.convert_for")) {
            ForEach(shop.printerProfiles) { profile in
                Button(profile.name + "\u{2026}") {
                    guard let file = shop.selectedFile else { return }
                    shop.openConverter(file, targetId: profile.id)
                }
            }
            Divider()
            Button(Words.upfront("mac.standard_3mf") + "\u{2026}") {
                guard let file = shop.selectedFile else { return }
                shop.openConverter(file, targetId: nil)
            }
        }
        .disabled(shop.converting || !canConvert)
    }
}

/// The About panel.
///
/// A bare SwiftPM binary has no Info.plist strings to fill Apple's default
/// panel, so it is given the version rather than showing a blank sheet with the
/// executable's name on it.
@MainActor enum About {
    static func show() {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        NSApplication.shared.orderFrontStandardAboutPanel(options: [
            .applicationName: "Khayt",
            .applicationVersion: version ?? "development build",
            .init(rawValue: "Copyright"): "Khayt — the native Mac app",
        ])
        NSApplication.shared.activate(ignoringOtherApps: true)
    }
}

/// The one item in the Help menu.
///
/// `openWindow` rather than a sheet: the help is a window of its own so it can
/// sit beside the screen it is describing. Opening it twice raises the one that
/// is already there, which is what `openWindow` does for a `Window` scene.
private struct HelpCommand: View {
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Button(Words.upfront("mac.help_title")) { openWindow(id: HelpWindow.id) }
            .keyboardShortcut("?", modifiers: .command)
    }
}

/// View ▸ Model View: the four sides, ⌥⌘1 to ⌥⌘4 — checked against every
/// `keyboardShortcut` in the app (⌘1–9 are the screens, ⌥⌘0 the tile size,
/// ⌥⌘I the details pane). Written out one by one so the clash test reads them.
private struct ModelViewCommands: View {
    @Environment(Shop.self) private var shop

    var body: some View {
        let off = !shop.showingLibrary || !(shop.selectedFile.map(ModelViewer.canDraw) ?? false)
        Menu(Words.upfront("mac.mv_menu")) {
            Button(Words.upfront("mac.mv_iso")) { shop.libraryViewAngle = .iso }
                .keyboardShortcut("1", modifiers: [.command, .option])
            Button(Words.upfront("mac.mv_front")) { shop.libraryViewAngle = .front }
                .keyboardShortcut("2", modifiers: [.command, .option])
            Button(Words.upfront("mac.mv_top")) { shop.libraryViewAngle = .top }
                .keyboardShortcut("3", modifiers: [.command, .option])
            Button(Words.upfront("mac.mv_side")) { shop.libraryViewAngle = .side }
                .keyboardShortcut("4", modifiers: [.command, .option])
        }
        .disabled(off)
    }
}

/// The cloud account's menu items, for the Book menu and File ▸ Khayt Cloud.
///
/// Gated as the sidebar and Settings › Khayt Cloud are: the cloud is the
/// owner's (`cloud` in lib/rbac.js). The menus used to offer Sign Out to
/// anyone, and `signOutOfCloud` refused only afterwards.
private struct CloudMenuItems: View {
    @Environment(Shop.self) private var shop
    var withSettings = false

    var body: some View {
        let owner = shop.lockAllows("cloud", "edit")
        // Signing in is what a book carried to a new Mac needs first: the saved
        // token is sealed against the Keychain of the machine that obtained
        // it, so it arrives unreadable and every item below goes quiet. NOT
        // disabled merely on `cloudConnected` — a shop whose key cannot be
        // opened still counts as connected, and that is exactly when this is
        // the item you want. Disabled only once connected AND unlocked, when
        // there is nothing left for it to do.
        Button(Words.upfront("mac.cloud_sign_in") + "\u{2026}") { shop.signingIntoCloud = true }
            .disabled(!owner || (shop.cloudConnected && shop.cloudUnlocked))
        Button(Words.upfront("mac.check_cloud") + "\u{2026}") { shop.checkingCloud = true }
            .disabled(!owner || !shop.cloudConnected)
        // The way back out of automatic sync without quitting: the data key is
        // held for the life of the app so pushes can happen in the background.
        Button(Words.upfront("mac.lock_cloud")) { shop.forgetCloudKey() }
            .disabled(!owner || !shop.cloudUnlocked)
        // Signing out is not locking: Lock keeps the shop signed in and only
        // drops the key; this stops syncing on this Mac altogether.
        Button(Words.upfront("mac.cloud_sign_out") + "\u{2026}") { shop.confirmingSignOut = true }
            .disabled(!owner || !shop.cloudConnected)
        if withSettings {
            Divider()
            SettingsLink { Text(Words.upfront("mac.cloud_settings") + "\u{2026}") }
                .simultaneousGesture(TapGesture().onEnded { shop.settingsPane = .cloud })
        }
    }
}

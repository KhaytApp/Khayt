import SwiftUI

/// What the window says across the top of every screen.
///
/// These lived in `Kanban.swift` because a drag is where a refusal is most
/// often earned. They belong to the WINDOW: ⇧⌘H, the Job menu and the jobs
/// table's context menu all move a job without a board in sight, and there a
/// refusal appeared nowhere at all.
/// Not a sheet: a modal would have to be dismissed before the next card could
/// be dragged, which turns "move four jobs" into eight gestures. This is read
/// where it is noticed and ignored where it is not, and the next move replaces
/// it.
struct MoveBanners: View {
    let shop: Shop

    /// Where a voided number had been sent (`inv.twice_sent_*`), three at most: said in the notice above.
    func sentElsewhere(_ rows: [InvoiceNumberOwed.VoidedToCheck]) -> String {
        rows.flatMap { v in
            [v.accounts ? "inv.twice_sent_accounts" : nil, v.zatca ? "inv.twice_sent_zatca" : nil].compactMap { $0 }
                .map { " " + shop.words.callIt($0, ["other": .string(v.number)]) }
        }.prefix(3).joined()
    }

    var body: some View {
        // NO UPDATE CHECK FOR 30 DAYS under "make no internet calls" (page
        // 27, frame C). Not closable: no security fix can reach this Mac, and
        // it goes when updates are kept or the switch is turned off.
        UpdatesBlockedBanner(shop: shop)
        // SOMETHING A PERSON ASKED FOR WAS REFUSED by the switch (frame D):
        // said here too, with the way to the setting.
        if let notice = shop.outboundNotice {
            Banner(text: notice, symbol: "wifi.slash", tint: Khayt.attention) {
                HStack(spacing: 8) {
                    OpenInternetUse(shop: shop)
                    BannerClose(words: shop.words) { shop.outboundNotice = nil }
                }
            }
        }
        // ONE JOB, TWO NUMBERS (Dev Hub for Turki, Dec 21): two computers each numbered the same
        // phone job; the number issued first stands and the other is void, never given again,
        // so it shows as a gap. Said in the shared catalogue's words (`inv.twice_*`), with where
        // the void one had already gone, because that is put right there and not here.
        if !shop.numbersVoided.isEmpty {
            Banner(text: shop.words.callIt("inv.twice_title") + ": "
                       + shop.numbersVoided.map {
                           shop.words.callIt("inv.twice_row", ["kept": .string($0.kept), "number": .string($0.number)])
                       }.joined(separator: "; ") + sentElsewhere(shop.numbersVoided),
                   symbol: "number", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.numbersVoided = [] }
            }
        }
        // PHONES CAN'T SEND TO A PRINTER: this Mac's list of their sends is damaged. No ×:
        // it holds until the list is cleared.
        if shop.phoneSendsDamaged {
            PhoneSendsDamagedBanner(shop: shop, mayClear: shop.lockAllows("settings", "edit"))
        }
        // THE SHOP'S SWITCH, FROM KHAYT CLOUD, WAITING FOR A PERSON
        // (`Shop+NetworkSwitch`). Never applied on its own: an old "off" met
        // by a new install, or a change made at another computer at the
        // moment the switch was changed here.
        // Drawn as page 27's frames G1 and G2, with the way to Internet use.
        if let ask = shop.networkSwitchAsk {
            NetworkSwitchQuestion(shop: shop, ask: ask)
        }
        // ORDERS THIS APP DRAFTED BY ITSELF, because the shop asked it to.
        //
        // Drafts only, and the shop reviews them before any is sent — but the
        // book changed while nobody was typing, and an app that alters a
        // shop's records with nothing on screen to say so is the shape of
        // every "where did that come from" question.
        if shop.autoDrafted > 0 {
            Banner(text: shop.words.callIt("reorder.auto_drafted",
                                           ["n": .number(Double(shop.autoDrafted))]),
                   symbol: "doc.badge.plus", tint: Role.text2) {
                // `common.close`, not `common.ok`: there is no `common.ok`
                // in either this app's table or the shared catalogue, so this
                // button read the words "common.ok" — `callIt` ends
                // `return key`, and a key that resolves nowhere renders as
                // itself. Close is the word the catalogue already has, in
                // both languages, for dismissing something.
                Button(shop.words.callIt("common.close")) { shop.autoDrafted = 0 }
            }
        }
        // WEB-STORE ORDERS THAT BECAME JOBS BY THEMSELVES. The same reason as
        // the drafts above: the book changed with nobody at the keyboard, so
        // the window says so until somebody has looked — and offers the look.
        let arrived = shop.webStoreArrived.filter(\.automatic)
        if !arrived.isEmpty {
            Banner(text: shop.words.callIt("mac.webstore_arrived",
                                           ["n": .number(Double(arrived.count))]),
                   symbol: "bag.badge.plus", tint: Khayt.brand) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") {
                    shop.openOnlineOrders()
                }
                BannerClose(words: shop.words) { shop.webStoreArrived.removeAll() }
            }
        }
        // QUOTE REQUESTS FROM THE WEBSITE, WAITING. Each one's file is kept
        // 14 days; a request nobody opens is lost quietly, so the window says
        // how many until the sheet is opened and they are dealt with.
        if shop.quoteRequestsWaiting > 0, !shop.showingOnlineOrders {
            Banner(text: shop.words.counting(shop.quoteRequestsWaiting, "mac.qfe_waiting"),
                   symbol: "doc.text.magnifyingglass", tint: Khayt.brand) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") {
                    shop.openOnlineOrders()
                }
            }
        }
        // A FILE SENT AGAIN, ALREADY WAITING. Not added twice (one hash rule
        // for every way in), and said so, until the shop dismisses it.
        if let again = shop.slicerDuplicate {
            Banner(text: shop.words.callIt("mac.su_duplicate", ["name": .string(again)]),
                   symbol: "doc.on.doc", tint: Khayt.brand) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") {
                    shop.slicerDuplicate = nil
                    shop.showingSlicerInbox = true
                }
                Button(shop.words.callIt("common.close")) { shop.slicerDuplicate = nil }
            }
        }
        // FILES A SLICER SENT (`SlicerInboxSheet`), waiting for the shop.
        if !shop.slicerUploads.isEmpty, !shop.showingSlicerInbox {
            Banner(text: shop.words.counting(shop.slicerUploads.count, "mac.su_waiting"),
                   symbol: "tray.and.arrow.down", tint: Khayt.brand) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") { shop.showingSlicerInbox = true }
            }
        }
        // MONEY THE BOOK IS UNDERSTATING. Not a move's answer like the rest of
        // these, and it sits at the top for that reason: it is true until
        // somebody acts on it, on every screen, and what it is about is the
        // shop chasing customers for money they have already paid.
        if !shop.erasedDeposits.isEmpty {
            Banner(text: shop.words.callIt("dep.head") + " "
                   + shop.words.callIt("dep.total",
                                       ["n": .string(Money.text(shop.depositsUnaccounted,
                                                                shop.currency))]),
                   symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") {
                    shop.reviewingDeposits = true
                }
            }
        }
        // WHAT SYNC TOOK FROM THIS BOOK. Automatic sync merges the cloud in on
        // its own, and a record it replaced or removed used to be gone with
        // nothing on screen. A copy of each is kept; this offers them back.
        if let lost = shop.syncLossNotice { SyncLossBanner(shop: shop, lost: lost) }
        // PORTAL PAYMENTS A PERSON HAS TO ANSWER: the same figure as one
        // already typed in. One banner for all of them (Figma page 31, D).
        PortalQuestionsBanner(shop: shop)
        // A PHONE'S CHANGES WAITING FOR THE OWNER ("import once", item 12):
        // the edits a phone made before it lost `book:write`, handed over once.
        ImportWaitingBanner(shop: shop)
        ImportKeptBanner(shop: shop)
        ImportAsideBanner(shop: shop)
        // SYNC REFUSED FOR GOING BACKWARDS, with the one way on — which lived
        // only in Check Cloud, behind the passphrase.
        WentBackwardsBanner(shop: shop)
        // THE VAULT OVER ITS PLAN after a move down, on the library — where
        // share links and products are made — while the vault is its remote.
        VaultLapseBanner(shop: shop)
        // A MODEL CHANGED ON ANOTHER MAC WHILE IT WAS EDITED HERE. Both are
        // kept, the vault's beside the shop's (`VaultApply.keep`), until the
        // shop says which stays: the other goes to the Trash. Three at most,
        // and how many more.
        VaultKeptBanners(shop: shop)
        // PRODUCTS COSTED ON A SPOOL SIZE THAT HAS CHANGED. On every screen,
        // not only the catalogue: the edit that causes it is a spool's size,
        // saved on the shelf.
        SpoolRepairBanner(shop: shop)
        // A RESTORE NO LONGER HELD against the cloud: other devices' edits to
        // the restored records win again from here, and the shop is told.
        if let note = shop.restoreHoldNote {
            Banner(text: note, symbol: "clock.arrow.circlepath", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.restoreHoldNote = nil }
            }
        }
        // RECORDS ANOTHER DEVICE SENT THAT THE DOORS LEFT OUT (Mac audit M3): said once each.
        if let note = shop.ledgerSkippedNote {
            Banner(text: note, symbol: "tray.and.arrow.down", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.ledgerSkippedNote = nil }
            }
        }
        // THE OFF-SITE BACKUP HAS BEEN FAILING FOR MORE THAN TWO DAYS. A
        // problem, not a notice: it stays until closed, and comes back on the
        // next launch if it is still true. The settings line says why.
        if shop.offsite.overdue() {
            Banner(text: shop.words.callIt("mac.offsite_overdue"),
                   symbol: "exclamationmark.icloud", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.offsite.noticeDismissed = true }
            }
        }
        if shop.vaultBackingUp {
            Banner(text: shop.words.callIt("mac.vl_backing_up"), symbol: "icloud.and.arrow.up", tint: Khayt.brand) {
                if let p = shop.cloudProgress {
                    ProgressView(value: Double(p.done), total: Double(max(p.total, 1)))
                        .progressViewStyle(.linear).frame(width: 120)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
        } else if let problem = shop.moveProblem {
            Banner(text: problem, symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                // The vault lacked a model the shop asked to sell: offer to
                // send just that one up and ask again, where the refusal is.
                if shop.vaultMissing != nil {
                    Button(shop.words.callIt("mac.vl_backup_retry")) {
                        Task { await shop.backUpMissingAndRetry() }
                    }
                    .controlSize(.small)
                }
                BannerClose(words: shop.words) { shop.moveProblem = nil }
            }
        }
        // What adding a model had to say. A refusal — a duplicate, a kind Khayt
        // does not read — is the common case and is not an error.
        if let problem = shop.importProblem {
            Banner(text: problem, symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.importProblem = nil }
            }
        }
        if let note = shop.importNote {
            Banner(text: note, symbol: "checkmark.circle", tint: Khayt.done) {
                BannerClose(words: shop.words) { shop.importNote = nil }
            }
            .task(id: note) {
                try? await Task.sleep(for: Shop.noticeLifetime)
                if !Task.isCancelled, shop.importNote == note { shop.importNote = nil }
            }
        }
        if let packing = shop.bundleExport {
            // A model bundle being packed, off the main actor: a 300 MB 3MF
            // is seconds of reading, and a bar says the app is at work.
            Banner(text: shop.words.callIt("mac.mb_packing", [
                        "name": .string(packing.name),
                        "done": .number(Double(packing.done)),
                        "total": .number(Double(packing.total))]),
                   symbol: "shippingbox", tint: Khayt.brand) {
                ProgressView(value: Double(packing.done), total: Double(max(packing.total, 1)))
                    .progressViewStyle(.linear)
                    .frame(width: 120)
            }
        }
        if shop.importing {
            if shop.importScanning {
                // Frame D: names only, away from the window, and a way out.
                Banner(text: shop.words.callIt("mac.ir_scanning"),
                       symbol: "doc.text.magnifyingglass", tint: Khayt.brand) {
                    Button(shop.words.callIt("mac.stop")) { shop.importCancelled = true }
                        .disabled(shop.importCancelled)
                }
            } else
            // A batch says where it has got to and offers a way out. Three
            // thousand models is minutes of work, and a progress line with no
            // Stop on it is a window somebody force-quits — which, mid-import,
            // is the one moment this app is holding a file it has not yet
            // written a record for.
            if let p = shop.importProgress {
                Banner(text: shop.words.callIt("mac.import_progress", [
                            "done": .number(Double(p.done)),
                            "total": .number(Double(p.total)),
                            "name": .string(p.name)]),
                       symbol: "gearshape.arrow.trianglehead.2.clockwise.rotate.90",
                       tint: Khayt.brand) {
                    // A BAR AS WELL AS THE NUMBERS. Five hundred models is
                    // minutes, and "137 of 490" has to be read and divided
                    // before it means anything; a bar is understood without
                    // being read. Determinate, because the total is known —
                    // a spinner here would say only that the app is alive.
                    ProgressView(value: Double(p.done), total: Double(max(p.total, 1)))
                        .progressViewStyle(.linear)
                        .frame(width: 120)
                    Button(shop.words.callIt("mac.stop")) { shop.importCancelled = true }
                        .disabled(shop.importCancelled)
                }
            } else {
                Banner(text: shop.words.callIt("mac.adding_model"),
                       symbol: "gearshape.arrow.trianglehead.2.clockwise.rotate.90",
                       tint: Khayt.brand)
            }
        } else if let p = shop.libraryMoveProgress {
            // The library's own housekeeping — a rescan of the storage or the
            // linked folders, a move — said where it has got to, as an import
            // is. A SCAN has a Stop (Oct 2026: "no way to stop the online
            // folder scan" over a ten-thousand-model Drive): each file is
            // indexed whole or not at all, so stopping between them leaves
            // nothing half-done. A move has none — half a move is a library
            // in two places.
            Banner(text: shop.words.callIt("mac.storage_progress", [
                        "done": .number(Double(p.done)),
                        "total": .number(Double(p.total)),
                        "name": .string(p.name)]),
                   symbol: "gearshape.arrow.trianglehead.2.clockwise.rotate.90",
                   tint: Khayt.brand) {
                ProgressView(value: Double(p.done), total: Double(max(p.total, 1)))
                    .progressViewStyle(.linear)
                    .frame(width: 120)
                if shop.libraryScanStop != nil {
                    Button(shop.words.callIt("mac.stop")) { shop.stopLibraryScan() }
                        .disabled(shop.libraryScanStopping)
                }
            }
        } else if shop.libraryScanStop != nil {
            // Still walking the folders, before there is a count to show.
            Banner(text: shop.words.callIt("mac.library_looking"),
                   symbol: "gearshape.arrow.trianglehead.2.clockwise.rotate.90",
                   tint: Khayt.brand) {
                Button(shop.words.callIt("mac.stop")) { shop.stopLibraryScan() }
                    .disabled(shop.libraryScanStopping)
            }
        }
        // A conversion: what it saved, or why it would not. Beside the slicer
        // banner because it is the same gesture — a model, a menu, an answer
        // with nowhere else to appear.
        if let problem = shop.convertProblem {
            Banner(text: problem, symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.convertProblem = nil }
            }
        }
        ConversionWarningsBanner(shop: shop)
        if let note = shop.convertNote {
            Banner(text: note, symbol: "checkmark.circle", tint: Khayt.done) {
                BannerClose(words: shop.words) { shop.convertNote = nil }
            }
            .task(id: note) {
                try? await Task.sleep(for: Shop.noticeLifetime)
                if !Task.isCancelled, shop.convertNote == note { shop.convertNote = nil }
            }
        }
        // MODELS FILED INTO A GROUP, and the way to it. A collection's models
        // stay where they were in "All models", so filing changed nothing on
        // screen and the shop could not tell it had worked. A note like the
        // import's — it goes on its own — with Show, which opens the group.
        if let note = shop.groupNote {
            Banner(text: note.text, symbol: "checkmark.circle", tint: Khayt.done) {
                Button(shop.words.callIt("mac.show_group")) { shop.showGroup(note.path) }
                BannerClose(words: shop.words) { shop.groupNote = nil }
            }
            .task(id: note) {
                try? await Task.sleep(for: Shop.noticeLifetime)
                if !Task.isCancelled, shop.groupNote == note { shop.groupNote = nil }
            }
        }
        if shop.converting {
            Banner(text: shop.words.callIt("mac.converting"),
                   symbol: "gearshape.arrow.trianglehead.2.clockwise.rotate.90",
                   tint: Khayt.brand)
        }
        // A slicer that would not open. It belongs here for the same reason a
        // refused move does: the gesture was a menu item on a model, and there
        // is nowhere on that menu for an answer to appear.
        if let problem = shop.slicerProblem {
            Banner(text: problem, symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                BannerClose(words: shop.words) { shop.slicerProblem = nil }
            }
        }
        // MOVED MODELS THE CLOUD NO LONGER HAS. Their only copy was online,
        // and it did not answer — see `Shop.verifyCloudCopies`. On every
        // screen, because the day it matters is the day a job opens one.
        if !shop.cloudMissing.isEmpty {
            Banner(text: shop.words.callIt("mac.cloudlib_missing", ["n": .number(Double(shop.cloudMissing.count))]),
                   symbol: "exclamationmark.icloud", tint: Khayt.attention) {
                SettingsLink { Text(shop.words.callIt("mac.review") + "\u{2026}") }
            }
        }
        // By position, not by text: two spools running low can produce the same
        // sentence, and a ForEach with two identical ids draws one.
        //
        // A notice is news, not a state: "Signed in", "Email sent". It used to
        // stay until the next job moved, so a shop that signed in to the cloud
        // and went on working had three success sentences pinned over every
        // screen, reading like warnings nobody could clear. Each has a Close
        // button now, and they all go on their own a while after the last one
        // arrived. Problems are not notices: they stay until closed.
        Group {
            ForEach(Array(shop.moveNotices.enumerated()), id: \.offset) { index, notice in
                Banner(text: notice, symbol: "info.circle", tint: .secondary) {
                    // "Deposit received through the portal" can be taken back
                    // here, for a deposit the shop had already typed in.
                    if let undo = shop.portalDepositUndo, undo.notice == notice {
                        Button(shop.words.callIt("oe.undo")) {
                            Task { await shop.undoPortalDeposit(undo.id, key: undo.key) }
                        }
                    }
                    BannerClose(words: shop.words) { shop.dismissNotice(at: index) }
                }
            }
        }
        .task(id: shop.moveNotices) {
            guard !shop.moveNotices.isEmpty else { return }
            try? await Task.sleep(for: Shop.noticeLifetime)
            if !Task.isCancelled { shop.moveNotices = [] }
        }
    }
}

/// The × at the end of a banner. Every banner a shop can be told something
/// in has one: "Signed in" pinned over every screen with no way to close it
/// read as a stuck warning (Turki, Sep 2026), and so does a real warning that
/// has been read and cannot be put away.
struct BannerClose: View {
    let words: Words
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
        }
        .buttonStyle(.borderless)
        .help(words.callIt("common.close"))
        .accessibilityLabel(words.callIt("common.close"))
    }
}

struct Banner<Accessory: View>: View {
    let text: String
    let symbol: String
    let tint: Color
    /// A button belonging to what the banner is announcing — Stop, on a running
    /// import. Most banners are a sentence and nothing else, so the common
    /// spelling below omits it entirely.
    @ViewBuilder let accessory: () -> Accessory

    var body: some View {
        HStack(spacing: 12) {
            Label(text, systemImage: symbol)
                .font(.callout)
                .foregroundStyle(tint)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            accessory()
                .font(.callout)
                .controlSize(.small)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 7)
        .background(.quinary)
    }
}

extension Banner where Accessory == EmptyView {
    init(text: String, symbol: String, tint: Color) {
        self.init(text: text, symbol: symbol, tint: tint, accessory: { EmptyView() })
    }
}


/// The one that means nothing else on screen can be trusted.
///
/// If the shared rules did not load there is no engine, so every figure this
/// app shows is absent or zero — an empty dashboard, a blank P&L, no attention
/// list — and each of those looks exactly like a quiet shop. It was said in one
/// caption at the FOOT OF THE SIDEBAR, which is the one place the HIG says not
/// to put critical information: "people often relocate a window in a way that
/// hides its bottom edge".
///
/// So it is said here as well, where the figures are. The sidebar keeps its
/// line — that one is the persistent record, and this is the alarm.
struct EngineBanner: View {
    let shop: Shop

    var body: some View {
        if let problem = shop.engineProblem {
            // With the way to report it beside it: a tester who sees this has
            // found exactly what `Feedback` exists to collect.
            Banner(text: shop.words.callIt("mac.engine_failed") + " \u{2014} " + problem,
                   symbol: "exclamationmark.octagon", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.feedback_menu")) { shop.askForFeedback() }
            }
        }
    }
}

/// A model whose vault copy is not the one on this Mac, both kept
/// (`VaultApply.keep`), until the shop says which stays: the other goes to
/// the Trash, which the banner and each button's help say. Three at most,
/// and how many more. Its own view so a snapshot can draw it alone
/// (`Snapshot.captureVaultLapse`).
struct VaultKeptBanners: View {
    let shop: Shop

    var body: some View {
        ForEach(shop.vaultKeptCopies.prefix(3)) { kept in
            Banner(text: shop.words.callIt("mac.vault_kept_both", ["name": .string(kept.title),
                                                                   "copy": .string(kept.copy.lastPathComponent)]),
                   symbol: "doc.on.doc", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.vault_keep_mine")) {
                    Task { await shop.resolveVaultConflict(kept, keepMine: true) }
                }
                .help(shop.words.callIt("mac.vault_keep_mine_help"))
                Button(shop.words.callIt("mac.vault_use_vaults")) {
                    Task { await shop.resolveVaultConflict(kept, keepMine: false) }
                }
                .help(shop.words.callIt("mac.vault_use_vaults_help"))
            }
        }
        if shop.vaultKeptCopies.count > 3 {
            Banner(text: shop.words.callIt("mac.vault_more_kept", ["n": .number(Double(shop.vaultKeptCopies.count - 3))]),
                   symbol: "doc.on.doc", tint: Khayt.attention)
        }
    }
}

import SwiftUI
import KhaytCore

// The window's banners that have a question behind them, each its own view so
// a snapshot can photograph it on its own (`SnapshotTests.newScreens`).

/// What sync took from this book, with the way back to each record.
///
/// ── THE ✕ ASKS WHILE ANYTHING IS STILL OUT ────────────────────────────────
///
/// It used to clear the notice in one click, and the notice was the only way
/// back to the records — kept on disk, and offered by nothing else. Closing it
/// is now a decision the shop is asked to make while records are still not
/// put back, and once made it is remembered (`SyncLossReview`), so the next
/// launch does not put it up again. Until then, it comes back on every launch.
struct SyncLossBanner: View {
    let shop: Shop
    let lost: SyncLossNotice
    @State private var asking: Int?

    var body: some View {
        Banner(text: Self.said(lost.asOf { shop.orderRow($0) }, shop.words, currency: shop.currency),
               symbol: "arrow.triangle.2.circlepath", tint: Khayt.attention) {
            Button(shop.words.callIt("mac.review") + "\u{2026}") {
                shop.reviewingSyncLosses = true
            }
            BannerClose(words: shop.words) {
                let outstanding = shop.unreviewedSyncLosses
                if outstanding > 0 { asking = outstanding } else { shop.closeSyncLosses() }
            }
        }
        .askFirst($asking,
                  title: { _ in shop.words.callIt("mac.losses_dismiss_q") },
                  message: { n in shop.words.counting(n, "mac.losses_dismiss_body") },
                  confirm: shop.words.callIt("mac.losses_dismiss"),
                  cancel: shop.words.callIt("common.cancel")) { _ in
            shop.closeSyncLosses()
        }
    }

    /// One clause for each count that is not zero, each with its own plural.
    /// Money first, each with its job: another device's payment or refund that this Mac's copy replaced or
    /// deleted is a sentence of its own.
    static func said(_ lost: SyncLossNotice, _ words: Words, currency: String = "SAR") -> String {
        var sentences = SyncLossWords.money(lost.losses.filter { $0.kind == .replaced }, "own", words, currency)
            + SyncLossWords.money(lost.overTheirs, "replaced", words, currency)
            + SyncLossWords.money(lost.losses.filter { $0.kind == .keptDeleted }, "deleted", words, currency)
        let quiet = lost.overTheirs.filter { ($0.money ?? []).isEmpty && !$0.apart }
        if quiet.count == 1 {
            sentences.append(words.callIt("mac.sync_replaced_change", ["job": .string(quiet[0].title)]))
        } else if quiet.count > 1 {
            sentences.append(words.callIt("mac.sync_replaced_changes", ["n": .number(Double(quiet.count))]))
        }
        // Changed on two devices at once, and each still shows its own copy.
        let apart = lost.overTheirs.filter { ($0.money ?? []).isEmpty && $0.apart }
        if apart.count == 1 {
            sentences.append(words.callIt("mac.sync_tie_apart", ["job": .string(apart[0].title)]))
        } else if apart.count > 1 {
            sentences.append(words.callIt("mac.sync_ties_apart", ["n": .number(Double(apart.count))]))
        }
        let ours = clauses(lost, words)
        if !ours.isEmpty { sentences.append(ours) }
        return sentences.joined(separator: " ")
    }

    private static func clauses(_ lost: SyncLossNotice, _ words: Words) -> String {
        var clauses: [String] = []
        let replaced = lost.losses.filter { [.replaced, .keptDeleted].contains($0.kind) && ($0.money ?? []).isEmpty }.count
        if replaced > 0 { clauses.append(words.counting(replaced, "mac.losses_replaced_n")) }
        if lost.removed > 0 { clauses.append(words.counting(lost.removed, "mac.losses_removed_n")) }
        guard !clauses.isEmpty else { return "" }
        return words.callIt("mac.losses_banner",
                            ["what": .string(clauses.formatted(.list(type: .and).locale(words.locale)))])
    }
}

extension SyncLossNotice {
    /// The money of a copy replaced here, asked again of the job as it is NOW (`stillTaken`): a payment
    /// entered again since is not asked for a second time. Everything else stays as it was kept.
    func asOf(_ job: (String) -> JSONValue?) -> SyncLossNotice {
        SyncLossNotice(files: files, losses: losses.map { $0.asOf(job) })
    }
}

extension SyncLoss {
    func asOf(_ job: (String) -> JSONValue?) -> SyncLoss {
        guard kind == .replaced, !(money ?? []).isEmpty, case .object(let mine) = record,
              case .object(let now)? = job(recordId) else { return self }
        var out = self
        out.money = ReplacedByOurs.taken(ours: mine, theirs: now)?.money
        return out
    }
}

/// The money another device recorded and this Mac's copy does not hold, in the desktop's sentences.
enum SyncLossWords {
    /// One sentence for one payment or refund; one naming the jobs for several.
    @MainActor static func money(_ losses: [SyncLoss], _ how: String, _ words: Words, _ currency: String) -> [String] {
        let rows = losses.flatMap { loss in (loss.money ?? []).map { (loss, $0) } }
        guard rows.count > 1 else { return rows.map { one($0.0, $0.1, how, words, currency) } }
        var names: [String] = []
        for (loss, _) in rows {
            let name = words.callIt("mac.sync_quoted", ["name": .string(loss.title)])
            if !names.contains(name) { names.append(name) }
        }
        var list = names.prefix(3).formatted(.list(type: .and).locale(words.locale))
        if names.count > 3 {
            list = words.callIt("mac.sync_and_more", ["list": .string(names.prefix(3).joined(separator: ", ")),
                                                      "n": .number(Double(names.count - 3))])
        }
        return [words.callIt("mac.sync_\(how)_many_money", ["n": .number(Double(rows.count)), "jobs": .string(list)])]
    }

    @MainActor static func one(_ loss: SyncLoss, _ m: ReplacedByOurs.Money, _ how: String, _ words: Words,
                               _ currency: String) -> String {
        var code = currency
        if case .object(let o) = loss.record, case .string(let c)? = o["currency"], !c.isEmpty { code = c }
        return words.callIt("mac.sync_\(how)_\(m.type == "refund" ? "refund" : "payment")",
                            ["amount": .string(Money.text(m.amount, code)), "job": .string(loss.title)])
    }
}

/// Sync refused because the cloud answered BELOW a revision this Mac has
/// already seen — and the way on, where it can be found.
///
/// The button lived only in Check Cloud, behind the passphrase, and the
/// reason was a hard-coded English sentence; an automatic sync that hit it
/// simply kept failing with nothing on screen. Pressing it now also syncs,
/// rather than leaving the shop to wonder whether anything happened.
struct WentBackwardsBanner: View {
    let shop: Shop
    /// For a photograph, which has no cloud to be refused by.
    var shown: (seen: Int, got: Int)? = nil
    @State private var asking: Int?

    var body: some View {
        // Read for observation: a refusal always sets the problem, and
        // clearing it is what takes this away.
        let _ = shop.cloudProblem
        if let went = shown ?? shop.cloudWentBackwards {
            Banner(text: shop.words.callIt("mac.cloud_went_backwards_banner",
                                           ["seen": .number(Double(went.seen)),
                                            "got": .number(Double(went.got))]),
                   symbol: "clock.arrow.trianglehead.counterclockwise.rotate.90", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.cloud_accept_rollback") + "\u{2026}") { asking = went.got }
                    .disabled(shop.cloudBusy || !shop.canMoveJobs)
            }
            .askFirst($asking,
                      title: { _ in shop.words.callIt("mac.cloud_accept_rollback_q") },
                      message: { _ in shop.words.callIt("mac.cloud_accept_rollback_body") },
                      confirm: shop.words.callIt("mac.cloud_accept_rollback"),
                      cancel: shop.words.callIt("common.cancel")) { _ in
                shop.acceptCloudRollbackAndSync()
            }
        }
    }
}

/// Products costed on a spool size that has changed — said on every screen,
/// because the change that causes it is made on the shelf.
struct SpoolRepairBanner: View {
    let shop: Shop
    /// For a photograph of the sample, which cannot be repaired.
    var shown = false

    var body: some View {
        if shown || (shop.spoolRepairPending > 0 && shop.canMoveJobs) {
            Banner(text: shop.words.counting(shop.spoolRepairPending, "mac.spool_repair_pending"),
                   symbol: "scalemass", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.spool_repair_review") + "\u{2026}") {
                    shop.showingSpoolRepair = true
                }
            }
        }
    }
}

extension Shop {

    /// The revision this Mac has seen and the lower one the cloud answered
    /// with, while a pull is refused for going backwards.
    var cloudWentBackwards: (seen: Int, got: Int)? {
        guard let connection = try? CloudReader.connection(settingsDict),
              let got = cloudRevisions.refusal(connection) else { return nil }
        return (cloudRevisions.highest(connection) ?? got, got)
    }

    /// The shop reset or restored its cloud on purpose: carry on from the
    /// older copy, and sync now rather than at the next edit.
    func acceptCloudRollbackAndSync() {
        acceptCloudRollback()
        guard cloudWentBackwards == nil else { return }
        moveNotices.append(words.callIt("mac.cloud_rollback_accepted"))
        Task { await self.autoSyncNow() }
    }
}

extension Words {
    /// What a cloud read failed with, in the shop's language where this app
    /// has the words for it. The service's own sentences stay as they are.
    func cloudFailure(_ failure: CloudReader.Failure) -> String {
        switch failure {
        case .wentBackwards(let seen, let got):
            return callIt("mac.cloud_went_backwards", ["seen": .number(Double(seen)),
                                                       "got": .number(Double(got))])
        // Refused sign-in: what to do, and that nothing is lost (cloud #256).
        case .unauthorised: return callIt("mac.cloud_sign_in_again")
        case .notConnected: return callIt("mac.cloud_err_not_connected")
        case .badAddress(let url): return callIt("mac.cloud_err_bad_address", ["url": .string(url)])
        case .noStoreYet: return callIt("mac.cloud_err_no_store_yet")
        case .http(let code, let body):
            return callIt("mac.cloud_err_answered", ["code": .string(String(code)),
                                                 "body": .string(body.isEmpty ? "" : ": " + body)])
        case .malformed(let what): return callIt("mac.cloud_err_malformed", ["what": .string(what)])
        case .noBase: return callIt("mac.cloud_err_no_base")
        }
    }
}

/// A live web store about to publish a price the shop did not set, or to lose a product — held, and
/// the way to review it. On the catalogue, where the web store opens from.
struct PriceHoldBanner: View {
    let shop: Shop
    /// For a photograph: the sample book has no live store to hold anything.
    var shown = false

    var body: some View {
        if shown || !shop.webStorePricesHeld.isEmpty || !shop.webStoreLeavingHeld.isEmpty {
            Banner(text: shop.words.callIt(shop.webStoreLeavingHeld.isEmpty ? "mac.ws_prices_held" : "mac.ws_leaving"),
                   symbol: "storefront", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.spool_repair_review") + "\u{2026}") {
                    shop.showingWebStore = true
                }
            }
        }
    }
}

extension Shop {
    /// Why this Mac may not change the book right now, in a sentence — for the
    /// hover on a greyed action and the note under an empty screen's button.
    var lockedReason: String {
        words.callIt(source.isReal ? "mac.group_locked" : "mac.sample_read_only")
    }
}

/// Under a button that is off because the book cannot be changed here.
struct WhyLockedNote: View {
    let shop: Shop

    var body: some View {
        if !shop.canMoveJobs {
            Label(shop.lockedReason, systemImage: "lock")
                .font(.caption).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A SHOP THAT HAD SWITCHED SENDING INVOICES TO ZATCA ON may believe they were reported. Said until
/// somebody who may change Settings closes it (`offNoticeAt`). Once on each computer: settings don't sync.
struct ZatcaOffBanner: View {
    let shop: Shop

    var body: some View {
        if shop.zatcaOffNoticeDue {
            Banner(text: shop.words.callIt("zatca2.off_title") + "\n" + shop.words.callIt("zatca2.off_notice"),
                   symbol: "building.columns", tint: Khayt.attention) {
                BannerClose(words: shop.words) { Task { await shop.closeZatcaOffNotice() } }
            }
        }
    }
}

extension Shop {
    var zatcaOffNoticeDue: Bool {
        source.isReal && lockAllows("settings", "edit") && ZatcaSubmit.offNoticeDue(settings: settingsDict)
    }

    /// Read: noted in this computer's settings, on the book as it is on disk. A note that can't be saved
    /// leaves the notice up, with the reason.
    func closeZatcaOffNotice() async {
        guard lockAllows("settings", "edit"), let build = source.build else { return }
        do {
            try await StoreWriter.updateOffMain(build) { root in Self.noteZatcaOffRead(in: &root, now: Date()) }
            await load(source)
        } catch {
            moveProblem = self.said(error)
        }
    }

    nonisolated static func noteZatcaOffRead(in root: inout [String: JSONValue], now: Date) {
        guard case .object(var settings)? = root["settings"], case .object(var z2)? = settings["zatcaPhase2"],
              ZatcaSubmit.offNoticeDue(settings: settings) else { return }
        z2["offNoticeAt"] = .string(StoreWriter.iso(now))
        settings["zatcaPhase2"] = .object(z2)
        root["settings"] = .object(settings)
    }
}

/// The list of prints sent from phones is damaged (Figma 407:151): every phone send is
/// refused until a person starts a new one, because an emptied list would forget
/// starts and a repeated send could print twice.
struct PhoneSendsDamagedBanner: View {
    let shop: Shop
    let mayClear: Bool
    @State private var asking: Asking?

    struct Asking: Identifiable { let id = 0 }

    var body: some View {
        Banner(text: shop.words.callIt("mac.sendlog_damaged"),
               symbol: "exclamationmark.triangle", tint: Khayt.attention) {
            if mayClear {
                Button(shop.words.callIt("mac.sendlog_clear") + "\u{2026}") { asking = Asking() }
            }
        }
        .shopSheet(item: $asking) { _ in
            ClearPhoneSendsSheet(words: shop.words, cancel: { asking = nil },
                                 confirm: { asking = nil; shop.clearPhoneSends() })
        }
    }
}

/// The ask (Figma 407:160). Cancel is the default: Return and Escape both keep the list.
struct ClearPhoneSendsSheet: View {
    let words: Words
    let cancel: () -> Void
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(words.callIt("mac.sendlog_ask_title")).font(TypeScale.title())
                .fixedSize(horizontal: false, vertical: true)
            Text(words.callIt("mac.sendlog_ask_body"))
                .font(TypeScale.body())
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(words.callIt("mac.sendlog_clear")) { confirm() }
                Button(words.callIt("common.cancel"), role: .cancel) { cancel() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 4)
        }
        .padding(20)
        .frame(width: 480)
        .onExitCommand { cancel() }
    }
}

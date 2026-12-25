import SwiftUI
import KhaytCore

/// The records a sync took from this book, and the way back for each.
///
/// Copies, not the records themselves: each one was written to
/// `sync-conflicts/` before the merge replaced the book, so closing this loses
/// nothing — the files stay beside the backups.
struct SyncLossesSheet: View {
    @Bindable var shop: Shop

    var body: some View {
        // `SheetFrame`: a merge can take many records, and a sheet cannot be
        // moved to reach buttons below the screen.
        SheetFrame(width: 560) {
            VStack(alignment: .leading, spacing: 6) {
                Text(shop.words.callIt("mac.losses_head")).font(TypeScale.title())
                Text(shop.words.callIt("mac.losses_body"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            let all = shop.syncLossNotice?.losses ?? []
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Self.shown(all)) { loss in
                    row(loss)
                    Divider()
                }
            }
            if all.count > Self.most {
                Text(shop.words.callIt("mac.losses_more", ["n": .number(Double(all.count - Self.most))]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = shop.moveProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }
        } footer: {
            HStack {
                Button(shop.words.callIt("mac.losses_show_file")) { shop.revealSyncLosses() }
                Spacer()
                Button(shop.words.callIt("common.close")) { shop.reviewingSyncLosses = false }
                    .keyboardShortcut(.cancelAction)
            }
        }
    }

    /// Rows at most. Nobody reads thousands, and drawing them all at once hung the app (beta.49).
    nonisolated static let most = 300

    /// Money first, then jobs and customers; models, which a merge takes by the hundred, last.
    nonisolated static func shown(_ losses: [SyncLoss]) -> [SyncLoss] {
        guard losses.count > most else { return losses }
        func rank(_ l: SyncLoss) -> Int {
            if !(l.money ?? []).isEmpty { return 0 }
            switch l.collection { case "printLog": return 1; case "clients": return 2; case "printFiles": return 4; default: return 3 }
        }
        let ranked = Dictionary(grouping: losses, by: rank)
        return Array((0...4).flatMap { ranked[$0] ?? [] }.prefix(most))
    }

    private func row(_ loss: SyncLoss) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(loss.title).font(TypeScale.body()).lineLimit(1)
                Text(shop.words.callIt(Self.kindKey(loss.collection)) + " · " + describe(loss))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                ForEach(Array(moneyLines(loss).enumerated()), id: \.offset) { _, line in
                    Text(line).font(TypeScale.caption()).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if loss.kind == .notImported || loss.kind == .overTheirs {
                EmptyView()
            } else if shop.syncLossesPutBack.contains(loss.id) {
                Label(shop.words.callIt("mac.losses_put_back_done"), systemImage: "checkmark.circle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.done)
            } else {
                Button(shop.words.callIt("mac.losses_put_back")) {
                    Task { await shop.putBackSyncLoss(loss) }
                }
                .disabled(!shop.canMoveJobs)
            }
        }
        .padding(.vertical, 6)
    }

    /// The store's collection names are the book's, not the shop's: a row
    /// that said "printLog" or "clients" was the file talking. A collection
    /// without a word of its own is a "record" rather than its key.
    nonisolated static let kindKeys: [String: String] = [
        "printLog": "mac.losses_kind_job",
        "clients": "mac.losses_kind_customer",
        "inventory": "mac.losses_kind_spool",
        "products": "mac.losses_kind_product",
        "machines": "mac.losses_kind_machine",
        "printFiles": "mac.losses_kind_model",
        "expenses": "mac.losses_kind_expense",
        "wasteLog": "mac.losses_kind_waste",
        "waTemplates": "mac.losses_kind_message",
        "suppliers": "mac.losses_kind_supplier",
        "purchaseOrders": "mac.losses_kind_purchase_order",
        "giftCards": "mac.losses_kind_gift_card",
        "machMaintTasks": "mac.losses_kind_maintenance",
        "machMaintLog": "mac.losses_kind_service",
        "consumables": "mac.losses_kind_consumable",
        "operators": "mac.losses_kind_operator",
        "timeEntries": "mac.losses_kind_time",
        "locations": "mac.losses_kind_location",
        "loyaltyLedger": "mac.losses_kind_loyalty",
    ]

    nonisolated static func kindKey(_ collection: String) -> String {
        kindKeys[collection] ?? "mac.losses_kind_record"
    }

    private func moneyLines(_ loss: SyncLoss) -> [String] {
        let how: String = switch loss.kind {
        case .overTheirs: "replaced"
        case .keptDeleted: "deleted"
        case .replaced: "own"
        default: ""
        }
        guard !how.isEmpty else { return [] }
        return (loss.asOf { shop.orderRow($0) }.money ?? []).map { SyncLossWords.one(loss, $0, how, shop.words, shop.currency) }
    }

    private func describe(_ loss: SyncLoss) -> String {
        switch loss.kind {
        case .removed: return shop.words.callIt("mac.losses_removed")
        case .replaced: return shop.words.callIt("mac.losses_replaced")
        case .keptDeleted: return shop.words.callIt("mac.losses_kept_deleted")
        case .notImported: return shop.words.callIt("mac.losses_not_imported")
        case .overTheirs: return shop.words.callIt(loss.apart ? "mac.sync_tie_apart" : "mac.sync_replaced_change", ["job": .string(loss.title)])
        }
    }
}

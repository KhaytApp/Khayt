import SwiftUI
import KhaytCore

/// The job page's three menus (UI review C4, Figma 410:327): Invoice,
/// Documents and More, beside the next step.
///
/// One model for the menus, their tests and the review capture: each menu is
/// groups of items, an item knows whether it can be done and, when it cannot,
/// why. Every item starts an action that already exists — the same sheet, the
/// same confirmation, the same lock — so the bar adds a route to it and takes
/// nothing away: the Job menu, the right-click menu, ⌘D and the shortcuts stay.
enum JobActionMenu: CaseIterable {
    case invoice, documents, more
}

struct JobAction: Identifiable, Equatable {
    enum Kind: Equatable {
        case print, savePdf, email, sendReminder, creditNote, voidInvoice
        case proforma, paper(KhaytEngine.ShopPaper), milestones
        case duplicate, editJob, orderDetails, timeline
    }

    let kind: Kind
    let title: String
    /// Why it cannot be done now; nil when it can.
    var why: String?
    /// Takes something back (Void invoice): drawn in the late colour.
    var destructive = false

    var id: String { title }
    var enabled: Bool { why == nil }
}

extension Shop {
    /// A menu's items in groups; a divider goes between groups. Empty when
    /// the menu has nothing for this job, and then the bar does not show it.
    func jobActions(_ menu: JobActionMenu, for job: Order) -> [[JobAction]] {
        let w = words
        let readOnly = w.callIt("mac.jp_read_only")
        let voided = w.callIt("inv.already_voided")
        switch menu {
        case .invoice:
            // A quote's paper is a quotation, and a job with no price has no
            // invoice: neither has this menu (the money section keeps its link).
            guard job.status != "quote", Shop.hasInvoice(job) else { return [] }
            var papers = [
                JobAction(kind: .print, title: w.callIt("common.print")),
                JobAction(kind: .savePdf, title: w.callIt("mac.save_pdf")),
            ]
            if customerEmail(of: job) != nil {
                papers.append(JobAction(kind: .email, title: w.callIt("mac.inv_email"),
                                        why: job.voided ? voided : nil))
            }
            // A reminder for money still owed on real work (the money
            // section's rule): read-only, voided and settled say so.
            papers.append(JobAction(kind: .sendReminder, title: w.callIt("mac.send_reminder"),
                                    why: !canMoveJobs ? readOnly : job.voided ? voided
                                        : job.isSettled ? w.callIt("mac.ja_nothing_owed") : nil))
            let reverseWhy: String? = !canReverseInvoices ? readOnly : job.voided ? voided : nil
            let reversals = [
                JobAction(kind: .creditNote, title: w.callIt("mac.ja_credit_note") + "\u{2026}",
                          why: reverseWhy ?? (job.credited ? w.callIt("mac.ja_already_credited") : nil)),
                JobAction(kind: .voidInvoice, title: w.callIt("mac.ja_void_invoice") + "\u{2026}",
                          why: reverseWhy, destructive: true),
            ]
            return [papers, reversals]
        case .documents:
            var papers: [JobAction] = []
            let proforma = Shop.offersProforma(job) && !professionalOnly("proforma")
            if proforma {
                papers.append(JobAction(kind: .proforma, title: w.callIt("mac.ja_proforma")))
            }
            if job.status != "quote" {
                papers += KhaytEngine.ShopPaper.allCases.map {
                    JobAction(kind: .paper($0), title: w.callIt(Self.jobActionPaperKey($0)))
                }
            }
            var groups = papers.isEmpty ? [] : [papers]
            if proforma {
                groups.append([JobAction(kind: .milestones, title: w.callIt("mac.milestones") + "\u{2026}",
                                         why: canMoveJobs ? nil : readOnly)])
            }
            return groups
        case .more:
            return [[
                JobAction(kind: .duplicate, title: w.callIt("mac.ja_duplicate_job"),
                          why: canMoveJobs && lockAllows("orders", "create") ? nil : readOnly),
                JobAction(kind: .editJob, title: w.callIt("mac.ja_edit_job") + "\u{2026}",
                          why: canMoveJobs ? nil : readOnly),
                JobAction(kind: .orderDetails, title: w.callIt("mac.ja_order_details") + "\u{2026}",
                          why: canMoveJobs ? nil : readOnly),
                JobAction(kind: .timeline, title: w.callIt("ord.timeline") + "\u{2026}"),
            ]]
        }
    }

    /// Starts the item's existing action. A refused item is never started.
    func runJobAction(_ action: JobAction, on job: Order) {
        guard action.enabled else { return }
        let hold = PendingHold(id: job.id, project: job.project)
        switch action.kind {
        case .print: showInvoice(job.id)
        case .savePdf: Task { await saveInvoicePdf(job.id) }
        case .email: Task { await emailInvoice(job.id) }
        case .sendReminder: Task { await sendPaymentReminder(job.id) }
        case .creditNote: pendingCredit = hold
        case .voidInvoice: pendingVoid = hold
        case .proforma: showProforma(job.id)
        case .paper(let kind): showPaper(kind, for: job.id)
        case .milestones: showMilestones(job.id)
        case .duplicate: Task { await duplicateJob(job.id) }
        case .editJob: pendingEdit = hold
        case .orderDetails: pendingDetails = hold
        case .timeline: pendingHistory = HistoryRequest(id: job.id, project: job.project)
        }
    }

    /// A paper's name in the page's menus: sentence case, as the frame writes
    /// it. The menu bar keeps its Title Case names (`paperTitleKey`).
    static func jobActionPaperKey(_ kind: KhaytEngine.ShopPaper) -> String {
        switch kind {
        case .packingSlip: "mac.ja_packing_slip"
        case .deliveryNote: "mac.ja_delivery_note"
        case .workOrder: "mac.ja_work_order"
        }
    }

    /// The menu's title on the bar.
    func jobActionTitle(_ menu: JobActionMenu) -> String {
        switch menu {
        case .invoice: words.callIt("doc.invoice")
        case .documents: words.callIt("mac.ja_documents")
        case .more: words.callIt("mac.ja_more")
        }
    }
}

/// One of the bar's menus: a bordered button that opens it.
struct JobActionMenuButton: View {
    let menu: JobActionMenu
    let job: Order
    let shop: Shop

    var body: some View {
        let groups = shop.jobActions(menu, for: job)
        if !groups.isEmpty {
            Menu {
                ForEach(Array(groups.enumerated()), id: \.offset) { index, group in
                    if index > 0 { Divider() }
                    ForEach(group) { action in
                        Button(role: action.destructive ? .destructive : nil) {
                            shop.runJobAction(action, on: job)
                        } label: {
                            Text(action.title)
                        }
                        .disabled(!action.enabled)
                        .help(action.why ?? "")
                    }
                }
            } label: {
                if menu == .more {
                    Image(systemName: "ellipsis")
                        .accessibilityLabel(shop.jobActionTitle(.more))
                } else {
                    Text(shop.jobActionTitle(menu))
                }
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(menu == .more ? .hidden : .visible)
            .fixedSize()
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(Color.secondary.opacity(0.45), lineWidth: 1))
            .help(shop.jobActionTitle(menu))
        }
    }
}

#if DEBUG
/// The three menus, open, as the frame draws them — for the review capture
/// only. A real menu is a window of its own and cannot be photographed
/// offscreen, so this draws the same `jobActions` the menus are built from.
struct JobActionMenusPreview: View {
    let job: Order
    let shop: Shop

    var body: some View {
        HStack(alignment: .top, spacing: 24) {
            ForEach(JobActionMenu.allCases, id: \.self) { menu in
                let groups = shop.jobActions(menu, for: job)
                VStack(alignment: .leading, spacing: 6) {
                    Text(shop.jobActionTitle(menu)).font(TypeScale.caption()).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(groups.enumerated()), id: \.offset) { index, group in
                            if index > 0 { Divider().padding(.vertical, 4) }
                            ForEach(group) { action in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(action.title)
                                        .foregroundStyle(action.destructive ? Khayt.late : Color.primary)
                                        .opacity(action.enabled ? 1 : 0.4)
                                    if let why = action.why {
                                        Text(why).font(TypeScale.caption()).foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.vertical, 4)
                            }
                        }
                        if groups.isEmpty {
                            Text("—").foregroundStyle(.secondary)
                        }
                    }
                    .padding(10)
                    .frame(width: 210, alignment: .leading)
                    .background(Khayt.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(Khayt.hairline, lineWidth: 1))
                }
            }
        }
    }
}
#endif

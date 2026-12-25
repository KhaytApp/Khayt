import SwiftUI

/// C4 B (Figma 455:249, approved by Turki Dec 14): ONE sync chip in place of
/// the connection strips that stacked at the top of every screen. It says the
/// worst state, in its severity's colour, with a red badge counting the
/// changes the Mac refused, and opens the Sync sheet: every one of today's
/// strips, each with the action it always had.
///
/// Nothing here decides anything about the connection or the outbox. The
/// strips are `ConnectionBanner`'s, read from the same objects in the same
/// order; this only sums them up. The sample shop keeps its own strip.
struct SyncChip: View {
    @EnvironmentObject private var health: ConnectionHealth
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var open = false
    /// An action a strip handed over to run once the sheet has gone: pairing
    /// again or by number is presented by the tab view, which cannot present
    /// while this sheet is up.
    @State private var after: (() -> Void)?

    var body: some View {
        if let summary = SyncSummary.make(items) {
            Button { open = true } label: { label(summary) }
                .buttonStyle(.plain)
                .padding(.horizontal, KhaytDesign.pad)
                .padding(.vertical, 6)
                .accessibilityHint(L10n.tr("sync.title"))
                .sheet(isPresented: $open, onDismiss: {
                    let run = after
                    after = nil
                    run?()
                }) {
                    SyncSheet { action in
                        after = action
                        open = false
                    }
                }
                #if DEBUG
                // `-KhaytOpen sync`: the sheet, for screenshots.
                .onAppear { if KhaytCompanionApp.ScreenshotOpen.take("sync") != nil { open = true } }
                #endif
        } else {
            // Nothing to say: no chip, and a sheet left open closes.
            Color.clear.frame(height: 0)
                .onAppear { open = false }
        }
    }

    private func label(_ s: SyncSummary) -> some View {
        HStack(spacing: 8) {
            Circle().fill(s.tone.color).frame(width: 7, height: 7)
                .accessibilityHidden(true)
            Text(s.line)
                .font(.khayt(.footnote).weight(.medium))
                .foregroundStyle(s.tone == .quiet ? KhaytDesign.textDim : s.tone.color)
                .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if s.waiting > 0 {
                Label(s.waiting.formatted(.number.locale(L10n.locale)), systemImage: "arrow.up.circle")
                    .labelStyle(.titleAndIcon)
                    .font(.khayt(.footnote).weight(.semibold))
                    .foregroundStyle(KhaytDesign.textDim)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .background(KhaytDesign.hairline, in: Capsule())
                    .accessibilityLabel(L10n.count("sync.pending", s.waiting))
                    .fixedSize()
            }
            if s.refusals > 0 {
                Text(s.refusals.formatted(.number.locale(L10n.locale)))
                    .font(.khayt(.footnote).weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .background(KhaytDesign.late, in: Capsule())
                    .accessibilityLabel(L10n.count("sync.refused", s.refusals))
            }
            Image(systemName: "chevron.forward")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KhaytDesign.note)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .background(s.tone.wash, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
        .contentShape(Rectangle())
    }

    /// Today's strips, as `ConnectionBanner` shows them, in its order.
    private var items: [SyncItem] {
        SyncItem.list(SyncInputs(
            macMoved: health.macMoved != nil,
            needsPairAgain: settings.needsPairAgain,
            canWrite: api.canWrite,
            state: health.state,
            holdsBook: api.holdsBook,
            macInReach: health.macInReach,
            bookAsOf: api.bookAsOf,
            answerAsOf: api.servingCachedSince,
            pendingCount: api.pendingCount,
            macRefused: api.macRefused,
            otherShopEdits: api.otherShopEdits,
            heldForAnotherMac: api.heldForAnotherMac,
            heldForOwnerCount: api.heldForOwnerCount,
            offerPairByNumber: settings.offerPairByNumber,
            waitingForTheMac: api.waitingForTheMac,
            cloudNeedsComputer: api.cloudNeedsComputer,
            moneyNotKept: api.moneyNotKept,
            notSavedOnMac: api.notSavedOnMac,
            waitingForMacCheck: api.waitingForMacCheck,
            ownerDecided: api.ownerDecided,
            notKeptOnMac: api.notKeptOnMac,
            syncNotesRecovered: api.syncNotesRecoveredLine,
            savedNotShown: api.savedNotShown))
    }
}

/// The Sync sheet: today's strips in one card, Done, and "Refresh now", the
/// same one round Diagnostics runs (`refreshNow`). No new way to send.
struct SyncSheet: View {
    @EnvironmentObject private var health: ConnectionHealth
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss
    @State private var refreshing = false
    /// Runs an action after the sheet has closed (see `SyncChip.after`).
    let handoff: (@escaping () -> Void) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                ConnectionBanner(inSheet: true, handoff: handoff)
                    .khaytCardChrome()
                    .padding(KhaytDesign.pad)
                // B2: each edit waiting to send, with Undo where it can be.
                WaitingEditsSection(handoff: handoff)
                    .padding(.horizontal, KhaytDesign.pad)
                    .padding(.bottom, KhaytDesign.pad)
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("sync.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.done")) { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button(L10n.tr(refreshing ? "diag.refreshing" : "diag.refresh")) {
                        Task {
                            refreshing = true
                            await api.refreshNow()
                            await health.refresh()
                            refreshing = false
                        }
                    }
                    .disabled(refreshing || !api.canSync)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// What `ConnectionBanner` reads, as plain values, so the chip's sum can be
/// tested without a Mac.
struct SyncInputs {
    var macMoved = false
    var needsPairAgain = false
    var canWrite = true
    var state: ConnectionHealthState = .connected
    var holdsBook = true
    var macInReach = true
    var bookAsOf: Date? = nil
    /// A phone with no book, showing what the Mac last answered because it
    /// cannot ask now (`KhaytAPIClient.servingCachedSince`): its age, said.
    var answerAsOf: Date? = nil
    var pendingCount = 0
    var macRefused: String? = nil
    var otherShopEdits = false
    var heldForAnotherMac = 0
    var heldForOwnerCount = 0
    var offerPairByNumber = false
    var waitingForTheMac = 0
    var cloudNeedsComputer = false
    /// Changes nothing but a computer can get home: said, with what to do.
    /// Not when all that waits has its own line already (`waitingForTheMac`).
    var saysOpenAComputer: Bool { cloudNeedsComputer && pendingCount > waitingForTheMac }
    var moneyNotKept: String? = nil
    var notSavedOnMac: String? = nil
    var waitingForMacCheck = 0
    var ownerDecided: String? = nil
    var notKeptOnMac: String? = nil
    var syncNotesRecovered: String? = nil
    var savedNotShown = false
}

/// One of today's strips, summed up: how loud it is, its first words, and
/// whether it is a change the Mac refused.
struct SyncItem: Equatable {
    enum Tone: Int, Comparable {
        case quiet, warn, alarm
        static func < (a: Tone, b: Tone) -> Bool { a.rawValue < b.rawValue }
        var color: Color {
            switch self {
            case .quiet: return KhaytDesign.note
            case .warn: return KhaytDesign.attention
            case .alarm: return KhaytDesign.late
            }
        }
        var wash: Color {
            switch self {
            case .quiet: return KhaytDesign.sunk
            case .warn: return KhaytDesign.attention.opacity(0.14)
            case .alarm: return KhaytDesign.late.opacity(0.14)
            }
        }
    }

    let tone: Tone
    let title: String
    var refusal = false
    /// The waiting edits, when this strip is their count (badged on the chip).
    var pending = 0
    var isPending: Bool { pending > 0 }

    /// `ConnectionBanner.body`'s strips, in its order and with its rules: the
    /// urgent ones alone, else the book-and-Mac state and everything under it.
    static func list(_ s: SyncInputs) -> [SyncItem] {
        if s.macMoved { return [SyncItem(tone: .warn, title: L10n.tr("connection.moved"))] }
        if s.needsPairAgain { return [SyncItem(tone: .warn, title: L10n.tr("pair.again.title"))] }
        if !s.canWrite { return [SyncItem(tone: .warn, title: L10n.tr("cloud.read_only"))] }
        switch s.state {
        case .pairByNumber: return [SyncItem(tone: .warn, title: L10n.tr("pair.by_number.title"))]
        case .pinTooShort: return [SyncItem(tone: .warn, title: L10n.tr("connection.pin_too_short"))]
        case .unauthorized: return [SyncItem(tone: .warn, title: L10n.tr("connection.unauthorized"))]
        default: break
        }
        var out: [SyncItem] = []
        let pending = L10n.count("sync.pending", s.pendingCount)
        switch (s.holdsBook, s.macInReach) {
        case (true, true):
            if s.pendingCount > 0 {
                out.append(SyncItem(tone: s.macRefused == nil ? .quiet : .warn, title: pending,
                                    refusal: s.macRefused != nil, pending: s.pendingCount))
            }
        case (true, false):
            out.append(SyncItem(tone: .quiet, title: L10n.format("connection.as_of", ConnectionBanner.asOfWhen(s.bookAsOf))))
            if s.pendingCount > 0 { out.append(SyncItem(tone: .quiet, title: pending, pending: s.pendingCount)) }
        case (false, true):
            out.append(SyncItem(tone: .quiet, title: L10n.tr("connection.live_only")))
        case (false, false):
            out.append(SyncItem(tone: .alarm, title: L10n.tr("connection.unreachable")))
            // What the screens show is the Mac's last answer: said with its
            // time, never left to read as now (Dec 18 sweep).
            if let at = s.answerAsOf {
                out.append(SyncItem(tone: .quiet, title: L10n.format("connection.answer_as_of", ConnectionBanner.asOfWhen(at))))
            }
        }
        if s.otherShopEdits { out.append(SyncItem(tone: .warn, title: L10n.tr("sync.other_shop_edits.title"))) }
        if s.heldForAnotherMac > 0, !s.otherShopEdits {
            out.append(SyncItem(tone: .warn, title: L10n.count("import.other_mac", s.heldForAnotherMac)))
        } else if s.heldForOwnerCount > 0 {
            out.append(SyncItem(tone: .quiet, title: L10n.count("import.waiting", s.heldForOwnerCount)))
        }
        if s.offerPairByNumber { out.append(SyncItem(tone: .quiet, title: L10n.tr("pair.by_number.title"))) }
        if s.saysOpenAComputer { out.append(SyncItem(tone: .warn, title: L10n.tr("cloud.needs_mac.title"))) }
        if s.waitingForTheMac > 0 {
            out.append(SyncItem(tone: .quiet, title: L10n.count("cloud.waiting_for_mac", s.waitingForTheMac)))
        }
        if let money = s.moneyNotKept { out.append(SyncItem(tone: .warn, title: money, refusal: true)) }
        if let refused = s.notSavedOnMac { out.append(SyncItem(tone: .warn, title: refused, refusal: true)) }
        if s.waitingForMacCheck > 0 {
            out.append(SyncItem(tone: .quiet, title: L10n.count("expense.waiting_check", s.waitingForMacCheck)))
        }
        if let decided = s.ownerDecided { out.append(SyncItem(tone: .warn, title: decided, refusal: true)) }
        if let note = s.notKeptOnMac { out.append(SyncItem(tone: .warn, title: note, refusal: true)) }
        if let note = s.syncNotesRecovered { out.append(SyncItem(tone: .warn, title: note)) }
        if s.savedNotShown { out.append(SyncItem(tone: .warn, title: L10n.tr("route.saved_not_shown"))) }
        return out
    }
}

/// The chip: the loudest strip's first words (the first of the loudest, in
/// the banner's order), how many edits wait when that is not already what it
/// says, and how many refusals to badge. The waiting count is a badge, not
/// words after the line: those were cut off ("3 changes o…").
struct SyncSummary: Equatable {
    let tone: SyncItem.Tone
    let line: String
    let waiting: Int
    let refusals: Int

    static func make(_ items: [SyncItem]) -> SyncSummary? {
        guard let loudest = items.map(\.tone).max(),
              let top = items.first(where: { $0.tone == loudest }) else { return nil }
        // The first line of a long note: the sheet says the rest.
        let line = top.title.split(separator: "\n").first.map(String.init) ?? top.title
        let waiting = top.isPending ? 0 : (items.first(where: \.isPending)?.pending ?? 0)
        return SyncSummary(tone: top.tone, line: line, waiting: waiting, refusals: items.filter(\.refusal).count)
    }
}

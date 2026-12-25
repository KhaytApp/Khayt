import SwiftUI

/// The connection, as `design/ios-v2/` settles it: a two-by-two of "does this
/// phone hold the book" and "is the Mac answering".
///
/// | | Mac in reach | Mac away |
/// |---|---|---|
/// | **book** | nothing to say | a QUIET as-of stamp, and Refresh |
/// | **no book** | a quiet "live from the Mac" note | the only red — the screens really are empty |
///
/// Losing the Mac used to be alarm red with "Retry". With a book on the phone
/// that is the normal condition of a phone in a workshop, not a failure: the
/// screens are right, only old. So it is said once, quietly, with the time —
/// and the action is to refresh a book that is working fine, not to retry
/// something that did not fail. Edits waiting to reach the Mac are said in the
/// same strip, because an unsent edit is a fact about the shop's records.
struct ConnectionBanner: View {
    @EnvironmentObject private var health: ConnectionHealth
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @Environment(\.dynamicTypeSize) private var typeSize
    /// In the Sync sheet: the strips themselves. On a screen (false) they are
    /// summed up in ONE chip that opens that sheet (C4 B, Figma 455:249).
    private let inSheet: Bool
    /// The sheet's way to run an action once it has closed: pairing again or
    /// by number is presented by the tab view, which cannot while it is up.
    private let handoff: ((@escaping () -> Void) -> Void)?

    init(inSheet: Bool = false, handoff: ((@escaping () -> Void) -> Void)? = nil) {
        self.inSheet = inSheet
        self.handoff = handoff
    }

    private func afterSheet(_ action: @escaping () -> Void) {
        if let handoff { handoff(action) } else { action() }
    }

    var body: some View {
        if settings.isSampleShop {
            // Said on every screen: nothing here is a real shop, and the way
            // out is to pair with one — which clears the sample away.
            // One line (review W9): it sits on every screen, so it gives back
            // the room the two-line version took. The explanation is still
            // read out by VoiceOver, with the words.
            // At the accessibility text sizes the two cannot share a line
            // ("Sample… / Pair wit…"), so they stack, each whole.
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                HStack(spacing: 8) {
                    Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                    Text(L10n.tr("sample.banner"))
                        .font(.khayt(12.5, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.attention)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .accessibilityLabel(L10n.tr("sample.banner") + ". " + L10n.tr("sample.banner.line"))
                }
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Button { api.unpair() } label: {
                    // Ink on the tint, not brand on it: brand text on its own
                    // 14% wash over the amber strip measured 3.4:1 (a11y audit).
                    Text(L10n.tr("sample.pair"))
                        .font(.khayt(12, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.ink)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 5)
                        .background(KhaytDesign.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(L10n.tr("sample.banner.line"))
            }
            .padding(.horizontal, KhaytDesign.pad)
            .background(KhaytDesign.attention.opacity(0.12))
        } else if !inSheet {
            SyncChip()
        } else if let moved = health.macMoved {
            moveStrip(moved)
        } else if settings.needsPairAgain {
            pairAgainStrip
        } else if !api.canWrite {
            // A viewer's cloud sign-in, no Mac: every screen says it reads only.
            ReadOnlyNote()
                .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        } else if health.state == .pairByNumber {
            // Item 67: past the Mac's date. Not a wrong PIN, and no "Not now".
            pairByNumberStrip(required: true)
        } else if health.state == .pinTooShort {
            strip(tint: KhaytDesign.attention, loud: true,
                  title: L10n.tr("connection.pin_too_short"), line: L10n.tr("pair.pin.too_short"),
                  action: true)
        } else if health.state == .unauthorized {
            strip(tint: KhaytDesign.attention, loud: true,
                  title: L10n.tr("connection.unauthorized"), line: L10n.tr("connection.banner.pin"),
                  action: true)
        } else {
            // Below the urgent strips (the PIN, the Mac moved, pair again),
            // and under the pending one rather than in its place (#2914 N3).
            VStack(spacing: 0) {
                switch (api.holdsBook, health.macInReach) {
                case (true, true):
                    if api.pendingCount > 0 {
                        strip(tint: api.macRefused == nil ? KhaytDesign.note : KhaytDesign.attention, loud: false,
                              title: pending, line: api.macRefused, action: false)
                    }
                case (true, false):
                    strip(tint: KhaytDesign.note, loud: false, title: asOf,
                          line: api.pendingCount > 0 ? pending : nil, action: true)
                case (false, true):
                    strip(tint: KhaytDesign.note, loud: false, title: L10n.tr("connection.live_only"),
                          line: nil, action: false)
                case (false, false):
                    strip(tint: KhaytDesign.late, loud: true,
                          title: L10n.tr("connection.unreachable"), line: L10n.tr("connection.banner.unreachable"),
                          action: true)
                }
                // Another shop's Mac, with this phone's last shop's edits unsent
                // (sync audit P1b): said, and nothing is sent.
                if api.otherShopEdits { OtherShopStrip() }
                // Item 12: edits handed to the owner (frames 339:3, 339:21, 339:40).
                if api.heldForAnotherMac > 0, !api.otherShopEdits {
                    anotherMacStrip
                } else if api.heldForOwnerCount > 0 {
                    strip(tint: KhaytDesign.note, loud: false,
                          title: L10n.count("import.waiting", api.heldForOwnerCount),
                          line: L10n.tr(api.heldWaitsForTheMac ? "import.waiting.unconfirmed" : "import.waiting.line"),
                          action: false)
                }
                // Item 48 option B: a phone still on the PIN, its Mac pairing by
                // number now. Offered once, never forced.
                if settings.offerPairByNumber { pairByNumberStrip(required: false) }
                if SyncInputs(pendingCount: api.pendingCount, waitingForTheMac: api.waitingForTheMac,
                              cloudNeedsComputer: api.cloudNeedsComputer).saysOpenAComputer {
                    strip(tint: KhaytDesign.attention, loud: false,
                          title: L10n.tr("cloud.needs_mac.title"), line: L10n.tr(api.cloudTooLarge ? "cloud.too_large" : "cloud.needs_mac"), action: false)
                }
                if api.waitingForTheMac > 0 {
                    strip(tint: KhaytDesign.note, loud: false,
                          title: L10n.count("cloud.waiting_for_mac", api.waitingForTheMac),
                          line: L10n.tr("cloud.waiting_for_mac.line"), action: false)
                }
                if let money = api.moneyNotKept { notKeptStrip(money) { api.dismissMoneyNotKept() } }
                if let refused = api.notSavedOnMac { notSavedStrip(refused) }
                if api.waitingForMacCheck > 0 {
                    strip(tint: KhaytDesign.note, loud: false,
                          title: L10n.count("expense.waiting_check", api.waitingForMacCheck),
                          line: L10n.tr("expense.waiting_check.line"), action: false)
                }
                if let decided = api.ownerDecided { notKeptStrip(decided) { api.ownerDecided = nil } }
                if let note = api.notKeptOnMac { notKeptStrip(note) { api.dismissNotKept() } }
                if let note = api.syncNotesRecoveredLine { notKeptStrip(note) { api.dismissSyncNotesRecovered() } }
                if api.savedNotShown { notKeptStrip(L10n.tr("route.saved_not_shown")) { api.savedNotShown = false } }
            }
        }
    }


    /// "Pair this phone again by number" (frame: iPhone file, Pair by number
    /// offer): this phone signs in with the owner PIN, sent on every request,
    /// and its Mac now pairs by number. Pairing by number gives it a key of
    /// its own; Not now hides this for good.
    ///
    /// Item 67: with the Mac's date ahead, the line says by when; `required`
    /// (the date has passed and the Mac refuses this phone until it pairs by
    /// number) says so, without Not now, and never as a wrong PIN.
    private func pairByNumberStrip(required: Bool) -> some View {
        HStack(spacing: 10) {
            Circle().fill(KhaytDesign.brand).frame(width: 7, height: 7)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(L10n.tr("pair.by_number.title"))
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.ink)
                Text(pairByNumberLine(required: required))
                    .font(.khayt(11, relativeTo: .caption2))
                    .foregroundStyle(KhaytDesign.textDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            VStack(spacing: 2) {
                // Presented by the tab view, not here: this strip goes as soon
                // as the phone has its key, mid-pairing, and a sheet hung on it
                // would go with it before Approved and the copy (review item 5).
                Button(L10n.tr("pair.by_number.button")) { afterSheet { health.pairingByNumber = true } }
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.onBrand)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 5)
                    .background(KhaytDesign.brand, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                    .tapTarget()
                if !required {
                    Button(L10n.tr("pair.by_number.later")) { settings.dismissPairByNumberOffer() }
                        .font(.khayt(11.5, .medium, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.textDim)
                        .tapTarget()
                }
            }
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(KhaytDesign.brand.opacity(0.08))
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    private func pairByNumberLine(required: Bool) -> String {
        if required { return L10n.tr("pair.by_number.required") }
        guard let date = settings.pairByDate, date > Date() else { return L10n.tr("pair.by_number.line") }
        let when = date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, calendar: OwnerViews.bookCalendar).locale(L10n.locale))
        return L10n.format("pair.by_number.by_date", when)
    }

    /// The Mac proved it no longer knows this phone, or it moved to an
    /// address that could not prove itself. No PIN is sent by itself: the
    /// person types it, in `PairAgainSheet`.
    private var pairAgainStrip: some View {
        HStack(spacing: 10) {
            Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 1) {
                Text(L10n.tr("pair.again.title"))
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.attention)
                Text(L10n.tr("pair.again.line"))
                    .font(.khayt(11, relativeTo: .caption2))
                    .foregroundStyle(KhaytDesign.textDim)
            }
            Spacer(minLength: 0)
            // Presented by the tab view: pairing again by number clears
            // `needsPairAgain` before Approved, and this strip with it.
            Button(L10n.tr("pair.again.button")) { afterSheet { health.pairingAgain = true } }
                .font(.khayt(12, .semibold, relativeTo: .caption))
                // onBrand: white on the light fill, dark ink on the dark one,
                // where white on #E0A73C read at about 2:1 (F9).
                .foregroundStyle(KhaytDesign.onBrand)
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(KhaytDesign.attention, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .tapTarget()
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(KhaytDesign.attention.opacity(0.14))
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    /// Edits the Mac's copy outranked (#2914 D3): the pull already showed the
    /// Mac's version, so this stays until it is read and dismissed rather than
    /// vanishing with the pending count on the same refresh.
    /// Also: saved on the Mac by a manager's route, its copy not pulled yet
    /// (#2975 read): said, so nobody sends it again.
    private func notKeptStrip(_ note: String, dismiss: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7)
                .accessibilityHidden(true)
            Text(note)
                .font(.khayt(11.5, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.textDim)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(L10n.tr("common.done"), action: dismiss)
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.brand)
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(KhaytDesign.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .tapTarget()
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(KhaytDesign.attention.opacity(0.14))
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    private var pending: String { L10n.count("sync.pending", api.pendingCount) }

    /// Expenses the Mac refused for good (#87): the short line, "Copy
    /// details" with every field of each record, and Done (frame 394:2).
    private func notSavedStrip(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            notKeptStrip(text) { api.notSavedOnMac = nil }
            if !api.notSavedDetails.isEmpty {
                Button(L10n.tr("expense.not_saved.copy")) { LocalPasteboard.copy(api.notSavedDetails) }
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.brand)
                    .padding(.horizontal, KhaytDesign.pad)
                    .padding(.bottom, 6)
                    .tapTarget()
            }
        }
        .background(KhaytDesign.attention.opacity(0.14))
    }

    /// Edits held for a Mac this phone is no longer paired with (frame 339:40):
    /// offered to this one's owner, never sent there unasked.
    private var anotherMacStrip: some View {
        HStack(spacing: 10) {
            Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(L10n.count("import.other_mac", api.heldForAnotherMac))
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.attention)
                Text(L10n.tr("import.other_mac.line"))
                    .font(.khayt(11, relativeTo: .caption2))
                    .foregroundStyle(KhaytDesign.textDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button(L10n.tr("import.send")) { Task { await api.sendHeldToThisMac() } }
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.brand)
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(KhaytDesign.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .tapTarget()
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(KhaytDesign.attention.opacity(0.14))
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    /// The paired Mac's name answers at a new address. Moving there asks the
    /// person for the PIN (no stored one is sent), so it waits for them — see `ConnectionHealth.followTheMac`.
    private func moveStrip(_ moved: MacAddress) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7)
                VStack(alignment: .leading, spacing: 1) {
                    Text(L10n.tr("connection.moved"))
                        .font(.khayt(12, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.attention)
                    Text(L10n.format("connection.moved.line", "\(moved.host):\(moved.port)"))
                        .font(.khayt(11, relativeTo: .caption2))
                        .foregroundStyle(KhaytDesign.textDim)
                }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(L10n.tr("connection.moved.not_now")) { health.declineMove() }
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.textDim)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 5)
                    .tapTarget()
                Button(L10n.tr("connection.moved.use")) { Task { await health.acceptMove() } }
                    .font(.khayt(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.onBrand)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 5)
                    .background(KhaytDesign.attention, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                    .tapTarget()
            }
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(KhaytDesign.attention.opacity(0.14))
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }

    private var asOf: String { L10n.format("connection.as_of", Self.asOfWhen(api.bookAsOf)) }

    /// When the book was copied: the time alone today, the date with it on
    /// any other day (UI review Dec 13: "as of 11:11 AM" on a copy from last
    /// week read as today's).
    nonisolated static func asOfWhen(_ date: Date?, now: Date = Date(), calendar: Calendar = L10n.calendar,
                                     locale: Locale = L10n.locale) -> String {
        guard let date else { return "—" }
        // In the calendar it was given (Gregorian): a style left to itself
        // writes the phone's own ("Jmd. II 26, 1448 AH").
        var style = Date.FormatStyle(date: .omitted, time: .shortened, calendar: calendar).locale(locale)
        style.timeZone = calendar.timeZone
        if !calendar.isDate(date, inSameDayAs: now) {
            style = Date.FormatStyle(date: .abbreviated, time: .shortened, calendar: calendar).locale(locale)
            style.timeZone = calendar.timeZone
        }
        return date.formatted(style)
    }

    private func strip(tint: Color, loud: Bool, title: String, line: String?, action: Bool) -> some View {
        HStack(spacing: 10) {
            if loud { Circle().fill(tint).frame(width: 7, height: 7) }
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.khayt(12, loud ? .semibold : .medium, relativeTo: .caption))
                    .foregroundStyle(loud ? tint : KhaytDesign.textDim)
                if let line {
                    Text(line)
                        .font(.khayt(11, relativeTo: .caption2))
                        .foregroundStyle(KhaytDesign.textDim)
                }
            }
            Spacer(minLength: 0)
            if action {
                Button(L10n.tr("connection.refresh")) {
                    Task { await health.refresh() }
                }
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .foregroundStyle(loud ? KhaytDesign.onBrand : KhaytDesign.brand)
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(loud ? tint : KhaytDesign.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .tapTarget()
            }
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 7)
        .background(loud ? tint.opacity(0.14) : KhaytDesign.sunk)
        .overlay(alignment: .bottom) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
    }
}

/// Another shop's Mac, with this phone's last shop's edits waiting (sync
/// audit P1b). When the books could not tell, "Same shop?" asks the owner,
/// with both shops' names, the paired Mac's and the counts, Cancel the
/// default (frame 395:2); when their ids differ, only Sign out lifts it.
struct OtherShopStrip: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @State private var asking = false
    @State private var unsent: Int?
    @State private var phoneShop = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 10) {
                Circle().fill(KhaytDesign.attention).frame(width: 7, height: 7).padding(.top, 5)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.tr("sync.other_shop_edits.title"))
                        .font(.khayt(12.5, .semibold, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.attention)
                    Text(L10n.tr("sync.other_shop_edits"))
                        .font(.khayt(11.5, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.textDim)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if api.otherShopMayConfirm {
                Button(L10n.tr("sameshop.action")) {
                    Task {
                        unsent = await api.unsentBeforeSignOut()
                        phoneShop = api.book.flatMap { try? $0.read() }.flatMap { KhaytAPIClient.shopName($0) }
                            ?? settings.shopLabel
                        asking = true
                    }
                }
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.brand)
                .padding(.leading, 17)
                .tapTarget()
            }
        }
        .padding(.horizontal, KhaytDesign.pad)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KhaytDesign.attention.opacity(0.14))
        .confirmationDialog(L10n.tr("sameshop.title"), isPresented: $asking, titleVisibility: .visible) {
            Button(L10n.tr("sameshop.confirm")) {
                api.confirmSameShop()
                if let book = api.book { Task { await api.refreshEverywhere(book) } }
            }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: {
            Text(Self.message(phoneShop: phoneShop, mac: settings.serviceName.isEmpty ? settings.shopLabel : settings.serviceName,
                              macShop: api.otherShopName, unsent: unsent, held: api.heldAtSignOut))
        }
    }

    static func message(phoneShop: String, mac: String, macShop: String, unsent: Int?, held: Int) -> String {
        var lines = [macShop.isEmpty ? L10n.format("sameshop.message.unknown", phoneShop, mac)
                                     : L10n.format("sameshop.message", phoneShop, mac, macShop)]
        if let unsent { lines.append(L10n.format("sameshop.counts", max(0, unsent - held), held)) }
        lines.append(L10n.tr("sameshop.other"))
        return lines.joined(separator: "\n\n")
    }
}

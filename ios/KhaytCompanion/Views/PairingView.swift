import SwiftUI
import UIKit

/// Pairing, as `design/ios-v2/` draws it: three steps, each one screen.
///
/// 1. **Which shop?** — the Macs announcing themselves on this Wi-Fi, each
///    saying whether it can hand over its book. Typing an address is a quiet
///    link at the bottom, for the shops discovery cannot serve.
/// 2. **The owner PIN** — for the shop just picked.
/// 3. **Copying the shop's book** — what landed, itemised, and what did not.
///    A Mac that does not serve the book skips this step: there is nothing to
///    itemise, and the phone is paired all the same.
struct PairingView: View {
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var api: KhaytAPIClient

    enum Step { case find, manual, code, approved, notPaired, pin, pull, copyFailed }
    /// Why pairing by number stopped (frame "Pair 3 · Denied or ran out").
    enum NotPaired: Equatable { case denied, expired, busy, refused, unreachable, otherMac }

    @State private var step: Step = .find
    /// Pairing again by number from the strip ("Pair this phone again by
    /// number"), over a phone that is already paired: starts on the number,
    /// and Cancel or the end hands back here instead of marking it paired.
    var onDone: (() -> Void)? = nil
    /// "Pair again" only: this Mac answered that it has no number route (an
    /// older desktop) and this pairing was never told it pairs by number.
    /// The sheet then offers the PIN form; nil keeps the refusal.
    /// Returns whether it took over (true: the sheet shows its PIN form);
    /// false keeps the refusal.
    var onNoNumberRoute: (() async -> Bool)? = nil
    /// The Mac answered the PIN with "pairs by number only" (410): said on
    /// the number step, and the PIN is not offered for this Mac again.
    @State private var pinRetired = false
    @StateObject private var browser = ShopBrowser()
    @State private var resolving: String?
    @State private var showCloudSignIn = false
    @State private var isConnecting = false
    @State private var pinRefused = false
    @State private var pinTooShort = false
    @State private var failure: String?
    @State private var summary: PairingSummary?
    /// Why the first copy of the book failed (UI review P2): said, with Try again.
    @State private var copyFailure: String?
    @State private var sampleFailure: String?
    /// The shop still on this phone (584:2), once it is counted.
    @State private var leftShop: LeftShop?
    @State private var askingRemove = false
    @FocusState private var pinFocused: Bool
    /// Pairing by number (C1): the offer the Mac made and this phone checked.
    @State private var ticket: KhaytAPIClient.CodePairTicket?
    @State private var notPaired: NotPaired = .expired
    /// The Mac has no pairing by number (404/405/pairing-upgrade): the PIN
    /// step says so, and pairs as the owner, as before (D-P1).
    @State private var olderMac = false
    /// Each attempt, so an old attempt's poll can never finish a new one.
    @State private var attempt = 0
    /// Whether this screen is still up, read by a cancel that comes back
    /// after it went away (a reference, so the answer sees the truth).
    @State private var presence = Presence()
    final class Presence { var shown = false }

    var body: some View {
        ZStack {
            KhaytDesign.ground.ignoresSafeArea()
            Group {
                switch step {
                case .find: findStep
                case .manual: manualStep
                case .code: codeStep
                case .approved: approvedStep
                case .notPaired: notPairedStep
                case .pin: pinStep
                case .pull: pullStep
                case .copyFailed: copyFailedStep
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 48)
            .padding(.bottom, 24)
        }
        .animation(.easeInOut(duration: 0.2), value: step)
        .sheet(isPresented: $showCloudSignIn) { CloudSignInSheet() }
        .onAppear { presence.shown = true }
        .onDisappear { presence.shown = false; giveUpTheNumber() }
        // Approved on the Mac, then the app was closed before Continue: the
        // enrolment is live, so pick up at the approved screen, not Find.
        .onAppear {
            if settings.pairedByCode, settings.device != nil, !settings.isPaired { step = .approved }
            if onDone != nil, step == .find { goToCode() }
        }
        #if DEBUG
        // `-KhaytPairStep pin`: open on the PIN step, for a screenshot.
        .onAppear {
            if UserDefaults.standard.string(forKey: "KhaytPairStep") == "pin" {
                if settings.host.isEmpty { settings.host = "192.168.1.42" }
                step = .pin
            }
            // `-KhaytPairStep code|approved|denied|older`: the pairing-by-number
            // screens with sample data, for comparing against the frames.
            // `copied`: the book copied and the phone paired (help article).
            if let shot = PairShot(rawValue: UserDefaults.standard.string(forKey: "KhaytPairStep") ?? "") {
                if settings.host.isEmpty { settings.host = "192.168.1.42" }
                shot.apply(step: &step, notPaired: &notPaired, olderMac: &olderMac, sample: &sampleCheck,
                           role: &sampleRole)
                // `retired`: the Mac answered the PIN with "pairs by number only".
                if shot == .retired { pinRetired = true; settings.markPairsByNumberOnly() }
                if shot == .copied { summary = PairShot.copiedSummary }
                if shot == .copyFailed { copyFailure = L10n.tr("pair.not.unreachable.title") }
            }
        }
        #endif
        // Signing in to the cloud IS setting up: the phone takes the shop from
        // there and can pair with the Mac later, from Settings.
        .onChange(of: api.cloud) { _, session in
            if session != nil { settings.isPaired = true }
        }
    }

    // MARK: - 1. Which shop?

    private var findStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image("KhaytMark")
                .resizable().scaledToFit()
                .frame(width: 52, height: 52)
                .clipShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous))
                .padding(.bottom, 20)
                .accessibilityHidden(true)
            title(L10n.tr("pair.find.title"))
            lead(L10n.tr("pair.find.body"))
            if let leftShop {
                leftShopCard(leftShop).padding(.top, 14)
            } else if let gone = settings.removedShop {
                // Once: leaving this step, or pairing, is having read it.
                V2Note(text: LeftShop.removedByItself(gone), tone: KhaytDesign.attention)
                    .padding(.top, 14)
                    .onDisappear { settings.removedShop = nil }
            } else if settings.signedOutByMac {
                V2Note(text: L10n.tr("pair.signed_out"), tone: KhaytDesign.attention)
                    .padding(.top, 14)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 9) {
                    searchingRow
                    shopList
                }
            }
            .scrollIndicators(.hidden)
            .padding(.top, 22)

            quietLink(L10n.tr("pair.manual")) { step = .manual }
            foot(L10n.tr("pair.manual.why"))
            quietLink(L10n.tr("pair.use_cloud")) { showCloudSignIn = true }
                .padding(.top, 10)
            foot(L10n.tr("pair.use_cloud.footer"))
            quietLink(L10n.tr("pair.sample")) {
                Task {
                    do { try await api.openSampleShopIfNothingUnsent() } catch { sampleFailure = ErrorWords.say(error) }
                }
            }
            .padding(.top, 10)
            foot(sampleFailure ?? L10n.tr("pair.sample.footer"))
        }
        // Scoped to this step: browsing holds a network assertion, and there
        // is no reason to hold it while somebody types a PIN.
        .task { leftShop = await countLeftShop() }
        .onAppear { browser.start() }
        .onDisappear { browser.stop() }
    }

    // MARK: The shop still on this phone (584:2)

    private func countLeftShop() async -> LeftShop? {
        guard onDone == nil, api.holdsLeftShop else { return nil }
        return await LeftShop.count(api, signedOut: settings.signedOutByMac)
    }

    private func leftShopCard(_ shop: LeftShop) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(shop.title)
                .font(.khayt(15, .semibold, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.ink)
            Text(shop.body)
                .font(.khayt(13.5, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.ink)
            removeLink(shop).padding(.top, 6)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 18).padding(.top, 18).padding(.bottom, 6)
        .khaytCardChrome()
    }

    private func removeLink(_ shop: LeftShop) -> some View {
        Button { askingRemove = true } label: {
            Text(shop.remove)
                .font(.khayt(15, .semibold, relativeTo: .body))
                .foregroundStyle(KhaytDesign.late)
                .multilineTextAlignment(.leading)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isConnecting)
        .confirmationDialog(shop.ask, isPresented: $askingRemove, titleVisibility: .visible) {
            Button(shop.confirm, role: .destructive) { Task { await removeLeftShop() } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: {
            Text(shop.warning)
        }
    }

    private func removeLeftShop() async {
        if step == .copyFailed {
            // Paired with the new shop's Mac already: its book takes the place.
            isConnecting = true
            defer { isConnecting = false }
            await copyTheBook(replacingLastShop: true)
        } else {
            api.unpair()
            leftShop = nil
        }
    }

    private var searchingRow: some View {
        HStack(spacing: 9) {
            if browser.isSearching {
                ProgressView().controlSize(.mini).tint(KhaytDesign.brand)
            }
            eyebrow(L10n.tr("pair.searching"))
        }
        .padding(.bottom, 2)
    }

    @ViewBuilder
    private var shopList: some View {
        if let failure = browser.failure {
            // Said as what it usually is. "No shops found" for a refused
            // permission sends somebody to reboot a router that is fine.
            VStack(alignment: .leading, spacing: 4) {
                Text(L10n.tr("pair.browse.failed"))
                    .font(.khayt(14, .medium, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.ink)
                Text(failure).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                Text(L10n.tr("pair.browse.permission")).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
            }
        } else if browser.shops.isEmpty {
            Text(L10n.tr(browser.isSearching ? "pair.browse.looking" : "pair.browse.none"))
                .font(.khayt(13, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.note)
        } else {
            ForEach(browser.shops) { shop in
                Button { Task { await choose(shop) } } label: { shopCard(shop) }
                    .buttonStyle(.plain)
                    .disabled(resolving != nil)
            }
        }
    }

    /// A shop that can hand over its book earns the green rail: it is the one
    /// the phone can keep working with away from the desk.
    private func shopCard(_ shop: ShopBrowser.Shop) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.name)
                    .font(.khayt(16, .medium, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                    .lineLimit(1)
                Text(L10n.tr(shop.servesBook ? "pair.shop.offline" : "pair.shop.needs_mac"))
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(shop.servesBook ? KhaytDesign.done : KhaytDesign.note)
            }
            Spacer(minLength: 8)
            if resolving == shop.id {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: "chevron.forward")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(KhaytDesign.note)
            }
        }
        .padding(.vertical, 15).padding(.leading, 18).padding(.trailing, 16)
        .frame(minHeight: 64)
        .background(KhaytDesign.surface)
        .overlay(alignment: .leading) {
            if shop.servesBook { Rectangle().fill(KhaytDesign.done).frame(width: 3) }
        }
        .khaytCardChrome(clips: true)
    }

    private func choose(_ shop: ShopBrowser.Shop) async {
        resolving = shop.id
        defer { resolving = nil }
        guard let found = await browser.resolve(shop) else {
            // Discovery said it was there and the connection disagreed — a Mac
            // that went to sleep between the two, most likely. The typed
            // address is the way on, rather than a list that does not respond.
            step = .manual
            return
        }
        settings.host = found.host
        settings.port = Int(found.port)
        settings.shopLabel = shop.name
        settings.serviceName = shop.id
        settings.newPairingTarget()
        goToCode()
    }

    // MARK: - 1b. The Mac's address

    // ── THE TYPED ADDRESS STAYS ──────────────────────────────────────────
    //
    // Not as a fallback for when discovery is flaky, but because there are
    // shops it cannot serve at all: the Electron desktop does not advertise
    // itself, and a network with Bonjour blocked between its wireless and wired
    // sides is common in buildings wired by somebody else.
    @State private var portText = ""

    private var manualStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.manual.title"))
            lead(L10n.tr("pair.manual.body"))
                .padding(.bottom, 22)
            fieldLabel(L10n.tr("pair.manual.host"))
            // An address or a name: `192.168.1.42` or `studio-mac.local`.
            TextField("192.168.1.42", text: $settings.host)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .modifier(BigField())
            fieldLabel(L10n.tr("pair.manual.port")).padding(.top, 14)
            TextField("3219", text: $portText)
                .keyboardType(.numberPad)
                .modifier(BigField())
                .onAppear { portText = String(settings.port) }
                .onChange(of: portText) { _, v in if let p = PhoneCalculator.wholeNumber(v), (1...65535).contains(p) { settings.port = p } }
            Spacer(minLength: 18)
            primary(L10n.tr("pair.continue"), disabled: !settings.isConfigured) {
                if settings.shopLabel.trimmingCharacters(in: .whitespaces).isEmpty {
                    settings.shopLabel = settings.host
                }
                settings.serviceName = ""
                settings.newPairingTarget()
                goToCode()
            }
            secondary(L10n.tr("pair.back")) { step = .find }
        }
    }

    // MARK: - 2. Pairing by a number the Mac approves (C1, frames 254:3/17/31)

    // ── THE NUMBER IS THE CHECK, NOT A SECRET ──────────────────────────────
    //
    // The phone shows the six digits only once the Mac's signed offer checks
    // out against this phone's own commitment (`CodePairing.accept`); the Mac
    // shows the same six from the same inputs. A person approving on the Mac
    // compares them, so something else on the Wi-Fi asking at the same moment
    // is told apart. Nothing typed, no PIN kept; the Mac gives the role.

    private func goToCode() {
        attempt += 1
        ticket = nil
        olderMac = false
        failure = nil
        step = .code
        let mine = attempt
        Task { await startCode(mine) }
    }

    private func startCode(_ mine: Int) async {
        let started = await api.startCodePairing(name: settings.nameToSend)
        guard mine == attempt, step == .code else {
            // Cancelled (or left) while the Mac was being asked: it has
            // already put this number up, so give it up there too.
            if case .number(let late) = started { Task { _ = await api.cancelCodePairing(late) } }
            return
        }
        switch started {
        case .number(let t): ticket = t
        case .unsupported:
            // A phone that has paired with this Mac by number does not fall
            // back to the PIN because something answered "no such route":
            // that is how a host on the Wi-Fi would ask for the owner PIN.
            if settings.pairedByCode, settings.macIdentityKey != nil { return stop(.refused) }
            // Nor a pairing whose Mac has answered the route, or said it
            // pairs by number only (item 48 option B) — nor pairing again
            // from the strip or a sheet, which never turns to the PIN: going
            // to the PIN step would let a paired phone's PIN and key go.
            if !settings.pairsByNumberOnly, let onNoNumberRoute {
                if await onNoNumberRoute() { return }
                return stop(.refused)
            }
            if settings.pairsByNumberOnly || onDone != nil { return stop(.refused) }
            // FOLLOW-UP, due Jan 4 2027 (two weekly releases after the Mac and
            // desktop switch-on ship): remove this fallback. A Mac never seen
            // before can still answer 404 here and be sent the PIN (accepted
            // limit, review of #3104 item 6).
            olderMac = true; goToPin()
        case .closed: stop(.expired)
        case .busy: stop(.busy)
        case .refused: stop(.refused)
        case .otherMac: stop(.otherMac)
        case .unreachable: stop(.unreachable)
        }
    }

    /// Paired: the board, or back to whoever opened this to pair again.
    private func finished() {
        settings.isPaired = true
        onDone?()
    }

    private func stop(_ why: NotPaired) {
        ticket = nil
        notPaired = why
        step = .notPaired
        CompanionHaptics.warning()
    }

    /// Asks the Mac every two seconds while the number is on screen. A poll
    /// that does not get through is asked again; the Mac's own window decides
    /// when the number runs out.
    private func waitForTheMac(_ t: KhaytAPIClient.CodePairTicket, _ mine: Int) async {
        while !Task.isCancelled, mine == attempt, step == .code {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, mine == attempt, step == .code else { return }
            let state = await api.pollCodePairing(t)
            // Cancel, Start again or the PIN may have been chosen while the
            // Mac was asked: their choice stands, not this answer.
            guard !Task.isCancelled, mine == attempt, step == .code else { return }
            switch state {
            case .waiting, .unreachable: continue
            case .denied: return stop(.denied)
            case .expired, .unknown: return stop(.expired)
            case .approved:
                let done = await api.finishCodePairing(t, markPaired: false) {
                    !Task.isCancelled && mine == attempt && step == .code
                }
                guard !Task.isCancelled, mine == attempt, step == .code else { return }
                if done {
                    CompanionHaptics.success()
                    ticket = nil            // used: leaving the number now cancels nothing
                    step = .approved
                } else {
                    stop(.refused)
                }
                return
            }
        }
    }

    // ── GIVING THE NUMBER UP (#2631) ───────────────────────────────────────
    //
    // Cancel, Use the PIN or the screen going away tells the Mac, so it stops
    // showing a number nobody is looking at. The ticket is taken and the
    // attempt moved on first, so the poll and a second call find nothing.
    //
    // If the Mac had ALREADY approved (409 "approved"), that approval stands
    // on the Mac. The phone finishes it only when the person has not moved on
    // (`mayFinishAfterCancel`): never over the PIN step, a PIN pairing in
    // progress or a newer attempt, whose choice is theirs (review of #2635).
    // And it never marks the phone paired by itself: the approved screen's
    // Continue does, now or at the next open (`onAppear` above), so a person
    // always sees which Mac and which role before the phone uses it.
    private func giveUpTheNumber() {
        // A number still being asked for (no ticket yet, still on the number
        // step) is moved on too, so its late answer is given up in startCode.
        // Not when the step already changed: that is this same give-up's
        // second call (the button, then the step's onDisappear).
        guard ticket != nil || step == .code else { return }
        attempt += 1
        guard let t = ticket else { return }
        ticket = nil
        let mine = attempt
        let presence = presence
        Task { @MainActor in
            guard await api.cancelCodePairing(t) == .approved else { return }
            let wanted = {
                Self.mayFinishAfterCancel(stale: mine != attempt, step: step, connecting: isConnecting,
                                          shown: presence.shown)
            }
            guard wanted() else { return }
            let done = await api.finishCodePairing(t, markPaired: false, stillWanted: wanted)
            if done, wanted(), presence.shown {
                CompanionHaptics.success()
                step = .approved
            }
        }
    }

    /// A cancel came back "approved": may the phone take that approval?
    /// Only when nothing newer has started (`stale`) and the person is not
    /// pairing another way: back on Find (Cancel) or off this screen. Not on
    /// the PIN step, not while a PIN pairing runs, not on a new number.
    nonisolated static func mayFinishAfterCancel(stale: Bool, step: Step, connecting: Bool, shown: Bool) -> Bool {
        guard !stale, !connecting else { return false }
        return !shown || step == .find
    }

    /// "481 207": the check number in two groups, as the Mac shows it.
    nonisolated static func grouped(_ check: String) -> String {
        guard check.count == 6 else { return check }
        return String(check.prefix(3)) + " " + String(check.suffix(3))
    }

    #if DEBUG
    @State private var sampleCheck: String?
    @State private var sampleRole: String?
    #else
    private var sampleCheck: String? { nil }
    private var sampleRole: String? { nil }
    #endif

    private var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    private var codeStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.code.title"))
            lead(L10n.tr("pair.code.body"))
                .padding(.bottom, pinRetired ? 12 : 22)
            if pinRetired {
                V2Note(text: L10n.tr("pair.retired"), tone: KhaytDesign.attention)
                    .padding(.bottom, 16)
            }
            VStack(spacing: 10) {
                if let check = ticket?.check ?? sampleCheck {
                    Text(Self.grouped(check))
                        .font(.khayt(44, .bold, relativeTo: .largeTitle))
                        .monospacedDigit()
                        .environment(\.locale, Locale(identifier: "en_US_POSIX"))
                        .foregroundStyle(KhaytDesign.ink)
                        .accessibilityLabel(check.map { String($0) }.joined(separator: " "))
                } else {
                    ProgressView().frame(height: 52)
                }
                Text(L10n.format("pair.code.device", settings.nameToSend, appVersion))
                    .font(.khaytMono(11.5))
                    .foregroundStyle(KhaytDesign.note)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
            .khaytCardChrome()
            HStack(spacing: 8) {
                Circle().fill(KhaytDesign.brand).frame(width: 7, height: 7)
                Text(L10n.tr(ticket == nil && sampleCheck == nil ? "pair.code.starting" : "pair.code.waiting"))
                    .font(.khayt(13.5, .medium, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.ink)
            }
            .padding(.top, 16)
            foot(L10n.tr("pair.code.foot")).padding(.top, 8)
            Spacer(minLength: 18)
            if !settings.pairsByNumberOnly, onDone == nil {
                centredLink(L10n.tr("pair.code.use_pin")) { giveUpTheNumber(); olderMac = false; goToPin() }
            }
            tonal(L10n.tr("pair.code.cancel")) {
                giveUpTheNumber()
                if let onDone { onDone() } else { step = .find }
            }
        }
        .task(id: ticket?.offer.pairId) {
            if let t = ticket { await waitForTheMac(t, attempt) }
        }
        // The number step going away for any other reason (the pairing
        // screen itself closing) gives it up too. Backgrounding or quitting
        // the app sends nothing: the Mac's window runs the number out.
        .onDisappear { giveUpTheNumber() }
    }

    private var role: String { sampleRole ?? settings.effectiveRole }

    private var approvedStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.approved.title"))
            lead(L10n.tr("pair.approved.body"))
                .padding(.bottom, 16)
            VStack(alignment: .leading, spacing: 8) {
                Text(L10n.tr("role.\(role)"))
                    .font(.khayt(19, .semibold, relativeTo: .title3))
                    .foregroundStyle(KhaytDesign.ink)
                    .padding(.bottom, 2)
                ForEach(L10n.tr("role.\(role).can").components(separatedBy: "\n"), id: \.self) { line in
                    Text("· " + line)
                        .font(.khayt(13.5, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .khaytCardChrome()
            foot(L10n.tr("pair.approved.foot")).padding(.top, 12)
            Spacer(minLength: 18)
            primary(L10n.tr("pair.approved.continue"), busy: isConnecting) {
                Task { await afterApproval() }
            }
        }
    }

    /// A manager or owner phone takes the book now, as the PIN flow does; a
    /// floor phone keeps none (D-P6 a) and goes straight in.
    private func afterApproval() async {
        guard settings.mayHoldBook else { return finished() }
        isConnecting = true
        defer { isConnecting = false }
        await copyTheBook()
    }

    /// The first copy of the book, after pairing. A failure is said, with Try
    /// again, and only "Continue without it" opens the app (UI review P2: it
    /// used to open an empty app as if all went well). A computer that serves
    /// no book (the Electron desktop) and a floor phone are not failures.
    private func copyTheBook(replacingLastShop: Bool = false) async {
        do {
            let book = try CompanionBook.inSharedContainer()
            _ = try await api.pullBook(into: book, replacingLastShop: replacingLastShop)
            summary = await api.fetchPairingSummary()
        } catch {
            summary = nil
            if let why = Self.copyFailureReason(error) {
                leftShop = api.otherShopEdits ? await LeftShop.count(api, signedOut: false) : nil
                copyFailure = leftShop.map { $0.copyFailure(why) } ?? why
                step = .copyFailed
                CompanionHaptics.warning()
                return
            }
        }
        if summary != nil { step = .pull } else { finished() }
    }

    /// What to say when the first copy failed, or nil when it is not a
    /// failure: no book is served here, or this phone keeps none.
    nonisolated static func copyFailureReason(_ error: Error) -> String? {
        if error is KhaytAPIClient.BookNotServed { return nil }
        if case KhaytAPIError.notConfigured = error { return nil }
        return ErrorWords.say(error)
    }

    private var copyFailedStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.copy_failed.title"))
                .padding(.bottom, 18)
            VStack(alignment: .leading, spacing: 6) {
                Text(copyFailure ?? "")
                    .font(.khayt(15, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.late)
                    .fixedSize(horizontal: false, vertical: true)
                Text(L10n.tr("pair.copy_failed.body"))
                    .font(.khayt(13.5, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .khaytCardChrome()
            Spacer(minLength: 18)
            primary(L10n.tr("pair.copy_failed.retry"), busy: isConnecting) {
                Task {
                    isConnecting = true
                    defer { isConnecting = false }
                    await copyTheBook()
                }
            }
            centredLink(L10n.tr("pair.copy_failed.continue")) { finished() }
                .padding(.top, 8)
            // The last shop's changes wait here, and this Mac keeps another
            // shop: they are never sent to it. Removing them asks first.
            if api.otherShopEdits, let leftShop {
                removeLink(leftShop).frame(maxWidth: .infinity)
            }
        }
    }

    private var notPairedStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.not.title"))
                .padding(.bottom, 18)
            VStack(alignment: .leading, spacing: 6) {
                Text(L10n.tr("pair.not.\(Self.key(notPaired)).title"))
                    .font(.khayt(15, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(notPaired == .denied || notPaired == .refused || notPaired == .otherMac
                                     ? KhaytDesign.late : KhaytDesign.ink)
                Text(L10n.tr("pair.not.\(Self.key(notPaired)).body"))
                    .font(.khayt(13.5, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .khaytCardChrome()
            Spacer(minLength: 18)
            primary(L10n.tr("pair.not.again")) { goToCode() }
            // A way back on every variant (UI review P1): a mistyped address or
            // the wrong Mac on a number-only Mac used to leave no route but
            // killing the app. Pairing again from the strip hands back instead.
            if let onDone {
                centredLink(L10n.tr("common.cancel")) { onDone() }
                    .padding(.top, 8)
            } else {
                centredLink(L10n.tr("pair.not.choose_mac")) { ticket = nil; failure = nil; step = .find }
                    .padding(.top, 8)
            }
            if !settings.pairsByNumberOnly, onDone == nil {
                centredLink(L10n.tr("pair.code.use_pin")) { olderMac = false; goToPin() }
                    .padding(.top, 4)
            }
        }
    }

    nonisolated static func key(_ why: NotPaired) -> String {
        switch why {
        case .denied: return "denied"
        case .expired: return "expired"
        case .busy: return "busy"
        case .refused: return "refused"
        case .unreachable: return "unreachable"
        case .otherMac: return "other_mac"
        }
    }

    // MARK: - 2b. The owner PIN

    private func goToPin() {
        settings.pin = ""
        pinRefused = false
        pinTooShort = false
        failure = nil
        step = .pin
    }

    private var pinStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            eyebrow(settings.shopLabel.isEmpty ? settings.host : settings.shopLabel)
                .padding(.bottom, 10)
            title(L10n.tr(olderMac ? "pair.older.title" : "pair.pin.title"))
            lead(L10n.tr(olderMac ? "pair.older.body" : "pair.pin.body"))
                .padding(.bottom, 22)
            SecureField("••••••••", text: $settings.pin)
                .pinEntry()
                .focused($pinFocused)
                .font(.khayt(26, .semibold, relativeTo: .title))
                .khaytTracking(8)
                .padding(.horizontal, 18)
                .frame(minHeight: 64)
                .background(KhaytDesign.surface, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl)
                    .strokeBorder(pinRefused ? KhaytDesign.late : KhaytDesign.hairline, lineWidth: 1))
                .onChange(of: settings.pin) { _, _ in pinRefused = false; pinTooShort = false; failure = nil }
                .onAppear { pinFocused = true }
            if pinTooShort {
                Text(L10n.tr("pair.pin.too_short"))
                    .font(.khayt(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.attention)
                    .padding(.top, 10)
            } else if pinRefused {
                Text(L10n.tr("pair.pin.wrong"))
                    .font(.khayt(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.late)
                    .padding(.top, 10)
            } else if let failure {
                Text(failure)
                    .font(.khayt(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.late)
                    .padding(.top, 10)
            }
            foot(L10n.tr(olderMac ? "pair.older.foot" : "pair.pin.foot")).padding(.top, 10)
            if !olderMac {
                fieldLabel(L10n.tr("pair.phone_name")).padding(.top, 18)
                TextField(ConnectionSettings.defaultPhoneName, text: $settings.phoneName)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .modifier(BigField())
                foot(L10n.tr("pair.phone_name.foot"))
            }
            Spacer(minLength: 18)
            primary(L10n.tr(olderMac ? "pair.older.pair" : "pair.connect"), busy: isConnecting,
                    disabled: settings.pin.trimmingCharacters(in: .whitespacesAndNewlines).count < 8 || isConnecting) {
                Task { await connect() }
            }
            secondary(L10n.tr("pair.back")) { step = .find }
        }
    }

    private func connect() async {
        isConnecting = true
        defer { isConnecting = false }
        do {
            _ = try await api.validatePairing()
        } catch KhaytAPIError.unauthorized {
            pinRefused = true
            CompanionHaptics.warning()
            return
        } catch KhaytAPIError.pinTooShort {
            pinTooShort = true
            CompanionHaptics.warning()
            return
        } catch {
            failure = ErrorWords.say(error)
            CompanionHaptics.warning()
            return
        }
        // The owner PIN pairs as the owner: a number pairing left over from
        // before must not make this a floor phone. Only once the PIN is
        // ACCEPTED (#3035 review): a wrong one used to clear the number
        // pairing and leave its role, which then read as "no Mac".
        settings.pairedByCode = false
        settings.deviceRole = nil
        // A Mac just paired: nothing is sent to it before a pull has shown
        // whose book it keeps (sync audit P1b).
        settings.pullBeforeSend = true

        // ── ENROL NOW, WHILE THE MAC'S PAIRING WINDOW IS OPEN ────────────
        //
        // The native Mac takes a new phone only while its owner has clicked
        // "Pair a phone"; a phone paired outside that window would run on the
        // PIN alone, sent on every request. So enrol here, and say what to do
        // when the window is shut. A Mac or desktop without the route (404)
        // or a failed try is not fatal: the phone enrols later by itself.
        // Enrolled, the phone lets the typed PIN go: its requests are signed.
        let result = await api.enrolWithTypedPin(name: settings.nameToSend)
        // The Mac pairs by number only: the PIN is let go, and the number is
        // asked for instead. Never the PIN again for this Mac.
        if result == .retired {
            settings.pin = ""
            pinRetired = true
            CompanionHaptics.warning()
            goToCode()
            return
        }
        if result == .closed || result == .locked {
            failure = L10n.tr(result == .closed ? "pair.window_closed" : "pair.window_locked")
            CompanionHaptics.warning()
            return
        }

        // ── AND THEN ASK FOR THE BOOK, BUT DO NOT INSIST ─────────────────
        //
        // Pairing has succeeded by this line. The book is what lets this phone
        // keep working away from the Mac, so it is taken at the one moment the
        // shop is certainly on the same Wi-Fi with the PIN just typed. It must
        // NOT be able to fail the pairing: the Electron desktop does not serve
        // `/api/store`, and a phone that refused to pair with the app the shop
        // actually runs would be worse than one that cannot work offline.
        CompanionHaptics.success()
        await copyTheBook()
    }

    // MARK: - 3. Copying the shop's book

    private var pullStep: some View {
        VStack(alignment: .leading, spacing: 0) {
            title(L10n.tr("pair.pull.title"))
            lead(L10n.tr("pair.pull.body"))
                .padding(.bottom, 22)
            if let summary {
                VStack(spacing: 0) {
                    pullRow(L10n.tr("pair.pull.settings"), value: "—", valueSymbol: summary.settings ? "checkmark" : nil,
                            tone: summary.settings ? KhaytDesign.done : KhaytDesign.note)
                    pullRow(L10n.tr("pair.pull.open_orders"), value: summary.openOrders.formatted(.number.locale(L10n.locale)))
                    pullRow(L10n.tr("pair.pull.newest_finished"), value: summary.newestFinished.formatted(.number.locale(L10n.locale)),
                            tone: summary.finishedWindowed ? KhaytDesign.attention : KhaytDesign.ink)
                    pullRow(L10n.tr("tab.clients"), value: summary.clients.formatted(.number.locale(L10n.locale)))
                    pullRow(L10n.tr("tab.inventory"), value: summary.inventory.formatted(.number.locale(L10n.locale)))
                    pullRow(L10n.tr("tab.machines"), value: summary.machines.formatted(.number.locale(L10n.locale)), last: true)
                }
                .background(KhaytDesign.surface)
                .khaytCardChrome(clips: true)
                if summary.omittedAnything {
                    foot(L10n.tr("pair.pull.foot")).padding(.top, 12)
                }
            }
            Spacer(minLength: 18)
            primary(L10n.tr("pair.finish")) { finished() }
        }
    }

    /// `valueSymbol` draws the value as an SF Symbol (C2: no characters
    /// standing in for icons), read as `value`'s place by VoiceOver.
    private func pullRow(_ label: String, value: String, valueSymbol: String? = nil, tone: Color = KhaytDesign.ink,
                         last: Bool = false) -> some View {
        HStack(spacing: 11) {
            Image(systemName: "checkmark")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(KhaytDesign.done)
                .frame(width: 22, height: 22)
                .background(KhaytDesign.done.opacity(0.14), in: Circle())
            Text(label)
                .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.ink)
            Spacer(minLength: 8)
            if let valueSymbol {
                Image(systemName: valueSymbol)
                    .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                    .foregroundStyle(tone)
                    .accessibilityLabel(L10n.tr("common.done"))
            } else {
                Text(value)
                    .font(.khayt(14.5, .semibold, relativeTo: .subheadline).monospacedDigit())
                    .foregroundStyle(tone)
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 13)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - Pieces

    private func title(_ text: String) -> some View {
        Text(text)
            .font(.khayt(28, .semibold, relativeTo: .largeTitle))
            .tracking(-0.5)
            .foregroundStyle(KhaytDesign.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    private func lead(_ text: String) -> some View {
        Text(text)
            .font(.khayt(14.5, relativeTo: .subheadline))
            .foregroundStyle(KhaytDesign.note)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 9)
    }

    private func foot(_ text: String) -> some View {
        Text(text)
            .font(.khayt(12, relativeTo: .caption))
            .foregroundStyle(KhaytDesign.note)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 6)
            .padding(.horizontal, 2)
    }

    private func eyebrow(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.khayt(10.5, .bold, relativeTo: .caption2))
            .khaytTracking(1.05)
            .foregroundStyle(KhaytDesign.note)
    }

    private func fieldLabel(_ text: String) -> some View {
        eyebrow(text).padding(.bottom, 7)
    }

    private func quietLink(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(text).font(.khayt(15, .medium, relativeTo: .body))
                Spacer()
                Image(systemName: "chevron.forward").font(.system(size: 13, weight: .semibold))
            }
            .foregroundStyle(KhaytDesign.note)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func primary(_ text: String, busy: Bool = false, disabled: Bool = false,
                         action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Group {
                if busy { ProgressView().tint(KhaytDesign.onBrand) } else { Text(text) }
            }
            .font(.khayt(17, .semibold, relativeTo: .headline))
            .foregroundStyle(KhaytDesign.onBrand)
            .frame(maxWidth: .infinity, minHeight: 58)
            .background(KhaytDesign.brand.opacity(disabled && !busy ? 0.45 : 1), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
    }

    /// A centred text link in the brand colour ("Use the owner PIN instead").
    private func centredLink(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text)
                .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.brand)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The frame's light-filled button (Cancel while waiting for the Mac).
    private func tonal(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text)
                .font(.khayt(17, .semibold, relativeTo: .headline))
                .foregroundStyle(KhaytDesign.brand)
                .frame(maxWidth: .infinity, minHeight: 58)
                .background(KhaytDesign.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
        .buttonStyle(.plain)
        .padding(.top, 6)
    }

    private func secondary(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text)
                .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
                .frame(maxWidth: .infinity, minHeight: 48)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, 8)
    }
}

/// The pairing-by-number screens with sample data (`-KhaytPairStep …`),
/// DEBUG only, for comparing the built screens with the signed-off frames.
enum PairShot: String {
    case code, approved, viewer, denied, expired, busy, older, retired, copied, copyFailed = "copy-failed"

    /// What a shop with a history copies: the newest finished jobs only.
    static let copiedSummary = PairingSummary(settings: true, openOrders: 12, newestFinished: 50, finishedWindowed: true,
                                              clients: 38, inventory: 24, machines: 4, omittedAnything: true)

    func apply(step: inout PairingView.Step, notPaired: inout PairingView.NotPaired, olderMac: inout Bool,
               sample: inout String?, role: inout String?) {
        switch self {
        case .code, .retired: step = .code; sample = "481207"
        case .approved: step = .approved; role = "operator"
        case .viewer: step = .approved; role = "viewer"
        case .denied: step = .notPaired; notPaired = .denied
        case .expired: step = .notPaired; notPaired = .expired
        case .busy: step = .notPaired; notPaired = .busy
        case .older: step = .pin; olderMac = true
        case .copied: step = .pull
        case .copyFailed: step = .copyFailed
        }
    }
}

/// The design's 56pt input: surface fill, hairline border, a large value.
private struct BigField: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.khayt(17, .medium, relativeTo: .body))
            .foregroundStyle(KhaytDesign.ink)
            .padding(.horizontal, 16)
            .frame(minHeight: 56)
            .khaytCardChrome()
    }
}

/// What the pairing screen says of a shop still on this phone, and what
/// removing it deletes. `unsent` nil: it could not be counted, which is said
/// and is never "nothing".
struct LeftShop: Equatable {
    var name: String?
    var unsent: Int?
    var signedOutByMac: Bool
    /// Lost payments and refunds still listed (`KhaytAPIClient.moneyListed`).
    var money = 0

    @MainActor
    static func count(_ api: KhaytAPIClient, signedOut: Bool) async -> LeftShop {
        LeftShop(name: api.heldShopName, unsent: await api.unsentBeforeSignOut(), signedOutByMac: signedOut,
                 money: api.moneyListed)
    }

    /// The shop went by itself: its Mac signed this phone out and nothing waited.
    static func removedByItself(_ name: String) -> String {
        name.isEmpty ? L10n.tr("pair.removed") : L10n.format("pair.removed_named", name)
    }

    private func named(_ key: String) -> String {
        name.map { L10n.format("pair.left.\(key)_named", $0) } ?? L10n.tr("pair.left.\(key)")
    }

    var title: String { named("title") }
    var remove: String { named("remove") }
    var ask: String { named("ask") }

    /// Why the copy failed, on the step that shows `remove`: it names that
    /// button. Everywhere else in the app the button is Sign out.
    func copyFailure(_ why: String) -> String {
        why == L10n.tr("sync.other_shop_edits") ? L10n.format("pair.other_shop_edits", remove) : why
    }

    var body: String {
        guard let unsent else { return L10n.tr("pair.left.unknown") }
        guard unsent > 0 else {
            return money > 0 ? L10n.format("pay.not_kept_listed", money) : L10n.tr("pair.left.nothing")
        }
        return L10n.count(signedOutByMac ? "pair.left.signed_out" : "pair.left.unsent", unsent)
    }

    var warning: String {
        let what = L10n.tr("pair.left.warning") + KhaytAPIClient.moneyListedLine(money)
        guard let unsent else { return what + "\n\n" + L10n.tr("pair.left.warning_unknown") }
        return unsent > 0 ? what + "\n\n" + L10n.count("pair.left.warning_unsent", unsent) : what
    }

    var confirm: String {
        guard let unsent, unsent > 0 else { return L10n.tr("pair.left.confirm") }
        return L10n.count("pair.left.confirm_n", unsent)
    }
}

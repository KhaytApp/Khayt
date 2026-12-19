import SwiftUI
import KhaytCore

/// Help ▸ Report a problem or idea… (Figma 356:151, approved by Dev Hub for
/// Turki, Dec 17). The rules are `BetaThanks`; the Mac's side is
/// `Shop+BetaReport`.
///
/// ── THE SCREENSHOT IS OFF UNTIL THE HELPER TURNS IT ON ───────────────────
///
/// The Khayt window shows customers' names and money. So it starts off, and
/// turned on it shows the very picture that would go, with "Check it has no
/// private customer details" under it — the same rule on every app.
///
/// ── NOTHING TYPED IS LOST ────────────────────────────────────────────────
///
/// When the report cannot go from here (not signed in, no account, the route
/// not deployed yet, closed), the page on khaytapp.com takes it, and the
/// words typed go on the clipboard first. Only the app and version go in the
/// page's address.
struct ReportSheet: View {
    let shop: Shop

    static let width: CGFloat = 460

    /// Where the sheet is.
    enum Phase: Equatable {
        case form
        /// Not signed in, or no account: finish on the web page (frame B).
        case web(BetaThanks.WebReason)
        /// Filed (frame D), with `/me` as read afterwards.
        case sent(BetaThanks.Filed, BetaThanks.Me?)
    }

    @State private var phase: Phase
    @State private var kind: BetaThanks.Kind = .bug
    @State private var text = ""
    @State private var shot = false
    @State private var handle = ""
    @State private var github = ""
    @State private var showGithub = false
    @State private var me: BetaThanks.Me?
    /// The route answered 404 or 503 (frame C): Send becomes the web page.
    @State private var routeDown: BetaThanks.WebReason?
    @State private var needHandle = false
    @State private var handleError: String?
    @State private var githubError: String?
    @State private var problem: String?
    @State private var unverified = false
    @State private var verify: Shop.VerifyStep?
    @State private var code = ""
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.photographFlat) private var flat

    /// `start` and `me` are for the review pass, which photographs each frame
    /// without a cloud to ask.
    init(shop: Shop, start: Phase? = nil, me: BetaThanks.Me? = nil, text: String = "") {
        self.shop = shop
        _phase = State(initialValue: start ?? (shop.betaSignedIn ? .form : .web(.signedOut)))
        _me = State(initialValue: me)
        _text = State(initialValue: text)
        _github = State(initialValue: me?.githubShown ?? "")
        _showGithub = State(initialValue: me?.showGithub ?? false)
        preset = start != nil
    }

    /// A review frame: it shows what it was given and asks the cloud nothing.
    private let preset: Bool

    /// A name that ends in a full stop does not get a second one.
    static func oneStop(_ s: String) -> String { s.hasSuffix("..") ? String(s.dropLast()) : s }

    private var w: Words { shop.words }

    var body: some View {
        SheetFrame(width: Self.width) {
            switch phase {
            case .form: form
            case .web(let why): web(why)
            case .sent(let filed, let after): sent(filed, after)
            }
        } footer: {
            footer
        }
        .task { await load() }
    }

    // MARK: - The frames

    private var version: some View {
        // Only the version runs left to right (an isolate); the sentence
        // around it follows the language.
        Text(w.callIt("mac.report_version", ["version": .string("\u{2066}" + shop.betaVersion + "\u{2069}")]))
            .font(TypeScale.body()).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: shop.words.isRTL ? .trailing : .leading)
    }

    @ViewBuilder private var form: some View {
        Text(w.callIt("mac.report_title")).font(TypeScale.title())
        version

        HStack(spacing: 10) {
            Text(w.callIt("mac.report_kind")).foregroundStyle(.secondary).frame(width: 130, alignment: .leading)
            Picker("", selection: $kind) {
                ForEach(BetaThanks.Kind.allCases, id: \.self) { k in
                    Text(w.callIt("mac.report_kind_" + k.rawValue)).tag(k)
                }
            }
            .pickerStyle(.segmented).labelsHidden().fixedSize()
            Spacer(minLength: 0)
        }

        VStack(alignment: .leading, spacing: 6) {
            Text(w.callIt("mac.report_what"))
            Group {
                if flat {
                    Text(text).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(6)
                } else {
                    TextEditor(text: $text)
                }
            }
            .font(TypeScale.body())
            .frame(height: 110)
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.separator))
            if tooShort {
                Text(w.callIt("mac.report_too_short")).font(TypeScale.caption()).foregroundStyle(Khayt.late)
            } else {
                caption(w.callIt("mac.report_what_hint"))
            }
        }

        VStack(alignment: .leading, spacing: 6) {
            Toggle(w.callIt("mac.report_shot"), isOn: $shot)
                .disabled(shop.reportCapture?.png == nil)
            if shot, let png = shop.reportCapture?.png, let image = NSImage(data: png) {
                VStack(alignment: .leading, spacing: 6) {
                    Image(nsImage: image).resizable().aspectRatio(contentMode: .fit)
                        .frame(maxWidth: 240, maxHeight: 150, alignment: .leading)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.separator))
                    Text(w.callIt("mac.report_shot_check"))
                        .font(TypeScale.caption(weight: .semibold)).foregroundStyle(Khayt.attention)
                }
                .padding(.leading, 20)
            } else {
                caption(w.callIt("mac.report_shot_off")).padding(.leading, 20)
            }
        }

        Divider()
        helpers

        if let routeDown {
            note(w.callIt(routeDown == .closed ? "mac.report_closed" : "mac.report_not_yet"))
        }
        if unverified { verifyBlock }
        if let problem { note(problem) }
    }

    @ViewBuilder private var helpers: some View {
        Text(w.callIt("mac.report_helpers")).font(TypeScale.body(weight: .semibold))
        if let me, let name = me.handle, !needHandle {
            Text(onList(me, name)).font(TypeScale.caption())
                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 6).fill(Khayt.pendingWash))
        } else {
            caption(w.callIt("mac.report_helpers_prize"))
            row(w.callIt("mac.report_handle")) {
                TextField(w.callIt("mac.report_handle"), text: $handle).textFieldStyle(.roundedBorder).labelsHidden()
            }
            under(handleError ?? (handleBad ? w.callIt("mac.report_handle_bad") : w.callIt("mac.report_handle_hint")),
                  wrong: handleError != nil || handleBad)
        }
        row(w.callIt("mac.report_github")) {
            TextField(w.callIt("mac.report_optional"), text: $github).textFieldStyle(.roundedBorder)
        }
        if let githubError { under(githubError, wrong: true) }
        else if githubBad { under(w.callIt("mac.report_github_bad"), wrong: true) }
        if let code = me?.codeToPost, me?.githubPending == github.trimmingCharacters(in: .whitespaces) {
            codeBlock(code)
        }
        Toggle(w.callIt("mac.report_show_github"), isOn: $showGithub)
            .disabled(github.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    @ViewBuilder private var verifyBlock: some View {
        note(w.callIt("mac.report_unverified"))
        switch verify {
        case .codeSent(let email)?:
            caption(w.callIt("mac.report_verify_sent", ["email": .string(email)]))
            HStack {
                TextField(w.callIt("mac.report_verify_code"), text: $code).textFieldStyle(.roundedBorder).frame(width: 140)
                Button(w.callIt("mac.report_verify_confirm")) { Task { await confirmCode() } }
                    .disabled(busy || code.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        case .noMail?:
            caption(w.callIt("mac.report_verify_no_mail"))
        case .problem(let why)?:
            caption(why)
        case .alreadyVerified?, nil:
            EmptyView()
        }
    }

    @ViewBuilder private func web(_ why: BetaThanks.WebReason) -> some View {
        Text(w.callIt("mac.report_title")).font(TypeScale.title())
        version
        note(w.callIt("mac.report_signed_out"))
        if why == .signedOut { caption(w.callIt("mac.report_sign_in_hint")) }
    }

    @ViewBuilder private func sent(_ filed: BetaThanks.Filed, _ after: BetaThanks.Me?) -> some View {
        Text(w.callIt("mac.report_thanks")).font(TypeScale.title())
        version
        let name = after?.handle ?? filed.handle
        Text(name.map { Self.oneStop(w.callIt("mac.report_sent_listed", ["handle": .string($0)])) } ?? w.callIt("mac.report_sent"))
            .font(TypeScale.caption()).foregroundStyle(Khayt.done)
            .padding(8).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 6).fill(Khayt.done.opacity(0.1)))
        if let code = after?.codeToPost { codeBlock(code) }
        if !filed.id.isEmpty {
            caption(w.callIt("mac.report_ref", ["id": .string(filed.id)])).textSelection(.enabled)
        }
    }

    @ViewBuilder private var footer: some View {
        HStack(spacing: 8) {
            Spacer()
            switch phase {
            case .form:
                Button(w.callIt("common.cancel")) { dismiss() }.keyboardShortcut(.cancelAction)
                if unverified, case .codeSent? = verify {} else if unverified {
                    Button(w.callIt("mac.report_verify")) { Task { await askForCode() } }.disabled(busy)
                }
                if routeDown != nil || unverified {
                    Button(w.callIt("mac.report_open_web") + " \u{2197}") { leaveForWeb() }
                        .keyboardShortcut(routeDown != nil ? .defaultAction : nil)
                }
                if routeDown == nil {
                    Button(w.callIt("mac.report_send")) { Task { await send() } }
                        .keyboardShortcut(.defaultAction)
                        .disabled(!canSend)
                }
            case .web:
                Button(w.callIt("common.cancel")) { dismiss() }.keyboardShortcut(.cancelAction)
                Button(w.callIt("mac.report_open_web") + " \u{2197}") { leaveForWeb() }.keyboardShortcut(.defaultAction)
            case .sent:
                Button(w.callIt("mac.report_done")) { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
    }

    // MARK: - Pieces

    private func caption(_ s: String) -> some View {
        Text(s).font(TypeScale.caption()).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func note(_ s: String) -> some View {
        Text(s).font(TypeScale.caption()).fixedSize(horizontal: false, vertical: true)
            .padding(8).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 6).fill(Khayt.attention.opacity(0.12)))
    }

    private func row<F: View>(_ label: String, @ViewBuilder field: () -> F) -> some View {
        HStack(spacing: 10) {
            Text(label).foregroundStyle(.secondary).frame(width: 130, alignment: .leading)
            field().frame(width: 200)
            Spacer(minLength: 0)
        }
    }

    private func under(_ s: String, wrong: Bool) -> some View {
        Text(s).font(TypeScale.caption()).foregroundStyle(wrong ? Khayt.late : .secondary)
            .fixedSize(horizontal: false, vertical: true).padding(.leading, 140)
    }

    private func codeBlock(_ code: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            caption(w.callIt("mac.report_code"))
            HStack(spacing: 10) {
                Text(BetaThanks.proofLine(code)).font(TypeScale.body(weight: .semibold)).textSelection(.enabled)
                    .environment(\.layoutDirection, .leftToRight)
                Button(w.callIt("mac.report_copy")) { shop.copyBetaCode(code) }
            }
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(Khayt.pendingWash))
    }

    private func onList(_ me: BetaThanks.Me, _ name: String) -> String {
        var line = me.rank.map { w.callIt("mac.report_on_list", ["handle": .string(name), "points": .number(Double(me.points)),
                                                                  "rank": .number(Double($0))]) }
            ?? w.callIt("mac.report_on_list_unranked", ["handle": .string(name), "points": .number(Double(me.points))])
        line += " "
        if let closes = me.closes {
            line += w.callIt("mac.report_closes", ["date": .string(w.say(closes, .dateTime.day().month(.wide).year()))])
        } else {
            line += w.callIt("mac.report_open_until")
        }
        return line
    }

    // MARK: - Rules

    private var tooShort: Bool {
        let n = BetaThanks.cleanText(text).count
        return n > 0 && n < BetaThanks.textMin
    }
    private var askingHandle: Bool { needHandle || me?.handle == nil }
    private var handleBad: Bool { !handle.isEmpty && !BetaThanks.validHandle(handle) }
    private var githubBad: Bool {
        let g = BetaThanks.cleanGithub(github)
        return !g.isEmpty && !BetaThanks.validGithub(g)
    }
    private var canSend: Bool {
        !busy && BetaThanks.textReady(text) && !githubBad
            && (!askingHandle || BetaThanks.validHandle(handle))
    }

    // MARK: - Acts

    private func load() async {
        guard !preset, case .form = phase, me == nil, shop.betaSignedIn else { return }
        switch await shop.betaMe() {
        case .me(let m):
            me = m
            showGithub = m.showGithub
            if github.isEmpty { github = m.githubShown ?? "" }
        case .web(let why) where why == .notYet || why == .closed:
            routeDown = why
        case .web(let why):
            phase = .web(why)
        default:
            break   // unknown: the form asks for a name, and the cloud decides
        }
    }

    private func send() async {
        busy = true; defer { busy = false }
        problem = nil; handleError = nil; githubError = nil
        let g = BetaThanks.cleanGithub(github)
        let picture = shot ? shop.betaScreenshot() : nil
        let answer = await shop.sendBetaReport(kind: kind, text: text,
                                               handle: askingHandle ? handle : nil,
                                               github: (g.isEmpty || g == me?.githubShown) ? nil : g,  // only when changed
                                               showGithub: showGithub && !g.isEmpty,
                                               screenshot: picture)
        switch answer {
        case .filed(let filed):
            // An empty field is "unchanged" to the cloud; only an explicit
            // null unlinks, and only PATCH /me carries one.
            if g.isEmpty, me?.githubShown != nil {
                _ = await shop.patchBetaMe(github: .some(nil), showGithub: false)
            }
            var after: BetaThanks.Me?
            if case .me(let m) = await shop.betaMe() { after = m }
            phase = .sent(filed, after)
        case .me:
            problem = w.callIt("mac.report_failed")
        case .web(let why) where why == .notYet || why == .closed:
            routeDown = why
        case .web(let why):
            phase = .web(why)
        case .unverified:
            unverified = true
        case .invalid(let field):
            switch field {
            case "text": problem = w.callIt("mac.report_too_short")
            case "handle": handleError = w.callIt("mac.report_handle_bad")
            case "github": githubError = w.callIt("mac.report_github_bad")
            default: problem = w.callIt("mac.report_invalid")
            }
        case .handleRequired:
            needHandle = true
            handleError = w.callIt("mac.report_handle_hint")
        case .taken(let field):
            if field == "github" { githubError = w.callIt("mac.report_github_taken") }
            else { needHandle = true; handleError = w.callIt("mac.report_handle_taken") }
        case .screenshotTooLarge, .screenshotType:
            problem = w.callIt("mac.report_shot_too_big")
        case .rateLimited(let secs):
            problem = w.callIt("mac.report_rate", ["minutes": .number(Double(BetaThanks.waitMinutes(secs)))])
        case .failed:
            problem = w.callIt("mac.report_failed")
        }
    }

    private func askForCode() async {
        busy = true; defer { busy = false }
        let step = await shop.requestBetaVerify()
        if step == .alreadyVerified { unverified = false; problem = w.callIt("mac.report_verified") }
        else { verify = step }
    }

    private func confirmCode() async {
        busy = true; defer { busy = false }
        if let why = await shop.verifyBetaEmail(code: code) {
            verify = .problem(why)
        } else {
            unverified = false; verify = nil; code = ""
            problem = w.callIt("mac.report_verified")
        }
    }

    private func leaveForWeb() {
        shop.openBetaWeb(copying: text)
        dismiss()
    }
}

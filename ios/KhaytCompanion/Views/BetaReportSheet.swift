import SwiftUI
import PhotosUI
import UIKit

/// "Report a problem or idea…" (Figma R1, 536:2, approved by Dev Hub Dec 17).
///
/// Opened from Settings ▸ About when this phone is signed in to Khayt Cloud.
/// Signed out, or when Cloud cannot take a report here (401, 403 no-account,
/// 404 before the route is live, 503 closed), the report goes to
/// khaytapp.com/beta-thanks in Safari instead. Whatever was typed is put on
/// the clipboard first, so nothing written is lost. So does a phone held
/// below the cloud account it signed in with (`BetaThanks.mayUseCloud`): a
/// staff phone never changes the owner's helper name, GitHub or mail.
///
/// It says "Thank you" and links to the page. No plan, price or upgrade words.
struct BetaReportSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var report = BetaThanks.Report()
    @State private var me: BetaThanks.Me?
    @State private var loaded = false
    @State private var sending = false
    @State private var sent = false
    @State private var problem: String?
    @State private var shotItem: PhotosPickerItem?
    @State private var shotOn = false
    @State private var unverified = false
    @State private var copiedForWeb = false
    @State private var verifyNote: String?

    private var asksHandle: Bool { me?.asksHandle ?? false }

    /// The cloud sign-in this sheet may act as, or nil for the web form.
    private var helperCloud: CloudSession? {
        guard let cloud = api.cloud,
              BetaThanks.mayUseCloud(acting: settings.effectiveRole, cloudRole: cloud.role) else { return nil }
        return cloud
    }

    /// The shared rule (lib/beta-thanks.js `check`): what may be sent.
    private var checked: BetaThanks.Checked {
        BetaThanks.check(BetaThanks.form(report), needHandle: asksHandle)
    }

    private var canSend: Bool {
        guard loaded, !sending, case .ok = checked else { return false }
        return true
    }

    var body: some View {
        NavigationStack {
            Group {
                if sent { thanks } else { form }
            }
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("beta.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // The whole title, between Cancel and Send (frame R·3): it
                // shrinks a little rather than end in "…".
                ToolbarItem(placement: .principal) {
                    Text(L10n.tr("beta.title"))
                        .font(.headline)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .accessibilityAddTraits(.isHeader)
                }
                if sent {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr("common.done")) { dismiss() }
                    }
                } else {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr("beta.send")) { Task { await send() } }
                            .fontWeight(.semibold)
                            .disabled(!canSend)
                    }
                }
            }
            .guardsUnsavedChanges(sent ? BetaThanks.Report() : report, ready: loaded, cancel: sent ? nil : "common.cancel")
            .task { await load() }
            .onChange(of: shotItem) { _, item in Task { await pick(item) } }
            .alert(L10n.tr("beta.unverified.title"), isPresented: $unverified) {
                Button(L10n.tr("beta.open_page")) { openWeb() }
                if helperCloud != nil, CloudSession.signedInEmail() != nil {
                    Button(L10n.tr("beta.unverified.resend")) { Task { await resend() } }
                }
                Button(L10n.tr("common.cancel"), role: .cancel) {}
            } message: {
                Text(L10n.tr("beta.unverified.body"))
            }
            .alert(L10n.tr("beta.copied.title"), isPresented: $copiedForWeb) {
                Button(L10n.tr("beta.open_page")) { openWeb(); dismiss() }
            } message: {
                Text(L10n.tr("beta.copied.body"))
            }
        }
    }

    // MARK: - The form

    private var form: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                V2FieldCard {
                    V2Field(label: L10n.tr("beta.app")) {
                        // Latin runs isolated left-to-right, so Arabic reads "iOS 27.2", not "27.2 iOS".
                        Text(L10n.format("beta.app.value", "\u{2066}" + BetaThanks.versionLabel() + "\u{2069}",
                                         "\u{2066}iOS " + UIDevice.current.systemVersion + "\u{2069}"))
                            .foregroundStyle(KhaytDesign.note)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    V2Field(label: L10n.tr("beta.kind")) {
                        Picker(L10n.tr("beta.kind"), selection: $report.kind) {
                            ForEach(BetaThanks.Kind.allCases) { Text(L10n.tr($0.titleKey)).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .padding(.vertical, 4)
                    }
                    V2Field(label: L10n.tr("beta.what"), last: true) {
                        TextField(L10n.tr("beta.what"), text: $report.text, prompt: .hint(L10n.tr("beta.what.prompt")), axis: .vertical)
                            .lineLimit(4...12)
                            .accessibilityIdentifier("beta.text")
                    }
                }
                screenshotCard
                if asksHandle { helpersCard }
                if let code = me?.githubToProve { proofCard(code) }
                if let problem {
                    V2Note(text: problem, tone: KhaytDesign.late)
                } else if let verifyNote {
                    V2Note(text: verifyNote)
                }
                if asksHandle {
                    V2Note(text: L10n.tr("beta.helpers.note"))
                }
                pageLink
                V2Note(text: BetaThanks.closesLine(me?.closesAt))
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .disabled(sending)
    }

    private var screenshotCard: some View {
        V2FieldCard {
            if shotOn, let shot = report.screenshot, let image = UIImage(data: shot) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(L10n.tr("beta.shot.head")).font(.khayt(15.5, .semibold, relativeTo: .body))
                        Spacer()
                        Button(L10n.tr("beta.shot.remove"), role: .destructive) {
                            report.screenshot = nil
                            shotItem = nil
                            shotOn = false
                        }
                    }
                    Image(uiImage: image)
                        .resizable().scaledToFit()
                        .frame(maxHeight: 240)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .frame(maxWidth: .infinity)
                        .accessibilityLabel(L10n.tr("beta.shot.head"))
                    V2Note(text: L10n.tr("beta.shot.check"), tone: KhaytDesign.warn, symbol: "exclamationmark.triangle")
                    PhotosPicker(selection: $shotItem, matching: .images) {
                        Text(L10n.tr("beta.shot.another"))
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
            } else {
                PhotosPicker(selection: $shotItem, matching: .images) {
                    HStack(spacing: 10) {
                        Image(systemName: "plus").font(.body.weight(.semibold))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L10n.tr("beta.shot.add")).font(.khayt(15.5, .semibold, relativeTo: .body))
                            Text(L10n.tr("beta.shot.sub")).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                        }
                        Spacer()
                    }
                    .contentShape(Rectangle())
                    .padding(.horizontal, 16).frame(minHeight: 58)
                }
            }
        }
    }

    private var helpersCard: some View {
        V2FieldCard {
            V2Field(label: L10n.tr("beta.helpers.name")) {
                TextField(L10n.tr("beta.helpers.name"), text: $report.handle, prompt: .hint(L10n.tr("beta.helpers.name")))
                    .textContentType(.name)
                    .autocorrectionDisabled()
            }
            V2Field(label: L10n.tr("beta.github")) {
                TextField(L10n.tr("beta.github"), text: $report.github, prompt: .hint(L10n.tr("beta.optional")))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.asciiCapable)
            }
            Toggle(isOn: $report.showGithub) {
                Text(L10n.tr("beta.github.show")).font(.khayt(14.5, relativeTo: .subheadline))
            }
            .tint(KhaytDesign.done)
            .disabled(report.github.trimmingCharacters(in: .whitespaces).isEmpty)
            .padding(.horizontal, 16).frame(minHeight: 52)
        }
    }

    private func proofCard(_ code: String) -> some View {
        let line = "khayt-helper: " + code
        return V2FieldCard {
            VStack(alignment: .leading, spacing: 8) {
                if let handle = me?.handle, !handle.isEmpty {
                    Text(L10n.format("beta.you", handle)).font(.khayt(12.5, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                }
                Text(L10n.tr("beta.proof.head")).font(.khayt(15.5, .semibold, relativeTo: .body))
                Text(L10n.tr("beta.proof.body")).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.note)
                HStack {
                    Text(verbatim: line).font(.system(.subheadline, design: .monospaced).weight(.semibold))
                        .textSelection(.enabled)
                        .environment(\.layoutDirection, .leftToRight)
                    Spacer()
                    Button(L10n.tr("beta.copy")) { UIPasteboard.general.string = line }
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .background(KhaytDesign.brand.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                Text(L10n.tr("beta.proof.wait")).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.note)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        }
    }

    private var pageLink: some View {
        Link(destination: BetaThanks.pageURL) {
            Label(L10n.tr("beta.page_link"), systemImage: "arrow.up.forward")
                .labelStyle(.titleAndIcon)
                .font(.khayt(13, .semibold, relativeTo: .footnote))
                .foregroundStyle(KhaytDesign.brand)
        }
    }

    // MARK: - Sent

    private var thanks: some View {
        ScrollView {
            VStack(spacing: 12) {
                VStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 40)).foregroundStyle(KhaytDesign.done)
                        .accessibilityHidden(true)
                    Text(L10n.tr("beta.thanks")).font(.khayt(22, .bold, relativeTo: .title2))
                    Text(L10n.tr("beta.thanks.body")).font(.khayt(14, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.note).multilineTextAlignment(.center)
                    pageLink
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 28).padding(.horizontal, 16)
                .card()
                if let code = me?.githubToProve { proofCard(code) }
            }
            .padding(16)
        }
    }

    // MARK: - Actions

    #if DEBUG
    static var debugShot: String? { UserDefaults.standard.string(forKey: "KhaytBetaReportShot") }

    /// Sample answers for the screenshots: no Cloud is asked.
    private func loadDebugShot(_ shot: String) {
        let ar = BetaThanks.lang() == "ar"
        let name = ar ? "سارة العتيبي" : "Sara Al-Otaibi"
        let later = BetaThanks.Me(handle: name, github: nil, showGithub: false, closesAt: nil,
                                  frozen: false, githubCode: "7QK4M2PD", githubVerified: false, githubPending: "sara-o")
        report.text = ar ? "بقي في خانة تسجيل الدفعة مبلغ الأمس بعد أن فتحت الطلب مرة أخرى." : "The Record payment box kept yesterday’s amount after I reopened the job."
        switch shot {
        case "first":
            me = BetaThanks.Me()
            report.handle = name
        case "sent":
            me = later
            sent = true
        case "shot":
            me = later
            let image = UIGraphicsImageRenderer(size: CGSize(width: 390, height: 844)).image { ctx in
                UIColor.systemGray4.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 390, height: 844))
            }
            report.screenshot = image.jpegData(compressionQuality: 0.7)
            shotOn = true
        default:
            me = later
        }
        loaded = true
    }
    #endif

    private func load() async {
        guard !loaded else { return }
        #if DEBUG
        if let shot = Self.debugShot { loadDebugShot(shot); return }
        #endif
        guard let cloud = helperCloud else { openWeb(); dismiss(); return }
        do {
            me = try await BetaThanks.me(cloud: cloud)
            loaded = true
        } catch BetaThanks.Outcome.web {
            // Nothing typed yet: straight to the page.
            openWeb(); dismiss()
        } catch BetaThanks.Outcome.unverified {
            me = BetaThanks.Me()
            loaded = true
            unverified = true
        } catch {
            // Not reached: the form still works, and Send says what is wrong.
            me = BetaThanks.Me()
            loaded = true
            problem = ErrorWords.say(error)
        }
    }

    private func pick(_ item: PhotosPickerItem?) async {
        guard let item else { return }
        problem = nil
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
              let ready = OrderPhotoPrep.upright(image, maxBytes: 2 * 1024 * 1024) else {
            problem = L10n.tr("beta.err.shot_type")
            return
        }
        report.screenshot = ready
        shotOn = true
    }

    private func send() async {
        guard let cloud = helperCloud else { copyAndOpenWeb(); return }
        guard loaded, !sending, case .ok(let fields) = checked else { return }
        sending = true
        problem = nil
        defer { sending = false }
        let lang = BetaThanks.lang()
        do {
            try await BetaThanks.report(fields, screenshot: report.screenshot, lang: lang, cloud: cloud)
            CompanionHaptics.success()
            // The GitHub proof code, when a name was just given.
            if let fresh = try? await BetaThanks.me(cloud: cloud) { me = fresh }
            sent = true
        } catch BetaThanks.Outcome.web {
            copyAndOpenWeb()
        } catch BetaThanks.Outcome.unverified {
            unverified = true
        } catch let outcome as BetaThanks.Outcome {
            // Cloud says this account has no name on the list yet: ask for it.
            if case .field("handle", "handle_required") = outcome { me?.handle = nil }
            problem = BetaThanks.words(outcome)
            CompanionHaptics.warning()
        } catch {
            problem = ErrorWords.say(error)
            CompanionHaptics.warning()
        }
    }

    private func resend() async {
        guard let email = CloudSession.signedInEmail(), let cloud = helperCloud else { return }
        do {
            try await BetaThanks.requestVerify(email: email, base: cloud.url)
            verifyNote = L10n.tr("beta.unverified.sent")
        } catch {
            problem = ErrorWords.say(error)
        }
    }

    /// 404/503 (and signed out mid-sheet): the typed text goes on the
    /// clipboard, the sheet says so, and the page opens.
    private func copyAndOpenWeb() {
        let text = report.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            openWeb(); dismiss()
        } else {
            // This device only, and not for long: a report can quote a customer.
            LocalPasteboard.copy(text)
            copiedForWeb = true
        }
    }

    private func openWeb() {
        openURL(BetaThanks.webURL())
    }
}

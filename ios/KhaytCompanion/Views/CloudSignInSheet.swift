import SwiftUI
import KhaytCore

/// Sign this phone in to the shop's Khayt Cloud, so it keeps in step when the
/// Mac is not on the same Wi-Fi.
///
/// Three things are asked for, and the third is the one people do not expect:
/// the email and password get this phone a device token, and the shop's
/// PASSPHRASE opens the key the cloud copy is encrypted with. The server never
/// sees that key or the passphrase; without it the phone would hold a token to
/// a box it cannot open.
struct CloudSignInSheet: View {
    /// Opened from Settings to answer "Is this your shop?": the two shops are
    /// read again first.
    var comparing = false

    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    @State private var email = ""
    @State private var password = ""
    @State private var passphrase = ""
    @State private var server = CloudSession.defaultURL
    @State private var busy = false
    @State private var problem: String?
    /// The sign-in worked, but its first pull was refused: the shop is not
    /// the book's, or its copy is empty. Signed in, and nothing adopted.
    @State private var refusal: CloudSync.Refusal?
    /// "Not my shop" was the answer: said above the sign-in fields.
    @State private var signedOut: String?
    @State private var confirmAdopt = false
    /// What replacing the shop deletes, counted as the button is tapped
    /// (unsent, held for the owner, waiting routes), as Sign out does.
    @State private var unsentAtAdopt: Int? = 0

    private var ready: Bool {
        !email.trimmingCharacters(in: .whitespaces).isEmpty && !password.isEmpty && !passphrase.isEmpty && !busy
    }

    var body: some View {
        NavigationStack {
            if case .whichShop(let question)? = refusal {
                CloudShopQuestionView(question: question, busy: busy, problem: problem,
                                      yes: { Task { await useAskedShop() } }, notMine: { notMyShop(question) })
                    .background(KhaytDesign.bg)
                    .navigationTitle(L10n.tr("cloud.title"))
                    .navigationBarTitleDisplayMode(.inline)
                    // No answer: nothing is adopted, and Settings asks again.
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
            } else if comparing, signedOut == nil, refusal == nil {
                Group {
                    if let problem {
                        Text(problem).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.danger).padding()
                    } else {
                        ProgressView()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .navigationTitle(L10n.tr("cloud.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
                .task { await compare() }
            } else {
                form
            }
        }
    }

    private var form: some View {
            Form {
                if let signedOut {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L10n.tr("cloud.ask.out_title")).font(.khayt(15, .semibold, relativeTo: .body))
                            Text(signedOut).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.textDim)
                        }
                    }
                }
                Section(footer: Text(L10n.tr("cloud.signin.account_footer"))) {
                    TextField(L10n.tr("cloud.signin.email"), text: $email, prompt: .hint(L10n.tr("cloud.signin.email")))
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField(L10n.tr("cloud.signin.password"), text: $password)
                        .textContentType(.password)
                }
                Section(footer: Text(L10n.tr("cloud.signin.passphrase_footer"))) {
                    SecureField(L10n.tr("cloud.signin.passphrase"), text: $passphrase)
                }
                Section {
                    DisclosureGroup(L10n.tr("cloud.signin.advanced")) {
                        TextField(L10n.tr("cloud.signin.server"), text: $server, prompt: .hint(L10n.tr("cloud.signin.server")))
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                }
                if let refusal {
                    refusedSection(refusal)
                } else {
                    if let problem {
                        Section { Text(problem).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.danger) }
                    }
                    signInSection
                }
            }
            .khaytForm()
            .navigationTitle(L10n.tr("cloud.title"))
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges([email, password, passphrase, server], cancel: "common.cancel")
            .confirmationDialog(L10n.tr("cloud.adopt.title"), isPresented: $confirmAdopt, titleVisibility: .visible) {
                Button(Self.adoptLabel(unsent: unsentAtAdopt), role: .destructive) { Task { await adoptThisShop() } }
                Button(L10n.tr("common.cancel"), role: .cancel) {}
            } message: {
                Text(Self.adoptMessage(unsent: unsentAtAdopt, held: api.heldAtSignOut) + api.moneyListedLine)
            }
    }

    /// The two shops as they are now. Settled meanwhile (the Mac's book names
    /// its cloud shop since): nothing left to ask.
    private func compare() async {
        if case .refused(let why)? = await api.syncThroughCloud() { refusal = why; return }
        if let said = api.cloudProblem { problem = said } else { dismiss() }
    }

    /// "Yes": this is the shop on this phone.
    private func useAskedShop() async {
        guard !busy else { return }
        busy = true
        problem = nil
        defer { busy = false }
        // A round begun before the answer would ask again: it goes first.
        if api.cloudRoundRunning { _ = await api.syncThroughCloud() }
        api.confirmCloudShop()
        if case .refused(let why)? = await api.syncThroughCloud() {
            refusal = why
            CompanionHaptics.warning()
        } else if api.cloudQuestion != nil {
            // The pull did not happen. The answer stands for the next one.
            problem = api.cloudProblem ?? L10n.tr("cloud.busy")
            CompanionHaptics.warning()
        } else {
            if !email.isEmpty { CloudSession.rememberEmail(email.trimmingCharacters(in: .whitespaces)) }
            CompanionHaptics.success()
            dismiss()
        }
    }

    /// "Not my shop": signed out of Khayt Cloud, and nothing else changes.
    private func notMyShop(_ question: CloudShopQuestion) {
        api.signOutOfCloud()
        signedOut = question.signedOutWords(macLinked: api.settings.isMacLinked)
        refusal = nil
        problem = nil
        password = ""
        passphrase = ""
    }

    /// The sign-in stands, the book is untouched. The way out is the right
    /// account; with no Mac paired, this shop may replace the book instead.
    @ViewBuilder
    private func refusedSection(_ refusal: CloudSync.Refusal) -> some View {
        Section {
            Text(KhaytAPIClient.refusalText(refusal))
                .font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.danger)
            Button(L10n.tr("cloud.sign_out"), role: .destructive) {
                api.signOutOfCloud()
                self.refusal = nil
                password = ""
                passphrase = ""
            }
            .disabled(busy)
            if case .wrongShop = refusal, api.mayAdoptOtherShop {
                Button(L10n.tr("cloud.adopt.action")) {
                    Task {
                        unsentAtAdopt = await api.unsentBeforeSignOut()
                        confirmAdopt = true
                    }
                }
                    .disabled(busy)
            }
        }
    }

    private var signInSection: some View {
        Section {
            Button {
                Task { await signIn() }
            } label: {
                if busy {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    Text(L10n.tr("cloud.signin.action")).frame(maxWidth: .infinity)
                }
            }
            .disabled(!ready)
        }
    }

    /// "Use this shop instead", confirmed: the next whole pull adopts it, once.
    private func adoptThisShop() async {
        guard api.useThisCloudShop() else { return }
        busy = true
        defer { busy = false }
        if case .refused(let why)? = await api.syncThroughCloud() {
            refusal = why
            CompanionHaptics.warning()
        } else {
            refusal = nil
            // Held back at sign-in while the shop was in question.
            await api.registerForPush()
            CloudSession.rememberEmail(email.trimmingCharacters(in: .whitespaces))
            CompanionHaptics.success()
            dismiss()
        }
    }

    private func signIn() async {
        busy = true
        problem = nil
        signedOut = nil
        defer { busy = false }
        do {
            if let refused = try await api.signInToCloud(url: server.trimmingCharacters(in: .whitespaces),
                                                         email: email.trimmingCharacters(in: .whitespaces),
                                                         password: password, passphrase: passphrase) {
                refusal = refused
                CompanionHaptics.warning()
                return
            }
            CompanionHaptics.success()
            dismiss()
        } catch is CancellationError {
            // Signed out meanwhile: nothing was kept, and nothing went wrong.
        } catch {
            // A wrong passphrase stretches to a wrong key, and the key-wrap
            // says so as `wrongKey`. Say it as the thing a person got wrong.
            if case SyncCrypto.Failure.wrongKey = error {
                problem = L10n.tr("cloud.signin.wrong_passphrase")
            } else {
                problem = ErrorWords.say(error)
            }
            CompanionHaptics.warning()
        }
    }

    /// The replace button: says what it deletes when edits are waiting (sync audit P2-2).
    static func adoptLabel(unsent: Int?) -> String {
        guard let unsent, unsent > 0 else { return L10n.tr("cloud.adopt.confirm") }
        return L10n.count("cloud.adopt.delete_n", unsent)
    }

    static func adoptMessage(unsent: Int?, held: Int) -> String {
        let what = L10n.tr("cloud.adopt.message")
        guard let unsent else { return what + "\n\n" + L10n.tr("settings.unpair.unsent_unknown") }
        return unsent > 0 ? what + "\n\n" + L10n.count("cloud.adopt.unsent", unsent) + SettingsMacPage.heldLine(held) : what
    }
}

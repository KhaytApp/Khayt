import SwiftUI
import KhaytCore

/// Signing this Mac in to the shop's cloud.
///
/// Three fields, and the third is the one that needs explaining. The account
/// and its password are an ordinary sign-in; the sync
/// passphrase is not a second password but the key to the shop's own data, and
/// it is asked for HERE rather than afterwards so that a passphrase that does
/// not fit fails before anything is written. A token saved beside a key that
/// cannot be opened leaves a shop connected and unable to read a word of its
/// own cloud.
///
/// The passphrase is used and not kept — `Shop.signInToCloud` unwraps with it
/// and lets it go, the way `CloudCheckSheet` does.
struct CloudSignInSheet: View {
    let shop: Shop
    /// Open on the password reset, for Settings › Khayt Cloud's "Forgot the
    /// password?" — the address and account still prefill underneath.
    var startInReset = false
    /// For the sheet's pictures only: the address the book would hold.
    var savedURLForSnapshot: String? = nil
    @Environment(\.dismiss) private var dismiss

    /// THE SERVER IS KHAYT CLOUD (Turki: "why when signing into cloud it asks
    /// for server?"): a fresh Mac starts on it, as the desktop and the phone
    /// do, and the address is asked for only behind "Use my own server" — open
    /// by itself only when the book holds an address of its own.
    @State private var url = Shop.defaultCloudURL
    @State private var ownServer = false
    @State private var email = ""
    @State private var password = ""
    @State private var passphrase = ""
    @State private var resetting = false
    @State private var code = ""
    @State private var newPassword = ""
    /// A forgotten SYNC passphrase (Figma 402:151): the recovery key and a new
    /// passphrase, twice. Used once by `Shop.recoverCloud` and cleared when the
    /// sheet closes; never kept, logged or put on the pasteboard.
    @State private var recovering = false
    @State private var recoveryKey = ""
    @State private var newPassphrase = ""
    @State private var newPassphraseAgain = ""
    /// "Remember me on this Mac". The choice outlives the sheet.
    @AppStorage(Shop.rememberCloudKeyDefault) private var remember = true
    @FocusState private var focused: Field?

    private enum Field { case url, email, password, passphrase, code, newPassword }

    /// Everything except the passwords is already in the book when a shop has
    /// synced before — which is the case this sheet exists for, a book carried
    /// to a new Mac. Filling them in means the shop confirms an address rather
    /// than retyping one.
    private func prefill() {
        var saved = savedURLForSnapshot
        if case .object(let cloud)? = shop.settingsDict["cloud"] {
            if saved == nil, case .string(let u)? = cloud["url"] { saved = u }
            if email.isEmpty, case .string(let e)? = cloud["email"] { email = e }
        }
        if Self.opensOwnServer(saved: saved), let saved { url = saved; ownServer = true }
        focused = email.isEmpty ? .email : .password
    }

    /// The disclosure opens by itself only on an address of the shop's own:
    /// none saved, or the default one however it is written, stays closed.
    static func opensOwnServer(saved: String?) -> Bool {
        guard let saved, !Self.trimmed(saved).isEmpty else { return false }
        return !Self.isDefault(saved)
    }

    /// What is signed in to: the typed address with the disclosure open,
    /// Khayt Cloud with it closed — whatever was typed and then hidden.
    static func signInURL(ownServer: Bool, typed: String) -> String {
        ownServer ? trimmed(typed) : Shop.defaultCloudURL
    }

    static func isDefault(_ url: String) -> Bool {
        var u = trimmed(url).lowercased()
        while u.hasSuffix("/") { u.removeLast() }
        return u == Shop.defaultCloudURL
    }

    /// The host a typed or saved address points at, when it is not Khayt Cloud; nil for the default,
    /// however it is written, and for nothing typed yet.
    static func foreignHost(_ url: String) -> String? {
        let t = trimmed(url)
        guard !t.isEmpty, !isDefault(t) else { return nil }
        return URLComponents(string: t)?.host.flatMap { $0.isEmpty ? nil : $0 } ?? t
    }

    private static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var ready: Bool {
        !Self.signInURL(ownServer: ownServer, typed: url).isEmpty && !email.isEmpty && !password.isEmpty
            && !passphrase.isEmpty && !shop.cloudBusy
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("mac.cloud_sign_in")).font(TypeScale.title())

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(shop.words.callIt("mac.cloud_email"))
                    TextField("", text: $email)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused, equals: .email)
                }
                GridRow {
                    Text(shop.words.callIt("mac.cloud_password"))
                    SecureField("", text: $password)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused, equals: .password)
                }
                GridRow {
                    Text(shop.words.callIt("mac.cloud_passphrase"))
                    SecureField("", text: $passphrase)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused, equals: .passphrase)
                }
            }

            Text(shop.words.callIt("mac.cloud_passphrase_why"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            // Keeping the unlocked key is what lets the next launch open signed
            // in. Worth switching off on a Mac other people use.
            VStack(alignment: .leading, spacing: 2) {
                Toggle(shop.words.callIt("mac.cloud_remember"), isOn: $remember)
                Text(shop.words.callIt("mac.cloud_remember_why"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // The way out of the one failure that stops everything else, and it
            // is HERE rather than in a menu: a shop that cannot remember its
            // password is looking at this sheet when it finds out.
            Button(shop.words.callIt("mac.cloud_forgot")) { resetting = true }
                .buttonStyle(.link)
            // The other thing a shop can forget, and the one no password reset
            // recovers: the sync passphrase. The desktop's words (4.14).
            Button(shop.words.callIt("cloud.recover_link")) { recovering = true }
                .buttonStyle(.link)

            // A shop that runs its own Khayt Cloud says so here; every other
            // shop never sees an address to type (Figma p42, 351:221).
            DisclosureGroup(isExpanded: $ownServer) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(shop.words.callIt("mac.cloud_server"))
                        TextField("", text: $url)
                            .textFieldStyle(.roundedBorder)
                            .focused($focused, equals: .url)
                    }
                    Text(shop.words.callIt("mac.cloud_own_server_note"))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    // The address can come from the BOOK (a book carried in from elsewhere), and the
                    // password goes wherever it points: said plainly, with the host, whenever it is
                    // not Khayt Cloud (Mac audit LOW, Dec 9).
                    if let host = Self.foreignHost(url) {
                        Text(shop.words.callIt("mac.cloud_not_official", ["host": .string(host)]))
                            .font(TypeScale.caption(weight: .medium)).foregroundStyle(Khayt.attention)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.top, 4)
            } label: {
                Text(shop.words.callIt("mac.cloud_own_server"))
            }

            if let problem = shop.cloudProblem {
                Text(problem)
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("mac.cloud_sign_in")) {
                    Task {
                        await shop.signInToCloud(url: Self.signInURL(ownServer: ownServer, typed: url), email: email,
                                                 password: password, passphrase: passphrase)
                        // Only on success: a sheet that closes on a refusal
                        // takes the reason with it.
                        if shop.cloudProblem == nil { dismiss() }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!ready)
            }
        }
        .padding(18)
        .frame(width: 460)
        .onAppear { prefill(); if startInReset { resetting = true } }
        .shopSheet(isPresented: $resetting) { reset }
        .shopSheet(isPresented: $recovering, onDismiss: forgetRecovery) { recovery }
    }

    /// The typed secrets, let go: a Swift string cannot be zeroed, but it need
    /// not outlive the sheet.
    private func forgetRecovery() {
        recoveryKey = ""
        newPassphrase = ""
        newPassphraseAgain = ""
    }

    private var recoveryReady: Bool {
        !Self.signInURL(ownServer: ownServer, typed: url).isEmpty && !email.isEmpty && !password.isEmpty
            && !recoveryKey.isEmpty && !newPassphrase.isEmpty && !newPassphraseAgain.isEmpty && !shop.cloudBusy
    }

    /// Unlocking with the recovery key (Figma 402:151 frames 2, 3 and 5). The
    /// account's email and password carry over from the sign-in sheet.
    private var recovery: some View {
        CloudRecoverForm(shop: shop, email: $email, password: $password, recoveryKey: $recoveryKey,
                         newPassphrase: $newPassphrase, newPassphraseAgain: $newPassphraseAgain,
                         ready: recoveryReady, cancel: { recovering = false }) {
            Task {
                // Closed only when the recovery itself says it succeeded: a second
                // Return, or a send problem after it, never reads as success.
                let done = await shop.recoverCloud(url: Self.signInURL(ownServer: ownServer, typed: url),
                                                   email: email, password: password, recoveryKey: recoveryKey,
                                                   newPassphrase: newPassphrase, again: newPassphraseAgain)
                if done {
                    recovering = false
                    dismiss()
                }
            }
        }
    }

    /// Resetting the account password, with the emailed code.
    ///
    /// Two steps in one sheet, because they are minutes apart and a shop should
    /// not have to find its way back: ask for the code, then type it with the
    /// new password. The note is above both, where it is read BEFORE anything
    /// is typed — it is the sentence that stops somebody resetting the wrong
    /// thing when what they have lost is the sync passphrase, which no reset
    /// can recover.
    private var reset: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("mac.cloud_reset_title")).font(TypeScale.title())

            Text(shop.words.callIt("mac.cloud_reset_note"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            HStack {
                Text(shop.words.callIt("mac.cloud_email"))
                TextField("", text: $email).textFieldStyle(.roundedBorder)
                Button(shop.words.callIt("mac.cloud_reset_send")) {
                    Task { await shop.requestPasswordReset(url: url, email: email) }
                }
                .disabled(url.isEmpty || email.isEmpty || shop.cloudBusy)
            }

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(shop.words.callIt("mac.cloud_reset_code"))
                    TextField("", text: $code)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused, equals: .code)
                }
                GridRow {
                    Text(shop.words.callIt("mac.cloud_reset_newpw"))
                    SecureField("", text: $newPassword)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused, equals: .newPassword)
                }
            }

            if let said = shop.moveNotices.first {
                Text(said).font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = shop.cloudProblem {
                Text(problem).font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel")) { resetting = false }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("mac.cloud_reset_do")) {
                    Task {
                        await shop.resetCloudPassword(
                            url: url, email: email,
                            // The codes are shown in capitals and typed in
                            // whatever the keyboard was doing, exactly as the
                            // other app's modal folds them.
                            code: code.trimmingCharacters(in: .whitespaces).uppercased(),
                            newPassword: newPassword)
                        if shop.cloudProblem == nil {
                            // Back to signing in, with the new password to type:
                            // a reset that closed everything would leave a shop
                            // where it started.
                            resetting = false
                            password = ""
                            focused = .password
                        }
                    }
                }
                .keyboardShortcut(.defaultAction)
                // Eight is the server's minimum, said here so it is refused
                // before a round trip rather than after one.
                .disabled(code.isEmpty || newPassword.count < 8 || shop.cloudBusy)
            }
        }
        .padding(18)
        .frame(width: 460)
    }
}

extension Shop {
    /// Khayt Cloud's own address: where a Mac signs in unless the shop runs
    /// its own. The desktop's default (renderer/app-state.js) and the phone's
    /// (`CloudSession.defaultURL`) are the same.
    nonisolated static let defaultCloudURL = "https://cloud.khaytapp.com"
}

/// The recovery sheet's form (Figma 402:151 frames 2, 3 and 5), apart from
/// `CloudSignInSheet` so the review pass can draw it with a refusal showing.
/// It holds nothing: every field is the sheet's, which clears them on close.
struct CloudRecoverForm: View {
    let shop: Shop
    @Binding var email: String
    @Binding var password: String
    @Binding var recoveryKey: String
    @Binding var newPassphrase: String
    @Binding var newPassphraseAgain: String
    let ready: Bool
    let cancel: () -> Void
    let save: () -> Void
    /// The review pass shows a refusal; the sheet starts with none.
    var clearsProblem = true
    @FocusState private var keyFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt("cloud.recover_title")).font(TypeScale.title())

            Text(shop.words.callIt("cloud.recover_body"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(shop.words.callIt("mac.cloud_email"))
                    TextField("", text: $email).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(shop.words.callIt("mac.cloud_password"))
                    SecureField("", text: $password).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(shop.words.callIt("cloud.recover_key"))
                    // Secure, and marked a one-time code, so macOS neither shows it
                    // nor offers to save it as a password.
                    SecureField(shop.words.callIt("cloud.recover_key_ph"), text: $recoveryKey)
                        .textFieldStyle(.roundedBorder)
                        .textContentType(.oneTimeCode)
                        .autocorrectionDisabled()
                        .focused($keyFocused)
                }
                GridRow {
                    Text(shop.words.callIt("cloud.recover_new"))
                    SecureField("", text: $newPassphrase).textFieldStyle(.roundedBorder)
                }
                GridRow {
                    Text(shop.words.callIt("cloud.recover_again"))
                    SecureField("", text: $newPassphraseAgain).textFieldStyle(.roundedBorder)
                }
            }

            Text(shop.words.callIt("cloud.recover_keeps"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if let problem = shop.cloudProblem {
                Text(problem)
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Spacer()
                Button(shop.words.callIt("common.cancel"), action: cancel)
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("cloud.recover_save"), action: save)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!ready || shop.cloudBusy)
            }
        }
        .padding(18)
        .frame(width: 480)
        .onAppear { if clearsProblem { shop.cloudProblem = nil; keyFocused = true } }
    }
}

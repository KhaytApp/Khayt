import AppKit
import KhaytCore

/// Help ▸ Report a problem or idea… — the beta thank-you (Figma 356:151,
/// approved by Dev Hub for Turki, Dec 17). The rules and the cloud's answers
/// are `BetaThanks`; this is the Mac's side of them: the token, the
/// screenshot, the clipboard and the browser.
///
/// Separate from Send Feedback…, which drafts a mail and stays as it is.
extension Shop {

    /// A seam, so a test can answer for the cloud.
    nonisolated(unsafe) static var betaFetch: S3.Fetch = { r in try await CloudReader.session.data(for: r) }
    /// A seam, so a test can see what would open without a browser opening.
    nonisolated(unsafe) static var betaOpen: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }

    /// Help ▸ Join the Khayt community…: the Discord invite, in the browser.
    /// The address is fixed here and nowhere else (Dev Hub, Dec 19).
    static let communityURL = URL(string: "https://discord.gg/A8nQYwUMqq")!

    static func openCommunity() { betaOpen(communityURL) }

    /// The picture is taken HERE, before the sheet opens, so it shows the
    /// window the problem was on. It is not sent unless the helper turns it on.
    func askToReport() {
        reportCapture = Feedback.capture(Feedback.frontWindow())
        reportingProblem = true
    }

    /// `4.0.0-beta.46 (132)`.
    var betaVersion: String {
        let v = Feedback.appVersion()
        return BetaThanks.cleanVersion("\(v.version) (\(v.build))")
    }

    /// Signed in to Khayt Cloud on this Mac, as far as the book says. The
    /// cloud still decides: a 401 sends the helper to the web page.
    /// Whoever is at this Mac must be allowed to edit Khayt Cloud (the staff
    /// lock, as for the export and deletion): a report, its name on the list
    /// and its GitHub link are the OWNER's account. Anybody else reports on
    /// khaytapp.com, as if signed out (beta.46 review).
    var betaSignedIn: Bool {
        // `lockAllows`, not `permitted`: this only picks the path, and is read
        // while the sheet is drawn, so it must not set `moveProblem`.
        Self.cloudConnected(settingsDict) && !cloudNeedsSignIn && lockAllows("cloud", "edit")
    }

    /// The Cloud session for the beta thank-you, or nil when this Mac is not
    /// signed in OR the person at it may not use the owner's account (they
    /// go to the web page, as if signed out, with nothing to say on the Mac).
    private func betaSession() async -> (CloudReader.Connection, String)? {
        guard lockAllows("cloud", "edit") else { return nil }
        return await vaultSession()
    }

    /// The account's address, kept at sign-in (for the verify code).
    var cloudEmail: String? {
        guard case .object(let cloud)? = settingsDict["cloud"],
              case .string(let e)? = cloud["email"], !e.isEmpty else { return nil }
        return e
    }

    /// What `/me` says, or why it cannot be asked.
    func betaMe() async -> BetaThanks.Outcome {
        guard let (connection, token) = await betaSession() else { return .web(.signedOut) }
        do {
            let r = try BetaThanks.meRequest(base: connection.url, shopId: connection.shopId, token: token)
            return try await BetaThanks.send(r, asMe: true, fetch: Self.betaFetch)
        } catch {
            return .failed(status: 0)
        }
    }

    /// Send the report. Never throws: a request that did not reach the cloud
    /// is `.failed(status: 0)`, and the sheet keeps everything typed.
    func sendBetaReport(kind: BetaThanks.Kind, text: String, handle: String?, github: String?,
                        showGithub: Bool, screenshot: Data?) async -> BetaThanks.Outcome {
        guard let (connection, token) = await betaSession() else { return .web(.signedOut) }
        let report = BetaThanks.Report(
            shopId: connection.shopId, version: betaVersion, kind: kind, text: text,
            handle: handle, github: github, showGithub: showGithub, screenshot: screenshot,
            lang: BetaThanks.lang(words.language))
        do {
            let r = try BetaThanks.reportRequest(report, base: connection.url, token: token)
            return try await BetaThanks.send(r, fetch: Self.betaFetch)
        } catch {
            return .failed(status: 0)
        }
    }

    /// Link, unlink or show a GitHub account without a report (`PATCH /me`).
    func patchBetaMe(github: String??, showGithub: Bool?) async -> BetaThanks.Outcome {
        guard let (connection, token) = await betaSession() else { return .web(.signedOut) }
        do {
            let r = try BetaThanks.patchMeRequest(base: connection.url, shopId: connection.shopId, token: token,
                                                  github: github, showGithub: showGithub)
            return try await BetaThanks.send(r, asMe: true, fetch: Self.betaFetch)
        } catch {
            return .failed(status: 0)
        }
    }

    /// Finish on khaytapp.com. With `copying`, the typed words go on the
    /// clipboard first, so nothing typed is lost; only the app and version
    /// go in the address.
    func openBetaWeb(copying text: String? = nil) {
        if let text {
            let clean = BetaThanks.cleanText(text)
            if !clean.isEmpty {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(clean, forType: .string)
            }
        }
        Self.betaOpen(BetaThanks.webURL(version: betaVersion))
    }

    /// The picture taken when the sheet opened, as it will be sent: the PNG
    /// when it fits the cloud's 2 MiB, else a JPEG of it, smaller each try.
    /// nil when there is none, or nothing fits.
    func betaScreenshot() -> Data? {
        guard let png = reportCapture?.png else { return nil }
        return Self.fitScreenshot(png)
    }

    nonisolated static func fitScreenshot(_ png: Data, max: Int = BetaThanks.screenshotMax) -> Data? {
        if png.count <= max { return png }
        guard let rep = NSBitmapImageRep(data: png) else { return nil }
        for quality in [0.8, 0.6, 0.4, 0.25] {
            if let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]),
               jpeg.count <= max { return jpeg }
        }
        return nil
    }

    /// Put a GitHub proof code on the clipboard.
    func copyBetaCode(_ code: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(BetaThanks.proofLine(code), forType: .string)
    }

    // MARK: - Verifying the email (a 403 `unverified`)

    enum VerifyStep: Equatable {
        /// A code is on its way to this address.
        case codeSent(String)
        /// The address was already verified; send again.
        case alreadyVerified
        /// This cloud cannot send mail.
        case noMail
        case problem(String)
    }

    /// `POST /v1/request-verify` for the signed-in account's address.
    func requestBetaVerify() async -> VerifyStep {
        guard permitted("cloud", "edit") else { return .problem(moveProblem ?? words.callIt("mac.lock_not_allowed")) }
        guard let email = cloudEmail, let engine, let connection = try? CloudReader.connection(settingsDict) else {
            return .noMail
        }
        do {
            let r = try await CloudSignIn.requestVerify(url: connection.url, email: email, engine: engine)
            if r.alreadyVerified { return .alreadyVerified }
            return r.configured ? .codeSent(email) : .noMail
        } catch {
            return .problem(ErrorText.plain(error))
        }
    }

    /// `POST /v1/verify-email`. nil when it took; the server's sentence when not.
    func verifyBetaEmail(code: String) async -> String? {
        guard permitted("cloud", "edit") else { return moveProblem ?? words.callIt("mac.lock_not_allowed") }
        guard let email = cloudEmail, let engine, let connection = try? CloudReader.connection(settingsDict) else {
            return words.callIt("mac.report_verify_no_mail")
        }
        do {
            try await CloudSignIn.verifyEmail(url: connection.url, email: email,
                                              code: code.trimmingCharacters(in: .whitespaces), engine: engine)
            return nil
        } catch {
            return ErrorText.plain(error)
        }
    }
}

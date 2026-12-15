import SwiftUI
import AppKit
import Security
import KhaytCore

/// The printer webhook token on the Mac (#104; Figma page 39, node 343:221):
/// the token a printer or its plugin sends as `x-khayt-webhook-token`, set
/// here as on the desktop's LAN section, into the same key
/// (`settings.lanApi.webhookToken`), sealed. Before this the Mac could only
/// read a token the desktop had set, so a Mac-only shop had no printer
/// webhooks at all.
extension LanServer {
    /// The shortest token saved, and the shortest that passes a lockout when
    /// right (#3103 review): a short one can be guessed.
    nonisolated static let webhookTokenMinimum = 16
    /// What Generate makes.
    nonisolated static let webhookTokenGenerated = 32

    /// 32 characters from 62, drawn from the system's secure random source.
    nonisolated static func generateWebhookToken(length: Int = webhookTokenGenerated) -> String {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        var out = ""
        while out.count < length {
            var byte: UInt8 = 0
            guard SecRandomCopyBytes(kSecRandomDefault, 1, &byte) == errSecSuccess else { continue }
            // Rejection sampling: 248 = 4 × 62, so every character is equally likely.
            if byte < 248 { out.append(alphabet[Int(byte) % 62]) }
        }
        return out
    }
}

/// Copying a secret: marked concealed (password managers and clipboard
/// history skip it), and taken off the clipboard after a minute unless
/// something else was copied since.
enum SecretClipboard {
    static let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    static let lifetime: TimeInterval = 60

    @MainActor static func copy(_ secret: String, pasteboard: NSPasteboard = .general,
                                after: TimeInterval = lifetime) {
        pasteboard.clearContents()
        pasteboard.setString(secret, forType: .string)
        pasteboard.setString("", forType: concealed)
        let mark = pasteboard.changeCount
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(after))
            clearIfUnchanged(pasteboard, since: mark)
        }
    }

    /// Clears only if nothing was copied since `mark`: never the shop's own next copy.
    @MainActor @discardableResult
    static func clearIfUnchanged(_ pasteboard: NSPasteboard, since mark: Int) -> Bool {
        guard pasteboard.changeCount == mark else { return false }
        pasteboard.clearContents()
        return true
    }
}

/// Settings ▸ Online, beside the LAN server: the field, Show, Copy, Generate,
/// and what is wrong with the token in the book. Saved by the pane's Save bar,
/// like the PIN and the storefront secrets: blank keeps what is stored.
struct PrinterWebhookSection: View {
    let shop: Shop
    @Binding var typed: String
    /// The token in the book, opened, for Show, Copy and its length. Nil when
    /// there is none or it could not be opened.
    let stored: String?
    @State private var showing = false
    @State private var copied = false

    private var words: Words { shop.words }
    private var typedTrimmed: String { typed.trimmingCharacters(in: .whitespaces) }
    /// A NEW token shorter than the minimum: refused on save, said under the field.
    var typedTooShort: Bool { !typedTrimmed.isEmpty && typedTrimmed.count < LanServer.webhookTokenMinimum }
    /// What Show and Copy act on: what was typed, else what is stored.
    private var current: String { typedTrimmed.isEmpty ? (stored ?? "") : typedTrimmed }

    var body: some View {
        Section(words.callIt("mac.ph_title")) {
            Text(words.callIt("mac.ph_lead"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let stored, typedTrimmed.isEmpty, stored.count < LanServer.webhookTokenMinimum {
                Label(words.callIt("mac.ph_short", ["n": .number(Double(stored.count))]),
                      systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            LabeledContent(words.callIt("mac.ph_token")) {
                HStack(spacing: 6) {
                    Group {
                        if showing {
                            TextField(stored == nil ? words.callIt("mac.ph_none") : (stored ?? ""), text: $typed)
                        } else {
                            SecureField(stored == nil ? words.callIt("mac.ph_none")
                                                      : words.callIt("common.secret_unchanged"), text: $typed)
                        }
                    }
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 260)
                    if !current.isEmpty {
                        Button(words.callIt(showing ? "mac.ph_hide" : "mac.ph_show")) { showing.toggle() }
                        Button(words.callIt("mac.ph_copy")) {
                            SecretClipboard.copy(current)
                            copied = true
                        }
                    }
                    Button(words.callIt("mac.ph_generate")) {
                        typed = LanServer.generateWebhookToken()
                        showing = true
                    }
                }
            }
            if typedTooShort {
                Text(words.callIt("mac.ph_too_short"))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.late)
            }
            Text(words.callIt(copied ? "mac.ph_copied" : "mac.ph_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

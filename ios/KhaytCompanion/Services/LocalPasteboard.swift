import UIKit
import UniformTypeIdentifiers

/// Text from the shop's book put on the pasteboard for THIS phone only:
/// never to the owner's other devices through Universal Clipboard, and gone
/// after five minutes. As a Vault link is copied (`VaultViews.copySecret`).
/// Security review, Dec 9 (LOW 7): a refused expense's details went to the
/// general pasteboard, shared and kept.
enum LocalPasteboard {
    static let lifetime: TimeInterval = 5 * 60

    static func copy(_ text: String, now: Date = Date(), to pasteboard: UIPasteboard = .general) {
        pasteboard.setItems([[UTType.plainText.identifier: text]],
                            options: [.localOnly: true, .expirationDate: now.addingTimeInterval(lifetime)])
    }
}

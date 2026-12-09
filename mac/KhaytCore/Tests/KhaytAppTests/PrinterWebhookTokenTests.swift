import Foundation
import AppKit
import Testing
import KhaytCore
@testable import KhaytApp

/// The printer webhook token field on the Mac (#104, Figma page 39): what
/// Generate makes, the 16-character minimum, the clipboard that forgets, and
/// the save that never writes a short token. Nothing here touches the login
/// Keychain: the paths that seal are held by reading the source.
@MainActor
@Suite(.serialized)
struct PrinterWebhookTokenTests {

    @Test("Generate makes 32 characters from 62, a different one each time")
    func generate() {
        let alphabet = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        var seen = Set<String>()
        for _ in 0..<50 {
            let t = LanServer.generateWebhookToken()
            #expect(t.count == 32)
            #expect(t.allSatisfy { alphabet.contains($0) })
            seen.insert(t)
        }
        #expect(seen.count == 50)
        #expect(LanServer.webhookTokenMinimum == 16)
    }

    @Test("a typed token under 16 keeps Save off; blank keeps the stored one and is never too short")
    func draftRule() {
        var d = OnlinePane.Draft()
        #expect(!d.webhookTokenTooShort, "blank keeps what is stored")
        d.webhookToken = "printhook"
        #expect(d.webhookTokenTooShort)
        d.webhookToken = "   " + String(repeating: "a", count: 15) + "  "
        #expect(d.webhookTokenTooShort, "spaces are not characters")
        d.webhookToken = String(repeating: "a", count: 16)
        #expect(!d.webhookTokenTooShort)
    }

    @Test("Copy marks the secret concealed and takes it off the clipboard, unless something else was copied since")
    func clipboardForgets() {
        let board = NSPasteboard(name: NSPasteboard.Name("khayt-test-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        SecretClipboard.copy("s3cret-token-0123456789", pasteboard: board, after: 3600)
        #expect(board.string(forType: .string) == "s3cret-token-0123456789")
        #expect(board.types?.contains(SecretClipboard.concealed) == true)
        let mark = board.changeCount
        #expect(SecretClipboard.clearIfUnchanged(board, since: mark))
        #expect(board.string(forType: .string) == nil, "gone after its minute")
        // The shop copied something else in the meantime: left alone.
        SecretClipboard.copy("another", pasteboard: board, after: 3600)
        let before = board.changeCount
        board.clearContents(); board.setString("the shop's own copy", forType: .string)
        #expect(!SecretClipboard.clearIfUnchanged(board, since: before))
        #expect(board.string(forType: .string) == "the shop's own copy")
        #expect(SecretClipboard.lifetime == 60)
    }

    @Test("the save seals into the desktop's own key, and the pane passes the field through")
    func sameKeyAsTheDesktop() {
        let server = MenuCoverageTests.source("LanServer.swift")
        #expect(server.contains(#"lan["webhookToken"] = .string(try await Secrets.seal(token, for: build))"#))
        #expect(server.contains("guard token.count >= LanServer.webhookTokenMinimum else {"))
        let pane = MenuCoverageTests.source("OnlinePane.swift")
        #expect(pane.contains("printerWebhookToken: draft.webhookToken,"))
        #expect(pane.contains("!draft.webhookTokenTooShort"))
        // The server reads the same key (`lanApi.webhookToken`), as the desktop writes it.
        #expect(server.contains(#"webhookToken: lan.text("webhookToken")"#))
    }
}

/// On a book on disk, so with the other store-backed tests (serialized).
extension LibraryEditPerfTests {
    @Test("a short token is refused before anything is sealed or written")
    func printerWebhookShortRefusedOnSave() async throws {
        var book = PerfBook.synthesize(models: 1)
        book["settings"] = .object(["lanApi": .object(["enabled": .bool(false), "port": .number(3219)])])
        try await withPerfBook(book) { shop, url in
            await shop.saveLanSettings(enabled: false, port: 3219, pin: "", bindLan: false,
                                       printerWebhookToken: "printhook", opened: nil)
            #expect(shop.settingsProblem == shop.words.callIt("mac.ph_too_short"))
            let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
            guard case .object(let s)? = root["settings"], case .object(let lan)? = s["lanApi"] else {
                Issue.record("no lanApi"); return
            }
            #expect(lan["webhookToken"] == nil, "nothing written")
        }
    }
}

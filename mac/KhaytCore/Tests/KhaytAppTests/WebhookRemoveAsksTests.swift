import Foundation
import Testing
@testable import KhaytApp
@testable import KhaytCore

/// UI review Dec 13, DX1: removing a payment provider's webhook and the WhatsApp reports hook acted in one
/// click, while every other destructive button in the app asks first.
@MainActor
struct WebhookRemoveAsksTests {

    static func source(_ file: String) throws -> String {
        try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/\(file)"), encoding: .utf8)
    }

    @Test("both Remove buttons only ask; the removal runs from the answer")
    func wiring() throws {
        let vp = try Self.source("VaultProductsSheet.swift")
        #expect(!vp.contains("role: .destructive) { Task { await remove(h.provider) } }"), "no one-click provider removal")
        #expect(vp.contains("{ removing = h.provider }"))
        #expect(vp.contains(".askFirst($removing,") && vp.contains("mac.vp_hook_remove_q"))

        let wa = try Self.source("WhatsAppReports.swift")
        #expect(wa.contains("removingHook = \"whatsapp\""))
        #expect(wa.contains(".askFirst($removingHook,") && wa.contains("mac.wa_hook_remove_q"))
        // The write happens once, inside the answer.
        #expect(wa.components(separatedBy: "setWhatsAppHook(appSecret: nil)").count == 2)
    }

    @Test("the questions name what goes and what stops")
    func words() async throws {
        let engine = try KhaytEngine()
        let en = Words(); await en.load("en", engine: engine)
        let ar = Words(); await ar.load("ar", engine: engine)
        #expect(en.callIt("mac.vp_hook_remove_q", ["provider": .string("Salla")]) == "Remove the Salla webhook?")
        #expect(en.callIt("mac.vp_hook_remove_msg", ["provider": .string("Salla")]).contains("Sales and refunds from Salla"))
        #expect(en.callIt("mac.wa_hook_remove_q") == "Remove WhatsApp delivery reports?")
        #expect(ar.callIt("mac.vp_hook_remove_q", ["provider": .string("سلة")]) == "إزالة ربط سلة؟")
        #expect(ar.callIt("mac.wa_hook_remove_q") == "إزالة تقارير تسليم واتساب؟")
    }
}

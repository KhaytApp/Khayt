import SwiftUI
import UIKit
import XCTest
@testable import KhaytCompanion

/// A sheet the person types into holds its swipe and asks "Discard changes?"
/// once something was typed (UI review Dec 13, O3): New order, Edit job,
/// Expense, Add spool, Record payment and the rest were swiped away with what
/// was typed and no question. Every view in Views/ with a text field either
/// guards (`.guardsUnsavedChanges`) or is named below with why it need not.
/// A guarded sheet's Cancel asks too: it goes through `requestDismiss`
/// (the guard's own `cancel:` button), never straight to `dismiss()`.
final class UnsavedSheetsTests: XCTestCase {

    /// Views with a text field that are not a sheet of their own, or whose
    /// sheet guards from the view that holds it.
    static let exempt: [String: String] = [
        "InventoryView": "a search field on a tab",
        "KhaytSearchField": "a search field",
        "PairingView": "the pairing screen, not a sheet; it saves as it is typed",
        "SettingsMacPage": "a Settings page; it saves as it is typed",
        "SettingsPayLinkPage": "a Settings page, saved by its own button on the page",
        "SettingsTeamPage": "a Settings page; its one field is Leave's password, in a system alert, cleared on every answer",
        "SettingsTeamInviteCard": "on the Team page, sent by its own Invite button",
        "SpoolDetailPage": "a page; one number beside its own Adjust button",
        "PortalCard": "a card on the job page, sent by its own button",
        "SpoolReviewForm": "inside AddSpoolSheet, which guards",
        "PlanRowEditor": "inside PaymentPlanSheet, which guards",
    ]

    private struct Body { let name: String; let text: String }

    /// Each top-level `struct … View` of a file and its text.
    private func views() throws -> [Body] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 20)
        var out: [Body] = []
        let head = try NSRegularExpression(pattern: #"^(?:private |fileprivate )?struct (\w+)\b[^\n]*:\s*View\b"#,
                                           options: .anchorsMatchLines)
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            let ns = text as NSString
            let marks = head.matches(in: text, range: NSRange(location: 0, length: ns.length))
            for (i, m) in marks.enumerated() {
                let end = i + 1 < marks.count ? marks[i + 1].range.location : ns.length
                out.append(Body(name: ns.substring(with: m.range(at: 1)),
                                text: ns.substring(with: NSRange(location: m.range.location, length: end - m.range.location))))
            }
        }
        return out
    }

    func testEverySheetWithATextFieldGuardsWhatWasTyped() throws {
        var missing: [String] = [], typing = 0
        for view in try views() where ["TextField(", "TextEditor(", "SecureField("].contains(where: view.text.contains) {
            typing += 1
            if Self.exempt[view.name] != nil { continue }
            if !view.text.contains(".guardsUnsavedChanges(") { missing.append(view.name) }
        }
        XCTAssertGreaterThan(typing, 20, "the text fields moved; this test lost them")
        XCTAssertEqual(missing.sorted(), [], "typed data is lost on a swipe: add .guardsUnsavedChanges(…)")
    }

    func testAGuardedSheetsCancelAsksFirst() throws {
        var straight: [String] = []
        for view in try views() where view.text.contains(".guardsUnsavedChanges(") {
            var text = view.text
            if view.name == "CloudSignInSheet" {
                // "Is this your shop?" takes the form's place in this sheet. Nothing is
                // typed there, and Close is no answer; the form below it still asks.
                let form = try XCTUnwrap(text.range(of: "private var form: some View {"), "the form moved")
                text = String(text[form.lowerBound...])
                XCTAssertTrue(text.contains(".guardsUnsavedChanges("), "the guard is on the form")
            }
            for word in ["common.cancel", "common.close"] where text.contains(#"Button(L10n.tr("\#(word)")) { dismiss() }"#) {
                straight.append("\(view.name): \(word)")
            }
        }
        XCTAssertEqual(straight, [], "Cancel closes without asking: pass cancel: to the guard, or call requestDismiss")
    }

    // ── The guard itself, in a real sheet ─────────────────────────────────

    private final class Typed: ObservableObject { @Published var text = "" }

    private struct Host: View {
        @ObservedObject var typed: Typed
        var body: some View {
            Color.clear.sheet(isPresented: .constant(true)) {
                NavigationStack { TextField("x", text: $typed.text) }
                    .guardsUnsavedChanges(typed.text, cancel: "common.cancel")
            }
        }
    }

    @MainActor
    private func until(_ what: () -> Bool) async {
        for _ in 0..<60 where !what() { try? await Task.sleep(for: .milliseconds(50)) }
    }

    /// Untouched, the sheet swipes away. Typed into, the swipe is held, and
    /// the swipe the system refuses asks "Discard changes?".
    @MainActor
    func testATypedSheetHoldsItsSwipeAndAsks() async throws {
        let typed = Typed()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let root = UIHostingController(rootView: Host(typed: typed))
        window.rootViewController = root
        window.isHidden = false
        defer { window.isHidden = true }
        await until { root.presentedViewController != nil }
        let sheet = try XCTUnwrap(root.presentedViewController, "the sheet opened")
        await until { sheet.presentationController?.delegate.map { "\(type(of: $0))".contains("Proxy") } ?? false }
        XCTAssertFalse(sheet.isModalInPresentation, "nothing typed: it swipes away")
        typed.text = "typed"
        await until { sheet.isModalInPresentation }
        XCTAssertTrue(sheet.isModalInPresentation, "typed: the swipe is held")
        let presentation = try XCTUnwrap(sheet.presentationController)
        presentation.delegate?.presentationControllerDidAttemptToDismiss?(presentation)
        await until { sheet.presentedViewController is UIAlertController }
        let alert = try XCTUnwrap(sheet.presentedViewController as? UIAlertController, "the refused swipe asks")
        XCTAssertEqual(alert.title, L10n.tr("common.discard_changes"))
        XCTAssertEqual(Set(alert.actions.compactMap(\.title)), [L10n.tr("common.discard"), L10n.tr("common.keep_editing")])
    }

    func testTheExemptStillExist() throws {
        let names = Set(try views().map(\.name))
        XCTAssertEqual(Set(Self.exempt.keys).subtracting(names), [], "a renamed view keeps an exemption it no longer needs")
    }
}

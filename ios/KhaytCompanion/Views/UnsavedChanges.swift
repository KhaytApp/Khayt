import SwiftUI
import UIKit

/// A sheet the person types into is not swiped away with what they typed
/// (UI review Dec 13, O3). Once a field differs from how the sheet opened, the
/// swipe is held (`interactiveDismissDisabled`), and a swipe attempt, or
/// Cancel through `requestDismiss`, asks the system question, "Discard
/// changes?", with Discard and Keep Editing. A save that dismisses the sheet
/// itself is never asked.
///
/// `fields`: what the person can change, as one value (`[AnyHashable]` for
/// several). The baseline is taken
/// the first time `ready` is true (a sheet that loads its values first says
/// so), so loading never reads as an edit.
///
/// `cancel`: the key of the sheet's Cancel (or Close), which the guard puts
/// in the toolbar itself, so it always asks; the sheet has none of its own.
/// A Cancel elsewhere in the sheet calls `requestDismiss`.
extension View {
    func guardsUnsavedChanges<Fields: Equatable>(_ fields: Fields, ready: Bool = true, cancel: String? = nil,
                                                 onDiscard: (() -> Void)? = nil) -> some View {
        modifier(UnsavedChangesGuard(fields: fields, ready: ready, cancel: cancel, onDiscard: onDiscard))
    }
}

/// Cancel in a guarded sheet: asks first when something was typed.
struct RequestDismissAction {
    fileprivate let run: () -> Void
    func callAsFunction() { run() }
}

private struct RequestDismissKey: EnvironmentKey {
    static let defaultValue: RequestDismissAction? = nil
}

extension EnvironmentValues {
    /// Set inside a guarded sheet. Outside one it is nil: use `dismiss`.
    var requestDismiss: RequestDismissAction? {
        get { self[RequestDismissKey.self] }
        set { self[RequestDismissKey.self] = newValue }
    }
}

private struct UnsavedChangesGuard<Fields: Equatable>: ViewModifier {
    let fields: Fields
    let ready: Bool
    let cancel: String?
    let onDiscard: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var baseline: Fields?
    @State private var asking = false

    private var isDirty: Bool { baseline.map { $0 != fields } ?? false }

    private func request() { if isDirty { asking = true } else { dismiss() } }

    func body(content: Content) -> some View {
        content
            .toolbar {
                if let cancel {
                    ToolbarItem(placement: .cancellationAction) { Button(L10n.tr(cancel)) { request() } }
                }
            }
            .environment(\.requestDismiss, RequestDismissAction { request() })
            .interactiveDismissDisabled(isDirty)
            .background(SwipeAttemptReader { if isDirty { asking = true } })
            .confirmationDialog(L10n.tr("common.discard_changes"), isPresented: $asking, titleVisibility: .visible) {
                Button(L10n.tr("common.discard"), role: .destructive) {
                    onDiscard?()
                    dismiss()
                }
                Button(L10n.tr("common.keep_editing"), role: .cancel) {}
            }
            // After the sheet's own onAppear has put its values in.
            .task { takeBaseline() }
            .onChange(of: ready) { takeBaseline() }
    }

    private func takeBaseline() {
        if ready, baseline == nil { baseline = fields }
    }
}

/// Hears a swipe the held sheet refused (`presentationControllerDidAttemptToDismiss`).
/// SwiftUI keeps its own delegate on the sheet's presentation controller; this
/// sits in front of it and forwards everything, so the sheet's binding still
/// clears when it closes.
private struct SwipeAttemptReader: UIViewControllerRepresentable {
    let onAttempt: () -> Void

    func makeUIViewController(context: Context) -> Reader { Reader(onAttempt) }
    func updateUIViewController(_ reader: Reader, context: Context) { reader.proxy.onAttempt = onAttempt }

    final class Reader: UIViewController {
        let proxy: Proxy
        init(_ onAttempt: @escaping () -> Void) {
            proxy = Proxy(onAttempt)
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { fatalError("not used") }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            var top: UIViewController = self
            while let parent = top.parent { top = parent }
            guard let presentation = top.presentationController,
                  presentation.delegate !== proxy else { return }
            proxy.original = presentation.delegate
            presentation.delegate = proxy
        }
    }

    final class Proxy: NSObject, UIAdaptivePresentationControllerDelegate {
        weak var original: UIAdaptivePresentationControllerDelegate?
        var onAttempt: () -> Void
        init(_ onAttempt: @escaping () -> Void) { self.onAttempt = onAttempt }

        override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || (original?.responds(to: selector) ?? false)
        }

        override func forwardingTarget(for selector: Selector!) -> Any? {
            original?.responds(to: selector) == true ? original : nil
        }

        func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) {
            original?.presentationControllerDidAttemptToDismiss?(presentationController)
            onAttempt()
        }
    }
}

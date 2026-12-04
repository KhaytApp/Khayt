import SwiftUI

/// The label scanner, from wherever the work is (Dec 3 review, item 7;
/// signed frames 320:165 A–C): a job's page, a spool's page, a floor
/// phone's screen. The same scanner as Home's +, and the same reading
/// (`KhaytAPIClient.followLabel`): a spool's label opens that spool, a
/// job's label that job, and anything else is said. It finds; it changes
/// nothing. Needs a `NavigationStack` around it to open what it found.
struct LabelScanning: ViewModifier {
    @EnvironmentObject private var api: KhaytAPIClient
    @Binding var isPresented: Bool
    @State private var openOrder: QueueOrder?
    @State private var openSpool: InventorySpool?
    @State private var problem: String?

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $isPresented) {
                LabelScanner { code in Task { await follow(code) } }
            }
            .navigationDestination(item: $openOrder) { OrderDetailPage(order: $0, facts: nil) {} }
            .navigationDestination(item: $openSpool) { SpoolDetailPage(spool: $0) }
            .alert(problem ?? "", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
                Button(L10n.tr("common.close"), role: .cancel) {}
            }
    }

    private func follow(_ code: String) async {
        switch await api.followLabel(code) {
        case .order(let o): openOrder = o
        case .spool(let s): openSpool = s
        case .refused(let why): problem = why
        }
    }
}

extension View {
    func labelScanning(isPresented: Binding<Bool>) -> some View { modifier(LabelScanning(isPresented: isPresented)) }
}

/// The toolbar's Scan button (frames A and B).
struct ScanLabelToolbarButton: View {
    @Binding var scanning: Bool
    var body: some View {
        Button { scanning = true } label: { Image(systemName: "qrcode.viewfinder") }
            .accessibilityLabel(L10n.tr("scan.label.title"))
    }
}

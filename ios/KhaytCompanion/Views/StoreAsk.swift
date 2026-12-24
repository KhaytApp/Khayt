import SwiftUI

/// "At the store, this order was refunded… Ask the customer for 115 SAR
/// anyway?": the one question before a store order's money is asked for.
struct StoreQuestion: Identifiable {
    let id = UUID()
    let text: String
    let go: () -> Void
}

extension View {
    func asksAboutStore(_ question: Binding<StoreQuestion?>) -> some View {
        alert(question.wrappedValue?.text ?? "",
              isPresented: Binding(get: { question.wrappedValue != nil }, set: { if !$0 { question.wrappedValue = nil } }),
              presenting: question.wrappedValue) { q in
            Button(L10n.tr("store.ask_go")) { q.go() }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        }
    }
}

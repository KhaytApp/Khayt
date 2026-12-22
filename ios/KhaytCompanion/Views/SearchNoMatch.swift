import SwiftUI

/// A list's search found nothing: "No results for “…”" in the app's own
/// language. The system's `ContentUnavailableView.search` reads the phone's
/// language, not the one chosen in Settings (release review, Dec 18).
struct SearchNoMatch: View {
    let query: String

    var body: some View {
        ContentUnavailableView(L10n.format("orders.no_match", query), systemImage: "magnifyingglass")
    }
}

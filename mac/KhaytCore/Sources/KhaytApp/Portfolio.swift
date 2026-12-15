import SwiftUI
import AppKit
import KhaytCore

/// Photographs of work the shop has finished.
///
/// Every photo on every job, flattened into one grid — which is what makes it a
/// portfolio rather than a folder. A shop showing somebody what it can do does
/// not want to open nineteen orders.
///
/// ── WHERE THE PICTURES ARE ────────────────────────────────────────────────
///
/// Two places, and the split is Khayt's rather than this app's. A thumbnail is
/// a data URL stored INSIDE the job record, so the grid draws with no file
/// access at all — that is what makes this screen work on a book opened
/// read-only. The full-size photo is a file in `order-photos/` beside the
/// store, written when the photo was added, and is only touched when somebody
/// asks to open one.
struct Portfolio: View {
    @Bindable var shop: Shop


    /// THE WINDOW'S search field, not one of this screen's own.
    ///
    /// It was written with a `.searchable` of its own, which would have put a
    /// second `NSSearchField` in a window that already has one. That is worth
    /// not doing on its own terms — the prompt belongs to the shelf, and
    /// `ShopWindow.searchPrompt` names it — and every other screen here reads
    /// `shop.search` the same way.
    ///
    /// It is NOT, as an earlier version of this comment claimed, the cause of
    /// the `_postWindowNeedsUpdateConstraints` abort in the screenshot runner.
    /// A bisect put that crash on a commit predating this screen entirely; the
    /// trigger is the dark-to-light appearance switch, where a search field
    /// attaches its cancel-button cell mid-draw — so dark and light are two
    /// runs now rather than one. Left written down because the wrong story was
    /// convincing enough to be believed twice.
    private var shown: [Shop.Snapshot] {
        let term = shop.search.trimmingCharacters(in: .whitespaces).lowercased()
        guard !term.isEmpty else { return shop.snapshots }
        return shop.snapshots.filter {
            $0.project.lowercased().contains(term) || $0.orderId.lowercased().contains(term)
        }
    }

    var body: some View {
        Group {
            if shop.snapshots.isEmpty {
                // ── AND A WAY TO ACT ON IT ────────────────────────────
                //
                // `pf.empty` says "add a photo to a completed order" and this
                // screen used to stop there — on a Mac where nothing could add
                // one at all. Reported as exactly that question. The photo is
                // added on the job, so the empty state goes there.
                EmptyHere(title: shop.words.callIt("pf.empty"),
                          message: shop.canWrite ? shop.words.callIt("mac.photo_where") : nil,
                          mark: .portfolio) {
                    if shop.canWrite {
                        Button(shop.words.callIt("mac.show_finished_jobs")) {
                            shop.shelf = .jobs(.completed)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
            } else if shown.isEmpty {
                NothingMatched(shop: shop, mark: .portfolio)
            } else {
                // §10: tiles multiply. `.adaptive(minimum: 180, maximum: 260)`
                // grew each photograph on a wide display instead of putting
                // more of the shop's history on screen — see the note in
                // `Catalogue.grid`, and `Wide.grid` for the arithmetic.
                GeometryReader { geometry in
                    ScrollView {
                        LazyVGrid(columns:
                                    Wide.grid(across: geometry.size.width - Metric.screen * 2),
                                  alignment: .leading,
                                  spacing: Wide.tileGap) {
                            ForEach(shown) { snap in cell(snap) }
                        }
                        .padding(Metric.screen)
                    }
                    .background(Khayt.ground)
                }
            }
        }
    }

    @ViewBuilder
    private func cell(_ snap: Shop.Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            // The library's own thumbnail view: loaded off the main thread and
            // cached, which a grid of a shop's whole history needs as much as
            // the model grid does.
            // ── SIZED THE WAY THE LIBRARY SIZES ITS TILES ────────────────
            //
            // THE PREVIOUS ATTEMPT AT THIS DID NOT WORK, and the changelog said
            // it did. `.frame(maxWidth: .infinity)` was added on the reasoning
            // that `.clipped()` clips the drawing and not the layout — which is
            // true, and was not the cause. Photographed afterwards, the grid
            // still hung off both edges of the pane: the first card's title
            // still read "urbine bracket", cut by the sidebar, and measuring it
            // put the card's left border about twenty-three points outside the
            // pane it is supposed to be inside.
            //
            // What is certain from that measurement: the columns are the right
            // width (six at 187.8pt, pitch 200) and the CELLS are wider than
            // their columns, so each is centred and the outer two hang off the
            // ends. What is NOT certain is which modifier makes the cell wider,
            // and guessing again is how this file would collect a third wrong
            // explanation.
            //
            // So it copies `LibraryGrid`, which draws the same `Thumbnail` in
            // the same kind of adaptive grid in this same app and has never
            // overflowed. It constrains BOTH axes from the offered width —
            // `aspectRatio(_:contentMode: .fit)` — rather than pinning a height
            // and hoping the width follows.
            //
            // Verify in a photograph before believing it.
            Thumbnail(source: snap.thumb.map(ThumbnailSource.inlineData))
                .aspectRatio(3 / 2, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 1) {
                Text(snap.project.isEmpty ? snap.orderId : snap.project)
                    .font(TypeScale.body()).lineLimit(1)
                Text(snap.orderId + (snap.date.isEmpty ? "" : " · " + snap.date))
                    .font(TypeScale.caption()).monospacedDigit().foregroundStyle(Khayt.faint).lineLimit(1)
            }
            .padding(.horizontal, 8).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .card(padding: 0)
        .contentShape(RoundedRectangle(cornerRadius: 8))
        .help(snap.project)
        .onTapGesture(count: 2) { shop.openPhoto(snap) }
        .contextMenu {
            Button(shop.words.callIt("mac.open")) { shop.openPhoto(snap) }
                .disabled(snap.file == nil)
            Button(shop.words.callIt("mac.reveal")) { shop.revealPhoto(snap) }
                .disabled(snap.file == nil)
            // The same action the job offers, where the good photos are seen
            // side by side.
            if let job = shop.orders.first(where: { $0.id == snap.orderId }),
               shop.canUseAsProductPhoto(job) {
                Button(shop.words.callIt("mac.use_as_product_photo")) {
                    Task { await shop.useAsProductPhoto(snap) }
                }
            }
            Divider()
            // In the menu rather than the toolbar: the toolbar belongs to the
            // window, and a screen that adds to it is a screen that can rebuild
            // it from underneath itself.
            Button(shop.words.callIt("pf.reveal_folder")) { shop.revealPhotoFolder() }
                .disabled(shop.photoFolder == nil)
        }
    }
}

import SwiftUI
import KhaytCore

/// What the shop sells.
///
/// Not the print library — that is the files. This is the catalogue: the things
/// a shop has decided are products, with a price it stands behind. On this book
/// it is the Saudi kings series, and it feeds the storefront, which is why the
/// price shown here is the one the shared rule computes rather than whatever
/// number is nearest to hand.
///
/// A PRICE HAS A REASON AND THE REASON IS SHOWN. `lib/product-price.js`
/// answers with a source as well as a figure — a typed override, a rounded
/// figure, or the calculated one — and a price whose provenance is not stated
/// is a price nobody can check.
struct Catalogue: View {
    @Bindable var shop: Shop
    @SceneStorage("catalogue.columns") private var columns: TableColumnCustomization<KhaytEngine.CatalogueRow>
    /// Table or grid, remembered per window.
    ///
    /// ── WHY THE CATALOGUE OF ALL SCREENS GETS A GRID ──────────────────────
    ///
    /// The library's grid was argued for on one line: *a print shop recognises
    /// a model by looking at it*. That argument is STRONGER here and the screen
    /// did not have it — these are the things a shop photographs and sells, and
    /// they were five columns of text. A shop scanning for "the one with the
    /// palm" was reading names.
    ///
    /// The table stays and stays the default: it is the only view that shows
    /// margin and weight side by side, which is what pricing work needs.
    @SceneStorage("catalogue.layout") private var layout: Layout = .table
    /// The selected product — `Shop.catalogueSelection`, so File ▸ Duplicate
    /// acts on the row the shop is looking at.
    private var selection: KhaytEngine.CatalogueRow.ID? {
        get { shop.catalogueSelection }
        nonmutating set { shop.catalogueSelection = newValue }
    }
    @State private var order: [KeyPathComparator<KhaytEngine.CatalogueRow>] =
        [.init(\.final, order: .reverse)]

    enum Layout: String { case table, grid }

    var body: some View {
        content
            .shopSheet(isPresented: $shop.showingOnlineOrders) { OnlineOrdersSheet(shop: shop) }
            .shopSheet(isPresented: $shop.showingWebStore) { WebStoreSheet(shop: shop) }
            .screenToolbar {
                ToolbarItem {
                    Picker("", selection: $layout) {
                        Image(systemName: "list.bullet").tag(Layout.table)
                            .help(shop.words.callIt("mac.view_list"))
                        Image(systemName: "square.grid.2x2").tag(Layout.grid)
                            .help(shop.words.callIt("mac.view_grid"))
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                // ── WHAT THE STOREFRONT HAS SENT ────────────────────────
                //
                // Here rather than on Integrations, where the address to paste
                // into a storefront lives, because the question an incoming
                // order raises is *do I already have this made?* — and that is
                // the row above. Shown only to a shop that has a cloud; one
                // without a storefront should not be offered a queue it does
                // not have.
                // ── WHAT THE WEB STORE LISTS ───────────────────────────
                //
                // On the catalogue because that is what it publishes. It was
                // only in the desktop's Storefront dialog, so a shop on the Mac
                // had no way to put a product on its web store at all.
                if shop.cloudConnected {
                    ToolbarItem {
                        Button {
                            shop.showingWebStore = true
                        } label: {
                            Label(shop.words.callIt("mac.ws_button"), systemImage: "storefront")
                        }
                        .help(shop.words.callIt("mac.ws_button"))
                    }
                }
                if shop.cloudConnected {
                    ToolbarItem {
                        Button {
                            shop.showingOnlineOrders = true
                        } label: {
                            Label(shop.words.callIt("mac.online_orders"),
                                  systemImage: "tray.and.arrow.down")
                        }
                        .help(shop.words.callIt("mac.online_orders"))
                    }
                }
                ToolbarItem {
                    Button {
                        shop.editingProduct = shop.newProduct()
                    } label: {
                        Label(shop.words.callIt("mac.new_product"), systemImage: "plus")
                    }
                    // A sample book is not the shop's to add to.
                    .disabled(!shop.canMoveJobs)
                    .help(shop.words.callIt("mac.new_product"))
                }
            }
    }

    @ViewBuilder private var content: some View {
        VStack(spacing: 0) {
            // Above both layouts, because the chips narrow the CATALOGUE and
            // not the table: a filter that survived switching to the grid and a
            // filter that did not would be two filters.
            // ── PRICES THAT WAIT FOR THE SHOP ──────────────────────────
            //
            // Two ways a price could move without anybody typing it: products
            // costed on a spool size that has since changed, and a live store
            // about to publish a price the shop did not set. Neither is done
            // on its own any more; each is said here, with the way to review.
            // (The spool-size one is the window's now — `SpoolRepairBanner`.)
            PriceHoldBanner(shop: shop)
            CatalogueFilterBar(shop: shop)
            switch layout {
            case .table: table
            case .grid:  grid
            }
        }
    }

    /// Open one for editing. Shared by the table and the grid so the two cannot
    /// come to disagree about what a double-click does.
    private func edit(_ id: KhaytEngine.CatalogueRow.ID) {
        guard shop.canMoveJobs else { return }
        Task {
            guard let product = await shop.productForEditing(id) else { return }
            shop.editingProduct = product
        }
    }

    // MARK: - The grid

    private var grid: some View {
        // §10: TILES MULTIPLY, THEY DO NOT INFLATE.
        //
        // `.adaptive` does the opposite — it takes the remainder and shares it
        // out among the columns, so on a Studio Display a product photograph
        // was drawn at 260pt instead of another two products being on screen.
        // A 260-point photograph is the same picture with the row half as
        // useful. `Wide.grid` is the same arithmetic `LibraryGrid` uses.
        GeometryReader { geometry in
        ScrollView {
            LazyVGrid(columns: Wide.grid(across: geometry.size.width - Metric.screen * 2),
                      alignment: .leading,
                      spacing: Wide.tileGap) {
                ForEach(shop.shownProducts.sorted(using: order)) { row in
                    ProductCell(row: row, shop: shop, selected: selection == row.id)
                        .onTapGesture(count: 2) { edit(row.id) }
                        .onTapGesture { selection = row.id }
                        .contextMenu { menu(for: row) }
                }
            }
            .padding(Metric.screen)
        }
        .background(Khayt.ground)
        .overlay { emptyState }
        .shopSheet(item: $counting) { row in
            CountTheShelf(shop: shop, row: row)
        }
        .modifier(SellFromShelf(shop: shop, selling: $selling))
        .confirmationDialog(
            shop.words.callIt("mac.delete_product_q", ["name": .string(deleting?.name ?? "")]),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.delete_product"), role: .destructive) {
                guard let row = deleting else { return }
                deleting = nil
                Task {
                    if selection == row.id { selection = nil }
                    await shop.deleteProduct(row.id)
                }
            }
        } message: {
            // Khayt's own sentence, which names what SURVIVES as well as what
            // goes: the photo is removed, past invoices are kept. That second
            // half is the one a shop actually worries about.
            Text(shop.words.callIt("pe.delete_q"))
        }
        }
    }

    @ViewBuilder private func menu(for row: KhaytEngine.CatalogueRow) -> some View {
        Button(shop.words.callIt("mac.edit_product") + "\u{2026}") { edit(row.id) }
            .disabled(!shop.canMoveJobs)
        Button(shop.words.callIt("mac.job_from_product") + "\u{2026}") { take(row.id) }
            .disabled(!shop.canMoveJobs)
        Button(shop.words.callIt("mac.count_the_shelf") + "\u{2026}") { counting = row }
            .disabled(!shop.canMoveJobs)
        // Only where there is something to sell. A shop with nothing counted
        // is making this to order, and an action that refuses is worse than
        // one that is not offered.
        if (shop.stockCount(of: row.id) ?? 0) > 0 {
            Button(shop.words.callIt("mac.sell_from_shelf")) { selling = row }
                .disabled(!shop.canMoveJobs)
        }
        Divider()
        // Asked for, and answered, on the row the shop pressed — never on a
        // selection that might have moved under them.
        Button(shop.words.callIt("mac.delete_product") + "\u{2026}", role: .destructive) {
            deleting = row
        }
        .disabled(!shop.canMoveJobs)
    }

    /// The product the shop has asked to delete, held until they say yes.
    @State private var deleting: KhaytEngine.CatalogueRow?
    /// The product whose shelf is being counted. Its own sheet rather than a
    /// field on the product editor, and that is the rule rather than a layout
    /// choice — see `Shop.recordStockCount`: a count is dated when the shop
    /// SAYS so, and putting it in the product's Save would re-assert every
    /// count whenever somebody opened a product to change its price.
    @State private var counting: KhaytEngine.CatalogueRow?
    /// The product being sold off the shelf. Confirmed rather than done on the
    /// press: it writes an order and takes a piece off the count, and neither
    /// is something to discover having happened.
    @State private var selling: KhaytEngine.CatalogueRow?


    /// Take a job from one, rather than typing out what the shop already makes.
    ///
    /// The point is not the typing. A job taken this way carries `productId`,
    /// which is what the catalogue counts to say this product has been made 14
    /// times and earned 6,300 — a hand-typed job that happens to match is not
    /// counted, and the figures on this screen are quietly short by it.
    private func take(_ id: KhaytEngine.CatalogueRow.ID) {
        guard shop.canMoveJobs else { return }
        Task {
            guard let product = await shop.productForEditing(id) else { return }
            shop.takeJob(from: product)
        }
    }

    /// Nothing here, or nothing matching — two different things to say.
    ///
    /// A shop that has typed a search and sees "No catalogue yet" has been told
    /// its products are gone.
    @ViewBuilder private var emptyState: some View {
        if shop.catalogueRows.isEmpty {
            EmptyHere(title: shop.words.callIt("mac.no_products"),
                      message: shop.words.callIt("mac.no_products_hint"), mark: .catalogue) {
                EmptyAction(shop: shop, title: "mac.new_product") { shop.editingProduct = shop.newProduct() }
            }
        } else if shop.shownProducts.isEmpty {
            NothingMatched(shop: shop, mark: .catalogue)
        }
    }

    // MARK: - The table

    private var table: some View {
        Table(shop.shownProducts.sorted(using: order), selection: $shop.catalogueSelection,
              sortOrder: $order, columnCustomization: $columns) {
            // `pe.name`. This column holds a product's name; `cat.title` is
            // what the whole screen is called, and "Product Catalog" as the
            // heading over a column of product names reads as a mistake
            // because it is one.
            TableColumn(shop.words.callIt("pe.name"), value: \.name) { row in
                VStack(alignment: .leading, spacing: 1) {
                    // A product with no name in any language reads as blank in
                    // Khayt too; saying so beats a row that looks lost.
                    Text(row.name.isEmpty ? shop.words.callIt("mac.unnamed") : row.name)
                        .lineLimit(1)
                        .foregroundStyle(row.name.isEmpty ? AnyShapeStyle(.secondary)
                                                          : AnyShapeStyle(.primary))
                    if !row.description.isEmpty {
                        Text(row.description).font(TypeScale.caption()).foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
            .width(min: 180, ideal: 280)

            TableColumn(shop.words.callIt("mac.price"), value: \.final) { row in
                VStack(alignment: .trailing, spacing: 1) {
                    Text(Money.text(row.final, shop.currency)).moneyStyle()
                    // WHY that number. A rounded price that matches the
                    // calculated one says "calculated", because saying
                    // "rounded" of a figure that did not move is noise.
                    if let missing = shop.noFilamentPriceLine(row.id) {
                        Text(missing).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                            .lineLimit(1).help(missing)
                    } else {
                        Text(Self.reasonLine(row, shop.words, currency: shop.currency))
                            .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .width(min: 110, ideal: 140)
            .alignment(.trailing)

            // MARKUP, not margin: `defaultMargin` is the percentage added ON
            // COST. Called "Margin", a product priced at 30% on cost read as
            // 30% of its price when it was 23%.
            TableColumn(shop.words.callIt("mac.markup"), value: \.marginSort) { row in
                Text(verbatim: row.margin.map { shop.words.numeral(Int($0)) + "%" } ?? "—")
                    .moneyStyle().foregroundStyle(.secondary)
            }
            .width(min: 70, ideal: 88)
            .alignment(.trailing)

            // ── PER PRINTER HOUR ─────────────────────────────────────────
            //
            // The shop has one printer, so the column that decides what to
            // sell is not the price or the markup but what an hour of machine
            // time earns. `lib/profit-per-hour.js`; a dash for a product with
            // no hours or no price, which has no rate rather than a zero one.
            TableColumn(shop.words.callIt("mac.pph_column"), value: \.perHourSort) { row in
                Text(PerHour.text(row.perHour, shop))
                    .moneyStyle()
                    .foregroundStyle(row.perHour == nil ? AnyShapeStyle(Khayt.faint)
                                     : (row.perHour ?? 0) < 0 ? AnyShapeStyle(Khayt.late)
                                     : AnyShapeStyle(.primary))
                    .help(shop.words.callIt("mac.pph_column_help"))
            }
            .width(min: 80, ideal: 100)
            .alignment(.trailing)
            .customizationID("perHour")

            TableColumn(shop.words.callIt("mac.weight"), value: \.weightSort) { row in
                Text(row.weightGrams.map { "\(Int($0)) \(shop.words.callIt("common.grams"))" } ?? "—")
                    .moneyStyle()
            }
            .width(min: 72, ideal: 90)
            .alignment(.trailing)

            // ── WHAT IS ALREADY PRINTED AND BOXED ────────────────────────
            //
            // A shop that prints a batch to sell from a shelf has nowhere in
            // this app to say so: every figure in the catalogue is about
            // making one, and none of them is about having one.
            //
            // A DASH rather than a zero for a product nobody has counted,
            // which is the distinction the rest of this app keeps everywhere
            // else: zero on the shelf is a shop that counted and found none,
            // and a dash is a shop that does not stock this at all. They are
            // different sentences and only one of them means "print more".
            TableColumn(shop.words.callIt("mac.on_the_shelf")) { row in
                if let count = shop.stockCount(of: row.id) {
                    Text("\(count)")
                        .moneyStyle()
                        .foregroundStyle(count == 0 ? AnyShapeStyle(Khayt.attention)
                                                    : AnyShapeStyle(.primary))
                        .help(shop.stockCountedAt(of: row.id)
                              .flatMap(Order.day)
                              .map { shop.words.callIt("mac.counted_on", [
                                  "date": .string(shop.words.say(
                                      $0, Date.FormatStyle(date: .abbreviated, time: .omitted))),
                              ]) } ?? "")
                } else {
                    Text("—").foregroundStyle(.quaternary)
                }
            }
            .width(min: 72, ideal: 92)
            .alignment(.trailing)
            .customizationID("shelf")

            TableColumn(shop.words.callIt("plib.material"), value: \.material) { row in
                Text(row.material.isEmpty ? "—" : row.material).lineLimit(1)
                    .foregroundStyle(.secondary)
            }
            .width(min: 90, ideal: 130)
        }
        .tableStyle(.inset(alternatesRowBackgrounds: false))
        // As every other table in the app: the ground shows through.
        .scrollContentBackground(.hidden)
        .background(Khayt.ground)
        .contextMenu(forSelectionType: KhaytEngine.CatalogueRow.ID.self) { ids in
            if let id = ids.first {
                Button(shop.words.callIt("mac.edit_product") + "\u{2026}") { edit(id) }
                    .disabled(!shop.canMoveJobs)
                Button(shop.words.callIt("mac.job_from_product") + "\u{2026}") { take(id) }
                    .disabled(!shop.canMoveJobs)
                Button(shop.words.callIt("mac.count_the_shelf") + "\u{2026}") {
                    counting = shop.catalogueRows.first { $0.id == id }
                }
                .disabled(!shop.canMoveJobs)
                if (shop.stockCount(of: id) ?? 0) > 0 {
                    Button(shop.words.callIt("mac.sell_from_shelf")) {
                        selling = shop.catalogueRows.first { $0.id == id }
                    }
                    .disabled(!shop.canMoveJobs)
                }
                Divider()
                Button(shop.words.callIt("mac.delete_product") + "\u{2026}", role: .destructive) {
                    deleting = shop.catalogueRows.first { $0.id == id }
                }
                .disabled(!shop.canMoveJobs)
            }
        } primaryAction: { ids in
            if let id = ids.first { edit(id) }
        }
        .overlay { emptyState }
        .confirmationDialog(
            shop.words.callIt("mac.delete_product_q", ["name": .string(deleting?.name ?? "")]),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.delete_product"), role: .destructive) {
                guard let row = deleting else { return }
                deleting = nil
                Task {
                    if selection == row.id { selection = nil }
                    await shop.deleteProduct(row.id)
                }
            }
        } message: {
            // Khayt's own sentence, which names what SURVIVES as well as what
            // goes: the photo is removed, past invoices are kept. That second
            // half is the one a shop actually worries about.
            Text(shop.words.callIt("pe.delete_q"))
        }
    }

    /// Khayt's own words for where a price came from.
    ///
    /// The choice is `lib/product-price.js`'s `describe`, made once and carried
    /// on the row. It used to be made again here in Swift, correctly — and that
    /// is the problem with it: a rule written down twice is a rule that can
    /// disagree with itself later, and the copy that drifts is the one nobody
    /// is looking at.
    static func reason(_ row: KhaytEngine.CatalogueRow) -> String { row.reason }

    /// That reason as a FINISHED line.
    ///
    /// ── A PREFIX IS NOT A SENTENCE ─────────────────────────────────────────
    ///
    /// `pe.price_is_rounded` is "Rounded from" — and it is "Gerundet von",
    /// "Arrondi depuis", "مُقرَّب من" in the other eight. Every one of them is a
    /// PREFIX that names a figure, and the Electron app supplies the figure:
    /// `(${why} · ${fmtPrice(r.basePrice)})` in `renderer/inventory.js`.
    ///
    /// This app printed the prefix alone. The first time the catalogue was ever
    /// photographed, nineteen of its twenty rows read "Rounded from" and
    /// stopped — pointing at a number the screen never showed, and the one
    /// figure a shop needs to tell a rounded price from a calculated one.
    ///
    /// `base` was already on the row. Only the sentence was missing.
    static func reasonLine(_ row: KhaytEngine.CatalogueRow,
                           _ words: Words, currency: String) -> String {
        let said = words.callIt(row.reason)
        // Only the rounding reason names another number. "Calculated" and
        // "Your own price" are whole sentences, and appending a figure to
        // either would state the price twice.
        guard row.reason == "pe.price_is_rounded" else { return said }
        return "\(said) \(Money.text(row.base, currency))"
    }
}

extension KhaytEngine.CatalogueRow {
    /// A table sorts on a value, and a missing margin must sort as absent
    /// rather than as zero — a product with no margin set is not the cheapest.
    var marginSort: Double { margin ?? -1 }
    var weightSort: Double { weightGrams ?? -1 }
    /// No rate sorts below every real one, including a loss — it is unknown,
    /// not the worst.
    var perHourSort: Double { perHour ?? -.greatestFiniteMagnitude }
}

/// One product, as a card.
///
/// The photo carries the cell and the price sits under it, because those are
/// the two things a shop looks for. Margin and weight are the table's job —
/// putting all five figures on a card makes it a table row with a picture.
private struct ProductCell: View {
    let row: KhaytEngine.CatalogueRow
    let shop: Shop
    let selected: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // THE SQUARE DECIDES THE SIZE, NEVER THE PHOTO. A `scaledToFill`
            // image inside the stack reported the size it FILLED, so a tile
            // with a landscape photo came out wider than its neighbours and
            // pushed the row out of line. The photo is an overlay on a square
            // that takes the column's width, and is clipped to it.
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(.quaternary.opacity(0.4))
                .aspectRatio(1, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .overlay {
                    if let image = Self.picture(row.thumbnail) {
                        Image(nsImage: image)
                            .resizable().scaledToFill()
                    } else {
                        // Not a broken-image glyph: a product with no photo is
                        // the ordinary case in a shop that has not got round
                        // to it, and drawing it as a fault makes the whole
                        // grid look wrong.
                        Image(systemName: "shippingbox")
                            .font(TypeScale.glyph(28)).foregroundStyle(Khayt.faint)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(selected ? Color.accentColor : .clear, lineWidth: 3)
            }

            Text(row.name.isEmpty ? shop.words.callIt("mac.unnamed") : row.name)
                .lineLimit(2).font(TypeScale.body())
                .foregroundStyle(row.name.isEmpty ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
            Text(Money.text(row.final, shop.currency))
                .moneyStyle().font(TypeScale.body()).foregroundStyle(.secondary)
            if let missing = shop.noFilamentPriceLine(row.id) {
                Text(missing).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .lineLimit(2).help(missing)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The shop's photo, decoded from the data URI on the record.
    ///
    /// Nil for anything that is not one. `CatalogueRow.thumbnail` has already
    /// refused everything but `data:image/`, so this is the second of the two
    /// gates rather than the only one.
    static func picture(_ uri: String) -> NSImage? {
        guard let comma = uri.firstIndex(of: ","), uri.hasPrefix("data:image/") else { return nil }
        let encoded = String(uri[uri.index(after: comma)...])
        guard let data = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters) else { return nil }
        return NSImage(data: data)
    }
}

/// How many of this are printed, boxed and ready to post.
///
/// ── ITS OWN SHEET, AND THAT IS THE RULE ───────────────────────────────────
///
/// A count is dated when the shop says it counted — see
/// `Shop.recordStockCount` for why dating it on CHANGE reproduces the exact
/// bug the timestamp exists to fix. So it cannot live in the product editor,
/// whose Save writes every field: opening a product to fix a typo in its name
/// would re-assert a count nobody had checked.
struct CountTheShelf: View {
    @Bindable var shop: Shop
    let row: KhaytEngine.CatalogueRow
    @Environment(\.dismiss) private var dismiss
    @State private var typed = ""
    @State private var askingNotStocked = false
    @FocusState private var focused: Bool

    private var count: Int? {
        let tidy = typed.trimmingCharacters(in: .whitespaces)
        return tidy.isEmpty ? nil : Int(tidy)
    }

    var body: some View {
        // `SheetFrame`, like every other sheet in this app: a sheet cannot be
        // moved, so one taller than the screen hides its own buttons.
        SheetFrame(width: 420) {
            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("mac.count_the_shelf")).font(TypeScale.title())
                Text(row.name).font(TypeScale.body()).foregroundStyle(.secondary).lineLimit(1)
            }

            LabeledContent(shop.words.callIt("mac.on_the_shelf")) {
                TextField("", text: $typed)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 90)
                    .focused($focused)
                    .multilineTextAlignment(.leading)
            }

            // WHAT THE NUMBER IS FOR, because it is not obvious that this
            // reaches a customer. A count published here is what a storefront
            // uses to say a piece can be posted today rather than printed to
            // order.
            Text(shop.words.callIt("mac.shelf_hint"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if let at = shop.stockCountedAt(of: row.id).flatMap(Order.day) {
                Text(shop.words.callIt("mac.counted_on", [
                    "date": .string(shop.words.say(
                        at, Date.FormatStyle(date: .abbreviated, time: .omitted))),
                ]))
                .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
            }

            // ── WHAT THIS SHOP HAS SOLD OFF ITS OWN SHELF ────────────────
            //
            // Here because this is where somebody is standing when they ask
            // it: counting the shelf is exactly the moment "and how many went
            // out?" comes up.
            //
            // AND IT SAYS WHOSE SALES THEY ARE. Khayt sees what it recorded —
            // pieces handed over a counter. A piece bought through the shop's
            // online store is the storefront's to count, because the feed runs
            // one way, and a figure that quietly left those out would be read
            // as the whole picture.
            let sold = shop.soldFromShelf(row.id)
            if sold > 0 {
                Divider()
                Text(shop.words.callIt("mac.sold_here_n", ["n": .number(Double(sold))]))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                Text(shop.words.callIt("mac.sold_here_hint"))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } footer: {
            HStack {
                // Clearing it is a different statement from counting zero: one
                // says the shop does not stock this, the other says it counted
                // and the shelf is empty. Both are reachable, and neither is
                // the accident of leaving a box blank.
                if shop.stockCount(of: row.id) != nil {
                    Button(shop.words.callIt("mac.not_stocked") + "\u{2026}", role: .destructive) {
                        askingNotStocked = true
                    }
                }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("mac.record_count")) {
                    Task { await shop.recordStockCount(count, for: row.id); dismiss() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(count == nil)
            }
        }
        .onAppear {
            typed = shop.stockCount(of: row.id).map(String.init) ?? ""
            focused = true
        }
        // Clearing the count has no undo, and the button sat beside the one
        // that records a count — the count the shop came here to correct.
        .confirmationDialog(shop.words.callIt("mac.not_stocked_q", ["name": .string(row.name)]),
                            isPresented: $askingNotStocked, titleVisibility: .visible) {
            Button(shop.words.callIt("mac.not_stocked"), role: .destructive) {
                Task { await shop.recordStockCount(nil, for: row.id); dismiss() }
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) {}
        } message: {
            Text(shop.words.callIt("mac.not_stocked_note") + " " + shop.words.callIt("mac.no_undo"))
        }
    }
}

/// Confirming a sale off the shelf.
///
/// ── ITS OWN MODIFIER, AND THAT IS THE COMPILER TALKING ────────────────────
///
/// Added inline, this tipped the catalogue's body past what the type-checker
/// will solve — "unable to type-check this expression in reasonable time",
/// which names no line in the thing that caused it. A screen this big grows by
/// extraction rather than by another clause.
struct SellFromShelf: ViewModifier {
    @Bindable var shop: Shop
    @Binding var selling: KhaytEngine.CatalogueRow?

    func body(content: Content) -> some View {
        content.confirmationDialog(
            shop.words.callIt("mac.sell_from_shelf_q", ["name": .string(selling?.name ?? "")]),
            isPresented: Binding(get: { selling != nil }, set: { if !$0 { selling = nil } }),
            titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.sell_one")) { sell() }
            Button(shop.words.callIt("common.cancel"), role: .cancel) { selling = nil }
        } message: {
            // WHAT IT WILL DO, in full: it is a sale, so it writes money into
            // the book and takes a piece off the shelf at the same time, and
            // it prints nothing.
            Text(shop.words.callIt("mac.sell_from_shelf_hint"))
        }
    }

    private func sell() {
        guard let row = selling else { return }
        selling = nil
        // Read the FULL record, the way the product editor does: a catalogue
        // row is a summary and the sale needs the parts it was priced from.
        Task {
            guard let product = await shop.productForEditing(row.id) else { return }
            await shop.sellFromShelf(product)
        }
    }
}

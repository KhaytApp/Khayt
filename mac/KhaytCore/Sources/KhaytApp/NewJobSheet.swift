import SwiftUI
import KhaytCore

/// Taking a job.
///
/// The cart, then the money. A job is one or more parts — a part is a thing
/// that goes on a plate, and a job is what a customer is charged for — so the
/// parts are a list you add to rather than a single form, the way the shop
/// floor actually works: "two brackets and a lid, for Acme, by Thursday".
///
/// WHAT A PART COSTS IS NOT WORKED OUT HERE. `computePartBaseCost` in
/// `lib/calculator-cost.js` is the same function the Electron calculator and
/// the phone's quote endpoint call; this screen fills its inputs and shows what
/// it says. A second cost model would mean two prices for one part.
///
/// Choosing a spool fills the material and the cost of it, because the shelf
/// already knows what that spool cost and how much of it there was — asking
/// again is asking a shop to retype something it has told the app once.
///
/// The four figures under the total are there because most of what a print
/// costs is not filament. This screen asks for grams and hours and nothing
/// else, so a shop is entitled to see what else went into the number before it
/// quotes somebody — and, more to the point, to notice when one of them is
/// zero.
struct NewJobSheet: View {
    /// Everything between the title and the buttons.
    ///
    /// Its own property because `ImageRenderer` draws nothing inside a
    /// `ScrollView` — the snapshot of this sheet was a title, two rules and
    /// three buttons over an empty page, and passed, because a picture has
    /// nothing to assert. The test photographs this directly: the part that
    /// scrolls, then the total that does not, as the sheet stacks them.
    var paper: some View {
        VStack(alignment: .leading, spacing: 0) {
            scrolled
            Divider()
            pinnedTotal
        }
    }

    /// What the job comes to, OVER THE BUTTONS and out of the scroll view.
    ///
    /// It was the last-but-one line of the scrolling part, so a job from a
    /// product or a quote from a model — both taller than the sheet's cap —
    /// opened with the Total cut in half by the footer's rule (Nov 11 2026
    /// review, B5). The one figure the sheet exists to agree is the one that
    /// must never need scrolling to.
    var pinnedTotal: some View {
        total
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 18).padding(.top, 12)
    }

    /// The part of the sheet that scrolls.
    var scrolled: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                sectionTitle("mac.job")
                who
            }
            // ── MAY THIS BE SOLD? — asked before the quote or job exists ──
            //
            // The job's inspector and the product sheet already said so; a
            // quote made from the library said nothing until the job was
            // made. A non-commercial model, or a bought licence that has run
            // out, is named here where the price is being agreed.
            let problems = shop.saleProblems(parts.compactMap { Shop.plainString($0.raw["printFileId"]) })
            if !problems.isEmpty {
                LicenceWarning(shop: shop, problems: problems)
            }
            cart
            VStack(alignment: .leading, spacing: 8) {
                sectionTitle("mac.price")
                money
            }
            DisclosureGroup(shop.words.callIt("mac.more_pricing"), isExpanded: Binding(
                get: { showMore || moreInUse }, set: { showMore = $0 })) {
                morePricing.padding(.top, 8)
            }
            // "Where the number came from", under the controls that move it.
            // The total itself is pinned below: see `pinnedTotal`.
            breakdown
        }
        .padding(18)
    }

    /// How wide this sheet is. A CONSTANT rather than a number in the body,
    /// because `SnapshotTests` photographs the sheet at a size of its own and
    /// the two silently disagreed: the sheet grew and the picture kept the old
    /// width, so the render came back cropped down the middle with no failure.
    static let width: CGFloat = 620

    let shop: Shop

    @State private var project = ""
    @State private var clientId: String?
    /// What was said about the work, and the day it was promised for. Both
    /// meant saving the job, finding it again and opening an editor.
    @State private var notes = ""
    @State private var discarding = false
    /// This sheet, as `Shop.createJob` knows it: the job it makes is made once.
    @State private var sheetKey = UUID().uuidString
    @State private var promised = false
    @State private var promisedDay = Date()
    @State private var parts: [Draft] = []
    @State private var draft = Draft()
    /// What the shop typed for the assistant to read, and what came back.
    @State private var described = ""
    @State private var drafting = false
    /// Every inference the model made, for the shop to read BEFORE it quotes.
    @State private var assumptions: [String] = []
    @State private var aiProblem: String?
    @State private var margin = 40.0
    /// The shop's own realized margins on jobs like this one. Nil until asked.
    @State private var comparables: KhaytEngine.PriceComparables?
    @State private var advising = false
    /// What the model said, and why. Shown under the comparables it weighed.
    @State private var advice: String?
    @State private var discountPct = 0.0
    @State private var shippingCost = 0.0
    @State private var deposit = 0.0
    @State private var rush = false
    /// "More pricing", opened by hand. It is also open whenever `moreInUse`.
    @State private var showMore = false
    /// normal | high | urgent, as `lib/order-new.js newOrder` takes it.
    @State private var priority = "normal"
    @State private var quoted: QuoteTotal?
    /// The currency `quoted` is in: the customer's, when they are kept in one.
    @State private var quotedCurrency: String?
    /// The rule's own answer to "can this be taken?" (`canTake`): it has a part.
    @State private var takeable = false
    @State private var problem: String?
    /// Save found a part still in the fields and put it on the job; the next
    /// press saves. Shown as a caption until then.
    @State private var addedOnSave = false
    /// The spools taking this job would over-commit, one sentence each, held
    /// while the shop decides (`Shop.overcommitWarnings`).
    @State private var overcommitted: [String] = []
    /// The last word on the total: round it to 1, 5 or 10, or type it.
    @State private var rule = Shop.PriceRule()
    /// The typed total as typed. Text, because a `Double?` behind a field
    /// reformats under the cursor and cannot be cleared back to "auto".
    @State private var overrideText = ""
    /// The product's own price, kept in the shop's currency, while the box still shows it.
    @State private var productPrice = ProductPriceFill()
    /// The parts that price is for (`ProductPriceKept`). Nil: the price isn't the product's.
    @State private var productTaken: [ProductPriceKept.Piece]?
    /// It was, until the parts changed: said under the parts.
    @State private var productPriceEnded = false
    /// The sets of components that price is for.
    @State private var productSets: Int?
    /// Charges that are not printing: a design fee, painting, a marketplace's
    /// cut. Empty for most jobs, which is why the row only appears once there
    /// is one.
    @State private var extraLines: [Shop.ExtraLine] = []
    /// The marketplaces a shop can sell through, and which one this job is for.
    ///
    /// Held rather than asked while drawing: the engine is an actor, and a view
    /// cannot ask it a question in the middle of a body.
    @State private var platforms: [KhaytEngine.Platform] = []
    @State private var platformId = ""
    /// What the total carries in tax (`Shop.taxSplit`, lib/tax.js), worked out with the total; nil for
    /// a shop that is not registered.
    @State private var quotedTax: TaxSplit?
    @FocusState private var focused: Bool

    /// One part, as this screen collects it.
    ///
    /// The cost fields it does not ask for — wear, power, labour, the failure
    /// allowance — come from `lib/print-rates.js`, which holds the figures the
    /// Electron calculator's own form opens on. They used to come from five
    /// settings keys Khayt never writes, which meant they came to nothing.
    struct Draft: Identifiable, Equatable {
        let id = UUID()
        var name = ""
        var spoolId: String?
        var grams = ""
        var hours = ""
        var qty = 1
        var cost: Double = 0
        /// What the customer has agreed to pay for each of these, when they
        /// have. The cost stays the cost; the price of this part is this.
        var agreedPrice: Double?
        /// Where that cost went. Held per part so the sheet can add up the cart
        /// without asking the engine again for each one.
        var parts: KhaytEngine.CostParts?
        /// What it was costed AT. Written onto the saved part, because Khayt's
        /// own editor reads these back and a part without them re-costs to
        /// nothing the next time somebody presses save there.
        var rates: KhaytEngine.Rates?
        /// The product part this came from, whole — so it is costed at the
        /// rates the catalogue priced it with, not the machine's defaults.
        var raw: [String: JSONValue] = [:]
        /// Whether the grams and hours came off a slice or the mesh, for a
        /// line made from a library model. Nil for a line typed here.
        var source: ModelFigureSource?
        /// Nothing to work its cost out from (`PartFigures`): named, and the job has no price
        /// of its own while it is here.
        var uncosted = false
        /// `Shop.modelPart`'s sentence about it, for the hover.
        var sourceNote: String?

        var isComplete: Bool { (TypedNumber.parse(grams) ?? 0) > 0 || (TypedNumber.parse(hours) ?? 0) > 0 }

        /// What the costing answered. No answer is not a cost of 0: the part is named as having
        /// none, and the job waits for a typed price.
        mutating func take(_ costed: KhaytEngine.CostedPart?) {
            cost = costed?.cost ?? 0
            parts = costed?.parts
            rates = costed?.rates
            if costed == nil { uncosted = true }
        }

        /// One of a product's parts, as this sheet holds it.
        ///
        /// The same fields `ProductSheet.PartRow` writes, read back — a job
        /// taken from a product starts as the product's own parts, and then
        /// belongs to the job: changing the grams here prices THIS job and
        /// leaves the catalogue alone.
        @MainActor static func from(_ value: JSONValue) -> Draft? {
            guard case .object(let o) = value else { return nil }
            var row = Draft()
            row.raw = o
            row.name = Shop.plainString(o["name"]) ?? ""
            row.spoolId = Shop.plainString(o["filamentId"])
            // `fieldValue`, NOT `quantity` — see the note there. The
            // display formatter groups thousands, and `Double("1,234.6")` is
            // nil, so every part over a kilo arrived as nothing.
            row.grams = Money.fieldValue(Shop.plainNumber(o["printWeight"]))
            row.hours = Money.fieldValue(Shop.plainNumber(o["printTime"]))
            row.qty = max(1, min(999, Int(saturating: Shop.plainNumber(o["qty"]) ?? 1)))
            return row
        }
    }

    /// The product this job is being taken from, if any. Held so the sheet can
    /// offer its tiers and the saved order can name it.
    @State private var product: Product?

    /// What the product's components add (magnets, a box) — priced with the
    /// cart at cost plus margin, as the shared rule saves the job.
    @State private var componentsCost: Double = 0
    /// The product's labour and packaging, once, at the job level (#2581).
    @State private var onceCosts: ProductOnceCosts = .none
    /// The once-costs this cart charges: a product's, or a copied job's,
    /// while one of its marked parts (`orderLevelCosts`, costed without
    /// them) is still in the cart. Not tied to `product`: a copy has none.
    private var cartOnce: ProductOnceCosts { Self.cartOnce(parts: parts, once: onceCosts) }

    /// Once every marked part is gone (a job of hand parts only), nothing is
    /// left that the once-costs were taken off, so none are charged.
    static func cartOnce(parts: [Draft], once: ProductOnceCosts) -> ProductOnceCosts {
        parts.contains { $0.raw["orderLevelCosts"] == .bool(true) } ? once : .none
    }
    /// How many assemblies the job makes: what the components are counted
    /// by (`lib/order-new.js`, `qtyPerUnit × assemblyQty`). Starts at the
    /// product's own, and the paper's Components line can change it.
    @State private var assemblyQty: Int = 1
    /// What a COPY of a job carries beyond the cart — see
    /// `Shop.JobFromModel.carried`. Empty for every other way in.
    @State private var carried: [String: JSONValue] = [:]

    /// A filled-in sheet without the async fill — for the snapshot harness,
    /// which cannot wait for `onAppear`'s engine calls.
    struct Seed {
        var project = ""
        var parts: [Draft] = []
        var product: Product?
        var componentsCost: Double = 0
        var assemblyQty = 1
        var preferQuote = false
    }

    /// Opened to make a QUOTE ("Quote this model…", the calculator's "Make
    /// quote"): Save as quote is the default button and the title says so.
    /// Both buttons stay — a quote asked for can still be taken as a job.
    @State private var preferQuote = false

    init(shop: Shop, seed: Seed? = nil) {
        self.shop = shop
        if let seed {
            _project = State(initialValue: seed.project)
            _parts = State(initialValue: seed.parts)
            // Until the rule has answered (`reprice`): a sheet opened with
            // parts can be taken, as `canTake` will say.
            _takeable = State(initialValue: !seed.parts.isEmpty)
            _product = State(initialValue: seed.product)
            _componentsCost = State(initialValue: seed.componentsCost)
            _assemblyQty = State(initialValue: seed.assemblyQty)
            _preferQuote = State(initialValue: seed.preferQuote)
        }
    }

    /// The product's components, when it has any.
    private var hasComponents: Bool {
        guard case .array(let list)? = components else { return false }
        return list.contains { if case .object(let o) = $0, o["consumableId"] != nil { return true }; return false }
    }

    /// The components this job carries: the product's, or a copied job's.
    private var components: JSONValue? { product?.rest["components"] ?? carried["components"] }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Divider()
            ScrollView { scrolled }
            Divider()
            pinnedTotal
            footer
        }
        // Sized to what is in it, not to a number. A fixed height left a third
        // of the sheet blank for a one-part job and would have clipped a
        // six-part one; the cap is there so a long cart scrolls rather than
        // growing the window past the screen.
        .frame(width: Self.width)
        .frame(maxHeight: 640)
        // THE DESKTOP ASKS, so this does: a job whose parts and the open jobs'
        // reservations come to more than a spool holds. A question, not a
        // block — a delivery may be arriving tomorrow.
        .confirmationDialog(
            shop.words.callIt("inv.overcommit_warn"),
            isPresented: Binding(get: { !overcommitted.isEmpty },
                                 set: { if !$0 { overcommitted = [] } }),
            titleVisibility: .visible
        ) {
            Button(shop.words.callIt("mac.take_the_job")) {
                overcommitted = []
                Task { await save(asQuote: false, checked: true) }
            }
            Button(shop.words.callIt("common.cancel"), role: .cancel) { overcommitted = [] }
        } message: {
            Text(overcommitted.joined(separator: "\n"))
        }
        .task {
            platforms = await shop.platforms()
            // A draft reopened already carrying a marketplace's lines must
            // show that marketplace, or the control is lying about the quote
            // it is sitting on.
            platformId = Shop.platformOn(extraLines) ?? ""
        }
        .onAppear {
            margin = shop.defaultMargin
            // ── FROM A PRODUCT, IF THE SHOP ASKED FOR ONE ─────────────────
            //
            // Its parts, its margin and its name, filled in — and then it is
            // an ordinary job sheet: everything here can be changed before it
            // is taken, because a customer who wants two of them in a
            // different colour is still ordering the product.
            if let taken = shop.jobFromProduct {
                product = taken
                project = taken.anyName()
                if let own = taken.margin { margin = own }
                // The product's own price — typed, or rounded to a step —
                // is the job's, so the total that opens is the catalogue's.
                rule = Shop.priceRule(of: taken)
                if let own = rule.override {
                    productPrice.own = own
                    fillProductPrice()
                }
                shop.jobFromProduct = nil
                // COSTED, not just measured: see `Shop.jobParts`. The engine
                // is asked once per part, so the cart fills in a beat later
                // than the name — and the total with it.
                Task {
                    let built = await shop.jobFrom(taken)
                    parts = built.parts
                    onceCosts = built.once
                    if productPrice.own != nil, overrideText == productPrice.shown {
                        productTaken = Self.pieces(built.parts)
                    }
                }
                assemblyQty = Shop.assemblyQty(of: taken)
                productSets = assemblyQty
                Task { componentsCost = await shop.jobComponentsCost(of: taken, assemblyQty: Double(assemblyQty)) }
            }
            // ── FROM A MODEL, OR FROM THE CALCULATOR ──────────────────────
            //
            // The lines arrive COSTED — the calculator's own costing of the
            // same part — with the margin, discount and rush it was priced
            // at, so `reprice` asks the shared rule what the calculator asked
            // and the total that opens is the one the shop was looking at.
            if let seed = shop.jobFromModel {
                shop.jobFromModel = nil
                project = seed.project
                parts = seed.parts
                margin = seed.margin
                discountPct = seed.discountPct
                rush = seed.rush
                preferQuote = seed.asQuote
                // A COPY of a job: the same customer, the same charges, and
                // what it carries as it was — see `Shop.duplicateJob`.
                if let who = seed.clientId { clientId = who }
                shippingCost = seed.shippingCost
                if !seed.extraLines.isEmpty { extraLines = seed.extraLines }
                carried = seed.carried
                onceCosts = seed.onceCosts
                if let n = Shop.plainNumber(seed.carried["assemblyQty"]), n >= 1 {
                    assemblyQty = min(999, Int(saturating: n.rounded()))
                }
                if let copied = seed.carried["components"] {
                    let qty = Double(assemblyQty)
                    Task { componentsCost = await shop.jobComponentsCost(copied, assemblyQty: qty) }
                }
                Task { await readComparables() }
            }
            focused = true
        }
        .task(id: signature) { await reprice() }
        // Recounted when the number of assemblies moves — the components are
        // counted by it, so the line and the total follow.
        .onChange(of: assemblyQty) { _, qty in
            checkProductPrice()
            if let product {
                Task { componentsCost = await shop.jobComponentsCost(of: product, assemblyQty: Double(qty)) }
            } else if let copied = carried["components"] {
                Task { componentsCost = await shop.jobComponentsCost(copied, assemblyQty: Double(qty)) }
            }
        }
        .onChange(of: clientId) { _, chosen in Task { await customerChosen(chosen) } }
        // The customer, or a rate in Settings, moved the job to another currency.
        .onChange(of: jobMoney) { fillProductPrice() }
    }

    /// The currency this job is priced in, and the rate to it (`JobCurrency`).
    private var jobMoney: JobCurrency {
        JobCurrency.of(clientId: clientId, settings: shop.settingsDict, clients: shop.clientRows)
    }

    /// The product's own price in the job's currency. The box is read in that currency, and the
    /// product's price is the shop's money: unconverted, a 50 SAR product was a 50 USD job.
    private func fillProductPrice() {
        guard let price = productPrice.fill(over: overrideText, in: jobMoney) else { return }
        overrideText = productPrice.shown
        rule.override = price
    }

    /// What the price box was filled with from a product, so it is converted again from the
    /// product's own figure, and a price somebody typed is left alone.
    struct ProductPriceFill: Equatable {
        /// The product's price, in the shop's currency. Nil: no product, or it has none.
        var own: Double?
        /// What this last put in the box.
        private(set) var shown = ""

        /// The price to put in the box (`shown` is its text), or nil to leave the box as it is.
        mutating func fill(over text: String, in money: JobCurrency) -> Double? {
            guard let own, text == shown else { return nil }
            let price = money.price(ofShopPrice: own)
            shown = Money.fieldValue(price)
            return price
        }
    }

    // MARK: - The screen

    private var header: some View {
        HStack {
            Text(shop.words.callIt(preferQuote ? "mac.new_quote" : "mac.new_job")).font(TypeScale.title())
            Spacer()
        }
        .padding(18)
    }

    /// A part field under its name.
    private func named<Field: View>(_ key: String, @ViewBuilder _ field: () -> Field) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(shop.words.callIt(key)).font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(1)
            // One height for all five, so the names sit on one line: a picker
            // is a few points shorter than a text field and its name dropped.
            field().frame(height: 24)
        }
    }

    /// A group's name over its fields, as `JobSheet.section` draws it.
    private func sectionTitle(_ key: String) -> some View {
        Text(shop.words.callIt(key)).sectionCaps(shop.words)
    }

    private var who: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                Text(shop.words.callIt("common.name")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                TextField(shop.words.callIt("mac.what_is_it"), text: $project)
                    .textFieldStyle(.roundedBorder)
                    .focused($focused)
            }
            GridRow {
                Text(shop.words.callIt("mac.customer")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                Picker("", selection: $clientId) {
                    // A walk-in is a real answer, and the commonest one for a
                    // shop that has not written the customer down yet.
                    Text(shop.words.callIt("mac.walk_in")).tag(String?.none)
                    // ONLY the customers with a record of their own. `id` on a
                    // name-only customer is their name lowercased, and a job
                    // carrying that as its clientId points at nothing — which
                    // is worse than a job with no customer, because it looks
                    // linked and is not.
                    ForEach(shop.customers.filter { $0.clientId != nil }) { c in
                        Text(c.name).tag(c.clientId)
                    }
                }
                .labelsHidden()
                .frame(maxWidth: 260, alignment: .leading)
            }
            // "By Thursday." Off, the due date is the estimate from the queue,
            // as it always was. A quote has no due date, so it is not asked.
            if !preferQuote {
                GridRow {
                    Text(shop.words.callIt("doc.due")).gridColumnAlignment(.trailing)
                        .foregroundStyle(.secondary)
                    Toggle(isOn: $promised) {
                        if promised {
                            DatePicker("", selection: $promisedDay, displayedComponents: .date).labelsHidden()
                        } else {
                            Text(shop.words.callIt("mac.due_estimated")).foregroundStyle(.secondary)
                        }
                    }
                    .toggleStyle(.checkbox)
                }
            }
            // The same question Edit Job asks, in the same place (S1): New and
            // Edit are one form. A quote is asked too; it keeps the answer
            // when it becomes a job.
            GridRow {
                Text(shop.words.callIt("waiting.priority_label")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                Picker("", selection: $priority) {
                    ForEach(Shop.priorityLevels, id: \.self) { level in
                        Text(shop.words.callIt(EditJobSheet.wordFor(level))).tag(level)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .fixedSize()
            }
            GridRow {
                Text(shop.words.callIt("common.notes")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                TextField(shop.words.callIt("common.optional"), text: $notes)
                    .textFieldStyle(.roundedBorder)
            }
        }
    }

    /// A product was taken and none of its parts can be costed.
    ///
    /// Not "the total is zero" — the total is `—`, because §5 says a figure
    /// nobody has been told is not a figure of nothing. What the shop needs is
    /// the reason, on the screen where it met it: the product editor says this
    /// when you are editing one, and a shop taking a job from the catalogue
    /// never opens that sheet.
    private var nothingToCost: Bool {
        product != nil && !parts.isEmpty && parts.allSatisfy { !$0.isComplete }
    }

    /// The parts with no cost, by name, the one taken back into the fields included. A price
    /// agreed with the customer is one.
    static func uncostedNames(_ parts: [Draft], unnamed: String) -> [String] {
        parts.filter { $0.uncosted && $0.agreedPrice == nil }.map { $0.name.isEmpty ? unnamed : $0.name }
    }
    /// …while no price is typed; then the total is a dash and the job isn't taken.
    private var withoutCost: [String] {
        rule.override == nil ? Self.uncostedNames(parts + [draft], unnamed: shop.words.callIt("mac.a_part")) : []
    }

    private var withoutCostText: String {
        shop.noCostText((parts + [draft]).filter { $0.uncosted && $0.agreedPrice == nil }.map {
            shop.withoutCost($0.name, spoolId: $0.spoolId, grams: $0.grams, raw: $0.raw)
        })
    }

    private var cart: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("mac.parts")

            if nothingToCost, let product {
                Text(shop.words.callIt("mac.product_not_costed",
                                       ["product": .string(product.anyName())]))
                    .font(TypeScale.body())
                    .foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !withoutCost.isEmpty {
                Text(withoutCostText)
                    .font(TypeScale.body())
                    .foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }

            ForEach(parts) { part in
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(part.name.isEmpty ? shop.words.callIt("mac.a_part") : part.name)
                            .lineLimit(1)
                        // A line from a model says where its grams and hours
                        // came from: a slice, or the mesh.
                        if let source = part.source {
                            HStack(spacing: 8) {
                                Text(Money.grams(TypedNumber.parse(part.grams) ?? 0) + " " + shop.words.callIt("common.grams")
                                     + " · " + Money.quantity(TypedNumber.parse(part.hours) ?? 0) + " " + shop.words.callIt("common.hours"))
                                    .font(TypeScale.caption()).monospacedDigit().foregroundStyle(.secondary)
                                    .lineLimit(1)
                                FigureSourceLabel(shop: shop, source: source, note: part.sourceNote)
                            }
                        }
                    }
                    Text("×\(part.qty)").foregroundStyle(.secondary).monospacedDigit()
                    Spacer()
                    if let agreed = part.agreedPrice {
                        // The agreed figure IS the price of this line, and says so; the calculated
                        // figure it replaced is named beside it, and tinted when the agreement sells
                        // the part below it (UI review Dec 13, J1: "45.00 · 127.18" said neither).
                        let line = Self.agreedLine(agreed: agreed, calculated: part.cost, qty: part.qty)
                        Text(Money.figure(line.agreed))
                            .monospacedDigit()
                        Text(shop.words.callIt("mac.agreed_price") + " · "
                             + shop.words.callIt("pe.price_is_base") + " " + Money.figure(line.calculated))
                            .font(TypeScale.caption()).monospacedDigit()
                            .foregroundStyle(line.below ? Khayt.attention : Khayt.faint)
                    } else if part.uncosted {
                        Text(verbatim: "—").foregroundStyle(Khayt.attention)
                    } else {
                        Text(Money.figure(part.cost * Double(part.qty)))
                            .monospacedDigit().foregroundStyle(.secondary)
                    }
                    if part.uncosted {
                        // Back into the fields below, where its weight and time are typed.
                        Button(shop.words.callIt("common.edit")) {
                            draft = part
                            parts.removeAll { $0.id == part.id }
                        }
                        .controlSize(.small)
                        .disabled(draft.isComplete || draft.uncosted)
                    }
                    Button {
                        parts.removeAll { $0.id == part.id }
                        checkProductPrice()
                    } label: { Image(systemName: "minus.circle") }
                        .buttonStyle(.plain)
                        .help(shop.words.callIt("common.delete"))
                        .accessibilityLabel(IconLabel.naming(shop.words.callIt("common.delete"), part.name))
                }
                .padding(.vertical, 2)
            }

            if productPriceEnded, rule.override == nil {
                Text(shop.words.callIt("calc.price_product_ended"))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if hasComponents { componentsLine }

            // ABOVE the form it fills, not below it. Below, a shop types a
            // description and has to look UP to watch grams and hours appear —
            // the order on screen has to be the order of the work: say what it
            // is, see what that filled in, correct it, add it.
            describeBox
            partForm
        }
    }

    /// The product's components, on the paper with the parts: the total
    /// includes them (the shared rule prices them at cost plus margin), so a
    /// total with no line for them did not add up to what was shown.
    private var componentsLine: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                Text(shop.words.callIt("mac.job_components")).lineLimit(1)
                Stepper(value: $assemblyQty, in: 1...999) {
                    Text("×" + Words.plain(.number(Double(assemblyQty))))
                        .foregroundStyle(.secondary).monospacedDigit()
                }
                .fixedSize()
                Spacer()
                Text(Money.figure(componentsCost)).monospacedDigit().foregroundStyle(.secondary)
            }
            Text(shop.words.callIt("mac.job_components_hint"))
                .font(TypeScale.caption()).foregroundStyle(Khayt.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }

    /// Describe the job in words and let the assistant fill the part.
    ///
    /// ── IT FILLS THE FORM; THE CALCULATOR STILL PRICES IT ─────────────────
    ///
    /// `lib/ai-quote.js` calls that its governing contract, and the shape of
    /// this screen is what keeps it: the draft lands in the SAME fields a shop
    /// types into, and nothing is added to the cart until Add is pressed. So
    /// every figure is seen, and changeable, before it reaches a customer — and
    /// the price is the shop's own calculator's, from the shop's own rates,
    /// exactly as it is for a part typed by hand.
    ///
    /// Only shown when the shop has actually agreed to it. A box offering to
    /// draft a quote for a shop that has not switched the feature on is an
    /// advertisement on a screen somebody is trying to work in.
    @ViewBuilder private var describeBox: some View {
        if shop.aiCanDraftQuotes {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles").foregroundStyle(Khayt.brand)
                    TextField(shop.words.callIt("mac.describe_the_job"), text: $described)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { Task { await draftFromDescription() } }
                    Button(shop.words.callIt("mac.draft_it")) {
                        Task { await draftFromDescription() }
                    }
                    .disabled(drafting || described.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                if drafting {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(shop.words.callIt("mac.drafting")).font(TypeScale.caption())
                            .foregroundStyle(.secondary)
                    }
                }
                // WHAT IT ASSUMED, always, and not folded away. A drafted part
                // is a guess with figures in it, and the assumptions are the
                // only way to tell a good one from a confident one.
                if !assumptions.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(shop.words.callIt("mac.it_assumed"))
                            .font(TypeScale.caption(weight: .semibold)).foregroundStyle(.secondary)
                        ForEach(assumptions, id: \.self) { note in
                            Text("• " + note).font(TypeScale.caption()).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                if let aiProblem {
                    Text(aiProblem).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .card(padding: 10)
        }
    }

    /// Ask, then fill the form the shop was going to type into.
    private func draftFromDescription() async {
        let said = described.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty, !drafting else { return }
        drafting = true
        aiProblem = nil
        assumptions = []
        defer { drafting = false }

        let out = await shop.draftPartFromDescription(said)
        switch out {
        case .refused(let why):
            aiProblem = why
        case .filled(let filled):
            // Only the fields the model is entitled to answer for. The name is
            // what the shop typed, because a model naming the job is a model
            // writing on an invoice.
            if draft.name.isEmpty { draft.name = said }
            if filled.grams > 0 { draft.grams = Money.fieldValue(filled.grams) }
            if filled.hours > 0 { draft.hours = Money.fieldValue(filled.hours) }
            if filled.qty > 0 { draft.qty = filled.qty }
            if let spool = filled.spoolId { draft.spoolId = spool }
            assumptions = filled.assumptions
        }
    }

    /// The part being described.
    ///
    /// IN ITS OWN BOX, with its own labels. It shared a Grid with the money
    /// fields at first, and "Target profit margin" stretched the label column so
    /// far that "Machine time" wrapped one letter per line. The two groups ask
    /// about different things and have no reason to line up.
    private var partForm: some View {
        // A LABEL OVER EACH FIELD (S1), the same five names Edit Job's parts
        // carry. They were prompts inside the fields, which vanish the moment
        // a figure is typed: "180" and "4" said nothing about which was grams.
        // Return in either figure adds the part: the sheet's default button
        // is greyed out until there is one.
        HStack(alignment: .bottom, spacing: 8) {
            named("pe.part") {
                TextField(shop.words.callIt("mac.a_part"), text: $draft.name)
                    .textFieldStyle(.roundedBorder).frame(minWidth: 110)
            }
            named("mac.filament") {
                Picker(shop.words.callIt("mac.filament"), selection: $draft.spoolId) {
                    Text(verbatim: "—").tag(String?.none)
                    ForEach(shop.spools) { spool in
                        Text(spool.label(shop.words, unit: shop.unit(of: spool))).tag(String?.some(spool.id))
                    }
                }
                .labelsHidden()
                .frame(width: 160)
            }
            named("mac.grams") {
                TextField(shop.words.callIt("mac.grams"), text: $draft.grams, prompt: Text(verbatim: "0"))
                    .textFieldStyle(.roundedBorder).frame(width: 64).monospacedDigit()
                    .onSubmit { if draft.isComplete { Task { await addPart() } } }
            }
            named("mac.hours") {
                TextField(shop.words.callIt("mac.hours"), text: $draft.hours, prompt: Text(verbatim: "0"))
                    .textFieldStyle(.roundedBorder).frame(width: 64).monospacedDigit()
                    .onSubmit { if draft.isComplete { Task { await addPart() } } }
            }
            named("doc.qty") {
                Stepper("× \(draft.qty)", value: $draft.qty, in: 1...999)
                    .monospacedDigit().fixedSize()
                    .accessibilityLabel(shop.words.callIt("doc.qty"))
            }
            Button(shop.words.callIt("mac.add_part")) { Task { await addPart() } }
                .disabled(!draft.isComplete && !draft.uncosted)
        }
        .card(padding: 10)
    }

    private var money: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                Text(shop.words.callIt("calc.quote.margin")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                HStack(spacing: 8) {
                    percent($margin)
                    Text(shop.words.callIt("calc.quote.discount")).foregroundStyle(.secondary)
                    percent($discountPct)
                }
            }
            // ── THE PRODUCT'S OWN TIERS ───────────────────────────────────
            //
            // A shop that sells the same thing retail and wholesale keeps the
            // two margins on the product. They are offered HERE, beside the
            // margin field, because that is the only thing a tier changes: the
            // price follows from the parts, so a tier stays right when
            // filament gets dearer in a way a stored price would not.
            if !Shop.tiers(of: product).isEmpty {
                GridRow {
                    Color.clear.frame(height: 0)
                    HStack(spacing: 6) {
                        Text(shop.words.callIt("cat.pick_tier"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                        ForEach(Shop.tiers(of: product)) { tier in
                            Button {
                                margin = tier.margin
                            } label: {
                                Text(verbatim: "\(tier.label) \(Money.quantity(tier.margin))%")
                                    .font(TypeScale.caption())
                            }
                            .buttonStyle(.bordered)
                            // The one in force is shown as chosen, so a shop
                            // can see which price it is quoting rather than
                            // reading the margin back off the field.
                            .tint(abs(margin - tier.margin) < 0.005 ? Khayt.brand : nil)
                        }
                        Spacer()
                    }
                }
            }
            // ── THE LAST WORD ON THE TOTAL ────────────────────────────────
            //
            // Cost plus markup is where a price starts, not where it ends: a
            // shop that has just agreed 1,800 on the phone types 1,800. The
            // rounding rule that used to share this row is under "More
            // pricing"; the record says which of the three reached the figure.
            GridRow {
                Text(shop.words.callIt("pe.price_override")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary).lineLimit(1).fixedSize()
                TextField(shop.words.callIt("pe.price_override_ph"), text: $overrideText)
                    .textFieldStyle(.roundedBorder).frame(width: 84).monospacedDigit()
                    .overlay {
                        if TypedNumber.unreadable(overrideText) {
                            RoundedRectangle(cornerRadius: 5).strokeBorder(Khayt.attention, lineWidth: 1.5)
                        }
                    }
                    .onChange(of: overrideText) { _, typed in
                        let cleaned = typed.trimmingCharacters(in: .whitespaces)
                        // Half a number, or not one, leaves the price as
                        // it was rather than making the job free — and the
                        // box is outlined, the footer says so and the job
                        // cannot be saved until it reads (`priceNotRead`):
                        // the box showed one figure and the job took another.
                        if cleaned.isEmpty { rule.override = nil }
                        else if let n = TypedNumber.parse(cleaned) { rule.override = n }
                    }
            }
            if let theirs = jobMoney.withoutRate {
                GridRow {
                    Color.clear.frame(height: 0)
                    Text(shop.words.callIt("mac.job_no_rate", ["currency": .string(theirs), "shop": .string(jobMoney.code)]))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            // ── WHAT THIS SHOP HAS ACTUALLY MADE ON WORK LIKE THIS ────────
            //
            // No model is involved. `buildComparables` is arithmetic over the
            // shop's own finished jobs, so a shop with the assistant switched
            // off — or with no key, or no wish to send anything anywhere — gets
            // this, which is most of the value and none of the risk.
            //
            // NET OF TAX. For an inclusive-VAT shop part of every price was the
            // tax authority's and was never revenue; margin against the gross
            // overstates it, and a shop pricing to an overstated median prices
            // thin by exactly that much.
            if let c = comparables, c.hasHistory, let median = c.medianMarginPct {
                GridRow {
                    Color.clear.frame(height: 0)
                    HStack(spacing: 6) {
                        Text(shop.words.callIt(
                            c.sameMaterial ? "mac.you_usually_make_material"
                                           : "mac.you_usually_make",
                            ["n": .number(Double(c.count)),
                             "pct": .number(median),
                             "material": .string(c.material)]))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                        // The figure is a margin on PRICE; the field is a
                        // markup on cost (`lib/pricing.js`). Typing the
                        // median in priced 30% as 23.1%, so the field gets
                        // the markup that earns it.
                        if let markup = c.suggestedMarkup, abs(margin - markup) >= 0.05 {
                            Button(shop.words.callIt("mac.use_it")) { margin = markup }
                                .buttonStyle(.link).font(TypeScale.caption())
                        }
                        // The OPTIONAL second opinion. The median above was
                        // computed here with nothing sent anywhere; this asks a
                        // model to weigh outliers and a thin sample and say why
                        // in a sentence. Offered only where the shop agreed.
                        if shop.aiPriceAllowed {
                            Button(shop.words.callIt("mac.ask_what_to_charge")) {
                                Task { await advise() }
                            }
                            .buttonStyle(.link).font(TypeScale.caption())
                            .disabled(advising)
                        }
                        if advising { ProgressView().controlSize(.small) }
                        Spacer()
                    }
                }
            }
            if let advice {
                GridRow {
                    Color.clear.frame(height: 0)
                    Text(advice).font(TypeScale.caption()).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// Whether anything under "More pricing" is moving the total.
    ///
    /// The group opens by itself while this is true, and cannot be closed:
    /// a figure that changes what the customer pays is never folded away.
    private var moreInUse: Bool {
        Self.moreInUse(rush: rush, roundStep: rule.step, extraLines: extraLines.count,
                       platform: platformId, shipping: shippingCost, deposit: deposit)
    }

    static func moreInUse(rush: Bool, roundStep: Double, extraLines: Int,
                          platform: String, shipping: Double, deposit: Double) -> Bool {
        rush || roundStep > 0 || extraLines > 0 || !platform.isEmpty || shipping > 0 || deposit > 0
    }

    /// Rush, rounding, a marketplace's cut, extra charges, shipping and a
    /// deposit: what most jobs never touch (S1, Figma 90:768). Photographed on
    /// its own by the snapshot, like `paper`.
    var morePricing: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                Text(shop.words.callIt("calc.rush_fee")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary).fixedSize()
                Toggle(shop.words.callIt("calc.rush_fee"), isOn: $rush)
                    .labelsHidden().toggleStyle(.checkbox)
            }
            GridRow {
                Text(shop.words.callIt("pe.round_to")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary).fixedSize()
                // FIXED WIDTHS AND ONE LINE EACH. Photographed with a product's
                // rounding in force, this row let its labels wrap — "Or set the
                // price" stood four words tall — and the Total below it left the
                // sheet. A control row is measured, not negotiated.
                HStack(spacing: 8) {
                    Picker("", selection: $rule.step) {
                        ForEach(Shop.PriceRule.steps, id: \.self) { step in
                            Text(step == 0 ? shop.words.callIt("pe.round_off") : Money.quantity(step)).tag(step)
                        }
                    }
                    .labelsHidden().frame(width: 120)
                    Picker("", selection: $rule.mode) {
                        ForEach(Shop.PriceRule.modes, id: \.self) { mode in
                            Text(shop.words.callIt("pe.round_\(mode)")).tag(mode)
                        }
                    }
                    .labelsHidden().frame(width: 96)
                    .disabled(rule.step <= 0)
                }
            }
            // ── CHARGES THAT ARE NOT PRINTING ─────────────────────────────
            //
            // A design fee, painting, a marketplace's cut. Khayt has priced
            // these since 3.0 and this sheet could not carry one, so a shop
            // that charges for anything but the print had to take the job in
            // the other window.
            //
            // A PERCENTAGE IS NOT AN AMOUNT. `lib/pricing.js` works a
            // percentage out against the price before extras — after the
            // margin, the discount and the rounding — so the two cannot be
            // collapsed into one field here. The picker is the whole reason
            // this is not just a number.
            //
            // ── A MARKETPLACE'S CUT, WITHOUT TYPING IT EVERY TIME ─────────
            //
            // Asked for twice by the same shop: "Etsy for instance charges two
            // percentage based fees and a relisting fee of .20 for each item
            // sold." Half of it already worked — those are three ordinary
            // extra lines — and what was missing is that somebody had to
            // remember Etsy's three numbers and type them onto every quote.
            //
            // THE SCHEDULE IS SHOWN, not a resolved total. Each line's own
            // money is already drawn beside it in the rows below, and a second
            // figure here would be a separate computation free to go stale
            // against the quote it is describing.
            //
            // The rates are a STARTING POINT and not an authority —
            // marketplaces change them, they vary by country and category, and
            // a shop on a legacy plan pays different ones. Every line lands in
            // the table below as an ordinary charge the shop can edit or
            // delete, which is why picking one is safe.
            if !platforms.isEmpty {
                GridRow {
                    Text(shop.words.callIt("calc.platform_fees"))
                        .gridColumnAlignment(.trailing)
                        .foregroundStyle(.secondary).fixedSize()
                    HStack(spacing: 8) {
                        Picker("", selection: $platformId) {
                            Text(shop.words.callIt("calc.platform_none")).tag("")
                            ForEach(platforms) { Text($0.name).tag($0.id) }
                        }
                        .labelsHidden().frame(width: 190)
                        // "6.5% + 3% + 0.20" — what it is, before it is added.
                        if let picked = platforms.first(where: { $0.id == platformId }) {
                            Text(picked.lines.map { line in
                                line.pct.map { Money.fieldValue($0) + "%" }
                                    ?? Money.figure(line.amount ?? 0)
                            }.joined(separator: " + "))
                                .font(TypeScale.caption()).foregroundStyle(.secondary)
                        }
                    }
                }
                // PICKING REPLACES, it does not stack. Clicking twice would
                // otherwise put a second copy of Etsy's three charges on the
                // quote, which a shop only notices on the finished invoice.
                // The shop's own typed lines are kept exactly as they are.
                .onChange(of: platformId) {
                    let want = platformId
                    Task { extraLines = await shop.applyingPlatform(want, to: extraLines) }
                }
            }

            // The row only appears once there is a line, because most jobs
            // have none and an empty table is a row of furniture.
            GridRow {
                Text(shop.words.callIt("calc.extra_lines")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary).fixedSize()
                VStack(alignment: .leading, spacing: 6) {
                    ForEach($extraLines.byID) { $line in
                        HStack(spacing: 6) {
                            TextField(shop.words.callIt("calc.extra_label_ph"), text: $line.label)
                                .textFieldStyle(.roundedBorder).frame(width: 190)
                            Picker("", selection: Binding(
                                get: { line.isPercent },
                                set: { wantsPercent in
                                    // Switching kind CLEARS the other figure.
                                    // "50" meaning fifty riyals and "50"
                                    // meaning half the job are different
                                    // charges, and carrying the number across
                                    // would quietly turn one into the other.
                                    if wantsPercent { line.pct = 0; line.amount = 0 }
                                    else { line.pct = nil; line.fee = false }
                                })) {
                                    Text(Money.mark(shop.currency)).tag(false)
                                    Text("%").tag(true)
                                }
                                .labelsHidden().pickerStyle(.segmented).frame(width: 84)
                            if line.isPercent {
                                TextField("", value: Binding(
                                    get: { line.pct ?? 0 },
                                    set: { line.pct = max(0, $0) }),
                                          format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                                    .textFieldStyle(.roundedBorder).frame(width: 72).monospacedDigit()
                            } else {
                                TextField("", value: $line.amount,
                                          format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                                    .textFieldStyle(.roundedBorder).frame(width: 72).monospacedDigit()
                            }
                            Button {
                                extraLines.removeAll { $0.id == line.id }
                            } label: {
                                Image(systemName: "xmark.circle")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(shop.words.callIt("common.delete"))
                        }
                        // ── A PLATFORM'S CUT, OR THE SHOP'S OWN SURCHARGE ──
                        //
                        // Only a percentage can be either. A fee line is
                        // grossed up by `lib/pricing.js` — the platform takes
                        // its share of the final price, so it goes on top and
                        // the shop keeps its price; a surcharge is taken of the
                        // price before extras. A line the marketplace picker
                        // wrote is a fee by its `platformId`: shown on, and
                        // locked, with the platform named as the reason.
                        if line.isPercent {
                            HStack(spacing: 8) {
                                Toggle(shop.words.callIt("mac.extra_fee"), isOn: Binding(
                                    get: { line.isFeeLine },
                                    set: { line.fee = $0 }))
                                    .toggleStyle(.checkbox)
                                    .disabled(line.platformId != nil)
                                if let from = line.platformId {
                                    Text(shop.words.callIt("mac.extra_fee_from", [
                                        "platform": .string(platforms.first(where: { $0.id == from })?.name ?? from),
                                    ]))
                                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                                }
                            }
                            .padding(.leading, 4)
                        }
                    }
                    if extraLines.contains(where: \.isPercent) {
                        Text(shop.words.callIt("mac.extra_fee_hint"))
                            .font(TypeScale.caption()).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: 420, alignment: .leading)
                    }
                    Button(shop.words.callIt("calc.add_extra_line")) {
                        extraLines.append(Shop.ExtraLine())
                    }
                    .buttonStyle(.borderless)
                }
            }
            .onChange(of: extraLines) { Task { await reprice() } }

            GridRow {
                Text(shop.words.callIt("oe.shipping")).gridColumnAlignment(.trailing)
                    .foregroundStyle(.secondary)
                HStack(spacing: 8) {
                    amount($shippingCost)
                    Text(shop.words.callIt("pay.deposit_label")).foregroundStyle(.secondary)
                    amount($deposit)
                }
            }
        }
    }

    /// Where the cost went, before margin.
    ///
    /// Four figures, and any of them may be zero for a good reason — a job with
    /// no hours has no labour. What matters is that a shop can SEE it is zero,
    /// which is the thing that was missing while this app quoted material and
    /// called it a price.
    @ViewBuilder private var breakdown: some View {
        let sum = Self.breakdownSum(parts)
        if sum.m + sum.k + sum.l + sum.b > 0 {
            CostBreakdownRow(shop: shop, material: sum.m, machine: sum.k, labour: sum.l, buffer: sum.b)
        }
    }

    /// The cart's cost, by where it went: each part's breakdown is for ONE
    /// piece (`part.cost` beside it is too, and the row shows cost × qty), so
    /// it is counted `qty` times. Summed once per line, a "×4" bracket showed a
    /// quarter of its material, machine, labour and buffer under a total that
    /// charged all four (beta.38 review, Nov 16).
    static func breakdownSum(_ drafts: [Draft]) -> (m: Double, k: Double, l: Double, b: Double) {
        drafts.reduce(into: (m: 0.0, k: 0.0, l: 0.0, b: 0.0)) { out, d in
            guard let p = d.parts else { return }
            let q = Double(max(d.qty, 0))
            out.m += p.material * q; out.k += p.machine * q; out.l += p.labor * q; out.b += p.buffer * q
        }
    }

    /// What it comes to, said once and plainly.
    private var total: some View {
        HStack(spacing: 8) {
            Text(shop.words.callIt("common.total")).foregroundStyle(.secondary)
            // In its currency, always (UI review Dec 13, J2): a customer kept in another currency is
            // quoted in theirs, and the mark says which, so the figure is never read as the shop's money.
            let currency = quotedCurrency ?? shop.currency
            Text(!withoutCost.isEmpty ? "—" : quoted.map { Money.text($0.total, currency, digits: CurrencyDigits.minor(currency)) } ?? "—")
                .font(TypeScale.title(weight: .semibold)).monospacedDigit()
            // What the total carries in tax, as the job page says it: inside the price, or on top.
            if withoutCost.isEmpty, let line = Self.taxLine(split: quotedTax, mode: shop.taxProfile?.mode,
                                       name: shop.taxProfile.map { Shop.taxLabel($0.name, words: shop.words) },
                                       currency: currency, words: shop.words) {
                Text(line).font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            }
            if let quoted, quoted.differsFromComputed, let computed = quoted.computedTotal {
                // A rounded or typed total never passes for a calculated one.
                Text(shop.words.callIt(quoted.priceSource == "override" ? "pe.price_is_override" : "pe.price_is_rounded")
                     + " · " + shop.words.callIt("pe.price_is_base") + " " + Money.figure(computed))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            }
            if let quoted, quoted.discountAmount > 0 {
                Text("−" + Money.figure(quoted.discountAmount))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            }
            if let quoted, quoted.rushFee > 0 {
                Text("+" + Money.figure(quoted.rushFee) + " " + shop.words.callIt("calc.rush_fee"))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            }
            // The shop's fixed costs by the print hour — in the total, marked
            // up, and said here so the shop sees why the price moved.
            if let quoted, let overhead = quoted.overhead, overhead > 0 {
                Text(shop.words.callIt("calc.bd.overhead") + " " + Money.figure(overhead))
                    .font(TypeScale.body()).foregroundStyle(.secondary).monospacedDigit()
            }
            // THE SHOP'S MINIMUM ORDER. Settings has always saved it and only
            // the other app's calculator read it: here a job was quoted under
            // the minimum with nothing said. A warning, as there — the shop
            // may have its reasons — never a refusal.
            if let quoted, let min = Self.belowMinimum(total: quoted.total, settings: shop.settingsDict) {
                Text(shop.words.callIt("calc.min_order_warn", ["min": .string(Money.figure(min))]))
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
            }
            // Percentage fees too high to build into the price (the rule's
            // cap): the shop keeps less than this total reads as, so say so.
            if let quoted, quoted.feeWarning == "fees-too-high" {
                Text(shop.words.callIt("calc.fee_pct_too_high", ["pct": .number(quoted.feePct ?? 0)]))
                    .font(TypeScale.body()).foregroundStyle(Khayt.late)
            }
        }
    }

    /// The "Or set the price" box holds something that is not a number, so the
    /// price in force is NOT what the box shows. Nothing is saved until it is.
    private var priceNotRead: Bool { TypedNumber.unreadable(overrideText) }

    var footer: some View {
        HStack {
            if priceNotRead {
                SaveProblem(text: shop.words.callIt("mac.price_not_read"))
            } else if let problem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention).lineLimit(2)
            } else if let note = Self.footerNote(parts: parts.count, pending: draft.isComplete,
                                                 justAdded: addedOnSave) {
                Text(shop.words.callIt(note)).font(TypeScale.caption()).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            // Escape used to throw a five-part job away in one keypress.
            Button(shop.words.callIt("common.cancel")) {
                if Self.worthAsking(parts: parts.count, pending: draft.isComplete) { discarding = true }
                else { shop.takingAJob = false }
            }
            .keyboardShortcut(.cancelAction)
            .confirmationDialog(shop.words.callIt("mac.discard_q"), isPresented: $discarding) {
                Button(shop.words.callIt("mac.discard"), role: .destructive) { shop.takingAJob = false }
                Button(shop.words.callIt("mac.keep_editing"), role: .cancel) {}
            }
            // Return presses whichever was asked for: Take the job, unless the
            // sheet was opened to make a quote.
            // Off, with a spinner, from the first press until the job is
            // written: a second press made a second job (Turki, Nov 30).
            if shop.creatingJob { ProgressView().controlSize(.small) }
            Button(shop.words.callIt("mac.save_quote")) { Task { await save(asQuote: true) } }
                .keyboardShortcut(preferQuote ? .defaultAction : nil)
                .disabled((!takeable && !draft.isComplete) || priceNotRead || shop.creatingJob)
            Button(shop.words.callIt("mac.take_the_job")) { Task { await save(asQuote: false) } }
                .keyboardShortcut(preferQuote ? nil : .defaultAction)
                .disabled((!takeable && !draft.isComplete) || priceNotRead || shop.creatingJob)
        }
        .padding(18)
    }

    /// A number field and the unit it is in.
    ///
    /// The unit is NOT decoration. `discountPct` is a percentage and the field
    /// said only "0", so a shop knocking fifty riyals off a job would type 50
    /// and take half the price off instead. Machines and spools already state
    /// their units this way — "mm" beside the nozzle, the currency beside a
    /// roll's cost — and money that does not is the field that gets it wrong.
    private func unit(_ value: Binding<Double>, _ width: CGFloat, _ suffix: String) -> some View {
        HStack(spacing: 4) {
            TextField("", value: value, format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                .textFieldStyle(.roundedBorder).frame(width: width).monospacedDigit()
            Text(suffix).foregroundStyle(.secondary)
        }
    }

    private func percent(_ value: Binding<Double>) -> some View { unit(value, 70, "%") }

    private func amount(_ value: Binding<Double>) -> some View {
        unit(value, 90, Money.mark(shop.currency))
    }

    // MARK: - What it costs, and what it comes to

    /// Everything the price depends on, so the preview re-runs when any of it
    /// moves and not on every keystroke in the job's name.
    private var signature: String {
        "\(parts.map { "\($0.cost)x\($0.qty)@\($0.agreedPrice ?? -1)h\($0.hours)\($0.uncosted)" }.joined())|\(shop.overheadPerHour)|\(product?.id ?? "")|\(margin)|\(discountPct)|\(shippingCost)|\(rush)|\(rule.step)|\(rule.mode)|\(rule.override ?? -1)|\(componentsCost)|\(clientId ?? "")|\(assemblyQty)"
    }

    private func addPart() async {
        // TAKEN BEFORE THE FIRST AWAIT. Return in the grams field and the
        // default button can both land here; with the draft still in place
        // across the awaits below, both appended it and the part was on the
        // job twice, at twice the price and filament.
        guard draft.isComplete || draft.uncosted else { return }
        var next = draft
        // A copied part taken back to be completed is the same part, with its own marks; one
        // still without a weight and a time goes back as it was.
        let copied = draft.uncosted
        if copied, !draft.isComplete {
            draft = Draft()
            parts.append(next)
            checkProductPrice()
            return
        }
        draft = Draft()
        // One crossing for all three: the figure, where it went, and what it was
        // worked out at. They have to agree, so they are asked for together
        // rather than computed twice from the same inputs.
        defer { Task { await readComparables() } }
        // A hand part beside a product that charges its labour once: whether
        // it shares those is the shop's rule (`addedPartMark`), asked of this
        // cart's once-costs BEFORE costing it.
        let cart: JSONValue = .object(["labourCost": .number(cartOnce.labour),
                                       "packagingCost": .number(cartOnce.packaging)])
        let mark = await shop.handPartMark(cart)
        if mark, !copied { next.raw["orderLevelCosts"] = .bool(true) }
        // A new part: prep once for its line, finishing per piece.
        if !copied { for (key, value) in Shop.newPartMark { next.raw[key] = value } }
        let costed = await shop.costedPart(spoolId: next.spoolId,
                                           grams: TypedNumber.parse(next.grams) ?? 0,
                                           hours: TypedNumber.parse(next.hours) ?? 0,
                                           qty: next.qty, extra: next.raw)
        next.uncosted = false
        next.take(costed)
        // A copied part that still says no price for its filament stays named, not priced without it.
        // So does any part made with a spool the book has no price for, or with no spool chosen.
        if shop.lacksFilamentPrice(next) || (copied && (next.cost <= 0 || (!shop.spools.contains { $0.id == next.spoolId }
            && PartFigures.isBare(.object(next.raw.merging(["printWeight": .number(TypedNumber.parse(next.grams) ?? 0)]) { $1 }))))) {
            next.uncosted = true
        }
        // A part added AFTER the customer was chosen takes their agreed price
        // too. The other app applies agreements only at the moment the
        // customer is picked; here the customer is usually picked first.
        if let agreed = await shop.agreedPrices(for: [next.name], clientId: clientId).first ?? nil {
            next.agreedPrice = agreed
        }
        parts.append(next)
        checkProductPrice()
    }

    private static func pieces(_ parts: [Draft]) -> [ProductPriceKept.Piece] {
        parts.map { .init(id: $0.id.uuidString, qty: Double($0.qty)) }
    }

    /// After a part was added or taken out: the product's typed price is the job's only while the job
    /// is just that product. A part back in the fields to be completed still counts as it was. A price
    /// the shop typed over it is the shop's, and stays.
    private func checkProductPrice() {
        guard let taken = productTaken else { return }
        guard overrideText == productPrice.shown else {
            productTaken = nil
            productPrice.own = nil
            return
        }
        let editing = taken.filter { $0.id == draft.id.uuidString }
        guard assemblyQty != productSets
                || !ProductPriceKept.stillProducts(taken: taken, parts: Self.pieces(parts) + editing) else { return }
        // Ended for good: another customer must not bring it back in their currency.
        productTaken = nil
        productPrice.own = nil
        overrideText = ""
        rule.override = nil
        productPriceEnded = !parts.isEmpty
    }

    /// What choosing a customer brings with it: their discount, and the
    /// prices they have agreed for the parts already in the cart.
    ///
    /// The agreed figure is the PRICE of that part — the cost stays the cost,
    /// and the shared rule charges the agreed figure instead of cost plus
    /// margin (`lib/price-agreements.js`). A part with no agreement for this
    /// customer loses one a previous customer left on it.
    private func customerChosen(_ chosen: String?) async {
        guard let chosen, let client = shop.clients.first(where: { $0.id == chosen }) else {
            for i in parts.indices { parts[i].agreedPrice = nil }
            return
        }
        if client.defaultDiscount > 0 { discountPct = client.defaultDiscount }
        let prices = await shop.agreedPrices(for: parts.map(\.name), clientId: chosen)
        for (i, price) in prices.enumerated() where i < parts.count {
            parts[i].agreedPrice = price
        }
    }

    /// Ask what this shop has made on jobs in this material.
    ///
    /// Keyed on the cart's first bound spool, because that is what the shop has
    /// said the job is made of. With nothing bound the rule falls back to every
    /// priced job and says so through `basis`, which is why the sentence names
    /// the material only when the comparables actually are that material.
    private func readComparables() async {
        let material = parts.compactMap { part in
            part.spoolId.flatMap { id in shop.spools.first { $0.id == id }?.material }
        }.first ?? ""
        comparables = await shop.priceComparables(material: material)
    }

    /// Ask for a second opinion on the margin.
    private func advise() async {
        guard let c = comparables, c.hasHistory, !advising else { return }
        advising = true
        advice = nil
        defer { advising = false }
        let material = parts.compactMap { part in
            part.spoolId.flatMap { id in shop.spools.first { $0.id == id }?.material }
        }.first ?? ""
        guard let raw = await shop.priceComparablesRaw(material: material) else { return }
        // What the job costs: parts, components, and a product's labour and
        // packaging carried once (`lib/order-money.js jobCost`, as the
        // desktop's aiSuggestPrice): the margin advised is measured against
        // everything the price has to cover.
        let cost = await shop.cartCost(parts: parts, componentsCost: componentsCost, once: cartOnce)
        let grams = parts.reduce(0.0) { $0 + (TypedNumber.parse($1.grams) ?? 0) * Double($1.qty) }
        let hours = parts.reduce(0.0) { $0 + (TypedNumber.parse($1.hours) ?? 0) * Double($1.qty) }
        switch await shop.recommendMargin(comparables: c, raw: raw, cost: cost,
                                          grams: grams, hours: hours, material: material) {
        case .advised(let said):
            margin = said.markup
            // The REASON, always. A margin that changed with no sentence beside
            // it is a number a shop cannot argue with when a customer does.
            advice = said.rationale.isEmpty
                ? shop.words.callIt("mac.advice_no_reason",
                                    ["pct": .number(said.margin)])
                : said.rationale
        case .refused(let why):
            advice = why
        }
    }

    /// The job as `newOrder` will be handed it. ONE builder for the preview
    /// and the save, so the two cannot be given different jobs.
    private func jobInput(asQuote: Bool) -> [String: JSONValue] {
        shop.newJobInput(
            parts: parts, project: project, clientId: clientId,
            margin: margin, discountPct: discountPct, shippingCost: shippingCost,
            deposit: deposit, rush: rush, asQuote: asQuote, fromProduct: product,
            assemblyQty: hasComponents ? Double(assemblyQty) : nil,
            rule: rule, extraLines: extraLines,
            // The rate the preview was priced at, so the job is saved at the
            // price the sheet showed.
            overheadPerHour: shop.overheadPerHour,
            onceCosts: cartOnce,
            notes: notes, dueDate: promised && !asQuote ? Shop.localDay(promisedDay) : nil,
            priorityLevel: priority,
            carried: carried)
    }

    /// The total, from the rule the job is saved by (`previewTotal`): the
    /// costed base, what was agreed, the overhead hours and the customer's
    /// currency are worked out there, once, for every app.
    private func reprice() async {
        let input = jobInput(asQuote: preferQuote)
        takeable = await shop.canTakeNewJob(input)
        guard !parts.isEmpty else { quoted = nil; quotedCurrency = nil; quotedTax = nil; return }
        let preview = await shop.previewNewJob(input)
        quoted = preview?.quote
        quotedCurrency = preview?.currency
        if let total = preview?.quote.total { quotedTax = await shop.taxSplit(total) } else { quotedTax = nil }
    }

    /// A part row's figures at its quantity: the agreed price, the calculated one it replaced, and
    /// whether the agreement sells it below that (more than half a cent).
    static func agreedLine(agreed: Double, calculated: Double, qty: Int) -> (agreed: Double, calculated: Double, below: Bool) {
        let a = agreed * Double(qty), c = calculated * Double(qty)
        return (a, c, a < c - 0.005)
    }

    /// The total's tax line: "Includes VAT 5.87 SAR" when the tax is inside the price, "+ VAT 6.75 SAR"
    /// when it goes on top; nil for a shop with no registered tax, or no tax in this total.
    static func taxLine(split: TaxSplit?, mode: TaxProfile.Mode?, name: String?, currency: String, words: Words) -> String? {
        guard let split, let mode, let name, split.taxTotal >= 0.005 else { return nil }
        let amount = Money.text(split.taxTotal, currency, digits: CurrencyDigits.minor(currency))
        let key = mode == .inclusive ? "mac.total_includes_tax" : "mac.total_plus_tax"
        return words.callIt(key, ["name": .string(name), "amount": .string(amount)])
    }

    /// The shop's minimum order amount when `total` is under it, else nil.
    static func belowMinimum(total: Double, settings: [String: JSONValue]) -> Double? {
        guard case .number(let min)? = settings["minOrderAmount"], min > 0, total > 0, total < min - 0.005 else { return nil }
        return min
    }

    /// Whether Cancel asks first: there is a part on the job or in the fields.
    /// A sheet with only a name typed closes as it always did.
    static func worthAsking(parts: Int, pending: Bool) -> Bool { parts > 0 || pending }

    /// The caption beside the buttons: why they are greyed out, or that the
    /// part in the fields has just been put on the job.
    static func footerNote(parts: Int, pending: Bool, justAdded: Bool) -> String? {
        if justAdded { return "mac.part_added_check" }
        if parts == 0 && !pending { return "mac.add_part_first" }
        return nil
    }

    private func save(asQuote: Bool, checked: Bool = false) async {
        guard !priceNotRead, !shop.creatingJob else { return }
        // A PART TYPED BUT NEVER "ADDED" IS PART OF THE JOB. It used to be
        // dropped without a word — and with nothing else on the job both
        // buttons were greyed out with no reason given. The same fault the
        // product editor had in Sep 2026 (`ProductSheet.effectiveParts`). The
        // part goes onto the job and the total is worked out again, and the
        // sheet stays open once so the price that saves is a price the shop
        // has seen.
        if draft.isComplete || draft.uncosted {
            await addPart()
            await reprice()
            addedOnSave = true
            return
        }
        addedOnSave = false
        // No job at the price of the rest, or of labour alone. A typed price is the shop's own.
        guard withoutCost.isEmpty else {
            problem = withoutCostText
            return
        }
        problem = nil
        // A quote reserves nothing, so only taking the job asks.
        if !asQuote, !checked {
            let warnings = await shop.overcommitWarnings(for: parts)
            if !warnings.isEmpty { overcommitted = warnings; return }
        }
        await shop.createJob(jobInput(asQuote: asQuote), sheetKey: sheetKey)
        if shop.moveProblem == nil { shop.takingAJob = false } else { problem = shop.moveProblem }
    }
}

/// Where a new job's cost went, before margin: four figures in one row (the
/// new job sheet's breakdown). A view of its own, taking the figures as
/// values, so the UI review can shoot it with six-figure amounts (C2b batch 9).
struct CostBreakdownRow: View {
    let shop: Shop
    let material: Double
    let machine: Double
    let labour: Double
    let buffer: Double

    var body: some View {
        HStack(spacing: 14) {
            chip("calc.bd.material", material)
            chip("calc.bd.machine", machine)
            chip("calc.bd.labor", labour)
            chip("calc.bd.buffer", buffer)
        }
    }

    private func chip(_ key: String, _ value: Double) -> some View {
        HStack(spacing: 4) {
            Text(shop.words.callIt(key)).foregroundStyle(.secondary)
                .truncationMode(.tail)
            // The money is never the part that is cut (C2b batch 9): the
            // figure keeps its width and the word gives way first.
            Text(Money.figure(value)).monospacedDigit()
                .fixedSize().layoutPriority(1)
        }
        .font(TypeScale.caption())
        // One line, always. A label that wraps inside a row whose height the
        // window is measuring is the shape that crashed this app once — see
        // `SidebarLayoutTests`. Four of these across a 560pt sheet is a
        // comfortable fit until somebody quotes six figures, and then they
        // shrink rather than fold — never under the label role
        // (ShrinkFloorTests), and then the word, not the figure, is cut.
        .lineLimit(1)
        .minimumScaleFactor(0.91)
    }
}

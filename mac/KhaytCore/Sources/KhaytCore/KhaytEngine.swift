import Foundation

/// Khayt's business logic, typed, on one serialised queue.
///
/// Every screen in the Mac app asks this for a number. Nothing above it ever
/// sees a `JSValue`, and nothing below it is written twice: the arithmetic is
/// the same code the Electron app runs, and `MoneyParityTests` fails if the two
/// ever disagree.
///
/// A `JSContext` must be touched from one thread at a time, so the runtime is
/// confined to an actor. Calls are cheap — JSON across a boundary in the same
/// process — and none of them do I/O.
///
/// The actor runs on a thread of its own (`EngineThread`): the context is made
/// there, every call runs there, and JavaScriptCore's own timers fire there —
/// never on Swift's 512 KB pool threads, and never on the main thread.
public actor KhaytEngine {
    let runtime: JSRuntime
    /// A test's switch; see `ruleSettings` (KhaytEngine+RuleSettings.swift).
    var probesRuleSettings = false
    private let thread: EngineThread

    public nonisolated var unownedExecutor: UnownedSerialExecutor {
        thread.asUnownedSerialExecutor()
    }

    /// The filament catalogue is 0.9 MB of JSON and a search runs on every
    /// keystroke. It is read into the context once and kept — immutable data
    /// from the app bundle, so there is nothing to invalidate.
    private var filamentCatalogLoaded = false

    /// The modules this engine exposes, in dependency order.
    static let modules = [
        "tax",
        // What an online order takes off the shelf. The storefront sells
        // against `settings.storefront.stockQty` and one screen in the whole
        // app has ever written that number — a person typing it — so a shop
        // that sold four of twelve went on publishing twelve. The arithmetic
        // is shared because the desktop, the LAN server and this app all have
        // to reach the same figure about a count a customer can see.
        "shelf-sale",
        // A signed Salla or Zid order, as the print log records it: the row it
        // becomes, the platform's own id that stops a retry being a second
        // order, and what it takes off the shelf above. The rule the LAN
        // server's webhook runs, lifted out of `lib/lan-server.js` so this app
        // answers the address it hands a storefront. After `shelf-sale`, which
        // it reads.
        "storefront-orders",
        "storefront-webhook",
        // A store order as a real job: each line matched to a catalogue
        // product (SKU, then exact name, else left for the shop to pick) and
        // the product's parts built the way a job from the catalogue has them.
        // `storefront-webhook` reaches it at call time, so its place before
        // the costing modules below does not matter.
        "store-order-job",
        // The warning a shop gets when filament runs out. It was twelve lines
        // inside the renderer, so this app drew the switch that turns it on
        // and had nothing to send.
        "low-stock-alert",
        // The file a shop gives its accountant. Two modules, and BOTH are
        // needed: `accounting-export` lays out the columns, and
        // `accounting-rows` decides what the rows say — that a quote is not an
        // invoice, what the shop's VAT rate and pricing mode are, which
        // customer a clientId belongs to. Calling the formatter without the
        // rows module produces a file that looks right and states 0.00 VAT on
        // every line.
        //
        // ROWS FIRST: it reads the tax profile through `KhaytTax`, and under
        // JavaScriptCore there is no require — it falls back to the global,
        // which only exists once `tax` has run. `tax` is the first module in
        // this list, so both are satisfied.
        "accounting-export",
        "pricing",
        // A marketplace's cut, as quote lines. It needs `pricing` only in the
        // sense that the lines it emits are the ones `pricing` already
        // resolves — percentages against the pre-extras subtotal, flat amounts
        // as they are — so there is nothing here the calculator has to learn.
        "platform-fees",
        "payment-plan",
        // Deposits erased by the instalment-save defect (#500). The code is
        // fixed; books written before it are not, and this app could not even
        // TELL a shop its own figures were wrong — it reported it nowhere,
        // while the other app has had a banner for it since the fix.
        //
        // AFTER `payment-plan` by habit rather than need: it reads nothing
        // from it, but the two are the same subject and a reader looking for
        // one should find the other.
        "deposit-audit",
        "split-order",
        "business-scope",
                // Which printer should take which job, and in what order.
        //
        // The Electron kanban has had this since 3.0 — `renderer/kanban.js`
        // calls `proposeSchedule` for its "Suggest assignments" panel — and the
        // Mac could not schedule at all, because this module was never in the
        // list. The rule is 300 lines of tested, deterministic JavaScript with
        // no `Date.now()` in it; the Mac gets the same answers by running the
        // same file, not by growing a second scheduler.
        // DOWNTIME MUST COME FIRST. `scheduling` asks it how long a machine
        // is out of action, and reaches it through a global — there is no
        // `require` in JavaScriptCore. Without it the scheduler does not
        // raise; it falls back to zero and quietly stops knowing a printer is
        // booked out for a belt change, which is the whole reason it consults
        // downtime at all. `lead-time-publish` reads it the same way.
        "downtime",
        "scheduling",
        // What can go on one plate together. The sibling of `scheduling`: that
        // one decides WHICH PRINTER a job goes to, this one decides WHAT RUNS
        // TOGETHER on a plate, and a shop with one machine needs the second far
        // more than the first. Pure arithmetic — no clock, no dependency — so
        // it sits beside the scheduler with nothing to order it against.
        "plate-nesting",
        "loyalty",
        // How long a nozzle lasts, and what wears it out.
        //
        // THE DATA MODULE MUST COME FIRST. `nozzle-wear` reads it through
        // `require`, and under JavaScriptCore there is no require — it falls
        // back to `global.KhaytNozzleWearData`, which only exists if that file
        // has already run. Without it the module still LOADS and then throws on
        // the first call, which is a failure that arrives from inside a screen
        // with no clue why. Verified identical to Node's answer with it.
        "nozzle-wear-data",
        "nozzle-wear",
        // A printable sheet of QR labels for the shelf. Pure HTML in, pure HTML
        // out; the QR images are data URLs the caller resolves, because
        // generating one is a platform job and this module is shared.
        // Whether a spool has gone damp. It reads `driedAt`, which the
        // `inventory` collection did not carry until now — the only one in the
        // store lived on Bed Ready's `filamentDryLog`, a separate list of
        // labels with nothing joining it to the shelf, so a shop tracked the
        // same roll twice and the half that knew the material was not the half
        // that knew when it was dried. `spool-edit.js` records it on the spool
        // now, and this module answers about the spool itself.
        // What one order is worth and what is owed on it, and which orders
        // count towards a period. Both lifted out of the renderer so this app
        // could use the same rules rather than invent a second opinion about
        // revenue.
        "order-money",
        // Gift cards. AFTER order-money, which it reads off the global to ask
        // what an order still owes — the question it used to answer itself, in
        // the renderer, with the credit notes left out.
        "gift-card",
        // Whether a model goes on a bed. Six numbers, and until it was lifted
        // out of `mf-convert` it could only be asked during a conversion — by
        // the one app that can run one.
        // Where a model came from and what may be done with it. Pure, and the
        // one place that decides whether a print may be sold.
        // ── THE CONVERTER ────────────────────────────────────────────────
        //
        // In dependency order, because each reads the one above it off the
        // global: the profiles and the two colour strategies first, then the
        // mixer, the mesh codec that needs it, and the converter last.
        //
        // `mf-convert` also reaches for `zip-read` and `zip-write`, and it does
        // NOT get them: both are built on Node's zlib and neither can exist
        // here. That is the whole design — `convertMembers` never touches a
        // zip, and Swift does the reading and writing at the two ends.
        "printer-profiles",
        "color-bands",
        "swap-pauses",
        "filament-mixer",
        "mf-mesh",
        "full-spectrum",
        // Bambu/Orca → a PrusaSlicer project, with ColorMix blends on the
        // INDX. `mf-convert` reads it off the global, so it comes first; it
        // asks for `color-mix` only when it plans, which is loaded below.
        "prusa-project",
        // The U1's own machine G-code, limits and idle heads (bedready.io
        // #137/#138): `mf-convert` reads it off the global, because this
        // engine has no installed slicer to read them from.
        "u1-identity",
        "mf-convert",
        // "Split into plates": one plate as a project of its own (`plates`),
        // then the ordinary conversion with that plate's own colours
        // (`plate-split`). Both after `mf-convert`, which they read off the
        // global; neither touches a zip, the same split as the converter.
        "plates",
        "plate-split",
        "kpi-rows",
        // What needs a shop's attention, and the figures on the dashboard.
        // Pure, zero requires, and already assigning onto globalThis — so the
        // screen a shop opens on is the same arithmetic the Electron app shows,
        // not a Swift opinion about which orders are late.
        // printer-activity first: attention's machineState projects it (C2).
        "printer-activity",
        "attention",
        "dashboard-facts",
        // Two more things the shop is meant to chase, each with its own
        // selector rather than a branch inside `attention`: an invoice past
        // its due date and still unpaid, and a quote about to expire without
        // an answer. Both were settings this app could not set and rules it
        // did not run, so the toggle in the Operations pane would have been a
        // switch wired to nothing.
        "payment-reminder",
        "quote-followup",
        // Colour, in CIELAB and CIEDE2000. Pure, no DOM, and the only place
        // in the app that knows a printed colour is not an RGB average: two
        // spools mix in LINEAR light, and "closest" means perceptual distance
        // rather than the nearest hex triple.
        "color-mix",
        // A colour's plain name ("Black", "Light grey"), never its code: the
        // spool's own name first, else the nearest everyday name by CIEDE2000
        // (on color-mix, above), else none (Turki, Nov 27 2026).
        "colour-name",
        // The multicolour print planner's rules: which spool each colour of a
        // print file starts on, what it costs, and how the spools load into an
        // AMS. Reads `KhaytColor` off the global, so after `color-mix`.
        "color-plan",
        // MakerRun's vocabularies — categories, materials, the licences its
        // upload form offers, and how they meet the record's licence ids. The
        // same file the Bed Ready publish form builds its menus from.
        "makerrun-terms",
        // The HueForge studio: a photo as a filament-painted relief for the
        // U1, and the 3MF it prints from. `HueForgeEngine` runs these in a
        // context of its own, on a thread of its own, because one plan takes
        // seconds; they are listed here so the bundle carries them and the
        // drift guards watch them. After `color-mix`, which they read off the
        // global. The 3MF module hands back MEMBERS — the zip is Swift's.
        "hueforge",
        "hueforge-flat",
        "hueforge-3mf",
        // Installing and tuning Orca-family filament presets: which printers
        // a slicer folder holds, the version to stamp, what a measurement
        // becomes. The folder walking is Swift's (`OrcaFolders`).
        "orca-presets",
        // The Calibration Assistant's tests and procedural test models.
        "calibration-models",
        // What can be printed with the filament already loaded: a model's
        // colours against a machine's heads, perceptually and by material
        // family. Needs `color-mix` above it.
        "loaded-colours",
        // One machine's waiting jobs in an order that changes spools less
        // often, without making any of them late or jumping a priority. Needs
        // `loaded-colours` above it.
        "swap-queue",
        // The converter's "Match to loaded spools": every colour of a file to
        // the loaded spool most like it, and the slot map or merge the
        // converter applies for that. Pure; reads `loaded-colours` above it
        // through its global for the material family.
        "spool-match",
        // Which LOADED head each filament of a slice prints from, a U1's heads
        // read with their run-out sensors, and a project's objects moved onto
        // them (P0, Nov 29). Reads `loaded-colours` and `color-mix` above it.
        "head-map",
        // Groups and categories. Pure, and bundled rather than ported because
        // the rule that matters is not the reading — it is that a name matching
        // one already in use IS that name and adopts its spelling. "Saudi Kings"
        // and "saudi kings" as two groups, each holding part of one collection,
        // is precisely the mess this module exists to prevent.
        "organise",
        // The third axis, and the one a shop types freehand. Bundled for the
        // same reason as `organise` and with more force: a tag is typed into a
        // comma-separated box with nothing to guide it, so "resin", "Resin" and
        // " resin" become three chips each finding a third of the files. The
        // rule that folds them is here, not in the reading, and a second copy
        // of it would fold differently on one of the two apps.
        // A product's pictures — more than one, and each saying what it IS.
        //
        // The catalogue held `imagePath` and `thumbnail`: one file and one data
        // URI, so a shop selling a printed part had a single slot for a render,
        // a photo of the real thing, a scale shot and a detail of the finish,
        // and had to choose. Bundled rather than ported because the reading is
        // not the hard part — the MIGRATION is. A product can arrive in three
        // states at once (legacy fields, the array, or both because an older
        // build edited it after a newer one saved it), and "the array wins
        // except when it is empty" is a rule that must be identical in both
        // apps or a picture resurrects itself after being deleted.
        "product-images",
        // ── WHICH STOREFRONTS AND PAYMENT SYSTEMS A MARKET USES ──────────
        //
        // A curated list per market, and the single source of truth behind the
        // Integrations directory in both apps. Bundled rather than retyped
        // because the failure of a second copy is quiet and expensive: a
        // platform id spelled differently here is an import link pointing at a
        // route the cloud does not serve, and a shop that pastes it into its
        // store gets no orders and no error.
        //
        // The global is `KhaytIntegrations`, not the derived name — see the
        // exceptions map in `JSRuntime.globalName(for:)`. `renderer/
        // integrations.js` has a comment about that name being owned by this
        // file, written the day the feature api clobbered the registry.
        "integrations-registry",
        // The one storefront that cannot be connected with a link. Medusa is a
        // self-hosted framework with no webhook UI, so the shop pastes a few
        // lines into its own project instead; handing it only a URL is handing
        // it a URL with nowhere to put it.
        "medusa-subscriber",
        // Not business logic — the one list of which store fields hold
        // credentials. Bundling it is what stops the Mac app from becoming a
        // sixth hand-maintained copy; SafeStorage encrypts exactly these.
        "store-secret-paths",
        // The body a consumer receives when an order changes, and the policy
        // for getting it there: which subscriptions match an event, how long to
        // wait after a failure, and that a 410 means stop for good. Both apps
        // deliver from these, so a consumer cannot be told two different things
        // about the same order by two copies of one shop.
        "webhooks",
        // How long any failed send is tried again (1 min … every 6 h, given up after
        // 48 h; a 4xx but 408/425/429 stops at once): read by webhook-bus below, so
        // loaded before it.
        "send-retry",
        "webhook-bus",
        // A move's owed effects and their STABLE ids (orderId, the move's own
        // statusHistory time, the kind): a webhook a move owes is sent with
        // the same body id however many times it is retried, on either app,
        // so a receiver dedupes it. After `webhook-bus`.
        "lan-owed",
        // The other integrations both apps now send the same way: an SMS
        // provider's request (Twilio, Unifonic, the shop's own webhook), a
        // paid invoice pushed to the accounting system, and the shop's own
        // scheduled KPI email. Rules only — the sending is each host's.
        "sms-request",
        "accounting-push",
        "email-digest",
        // What happens to a job when its stage changes: what may move, and what
        // moving it costs. Lifted out of renderer/order-flows.js so this app can
        // move a job by the same rules rather than reimplement the most
        // consequential write in Khayt a second way.
        //
        // ASSEMBLY MUST COME FIRST. `order-status` consults `KhaytAssembly`
        // through a `typeof` guard, so without it the completion gate does not
        // crash — it silently stops gating, and this app would let a shop
        // complete an assembly whose parts have not passed QC while the Electron
        // app refuses. A missing module that changes an answer instead of
        // raising is the worst kind, so it is listed rather than guarded against.
        "assembly",
        // What a status change emails the customer, and — before the move —
        // WHETHER it would. `order-status.outboundFor` asks this module rather
        // than carrying a second copy of the conditions, and throws when it is
        // absent: a build without it would answer "this move reaches nobody"
        // for a shop that emails every customer, and this app would then make
        // the move it exists to refuse.
        // What the customer's tracking link should say when a job moves, and
        // whether the link is live enough to be worth saying it to. The trial
        // half needs `portal-trial` and the flag in `cloud-plans`, so all
        // three travel together — without them `wouldRefresh` cannot judge a
        // trial and says yes, which is safe but is not the true answer.
        "portal-refresh",
        "portal-owner",
        "portal-trial",
        "cloud-plans",
        "order-email",
        // WhatsApp updates to customers: the Saudi number in the one shape
        // `wa.me` takes, which milestone a job is at, the customer's
        // language, and the message. `wa-template` is the placeholder rule
        // it fills with — the same one `WaTemplate.swift` ports.
        "wa-template",
        // …and the request that SENDS one through the shop's own WhatsApp
        // Business account, a template Meta approved. Before
        // `whatsapp-message`, which asks it whether a template name is one.
        "whatsapp-send",
        "whatsapp-message",
        "order-status",
        // The ONE next step for a job (S1, Nov 2026): the Mac's button, the
        // phone's pinned bar and the desktop's page all ask it. After
        // `order-status` (stage, gate) and `order-money` (what is owed),
        // which it reads off `globalThis`.
        "order-next-step",
        // ── HOW WRONG THE SHOP'S OWN ESTIMATES ARE ────────────────────────
        //
        // Three modules for one answer, and none of them can give it alone.
        // `order-file-link` allocates a finished job's real figures back to the
        // parts that made it — carrying which print file each came from, and
        // whether a printer MEASURED the figures or somebody typed them.
        // `printer-actuals` compares one estimate to one actual, returning null
        // rather than zero for a side it does not know, which is what keeps "we
        // have no idea" out of a median instead of dragging it toward nothing.
        // `estimate-variance` groups the readings by MODEL, which is the unit a
        // shop can act on: an order happened once, at a price already charged.
        //
        // `estimate-variance` takes the other two as arguments rather than
        // reaching for them, so the load order here is for a reader's benefit
        // rather than the runtime's.
        "order-file-link",
        "printer-actuals",
        "estimate-variance",
        // …and the same question asked of the MACHINE rather than the model.
        // `machine-accuracy` shares `printer-actuals`' comparison and
        // `estimate-variance`' median and confidence thresholds, injected, so
        // the two panels cannot disagree about what counts as enough evidence
        // or about how a percentage is rounded. It exists because analytics
        // answered this from `completedAt - printingStartedAt` — a field only
        // written when somebody drags a job into the printing stage by hand —
        // and so showed nothing at all to a shop whose jobs are logged from the
        // printer's own history, which is every shop this app was built for.
        "machine-accuracy",
        // …and the cache those measurements are frozen into. A printer's
        // filament and duration counters are per-JOB and reset when the next
        // print starts, so "read them when the shop marks the order done" is
        // not a plan — the machine may be two jobs further on. Khayt freezes
        // them on the edge out of printing and PERSISTS them under
        // `printerCompletions`, which is how this app can offer a measured
        // figure without polling a printer itself.
        "printer-poll-cache",
        // The background poll steps aside while a person's command is on
        // its way to a printer (C6): one instance, held in the runtime.
        "poll-yield",
        // One result per print run (P4), and which controls a model has on
        // top of what its protocol can send (C5). printer-capabilities reads
        // printer-commands at call time.
        "run-result",
        // How often each printer's prints come out right, counted from the
        // results above (reads run-result at call time). The phone works it
        // out from this too.
        "printer-success",
        "printer-capabilities",
        // A printer that changed address is not a printer that went away. Reads
        // the cache above to decide which machines have actually gone quiet.
        "printer-relocate",
        // The camera half. Every decision about a webcam is in here — where a
        // printer of each family might serve one, what the owner typed
        // normalised against the printer's host, whether a response is an image
        // worth showing, and WHICH HOST a snapshot may be fetched from at all.
        //
        // That last one is not a detail: a webcam lives on the LAN, so private
        // addresses have to be allowed, which would be an open SSRF hole if the
        // URL were free-form. `assertWebcamHostAllowed` allows the printer or a LAN address
        // already configured for that machine's printer API, and the owner does
        // not choose the host at fetch time. Nothing here may fetch a snapshot
        // without asking it first.
        "webcam",
        // …and what the camera is FOR at the end of a print: whether a job just
        // finished (not cancelled, not failed — a photo of a failure is not a
        // photo of the work), once per print, and which job it belongs to.
        "print-finish-photo",
        // Which machine a job was really printed on, and when: a send from
        // this app writes the job's `machineId` — the one field the machine
        // P&L, nozzle wear and depreciation read — keeping a plan it departed
        // from and a history of every send.
        "print-runs",
        // What each machine earned, and what it cost to keep earning it —
        // lifted out of `renderer/analytics.js`, where it was one screen's
        // arithmetic. This is the figure an owner retires a machine on, so two
        // implementations of it is the one thing the shared rules exist to
        // prevent.
        "machine-pl",
        // What a print drew from the wall, added up from its smart plug, and
        // the job it belongs to (the finish photo's rule) — then a machine's
        // wattage suggested from that history. And a failed print's whole
        // cost: filament, machine time, electricity.
        "print-energy",
        "failed-print-cost",
        // ── REPORTS THE MAC COULD NOT DRAW ────────────────────────────────
        //
        // Each was written and tested while fixing a real arithmetic fault in
        // the Electron screen it belongs to, and stayed behind because the Mac
        // had no screen to put it on. A rule the other app has and this one
        // does not is the gap [[khayt-mac-is-the-product]] says not to leave.
        //
        // None of them reads another module, so none needs an ordering note —
        // unlike `nozzle-wear` and `printer-catalog` above.
        //
        // ONE MORE WAS CONSIDERED AND IS DELIBERATELY NOT HERE, because
        // bundling a rule nothing can call is how a module ends up correct,
        // shipped and dead:
        //
        //   `supplier-prices` — the Mac already answers this, and better.
        //   It wants a suppliers list with purchase records inside it, which
        //   no book in this repo has: not the sample shop, not the live one.
        //   `MaterialCostCard` asks the same question of the SPOOLS, which
        //   every shop does have, and groups by unit for the same reason.
        //   A second card sourced from nothing would be empty in every shop
        //   that has ever opened this app.
        //
        "client-sources",
        // Whether customers come back, and how soon. Beside where they came
        // from: one says how a shop finds people, this says whether it keeps
        // them.
        "client-retention",
        // What a finished job takes off the shelf: the grams, the hourly
        // consumables, the bought-in components, the packaging. Lifted out of
        // renderer/inventory.js because the move being shared is not enough —
        // a completion that silently failed to deduct would leave a shop
        // ordering filament it does not have.
        "order-deduction",
        // What an inventory item is COUNTED IN — grams of filament,
        // millilitres of resin, sheets of ply. Loaded before anything that
        // asks whether an item is low, because the threshold is in the item's
        // own unit.
        "inventory-units",
        // What KIND of machine this is — filament, resin, UV flatbed, laser,
        // CNC — and what follows: what it consumes, what wears out on it, and
        // whether any protocol in this repo can ask it anything. Loaded early
        // because screens and rules both read it.
        "machine-kinds",
        // The next 48 hours on the machines. Reads `scheduling` for the queue
        // order and `order-deduction` for what a job needs off the shelf, so
        // the band cannot disagree with the board about which job runs next or
        // with the shelf about whether it can. Loaded AFTER both, because it
        // reaches for them through the global.
        "machine-band",
        // What each machine is doing, for a screen across the shop: one card
        // each, the job on it and how far along. The kiosk window draws it;
        // the desktop's board draws the same cards.
        "kiosk",
        // What a shop has been paid, and what that makes an order. One answer
        // to "is this paid" instead of the three that had drifted apart — the
        // smallest of which was the one that WROTE the field the others read.
        "order-payment",
        // The Hijri (Umm al-Qura) date an invoice prints beside its issue
        // date. INVOICE_SCRIPT handed the document an empty string instead, so
        // the "Show Hijri date" switch — on by default — printed nothing here.
        "hijri-date",
        // A Tabby / Tamara pay-later link on a job, and finishing it: what each
        // provider's status asks of the shop (Tamara's authorise within 72 h,
        // Tabby's capture), and the requests that say so — the same body, host
        // and reading of the answer the desktop's main process sends. The Mac
        // only carries them (`BnplClient`).
        "bnpl-confirm",
        "bnpl-requests",
        // Changing a job's own details, and remembering that it changed. Five
        // fields are recorded because those are the ones a customer can be told
        // a different answer about later.
        "order-edit",
        // A customer's address in fields (Turki, Nov 10): the National
        // Address, the text every older build reads, and the rule that keeps
        // a row the old desktop's save can read.
        "customer-address",
        // Spools, clients and products from a spreadsheet: the parse, the
        // column matching, the duplicate tests and the records — the rules the
        // desktop's Import CSV ran inline, so File ▸ Import CSV… builds the
        // same records from the same file.
        "csv-import",
        // A job that failed inspection: the fields the metrics count, the
        // defect the analytics table is built from, and the waste row.
        "qc-failure",
        // What one part of a job costs to make, and what a new job IS. The
        // record was written inline in logPrint, reading twenty form controls,
        // which is why only the Electron window could create one — and why this
        // app could not replace it.
        //
        // WORKING-WEEK FIRST: order-new estimates a due date from it and reaches
        // it through a global, so listing it after would give every new job a
        // default eight-hour day instead of the shop's own.
        //
        // PORTED, AND STILL BUNDLED. `WorkingWeek` in Swift is what this app
        // asks, but `order-new.js` and `lead-time-publish.js` still read
        // `KhaytWorkingWeek` at run time, and removing it gave every new job a
        // due date two days out — silently, because an undefined global reads
        // as a missing setting rather than as an error. Caught by
        // `UnbundlingIsSafeTests`, which exists for exactly this, and confirmed
        // by `NewOrderParityTests`. It leaves the bundle when its last two
        // JavaScript readers are ported, and not before.
        "working-week",
        // When each queued job will actually be READY, and which will miss
        // their due date because of it. `working-week` first: the day rate this
        // projects with comes from the shop's own hours.
        // What a print costs money at when nobody has said otherwise. BEFORE
        // calculator-cost, because it supplies four of the six things that
        // module adds up — and a caller that omits them gets a price with
        // material in it and no error at all.
        // What a machine loses in value, and the wear rate that follows from
        // it. BEFORE print-rates, which asks it for a machine's derived rate.
        "depreciation",
        "print-rates",
        "calculator-cost",
        // A failure allowance learned from the shop's own QC fails and waste.
        "failure-rate",
        // The id a part without one is owed (stable across computers).
        // Before `order-new` and `recurring-orders`, which give it.
        "part-ids",
        "order-new",
        // A linked reprint after a QC failure — the desktop's rule, so a Mac
        // reprint reaches the first-pass and RMA figures. After `order-new`,
        // which makes the new job.
        "reprint",
        // Voiding an invoice and issuing a credit note — the desktop's
        // records (`voidedAt`, `creditNotes[]`) and its credit note document.
        "invoice-reversal",
        // The job intake waiting list the LAN intake form writes into: what
        // is shown, saving, promoting, the funnel.
        "intake-queue",
        // A customer's standing order and their agreed prices. The recurrence
        // engine is what the schedule advances by (the 31st of January to the
        // 28th of February, not the 3rd of March), and the recurring rule
        // reaches it and `order-new` through globals at call time, so the
        // order here is only that all three are present.
        "subscriptions",
        "recurring-orders",
        // What a copy of a job or a product carries (⌘D). The job copy is
        // `order-new`'s input, so it is created by the same rule as any job.
        "record-duplicate",
        // Which jobs and customers may be deleted (never an invoiced or a paid
        // job — those are cancelled), and what a delete tidies. The desktop's
        // `deleteLog` asks the same rule.
        "record-delete",
        // A printer in service, under service or retired, and when one may be
        // deleted at all (only when nothing in the book names it).
        "machine-status",
        // Which language a shop writes its customers' names in, and which of
        // them to show. Not the interface language: a shop that writes only
        // Arabic must not be shown the stale English name left over from setup.
        "content-languages",
        // The document a customer is handed, and the QR a Saudi tax invoice
        // must carry. INVOICE-LANGUAGE FIRST: the document asks it whether to
        // print a second language, through a global, so listing it after would
        // give every invoice the English-only answer.
        "invoice-language",
        "zatca-qr",
        // Phase 2: whether an invoice has been REPORTED to the tax authority,
        // as against merely carrying a QR. The decisions only — signing the
        // document needs Node crypto and stays in the Electron app for now.
        // What matters here is that a Mac shop can see an invoice it handed a
        // customer has not been reported, which is a compliance problem and was
        // invisible on this side.
        // PRINT-DATE FIRST: the document's own date formatter reaches it
        // through a global, and without it every invoice this app printed
        // showed the raw ISO timestamp under DATE.
        "print-date",
        "invoice-document",
        // The shop's other papers — packing slip, delivery note, work order,
        // account statement — lifted out of the renderer so this app prints
        // the same ones. AFTER invoice-language, which it asks through a
        // global whether to print a second language.
        "shop-documents",
        // A quote's kept versions (`quoteRevisions[]`, `quoteVersion`).
        "quote-revision",
        // The currencies a shop can price in, and how a settings form is
        // saved. The save was a 240-line literal inside the Electron settings
        // page, which is why only that page could change a setting; lifted so
        // the Mac's Settings window writes the same record by the same clamps.
                "settings-edit",
        // The expense book, a failed print written down by hand, and which
        // records fall in "this month". The three rules the Expenses, Waste
        // and Reports screens are built on; each was inline in a renderer
        // handler before, which is why only the Electron window had them.
        // What a supplier's prices may be COMPARED against. Two prices are
        // comparable only when they measure the same thing: a spool of PLA and
        // a kilogram of PLA are not one trend line, and the rule that says so
        // is the whole module.
        "supplier-prices",
        // What a scanned label means. This app PRINTS those labels already —
        // `ShelfLabels` writes "KHAYT-SPOOL:<id>" onto a spool and either
        // "KHAYT-ORDER:<id>" or the customer's tracking link onto a parcel —
        // and could not read one back.
        "scan",
        // Who a message would go to, and what it would say to each of them.
        // The segmentation and the merge fields both; `fillTemplate` reaches
        // for `content-languages` to decide which of a customer's names to
        // greet them by, and that is bundled already.
        "campaigns",
        "expense-book",
        // Guessing a category from what the shop typed on the receipt line.
        // Suggestion only, applied by a tap: the keyword list is short and a
        // form that silently re-filed "PLA nozzle cleaner" as filament would
        // be wrong in the shop's own books without ever saying so.
        "expense-categorize",
        // Every collection as its own spreadsheet — the "Export all data
        // (CSV)" backup. The columns, the quoting and the formula-injection
        // guard are all decided there, which is what keeps a Mac export and an
        // Electron export the same set of files. It reads `content-languages`
        // for a record's name, and that is bundled already.
        "csv-bundle",
        "waste-entry",
        // A spool, as the shelf records it, and what correcting one means.
        // The two writers were inline in renderer/inventory.js, so only the
        // Electron window could add a spool or fix a weight — and a shop's
        // shelf drifts every day.
        "spool-edit",
        // A shop's Spoolman spools, onto the shelf — never twice, and never
        // written back. After `spool-edit`, whose record shape it follows.
        "spoolman-import",
        // A machine, and what picking a printer model fills in. NOZZLE-WEAR IS
        // ALREADY ABOVE and must be: the threshold falls back to what a nozzle
        // material is expected to last, and without it a shop gets a
        // maintenance figure of zero rather than one it can act on.
        // PRINTER-FACTS FIRST. The catalogue reaches it through a global and
        // falls back to nothing when it is absent — so without it every
        // printer comes back with no nozzle material, no hotend limit and no
        // chamber, and the machine sheet quietly offers a shop less than the
        // Electron one does. It does not raise; it just knows less.
        "printer-facts",
        // STAYS BUNDLED, even though the rule is ported. `mf-convert`'s
        // `fitWarnings` reads `KhaytPrintFit` — and `convertMembers`, which
        // this app DOES call, reaches it. Unbundling this would make
        // `printFit` undefined, `fitWarnings` return an empty list, and every
        // bed-fit warning vanish from a conversion report with nothing said.
        // Caught by `UnbundlingIsSafeTests`, which is exactly its job.
        "print-fit",
        "printer-catalog",
        "machine-edit",
        // What a shop's Telegram bot says when a job moves. Built inline in
        // renderer/integrations.js, so this app had no way to say it — which
        // is why it refused to finish a job for any shop with a bot.
        // The shop's quarters. ORDER-MONEY AND TAX ARE ALREADY ABOVE, and both
        // must be: this consults them through their globals, and without them
        // it does not raise — it reports every order at its gross price and no
        // tax collected at all.
        // The shop's VAT return periods and which it has filed: pnl-report
        // asks it, through its global, where a reversal of a filed period's
        // invoice lands. Without it no correction is made and a filed period
        // reads as an open one.
        "vat-periods",
        "pnl-report",
        // The VAT owed for the span the P&L covers: it sums the P&L's own
        // rows, and asks TAX (above) only for the shop's mode and rates.
        "vat-summary",
        // The shop's fixed costs by the print hour, for a quote that carries
        // them (opt-in). AFTER PNL-REPORT AND DEPRECIATION, both of which it
        // asks through their globals: the P&L for which costs are pay, and
        // depreciation for how many hours a month each machine prints.
        "overhead-rate",
        // The same P&L, once per site. PNL-REPORT AND ORDER-DEDUCTION ARE
        // ALREADY ABOVE and must be: it runs the one and reads which site a
        // job belongs to from the other.
        "location-pl",
        // Which jobs, machines and spools one site shows. LOCATION-PL is
        // directly above and must be: it reads where a job is from it.
        "site-filter",
        // The staff: who did the work, the hours they logged, what it earned.
        // Takes every rule it needs as a callback, so it reads no global —
        // but the callbacks the engine hands it reach ORDER-MONEY,
        // ORDER-STATUS, BUSINESS-SCOPE and MACHINE-ACCURACY, all above.
        "operators",
        // Who owes the shop money and how long they have owed it. ORDER-MONEY
        // AND ORDER-PAYMENT ARE ALREADY ABOVE and must be: it reaches both
        // through globals, and without them every order reads as unpaid at its
        // gross price.
        // PAYMENT-TERMS first: it reads each customer's terms and says when an
        // invoice falls due, and receivables (and the invoice, and the
        // payment reminders) reach it through its global.
        "payment-terms",
        "receivables",
        // Which of a shop's backups may be rotated away, and which is the
        // insurance it would want after a schema change.
        "upgrade-backup",
        // What a shop's own copy of its book looks like, and what must not be
        // in it. `redactSettingsForExport` is what stands between an
        // accountant and a shop's API keys, and it is data-driven so that
        // adding a shipping carrier does not quietly export the next one's
        // credentials — which is exactly why it is not rewritten here.
        "store",
        // What a printer is doing. `printer-status` first: `moonraker` reaches
        // its progress and ETA rules through a global, and without it a shop
        // would see 0% on every machine rather than an error.
        // How long each spool has got at the rate it is being used. Self-
        // contained — it reaches for no other module — and the shelf and the
        // reorder list share its arithmetic so the two cannot disagree.
        "reorder",
        // The other shelf. Glue, IPA, bags, nozzles — running out of one stops
        // production the way running out of filament does, and only filament
        // reached the reorder list. A sibling of `reorder`, deliberately not a
        // widening of it: the two collections agree on almost nothing, and the
        // failure when a per-collection branch is missed is silent (`weight` on
        // a consumable is undefined, and NaN <= threshold is false, so an empty
        // shelf reads as "not low" and never appears).
        "consumable-reorder",
        // What a purchase order IS, and what receiving one does to the book.
        // Four records move together — the order, the spool or the consumable,
        // that spool's history line, and an expense — and both faults this
        // chain has carried were one of the four going missing on its own.
        //
        // `po-audit` beside it: the orders priced per SPOOL where a per-gram
        // rate was expected ask for roughly a thousand times the real amount,
        // and until now this app could not even tell a shop it had them.
        "purchase-orders",
        "po-audit",
        // Which jobs a manufacturer's lot went into, and which lots a job drew
        // from — joined from what the deduction and receipts above stamp.
        "lot-trace",
        // The supplier's own bill against the order it belongs to. The
        // arithmetic lived inside `renderer/inventory.js`'s save handler until
        // this app learnt to receive a purchase order and needed the same
        // answer about whether the two agree.
        "supplier-invoice",
        // PORTED to `Currencies`, and still bundled: `lib/portal-refresh.js`
        // reads `KhaytCurrencies` through `sibling()` at run time, so removing
        // it from the bundle would leave the portal printing "EUR" where the
        // document prints "€" — silently, and only for shops not using riyals.
        // It leaves the bundle when its last JavaScript reader does.
        "currencies",
        "consumable-categories",
        "consumable-edit",
        // What a print file has been printed WITH, and what it has been
        // printed AS. Two different relationships and the library needs both:
        // a setup is one combination of machine, material and layer height
        // with its record, and a version is an alternative print of the same
        // thing with its own time and weight.
        "print-setups",
        "print-versions",
        // A print made of several files — a head, two arms and a torso are ONE
        // thing you print, not four. Shared rather than read off `sourceFile`
        // here because the reconciliation is subtle: an older build's Identify
        // writes `sourceFile` and never touches `files`, sync merges whole
        // records last-writer-wins, and a record can travel between machines
        // disagreeing with itself. Preferring either list blindly loses data.
        // …and the OTHER thing four prints can be: not one print of four
        // files, but four separate jobs that make one physical object. A
        // figure printed as Head, Hand, Body and Legs is four print-log
        // entries, and "what did that figure cost me" was arithmetic across
        // four rows done by hand. Grouping ACROSS orders rather than merging
        // them, because the actuals live on the order — folding four jobs into
        // one would replace four measured numbers with one, which is exactly
        // what `estimate-calibration` above learns from.
        "print-kits",
        // What a part SHOULD say, according to the file it was printed from.
        // A part typed by hand keeps the figure it was typed with; the model
        // beside it holds what the slicer actually measured, and nothing ever
        // compared the two.
        "part-from-print-file",
        // Finding a filament somebody else already wrote down. The catalogue
        // itself is a data file in Resources; this is the matching, which is a
        // rule — a shop typing "bambu pla matte black" has to get the same
        // answer in both apps.
        "filament-catalog",
        // ── THE ASSISTANT, AND WHAT IT IS ALLOWED TO SEND ─────────────────
        //
        // `base-url` FIRST: `ai-providers` asks it whether a key may travel to
        // the address a shop typed, and reaches it through the global.
        "base-url",
        // Which AI, and its wire format. Four providers spell structured
        // output three different ways and none of that belongs in Swift.
        "ai-providers",
        // And WHETHER each feature may run at all. This is the half that must
        // never be skipped: the consent is per feature because the four send
        // very different things, and one of them sends a customer's name.
        "ai-privacy",
        // ── AND THE FEATURES THEMSELVES ───────────────────────────────────
        //
        // `ai-providers` and `ai-privacy` are the half that decides WHICH
        // vendor and WHETHER a feature may run. Without these the assistant
        // pane was a consent screen for features this app could not perform:
        // a shop switched one on, read what it sends, saved, and nothing here
        // ever sent anything.
        //
        // `ai-tools` FIRST, and it is not optional. It owns the tool
        // definition each task gets — the model leans on the tool's name and
        // description heavily, and one shared `quote_extract` definition was
        // mis-framing price, reply and assistant calls — plus the retry policy
        // and the sentence a shop reads for an HTTP fault. `main.js` drives its
        // transport from exactly these, so a second opinion here would be two
        // apps disagreeing about what a 429 means.
        "ai-tools",
        // Quote from a description. The PURE halves are what this app needs —
        // the system prompt, the extraction schema, the validation, and turning
        // an accepted draft into a calculator part. `createAiQuoteClient` takes
        // an async transport and is deliberately NOT used here: Swift does the
        // request, so nothing has to await inside JavaScriptCore.
        "ai-quote",
        // Questions about the shop's own book, answered from a summary this
        // app builds. `buildShopContext` is deterministic — it reduces the
        // whole book to a few hundred bytes of figures — and that summary is
        // ALL the model is given, with the system prompt forbidding it to
        // invent anything not in it. What leaves the building is therefore a
        // known, inspectable payload rather than "the shop's data".
        "ai-assistant",
        // Drafting a message to a customer. The ONE feature whose payload is
        // another person's data — the disclosure names it exactly: the
        // customer's name, the order reference, project, status and due date,
        // and the amount and outstanding balance. Nothing else about them
        // travels, and a test holds the payload to that list rather than to a
        // promise.
        "ai-reply",
        // Sorting linked folders: what a folder IS (collection, print, part,
        // format, pictures), read from NAMES only. The Mac's own heuristic
        // (`PrintSort`) runs first and always; this is the optional second
        // opinion, validated against the paths that were sent.
        "ai-library",
        // What the shop's own key has spent, per feature per month — the
        // ledger the desktop keeps in `settings.aiUsage`, now kept here too.
        "ai-usage",
        // What to charge, grounded in what this shop has ACTUALLY made.
        //
        // `buildComparables` needs no model at all: it is the shop's own
        // realized margins, and a Mac with the assistant switched off entirely
        // still gets "six comparable jobs, median 34%". The model only phrases
        // a recommendation on top of numbers that are already on the screen.
        //
        // TAX FIRST, and `tax` is already far above. It reaches `KhaytTax`
        // through the global to net a price of tax, because for an inclusive
        // shop — Saudi, the Gulf, most of Europe — part of the price was never
        // the shop's. Without it every comparable overstates, and this module
        // exists to recommend a margin FROM those comparables.
        "ai-price",
        // ── WHAT A MODEL WOULD COST BEFORE IT IS EVER SLICED ──────────────
        //
        // Geometry into a weight and a time. The Mac could MEASURE a mesh from
        // the day it could read one and could never price one, so a shop
        // looking at a model it had not printed got a size and a triangle count
        // and no answer to the only question it had.
        "stl-estimate",
        // And the one constant nobody can guess, learned from the shop's own
        // measured jobs. AFTER `stl-estimate`, whose defaults it replaces.
        "estimate-calibration",
        // What is likely to go wrong with a print before anyone quotes it.
        // Only the JUDGING is here: the triangle walk that feeds it is
        // `Mesh.Overhangs`, because this shop's models are millions of facets
        // and there is no crossing those into JavaScriptCore.
        "print-risk",
        // And the SENTENCES for it. `riskNote` already turns findings into
        // localised lines for the other app's quote screen, each carrying its
        // own measurement; writing those again in Swift would be two sets of
        // words for one set of findings.
        "intake-view",
        "printer-status",
        // Before `moonraker`, which reaches its runout rule through a global
        // the same way it reaches `printer-status`. Without it a Klipper
        // machine reports `filamentOut: null` — "cannot tell" — on every poll,
        // which is quiet and wrong rather than loud and wrong.
        "filament-sensors",
        "moonraker",
        // The two other HTTP protocols whose reading is a module. Duet and
        // Repetier have modules too and are NOT here: both need a session
        // handshake before the first read, and building a handshake against a
        // machine nobody can point at is how a poller ships that has never
        // once been answered.
        "octoprint",
        "prusalink",
        // Two more of the six a machine can be set to. Both are pure readers of
        // a payload this app already knows how to fetch, so speaking them is
        // wiring rather than a second implementation — which is the whole
        // argument for the JS being shared in the first place. Bambu is the
        // one still missing and it is not wiring: it is MQTT over TLS, not
        // HTTP, so it needs a client this app does not have.
        "repetier",
        // The fifth. Duet is two protocols wearing one name — RepRapFirmware
        // standalone and DuetSoftwareFramework on an SBC — with different
        // endpoints, a different unauthorized status and a different shape of
        // connect. `duet.js` is where that is decided, once, for both apps.
        "duet",
        // ── A SHOP'S OWN QUESTIONS ────────────────────────────────────────
        //
        // `report-builder` selects columns, filters and renders a table; it
        // says of itself that the caller flattens the orders. That flattening
        // used to be inline in the renderer — twenty lines, three of which are
        // money rules — so the feature existed in one app and could not exist
        // in the other without a second opinion about what a shop is owed.
        // `report-records` is that flattening, assembling `order-money` and
        // `order-payment` rather than deciding anything itself.
        // What a Bambu says it is doing. The MQTT under it is Swift's —
        // `lib/bambu.js` is Node-only from its first line.
        // What a shop must bill to cover what it pays anyway.
        // What reached and left the bank, as opposed to what was earned.
        // Twelve months of revenue per print-hour and material cost per gram.
        // How long a job takes, by month and by product.
        // What was thrown away, by month and by why.
        // Whether the shop keeps its promises: finished by the due date, or by how many days not.
        // The LAN server's rules and pages: the lockout in front of it, and what
        // the phone is shown — the same bytes the other app serves.
        "lan-auth",
        "lan-pages",
        "privacy",
        "lan-intake",
        "lan-quote-page",
        // The LAN REST API: what `/api/orders`, `/api/clients`, `/api/inventory`,
        // `/api/waste`, `/api/waiting-list`, `/api/machines` and the printer
        // webhook read and write — lifted out of `lib/lan-server.js` so this
        // app answers them with the same records — and the API tokens' scope
        // rules (minting and hashing are Swift's: `ApiTokens`). Both reach
        // their siblings at call time, so their place here is not load-bearing.
        "api-token-scopes",
        // Printed outside Khayt (Figma page 29, frame 6): which ended prints a
        // printer's history offers and how one is kept with a job. `lan-rest`
        // reads it for `/api/machines/:id/history` and
        // `/api/orders/:id/printed-outside`; it reads `webcam` and
        // `machine-status`, both loaded above.
        "printed-outside",
        "lan-rest",
        // A paired slicer plugin (Khayt for OrcaSlicer): what its capture may
        // say (`connector-slice`, checked field by field into the inbox) and
        // the queue its tab may see (`connector-queue`: no customer data, an
        // allowlist). Both read `order-status` / `machine-status` at call time.
        "connector-slice",
        "connector-queue",
        // The shop's price for a plate sliced in OrcaSlicer (the Khayt tab,
        // `POST /api/connectors/price`): the slice facts as ONE new hand part,
        // priced by the existing calculator, rates and pricing code. Reads
        // `print-rates`, `calculator-cost`, `pricing`, `loaded-colours`,
        // `spool-match`, `spool-edit` and `tax` at call time.
        "connector-price",
        "carriers",
        // A job handed to a carrier: who, which service, under what tracking
        // number, and a parcel's status moved by hand without going backwards.
        // It was the Electron Ship dialog's own code, so this app could stamp a
        // job shipped and never say who took it. After `carriers` and
        // `order-status`, both of which it reads.
        "shipment",
        // A carrier's signed status update, onto the job holding its tracking
        // number — the rule both LAN servers run. After `carriers` and
        // `order-status`.
        "carrier-webhook",
        // Sending a sliced file to a printer: which files each one runs, the
        // name it is stored under, and the request. Lifted out of main.js's
        // `uploadGcodeToPrinter` so this app could send one at all.
        "printer-upload",
        "lan-order-page",
        "upload-scan",
        "feature-tiers",
        "public-quote",
        // The shop's pricing inputs, published so a storefront quotes uploads
        // with this calculator — built from the same resolution `publicQuote`
        // uses, and rebuilt by the storefront with `toStore`. After
        // `public-quote`, whose `materialBasis` it calls.
        "quote-sheet",
        "gcode-parse",
        // What to tell a shop before a file goes to a printer (C8): reads
        // gcode-parse, print-fit, printer-upload, loaded-colours and
        // color-mix at call time, so it only has to come after them.
        // Where a sliced file's models sit on the bed (`file.bounds` for the
        // bed rows of send-checks). gcode-geometry first: the reader falls
        // back to it for a file with no object list.
        "gcode-geometry",
        "gcode-placed-extents",
        "send-checks",
        // Which customers are worth keeping.
        // Whether the shop can take another job, and when it would start.
        // How many quotes turn into work, and how much of the money does.
        // Which products actually earn, and which earn per machine hour.
        "product-profit",
        // The catalogue ranked by profit per printer hour, planned and actual.
        // Reaches `product-profit`, `product-price`, `product-specs`,
        // `printer-actuals` and `estimate-variance` through their globals at
        // call time, so its place in this list is not load-bearing.
        "profit-per-hour",
        // Growing, or serving the same people?
        // Which machine is costing the shop, and what it keeps doing wrong.
        // When each machine is next due a service, and how many hours it has
        // run. The hour meter is the input to every figure on the maintenance
        // card, so it is shared rather than recomputed here — a second answer
        // to "which jobs count" is a second answer to when a nozzle is due.
        "maintenance",
        // A maker's maintenance schedule per printer model, and the parts it
        // will need and when to order them. Reads `KhaytMaintenance` at call
        // time, so it sits after it.
        "care-plans",
        // When the shop actually finishes work.
        // What the shelf costs, and whether that has moved.
        "material-cost",
        // How much passes inspection, and how much first time.
        // Which job goes on which printer next. A rule, not a button: see
        // `dispatchPlan` and `lib/auto-dispatch.js` for why it proposes.
        "auto-dispatch",
        // Pausing, resuming and cancelling, and dropping one object from a
        // plate. The SHAPES of those requests — which verb, which path, which
        // body — per protocol. A second copy of them in Swift would be a second
        // answer about what to send a printer that is mid-job.
        "printer-commands",
        "exclude-object",
        // Finding a printer on the workshop network, and following one that
        // moved. `mdns` is the wire codec — shared rather than rewritten in
        // Swift, because two implementations of DNS name compression is two
        // chances to get a packet from an unauthenticated device wrong.
        "mdns",
        "printer-discovery",
        "printer-sweep",
        // The "Before you update" items a computer has not read yet, at the
        // first start after a version change (`KhaytEngine+LaunchGate`). The
        // rule only; what this Mac last ran is this Mac's own record.
        "launch-gate",
        // Printers a scan found, remembered for a few days so a printer that
        // was asleep during one scan is still in the list. The rule only; the
        // file is this computer's, outside the book (`FoundPrintersStore`).
        "found-printers",
        // Elegoo resin. `sdcp` is pure — framing and status mapping;
        // `sdcp-reply` decides which frame is the answer. The socket is
        // Swift's, because `lib/sdcp-client.js` cannot leave Node.
        "sdcp",
        "sdcp-reply",
        // What a Bambu says is wrong: print_error and HMS codes, in words.
        // The report itself is read by `BambuReport` (a Swift port); the
        // faults are a table, and a table is not worth porting twice.
        "bambu-faults",
        // What is wrong with a printer and what to do (C3), a U1's own
        // exceptions and power loss (U1 idea 5), and whether it waits for a
        // person (C4). printer-problems reads bambu-faults, moonraker-problems
        // and printer-activity at call time.
        "moonraker-problems",
        "printer-problems",
        "waiting-at-machine",
        // What each printer needs, as one call (the desktop's live rows are
        // built with it), and the live snapshot's rules: what is published to
        // Khayt Cloud, when, and WHETHER this computer may speak for the shop
        // at all (`hasFreshPoll`). live-snapshot reads printer-needs at load.
        "printer-needs",
        "live-snapshot",
        // A U1's RFID spool tags (U1 idea 2) and a time-lapse kept as the
        // customer's proof (U1 idea 3): bundled for the phone and for the
        // screens that follow their frames. Nothing on the Mac calls them yet.
        "rfid-tray",
        "timelapse-attach",
        "report-records",
        // A report a shop named, kept in one shape for both apps.
        // What the machine itself remembers. The nozzle-wear counter reads
        // completed ORDERS, so a machine that has extruded twelve kilos while
        // nineteen of its jobs were customer orders reports a fraction of its
        // real wear — and the replacement warning fires late, in the direction
        // that ruins parts.
        "moonraker-history",
        // What has just gone wrong with a printer: the thresholds, the
        // cooldowns and the stall clock. Pure, and already wrapped.
        "printer-alerts",
        // Who is told about a printer alert — Telegram, ntfy, both or neither —
        // from the shop's own switches, and which alert types to compute so a
        // channel's choice is honoured. After `printer-alerts`.
        "alert-routes",
        // The print library in the cloud: the buckets a shop is likely to use
        // (endpoint built from an account id or region), and the tiering rules
        // — what may leave this Mac, the `.cloud` sidecar, how a download is
        // proved. The other app's own rules, so both read one bucket alike.
        "storage-providers",
        "print-library-tier",
        // A printer's smart plug: requests for four kinds of plug, and the rule
        // that power is never cut while printing, silent or hot.
        "smart-plug",
        // Whether an address is a printer on the shop's own network. Not
        // business logic — an SSRF guard — and shared for the same reason the
        // secret list is: a second, more forgiving copy in Swift is how the two
        // apps come to disagree about what they are willing to connect to.
        "printer-host",
        // ── WHERE AN OUTBOUND REQUEST MAY GO AT ALL ──────────────────────
        //
        // The ranges a shop-configured URL must never reach: loopback, RFC1918,
        // link-local, cloud metadata, and the spellings that hide them —
        // `[::1]`, `::ffff:127.0.0.1` in both its dotted and hex forms, and
        // numeric IPv4 like `2130706433`.
        //
        // BUNDLED RATHER THAN REWRITTEN, and this module more than most. Every
        // line of it is a hole somebody found: `127.0.0.1` was blocked while
        // `http://[::1]:PORT/` sailed through to fetch, and the unit tests
        // passed the one shape that worked. A second implementation in Swift
        // would start again from the version that looked right.
        //
        // PRINTER-HOST FIRST: the numeric-IPv4 canonicaliser is there, reached
        // through the global. Without it `2130706433` is just a hostname.
        //
        // And this is ONE LAYER OF TWO. It inspects a NAME; a public-looking
        // one can still resolve to an internal address, so the caller must also
        // resolve and check every answer. `WebhookClient` does.
        "host-ranges",
        // May Khayt make this internet call? The "make no internet calls"
        // switch (P8, `lib/outbound.js`). Self-contained; `OutboundGate` also
        // loads it alone, to answer a call site without waiting on the engine.
        "outbound",
        // The switch through Khayt Cloud, as the desktop keeps it. The Mac
        // asks it for a change's stamp (`stampAfter`), so both apps stamp
        // the same way. After `outbound`, which it reads at call time.
        "network-switch",
        // Who the shop's best customers are and what it is asked for most.
        // ORDER-MONEY, CONTENT-LANGUAGES, BUSINESS-SCOPE AND DATE-RANGE ARE ALL
        // ALREADY ABOVE and must be: it reaches every one of them through a
        // global, and without them the lists do not raise — they report every
        // customer at zero and every name as an id.
        "top-lists",
        // The catalogue: what a product costs to sell and what its parts add up
        // to. CONTENT-LANGUAGES IS ALREADY ABOVE and must be — a product's name
        // is read through it, and the shop that keeps this book writes in two
        // languages.
        "product-price",
        // What a catalogue product costs, and what it is therefore worth.
        //
        // AFTER `calculator-cost` and `product-price`, both of which it reaches
        // through globals: the per-part cost and the shop's own rounding.
        //
        // It was `productDefaultPricing` inside `renderer/inventory.js`, which
        // was fine while one app had a product editor. This one grew one, and
        // the hole showed at once — a product written down here came back
        // priced 0.00 with no hours and no grams, because nothing on this side
        // summed its parts. A product's price is COMPUTED, not typed, and two
        // apps computing it separately is two prices for one product.
        "product-pricing",
        // Which papers travel with an order. It is a two-audience rule and
        // that is the whole of it: the work order lists everything, the
        // delivery note only what the shop marked to ship, and "not marked"
        // means ship because the flag was added after shops had attached
        // documents. A Swift re-reading of a `docs` array would default the
        // other way on the first absent flag and quietly stop shipping safety
        // sheets that used to go out.
        // The merge engine. `applyDeltas` is what folds a chain from the cloud
        // onto a base, and it is the same function the Electron app merges
        // with — a second opinion about which of two edits wins is the one
        // thing sync must never have.
        "sync",
        // What this device holds that the cloud does not — the rule behind
        // "send what is only here". It sits beside `sync` because it builds the
        // payload `sync.applyDeltas` folds, and gets the answer wrong in a way
        // that costs a shop data if the two ever disagree about a rev.
        "cloud-outbox",
        // …and the other direction. AFTER `sync`, which it folds with.
        "cloud-inbox",
        // What counts as a Khayt store at all. Restoring a backup REPLACES a
        // shop's book, so the one thing that must not be a second opinion is
        // which files are allowed to do that — the renderer learned the hard
        // way that a salvaging normaliser says yes to a package.json.
        "store-validate",
        // What the shop has earned month by month, and what next month looks
        // like on that evidence. ORDER-MONEY IS ALREADY ABOVE and must be: the
        // series is built by handing `forecast` a money function, and one that
        // read `o.price` instead would count a foreign job at its face value
        // and every credit note at nothing.
        // What a slicer's configs say a model is printed in. `colorsFromConfigs`
        // takes the config TEXT rather than an open zip, which is what lets it
        // be shared at all: `lib/zip-read.js` needs Buffer and zlib, and the
        // Mac opens a 3MF with its own reader.
        "thumbnail-extract",
        // What a slicer's configs say about the PRINT — the machine, the layer
        // height, the material, whether it has support. Takes the config text
        // for the same reason `thumbnail-extract` does, and lives beside it
        // because both are one question about a slicer's output asked twice.
        //
        // The Quick Look preview reads these and so does the library inspector,
        // which is the whole point: what Finder says about a model and what the
        // app says about it cannot be two different opinions.
        "print-facts",
        // What makes two library records the same MESH. Bundled so the key this
        // app writes is the key Khayt reads — three numbers joined by
        // punctuation is exactly what two implementations agree on until they
        // do not.
        //
        // `model-identity.js` itself is NOT here and cannot be: its
        // `contentHash` falls back to `require('crypto')`, and both drift
        // guards refuse a bundled module that names Node — rightly, since a
        // guarded require is still a require somebody will later unguard. The
        // pure half was split into `geometry-key.js` for that reason, and
        // `model-identity` re-exports it. Swift does the SHA-256.
        // The shop's slicers, and which programs may be launched as one.
        //
        // The allowlist matters more than the list. A slicer path and its
        // argument template both live in `settings.slicers[]`, which arrives in
        // a restored backup and through cloud sync — so an entry somebody else
        // wrote decides what this app executes. `isAllowedSlicerBinary` is the
        // rule that says no, and it is shared rather than rewritten here for
        // exactly the reason a second, more forgiving copy in Swift is the way
        // two apps come to disagree about what they are willing to run. The
        // Electron app spent months not calling it at all.
        "slicers",
        "slicer-presets",
        // A bare model as a project 3MF, because Snapmaker Orca segfaults on
        // preset flags (Nov 27 2026): what to slice, the settings member, and
        // the model XML the Mac's streaming writer is held to.
        "slicer-project",
        // The picture block a headless slice lacks, from the project's own
        // plate picture: sizes, block and where it goes (P0, Nov 29).
        "gcode-thumbnail",
        // One spool, one head: linking takes a spool out of every other head
        // (Baby U1, Nov 27 2026: one spool in two heads).
        "head-spools",
        "rbac",
        // What a paired PHONE's role opens on the LAN server (C9): role →
        // scopes, and the scope each route needs. Unknown is owner-only.
        "device-roles",
        // When this shop could have a new order printed, finished and posted —
        // and the snapshot a storefront quotes that from.
        //
        // ATTENTION IS ALREADY ABOVE and must be: the publisher asks it whether
        // a machine is printing, and a machine reported idle is a lane a
        // customer gets promised. `lead-time` before `lead-time-publish`, which
        // reaches it through a global for the same reason.
        //
        // This is the one thing only the Electron main process did. Every six
        // hours it published this shop's promise, and a storefront stops
        // quoting when it goes stale — so a Mac with Electron shut down took
        // the shop's delivery dates offline with it.
        "lead-time",
        "lead-time-publish",
        // The web store's catalogue. Only the Electron Storefront dialog could
        // publish one, so a product added on the Mac never reached the store.
        "product-specs",
        "storefront-catalog",
        // What the store's visitors did and what its customers said: the
        // funnel, the review rows and the review link, as the desktop's
        // Storefront dialog reads them.
        "storefront-insights",
        // The workshop's temperature and humidity (`envLogs`): the check, the
        // record and the trend, in the desktop's frozen shape.
        "env-log",
        // A web-store order both ways: whether a queue item may become a job
        // with nobody pressing a button, which customer it is, and what the
        // store is told as the job moves. After `carriers`, whose tracking
        // links it reads, and `shelf-sale`, which reads the basket.
        "webstore-order",
        // What the shop's storefront may know about a customer — the
        // plaintext copy behind khayt-cloud's `/customers`, OFF unless the shop
        // turns it on, and held shut until the privacy policy covers it.
        // After `webstore-order` (the status words) and `order-money` (the
        // total the customer pays).
        "customer-records",
        // Meta's delivery reports for the shop's WhatsApp messages, onto the
        // customer's log by message id — forward only.
        "whatsapp-status",
        // Opt-in crash reports and usage counts (#1789). The scrubber is the
        // one place that decides what may leave a shop's Mac — rebuilt field by
        // field from an allowlist — and the Mac runs the SAME file Electron
        // does, so the two apps cannot come to disagree about what is personal
        // data. The sender is its send policy: what a 422, a 429 and a 404 mean
        // for the queue. Neither reads the other, so their order is free.
        "telemetry-scrub",
        "telemetry-sender",
        // Reports the other app computed inline and the Mac draws too: profit
        // by filament and material usage, the P&L's two trend charts, the
        // completion heatmap, the box-form VAT return and the test-print log.
        // Each reads its siblings (`order-status`, `pnl-report`, `tax`,
        // `order-deduction`) when called, so they come after them.
        "filament-report",
        "pnl-trend",
        "completion-heatmap",
        "vat-return",
        "test-prints",
        // Connectors (plugins v1): the manifest contract and the bytes a
        // button or event sends. The phone runs these too, so a request is
        // identical on every device. `plugin-payload` reads
        // `KhaytPluginManifest` at load, so it comes second; `plugin-host`
        // (which connectors are live, and how an entry changes) third;
        // `plugin-update` (the signed update index, Nov 10), then
        // `plugin-update-sheet` (what a waiting update asks for, in the order
        // every app shows it), which reads `KhaytPluginManifest`.
        "plugin-manifest",
        "plugin-payload",
        "plugin-host",
        "plugin-update",
        "plugin-update-sheet",
        // What a converted model keeps of its original — the shop's photo,
        // tags, group, source and licence; never its file's ids, hashes,
        // sizes or print history. The desktop converts into the library too,
        // and the two must keep the same fields. Reads nothing else.
        "conversion-carry",
        // Which files of an import are ONE print, from names alone (Turki,
        // Dec 4: a 60-part Charmander imported as 60 models). The desktop's
        // folder and zip import run the same plan. Reads nothing else.
    ]

    /// The languages whose strings are bundled: all nine the other app speaks.
    ///
    /// Bundled is not loaded. These are 250–330KB each and the app shows one at
    /// a time, so only `eagerLocales` are read when an engine starts; the rest
    /// are read the first time something asks for them (`ensureLocale`).
    static let locales = ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"]

    /// Read at start: English because every lookup falls back to it, Arabic
    /// because it is the shop's other everyday language.
    static let eagerLocales = ["en", "ar"]

    /// Load one bundled language's strings if this engine has not yet. An
    /// unknown code is ignored: it reads as no catalogue, so English, which is
    /// what it read as before. Not a failure to report: a missing file in the
    /// bundle surfaces at the `mac-core-is-not-a-fork` test, not in a shop.
    private func ensureLocale(_ language: String?) {
        guard let language, Self.locales.contains(language) else { return }
        try? runtime.loadLocale(language)
    }

    public init(bundle: Bundle? = nil) throws {
        // One of a few threads every engine shares (see `EngineThread` for
        // why not one each).
        let thread = EngineThread.forNewEngine()
        self.thread = thread
        ownsThread = false
        // Made ON the engine's thread, so the VM's timers are scheduled on
        // that thread's run loop and not on the caller's (the main one).
        nonisolated(unsafe) let bundle = bundle
        runtime = try thread.sync {
            try JSRuntime(modules: Self.modules, locales: Self.eagerLocales, bundle: bundle)
        }
    }

    /// An engine on a thread of its OWN, for calls that take seconds: cloud
    /// sync's whole-book merges (hang samples, Nov 29: for the whole of 8 of 9
    /// samples the one engine thread was inside `foldDeltas` /
    /// `storeForCloud`, and everything the window asked of the engine waited
    /// behind it). On a pooled thread it would hold up every engine sharing
    /// it — `forNewEngine` picks the lightest, which can be the UI's.
    public init(dedicated name: String, bundle: Bundle? = nil) throws {
        let thread = EngineThread.dedicated(name: name)
        self.thread = thread
        ownsThread = true
        nonisolated(unsafe) let bundle = bundle
        do {
            runtime = try thread.sync {
                try JSRuntime(modules: Self.modules, locales: Self.eagerLocales, bundle: bundle)
            }
        } catch {
            // An engine that could not be made has no `deinit` to stop its thread.
            thread.retire()
            throw error
        }
    }

    /// Whether `thread` is this engine's alone, and ends with it.
    private let ownsThread: Bool

    /// Isolated, so it runs on the engine's thread like every call: the
    /// context is let go there, never on whichever thread happened to drop
    /// the last reference. A dedicated thread ends with its engine.
    isolated deinit { if ownsThread { thread.retire() } }

    /// Where engine calls run: on its own thread, never the main one, and with
    /// the stack it was given. For the test that holds it to that.
    public func whereItRuns() -> (onItsThread: Bool, isMain: Bool, stackBytes: Int) {
        (thread.isCurrent, Thread.isMainThread, pthread_get_stacksize_np(pthread_self()))
    }

    // MARK: - Telemetry (#1789)

    /// A crash report as `lib/telemetry-scrub.js` rebuilds it: scrubbed and
    /// cut down to its allowlist, whatever `raw` carried. Throws when the
    /// scrubber does, and the caller DROPS the event — fail closed.
    public func telemetryCrashReport(_ raw: [String: JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytTelemetryScrub.buildCrashReport(ARG0)", [.object(raw)],
                          as: [String: JSONValue].self)
    }

    /// A usage event, counts and enums only. Nil when the scrubber refuses it
    /// (a feature name that is not an identifier).
    public func telemetryUsageEvent(_ raw: [String: JSONValue]) throws -> [String: JSONValue]? {
        try runtime.call2("KhaytTelemetryScrub.buildUsageEvent(ARG0)", [.object(raw)],
                          as: [String: JSONValue]?.self)
    }

    /// Each text with the personal-data shapes taken out — emails, phone
    /// numbers, IBANs and long digit runs become `<redacted>` — by the
    /// telemetry scrubber's own `scrubPii`, so what counts as personal data
    /// is one rule wherever Khayt hands text on. Arabic-Indic digits are read
    /// as the Western digits they are first: the shared patterns match ASCII
    /// digits only, and a phone typed "٠٥٥١٢٣٤٥٦٧" is the same phone. One
    /// crossing for the whole list. Throws when the scrubber does; a caller
    /// must then send nothing of the text (fail closed).
    public func scrubPersonalData(_ texts: [String]) throws -> [String] {
        if texts.isEmpty { return [] }
        let western = texts.map { text -> String in
            String(String.UnicodeScalarView(text.unicodeScalars.map { s -> Unicode.Scalar in
                switch s.value {
                case 0x0660...0x0669: return Unicode.Scalar(s.value - 0x0660 + 0x30)!
                case 0x06F0...0x06F9: return Unicode.Scalar(s.value - 0x06F0 + 0x30)!
                default: return s
                }
            }))
        }
        let out = try runtime.call2(
            "ARG0.map(function (s) { return KhaytTelemetryScrub.scrubPii(s); })",
            [.array(western.map { .string($0) })], as: [String].self)
        guard out.count == texts.count else { throw KhaytJSError.unexpectedResult("scrubPii") }
        return out
    }

    /// The local queue, bounded (newest kept) and with repeated crashes taken
    /// out — `boundQueue` then `dedupeCrashes`, as Electron's enqueue does.
    public func telemetryTidy(_ queue: [JSONValue], keep: Int) throws -> [JSONValue] {
        try runtime.call2("KhaytTelemetryScrub.dedupeCrashes(KhaytTelemetryScrub.boundQueue(ARG0, ARG1))",
                          [.array(queue), .number(Double(keep))], as: [JSONValue].self)
    }

    /// What to send now, if anything: `planFlush`, which re-checks each
    /// stream's consent at send time, the backoff, and the batch cap.
    public struct TelemetryPlan: Decodable, Sendable, Equatable {
        public let send: Bool
        public let reason: String?
        public let batch: [JSONValue]?
    }

    public func telemetryPlan(queue: [JSONValue], crash: Bool, usage: Bool,
                              nowMs: Double, nextAttemptAtMs: Double) throws -> TelemetryPlan {
        try runtime.call2("""
            KhaytTelemetrySender.planFlush({ queue: ARG0, consent: { crash: ARG1, usage: ARG2 },
                                             now: ARG3, nextAttemptAt: ARG4 })
            """, [.array(queue), .bool(crash), .bool(usage), .number(nowMs), .number(nextAttemptAtMs)],
            as: TelemetryPlan.self)
    }

    /// What an answer means for the queue: `interpret`. A 422 drops the batch
    /// (it would be refused again, forever, ahead of every good event); a 404
    /// is the ingest switched off, kept and backed off a long way.
    public struct TelemetryVerdict: Decodable, Sendable, Equatable {
        public let drop: Bool
        public let backoffMs: Double
        public let reason: String
    }

    public func telemetryVerdict(status: Int, retryAfterSec: Double?, backoffMs: Double) throws -> TelemetryVerdict {
        try runtime.call2("KhaytTelemetrySender.interpret(ARG0, { retryAfterSec: ARG1, backoffMs: ARG2 })",
                          [.number(Double(status)), retryAfterSec.map(JSONValue.number) ?? .null,
                           .number(backoffMs)], as: TelemetryVerdict.self)
    }

    /// Where it goes. Khayt's own ingest, NOT the shop's configured cloud —
    /// the sender says why.
    public func telemetryEndpoint() throws -> String {
        try runtime.value("KhaytTelemetrySender", "DEFAULT_ENDPOINT", as: String.self)
    }

    // MARK: - Words

    /// Khayt's own translation of a key, or nil when it has none.
    ///
    /// Never invents. A key this app needs and Khayt does not have belongs in the
    /// Mac app's own small catalogue, where it is visibly the app's own word
    /// rather than something silently diverging from the Electron build's.
    /// Every string Khayt has in a language.
    ///
    /// Fetched whole and once, rather than a key at a time: this crosses the
    /// bridge with four thousand strings, which is cheap once and absurd per
    /// label. The caller holds the result for the life of the language.
    public func translations(language: String) throws -> [String: String] {
        ensureLocale(language)
        // The language is an ARGUMENT, not source: pasted into the script, a
        // code like `en'];globalThis.x=1;//` was code. It comes from settings.
        // `hasOwnProperty`, so `__proto__` or `constructor` reads as no catalogue.
        return try runtime.call2("""
            (function (all, lang) {
              return Object.prototype.hasOwnProperty.call(all, lang) ? all[lang] : {};
            })(globalThis.KhaytLocales || {}, ARG0)
            """, [.string(language)], as: [String: String].self)
    }

    // MARK: - Tax

    /// The shop's tax profile, resolved the way every invoice resolves it.
    public func taxProfile(settings: [String: JSONValue]) throws -> TaxProfile {
        try runtime.call("KhaytTax", "profileFromSettings", [ruleSettings(settings)], as: TaxProfile.self)
    }

    /// Split a price into net and tax, honouring the profile's mode.
    public func computeTax(_ amount: Double, profile: TaxProfile) throws -> TaxSplit {
        try runtime.call("KhaytTax", "computeTax", [amount, profile], as: TaxSplit.self)
    }

    // MARK: - Payment plans

    /// What one plate holds when nobody has said otherwise.
    ///
    /// Read from the rule rather than written here. 24 hours and 1,000 g were
    /// typed into the Swift twice over — once as the packer's argument and once
    /// as the field's initial value — and a second copy of a shared constant is
    /// a copy that goes stale the day the rule changes its mind.
    public func plateDefaults() throws -> PlateLimits {
        try runtime.call2("globalThis.KhaytPlateNesting.DEFAULTS", [], as: PlateLimits.self)
    }

    /// The two limits a plate runs out of.
    public struct PlateLimits: Decodable, Sendable {
        public let maxHours: Double
        public let maxGrams: Double
    }

    /// Pack waiting jobs onto plates: by material first, then by what fits.
    ///
    /// The other app's Batch Print Planner, which this one had no answer to at
    /// all. First-Fit-Decreasing by print time inside each material, because
    /// filaments cannot be mixed on one FDM plate — and a job too big for a
    /// plate on its own is given one and FLAGGED rather than quietly dropped,
    /// which is the behaviour worth keeping when a rule is shared.
    public func planPlates(jobs: [PlateJob], maxHours: Double, maxGrams: Double) throws -> PlatePlan {
        try runtime.call2(
            "globalThis.KhaytPlateNesting.planPlates(ARG0, { maxHours: ARG1, maxGrams: ARG2 })",
            [.array(jobs.map(\.json)), .number(maxHours), .number(maxGrams)],
            as: PlatePlan.self)
    }

    /// One job as the packer wants it: what it takes, and what of.
    public struct PlateJob: Sendable {
        public let id: String
        public let project: String
        public let hours: Double
        public let grams: Double
        public let material: String

        public init(id: String, project: String, hours: Double, grams: Double, material: String) {
            self.id = id; self.project = project; self.hours = hours
            self.grams = grams; self.material = material
        }

        var json: JSONValue {
            .object(["id": .string(id), "project": .string(project),
                     "hours": .number(hours), "grams": .number(grams),
                     "material": .string(material)])
        }
    }

    /// What the packer proposes.
    public struct PlatePlan: Decodable, Sendable {
        public let plates: [Plate]
        public let totalJobs: Int
        public let totalPlates: Int

        public struct Plate: Decodable, Sendable, Identifiable {
            /// Empty when the shop asked for materials to be mixed.
            public let material: String
            public let jobs: [Job]
            public let hours: Double
            public let grams: Double
            /// One job that will not fit a plate by itself. It still gets a
            /// plate — saying so is the point.
            public let oversize: Bool

            /// Stable across a redraw: the material and what is on it.
            public var id: String { material + "|" + jobs.map(\.id).joined(separator: ",") }

            public struct Job: Decodable, Sendable, Identifiable {
                public let id: String
                public let project: String
                public let hours: Double
                public let grams: Double
            }
        }
    }

    // MARK: - Points a customer has earned

    /// What a customer has earned, what they have spent, and what is left.
    ///
    /// ── WHY THE THREE COME BACK TOGETHER ──────────────────────────────────
    ///
    /// Asking for them one at a time would walk the whole book three times,
    /// and — worse — could answer from three different readings of it if a
    /// write landed between two of the calls. A balance that disagrees with
    /// its own parts is the one thing a customer will notice.
    ///
    /// Every exclusion behind `earned` is the shared rule's: a voided order is
    /// not a sale, nor is a personal print or one refunded by a credit note,
    /// points are earned on the value the shop KEEPS rather than the tax it
    /// collects, and orders priced in different currencies are converted
    /// rather than added together. Four times the real figure, between them.
    public func loyalty(orders: [JSONValue], ledger: [JSONValue], clientId: String,
                        settings: [String: JSONValue], clients: [JSONValue]) throws -> LoyaltyStanding {
        try runtime.call2("""
        (function () {
          var L = globalThis.KhaytLoyalty;
          var arg = { orders: ARG0, clientId: ARG2, settings: ARG3, clients: ARG4 };
          var tier = L.tierFor(arg);
          var earned = L.earnedBy(arg);
          var spent = L.redeemedBy(ARG1, ARG2);
          return {
            earned: earned,
            redeemed: spent,
            available: Math.max(0, earned - spent),
            tier: (tier && tier.name) ? String(tier.name) : null,
            multiplier: (tier && +tier.pointsMultiplier) || 1,
          };
        })()
        """, [.array(orders), .array(ledger), .string(clientId),
              .object(settings), .array(clients)], as: LoyaltyStanding.self)
    }

    /// Where a customer stands in the programme.
    public struct LoyaltyStanding: Decodable, Sendable, Equatable {
        public let earned: Int
        public let redeemed: Int
        /// Earned less spent, never below zero — correcting an over-award
        /// lowers what somebody has earned, and a balance cannot go negative.
        public let available: Int
        /// The tier's own name, for showing. Nil when the shop writes no tiers.
        public let tier: String?
        public let multiplier: Double
    }

    /// Turn points into store credit — as records, not as writes.
    ///
    /// Two records come back and the caller writes BOTH or neither: the gift
    /// card the customer spends, and the ledger row that stops the same points
    /// being spent again next month. Store credit goes through the gift-card
    /// rail Khayt already has rather than touching an order's money.
    public func redeemLoyalty(clientId: String, clientName: String, points: Int,
                              rate: Double, code: String, cardId: String,
                              entryId: String, now: String) throws -> Redemption {
        let arg: [String: JSONValue] = [
            "clientId": .string(clientId), "clientName": .string(clientName),
            "points": .number(Double(points)), "rate": .number(rate),
            "code": .string(code), "cardId": .string(cardId),
            "entryId": .string(entryId), "ts": .string(now),
        ]
        return try runtime.call("KhaytLoyalty", "redemption", [arg], as: Redemption.self)
    }

    /// The two records a redemption is.
    public struct Redemption: Decodable, Sendable {
        public let ok: Bool
        /// 'no_points' when there is nothing to redeem.
        public let reason: String?
        public let card: JSONValue?
        public let entry: JSONValue?
    }

    // MARK: - Money an old defect took off the book

    /// Orders whose recorded deposit was erased when their plan was saved.
    ///
    /// Report only. The figures are the shop's own — the deposit it took and
    /// the instalment rows it marked paid — recovered from the record rather
    /// than guessed at, and nothing is written until somebody asks for it.
    public func erasedDeposits(orders: [JSONValue]) throws -> [ErasedDeposit] {
        // `orders` is the argument, not a literal: `call` takes `[Encodable]`,
        // so a bare `.array(...)` has nothing to infer from.
        try runtime.call("KhaytDepositAudit", "findErasedDeposits",
                         [JSONValue.array(orders)], as: [ErasedDeposit].self)
    }

    /// One order, and the cash its own record says it should be holding.
    public struct ErasedDeposit: Decodable, Sendable, Identifiable {
        public let order: JSONValue
        public let deposit: Double
        public let currentPaid: Double
        /// The deposit plus every instalment row already marked paid.
        public let recovered: Double
        /// What the order is understating by — and so what it is over-billing
        /// the customer for.
        public let lost: Double

        public var id: String {
            if case .object(let o) = order, case .string(let id)? = o["id"] { return id }
            return ""
        }

        public var project: String {
            guard case .object(let o) = order else { return id }
            if case .string(let name)? = o["project"], !name.isEmpty { return name }
            return id
        }
    }

    /// Put one order's paid figure back, and say what it was.
    ///
    /// THE RULE DOES THE REPAIR, NOT THIS APP. `restoreDeposit` mutates the
    /// record it is handed, which does not survive the bridge — so the whole
    /// thing runs in one expression and the repaired order comes BACK, for the
    /// caller to write. It also refuses an order that no longer looks
    /// affected, which is what makes a stale list harmless.
    public func restoreDeposit(orders: [JSONValue], orderId: String,
                               settings: [String: JSONValue] = [:]) throws -> DepositRepair {
        try runtime.call2("""
        (function () {
          var A = globalThis.KhaytDepositAudit;
          var hits = A.findErasedDeposits(ARG0);
          var entry = null;
          for (var i = 0; i < hits.length; i += 1) {
            if (hits[i].order && hits[i].order.id === ARG1) { entry = hits[i]; break; }
          }
          if (!entry) return { ok: false, error: 'gone', order: null, before: 0, after: 0 };
          var res = A.restoreDeposit(entry, { settings: ARG2 });
          if (!res.ok) return { ok: false, error: res.error, order: null, before: 0, after: 0 };
          return {
            ok: true, error: null, order: entry.order,
            before: res.before.paidAmount, after: res.after.paidAmount,
          };
        })()
        """, [.array(orders), .string(orderId), .object(settings)], as: DepositRepair.self)
    }

    /// What a repair did, and the order to write.
    public struct DepositRepair: Decodable, Sendable {
        public let ok: Bool
        /// 'gone' when the order is no longer affected — someone else fixed it,
        /// or the plan changed underneath the list.
        public let error: String?
        public let order: JSONValue?
        public let before: Double
        public let after: Double
    }

    /// What one job still owes, in its OWN currency.
    ///
    /// The plan generator's input, and not a subtraction this app may do for
    /// itself: `orderOwedRaw` takes gift cards and credit notes off the price
    /// as well as the cash, and a plan built on price − paidAmount would bill a
    /// customer for a credit note they were already given.
    ///
    /// `settings` say whether tax is added on top: an exclusive shop's job is
    /// owed price + tax, and a plan built on the bare price never asks for it.
    public func owedRaw(order: JSONValue, settings: [String: JSONValue] = [:],
                        orders: [JSONValue] = []) throws -> Double {
        try runtime.call2("KhaytOrderMoney.orderOwedRaw(ARG0, {settings: ARG1, orders: ARG2})",
                          [order, .object(settings), .array(orders)], as: Double.self)
    }

    // MARK: - What the shop has on order

    /// Book goods in against an order.
    ///
    /// FOUR RECORDS, ONE ANSWER. The rule returns the order, the spool or the
    /// consumable it restocks, and the expense — and the caller writes all of
    /// them or none. Both faults this chain has carried were one of the four
    /// going missing on its own: a consumable order that restocked nothing and
    /// marked itself received, and a filament receipt that booked no expense at
    /// all.
    public func receiveGoods(order: JSONValue, item: JSONValue?, consumable: JSONValue?,
                             quantity: Double, notes: String, today: String,
                             expenseId: String, expenseLabel: String,
                             lot: String = "", newSpoolId: String = "",
                             receivedSpools: [JSONValue] = []) throws -> GoodsReceived {
        var arg: [String: JSONValue] = [
            "po": order, "quantity": .number(quantity), "notes": .string(notes),
            "today": .string(today), "expenseId": .string(expenseId),
            "expenseLabel": .string(expenseLabel),
        ]
        let lot = lot.trimmingCharacters(in: .whitespacesAndNewlines)
        if !lot.isEmpty { arg["lot"] = .string(lot) }
        if !newSpoolId.isEmpty { arg["newSpoolId"] = .string(newSpoolId) }
        if !receivedSpools.isEmpty { arg["receivedSpools"] = .array(receivedSpools) }
        if let item { arg["item"] = item }
        if let consumable { arg["consumable"] = consumable }
        return try runtime.call("KhaytPurchaseOrders", "receive", [arg], as: GoodsReceived.self)
    }

    /// What a receipt changes. Absent members are records this receipt does not
    /// touch — a consumable order moves no spool, and an order with no price
    /// books no expense rather than one for nothing.
    public struct GoodsReceived: Decodable, Sendable {
        public let ok: Bool
        /// 'no_order', 'no_quantity' or 'no_item' (the spool or consumable is gone) when it refuses.
        public let reason: String?
        /// True when what has arrived now covers what was ordered.
        public let complete: Bool?
        public let po: JSONValue?
        /// The spool topped up. Usually the one the order was raised for, but
        /// a second part delivery of a new lot lands on the spool the first
        /// one made — so the caller finds the record to replace by THIS id.
        public let item: JSONValue?
        public let consumable: JSONValue?
        public let expense: JSONValue?
        /// A delivery of a DIFFERENT lot onto a spool that still holds
        /// filament comes back as its own spool, and `item` is then absent:
        /// the old spool is untouched. See LOT in `lib/purchase-orders.js`.
        public let newItem: JSONValue?
    }

    // MARK: - Lot tracing

    /// One draw of filament, as `lib/lot-trace.js` normalises it.
    public struct LotDraw: Decodable, Sendable, Hashable {
        public let orderId: String
        public let spoolId: String
        public let grams: Double
        public let lot: String
        /// No lot of its own: the spool's CURRENT lot, presumed.
        public let inferred: Bool
        /// `completed`, `failed` or `history`.
        public let source: String
    }

    /// One job that drew from a lot (or a spool), as `lib/lot-trace.js` groups it.
    public struct LotJob: Decodable, Sendable, Hashable {
        public let orderId: String
        public let project: String
        public let client: String
        public let date: String
        public let grams: Double
        public let lots: [String]
        public let failed: Bool
        public let completed: Bool
        public let inferred: Bool
    }

    /// What one job drew, draw by draw — `KhaytLotTrace.lotsForJob`.
    public func lotsForJob(order: JSONValue, inventory: [JSONValue],
                           wasteLog: [JSONValue] = []) throws -> [LotDraw] {
        try runtime.call("KhaytLotTrace", "lotsForJob",
                         [order, JSONValue.array(inventory), JSONValue.array(wasteLog)],
                         as: [LotDraw].self)
    }

    /// Every job that drew from `lot`, newest first, and the same list as CSV
    /// for a recall — `KhaytLotTrace.jobsForLot` + `csvForJobs`.
    public struct LotRecall: Decodable, Sendable {
        public let jobs: [LotJob]
        public let csv: String
    }

    public func lotRecall(lot: String, printLog: [JSONValue], wasteLog: [JSONValue],
                          inventory: [JSONValue]) throws -> LotRecall {
        try runtime.call2("""
            (function (lot, printLog, wasteLog, inventory) {
              var jobs = KhaytLotTrace.jobsForLot(
                { printLog: printLog, wasteLog: wasteLog, inventory: inventory }, lot);
              return { jobs: jobs, csv: KhaytLotTrace.csvForJobs(jobs) };
            })(ARG0, ARG1, ARG2, ARG3)
            """, [.string(lot), .array(printLog), .array(wasteLog), .array(inventory)],
            as: LotRecall.self)
    }

    /// What the shop is low on and has NOT already ordered.
    ///
    /// ── WHY THE DEDUPE IS THE POINT ───────────────────────────────────────
    ///
    /// A shelf screen can say "three things are low" from the stock figures
    /// alone. An OFFER TO ORDER them cannot: two of the three may already be on
    /// their way, and drafting a second order for something already coming is
    /// how a shop ends up with four kilos of a filament it uses twice a year.
    /// `itemsNeedingDraftPo` and `consumablesNeedingDraftPo` are the rules that
    /// know, and they read the open orders to do it.
    ///
    /// `partGrams` and `isLow` are not optional in practice. The defaults read
    /// `part.grams` and nothing — a Khayt part records `printWeight`, so the
    /// default finds none, every rate is zero and nothing is ever suggested.
    /// The same trap the shelf's runway line fell into.
    public func needsOrdering(spools: [JSONValue], consumables: [JSONValue],
                              orders: [JSONValue], purchaseOrders: [JSONValue],
                              settings: [String: JSONValue], now: Date) throws -> [ToOrder] {
        try runtime.call2("""
            (function (a) {
              var filament = KhaytReorder.itemsNeedingDraftPo(
                KhaytReorder.reorderSuggestions(a.spools, a.orders, {
                  now: a.now, windowDays: 30, leadDays: 14, targetDays: 45,
                  partGrams: KhaytOrderDeduction.partGramsConsumed,
                  isLow: function (item) {
                    return KhaytOrderDeduction.isLowStock(item, a.settings);
                  },
                }),
                a.purchaseOrders);
              var bits = KhaytConsumableReorder.consumablesNeedingDraftPo(
                KhaytConsumableReorder.consumableSuggestions(a.consumables, a.orders, {
                  now: a.now, windowDays: 30, leadDays: 14,
                }),
                a.purchaseOrders);
              return filament.map(function (s) {
                return {
                  id: String(s.id == null ? '' : s.id),
                  label: String(s.label == null ? '' : s.label),
                  quantity: Number(s.suggestG || 0),
                  consumable: false,
                  unit: '',
                };
              }).concat(bits.map(function (s) {
                return {
                  id: String(s.id == null ? '' : s.id),
                  label: String(s.label == null ? '' : s.label),
                  quantity: Number(s.suggestQty || 0),
                  consumable: true,
                  unit: String(s.unit == null ? '' : s.unit),
                };
              }));
            })(ARG0)
            """,
            [.object([
                "spools": .array(spools), "consumables": .array(consumables),
                "orders": .array(orders), "purchaseOrders": .array(purchaseOrders),
                "settings": .object(ruleSettings(settings)),
                "now": .number(now.timeIntervalSince1970 * 1000),
            ])],
            as: [ToOrder].self)
    }

    /// One thing to order, and how much of it the rule would ask for.
    public struct ToOrder: Decodable, Sendable, Identifiable {
        public let id: String
        public let label: String
        /// Grams, or the shop's own unit.
        public let quantity: Double
        public let consumable: Bool
        /// Empty for filament, which is always grams.
        public let unit: String
    }

    /// Draft a purchase order for one item.
    ///
    /// `ask` carries whatever the caller has decided — a quantity, a price, a
    /// supplier — and everything it leaves out the rule fills in: a spool's own
    /// reorder quantity or 1,000 g, ONE of a consumable rather than a kilo of
    /// screws, and no price at all where nothing prices it.
    public func draftOrder(item: JSONValue, ask: [String: JSONValue],
                           id: String, today: String, supplierName: String) throws -> JSONValue {
        let arg: [String: JSONValue] = [
            "item": item, "ask": .object(ask), "id": .string(id),
            "today": .string(today), "supplierName": .string(supplierName),
        ]
        return try runtime.call("KhaytPurchaseOrders", "draft", [arg], as: JSONValue.self)
    }

    /// What a gram of this material costs, for an order to be priced at.
    ///
    /// The supplier's quoted rate where there is one, the spool's own cost
    /// divided by its weight otherwise — and the division is the point. A
    /// per-SPOOL figure against a quantity measured in grams is what made every
    /// auto-drafted order about a thousand times too expensive, which is why
    /// `po-audit` exists.
    public func perGramPrice(item: JSONValue, suppliers: [JSONValue]) throws -> ReorderPrice {
        try runtime.call("KhaytReorder", "perGramPriceFor",
                         [item, JSONValue.array(suppliers)], as: ReorderPrice.self)
    }

    /// What an order would be priced at, and who quoted it.
    public struct ReorderPrice: Decodable, Sendable {
        /// Zero when nothing prices this material — the caller writes no price
        /// rather than a price of nothing.
        public let perG: Double
        public let supplierId: String?
        public let supplierName: String
    }

    /// Close an order by hand: the goods are all in, whatever was counted.
    public func closeOrder(_ order: JSONValue, today: String) throws -> JSONValue {
        try runtime.call("KhaytPurchaseOrders", "close", [order, .string(today)], as: JSONValue.self)
    }

    /// Whether an order is counted in the shop's own unit rather than grams.
    ///
    /// Absent `kind` reads as filament, and that is not a default — it is what
    /// every order written before consumables could be ordered carries, and
    /// reading one as a consumable would restock the wrong collection.
    public func isConsumableOrder(_ order: JSONValue) throws -> Bool {
        try runtime.call("KhaytPurchaseOrders", "isConsumableOrder", [order], as: Bool.self)
    }

    /// Orders priced per SPOOL where a per-gram rate was expected — about a
    /// thousand times the real amount.
    ///
    /// Report only. A purchase order may already have been sent to a supplier,
    /// so nothing is rewritten without the owner looking at both figures.
    public func suspectOrders(_ orders: [JSONValue],
                              inventory: [JSONValue]) throws -> [SuspectOrder] {
        try runtime.call("KhaytPoAudit", "findSuspectPurchaseOrders",
                         [JSONValue.array(orders), JSONValue.array(inventory)],
                         as: [SuspectOrder].self)
    }

    /// One order asking for far more than it should, with what it should say.
    public struct SuspectOrder: Decodable, Sendable, Identifiable {
        public let po: JSONValue
        public let currentTotal: Double
        /// Nil when the linked item carries no cost to derive a price from —
        /// the shop has to set that one by hand.
        public let suggestedTotal: Double?
        public let suggested: Double?

        public var id: String {
            if case .object(let o) = po, case .string(let id)? = o["id"] { return id }
            return ""
        }

        public var itemName: String {
            guard case .object(let o) = po else { return id }
            if case .string(let name)? = o["itemName"], !name.isEmpty { return name }
            return id
        }
    }

    /// Correct one order's unit price, and hand the order back to be written.
    ///
    /// The rule mutates the record it is handed and a mutation does not survive
    /// the bridge, so the lookup and the correction run in one expression.
    public func correctOrderPrice(orders: [JSONValue], inventory: [JSONValue],
                                  orderId: String) throws -> PriceCorrection {
        try runtime.call2("""
        (function () {
          var A = globalThis.KhaytPoAudit;
          var suspects = A.findSuspectPurchaseOrders(ARG0, ARG1);
          var entry = null;
          for (var i = 0; i < suspects.length; i += 1) {
            if (suspects[i].po && suspects[i].po.id === ARG2) { entry = suspects[i]; break; }
          }
          if (!entry) return { ok: false, error: 'gone', po: null, before: 0, after: 0 };
          var res = A.applyCorrection(entry);
          if (!res.ok) return { ok: false, error: res.error, po: null, before: 0, after: 0 };
          return { ok: true, error: null, po: entry.po, before: res.before, after: res.after };
        })()
        """, [.array(orders), .array(inventory), .string(orderId)], as: PriceCorrection.self)
    }

    /// What a correction did, and the order to write.
    public struct PriceCorrection: Decodable, Sendable {
        public let ok: Bool
        public let error: String?
        public let po: JSONValue?
        public let before: Double
        public let after: Double
    }

    // MARK: - Splitting a job

    /// Divide price, deposit and credit notes across machines by cost weight.
    /// The last share absorbs every remainder, so the parts add back up exactly.
    public func splitMoney(price: Double, paid: Double, credited: Double,
                           costs: [Double]) throws -> [SplitShare] {
        let arg: [String: JSONValue] = [
            "price": .number(price), "paid": .number(paid),
            "credited": .number(credited), "costs": .array(costs.map { .number($0) }),
        ]
        return try runtime.call("KhaytSplitOrder", "splitMoney", [arg], as: [SplitShare].self)
    }

    // MARK: - Quoting

    public func quoteTotal(_ input: [String: JSONValue]) throws -> QuoteTotal {
        try runtime.call("KhaytPricing", "quoteTotal", [input], as: QuoteTotal.self)
    }

    /// The shop's fixed costs per print hour, and where that figure comes
    /// from: `lib/overhead-rate.js` `resolve`. `rate` is there whether or not
    /// the shop has turned the line on, so Settings can show what turning it
    /// on would do; `perHour` is what a quote is charged (0 while off).
    public struct Overhead: Decodable, Sendable, Equatable {
        public struct Row: Decodable, Sendable, Equatable {
            public let name: String
            public let amount: Double
        }
        public let enabled: Bool
        public let rate: Double?
        public let perHour: Double
        public let monthlyCost: Double
        public let hours: Double?
        /// `shop` (typed) or `machines` (worked out), or nil.
        public let source: String?
        /// Nil when there is a rate; else `no_costs`, `no_hours` or `few_hours`.
        public let reason: String?
        public let included: [Row]
        /// Fixed costs left out because they read as pay — labour is its own line.
        public let left: [Row]
        public let minHours: Double
    }

    /// `today` is the shop's local `YYYY-MM-DD`, the day each machine's recent
    /// hours are measured to.
    public func overhead(settings: JSONValue, machines: [JSONValue], orders: [JSONValue],
                         today: String) throws -> Overhead {
        try runtime.call2(
            "KhaytOverheadRate.resolve({ settings: ARG0, machines: ARG1, orders: ARG2, today: ARG3 })",
            [ruleSettings(settings), .array(machines), .array(orders), .string(today)], as: Overhead.self)
    }

    /// The print hours a cart's overhead is charged on — `lib/order-new.js`
    /// `overheadHours`, the same count the saved job is priced with (an agreed
    /// part carries none, nor a job taken from a catalogue product), so a
    /// preview cannot disagree with the record.
    public func overheadHours(_ parts: [JSONValue], productId: String? = nil) throws -> Double {
        let opts: JSONValue = productId.map { .object(["productId": .string($0)]) } ?? .object([:])
        return try runtime.call("KhaytOrderNew", "overheadHours", [JSONValue.array(parts), opts],
                                as: Double.self)
    }

    // MARK: - The dashboard

    /// What a shop needs to look at, and the state of the fleet.
    ///
    /// `attention` is passed IN because `dashboard-facts` is pure and refuses to
    /// reach for a global — the module says so, and honouring it here is what
    /// keeps one attention engine rather than two.
    /// `statusCache` is what the printers last said, keyed by machine id — the
    /// same shape `main.js` keeps. Without it every machine reads as neither
    /// live nor offline, so the fleet tile said `0/1` while the machine beside
    /// it was demonstrably printing.
    public func dashboardFacts(orders: [JSONValue], machines: [JSONValue],
                               settings: [String: JSONValue],
                               statusCache: [String: JSONValue] = [:],
                               inventory: [JSONValue] = [],
                               now: Date? = nil) throws -> DashboardFacts {
        // `nozzleWear` IS PASSED IN, and the whole nozzle category depends on
        // it: `attention` is pure and refuses to reach for a global, so a
        // caller that does not supply it gets no nozzle warnings at all — not
        // an error, just silence. That module's own comment says the warning
        // exists because it "existed on the machine card and NOWHERE on any
        // dashboard, which is the one screen a shop leaves open", and this app
        // had reproduced exactly that.
        try runtime.call2("KhaytDashboardFacts.dashboardFacts({orders: ARG0, machines: ARG1,"
                        + " settings: ARG2, statusCache: ARG3,"
                        // THE MODULE, not a function. `dashboardFacts` reads
                        // `inp.nozzleWear.nozzleWear` and wraps it itself; the
                        // renderer calls `selectAttention` DIRECTLY and passes
                        // a function, which is that module's contract. Same
                        // parameter name, two shapes, and handing over the
                        // wrong one produces no error — just no nozzle
                        // warnings, for ever.
                        + " nozzleWear: globalThis.KhaytNozzleWear,"
                        // THE SHELF, and the same trap as `nozzleWear` above:
                        // pass the MODULE, because `dashboard-facts` reads
                        // `deduction.isLowStock` and wraps it with the shop's
                        // settings itself. Hand it a bare function and there is
                        // no error — just no spool warnings, for ever.
                        + " inventory: ARG4,"
                        + " deduction: globalThis.KhaytOrderDeduction,"
                        + " units: globalThis.KhaytInventoryUnits,"
                        + " attention: globalThis.KhaytAttention,"
                        // The clock, when the caller has one to agree with:
                        // nothing (`null`) is the module's own `Date.now()`.
                        + " now: ARG5})",
                          [.array(orders), .array(machines), .object(ruleSettings(settings)),
                           .object(statusCache), .array(inventory),
                           now.map { .number($0.timeIntervalSince1970 * 1000) } ?? .null],
                          as: DashboardFacts.self)
    }

    /// The shop's own spools, ranked by how close each is to a wanted colour.
    ///
    /// Every number here is `lib/color-mix.js`: sRGB to CIELAB, then CIEDE2000
    /// for the distance. None of it is a Swift opinion about colour, and that
    /// matters more here than in most places — the obvious implementation
    /// (Euclidean distance between hex triples) ranks a dark blue closer to
    /// black than to a slightly lighter blue, and a shop would be handed the
    /// wrong spool.
    public func nearestFilaments(to hex: String, among spools: [JSONValue],
                                 limit: Int = 8) throws -> [ColourMatch] {
        try runtime.call2("KhaytColor.nearest(ARG0, ARG1, {key: 'color', limit: ARG2})",
                          [.string(hex), .array(spools), .number(Double(limit))],
                          as: [ColourMatch].self)
    }

    /// Two colours mixed in linear light. `t` 0 is all of the first, 1 all of
    /// the second. Nil when either is not a colour.
    public func blend(_ a: String, _ b: String, _ t: Double) throws -> String? {
        try runtime.call2("KhaytColor.blend(ARG0, ARG1, ARG2)",
                          [.string(a), .string(b), .number(t)], as: String?.self)
    }

    /// An N-step gradient between two colours, both ends included. Empty when
    /// either end is not a colour — the module's own answer, not a guess.
    public func gradient(_ a: String, _ b: String, steps: Int) throws -> [String] {
        try runtime.call2("KhaytColor.gradient(ARG0, ARG1, ARG2)",
                          [.string(a), .string(b), .number(Double(steps))],
                          as: [String].self)
    }

    // MARK: - Where a model came from

    /// What a model's licence lets a shop do.
    ///
    /// `lib/model-licence.js`. `known` false means nobody has recorded one, and
    /// every field below it is then meaningless — a shop that has filled
    /// nothing in must not be told it may not sell its own work, so `sellable`
    /// is an OPTIONAL Bool and nil is a different sentence from false.
    public struct Standing: Decodable, Sendable {
        public let known: Bool
        public let licence: String
        public let source: String
        public let sellable: Bool?
        public let attribution: Bool
        public let derivatives: Bool?
    }

    /// Native since the port — `KhaytCore.ModelLicence`.
    public func licenceStanding(source: String?, licence: String?) throws -> Standing {
        Self.standing(source: source, licence: licence)
    }

    /// The same answer without a hop onto the engine: the rule is Swift, and a
    /// library of ten thousand models asked one hop at a time paid for the
    /// queue, not the rule.
    public nonisolated static func standing(source: String?, licence: String?) -> Standing {
        let s = ModelLicence.standing(source: source, licence: licence)
        return Standing(known: s.known, licence: s.licence, source: s.source,
                        sellable: s.sellable, attribution: s.attribution,
                        derivatives: s.derivatives)
    }

    // MARK: - Converting a 3MF

    /// The printers a 3MF can be converted for.
    ///
    /// `lib/printer-profiles.js`'s own list, not a Swift copy of it: the ids
    /// are what `convertMembers` is given, and a second list here would be a
    /// menu offering a printer the converter cannot name.
    public struct PrinterProfile: Decodable, Sendable, Identifiable, Hashable {
        public let id: String
        public let name: String
        /// How many filaments it can hold. Nil for a single-material machine
        /// that does not say.
        public let maxColors: Int?
        /// One of the shop's own printers (`settings.customPrinters`, the
        /// desktop converter's "My printers"), converted for through
        /// `targetProfile` rather than by id: the converter has no registry
        /// entry for it.
        public var custom: Bool? = nil
        /// Mixes colours in hardware (the Snapmaker U1): Full Spectrum and
        /// band-swap can apply. The batch converter offers its colour choice
        /// only for such a printer, as the desktop's does.
        public var supportsMixedFilament: Bool? = nil
        /// The slicer family its files are written for: `prusa`, `bambu`, `orca`.
        public var flavour: String? = nil

        public init(id: String, name: String, maxColors: Int?, custom: Bool? = nil,
                    supportsMixedFilament: Bool? = nil) {
            self.id = id; self.name = name; self.maxColors = maxColors; self.custom = custom
            self.supportsMixedFilament = supportsMixedFilament
        }
    }

    /// The shop's own printers (`settings.customPrinters`, written by the
    /// desktop's custom-printers manager) first, then the built-in ones — the
    /// order the desktop converter offers them in. A custom printer the shared
    /// rule cannot read (no name) is left out, as `customProfile` leaves it.
    public func printerProfiles(custom: [JSONValue] = []) throws -> [PrinterProfile] {
        try runtime.call2("""
            (function (custom) {
              const P = KhaytPrinterProfiles;
              const own = (Array.isArray(custom) ? custom : []).map((c) => P.customProfile(c)).filter(Boolean)
                .map((p) => ({ id: p.id, name: p.name, maxColors: p.maxColors, custom: true,
                               flavour: p.flavour || null, supportsMixedFilament: !!p.supportsMixedFilament }));
              return own.concat(P.listProfiles().map((p) => (
                { id: p.id, name: p.name, maxColors: p.maxColors == null ? null : p.maxColors,
                  flavour: p.flavour || null, supportsMixedFilament: !!p.supportsMixedFilament }
              )));
            })(ARG0)
            """, [.array(custom)], as: [PrinterProfile].self)
    }

    /// What a converted 3MF should contain.
    ///
    /// `lib/mf-convert.js`'s `convertMembers`: members in, members out. The
    /// zip at either end is Swift's, because `zip-read` and `zip-write` are
    /// built on Node's zlib and cannot exist here — which is the reason this
    /// module could not be loaded at all until its decisions were given a door.
    ///
    /// A member the conversion did not touch comes back with NO data, only its
    /// name. That is not an omission: it means "copy the bytes that were
    /// already there", and it is what keeps a 400 MB mesh out of this process
    /// entirely. The caller must copy it from the file it read.
    ///
    /// The mesh has one part the rule does still decide about: the `<build>`
    /// block that says where each object sits on the bed. The caller sends that
    /// block alone (`build` on the member it passes in) and gets a rewritten one
    /// back the same way, so a conversion can re-tile the plates for a different
    /// bed size without the mesh ever being here.
    public struct ConvertedMember: Decodable, Sendable {
        public let name: String
        /// The new contents, when this member was rewritten. Nil means the
        /// original bytes, unchanged.
        public let text: String?
        /// A rewritten `<build>…</build>` block, for the one member that is too
        /// big to come back whole. The caller splices it into the original
        /// bytes where it found it; everything either side is untouched.
        public let buildBlock: String?
        /// The source member to copy, when it is not the one this is named
        /// after. Only "Split into plates" sets it: a plate's own thumbnail is
        /// renamed (`plate_3.png` → `plate_1.png`), and copying by the new
        /// name would put plate 1's picture into plate 3's file.
        public var from: String? = nil
    }

    public struct Conversion: Decodable, Sendable {
        public let ok: Bool
        public let error: String?
        /// Which refusal, for the ones the app says in the shop's language.
        public var code: String? = nil
        /// What that sentence names (`stop_lost_ask`: the heights, `z`).
        public var vars: [String: JSONValue]? = nil
        public let members: [ConvertedMember]?
        public let report: JSONValue?
    }

    /// `meshes` is the one thing that does NOT cross as JSON.
    ///
    /// A colour plan needs the model's own XML, and a model runs to hundreds
    /// of megabytes. `call2` substitutes its arguments into the script's
    /// source, so passing one that way means escaping it, building a source
    /// string around it and parsing the lot: measured, about twenty-six times
    /// the mesh in memory, and a 32 MB model peaked at 840 MB.
    ///
    /// Bound as globals instead, a 256 MB model costs 0.04s and 883 MB — the
    /// same memory as 32 MB the other way. So each mesh is bound under a name,
    /// the member carries the NAME rather than the bytes, and the script swaps
    /// one for the other before the rule sees it. `lib/mf-convert.js` is
    /// unchanged and still receives plain `data`.
    public func convertMembers(_ members: [JSONValue],
                               options: [String: JSONValue],
                               meshes: [String: String] = [:]) throws -> Conversion {
        try runtime.withBoundStrings(meshes) {
            try convertMembersBound(members, options: options)
        }
    }

    private func convertMembersBound(_ members: [JSONValue],
                                     options: [String: JSONValue]) throws -> Conversion {
        try runtime.call2("""
            (function (members, opts) {
              // A member carrying `meshVar` names a global this app bound the
              // model's XML to, rather than carrying the XML itself.
              members = members.map(function (m) {
                if (!m || !m.meshVar) return m;
                var text = globalThis[m.meshVar];
                if (typeof text !== 'string') return m;
                return { name: m.name, size: m.size, data: text };
              });
              const planned = KhaytMfConvert.convertMembers(members, opts);
              if (!planned.ok) return { ok: false, error: planned.error, code: planned.code || null, vars: planned.vars || null };
              return {
                ok: true,
                report: planned.report,
                // `data` is a Buffer in Node and a string here, so what comes
                // back is the TEXT of a rewritten member and nothing at all for
                // one that was left alone. A config is XML or JSON; the members
                // this rewrites are never binary.
                members: planned.members.map((m) => (
                  m.data != null ? { name: m.name, text: String(m.data) }
                  : m.buildBlock != null ? { name: m.name, buildBlock: String(m.buildBlock) }
                  : { name: m.name }
                )),
              };
            })(ARG0, ARG1)
            """, [.array(members), .object(options)], as: Conversion.self)
    }

    /// One plate of a multi-plate project, converted on its own:
    /// `lib/plate-split.js` `convertPlateMembers` — the plate extracted by
    /// `lib/plates.js`, then the ordinary `convertMembers` with that plate's
    /// own colours in slots 1..k. `members` and `meshes` exactly as
    /// `convertMembers` takes them; `plateIndex` is 1-based, in the order the
    /// project lists its plates.
    ///
    /// A member that comes back with neither text nor a block is copied from
    /// the source — from `from` when it carries one, which is the member it
    /// is a renamed copy of.
    public func convertPlateMembers(_ members: [JSONValue], plateIndex: Int,
                                    options: [String: JSONValue],
                                    meshes: [String: String] = [:]) throws -> Conversion {
        try runtime.withBoundStrings(meshes) {
            try runtime.call2("""
                (function (members, plateIndex, opts) {
                  members = members.map(function (m) {
                    if (!m || !m.meshVar) return m;
                    var text = globalThis[m.meshVar];
                    if (typeof text !== 'string') return m;
                    return { name: m.name, size: m.size, data: text };
                  });
                  const planned = KhaytPlateSplit.convertPlateMembers(members, plateIndex, opts);
                  if (!planned.ok) return { ok: false, error: planned.error, code: planned.code || null, vars: planned.vars || null };
                  return {
                    ok: true,
                    report: planned.report,
                    // A copy of a source member (untouched, perhaps renamed)
                    // says which one; anything rewritten comes back as text.
                    members: planned.members.map((m) => (
                      m.sourceName != null ? { name: m.name, from: String(m.sourceName) }
                      : m.data != null ? { name: m.name, text: String(m.data) }
                      : m.buildBlock != null ? { name: m.name, buildBlock: String(m.buildBlock) }
                      : { name: m.name }
                    )),
                  };
                })(ARG0, ARG1, ARG2)
                """, [.array(members), .number(Double(plateIndex)), .object(options)], as: Conversion.self)
        }
    }

    /// The plates "Split into plates" would make, 1-based, and whether each
    /// can stand alone (`lib/plate-split.js` `listPlatesMembers`).
    public struct SplitPlate: Decodable, Sendable, Hashable {
        public let index: Int
        public let name: String?
        public let splittable: Bool
        public let problem: String?
        /// `lib/plates.js` `plateFileName`: `statue.3mf`, plate 3 → `statue-plate3.3mf`.
        public let fileName: String
    }

    /// `members` and `meshes` exactly as `convertPlateMembers` takes them: a
    /// bound root model has to be swapped back in, or there is no plate
    /// layout to read.
    public func splitPlates(_ members: [JSONValue], sourceName: String,
                            meshes: [String: String] = [:]) throws -> [SplitPlate] {
        try runtime.withBoundStrings(meshes) { try splitPlatesBound(members, sourceName: sourceName) }
    }

    private func splitPlatesBound(_ members: [JSONValue], sourceName: String) throws -> [SplitPlate] {
        try runtime.call2("""
            (function (members, sourceName) {
              members = members.map(function (m) {
                if (!m || !m.meshVar) return m;
                var text = globalThis[m.meshVar];
                if (typeof text !== 'string') return m;
                return { name: m.name, size: m.size, data: text };
              });
              const r = KhaytPlateSplit.listPlatesMembers(members);
              if (!r.ok) return [];
              return r.plates.map((p) => ({ index: p.index, name: p.name || null, splittable: !!p.splittable,
                                            problem: p.problem ? p.problem.error : null,
                                            fileName: KhaytPlates.plateFileName(sourceName, p.index) }));
            })(ARG0, ARG1)
            """, [.array(members), .string(sourceName)], as: [SplitPlate].self)
    }

    // MARK: - Before a conversion: what the file is, and what the target can do

    /// What the converter sheet shows before a byte is written: the file's
    /// own colours and settings, the target, whether the model fits its bed,
    /// and which colour plans that target offers for it.
    ///
    /// Every answer is a shared rule's — `analyzeMembers`, `fitWarnings`,
    /// `fsPreviewMembers` and `analyzeColorBandsMembers` in `lib/mf-convert.js`,
    /// and the target gates in `lib/printer-profiles.js` — so the sheet and
    /// the desktop's converter cannot disagree about whether a file can be
    /// printed in Full Spectrum on a U1.
    public struct ConvertPreview: Decodable, Sendable {
        public struct Filament: Decodable, Sendable, Hashable {
            public let color: String?
            public let grams: Double?
            public let type: String?
        }
        public struct Meta: Decodable, Sendable {
            public let printerModel: String?
            public let nozzle: Double?
            public let layerHeight: Double?
            public let totalGrams: Double?
            public let printMinutes: Double?
        }
        public struct Bed: Decodable, Sendable, Hashable {
            public let x: Double?
            public let y: Double?
            public let z: Double?
        }
        public struct Head: Decodable, Sendable, Hashable { public let hex: String }
        public struct Mix: Decodable, Sendable, Hashable {
            public let srcHex: String
            public let ids: [Int]
            public let weights: [Double]
            public let deltaE: Double?
        }
        public struct FullSpectrum: Decodable, Sendable {
            public let available: Bool
            public let heads: [Head]?
            public let mixes: [Mix]?
        }
        public struct Swap: Decodable, Sendable, Hashable {
            public let toolhead: Int
            public let z: Double
            public let toColour: String?
        }
        public struct Bands: Decodable, Sendable {
            public let available: Bool
            public let banded: Bool?
            public let manualSwaps: Int?
            public let instructions: [Swap]?
        }
        public let ok: Bool
        /// The rule's refusal of this printer, by its code: the sheet says why before Convert is pressed.
        public var code: String? = nil
        public let error: String?
        public let flavour: String?
        public let filaments: [Filament]?
        public let meta: Meta?
        public let targetName: String?
        public let maxColors: Int?
        public let bed: Bed?
        /// Normalise: the vendor's settings stripped, nothing retargeted.
        public let generic: Bool?
        /// Another ecosystem's printer: the file is saved as a Generic 3MF.
        public let cross: Bool?
        public let fullSpectrumCapable: Bool?
        public let bandSwapEligible: Bool?
        /// Colour by height fits this printer, but not this file: the code of the
        /// sentence that says why (`band_own_filament`, `band_heights_unread`).
        public var bandSwapBlocked: String? = nil
        public let fitWarnings: [String]?
        public let fullSpectrum: FullSpectrum?
        public let bands: Bands?
        /// How many plates "Split into plates" could make, every one of them
        /// standing alone. Zero for a one-plate file.
        public var plates: Int? = nil
        /// The file carries a variable layer height profile, which Snapmaker
        /// Orca will not slice with a prime tower (`applyVlhGuard`).
        public var variableLayerHeight: Bool? = nil
        /// What the conversion will ask the shop to check, as its report's
        /// `notices` say it: `{ code, vars, text }` (`prusaNotices`).
        public var notices: [JSONValue]? = nil
    }

    /// `members` and `meshes` exactly as `convertMembers` takes them.
    /// `bounds` is the model's measured size (`Mesh`), which the Mac knows
    /// without the mesh crossing. Ask for `plans` only with the `.model`
    /// members bound: the band analysis and the Full Spectrum plan read the
    /// paint inside the mesh.
    public func convertPreview(_ members: [JSONValue], target: [String: JSONValue],
                               bounds: [String: JSONValue]? = nil, plans: Bool = false,
                               meshes: [String: String] = [:]) throws -> ConvertPreview {
        try runtime.withBoundStrings(meshes) {
            try runtime.call2("""
                (function (members, opts, bounds, plans) {
                  members = members.map(function (m) {
                    if (!m || !m.meshVar) return m;
                    var text = globalThis[m.meshVar];
                    if (typeof text !== 'string') return m;
                    return { name: m.name, size: m.size, data: text };
                  });
                  const MF = KhaytMfConvert, P = KhaytPrinterProfiles;
                  const a = MF.analyzeMembers(members);
                  if (!a.ok) return { ok: false, error: a.error || 'Not a readable 3MF.' };
                  const custom = opts.targetProfile && typeof opts.targetProfile === 'object' && opts.targetProfile.id
                    ? P.customProfile(opts.targetProfile) : null;
                  const target = custom || (opts.targetId ? P.getProfile(opts.targetId) : null) || P.GENERIC;
                  const used = a.filaments.length;
                  const generic = target.id === P.GENERIC.id;
                  const cross = P.isCrossEcosystem(a.flavour, target);
                  const fsCapable = !generic && P.fullSpectrumCapable(a.flavour, target, used);
                  if (P.twoNozzlesReady !== true && !cross
                      && (target.flavour === 'bambu' || P.nozzleCount(target) > 1 || P.targetKind(target) === 'two')) {
                    // Asked of the conversion itself, the only place that knows which printers are held.
                    const tried = MF.convertMembers(members.map((x) => Object.assign({}, x)), opts);
                    if (!tried.ok && tried.code === 'two_nozzles') return { ok: false, code: tried.code, error: tried.error };
                  }
                  const box = bounds || a.bounds || null;
                  let fs = null, bands = null;
                  if (plans && fsCapable) {
                    const t = custom ? { targetProfile: opts.targetProfile } : { targetId: target.id };
                    fs = MF.fsPreviewMembers(members, t);
                    bands = MF.analyzeColorBandsMembers(members, {});
                  }
                  const m = a.meta || {};
                  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
                  let plates = 0;
                  try {
                    const pl = KhaytPlateSplit.listPlatesMembers(members);
                    plates = pl.ok && pl.plates.length >= 2 ? pl.plates.filter((x) => x.splittable).length : 0;
                  } catch (_) { plates = 0; }
                  const vlh = members.some((x) => x && /(^|\\/)(layer_config_ranges\\.xml|layer_heights_profile\\.txt)$/i.test(String(x.name)));
                  return {
                    ok: true, flavour: a.flavour,
                    filaments: a.filaments.map((f) => ({ color: f.color || null, grams: num(f.grams), type: f.type || null })),
                    meta: { printerModel: m.printerModel || null, nozzle: num(m.nozzle), layerHeight: num(m.layerHeight),
                            totalGrams: num(m.totalGrams), printMinutes: num(m.printMinutes) },
                    targetName: target.name, maxColors: target.maxColors || null, bed: target.bed || null,
                    generic, cross, fullSpectrumCapable: fsCapable, plates, variableLayerHeight: vlh,
                    bandSwapEligible: P.bandSwapEligible(a.flavour, target, used, bands) && !(bands && bands.blocked),
                    bandSwapBlocked: bands && bands.blocked
                      && P.bandSwapEligible(a.flavour, target, used, Object.assign({}, bands, { blocked: null })) ? bands.blocked : null,
                    fitWarnings: box ? MF.fitWarnings(box, target) : [], notices: P.prusaNotices(a.prusa, target),
                    fullSpectrum: fs && fs.available ? { available: true,
                      heads: fs.heads.map((h) => ({ hex: h.hex })),
                      mixes: fs.mixes.map((x) => ({ srcHex: x.srcHex, ids: x.ids || [], weights: x.weights || [], deltaE: num(x.deltaE) })) } : null,
                    bands: bands ? { available: !!bands.available, banded: !!bands.banded, manualSwaps: bands.manualSwaps || 0,
                      instructions: (bands.instructions || []).map((s) => ({ toolhead: s.toolhead, z: s.z, toColour: s.toColour || null })) } : null,
                  };
                })(ARG0, ARG1, ARG2, ARG3)
                """, [.array(members), .object(target), bounds.map { .object($0) } ?? .null, .bool(plans)],
                as: ConvertPreview.self)
        }
    }

    /// "Match to loaded spools": `lib/spool-match.js` `planSpoolMatch`, and
    /// the options it adds to the conversion (`convertOptions`) — nil when it
    /// adds none, or when the match is refused (`refusal` then says why).
    public struct SpoolMatch: Decodable, Sendable {
        public struct Row: Decodable, Sendable, Hashable {
            public let index: Int
            public let hex: String
            public let material: String?
            public let slot: Int
            public let spoolHex: String
            public let spoolMaterial: String?
            public let deltaE: Double
            public let quality: String
            public let materialMismatch: Bool
        }
        public struct Warning: Decodable, Sendable, Hashable {
            public let code: String
            public let index: Int?
            public let deltaE: Double?
            public let file: String?
            public let spool: String?
            public let slot: Int?
            public let slots: [Int]?
            public let n: Int?
        }
        public struct Refusal: Decodable, Sendable, Hashable {
            public let code: String
            public let slot: Int?
            public let n: Int?
        }
        public let ok: Bool
        public let rows: [Row]
        public let map: [Int]
        /// The slots that hold a spool, 0-based — what a row may be moved to.
        public let usable: [Int]
        /// `none`, `slotMap`, `grow`, `merge` or `refused`.
        public let kind: String
        public let refusal: Refusal?
        public let warnings: [Warning]
        public let options: JSONValue?
    }

    public func spoolMatch(colours: [[String: JSONValue]], loaded: [LoadedSlot], slotCount: Int?,
                           flavour: String, map: [Int]? = nil) throws -> SpoolMatch {
        let loadedJSON: [JSONValue] = loaded.map {
            .object(["slot": .number(Double($0.slot)), "hex": .string($0.hex), "material": .string($0.material)])
        }
        return try runtime.call2("""
            (function (cols, loaded, slotCount, flavour, map) {
              const SM = KhaytSpoolMatch;
              const p = SM.planSpoolMatch(cols, loaded, { slotCount: slotCount || undefined, flavour, map: map || undefined });
              const req = p.request || { kind: 'none' };
              return {
                ok: p.ok, rows: p.rows.map((r) => ({ index: r.index, hex: r.hex, material: r.material || null, slot: r.slot,
                  spoolHex: r.spoolHex, spoolMaterial: r.spoolMaterial || null, deltaE: r.deltaE, quality: r.quality,
                  materialMismatch: !!r.materialMismatch })),
                map: p.map, usable: p.slots.usable.map((u, j) => (u ? j : -1)).filter((j) => j >= 0),
                kind: req.kind, refusal: req.refusal || null,
                warnings: p.warnings.map((w) => ({ code: w.code, index: w.index == null ? null : w.index,
                  deltaE: w.deltaE == null ? null : w.deltaE, file: w.file || null, spool: w.spool || null,
                  slot: w.slot == null ? null : w.slot, slots: w.slots || null, n: w.n == null ? null : w.n })),
                options: p.ok ? SM.convertOptions(req) : null,
              };
            })(ARG0, ARG1, ARG2, ARG3, ARG4)
            """, [.array(colours.map { .object($0) }), .array(loadedJSON),
                  slotCount.map { .number(Double($0)) } ?? .null, .string(flavour),
                  map.map { .array($0.map { .number(Double($0)) }) } ?? .null],
            as: SpoolMatch.self)
    }

    // MARK: - The accountant's file

    /// The shop's invoices as a CSV, in the layout the accountant's software
    /// wants.
    ///
    /// `format` is one of `generic`, `quickbooks`, `xero`, `zoho`, `wafeq`,
    /// `daftra`; anything
    /// else is treated as generic by the rule rather than refused, which is the
    /// right way round for a file somebody is trying to produce at the end of a
    /// quarter.
    ///
    /// `from`/`to` are `YYYY-MM-DD` or empty for the whole book. The rule does
    /// the range check, so an exported quarter is the same set of rows in both
    /// apps.
    /// The whole print log in, the accountant's CSV out.
    ///
    /// `orders` is the book's own rows, unmapped — the rule decides which of
    /// them are invoices at all. Passing pre-filtered rows would be this app
    /// deciding that, and deciding it differently from the other one.
    ///
    /// `currencies` is the app's currency table (`Invoice.currencyTable`), the
    /// `known` catalogue `KhaytOrderMoney.orderCurrency` checks a code against
    /// — the other app passes its `CURRENCIES`. Nil accepts any code.
    public func invoiceCsv(_ orders: [JSONValue], settings: [String: JSONValue],
                           clients: [JSONValue], format: String,
                           language: String = "en",
                           from: String = "", to: String = "",
                           currencies: [String: JSONValue]? = nil) throws -> String {
        let rows = try invoiceRows(orders, settings: settings, clients: clients,
                                   language: language, currencies: currencies)
        // `buildInvoiceCsv` is a formatter and stays where it is: it lays out
        // the accounting packages' column orders, which is a table, not a rule.
        return try runtime.call2(
            "KhaytAccountingExport.buildInvoiceCsv(ARG0, ARG1)",
            [.array(rows), .object(Self.accountingOptions(settings, format: format, from: from, to: to))],
            as: String.self)
    }

    /// The print log as the accountant's invoice rows — the rows the CSV is
    /// laid out from and the accounting push sends one of. ONE builder for
    /// both, so the invoice a shop's books received by push is the row its
    /// accountant's file has for it.
    public func invoiceRows(_ orders: [JSONValue], settings: [String: JSONValue],
                            clients: [JSONValue], language: String = "en",
                            currencies: [String: JSONValue]? = nil) throws -> [JSONValue] {
        // The PROFILE is still `lib/tax.js` — eight bundled modules read it, so
        // it has not moved — but which orders are invoices, and whose name goes
        // on each row, is `KhaytCore.AccountingRows` now.
        let profile: JSONValue = (try? runtime.call2(
            "KhaytTax.profileFromSettings(ARG0)", [.object(settings)], as: JSONValue.self)) ?? .null
        // Each JOB is read in the tax its invoice was issued with
        // (`lib/accounting-rows.js` taxOf → `KhaytTax.profileForOrder`, #3120):
        // its `invoiceTax` stamp, read natively (`InvoiceTaxStamp.issuedProfile`,
        // the port of `KhaytTax.issuedProfile`); nil when it has none or it is
        // not usable — then the shop's profile, as before.
        let jobTax: [AccountingRows.Tax?] = orders.map { order in
            guard case .object(let o) = order else { return nil }
            return InvoiceTaxStamp.issuedProfile(o["invoiceTax"]).map { AccountingRows.tax(profile: $0) }
        }

        // ── WHOSE NAME GOES ON THE ROW ────────────────────────────────────
        //
        // `renderer/analytics.js` hands this rule a `localName`; this app
        // handed it nothing, so the fallback read `client.name` — a field
        // Khayt writes on no customer — and the name came off the ORDER
        // instead, where it is stamped in English at the moment the job is
        // taken. For a bilingual shop that means the same quarter exports as
        // "Dune Prototyping Lab" from this Mac and "مختبر الكثبان للنماذج"
        // from the other app: two accountant's files for one set of invoices,
        // which is exactly what this function's own comment promises cannot
        // happen.
        //
        // Resolved through `content-languages`, the same rule and the same way
        // `clientValue` above does it. The stamped name on the order stays as
        // the fallback the rule already had, for an order whose customer has
        // since been deleted.
        var nameById: [String: String] = [:]
        if !clients.isEmpty {
            let names: [String] = (try? runtime.call2(#"""
                (function (clients, settings, lang) {
                  return clients.map(function (c) {
                    return String(globalThis.KhaytContentLanguages.read(c, 'name', lang, settings)
                      || (c && (c.name || c.company)) || '');
                  });
                })(ARG0, ARG1, ARG2)
                """#, [.array(clients), .object(settings), .string(language)],
                as: [String].self)) ?? []
            for (i, row) in clients.enumerated() where i < names.count {
                guard case .object(let c) = row, let id = c["id"] else { continue }
                nameById[JSSemantics.text(id)] = names[i]
            }
        }

        // ── WHICH CURRENCY, AND WHAT IT IS IN THE SHOP'S ───────────────────
        //
        // The other app hands the rule `orderCurrency` and `convertToBase`;
        // this one handed it neither, so a customer billed in USD exported as
        // the shop's own currency at its face value, with the base columns
        // empty. Both answers come from `KhaytOrderMoney`, in ONE crossing:
        // each order's currency, and what one unit of each currency is worth
        // in the base (`convertToBase` is a multiplication — or the amount
        // itself, for the base and for a currency with no usable rate).
        // Each ORDER's rate too (`rateById`, `orderToBase`): a job saved in a
        // client's currency keeps the rate it was converted at, and the
        // export states it at that rate as every report does.
        struct Money: Decodable {
            let currencyById: [String: String]
            let rates: [String: Double]
            let rateById: [String: Double]
        }
        let money = try? runtime.call2(#"""
            (function (rows, ctx, known) {
              var M = globalThis.KhaytOrderMoney;
              var byId = {}, rates = {}, rateById = {};
              for (var i = 0; i < rows.length; i++) {
                var o = rows[i];
                if (!o || typeof o !== 'object' || o.id == null) continue;
                var cur = M.orderCurrency(o, ctx, known || undefined);
                byId[String(o.id)] = cur;
                if (!(cur in rates)) rates[cur] = M.convertToBase(1, cur, ctx);
                rateById[String(o.id)] = M.orderToBase(1, o, ctx, known || undefined);
              }
              return { currencyById: byId, rates: rates, rateById: rateById };
            })(ARG0, {settings: ARG1, clients: ARG2}, ARG3)
            """#, [.array(orders), .object(settings), .array(clients),
                   currencies.flatMap { $0.isEmpty ? nil : .object($0) } ?? .null],
            as: Money.self)

        let rows = AccountingRows.invoiceRows(
            orders: orders, settings: settings, clients: clients,
            tax: AccountingRows.tax(profile: profile),
            jobTax: jobTax,
            currencyOf: money.map { m in
                { order in
                    guard case .object(let o) = order, let id = o["id"],
                          let cur = m.currencyById[JSSemantics.text(id)] else {
                        // The rule's own default: the order's code, else the shop's.
                        if case .object(let o) = order, JSSemantics.truthy(o["currency"]) {
                            return JSSemantics.text(o["currency"])
                        }
                        return JSSemantics.truthy(settings["currency"]) ? JSSemantics.text(settings["currency"]) : "SAR"
                    }
                    return cur
                }
            },
            toBase: money.map { m in
                { amount, currency, order in
                    if case .object(let o) = order, let id = o["id"],
                       let rate = m.rateById[JSSemantics.text(id)] {
                        return amount * rate
                    }
                    return amount * (m.rates[currency] ?? 1)
                }
            },
            localName: nameById.isEmpty ? nil : { client in
                guard case .object(let c) = client, let id = c["id"] else { return "" }
                return nameById[JSSemantics.text(id)] ?? ""
            })
        return rows
    }

    /// The shop's expenses as a CSV, in the same layouts.
    ///
    /// `settings` supplies the shop's currency, because an expense record
    /// carries none and Wafeq refuses a row without one.
    public func expenseCsv(_ expenses: [JSONValue], format: String,
                           settings: [String: JSONValue] = [:],
                           from: String = "", to: String = "") throws -> String {
        try runtime.call2(
            "KhaytAccountingExport.buildExpenseCsv(ARG0, ARG1)",
            // With the settings: an expense's VAT is reclaimable only for a
            // shop that reclaims (the P&L's rule).
            [.array(expenses), .object(Self.accountingOptions(settings, format: format, from: from, to: to)
                .merging(["settings": .object(settings)]) { a, _ in a })],
            as: String.self)
    }

    /// The options the accountant's file is built with.
    ///
    /// The sales account and tax name are the ones the other app's export
    /// dialogue saves under `accountingSync`, read from the same keys so the
    /// same book exports the same file from either app. Before Wafeq and
    /// Daftra this app passed neither, and Xero's TaxType got the bare rate
    /// where the other app wrote the shop's code. The currency is the shop's,
    /// for rows that carry none.
    static func accountingOptions(_ settings: [String: JSONValue], format: String,
                                  from: String, to: String) -> [String: JSONValue] {
        var out: [String: JSONValue] = ["format": .string(format)]
        if !from.isEmpty { out["from"] = .string(from) }
        if !to.isEmpty { out["to"] = .string(to) }
        if case .object(let sync)? = settings["accountingSync"] {
            for key in ["salesAccount", "taxCode"] {
                if case .string(let v)? = sync[key], !v.isEmpty { out[key] = .string(v) }
            }
        }
        if case .string(let c)? = settings["currency"], !c.isEmpty { out["currency"] = .string(c) }
        return out
    }

    // MARK: - The shelf

    /// Which spools are running low, by id.
    ///
    /// `lib/order-deduction.js`, whose own comment is the reason: "one
    /// definition so the banner, the row badge, the reorder list and the
    /// deduction never disagree about the same spool." A Swift
    /// `weight <= 200` beside it would be a fifth opinion, and the one the
    /// shop reads on the shelf.
    /// How long each spool has got, at the rate the shop is using it.
    ///
    /// `lib/reorder.js` — the same arithmetic the reorder list uses, asked of
    /// EVERY spool rather than only the urgent ones. `daysLeft` is nil for a
    /// spool nothing has been printed with in the window: an unknown future,
    /// which is not the same as an endless one, and a shelf that writes ∞ over
    /// it is lying with more confidence than a blank.
    public struct Runway: Decodable, Sendable {
        public let gramsPerDay: Double
        public let daysLeft: Double?
        public let available: Double
        public let committedG: Double
        /// Milliseconds since the epoch, or nil when `daysLeft` is.
        public let emptyAt: Double?
    }

    public func runway(spools: [JSONValue], orders: [JSONValue],
                       now: Date) throws -> [String: Runway] {
        try runtime.call2("""
            (function (inv, orders, now) {
              // `partGrams` is NOT optional in practice. Its default reads
              // `part.grams`, and a Khayt job part records its weight under
              // `printWeight` with a pile of rules about multi-colour jobs and
              // waste on top — so the default finds nothing, every rate comes
              // out zero, and every spool reports an unknown future. That is
              // exactly what happened here: the shelf line was written, built,
              // and drew for no spool in the sample book at all.
              return KhaytReorder.runwayByItem(inv, orders, {
                now: now,
                windowDays: 30,
                partGrams: KhaytOrderDeduction.partGramsConsumed,
              });
            })(ARG0, ARG1, ARG2)
            """,
            [.array(spools), .array(orders), .number(now.timeIntervalSince1970 * 1000)],
            as: [String: Runway].self)
    }

    /// One spool a job would promise more than it holds.
    public struct Overcommit: Decodable, Sendable, Equatable {
        public let spoolId: String
        public let spoolName: String
        /// What the job's parts need from it.
        public let needed: Double
        /// What is left on it after the other open jobs' reservations.
        public let available: Double

        public init(spoolId: String, spoolName: String, needed: Double, available: Double) {
            self.spoolId = spoolId; self.spoolName = spoolName
            self.needed = needed; self.available = available
        }
    }

    /// Would saving these parts over-commit a spool? `KhaytReorder.
    /// overcommitWarnings`, the desktop's save-time check, on the deduction's
    /// own grams. Only items counted in grams: a bottle of resin in ml is not
    /// something a part's grams can be weighed against.
    public func overcommit(parts: [JSONValue], orders: [JSONValue], spools: [JSONValue],
                           excludeOrderId: String? = nil) throws -> [Overcommit] {
        try runtime.call2("""
            (function (parts, orders, inv, exclude) {
              var grams = inv.filter(function (i) {
                return i && KhaytInventoryUnits.unitOf(i) === 'g';
              });
              return KhaytReorder.overcommitWarnings(parts, orders, grams, {
                partGrams: KhaytOrderDeduction.partGramsConsumed,
                excludeOrderId: exclude,
              });
            })(ARG0, ARG1, ARG2, ARG3)
            """,
            [.array(parts), .array(orders), .array(spools),
             excludeOrderId.map { .string($0) } ?? .null],
            as: [Overcommit].self)
    }

    /// One field of `new URL(input)`, as a bundled rule would read it.
    ///
    /// For `UrlPolyfillTests` and nothing else. JavaScriptCore has no `URL`, so
    /// `JSRuntime` installs a shim exposing only the fields something reads —
    /// and a field it does NOT have reads as `undefined` rather than failing,
    /// which is how a credentials check came to accept everything. This lets a
    /// test assert the shim's surface on the real runtime.
    public func urlField(_ input: String, _ name: String) throws -> String {
        try runtime.call2("""
            (function (a) {
              var u = new URL(a.input);          // throws for anything unparseable
              return String(u[a.name]);
            })(ARG0)
            """,
            [.object(["input": .string(input), "name": .string(name)])], as: String.self)
    }

    // MARK: - The assistant, and what each feature is allowed to send

    /// One AI feature, its disclosure, and whether the shop has said yes.
    ///
    /// The DISCLOSURE travels with the switch on purpose. Four features send
    /// very different things — one of them sends a customer's name, their order
    /// reference and their outstanding balance — and a single "AI assist"
    /// toggle over the lot of them is what `lib/ai-privacy.js` exists to undo.
    public struct AiFeature: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        /// Locale key for the feature's name.
        public let labelKey: String
        /// Locale key for the sentence listing what it transmits.
        public let sendsKey: String
        /// `own`, `business` or `customer`. Only the last is another person's
        /// personal data, and only it gets a badge.
        public let dataClass: String
        /// The shop's answer for this feature.
        public let enabled: Bool
        /// True when consent was reset by the migration and has to be given
        /// again — a feature that used to run under the old single toggle and
        /// sends customer data.
        public let needsConsent: Bool

        public var sendsCustomerData: Bool { dataClass == "customer" }
    }

    /// Every feature, in a fixed order, with this shop's consent applied.
    public func aiFeatures(settings: [String: JSONValue]) throws -> [AiFeature] {
        try runtime.call2("""
            (function (s) {
              var ai = (s && s.ai) || {};
              var m = KhaytAiPrivacy.migrateConsent(ai);
              return Object.keys(KhaytAiPrivacy.AI_FEATURES).map(function (id) {
                var f = KhaytAiPrivacy.AI_FEATURES[id];
                return {
                  id: id, labelKey: f.labelKey, sendsKey: f.sendsKey,
                  dataClass: f.dataClass,
                  // The master switch AND the feature's own answer, which is
                  // what `isFeatureEnabled` requires — asked rather than
                  // recomputed here, so the screen cannot disagree with the gate.
                  enabled: KhaytAiPrivacy.isFeatureEnabled(ai, id),
                  needsConsent: m.reconsentRequired.indexOf(id) !== -1,
                };
              });
            })(ARG0)
            """,
            [.object(ruleSettings(settings))], as: [AiFeature].self)
    }

    /// True when something switched on right now sends another person's data.
    public func aiSendsCustomerData(settings: [String: JSONValue]) throws -> Bool {
        try runtime.call2("KhaytAiPrivacy.transmitsCustomerData((ARG0 && ARG0.ai) || {})",
                          [.object(settings)], as: Bool.self)
    }

    /// One AI vendor a shop may choose.
    public struct AiProvider: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let label: String
        public let defaultModel: String
        /// Where to get a key, or empty for a self-hosted endpoint.
        public let keysAt: String
        /// True for the OpenAI-compatible entry, which has no address of its own.
        public let needsBaseUrl: Bool
    }

    public func aiProviders() throws -> [AiProvider] {
        try runtime.call2("KhaytAiProviders.providers()", [], as: [AiProvider].self)
    }

    /// The low-stock warning this shop is owed, or nil.
    ///
    /// WHICH spools are low and WHETHER to warn are both shared rules, asked
    /// in one call so the Swift never holds half the decision:
    /// `KhaytOrderDeduction.isLowStock` picks the rows — the same rule the
    /// shelf's badges use, so the message can never disagree with the screen —
    /// and `KhaytLowStockAlert.wouldWarn` decides and writes the sentence.
    ///
    /// The bot token comes back with it because the rule is what knows whether
    /// there is one; it is still the caller's job to open it.
    public func lowStockWarning(_ spools: [JSONValue],
                                settings: [String: JSONValue]) throws -> LowStockWarning? {
        let warning: LowStockWarning = try runtime.call2("""
            (function (rows, settings) {
              const low = (rows || []).filter(
                (s) => s && KhaytOrderDeduction.isLowStock(s, settings));
              return KhaytLowStockAlert.wouldWarn({ settings, low });
            })(ARG0, ARG1)
            """,
            [.array(spools), .object(ruleSettings(settings))], as: LowStockWarning.self)
        return warning.send ? warning : nil
    }

    public struct LowStockWarning: Decodable, Sendable, Equatable {
        public let send: Bool
        public let message: String
        public let chatId: String
        /// Sealed, as it sits in the book. Open it before sending.
        public let botToken: String
    }

    // MARK: - Email

    /// One move a shop can ask to have emailed.
    public struct EmailTrigger: Decodable, Sendable, Identifiable, Equatable {
        /// The status value `wouldSend` matches — `completed`, `quote`, …
        public let key: String
        /// English, from the module. A host that can translate should.
        public let label: String
        public var id: String { key }
    }

    /// The moves a shop can ask to have emailed.
    ///
    /// Asked rather than listed in Swift: this was a literal in
    /// `renderer/settings.js` and a lookup in `order-email.js`, and a key in
    /// one and not the other is a trigger a shop can switch on that never
    /// fires. Two apps drawing the same checkboxes must draw the same ones.
    public func emailTriggers() throws -> [EmailTrigger] {
        try runtime.call2("KhaytOrderEmail.TRIGGERS", [], as: [EmailTrigger].self)
    }

    /// Every provider a shop may be configured with, `none` included.
    public func emailProviders() throws -> [String] {
        try runtime.call2("KhaytOrderEmail.PROVIDERS", [], as: [String].self)
    }

    /// The provider a shop has chosen, falling back the way the rule does.
    public func aiProviderOf(settings: [String: JSONValue]) throws -> AiProvider {
        try runtime.call2("""
            (function (s) {
              var p = KhaytAiProviders.providerOf(s || {});
              return { id: p.id, label: p.label, defaultModel: p.defaultModel,
                       keysAt: p.keysAt, needsBaseUrl: !!p.needsBaseUrl };
            })(ARG0)
            """,
            [.object(settings)], as: AiProvider.self)
    }

    /// Check an address before a key is allowed to travel to it.
    ///
    /// Returns nil when it is acceptable, or the reason to put on screen. A
    /// shop's own endpoint is the point of the compatible provider; plain http
    /// to a public host is not, because the key rides in a header.
    public func aiAddressProblem(_ raw: String) throws -> String? {
        try runtime.call2("""
            (function (a) {
              if (!String(a || '').trim()) return null;   // blank means the vendor's own
              try { KhaytBaseUrl.validateBaseUrl(a, { what: 'address', secret: 'API key' }); return null; }
              catch (e) { return e.message; }
            })(ARG0)
            """,
            [.string(raw)], as: String?.self)
    }

    // MARK: - What is likely to go wrong with this print

    /// `analyzeTriangles`, for the parity test and nothing else.
    ///
    /// The app never calls this: passing triangles into JavaScriptCore is the
    /// thing `Mesh.Overhangs` exists to avoid. It is exposed so
    /// `PrintRiskParityTests` can run both implementations on the same input
    /// and fail when the transcription drifts.
    public func analyzeTriangles(_ triangles: JSONValue,
                                 layerHeight: Double = 0.2) throws -> [String: JSONValue] {
        try runtime.call2("""
            (function (a) {
              var r = KhaytPrintRisk.analyzeTriangles(a.tris, { layerHeight: a.layerHeight });
              // `histogram` is a Float64Array, and a typed array does not
              // serialise as an array — it crosses as {"0":…,"1":…} and reads
              // as having no buckets at all.
              return Object.assign({}, r, { histogram: Array.prototype.slice.call(r.histogram) });
            })(ARG0)
            """,
            [.object(["tris": triangles, "layerHeight": .number(layerHeight)])],
            as: [String: JSONValue].self)
    }

    /// One finding, as `lib/print-risk.js` reports it.
    ///
    /// Every field but `id` and `severity` is optional because a finding
    /// carries ITS OWN measurement and no two carry the same one — an overhang
    /// reports a fraction and an angle, a thin wall reports millimetres and a
    /// nozzle bore, a model too big for the plate reports two boxes. That is
    /// the module's discipline, not an accident: a warning the shop cannot
    /// check is a warning it has to either trust or ignore.
    public struct PrintRisk: Decodable, Sendable, Equatable {
        public let id: String
        /// `info`, `warn` or `crit`.
        public let severity: String
        /// Fraction of total surface area, for `overhang` and `bridge`.
        public let fraction: Double?
        public let areaMm2: Double?
        public let thresholdDeg: Double?
        public let meanThicknessMm: Double?
        public let nozzleDiameter: Double?
        /// Mean wall thickness in multiples of the nozzle bore.
        public let bores: Double?
        public let tooTall: Bool?
    }

    /// One line of the report, as a key and its numbers.
    ///
    /// Structured rather than a finished sentence, the same way every other
    /// note in Khayt is: the caller renders it through the shop's own language,
    /// and a test asserting on English would prove nothing about what an Arabic
    /// shop was told.
    public struct RiskLine: Decodable, Sendable, Equatable {
        public let key: String
        public let vars: [String: JSONValue]?
        /// Worth saying firmly — a part that does not fit, a wall that cannot
        /// be laid down.
        public let strong: Bool?
    }

    public struct PrintRiskReport: Decodable, Sendable, Equatable {
        public let risks: [PrintRisk]
        /// The worst severity present, or nil when there is nothing to say.
        public let worst: String?
        public let supportThresholdDeg: Double
        /// The same findings as sentences to render, from `lib/intake-view.js`.
        /// Empty when there is nothing to report; it carries its own heading
        /// when there is.
        public let note: [RiskLine]
    }

    /// WHEN the mesh gets walked: `demand` or `import`.
    ///
    /// Read through the shared rule rather than off the dictionary, because the
    /// defaulting is the part worth getting the same in both apps: anything
    /// unrecognised has to read as `demand`, so a value synced down from a
    /// build that spells it differently cannot silently add an hour to an
    /// import.
    public func riskWhen(settings: [String: JSONValue]) throws -> String {
        try runtime.call2("KhaytPrintRisk.riskWhen(ARG0)", [.object(ruleSettings(settings))], as: String.self)
    }

    /// Judge a model from the summary `Mesh.Overhangs` produced.
    ///
    /// The thresholds live in the shared rule and nowhere else. This app counts
    /// the triangles itself — it has to, they are in the millions — but it does
    /// not get to decide what counts as too much overhang, because that is the
    /// number the two apps would come to disagree about.
    ///
    /// `analysis` is `Mesh.Overhangs.analysis()` verbatim.
    public func assessModel(analysis: [String: JSONValue],
                            nozzleDiameter: Double? = nil,
                            supportThresholdDeg: Double? = nil,
                            bed: (x: Double, y: Double, z: Double)? = nil,
                            bbox: (x: Double, y: Double, z: Double)? = nil)
        throws -> PrintRiskReport {
        let input = Self.assessInput(analysis: analysis, nozzleDiameter: nozzleDiameter,
                                     supportThresholdDeg: supportThresholdDeg, bed: bed, bbox: bbox)
        return try runtime.call2("""
            (function (input) {
              var r = KhaytPrintRisk.assessModel(input);
              // The SAME findings turned into lines by the same rule the other
              // app's quote screen uses. `riskNote` wants them under `risk`.
              return Object.assign({}, r, { note: KhaytIntakeView.riskNote({ risk: r }) });
            })(ARG0)
            """,
            [.object(input)], as: PrintRiskReport.self)
    }

    /// One model for `assessModels`: what `assessModel` takes per model.
    public struct RiskInput: Sendable {
        public let analysis: [String: JSONValue]
        public let bbox: (x: Double, y: Double, z: Double)?
        public init(analysis: [String: JSONValue], bbox: (x: Double, y: Double, z: Double)?) {
            self.analysis = analysis
            self.bbox = bbox
        }
    }

    /// `assessModel` for a whole library in ONE crossing, against one nozzle:
    /// the same report per model, nil wherever the one-model call would have
    /// thrown.
    ///
    /// The input is built by the same function, each report is turned into
    /// text by the same `JSON.stringify` and decoded by the same decoder, and a
    /// model whose input JSON cannot carry (an infinite box) is skipped, as the
    /// one-model call fails to encode it. `EngineBatchParityTests` compares
    /// the two over a varied library.
    public func assessModels(_ models: [RiskInput], nozzleDiameter: Double? = nil)
        throws -> [PrintRiskReport?] {
        var out = [PrintRiskReport?](repeating: nil, count: models.count)
        var sent: [JSONValue] = []
        var at: [Int] = []
        for (i, model) in models.enumerated() {
            let input = JSONValue.object(Self.assessInput(analysis: model.analysis,
                                                         nozzleDiameter: nozzleDiameter,
                                                         supportThresholdDeg: nil, bed: nil,
                                                         bbox: model.bbox))
            guard Self.writable(input) else { continue }
            sent.append(input)
            at.append(i)
        }
        guard !sent.isEmpty else { return out }
        let texts = try runtime.call2("""
            (function (inputs) {
              return inputs.map(function (input) {
                try {
                  var r = KhaytPrintRisk.assessModel(input);
                  return JSON.stringify(
                    Object.assign({}, r, { note: KhaytIntakeView.riskNote({ risk: r }) }));
                } catch (err) { return null; }
              });
            })(ARG0)
            """,
            [.array(sent)], as: [String?].self)
        for (k, text) in texts.enumerated() where k < at.count {
            guard let text, let data = text.data(using: .utf8) else { continue }
            out[at[k]] = try? JSONValue.decode(PrintRiskReport.self, from: data)
        }
        return out
    }

    /// False when JSON cannot carry `value` — a NaN or an infinity anywhere in
    /// it — which is when a one-model call fails before it reaches the rule.
    static func writable(_ value: JSONValue) -> Bool {
        switch value {
        case .number(let d): return d.isFinite
        case .array(let a): return a.allSatisfy(writable)
        case .object(let o): return o.values.allSatisfy(writable)
        case .string, .bool, .null: return true
        }
    }

    static func assessInput(analysis: [String: JSONValue], nozzleDiameter: Double?,
                            supportThresholdDeg: Double?,
                            bed: (x: Double, y: Double, z: Double)?,
                            bbox: (x: Double, y: Double, z: Double)?) -> [String: JSONValue] {
        var input: [String: JSONValue] = ["analysis": .object(analysis)]
        if let n = nozzleDiameter, n > 0 { input["nozzleDiameter"] = .number(n) }
        if let d = supportThresholdDeg, d > 0 { input["supportThresholdDeg"] = .number(d) }
        if let b = bed, b.x > 0, b.y > 0 {
            input["bed"] = .object(["x": .number(b.x), "y": .number(b.y), "z": .number(b.z)])
        }
        // The box comes from the MEASUREMENT, not from the overhang pass — the
        // accumulator tracks which way surfaces face and never the extent.
        // Without it the "does it fit the plate" check has nothing to compare
        // and silently reports nothing, which reads as "it fits".
        if let g = bbox {
            input["geometry"] = .object([
                "bbox": .object(["x": .number(g.x), "y": .number(g.y), "z": .number(g.z)]),
                "volumeMm3": analysis["volumeMm3"] ?? .number(0),
                "areaMm2": analysis["totalAreaMm2"] ?? .number(0),
            ])
        }
        return input
    }

    // MARK: - Finding a filament somebody else wrote down

    /// One filament from the catalogue, with the colours that matched.
    public struct FilamentHit: Decodable, Sendable, Hashable, Identifiable {
        public var id: String { "\(brand)|\(name)" }
        public let brand: String
        public let name: String
        public let material: String
        public let colours: [Colour]
        /// Words in the query that matched nothing, so the screen can say which
        /// rather than presenting a near-miss as an answer.
        public let unmatched: [String]

        public struct Colour: Decodable, Sendable, Hashable, Identifiable {
            public var id: String { name }
            public let name: String
            /// `#RRGGBB`, or empty where the catalogue has none.
            public let hex: String
            /// The full-spool weights this colour is sold in, grams.
            public let weights: [Double]
            /// The spool with no filament on it. The figure a scale reading is
            /// useless without, and the one thing here Khayt cannot get any
            /// other way.
            public let emptySpoolWeight: Double?
            public let diameter: Double?
        }
    }

    /// Search the bundled catalogue.
    ///
    /// THE CATALOGUE IS LOADED ONCE AND KEPT. It is 0.9 MB of JSON and a
    /// search runs on every keystroke; parsing it per call would be a fifth of
    /// a second of work repeated for no reason. It is immutable data read from
    /// the app bundle, so there is nothing to invalidate.
    public func filamentSearch(_ query: String, limit: Int = 12) throws -> [FilamentHit] {
        try requireCatalog()
        return try runtime.call2("""
            (function (a) {
              var C = KhaytFilamentCatalog;
              return C.search(globalThis.__khaytFilamentCatalog, a.q, { limit: a.limit })
                .map(function (r) {
                  var f = r.filament;
                  return {
                    brand: String(f.b || ''), name: String(f.n || ''),
                    material: String(f.m || ''),
                    unmatched: r.unmatched || [],
                    // Every colour, not only the ones that matched: a shop that
                    // found the filament by brand still has to pick one, and
                    // the matched ones are already first in the list.
                    colours: C.coloursOf(f).map(function (c) {
                      return {
                        name: c.name, hex: c.hex,
                        weights: c.weights || [],
                        emptySpoolWeight: c.emptySpoolWeight,
                        diameter: c.diameter,
                      };
                    }),
                  };
                });
            })(ARG0)
            """,
            [.object(["q": .string(query), "limit": .number(Double(limit))])],
            as: [FilamentHit].self)
    }

    /// The spool fields the catalogue can speak for — and only those.
    ///
    /// The caller merges this over a draft. A shop's own cost, what the roll
    /// weighs today and when it was opened are facts the catalogue does not
    /// know, and `toSpool` is written not to invent them.
    public func filamentAsSpool(brand: String, name: String, colour: String,
                                weight: Double?) throws -> [String: JSONValue] {
        try requireCatalog()
        return try runtime.call2("""
            (function (a) {
              var C = KhaytFilamentCatalog;
              var cat = globalThis.__khaytFilamentCatalog;
              var f = (cat.filaments || []).find(function (x) {
                return x && x.b === a.brand && x.n === a.name;
              });
              if (!f) return {};
              var col = C.coloursOf(f).find(function (c) { return c.name === a.colour; });
              return C.toSpool(f, col || null, a.weight || 0);
            })(ARG0)
            """,
            [.object(["brand": .string(brand), "name": .string(name),
                      "colour": .string(colour),
                      "weight": .number(weight ?? 0)])],
            as: [String: JSONValue].self)
    }

    /// How old the bundled snapshot is, in days.
    ///
    /// Shown rather than hidden: a catalogue that quietly ages looks like a
    /// catalogue missing the filament a shop has just bought.
    public func filamentCatalogAge(now: Date = Date()) throws -> Double? {
        try requireCatalog()
        return try runtime.call2("""
            KhaytFilamentCatalog.ageInDays(globalThis.__khaytFilamentCatalog, ARG0)
            """, [.number(now.timeIntervalSince1970 * 1000)], as: Double?.self)
    }

    /// Hand the engine the catalogue to search.
    ///
    /// THE RESOURCE IS THE APP'S, NOT THIS LAYER'S. `filament-catalog.json`
    /// lives in the KhaytApp target beside the sample book, and finding it is
    /// `AppResources`' job — this tried to do it here and worked in the app but
    /// not under test, where `Bundle.main` is the xctest runner. Taking the
    /// text instead puts the lookup in the layer that owns the file and leaves
    /// this one with the rule.
    ///
    /// Idempotent: the first call parses 0.9 MB, the rest return immediately.
    public func useFilamentCatalog(_ json: String) throws {
        guard !filamentCatalogLoaded else { return }
        // An IIFE, not two statements: `call2` evaluates an EXPRESSION, so a
        // semicolon at the top level is a syntax error rather than a sequence.
        _ = try runtime.call2("""
            (function (j) {
              globalThis.__khaytFilamentCatalog = JSON.parse(j);
              return true;
            })(ARG0)
            """, [.string(json)], as: Bool.self)
        filamentCatalogLoaded = true
    }

    private func requireCatalog() throws {
        guard filamentCatalogLoaded else {
            throw KhaytJSError.moduleMissing("filament-catalog.json (call useFilamentCatalog first)")
        }
    }

    // MARK: - Whether an invoice has been reported to ZATCA

    /// Phase 2 reporting state, per invoice and in total.
    ///
    /// `lib/zatca-submit.js`. The Mac app already draws the Phase 1 QR; what it
    /// could not say was whether an invoice it had handed a customer had
    /// actually been REPORTED to the tax authority. A Saudi shop running on
    /// this app could not see its own compliance state at all.
    ///
    /// THIS DOES NOT SUBMIT. Signing the document needs Node crypto
    /// (`lib/zatca-crypto.js`, `lib/zatca-asn1.js`), so submission stays in the
    /// Electron app. Reporting a number a shop cannot act on would be worse
    /// than saying nothing, so the unreported count is deliberately paired with
    /// the fact that Phase 2 is configured at all — with it switched off,
    /// nothing here is a problem.
    public struct ZatcaReporting: Decodable, Sendable, Hashable {
        /// Phase 2 switched on AND a certificate stored. With this false every
        /// invoice below is `notConfigured` and none of them is overdue.
        public let configured: Bool
        public let invoices: [Invoice]
        /// Eligible, configured, and not accepted. The figure a shop acts on.
        public let unreported: Int

        public struct Invoice: Decodable, Sendable, Hashable, Identifiable {
            public let id: String
            /// Completed or delivered, and not voided. A job still on the bench
            /// is not late to be reported.
            public let eligible: Bool
            /// `accepted`, `rejected`, `error`, `pending`, or `notConfigured`.
            public let status: String
            /// The invoice counter value the authority requires to be unbroken.
            public let icv: Double?
            /// When it was last attempted, epoch milliseconds.
            public let at: Double?
            public let message: String
        }
    }

    /// Native since the port — `KhaytCore.ZatcaSubmit`.
    public func zatcaReporting(settings: [String: JSONValue],
                               orders: [JSONValue]) throws -> ZatcaReporting {
        let ready = ZatcaSubmit.phase2Ready(settings: settings)
        var invoices: [ZatcaReporting.Invoice] = []
        var owed = 0
        for order in orders {
            guard JSSemantics.truthy(order), case .object(let o) = order else { continue }
            let eligible = ZatcaSubmit.eligible(order)
            var sub: [String: JSONValue] = [:]
            if case .object(let fields)? = o["zatcaSubmission"] { sub = fields }
            let status: String
            if !ready { status = "notConfigured" }
            else if let s = sub["status"], JSSemantics.truthy(s) { status = JSSemantics.text(s) }
            else { status = "pending" }
            if ready && eligible && status != "accepted" { owed += 1 }
            let when = JSSemantics.truthy(sub["at"]) ? JSDate.parse(JSSemantics.text(sub["at"])) : nil
            let icv = JSSemantics.number(sub["icv"])
            invoices.append(ZatcaReporting.Invoice(
                id: JSSemantics.text(o["id"]),
                eligible: eligible,
                status: status,
                icv: icv > 0 ? icv : nil,
                at: (when?.isFinite ?? false) ? when : nil,
                message: JSSemantics.truthy(sub["message"]) ? JSSemantics.text(sub["message"]) : ""))
        }
        return ZatcaReporting(configured: ready, invoices: invoices, unreported: owed)
    }

    // MARK: - What a print has been printed with, and printed as

    /// The settings a print file is known to work at.
    ///
    /// `lib/print-setups.js`. A file already counted how many times it printed
    /// and how many times it failed, but not WITH WHAT — so a shop reprinting a
    /// bracket six months later knew it worked once and had no idea on which
    /// machine, in which material, at which layer height, which is the same as
    /// not knowing.
    ///
    /// The human line is NOT taken from the module. `describeSetup` composes an
    /// English sentence — "0.2mm layers · PLA on Prusa MK4" — and this app is
    /// read in Arabic too. The fields cross instead and the line is built from
    /// them here against the locale. The STATUS does not: that is a rule, and a
    /// second implementation of when a setup counts as known-good is a second
    /// answer to what to reach for.
    public struct PrintSetups: Decodable, Sendable, Hashable {
        public let setups: [Setup]
        /// Which one to reach for, or nil when nothing has worked yet. Nil is
        /// an answer: with every setup failing, "change something" is right and
        /// "try the least broken one again" wastes a spool and a night.
        public let recommendedId: String?
        public let total: Int
        public let knownGood: Int
        public let needsTest: Int
        public let failed: Int
        /// Prints and failures summed across every setup.
        public let prints: Int
        public let failures: Int

        public struct Setup: Decodable, Sendable, Hashable, Identifiable {
            public let id: String
            public let name: String
            /// `known-good`, `needs-test` or `failed`, as the rule names them —
            /// including the shop's own override where they gave one.
            public let status: String
            public let ok: Int
            public let failed: Int
            public let machineId: String?
            public let machineName: String?
            public let material: String?
            public let colour: String?
            public let layerHeightMm: Double?
            public let nozzleMm: Double?
            public let notes: String?
        }
    }

    public func printSetups(_ file: JSONValue) throws -> PrintSetups {
        try runtime.call2("""
            (function (rec) {
              var S = KhaytPrintSetups;
              var list = (rec && Array.isArray(rec.setups)) ? rec.setups : [];
              var best = S.recommendSetup(list);
              var sum = S.summarize(list);
              var txt = function (v) { return v == null || v === '' ? null : String(v); };
              var n = function (v) { return v > 0 ? Number(v) : null; };
              return {
                setups: list.filter(Boolean).map(function (s) {
                  return {
                    id: String(s.id == null ? '' : s.id),
                    name: String(s.name == null ? '' : s.name),
                    status: String(S.statusOf(s)),
                    ok: Math.max(0, Math.trunc(Number(s.ok) || 0)),
                    failed: Math.max(0, Math.trunc(Number(s.failed) || 0)),
                    machineId: txt(s.machineId), machineName: txt(s.machineName),
                    material: txt(s.material), colour: txt(s.colour),
                    layerHeightMm: n(s.layerHeightMm), nozzleMm: n(s.nozzleMm),
                    notes: txt(s.notes),
                  };
                }),
                recommendedId: best ? String(best.id) : null,
                total: sum.total, knownGood: sum.knownGood,
                needsTest: sum.needsTest, failed: sum.failed,
                prints: sum.prints, failures: sum.failures,
              };
            })(ARG0)
            """, [file], as: PrintSetups.self)
    }

    /// What the file a part was printed from actually says it weighs and takes.
    ///
    /// `lib/part-from-print-file.js`. A part created by the calculator keeps
    /// whatever was typed into it; the library record beside it holds what the
    /// slicer measured, and the two were never compared. A shop repeating a job
    /// off a hand-typed weight is wrong about the price of every repeat.
    ///
    /// NO THRESHOLD IS APPLIED HERE. Both figures cross and the screen shows
    /// them side by side, the way the estimator and the risk module do — a
    /// tolerance invented in Swift would be a rule nobody wrote down, and the
    /// reader can see 40 against 52 perfectly well.
    ///
    /// `describe` is not used: it composes an English sentence, and this app is
    /// read in Arabic. The provenance crosses as the rule's own words —
    /// `slicer` or `setup` — and the line is built against the locale.
    public struct PartFromFile: Decodable, Sendable, Hashable {
        /// What the slicer measured, where it measured anything.
        public let printWeight: Double?
        /// HOURS. `parsed` keeps minutes and a part keeps hours; the rule does
        /// that conversion once, next to the field it feeds, because being
        /// wrong by sixty would not look like an error — it would look like a
        /// very fast printer.
        public let printTime: Double?
        public let material: String?
        public let layerHeight: Double?
        public let colour: String?
        /// Where each figure came from: `slicer` or `setup`, keyed by field.
        public let from: [String: String]
        /// Fields the file could not answer for. Named because a silent partial
        /// fill leaves zeros that look typed.
        public let missing: [String]
        /// The setup the figures were taken from, when one was used.
        public let setupName: String?
        /// Above 0: this many files, so weight and time are not known (`SeveralFiles`).
        public let files: Int
    }

    public func partFromFile(_ record: JSONValue, setupId: String? = nil) throws -> PartFromFile {
        try runtime.call2("""
            (function (a) {
              var p = KhaytPartFromPrintFile.partPatch(a.rec, a.setupId) || {};
              var f = p.fields || {};
              var n = function (v) { return v > 0 ? Number(v) : null; };
              var t = function (v) { return v == null || v === '' ? null : String(v); };
              return {
                printWeight: n(f.printWeight), printTime: n(f.printTime),
                material: t(f.material), layerHeight: n(f.layerHeight),
                colour: t(f.colour),
                from: p.from || {},
                missing: Array.isArray(p.missing) ? p.missing : [],
                setupName: p.setup && p.setup.name ? String(p.setup.name) : null,
                files: p.files > 0 ? Number(p.files) : 0,
              };
            })(ARG0)
            """,
            [.object(["rec": record,
                      "setupId": setupId.map { JSONValue.string($0) } ?? .null])],
            as: PartFromFile.self)
    }

    /// The whole patch, as fields to write onto a part record.
    ///
    /// `partFromFile` above returns only what the part SHEET shows, so it drops
    /// `printFileId`, `setupId` and `fileRef`. Those three are the join —
    /// `lib/order-file-link.js` opens by explaining that an order carried a
    /// free-text `fileRef`, "a filename somebody typed", so nothing joined up —
    /// and a caller writing a new part needs them on the record.
    public struct PartFields: Decodable, Sendable {
        /// Every field the rule filled, ready to merge onto a part.
        public let fields: [String: JSONValue]
        /// What the file could not answer for, so a caller can say so rather
        /// than leave zeros that look typed.
        public let missing: [String]
        public let setupName: String?
        /// Above 0: this many files, so weight and time are not known (`SeveralFiles`).
        public let files: Int
    }

    public func partFieldsFromFile(_ record: JSONValue, setupId: String? = nil) throws -> PartFields {
        try runtime.call2("""
            (function (a) {
              var p = KhaytPartFromPrintFile.partPatch(a.rec, a.setupId) || {};
              return {
                fields: p.fields || {},
                missing: Array.isArray(p.missing) ? p.missing : [],
                setupName: p.setup && p.setup.name ? String(p.setup.name) : null,
                files: p.files > 0 ? Number(p.files) : 0,
              };
            })(ARG0)
            """,
            [.object(["rec": record,
                      "setupId": setupId.map { JSONValue.string($0) } ?? .null])],
            as: PartFields.self)
    }

    /// The alternatives a print exists as — big, small, coloured.
    ///
    /// `lib/print-versions.js`. A version is not a part and not a group member:
    /// parts print TOGETHER, group members are kept WITH each other, and
    /// versions print INSTEAD OF each other. What makes one worth modelling is
    /// that it has its own time and weight, so a shop quoting from the wrong
    /// one is wrong about the price.
    public struct PrintVersions: Decodable, Sendable, Hashable {
        /// Always at least one for a file that has any geometry: a print always
        /// HAS a version, it just usually has exactly one. `many` is what a
        /// card should key an offer of choice off, not `versions.count > 0`.
        public let versions: [Version]
        public let activeId: String?
        public let many: Bool

        public struct Version: Decodable, Sendable, Hashable, Identifiable {
            public let id: String
            public let name: String
            /// True for the stand-in a record with no versions list reports for
            /// itself, so a screen can tell "one real version" from "this file,
            /// which has never been given versions".
            public let implicit: Bool
            public let grams: Double?
            public let hours: Double?
        }
    }

    public func printVersions(_ file: JSONValue) throws -> PrintVersions {
        try runtime.call2("""
            (function (rec) {
              var V = KhaytPrintVersions;
              var all = V.versionsOf(rec) || [];
              var active = V.activeVersion(rec);
              var n = function (v) { return v > 0 ? Number(v) : null; };
              return {
                versions: all.map(function (v) {
                  var p = v.parsed || {};
                  return {
                    id: String(v.id == null ? '' : v.id),
                    name: String(v.name == null ? '' : v.name),
                    implicit: !!v.implicit,
                    grams: n(p.grams != null ? p.grams : p.weight),
                    hours: n(p.hours != null ? p.hours : p.printTime),
                  };
                }),
                activeId: active ? String(active.id) : null,
                many: !!V.hasVersions(rec),
              };
            })(ARG0)
            """, [file], as: PrintVersions.self)
    }

    // MARK: - The other shelf

    /// A consumable that is low, or forecast to run out inside the lead time.
    ///
    /// `lib/consumable-reorder.js`. Deliberately NOT the spool `Runway` type:
    /// every quantity here is in the item's own unit, and there is no grams
    /// figure at all. Naming one grams is how "4 boxes" becomes "4 g" on a
    /// supplier's order form.
    /// One shelf of consumables, as `lib/consumable-categories.js` groups them.
    public struct ConsumableCategory: Decodable, Sendable, Hashable, Identifiable {
        /// The folded spelling — lower-cased, single-spaced — or the
        /// uncategorised sentinel. This is what `filterByCategory` is asked
        /// with, never the label.
        public let key: String
        /// The spelling the shop actually typed, for drawing.
        public let label: String
        public let count: Int
        public var id: String { key }
    }

    public struct ConsumableNeed: Decodable, Sendable, Hashable, Identifiable {
        public let id: String
        public let label: String
        /// The shop's own unit — boxes, litres, each. Never assumed.
        public let unit: String
        public let stock: Double
        public let minStock: Double?
        /// Used per day over the trailing window, 0 when nothing has consumed it.
        public let perDay: Double
        /// Days of cover left.
        ///
        /// NIL WHEN THERE IS NO FORECAST, and that is a crossing detail rather
        /// than a choice: the rule returns `Infinity` for an item with stock and
        /// no measurable rate, `Infinity` is not representable in JSON, and it
        /// arrives here as null. Nil therefore means "nothing is consuming
        /// this", which is a different thing from zero days left — an empty
        /// shelf reports 0 and must sort above, not below, a full one.
        public let daysLeft: Double?
        public let low: Bool
        /// How much to buy, in `unit`. Zero when the rule will not commit to a
        /// figure — no rate and no minimum is not a number, and inventing one
        /// puts a guess on a purchase order.
        public let suggestQty: Double
    }

    /// The consumables worth ordering, most urgent first.
    ///
    /// `orders` is the whole print log: the rule works out for itself which
    /// jobs consumed what, across three unrelated deduction paths, and doing
    /// any of that filtering here would move the decision into Swift.
    public func consumableNeeds(consumables: [JSONValue], orders: [JSONValue],
                                now: Date, windowDays: Double = 30,
                                leadDays: Double = 14) throws -> [ConsumableNeed] {
        try runtime.call2("""
            (function (a) {
              return KhaytConsumableReorder.consumableSuggestions(a.consumables, a.orders, {
                now: a.now, windowDays: a.windowDays, leadDays: a.leadDays,
              }).map(function (s) {
                return {
                  id: String(s.id == null ? '' : s.id),
                  label: String(s.label == null ? '' : s.label),
                  unit: String(s.unit == null ? '' : s.unit),
                  stock: Number(s.stock || 0),
                  minStock: s.minStock == null ? null : Number(s.minStock),
                  perDay: Number(s.perDay || 0),
                  // Infinity does not survive JSON; send null for "no forecast"
                  // rather than letting it arrive as one silently.
                  daysLeft: isFinite(s.daysLeft) ? Number(s.daysLeft) : null,
                  low: !!s.low,
                  suggestQty: Number(s.suggestQty || 0),
                };
              });
            })(ARG0)
            """,
            [.object([
                "consumables": .array(consumables), "orders": .array(orders),
                "now": .number(now.timeIntervalSince1970 * 1000),
                "windowDays": .number(windowDays), "leadDays": .number(leadDays),
            ])],
            as: [ConsumableNeed].self)
    }

    /// Whether a spool has gone damp, and how far past its interval it is.
    ///
    /// `lib/filament-dryness.js`. The intervals are per material and per
    /// storage — a nylon on an open shelf is a day, the same nylon in a sealed
    /// box with desiccant is twenty — and they are community rules of thumb
    /// rather than a spec, which is why the screen phrases them as a nudge.
    ///
    /// `state` is `good`, `due`, `overdue` or **`unknown`**, and the last one
    /// is most of a real shelf: a spool nobody has recorded drying has an
    /// unknown state, not an overdue one. A shelf that accused every old spool
    /// of being wet on the day this shipped would be ignored by the end of the
    /// week.
    public struct Dryness: Decodable, Sendable {
        public init(state: String, daysSince: Double?, intervalDays: Double, pct: Double) {
            self.state = state; self.daysSince = daysSince
            self.intervalDays = intervalDays; self.pct = pct
        }
        public let state: String
        public let daysSince: Double?
        public let intervalDays: Double
        public let pct: Double
    }

    public func dryness(spools: [JSONValue], now: Date) throws -> [String: Dryness] {
        // Keyed by `String(s.id)` for a spool whose `id` is not null — the
        // loop's own guard, kept because a spool with no id would otherwise
        // key the map under "undefined" and collapse every such row into one.
        var out: [String: Dryness] = [:]
        for row in spools {
            guard case .object(let s) = row, let id = s["id"], id != .null else { continue }
            let status = FilamentDryness.status(of: row,
                                                now: now.timeIntervalSince1970 * 1000)
            out[JSSemantics.text(id)] = Dryness(state: status.state,
                                                daysSince: status.daysSince,
                                                intervalDays: status.intervalDays,
                                                pct: status.pct)
        }
        return out
    }

    /// A printable sheet of QR labels, in Swift — `Labels`.
    ///
    /// Byte-for-byte the sheet `lib/labels.js` built, so a rack labelled half
    /// from each app still fits one holder. Each entry is
    /// `{title, lines[], sub?, qr}` and `qr` is a data URL the CALLER makes —
    /// drawing a QR code is a platform job, and the rule is shared with a
    /// renderer that has its own way of doing it.
    public func labelSheet(_ labels: [JSONValue], heading: String) throws -> String {
        Labels.sheet(labels, heading: heading)
    }

    /// When the queue will actually finish, and what will be late because of it.
    ///
    /// `lib/schedule.js`. Jobs run sequentially per machine; the cumulative
    /// print hours turn into calendar days at the shop's own daily rate, giving
    /// each job a ready date — and a job whose ready date falls after its due
    /// date is one somebody can still do something about.
    ///
    /// This is NOT the "late" the dashboard already shows. That one means
    /// ALREADY past due, which is news that arrives too late to act on. This
    /// one is a projection, and a shop told on Tuesday that Friday's job will
    /// not make it can move it, split it, or ring the customer.
    ///
    /// `startDate` is passed in rather than read from a clock inside the module
    /// so a projection is reproducible and testable to the day.
    public struct Timeline: Decodable, Sendable {
        public struct Job: Decodable, Sendable {
            public init(id: String, project: String, status: String, hours: Double,
                        etaDate: String, dueDate: String, late: Bool) {
                self.id = id; self.project = project; self.status = status
                self.hours = hours; self.etaDate = etaDate
                self.dueDate = dueDate; self.late = late
            }
            public let id: String
            public let project: String
            public let status: String
            public let hours: Double
            /// `YYYY-MM-DD`, the day this job finishes at the shop's rate.
            public let etaDate: String
            public let dueDate: String
            public let late: Bool
        }
        public struct Machine: Decodable, Sendable {
            public init(machineId: String, unassigned: Bool, jobs: [Job], totalHours: Double,
                        days: Int, readyDate: String, lateCount: Int) {
                self.machineId = machineId; self.unassigned = unassigned; self.jobs = jobs
                self.totalHours = totalHours; self.days = days
                self.readyDate = readyDate; self.lateCount = lateCount
            }
            public let machineId: String
            public let unassigned: Bool
            public let jobs: [Job]
            public let totalHours: Double
            public let days: Int
            public let readyDate: String
            public let lateCount: Int
        }
        public init(machines: [Machine], dailyHours: Double) {
            self.machines = machines; self.dailyHours = dailyHours
        }
        public let machines: [Machine]
        public let dailyHours: Double
    }

    /// The shop's average working hours per CALENDAR day.
    ///
    /// Weekly hours over seven, not over the days it opens: a job printing
    /// through a weekend still takes those days off the calendar, and a
    /// delivery date is a calendar date. Eight when the shop has not said.
    public func dailyWorkingHours(settings: [String: JSONValue]) throws -> Double {
        WorkingWeek.dailyWorkingHours(settings: .object(settings))
    }

    public func timeline(jobs: [JSONValue], dailyHours: Double,
                         startDate: String) throws -> Timeline {
        let t = Schedule.compute(jobs: jobs, dailyHours: dailyHours, startDate: startDate)
        // `Timeline.Job` carries no `startDay`: the decode never read one, so
        // the screen has never had it and adding it here would be a field
        // nothing draws.
        return Timeline(machines: t.machines.map { m in
            Timeline.Machine(machineId: m.machineId, unassigned: m.unassigned,
                             jobs: m.jobs.map {
                                 Timeline.Job(id: $0.id, project: $0.project,
                                              status: $0.status, hours: $0.hours,
                                              etaDate: $0.etaDate, dueDate: $0.dueDate,
                                              late: $0.late) },
                             totalHours: m.totalHours, days: m.days,
                             readyDate: m.readyDate, lateCount: m.lateCount)
        }, dailyHours: t.dailyHours)
    }

    public func lowStock(_ spools: [JSONValue],
                         settings: [String: JSONValue]) throws -> [String: Bool] {
        try runtime.call2("""
            (function (rows, settings) {
              const out = {};
              for (const s of rows || []) {
                if (s && s.id != null) out[String(s.id)] = !!KhaytOrderDeduction.isLowStock(s, settings);
              }
              return out;
            })(ARG0, ARG1)
            """, [.array(spools), .object(ruleSettings(settings))], as: [String: Bool].self)
    }

    // MARK: - Will it fit

    /// The best a shop can do with the machines it owns.
    ///
    /// `lib/print-fit.js`. Not a Swift comparison of six numbers, because the
    /// tolerance, the height rule and whether turning it a quarter turn helps
    /// are all decisions — and the converter answers the same question from the
    /// same module, so a model this screen calls too big cannot be one the
    /// conversion report waves through.
    public struct Fit: Decodable, Sendable {
        /// `fits`, `rotate` or `none`.
        public let verdict: String
        public let machine: JSONValue?
        /// How many machines had a bed recorded to try. Zero means nothing is
        /// known, which is NOT the same as nothing fitting.
        public let checked: Int
    }

    /// Native since the port — `KhaytCore.PrintFit`.
    public func bestFit(_ bounds: (x: Double, y: Double, z: Double),
                        among machines: [JSONValue]) throws -> Fit {
        Self.fit(bounds, among: machines)
    }

    /// The same answer without a hop onto the engine — see `standing`.
    public nonisolated static func fit(_ bounds: (x: Double, y: Double, z: Double),
                                       among machines: [JSONValue]) -> Fit {
        let best = PrintFit.bestFit(
            bounds: .object(["x": .number(bounds.x), "y": .number(bounds.y),
                             "z": .number(bounds.z)]),
            machines: machines)
        // The rule answers with an INDEX — the caller already has the list, and
        // a copy across the bridge would be a second one. The machine itself is
        // put back here so the shape this hands out has not moved.
        return Fit(verdict: best.verdict.rawValue,
                   machine: best.machineIndex.map { machines[$0] },
                   checked: best.checked)
    }

    // MARK: - Gift cards

    /// What every card is today — `active`, `used` or `expired` — keyed by id.
    ///
    /// `lib/gift-card.js`, not a Swift comparison of two date strings. The order
    /// it decides in is part of the answer: an expired card with nothing left on
    /// it reads EXPIRED, because that says why it cannot be used where "used"
    /// would suggest the customer had the benefit of it.
    ///
    /// ALL OF THEM IN ONE CROSSING, like `customerNames` and for the same
    /// reason — a table asking per row pays a context hop per row, and this one
    /// is drawn on every keystroke in the search field.
    public func giftCardStatuses(_ cards: [JSONValue], today: String) throws -> [String: String] {
        try runtime.call2("""
            (function (cards, today) {
              const out = {};
              for (const c of cards || []) {
                if (c && c.id != null) out[String(c.id)] = KhaytGiftCard.status(c, today);
              }
              return out;
            })(ARG0, ARG1)
            """, [.array(cards), .string(today)], as: [String: String].self)
    }

    /// What a new card should be, or why it cannot be issued.
    ///
    /// `error` is a KEY rather than a sentence, so the window says it in the
    /// shop's own language.
    public struct IssuedCard: Decodable, Sendable {
        public let ok: Bool
        public let card: JSONValue?
        public let error: String?
    }

    public func newGiftCard(_ input: [String: JSONValue], id: String, now: String,
                            existing: [JSONValue]) throws -> IssuedCard {
        try runtime.call2("""
            (function (input, ctx) { return KhaytGiftCard.newCard(input, ctx); })(
                ARG0, { id: ARG1, now: ARG2, existing: ARG3 })
            """,
            [.object(input), .string(id), .string(now), .array(existing)],
            as: IssuedCard.self)
    }

    /// Invoices the shop is meant to chase for payment.
    ///
    /// `owedOf` is a FUNCTION in the module's signature — deliberately, so
    /// currency conversion stays with the caller — and a function cannot cross
    /// the JSON bridge. What crosses is a table of id to outstanding balance,
    /// already converted by `order-money`, and the closure is written here in
    /// JavaScript around it. Same trick as `kpis` above.
    ///
    /// The `.map` is a projection and not arithmetic: `daysOverdue` is the
    /// module's own, so the figure on screen is the one it selected on.
    ///
    /// `clients` carries each customer's payment terms: a customer on net 30
    /// is chased from invoice date + 30, not from the job's own due date.
    public func invoicesToChase(orders: [JSONValue], settings: [String: JSONValue],
                                owed: [String: Double], clients: [JSONValue] = [],
                                now: Date = Date()) throws -> [Chase] {
        try runtime.call2(
            "KhaytPaymentReminder.selectInvoicesDueForReminder(ARG0, ARG1,"
          + " function (o) { return ARG2[o.id] || 0; }, ARG3, ARG4)"
          + ".map(function (o) { return {id: o.id, name: o.project || '',"
          + " days: KhaytPaymentReminder.reminderDaysOverdue(o, ARG3,"
          + " KhaytPaymentTerms.customerOf(o, ARG4), ARG1)}; })",
            [.array(orders), .object(settings),
             .object(owed.mapValues(JSONValue.number)),
             .number(now.timeIntervalSince1970 * 1000), .array(clients)],
            as: [Chase].self)
    }

    /// The shop's two chase switches, as the shared rules read them:
    /// `settings.paymentReminder.enabled` and `settings.quoteFollowUp.enabled`.
    public func chaseSwitches(settings: [String: JSONValue]) throws -> ChaseSwitches {
        try runtime.call2(
            "({ invoices: KhaytPaymentReminder.reminderConfig(ARG0).enabled,"
          + " quotes: KhaytQuoteFollowUp.followUpConfig(ARG0).enabled })",
            [.object(ruleSettings(settings))], as: ChaseSwitches.self)
    }

    public struct ChaseSwitches: Decodable, Sendable, Equatable {
        public let invoices: Bool
        public let quotes: Bool

        public init(invoices: Bool, quotes: Bool) {
            self.invoices = invoices; self.quotes = quotes
        }
    }

    /// What one payment reminder would be: how it goes, what it asks for, the
    /// milestones it covers and the shop's pay link with the amount in it
    /// (`lib/payment-reminder.js`). `owed` is in the job's OWN currency.
    public struct ReminderPlan: Decodable, Sendable, Equatable {
        /// `whatsapp` | `email` | `none`
        public let channel: String
        public let amount: Double
        public let milestones: [String]
        public let payLink: String
    }

    public func reminderPlan(order: JSONValue, owed: Double, settings: [String: JSONValue],
                             client: JSONValue?, now: Date = Date()) throws -> ReminderPlan {
        try runtime.call2("""
            (function (o, owed, settings, client, now) {
              var R = KhaytPaymentReminder;
              var asked = R.reminderAmount(o, owed, settings, now, client);
              // The link is the shop's, in the shop's currency: the job's
              // currency and saved rate say how to convert (or to leave it out).
              var code = KhaytOrderMoney.orderCurrency(o, { settings: settings, clients: client ? [client] : [] });
              return { channel: R.reminderChannel(settings, client), amount: asked.amount,
                milestones: asked.milestones.map(function (m) { return m.label || m.id; }),
                payLink: R.payLinkFor(settings, asked.amount, { order: o, currency: code }) };
            })(ARG0, ARG1, ARG2, ARG3, ARG4)
            """,
            [order, .number(owed), .object(settings), client ?? .null,
             .number(now.timeIntervalSince1970 * 1000)],
            as: ReminderPlan.self)
    }

    /// The reminder's words: `body` filled with `values`, the pay link after.
    public func reminderText(body: String, values: [String: String], payLink: String,
                             payLabel: String) throws -> String {
        try runtime.call2(
            "KhaytPaymentReminder.reminderText({ body: ARG0, values: ARG1, payLink: ARG2, payLabel: ARG3 })",
            [.string(body), .object(values.mapValues(JSONValue.string)), .string(payLink), .string(payLabel)],
            as: String.self)
    }

    /// The reminder as an email, or nil when the shop or the customer has no way.
    public func reminderEmail(settings: [String: JSONValue], client: JSONValue?, text: String,
                              subject: String, shopName: String) throws -> OrderEmail? {
        try runtime.call2(
            "KhaytPaymentReminder.reminderEmail({ settings: ARG0, client: ARG1, text: ARG2, subject: ARG3, shopName: ARG4 })",
            [.object(settings), client ?? .null, .string(text), .string(subject), .string(shopName)],
            as: OrderEmail?.self)
    }

    /// The job with a sent reminder recorded on it (`markReminderPatch`):
    /// `payRemindedAt` and `payReminderCount`, which the cooldown and the cap read.
    public func markReminder(order: JSONValue, now: Date = Date()) throws -> JSONValue {
        try runtime.call2(
            "Object.assign(ARG0, KhaytPaymentReminder.markReminderPatch(ARG0, ARG1))",
            [order, .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// Quotes about to expire without an answer.
    public func quotesToChase(orders: [JSONValue], settings: [String: JSONValue],
                              now: Date = Date()) throws -> [Chase] {
        try runtime.call2(
            "KhaytQuoteFollowUp.selectQuotesDueForFollowUp(ARG0, ARG1, ARG2)"
          + ".map(function (q) { return {id: q.id, name: q.project || '',"
          + " days: KhaytQuoteFollowUp.daysUntilExpiry(q, ARG2)}; })",
            [.array(orders), .object(settings),
             .number(now.timeIntervalSince1970 * 1000)],
            as: [Chase].self)
    }

    /// The headline figures for a period.
    ///
    /// Three shared modules in one expression, which is the point:
    /// `order-money` says what an order earned and what is owed on it,
    /// `kpi-rows` says which orders count and what "on time" means, and `kpi`
    /// adds them up. None of it is arithmetic written in Swift.
    ///
    /// The money function is written HERE, in JavaScript, because a function
    /// cannot cross the JSON bridge — and because these are the same calls the
    /// renderer makes, from the same module.
    public func kpis(orders: [JSONValue], clients: [JSONValue],
                     settings: [String: JSONValue], range: String,
                     language: String, inventory: [JSONValue] = [],
                     consumables: [JSONValue] = [],
                     currencies: [String: JSONValue] = [:]) throws -> Kpis {
        // `kpi-rows` still runs in JavaScript: it reads `order-money`,
        // `order-payment` and `content-languages`, none of which have moved
        // yet, and the money function it takes cannot cross the bridge. Adding
        // the rows up is `KhaytCore.Kpi` now.
        let rows: [JSONValue] = try runtime.call2(
            KPI_SCRIPT, [.array(orders), .array(clients), .object(ruleSettings(settings)),
                         .string(range), .string("\u{2014}"), .string(language), .array(inventory),
                         .array(consumables), .object(currencies)],
            as: [JSONValue].self)
        let summary = Kpi.compute(Kpi.rows(rows))
        return Kpis(orderCount: summary.orderCount, completedCount: summary.completedCount,
                    revenue: summary.revenue, cost: summary.cost,
                    grossProfit: summary.grossProfit, grossMargin: summary.grossMargin,
                    avgOrderValue: summary.avgOrderValue, onTimePct: summary.onTimePct,
                    onTimeTotal: summary.onTimeTotal, outstanding: summary.outstanding)
    }

    // A note kept from when this was not yet possible:
    //
    // It takes rows a caller has already scoped to a date range, converted to
    // base currency and marked completed/on-time — `renderer/analytics.js` does
    // that in `rowsFor(range)`, which is private to the renderer. Handing it
    // `{orders, settings}` compiles, runs, and returns every figure as ZERO,
    // which is how this app briefly showed a shop "0 SAR revenue" beside a
    // toolbar reading 52,691.57.
    //
    // Revenue and margin wait until that normalising is lifted into `lib/`
    // where both apps can share it. A bridge method that quietly answers zero
    // is worse than no bridge method.

    // MARK: - The shop floor

    /// How worn ONE machine's nozzle is, from the grams it has actually printed.
    ///
    /// `nozzleWear(printLog, machine, settings)` — POSITIONAL, and one machine at
    /// a time. Handed a single options object instead it takes that object as
    /// the print log, finds it is not an array, loops over nothing, and reports
    /// every nozzle as 0 of the DEFAULT 5,000g threshold rather than the one the
    /// machine actually carries. It looked right on screen. Checked against the
    /// source, not inferred from the name, after `KhaytKpi.computeKpis` had
    /// already cost this app a screenful of zeros the same way.
    // MARK: - What the shop has earned, month by month

    /// One month of the shop's takings.
    public struct RevenueMonth: Decodable, Sendable, Equatable, Identifiable {
        public init(key: Int, label: String, revenue: Double) {
            self.key = key; self.label = label; self.revenue = revenue
        }
        /// `year * 12 + month`, from the module — a sortable key that does not
        /// go through a date and cannot pick up a timezone on the way.
        public let key: Int
        /// Already formatted by the module, so both apps label a month the same.
        public let label: String
        public let revenue: Double
        public var id: Int { key }
    }

    public struct RevenueOutlook: Decodable, Sendable, Equatable {
        public init(history: [RevenueMonth], projection: [Projected], nextMonth: Double,
                    trendPct: Double?, method: String) {
            self.history = history; self.projection = projection
            self.nextMonth = nextMonth; self.trendPct = trendPct; self.method = method
        }
        public let history: [RevenueMonth]
        public let projection: [Projected]
        public let nextMonth: Double
        /// How next month compares with last, as a percentage — nil when there
        /// is no last month to compare with. A shop's first month has no trend
        /// and saying "up 100%" would be inventing one.
        public let trendPct: Double?
        /// `trend`, `average` or `none`. `none` means too little to say
        /// anything, and the screen says nothing rather than drawing a flat line
        /// through two points and calling it a forecast.
        public let method: String

        public struct Projected: Decodable, Sendable, Equatable, Identifiable {
            public init(key: Int, label: String, projected: Double) {
                self.key = key; self.label = label; self.projected = projected
            }
            public let key: Int
            public let label: String
            public let projected: Double
            public var id: Int { key }
        }
    }

    /// The last `months` complete months of revenue, and what the next ones look
    /// like on that evidence.
    ///
    /// `renderer/analytics.js` draws its own chart from this exact call, with
    /// this exact money function — so the Mac's dashboard and Khayt's analytics
    /// screen are reading the same numbers rather than two opinions about
    /// revenue.
    ///
    /// ── WHAT EARNED WHAT IS STILL SHARED; THE ARITHMETIC IS NOT ──────────
    ///
    /// `orderEarnedBase` is the money chokepoint and stays in JavaScript —
    /// NET OF TAX, mode-aware, so a VAT-inclusive shop's forecast is not its
    /// VAT projected forward as revenue — asked ONCE for the whole list rather than through a callback — a
    /// function cannot cross the bridge, and the alternative is this app
    /// having its own idea of what an order earned. The fitting and the
    /// bucketing are `Forecast`.
    ///
    /// `now` is milliseconds, and the module buckets by month in LOCAL time.
    /// This comment used to say UTC; it never did. `lib/forecast.js` carries
    /// the scar of the day it did — reading the month in UTC put a UTC+3
    /// shop's jobs completed between midnight and 03:00 on the 1st into the
    /// previous month, and slid the whole window back with them.
    public func revenueOutlook(orders: [JSONValue], clients: [JSONValue],
                               settings: [String: JSONValue],
                               now: Double, months: Int = 6,
                               periods: Int = 1) throws -> RevenueOutlook {
        let revenues: [Double] = try runtime.call2("""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          var M = globalThis.KhaytOrderMoney;
          return (ARG0 || []).map(function (o) {
            var v = +M.orderEarnedBase(o, ctx);
            // `+x || 0` is what the callback's caller applied, kept here so
            // the figures handed over are the ones the rule produced.
            return (v === 0 || v !== v) ? 0 : v;
          });
        })()
        """, [.array(orders), .object(ruleSettings(settings)), .array(clients)], as: [Double].self)

        let outlook = Forecast.forecast(orders: orders, revenues: revenues,
                                        now: now, months: months, periods: periods)
        return RevenueOutlook(
            history: outlook.history.map {
                RevenueMonth(key: $0.key, label: $0.label, revenue: $0.revenue) },
            projection: outlook.projection.map {
                RevenueOutlook.Projected(key: $0.key, label: $0.label, projected: $0.projected) },
            nextMonth: outlook.nextMonth, trendPct: outlook.trendPct, method: outlook.method)
    }

    // MARK: - What a model is printed in

    /// The filament colours a 3MF's slicer configs describe.
    ///
    /// Reader 2 (`lib/thumbnail-extract.js` COLOURS_READER, Nov 16 2026): an
    /// unsliced project names only the slots the print USES, not the printer's
    /// loaded spools, when it is handed the paint (`paint`). `slotsKnown` false
    /// means the slots could not be named (painted but unread, a mixed
    /// filament) and `colors` is then empty, never the loaded list.
    public struct Colours: Codable, Sendable, Equatable {
        public let colors: [JSONValue]
        public let swapCount: Int
        public var slotsKnown: Bool?
        public var colourCount: Int?
        public var reader: Int?
        public var swapsKnown: Bool?

        public init(colors: [JSONValue], swapCount: Int, slotsKnown: Bool? = nil,
                    colourCount: Int? = nil, reader: Int? = nil, swapsKnown: Bool? = nil) {
            self.colors = colors; self.swapCount = swapCount; self.slotsKnown = slotsKnown
            self.colourCount = colourCount; self.reader = reader; self.swapsKnown = swapsKnown
        }
    }

    /// Reads the CONFIG TEXT, not a zip — see `lib/thumbnail-extract.js`. Three
    /// slicer formats and their precedence live there, and re-implementing them
    /// is how two apps come to disagree about what a model is printed in.
    ///
    /// `paint` is `{slots:[…]}` (1-based painted slots, `[]` when nothing is
    /// painted) or `{unread:true}` (`ColourRead.paint`). Left nil, the rule
    /// answers as it did before reader 2, marked `legacy`.
    public func coloursFromConfigs(sliceInfo: String, projectSettings: String,
                                   modelSettings: String, prusa: String,
                                   layerRanges: String = "", paint: JSONValue? = nil) throws -> Colours {
        try runtime.call2("""
        globalThis.KhaytThumb.colorsFromConfigs({
          sliceInfo: ARG0, projectSettings: ARG1, modelSettings: ARG2, prusa: ARG3,
          layerRanges: ARG4, paint: ARG5 || undefined
        })
        """,
        [.string(sliceInfo), .string(projectSettings), .string(modelSettings), .string(prusa),
         .string(layerRanges), paint ?? .null],
        as: Colours.self)
    }

    /// `KhaytThumb.applyColours`: a colour re-read put on a library record,
    /// by the rule both apps share (never empties colours it cannot name,
    /// keeps a slice's grams, stamps `coloursReader`, leaves `updatedAt`).
    public func applyColours(_ record: [String: JSONValue], read: Colours) throws
        -> (record: [String: JSONValue], changed: Bool) {
        struct Out: Decodable { let record: [String: JSONValue]; let changed: Bool }
        let readValue = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(read))
        let out = try runtime.call2("""
            (function (rec, read) {
              var r = KhaytThumb.applyColours(rec, read);
              return { record: rec, changed: !!r.changed };
            })(ARG0, ARG1)
            """, [.object(record), readValue], as: Out.self)
        return (out.record, out.changed)
    }

    /// `lib/thumbnail-extract.js` COLOURS_READER: the colour reader today.
    public func coloursReader() throws -> Int {
        try runtime.call2("globalThis.KhaytThumb.COLOURS_READER", [], as: Int.self)
    }

    /// The slots (1-based) an unsliced project prints with: `KhaytThumb.usedSlots`.
    public func usedSlots(modelSettings: String, layerRanges: String, paintSlots: [Int]) throws -> [Int] {
        try runtime.call2("""
            globalThis.KhaytThumb.usedSlots({ modelSettings: ARG0, layerRanges: ARG1, paintSlots: ARG2 })
            """, [.string(modelSettings), .string(layerRanges), .array(paintSlots.map { .number(Double($0)) })],
            as: [Int].self)
    }

    /// What a slicer's configs say about the print itself.
    ///
    /// An OPTIONAL everywhere, because a 3MF a CAD program wrote answers none of
    /// it and inventing a default would put a printer's name on a file that has
    /// never met a slicer.
    public struct PrintFacts: Decodable, Sendable, Equatable {
        public let printer: String?
        public let layerHeight: Double?
        public let nozzle: Double?
        public let nozzleVaries: Bool
        public let materials: [String]
        public let infill: String?
        public let infillVaries: Bool
        public let support: Bool?
        public let supportStyle: String?
        public let objects: Int?
        public let source: String?

        /// True when the file said nothing at all — the CAD case.
        public var isEmpty: Bool { source == nil && objects == nil }
    }

    /// Reads the CONFIG TEXT, like `coloursFromConfigs` and for the same reason.
    /// Two slicer dialects disagree on the key names and an object's own
    /// settings beat the project's; all of that is in `lib/print-facts.js`,
    /// under test, once.
    public func printFacts(projectSettings: String, modelSettings: String,
                           prusa: String, usedSlots: [Int]? = nil) throws -> PrintFacts {
        // `usedSlots`: the slots the print uses (`usedSlots(…)`), which narrow
        // the materials to those, not every loaded spool's.
        try runtime.call2("""
        globalThis.KhaytPrintFacts.printFacts({
          projectSettings: ARG0, modelSettings: ARG1, prusa: ARG2, usedSlots: ARG3 || undefined
        })
        """,
        [.string(projectSettings), .string(modelSettings), .string(prusa),
         usedSlots.map { .array($0.map { .number(Double($0)) }) } ?? .null],
        as: PrintFacts.self)
    }

    // MARK: - Is this the same model

    /// The key for "the same mesh, however it was packaged".
    ///
    /// `triangleCount:volume:XxYxZ`, rounded the way `lib/model-identity.js`
    /// rounds it — which is the reason this crosses the bridge at all rather
    /// than being three numbers joined in Swift. A format agreed by two
    /// implementations is a format that drifts, and this one is compared
    /// against records the other app wrote.
    ///
    /// Returns nil for geometry with no substance, so an unmeasured model never
    /// acquires an identity another unmeasured one would share.
    /// NATIVE NOW, and the comment above is why that took a harness.
    ///
    /// The format is still the JavaScript's — `GeometryKey` reproduces it
    /// including `Math.round`'s half-up and a whole number printed without a
    /// `.0`, and `GeometryKeyParityTests` runs both over some three thousand
    /// generated geometries and fails on the first disagreement. The rule that
    /// "a format agreed by two implementations is a format that drifts" has
    /// not been repealed; it has been given a test.
    public func geometryKey(triangleCount: Int, volumeMm3: Double,
                            x: Double, y: Double, z: Double) throws -> String? {
        GeometryKey.key(of: .object([
            "triangleCount": .number(Double(triangleCount)),
            "volumeMm3": .number(volumeMm3),
            "bbox": .object(["x": .number(x), "y": .number(y), "z": .number(z)]),
        ]))
    }

    /// Which reader this build measures with — written on every record it
    /// keys, so a record from an older reader can be told apart and read
    /// again after a fault is fixed. The number lives in `lib/geometry-key.js`
    /// because both apps write it and both compare against it.
    // MARK: - A customer's standing order, and what they have agreed to pay

    /// What `lib/recurring-orders.js` did to the book: the three collections
    /// as they are afterwards, and the ids of the jobs it made.
    public struct RecurringRun: Decodable, Sendable {
        public let orders: [JSONValue]
        public let clients: [JSONValue]
        public let settings: [String: JSONValue]
        public let created: [String]
    }

    /// Create every standing order that is due today and move its schedule on.
    ///
    /// The rule mutates what it is handed — the client's schedule, the order
    /// list (new jobs at the front) and the settings (the invoice counter) —
    /// and those are COPIES on this side of the bridge, so all three come
    /// back and the caller writes all three. `now` is a local instant: the
    /// rule turns it into the shop's own day, in this Mac's timezone.
    /// `trackingTokens`: random bytes for each job it might make — one per
    /// customer is enough — so every repeat order has its own tracking page.
    public func recurringOrders(clients: [JSONValue], orders: [JSONValue],
                                settings: [String: JSONValue], now: Date,
                                trackingTokens: [[UInt8]] = []) throws -> RecurringRun {
        try runtime.call2(RECURRING_SCRIPT,
                          [.array(clients), .array(orders), .object(settings),
                           .number(now.timeIntervalSince1970 * 1000),
                           .array(trackingTokens.map { .array($0.map { .number(Double($0)) }) })],
                          as: RecurringRun.self)
    }

    /// One cycle on from a day — what "Skip next cycle" does to a schedule.
    public func nextCycle(after day: String, interval: String) throws -> String {
        try runtime.call2("KhaytRecurringOrders.advance(ARG0, ARG1)",
                          [.string(day), .string(interval)], as: String.self)
    }

    /// The price a customer has agreed for each named part — nil where they
    /// have none. One crossing for the whole cart.
    public func agreedPrices(names: [String], priceList: [JSONValue]) throws -> [Double?] {
        names.map { PriceAgreements.price(in: priceList, name: .string($0)) }
    }

    public func geometryReader() throws -> Int { GeometryKey.reader }

    /// Whether a record measured by `reader` (nil: before the rule existed)
    /// is due to be read again under this build's reader.
    public func needsRemeasure(reader: Int?) throws -> Bool {
        GeometryKey.needsRemeasure(.object([
            "geometryReader": reader.map { JSONValue.number(Double($0)) } ?? .null,
        ]))
    }

    // MARK: - The shop's slicers

    /// One slicer as the shop has it configured.
    public struct Slicer: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
        public let path: String
        public let args: String

        /// Spelled out because `Decodable` alone synthesises only `init(from:)`,
        /// and the settings pane builds these rather than decoding them.
        public init(id: String, name: String, path: String, args: String = "") {
            self.id = id
            self.name = name
            self.path = path
            self.args = args
        }
    }

    /// Every slicer this shop has set up, in `lib/slicers.js`'s reading of the
    /// settings — including the legacy single `settings.slicer`, which shops
    /// that predate the list still carry.
    public func slicers(settings: [String: JSONValue]) throws -> [Slicer] {
        try runtime.call2("KhaytSlicers.listSlicers(ARG0)", [.object(ruleSettings(settings))], as: [Slicer].self)
    }

    /// The one to reach for when nobody has said which: `defaultSlicerId`, or
    /// the first configured.
    public func defaultSlicer(settings: [String: JSONValue]) throws -> Slicer? {
        try runtime.call2("(KhaytSlicers.defaultSlicer(ARG0) || null)",
                          [.object(ruleSettings(settings))], as: Slicer?.self)
    }

    /// A friendly name for a slicer, guessed from its path.
    ///
    /// `Snapmaker_Orca` → "Snapmaker Orca", `orca-slicer.exe` → "OrcaSlicer".
    /// Shared because the name a shop is offered when Khayt finds a slicer and
    /// the name the Mac offers must be the same name, or one shop's settings
    /// read differently in its two apps.
    /// The argv a slicer is launched with: `lib/slicers.js` splits the shop's
    /// own argument template and fills the placeholders in, in that order.
    ///
    /// Asked rather than reimplemented. The template is untrusted — it travels
    /// in backups and cloud sync — and how it is split decides what the slicer
    /// is actually run with. A Swift copy of that decision is the divergence
    /// `lib/` exists to prevent.
    ///
    /// `slicer` is the executable's path. The rule needs it: an Orca or Bambu
    /// Studio fork has its own command line (`--slice 0 --outputdir …`), and a
    /// fork found by "Find installed slicers" is saved with no template — which
    /// fell back to PrusaSlicer's `--export-gcode -o …`, which the forks reject
    /// with "setup params error" and write nothing (#1737, #1776).
    ///
    /// `presets` is `{ settings: [machine, process], filaments: [filament] }`
    /// (file paths) for a model with no settings of its own; the rule adds
    /// them only to the arguments Khayt chose for an Orca fork.
    public func sliceArgv(template: String, model: String, output: String, outdir: String,
                          slicer: String = "", presets: JSONValue = .null) throws -> [String] {
        try runtime.call2("""
            KhaytSlicers.sliceArgv(ARG0, { model: ARG1, output: ARG2, outdir: ARG3, slicer: ARG4, presets: ARG5 })
            """,
            [.string(template), .string(model), .string(output), .string(outdir), .string(slicer), presets],
            as: [String].self)
    }

    // MARK: - Presets for a model with no settings of its own (#1778)

    /// Where a slicer keeps its presets: `lib/slicer-presets.js` `presetRoots`.
    public struct PresetRoots: Decodable, Sendable, Equatable {
        public let name: String
        public let dir: String
        public let confFile: String
        public let user: String
        public let system: String
        public let bundled: String
    }

    public func presetRoots(slicer: String, home: String) throws -> [PresetRoots] {
        try runtime.call2("KhaytSlicerPresets.presetRoots(ARG0, { platform: 'darwin', home: ARG1, env: {} })",
                          [.string(slicer), .string(home)], as: [PresetRoots].self)
    }

    /// The family a slicer belongs to (`orca`, `prusa`, …): `slicerFamily`.
    public func slicerFamily(path: String) throws -> String {
        try runtime.call2("KhaytSlicers.slicerFamily(ARG0)", [.string(path)], as: String.self)
    }

    /// True when the arguments that will run are the ones Khayt chose.
    public func usesDefaultSliceArgs(template: String, slicer: String) throws -> Bool {
        try runtime.call2("KhaytSlicers.usesDefaultArgs(ARG0, ARG1)",
                          [.string(template), .string(slicer)], as: Bool.self)
    }

    /// False only for a project that carries its own settings. `entries` is a
    /// 3MF's member names, nil for any other file.
    public func needsPresets(model: String, entries: [String]?, projectConfig: JSONValue? = nil) throws -> Bool {
        try runtime.call2("KhaytSlicerPresets.needsPresets(ARG0, ARG1, ARG2)",
                          [.string(model), entries.map { .array($0.map(JSONValue.string)) } ?? .null, projectConfig ?? .null],
                          as: Bool.self)
    }

    /// `slicer-presets.js foreignProject`: a project the slicer refuses as it stands.
    public func foreignProject(_ projectConfig: JSONValue?) throws -> Bool {
        try runtime.call2("KhaytSlicerPresets.foreignProject(ARG0)", [projectConfig ?? .null], as: Bool.self)
    }

    public struct PresetChoice: Decodable, Sendable {
        public let ok: Bool
        public let code: String?
        public let error: String?
        public let machine: JSONValue?
        public let process: JSONValue?
        public let filament: JSONValue?
        /// One filament preset per head slot, when `want.filaments` asked.
        public let filaments: [JSONValue]?
        /// Which printer was sliced for, when `from` asked (`printerFor`):
        /// "job", "project" or "last-used". For the choice sheet to say so.
        public let printerSource: String?
    }

    /// The printer, print and filament presets for a bare-model slice, chosen
    /// by `choosePresets` — the shared rule, walking the slicer's own preset
    /// folders lazily (a fork ships thousands; it opens the few it needs).
    ///
    /// The rule reads files, and this runtime has no file system, so it is
    /// handed one for the length of the call: read-only, and only BELOW the
    /// three roots given, so nothing the rule is passed — a preset name, an
    /// `inherits` — can walk it anywhere else. A file over 4 MB reads as
    /// nothing; a preset is a few kilobytes.
    /// `from`: `{jobPrinter, projectConfig}` for `printerFor`, the shared rule
    /// for WHICH printer to slice for (the job's machine, then the project's
    /// own printer, then the slicer's last one). Asked in the same call, with
    /// the same reader of the preset folders; its machine fills `want`'s
    /// unless `want` names one.
    public func choosePresets(conf: String, user: String, system: String,
                              bundled: String, want: JSONValue? = nil,
                              from: JSONValue? = nil) throws -> PresetChoice {
        // Symlinks RESOLVED, on the roots and on every path, before the
        // inside-the-roots test: a link under user/ naming a file elsewhere
        // passed a test on the text of the path, and was read. Only regular
        // files: a FIFO called `x.json` would block this engine for good.
        let roots = [user, system, bundled].filter { !$0.isEmpty }
            .map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardizedFileURL.path }
        let regular: (String) -> String? = { raw in
            let path = URL(fileURLWithPath: raw).resolvingSymlinksInPath().standardizedFileURL.path
            guard roots.contains(where: { path == $0 || path.hasPrefix($0 + "/") }),
                  (try? FileManager.default.attributesOfItem(atPath: path))?[.type] as? FileAttributeType
                    == .typeRegular else { return nil }
            return path
        }
        let readText: @convention(block) (String) -> String? = { raw in
            // Read through a handle, capped: the size in the attributes was
            // the link's own, not the file's.
            let cap = 4 << 20
            guard let path = regular(raw), let handle = FileHandle(forReadingAtPath: path) else { return nil }
            defer { try? handle.close() }
            guard let data = try? handle.read(upToCount: cap + 1), data.count <= cap else { return nil }
            return String(data: data, encoding: .utf8)
        }
        let listDir: @convention(block) (String) -> [String] = { raw in
            let path = URL(fileURLWithPath: raw).resolvingSymlinksInPath().standardizedFileURL.path
            guard roots.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) else { return [] }
            return (try? FileManager.default.contentsOfDirectory(atPath: path)) ?? []
        }
        let isFile: @convention(block) (String) -> Bool = { raw in regular(raw) != nil }
        return try runtime.withBoundValues([
            "__kioRead": readText, "__kioList": listDir, "__kioIsFile": isFile,
        ]) {
            try runtime.call2("""
                (function (roots, want, from) {
                  var io = {
                    readText: function (p) { var t = __kioRead(p); if (t == null) throw new Error('unreadable'); return t; },
                    listDir: function (p) { return __kioList(p); },
                    isFile: function (p) { return __kioIsFile(p); },
                    join: function () { return Array.prototype.slice.call(arguments).filter(Boolean).join('/'); }
                  };
                  var pick = from ? KhaytSlicerPresets.printerFor(io, roots, from) : null;
                  var w = want ? Object.assign({}, want) : {};
                  if (pick && pick.machine && !w.machine) w.machine = pick.machine;
                  var r = KhaytSlicerPresets.choosePresets(io, roots, w);
                  if (pick) r.printerSource = pick.source;
                  return r;
                })(ARG0, ARG1, ARG2)
                """,
                [.object(["conf": .string(conf), "user": .string(user),
                          "system": .string(system), "bundled": .string(bundled)]), want ?? .null, from ?? .null],
                as: PresetChoice.self)
        }
    }

    /// One chosen preset as the file the slicer loads: `presetFileJson`.
    public func presetFileJson(kind: String, preset: JSONValue) throws -> String {
        try runtime.call2("KhaytSlicerPresets.presetFileJson(ARG0, ARG1)",
                          [.string(kind), preset], as: String.self)
    }

    // MARK: - A bare model as a project (`lib/slicer-project.js`)
    //
    // Snapmaker Orca's command line segfaults on preset flags; a project 3MF
    // carrying the same presets slices. See the module's header.

    /// The three chosen presets as one `project_settings.config`.
    /// `filament` may be an ARRAY, one preset per head slot, with `colours`
    /// saying what each slot holds (`lib/head-map.js`).
    public func projectSettingsJson(machine: JSONValue, process: JSONValue, filament: JSONValue,
                                    colours: [String]? = nil) throws -> String {
        try runtime.call2("KhaytSlicerPresets.projectSettingsJson(ARG0, ARG1, ARG2, ARG3)",
                          [machine, process, filament,
                           colours.map { .object(["colours": .array($0.map(JSONValue.string))]) } ?? .null],
                          as: String.self)
    }

    // MARK: - Which loaded head each filament prints from (`lib/head-map.js`)
    //
    // P0, Nov 29 2026: a U1 job was sliced for one filament on T0 while head 1
    // was empty. See the module's header.

    public struct LoadedHead: Codable, Sendable, Equatable {
        public let slot: Int
        public let hex: String?
        public let material: String?
        public let runout: Bool?
        public init(slot: Int, hex: String?, material: String?, runout: Bool? = nil) {
            self.slot = slot; self.hex = hex; self.material = material; self.runout = runout
        }
    }

    public struct ProjectFilament: Codable, Sendable, Equatable {
        public let index: Int
        public let type: String
        public let colour: String
        public let preset: String
        public init(index: Int, type: String, colour: String, preset: String) {
            self.index = index; self.type = type; self.colour = colour; self.preset = preset
        }
    }

    public struct HeadMap: Decodable, Sendable, Equatable {
        public struct Assign: Decodable, Sendable, Equatable {
            public let index: Int
            public let head: Int
            public let deltaE: Double?
        }
        public struct Problem: Decodable, Sendable, Equatable {
            public let index: Int
            public let code: String
            public let head: Int?
            public let deltaE: Double?
        }
        public let ok: Bool
        public let assign: [Assign]
        public let problems: [Problem]
    }

    public struct HeadCheck: Decodable, Sendable {
        public let ok: Bool
        /// Why not, in the shop's language (`say`); empty when ok.
        public let said: String
        public let map: HeadMap?
    }

    /// The whole question before a slice for a printer with heads: which head
    /// each filament goes to (`mapToHeads`), whether the send may go
    /// (`verdict`: every problem stops it, colour-far included — Turki, Nov
    /// 29), and why not in words (`say`). `templates` are the shop's own words
    /// for the `slicer.head_*` keys (`Words.callIt(key)`), so the sentence is
    /// filled in here, by the shared rule, in the shop's language.
    /// A painted model is refused only when it would have to MOVE.
    public func headCheck(filaments: [ProjectFilament], loaded: [LoadedHead], painted: Bool,
                          templates: [String: String], lang: String, printer: String) throws -> HeadCheck {
        let fils = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(filaments))
        let heads = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(loaded))
        return try runtime.call2("""
            (function (f, l, painted, tpl, lang, printer) {
              var H = KhaytHeadMap;
              var live = l.filter(function (h) { return h && h.runout !== true; });
              var m = live.length ? H.mapToHeads(f, l) : null;
              var moves = !!(m && m.assign.some(function (a) { return a.index !== a.head; }));
              var v = H.verdict(m, { filaments: f, loaded: l, painted: painted && moves });
              var t = function (k, p) {
                return String(tpl[k] || k).replace(/\\{(\\w+)\\}/g, function (_, n) {
                  return p && p[n] !== undefined ? String(p[n]) : '';
                });
              };
              return { ok: !!v.ok, said: v.ok ? '' : H.say(v, t, lang, printer), map: m };
            })(ARG0, ARG1, ARG2, ARG3, ARG4, ARG5)
            """, [fils, heads, .bool(painted), .object(templates.mapValues(JSONValue.string)),
                  .string(lang), .string(printer)], as: HeadCheck.self)
    }

    /// The `slicer.head_*` keys `headCheck` words its answer with.
    public static let headCheckKeys = ["slicer.head_unknown", "slicer.head_painted", "slicer.head_no_type",
                                       "slicer.head_no_head", "slicer.head_colour_far", "slicer.head_spool",
                                       "slicer.head_in"]

    /// A U1's heads from its `print_task_config` and motion-sensor objects.
    public func u1Heads(printTaskConfig: JSONValue, sensors: JSONValue) throws -> [LoadedHead] {
        try runtime.call2("KhaytHeadMap.fromU1(ARG0, ARG1)", [printTaskConfig, sensors], as: [LoadedHead].self)
    }

    public func projectFilaments(_ config: JSONValue) throws -> [ProjectFilament] {
        try runtime.call2("KhaytHeadMap.projectFilaments(ARG0)", [config], as: [ProjectFilament].self)
    }

    public func usedFilaments(modelSettings: String) throws -> [Int] {
        try runtime.call2("KhaytHeadMap.usedFilaments(ARG0)", [.string(modelSettings)], as: [Int].self)
    }

    public func mapToHeads(_ filaments: [ProjectFilament], loaded: [LoadedHead]) throws -> HeadMap {
        let fils = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(filaments))
        let heads = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(loaded))
        return try runtime.call2("KhaytHeadMap.mapToHeads(ARG0, ARG1)", [fils, heads], as: HeadMap.self)
    }

    public struct Remapped: Decodable, Sendable { public let ok: Bool; public let xml: String?; public let code: String? }

    /// `model_settings.config` with each object on its head; refused for a
    /// painted model that would move.
    public func remapExtruders(modelSettings: String, assign: [HeadMap.Assign], painted: Bool) throws -> Remapped {
        let list = JSONValue.array(assign.map { .object(["index": .number(Double($0.index)), "head": .number(Double($0.head))]) })
        return try runtime.call2("KhaytHeadMap.remapExtruders(ARG0, ARG1, ARG2)",
                                 [.string(modelSettings), list, .object(["painted": .bool(painted)])], as: Remapped.self)
    }

    /// Per head slot, the project filament it carries (nil for none).
    public func headSlots(_ assign: [HeadMap.Assign], count: Int) throws -> [Int?] {
        let list = JSONValue.array(assign.map { .object(["index": .number(Double($0.index)), "head": .number(Double($0.head))]) })
        return try runtime.call2("KhaytHeadMap.slots(ARG0, ARG1)", [list, .number(Double(count))], as: [Int?].self)
    }

    // MARK: - A picture inside a sliced G-code (`lib/gcode-thumbnail.js`)

    public struct ThumbnailSize: Decodable, Sendable, Equatable { public let w: Int; public let h: Int }

    /// The sizes the G-code's own `thumbnails` setting asks for (from its text).
    public func thumbnailSizes(gcodeText: String) throws -> [ThumbnailSize] {
        try runtime.call2("KhaytGcodeThumbnail.sizes(KhaytGcodeThumbnail.setting(ARG0))", [.string(gcodeText)],
                          as: [ThumbnailSize].self)
    }

    public func gcodeHasThumbnail(head: String) throws -> Bool {
        try runtime.call2("KhaytGcodeThumbnail.has(ARG0)", [.string(head)], as: Bool.self)
    }

    /// The block for these PNGs, and the byte offset in `head` it goes at.
    public func thumbnailBlock(_ images: [(w: Int, h: Int, png: Data)], head: String) throws -> (block: String, at: Int) {
        let list = JSONValue.array(images.map {
            .object(["w": .number(Double($0.w)), "h": .number(Double($0.h)), "base64": .string($0.png.base64EncodedString())])
        })
        let block = try runtime.call2("KhaytGcodeThumbnail.block(ARG0)", [list], as: String.self)
        let at = try runtime.call2("KhaytGcodeThumbnail.insertAt(ARG0)", [.string(head)], as: Int.self)
        return (block, at)
    }

    /// "stl", "add-config", "as-is" or "unsupported": what a slice runs on.
    public func slicerProjectPlan(model: String, entries: [String]?, foreign: Bool = false) throws -> String {
        try runtime.call2("KhaytSlicerProject.plan(ARG0, ARG1, ARG2)",
                          [.string(model), entries.map { .array($0.map(JSONValue.string)) } ?? .null, .bool(foreign)],
                          as: String.self)
    }

    /// How far to move a mesh with this bounding box onto the printer's bed.
    public func slicerProjectOffset(min: [Double], max: [Double], machine: JSONValue) throws -> [Double] {
        try runtime.call2("KhaytSlicerProject.offsetFor({ min: ARG0, max: ARG1 }, KhaytSlicerProject.bedCentre(ARG2))",
                          [.array(min.map(JSONValue.number)), .array(max.map(JSONValue.number)), machine],
                          as: [Double].self)
    }

    /// The rule's own model XML for a small triangle list: the Mac's streaming
    /// writer (`SlicerProject`) is held to it in a parity test.
    public func slicerProjectModelXml(triangles: [[[Double]]], centre: [Double]) throws -> String {
        try runtime.call2("KhaytSlicerProject.modelXml(ARG0, ARG1)",
                          [.array(triangles.map { .array($0.map { .array($0.map(JSONValue.number)) }) }),
                           .array(centre.map(JSONValue.number))],
                          as: String.self)
    }

    // MARK: - The operator lock: who may do what (`lib/rbac.js`)

    /// The permission matrix, as data: role → area → action → allowed.
    ///
    /// Read once and asked synchronously by the screens (a sidebar cannot
    /// await). What it holds is the module's own `MATRIX`; the only logic on
    /// the Swift side is the lookup, and `OperatorLockTests` holds that lookup
    /// to `KhaytRbac.can` over every role, area and action, unknowns included.
    public struct Rbac: Decodable, Sendable, Equatable {
        public let roles: [String]
        public let areas: [String]
        public let actions: [String]
        public let matrix: [String: [String: [String: Bool]]]
        /// `KhaytRbac.PRINTER_VERBS`: what a person does to a printer (send,
        /// control, connection, unlink) → the `printers` action it needs.
        /// Empty when decoded from data that predates it: every verb refused.
        public let printerVerbs: [String: String]

        public init(roles: [String], areas: [String], actions: [String],
                    matrix: [String: [String: [String: Bool]]], printerVerbs: [String: String] = [:]) {
            self.roles = roles; self.areas = areas; self.actions = actions
            self.matrix = matrix; self.printerVerbs = printerVerbs
        }

        private enum CodingKeys: String, CodingKey { case roles, areas, actions, matrix, printerVerbs }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            roles = try c.decode([String].self, forKey: .roles)
            areas = try c.decode([String].self, forKey: .areas)
            actions = try c.decode([String].self, forKey: .actions)
            matrix = try c.decode([String: [String: [String: Bool]]].self, forKey: .matrix)
            printerVerbs = try c.decodeIfPresent([String: String].self, forKey: .printerVerbs) ?? [:]
        }

        /// `KhaytRbac.can`: lock off means everything; an unknown role is the
        /// least privileged; an unknown area or action is refused.
        public func can(role: String, area: String, action: String, lockEnabled: Bool) -> Bool {
            if !lockEnabled { return true }
            let key = role.lowercased()
            let r = matrix[key] != nil ? key : (roles.last ?? "viewer")
            return matrix[r]?[area.lowercased()]?[action.lowercased()] == true
        }

        /// `KhaytRbac.canPrinter` (P5): may `role` do `verb` to a printer?
        /// The matrix's `printers` area, then the shop's own tightening
        /// (`settings.roleLimits`: `{ role: { printers: { verb: false } } }`).
        /// A limit only takes a right away, and never from the owner. The
        /// lookup is held to the module over every role, verb and limit by
        /// `PrinterRolesTests`.
        public func canPrinter(role: String, verb: String, lockEnabled: Bool, limits: JSONValue? = nil) -> Bool {
            if !lockEnabled { return true }
            guard let action = printerVerbs[verb] else { return false }
            let key = role.lowercased()
            let r = matrix[key] != nil ? key : (roles.last ?? "viewer")
            guard can(role: r, area: "printers", action: action, lockEnabled: true) else { return false }
            if r == "owner" { return true }
            guard case .object(let all)? = limits, case .object(let mine)? = all[r],
                  case .object(let row)? = mine["printers"] else { return true }
            return row[verb] != .bool(false)
        }
    }

    public func rbac() throws -> Rbac {
        try runtime.call2("""
            ({ roles: KhaytRbac.ROLES, areas: KhaytRbac.AREAS, actions: KhaytRbac.ACTIONS, matrix: KhaytRbac.MATRIX,
               printerVerbs: KhaytRbac.PRINTER_VERBS })
            """, [], as: Rbac.self)
    }

    /// `KhaytRbac.can`, asked of the module itself — for the parity test.
    public func rbacCan(role: String, area: String, action: String, lockEnabled: Bool) throws -> Bool {
        try runtime.call2("KhaytRbac.can(ARG0, ARG1, ARG2, { lockEnabled: ARG3 })",
                          [.string(role), .string(area), .string(action), .bool(lockEnabled)], as: Bool.self)
    }

    /// `KhaytRbac.canPrinter`, asked of the module itself — for the parity test.
    public func rbacCanPrinter(role: String, verb: String, lockEnabled: Bool, limits: JSONValue?) throws -> Bool {
        try runtime.call2("KhaytRbac.canPrinter(ARG0, ARG1, { lockEnabled: ARG2, limits: ARG3 })",
                          [.string(role), .string(verb), .bool(lockEnabled), limits ?? .null], as: Bool.self)
    }

    /// A legacy free-text role ("Admin", "Technician") as a role key.
    public func roleFromLegacy(_ role: String, hasLock: Bool) throws -> String {
        try runtime.call2("KhaytRbac.roleFromLegacy(ARG0, { hasLock: ARG1 })",
                          [.string(role), .bool(hasLock)], as: String.self)
    }

    /// Why a slicer that exited with an error did: its own `[error]` line
    /// (an Orca fork prints it on STDOUT, its stderr holds only a usage
    /// dump), else the likeliest line, else the exit code.
    /// `signal` is the one that killed it, if one did — a segfault reads as
    /// "The slicer crashed", not as an exit code.
    public func sliceFailureReason(stderr: String, stdout: String, code: Int,
                                   signal: String? = nil) throws -> String {
        try runtime.call2("KhaytSlicers.sliceFailureReason({ stderr: ARG0, stdout: ARG1, code: ARG2, signal: ARG3 })",
                          [.string(stderr), .string(stdout), .number(Double(code)),
                           signal.map(JSONValue.string) ?? .null], as: String.self)
    }

    /// `lib/slicers.js sliceFailure`: Khayt's own sentence as a catalogue key
    /// and its parameters, or the slicer's own line as text alone.
    public struct SliceFailure: Decodable, Sendable, Equatable {
        public let key: String?
        public let params: [String: String]?
        public let text: String
    }

    public func sliceFailure(stderr: String, stdout: String, code: Int,
                             signal: String? = nil) throws -> SliceFailure {
        try runtime.call2("KhaytSlicers.sliceFailure({ stderr: ARG0, stdout: ARG1, code: ARG2, signal: ARG3 })",
                          [.string(stderr), .string(stdout), .number(Double(code)),
                           signal.map(JSONValue.string) ?? .null], as: SliceFailure.self)
    }

    public func slicerDisplayName(path: String) throws -> String {
        try runtime.call2("KhaytSlicers.slicerDisplayName(ARG0)", [.string(path)], as: String.self)
    }

    /// MAY THIS PROGRAM BE LAUNCHED AS A SLICER?
    ///
    /// Asked of every path before it is run, never assumed from the fact that
    /// it is in the settings. The path arrives in a restored backup or a cloud
    /// sync, so it is somebody else's input; the argument template beside it is
    /// too. Positive allowlist — the name has to look like a slicer — because a
    /// denylist of interpreters cannot be complete: `awk`, `find`, `xargs`,
    /// `make`, `git` and `busybox` each run an arbitrary command from their own
    /// arguments and not one of them is a shell.
    public func mayLaunchAsSlicer(path: String) throws -> Bool {
        try runtime.call2("KhaytSlicers.isAllowedSlicerBinary(ARG0)",
                          [.string(path)], as: Bool.self)
    }

    // MARK: - What the shop can promise

    /// The snapshot a storefront quotes this shop's delivery dates from — or
    /// nil when the shop has not turned that on.
    ///
    /// Returned as RAW JSON rather than a Swift struct, deliberately. What
    /// comes back goes straight into `PUT /v1/shops/{id}/lead-time` and is read
    /// by a storefront this app knows nothing about; decoding it into named
    /// Swift fields would quietly drop anything the module adds later, and the
    /// symptom would be a storefront missing a field rather than a build error
    /// here.
    ///
    /// `today` must be the shop's LOCAL day and `nowIso` the injected clock —
    /// `lib/lead-time.js` never asks one. A UTC-derived day from a +03:00 shop
    /// just after midnight promises yesterday.
    public func leadTimeSnapshot(settings: [String: JSONValue], printLog: [JSONValue],
                                 machines: [JSONValue], today: String, nowIso: String,
                                 statusCache: [String: JSONValue] = [:]) throws -> JSONValue? {
        let out = try runtime.call2(
            "KhaytLeadTimePublish.buildSnapshot({settings: ARG0, printLog: ARG1, machines: ARG2,"
          + " today: ARG3, nowIso: ARG4, statusCache: ARG5})",
            [.object(settings), .array(printLog), .array(machines),
             .string(today), .string(nowIso), .object(statusCache)],
            as: JSONValue.self)
        if case .null = out { return nil }
        return out
    }

    public func nozzleWear(orders: [JSONValue], machine: JSONValue,
                           settings: [String: JSONValue]) throws -> NozzleWear {
        try runtime.call2("KhaytNozzleWear.nozzleWear(ARG0, ARG1, ARG2)",
                          [.array(orders), machine, .object(ruleSettings(settings))], as: NozzleWear.self)
    }

    // MARK: - Groups

    /// One of the shop's group names, and how many things carry it.
    ///
    /// `counts` returns pairs — `["Saudi Kings", 7]` — rather than objects, so
    /// this decodes positionally. Keeping the JS shape rather than reshaping it
    /// in the bridge means one less place for the two to drift.
    public struct GroupCount: Decodable, Sendable, Equatable {
        public let name: String
        public let count: Int
        public init(from decoder: any Decoder) throws {
            var row = try decoder.unkeyedContainer()
            name = try row.decode(String.self)
            count = try row.decode(Int.self)
        }

        /// For a row the rule did not produce: a filter still switched on after
        /// the other axes have narrowed past it, which must stay on screen at
        /// the count it actually has rather than disappear while still
        /// narrowing what is under it.
        public init(name: String, count: Int) {
            self.name = name
            self.count = count
        }
    }

    /// The names a shop has actually used, most-used first, with counts.
    ///
    /// Counted in Swift (`KhaytCore.Organise`), like tags below. This used to
    /// hand the records to `KhaytOrganise.counts`, and the records are the
    /// whole library: 24 MB of JSON written and parsed for an answer of a few
    /// names. `OrganiseCountsParityTests` holds the port to the JavaScript.
    public func groupCounts(_ records: [JSONValue]) throws -> [GroupCount] {
        try Organise.counts(records, field: .group).map { GroupCount(name: $0.label, count: $0.count) }
    }

    /// The same, for what a thing IS rather than the set it belongs to.
    ///
    /// `lib/organise.js` carries both axes because a library of hundreds is
    /// asked two different questions: you look for the GROUP when you want the
    /// set, and the CATEGORY when you do not yet know what you want.
    ///
    /// Native for the reason above, and this is the one that cost: it is
    /// asked for the whole library twice on every reload and again while a
    /// Library search is typed.
    public func categoryCounts(_ records: [JSONValue]) throws -> [GroupCount] {
        try Organise.counts(records, field: .category).map { GroupCount(name: $0.label, count: $0.count) }
    }

    /// Tags, which are the third axis: free-form and many per record.
    ///
    /// `lib/tags.js` rather than `organise`, because counting a field that
    /// holds a list is a different sum — and it folds spellings the same way, so
    /// a record naming one tag twice in two spellings counts once for it.
    /// Native since the port — `KhaytCore.Tags`.
    public func tagCounts(_ records: [JSONValue]) throws -> [GroupCount] {
        Tags.counts(records).map { GroupCount(name: $0.label, count: $0.count) }
    }

    /// The patch that files a record under a name — `{group, folder}`, both set.
    ///
    /// Shared rather than ported precisely because of `unify`: a name matching
    /// one the shop already uses adopts that spelling, so "saudi kings" typed
    /// into the box files a model with the Saudi Kings rather than beside them.
    /// `folder` is written alongside `group` because records from earlier builds
    /// have only `folder`, and `bedready-library.js` still reads it directly.
    public func fileUnderGroup(_ name: String, known: [String]) throws -> [String: JSONValue] {
        let patch: [String: JSONValue] = ["group": .string(name)]
        let knownNames: [String: JSONValue] = ["group": .array(known.map { .string($0) })]
        return try runtime.call("KhaytOrganise", "assign",
                                [JSONValue.object([:]), patch, knownNames],
                                as: [String: JSONValue].self)
    }

    /// The same, for what a thing IS rather than the set it belongs to.
    ///
    /// One field, not two: `assign` writes `group` AND `folder` for a group
    /// because of a sync decision the module header explains, and writes only
    /// `category` for a category because nothing older ever wrote a second
    /// spelling of it.
    public func fileUnderCategory(_ name: String, known: [String]) throws -> [String: JSONValue] {
        let patch: [String: JSONValue] = ["category": .string(name)]
        let knownNames: [String: JSONValue] = ["category": .array(known.map { .string($0) })]
        return try runtime.call("KhaytOrganise", "assign",
                                [JSONValue.object([:]), patch, knownNames],
                                as: [String: JSONValue].self)
    }

    /// Typed tags, reconciled against the ones the shop already uses.
    ///
    /// Takes what somebody typed — a comma-separated line, or a list — and
    /// returns the tags to store. A tag matching one already in use IS that tag
    /// and adopts its spelling; anything else is kept exactly as typed. Asked of
    /// `lib/tags.js` rather than written here because its own note says what
    /// happens otherwise: "resin", "Resin" and " resin" become three chips, each
    /// finding a third of the files, and nothing errors.
    /// Native since the port — `KhaytCore.Tags`.
    public func normaliseTags(_ typed: String, known: [String]) throws -> [String] {
        Tags.normalise(typed, known: known)
    }

    /// The name one record is filed under. `folder` wins over `group` — see the
    /// module header: it is a sync decision, not an accident.
    public func groupOf(_ record: JSONValue) throws -> String {
        try runtime.call("KhaytOrganise", "groupOf", [record], as: String.self)
    }

    // MARK: - Order progress

    /// How far along an order is, for the tracker a customer sees. An unknown
    /// status reports "started" rather than "nothing has happened".
    public func progressIndex(status: String) throws -> Int {
        OrderProgress.index(of: status)
    }

    /// Escape hatch for logic not yet given a typed method. Deliberately
    /// awkward to reach for: anything a screen needs twice belongs above.
    /// Every store field that holds a credential, from the same list the
    /// Electron app encrypts from. Not a Swift copy: a Swift copy is how the
    /// two apps come to disagree about which secrets are protected, and being
    /// on one list and not another has already leaked a webhook key here.
    ///
    /// `machines[].printerApi.apiKey` means "for every element of machines".
    public func secretPaths() throws -> [String] {
        try runtime.value("KhaytStoreSecretPaths", "SECRET_PATHS", as: [String].self)
    }

    /// Paths whose value is REMOVED, never kept (`DROP_PATHS`) — what
    /// `StoreScrub` mirrors for the write path.
    public func dropPaths() throws -> [String] {
        try runtime.value("KhaytStoreSecretPaths", "DROP_PATHS", as: [String].self)
    }

    // MARK: - Moving a job

    /// May this job move to `status`?
    ///
    /// This is the half of the status rules a screen that only SHOWS work
    /// needs: it is what greys out a drop target before anything is dragged
    /// onto it. Performing the move — stamping `completedAt`, deducting the
    /// filament and the packaging, settling the hold, moving the customer's
    /// tier — is `apply()` in the same module, and this app does not call it
    /// yet. The board shows where the work is piling up; the rules it would
    /// need to move a card now exist in one place rather than two.
    ///
    /// `orders` is the whole log because a WIP limit is a fact about a column,
    /// not about a job.
    public func statusGate(order: JSONValue, to status: String,
                           orders: [JSONValue],
                           settings: [String: JSONValue]) throws -> StatusGate {
        let ctx: JSONValue = .object(["orders": .array(orders), "settings": .object(settings)])
        return try runtime.call("KhaytOrderStatus", "gate",
                                [order, status, ctx], as: StatusGate.self)
    }

    /// Every column's answer at once, for the job about to be dragged.
    ///
    /// One crossing rather than seven. The board asks this the moment a card is
    /// picked up, so the columns that would refuse it can say so BEFORE it is
    /// dropped — `statusGate` above has always been able to answer that, and
    /// for as long as it existed nothing asked. A shop learnt which moves were
    /// allowed by making them and reading the error.
    ///
    /// Keyed by status. A status the module refuses to consider at all still
    /// gets an entry, because a missing key and a blocked column look the same
    /// to the caller and only one of them is true.
    public func statusGates(order: JSONValue, to statuses: [String],
                            orders: [JSONValue],
                            settings: [String: JSONValue]) throws -> [String: StatusGate] {
        try runtime.call2(#"""
        (function () {
          var ctx = { orders: ARG2, settings: ARG3 };
          var out = {};
          ARG1.forEach(function (status) {
            out[status] = globalThis.KhaytOrderStatus.gate(ARG0, status, ctx);
          });
          return out;
        })()
        """#, [order, .array(statuses.map { .string($0) }),
               .array(orders), .object(settings)], as: [String: StatusGate].self)
    }


    // MARK: - How wrong the shop's own estimates are

    /// One model, and what it really costs against what it is quoted at.
    ///
    /// The unit is the MODEL, not the order, and that is the whole point.
    /// Analytics can already say "your estimates run 12% short on average",
    /// which is true and useless: an order happened once, to one customer, at a
    /// price already charged. "This bracket is quoted at 41 g and 3.2 h; across
    /// four prints it took 48 g and 3.8 h" is a sentence that changes a price.
    public struct ModelVariance: Decodable, Sendable, Identifiable, Equatable {
        public let printFileId: String
        public let name: String
        /// How many finished prints this is drawn from.
        public let sampled: Int
        /// `good`, `fair` or `thin` — `lib/estimate-variance.js` decides where
        /// the lines are, so the two apps cannot disagree about what counts as
        /// enough evidence.
        public let confidence: String
        public let estGrams: Double?
        public let actGrams: Double?
        /// Null, never zero, when one side of the comparison is unknown.
        public let gramsDeltaPct: Double?
        public let estHours: Double?
        public let actHours: Double?
        public let hoursDeltaPct: Double?
        public let lastAt: String?
        public var id: String { printFileId }
    }

    /// The one sentence a row is worth, or nil when it has not earned one.
    public struct VarianceAdvice: Decodable, Sendable, Equatable {
        /// `time` or `filament` — whichever is further out.
        public let axis: String
        public let pct: Int
        public let sampled: Int
        public let confidence: String
    }

    /// Every model worth looking at, worst under-quoted first.
    ///
    /// MEASURED AND EXACT ONLY, and the module applies both filters: a typed
    /// actual is usually the estimate confirmed, so counting those would
    /// compare an estimate to itself and report a variance near zero — and a
    /// multi-part job's figures were divided to get here, so they are not
    /// evidence about any one model.
    ///
    /// That is why a busy shop can still see an empty panel, and why the screen
    /// says so in those words rather than "no data".
    public func estimateVariance(orders: [JSONValue],
                                 minSamples: Int = 2) throws -> [ModelVariance] {
        try runtime.call2(#"""
        globalThis.KhaytEstimateVariance.varianceByModel(ARG0, {
          allocate: globalThis.KhaytOrderFileLink.allocateActuals,
          compare: globalThis.KhaytPrinterActuals.compareToEstimate,
        }, { minSamples: ARG1 })
        """#, [.array(orders), .number(Double(minSamples))], as: [ModelVariance].self)
    }

    /// What to say about one of those rows, if anything.
    ///
    /// Only a model that is consistently UNDER-quoted earns a sentence. A shop
    /// that charges too much finds out from its customers; a panel that reports
    /// every 3% wobble as news is a panel nobody reads.
    public func varianceAdvice(_ row: ModelVariance, thresholdPct: Double = 10) throws -> VarianceAdvice? {
        try runtime.call2(#"""
        globalThis.KhaytEstimateVariance.advice(ARG0, { thresholdPct: ARG1 })
        """#, [encodeVarianceRow(row), .number(thresholdPct)], as: VarianceAdvice?.self)
    }

    /// The row, back the way the module wants it. Only the fields `advice`
    /// reads, because sending the rest would be inventing a contract.
    private func encodeVarianceRow(_ r: ModelVariance) -> JSONValue {
        .object([
            "sampled": .number(Double(r.sampled)),
            "confidence": .string(r.confidence),
            "gramsDeltaPct": r.gramsDeltaPct.map { JSONValue.number($0) } ?? .null,
            "hoursDeltaPct": r.hoursDeltaPct.map { JSONValue.number($0) } ?? .null,
        ])
    }


    // MARK: - How far each machine runs from its quote

    /// One machine's prints, measured against what they were quoted at.
    ///
    /// The unit is the MACHINE, which is the one `estimate-variance` cannot
    /// answer: it groups by model, so a shop with one slow printer sees every
    /// model on it read long and has no way to tell the printer from the prices.
    ///
    /// `hoursDeltaPct` is the MEDIAN of the per-job percentages, not the ratio
    /// of the totals. A ratio lets one forty-hour print outvote a dozen short
    /// ones, so a machine's verdict could be decided by the job least like the
    /// rest of its work.
    public struct MachineAccuracy: Decodable, Sendable, Identifiable, Equatable {
        public let machineId: String
        /// How many finished prints this is drawn from. Never rounded away: the
        /// measured-only filter excludes jobs, and a figure from two prints must
        /// not look like a figure from twenty.
        public let sampled: Int
        /// `good`, `fair` or `thin` — `estimate-variance.js` owns where the
        /// lines are, so this panel and the model panel agree about what counts
        /// as enough evidence.
        public let confidence: String
        public let estHours: Double?
        public let actHours: Double?
        /// Positive means the machine runs LONGER than quoted. Null, never zero,
        /// when a side is unknown.
        public let hoursDeltaPct: Double?
        public let lastAt: String?
        public var id: String { machineId }
    }

    /// Every machine that has measured itself, the one running furthest over
    /// its quote first.
    ///
    /// MEASURED ONLY. A printer has to have reported the duration: the
    /// completion dialog pre-fills the ESTIMATE, so counting typed actuals would
    /// compare an estimate to itself and report a machine as perfectly
    /// calibrated. That is why a busy shop can still see an empty panel, and why
    /// the screen says so in those words.
    public func machineAccuracy(orders: [JSONValue],
                                minSamples: Int = 1) throws -> [MachineAccuracy] {
        try runtime.call2(#"""
        globalThis.KhaytMachineAccuracy.accuracyByMachine(ARG0, {
          compare: globalThis.KhaytPrinterActuals.compareToEstimate,
          median: globalThis.KhaytEstimateVariance.median,
          confidence: globalThis.KhaytEstimateVariance.confidenceFor,
        }, { minSamples: ARG1 })
        """#, [.array(orders), .number(Double(minSamples))], as: [MachineAccuracy].self)
    }

    /// The whole shop in one figure, or nil when no printer has ever reported a
    /// duration.
    ///
    /// Nil and not zero — "every print landed on its estimate" and "nothing has
    /// ever been measured" are opposite states, and a headline of +0% for the
    /// second is the failure the module exists to end.
    ///
    /// It comes off the same readings as the breakdown, so the two cannot
    /// disagree. Jobs on no machine count here and not there: which machine to
    /// trust cannot be answered by a bucket holding all of them, and "how good
    /// are our estimates" does not need to know which one ran the job.
    public func shopAccuracy(orders: [JSONValue],
                             minSamples: Int = 1) throws -> MachineAccuracy? {
        try runtime.call2(#"""
        (() => {
          const r = globalThis.KhaytMachineAccuracy.accuracyOverall(ARG0, {
            compare: globalThis.KhaytPrinterActuals.compareToEstimate,
            median: globalThis.KhaytEstimateVariance.median,
            confidence: globalThis.KhaytEstimateVariance.confidenceFor,
          }, { minSamples: ARG1 });
          // The shop is not a machine and has no id; the shape is shared so one
          // view can draw either.
          return r ? { machineId: '', ...r } : null;
        })()
        """#, [.array(orders), .number(Double(minSamples))], as: MachineAccuracy?.self)
    }


    // MARK: - What the printer said this job took

    /// A completion's figures, offered for a job about to be marked done.
    ///
    /// `timeMeasured` and `weightMeasured` are separate because a printer can
    /// report one and not the other, and pretending otherwise in either
    /// direction is a lie: PrusaLink gives a duration and no filament, and
    /// OctoPrint's `job.filament` looks like a measurement and is the file's
    /// slicing estimate — identical at 1% and at 99%.
    public struct ActualsPrefill: Decodable, Sendable, Equatable {
        public let timeH: Double?
        public let weightG: Double?
        public let timeMeasured: Bool
        public let weightMeasured: Bool
        public let measured: Bool
        /// THE SLICER'S WORD, axis by axis — offered, never called measured.
        /// A Bambu reports no extrusion, so its grams (and its time, until
        /// Khayt has watched a whole job) are the sent file's figure for the
        /// plate that ran (`printer-actuals.prefillActuals`). Optional so a
        /// bundle older than the field still decodes.
        public var timeSliced: Bool? = nil
        public var weightSliced: Bool? = nil
        public var sliced: Bool? = nil
        /// Which plate the sliced figures are for.
        public var plate: Int? = nil
        /// Which instrument read them — `moonraker`, `octoprint`, `prusalink`.
        public let source: String?
        /// The job the figures belong to. Shown, not just carried: a completion
        /// stays offerable for 24 hours and a shop running five-hour jobs back
        /// to back will have started another long before that, so the numbers
        /// on screen can belong to the PREVIOUS print while wearing a
        /// "measured" label.
        public let filename: String?
        /// `too-old` or `nothing-measured`, when there is nothing to offer.
        public let staleReason: String?
    }

    /// The measured figures for one job, from what Khayt froze when the print
    /// ended — or the estimate, said to be the estimate.
    ///
    /// `completions` is the store's `printerCompletions`, which the Electron
    /// app persists on a timer. This app does not poll printers into that cache
    /// yet; it reads what is there, so a shop running both gets the measurement
    /// and a shop running only this one gets an honest "nothing measured".
    ///
    /// Matching on the printer's FILENAME is the only honest link between an
    /// order and a set of figures. Without one the newest completion is
    /// returned, which is right when a shop marks a job done as it finishes and
    /// wrong the moment two printers are busy — hence the filename on screen.
    public func actualsPrefill(completions: JSONValue, machineId: String,
                               filename: String?,
                               estimateHours: Double, estimateGrams: Double,
                               now: Date) throws -> ActualsPrefill {
        try runtime.call2(#"""
        (function () {
          var cache = globalThis.KhaytPollCache.restoreCompletions(ARG0);
          var entry = cache && cache[ARG1];
          var found = entry ? globalThis.KhaytPollCache.findCompletion(entry, { filename: ARG2 }) : null;
          return globalThis.KhaytPrinterActuals.prefillActuals({
            estimate: { printTime: ARG3, weightG: ARG4 },
            completion: found,
            now: ARG5,
          });
        })()
        """#,
                          [completions, .string(machineId),
                           filename.map(JSONValue.string) ?? .null,
                           .number(estimateHours), .number(estimateGrams),
                           .number(now.timeIntervalSince1970 * 1000)],
                          as: ActualsPrefill.self)
    }


    /// Fold one poll into a machine's cache, freezing a finished job's figures.
    ///
    /// `printer-poll-cache.mergePollSuccess` decides what a "finished job"
    /// is — the edge OUT of printing, where a pause does not count because a
    /// paused job is not over — and which reading to keep, preferring the one
    /// taken after the end because Moonraker and OctoPrint both hold a
    /// completed job's stats until the next print begins and the last poll
    /// before the end can be several percent short.
    ///
    /// None of that is worth a second opinion in Swift, and a second opinion is
    /// what a shop would get: Khayt writes this cache too, and the two apps
    /// have to agree about what a print used.
    public func mergePoll(previous: JSONValue, status: JSONValue, now: Date) throws -> JSONValue {
        try runtime.call2(#"""
        globalThis.KhaytPollCache.mergePollSuccess(ARG0, ARG1, ARG2)
        """#, [previous, status, .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// Did that merge just capture a job that was not there before?
    ///
    /// The question the caller actually has, because the answer decides whether
    /// a shop's book is written to. Asked of the module rather than by
    /// comparing timestamps here: "a job just ended" is its rule, and a poll
    /// re-merged by a caller must not read as a second completion.
    public func completionIsNew(before: JSONValue, after: JSONValue) throws -> Bool {
        try runtime.call2(#"""
        globalThis.KhaytPollCache.completionIsNew(ARG0, ARG1)
        """#, [before, after], as: Bool.self)
    }

    /// The part of a poll cache worth writing to disk: finished jobs, and
    /// nothing live.
    ///
    /// A saved STATUS would come back as a confident "Printing · 47%" for a
    /// machine that has been off all night, which is the exact failure the
    /// dashboard's freshness check exists to prevent — so the module refuses to
    /// carry one and this cannot be persuaded otherwise from here.
    public func completionsToPersist(_ cache: JSONValue) throws -> JSONValue {
        try runtime.call2(#"""
        globalThis.KhaytPollCache.completionsToPersist(ARG0)
        """#, [cache], as: JSONValue.self)
    }

    /// The book's saved completions and this session's, made one
    /// (`printer-poll-cache.mergePersisted`). A poller starts empty after a
    /// relaunch, so writing its own list over the book's threw away every
    /// measurement saved before the restart.
    public func mergePersistedCompletions(saved: JSONValue, mine: JSONValue) throws -> JSONValue {
        try runtime.call2(#"""
        globalThis.KhaytPollCache.mergePersisted(ARG0, ARG1)
        """#, [saved, mine], as: JSONValue.self)
    }


    // MARK: - The camera on a machine

    /// A machine's webcam settings, as `lib/webcam.js` keeps them.
    public struct Webcam: Codable, Sendable, Equatable {
        public var enabled: Bool
        public var snapshotUrl: String
        public var streamUrl: String
        public var rotate: Int
        public var flipH: Bool
        public var flipV: Bool

        public init(enabled: Bool = false, snapshotUrl: String = "", streamUrl: String = "",
                    rotate: Int = 0, flipH: Bool = false, flipV: Bool = false) {
            self.enabled = enabled; self.snapshotUrl = snapshotUrl; self.streamUrl = streamUrl
            self.rotate = rotate; self.flipH = flipH; self.flipV = flipV
        }
    }

    /// Whatever the owner typed, normalised and bounded — the module's own
    /// `sanitizeWebcam`, so a relative `/webcam/?action=snapshot` becomes an
    /// absolute URL against the printer's host exactly as it does in Khayt.
    public func sanitizeWebcam(_ input: JSONValue, printerApi: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytWebcam.sanitizeWebcam(ARG0, ARG1)",
                          [input, printerApi], as: JSONValue.self)
    }

    /// One camera address, normalised: `lib/webcam.js normalizeWebcamUrl`.
    /// '' is its refusal — a URL with credentials in it among them.
    public func normalizeWebcamUrl(_ url: String, printerApi: JSONValue) throws -> String {
        try runtime.call2("globalThis.KhaytWebcam.normalizeWebcamUrl(ARG0, ARG1)",
                          [.string(url), printerApi], as: String.self)
    }

    /// The addresses a printer of this family might serve a camera on, best
    /// first — plural, because one guess is demonstrably not enough. Checked
    /// against a Snapmaker U1 on stock firmware, the derived
    /// `:8080/?action=snapshot` reaches nothing while the nginx on port 80 does
    /// have a `/webcam/` route. Both conventions are real and the printer's
    /// answer does not say which it uses, so a probe decides.
    public func webcamCandidates(printerApi: JSONValue) throws -> [String] {
        try runtime.call2(#"""
        (globalThis.KhaytWebcam.webcamCandidates(ARG0) || [])
          .map(function (c) { return c && c.snapshotUrl; })
          .filter(Boolean)
        """#, [printerApi], as: [String].self)
    }

    /// Refused a webcam fetch, and why.
    public struct WebcamRefused: Error, CustomStringConvertible, Equatable {
        /// `host_mismatch`, `invalid_url`, `no_printer_host`, `bad_scheme`.
        public let reason: String
        public var description: String { "the camera address was refused: \(reason)" }
    }

    /// May a snapshot be fetched from this URL for this machine?
    ///
    /// THE ONE THAT MUST NOT BE SKIPPED. A camera lives on the LAN, so private
    /// addresses are allowed — which would be an open SSRF hole if the URL were
    /// free-form. The module pins it to the host already configured for the
    /// printer, and the owner does not choose that at fetch time.
    ///
    /// ── IT IS CALLED `assert…` AND IT DOES NOT THROW ─────────────────────
    ///
    /// `assertSameHostAsPrinter` RETURNS `{ ok, reason }`. The first version of
    /// this crossing called it, discarded the answer and returned `true`, so
    /// every address was allowed — the exact hole the function exists to close,
    /// reopened inside it. The name reads like a throw in most codebases; the
    /// module's own doc comment says otherwise and I read past it.
    ///
    /// So this throws, and returns nothing a caller could mistake for a
    /// verdict: `try` is the only way past it.
    public func assertWebcamHost(_ url: String, printerApi: JSONValue) throws {
        struct Verdict: Decodable { let ok: Bool; let reason: String? }
        let v = try runtime.call2("globalThis.KhaytWebcam.assertWebcamHostAllowed(ARG0, ARG1)",
                                  [.string(url), printerApi], as: Verdict.self)
        guard v.ok else { throw WebcamRefused(reason: v.reason ?? "refused") }
    }

    /// Is this response an image worth showing, or what is wrong with it?
    ///
    /// `nil` means yes. A reason means no, and `no_frame_yet` is NOT a fault:
    /// PrusaLink documents 204 as "No Content / No Error" and 503 as the camera
    /// being temporarily unavailable — a registered camera warming up. Both used
    /// to render as "Camera offline", which is the one thing they do not mean.
    public func checkSnapshot(status: Int, contentType: String?, contentLength: Int?) throws -> String? {
        struct Verdict: Decodable { let ok: Bool; let reason: String? }
        let v = try runtime.call2("globalThis.KhaytWebcam.checkSnapshotHeaders(ARG0, ARG1, ARG2)",
                                  [.number(Double(status)),
                                   contentType.map(JSONValue.string) ?? .null,
                                   contentLength.map { .number(Double($0)) } ?? .null],
                                  as: Verdict.self)
        return v.ok ? nil : (v.reason ?? "refused")
    }

    /// The credential headers a snapshot needs, mirroring what the status
    /// adapters already send for the same printer type. PrusaLink's camera
    /// endpoint answers 401 without a key, so a correct URL that sends nothing
    /// always fails.
    public func webcamAuthHeaders(printerApi: JSONValue) throws -> [String: String] {
        try runtime.call2("globalThis.KhaytWebcam.authHeadersFor(ARG0)",
                          [printerApi], as: [String: String].self)
    }

    // MARK: - Finding a camera the printer does not announce

    /// One step of `lib/webcam.js discoverySteps`: either a still to try
    /// (`snapshotUrl`) or a list to ask the printer for (`listUrl`).
    public struct CameraStep: Codable, Sendable, Equatable {
        /// `configured` | `printer_list` | `camera_files` | `guess`.
        public let source: String
        public let snapshotUrl: String?
        public let listUrl: String?
    }

    /// The order a camera is looked for in: the saved one, what the printer
    /// says, a vendor's known file (Snapmaker's `monitor.jpg`), the guesses.
    public func cameraDiscoverySteps(printerApi: JSONValue, webcam: JSONValue) throws -> [CameraStep] {
        try runtime.call2("globalThis.KhaytWebcam.discoverySteps(ARG0, ARG1)",
                          [printerApi, webcam], as: [CameraStep].self)
    }

    /// A camera to try, out of what a step's list returned.
    public struct CameraCandidate: Codable, Sendable, Equatable {
        public let snapshotUrl: String
        public let streamUrl: String?
        public let flipH: Bool?
        public let flipV: Bool?
        public let rotate: Int?
        /// `snapmaker` for the U1's `monitor.jpg`; nil otherwise.
        public let vendor: String?
    }

    public func cameraCandidate(step: CameraStep, body: JSONValue, printerApi: JSONValue) throws -> CameraCandidate? {
        let s = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(step))
        return try runtime.call2("globalThis.KhaytWebcam.candidateFromStep(ARG0, ARG1, ARG2)",
                                 [s, body, printerApi], as: CameraCandidate?.self)
    }

    /// How old a still is and whether the camera is paused — judged on the
    /// printer's own clock (`Last-Modified` against the same reply's `Date`).
    public struct StillAge: Decodable, Sendable, Equatable {
        public let ageS: Double?
        public let paused: Bool
    }

    public func stillAge(lastModified: String?, date: String?, now: Date) throws -> StillAge {
        try runtime.call2("globalThis.KhaytWebcam.stillAge(ARG0)",
                          [.object(["lastModified": lastModified.map(JSONValue.string) ?? .null,
                                    "date": date.map(JSONValue.string) ?? .null,
                                    "nowMs": .number((now.timeIntervalSince1970 * 1000).rounded())])],
                          as: StillAge.self)
    }

    /// `same` | `enable` | `replace` | `new`, or nil — see `suggestionFor`.
    public func cameraSuggestion(saved: JSONValue, found: String) throws -> String? {
        try runtime.call2("globalThis.KhaytWebcam.suggestionFor(ARG0, ARG1)",
                          [saved, .object(["snapshotUrl": .string(found)])], as: String?.self)
    }

    // MARK: - A print's timelapse, where the printer keeps it

    /// The video (and cover) a finished Moonraker job recorded, matched by
    /// name and start time against the camera folder's listing.
    public struct TimelapseMatch: Codable, Sendable, Equatable {
        public let video: String
        public let cover: String?
        public let bytes: Double?

        public init(video: String, cover: String?, bytes: Double?) {
            self.video = video; self.cover = cover; self.bytes = bytes
        }
    }

    public func matchTimelapse(job: JSONValue, files: JSONValue) throws -> TimelapseMatch? {
        try runtime.call2("globalThis.KhaytWebcam.matchTimelapse(ARG0, ARG1)",
                          [job, files], as: TimelapseMatch?.self)
    }

    /// What a job keeps: the machine and the file names, never a URL.
    public func timelapseRecord(machineId: String, match: TimelapseMatch, at: String) throws -> JSONValue {
        let m = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(match))
        return try runtime.call2("globalThis.KhaytWebcam.timelapseRecord(ARG0, ARG1, ARG2)",
                                 [.string(machineId), m, .string(at)], as: JSONValue.self)
    }

    /// Where to watch a job's timelapse now, resolved against the machine.
    public struct TimelapseLink: Decodable, Sendable, Equatable {
        public let machineId: String
        public let videoUrl: String
        public let coverUrl: String?
        public let bytes: Double?
    }

    public func timelapseLink(order: JSONValue, machine: JSONValue) throws -> TimelapseLink? {
        try runtime.call2("globalThis.KhaytWebcam.timelapseLink(ARG0, ARG1)",
                          [order, machine], as: TimelapseLink?.self)
    }


    // MARK: - The printer's own photo at the end of a print

    /// One poll folded into the finish memory, and whether to take the photo.
    public struct FinishTrack: Decodable, Sendable {
        public let memo: JSONValue
        /// True only on the edge into a FINISHED print — once per print.
        public let capture: Bool
        /// 'finished' | 'failed' | 'cancelled', or nil when nothing ended.
        public let outcome: String?
        /// The file that was printing, as the printer knew it.
        public let filename: String
        /// How long the job ran by the printer's own counter, on an edge; nil
        /// when there is no edge or the printer never said.
        public let durationS: Double?
    }

    /// `print-finish-photo.track`: the edge, the outcome and the memory are
    /// all the module's, so a finish is decided the same way in both apps.
    ///
    /// `missed`: this device was not watching when the job ended (the memo is
    /// from before a relaunch), so an idle printer that names no outcome is
    /// `unknown`, not a guess — ask `printFinishFromHistory`.
    public func printFinishTrack(memo: JSONValue, machineId: String,
                                 status: JSONValue, missed: Bool = false) throws -> FinishTrack {
        try runtime.call2("globalThis.KhaytPrintFinishPhoto.track(ARG0, ARG1, ARG2, { missed: ARG3 })",
                          [memo, .string(machineId), status, .bool(missed)], as: FinishTrack.self)
    }

    /// How a job really ended, by the printer's own history.
    public struct FinishFromHistory: Decodable, Sendable, Equatable {
        /// `finished` | `failed` | `cancelled`.
        public let outcome: String
        /// ISO, or "" when the printer did not say.
        public let endedAt: String
    }

    /// `print-finish-photo.fromHistory`: the newest job in `jobs`
    /// (`printerHistoryJobs`) for `filename` with an ending status, or nil.
    public func printFinishFromHistory(jobs: [JSONValue], filename: String) throws -> FinishFromHistory? {
        try runtime.call2("globalThis.KhaytPrintFinishPhoto.fromHistory(ARG0, ARG1)",
                          [.array(jobs), .string(filename)], as: FinishFromHistory?.self)
    }

    /// The job a finished print belongs to, or nil when the book cannot say
    /// without guessing.
    public func printFinishJob(printLog: [JSONValue], machineId: String,
                               filename: String) throws -> String? {
        try runtime.call2("globalThis.KhaytPrintFinishPhoto.jobFor(ARG0, ARG1, ARG2)",
                          [.array(printLog), .string(machineId), .string(filename)],
                          as: String?.self)
    }

    // MARK: - Which machine printed a job (`lib/print-runs.js`)

    /// The fields a send writes onto a job, or nil when it writes none (a
    /// finished job, no machine). A `plannedMachineId` of `.null` means the
    /// key comes OFF the record.
    public func printRunFields(order: JSONValue, machineId: String, at: String,
                               started: Bool, file: String, sentAs: String = "") throws -> [String: JSONValue]? {
        try runtime.call2("globalThis.KhaytPrintRuns.fields(ARG0, ARG1)",
                          [order, .object(["machineId": .string(machineId), "at": .string(at),
                                           "started": .bool(started), "file": .string(file),
                                           // The name it was given on the printer (`PrinterSend.Sent.remoteName`).
                                           "sentAs": .string(sentAs)])],
                          as: [String: JSONValue]?.self)
    }

    /// Where a job last went, the plan it departed from, and the sends before.
    public struct PrintedOn: Decodable, Sendable, Equatable {
        public struct Run: Decodable, Sendable, Equatable {
            public let machineId: String
            public let at: String
            public let started: Bool
        }
        public let machineId: String
        public let at: String
        public let started: Bool
        public let file: String?
        public let planned: String?
        public let earlier: [Run]
    }

    /// Nil for a job this app never sent anywhere — every book on disk today.
    public func printedOn(order: JSONValue) throws -> PrintedOn? {
        try runtime.call2("globalThis.KhaytPrintRuns.printedOn(ARG0)", [order], as: PrintedOn?.self)
    }

    // MARK: - What a print drew from the wall (`lib/print-energy.js`)

    /// One metered print, as the plug readings added up.
    public struct EnergyReading: Codable, Sendable, Equatable {
        public let wh: Double
        public let coveredS: Double
        public let spanS: Double
        /// Covered seconds over the span watched: below 0.8 it is not used to cost.
        public let coverage: Double
        public let samples: Int
        public let gaps: Int

        public init(wh: Double, coveredS: Double, spanS: Double, coverage: Double, samples: Int, gaps: Int) {
            self.wh = wh; self.coveredS = coveredS; self.spanS = spanS
            self.coverage = coverage; self.samples = samples; self.gaps = gaps
        }

        public var json: JSONValue {
            .object(["wh": .number(wh), "coveredS": .number(coveredS), "spanS": .number(spanS),
                     "coverage": .number(coverage), "samples": .number(Double(samples)),
                     "gaps": .number(Double(gaps))])
        }
    }

    public struct EnergyTick: Decodable, Sendable {
        public let memo: JSONValue
        /// Why a meter was abandoned — `new-file`, `stale`, `shared` — or nil.
        public let reason: String?
    }

    public struct EnergyTaken: Decodable, Sendable {
        public let memo: JSONValue
        public let reading: EnergyReading?
    }

    /// Fold one plug reading into a machine's meter. `sample` is
    /// `{ at (ms), watts, state, filename }`: the plug's watts beside the
    /// PRINTER's state and file at that moment.
    public func energyTick(memo: JSONValue, machineId: String, sample: JSONValue,
                           shared: Bool) throws -> EnergyTick {
        try runtime.call2("globalThis.KhaytPrintEnergy.tick(ARG0, ARG1, ARG2, { shared: ARG3 })",
                          [memo, .string(machineId), sample, .bool(shared)], as: EnergyTick.self)
    }

    /// Take a machine's meter out at the end of a print.
    public func energyTake(memo: JSONValue, machineId: String) throws -> EnergyTaken {
        try runtime.call2("globalThis.KhaytPrintEnergy.take(ARG0, ARG1)",
                          [memo, .string(machineId)], as: EnergyTaken.self)
    }

    /// The fields a metered print writes onto its job: `actualEnergyWh` and
    /// `actualEnergy` (what it rests on).
    public func energyJobFields(_ reading: EnergyReading, at: String) throws -> [String: JSONValue] {
        try runtime.call2("globalThis.KhaytPrintEnergy.jobFields(ARG0, ARG1) || {}",
                          [reading.json, .string(at)], as: [String: JSONValue].self)
    }

    /// Machines sharing one plug with another: never metered, since a sum
    /// cannot be split between two printers.
    public func sharedPlugIds(machines: [JSONValue]) throws -> [String] {
        try runtime.call2("globalThis.KhaytPrintEnergy.sharedPlugIds(ARG0)",
                          [.array(machines)], as: [String].self)
    }

    /// A machine's wattage from what its plug measured, or nil below three
    /// metered prints.
    public struct PowerSuggestion: Decodable, Sendable, Equatable {
        public let watts: Double
        public let basedOn: Int
        public let hours: Double
        public let wh: Double
    }

    public func suggestPowerDraw(printLog: [JSONValue], machineId: String) throws -> PowerSuggestion? {
        try runtime.call2("globalThis.KhaytPrintEnergy.suggestPowerDraw(ARG0, ARG1)",
                          [.array(printLog), .string(machineId)], as: PowerSuggestion?.self)
    }

    /// Electricity quoted against electricity metered, per machine — for the
    /// actuals screens only. The P&L carries the real bill as an expense.
    public struct MachinePower: Decodable, Sendable, Equatable, Identifiable {
        public let machineId: String
        public let sampled: Int
        public let wh: Double
        public let estCost: Double
        public let actCost: Double
        public let deltaPct: Double?
        public var id: String { machineId }
    }

    ///
    /// `settings` carries the shop's own tariff (`settings.elecRate`), which
    /// every machine is charged at — there is no preset here to say otherwise.
    public func powerByMachine(orders: [JSONValue], machines: [JSONValue],
                               settings: [String: JSONValue] = [:]) throws -> [MachinePower] {
        try runtime.call2("""
            (function (orders, machines, settings) {
              var byId = {};
              (machines || []).forEach(function (m) { if (m && m.id) byId[m.id] = m; });
              return globalThis.KhaytPrintEnergy.powerByMachine(orders, function (id) {
                return globalThis.KhaytPrintRates.ratesFor({ machine: byId[id] || null, settings: settings });
              });
            })(ARG0, ARG1, ARG2)
            """, [.array(orders), .array(machines), .object(settings)], as: [MachinePower].self)
    }

    /// The waste log's three costs summed — filament, machine time, power —
    /// for the Waste screen. Information, not a P&L figure.
    public struct FailedCostTotals: Decodable, Sendable, Equatable {
        public let material: Double
        public let machine: Double
        public let power: Double
        public let full: Double
        public let energyWh: Double
        /// Rows carrying the breakdown; older rows are filament only.
        public let costed: Int
    }

    public func failedCostTotals(wasteLog: [JSONValue]) throws -> FailedCostTotals {
        try runtime.call2("globalThis.KhaytFailedPrintCost.totals(ARG0)",
                          [.array(wasteLog)], as: FailedCostTotals.self)
    }

    /// One group of the waste log — a printer, a material or a customer —
    /// and what its failures cost (`KhaytFailedPrintCost.byGroup`). `key` is
    /// nil, and `unknown` true, for the one group of rows the link could not
    /// be followed for; its `label` is English and the caller words it.
    public struct FailedCostGroup: Decodable, Sendable, Equatable, Identifiable {
        public let key: String?
        public let label: String
        public let full: Double
        public let material: Double
        public let machine: Double
        public let power: Double
        public let count: Int
        public let unknown: Bool
        public var id: String { key ?? "\u{0}unknown" }
    }

    /// Where the failures cost: the waste log grouped `by` "machine",
    /// "material" or "customer", biggest full cost first. The same "full"
    /// as `failedCostTotals`, so the groups add up to its total.
    public func failedCostByGroup(wasteLog: [JSONValue], by: String,
                                  orders: [JSONValue], machines: [JSONValue],
                                  spools: [JSONValue], clients: [JSONValue] = []) throws -> [FailedCostGroup] {
        try runtime.call2(
            "globalThis.KhaytFailedPrintCost.byGroup(ARG0, {by: ARG1, orders: ARG2, machines: ARG3, spools: ARG4, clients: ARG5})",
            [.array(wasteLog), .string(by), .array(orders), .array(machines), .array(spools), .array(clients)],
            as: [FailedCostGroup].self)
    }

    /// A picture appended to a product through `product-images.addImage`.
    public struct ProductImageAdded: Decodable, Sendable {
        public let product: JSONValue
        public let image: ProductImage
        /// False when that exact picture was already on the product.
        public let added: Bool
    }

    public func addProductImage(_ product: JSONValue, image: JSONValue) throws -> ProductImageAdded {
        try runtime.call2("globalThis.KhaytProductImages.addImage(ARG0, ARG1)",
                          [product, image], as: ProductImageAdded.self)
    }


    // MARK: - What each machine earned

    /// One machine's quarter, or month, or whatever range the caller filtered.
    public struct MachineProfit: Decodable, Sendable, Identifiable, Equatable {
        public let machineId: String
        public let name: String
        public let color: String
        public let jobs: Int
        public let revenue: Double
        public let materialCost: Double
        /// Expenses filed against one of this machine's orders.
        public let linkedExpenses: Double
        /// Labour logged against this machine's orders, at the rate frozen
        /// when it was logged. Optional: an older bundle has no such field.
        public let labour: Double?
        public let maintenance: Double
        /// What the machine lost in value over the range — the one place its
        /// wear is counted (lib/depreciation.js). Optional: an older bundle
        /// has no such field, and a machine without depreciation set has 0.
        public let depreciation: Double?
        public let net: Double
        /// NULL for a machine that earned nothing. Not zero — zero reads as
        /// "broke even", and the truth is that there is no answer.
        public let marginPct: Double?
        /// Hours this machine was busy — what the prints TOOK where that was
        /// measured, falling back to what they were quoted at.
        public let hours: Double
        /// How many of those jobs carried a measured duration, so a figure
        /// mostly built from estimates can say so instead of implying it was
        /// weighed.
        public let measured: Int
        /// What the shop wanted this machine to run, per day. Nil when nobody
        /// has said.
        public let targetHoursPerDay: Double?
        /// Hours run against hours wanted, and NEVER capped at 100 — a printer
        /// running half as much again as it is meant to is the finding, not an
        /// overflow to hide. Nil when there is no target or no range to divide
        /// by; zero would read as idle.
        public let utilisationPct: Double?
        public var id: String { machineId }
    }

    public struct MachineProfitTotals: Decodable, Sendable, Equatable {
        public let jobs: Int
        public let revenue: Double
        public let materialCost: Double
        public let linkedExpenses: Double
        public let labour: Double?
        public let maintenance: Double
        public let depreciation: Double?
        public let net: Double
        public let hours: Double
        public let measured: Int
    }

    public struct MachineProfitReport: Decodable, Sendable, Equatable {
        public let rows: [MachineProfit]
        public let totals: MachineProfitTotals
    }

    /// What each machine earned, and what it cost to keep earning it.
    ///
    /// THE RANGE IS THE CALLER'S. The module does not know what one is, and all
    /// four collections have to be filtered THE SAME WAY before they go in —
    /// that symmetry is a bug this code already carries a note about, where
    /// maintenance was filtered by calendar year while revenue was filtered by
    /// the chosen range, so "This month" charged January's belt overhaul
    /// against July's revenue and a profitable printer read as loss-making.
    ///
    /// Revenue and part cost come from `order-money` and `calculator-cost`, the
    /// same two rules the rest of this app's money comes from, so a machine's
    /// share of a quarter cannot disagree with the quarter.
    public func machineProfit(machines: [JSONValue], completed: [JSONValue],
                              expenses: [JSONValue], maintenance: [JSONValue],
                              settings: [String: JSONValue], clients: [JSONValue],
                              unassigned: String,
                              range: (from: String, to: String)? = nil,
                              recentMonthlyHours: [String: Double] = [:],
                              days: Int = 0,
                              inventory: [JSONValue] = [],
                              orders: [JSONValue]? = nil,
                              timeEntries: [JSONValue] = []) throws -> MachineProfitReport {
        // `timeEntries` is the time log filtered to the range like the four
        // above: a job's logged labour is charged to its machine.
        // `range` is the period the four were filtered to, as book days — what
        // a straight-line machine's depreciation is pro-rated over.
        //
        // `inventory` is the shelf, which `stockShare` needs to tell what was
        // stocked from what was bought for the job — without it the split was
        // not the one Reports' P&L makes (`pnlByPeriod` is handed it too).
        //
        // `orders` is the WHOLE book: with it a perHour machine is charged
        // exactly what the shop P&L charges it — nothing for hours before it
        // was bought, nothing past its life (lib/machine-pl.js).
        let span: JSONValue = range.map { .object(["from": .string($0.from), "to": .string($0.to)]) } ?? .null
        return try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG4, clients: ARG5, inventory: ARG10 };
          var input = {
            machines: ARG0, completed: ARG1, expenses: ARG2,
            maintenance: ARG3, unassigned: ARG6, days: ARG7,
            range: ARG8, recentMonthlyHours: ARG9, timeEntries: ARG12,
            // Linked expenses net of reclaimable tax, as the P&L.
            settings: ARG4,
          };
          if (Array.isArray(ARG11)) input.orders = ARG11;
          return globalThis.KhaytMachinePL.machineProfit(input, {
            revenueOf: function (o) { return globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx); },
            // WHAT WAS STOCKED, as the shop's P&L counts it (lib/pnl-report.js
            // stockShare): the machine's wear reaches this report once, as its
            // depreciation line, and not a second time inside material cost.
            partCostOf: function (p) {
              return globalThis.KhaytCalculatorCost.partTotalCost(p, ctx)
                * globalThis.KhaytPnl.stockShare({ parts: [p] }, ctx);
            },
          });
        })()
        """#,
                          [.array(machines), .array(completed), .array(expenses),
                           .array(maintenance), .object(settings), .array(clients),
                           .string(unassigned), .number(Double(days)), span,
                           .object(recentMonthlyHours.mapValues { .number($0) }),
                           .array(inventory), orders.map { .array($0) } ?? .null,
                           .array(timeEntries)],
                          as: MachineProfitReport.self)
    }

    // MARK: - The desktop's reports, from the desktop's rules

    /// Profit by filament and material usage by month — `lib/filament-report.js`,
    /// the module the other app's dashboard draws both from.
    ///
    /// Revenue is what each order EARNED (`orderEarnedBase`: net of tax, in
    /// the shop's currency), the figure every other money screen uses.
    /// `months` is the window in book months (`Calendar.book.monthKeys`).
    public func filamentReport(orders: [JSONValue], inventory: [JSONValue],
                               settings: [String: JSONValue], clients: [JSONValue],
                               months: [String]) throws -> FilamentReport {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG2, clients: ARG3 };
          return {
            rows: KhaytFilamentReport.profitByFilament(ARG0, ARG1, {
              revenueOf: function (o) { return KhaytOrderMoney.orderEarnedBase(o, ctx); },
            }),
            usage: KhaytFilamentReport.materialUsage(ARG1, ARG4, { limit: 6 }),
            months: ARG4,
          };
        })()
        """#, [.array(orders), .array(inventory), .object(settings), .array(clients),
               .array(months.map { .string($0) })],
           as: FilamentReport.self)
    }

    /// Six months of revenue against spending, and the margin, from the P&L
    /// by month — `lib/pnl-trend.js` over `pnlByPeriod`, as the other app's
    /// two trend charts. `input` is the shop's P&L inputs; its granularity
    /// and span are replaced (every month, the whole book).
    public func pnlTrend(_ input: PnlInputs, months: [String]) throws -> [PnlTrendMonth] {
        var asked = input
        asked.granularity = "month"
        asked.from = nil
        asked.to = nil
        return try runtime.call2(
            "(function(){var rows = KhaytPnl.pnlByPeriod(ARG0, ARG1, \(PnlInputs.context));"
          + " var t = KhaytPnlTrend.monthlyTrend(rows, ARG13), m = KhaytPnlTrend.marginTrend(rows, ARG13);"
          + " return t.map(function (r, i) { return { month: r.month, revenue: r.revenue,"
          + " expenses: r.expenses, profit: r.profit, marginPct: m[i].marginPct }; });})()",
            asked.arguments + [.array(months.map { .string($0) })],
            as: [PnlTrendMonth].self)
    }

    /// Twelve weeks of finished work by weekday — `lib/completion-heatmap.js`.
    /// `orders` is already filtered to the period the page shows.
    public func completionHeatmap(orders: [JSONValue], now: Date) throws -> CompletionHeatmap {
        try runtime.call2(#"""
        (function () {
          var h = KhaytCompletionHeatmap.heatmap(ARG0, { now: ARG1 });
          h.intensity = h.matrix.map(function (row) {
            return row.map(function (n) { return KhaytCompletionHeatmap.intensity(n, h.maxVal); });
          });
          return h;
        })()
        """#, [.array(orders), .number(now.timeIntervalSince1970 * 1000)],
           as: CompletionHeatmap.self)
    }

    /// The box-form VAT return for `from`…`to` and its one-page document —
    /// `lib/vat-return.js`, the module the other app's "Export VAT Return"
    /// prints. Revenue is `orderNetRevenueBase` there and here; the currency
    /// mark is the shared table's, as the other app's `currencySymbol`.
    public func vatReturn(orders: [JSONValue], expenses: [JSONValue],
                          settings: [String: JSONValue], clients: [JSONValue],
                          currencies: [String: JSONValue], from: String, to: String,
                          shopName: String, periodTitle: String) throws -> VatReturnDocument {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG2, clients: ARG3 };
          var known = (ARG4 && Object.keys(ARG4).length) ? ARG4 : undefined;
          var b = KhaytVatReturn.boxes(ARG0, ARG1, {
            settings: ARG2, clients: ARG3, currencies: known, from: ARG5, to: ARG6,
            revenueOf: function (o) { return KhaytOrderMoney.orderNetRevenueBase(o, ctx, known); },
          });
          var table = (globalThis.KhaytCurrencies && KhaytCurrencies.CURRENCIES) || {};
          var cur = table[(ARG2 || {}).currency] || table.SAR || { symbol: '' };
          b.html = KhaytVatReturn.html(b, { shopName: ARG7, periodTitle: ARG8, currencySymbol: cur.symbol });
          return b;
        })()
        """#, [.array(orders), .array(expenses), .object(settings), .array(clients),
               .object(currencies), .string(from), .string(to), .string(shopName),
               .string(periodTitle)],
           as: VatReturnDocument.self)
    }

    /// The shopping list from the reorder points — `lib/reorder.js
    /// shoppingList`, low spools picked by `KhaytOrderDeduction.isLowStock`
    /// (the shelf's own badge rule), and its text to copy.
    public func shoppingList(spools: [JSONValue], suppliers: [JSONValue],
                             settings: [String: JSONValue], noSupplier: String,
                             title: String) throws -> ShoppingList {
        try runtime.call2(#"""
        (function () {
          var groups = KhaytReorder.shoppingList(ARG0, ARG1, {
            isLow: function (s) { return KhaytOrderDeduction.isLowStock(s, ARG2); },
            noSupplier: ARG3,
          });
          return { groups: groups, text: KhaytReorder.shoppingListText(groups, ARG4) };
        })()
        """#, [.array(spools), .array(suppliers), .object(settings), .string(noSupplier),
               .string(title)],
           as: ShoppingList.self)
    }

    /// A test print logged against a spool — `lib/test-prints.js`: the row in
    /// the desktop's fields, and the spool with any filament it used taken off
    /// and its usage line written (lot stamped, as a recall reads it).
    public func addTestPrint(_ testPrints: [JSONValue], spool: JSONValue,
                             raw: [String: JSONValue], id: String,
                             today: String) throws -> TestPrintChange {
        try runtime.call2(#"""
        (function () {
          var input = KhaytTestPrints.normalize(ARG2, ARG4);
          return KhaytTestPrints.addTestPrint(ARG0, ARG1, input, { id: ARG3 });
        })()
        """#, [.array(testPrints), spool, .object(raw), .string(id), .string(today)],
           as: TestPrintChange.self)
    }

    /// A test print taken off the log, its grams put back on the spool.
    public func removeTestPrint(_ testPrints: [JSONValue], spool: JSONValue?,
                                id: String) throws -> TestPrintChange {
        try runtime.call2("KhaytTestPrints.removeTestPrint(ARG0, ARG1, ARG2)",
                          [.array(testPrints), spool ?? .null, .string(id)],
                          as: TestPrintChange.self)
    }

    // MARK: - Finding a printer

    /// A printer the network answered for.
    public struct FoundPrinter: Codable, Sendable, Hashable, Identifiable {
        public let name: String
        public let host: String
        public let port: Int?
        public let vendor: String?
        /// The serial the printer announced, when it announced one.
        ///
        /// `printer-discovery.js` has always read this from the TXT record and
        /// this struct has always dropped it, because Swift's `Decodable`
        /// ignores a key nobody declared. It is the ONE thing about a printer a
        /// DHCP lease cannot change, so `printer-relocate.js` cannot repair a
        /// moved machine without it.
        public let serial: String?
        public let firmware: String?
        /// The Khayt `printerApi.type` to pre-select, or nil when Khayt can
        /// recognise the machine and cannot yet talk to it — which the screen
        /// says rather than pretending.
        public let connection: String?
        public let catalogId: String?
        public let service: String?
        public var id: String { host + ":" + String(port ?? 0) + name }
    }

    /// The service types worth asking about, from the shared list.
    public func discoveryServices() throws -> [String] {
        try runtime.value("KhaytPrinterDiscovery", "SERVICE_NAMES", as: [String].self)
    }

    /// The query to put on the wire, as bytes.
    ///
    /// `unicast` sets the QU bit, asking responders to answer straight back to
    /// our port. Some devices honour it and some only ever multicast — the
    /// Prusa CORE One is in the second group — so a caller must ALSO join the
    /// group to hear everyone. That was learned from real hardware: with QU
    /// alone the Snapmaker answered and the Prusa did not.
    public func mdnsQuery(unicast: Bool = false) throws -> [UInt8] {
        let numbers: [Double] = try runtime.call2("""
            Array.from(KhaytMdns.encodeQuery(KhaytPrinterDiscovery.SERVICE_NAMES,
                                             { unicast: ARG0 }))
            """, [.bool(unicast)], as: [Double].self)
        return numbers.map { UInt8(clamping: Int($0)) }
    }

    /// The same rule, from records the SYSTEM resolved rather than packets we
    /// decoded ourselves.
    ///
    /// ── WHY THE MAC DOES NOT PUT ITS OWN QUERY ON THE WIRE ────────────────
    ///
    /// Raw multicast is unreliable on exactly the macOS this app requires.
    /// Apple's own DTS describes local network privacy failing closed on an IPC
    /// timing bug: multicast stops after a reboot, the denial is CACHED until
    /// the Mac restarts or somebody toggles the switch in System Settings, and
    /// several copies of the same app on one machine make it worse. It is fixed
    /// in 26.5; this app's floor is 26.0.
    ///
    /// `NWBrowser` asks `mDNSResponder`, which already holds the multicast, so
    /// none of that applies. What crosses here is the same PTR/SRV/TXT/A shape
    /// the codec would have produced — so the part that decides what a device
    /// IS stays shared with the other app, and only the transport differs.
    public func printersFrom(records: [JSONValue]) throws -> [FoundPrinter] {
        try runtime.call2("KhaytPrinterDiscovery.discoverFromRecords(ARG0)",
                          [.array(records)], as: [FoundPrinter].self)
    }

    /// Turn whatever came back into printers worth offering.
    ///
    /// Every packet is passed in at once rather than one at a time: a device's
    /// address, port and TXT record routinely arrive in different datagrams,
    /// and `collectDevices` is what stitches them together.
    public func printersFound(in packets: [[UInt8]]) throws -> [FoundPrinter] {
        let payload = JSONValue.array(packets.map { packet in
            .array(packet.map { .number(Double($0)) })
        })
        return try runtime.call2("""
            (function (packets) {
              var records = [];
              for (var i = 0; i < packets.length; i++) {
                records = records.concat(KhaytMdns.decodeMessage(packets[i]));
              }
              return KhaytPrinterDiscovery.discoverFromRecords(records);
            })(ARG0)
            """, [payload], as: [FoundPrinter].self)
    }

    // MARK: - What a model would cost before it is sliced

    /// A weight and a time for a mesh nobody has sliced.
    public struct MeshEstimate: Decodable, Sendable, Hashable {
        public let grams: Double
        /// HOURS.
        public let hours: Double
        /// `shop` or a machine id when the rate was learned for one machine,
        /// or nil when Khayt is using its own default rate.
        public let scope: String?
        /// How many measured jobs the rate came from. Nil when uncalibrated.
        public let jobs: Int?
        /// The rate actually used, grams per hour.
        public let gramsPerHour: Double?
        /// True when the rule does not stand behind these figures — either the
        /// model could not be measured, or it is so nearly all wall that the
        /// shell model stops describing it. Its own words: "Callers that show
        /// this number to anyone must check `reliable` and say so."
        public let shellUnreliable: Bool
        /// `surface-area` when the shell came from the mesh, `assumed` when it
        /// did not — "a number nobody can attribute is a number nobody can
        /// check".
        public let shellSource: String?

        /// Learned from this shop's own printers rather than guessed.
        public var isCalibrated: Bool { (jobs ?? 0) > 0 }
    }

    /// Estimate a mesh, using the shop's measured rate where it has one.
    ///
    /// ── WHY THE RATE IS LEARNED AND NOT ASKED FOR ──────────────────────────
    ///
    /// `stl-estimate.js` needs five constants. Four are the shop's own
    /// settings; the fifth — effective volumetric throughput including travel
    /// and acceleration — is not a number anybody knows about their own
    /// printer, and it had been 8 mm³/s for everyone since the estimator was
    /// written.
    ///
    /// It does not have to be guessed. Density and throughput only ever appear
    /// multiplied together in the time calculation, and that product is GRAMS
    /// PER HOUR — which every job that reported both its weight and its
    /// duration has measured directly. So the two hardest constants collapse
    /// into one number the shop's own history already contains.
    ///
    /// `orders` is the print log. The rule refuses to learn from a job nobody
    /// measured, from an apportioned one, from a single sample, or from
    /// machines whose rates disagree — so an uncalibrated answer is a real
    /// answer and says so.
    public func estimateMesh(volumeMm3: Double, areaMm2: Double,
                             bbox: (x: Double, y: Double, z: Double),
                             settings: [String: JSONValue],
                             orders: [JSONValue]) throws -> MeshEstimate {
        try runtime.call2("""
            (function (a) {
              var opts = KhaytStl.fromSettings(a.settings || {});
              var cal = KhaytEstimateCalibration.calibrate(a.orders || [], {
                allocate: KhaytOrderFileLink && KhaytOrderFileLink.allocateActuals,
              }, {});
              // The learned rate replaces the pair it is the product of; the
              // rule owns how, so this asks rather than dividing it out here.
              var used = cal ? KhaytEstimateCalibration.applyCalibration(opts, cal) : opts;
              // THE BOX IS NOT OPTIONAL. `reliable` is false unless the
              // volume AND all three dimensions are finite — because that flag
              // guards a figure shown to CUSTOMERS, and "an unmeasurable model
              // was quoted as free". Omitting it made every model report itself
              // unreliable, and the screen explained that with the wrong reason.
              var e = KhaytStl.estimateFromStl(
                { volumeMm3: a.volumeMm3, areaMm2: a.areaMm2, bbox: a.bbox }, used) || {};
              // The rule's own field names. My first version guessed `weightG`
              // and `timeH` with `||` fallbacks, which would have returned a
              // confident ZERO for every model rather than failing.
              return {
                grams: Number(e.estWeightG || 0),
                hours: Number(e.estPrintTimeH || 0),
                scope: cal ? String(cal.scope || 'shop') : null,
                jobs: cal ? Number(cal.jobs || 0) : null,
                gramsPerHour: cal ? Number(cal.gramsPerHour || 0) : null,
                // `reliable` is the rule's word: false when the shell fraction
                // is past what it trusts. "Callers that show this number to
                // anyone must check `reliable` and say so."
                shellUnreliable: e.reliable === false,
                shellSource: e.shellSource ? String(e.shellSource) : null,
              };
            })(ARG0)
            """,
            [.object(["volumeMm3": .number(volumeMm3), "areaMm2": .number(areaMm2),
                      "bbox": .object(["x": .number(bbox.x), "y": .number(bbox.y),
                                       "z": .number(bbox.z)]),
                      "settings": .object(ruleSettings(settings)), "orders": .array(orders)])],
            as: MeshEstimate.self)
    }

    /// One mesh for `estimateMeshes`: the three things `estimateMesh` takes
    /// per model.
    public struct MeshInput: Sendable, Hashable {
        public let volumeMm3: Double
        public let areaMm2: Double
        public let x: Double, y: Double, z: Double
        public init(volumeMm3: Double, areaMm2: Double, bbox: (x: Double, y: Double, z: Double)) {
            self.volumeMm3 = volumeMm3
            self.areaMm2 = areaMm2
            x = bbox.x; y = bbox.y; z = bbox.z
        }

        /// As `estimateMesh` hands it over — or nil when JSON cannot carry it
        /// (a NaN or an infinity): that call then fails to encode its argument
        /// and answers nothing for the model, so the batch skips it too.
        var json: JSONValue? {
            guard [volumeMm3, areaMm2, x, y, z].allSatisfy(\.isFinite) else { return nil }
            return .object(["volumeMm3": .number(volumeMm3), "areaMm2": .number(areaMm2),
                            "bbox": .object(["x": .number(x), "y": .number(y), "z": .number(z)])])
        }
    }

    /// `estimateMesh` for a whole library in ONE crossing: the same answer per
    /// mesh, nil wherever the one-mesh call would have thrown.
    ///
    /// ── WHY ───────────────────────────────────────────────────────────────
    ///
    /// The one-mesh call hands over the shop's whole settings and print log and
    /// learns the rate again each time. On the shop's real book the settings are
    /// 1.1 MB — the logo rides in them — and `load` paid that for each of 3,553
    /// measured models: four gigabytes of JSON written and parsed per launch.
    /// Here the settings and the log cross once and the rate is learned once.
    ///
    /// ── THE SAME ANSWER ───────────────────────────────────────────────────
    ///
    /// The script below is `estimateMesh`'s, split where the rate ends: the
    /// rate part runs once, the per-mesh part per mesh, and each mesh's answer
    /// is turned into text by the same `JSON.stringify` and decoded by the same
    /// decoder as the one-mesh call — so a value that decodes there decodes
    /// here, and one that fails (a NaN written as null) fails for that mesh
    /// alone. A throw inside the rule costs that mesh, not the batch.
    /// `EngineBatchParityTests` compares the two over a varied library.
    public func estimateMeshes(_ meshes: [MeshInput], settings: [String: JSONValue],
                               orders: [JSONValue]) throws -> [MeshEstimate?] {
        var out = [MeshEstimate?](repeating: nil, count: meshes.count)
        var sent: [JSONValue] = []
        var at: [Int] = []
        for (i, mesh) in meshes.enumerated() {
            guard let json = mesh.json else { continue }
            sent.append(json)
            at.append(i)
        }
        guard !sent.isEmpty else { return out }
        let texts = try runtime.call2("""
            (function (a) {
              var opts = KhaytStl.fromSettings(a.settings || {});
              var cal = KhaytEstimateCalibration.calibrate(a.orders || [], {
                allocate: KhaytOrderFileLink && KhaytOrderFileLink.allocateActuals,
              }, {});
              var used = cal ? KhaytEstimateCalibration.applyCalibration(opts, cal) : opts;
              return a.meshes.map(function (m) {
                try {
                  var e = KhaytStl.estimateFromStl(
                    { volumeMm3: m.volumeMm3, areaMm2: m.areaMm2, bbox: m.bbox }, used) || {};
                  return JSON.stringify({
                    grams: Number(e.estWeightG || 0),
                    hours: Number(e.estPrintTimeH || 0),
                    scope: cal ? String(cal.scope || 'shop') : null,
                    jobs: cal ? Number(cal.jobs || 0) : null,
                    gramsPerHour: cal ? Number(cal.gramsPerHour || 0) : null,
                    shellUnreliable: e.reliable === false,
                    shellSource: e.shellSource ? String(e.shellSource) : null,
                  });
                } catch (err) { return null; }
              });
            })(ARG0)
            """,
            [.object(["meshes": .array(sent), "settings": .object(ruleSettings(settings)),
                      "orders": .array(orders)])],
            as: [String?].self)
        for (k, text) in texts.enumerated() where k < at.count {
            guard let text, let data = text.data(using: .utf8) else { continue }
            out[at[k]] = try? JSONValue.decode(MeshEstimate.self, from: data)
        }
        return out
    }

    // MARK: - A printer that changed address

    /// One machine whose address appears to have moved, and where to.
    public struct Relocation: Decodable, Sendable, Hashable, Identifiable {
        public let machineId: String
        public let machineName: String
        public let from: String
        public let to: String
        /// Only when it actually differs, so applying a move never silently
        /// overrides a port the owner chose for a reason.
        public let port: Int?
        public let serial: String
        /// `mac`, `serial`, `model` or `protocol`.
        public let confidence: String
        /// Why the rule thinks so, in words a shop can weigh.
        public let why: String

        public var id: String { machineId + "→" + to }

        /// True when the match is IDENTITY rather than resemblance.
        ///
        /// `lib/printer-relocate.js` is explicit about the difference: a MAC or
        /// a serial "does not move with a lease", so it is safe to apply. A
        /// model match is "strong, and still a guess: PROPOSE it, never apply
        /// it. Retargeting is a write, and the write points the app at a
        /// machine it will later send commands to."
        public var isIdentity: Bool { confidence == "mac" || confidence == "serial" }
    }

    /// What to do about machines that have gone quiet, given what is on the LAN.
    ///
    /// A DHCP lease expires overnight, the router hands out a different address,
    /// and Khayt polls a host that answers nothing. It says "offline", which is
    /// also what it says when a printer is switched off — and the two have
    /// completely different fixes.
    ///
    /// The cost is worse than a wrong badge: `captureCompletion` freezes a job's
    /// real filament and duration on the edge out of printing, and the counters
    /// reset when the next job starts. Every print that finishes while the
    /// address is stale is a measurement that no longer exists.
    // MARK: - Finding a printer that announces nothing

    /// One protocol worth asking, and where to ask it.
    public struct SweepProbe: Decodable, Sendable {
        /// `moonraker`, `octoprint`, … — what to hand back to `identifySweep`.
        public let type: String
        public let port: Int
        /// Unauthenticated on every one of these, deliberately: identification
        /// has to work before credentials are known, or a moved printer with a
        /// password stays lost, which is the case that needs help most.
        public let path: String
    }

    /// The protocols a sweep asks, with their ports and paths.
    public func sweepProbes() throws -> [SweepProbe] {
        try runtime.call2(#"""
        (function () {
          return globalThis.KhaytPrinterSweep.SWEEPABLE.map(function (t) {
            var p = globalThis.KhaytPrinterSweep.PROBES[t];
            return { type: t, port: p.port, path: p.path };
          });
        })()
        """#, [], as: [SweepProbe].self)
    }

    /// The addresses to try, nearest to the last known one first.
    ///
    /// ONLY THE /24 THE MACHINE WAS ALREADY ON. A re-leased address is almost
    /// always in the same subnet, and wandering further would be a network scan
    /// rather than looking for one's own printer — `lib/printer-sweep.js` says
    /// so and this does not widen it.
    public func sweepCandidates(lastKnownHost: String, limit: Int) throws -> [String] {
        try runtime.call2("globalThis.KhaytPrinterSweep.candidateHosts(ARG0, { limit: ARG1 })",
                          [.string(lastKnownHost), .number(Double(limit))], as: [String].self)
    }

    /// Which printer this is, from the answer to a protocol's identity
    /// request (`lib/printer-sweep.js readIdentity`): the serials and network
    /// card addresses the printer reports about itself. Never the hostname:
    /// two Snapmaker U1s on one LAN both call themselves "lava".
    public struct SweepIdentity: Decodable, Sendable, Equatable {
        public let serial: String
        public let serials: [String]
        public let mac: String
        public let macs: [String]
        public var isEmpty: Bool { serials.isEmpty && macs.isEmpty }
    }

    /// The protocol's identity request path, or nil when it has none. Asked
    /// WITHOUT credentials, always: it is how a printer at a new address is
    /// recognised before anything secret is sent to it.
    public func identityPath(type: String) throws -> String? {
        let p = try runtime.call2("globalThis.KhaytPrinterSweep.identityProbeFor(ARG0)", [.string(type)], as: JSONValue.self)
        if case .string(let path) = p, !path.isEmpty { return path }
        return nil
    }

    public func readSweepIdentity(type: String, body: JSONValue) throws -> SweepIdentity {
        try runtime.call2("globalThis.KhaytPrinterSweep.readIdentity(ARG0, ARG1)",
                          [.string(type), body], as: SweepIdentity.self)
    }

    /// Is a search for moved printers worth running now
    /// (`lib/printer-relocate.js shouldScan`): a machine is offline and not
    /// already explained, and the last search was long enough ago.
    public func shouldSearchForMoved(machines: [JSONValue], statusCache: [String: JSONValue],
                                     lastScanAt: Date?, now: Date) throws -> Bool {
        try runtime.call2(
            "KhaytPrinterRelocate.shouldScan({ machines: ARG0.machines, statusCache: ARG0.statusCache, lastScanAt: ARG0.lastScanAt, now: ARG0.now, offlineThreshold: 3 })",
            [.object(["machines": .array(machines), "statusCache": .object(statusCache),
                      "lastScanAt": .number((lastScanAt?.timeIntervalSince1970 ?? 0) * 1000),
                      "now": .number(now.timeIntervalSince1970 * 1000)])],
            as: Bool.self)
    }

    /// What answered, as a discovery record — or nil when it was not a printer.
    ///
    /// The shape matches `lib/printer-discovery.js` on purpose, so
    /// `planRelocations` cannot tell a swept printer from an announced one.
    public func identifySweep(type: String, host: String,
                              status: Int, body: JSONValue) throws -> JSONValue? {
        let answer = try runtime.call2(
            "globalThis.KhaytPrinterSweep.identifyResponse(ARG0, ARG1, ARG2, ARG3)",
            [.string(type), .string(host), .number(Double(status)), body],
            as: JSONValue.self)
        if case .null = answer { return nil }
        return answer
    }

    public func planRelocations(machines: [JSONValue],
                                discovered: [JSONValue],
                                statusCache: [String: JSONValue] = [:],
                                requireOffline: Bool = true) throws -> [Relocation] {
        try runtime.call2("""
            (function (a) {
              var plan = KhaytPrinterRelocate.planRelocations({
                machines: a.machines, discovered: a.discovered,
                statusCache: a.statusCache, requireOffline: a.requireOffline,
              });
              return (plan && plan.moves) || [];
            })(ARG0)
            """,
            [.object(["machines": .array(machines),
                      "discovered": .array(discovered),
                      "statusCache": .object(statusCache),
                      "requireOffline": .bool(requireOffline)])],
            as: [Relocation].self)
    }

    /// The machine record with the move applied, for writing back.
    ///
    /// The rule composes it so the host, the port and the serial move together
    /// and nothing else on the record is touched.
    public func applyRelocation(_ machine: JSONValue, _ move: Relocation) throws -> JSONValue {
        try runtime.call2("KhaytPrinterRelocate.applyRelocation(ARG0.machine, ARG0.move)",
            [.object(["machine": machine,
                      "move": .object([
                          "machineId": .string(move.machineId),
                          "to": .string(move.to),
                          "port": move.port.map { JSONValue.number(Double($0)) } ?? .null,
                          "serial": .string(move.serial),
                      ])])],
            as: JSONValue.self)
    }

    // MARK: - Telling a printer what to do

    /// One request to a printer, as `lib/printer-commands.js` shapes it.
    ///
    /// `unsupported` is an answer, not an error: a protocol that cannot do
    /// this (Repetier cannot pause) says so, and a shop is owed that sentence
    /// rather than a request that fails for reasons nobody can act on.
    public struct PrinterRequest: Decodable, Sendable {
        public let method: String?
        public let path: String?
        public let body: JSONValue?
        public let contentType: String?
        public let needsJobId: Bool?
        public let unsupported: String?
        /// A Bambu command: MQTT, published to `device/<serial>/request`.
        /// `payload` is the exact text to publish, serialised by the shared
        /// module so both apps put the same bytes on the wire.
        public let mqtt: Mqtt?
        /// An Elegoo SDCP command: one WebSocket frame, and the Cmd and
        /// RequestID its Ack will carry.
        public let sdcp: Sdcp?
        public struct Mqtt: Decodable, Sendable {
            public let topic: String
            /// The report's top-level key the reply comes back under —
            /// `print` for job verbs and speed, `system` for the light.
            public let section: String?
            public let command: String
            public let sequenceId: String
            public let payload: String
        }
        public struct Sdcp: Decodable, Sendable {
            public let cmd: Int
            public let requestId: String
            public let frame: String
        }
        /// A command that is genuinely more than one call — a Duet's cancel is
        /// M25 then M0. Run in order, stopping at the first failure. Missing
        /// from this type until Sep 2026, so a Duet cancel decoded as a request
        /// with no method and no path and was refused as "could not be built".
        public let sequence: [PrinterRequest]?
    }

    /// What to send a printer for `pause`, `resume` or `cancel`.
    ///
    /// Every protocol spells it differently — OctoPrint takes an action in a
    /// body and TOGGLES if you omit it, PrusaLink keys the endpoint by the
    /// running job's id, Duet changes shape between its two firmware lines.
    /// All of that is in the shared module and none of it is repeated here.
    ///
    /// This app carries MQTT (Bambu) and SDCP (Elegoo resin) itself, so it
    /// says so (`transports`) and is handed those descriptors; an HTTP-only caller
    /// is refused in words instead. `sequenceId` is Bambu's per-connection
    /// counter, echoed in the printer's reply; `mainboardId`, `requestId` and
    /// `timestamp` address and stamp an SDCP frame (0 = now).
    public func printerCommand(type: String, command: String, jobId: String? = nil,
                               duetFlavour: String = "", printerSlug: String = "",
                               sequenceId: Int = 0, mainboardId: String = "",
                               requestId: String = "", timestamp: Int = 0)
        throws -> PrinterRequest {
        try runtime.call2("""
            KhaytPrinterCommands.buildCommand(ARG0, ARG1, ARG2,
              { duetFlavour: ARG3 || undefined, printerSlug: ARG4 || undefined,
                transports: ['http', 'mqtt', 'sdcp'], sequenceId: ARG5,
                mainboardId: ARG6 || undefined, requestId: ARG7 || undefined,
                timestamp: ARG8 || undefined })
            """,
            [.string(type), .string(command), jobId.map(JSONValue.string) ?? .null,
             .string(duetFlavour), .string(printerSlug), .number(Double(sequenceId)),
             .string(mainboardId), .string(requestId), .number(Double(timestamp))],
            as: PrinterRequest.self)
    }

    /// A Bambu control beyond the job verbs — `speed` (1-4) or `light`
    /// ("on"/"off") — as `lib/printer-commands.js` `buildControl` shapes it.
    public func printerControl(type: String, control: String, value: JSONValue,
                               sequenceId: Int) throws -> PrinterRequest {
        try runtime.call2("""
            KhaytPrinterCommands.buildControl(ARG0, ARG1, ARG2,
              { transports: ['http', 'mqtt', 'sdcp'], sequenceId: ARG3 })
            """, [.string(type), .string(control), value, .number(Double(sequenceId))],
            as: PrinterRequest.self)
    }

    /// Can this protocol do this verb at all? `lib/printer-commands.js`'s
    /// `supports`, which builds the command and looks for `unsupported` — so
    /// the button a card draws and the request a press sends come from one
    /// table. A Bambu or Elegoo card drew Pause and Cancel and failed on press.
    public func printerSupports(type: String, command: String) throws -> Bool {
        // With the transports THIS app can perform (Bambu's MQTT, Elegoo's
        // SDCP socket); without them lib answers for the desktop, which only
        // speaks HTTP.
        try runtime.call2("KhaytPrinterCommands.supports(ARG0, ARG1, {transports: ['http', 'mqtt', 'sdcp']})",
                          [.string(type), .string(command)], as: Bool.self)
    }

    /// Does this protocol need the running job's id before it can be told
    /// anything? PrusaLink does, and a stale id answers 404.
    public func printerCommandNeedsJobId(type: String) throws -> Bool {
        try runtime.call2("KhaytPrinterCommands.requiresJobId(ARG0)",
                          [.string(type)], as: Bool.self)
    }

    /// What is on a Klipper printer's plate.
    public struct Plate: Decodable, Sendable {
        /// False when the printer does not report objects at all — a setting to
        /// change, which is a different sentence from "nothing is printing".
        public let supported: Bool
        public let objects: [String]
        public let excluded: [String]
        public let current: String?
        public let remaining: [String]
    }

    public func plate(_ reply: [String: JSONValue]) throws -> Plate {
        try runtime.call2("""
            (function (data) {
              var p = KhaytExcludeObject.plate(data);
              p.remaining = KhaytExcludeObject.remaining(data);
              return p;
            })(ARG0)
            """, [.object(reply)], as: Plate.self)
    }

    /// The request that drops one object, or a refusal.
    ///
    /// The name is checked against the plate reply passed in — see
    /// `lib/exclude-object.js` for why that check, rather than escaping, is
    /// what makes the name safe to put inside a G-code script.
    public func excludeObject(_ name: String, plate reply: [String: JSONValue])
        throws -> PrinterRequest {
        try runtime.call2("KhaytExcludeObject.excludeRequest(ARG0, ARG1)",
                          [.string(name), .object(reply)], as: PrinterRequest.self)
    }

    /// `EXCLUDE_OBJECT` cannot be undone — Klipper does not reprint the layers
    /// skipped while an object was dropped. Read from the module rather than
    /// written here, so the sentence a screen says and the rule agree.
    public func excludeIsReversible() throws -> Bool {
        try runtime.value("KhaytExcludeObject", "reversible", as: Bool.self)
    }

    // MARK: - What to run next, and where

    /// One machine offered a job, with the reason it was chosen.
    public struct DispatchProposal: Decodable, Sendable, Hashable, Identifiable {
        public let orderId: String
        public let machineId: String
        /// A LOCALE KEY — `ad.same_material`, `ad.next_in_queue`. The rule is
        /// loaded by three hosts in nine languages, so it must not decide which
        /// one the shop reads.
        public let reason: String
        /// Things true of this proposal that a person should see before
        /// accepting it — a machine that lists no materials, for instance.
        public let caveats: [String]
        public var id: String { orderId + "→" + machineId }
    }

    /// A machine that was not offered work, and why.
    public struct DispatchBlocked: Decodable, Sendable, Hashable, Identifiable {
        public let machineId: String
        /// Also a locale key. `ad.bed_not_clear` is the one that matters.
        public let blocked: String
        public var id: String { machineId }
    }

    public struct DispatchPlan: Decodable, Sendable {
        public let proposals: [DispatchProposal]
        /// Machines that could take work and were given none — the queue is
        /// empty, or nothing in it fits them.
        public let idle: [String]
        public let waiting: [DispatchBlocked]
    }

    /// What to run next.
    ///
    /// PROPOSES. Does not start anything: no printer Khayt talks to can clear
    /// its own bed, so an idle machine is very often one with yesterday's part
    /// still on it. `lib/auto-dispatch.js` refuses any machine nobody has
    /// marked clear since its last print, and this carries that refusal out as
    /// a reason rather than a silence.
    public func dispatchPlan(orders: [JSONValue], machines: [JSONValue],
                             live: [String: JSONValue],
                             lastMaterialByMachine: [String: JSONValue],
                             paused: [String: JSONValue]) throws -> DispatchPlan {
        try runtime.call2("""
            KhaytAutoDispatch.plan({
              orders: ARG0, machines: ARG1, live: ARG2,
              lastMaterialByMachine: ARG3, paused: ARG4,
            })
            """,
            [.array(orders), .array(machines), .object(live),
             .object(lastMaterialByMachine), .object(paused)],
            as: DispatchPlan.self)
    }

    // MARK: - When a machine is next due a service

    /// What each recurring maintenance task on a machine is asking for.
    ///
    /// `lib/maintenance.js`. The whole calculation crosses in one call — the
    /// meter, the elapsed hours and the status per task — because the three are
    /// one answer and computing any of them here would make this a second
    /// opinion about when a nozzle is due.
    ///
    /// `now` is passed in rather than read inside the module, as `machineBand`
    /// and `scheduling` do: a status computed from a hidden clock cannot be
    /// tested and cannot be reproduced from a screenshot.
    public struct MaintenanceCard: Decodable, Sendable, Hashable {
        /// Hours this app has logged on the machine. Completed jobs only — a
        /// cancelled print used some hours in reality, but the log has no
        /// honest figure for how many.
        public let hours: Double
        public let tasks: [Task]

        public struct Task: Decodable, Sendable, Hashable, Identifiable {
            public let id: String
            public let name: String
            /// `ok`, `warning`, `due` or `overdue`, as the shared rule names
            /// them. Kept as the module's own string: mapping it to a Swift
            /// enum here and back for display is one more place the two apps
            /// can come to disagree about what "due" means.
            public let status: String
            /// Hours left before this is due, and days left, each nil when that
            /// clock does not drive the task. GOES NEGATIVE once due, and that
            /// is the point: a shop with three overdue machines needs to know
            /// which is worst, and a status alone cannot rank them.
            public let hoursRemaining: Double?
            public let daysRemaining: Double?
            /// Whichever interval drives this task.
            public let intervalHours: Double?
            public let intervalDays: Double?
            /// Inspected and found not needed, and pushed out — the rule's
            /// `deferred`. Optional so a card decoded from an older shape
            /// still decodes.
            public var deferred: Bool? = nil
            /// The care-plan task this record came from, when it did.
            public var careTaskId: String? = nil
        }

        /// A machine with nothing scheduled yet. Still a card: the section it
        /// draws is where the FIRST task is added, so a shop with none must
        /// be shown one.
        public static let empty = MaintenanceCard(hours: 0, tasks: [])
    }

    /// A task a shop can start from (`KhaytMaintenance.starterTasks`).
    public struct MaintenanceStarter: Decodable, Hashable, Sendable {
        public let id: String
        public let intervalHours: Double
        public let intervalDays: Double
    }

    /// The starter tasks for a machine of `kind`, from the shared list.
    public func maintenanceStarters(kind: String) throws -> [MaintenanceStarter] {
        try runtime.call2("KhaytMaintenance.starterTasks(ARG0)", [.string(kind)], as: [MaintenanceStarter].self)
    }

    /// Every task on one machine, with the hour meter it is measured against.
    ///
    /// `jobs` is the whole print log rather than the machine's slice of it:
    /// the meter decides for itself which jobs count, and filtering first here
    /// would quietly move that decision into Swift.
    public func maintenance(machineId: String, tasks: [JSONValue],
                            jobs: [JSONValue], machine: JSONValue,
                            now: Date) throws -> MaintenanceCard {
        try runtime.call2("""
            (function (a) {
              var M = KhaytMaintenance;
              var hours = M.hoursMeter(a.jobs, a.machineId);
              var mine = (a.tasks || []).filter(function (t) {
                return t && t.machineId === a.machineId;
              });
              return {
                hours: hours,
                tasks: mine.map(function (t) {
                  var st = M.taskStatus(t, hours, a.now) || {};
                  return {
                    id: String(t.id == null ? '' : t.id),
                    name: String(t.name == null ? '' : t.name),
                    status: String(st.status || 'ok'),
                    // Passed through as the rule returns them, null included:
                    // null means "this clock does not drive the task", which is
                    // a different thing from zero remaining.
                    hoursRemaining: st.hoursRemaining == null ? null : Number(st.hoursRemaining),
                    daysRemaining: st.daysRemaining == null ? null : Number(st.daysRemaining),
                    intervalHours: t.intervalHours > 0 ? Number(t.intervalHours) : null,
                    intervalDays: t.intervalDays > 0 ? Number(t.intervalDays) : null,
                    deferred: !!st.deferred,
                    careTaskId: t.careTaskId ? String(t.careTaskId) : null,
                  };
                }),
              };
            })(ARG0)
            """,
            [.object([
                "machineId": .string(machineId),
                "tasks": .array(tasks),
                "jobs": .array(jobs),
                "machine": machine,
                "now": .number(now.timeIntervalSince1970 * 1000),
            ])],
            as: MaintenanceCard.self)
    }

    /// Record that a task was just done, and hand back the fields to store.
    ///
    /// The patch comes from the shared rule rather than being assembled here:
    /// which fields a completion writes is part of the maintenance contract,
    /// and the Electron app reads the same records back.
    public func markMaintenanceDone(task: JSONValue, hours: Double,
                                    at when: Date) throws -> [String: JSONValue] {
        try runtime.call2("""
            KhaytMaintenance.markDone(ARG0, ARG1, ARG2)
            """,
            [task, .number(hours), .string(ISO8601DateFormatter().string(from: when))],
            as: [String: JSONValue].self)
    }

    /// "Inspected — not needed": the fields that push a task out without
    /// marking it done (`KhaytMaintenance.deferTask`). Nothing of markDone's
    /// is in the patch, so the task's history says it was never replaced.
    public func deferMaintenance(task: JSONValue, hours: Double,
                                 at when: Date) throws -> [String: JSONValue] {
        try runtime.call2("KhaytMaintenance.deferTask(ARG0, ARG1, ARG2)",
            [task, .number(hours), .string(ISO8601DateFormatter().string(from: when))],
            as: [String: JSONValue].self)
    }

    // MARK: - Care plans and the parts they use

    /// A maker's maintenance schedule for one printer model
    /// (`lib/care-plans.js`).
    public struct CarePlan: Decodable, Sendable, Hashable, Identifiable {
        public let id: String
        public let brand: String
        public let model: String
        public let kind: String
        /// The maker's maintenance page, or `starter` where none is published.
        public let source: String
        public let tasks: [Task]

        public struct Task: Decodable, Sendable, Hashable, Identifiable {
            public let id: String
            public let intervalHours: Double
            public let intervalDays: Double
            public let parts: [PartUse]
            /// Set when this one task's interval is not the plan source's.
            public let source: String?
        }

        public struct PartUse: Decodable, Sendable, Hashable {
            public let id: String
            public let qty: Double
        }
    }

    /// Every plan in the catalogue, in its order.
    public func carePlans() throws -> [CarePlan] {
        try runtime.call2("KhaytCarePlans.allPlans()", [], as: [CarePlan].self)
    }

    /// The plan a machine most likely is, from its record, or nil.
    public func matchCarePlan(vendor: String?, model: String?, name: String?) throws -> String? {
        let found = try runtime.call2("(KhaytCarePlans.matchPlan(ARG0, ARG1, ARG2) || '')",
            [.string(vendor ?? ""), .string(model ?? ""), .string(name ?? "")],
            as: String.self)
        return found.isEmpty ? nil : found
    }

    /// What applying a plan would add, and which existing tasks it would
    /// re-time — asked before anything is written.
    public struct CarePlanComparison: Decodable, Sendable, Hashable {
        public let add: [CarePlan.Task]
        public let same: [Match]
        public let differ: [Match]

        public struct Match: Decodable, Sendable, Hashable {
            public let recordId: String
            public let task: CarePlan.Task
            public let hadHours: Double?
            public let hadDays: Double?
        }
    }

    /// `names` is the shop's word for each catalogue task id, so a task added
    /// from the starter menu is recognised as the same task.
    public func compareCarePlan(tasks: [JSONValue], machineId: String, planId: String,
                                names: [String: String]) throws -> CarePlanComparison {
        try runtime.call2("KhaytCarePlans.comparePlan(ARG0, ARG1, ARG2, ARG3)",
            [.array(tasks), .string(machineId), .string(planId),
             .object(names.mapValues { .string($0) })],
            as: CarePlanComparison.self)
    }

    /// The whole task list with the plan applied (`KhaytCarePlans.applyPlan`).
    /// `confirm` names the existing records whose interval the plan may change.
    public struct CarePlanApplied: Decodable, Sendable {
        public let tasks: [JSONValue]
        public let added: [String]
        public let changed: [String]
    }

    public func applyCarePlan(tasks: [JSONValue], machineId: String, planId: String,
                              names: [String: String], ids: [String: String],
                              confirm: [String], meter: Double, at when: Date) throws -> CarePlanApplied {
        let named: JSONValue = .object(names.mapValues { .string($0) })
        return try runtime.call2("KhaytCarePlans.applyPlan(ARG0, ARG1)",
            [.array(tasks), .object([
                "machineId": .string(machineId), "planId": .string(planId),
                "namesById": named, "names": named,
                "ids": .object(ids.mapValues { .string($0) }),
                "confirm": .array(confirm.map { .string($0) }),
                "meter": .number(meter),
                "nowIso": .string(ISO8601DateFormatter().string(from: when)),
            ])],
            as: CarePlanApplied.self)
    }

    /// A part the care plans use (`KhaytCarePlans.PARTS`).
    public struct CarePart: Decodable, Sendable, Hashable, Identifiable {
        public let id: String
        public let unit: String
        public let leadDays: Double
    }

    public func careParts() throws -> [CarePart] {
        try runtime.call2("KhaytCarePlans.parts()", [], as: [CarePart].self)
    }

    /// One part to buy, for one task on one machine.
    public struct PartsBuyRow: Decodable, Sendable, Hashable {
        public let partId: String
        public let unit: String
        public let qty: Double
        public let machineId: String
        public let machineName: String
        public let taskId: String
        public let careTaskId: String?
        public let taskName: String
        /// ISO instants. `orderBy` is the projected due date less the part's
        /// lead time.
        public let dueAt: String
        public let orderBy: String
        public let leadDays: Double
        /// The order-by date has already passed.
        public let late: Bool
        public let status: String
    }

    /// What to buy for the maintenance coming up, earliest order-by first.
    /// Hours are the jobs' — `hoursMeter` and `hoursPerDay` inside the rule.
    public func partsBuyList(machines: [JSONValue], tasks: [JSONValue], jobs: [JSONValue],
                             now: Date, horizonDays: Double = 90) throws -> [PartsBuyRow] {
        try runtime.call2("KhaytCarePlans.partsBuyList(ARG0)",
            [.object([
                "machines": .array(machines), "tasks": .array(tasks), "jobs": .array(jobs),
                "now": .number(now.timeIntervalSince1970 * 1000),
                "horizonDays": .number(horizonDays),
            ])],
            as: [PartsBuyRow].self)
    }

    // MARK: - How much passes inspection first time

    /// QC, in the two figures that disagree.
    ///
    /// `lib/qc-metrics.js`, lifted out of `renderer/order-flows.js` — pure
    /// already, and in a file this app cannot load.
    ///
    /// Pass rate is the easy figure and the less useful one: a shop that
    /// reprints until it passes has a pass rate near 100% and a quality
    /// problem. First-pass yield collapses a reprint chain to one job.
    public struct QcMetrics: Decodable, Sendable {
        public init(qcd: Int, passed: Int, failed: Int, passRate: Double?, roots: Int,
                    firstPass: Int, firstPassYield: Double?, defectsByType: [String: Int],
                    worstDefect: Defect?, rmaCount: Int, rmaCost: Double) {
            self.qcd = qcd; self.passed = passed; self.failed = failed
            self.passRate = passRate; self.roots = roots; self.firstPass = firstPass
            self.firstPassYield = firstPassYield; self.defectsByType = defectsByType
            self.worstDefect = worstDefect; self.rmaCount = rmaCount; self.rmaCost = rmaCost
        }
        public let qcd: Int
        public let passed: Int
        public let failed: Int
        /// Nil when nothing has been inspected. Nought would render as
        /// "everything failed" about a shop that has simply not started.
        public let passRate: Double?
        /// Jobs, not inspections — a reprint chain counts once.
        public let roots: Int
        public let firstPass: Int
        public let firstPassYield: Double?
        public let defectsByType: [String: Int]
        /// The commonest defect. A shop can go and do something about "layer
        /// shift" and nothing about a percentage.
        public let worstDefect: Defect?
        public let rmaCount: Int
        /// What the shop ate putting warranty work right — the cost of the
        /// replacement, not what the customer was charged, which was nothing.
        public let rmaCost: Double

        public struct Defect: Decodable, Sendable, Hashable {
            public init(type: String, count: Int) { self.type = type; self.count = count }
            public let type: String
            public let count: Int
        }
    }

    public func qcMetrics(orders: [JSONValue]) throws -> QcMetrics {
        let m = KhaytCore.QcMetrics.metrics(orders)
        return QcMetrics(qcd: m.qcd, passed: m.passed, failed: m.failed,
                         passRate: m.passRate, roots: m.roots, firstPass: m.firstPass,
                         firstPassYield: m.firstPassYield, defectsByType: m.defectsByType,
                         worstDefect: m.worstDefect.map {
                             QcMetrics.Defect(type: $0.type, count: $0.count) },
                         rmaCount: m.rmaCount, rmaCost: m.rmaCost)
    }

    // MARK: - What the shelf costs

    /// What the shop's materials cost, and whether that has moved.
    ///
    /// `lib/material-cost.js`. A shop quoting off last year's filament price is
    /// quoting at a loss, and nothing has answered this: the other app has a
    /// supplier price history, which needs a suppliers list and purchase
    /// records that no shop's book here actually has. The SPOOLS have it.
    ///
    /// Priced in each item's OWN rate unit — a kilo, a litre, one sheet. A
    /// per-kilo figure for everything reported the sample shop's acrylic at
    /// 42,000, because a sheet is not weighed.
    public struct MaterialCost: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let material: String
            /// What one rate unit costs, most recently bought.
            public let perUnit: Double
            /// `kg`, `L`, `sheet` — which one `perUnit` is of.
            public let rate: String
            public let spoolCount: Int
            public let earliest: String?
            public let latest: String?
            /// First purchase against the most recent. Nil until there have
            /// been enough to compare — two rolls a month apart from different
            /// sellers is noise, not a trend.
            public let changePct: Double?
            public var id: String { material }
        }

        public struct Totals: Decodable, Sendable {
            public let materials: Int
            /// The one that has risen most. Only a RISE, and only where there
            /// is enough history for "risen" to mean anything.
            public let steepest: Row?
            public let dearest: Row?
            public let anyChangeKnown: Bool
        }
    }

    public func materialCost(inventory: [JSONValue], minimum: Int) throws -> MaterialCost {
        try runtime.call2(#"""
        globalThis.KhaytMaterialCost.materialCost({
          inventory: ARG0, minimum: ARG1,
        }, {})
        """#, [.array(inventory), .number(Double(minimum))], as: MaterialCost.self)
    }

    // MARK: - When the shop finishes work

    /// Seven days by twenty-four hours, from when each job was marked done.
    ///
    /// `lib/throughput.js`. The grid is the shape of the data; the findings are
    /// in `totals` — which day carries the most, which hour, and how much of
    /// the week's work is finishing on a day the shop is CLOSED. That last one
    /// is printers running unattended or somebody in on their day off, and
    /// neither app has said it.
    public struct Throughput: Decodable, Sendable {
        /// `[day][hour]`, day 0 = Sunday, in the shop's own zone.
        public let matrix: [[Int]]
        public let byDay: [Day]
        public let byHour: [Hour]
        public let totals: Totals

        public struct Day: Decodable, Sendable, Identifiable, Hashable {
            public let day: Int
            public let jobs: Int
            public let open: Bool
            public var id: Int { day }
        }

        public struct Hour: Decodable, Sendable, Identifiable, Hashable {
            public let hour: Int
            public let jobs: Int
            public var id: Int { hour }
        }

        public struct Totals: Decodable, Sendable {
            public let jobs: Int
            /// Ten finished jobs spread over 168 cells is noise, and a grid of
            /// noise looks exactly like a finding.
            public let enough: Bool
            public let busiestDay: Int?
            public let busiestHour: Int?
            public let onClosedDays: Int
            public let closedDayShare: Double?
            public let peak: Int
        }
    }

    /// Native since the port — `KhaytCore.Throughput`, with the grid's shape
    /// kept as it was so the card that draws it did not have to move.
    public func throughput(orders: [JSONValue], openDays: [Bool],
                           minimum: Int) throws -> Throughput {
        let g = KhaytCore.Throughput.grid(orders: orders, openDays: openDays,
                                          minimum: Double(minimum))
        return Throughput(
            matrix: g.matrix,
            byDay: g.byDay.map { Throughput.Day(day: $0.day, jobs: $0.jobs, open: $0.open) },
            byHour: g.byHour.map { Throughput.Hour(hour: $0.hour, jobs: $0.jobs) },
            totals: Throughput.Totals(
                jobs: g.totals.jobs, enough: g.totals.enough,
                busiestDay: g.totals.busiestDay, busiestHour: g.totals.busiestHour,
                onClosedDays: g.totals.onClosedDays,
                closedDayShare: g.totals.closedDayShare, peak: g.totals.peak))
    }

    /// Which days the shop works, by `getDay()` index — `working-week` reading
    /// the settings, so the two apps agree about the weekend.
    public func openDays(settings: [String: JSONValue]) throws -> [Bool] {
        WorkingWeek.openDays(settings: .object(settings))
    }

    // MARK: - Which machine is costing the shop

    /// Scrap per machine, against what that machine actually put out.
    ///
    /// `lib/machine-reliability.js`, and NEITHER APP HAS HAD THIS. Waste is
    /// charted by failure type over time — which says the shop has a warping
    /// problem — and never by machine, which is what says which printer has it.
    ///
    /// Ranked by RATE, not by grams: ranking by grams always names the busiest
    /// machine, which is the wrong printer to sell.
    public struct MachineReliability: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let machineId: String
            public let name: String
            public let color: String
            public let jobs: Int
            public let grams: Double
            public let hours: Double
            public let scraps: Int
            public let scrapGrams: Double
            public let scrapCost: Double
            /// Nil for a machine that has handled nothing at all.
            public let scrapRate: Double?
            /// What it keeps doing wrong — the actionable half. "Warping" sends
            /// somebody to the chamber temperature; a number does not.
            public let worstFault: Fault?
            public var id: String { machineId }
        }

        public struct Fault: Decodable, Sendable, Hashable {
            public let type: String
            public let grams: Double
        }

        public struct Totals: Decodable, Sendable {
            public let jobs: Int
            public let grams: Double
            public let scrapGrams: Double
            public let scraps: Int
            public let scrapCost: Double
            public let scrapRate: Double?
            /// The machine to look at, and only once it has run enough for a
            /// rate to mean anything.
            public let worst: Row?
        }
    }

    public func machineReliability(machines: [JSONValue], orders: [JSONValue],
                                   waste: [JSONValue], from: String, to: String,
                                   unassigned: String) throws -> MachineReliability {
        // Native since the port — `KhaytCore.MachineReliability`. The grams
        // and hours are the rule's own defaults, read off each job's parts.
        let report = KhaytCore.MachineReliability.report(
            machines: machines, orders: orders, waste: waste,
            from: from, to: to, unassigned: unassigned)
        func row(_ r: KhaytCore.MachineReliability.Row) -> MachineReliability.Row {
            MachineReliability.Row(
                machineId: r.machineId, name: r.name, color: r.color, jobs: r.jobs,
                grams: r.grams, hours: r.hours, scraps: r.scraps,
                scrapGrams: r.scrapGrams, scrapCost: r.scrapCost,
                scrapRate: r.scrapRate,
                worstFault: r.worstFault.map { MachineReliability.Fault(type: $0.type,
                                                                        grams: $0.grams) })
        }
        return MachineReliability(
            rows: report.rows.map(row),
            totals: MachineReliability.Totals(
                jobs: report.totals.jobs, grams: report.totals.grams,
                scrapGrams: report.totals.scrapGrams, scraps: report.totals.scraps,
                scrapCost: report.totals.scrapCost, scrapRate: report.totals.scrapRate,
                worst: report.totals.worst.map(row)))
    }

    // MARK: - Growing, or serving the same people?

    /// Revenue split between customers buying for the first time and customers
    /// coming back.
    ///
    /// `lib/customer-mix.js`. Who is NEW is decided from the whole history and
    /// by the ORDER rather than by the day — a customer whose first two jobs
    /// landed on one day counted as new twice in the rule this replaces.
    public struct CustomerMix: Decodable, Sendable {
        public let fresh: Side
        public let returning: Side
        public let totals: Totals

        public struct Side: Decodable, Sendable {
            public let revenue: Double
            public let jobs: Int
            public let clients: Int
            /// Nil when nothing finished at all: 0% would read as "none of your
            /// money came from new customers", which is a claim.
            public let shareOfRevenue: Double?
        }

        public struct Totals: Decodable, Sendable {
            public let revenue: Double
            public let jobs: Int
            /// DISTINCT across both halves. A customer that was new and then
            /// came back inside the window is in both, and is one person.
            public let clients: Int
            /// What the average new customer's first order is worth — what a
            /// shop is buying when it spends on getting found.
            public let firstOrderValue: Double?
        }
    }

    public func customerMix(orders: [JSONValue], from: String, to: String,
                            settings: [String: JSONValue], clients: [JSONValue])
        throws -> CustomerMix {
        // `order-money` still lives in JavaScript and the function the rule
        // takes cannot cross the bridge, so each order's revenue is worked out
        // once, in order, and handed across. `business-scope` is native.
        let revenues: [Double] = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          return ARG0.map(function (o) {
            var n = Number(globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx));
            return isFinite(n) ? n : 0;
          });
        })()
        """#, [.array(orders), .object(settings), .array(clients)], as: [Double].self)

        let report = KhaytCore.CustomerMix.report(
            orders: orders, revenues: revenues, from: from, to: to,
            countsForBusiness: { BusinessScope.countsForBusiness($0) })
        func side(_ s: KhaytCore.CustomerMix.Side) -> CustomerMix.Side {
            CustomerMix.Side(revenue: s.revenue, jobs: s.jobs, clients: s.clients,
                             shareOfRevenue: s.shareOfRevenue)
        }
        return CustomerMix(
            fresh: side(report.fresh), returning: side(report.returning),
            totals: CustomerMix.Totals(revenue: report.totals.revenue,
                                       jobs: report.totals.jobs,
                                       clients: report.totals.clients,
                                       firstOrderValue: report.totals.firstOrderValue))
    }

    // MARK: - Which products actually earn

    /// Which of the things the shop sells makes money — and per machine hour.
    ///
    /// `lib/product-profit.js`. Ranked by PROFIT, not revenue: the row a shop
    /// opens this for is the big seller that earns nothing, and ranking by
    /// revenue puts it at the top looking like the best thing in the shop.
    ///
    /// `profitPerHour` is the figure a print shop should actually optimise —
    /// its constraint is the hours its printers can run, so two products at the
    /// same margin are not equal if one takes two hours and the other twenty.
    public struct ProductProfit: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals

        /// Public so a caller can narrow the rows without re-running the
        /// arithmetic — the snapshot harness photographs the first few, and a
        /// stack taller than its frame CENTRES, cropping the heading off.
        public init(rows: [Row], totals: Totals) {
            self.rows = rows
            self.totals = totals
        }

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let productId: String
            public let name: String
            public let jobs: Int
            public let revenue: Double
            public let cost: Double
            public let hours: Double
            public let profit: Double
            /// Nil with no revenue: 0% would read as "it breaks even" rather
            /// than "nothing is known".
            public let marginPct: Double?
            /// Nil when nobody recorded the hours, rather than dividing by zero
            /// into an infinity that sorts first and is not an answer.
            public let profitPerHour: Double?
            public var id: String { productId }
        }

        public struct Totals: Decodable, Sendable {
            public let revenue: Double
            public let cost: Double
            public let hours: Double
            public let profit: Double
            public let jobs: Int
            public let marginPct: Double?
            public let profitPerHour: Double?
            /// The best earner per machine hour — very often not the top row.
            public let bestPerHour: Row?
        }
    }

    public func productProfit(orders: [JSONValue], products: [JSONValue],
                              expenses: [JSONValue], untagged: String,
                              settings: [String: JSONValue], clients: [JSONValue],
                              language: String) throws -> ProductProfit {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG4, clients: ARG5 };
          return globalThis.KhaytProductProfit.productProfit({
            orders: ARG0, products: ARG1, expenses: ARG2, untagged: ARG3,
            // Linked expenses net of reclaimable tax, as the P&L.
            settings: ARG4,
          }, {
            revenueOf: function (o) { return globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx); },
            partCostOf: function (p) { return globalThis.KhaytCalculatorCost.partTotalCost(p, ctx); },
            nameOf: function (p) {
              return globalThis.KhaytContentLanguages.read(p, 'name', ARG6, ARG4)
                || (p && p.name) || '';
            },
            countsForBusiness: function (o) {
              return globalThis.KhaytBusinessScope
                ? globalThis.KhaytBusinessScope.countsForBusiness(o) : true;
            },
          });
        })()
        """#, [.array(orders), .array(products), .array(expenses), .string(untagged),
               .object(settings), .array(clients), .string(language)],
              as: ProductProfit.self)
    }

    // MARK: - Profit per printer hour

    /// The catalogue ranked by what it earns for each hour on the printer.
    ///
    /// `lib/profit-per-hour.js`. A one-printer shop runs out of machine hours
    /// before it runs out of anything else, so two products that make the same
    /// profit per sale are not equal if one takes ten times as long.
    ///
    /// `perHour` is PLANNED, from the product record — the price the shop
    /// charges, the cost `product-pricing` wrote and the hours `product-specs`
    /// sums. `actual` is what finished business jobs of it really earned, with
    /// the hours they really took. The two are kept apart on purpose: a gap
    /// between them is the finding.
    public struct ProfitPerHour: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals
        /// The rows the web store lists, best earners first — at most three,
        /// and none unless there are two to choose between.
        public let storeBest: [Row]
        /// Listed rows earning well under the shop's own average per hour.
        public let storeUnderpriced: [Row]

        public init(rows: [Row], totals: Totals, storeBest: [Row] = [], storeUnderpriced: [Row] = []) {
            self.rows = rows; self.totals = totals
            self.storeBest = storeBest; self.storeUnderpriced = storeUnderpriced
        }

        public func row(_ id: String) -> Row? { rows.first { $0.productId == id } }

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let productId: String
            public let name: String
            /// Nil when the product has no price yet.
            public let price: Double?
            public let cost: Double?
            /// Machine hours for one. Nil when its parts record none.
            public let hours: Double?
            /// Per sale. Nil with no price: zero would read as "breaks even".
            public let profit: Double?
            /// Planned profit per machine hour. Nil with no price or no hours —
            /// never a division by zero.
            public let perHour: Double?
            /// `price` or `hours` — why there is no rate — or nil.
            public let missing: String?
            public let actual: Actual?
            /// Earning well under the shop's own average per hour.
            public let underpriced: Bool
            /// The price that would earn the shop's average for its hours.
            public let suggestedPrice: Double?
            public var id: String { productId }

            public init(productId: String, name: String, price: Double?, cost: Double?,
                        hours: Double?, profit: Double?, perHour: Double?, missing: String?,
                        actual: Actual? = nil, underpriced: Bool = false,
                        suggestedPrice: Double? = nil) {
                self.productId = productId; self.name = name; self.price = price; self.cost = cost
                self.hours = hours; self.profit = profit; self.perHour = perHour
                self.missing = missing; self.actual = actual
                self.underpriced = underpriced; self.suggestedPrice = suggestedPrice
            }
        }

        public struct Actual: Decodable, Sendable, Hashable {
            public let jobs: Int
            public let revenue: Double
            public let cost: Double
            public let hours: Double
            public let profit: Double
            public let perHour: Double?
            /// Jobs whose time a printer measured.
            public let measured: Int
            /// Median of how far the measured hours ran from the estimate.
            public let hoursDriftPct: Double?
            /// `good`, `fair` or `thin`, from `estimate-variance`.
            public let confidence: String?

            public init(jobs: Int, revenue: Double, cost: Double, hours: Double, profit: Double,
                        perHour: Double?, measured: Int = 0, hoursDriftPct: Double? = nil,
                        confidence: String? = nil) {
                self.jobs = jobs; self.revenue = revenue; self.cost = cost; self.hours = hours
                self.profit = profit; self.perHour = perHour; self.measured = measured
                self.hoursDriftPct = hoursDriftPct; self.confidence = confidence
            }
        }

        public struct Totals: Decodable, Sendable {
            public let ranked: Int
            public let noHours: Int
            public let noPrice: Int
            /// Total planned profit over total hours; nil under three products.
            public let averagePerHour: Double?
            public let actualPerHour: Double?
            public let best: String?
            public let underpriced: Int

            public init(ranked: Int, noHours: Int, noPrice: Int, averagePerHour: Double?,
                        actualPerHour: Double?, best: String?, underpriced: Int) {
                self.ranked = ranked; self.noHours = noHours; self.noPrice = noPrice
                self.averagePerHour = averagePerHour; self.actualPerHour = actualPerHour
                self.best = best; self.underpriced = underpriced
            }
        }
    }

    public func profitPerHour(products: [JSONValue], orders: [JSONValue], expenses: [JSONValue],
                              inventory: [JSONValue], consumables: [JSONValue],
                              settings: [String: JSONValue], clients: [JSONValue],
                              language: String) throws -> ProfitPerHour {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG5, clients: ARG6 };
          var r = globalThis.KhaytProfitPerHour.productRates({
            products: ARG0, orders: ARG1, expenses: ARG2,
            inventory: ARG3, consumables: ARG4, settings: ARG5,
          }, {
            revenueOf: function (o) { return globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx); },
            partCostOf: function (p) { return globalThis.KhaytCalculatorCost.partTotalCost(p, ctx); },
            nameOf: function (p) {
              return globalThis.KhaytContentLanguages.read(p, 'name', ARG7, ARG5)
                || (p && p.name) || '';
            },
          });
          // What the web store lists is `storefront-catalog`'s decision, the
          // same one a publish makes — not a second reading of the flag here.
          var listed = globalThis.KhaytStorefrontCatalog
            .publishable(ARG0, ARG5, ARG7).map(function (p) { return String(p.id); });
          var hints = globalThis.KhaytProfitPerHour.storeHints(r, listed, { top: 3 });
          return { rows: r.rows, totals: r.totals,
                   storeBest: hints.best, storeUnderpriced: hints.underpriced };
        })()
        """#, [.array(products), .array(orders), .array(expenses), .array(inventory),
               .array(consumables), .object(settings), .array(clients), .string(language)],
              as: ProfitPerHour.self)
    }

    // MARK: - How many quotes turn into work

    /// The quote funnel, and the two win rates that disagree with each other.
    ///
    /// `lib/quote-funnel.js`. The last step counts `delivered` as well as
    /// `completed` — delivered is PAST completed in Khayt's pipeline, and
    /// leaving it out is what made the other app's win rate too low for every
    /// shop that marks work delivered.
    public struct QuoteFunnel: Decodable, Sendable {
        public let steps: [Step]
        public let totals: Totals

        public struct Step: Decodable, Sendable, Identifiable, Hashable {
            /// `created`, `sent`, `accepted`, `converted`, `finished`.
            public let key: String
            public let count: Int
            public let value: Double
            public var id: String { key }
        }

        public struct Totals: Decodable, Sendable {
            /// Nil for a shop that has never quoted — which is not a rate of
            /// nought.
            public let winRateByCount: Double?
            /// And by money, because ten small quotes won and one large one
            /// lost is a very different month from the reverse.
            public let winRateByValue: Double?
            public let medianDaysToDecide: Double?
            public let openCount: Int
            public let openValue: Double
            public let oldestOpenDays: Int?
        }
    }

    public func quoteFunnel(orders: [JSONValue], now: Date,
                            settings: [String: JSONValue], clients: [JSONValue])
        throws -> QuoteFunnel {
        // `order-money` still lives in JavaScript, so what each quote is worth
        // is worked out once, in order, and handed across. The funnel itself is
        // `KhaytCore.QuoteFunnel`, and `business-scope` is native.
        let prices: [Double] = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          return ARG0.map(function (o) {
            var n = Number(globalThis.KhaytOrderMoney.orderNetRevenueBase(o, ctx));
            return isFinite(n) ? n : 0;
          });
        })()
        """#, [.array(orders), .object(settings), .array(clients)], as: [Double].self)

        let report = KhaytCore.QuoteFunnel.report(
            orders: orders, prices: prices, now: now.timeIntervalSince1970 * 1000,
            countsForBusiness: { BusinessScope.countsForBusiness($0) })
        return QuoteFunnel(
            steps: report.steps.map { QuoteFunnel.Step(key: $0.key, count: $0.count,
                                                       value: $0.value) },
            totals: QuoteFunnel.Totals(
                winRateByCount: report.totals.winRateByCount,
                winRateByValue: report.totals.winRateByValue,
                medianDaysToDecide: report.totals.medianDaysToDecide,
                openCount: report.totals.openCount,
                openValue: report.totals.openValue,
                oldestOpenDays: report.totals.oldestOpenDays))
    }

    // MARK: - The day, closed

    /// Per order, in order: finished, still open work, and net revenue in the
    /// base currency, from `KhaytOrderStatus` and `KhaytOrderMoney` so the
    /// End of Day figures are the ones every other report shows. The day
    /// itself is `EndOfDay.report`, native.
    public func endOfDayFacts(orders: [JSONValue], settings: [String: JSONValue],
                              clients: [JSONValue]) throws -> [EndOfDay.Facts] {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          var S = globalThis.KhaytOrderStatus;
          return ARG0.map(function (o) {
            var finished = !!S.isFinished(o);
            var n = finished ? Number(globalThis.KhaytOrderMoney.orderNetRevenueBase(o, ctx)) : 0;
            return { finished: finished, open: !!S.isOpen(o), revenue: isFinite(n) ? n : 0 };
          });
        })()
        """#, [.array(orders), .object(settings), .array(clients)], as: [EndOfDay.Facts].self)
    }

    // MARK: - Can the shop take this job?

    /// Agreed, unfinished work against the hours each machine is actually run.
    ///
    /// `lib/capacity.js`. The load is NOT clamped at 100: a machine booked
    /// three weeks over is a different answer from one exactly full, and the
    /// rule this replaces clamped that difference away. `daysToClear` is the
    /// figure a shop acts on — a percentage is a fact, a date is a decision.
    public struct Capacity: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let machineId: String
            public let name: String
            public let color: String
            public let hoursPerDay: Double
            public let bookedHours: Double
            public let jobs: Int
            public let availableHours: Double
            /// Nil when the machine has no target — a percentage of nothing is
            /// not zero.
            public let loadPct: Double?
            public let daysToClear: Double?
            public let overbooked: Bool
            public var id: String { machineId }
        }

        public struct Totals: Decodable, Sendable {
            public let bookedHours: Double
            public let availableHours: Double
            /// Hours on machines with no target, or on no machine at all. Held
            /// apart because they cannot be a percentage of anything — and
            /// saying nothing about them is how they stay invisible.
            public let untargeted: Double
            public let jobs: Int
            public let loadPct: Double?
            public let daysToClear: Double?
            public let overbooked: Bool
            public let noTargets: Bool
        }
    }

    public func capacity(machines: [JSONValue], orders: [JSONValue],
                         days: Int, unassigned: String) throws -> Capacity {
        // Native since the port — `KhaytCore.Capacity`. The hours are the
        // order's own `printTime`, which is what the rule defaults to.
        let hours = orders.map { order -> Double in
            guard case .object(let o) = order else { return 0 }
            let n = JSSemantics.number(o["printTime"])
            return n.isFinite ? n : 0
        }
        let report = KhaytCore.Capacity.report(
            machines: machines, orders: orders, hours: hours,
            days: Double(days), unassigned: unassigned)
        return Capacity(
            rows: report.rows.map {
                Capacity.Row(machineId: $0.machineId, name: $0.name, color: $0.color,
                             hoursPerDay: $0.hoursPerDay, bookedHours: $0.bookedHours,
                             jobs: $0.jobs, availableHours: $0.availableHours,
                             loadPct: $0.loadPct, daysToClear: $0.daysToClear,
                             overbooked: $0.overbooked)
            },
            totals: Capacity.Totals(bookedHours: report.totals.bookedHours,
                                    availableHours: report.totals.availableHours,
                                    untargeted: report.totals.untargeted,
                                    jobs: report.totals.jobs,
                                    loadPct: report.totals.loadPct,
                                    daysToClear: report.totals.daysToClear,
                                    overbooked: report.totals.overbooked,
                                    noTargets: report.totals.noTargets))
    }

    // MARK: - Who the customers are worth

    /// What each customer has been worth over its whole life with the shop.
    ///
    /// `lib/client-value.js`. Lifetime value is revenue EARNED — finished,
    /// unvoided, in the shop's trade — the same set `top-lists` and the P&L
    /// count. A quote is not lifetime value however large it is, which is the
    /// bug the module was written to end.
    public struct ClientValue: Decodable, Sendable {
        public let rows: [Row]
        public let totals: Totals

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let clientId: String
            public let name: String
            public let value: Double
            public let jobs: Int
            public let averageJob: Double
            /// Days since the last finished job. Nil for a customer that has
            /// never had one — which is not the same as a very old one.
            public let daysSince: Int?
            /// Has this customer stopped coming back? False for one that never
            /// started: it has not gone anywhere.
            public let quiet: Bool
            public let shareOfRevenue: Double
            /// Agreed work not yet earned. Not part of `value`, and a quote is
            /// not part of this.
            public let inFlight: Double
            public var id: String { clientId }
        }

        public struct Totals: Decodable, Sendable {
            public let earned: Double
            public let clients: Int
            /// How badly it would hurt to lose the biggest one. A shop with 60%
            /// of its revenue in one customer has a different business from one
            /// with 6%.
            public let topShare: Double
            public let quiet: Int
        }
    }

    public func clientValue(clients: [JSONValue], orders: [JSONValue],
                            now: Date, quietDays: Int, limit: Int,
                            settings: [String: JSONValue], language: String)
        throws -> ClientValue {
        // Two things still live in JavaScript: `order-money` says what a job
        // earned, and `content-languages` decides WHICH of a customer's names
        // this reader gets. Both are worked out once, in order, and handed
        // across; the rule itself is `KhaytCore.ClientValue`.
        struct Resolved: Decodable { let revenues: [Double]; let names: [String] }
        let resolved: Resolved = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG2, clients: ARG0 };
          return {
            revenues: ARG1.map(function (o) {
              var n = Number(globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx));
              return isFinite(n) ? n : 0;
            }),
            names: ARG0.map(function (c) {
              return String(globalThis.KhaytContentLanguages.read(c, 'name', ARG3, ARG2)
                || (c && (c.name || c.company)) || '');
            }),
          };
        })()
        """#, [.array(clients), .array(orders), .object(settings), .string(language)],
                          as: Resolved.self)

        var nameByIndex: [Int: String] = [:]
        for (i, name) in resolved.names.enumerated() { nameByIndex[i] = name }
        // Matched by IDENTITY of the row rather than by id, because two rows
        // can carry the same id and the original names each from its own.
        var nameFor: [String: String] = [:]
        for (i, client) in clients.enumerated() {
            guard case .object(let c) = client, let id = c["id"],
                  JSSemantics.truthy(id) else { continue }
            let key = JSSemantics.text(id)
            if nameFor[key] == nil { nameFor[key] = nameByIndex[i] ?? "" }
        }

        let report = KhaytCore.ClientValue.report(
            clients: clients, orders: orders, revenues: resolved.revenues,
            now: now.timeIntervalSince1970 * 1000,
            quietDays: Double(quietDays), limit: limit,
            countsForBusiness: { BusinessScope.countsForBusiness($0) },
            nameOf: { client in
                guard case .object(let c) = client, let id = c["id"] else { return "" }
                return nameFor[JSSemantics.text(id)] ?? ""
            })

        return ClientValue(
            rows: report.rows.map {
                ClientValue.Row(clientId: $0.clientId, name: $0.name, value: $0.value,
                                jobs: $0.jobs, averageJob: $0.averageJob,
                                daysSince: $0.daysSince, quiet: $0.quiet,
                                shareOfRevenue: $0.shareOfRevenue, inFlight: $0.inFlight)
            },
            totals: ClientValue.Totals(earned: report.totals.earned,
                                       clients: report.totals.clients,
                                       topShare: report.totals.topShare,
                                       quiet: report.totals.quiet))
    }

    // MARK: - Cash flow

    /// What actually came in and what actually went out, month by month.
    ///
    /// NOT the P&L. A quarter's net says what the shop EARNED; this says what
    /// reached and left the bank, counted on the day money moved. A shop can be
    /// profitable and unable to pay the rent, and that gap is why both exist.
    ///
    /// `lib/cash-flow.js` decides which orders are cash — unvoided, in the
    /// shop's trade, and scaled by the share actually PAID, because `paidAt` is
    /// set on a deposit too.
    public struct CashFlow: Decodable, Sendable {
        public let rows: [Month]
        public let totals: Totals

        public struct Month: Decodable, Sendable, Identifiable, Hashable {
            public let month: String
            public let collected: Double
            public let paidOut: Double
            public let net: Double
            public var id: String { month }
        }

        public struct Totals: Decodable, Sendable {
            public let collected: Double
            public let paidOut: Double
            public let net: Double
            /// Six empty months and six months that genuinely netted nothing
            /// read the same in the totals and are not the same thing.
            public let anyMovement: Bool
            /// Money collected on a day nobody recorded, so no month can hold
            /// it. `paidAt` was added after Khayt had been in use, so a shop's
            /// older orders carry an amount and no date. Deliberately NOT part
            /// of `collected` or `net` — those are what the columns add up to,
            /// and a total that included an unplaceable figure would disagree
            /// with the chart printed above it.
            public let undated: Double
            /// Refunds after a void with no day — money out no month holds.
            /// Optional on the wire: a report from before #2960 (a cached
            /// one, the JS rule's, a fixture) has no such key, and must
            /// still decode — as nothing refunded undated.
            public var undatedOut: Double = 0
        }
    }

    public func cashFlow(orders: [JSONValue], expenses: [JSONValue],
                         endMonth: String, months: Int,
                         settings: [String: JSONValue], clients: [JSONValue])
        throws -> CashFlow {
        // `order-money` still says what an order earned — it has not moved —
        // so its answer is worked out once, in order, and handed across. The
        // rule about WHICH money is cash, and which month holds it, is
        // `KhaytCore.CashFlow` now.
        //
        // `billed` is what the customer was asked to pay, in the order's own
        // currency (`orderGrossRaw`): the price, plus the tax on a shop that
        // adds it on top. Cash received is capped at THAT, not at the price —
        // capping at the price dropped the 8.25 a customer paid on a 100 job
        // at 8.25%. An order settled before #1718 holds `paidAmount == price`,
        // so it still counts exactly what was paid.
        let money: [[Double]] = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          var M = globalThis.KhaytOrderMoney;
          return ARG0.map(function (o) {
            var n = Number(M.orderNetRevenueBase(o, ctx));
            var g = Number(M.orderGrossRaw(o, { settings: ARG1 }));
            // Money received after a void, and refunds of it, each in the
            // shop's currency — what lib/cash-flow.js's default `toBase` gives
            // (#2960). Row: [net, gross, k, before, k receipts…, refunds…], in
            // the order the record holds them (a pre-receipts record is one).
            // `before`: money paid before a void (`paidBeforeVoidOf`, Turki,
            // Dec 4), in the shop's currency — cash in on its own day.
            var pav = o && o.paidAfterVoid && typeof o.paidAfterVoid === 'object' ? o.paidAfterVoid : null;
            // `ctx` carries the clients: a job priced in its customer's currency (a KWD client) converts at
            // that rate, not 1:1 in the shop's (money fuzz r5, as #3164 did for revenue).
            var base = function (v) { var b = Number(M.orderToBase(Number(v) || 0, o, ctx)); return isFinite(b) ? b : 0; };
            var receipts = !pav ? [] : Array.isArray(pav.receipts) ? pav.receipts
              : (Number(pav.amount) > 0 ? [{ at: pav.at, amount: pav.amount }] : []);
            var P = globalThis.KhaytOrderPayment;
            var before = base(P.paidBeforeVoidOf(o));
            var pavRefunds = pav && Array.isArray(pav.refunds) ? pav.refunds : [];
            // Money received ABOVE the bill (`overpaid`, #3055): its receipts at
            // what each FIRST received (`overpaidReceiptsGross`, #3171: a
            // correction lowers `amount` and is dated apart), one per key, its
            // dated reversals, and its refunds, in the same order
            // CashFlow.overpaidReceiptsGross / overpaidReversals walk them.
            var opIn = typeof P.overpaidReceiptsGross === 'function' ? P.overpaidReceiptsGross(o) : P.overpaidReceipts(o);
            var opRev = typeof P.overpaidReversals === 'function' ? P.overpaidReversals(o) : [];
            var opOut = o && o.overpaid && Array.isArray(o.overpaid.refunds) ? o.overpaid.refunds : [];
            // Row: [net, gross, k receipts, before, refunds, overpaid in, overpaid reversals, rate,
            //       before (own), receipts…, refunds…, overpaid receipts…, overpaid reversals…,
            //       overpaid refunds…]
            // The order's rate into the shop's currency (orderToBase is one multiplication, so each
            // payment-log entry converts exactly natively), and what was paid before a void in the job's
            // own currency (the log is read in it): #129, payments as dated facts.
            var factor = base(1);
            var beforeOwn = Number(P.paidBeforeVoidOf(o)) || 0;
            var out = [isFinite(n) ? n : 0, isFinite(g) ? g : 0, receipts.length, before, pavRefunds.length, opIn.length,
                       opRev.length, factor, isFinite(beforeOwn) ? beforeOwn : 0];
            receipts.forEach(function (rc) { out.push(base(rc && rc.amount)); });
            pavRefunds.forEach(function (rf) { out.push(base(rf && rf.amount)); });
            opIn.forEach(function (rc) { out.push(base(rc && rc.amount)); });
            opRev.forEach(function (rv) { out.push(base(rv && rv.amount)); });
            opOut.forEach(function (rf) { out.push(base(rf && rf.amount)); });
            return out;
          });
        })()
        """#, [.array(orders), .object(ruleSettings(settings)), .array(clients)], as: [[Double]].self)

        // The row's four lists, by the counts at its head (see above).
        func slices(_ row: [Double]) -> (receipts: [Double], refunds: [Double], opIn: [Double], opRev: [Double],
                                         opOut: [Double]) {
            let k = row.count > 2 ? Int(row[2]) : 0
            let r = row.count > 4 ? Int(row[4]) : 0
            let j = row.count > 5 ? Int(row[5]) : 0
            let v = row.count > 6 ? Int(row[6]) : 0
            let rest = Array(row.dropFirst(9))
            let receipts = Array(rest.prefix(k))
            let refunds = Array(rest.dropFirst(k).prefix(r))
            let opIn = Array(rest.dropFirst(k + r).prefix(j))
            let opRev = Array(rest.dropFirst(k + r + j).prefix(v))
            let opOut = Array(rest.dropFirst(k + r + j + v))
            return (receipts, refunds, opIn, opRev, opOut)
        }
        let cut = money.map(slices)
        let report = KhaytCore.CashFlow.report(orders: orders, revenues: money.map { $0[0] },
                                               billed: money.map { $0[1] },
                                               receiptsIn: cut.map(\.receipts),
                                               refundsOut: cut.map(\.refunds),
                                               beforeIn: money.map { $0.count > 3 ? $0[3] : 0 },
                                               beforeOwnIn: money.map { $0.count > 8 ? $0[8] : 0 },
                                               toBaseFactor: money.map { $0.count > 7 ? $0[7] : 1 },
                                               overpaidIn: cut.map(\.opIn),
                                               overpaidReversed: cut.map(\.opRev),
                                               overpaidOut: cut.map(\.opOut),
                                               expenses: expenses, endMonth: endMonth,
                                               months: Double(months))
        return CashFlow(
            rows: report.rows.map { CashFlow.Month(month: $0.month, collected: $0.collected,
                                                   paidOut: $0.paidOut, net: $0.net) },
            totals: CashFlow.Totals(collected: report.totals.collected,
                                    paidOut: report.totals.paidOut, net: report.totals.net,
                                    anyMovement: report.totals.anyMovement,
                                    undated: report.totals.undated,
                                    undatedOut: report.totals.undatedOut))
    }

    // MARK: - Cost and revenue trends

    /// Twelve months of what an hour of printing earned and what a gram of
    /// material cost — `lib/cost-trends.js`, over the same money and scope
    /// rules as everything else here. Nulls where a month has no answer.
    public struct CostTrends: Decodable, Sendable {
        public let months: [Month]
        public let perHour: Double?
        public let costPerGram: Double?

        public struct Month: Decodable, Sendable, Identifiable, Hashable {
            public let key: String
            public let revenue: Double
            public let hours: Double
            public let perHour: Double?
            public let costPerGram: Double?
            public let spoolsOpened: Int
            public var id: String { key }
        }

        /// Anything drawn at all: a window with no finished hours and no
        /// spool opened is a blank chart, and a blank chart says so.
        public var anyReading: Bool { months.contains { $0.perHour != nil || $0.costPerGram != nil } }
    }

    public func costTrends(orders: [JSONValue], spools: [JSONValue],
                           settings: [String: JSONValue], clients: [JSONValue],
                           now: Date, months: Int = 12) throws -> CostTrends {
        // `order-money` still lives in JavaScript, so each job's revenue is
        // worked out once, in order, and handed across; `business-scope` is
        // native. The two figures are `KhaytCore.CostTrends` now.
        let revenues: [Double] = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          return ARG0.map(function (o) {
            var n = Number(globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx));
            return isFinite(n) ? n : 0;
          });
        })()
        """#, [.array(orders), .object(settings), .array(clients)], as: [Double].self)

        let report = KhaytCore.CostTrends.report(
            orders: orders, spools: spools, revenues: revenues,
            now: now.timeIntervalSince1970 * 1000, months: months,
            countsForBusiness: { BusinessScope.countsForBusiness($0) })
        return CostTrends(
            months: report.months.map {
                CostTrends.Month(key: $0.key, revenue: $0.revenue, hours: $0.hours,
                                 perHour: $0.perHour, costPerGram: $0.costPerGram,
                                 spoolsOpened: $0.spoolsOpened)
            },
            perHour: report.perHour, costPerGram: report.costPerGram)
    }

    // MARK: - How long a job takes

    /// Days from the day a job was taken to the day it was finished —
    /// `lib/cycle-time.js`. By month, and by product. Nulls where a month
    /// finished nothing.
    public struct CycleTime: Decodable, Sendable {
        public let months: [Month]
        public let avgDays: Double?
        public let jobs: Int

        public struct Month: Decodable, Sendable, Identifiable, Hashable {
            public let key: String
            public let avgDays: Double?
            public let jobs: Int
            public var id: String { key }
        }
    }

    public struct LeadTime: Decodable, Sendable {
        public let rows: [Row]
        public let jobs: Int

        public struct Row: Decodable, Sendable, Identifiable, Hashable {
            public let key: String
            public let productId: String?
            public let name: String
            public let avgDays: Double
            public let fastest: Double
            public let slowest: Double
            public let jobs: Int
            public var id: String { key }
        }
    }

    /// Native since the port — `KhaytCore.CycleTime`, with `business-scope`
    /// (already native) called directly rather than through the bridge.
    public func cycleTime(orders: [JSONValue], now: Date, months: Int = 6) throws -> CycleTime {
        let report = KhaytCore.CycleTime.report(
            orders: orders, now: now.timeIntervalSince1970 * 1000, months: months,
            countsForBusiness: { BusinessScope.countsForBusiness($0) })
        return CycleTime(
            months: report.months.map { CycleTime.Month(key: $0.key, avgDays: $0.avgDays,
                                                        jobs: $0.jobs) },
            avgDays: report.avgDays, jobs: report.jobs)
    }

    public func leadTimeByProduct(orders: [JSONValue], top: Int = 10) throws -> LeadTime {
        let report = KhaytCore.CycleTime.byProduct(
            orders: orders, top: top,
            countsForBusiness: { BusinessScope.countsForBusiness($0) })
        return LeadTime(
            rows: report.rows.map { LeadTime.Row(key: $0.key, productId: $0.productId,
                                                 name: $0.name, avgDays: $0.avgDays,
                                                 fastest: $0.fastest, slowest: $0.slowest,
                                                 jobs: $0.jobs) },
            jobs: report.jobs)
    }

    // MARK: - What was thrown away

    /// Six months of wasted grams, stacked by failure type — `lib/waste-trend.js`.
    /// `types` are the columns in stacking order, heaviest first, `other` last
    /// only when something fell in it.
    public struct WasteTrend: Decodable, Sendable {
        public init(types: [String], months: [Month], total: Double, entries: Int,
                    byType: [String: Double]) {
            self.types = types; self.months = months; self.total = total
            self.entries = entries; self.byType = byType
        }
        public let types: [String]
        public let months: [Month]
        public let total: Double
        public let entries: Int
        public let byType: [String: Double]

        public struct Month: Decodable, Sendable, Identifiable, Hashable {
            public init(key: String, total: Double, byType: [String: Double], entries: Int) {
                self.key = key; self.total = total; self.byType = byType; self.entries = entries
            }
            public let key: String
            public let total: Double
            public let byType: [String: Double]
            public let entries: Int
            public var id: String { key }
        }
    }

    public func wasteTrend(wasteLog: [JSONValue], now: Date, months: Int = 6, named: Int = 3) throws -> WasteTrend {
        let t = KhaytCore.WasteTrend.trend(wasteLog, now: now.timeIntervalSince1970 * 1000,
                                           months: months, named: named)
        return WasteTrend(types: t.types,
                          months: t.months.map {
                              WasteTrend.Month(key: $0.key, total: $0.total,
                                               byType: $0.byType, entries: $0.entries) },
                          total: t.total, entries: t.entries, byType: t.byType)
    }

    // MARK: - Whether the shop keeps its promises

    /// Of the finished jobs that had a due date, how many were done by it —
    /// `lib/on-time.js`. `rate` is nil when nothing was promised.
    public struct OnTime: Decodable, Sendable {
        public init(promised: Int, onTime: Int, late: Int, rate: Double?,
                    avgDelayDays: Double?, worstDelayDays: Double?, lateJobs: [LateJob]) {
            self.promised = promised; self.onTime = onTime; self.late = late
            self.rate = rate; self.avgDelayDays = avgDelayDays
            self.worstDelayDays = worstDelayDays; self.lateJobs = lateJobs
        }
        public let promised: Int
        public let onTime: Int
        public let late: Int
        public let rate: Double?
        public let avgDelayDays: Double?
        public let worstDelayDays: Double?
        public let lateJobs: [LateJob]

        public struct LateJob: Decodable, Sendable, Identifiable, Hashable {
            public init(id: String, project: String, dueDate: String,
                        finishedDay: String, delayDays: Double) {
                self.id = id; self.project = project; self.dueDate = dueDate
                self.finishedDay = finishedDay; self.delayDays = delayDays
            }
            public let id: String
            public let project: String
            public let dueDate: String
            public let finishedDay: String
            public let delayDays: Double
        }
    }

    public func onTime(orders: [JSONValue]) throws -> OnTime {
        // `countsForBusiness` is `BusinessScope`, which is ported — and still
        // bundled, because `order-money`, `kpi-rows` and `top-lists` read the
        // global at run time. It leaves when they do.
        let r = KhaytCore.OnTime.record(orders)
        return OnTime(promised: r.promised, onTime: r.onTime, late: r.late, rate: r.rate,
                      avgDelayDays: r.avgDelayDays,
                      worstDelayDays: r.worstDelayDays.map(Double.init),
                      lateJobs: r.lateJobs.map {
                          OnTime.LateJob(id: $0.id, project: $0.project, dueDate: $0.dueDate,
                                         finishedDay: $0.finishedDay,
                                         delayDays: Double($0.delayDays)) })
    }

    // MARK: - The LAN server: what the phone is shown, and the gate in front

    /// Each of these returns the BODY as the Node server writes it —
    /// `JSON.stringify` on the JavaScript side, not a Swift re-encoding —
    /// because a phone that gets a slightly different page from the Mac than
    /// from the PC is a phone whose shop cannot tell which one is wrong.
    public func lanStatusBody(store: JSONValue, today: String) throws -> String {
        try runtime.call2("JSON.stringify(globalThis.KhaytLanPages.statusJson(ARG0, ARG1))",
                          [store, .string(today)], as: String.self)
    }
    public func lanQueueBody(store: JSONValue) throws -> String {
        try runtime.call2("JSON.stringify(globalThis.KhaytLanPages.queueJson(ARG0))", [store], as: String.self)
    }
    public func lanManifestBody(store: JSONValue) throws -> String {
        try runtime.call2("JSON.stringify(globalThis.KhaytLanPages.manifest(ARG0))", [store], as: String.self)
    }
    public func lanServiceWorker() throws -> String {
        try runtime.call2("globalThis.KhaytLanPages.serviceWorker()", [], as: String.self)
    }
    public func lanQueuePage(store: JSONValue, now: String) throws -> String {
        try runtime.call2("globalThis.KhaytLanPages.queuePage(ARG0, { now: ARG1 })",
                          [store, .string(now)], as: String.self)
    }
    /// The 404 body, listing what THIS host routes.
    ///
    /// The endpoints are passed in rather than taken from the rule's own list:
    /// that list is the Node server's, and this app serves a subset of it. A
    /// 404 here that recited it advertised eleven routes that answer 404 on
    /// this host — five owner-data APIs and six integration webhooks — to a
    /// caller who has shown no PIN.
    public func lanNotFoundBody(endpoints: [String]) throws -> String {
        try runtime.call2("JSON.stringify(globalThis.KhaytLanPages.notFound(ARG0))",
                          [.array(endpoints.map { .string($0) })], as: String.self)
    }
    /// The four headers every response carries, JSON included.
    public func lanSecurityHeaders() throws -> [String: String] {
        try runtime.call2("globalThis.KhaytLanPages.SECURITY_HEADERS", [], as: [String: String].self)
    }

    /// A failed PIN, recorded: the same bucket rule the Node server keeps.
    public struct LanFailures: Decodable, Sendable, Equatable {
        public let count: Double
        public let resetAt: Double
        public init(count: Double, resetAt: Double) { self.count = count; self.resetAt = resetAt }
        public var json: JSONValue { .object(["count": .number(count), "resetAt": .number(resetAt)]) }
    }
    public func lanBumpFailure(_ prev: LanFailures?, now: Date, lockoutMs: Double = 60_000) throws -> LanFailures {
        try runtime.call2("globalThis.KhaytLanAuth.bumpFailure(ARG0, ARG1, { lockoutMs: ARG2 })",
                          [prev?.json ?? .null, .number(now.timeIntervalSince1970 * 1000), .number(lockoutMs)],
                          as: LanFailures.self)
    }
    /// The whole server's failure budget: `lib/lan-auth.js globalAuthThrottle`
    /// (50 wrong PINs a minute from ALL addresses, then a minute's cooldown).
    /// Per-address lockouts alone let an attacker with many addresses — or one
    /// IPv6 prefix — keep guessing at full speed.
    public struct LanThrottle: Codable, Sendable, Equatable {
        public var windowStart: Double = 0
        public var count: Double = 0
        public var blockedUntil: Double = 0
        public init() {}
    }
    public func lanGlobalThrottle(_ state: LanThrottle, now: Date, failed: Bool) throws -> (blocked: Bool, state: LanThrottle) {
        struct Out: Decodable { let blocked: Bool; let state: LanThrottle }
        let st = JSONValue.object(["windowStart": .number(state.windowStart), "count": .number(state.count),
                                   "blockedUntil": .number(state.blockedUntil)])
        let out = try runtime.call2(
            "(function (s) { const b = globalThis.KhaytLanAuth.globalAuthThrottle(s, ARG1, ARG2); return { blocked: b, state: s }; })(ARG0)",
            [st, .number(now.timeIntervalSince1970 * 1000), .bool(failed)], as: Out.self)
        return (out.blocked, out.state)
    }

    public func lanIsLockedOut(_ rec: LanFailures?, now: Date) throws -> Bool {
        try runtime.call2("globalThis.KhaytLanAuth.isLockedOut(ARG0, ARG1)",
                          [rec?.json ?? .null, .number(now.timeIntervalSince1970 * 1000)], as: Bool.self)
    }

    // The customer's way in: `lib/lan-intake.js`.

    /// The intake form. `shopName` and `currency` are escaped HERE, in the
    /// module's own escaper, exactly as the Node handler escapes them before
    /// the template sees them. `quoteEnabled` adds the model-upload widget,
    /// which needs the estimate route — a host without it passes false.
    public func lanIntakePage(store: JSONValue, quoteEnabled: Bool) throws -> String {
        try runtime.call2("""
            (function (s, q) {
              var L = globalThis.KhaytLanAuth, st = (s && s.settings) || {};
              return globalThis.KhaytLanIntake.formPage(L.lanEscapeHtml(st.shopName || 'Khayt'),
                                                        L.lanEscapeHtml(st.currency || ''), !!q);
            })(ARG0, ARG1)
            """, [store, .bool(quoteEnabled)], as: String.self)
    }
    public func lanIntakeTooManyPage() throws -> String {
        try runtime.call2("globalThis.KhaytLanIntake.tooManyPage()", [], as: String.self)
    }

    /// What a posted form became, or why it was refused.
    public struct LanIntakeOutcome: Decodable, Sendable {
        public let ok: Bool
        public let status: Double?
        public let error: String?
        public let entry: JSONValue?
    }
    /// `body` is the parsed JSON the customer posted; `shopName` is the shop's
    /// own (unescaped) for the consent record; `id` the host minted; `nowIso`
    /// the shop's clock as JavaScript prints it.
    /// `quoted` is the figure THIS server produced, recalled by the reference
    /// the browser holds — never a number taken off the wire. A visitor can
    /// post any price they like; the shop must see what it actually said.
    public func lanIntakeSubmission(body: JSONValue, shopName: String, id: String, nowIso: String,
                                    quoted: JSONValue? = nil) throws -> LanIntakeOutcome {
        try runtime.call2("""
            globalThis.KhaytLanIntake.submission(ARG0,
              { shopName: ARG1, id: ARG2, nowIso: ARG3, quoted: ARG4 })
            """,
            [body, .string(shopName), .string(id), .string(nowIso), quoted ?? .null],
            as: LanIntakeOutcome.self)
    }

    /// One per-address bucket advanced — the server's `bumpRate`. The record
    /// has the failures' shape (count, resetAt) so one struct serves both.
    public struct LanRateStep: Decodable, Sendable {
        public let allowed: Bool
        public let rec: LanFailures
    }
    public func lanIntakeRate(_ prev: LanFailures?, now: Date, limit: Int) throws -> LanRateStep {
        try runtime.call2("globalThis.KhaytLanIntake.bumpRate(ARG0, ARG1, ARG2)",
                          [prev?.json ?? .null, .number(now.timeIntervalSince1970 * 1000), .number(Double(limit))],
                          as: LanRateStep.self)
    }
    /// The module's constants, so the host and the rule cannot drift apart.
    public struct LanIntakeLimits: Decodable, Sendable {
        public let SESSION_GRANT_LIMIT: Double
        public let SUBMIT_LIMIT: Double
        public let SESSION_MS: Double
        public let COOKIE: String
    }
    public func lanIntakeLimits() throws -> LanIntakeLimits {
        try runtime.call2("""
            ({ SESSION_GRANT_LIMIT: globalThis.KhaytLanIntake.SESSION_GRANT_LIMIT,
               SUBMIT_LIMIT: globalThis.KhaytLanIntake.SUBMIT_LIMIT,
               SESSION_MS: globalThis.KhaytLanIntake.SESSION_MS,
               COOKIE: globalThis.KhaytLanIntake.COOKIE })
            """, [], as: LanIntakeLimits.self)
    }

    // The customer's quote page: `lib/lan-quote-page.js`.

    /// The shop's name as the quote route reads it: `settings.shopName`, else
    /// the business name in the book's own language, else "Khayt".
    public func lanQuoteShopName(store: JSONValue) throws -> String {
        try runtime.call2("""
            (function (s) {
              var st = (s && s.settings) || {};
              return st.shopName
                || globalThis.KhaytContentLanguages.read(st, 'biz', st.lang || 'en', st)
                || 'Khayt';
            })(ARG0)
            """, [store], as: String.self)
    }
    /// A slicer plugin's capture, checked field by field (`lib/connector-slice.js`):
    /// `{ok:true, capture, dropped}` or `{ok:false, reason, field}`.
    public func connectorCheckSlice(_ capture: JSONValue, maxFileBytes: Int) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytConnectorSlice.check(ARG0, { maxFileBytes: ARG1 })",
                          [capture, .number(Double(maxFileBytes))], as: JSONValue.self)
    }
    /// The queue a paired slicer plugin's tab may see (`lib/connector-queue.js`):
    /// `[snapshot JSON, the same without its time]` — the second is what the
    /// route's ETag is taken over, so an unchanged queue is a 304.
    public func connectorQueue(book: JSONValue, connectorId: String, nowMs: Double, shopName: String,
                               inboxWaiting: Int) throws -> [String] {
        try runtime.call2("""
            (function (b, o) {
              var s = globalThis.KhaytConnectorQueue.snapshot(b, o);
              var t = Object.assign({}, s); delete t.at;
              return [JSON.stringify(s), JSON.stringify(t)];
            })(ARG0, ARG1)
            """, [book, .object(["connectorId": .string(connectorId), "now": .number(nowMs),
                                 "shopName": .string(shopName), "inboxWaiting": .number(Double(inboxWaiting))])],
            as: [String].self)
    }
    /// The shop's price for a sliced plate (`lib/connector-price.js
    /// priceSlice`): `{currency, qty, unit, total, rounded, basis, cost,
    /// margin}` or `{unpriced}`. The route decides what a device may see.
    public func connectorPrice(facts: JSONValue, context: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytConnectorPrice.priceSlice(ARG0, ARG1)", [facts, context],
                          as: JSONValue.self)
    }

    /// `YYYY-MM-DD` in the shop's own calendar, as the rule compares it.
    public func lanQuoteExpired(order: JSONValue, today: String) throws -> Bool {
        try runtime.call2("globalThis.KhaytLanQuotePage.isQuoteExpired(ARG0, ARG1)",
                          [order, .string(today)], as: Bool.self)
    }
    public func lanQuotePage(order: JSONValue, shopName: String, approvePath: String, approvalToken: String,
                             alreadyApproved: Bool, expired: Bool, currencyLabel: String) throws -> String {
        try runtime.call2("""
            globalThis.KhaytLanQuotePage.renderLanQuoteApprovalPage({
              order: ARG0, shopName: ARG1, approvePath: ARG2, approvalToken: ARG3,
              alreadyApproved: ARG4, expired: ARG5, currencyLabel: ARG6 })
            """, [order, .string(shopName), .string(approvePath), .string(approvalToken),
                  .bool(alreadyApproved), .bool(expired), .string(currencyLabel)], as: String.self)
    }
    /// One of the small pages around the quote: `quote_not_found`,
    /// `invalid_link`, `order_not_found`, `invalid_link_approve`, `expired`,
    /// `cannot_approve`, `approved` — the Node route's inline HTML, verbatim.
    public func lanQuoteNotice(_ kind: String, project: String = "", shopName: String = "") throws -> String {
        try runtime.call2("globalThis.KhaytLanQuotePage.notice(ARG0, { project: globalThis.KhaytLanQuotePage.lanEscapeHtml(ARG1), shopName: ARG2 })",
                          [.string(kind), .string(project), .string(shopName)], as: String.self)
    }

    /// The approval applied to a book. `printLog` is the list to write back
    /// when `error` is nil and `found`; `order` the approved record.
    public struct LanQuoteApproval: Decodable, Sendable {
        public let found: Bool
        public let error: String?
        public let order: JSONValue?
        public let printLog: JSONValue?
        /// The shop's settings with the invoice counter advanced, when the
        /// approval gave the job its invoice number; nil when it did not.
        public let settings: JSONValue?
    }
    /// A sliced file's own figures, in the shape `publicQuote` takes.
    ///
    /// The slicer wrote what it is about to do into the G-code's comments, and
    /// those are worth more than any estimate this app could make from a mesh
    /// — so a customer who uploads a sliced file is quoted on the slicer's own
    /// numbers. `usable` is `lib/model-intake.js`'s: both a time AND a weight,
    /// or the file has told us nothing.
    ///
    /// Nil when the file carries neither, which the caller reports as
    /// `no-numbers` rather than guessing.
    public func gcodeIntake(text: String) throws -> JSONValue? {
        let answer = try runtime.call2("""
            (function (text) {
              var p = globalThis.KhaytGcodeParse.parseGcodeText(text);
              if (!(p && p.printTimeMins > 0 && p.filamentGrams > 0)) return null;
              return { exact: true, source: 'slicer',
                       printTimeMins: p.printTimeMins, filamentGrams: p.filamentGrams,
                       filamentType: p.filamentType, filamentCost: p.filamentCost,
                       slicer: p.slicer };
            })(ARG0)
            """, [.string(text)], as: JSONValue.self)
        if case .null = answer { return nil }
        return answer
    }

    /// What the SLICER said a file will take — time, weight, material — read by
    /// the shared parsers the other app imports with (`lib/model-intake.js`
    /// order): a G-code's own summary first, then a Bambu/Orca/Snapmaker 3MF's
    /// `slice_info.config` through `KhaytMfConvert.extractMeta`. Nil when the
    /// file carries no time AND weight — an unsliced model.
    ///
    /// The Mac imported models without this until Sep 2026, so a sliced 3MF
    /// that says 4 h 37 min was priced at a geometry guess of 0.97 h.
    public func slicerFigures(configs: [String: String], gcodeText: String?) throws -> [String: JSONValue]? {
        try slicerFigures(configs: configs, gcodeTexts: gcodeText.map { [$0] } ?? [])
    }

    /// The same, for a 3MF carrying SEVERAL embedded G-codes — one per plate,
    /// as "export all sliced plates" writes them. With no `slice_info` to list
    /// the plates, their figures are ADDED, as `lib/model-intake.js` adds them;
    /// taking the first was one plate's hours and grams for the whole project.
    /// Each text is a G-code's head and tail window, not the whole file.
    public func slicerFigures(configs: [String: String], gcodeTexts: [String]) throws -> [String: JSONValue]? {
        let members = JSONValue.array(configs.map { .object(["name": .string($0.key), "data": .string($0.value)]) })
        let answer = try runtime.call2(#"""
            (function (members, gtexts) {
              var mark = function (o) { o.source = 'slicer'; o.platesRead = 2; return o; };
              // THE SHARED RULE FIRST: `KhaytMfConvert.extractMeta` reads a
              // Bambu/Orca/Snapmaker slice_info plate by plate (#1602) — every
              // plate's time and filament, and the plates themselves when there
              // are several. Before an embedded G-code, which in a Bambu print
              // file is plate 1's alone.
              var meta = globalThis.KhaytMfConvert.extractMeta(members);
              if (meta && meta.totalGrams > 0 && meta.printMinutes > 0) {
                var slice = (members.find(function (m) { return /slice_info\.config$/i.test(m.name); }) || {}).data || '';
                var t = /<filament\b[^>]*\btype="([^"]+)"/i.exec(slice);
                var out = { printTimeMins: meta.printMinutes, filamentGrams: meta.totalGrams,
                            filamentType: t ? t[1] : '', slicer: 'Bambu/Orca' };
                if (Array.isArray(meta.plates) && meta.plates.length >= 2) out.plates = meta.plates;
                // Each spool's grams over the whole project, by slot — the
                // library's colour list is repaired from these (Oct 2026).
                if (Array.isArray(meta.filaments) && meta.filaments.length) out.filaments = meta.filaments;
                return mark(out);
              }
              var usable = [];
              for (var k = 0; k < gtexts.length; k++) {
                var p = globalThis.KhaytGcodeParse.parseGcodeText(gtexts[k]);
                if (p && p.printTimeMins > 0 && p.filamentGrams > 0) usable.push(p);
              }
              if (usable.length === 1) {
                var one = usable[0];
                return mark({ printTimeMins: one.printTimeMins, filamentGrams: one.filamentGrams,
                              filamentType: one.filamentType || '', filamentCost: one.filamentCost || null,
                              slicer: one.slicer || '' });
              }
              if (usable.length > 1) {
                var sum = function (key) {
                  var t = 0;
                  for (var j = 0; j < usable.length; j++) t += Number(usable[j][key]) || 0;
                  return Math.round(t * 100) / 100;
                };
                var typed = usable.find(function (g) { return g.filamentType; });
                var costed = usable.every(function (g) { return g.filamentCost != null && isFinite(g.filamentCost); });
                return mark({ printTimeMins: sum('printTimeMins'), filamentGrams: sum('filamentGrams'),
                              filamentType: typed ? typed.filamentType : '',
                              filamentCost: costed ? sum('filamentCost') : null,
                              slicer: usable[0].slicer || '' });
              }
              for (var i = 0; i < members.length; i++) {
                if (!/\.(config|txt)$/i.test(members[i].name)) continue;
                var q = globalThis.KhaytGcodeParse.parseGcodeText(members[i].data);
                if (q && q.printTimeMins > 0 && q.filamentGrams > 0)
                  return mark({ printTimeMins: q.printTimeMins, filamentGrams: q.filamentGrams,
                                filamentType: q.filamentType || '', filamentCost: q.filamentCost || null,
                                slicer: q.slicer || '' });
              }
              return null;
            })(ARG0, ARG1)
            """#, [members, .array(gcodeTexts.map(JSONValue.string))], as: JSONValue.self)
        guard case .object(let o) = answer else { return nil }
        return o
    }

    /// What a stranger's uploaded model may be quoted at: `lib/public-quote.js`.
    ///
    /// `intake` is the parsed file — `{ exact, printTimeMins, filamentGrams }`
    /// off a sliced G-code, or `{ source: 'geometry', geometry: {...} }` off a
    /// mesh this app measured itself. The rule is the reluctant one: it
    /// refuses far more often than it answers, and every refusal says why.
    ///
    /// The four dependencies are wired HERE rather than passed in, because
    /// they are the shop's own calculator and its own pricing rule: a customer
    /// must not be quoted on different maths from the one the shop would reach
    /// for the same part.
    public func publicQuote(intake: JSONValue, store: JSONValue, qty: Int) throws -> JSONValue {
        try runtime.call2("""
            (function (intake, store, qty) {
              var s = (store && store.settings) || {};
              var cal = KhaytEstimateCalibration.calibrate((store && store.printLog) || [],
                                                   { allocate: KhaytOrderFileLink.allocateActuals }, {});
              var opts = KhaytEstimateCalibration.applyCalibration(KhaytStl.fromSettings(s), cal);
              return globalThis.KhaytPublicQuote.publicQuote({
                intake: intake, store: store, qty: qty,
                deps: {
                  computePartBaseCost: KhaytCalculatorCost.computePartBaseCost,
                  quoteTotal: KhaytPricing.quoteTotal,
                  estimate: KhaytStl.estimateFromStl,
                  estimatorOpts: opts,
                },
              });
            })(ARG0, ARG1, ARG2)
            """, [intake, store, .number(Double(qty))], as: JSONValue.self)
    }

    /// The quote sheet this book would publish — `lib/quote-sheet.js` — or nil
    /// when public pricing is off or unconfigured, which is how it is
    /// withdrawn. The estimator is resolved EXACTLY as `publicQuote` above
    /// resolves it, calibration included, so the web and the LAN quote alike.
    /// The web store's catalogue: `lib/storefront-catalog.js`, the payload
    /// `PUT /catalog` takes. `heroes` maps a picture's file name to a web-sized
    /// data URI; a file missing from it publishes as its thumbnail. The shop's
    /// name is read the way the desktop's `shopField('biz')` reads it.
    public func storefrontCatalog(products: [JSONValue], settings: JSONValue, lang: String,
                                  withPhotos: Bool, heroes: [String: JSONValue]) throws -> JSONValue {
        try runtime.call2("""
            KhaytStorefrontCatalog.build({ products: ARG0, settings: ARG1, lang: ARG2, withPhotos: ARG3, heroes: ARG4,
              shopName: KhaytContentLanguages.read(ARG1 || {}, 'biz', ARG2, ARG1 || null) })
            """, [.array(products), settings, .string(lang), .bool(withPhotos), .object(heroes)], as: JSONValue.self)
    }

    /// What a customer would find wrong with each listing: `KhaytStorefrontCatalog.review`.
    public struct StorefrontReview: Decodable, Sendable, Equatable {
        public struct Listing: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let name: String
            public let issues: [String]
        }
        public let hidden: Int
        public let listings: [Listing]
    }

    public func storefrontReview(products: [JSONValue], settings: JSONValue, lang: String) throws -> StorefrontReview {
        try runtime.call2("KhaytStorefrontCatalog.review(ARG0, ARG1, ARG2)",
                          [.array(products), settings, .string(lang)], as: StorefrontReview.self)
    }

    /// How many products a catalogue publish would list.
    public func storefrontCount(products: [JSONValue], settings: JSONValue, lang: String) throws -> Int {
        try runtime.call2("KhaytStorefrontCatalog.publishable(ARG0, ARG1, ARG2).length",
                          [.array(products), settings, .string(lang)], as: Int.self)
    }

    /// The picture files a catalogue publish would send, once each, for the
    /// caller to resize.
    public func storefrontHeroPaths(products: [JSONValue], settings: JSONValue, lang: String) throws -> [String] {
        try runtime.call2("""
            (function (products, settings, lang) {
              var out = [];
              KhaytStorefrontCatalog.publishable(products, settings, lang).forEach(function (p) {
                KhaytProductImages.normalise(p).images.forEach(function (img) {
                  if (img.path && out.indexOf(img.path) < 0) out.push(img.path);
                });
              });
              return out;
            })(ARG0, ARG1, ARG2)
            """, [.array(products), settings, .string(lang)], as: [String].self)
    }

    public func quoteSheet(store: JSONValue, now: Date, staleAfterHours: Double) throws -> JSONValue? {
        let sheet = try runtime.call2("""
            (function (store, nowMs, stale) {
              var s = (store && store.settings) || {};
              var cal = KhaytEstimateCalibration.calibrate((store && store.printLog) || [],
                                                   { allocate: KhaytOrderFileLink.allocateActuals }, {});
              var opts = KhaytEstimateCalibration.applyCalibration(KhaytStl.fromSettings(s), cal);
              return KhaytQuoteSheet.build(store, { now: new Date(nowMs), staleAfterHours: stale, estimatorOpts: opts });
            })(ARG0, ARG1, ARG2)
            """, [store, .number(now.timeIntervalSince1970 * 1000), .number(staleAfterHours)], as: JSONValue.self)
        if case .null = sheet { return nil }
        return sheet
    }

    /// The shop's due dates as a calendar: `lib/lan-calendar.js`.
    public func lanCalendarFeed(store: JSONValue) throws -> String {
        LanCalendar.feed(store)
    }

    // The customer's order page and its survey: `lib/lan-order-page.js`.

    public func lanTrackingPage(order: JSONValue, store: JSONValue) throws -> String {
        try runtime.call2("globalThis.KhaytLanOrderPage.trackingPage(ARG0, ARG1)", [order, store], as: String.self)
    }
    /// `order_not_found` or `invalid_tracking_link`, verbatim from the route.
    public func lanOrderNotice(_ kind: String) throws -> String {
        try runtime.call2("globalThis.KhaytLanOrderPage.notice(ARG0)", [.string(kind)], as: String.self)
    }
    public struct LanSurveyCheck: Decodable, Sendable {
        public let ok: Bool
        public let status: Double?
        public let error: String?
        public let token: String?
        public let rating: Double?
        public let comment: String?
    }
    public func lanSurveyCheck(body: JSONValue) throws -> LanSurveyCheck {
        try runtime.call2("""
            (function (b) {
              var r = globalThis.KhaytLanOrderPage.surveyCheck(b);
              return r.ok ? { ok: true, token: String(r.token), rating: r.rating,
                              comment: (typeof r.comment === 'string' ? r.comment : null) } : r;
            })(ARG0)
            """, [body], as: LanSurveyCheck.self)
    }
    /// The order with its survey written and its token spent.
    public func lanSurveyPatch(order: JSONValue, rating: Double, comment: String?, nowIso: String) throws -> JSONValue {
        try runtime.call2("""
            (function (o, r, c, at) {
              var p = globalThis.KhaytLanOrderPage.surveyPatch(o, r, c, at);
              return JSON.parse(JSON.stringify(p));
            })(ARG0, ARG1, ARG2, ARG3)
            """, [order, .number(rating), comment.map { JSONValue.string($0) } ?? .null, .string(nowIso)],
            as: JSONValue.self)
    }
    public func lanSurveyLimit() throws -> Int {
        Int(try runtime.call2("globalThis.KhaytLanOrderPage.SURVEY_SUBMIT_LIMIT", [], as: Double.self))
    }

    public func lanQuoteApply(store: JSONValue, orderId: String, nowIso: String) throws -> LanQuoteApproval {
        try runtime.call2("""
            (function (s, id, now) {
              var data = Object.assign({}, s, { printLog: (s.printLog || []).slice() });
              var r = globalThis.KhaytLanQuotePage.applyQuoteApprovalToStore(data, id, now);
              if (!r) return { found: false, error: null, order: null, printLog: null, settings: null };
              if (r.error) return { found: true, error: r.error, order: r.order || null, printLog: null, settings: null };
              // The move into Pending goes on the job's trail, as Electron's
              // renderer writes it when its LAN server reports the approval
              // (`renderer/app-boot.js`), capped at the same 200. Without it
              // a customer-approved job's history began at its next move.
              var trail = Array.isArray(r.order.statusHistory) ? r.order.statusHistory.slice() : [];
              trail.push({ status: r.order.status, at: r.order.clientApprovedAt || now });
              r.order.statusHistory = trail.length > 200 ? trail.slice(-200) : trail;
              // An accepted quote is an invoice now, and an invoice has a
              // number: `KhaytOrderNew.ensureInvoiceNumber`, the counter a new
              // order takes from. Electron gives it one in the renderer when
              // the LAN server tells it; this app has no renderer, so it is
              // given here — inside the write, on the newest settings.
              var settings = Object.assign({}, s.settings || {});
              var given = globalThis.KhaytOrderNew.ensureInvoiceNumber(
                r.order, settings, new Date(now).getFullYear(), data.printLog, data.clients || []);
              return { found: true, error: null, order: r.order, printLog: data.printLog,
                       settings: given ? settings : null };
            })(ARG0, ARG1, ARG2)
            """, [store, .string(orderId), .string(nowIso)], as: LanQuoteApproval.self)
    }

    /// What `ensureInvoiceNumber` did: the job and settings as they now are,
    /// and the number given — nil when none was owed and nothing changed.
    public struct InvoiceNumbered: Decodable, Sendable {
        public let order: JSONValue
        public let settings: JSONValue
        public let number: String?
    }

    /// `lib/order-new.js`'s `ensureInvoiceNumber`: give a job that began as a
    /// quote the invoice number it is owed, advancing the shop's counter.
    /// Pure — the caller runs it INSIDE the store write and writes both back.
    ///
    /// `orders`, the book, moves the counter past every number already in
    /// it — settings do not sync, so a number another computer issued is only
    /// known from the jobs it wrote.
    ///
    /// `computer`: this Mac's own id (`linkedComputerId`). A job a phone marked
    /// `numberOwed` is numbered only by the computer it names (InvoiceNumberOwed);
    /// a caller that names none (an approval, an invoice drawn) never numbers one.
    /// `adopt`: the shop chose this computer to number it instead.
    public func ensureInvoiceNumber(order: JSONValue, settings: [String: JSONValue],
                                    year: Int, orders: [JSONValue] = [],
                                    clients: [JSONValue] = [],
                                    computer: String? = nil, adopt: Bool = false,
                                    now: Date? = nil, by: String? = nil) throws -> InvoiceNumbered {
        // `clients`: the book's customers, so the invoice is stamped with its buyer's numbers as
        // issued (lib/order-new.js stampIssued). Without them only its kind is stamped.
        var opts: [String: JSONValue] = [:]
        if let computer { opts["computer"] = .string(computer) }
        if adopt { opts["adopt"] = .bool(true) }
        // The moment of the write (a phone job numbered late is issued, dated and given its
        // year by it: lib/order-new.js, Dec 21), as epoch ms so the JavaScript reads the same
        // instant and its local day in this Mac's zone. `by`: who numbered it (adopt).
        if let now { opts["now"] = .number((now.timeIntervalSince1970 * 1000).rounded()) }
        if let by { opts["by"] = .string(by) }
        return try runtime.call2("""
            (function (o, s, y, book, people, opts) {
              var order = Object.assign({}, o), settings = Object.assign({}, s);
              var n = KhaytOrderNew.ensureInvoiceNumber(order, settings, y, book, people, opts);
              return { order: order, settings: settings, number: n };
            })(ARG0, ARG1, ARG2, ARG3, ARG4, ARG5)
            """, [order, .object(settings), .number(Double(year)), .array(orders), .array(clients), .object(opts)],
            as: InvoiceNumbered.self)
    }

    /// Documents in the book that print one number
    /// (`KhaytInvoiceDocument.duplicateNumbers`): what two computers offline
    /// at the same moment can still make. Each group lists its jobs oldest first.
    public struct DuplicateNumber: Decodable, Sendable, Identifiable, Hashable {
        public struct Job: Decodable, Sendable, Identifiable, Hashable {
            public let id: String
            public let ref: String
            public let project: String
            public let date: String
            /// On a credit-note group (`kind: credit_note`, #3075): which note,
            /// and whether it has left the shop (printed or sent), when it
            /// is never renumbered.
            public var noteId: String? = nil
            public var sent: Bool? = nil
        }
        public let number: String
        public let kind: String
        public let year: String
        public let jobs: [Job]
        public var id: String { kind + "|" + year + "|" + number }
    }

    public func duplicateNumbers(orders: [JSONValue], settings: [String: JSONValue]) throws -> [DuplicateNumber] {
        try runtime.call2("KhaytInvoiceDocument.duplicateNumbers(ARG0, ARG1)",
                          [.array(orders), .object(ruleSettings(settings))], as: [DuplicateNumber].self)
    }

    /// `lib/order-new.js`'s `renumber`: the job with the next free number,
    /// the counters it advanced, and the number given. Pure — the caller runs
    /// it INSIDE the store write and writes both back.
    ///
    /// `year` is the duplicate pair's own year: a past year's pair gets a free
    /// number in that year and the shop's counter is left alone. `before` and
    /// `after` are what `undoRenumber` needs to take it back. `clients`, the
    /// book's customers: a first number stamps the buyer from them, as the
    /// desktop does (#3255 review); none given stamps the kind alone.
    public func renumber(order: JSONValue, settings: [String: JSONValue],
                         orders: [JSONValue], year: Int, clients: [JSONValue] = []) throws -> Renumbered {
        try runtime.call2("""
            (function (o, s, book, y, people) {
              var order = Object.assign({}, o), settings = Object.assign({}, s);
              var before = KhaytOrderNew.renumberSnapshot(order, settings);
              var n = KhaytOrderNew.renumber(order, settings, book, y, people);
              var after = KhaytOrderNew.renumberSnapshot(order, settings);
              return { order: order, settings: settings, number: n, before: before, after: after };
            })(ARG0, ARG1, ARG2, ARG3, ARG4)
            """, [order, .object(settings), .array(orders), .number(Double(year)), .array(clients)], as: Renumbered.self)
    }

    public struct Renumbered: Decodable, Sendable {
        public let order: JSONValue
        public let settings: JSONValue
        public let number: String?
        public let before: JSONValue
        public let after: JSONValue
    }

    /// `lib/order-new.js`'s `undoRenumber`: the job's number fields back as
    /// they were. The counter is never given back: the withdrawn number stays
    /// used and leaves a gap, never a duplicate (#3446).
    public func undoRenumber(order: JSONValue, settings: [String: JSONValue],
                             before: JSONValue, after: JSONValue) throws -> InvoiceNumbered {
        try runtime.call2("""
            (function (o, s, b, a) {
              var order = Object.assign({}, o), settings = Object.assign({}, s);
              KhaytOrderNew.undoRenumber(order, settings, b, a);
              return { order: order, settings: settings, number: null };
            })(ARG0, ARG1, ARG2, ARG3)
            """, [order, .object(settings), before, after], as: InvoiceNumbered.self)
    }

    /// `lib/order-new.js`'s `invoiceNumberOwed`, asked before a write is opened.
    /// Native now (`InvoiceNumberOwed.owed`, held to invoice-number-owed-vectors.json);
    /// kept here, with its signature, for the iPhone's callers.
    public func invoiceNumberOwed(order: JSONValue, settings: [String: JSONValue]) throws -> Bool {
        InvoiceNumberOwed.owed(order, settings: settings)
    }

    /// `lib/invoice-document.js`'s `documentNumber`: the number a document
    /// prints under "No." — a quote's id; a job that began as a quote, its
    /// invoice number; anything else, its id. The sheet's header and the PDF's
    /// name ask this rather than keep a Swift copy of the rule.
    public func documentNumber(order: JSONValue, settings: [String: JSONValue]) throws -> String {
        try runtime.call2("KhaytInvoiceDocument.documentNumber(ARG0, ARG1)",
                          [order, .object(settings)], as: String.self)
    }

    // MARK: - The LAN REST API

    /// What a `lib/lan-rest.js` rule answered: the HTTP status and body, and
    /// the book to write when something changed (nil for a read or a refusal).
    public struct LanRestOutcome: Decodable, Sendable {
        public let status: Int
        public let body: JSONValue
        public let store: JSONValue?
        public init(status: Int, body: JSONValue, store: JSONValue?) {
            self.status = status; self.body = body; self.store = store
        }
        /// The book to write, when the rule changed one.
        public var changed: [String: JSONValue]? {
            if case .object(let o)? = store { return o }
            return nil
        }
    }

    /// The rules a LAN server may ask by name — and nothing else, so a name
    /// can never be anything but one of these functions.
    public static let lanRestReads: Set<String> = [
        "ordersList", "machinesList", "inventoryList", "waitingList", "clientsList", "orderQuoteUrl",
        "quotePart", "historyTarget",
    ]
    public static let lanRestWrites: Set<String> = [
        "orderCreate", "orderPatch", "orderApprove", "inventoryCreate", "inventoryPatch",
        "inventoryDelete", "waitingListPatch", "wasteCreate", "printerEvent", "printedOutside",
        // The manager phone's routes (manager-routes-contract.md, Dec 3).
        "orderPayment", "orderQuoteShared", "orderShip", "orderShipped", "careTask", "supplierCreate",
        "waitingTake",
        // Handed over (J11 B2).
        "orderDelivered",
        // Import once (lib/import-once.js): a phone's job, created as the owner approves it.
        "orderImport",
    ]

    /// A printer's recent ENDED prints from its own history and camera folder
    /// (`lib/printed-outside.js prints`): `{ id, filename, status, endedAt
    /// (unix s), seconds, lapse }`, newest first. The rule the desktop, the
    /// Mac's sheet and the phone route all read.
    public func printedOutsidePrints(history: [String: JSONValue], files: [String: JSONValue]?) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPrintedOutside.prints(ARG0, ARG1)",
                          [.object(history), files.map(JSONValue.object) ?? .null], as: JSONValue.self)
    }

    /// What a phone is told of those prints (`lib/lan-rest.js historyBody`).
    public func lanHistoryBody(prints: JSONValue) throws -> LanRestOutcome {
        try runtime.call2("""
            (function () {
              var r = globalThis.KhaytLanRest.historyBody(ARG0);
              return { status: r.status, body: r.body, store: null };
            })()
            """, [prints], as: LanRestOutcome.self)
    }

    /// Run `KhaytLanRest.<op>(store, ...args)`. A read's answer is its body
    /// with status 200; a write's is `{ status, body, store? }`. Run on the
    /// book the server holds to answer a refusal without a write, and again
    /// INSIDE the write on the book as it is then.
    public func lanRest(_ op: String, store: JSONValue, args: [JSONValue] = []) throws -> LanRestOutcome {
        guard Self.lanRestReads.contains(op) || Self.lanRestWrites.contains(op) else {
            throw KhaytJSError.unexpectedResult("lanRest: \(op) is not a LAN REST rule")
        }
        let params = (0...args.count).map { "ARG\($0)" }.joined(separator: ", ")
        return try runtime.call2("""
            (function () {
              var r = globalThis.KhaytLanRest.\(op)(\(params));
              if (r && typeof r.status === 'number' && Object.prototype.hasOwnProperty.call(r, 'body')) {
                return { status: r.status, body: r.body === undefined ? null : r.body, store: r.store || null };
              }
              return { status: 200, body: r === undefined ? null : r, store: null };
            })()
            """, [store] + args, as: LanRestOutcome.self)
    }

    /// The scope a request needs from an API token, or nil when the route is
    /// not part of the scope model (the PIN still applies there) —
    /// `lib/api-token-scopes.js requiredScope`, given the `/v1` form of the path.
    public func apiTokenScope(path: String, method: String) throws -> String? {
        try runtime.call2("globalThis.KhaytApiTokenScopes.requiredScope(ARG0, ARG1)",
                          [.string(path), .string(method)], as: String?.self)
    }

    // ── Connectors (plugins v1) — lib/plugin-manifest.js, lib/plugin-payload.js ──

    /// `validateManifest`: `{ok, errors}`. The only way a manifest gets in.
    public func pluginValidate(_ manifest: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.validateManifest(ARG0)", [manifest], as: JSONValue.self)
    }

    /// What a manifest asks for: fields, domains, scopes and privacy categories.
    public func pluginPermissions(_ manifest: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.permissionsOf(ARG0)", [manifest], as: JSONValue.self)
    }

    /// What `manifest` asks for beyond the stored grant; `widened` pauses the plugin.
    public func pluginDiff(granted: JSONValue, manifest: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.diffPermissions(ARG0, ARG1)", [granted, manifest], as: JSONValue.self)
    }

    /// The grant to store once the shop agrees (`settings.plugins[].granted`).
    public func pluginGrant(_ manifest: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.grantFor(ARG0)", [manifest], as: JSONValue.self)
    }

    /// The consent screen: one row per host, with the fields that go there.
    /// The maker's own privacy policy and terms (v1.1, Figma 283:221 A/D):
    /// `KhaytPluginManifest.policyLinks`, each an https URL or nil. `given`
    /// false for a manifest signed before the fields existed.
    public struct PolicyLinks: Decodable, Sendable, Equatable {
        public let privacy: String?
        public let terms: String?
        public let given: Bool
    }

    public func pluginPolicyLinks(_ manifest: JSONValue) throws -> PolicyLinks {
        try runtime.call2("globalThis.KhaytPluginManifest.policyLinks(ARG0)", [manifest], as: PolicyLinks.self)
    }

    public func pluginConsentRows(_ manifest: JSONValue) throws -> [JSONValue] {
        try runtime.call2("globalThis.KhaytPluginManifest.consentRows(ARG0)", [manifest], as: [JSONValue].self)
    }

    /// The bytes an ed25519 manifest signature is over.
    public func pluginCanonicalJSON(_ manifest: JSONValue) throws -> String {
        try runtime.call2("globalThis.KhaytPluginManifest.canonicalJSON(ARG0)", [manifest], as: String.self)
    }

    /// The request a button or event makes — identical on every device.
    /// `trigger` is `{action: id}` or `{event: name}`; `context` is
    /// `{order, customer, secrets?}` (secrets only for a URL that holds one).
    public func pluginPayload(_ manifest: JSONValue, trigger: JSONValue, context: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginPayload.payloadFor(ARG0, ARG1, ARG2)", [manifest, trigger, context], as: JSONValue.self)
    }

    /// A reply mapped into the plugin's own fields only — and nothing unless
    /// the stored `entry` grants fields.write and is not paused.
    public func pluginApplyResponse(_ manifest: JSONValue, actionId: String, reply: JSONValue, entry: JSONValue) throws -> JSONValue {
        try pluginApplyResponse(manifest, trigger: .object(["action": .string(actionId)]), reply: reply, entry: entry)
    }

    /// What a 2xx reply means, in the rule every app shares
    /// (`lib/plugin-payload.js replyVerdict`): `{ok: true}`, `{ok: false,
    /// kind: "refused", message}` (the service turned it down), or `{ok: false,
    /// kind: "unconfirmed", fields}` (a button whose reply filled none of the
    /// fields it declares). `mapped` is what `pluginApplyResponse` gave.
    public func pluginReplyVerdict(_ manifest: JSONValue, trigger: JSONValue, reply: JSONValue,
                                   entry: JSONValue, mapped: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginPayload.replyVerdict(ARG0, ARG1, ARG2, ARG3, ARG4)",
                          [manifest, trigger, reply, entry, mapped], as: JSONValue.self)
    }

    /// Whether a trigger sends anything about the job's customer
    /// (`usesCustomer`): a job without one greys its button out.
    public func pluginUsesCustomer(_ manifest: JSONValue, trigger: JSONValue) throws -> Bool {
        try runtime.call2("globalThis.KhaytPluginPayload.usesCustomer(ARG0, ARG1)", [manifest, trigger], as: Bool.self)
    }

    /// The same for any trigger: `{action}`, `{event}` or `{refresh: true}`.
    /// An event's or a refresh's reply fills the JOB's own fields.
    public func pluginApplyResponse(_ manifest: JSONValue, trigger: JSONValue, reply: JSONValue, entry: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginPayload.applyResponse(ARG0, ARG1, ARG2, ARG3)",
                          [manifest, trigger, reply, entry], as: JSONValue.self)
    }

    /// The consent sheet's refresh line: `{every, host, field, fieldLabel}`,
    /// or null for a connector that never checks on its own.
    public func pluginRefreshConsent(_ manifest: JSONValue, lang: String) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.refreshConsent(ARG0, ARG1)", [manifest, .string(lang)], as: JSONValue.self)
    }

    /// Is a connector's refresh due? `lastRunMs` 0 means never.
    public func pluginRefreshDue(_ refresh: JSONValue, lastRunMs: Double, nowMs: Double) throws -> Bool {
        try runtime.call2("globalThis.KhaytPluginHost.refreshDue(ARG0, ARG1, ARG2)",
                          [refresh, .number(lastRunMs), .number(nowMs)], as: Bool.self)
    }

    /// The open jobs one refresh run asks about, least recently asked first,
    /// at most 50. `checkedAt` maps a job id to ms.
    public func pluginRefreshJobs(_ printLog: JSONValue, entry: JSONValue, checkedAt: [String: Double]) throws -> [JSONValue] {
        try runtime.call2("globalThis.KhaytPluginHost.refreshJobs(ARG0, ARG1, ARG2)",
                          [printLog, entry, .object(checkedAt.mapValues(JSONValue.number))], as: [JSONValue].self)
    }

    /// A stored `settings.plugins[]` entry checked: `{ok, errors, paused}`.
    public func pluginCheckEntry(_ entry: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginManifest.checkEntry(ARG0)", [entry], as: JSONValue.self)
    }

    // ── Installed connectors — lib/plugin-host.js, the same rules the desktop keeps ──

    /// The entry once the shop has agreed to `manifest`: granted exactly what
    /// it was shown, keeping `prev`'s settings and on/off switch.
    /// `ext.grantedAt` records `now` — WHEN the shop agreed (v1.1).
    public func pluginConsentedEntry(prev: JSONValue, manifest: JSONValue, now: Date = Date()) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.consentedEntry(ARG0, ARG1, ARG2)",
                          [prev, manifest, .number((now.timeIntervalSince1970 * 1000).rounded())], as: JSONValue.self)
    }

    /// `settings.plugins` with `entry` in its place (by id), or added.
    public func pluginWithEntry(_ plugins: JSONValue, entry: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.withEntry(ARG0, ARG1)", [plugins, entry], as: JSONValue.self)
    }

    /// `settings.plugins` without the connector `id`.
    public func pluginWithoutEntry(_ plugins: JSONValue, id: String) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.withoutEntry(ARG0, ARG1)", [plugins, .string(id)], as: JSONValue.self)
    }

    /// 'invalid', 'unreviewed', 'paused', 'off' or 'on'. `reviewed` is the
    /// signature verdict (`Connectors.reviewedBy`), never a stored flag.
    public func pluginStateOf(_ entry: JSONValue, reviewed: Bool) throws -> String {
        try runtime.call2("globalThis.KhaytPluginHost.stateOf(ARG0, ARG1)", [entry, .bool(reviewed)], as: String.self)
    }

    /// The entry with the shop's settings for it changed (`entry.config`):
    /// declared keys only, each checked by type; empty removes one.
    public func pluginWithConfig(_ entry: JSONValue, values: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.withConfig(ARG0, ARG1)", [entry, values], as: JSONValue.self)
    }

    /// `record` with `values` (key → raw) written into the connector's own
    /// fields on `attach`, each checked by type; an empty value removes it.
    public func pluginWithFieldValues(_ record: JSONValue, entry: JSONValue, attach: String,
                                      values: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.withFieldValues(ARG0, ARG1, ARG2, ARG3)",
                          [record, entry, .string(attach), values], as: JSONValue.self)
    }

    /// A value typed into a connector's own field, checked against its type
    /// (`field` is one of the manifest's `fields[]`); `.null` when it does not
    /// fit, which means "no value". The phone and the Mac coerce alike.
    public func pluginCoerceField(_ field: JSONValue, raw: JSONValue) throws -> JSONValue {
        try runtime.call2("(function(f, r) { const v = globalThis.KhaytPluginHost.coerceField(f, r); return v === undefined ? null : v; })(ARG0, ARG1)",
                          [field, raw], as: JSONValue.self)
    }

    /// A record a paired phone sent, with `plugins` held to what the phone may
    /// change: the declared `attach` fields of a connector that is on and in
    /// `reviewedIds`; everything else as `held` (this Mac's copy) has it.
    public func pluginPhoneRecord(_ incoming: JSONValue, held: JSONValue, settings: JSONValue,
                                  attach: String, reviewedIds: [String]) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginHost.phoneRecord(ARG0, ARG1, ARG2, ARG3, ARG4)",
                          [incoming, held, settings, .string(attach), .array(reviewedIds.map(JSONValue.string))],
                          as: JSONValue.self)
    }

    /// A manifest label in `lang`, else English, else the first one.
    public func pluginLabel(_ label: JSONValue, lang: String) throws -> String {
        try runtime.call2("globalThis.KhaytPluginHost.labelOf(ARG0, ARG1)", [label, .string(lang)], as: String.self)
    }

    /// The ed25519 public keys that make a manifest "reviewed": `[{id, key}]`,
    /// key = base64 of the raw 32 bytes. Any one verifying is enough.
    // ── Connector updates — lib/plugin-update.js (Nov 10) ──
    //
    // The lib does no cryptography: the Mac checks the index signature
    // (`Connectors.indexSignedBy`) over `pluginIndexMessage`, and every
    // downloaded manifest (sha256, then `Connectors.reviewedBy`) before
    // handing it in. An index that fails `checkIndex` changes nothing.

    /// The exact bytes the index signature covers: "khayt-index-v1\n" + its
    /// canonical JSON, `signature` left out.
    public func pluginIndexMessage(_ index: JSONValue) throws -> String {
        try runtime.call2("globalThis.KhaytPluginUpdate.indexSigningMessage(ARG0)", [index], as: String.self)
    }

    /// `{ ok, reason }` — may this index be acted on.
    public func pluginCheckIndex(_ index: JSONValue, signedBy: String?, lastSerial: Int?, now: Date) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.checkIndex(ARG0, { signedBy: ARG1, lastSerial: ARG2, nowMs: ARG3 })",
                          [index, signedBy.map(JSONValue.string) ?? .null, lastSerial.map { .number(Double($0)) } ?? .null,
                           .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// Step 1 of a check: `[{ id, version, url, sha256, size }]` to download;
    /// empty for an index that cannot be trusted. `ctx`: `{ signedBy, nowMs,
    /// platform, appVersion, schema }`.
    public func pluginUpdateFetches(settings: JSONValue, index: JSONValue, ctx: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.fetchesFor(ARG0, ARG1, ARG2)", [settings, index, ctx], as: JSONValue.self)
    }

    /// One connector's row in the index, for an install the shop asked for by
    /// link: whether the index may be acted on (`checkIndex`: signed, current,
    /// well formed), the row for `id` if it lists one, and the versions of it
    /// Khayt has withdrawn.
    public struct PluginIndexListing: Decodable, Sendable, Equatable {
        public struct Row: Decodable, Sendable, Equatable {
            public let version: String
            public let url: String
            public let sha256: String
        }
        public let ok: Bool
        public let reason: String?
        public let row: Row?
        public let revoked: [String]
        /// The listed version needs a newer Khayt than this one (the row's
        /// `requires`: a schema, or a minimum app version for this platform),
        /// by the same rule an update is held to (`planUpdate`: `blocked`).
        public let needsNewer: Bool
    }

    public func pluginIndexListing(index: JSONValue, ctx: JSONValue, id: String) throws -> PluginIndexListing {
        try runtime.call2("""
            (function (index, ctx, id) {
              var U = globalThis.KhaytPluginUpdate;
              var check = U.checkIndex(index, ctx);
              if (!check.ok) return { ok: false, reason: check.reason, row: null, revoked: [], needsNewer: false };
              var row = U.rowFor(index, id, 'connector');
              if (!row) return { ok: true, reason: null, row: null, revoked: [], needsNewer: false };
              // Asked as an update from nothing: `blocked` is the rule's word for "needs a newer app or schema".
              // Asked with plain numbers, 0 installed and 1 offered, so the rule reaches its `requires`
              // check whatever the row's own version is (0.0.0 included) and whatever the Mac's language:
              // a made-up version that is not a number is compared as text, by the user's locale.
              var plan = U.planUpdate({ version: '0' }, {}, Object.assign({}, row, { version: '1', revoked: [] }), ctx);
              var needsNewer = !!plan && plan.plan === 'blocked';
              var revoked = (Array.isArray(row.revoked) ? row.revoked : []).map(function (x) { return String(x.version); });
              return { ok: true, reason: null, row: { version: String(row.version), url: String(row.url), sha256: String(row.sha256) }, revoked: revoked, needsNewer: needsNewer };
            })(ARG0, ARG1, ARG2)
            """, [index, ctx, .string(id)], as: PluginIndexListing.self)
    }

    /// Step 2: `{ ok, reason, settings, changed, notes }`. `fetched` maps id →
    /// a manifest this Mac has VERIFIED.
    public func pluginApplyIndex(settings: JSONValue, index: JSONValue, ctx: JSONValue, fetched: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.applyIndex(ARG0, ARG1, ARG2, ARG3)",
                          [settings, index, ctx, fetched], as: JSONValue.self)
    }

    /// The shop agreed to the pending version: `{ ok, settings }`.
    public func pluginAgreeUpdate(settings: JSONValue, id: String, now: Date) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.agree(ARG0, ARG1, { nowMs: ARG2 })",
                          [settings, .string(id), .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// Back to the version before the last update: `{ ok, settings }`.
    public func pluginRevertUpdate(settings: JSONValue, id: String) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.revert(ARG0, ARG1)", [settings, .string(id)], as: JSONValue.self)
    }

    /// The shop flips a connector's switch: `{ ok, settings, revoked? }`. While
    /// its version is withdrawn the entry stays off and the choice is kept for
    /// when the fixed version arrives.
    public func pluginSetSwitch(settings: JSONValue, id: String, enabled: Bool) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.setSwitch(ARG0, ARG1, ARG2)",
                          [settings, .string(id), .bool(enabled)], as: JSONValue.self)
    }

    /// Which manifest runs for an entry: `{ run, which, manifest, granted, why, reason? }`.
    public func pluginRunnable(entry: JSONValue, settings: JSONValue) throws -> JSONValue {
        try runtime.call2("(function(){ var U = globalThis.KhaytPluginUpdate;"
                        + " return U.runnable(ARG0, U.stateOf(ARG1, ARG0 && ARG0.id)); })()",
                          [entry, settings], as: JSONValue.self)
    }

    /// `settings.connectorUpdates.connectors[id]`, or `{}`: what a check left
    /// for this connector (`previous`, `pending`, `revoked`, `updatedFrom`,
    /// `previousWithdrawn`, …). Handed `settings.connectorUpdates` only: it is
    /// all `stateOf` reads.
    public func pluginUpdateState(connectorUpdates: JSONValue, id: String) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytPluginUpdate.stateOf({ connectorUpdates: ARG0 }, ARG1)",
                          [connectorUpdates, .string(id)], as: JSONValue.self)
    }

    /// The update waiting on the shop's yes for this entry (`state.pending`),
    /// or `.null`: a pending version NEWER than the installed one, carrying
    /// its manifest (`lib/plugin-update-sheet.js waitingFor`). Handed
    /// `settings.connectorUpdates` only.
    public func pluginUpdateWaiting(entry: JSONValue, connectorUpdates: JSONValue) throws -> JSONValue {
        try runtime.call2("""
            (function (entry, updates) {
              var U = globalThis.KhaytPluginUpdate, S = globalThis.KhaytPluginUpdateSheet;
              var p = S.waitingFor(entry, U.stateOf({ connectorUpdates: updates }, entry && entry.id), U.compareVersions);
              return p || null;
            })(ARG0, ARG1)
            """, [entry, connectorUpdates], as: JSONValue.self)
    }

    /// What a waiting update asks for, in the order every app shows it.
    public struct PluginUpdateSheet: Decodable, Sendable, Equatable {
        public struct Item: Decodable, Sendable, Equatable, Hashable {
            /// `field`, `secret` or `link`.
            public let kind: String
            /// A field ref, a secret's name, or "" for a link.
            public let key: String
            /// `new` or `new_place` under New in this version; nil under Already agreed.
            public let tag: String?
        }
        public struct Host: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { host }
            public let host: String
            public let items: [Item]
        }
        public let id: String
        public let from: String
        public let to: String
        public let asksMore: Bool
        public let fresh: [Host]
        public let scopes: [String]
        public let refresh: Double
        public let agreed: [Host]
    }

    /// `lib/plugin-update-sheet.js sheetFor`; nil when there is nothing to show.
    public func pluginUpdateSheet(entry: JSONValue, pending: JSONValue) throws -> PluginUpdateSheet? {
        try runtime.call2("globalThis.KhaytPluginUpdateSheet.sheetFor(ARG0, ARG1)", [entry, pending],
                          as: PluginUpdateSheet?.self)
    }

    /// The keys this device must forget when an entry changes from `before` to
    /// `after` (an Agree or a Revert): those whose hosts moved, so a key typed
    /// in for one company is never sent to another.
    public func pluginKeysToForget(before: JSONValue, after: JSONValue) throws -> [String] {
        try runtime.call2("globalThis.KhaytPluginUpdate.keysToForget(ARG0, ARG1)", [before, after], as: [String].self)
    }

    /// The manifest format this build reads, as `ctx.schema`.
    public func pluginUpdateSchema() throws -> Int {
        try runtime.call2("globalThis.KhaytPluginUpdate.SCHEMA", [], as: Int.self)
    }

    public func pluginSigningKeys() throws -> [JSONValue] {
        try runtime.call2("globalThis.KhaytPluginManifest.SIGNING_KEYS.slice()", [], as: [JSONValue].self)
    }

    /// Every scope a token can be granted, in the desktop's order.
    public func apiTokenScopes() throws -> [String] {
        try runtime.call2("globalThis.KhaytApiTokenScopes.SCOPES.slice()", [], as: [String].self)
    }

    /// The owner-facing list — never the hash (`redactTokens`).
    public func apiTokensRedacted(_ tokens: JSONValue) throws -> [JSONValue] {
        try runtime.call2("globalThis.KhaytApiTokenScopes.redactTokens(ARG0)", [tokens], as: [JSONValue].self)
    }

    // MARK: - Storefront order webhooks

    /// What a signed storefront delivery did to the book.
    public struct StorefrontRecorded: Decodable, Sendable {
        /// The whole book, as it should be written. The book handed in, when
        /// this was a duplicate.
        public let store: JSONValue
        /// The row written — after the shelf was read against it — or nil for
        /// a duplicate.
        public let order: JSONValue?
        public let duplicate: Bool
    }

    /// `lib/storefront-webhook.js`'s `record`, run INSIDE the write: the
    /// duplicate check and the shelf are read-modify-writes of the book.
    ///
    /// `day` is the shop's calendar day and `at` the moment, both the caller's,
    /// so the rule stays pure and a test can say exactly what they were.
    public func storefrontRecord(source: String, payload: JSONValue, store: JSONValue,
                                 id: String, day: String, at: String) throws -> StorefrontRecorded {
        try runtime.call2("globalThis.KhaytStorefrontWebhook.record(ARG0, ARG1, ARG2, { id: ARG3, day: ARG4, at: ARG5 })",
                          [.string(source), payload, store, .string(id), .string(day), .string(at)],
                          as: StorefrontRecorded.self)
    }

    /// A store order's lines as its job keeps them, and the notes for the
    /// ones nothing matched — `lib/store-order-job.js linesOf`, over a
    /// `lib/shelf-sale.js` reading. The cloud queue's job carries them, as the
    /// webhook's does, so the shop can pick a product for a line later.
    public struct StoreLines: Decodable, Sendable {
        public let storeLines: JSONValue
        public let notes: [String]
    }

    public func storeOrderLines(reading: JSONValue) throws -> StoreLines {
        try runtime.call2("globalThis.KhaytStoreOrderJob.linesOf(ARG0)", [reading], as: StoreLines.self)
    }

    /// The shop picked `product` for the store line at `index` that nothing
    /// matched: the job with that line placed and the product's parts added
    /// (`lib/store-order-job.js assignLine`). `.null` when there was nothing
    /// to do. `book` is `{ settings, inventory, consumables }`.
    public func storeOrderAssign(order: JSONValue, index: Int, product: JSONValue,
                                 book: JSONValue) throws -> JSONValue {
        try runtime.call2("globalThis.KhaytStoreOrderJob.assignLine(ARG0, ARG1, ARG2, ARG3)",
                          [order, .number(Double(index)), product, book], as: JSONValue.self)
    }

    /// Whether the book already holds this delivery's order — the early
    /// answer, asked before any write so a provider's retry costs nothing.
    public func storefrontAlreadyRecorded(source: String, payload: JSONValue, printLog: JSONValue) throws -> Bool {
        try runtime.call2("globalThis.KhaytStorefrontWebhook.alreadyRecorded(ARG0, ARG1, ARG2)",
                          [.string(source), payload, printLog], as: Bool.self)
    }

    /// Whether the book already holds this platform order, by the reference
    /// the platform gave it — `lib/storefront-orders.js alreadyRecorded`. An
    /// empty reference is never a match.
    public func storefrontOrderRecorded(printLog: JSONValue, source: String, sourceOrderId: String) throws -> Bool {
        try runtime.call2("globalThis.KhaytStorefrontOrders.alreadyRecorded(ARG0, ARG1, ARG2)",
                          [printLog, .string(source), .string(sourceOrderId)], as: Bool.self)
    }

    // MARK: - Break-even

    /// What a shop has to bill in a month to cover the costs it pays anyway.
    ///
    /// `lib/break-even.js`, over the same money rules as everything else here:
    /// `order-money` for what a job earned and `calculator-cost` for what it
    /// took to make. Nulls where there is no answer rather than zeroes — a shop
    /// with no finished work in the window has an UNKNOWN margin, and a zero
    /// would render as "you can never break even".
    public struct BreakEven: Decodable, Sendable {
        public let totalFixed: Double
        public let breakEvenRevenue: Double?
        public let marginPct: Double?
        public let avgRevenuePerJob: Double?
        public let jobsCounted: Int
        public let billedThisMonth: Double
        public let surplus: Double?
        public let progressPct: Double?
        public let costs: [FixedCost]

        public struct FixedCost: Decodable, Sendable, Identifiable, Hashable {
            public let name: String
            public let amount: Double
            public var id: String { name + "\(amount)" }
        }
    }

    public func breakEven(fixedCosts: [JSONValue], completed: [JSONValue],
                          since: String, month: String,
                          settings: [String: JSONValue], clients: [JSONValue])
        throws -> BreakEven {
        // `order-money` and `calculator-cost` still live in JavaScript, and the
        // two functions the rule takes cannot cross the bridge — so each job's
        // revenue and each job's parts cost are worked out once, in order, and
        // handed across. The rule itself is `KhaytCore.BreakEven` now.
        let figures: [[Double]] = try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG1, clients: ARG2 };
          var revenue = [], cost = [];
          for (var i = 0; i < ARG0.length; i++) {
            var o = ARG0[i];
            var r = Number(globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx));
            revenue.push(isFinite(r) ? r : 0);
            var parts = (o && Array.isArray(o.parts)) ? o.parts : [];
            var sum = 0;
            for (var j = 0; j < parts.length; j++) {
              var c = Number(globalThis.KhaytCalculatorCost.partTotalCost(parts[j], ctx));
              if (isFinite(c)) sum += c;
            }
            // A product's labour and packaging carried ONCE on the job: its
            // parts are costed without them (orderLevelCosts), so they are
            // added here, as lib/break-even.js does (money review of #2581).
            var once = Number(globalThis.KhaytOrderMoney.jobFixedCost(o, { components: false, overhead: false }));
            if (isFinite(once)) sum += once;
            cost.push(sum);
          }
          return [revenue, cost];
        })()
        """#, [.array(completed), .object(settings), .array(clients)], as: [[Double]].self)

        let report = KhaytCore.BreakEven.report(
            fixedCosts: fixedCosts, completed: completed,
            revenues: figures.first ?? [], partCosts: figures.count > 1 ? figures[1] : [],
            since: since, month: month)
        return BreakEven(
            totalFixed: report.totalFixed, breakEvenRevenue: report.breakEvenRevenue,
            marginPct: report.marginPct, avgRevenuePerJob: report.avgRevenuePerJob,
            jobsCounted: report.jobsCounted, billedThisMonth: report.billedThisMonth,
            surplus: report.surplus, progressPct: report.progressPct,
            costs: report.costs.map { BreakEven.FixedCost(name: $0.name, amount: $0.amount) })
    }

    /// Where this move would reach outside the shop's own book.
    ///
    /// Ask BEFORE moving anything. A webhook, a Telegram message, an email or a
    /// portal refresh cannot be sent from here and cannot be sent later, so a
    /// move that would trigger one has to be refused rather than half-made. An
    /// empty list is the common case: a shop with no integrations configured.
    public func outbound(order: JSONValue, to status: String,
                         settings: [String: JSONValue],
                         clients: [JSONValue]) throws -> [Outbound] {
        try runtime.call2("KhaytOrderStatus.outboundFor(ARG0, ARG1, {settings: ARG2, clients: ARG3})",
                          [order, .string(status), .object(settings), .array(clients)],
                          as: [Outbound].self)
    }

    /// Move a job to a stage, and take what it costs off the shelf.
    ///
    /// Both shared modules in one expression, which is the point: `order-status`
    /// says what happens to the job and asks for the deductions, `order-deduction`
    /// performs them on the spools and consumable rows it is handed. None of it
    /// is arithmetic written in Swift, and none of it is a second opinion about
    /// whether a job is finished.
    ///
    /// The three collections come back changed. Write all three or none — the
    /// job saying "completed" while the spools still hold its filament is a shop
    /// that has been told it has stock it has already used.
    ///
    /// `holdReason` is why a job is being put on hold, and is only ever read
    /// when it is. Nil means "say nothing about it"; an empty string means "no
    /// reason given", which is a different thing from the last hold's reason
    /// being left behind.
    ///
    /// `qcNotes` records a PASS on a job leaving inspection. Nil means the
    /// completion was not an inspection and the QC fields are left alone —
    /// pretending otherwise would make a shop's pass rate a fiction.
    public func moveJob(order: JSONValue, to status: String,
                        orders: [JSONValue], settings: [String: JSONValue],
                        inventory: [JSONValue], consumables: [JSONValue],
                        machines: [JSONValue],
                        now: Date, today: String,
                        holdReason: String? = nil,
                        qcNotes: String? = nil,
                        qcInspector: String? = nil) throws -> JobMove {
        // The inspector goes with the pass (`lib/order-status.js` writes
        // `order.inspector = qc.inspector || null`): nil is nobody named.
        let qc: JSONValue = qcNotes.map {
            var pass: [String: JSONValue] = ["outcome": .string("pass"), "notes": .string($0)]
            if let who = qcInspector, !who.isEmpty { pass["inspector"] = .string(who) }
            return .object(pass)
        } ?? .null
        return try runtime.call2(MOVE_SCRIPT,
                          [order, .string(status), .array(orders), .object(settings),
                           .array(inventory), .array(consumables), .array(machines),
                           .number(now.timeIntervalSince1970 * 1000), .string(today),
                           holdReason.map(JSONValue.string) ?? .null, qc],
                          as: JobMove.self)
    }

    /// Hand a finished job over: `deliveredAt`, and the status left alone.
    public func markDelivered(order: JSONValue, now: Date) throws -> Handover {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderStatus.markDelivered(o, { now: ARG1 });"
          + " return { ok: r.ok, order: r.ok ? o : null }; })()",
            [order, .number(now.timeIntervalSince1970 * 1000)], as: Handover.self)
    }

    /// Send a finished job out: stamps `shippedAt` and leaves the status alone.
    ///
    /// Refused for a job that is not finished, and for one that has already
    /// arrived — posting something the customer already has is the clock
    /// running backwards. `ok` false is the rule's answer, not an error.
    public func markShipped(order: JSONValue, now: Date) throws -> Handover {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderStatus.markShipped(o, { now: ARG1 });"
          + " return { ok: r.ok, order: r.ok ? o : null }; })()",
            [order, .number(now.timeIntervalSince1970 * 1000)], as: Handover.self)
    }

    // MARK: - Sending a file to a printer

    /// Whether a printer of this type can be sent this file —
    /// `lib/printer-upload.js`'s `check`. `code` is `unsupported`,
    /// `not_sliced` or `wrong_kind` when it cannot.
    public struct UploadFit: Decodable, Sendable, Equatable {
        public let ok: Bool
        public let code: String?
        public let kind: String?
        public init(ok: Bool, code: String?, kind: String?) { self.ok = ok; self.code = code; self.kind = kind }
    }

    public func printerUploadCheck(type: String, fileName: String) throws -> UploadFit {
        try runtime.call2("KhaytPrinterUpload.check(ARG0, ARG1)", [.string(type), .string(fileName)],
                          as: UploadFit.self)
    }

    /// `khayt-<time>.<kind>`, keeping what the file is.
    public func printerUploadName(fileName: String, now: Date) throws -> String {
        try runtime.call2("KhaytPrinterUpload.remoteName(ARG0, ARG1)",
                          [.string(fileName), .number((now.timeIntervalSince1970 * 1000).rounded(.down))],
                          as: String.self)
    }

    /// What an HTTP printer is asked. `body.kind` is `multipart` (the file
    /// part first, then `fields` in order) or `raw` (the bytes are the body).
    public struct UploadRequest: Decodable, Sendable, Equatable {
        public struct FilePart: Decodable, Sendable, Equatable { public let field: String; public let contentType: String }
        public struct Body: Decodable, Sendable, Equatable {
            public let kind: String
            public let file: FilePart?
            public let fields: [[String]]?
            public let contentType: String?
        }
        public let method: String
        public let path: String
        public let headers: [String: String]
        public let body: Body
    }

    public func printerUploadRequest(type: String, apiKey: String, name: String,
                                     startPrint: Bool) throws -> UploadRequest? {
        let raw = try runtime.call2(
            "KhaytPrinterUpload.request(ARG0, { apiKey: ARG1, name: ARG2, startPrint: ARG3 })",
            [.string(type), .string(apiKey), .string(name), .bool(startPrint)], as: JSONValue.self)
        if case .null = raw { return nil }
        return try JSONDecoder().decode(UploadRequest.self, from: JSONEncoder().encode(raw))
    }

    // MARK: - Shipments

    /// A carrier a shop can ship with, as the Ship sheet offers it.
    public struct CarrierChoice: Decodable, Sendable, Identifiable, Hashable {
        public struct Service: Decodable, Sendable, Hashable { public let id: String; public let label: String }
        public let id: String
        public let label: [String: String]
        public let services: [Service]
        public func name(_ language: String) -> String { label[language] ?? label["en"] ?? id }
    }

    /// The carriers the Ship sheet offers: every one the shop has set up, then
    /// Manual, which is always there — `carriers.configuredCarriers`, the
    /// Electron dialog's own list.
    public func carriersToShipWith(settings: JSONValue) throws -> [CarrierChoice] {
        try runtime.call2("""
            KhaytCarriers.configuredCarriers(ARG0).map(function (c) {
              return { id: c.id, label: c.label || { en: c.id }, services: c.services || [] };
            })
            """, [settings], as: [CarrierChoice].self)
    }

    /// Every carrier Khayt knows, Manual included, set up or not.
    public func allCarriers() throws -> [CarrierChoice] {
        try runtime.call2("""
            KhaytCarriers.listCarriers().map(function (c) {
              return { id: c.id, label: c.label || { en: c.id }, services: c.services || [] };
            })
            """, [], as: [CarrierChoice].self)
    }

    /// The statuses a person may pick for a parcel already on its way.
    public func shippingStatuses() throws -> [String] {
        try runtime.call2("KhaytShipment.MANUAL_STATUSES.slice()", [], as: [String].self)
    }

    /// Hand a job to a carrier — `lib/shipment.js`'s `create`.
    public func shipmentCreate(order: JSONValue, carrier: String, service: String?,
                               trackingNumber: String, at: Date) throws -> JSONValue {
        try runtime.call2("""
            (function (o) { KhaytShipment.create(o, { carrier: ARG1, service: ARG2, trackingNumber: ARG3,
                                                      source: 'manual' }, ARG4); return o; })(ARG0)
            """, [order, .string(carrier), service.map(JSONValue.string) ?? .null,
                  .string(trackingNumber), .string(StoreWriter.iso(at))], as: JSONValue.self)
    }

    /// What a carrier's status update did to the book.
    public struct CarrierApplied: Decodable, Sendable {
        public let store: JSONValue
        public let order: JSONValue?
        /// `unknown`, `unchanged` or `advanced`.
        public let outcome: String
    }

    /// The event in a carrier's payload, or nil when there is none Khayt can
    /// read — which a server answers 422, since the signature already proved it
    /// is the carrier. `lib/carrier-webhook.js`'s `read`.
    public func carrierEvent(carrier: String, payload: JSONValue, config: JSONValue) throws -> JSONValue? {
        let evt = try runtime.call2("KhaytCarrierWebhook.read(ARG0, ARG1, {}, ARG2)",
                                    [.string(carrier), payload, config], as: JSONValue.self)
        if case .null = evt { return nil }
        return evt
    }

    /// The book with a carrier's event on it — `lib/carrier-webhook.js`'s
    /// `apply`, run INSIDE the write, or on the last-read book to answer an
    /// event that changes nothing without writing.
    public func carrierApply(store: JSONValue, event: JSONValue, at: String) throws -> CarrierApplied {
        try runtime.call2("KhaytCarrierWebhook.apply(ARG0, ARG1, ARG2)",
                          [store, event, .string(at)], as: CarrierApplied.self)
    }

    public struct ShipmentUpdated: Decodable, Sendable {
        public let order: JSONValue
        public let changed: Bool
    }

    /// A corrected tracking number and a status picked by hand —
    /// `lib/shipment.js`'s `update`, which never moves a parcel backwards.
    public func shipmentUpdate(order: JSONValue, status: String?, trackingNumber: String,
                               at: Date) throws -> ShipmentUpdated {
        try runtime.call2("""
            (function (o) { var c = KhaytShipment.update(o, { status: ARG1, trackingNumber: ARG2 }, ARG3);
                            return { order: o, changed: c }; })(ARG0)
            """, [order, status.map(JSONValue.string) ?? .null, .string(trackingNumber),
                  .string(StoreWriter.iso(at))], as: ShipmentUpdated.self)
    }

    /// Change a job's due date and priority, and write the edit down.
    ///
    /// `dueDate` nil clears it — a job with no due date is a real answer.
    /// Returns the order unchanged and no effects when nothing actually moved,
    /// so an editor opened and closed again writes no revision.
    /// `price` is a typed total — the last word on what the job costs the
    /// customer, after it was taken. Nil leaves the price alone; the rule
    /// writes how the price was reached and what follows for the money.
    /// The same, handed only the fields to change. A key left out is left
    /// alone by the rule (`lib/order-edit.js` reads `hasOwnProperty`), which
    /// is how a sheet says "not this one" — sending the due date it merely
    /// re-read would re-spell a stored instant as a day and log an edit
    /// nobody made.
    ///
    /// `settings` is the shop's: a typed price caps what was paid at the new
    /// price PLUS its tax and re-reads paid/partial from that gross, so a shop
    /// that adds tax on top keeps a payment that covered the tax (Electron
    /// passes them too — test/desktop-tax-added-money.test.js).
    public func editJob(order: JSONValue, fields: [String: JSONValue],
                        settings: [String: JSONValue] = [:],
                        now: Date, editId: String) throws -> JobEdited {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderEdit.applyEdit(o, ARG1, { now: ARG2, id: ARG3, settings: ARG4 });"
          + " return { order: o, changed: Object.keys(r.changes).length > 0,"
          + "   republish: (r.effects || []).some(function (e) { return e && e.type === 'republish_portal'; }) }; })()",
            [order, .object(fields), .number(now.timeIntervalSince1970 * 1000), .string(editId),
             settings.isEmpty ? .null : .object(settings)],
            as: JobEdited.self)
    }

    public func editJob(order: JSONValue, dueDate: String?, priorityLevel: String,
                        price: Double? = nil, settings: [String: JSONValue] = [:],
                        now: Date, editId: String) throws -> JobEdited {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderEdit.applyEdit(o, { dueDate: ARG1, priorityLevel: ARG2, price: ARG5 },"
          + "                                 { now: ARG3, id: ARG4, settings: ARG6 });"
          + " return { order: o, changed: Object.keys(r.changes).length > 0 }; })()",
            [order, dueDate.map(JSONValue.string) ?? .null, .string(priorityLevel),
             .number(now.timeIntervalSince1970 * 1000), .string(editId),
             price.map(JSONValue.number) ?? .null,
             settings.isEmpty ? .null : .object(settings)],
            as: JobEdited.self)
    }

    // MARK: - The order editor, its history, voids, credit notes, RMAs, intake

    /// The whole order editor's save — notes, tags, the delivery address,
    /// courier and tracking, who is on it, the due date and priority, and the
    /// three terms that re-price it (discount, shipping, extra charges) — by
    /// `lib/order-edit.js applyDetails`, the rule the desktop's editor runs.
    ///
    /// `fields` names ONLY what the shop changed; a key left out is left
    /// alone. `editId` names the history entry for the tracked fields and
    /// `priceId` the one for a typed total. `changed` is false when the
    /// record came out as it went in.
    public func editOrderDetails(order: JSONValue, fields: [String: JSONValue],
                                 settings: [String: JSONValue] = [:], now: Date,
                                 editId: String, priceId: String) throws -> JobEdited {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderEdit.applyDetails(o, ARG1, { now: ARG2, id: ARG3, priceId: ARG4, settings: ARG5 });"
          + " return { order: o, changed: r.changed }; })()",
            [order, .object(fields), .number(now.timeIntervalSince1970 * 1000), .string(editId),
             .string(priceId), settings.isEmpty ? .null : .object(settings)],
            as: JobEdited.self)
    }

    // MARK: - Importing a spreadsheet (`lib/csv-import.js`)

    /// One field a spreadsheet column can fill.
    public struct CsvField: Decodable, Sendable, Hashable, Identifiable {
        public let key: String
        public let labelKey: String
        public let label: String
        public let required: Bool?
        public let type: String?
        public var id: String { key }
        public var isRequired: Bool { required == true }
    }

    /// A file as read: its header row, its data rows, the fields of the kind
    /// asked for, and the column each field starts on (-1 for none).
    public struct CsvRead: Decodable, Sendable {
        public let headers: [String]
        public let rows: [[String]]
        public let fields: [CsvField]
        public let mapping: [String: Int]
    }

    /// Read `text` for `kind` (`spools`, `clients`, `products`). `labels` are
    /// the fields' names in the shop's language, which the columns are also
    /// matched against.
    public func csvRead(kind: String, text: String, labels: [String: String]) throws -> CsvRead {
        try runtime.call2(
            "(function(){ var C = KhaytCsvImport, t = C.parse(ARG1), f = C.FIELDS[ARG0];"
          + " if (!f) throw new Error('unknown kind');"
          + " return { headers: t.headers, rows: t.rows, fields: f, mapping: C.autoMap(f, t.headers, ARG2) }; })()",
            [.string(kind), .string(text), .object(labels.mapValues(JSONValue.string))],
            as: CsvRead.self)
    }

    /// What one row of the file does: added as a new record, or skipped as
    /// one the book already has.
    public struct CsvVerdict: Decodable, Sendable, Hashable {
        public let verdict: String
        public let id: String?
    }

    /// What importing the mapped rows into `existing` would do.
    public struct CsvPlan: Decodable, Sendable {
        /// The mapped rows that carry every required field, in file order.
        public let objects: [[String: JSONValue]]
        /// One per object, in the same order.
        public let rows: [CsvVerdict]
        /// The records to add, as the desktop writes them.
        public let add: [JSONValue]
        public let imported: Int
        public let skipped: Int
    }

    /// `ids` are used in order, one per record added; hand in at least one
    /// per row.
    public func csvPlan(kind: String, rows: [[String]], mapping: [String: Int], existing: [JSONValue],
                        today: String, settings: [String: JSONValue], ids: [String]) throws -> CsvPlan {
        try runtime.call2(
            "(function(){ var C = KhaytCsvImport, o = C.objects(ARG1, C.FIELDS[ARG0], ARG2);"
          + " var p = C.plan(ARG0, o, ARG3, { today: ARG4, settings: ARG5, ids: ARG6 });"
          + " p.objects = o; return p; })()",
            [.string(kind), .array(rows.map { .array($0.map(JSONValue.string)) }),
             .object(mapping.mapValues { .number(Double($0)) }), .array(existing), .string(today),
             .object(settings), .array(ids.map(JSONValue.string))],
            as: CsvPlan.self)
    }

    /// Why this job's customer can no longer be changed — `zatca`, `voided`,
    /// `credited` or `paid` — or nil when it can (`lib/order-edit.js
    /// customerLocked`, Turki's rule of Nov 10). A job with no customer can
    /// be given one whatever this says.
    public func customerLocked(_ order: JSONValue) throws -> String? {
        try runtime.call2("KhaytOrderEdit.customerLocked(ARG0)", [order], as: String?.self)
    }

    /// Give a job another customer (nil takes the customer off) —
    /// `lib/order-edit.js changeCustomer`. `ok` false leaves the order as it
    /// was, `reason` saying why; `currencyDiffers` is the editor's to warn
    /// about, since nothing is converted.
    public func changeCustomer(order: JSONValue, clientId: String?, clients: [JSONValue],
                               settings: [String: JSONValue] = [:], now: Date,
                               editId: String) throws -> CustomerChange {
        try runtime.call2(
            "(function(){ var o = ARG0;"
          + " var r = KhaytOrderEdit.changeCustomer(o, ARG1, { now: ARG2, id: ARG3, clients: ARG4, settings: ARG5 });"
          + " return { order: o, ok: r.ok, reason: r.reason, currencyDiffers: r.currencyDiffers }; })()",
            [order, clientId.map(JSONValue.string) ?? .null, .number(now.timeIntervalSince1970 * 1000),
             .string(editId), .array(clients), .object(settings)],
            as: CustomerChange.self)
    }

    // MARK: - Customer addresses (`lib/customer-address.js`)

    /// A row's fields as an address a person reads, one line per "\n".
    public func addressText(_ row: JSONValue, shopCountry: String, display: Bool = false) throws -> String {
        // `display` is for text a screen or a page draws: it keeps
        // "12345-6789" in order after an Arabic city. Never store the result.
        try runtime.call2("KhaytCustomerAddress.textOf(ARG0, { shopCountry: ARG1, display: ARG2 })",
                          [row, .string(shopCountry), .bool(display)], as: String.self)
    }

    /// 'empty' | 'unstructured' | 'structured' | 'edited_elsewhere'.
    public func addressState(_ row: JSONValue) throws -> String {
        try runtime.call2("KhaytCustomerAddress.stateOf(ARG0)", [row], as: String.self)
    }

    /// The fields saved onto a row: tidied, capped, the text and `textOf`
    /// written, `label` and `address` always strings, unknown keys kept.
    public func applyAddressFields(_ row: JSONValue, fields: [String: String],
                                   shopCountry: String) throws -> JSONValue {
        try runtime.call2("KhaytCustomerAddress.applyFields(ARG0, ARG1, { shopCountry: ARG2 })",
                          [row, .object(fields.mapValues(JSONValue.string)), .string(shopCountry)],
                          as: JSONValue.self)
    }

    /// Every row as the old desktop's save can read it (it throws on a row
    /// whose label or address is not a string).
    public func addressRowsForOldBuilds(_ rows: [JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytCustomerAddress.rowsForOldBuilds(ARG0)", [.array(rows)], as: [JSONValue].self)
    }

    /// Where a job goes, as text: its snapshot, its typed text, else the
    /// customer's default shipping row.
    public func shipAddress(order: JSONValue, client: JSONValue?, shopCountry: String) throws -> String {
        try runtime.call2("KhaytCustomerAddress.shipAddressOf(ARG0, ARG1, { shopCountry: ARG2 })",
                          [order, client ?? .null, .string(shopCountry)], as: String.self)
    }

    /// A job's copy of the address it ships to, or nil when there is none.
    public func shipTo(row: JSONValue, client: JSONValue?, shopCountry: String) throws -> JSONValue? {
        try runtime.call2("KhaytCustomerAddress.shipTo(ARG0, ARG1, { shopCountry: ARG2 })",
                          [row, client ?? .null, .string(shopCountry)], as: JSONValue?.self)
    }

    /// A job's edits, newest first — `lib/order-edit.js editLog`.
    public func editLog(_ order: JSONValue) throws -> [OrderEditEntry] {
        try runtime.call2("KhaytOrderEdit.editLog(ARG0)", [order], as: [OrderEditEntry].self)
    }

    /// A job's way through the stages and how long each took —
    /// `lib/order-edit.js timeline`.
    public func orderTimeline(_ order: JSONValue, now: Date) throws -> OrderTimeline {
        try runtime.call2("KhaytOrderEdit.timeline(ARG0, ARG1)",
                          [order, .number(now.timeIntervalSince1970 * 1000)], as: OrderTimeline.self)
    }

    /// Void a job's invoice — `lib/invoice-reversal.js voidInvoice`. `waste`
    /// is the row to put at the top of `wasteLog`, when one was asked for.
    public func voidInvoice(_ order: JSONValue, reason: String, now: Date, logWaste: Bool,
                            wasteId: String, today: String, wasteNote: String) throws -> InvoiceVoided {
        try runtime.call2(
            "(function (o) { var r = KhaytInvoiceReversal.voidInvoice(o, { reason: ARG1, now: ARG2,"
          + " logWaste: ARG3, wasteId: ARG4, today: ARG5, wasteNote: ARG6 });"
          + " return { ok: r.ok, error: r.error || null, order: o, waste: r.waste || null,"
          + "   republish: (r.effects || []).some(function (e) { return e && e.type === 'republish_portal'; }) }; })(ARG0)",
            [order, .string(reason), .string(StoreWriter.iso(now)), .bool(logWaste),
             .string(wasteId), .string(today), .string(wasteNote)], as: InvoiceVoided.self)
    }

    /// What a void would book as waste: the parts' weight and material.
    public func voidMaterial(_ order: JSONValue) throws -> VoidMaterial {
        try runtime.call2("KhaytInvoiceReversal.materialOf(ARG0)", [order], as: VoidMaterial.self)
    }

    /// The most a new credit note can be for — the price less earlier credit,
    /// at the job's own currency's places (a KWD job's fils). With the shop's
    /// `settings` (and `clients`), a job with no currency of its own is read in
    /// its customer's or the shop's; without them, in its own or at two.
    public func creditRoom(_ order: JSONValue, settings: [String: JSONValue] = [:],
                           clients: [JSONValue] = []) throws -> Double {
        try runtime.call2("KhaytInvoiceReversal.creditRoom(ARG0, { settings: ARG1, clients: ARG2 })",
                          [order, .object(ruleSettings(settings)), .array(clients)], as: Double.self)
    }

    /// The places a credit note on this job is typed, shown and judged at —
    /// `lib/invoice-reversal.js amountPlaces` (the desktop's `creditAmountPlaces`):
    /// the job's currency, else its customer's, else the shop's; KWD/BHD/OMR 3,
    /// JPY 0, else 2. A sheet that shows these passes them as `seenPlaces`.
    /// Native (no JS crossing): the order-currency rule (`OrderFiguresRule`)
    /// and the currencies table (`CurrencyDigits`), held to lib by
    /// `CreditNotePlacesVectorTests`.
    public func creditPlaces(_ order: JSONValue, settings: [String: JSONValue] = [:],
                             clients: [JSONValue] = []) throws -> Int {
        Self.creditPlaces(order, settings: settings, clients: clients)
    }

    public nonisolated static func creditPlaces(_ order: JSONValue, settings: [String: JSONValue] = [:],
                                                clients: [JSONValue] = []) -> Int {
        let code = OrderFiguresRule.orderCurrency(order, .init(settings: settings, clients: clients, orders: nil))
        let d = OrderFiguresRule.minorDigits(code)
        return (0...3).contains(d) ? d : 2
    }

    /// Issue a credit note — `lib/invoice-reversal.js creditNote` — with the
    /// paper's snapshot AS ISSUED (`note.issued`, #2977), so "Print again"
    /// reprints this paper and not one re-derived from the job, the customer
    /// and the settings as they are later. `issued` is what the Mac prints the
    /// note with (customer, contact, numbers, symbol, job, shop name); the
    /// title (`creditNoteTitleKey`), the second-language decision
    /// (`creditNoteSecondLanguage`) and the reversed invoice's date are added
    /// here by the shared rules, as the desktop adds them. Nil `issued`: no
    /// snapshot (an older caller).
    ///
    /// NUMBERED (#3075): with `year`, the note takes the next `CN-{year}-{seq4}`
    /// from the shop's counter (`allocateCreditNoteNumber`, moving past every
    /// number in `book`), and only when there is room to credit at all, so a
    /// refused note uses none. `counter` is the shop's `cnNumNext` / `cnNumYear`
    /// as the book holds them; the result's `counter` is what to write back.
    public func creditNote(_ order: JSONValue, amount: Double, reason: String, now: Date,
                           id: String, issued: [String: String]? = nil,
                           settings: [String: JSONValue] = [:], language: String = "en",
                           counter: [String: JSONValue] = [:], year: Int? = nil,
                           book: [JSONValue] = [], tax: TaxProfile? = nil,
                           digits: Int? = nil, stampInvoice: Bool = false,
                           liveTax: Bool = false, full: Bool = false,
                           seenRoom: Double? = nil, clients: [JSONValue] = [],
                           seenPlaces: Int? = nil) throws -> CreditIssued {
        let kept: JSONValue = issued.map { .object($0.mapValues { .string($0) }) } ?? .null
        return try runtime.call2(
            "(function (o, s, lang, kept, c, year, book) { var R = KhaytInvoiceReversal, issued = null, number = null;"
          + " if (kept) { issued = {};"
          + "   Object.keys(kept).forEach(function (k) { issued[k] = kept[k]; });"
          + "   issued.titleKey = R.creditNoteTitleKey(o, s);"
          + "   issued.secondLang = R.creditNoteSecondLanguage(s, lang);"
          // The day the invoice PRINTS (payment-terms paperDate: a late-numbered phone job's
          // issueDate), as the desktop's renderer/invoicing.js snapshots it (Dev Hub, Dec 21).
          + "   var pd = (typeof KhaytPaymentTerms !== 'undefined' && typeof KhaytPaymentTerms.paperDate === 'function') ? KhaytPaymentTerms.paperDate(o) : '';"
          + "   if (pd) issued.invoiceDate = String(pd); else if (typeof o.date === 'string' && o.date) issued.invoiceDate = o.date; }"
          // At the job's own places (a KWD top-up of 0.004 is numbered too), as the rule judges it.
          + " var places = R.amountPlaces(o, { settings: s, clients: ARG17 });"
          + " if (year && Number(R.creditRoom(o, places)) >= Math.pow(10, -places) - 1e-9) number = R.allocateCreditNoteNumber(c, year, book);"
          + " var opts = { amount: ARG1, reason: ARG2, now: ARG3, id: ARG4, issued: issued };"
          // Credit in full BY NAME (#3292): an empty or 0 amount no longer means the whole invoice.
          + " if (ARG15) opts.full = true;"
          // What the sheet showed as "up to" (#3317): lib refuses `changed`, with the room now, if it moved.
          + " if (ARG16 != null) opts.seenRoom = ARG16;"
          // A sheet that showed the job's own places says so (`seenPlaces`): judged exactly, no cent of
          // grace. The phone's sheet shows them (`creditPlaces`); the Mac's still rounds to the cent and leaves it out.
          + " if (ARG18 != null) opts.seenPlaces = ARG18;"
          + " if (number) opts.number = number;"
          + " if (ARG11) opts.tax = ARG11; if (ARG12 != null) opts.digits = ARG12;"
          // `liveTax` (the Mac, #3132): no stamp, settings that are the
          // shop's, so the note is worked out in today's tax, read here in
          // this one crossing rather than in a second one before it.
          + " if (ARG14 && !ARG11) opts.tax = KhaytTax.profileFromSettings(s);"
          // The shop's settings, so the note keeps whether it was issued
          // with its ZATCA QR (`issued.zatcaQr`, #3172), as the desktop and
          // the phone write it. The rule leaves the mark unset when these
          // are not the shop's (lost, or the counters alone).
          + " opts.settings = s;"
          // The customers (Dec 21): a job with no currency of its own is credited in its customer's places.
          + " opts.clients = ARG17;"
          + " var r = R.creditNote(o, opts);"
          // An invoice from before stamps is stamped once its first note is
          // issued (lib/invoice-document.js stampInvoiceTax; held, not
          // stamped, on lost settings; a stamped job is left as it is).
          + " if (r.ok && ARG13) KhaytInvoiceDocument.stampInvoiceTax(o, s);"
          + " return { ok: r.ok, error: r.error || null, order: o, note: r.note || null,"
          + "   number: r.ok ? number : null, room: typeof r.room === 'number' ? r.room : null,"
          + "   counter: r.ok && number ? { cnNumNext: c.cnNumNext, cnNumYear: c.cnNumYear } : null,"
          + "   republish: (r.effects || []).some(function (e) { return e && e.type === 'republish_portal'; }) };"
          + " })(ARG0, ARG5, ARG6, ARG7, ARG8, ARG9, ARG10)",
            [order, .number(amount), .string(reason), .string(StoreWriter.iso(now)), .string(id),
             .object(ruleSettings(settings)), .string(language), kept,
             .object(counter), year.map { .number(Double($0)) } ?? .null, .array(book),
             try tax.map(Self.json) ?? .null, digits.map { .number(Double($0)) } ?? .null,
             .bool(stampInvoice), .bool(liveTax), .bool(full), seenRoom.map { .number($0) } ?? .null,
             .array(clients), seenPlaces.map { .number(Double($0)) } ?? .null],
            as: CreditIssued.self)
    }

    /// A Codable value as the bridge's JSON.
    private static func json<T: Encodable>(_ value: T) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
    }

    // Renumbering a credit note and numbering a carried one are native:
    // `CreditNotes.renumber` / `CreditNotes.ensure` in OrderRecords.swift,
    // called by the app directly (no engine hop), held to the lib by
    // NativeCreditNumberTests and the credit-note vectors.

    /// The credit note a customer is handed — the desktop's document
    /// (`lib/invoice-reversal.js creditNoteHtml`), in the shop's language.
    public func creditNoteHtml(order: JSONValue, note: JSONValue, settings: [String: JSONValue],
                               language: String, shopName: String, currencySymbol: String,
                               invoiceNumber: String, jobRef: String, clientName: String,
                               clientSub: String, today: String, reprint: Bool = false,
                               tax: TaxProfile? = nil, digits: Int? = nil, qr: CreditNoteQr? = nil,
                               qrSvg: String = "", qrProblem: String? = nil,
                               vatNumber: String = "", shopAddress: String = "",
                               facts: CreditNoteFactsAsk? = nil) throws -> InvoiceDocument {
        ensureLocale(language)
        if case .string(let second)? = settings["invoiceSecondLang"] { ensureLocale(second) }
        // The second language a note KEPT at issue may not be today's.
        if case .object(let n) = note, case .object(let kept)? = n["issued"],
           case .string(let second)? = kept["secondLang"], second != "none" { ensureLocale(second) }
        return try runtime.call2(CREDIT_NOTE_SCRIPT,
            [order, note, .object(settings), .string(language),
             .object(["shopName": .string(shopName), "currencySymbol": .string(currencySymbol),
                      "invoiceNumber": .string(invoiceNumber), "jobRef": .string(jobRef),
                      "clientName": .string(clientName), "clientSub": .string(clientSub),
                      "today": .string(today), "reprint": .bool(reprint),
                      "taxProfile": try tax.map(Self.json) ?? .null,
                      "digits": digits.map { .number(Double($0)) } ?? .null,
                      "qr": try qr.map(Self.json) ?? .null, "qrSvg": .string(qrSvg),
                      "qrProblem": qrProblem.map(JSONValue.string) ?? .null,
                      "vatNumber": .string(vatNumber), "shopAddress": .string(shopAddress),
                      "facts": try facts.map(Self.json) ?? .null])],
            as: InvoiceDocument.self)
    }

    /// Inside the warranty window — `lib/reprint.js withinWarranty`.
    public func withinWarranty(deliveredAt: String?, warrantyDays: Double?, now: Date) throws -> Bool {
        try runtime.call2("KhaytReprint.withinWarranty(ARG0, ARG1, ARG2)",
                          [deliveredAt.map(JSONValue.string) ?? .null, warrantyDays.map(JSONValue.number) ?? .null,
                           .number(now.timeIntervalSince1970 * 1000)], as: Bool.self)
    }

    /// Record a customer-reported defect — `lib/reprint.js openRma`.
    /// `reprintCost` is what a linked reprint should be made at, or nil.
    public func openRma(_ order: JSONValue, reason: String, resolution: String, withinWarranty: Bool,
                        reportedBy: String?, now: Date) throws -> RmaOpened {
        try runtime.call2(
            "(function (o) { var r = KhaytReprint.openRma(o, { reason: ARG1, resolution: ARG2,"
          + " withinWarranty: ARG3, reportedBy: ARG4, now: ARG5 });"
          + " return { order: o, reprintCost: r.reprintCost }; })(ARG0)",
            [order, .string(reason), .string(resolution), .bool(withinWarranty),
             reportedBy.map(JSONValue.string) ?? .null, .string(StoreWriter.iso(now))],
            as: RmaOpened.self)
    }

    /// The waiting list as it is shown — `lib/intake-queue.js visible`.
    public func intakeVisible(_ list: [JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytIntakeQueue.visible(ARG0)", [.array(list)], as: [JSONValue].self)
    }

    /// The intake funnel — `lib/intake-queue.js funnel`.
    public func intakeFunnel(list: [JSONValue], history: [JSONValue]) throws -> IntakeFunnel {
        try runtime.call2("KhaytIntakeQueue.funnel(ARG0, ARG1)", [.array(list), .array(history)],
                          as: IntakeFunnel.self)
    }

    /// Add or change an enquiry — `lib/intake-queue.js saveItem`.
    public func intakeSave(list: [JSONValue], fields: [String: JSONValue], id: String?,
                           newId: String, now: Date) throws -> IntakeSaved {
        try runtime.call2(
            "(function () { var r = KhaytIntakeQueue.saveItem(ARG0, ARG1, { id: ARG2, newId: ARG3, now: ARG4 });"
          + " return { ok: r.ok, error: r.error || null, list: r.list || null, item: r.item || null }; })()",
            [.array(list), .object(fields), id.map(JSONValue.string) ?? .null, .string(newId),
             .string(StoreWriter.iso(now))], as: IntakeSaved.self)
    }

    /// Turn an enquiry into work — `lib/intake-queue.js promote`, plus the
    /// customer it is for (`resolveClient`) and the note the job opens with.
    public func intakePromote(list: [JSONValue], history: [JSONValue], clients: [JSONValue],
                              id: String, newClientId: String, now: Date) throws -> IntakePromoted? {
        try runtime.call2(
            "(function () { var r = KhaytIntakeQueue.promote(ARG0, ARG1, ARG3, ARG5);"
          + " if (!r) return null;"
          + " var c = KhaytIntakeQueue.resolveClient(r.item, ARG2, ARG4);"
          + " return { list: r.list, history: r.history, item: r.item, clientId: c.clientId,"
          + " createdClient: c.created, note: KhaytIntakeQueue.promotionNote(r.item) }; })()",
            [.array(list), .array(history), .array(clients), .string(id), .string(newClientId),
             .string(StoreWriter.iso(now))], as: IntakePromoted?.self)
    }

    /// The customer was reminded — `lib/intake-queue.js markReminded`.
    public func intakeReminded(list: [JSONValue], id: String, now: Date) throws -> [JSONValue] {
        try runtime.call2("KhaytIntakeQueue.markReminded(ARG0, ARG1, ARG2)",
                          [.array(list), .string(id), .string(StoreWriter.iso(now))], as: [JSONValue].self)
    }

    /// The enquiry was turned down — `lib/intake-queue.js decline`.
    public func intakeDeclined(list: [JSONValue], id: String) throws -> [JSONValue] {
        try runtime.call2("KhaytIntakeQueue.decline(ARG0, ARG1)", [.array(list), .string(id)],
                          as: [JSONValue].self)
    }

    /// The priority a job is at, however old the record is.
    public func priority(of order: JSONValue) throws -> String {
        try runtime.call("KhaytOrderEdit", "priorityOf", [order], as: String.self)
    }

    /// Record a QC failure: the order, the defect, and the waste row.
    ///
    /// The waste row comes BACK rather than being pushed into a list, because
    /// this app writes the collection itself, inside the same swap as the
    /// order — three records that must land together or not at all.
    public func recordQcFailure(order: JSONValue, failureType: String, severity: String,
                                reason: String, weight: Double, inspector: String?,
                                inventory: [JSONValue], now: Date,
                                wasteId: String, defaultReason: String,
                                settings: [String: JSONValue] = [:],
                                machines: [JSONValue] = [], today: String = "",
                                costing: JSONValue? = nil) throws -> QcFailure {
        // `costing` — `{ machine, preset, actualHours, progress, energy }` —
        // adds the machine-time and electricity breakdown beside the filament
        // (`lib/failed-print-cost.js`). `cost` stays the material figure.
        try runtime.call2(QC_FAILURE_SCRIPT,
                          [order, .string(failureType), .string(severity), .string(reason),
                           .number(weight), inspector.map(JSONValue.string) ?? .null,
                           .array(inventory), .number(now.timeIntervalSince1970 * 1000),
                           .string(wasteId), .string(defaultReason),
                           .object(settings), .array(machines), .string(today),
                           costing ?? .null],
                          as: QcFailure.self)
    }

    // MARK: - The document a customer is handed

    /// May a ZATCA QR be drawn for this shop, and if not, which field is missing?
    ///
    /// A QR missing a required tag SCANS and is invalid, which is worse than no
    /// QR at all: a code that reads invites no question.
    public func zatcaReadiness(settings: [String: JSONValue],
                               sellerName: String) throws -> StatusGate.Reason? {
        struct Readiness: Decodable { let ok: Bool; let missing: [String] }
        let r = try runtime.call2("KhaytZatcaQr.readiness(ARG0, ARG1)",
                                  [.object(settings), .string(sellerName)], as: Readiness.self)
        guard !r.ok else { return nil }
        return StatusGate.Reason(code: "zatca_not_ready",
                                 params: ["missing": .array(r.missing.map(JSONValue.string))])
    }

    /// The total and VAT a ZATCA QR states, in riyals — `KhaytZatcaQr.qrAmounts`.
    ///
    /// Tags 4 and 5 carry a bare number that a scanner reads as SAR. A job
    /// saved in a client's currency is converted at the rate stored on it
    /// (`fxRate`); with none there is no honest figure, and the answer is the
    /// refusal the document prints in the QR's place.
    public enum ZatcaAmounts: Sendable, Equatable {
        case amounts(total: Double, vatAmount: Double)
        case refused(StatusGate.Reason)
    }

    public func zatcaAmounts(order: JSONValue, settings: [String: JSONValue],
                             total: Double, vatAmount: Double) throws -> ZatcaAmounts {
        struct Answer: Decodable {
            let ok: Bool
            let total: Double?
            let vatAmount: Double?
            let missing: [String]?
        }
        let r = try runtime.call2(
            "KhaytZatcaQr.qrAmounts(ARG0, ARG1, {total: ARG2, vatAmount: ARG3})",
            [order, .object(settings), .number(total), .number(vatAmount)], as: Answer.self)
        if r.ok, let t = r.total, let v = r.vatAmount { return .amounts(total: t, vatAmount: v) }
        return .refused(StatusGate.Reason(
            code: "zatca_not_ready",
            params: ["missing": .array((r.missing ?? []).map(JSONValue.string))]))
    }

    /// The QR payload: five BER-TLV tags, base64'd.
    public func zatcaPayload(sellerName: String, vatNumber: String, timestamp: String,
                             total: String, vatAmount: String) throws -> String {
        try runtime.call2(
            "KhaytZatcaQr.buildTLV({sellerName: ARG0, vatNumber: ARG1, timestamp: ARG2,"
          + " total: ARG3, vatAmount: ARG4}, {})",
            [.string(sellerName), .string(vatNumber), .string(timestamp),
             .string(total), .string(vatAmount)], as: String.self)
    }

    // MARK: - A supplier's receipt, read off its QR

    /// What a supplier receipt's ZATCA QR says — `KhaytZatcaQr.decodeTLV`.
    public struct ReceiptRead: Decodable, Sendable, Equatable {
        public let ok: Bool
        /// Why it could not be read: `not_base64`, `truncated`, `bad_vat_number`, …
        public let reason: String?
        public let receipt: Receipt?

        public struct Receipt: Decodable, Sendable, Equatable {
            public let sellerName: String
            public let vatNumber: String
            public let timestamp: String
            public let total: Double
            public let vatAmount: Double
            public let phase2: Bool
        }
    }

    public func readReceiptQr(_ text: String) throws -> ReceiptRead {
        try runtime.call2("KhaytZatcaQr.decodeTLV(ARG0)", [.string(text)], as: ReceiptRead.self)
    }

    /// The expense a read receipt proposes, for a person to review —
    /// `KhaytZatcaQr.receiptToExpenseDraft`.
    public struct ReceiptDraft: Decodable, Sendable, Equatable {
        public let draft: Draft
        public let supplier: Matched?
        /// The seller, when no supplier matched: for the person to add, with
        /// its VAT number, so the next receipt from them matches.
        public let newSupplier: NewSupplier?
        /// The receipt's own seller (control and bidi-override characters
        /// removed, at most 200 characters) and VAT number — separately, so
        /// the app builds its note in the shop's language.
        public let sellerName: String
        public let vatNumber: String
        /// An expense already filed from this same receipt.
        public let duplicateOf: String?

        public struct Draft: Decodable, Sendable, Equatable {
            public let amount: Double
            public let vatAmount: Double
            public let date: String
            public let note: String
            public let receiptRef: String
        }
        public struct Matched: Decodable, Sendable, Equatable {
            public let id: String
            public let name: String
        }
        public struct NewSupplier: Decodable, Sendable, Equatable {
            public let name: String
            public let vatNumber: String
        }
    }

    public func receiptDraft(_ text: String, suppliers: [JSONValue], expenses: [JSONValue],
                             reclaimsTax: Bool) throws -> ReceiptDraft? {
        try runtime.call2("""
            (function (t, s, e, r) {
              var read = KhaytZatcaQr.decodeTLV(t);
              if (!read.ok) return null;
              return KhaytZatcaQr.receiptToExpenseDraft(read.receipt, { suppliers: s, expenses: e, reclaimsTax: r });
            })(ARG0, ARG1, ARG2, ARG3)
            """,
            [.string(text), .array(suppliers), .array(expenses), .bool(reclaimsTax)],
            as: ReceiptDraft?.self)
    }

    /// The money lines under an invoice's table — `KhaytInvoiceDocument.invoiceSummary`.
    public struct InvoiceSummary: Decodable, Sendable, Equatable {
        /// The items, before rush, shipping and the discount.
        public let itemsSubtotal: Double
        public let discount: Double
        public let rush: Double
        public let shipping: Double
        /// What the shop keeps of the price, and the tax.
        public let subtotal: Double
        public let taxTotal: Double
        /// What the customer is asked for.
        public let total: Double
        /// True when the tax is added on top rather than already inside.
        public let addsTax: Bool
    }

    public func invoiceSummary(order: JSONValue, settings: [String: JSONValue]) throws -> InvoiceSummary {
        try runtime.call2(
            "KhaytInvoiceDocument.invoiceSummary(ARG0, KhaytTax.profileFromSettings(ARG1))",
            [order, .object(settings)], as: InvoiceSummary.self)
    }

    /// The invoice, as HTML.
    ///
    /// The same four hundred lines the Electron window prints.
    ///
    /// The document takes FUNCTIONS — how to escape, how to format money, what
    /// a label is called — and a function cannot cross a JSON bridge. So they
    /// are built in JavaScript, from the locale catalogue this runtime already
    /// has loaded, and only the DATA comes from Swift. See `INVOICE_SCRIPT`.
    ///
    /// `orders` is the whole print log, and it is here for one reason: the
    /// customer's loyalty tier is worked out from what they have actually
    /// spent, so `lib/loyalty.js` needs the book to answer it. The document
    /// itself is handed the ANSWER — the tier record — exactly as it is handed
    /// the tax split rather than the tax rule.
    public func invoiceHtml(order: JSONValue, settings: [String: JSONValue],
                            clients: [JSONValue], currencies: [String: JSONValue],
                            language: String, money: [String: JSONValue],
                            sellerFields: [String: JSONValue],
                            orders: [JSONValue] = []) throws -> InvoiceDocument {
        // The document's language and its second one (`invoiceSecondLang`,
        // resolved by `lib/invoice-language.js`) must both be loaded, or a
        // German half of a bilingual invoice prints in English.
        ensureLocale(language)
        if case .string(let second)? = settings["invoiceSecondLang"] { ensureLocale(second) }
        return try runtime.call2(INVOICE_SCRIPT,
                          [order, .object(settings), .array(clients), .object(currencies),
                           .string(language), .object(money), .object(sellerFields),
                           .array(orders)],
                          as: InvoiceDocument.self)
    }

    // MARK: - The shop's other papers

    /// Which of `lib/shop-documents.js`'s papers about ONE job.
    public enum ShopPaper: String, Sendable, CaseIterable {
        /// What goes in the box: the parts, their weights, who it ships to.
        /// A whole page of its own, with its own styles.
        case packingSlip
        /// What the customer signs for. In the invoice's stylesheet.
        case deliveryNote
        /// The floor's sheet: no prices. In the invoice's stylesheet.
        case workOrder
    }

    /// What every paper is drawn with, gathered by the app: the shop's words
    /// are this runtime's own catalogue, so only DATA comes from Swift.
    ///
    /// `docs` is the job's product documents (`OrderDocs.forOrder`), as
    /// `{name, packWithOrder}` rows: the delivery note lists the ones that go
    /// in the box, the work order all of them. `today` is the day in the
    /// book's own calendar.
    public struct PaperInputs: Sendable {
        public var settings: [String: JSONValue]
        public var clients: [JSONValue]
        public var machines: [JSONValue]
        public var inventory: [JSONValue]
        public var currencies: [String: JSONValue]
        public var language: String
        public var shopName: String
        public var today: String
        public var docs: [JSONValue]
        /// The whole book, so a carry onto a job counts as paid on its paper
        /// (#2981). Empty: no carry counts.
        public var orders: [JSONValue]

        public init(settings: [String: JSONValue], clients: [JSONValue], machines: [JSONValue] = [],
                    inventory: [JSONValue] = [], currencies: [String: JSONValue] = [:],
                    language: String, shopName: String, today: String, docs: [JSONValue] = [],
                    orders: [JSONValue] = []) {
            self.settings = settings; self.clients = clients; self.machines = machines
            self.inventory = inventory; self.currencies = currencies; self.language = language
            self.shopName = shopName; self.today = today; self.docs = docs; self.orders = orders
        }
    }

    /// One job's packing slip, delivery note or work order, as HTML.
    public func shopPaperHtml(_ kind: ShopPaper, order: JSONValue, _ inputs: PaperInputs) throws -> String {
        ensureLocale(inputs.language)
        if case .string(let second)? = inputs.settings["invoiceSecondLang"] { ensureLocale(second) }
        return try runtime.call2(SHOP_PAPER_SCRIPT, [
            .string(kind.rawValue), order, Self.paperContext(inputs), .null, .array([]),
        ], as: String.self)
    }

    /// A customer's account statement: every job of theirs, oldest first,
    /// charged, paid and still owed — all in the shop's own currency.
    /// `range`: the period, as the desktop's "Statement · <customer>" asks
    /// for it (#2980, `statementLedger`): the balance brought forward on its
    /// first day, then the range's lines each on its own day. Nil: all time.
    public func statementHtml(client: JSONValue, orders: [JSONValue], _ inputs: PaperInputs,
                              range: StatementRange? = nil) throws -> String {
        ensureLocale(inputs.language)
        var context = Self.paperContext(inputs)
        if let range, case .object(var o) = context {
            var r: [String: JSONValue] = [:]
            if let from = range.from, !from.isEmpty { r["from"] = .string(from) }
            if let to = range.to, !to.isEmpty { r["to"] = .string(to) }
            o["range"] = .object(r)
            context = .object(o)
        }
        return try runtime.call2(SHOP_PAPER_SCRIPT, [
            .string("statement"), .null, context, client, .array(orders),
        ], as: String.self)
    }

    /// A statement's period: 'YYYY-MM-DD' days, inclusive; either nil for open.
    public struct StatementRange: Codable, Sendable, Equatable {
        public var from: String?
        public var to: String?
        public init(from: String? = nil, to: String? = nil) { self.from = from; self.to = to }
    }

    /// What a preset (`month`, `3m`, `year`, `all`) means on `today` (the
    /// shop's LOCAL day, 'YYYY-MM-DD'): `statementRangeFor`, the desktop's own
    /// rule, so both apps print the same days. `all` is no range at all.
    public func statementRange(preset: String, today: String) throws -> StatementRange {
        try runtime.call2("(function(){ var r = KhaytShopDocuments.statementRangeFor(ARG0, ARG1) || {};"
                          + " return { from: r.from || null, to: r.to || null }; })()",
                          [.string(preset), .string(today)], as: StatementRange.self)
    }

    private static func paperContext(_ i: PaperInputs) -> JSONValue {
        .object([
            "settings": .object(i.settings), "clients": .array(i.clients),
            "machines": .array(i.machines), "inventory": .array(i.inventory),
            "currencies": .object(i.currencies), "language": .string(i.language),
            "shopName": .string(i.shopName), "today": .string(i.today), "docs": .array(i.docs),
            "orders": .array(i.orders),
        ])
    }

    /// The jobs "Export all invoices" writes for a customer: their FINISHED
    /// work, oldest first (`invoicesToExport` with `KhaytOrderStatus.isFinished`).
    public func invoicesToExport(clientId: String, orders: [JSONValue]) throws -> [String] {
        try runtime.call2(
            "KhaytShopDocuments.invoicesToExport(ARG0, ARG1, KhaytOrderStatus.isFinished).map(function (o) { return o.id; })",
            [.string(clientId), .array(orders)], as: [String].self)
    }

    // MARK: - Quotes: revisions and follow-ups

    /// The quote with what it says now kept as a revision and its version
    /// moved on one (`KhaytQuoteRevision.revise`): `quoteRevisions[]`,
    /// `quoteVersion`. A job that is not a quote comes back as it went.
    public func reviseQuote(order: JSONValue, now: Date = Date()) throws -> JSONValue {
        try runtime.call2("KhaytQuoteRevision.revise(ARG0, ARG1)",
                          [order, .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// One kept version of a quote, as the history lists it.
    public struct QuoteRevision: Decodable, Sendable, Equatable, Identifiable {
        public let version: Int
        public let snapshotAt: String
        public let price: Double
        public let partCount: Int
        public let notes: String
        public var id: Int { version }
    }

    /// A quote's kept versions, newest first (`KhaytQuoteRevision.history`).
    public func quoteRevisions(order: JSONValue) throws -> [QuoteRevision] {
        try runtime.call2(
            "KhaytQuoteRevision.history(ARG0).map(function (r) { return { version: +r.version || 1,"
          + " snapshotAt: String(r.snapshotAt || ''), price: +r.price || 0,"
          + " partCount: (r.parts || []).length, notes: String(r.notes || '') }; })",
            [order], as: [QuoteRevision].self)
    }

    /// The quote with a follow-up recorded on it (`markFollowUpPatch`):
    /// `followUpSentAt` and `followUpCount`, which the cooldown and the cap read.
    public func markFollowUp(order: JSONValue, now: Date = Date()) throws -> JSONValue {
        try runtime.call2(
            "Object.assign(ARG0, KhaytQuoteFollowUp.markFollowUpPatch(ARG0, ARG1))",
            [order, .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// Whether this quote is due a follow-up NOW, by the shop's own tuning —
    /// asked again inside the write, on the book as it is on disk, so a quote
    /// the other computer has just followed up is not followed up twice.
    public func followUpDue(order: JSONValue, settings: [String: JSONValue], now: Date = Date()) throws -> Bool {
        try runtime.call2(
            "KhaytQuoteFollowUp.isDueForFollowUp(ARG0, KhaytQuoteFollowUp.followUpConfig(ARG1), ARG2)",
            [order, .object(settings), .number(now.timeIntervalSince1970 * 1000)], as: Bool.self)
    }

    // MARK: - The shop's own settings

    /// The settings as a save leaves them.
    ///
    /// `form` carries only the keys a screen showed; every other setting keeps
    /// its value. That is the rule's one deliberate difference from the
    /// Electron page, and it is what lets a Business tab save the phone number
    /// without zeroing the WIP limits it never displayed.
    public func applySettings(_ settings: [String: JSONValue], form: [String: JSONValue],
                              year: Int) throws -> [String: JSONValue] {
        try runtime.call2("KhaytSettingsEdit.apply(ARG0, ARG1, {year: ARG2})",
                          [.object(settings), .object(form), .number(Double(year))],
                          as: [String: JSONValue].self)
    }

    /// The settings after a country is chosen for tax rules: name, rate,
    /// pricing convention and registration label together, with the legacy
    /// VAT fields kept in step.
    public func chooseTaxCountry(_ settings: [String: JSONValue], code: String) throws -> [String: JSONValue] {
        try runtime.call2("KhaytSettingsEdit.chooseCountry(ARG0, ARG1)",
                          [.object(settings), .string(code)], as: [String: JSONValue].self)
    }

    /// The tax rules Khayt knows by country, keyed by ISO code.
    public func taxPresets() throws -> [String: TaxProfile] {
        try runtime.value("KhaytTax", "PRESETS", as: [String: TaxProfile].self)
    }

    /// The currencies a shop can price in. NATIVE — see `Currencies`, whose
    /// every row is compared against the JavaScript table.
    public func currencies() throws -> [String: Currency] {
        Currencies.all.mapValues { Currency(symbol: $0.symbol, label: $0.label, pos: $0.pos) }
    }

    /// The languages the shop writes its own text in — one or two, never none.
    /// The name a reader should see for each of these clients.
    ///
    /// `lib/content-languages.js`'s `read`, which is what `/api/clients` calls
    /// before it puts a name on the wire: it tries the language asked for only
    /// if the shop writes in it, then the shop's own languages, then the rest.
    /// A shop that writes its customers down in Turkish has Turkish names, and
    /// an English interface does not turn them into a stale `nameEn` left over
    /// from setup.
    ///
    /// It exists because a device reading the STORE gets none of that. The
    /// record holds `nameTr`; the resolution is the server's, and a client
    /// reading raw records would fall back to showing the customer's id.
    ///
    /// Empty string where a client has no name in any language — the caller
    /// decides what to show instead, because "" and "CLI-8A5045" are different
    /// kinds of nothing.
    public func clientNames(_ clients: [[String: JSONValue]],
                            settings: [String: JSONValue],
                            language: String) throws -> [String] {
        try runtime.call2(#"""
        ARG0.map(function (c) {
          return String(globalThis.KhaytContentLanguages.read(c, 'name', ARG2, ARG1)
            || (c && (c.name || c.company)) || '');
        })
        """#, [.array(clients.map(JSONValue.object)), .object(settings), .string(language)],
                          as: [String].self)
    }

    public func contentLanguages(settings: [String: JSONValue]) throws -> [String] {
        try runtime.call2("KhaytContentLanguages.contentLangs(ARG0)", [.object(ruleSettings(settings))], as: [String].self)
    }

    /// EVERY language the catalogue format knows, not only the ones this shop
    /// has switched on.
    ///
    /// A product written when the shop carried French still holds `name_fr`.
    /// An editor that reads and writes only today's languages would drop that
    /// text on the first save — so the full set is what a round trip is done
    /// against, and `contentLanguages` is only what gets a field on screen.
    public func supportedContentLanguages() throws -> [String] {
        try runtime.value("KhaytContentLanguages", "SUPPORTED", as: [String].self)
    }

    /// The store key for one of the shop's text fields in one language:
    /// `bizEn`, `bizAr`, `biz_fr`. Asked rather than assumed, because the
    /// suffix rule is the whole back-compatibility story of that module.
    public func fieldKey(_ base: String, language: String) throws -> String {
        try runtime.call2("KhaytContentLanguages.fieldKey(ARG0, ARG1)",
                          [.string(base), .string(language)], as: String.self)
    }

    /// One of the shop's own text fields — its name, tagline, address — in the
    /// language asked for, by the same fallback every Khayt document uses:
    /// that language only if the shop writes in it, then the shop's own
    /// languages, then anything filled in at all.
    public func shopText(_ base: String, settings: [String: JSONValue], language: String) throws -> String {
        // The rule reads the keys built from `base` ("bizEn", "biz_de") and
        // `base` itself, and the content languages. So it is handed settings
        // without the logo and the library blocks, unless one of those is
        // the very field asked for.
        let read = Self.heavySettings.contains(base) ? settings : ruleSettings(settings)
        return try runtime.call2("(KhaytContentLanguages.read(ARG0, ARG1, ARG2, ARG0) || '')",
                                 [.object(read), .string(base), .string(language)], as: String.self)
    }

    /// A language's own name — "Deutsch", not "German".
    public func languageName(_ code: String) throws -> String {
        try runtime.call2("KhaytContentLanguages.languageName(ARG0)", [.string(code)], as: String.self)
    }

    // MARK: - What the shop spent, and what it wasted

    /// Whether a record's date falls in a period — the same rule every list in
    /// Khayt filters through.
    public func inRange(_ date: String, period: String, now: Date) throws -> Bool {
        DateRange.inRange(date, range: period, now: now)
    }

    /// One expense, as the book records it. `refused` names the field when the
    /// rule will not build one — an amount that is not positive is the only case.
    public func newExpense(_ input: [String: JSONValue], id: String, today: String) throws -> Written {
        try runtime.call2("KhaytExpenseBook.newExpense(ARG0, {id: ARG1, today: ARG2})",
                          [.object(input), .string(id), .string(today)], as: Written.self)
    }

    /// What the note on a receipt suggests the expense is: `lib/expense-categorize.js`.
    ///
    /// Nil when nothing matches confidently, which is most of the time — the
    /// keyword list is deliberately short. A SUGGESTION, never an answer: the
    /// other app offers it as a link beside the picker and changes nothing
    /// until it is tapped, and this app does the same. A form that silently
    /// re-filed what a shop had already chosen would be wrong in its books
    /// without ever saying so.
    public func suggestedCategory(for text: String) throws -> String? {
        try runtime.call2("KhaytExpenseCategorize.suggestCategory(ARG0)",
                          [.string(text)], as: String?.self)
    }

    /// Every collection of a book as its own CSV: `lib/csv-bundle.js`.
    ///
    /// Empty collections are left out by the rule, so a shop with no machines
    /// gets no `machines.csv` rather than a file with a header and no rows.
    ///
    /// The quoting is the rule's, and so is the guard that matters: a cell
    /// beginning `=`, `+`, `-` or `@` is neutralised, because a spreadsheet
    /// opens a CSV and runs what looks like a formula. A Swift writer that
    /// joined the same fields with commas would have lost that.
    public func csvBundle(_ snapshot: [String: JSONValue]) throws -> [CsvFile] {
        try runtime.call2("KhaytCsvBundle.buildCsvBundle(ARG0)",
                          [.object(snapshot)], as: [CsvFile].self)
    }

    /// One spreadsheet, named as the rule names it.
    public struct CsvFile: Decodable, Sendable {
        public let name: String
        public let content: String
    }

    /// What the shop has paid for a material, grouped so the figures can
    /// honestly be compared: `lib/supplier-prices.js`.
    ///
    /// ── ONE GROUP PER MATERIAL *AND* UNIT FAMILY ──────────────────────────
    ///
    /// The same word — "PLA" — is attached to a spool bought for 75 and, a
    /// month later, a kilogram bought for 22. Plotting both on one line says
    /// the shop's PLA got cheaper when it did nothing of the sort, and naming
    /// a "best price" supplier by sorting the mixed numbers always picks
    /// whoever sells by the smaller unit. So the grouping is the rule's, and
    /// this app never flattens it.
    ///
    /// The label for a purchase with no material on it is passed in, because
    /// it is a translated word and the rule holds no text.
    public func supplierPriceGroups(_ suppliers: [JSONValue],
                                    untagged: String) throws -> [PriceGroup] {
        try runtime.call2("KhaytSupplierPrices.groups(ARG0, {untagged: ARG1})",
                          [.array(suppliers), .string(untagged)], as: [PriceGroup].self)
    }

    /// One material, in one unit family, with what it has cost.
    public struct PriceGroup: Decodable, Sendable, Identifiable {
        public let material: String
        /// The family's base unit — `kg` for anything weighed, the unit itself
        /// for a spool, a piece, a roll, a box or a litre.
        public let unit: String
        public let count: Int
        public let entries: [Entry]
        public let latest: Entry?
        public let previous: Entry?
        /// How far the latest price has moved from the one before it, or nil
        /// when there is nothing to compare it with.
        public let pctChange: Double?
        public let best: Entry?
        public let worst: Entry?
        /// True when this group holds more than one spelling of its base unit
        /// — grams converted into kilograms, say.
        public let converted: Bool

        public var id: String { material + "\u{1F}" + unit }

        public struct Entry: Decodable, Sendable, Hashable {
            public let date: String
            public let price: Double
            public let unit: String
            public let recordedUnit: String
            public let supplier: String
            public let total: Double
        }
    }

    /// What a scanned or typed code means: `lib/scan.js`.
    ///
    /// The three shapes are the ones `lib/labels.js` prints, which is why this
    /// is not a regular expression written here: the reader and the writer have
    /// to agree, and they agree by being the same pair of modules in both apps.
    public func scanCode(_ text: String) throws -> Scanned {
        try runtime.call2("KhaytScan.parseScanCode(ARG0)", [.string(text)], as: Scanned.self)
    }

    /// A scanned code, as the rule reads it.
    public struct Scanned: Decodable, Sendable {
        /// `spool` | `order` | `track` | `unknown` | `empty`
        public let type: String
        public let id: String?
        public let token: String?
        public let raw: String?
    }

    /// Who a message would reach: `lib/campaigns.js`.
    ///
    /// ── WHY THE TIERS COME IN AS A TABLE ──────────────────────────────────
    ///
    /// The rule takes `opts.tierOf`, a FUNCTION, because the renderer already
    /// has one. A Swift closure cannot cross into JavaScriptCore, so the tiers
    /// are worked out on this side — by `lib/loyalty.js`, through the same
    /// bridge — and handed over as a table the wrapper closes over. The rule is
    /// unchanged; what differs is how the host supplies the answer it asks for.
    ///
    /// A customer who has opted out of marketing, or has no address on the
    /// channel, is left out by the rule. This app does not filter anything.
    public func campaignRecipients(clients: [JSONValue], orders: [JSONValue],
                                   criteria: [String: JSONValue], channel: String,
                                   tiers: [String: JSONValue], now: Date) throws -> [Recipient] {
        try runtime.call2("""
            (function (clients, orders, criteria, channel, tiers, now) {
              return globalThis.KhaytCampaigns.segmentRecipients(
                clients, orders, criteria, channel, now,
                { tierOf: function (id) { return tiers[id] || null; } });
            })(ARG0, ARG1, ARG2, ARG3, ARG4, ARG5)
            """,
            [.array(clients), .array(orders), .object(criteria), .string(channel),
             .object(tiers), .number(now.timeIntervalSince1970 * 1000)],
            as: [Recipient].self)
    }

    /// One customer a campaign would reach.
    public struct Recipient: Decodable, Sendable {
        public let client: JSONValue
        public let contact: String
        public let stats: Stats

        /// Spelled out because the memberwise one a struct gets for free is
        /// internal, and a test in the app module builds a recipient by hand
        /// to prove a refusal happens before anything is posted.
        public init(client: JSONValue, contact: String, stats: Stats) {
            self.client = client
            self.contact = contact
            self.stats = stats
        }

        public struct Stats: Decodable, Sendable {
            public let completedCount: Int
            public let totalSpend: Double
            public let lastOrderDate: String

            public init(completedCount: Int, totalSpend: Double, lastOrderDate: String) {
                self.completedCount = completedCount
                self.totalSpend = totalSpend
                self.lastOrderDate = lastOrderDate
            }
        }
    }

    /// One message, with its merge fields filled in for one recipient.
    ///
    /// The MONEY is formatted on this side and handed in, because how a shop
    /// writes an amount is a property of the shop — its currency, its digits —
    /// and the rule holds no formatter.
    ///
    /// `html`: the result goes into an HTML email, so the filled-in VALUES are
    /// escaped (a customer's name is data). Off for anything shown or sent as
    /// plain text, where `&amp;` would be printed as written.
    public func fillCampaignTemplate(_ body: String, recipient: JSONValue,
                                     spend: String, settings: JSONValue,
                                     html: Bool = false) throws -> String {
        try runtime.call2("""
            (function (body, recipient, spend, settings, html) {
              return globalThis.KhaytCampaigns.fillTemplate(
                body, recipient, function () { return spend; }, settings, { html: html });
            })(ARG0, ARG1, ARG2, ARG3, ARG4)
            """,
            [.string(body), recipient, .string(spend), settings, .bool(html)], as: String.self)
    }

    /// Whether a category has gone past its monthly budget, AFTER the expense
    /// is in the list handed here. Nil when it has not, or has no budget.
    public func overBudget(_ expenses: [JSONValue], category: String, month: String,
                           budgets: [String: JSONValue]) throws -> Overspend? {
        try runtime.call2("KhaytExpenseBook.overBudget(ARG0, ARG1, ARG2, ARG3)",
                          [.array(expenses), .string(category), .string(month), .object(budgets)],
                          as: Overspend?.self)
    }

    /// Budget against actual, one row per category that has a budget.
    public func budgetProgress(_ byCategory: [String: Double],
                               budgets: [String: JSONValue]) throws -> [BudgetRow] {
        try runtime.call2("KhaytExpenseBook.budgetProgress(ARG0, ARG1)",
                          [.object(byCategory.mapValues(JSONValue.number)), .object(budgets)],
                          as: [BudgetRow].self)
    }

    // MARK: - Money, stock and settings the desktop already had

    /// The recurring expenses due on or before `today`: `KhaytExpenseBook.due`.
    public func expensesDue(_ expenses: [JSONValue], today: String) throws -> [JSONValue] {
        try runtime.call2("KhaytExpenseBook.due(ARG0, ARG1)",
                          [.array(expenses), .string(today)], as: [JSONValue].self)
    }

    /// A recurring expense answered: Add files this cycle's copy and moves the
    /// schedule on, Skip only moves it on (`KhaytExpenseBook.comeRound`). The
    /// whole list back, or nil when `id` is no longer due — answered already.
    public func expenseComeRound(_ expenses: [JSONValue], id: String, add: Bool,
                                 newId: String, today: String) throws -> [JSONValue]? {
        try runtime.call2("KhaytExpenseBook.comeRound(ARG0, ARG1, {add: ARG2, id: ARG3, today: ARG4})",
                          [.array(expenses), .string(id), .bool(add), .string(newId), .string(today)],
                          as: [JSONValue]?.self)
    }

    /// Grams put on or taken off a spool by hand, with the reason
    /// (`KhaytSpoolEdit.adjustStock`): the spool with its `adjustments` row,
    /// or `refused`.
    public func adjustStock(_ spool: JSONValue, input: [String: JSONValue],
                            id: String, today: String) throws -> SpoolWritten {
        try runtime.call2("KhaytSpoolEdit.adjustStock(ARG0, ARG1, {id: ARG2, today: ARG3})",
                          [spool, .object(input), .string(id), .string(today)], as: SpoolWritten.self)
    }

    /// Stock moved between locations, the whole spool or a split of it.
    public struct Transferred: Decodable, Sendable {
        public let spools: [JSONValue]?
        public let refused: String?
    }

    /// `KhaytSpoolEdit.transferStock`. `dest` empty is Unassigned.
    public func transferStock(_ spool: JSONValue, dest: String, qty: Double,
                              newId: String) throws -> Transferred {
        try runtime.call2("KhaytSpoolEdit.transferStock(ARG0, {dest: ARG1, qty: ARG2}, {newId: ARG3})",
                          [spool, .string(dest), .number(qty), .string(newId)], as: Transferred.self)
    }

    /// The invoice counter set by its own section (`KhaytSettingsEdit.invoiceNumbering`).
    public func invoiceNumbering(_ settings: [String: JSONValue], form: [String: JSONValue],
                                 year: Int) throws -> [String: JSONValue] {
        try runtime.call2("KhaytSettingsEdit.invoiceNumbering(ARG0, ARG1, {year: ARG2})",
                          [.object(settings), .object(form), .number(Double(year))],
                          as: [String: JSONValue].self)
    }

    /// The numbers missing from the book's invoice sequence.
    public func invoiceNumberGaps(_ orders: [JSONValue]) throws -> [Int] {
        try runtime.call2("KhaytSettingsEdit.invoiceNumberGaps(ARG0)", [.array(orders)], as: [Int].self)
    }

    /// The exchange-rate table edited (`KhaytSettingsEdit.exchangeRates`).
    /// `fetchedAt` marks it refreshed from the live feed.
    public func exchangeRates(_ settings: [String: JSONValue], edits: [String: JSONValue],
                              base: String, fetchedAt: String?) throws -> [String: JSONValue] {
        try runtime.call2("KhaytSettingsEdit.exchangeRates(ARG0, ARG1, {base: ARG2, fetchedAt: ARG3})",
                          [.object(settings), .object(edits), .string(base), fetchedAt.map(JSONValue.string) ?? .null],
                          as: [String: JSONValue].self)
    }

    /// A live rate feed's answer, as the book stores rates.
    public struct FeedRates: Decodable, Sendable {
        public let rates: [String: Double]?
        public let updatedAt: String?
        public let error: String?
    }

    /// `KhaytSettingsEdit.ratesFromFeed` — inverted to base units per one
    /// foreign unit, limited to `known`.
    public func ratesFromFeed(_ body: JSONValue, base: String,
                              known: [String: JSONValue]) throws -> FeedRates {
        try runtime.call2("KhaytSettingsEdit.ratesFromFeed(ARG0, ARG1, ARG2)",
                          [body, .string(base), .object(known)], as: FeedRates.self)
    }

    /// The loyalty tiers as the editor saves them (`KhaytLoyalty.cleanTiers`).
    public func cleanLoyaltyTiers(_ rows: [JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytLoyalty.cleanTiers(ARG0)", [.array(rows)], as: [JSONValue].self)
    }

    /// One job's failures, added up.
    public struct WasteOrder: Decodable, Sendable, Hashable, Identifiable {
        public let orderId: String
        public let cost: Double
        public let count: Int
        public var id: String { orderId }
    }

    /// The jobs whose failures cost the most (`KhaytWasteEntry.topOrders`).
    public func wasteTopOrders(_ wasteLog: [JSONValue], limit: Int) throws -> [WasteOrder] {
        try runtime.call2("KhaytWasteEntry.topOrders(ARG0, ARG1)",
                          [.array(wasteLog), .number(Double(limit))], as: [WasteOrder].self)
    }

    /// Waste as a share of revenue, and how worried to be.
    public struct WasteShare: Decodable, Sendable, Equatable {
        public let pct: Double
        /// `ok` | `warn` | `bad`
        public let tone: String
    }

    /// `KhaytWasteEntry.shareOfRevenue`; nil when there is no revenue.
    public func wasteShare(cost: Double, revenue: Double) throws -> WasteShare? {
        try runtime.call2("KhaytWasteEntry.shareOfRevenue(ARG0, ARG1)",
                          [.number(cost), .number(revenue)], as: WasteShare?.self)
    }

    /// The shop's TRADE revenue over a span (`KhaytKpiRows.tradeRevenue`):
    /// finished, not voided, not Not business, net of tax. What the goal bar
    /// and the waste share are measured against, in both apps. `from`/`to`
    /// inclusive `YYYY-MM-DD`, empty for no bound.
    public func tradeRevenue(orders: [JSONValue], settings: [String: JSONValue],
                             clients: [JSONValue], currencies: [String: JSONValue],
                             from: String, to: String) throws -> Double {
        try runtime.call2("KhaytKpiRows.tradeRevenue({orders: ARG0, settings: ARG1, clients: ARG2, known: ARG3, from: ARG4, to: ARG5})",
                          [.array(orders), .object(ruleSettings(settings)), .array(clients), .object(currencies),
                           .string(from), .string(to)], as: Double.self)
    }

    /// How the month is going against its goal (`KhaytKpiRows.goalPace`).
    public struct GoalPace: Decodable, Sendable, Equatable {
        public let revenue: Double
        public let goal: Double
        public let pct: Double
        public let reached: Bool
        /// The month-end pace; nil on the month's last day or before anything is earned.
        public let forecast: Double?
        /// The change from last month, in percent; nil when last month earned nothing.
        public let deltaPct: Double?
    }

    public func goalPace(revenue: Double, previous: Double, goal: Double,
                         day: Int, days: Int) throws -> GoalPace {
        try runtime.call2("KhaytKpiRows.goalPace({revenue: ARG0, previous: ARG1, goal: ARG2, day: ARG3, days: ARG4})",
                          [.number(revenue), .number(previous), .number(goal),
                           .number(Double(day)), .number(Double(days))], as: GoalPace.self)
    }

    /// A failed print written down by hand.
    ///
    /// `inventory` COMES BACK CHANGED when the entry deducts: the grams come
    /// off the spool it names, and the entry records which spool, so deleting
    /// it can put them back. Write both, or the shelf and the log disagree.
    ///
    /// With `order` and `costing` (`{ machine, preset, settings, actualHours,
    /// progress, energy }` — `settings` for the shop's tariff) the row also carries the failed print's machine time and
    /// electricity beside its filament (`lib/failed-print-cost.js`). `cost`
    /// is never changed by that: it stays the material figure the P&L reads.
    ///
    /// A failure on a JOB that deducts goes through `forOrder`, as the other
    /// app's does: the grams come off the spools that job was printing from,
    /// the entry records exactly what came off each (`drawn`) and the spool
    /// history lines carry the lot, so a recall finds it and deleting it puts
    /// back what was taken. `newEntry` took the first spool of the material,
    /// whatever the job was on. What the sheet asks that `forOrder` does not
    /// write (reason, printer, the typed cost) is kept on the entry.
    /// `settings` and `machines` are what `forOrder` reads to pick the spools.
    public func newWasteEntry(_ input: [String: JSONValue], id: String, today: String,
                              inventory: [JSONValue], order: JSONValue? = nil,
                              costing: JSONValue? = nil,
                              settings: [String: JSONValue] = [:],
                              machines: [JSONValue] = [],
                              reclaimsTax: Bool = false) throws -> WasteWritten {
        try runtime.call2(
            "(function(){var inv = ARG3, i = ARG0, o = ARG4, out;"
          + " if (o && i.deduct) {"
          + "   out = KhaytWasteEntry.forOrder(o, i, {id: ARG1, today: ARG2, inventory: inv,"
          + "     settings: ARG6, machines: ARG7, reclaimsTax: ARG8});"
          // A job with no spool assigned to any part has nothing for
          // `forOrder` to draw from; the first spool of the material is
          // still a better answer than taking nothing off the shelf.
          + "   if (out.entry && !(out.deducted > 0) && +i.weight > 0) out = KhaytWasteEntry.newEntry(i, {id: ARG1, today: ARG2, inventory: inv});"
          + "   else if (out.entry) {"
          + "     out.entry.reason = String(i.reason == null ? '' : i.reason).trim();"
          + "     var mid = String(i.machineId == null ? '' : i.machineId).trim();"
          + "     out.entry.machineId = mid || o.machineId || null;"
          + "     var typed = parseFloat(i.cost);"
          + "     if (isFinite(typed) && typed > 0) out.entry.cost = typed;"
          + "   }"
          + " } else out = KhaytWasteEntry.newEntry(i, {id: ARG1, today: ARG2, inventory: inv});"
          + " if (out.entry && o && ARG5) KhaytFailedPrintCost.attach(out.entry, o, ARG5,"
          + "   { machine: ARG5.machine || null, preset: ARG5.preset || null, settings: ARG5.settings || null });"
          + " return {entry: out.entry, refused: out.refused, inventory: inv};})()",
            [.object(input), .string(id), .string(today), .array(inventory),
             order ?? .null, costing ?? .null, .object(settings), .array(machines),
             .bool(reclaimsTax)], as: WasteWritten.self)
    }

    /// What wasted grams of a material cost, from the spool they came off.
    public func wasteCost(material: String, grams: Double, inventory: [JSONValue],
                          reclaimsTax: Bool) throws -> Double {
        try runtime.call2("KhaytWasteEntry.costOf(ARG0, ARG1, ARG2, ARG3)",
                          [.string(material), .number(grams), .array(inventory),
                           .bool(reclaimsTax)], as: Double.self)
    }

    /// Take an entry out of the log and put its grams back on its spool.
    /// Both collections come back changed.
    public func removeWasteEntry(_ wasteLog: [JSONValue], id: String,
                                 inventory: [JSONValue]) throws -> WasteRemoved {
        try runtime.call2(
            "(function(){var log = ARG0, inv = ARG2;"
          + " var gone = KhaytWasteEntry.removeEntry(log, ARG1, {inventory: inv});"
          + " return {removed: !!gone, wasteLog: log, inventory: inv};})()",
            [.array(wasteLog), .string(id), .array(inventory)], as: WasteRemoved.self)
    }

    /// The shop's quarters — or months: what it earned, what it spent, what
    /// it kept, and the margin on it.
    public func pnlByPeriod(orders: [JSONValue], expenses: [JSONValue],
                            settings: [String: JSONValue], clients: [JSONValue],
                            currencies: [String: JSONValue], now: Date,
                            granularity: String = "quarter",
                            wasteLog: [JSONValue] = [],
                            inventory: [JSONValue] = [],
                            machines: [JSONValue] = [],
                            recentMonthlyHours: [String: Double] = [:],
                            timeEntries: [JSONValue] = []) throws -> [PnlPeriod] {
        // `wasteLog` is the book's failed-print log: the rule charges each
        // entry's `cost` to its period as a WASTE line, and net takes it off.
        // `machines` is what the DEPRECIATION line is worked out from — the
        // one place a machine's wear enters the P&L (lib/depreciation.js). A
        // machine with no depreciation set adds nothing. `timeEntries` is the
        // LABOUR line — the hours the shop's people logged, at their rate, in
        // the period they were worked (lib/pnl-report.js LABOUR).
        try runtime.call2(
            "KhaytPnl.pnlByPeriod(ARG0, ARG1, {settings: ARG2, clients: ARG3, currencies: ARG4, now: new Date(ARG5), granularity: ARG6, wasteLog: ARG7, inventory: ARG8, machines: ARG9, recentMonthlyHours: ARG10, timeEntries: ARG11})",
            [.array(orders), .array(expenses), .object(settings), .array(clients),
             .object(currencies), .number(now.timeIntervalSince1970 * 1000), .string(granularity),
             .array(wasteLog), .array(inventory), .array(machines),
             .object(recentMonthlyHours.mapValues { .number($0) }), .array(timeEntries)],
            as: [PnlPeriod].self)
    }

    /// The P&L over the span the shop chose, and the VAT owed for it.
    ///
    /// ONE call, so the summary sums exactly the rows the table draws:
    /// `lib/vat-summary.js` adds up `pnlByPeriod`'s own `vatCollected` and
    /// `vatReclaimable` rather than working the tax out a second time.
    public func pnlStatement(_ input: PnlInputs) throws -> PnlStatement {
        try runtime.call2(
            "(function(){var rows = KhaytPnl.pnlByPeriod(ARG0, ARG1, \(PnlInputs.context));"
          + " return {rows: rows, vat: KhaytVatSummary.summarize(rows, {settings: ARG2, expenses: ARG1, range: ARG12})};})()",
            input.arguments, as: PnlStatement.self)
    }

    /// A VAT return period the shop can mark filed: `lib/vat-periods.js`
    /// `filingPeriods`. `period` is the key the mark is written under.
    public struct VatFilingPeriod: Decodable, Sendable, Equatable, Identifiable {
        public let period: String
        public let from: String
        public let to: String
        public let filed: Bool
        /// The marked period this one is filed AS PART OF (a month inside a
        /// filed quarter) — it cannot be switched on its own. Empty or nil
        /// otherwise; nil from an older bundle.
        public let partOf: String?
        /// Un-filed with its snapshot kept: filing again can restore it.
        public let archived: Bool?
        public var id: String { period }
    }

    /// The return periods in `from`…`to` (or the last eight, for no span)
    /// that have ENDED by `today`, newest first, each with whether it is
    /// marked filed. In the shop's own frequency (`vatFilingFrequency`).
    public func vatFilingPeriods(settings: [String: JSONValue], from: String?, to: String?,
                                 today: String) throws -> [VatFilingPeriod] {
        try runtime.call2(
            "KhaytVatPeriods.filingPeriods(ARG0, {from: ARG1, to: ARG2, today: ARG3})",
            [.object(settings), .string(from ?? ""), .string(to ?? ""), .string(today)],
            as: [VatFilingPeriod].self)
    }

    /// The marked period `period` overlaps, or "" — `lib/vat-periods.js`
    /// `overlapOf`. Such a period cannot be marked, and the screen says why.
    public func vatFiledOverlap(settings: [String: JSONValue], period: String) throws -> String {
        try runtime.call2("KhaytVatPeriods.overlapOf(ARG0, ARG1)", [.object(settings), .string(period)],
                          as: String.self)
    }

    /// The latest period marked filed after `period`, or "" — `lib/vat-periods.js`
    /// `laterFiledOf`. While there is one, `period` cannot be un-filed.
    public func vatFiledLater(settings: [String: JSONValue], period: String) throws -> String {
        try runtime.call2("KhaytVatPeriods.laterFiledOf(ARG0, ARG1)", [.object(settings), .string(period)],
                          as: String.self)
    }

    /// The settings with `period` marked FILED — with the SNAPSHOT of what the
    /// period holds, job by job, taken from `orders` (the book's jobs as they
    /// are on disk) with the same `clients` and `currencies` the P&L is asked
    /// with, so the snapshot is exactly the figures on screen
    /// (`lib/vat-periods.js` `markFiled`; a period un-filed before gets its
    /// archived snapshot back) — or, `filed: false`, with the mark taken off
    /// and its snapshot archived in `vatUnfiledPeriods`.
    public func vatMarkFiled(_ settings: [String: JSONValue], period: String, filed: Bool,
                             fresh: Bool = false,
                             orders: [JSONValue], clients: [JSONValue] = [],
                             currencies: [String: JSONValue] = [:], now: Date) throws -> [String: JSONValue] {
        try runtime.call2(
            "ARG4 ? KhaytVatPeriods.markFiled(ARG0, ARG1, ARG2, new Date(ARG3), {clients: ARG5, currencies: ARG6}, {fresh: ARG7})"
          + " : KhaytVatPeriods.unmarkFiled(ARG0, ARG1)",
            [.object(settings), .string(period), .array(orders),
             .number(now.timeIntervalSince1970 * 1000), .bool(filed),
             .array(clients), .object(currencies), .bool(fresh)],
            as: [String: JSONValue].self)
    }

    /// The same statement as files: a CSV and the HTML a PDF is printed from
    /// (`lib/pnl-report.js` `periodsToCsv` / `periodsToHtml`). `labels` are
    /// the shop's words, keyed like `STATEMENT_LABELS`; `periodLabel` is the
    /// chosen period's name.
    public func pnlDocuments(_ input: PnlInputs, labels: [String: String], periodLabel: String,
                             currency: String, rightToLeft: Bool, language: String,
                             shopName: String) throws -> PnlDocuments {
        try runtime.call2(
            "(function(){var rows = KhaytPnl.pnlByPeriod(ARG0, ARG1, \(PnlInputs.context));"
          + " var vat = KhaytVatSummary.summarize(rows, {settings: ARG2, expenses: ARG1, range: ARG12});"
          + " var o = {labels: ARG13, periodLabel: ARG14, currency: ARG15, from: ARG12 && ARG12.from,"
          + " to: ARG12 && ARG12.to, dir: ARG16 ? 'rtl' : 'ltr', lang: ARG17, shopName: ARG18};"
          + " return {csv: KhaytPnl.periodsToCsv(rows, vat, o), html: KhaytPnl.periodsToHtml(rows, vat, o)};})()",
            input.arguments + [.object(labels.mapValues { .string($0) }), .string(periodLabel),
                               .string(currency), .bool(rightToLeft), .string(language), .string(shopName)],
            as: PnlDocuments.self)
    }

    /// What one site shows: `lib/site-filter.js`, the desktop's board and
    /// stock filter. Asked once per change of book or filter, as ids, because
    /// the screens filter synchronously and the rule — which site a job is
    /// at, what an unplaced job or a deleted site means — is not this file's.
    public func siteScope(orders: [JSONValue], machines: [JSONValue], inventory: [JSONValue],
                          locations: [JSONValue], active: String?) throws -> SiteScope {
        try runtime.call2(
            "KhaytSiteFilter.scope({orders: ARG0, machines: ARG1, inventory: ARG2, locations: ARG3}, ARG4)",
            [.array(orders), .array(machines), .array(inventory), .array(locations),
             active.map(JSONValue.string) ?? .null],
            as: SiteScope.self)
    }

    public struct SiteScope: Decodable, Sendable, Equatable {
        /// The site really filtered to: nil when none is chosen, or the chosen
        /// one is no longer in the book.
        public let active: String?
        public let name: String
        public let orderIds: [String]
        public let machineIds: [String]
        public let spoolIds: [String]
        public let total: Total
        public struct Total: Decodable, Sendable, Equatable {
            public let orders: Int
            public let machines: Int
            public let spools: Int
        }
    }

    /// The shop's P&L split by site: `lib/location-pl.js`, which sorts the book
    /// into one pile per location and runs `pnlByPeriod` on each, so the sites
    /// add up to the shop. Handed rows already narrowed to the chosen period —
    /// the module takes a range only as a callback, which cannot cross from
    /// here. Fixed overhead is the shop's and is in no row.
    public func locationPl(orders: [JSONValue], expenses: [JSONValue], wasteLog: [JSONValue],
                           machines: [JSONValue], locations: [JSONValue],
                           settings: [String: JSONValue], clients: [JSONValue],
                           currencies: [String: JSONValue], inventory: [JSONValue],
                           now: Date, recentMonthlyHours: [String: Double] = [:],
                           timeEntries: [JSONValue] = [], jobs: [JSONValue] = [],
                           range: (from: String, to: String)? = nil) throws -> LocationPl {
        // `timeEntries` already narrowed to the period, like the rest; `jobs`
        // is the WHOLE book, because labour is dated by when it was worked and
        // its job can sit outside the period the orders were narrowed to.
        // `range` is what each machine's depreciation is charged over — the
        // machine P&L's, so the two cards agree; none is everything to date.
        let span: JSONValue = range.map {
            .object(["from": .string($0.from), "to": .string($0.to)])
        } ?? .null
        return try runtime.call2(
            "KhaytLocationPl.locationPl({orders: ARG0, expenses: ARG1, wasteLog: ARG2, machines: ARG3, locations: ARG4, settings: ARG5, clients: ARG6, currencies: ARG7, inventory: ARG8, now: new Date(ARG9), recentMonthlyHours: ARG10, timeEntries: ARG11, jobs: ARG12, range: ARG13})",
            [.array(orders), .array(expenses), .array(wasteLog), .array(machines), .array(locations),
             .object(settings), .array(clients), .object(currencies), .array(inventory),
             .number(now.timeIntervalSince1970 * 1000),
             .object(recentMonthlyHours.mapValues { .number($0) }),
             .array(timeEntries), .array(jobs), span],
            as: LocationPl.self)
    }

    public struct LocationPl: Decodable, Sendable, Hashable {
        /// One row per location in the book, then the unassigned row when
        /// anything is unassigned. A site that sold nothing is a row of zeros.
        public let rows: [Row]
        /// False when the book has no locations, and there is nothing to draw.
        public let located: Bool

        public struct Row: Decodable, Sendable, Hashable, Identifiable {
            /// Empty for the unassigned row.
            public let locationId: String
            public let orders: Int
            public let revenue: Double
            public let cogs: Double
            public let expenses: Double
            public let waste: Double
            public let depreciation: Double
            /// Logged labour on the site's jobs. Hours logged against no job
            /// are the shop's and land on the unassigned row. Optional: an
            /// older bundle has no such field.
            public let labour: Double?
            /// cogs + expenses + waste + depreciation + labour.
            public let costs: Double
            public let net: Double
            /// Nil where nothing was billed — not a 0% that reads as "broke even".
            public let marginPct: Double?
            public var id: String { locationId }
        }
    }

    // MARK: - The staff

    /// The rules `lib/operators.js` takes as callbacks, the ones the desktop
    /// hands it: what finished, what is the shop's trade, which actual a
    /// printer measured, and what an order earned (`order-money`).
    private static let operatorDeps = """
        {
          isFinished: function (o) { return globalThis.KhaytOrderStatus.isFinished(o); },
          countsForBusiness: function (o) {
            return globalThis.KhaytBusinessScope
              ? globalThis.KhaytBusinessScope.countsForBusiness(o) : (o && o.nonBusiness !== true);
          },
          timeWasMeasured: function (o) { return globalThis.KhaytMachineAccuracy.timeWasMeasured(o); },
          revenueOf: function (o) {
            var n = Number(globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx));
            return isFinite(n) ? n : 0;
          }
        }
        """

    /// Per operator: jobs finished, waste on their jobs, and how close their
    /// measured prints came to the estimate. `lib/operators.js` `performance`.
    /// The whole book: an operator's record is a record.
    public func operatorPerformance(operators: [JSONValue], orders: [JSONValue],
                                    wasteLog: [JSONValue], settings: [String: JSONValue],
                                    clients: [JSONValue]) throws -> OperatorPerformance {
        try runtime.call2("""
            (function () {
              var ctx = { settings: ARG3, clients: ARG4 };
              return globalThis.KhaytOperators.performance(
                { operators: ARG0, orders: ARG1, wasteLog: ARG2 }, \(Self.operatorDeps));
            })()
            """,
            [.array(operators), .array(orders), .array(wasteLog), .object(settings), .array(clients)],
            as: OperatorPerformance.self)
    }

    public struct OperatorPerformance: Decodable, Sendable, Hashable {
        /// False when the book has no operators, and there is nothing to draw.
        public let hasOperators: Bool
        public let rows: [Row]

        public struct Row: Decodable, Sendable, Hashable, Identifiable {
            public let operatorId: String
            /// Empty for an operator no longer on the list (`known` false).
            public let name: String
            public let role: String
            public let active: Bool
            public let known: Bool
            public let jobs: Int
            public let wasteEntries: Int
            public let wasteGrams: Double
            public let wasteCost: Double
            /// Nil when no job of theirs had a printer-measured time.
            public let accuracyPct: Double?
            /// How many jobs the accuracy is over.
            public let scored: Int
            public var id: String { operatorId }
        }
    }

    /// The hours the staff logged, what they cost, and what the work they were
    /// on earned. `lib/operators.js` `timeTracking`.
    public func operatorTime(timeEntries: [JSONValue], orders: [JSONValue], operators: [JSONValue],
                             settings: [String: JSONValue], clients: [JSONValue]) throws -> OperatorTime {
        try runtime.call2("""
            (function () {
              var ctx = { settings: ARG3, clients: ARG4 };
              return globalThis.KhaytOperators.timeTracking(
                { timeEntries: ARG0, orders: ARG1, operators: ARG2 }, \(Self.operatorDeps));
            })()
            """,
            [.array(timeEntries), .array(orders), .array(operators), .object(settings), .array(clients)],
            as: OperatorTime.self)
    }

    public struct OperatorTime: Decodable, Sendable, Hashable {
        public let entries: Int
        public let totals: Totals
        public let operators: [Row]
        public let topOrders: [TopOrder]

        public struct Totals: Decodable, Sendable, Hashable {
            public let hours: Double
            public let cost: Double
            public let orders: Int
            public let avgHoursPerOrder: Double?
        }

        public struct Row: Decodable, Sendable, Hashable, Identifiable {
            public let operatorId: String
            /// The current name; the name frozen on the entries for somebody no
            /// longer on the list.
            public let name: String
            public let known: Bool
            public let active: Bool
            public let hours: Double
            public let cost: Double
            public let orders: Int
            public let avgHoursPerOrder: Double?
            /// This person's share, by hours, of what the finished jobs they
            /// worked on earned.
            public let revenue: Double
            public let earningHours: Double
            public let revenuePerHour: Double?
            public var id: String { operatorId }
        }

        public struct TopOrder: Decodable, Sendable, Hashable, Identifiable {
            public let orderId: String
            public let project: String
            public let hours: Double
            public let operators: [String]
            public var id: String { orderId }
        }
    }

    /// `lib/operators.js` `remove` — removed, or made inactive when their name
    /// is on work. The Mac's own write mirrors it; `OperatorsTests` holds the
    /// two together.
    public func removeOperator(book: [String: JSONValue], id: String) throws -> OperatorRemoval {
        try runtime.call2("globalThis.KhaytOperators.remove(ARG0, ARG1)",
                          [.object(book), .string(id)], as: OperatorRemoval.self)
    }

    public struct OperatorRemoval: Decodable, Sendable {
        public let operators: [JSONValue]
        public let outcome: String
    }

    // MARK: - The shelf

    /// A new spool, as the shelf records it. `refused` is `material` when it
    /// has none — a spool no job can be matched to.
    /// What a Spoolman import would do to this shelf — `lib/spoolman-import.js`.
    public struct SpoolmanPlan: Decodable, Sendable {
        public struct Skipped: Decodable, Sendable, Equatable {
            public let archived: Int
            public let already: Int
            public let unnamed: Int
        }
        public let add: [JSONValue]
        public let skipped: Skipped
    }

    /// `ids` are handed out in order, one per spool added; pass at least as
    /// many as there are Spoolman spools.
    public func spoolmanPlan(spools: [JSONValue], inventory: JSONValue, ids: [String],
                             today: String) throws -> SpoolmanPlan {
        try runtime.call2("""
            (function (ids) { var i = 0;
              return KhaytSpoolmanImport.plan(ARG0, ARG1, { today: ARG3, mintId: function () { return ids[i++]; } });
            })(ARG2)
            """, [.array(spools), inventory, .array(ids.map(JSONValue.string)), .string(today)],
            as: SpoolmanPlan.self)
    }

    public func spoolmanListPath(offset: Int, limit: Int) throws -> String {
        try runtime.call2("KhaytSpoolmanImport.listPath(ARG0, ARG1)", [.number(Double(offset)), .number(Double(limit))],
                          as: String.self)
    }

    public func newSpool(_ input: [String: JSONValue], id: String, today: String) throws -> SpoolWritten {
        try runtime.call2("KhaytSpoolEdit.newSpool(ARG0, {id: ARG1, today: ARG2})",
                          [.object(input), .string(id), .string(today)], as: SpoolWritten.self)
    }

    /// Correct a spool.
    ///
    /// BOTH COME BACK CHANGED. The spool is corrected, and the shop's colour
    /// library — a setting — learns any colour variant that was named. Write
    /// them together, or the next editor offers a list that has forgotten what
    /// was just typed.
    public func editSpool(_ spool: JSONValue, input: [String: JSONValue],
                          settings: [String: JSONValue], today: String) throws -> SpoolEdited {
        try runtime.call2(
            "(function(){var s = ARG0, set = ARG2;"
          + " var out = KhaytSpoolEdit.applyEdit(s, ARG1, {today: ARG3, settings: set});"
          + " return {spool: s, settings: set, refused: out.refused, colourAdded: out.colourAdded};})()",
            [spool, .object(input), .object(settings), .string(today)], as: SpoolEdited.self)
    }

    /// The colour variants a shop has named for a material.
    public func spoolColours(settings: [String: JSONValue], material: String) throws -> [String] {
        try runtime.call2("KhaytSpoolEdit.coloursFor(ARG0, ARG1)",
                          [.object(settings), .string(material)], as: [String].self)
    }

    // MARK: - The other shelf

    /// A new consumable — glue, IPA, mailing bags, brass nozzles.
    public func newConsumable(_ input: [String: JSONValue], id: String) throws -> ConsumableWritten {
        try runtime.call2("KhaytConsumableEdit.newConsumable(ARG0, {id: ARG1})",
                          [.object(input), .string(id)], as: ConsumableWritten.self)
    }

    /// Correct one.
    ///
    /// `applyEdit` mutates the record it is given and returns only the verdict,
    /// so the record is handed back out of the same expression — the same shape
    /// `editSpool` uses, and for the same reason: a record built afresh here
    /// would drop every field neither this app nor the rule knows about.
    public func editConsumable(_ consumable: JSONValue,
                               input: [String: JSONValue]) throws -> ConsumableEdited {
        try runtime.call2(
            "(function(){var c = ARG0;"
          + " var out = KhaytConsumableEdit.applyEdit(c, ARG1);"
          + " return {consumable: c, refused: out.refused};})()",
            [consumable, .object(input)], as: ConsumableEdited.self)
    }

    /// The shelves these consumables are on, each with its count.
    ///
    /// The uncategorised bucket comes back keyed and LABELLED with the rule's
    /// own sentinel, which is a NUL-prefixed string. Never draw that label —
    /// ask `consumableUncategorised` and say a word instead.
    public func consumableCategories(_ items: [JSONValue]) throws -> [ConsumableCategory] {
        try runtime.call2("KhaytConsumableCategories.categories(ARG0)",
                          [.array(items)], as: [ConsumableCategory].self)
    }

    /// The sentinel standing for "no category of its own".
    public func consumableUncategorised() throws -> String {
        try runtime.call2("KhaytConsumableCategories.UNCATEGORISED", [], as: String.self)
    }

    /// The items on one shelf. An empty selection means all of them.
    public func consumablesInCategory(_ items: [JSONValue],
                                      selected: String) throws -> [JSONValue] {
        try runtime.call2("KhaytConsumableCategories.filterByCategory(ARG0, ARG1)",
                          [.array(items), .string(selected)], as: [JSONValue].self)
    }

    /// The selection to actually use, given what is on the shelf NOW.
    ///
    /// Returns '' when the chosen category has nothing in it any more. Without
    /// this the shop empties a category and is left looking at an empty list
    /// under a heading still naming it, which reads as data loss.
    public func consumableSelection(_ items: [JSONValue], selected: String) throws -> String {
        try runtime.call2("KhaytConsumableCategories.resolveSelection(ARG0, ARG1)",
                          [.array(items), .string(selected)], as: String.self)
    }

    /// The categories this shop already uses, for the editor to offer.
    public func consumableSuggestions(_ items: [JSONValue]) throws -> [String] {
        try runtime.call2("KhaytConsumableCategories.suggestions(ARG0)",
                          [.array(items)], as: [String].self)
    }

    // MARK: - The machines

    /// A new machine: an id, a name, and the next colour along.
    public func newMachine(_ input: [String: JSONValue], id: String, count: Int) throws -> MachineWritten {
        try runtime.call2("KhaytMachineEdit.newMachine(ARG0, {id: ARG1, count: ARG2})",
                          [.object(input), .string(id), .number(Double(count))], as: MachineWritten.self)
    }

    /// Correct a machine — only the fields `input` carries.
    public func editMachine(_ machine: JSONValue, input: [String: JSONValue],
                            settings: [String: JSONValue]) throws -> MachineWritten {
        try runtime.call2(
            "(function(){var m = ARG0;"
          + " var out = KhaytMachineEdit.applyEdit(m, ARG1, {settings: ARG2});"
          + " return {machine: m, refused: out.refused};})()",
            [machine, .object(input), .object(settings)], as: MachineWritten.self)
    }

    /// What picking a printer model fills in: the bed, the colours, the power,
    /// and — the point of the catalogue knowing it — what the nozzle is made
    /// of, with the expected life that goes with it. A threshold the shop has
    /// already typed is never rewritten.
    public func applyPrinterModel(_ machine: JSONValue, catalogId: String,
                                  settings: [String: JSONValue]) throws -> MachineWritten {
        try runtime.call2(
            "(function(){var m = ARG0, entry = KhaytPrinterCatalog.get(ARG1);"
          + " if (!entry) return {machine: m, refused: 'unknown_model'};"
          + " KhaytMachineEdit.applySpecs(m, KhaytPrinterCatalog.toMachineSpecs(entry),"
          + "   KhaytPrinterCatalog.displayName(entry), {settings: ARG2});"
          + " return {machine: m};})()",
            [machine, .string(catalogId), .object(settings)], as: MachineWritten.self)
    }

    /// The nozzle fitments Khayt's wear model knows, with their own labels and
    /// what each is expected to last.
    ///
    /// Asked rather than listed in Swift. A hand-written list here said
    /// "steel" where the data says "stainless", so the sample shop's U1 —
    /// which is stainless — matched nothing and the picker came out blank.
    /// A material added to the wear data now appears here on its own.
    public func nozzleMaterials() throws -> [NozzleMaterial] {
        try runtime.call2(
            "Object.keys(KhaytNozzleWearData.NOZZLE_LIFE_G).map(function (k) {"
          + " var row = KhaytNozzleWearData.NOZZLE_LIFE_G[k];"
          + " return {key: k, label: row.label, grams: row.grams};})", [], as: [NozzleMaterial].self)
    }

    /// The printers Khayt knows, as a screen offers them.
    public func printerCatalog() throws -> [CatalogPrinter] {
        try runtime.call2(
            "KhaytPrinterCatalog.list().map(function (p) {"
          + " var s = KhaytPrinterCatalog.toMachineSpecs(p);"
          + " return {id: p.id, name: KhaytPrinterCatalog.displayName(p),"
          + "  vendor: p.vendor,"
          + "  specs: KhaytMachineEdit.specsLine(s, {chamber: ARG0}),"
          + "  powerDraw: s.powerDraw, nozzleDiameter: s.nozzleDiameter,"
          + "  nozzleMaterial: s.nozzle ? s.nozzle.material : null, tech: s.tech};})",
            [.string("chamber")], as: [CatalogPrinter].self)
    }

    /// What the shop's Telegram bot would say about this move, or nil when the
    /// shop has not asked for one — no bot configured, or not this move.
    /// What the shop's Telegram bot would say about this move, or nil when the
    /// shop has not asked for one — no bot configured, or not this move.
    ///
    /// Native since the port — `KhaytCore.TelegramBot`.
    public func telegramMessage(order: JSONValue, newStatus: String,
                                settings: [String: JSONValue],
                                currency: String) throws -> TelegramMessage? {
        // `fmtPrice` is the renderer's, moved here rather than approximated.
        // This message goes to a CUSTOMER, so "9.69 SAR" from one device and
        // "$ 9.69" from another is the shop speaking with two voices about the
        // same job — and a currency whose symbol sits in front was printed
        // behind by the old one-liner, for every shop not using riyals.
        let money = Currencies.all[currency] ?? Currencies.all["SAR"]
        let symbol = money?.symbol ?? currency
        let before = (money?.pos ?? "after") == "before"
        return TelegramBot.forStatus(order, newStatus: newStatus, settings: settings) { value in
            // `(Math.round((+n || 0) * 100) / 100).toFixed(2)`, exactly:
            // `|| 0` turns NaN into zero and leaves an infinity alone, and
            // `toFixed` spells an infinity out rather than printing "inf".
            let raw = JSSemantics.number(value)
            let n = JSSemantics.round((raw.isNaN ? 0 : raw) * 100) / 100
            let figure = n.isFinite ? String(format: "%.2f", n)
                                    : (n > 0 ? "Infinity" : "-Infinity")
            // U+202F, the narrow no-break space the other app uses: it keeps
            // the symbol against the figure across a line break.
            return before ? symbol + "\u{202F}" + figure : figure + "\u{202F}" + symbol
        }
    }

    /// The email a move owes a customer, or nil when it owes none.
    ///
    /// `lib/order-email.js`, which also decides whether there is one to send —
    /// the same function `outboundFor` asks, so what this app announces before
    /// a move and what it sends after it cannot drift apart.
    ///
    /// The three strings are what only a host knows: the shop's name and the
    /// customer's in the language the shop reads, and the stage in words.
    /// `Words` supplies the label, the same way the other app supplies `t()`.
    public func orderEmail(order: JSONValue, newStatus: String,
                           settings: [String: JSONValue], clients: [JSONValue],
                           shopName: String, clientName: String,
                           statusLabel: String) throws -> OrderEmail? {
        try runtime.call2("""
            KhaytOrderEmail.messageFor(ARG0, ARG1, {
              settings: ARG2, clients: ARG3,
              shopName: ARG4, clientName: ARG5, statusLabel: ARG6
            })
            """,
            [order, .string(newStatus), .object(settings), .array(clients),
             .string(shopName), .string(clientName), .string(statusLabel)],
            as: OrderEmail?.self)
    }

    // MARK: - WhatsApp updates to customers

    /// The update a job is due on WhatsApp — `lib/whatsapp-message.js`.
    ///
    /// `milestone` and `lang` are optional: nil means where the job is now and
    /// the customer's own language. `values` carries what only this app can
    /// format — `price`, `currency`, `due` — the same split `WaTemplate` makes.
    /// The text comes back even when the number is unusable, so the shop can
    /// still read and copy it; `ok` says whether WhatsApp can be opened.
    public func whatsAppUpdate(order: JSONValue, client: JSONValue?,
                               settings: [String: JSONValue], templates: [JSONValue],
                               milestone: String?, lang: String?, shopLang: String,
                               values: [String: String]) throws -> WhatsAppUpdate {
        try runtime.call2("""
            KhaytWhatsappMessage.buildUpdate({
              order: ARG0, client: ARG1, settings: ARG2, templates: ARG3,
              milestone: ARG4, lang: ARG5, shopLang: ARG6, values: ARG7
            })
            """,
            [order, client ?? .null, .object(settings), .array(templates),
             milestone.map(JSONValue.string) ?? .null, lang.map(JSONValue.string) ?? .null,
             .string(shopLang), .object(values.mapValues(JSONValue.string))],
            as: WhatsAppUpdate.self)
    }

    /// A number made ready for `wa.me`, and the link with this text in it —
    /// or why the number cannot be used. Asked again at the moment of sending,
    /// because the shop may have edited the message.
    public func whatsAppChat(phone: String, text: String) throws -> WhatsAppChat {
        try runtime.call2("KhaytWhatsappMessage.chatLink(ARG0, ARG1)",
                          [.string(phone), .string(text)], as: WhatsAppChat.self)
    }

    /// Which milestone a job is at, or nil when it owes the customer none.
    public func whatsAppMilestone(order: JSONValue) throws -> String? {
        try runtime.call2("KhaytWhatsappMessage.milestoneOf(ARG0)", [order], as: String?.self)
    }

    /// When this job's update for this milestone was last opened in WhatsApp.
    public func whatsAppSentAt(commLog: [JSONValue], orderId: String,
                               milestone: String) throws -> String? {
        try runtime.call2("KhaytWhatsappMessage.sentAt(ARG0, ARG1, ARG2)",
                          [.array(commLog), .string(orderId), .string(milestone)],
                          as: String?.self)
    }

    /// The line a sent update writes to the customer's log. `messageId` and
    /// `template` only for one sent through WhatsApp Business: the line then
    /// carries the id Meta's delivery reports name, and `status: "sent"`.
    public func whatsAppCommEntry(id: String, at: Date, text: String, orderId: String?,
                                  milestone: String?, lang: String?,
                                  messageId: String? = nil, template: String? = nil) throws -> JSONValue {
        try runtime.call2("""
            KhaytWhatsappMessage.commEntry({
              id: ARG0, at: ARG1, text: ARG2, orderId: ARG3, milestone: ARG4, lang: ARG5,
              messageId: ARG6, template: ARG7
            })
            """,
            [.string(id), .string(StoreWriter.iso(at)), .string(text),
             orderId.map(JSONValue.string) ?? .null, milestone.map(JSONValue.string) ?? .null,
             lang.map(JSONValue.string) ?? .null, messageId.map(JSONValue.string) ?? .null,
             template.map(JSONValue.string) ?? .null],
            as: JSONValue.self)
    }

    // MARK: - WhatsApp Business: sent for the shop

    /// Whether this change to a job is sent to its customer through the shop's
    /// WhatsApp Business account, and with what — `cloudMessage`. `before` is
    /// nil and `now` true for a send a person asked for from the job.
    public func whatsAppCloudMessage(before: JSONValue?, after: JSONValue,
                                     settings: [String: JSONValue], clients: [JSONValue],
                                     shopLang: String, values: [String: String],
                                     now: Bool = false) throws -> WhatsAppCloudMessage {
        try runtime.call2("""
            KhaytWhatsappMessage.cloudMessage(ARG0, ARG1, {
              settings: ARG2, clients: ARG3, shopLang: ARG4, values: ARG5, now: ARG6
            })
            """,
            [before ?? .null, after, .object(settings), .array(clients), .string(shopLang),
             .object(values.mapValues(JSONValue.string)), .bool(now)],
            as: WhatsAppCloudMessage.self)
    }

    /// Whether a `wouldSend` reason is one the shop should be told about —
    /// the customer agreed and cannot be reached.
    public func whatsAppIsUnreachable(_ reason: String) throws -> Bool {
        try runtime.call2("KhaytWhatsappMessage.isUnreachable(ARG0)", [.string(reason)], as: Bool.self)
    }

    /// The template request, built and checked by `lib/whatsapp-send.js`. The
    /// token is the OPENED one and goes only into the request's header.
    public func whatsAppCloudRequest(phoneNumberId: String, token: String,
                                     message: WhatsAppCloudMessage) throws -> WhatsAppCloudRequest {
        try runtime.call2("""
            KhaytWhatsappSend.buildRequest({
              phoneNumberId: ARG0, token: ARG1, to: ARG2,
              template: { name: ARG3, language: ARG4 }, params: ARG5
            })
            """,
            [.string(phoneNumberId), .string(token), .string(message.to),
             .string(message.template?.name ?? ""), .string(message.template?.language ?? ""),
             .array(message.params.map(JSONValue.string))],
            as: WhatsAppCloudRequest.self)
    }

    /// The request that checks a number id and token without writing to anyone.
    public func whatsAppCheckRequest(phoneNumberId: String, token: String) throws -> WhatsAppCloudRequest {
        try runtime.call2("KhaytWhatsappSend.buildCheckRequest({ phoneNumberId: ARG0, token: ARG1 })",
                          [.string(phoneNumberId), .string(token)], as: WhatsAppCloudRequest.self)
    }

    /// What Meta's answer to a send (`check` false) or a check meant.
    public func whatsAppCloudResult(status: Int, body: JSONValue, check: Bool = false) throws -> WhatsAppCloudResult {
        try runtime.call2(check ? "KhaytWhatsappSend.readCheck(ARG0, ARG1)"
                                : "KhaytWhatsappSend.readResponse(ARG0, ARG1)",
                          [.number(Double(status)), body], as: WhatsAppCloudResult.self)
    }

    /// The template parameter order and suggested names, for the settings help.
    public func whatsAppTemplateGuide() throws -> (params: [String: [String]], names: [String: String]) {
        let params = try runtime.call2("KhaytWhatsappMessage.TEMPLATE_PARAMS", [], as: [String: [String]].self)
        let names = try runtime.call2("KhaytWhatsappMessage.SUGGESTED_TEMPLATES", [], as: [String: String].self)
        return (params, names)
    }

    /// What a milestone says when the shop has not written its own — the
    /// starting text the template editor offers.
    public func whatsAppDefaultBody(milestone: String, lang: String) throws -> String {
        try runtime.call2("KhaytWhatsappMessage.defaultBody(ARG0, ARG1)",
                          [.string(milestone), .string(lang)], as: String.self)
    }

    /// The milestones, in the order a job passes them.
    public func whatsAppMilestones() throws -> [String] {
        try runtime.call2("KhaytWhatsappMessage.MILESTONES", [], as: [String].self)
    }

    /// The republish a move owes the customer's link, or nil when it owes none.
    ///
    /// `lib/portal-refresh.js`, which also answers whether there is one — the
    /// same function `outboundFor` asks, so what this app refuses before a move
    /// and what it sends after it cannot drift apart.
    ///
    /// `now` is passed because the portal trial is judged against it. The
    /// module treats a missing clock as "the link is live"; this app always has
    /// one, so it always gets the true answer.
    public func portalRefresh(order: JSONValue, settings: [String: JSONValue],
                              clients: [JSONValue], shopName: String,
                              shopAddress: String, stages: [String],
                              orders: [JSONValue], today: String,
                              now: Date) throws -> PortalRefresh? {
        // `orders` and `today` as the desktop passes them (renderer/
        // integrations.js): credits carried in from other jobs lower what is
        // asked, and a quote past its last day asks no deposit (#85).
        try runtime.call2("""
            KhaytPortalRefresh.requestFor(ARG0, {
              settings: ARG1, clients: ARG2,
              shopName: ARG3, shopAddress: ARG4, stages: ARG5, now: ARG6,
              orders: ARG7, today: ARG8
            })
            """,
            [order, .object(settings), .array(clients), .string(shopName),
             .string(shopAddress), .array(stages.map { .string($0) }),
             .number(now.timeIntervalSince1970 * 1000), .array(orders), .string(today)],
            as: PortalRefresh?.self)
    }

    /// The shop's cloud address, normalised — or the reason it is refused.
    ///
    /// `lib/cloud-client.js` puts every request through this before sending, so
    /// this app does too rather than concatenating a stored string into a URL.
    /// The address is a shop setting that supports self-hosting, it can arrive
    /// by sync from another machine, and a bearer token rides in the header.
    ///
    /// Returns the normalised origin+path. Throws with the sentence the other
    /// app would have shown.
    public func cloudBaseUrl(_ raw: String) throws -> String {
        try runtime.call2("""
            (function (a) {
              var base = KhaytBaseUrl.validateBaseUrl(a, {
                what: 'server address', secret: 'password',
              });
              return base;
            })(ARG0)
            """,
            [.string(raw)], as: String.self)
    }

    /// The path a portal republish is PUT to, under the shop's cloud base URL.
    ///
    /// Asked rather than spelled in Swift: it is the one part of this transport
    /// both apps must agree on exactly, and `lib/cloud-client.js` builds the
    /// same string for the other one.
    public func portalPath(shopId: String, pubToken: String) throws -> String {
        try runtime.call2("KhaytPortalRefresh.pathFor(ARG0, ARG1)",
                          [.string(shopId), .string(pubToken)], as: String.self)
    }

    // MARK: - The shop's side of the portal (`lib/portal-owner.js`)

    /// The owner routes: `list`, `item`, `messages`, `reply`.
    public func portalOwnerPath(_ route: String, shopId: String, pubToken: String = "") throws -> String {
        try runtime.call2("KhaytPortalOwner.paths[ARG0](ARG1, ARG2)",
                          [.string(route), .string(shopId), .string(pubToken)], as: String.self)
    }

    /// The page a customer is sent: `<cloud>/p/<token>`, or "" when either is missing.
    public func portalUrl(baseUrl: String, pubToken: String) throws -> String {
        try runtime.call2("KhaytPortalOwner.portalUrl(ARG0, ARG1)",
                          [.string(baseUrl), .string(pubToken)], as: String.self)
    }

    public struct PortalTrialGate: Decodable, Sendable, Equatable {
        public struct State: Decodable, Sendable, Equatable {
            public let state: String
            public let available: Bool
            public let daysLeft: Double?
            public let trialDays: Double?
        }
        public let allowed: Bool
        /// The timestamp to start the trial with, when publishing starts it.
        public let startAt: String?
        public let state: State?
    }

    /// May this shop publish now, and does publishing start the trial clock?
    public func portalTrialGate(cloud: [String: JSONValue], now: Date) throws -> PortalTrialGate {
        try runtime.call2("KhaytPortalOwner.trialGate(ARG0, ARG1)",
                          [.object(cloud), .number(now.timeIntervalSince1970 * 1000)],
                          as: PortalTrialGate.self)
    }

    public struct DepositForm: Decodable, Sendable, Equatable {
        public let ok: Bool
        public let error: String?
        public let cloudDeposit: Double?
        public let cloudPayUrl: String?
        public let lastPayUrl: String?
    }

    /// A quote's deposit and pay link, as typed: a positive amount or none,
    /// an http(s) link or none.
    public func portalDepositForm(deposit: String, payUrl: String) throws -> DepositForm {
        try runtime.call2("KhaytPortalOwner.depositForm(ARG0, ARG1)",
                          [.string(deposit), .string(payUrl)], as: DepositForm.self)
    }

    public struct PortalResponse: Decodable, Sendable, Equatable {
        public let found: Bool
        /// `none` | `approved` | `declined`
        public let response: String
        public let paid: Bool
        /// Move the job on: approved, and still a quote.
        public let advance: Bool
        public let note: String?
        /// A decline of an EARLIER version: the quote was re-published changed
        /// and the customer has not answered the new one (the cloud's
        /// `actionStale`). Optional so a rule from before it decodes.
        public let stale: Bool?

        public init(found: Bool, response: String, paid: Bool, advance: Bool, note: String?, stale: Bool?) {
            self.found = found; self.response = response; self.paid = paid
            self.advance = advance; self.note = note; self.stale = stale
        }
    }

    /// What the customer did with this link, from `GET /published`'s items.
    public func portalResponse(items: JSONValue, pubToken: String, order: JSONValue) throws -> PortalResponse {
        try runtime.call2("KhaytPortalOwner.responseFor(ARG0, ARG1, ARG2)",
                          [items, .string(pubToken), order], as: PortalResponse.self)
    }

    /// The "Check response" line as the shared rule words it
    /// (`lib/portal-owner.js responseLine`): a locale key, a tone, and whether
    /// "deposit paid" follows. The desktop draws the same answer from the
    /// same function, so the two apps cannot word one reply two ways.
    public struct PortalLine: Decodable, Sendable, Equatable {
        public let key: String
        /// `live` | `late` | `wait` | `muted`
        public let tone: String
        /// `✓` | `✗` | ``
        public let mark: String
        public let paidNote: Bool

        public init(key: String, tone: String, mark: String, paidNote: Bool) {
            self.key = key; self.tone = tone; self.mark = mark; self.paidNote = paidNote
        }
    }

    /// `advanced` is whether the job was moved on just now.
    public func portalResponseLine(_ said: PortalResponse, advanced: Bool) throws -> PortalLine {
        try runtime.call2("KhaytPortalOwner.responseLine(Object.assign({}, ARG0, { advanced: ARG1 }))",
                          [.object([
                              "response": .string(said.response), "paid": .bool(said.paid),
                              "stale": .bool(said.stale == true),
                          ]), .bool(advanced)], as: PortalLine.self)
    }

    /// A payment the customer made through the portal, and what recording it
    /// once did to the job (`lib/portal-owner.js recordPortalPayment`).
    public struct PortalPayment: Decodable, Sendable {
        /// `none` | `already` | `recorded` | `matched` | `settled` | `no_amount`
        public let outcome: String
        /// In the job's own currency: what was added, or what the portal said.
        public let amount: Double
        /// The job's own currency, for saying the amount.
        public let currency: String
        /// What this payment is recorded under on the job (`portalPayments`).
        public let key: String
        public let order: JSONValue
        public let effects: [String]
        public let webhookEffects: [WebhookEffect]?
        /// The money came in on a voided or credited invoice: recorded, and
        /// the job flagged `paidAfterVoid` for a refund or a new invoice.
        public var paidAfterVoid: Bool? = nil
        /// Received above what the job owed and kept as OWED BACK
        /// (`order.overpaid`, #3055). Only with `overpaidWrites`; else 0.
        public var overpaid: Double? = nil
        /// A `currency_mismatch` already said for this same payment.
        public var `repeat`: Bool? = nil

        /// The book changed: anything but `none` and `already`.
        public var changesTheJob: Bool { outcome != "none" && outcome != "already" }

        /// As a recorded payment, for the receipt email a payment owes.
        public var asPayment: PaymentRecorded {
            PaymentRecorded(order: order, effects: effects, webhookEffects: webhookEffects, refused: nil)
        }
    }

    /// A recorded portal payment taken back (`undoPortalPayment`): the job
    /// as it is after, and how much came off it. The note stays, `undone`.
    public struct PortalUndo: Decodable, Sendable {
        public let ok: Bool
        public let amount: Double
        public let currency: String
        public let order: JSONValue
        /// Why not (#3055): `already_refunded` — the excess was refunded or
        /// carried onto another job, so undo that first. Nil when it went.
        public var refused: String? = nil
    }

    /// `orders`: the whole book. An undo whose overpaid money was carried onto
    /// another job is refused, and only the book can say it was.
    public func portalUndoPayment(order: JSONValue, key: String, settings: [String: JSONValue],
                                  now: Date = Date(), orders: [JSONValue] = [],
                                  clients: [JSONValue] = []) throws -> PortalUndo {
        try runtime.call2("""
            (function () {
              var order = ARG0, ctx = { settings: ARG2 || {}, now: ARG3, orders: ARG4 || [], clients: ARG5 || [] };
              var r = KhaytPortalOwner.undoPortalPayment(order, ARG1, ctx);
              return { ok: !!r.ok, amount: r.amount || 0,
                currency: KhaytOrderMoney.orderCurrency(order, ctx), order: order,
                refused: r.refused || null };
            })()
            """,
            [order, .string(key), .object(settings), .string(ISO8601DateFormatter().string(from: now)),
             .array(orders), .array(clients)],
            as: PortalUndo.self)
    }

    // Mismatched-currency payments still waiting, and dismissing one, are
    // native: `PortalMismatches.unresolved` / `.dismiss` (no engine crossing).

    /// `another` (payments design rev 3, R1): a PERSON said this is another
    /// payment, not the one already typed in (`PortalPaymentQuestion`), so the
    /// 3-day same-amount skip does not apply. Passed only as the boolean true.
    ///
    /// `orders`: the whole book, for what the job owes now (a carry onto it
    /// counts). `overpaidWrites`: keep money above the bill as OWED BACK
    /// (`order.overpaid`, #3055) and record nothing for a payment in another
    /// currency. Off, the lib behaves exactly as before the rule existed.
    public func portalRecordPayment(items: JSONValue, pubToken: String, order: JSONValue,
                                    today: String, settings: [String: JSONValue],
                                    clients: [JSONValue], another: Bool = false,
                                    orders: [JSONValue] = [], overpaidWrites: Bool = false,
                                    overpaidSameCurrency: Bool = false) throws -> PortalPayment {
        try runtime.call2("""
            (function () {
              var order = ARG2;
              var ctx = { today: ARG3, settings: ARG4 || {}, clients: ARG5 || [], another: ARG6 === true,
                          orders: ARG7 || [], overpaidWrites: ARG8 === true };
              // ABOVE THE BILL, IN THE JOB'S OWN CURRENCY (#3160 review, Dev Hub
              // option A): money paid above what the job owes is kept as owed
              // back — but only where the payment names no currency or the job's
              // own. A payment in ANOTHER currency keeps today's behaviour until
              // the mismatch screens ship (#90) and the whole flag turns on.
              if (!ctx.overpaidWrites && ARG9 === true) {
                var it = (Array.isArray(ARG0) ? ARG0 : []).filter(function (x) { return x && String(x.token) === String(ARG1 || ''); })[0];
                var said = it && it.payment && typeof it.payment.currency === 'string' ? it.payment.currency.trim().toUpperCase() : '';
                var code = String(KhaytOrderMoney.orderCurrency(order, ctx) || '').toUpperCase();
                ctx.overpaidWrites = !said || (code !== '' && said === code);
              }
              var r = KhaytPortalOwner.recordPortalPayment(ARG0, ARG1, order, ctx);
              var webhookEffects = [];
              (r.effects || []).forEach(function (e) {
                if (e.type === 'webhook' || e.type === 'order_webhook') {
                  webhookEffects.push({ kind: e.type, event: e.event,
                    newStatus: typeof e.newStatus === 'string' ? e.newStatus : null });
                }
              });
              return { outcome: r.outcome, amount: r.amount || 0, key: r.key || '',
                currency: KhaytOrderMoney.orderCurrency(order, ctx),
                order: order, effects: (r.effects || []).map(function (e) { return e.type; }),
                webhookEffects: webhookEffects,
                paidAfterVoid: (r.notices || []).some(function (n) { return n && n.type === 'paid_after_void'; }),
                overpaid: r.overpaid || 0, repeat: !!r.repeat };
            })()
            """,
            [items, .string(pubToken), order, .string(today), .object(settings), .array(clients), .bool(another),
             .array(orders), .bool(overpaidWrites), .bool(overpaidSameCurrency)],
            as: PortalPayment.self)
    }

    public struct PortalError: Decodable, Sendable, Equatable {
        /// `viewer` | `other_shop` | `too_large` | `not_this_shop` | `rate` | `bad_request` | `server`
        public let code: String
        public let text: String
    }

    public func portalError(status: Int, body: JSONValue) throws -> PortalError {
        try runtime.call2("KhaytPortalOwner.errorFor(ARG0, ARG1)",
                          [.number(Double(status)), body], as: PortalError.self)
    }

    /// Published, but the customer's address not linked (the day's cap): the note, else nil.
    public func portalLinkNote(body: JSONValue) throws -> String? {
        try runtime.call2("KhaytPortalOwner.linkNote(ARG0)", [body], as: String?.self)
    }

    public struct PortalMessage: Decodable, Sendable, Equatable, Hashable {
        /// `shop` | `customer`
        public let from: String
        public let text: String
        public let at: Double

        public init(from: String, text: String, at: Double) {
            self.from = from; self.text = text; self.at = at
        }
    }

    /// A thread, oldest first, with nothing in it a screen cannot draw.
    public func portalThread(body: JSONValue) throws -> [PortalMessage] {
        try runtime.call2("KhaytPortalOwner.threadFrom(ARG0)", [body], as: [PortalMessage].self)
    }

    /// The publish request for a job — what `requestFor` builds, but without
    /// asking whether it is already published: the first publish is the one
    /// that makes it so. Nil when the order cannot be built.
    public func portalPayload(order: JSONValue, settings: [String: JSONValue],
                              clients: [JSONValue], shopName: String,
                              shopAddress: String, stages: [String],
                              orders: [JSONValue], today: String) throws -> PortalRefresh? {
        try runtime.call2("""
            (function (o, ctx) {
              if (!o || !o.trackingToken) return null;
              var built = KhaytPortalRefresh.payloadFor(o, ctx);
              return { kind: built.kind, payload: built.payload, intakeId: built.intakeId,
                       customerEmail: built.customerEmail, pubToken: String(o.trackingToken),
                       due: built.due || null };
            })(ARG0, { settings: ARG1, clients: ARG2, shopName: ARG3, shopAddress: ARG4, stages: ARG5,
                       orders: ARG6, today: ARG7 })
            """,
            [order, .object(settings), .array(clients), .string(shopName),
             .string(shopAddress), .array(stages.map { .string($0) }), .array(orders), .string(today)],
            as: PortalRefresh?.self)
    }

    /// Can an app that speaks only HTTPS carry this mail provider?
    ///
    /// The list is `lib/order-email.js`'s, asked rather than repeated, so a
    /// provider added to the other app cannot quietly make this one claim it
    /// can send through something it has never heard of.
    public func emailProviderIsHttp(_ provider: String) throws -> Bool {
        try runtime.call2("KhaytOrderEmail.isHttpProvider(ARG0)",
                          [.string(provider)], as: Bool.self)
    }

    // MARK: - A marketplace's cut

    /// One marketplace a shop can sell through, and what it charges.
    ///
    /// `lines` is what the fee actually IS — "6.5% + 3% + 0.20" — and it is
    /// shown before anything is added to a customer's quote, because the rates
    /// are a starting point and not an authority: marketplaces change them,
    /// they vary by country and category, and a shop on a legacy plan pays
    /// different ones. Getting this wrong quietly is worse than not shipping
    /// it.
    public struct Platform: Decodable, Sendable, Identifiable, Equatable {
        public let id: String
        public let name: String
        public let lines: [Line]

        public struct Line: Decodable, Sendable, Equatable {
            public let key: String
            public let label: String
            /// One of the two is set. A percentage resolves against the job's
            /// price before extras — which is what a marketplace charges
            /// against — and a flat fee adds as it is.
            public let pct: Double?
            public let amount: Double?
        }
    }

    /// The marketplaces a shop can pick, in the order the other app lists them.
    public func platformIds() throws -> [String] {
        try runtime.call2("KhaytPlatformFees.platformIds()", [], as: [String].self)
    }

    /// What a marketplace charges: the shop's own edits where it has made any,
    /// the shipped defaults otherwise.
    ///
    /// A saved schedule REPLACES rather than merges, because merging would make
    /// a line the shop deliberately deleted reappear on the next update — an
    /// invisible charge on a customer's quote, which is the worst thing this
    /// can do.
    public func platform(_ id: String, settings: [String: JSONValue]) throws -> Platform? {
        try runtime.call2("KhaytPlatformFees.platformFor(ARG0, ARG1)",
                          [.string(id), .object(settings)], as: Platform?.self)
    }

    /// The quote lines for a marketplace, in the shape the calculator already
    /// appends — each carrying the platform it came from, so picking twice
    /// replaces rather than stacks a second copy of the same three charges.
    public func platformFeeLines(_ id: String,
                                 settings: [String: JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytPlatformFees.feeLinesFor(ARG0, ARG1)",
                          [.string(id), .object(settings)], as: [JSONValue].self)
    }

    // MARK: - The supplier's own bill

    /// What a purchase order said it would cost, and whether the bill agrees.
    ///
    /// Both answers are `lib/supplier-invoice.js`'s. A shop that records a bill
    /// in one app and reads the verdict in the other must be told the same
    /// thing, and "is this invoice wrong?" is exactly the question two
    /// implementations would eventually answer differently.
    public struct InvoiceRecord: Decodable, Sendable, Equatable {
        public let supplierInvoice: Bill
        public let invoiceDiscrepancy: Bool

        public struct Bill: Decodable, Sendable, Equatable {
            public let number: String
            public let amount: Double
            public let date: String
        }

        /// The two fields, ready to merge onto the order's row — never to
        /// replace it, because an order carries plenty this does not know.
        public var fields: [String: JSONValue] {
            ["supplierInvoice": .object(["number": .string(supplierInvoice.number),
                                         "amount": .number(supplierInvoice.amount),
                                         "date": .string(supplierInvoice.date)]),
             "invoiceDiscrepancy": .bool(invoiceDiscrepancy)]
        }
    }

    /// What the order expected to cost: quantity times the unit price.
    public func expectedInvoiceAmount(_ order: JSONValue) throws -> Double {
        try runtime.call2("KhaytSupplierInvoice.expectedAmount(ARG0)",
                          [order], as: Double.self)
    }

    /// The bill as it should be written down, with the verdict attached.
    public func recordSupplierInvoice(on order: JSONValue, number: String,
                                      amount: Double, date: String) throws -> InvoiceRecord {
        try runtime.call2(
            "KhaytSupplierInvoice.record(ARG0, {number: ARG1, amount: ARG2, date: ARG3})",
            [order, .string(number), .number(amount), .string(date)], as: InvoiceRecord.self)
    }

    /// The orders whose goods are here and whose bill is not settled.
    public func billsOwing(_ orders: [JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytSupplierInvoice.owing(ARG0)", [.array(orders)],
                          as: [JSONValue].self)
    }

    /// Mark a bill settled, or un-settle one marked by mistake.
    ///
    /// A boolean rather than a date: the question is "is this still owed", and
    /// a shop that needs to know WHEN it paid has that on its bank statement.
    public func settleBill(_ paid: Bool) throws -> [String: JSONValue] {
        try runtime.call2("KhaytSupplierInvoice.settle(null, ARG0)", [.bool(paid)],
                          as: [String: JSONValue].self)
    }

    /// Whether a bill can be recorded against this order yet — the goods have
    /// to have arrived.
    public func canBillOrder(_ order: JSONValue) throws -> Bool {
        try runtime.call2("KhaytSupplierInvoice.canRecord(ARG0)", [order], as: Bool.self)
    }

    /// Who owes the shop money, and how long they have owed it.
    public func receivables(orders: [JSONValue], settings: [String: JSONValue],
                            clients: [JSONValue], currencies: [String: JSONValue],
                            language: String, now: Date) throws -> Receivables {
        try runtime.call2(
            "KhaytReceivables.aged(ARG0, {settings: ARG1, clients: ARG2, currencies: ARG3,"
          + " language: ARG4, now: new Date(ARG5)})",
            [.array(orders), .object(settings), .array(clients), .object(currencies),
             .string(language), .number(now.timeIntervalSince1970 * 1000)],
            as: Receivables.self)
    }

    /// Which of a shop's backups routine housekeeping may delete.
    ///
    /// A pre-upgrade backup is not one: it carries a prefix and is the shop's
    /// insurance against a schema change, and rotating it away would mean the
    /// insurance survived exactly as long as nobody needed it. The rule is
    /// `lib/upgrade-backup.js`'s, so both apps rotate the same folder the same
    /// way rather than each deleting what the other was keeping.
    /// Which backups to delete: the newest 30 dailies and 48 snapshots are
    /// kept, protected ones always, and `except` whatever its age. See
    /// `lib/upgrade-backup.js backupsToDelete`.
    public func backupsToDelete(_ filenames: [String], except: [String] = []) throws -> [String] {
        try runtime.call2("KhaytUpgradeBackup.backupsToDelete(ARG0, { except: ARG1 })",
                          [.array(filenames.map(JSONValue.string)), .array(except.map(JSONValue.string))],
                          as: [String].self)
    }

    public func rotatableBackups(_ filenames: [String]) throws -> [String] {
        try runtime.call2("KhaytUpgradeBackup.partitionForRotation(ARG0).rotatable",
                          [.array(filenames.map(JSONValue.string))], as: [String].self)
    }

    /// Who the shop's best customers are, and what it is asked for most.
    ///
    /// The rollups are `lib/top-lists.js`'s, and so is the filter in front of
    /// them: which orders fall in the period, which count as trade, and which
    /// are voided are `date-range` and `business-scope`'s answers. Deciding any
    /// of that in Swift would be a second opinion about who a shop's biggest
    /// customer is, and nobody notices a disagreement like that until two
    /// people are looking at two screens.
    ///
    /// The two lists are fed DIFFERENT sets, deliberately. Customers are ranked
    /// over what completed and was billed; products over every order in the
    /// period whatever became of it, because a part quoted twenty times and
    /// made twice is a fact about the shop worth seeing.
    public func topLists(orders: [JSONValue], products: [JSONValue], clients: [JSONValue],
                         settings: [String: JSONValue], currencies: [String: JSONValue],
                         language: String, period: String, limit: Int = 8,
                         now: Date = Date()) throws -> TopLists {
        // THE PERIOD IS FILTERED HERE, in `DateRange`, and the rest of the
        // rollup stays where it is. Which orders fall in a period is now a
        // Swift answer and which count as trade is still `business-scope`'s —
        // one rule each, and neither app has a second opinion about who a
        // shop's biggest customer is.
        let ranged = orders.filter { row in
            // `o && …` — a row that is not an object has no `date`, and the
            // original's guard drops it either way.
            guard case .object(let o) = row else { return false }
            return DateRange.inRange(o["date"], range: period, now: now)
        }
        return try runtime.call2(
            "(function (ranged, ctx, period, at, limit) {"
          + "  var completed = ranged.filter(function (o) {"
          // FINISHED, by the rule both apps use — `delivered` is PAST
          // completed. `=== 'completed'` dropped every job that had reached
          // its customer, so a shop's best client read as "1×" beside a
          // retention card counting three of their orders. The desktop has
          // always filtered with `isFinished`.
          + "    return KhaytOrderStatus.isFinished(o) && !o.voidedAt"
          + "        && KhaytBusinessScope.countsForBusiness(o);"
          + "  });"
          + "  return { clients: KhaytTopLists.topClients(completed, ctx, { limit: limit }),"
          + "           products: KhaytTopLists.topProducts(ranged, ctx, { limit: limit }) };"
          + "})(ARG0, {settings: ARG1, clients: ARG2, products: ARG3, currencies: ARG4, language: ARG5},"
          + "   ARG6, ARG7, ARG8)",
            [.array(ranged), .object(settings), .array(clients), .array(products),
             .object(currencies), .string(language), .string(period),
             .number(now.timeIntervalSince1970 * 1000), .number(Double(limit))],
            as: TopLists.self)
    }

    /// Which machine should take which job — a PROPOSAL, never a move.
    ///
    /// `lib/scheduling.js` is assistive by design: it returns an assignment per
    /// order and a reason for it, and writes nothing. Nothing here writes
    /// either. The caller shows the proposal and applies it only when somebody
    /// presses the button, which is the same contract the kanban has kept since
    /// the feature shipped.
    ///
    /// `now` is injected rather than read inside the module, so a proposal is
    /// reproducible and testable to the minute.
    public func proposeSchedule(machines: [JSONValue], orders: [JSONValue],
                                now: Date = Date()) throws -> SchedulePlan {
        try runtime.call2(
            "globalThis.KhaytScheduling.proposeSchedule(ARG0, ARG1, { now: ARG2 })",
            [.array(machines), .array(orders), .number(now.timeIntervalSince1970 * 1000)],
            as: SchedulePlan.self)
    }

    /// What the scheduler proposes, and what it could not place.
    public struct SchedulePlan: Decodable, Sendable {
        public let assignments: [Assignment]
        public let unassignable: [Unplaceable]

        public struct Assignment: Decodable, Sendable {
            public let orderId: String
            public let machineId: String
            /// Where in that machine's queue, counting from zero.
            public let position: Int
            /// Minutes from now until this job would come off, given everything
            /// already on that machine plus what is proposed ahead of it.
            public let projectedFinishMins: Double
            /// Why this machine — in the module's own words, so the reason a
            /// shop reads is the reason the code used.
            public let reason: String?
        }

        public struct Unplaceable: Decodable, Sendable {
            public let orderId: String
            public let reason: String?
        }
    }

    /// The two lists, and one row of either.
    public struct TopLists: Decodable, Sendable {
        public let clients: [TopRow]
        public let products: [TopRow]
    }

    public struct TopRow: Decodable, Sendable, Identifiable, Hashable {
        /// The record's own id. The renderer's lists threw it away — they build
        /// a list item — but a table a person can click needs it, and a name is
        /// not a key: two customers called Ahmed are two customers.
        public let id: String
        public let name: String
        public let count: Int
        public let revenue: Double
    }

    // MARK: - What the printer is doing

    /// The Moonraker objects worth asking for, as one query string.
    public func moonrakerQuery() throws -> String {
        try runtime.call2("KhaytMoonraker.QUERY", [], as: String.self)
    }

    /// What to watch on one Klipper machine, from its `/printer/objects/list`.
    ///
    /// `lib/moonraker.js`'s `discover`, which hands the sensors to
    /// `lib/filament-sensors.js` — the rule the desktop has used since Sep
    /// 2026 and the Mac never asked. A hardcoded sensor name finds nothing on
    /// the U1 (its four are `filament_motion_sensor eN_filament`), which is
    /// why the names are discovered at all.
    public struct MoonrakerWatch: Codable, Sendable, Equatable {
        public let sensors: [String]
        public let chamber: String?
        public let headFans: [String]
        /// How many toolheads the firmware lists (`extruder`, `extruder1`…),
        /// nil when it did not say. An AMS tray is not a head.
        public var heads: Int? = nil

        public init(sensors: [String] = [], chamber: String? = nil, headFans: [String] = [], heads: Int? = nil) {
            self.sensors = sensors; self.chamber = chamber; self.headFans = headFans; self.heads = heads
        }

        /// Nothing discovered: the query is the bare `QUERY`, and a runout
        /// reads "cannot say".
        public static let nothing = MoonrakerWatch()

        var json: JSONValue {
            .object(["sensors": .array(sensors.map(JSONValue.string)),
                     "chamber": chamber.map(JSONValue.string) ?? .null,
                     "headFans": .array(headFans.map(JSONValue.string)),
                     "heads": heads.map { JSONValue.number(Double($0)) } ?? .null])
        }
    }

    public func moonrakerDiscover(_ listReply: [String: JSONValue]) throws -> MoonrakerWatch {
        try runtime.call2("KhaytMoonraker.discover(ARG0)", [.object(listReply)], as: MoonrakerWatch.self)
    }

    /// The objects query for one machine, with what discovery found added.
    public func moonrakerQuery(watching: MoonrakerWatch) throws -> String {
        try runtime.call2("KhaytMoonraker.queryWith(ARG0)", [watching.json], as: String.self)
    }

    /// Which extruder is printing, when it is not toolhead zero.
    ///
    /// Nil for a single-head machine — and nil is the answer that means "the
    /// reading you already have is the right one", so only the machines that
    /// need it pay for a second request.
    public func moonrakerActiveExtruder(_ reply: [String: JSONValue]) throws -> String? {
        // The empty string stands in for null across the bridge, because a
        // `null` decodes as a decoding failure rather than as an absence.
        let name = try runtime.call2("(KhaytMoonraker.activeExtruder(ARG0) || '')",
                                     [.object(reply)], as: String.self)
        return name.isEmpty ? nil : name
    }

    /// Where the slicer's estimate for the file now printing lives, if anywhere.
    ///
    /// Nil for an idle printer: there is no file to ask about and the request
    /// would 404. The reply is STATIC for a given file, so the caller asks once
    /// per filename rather than once per poll.
    /// Takes the poll reply rather than a filename, so the shape of Moonraker's
    /// object tree stays in `lib/moonraker.js` — the one place that already
    /// knows it — instead of being dug through twice in Swift.
    ///
    /// The path doubles as the cache key: it encodes the filename, so a caller
    /// that holds the last one it asked for refetches exactly when the file
    /// changes and never otherwise.
    public func moonrakerMetadataPath(forReply reply: [String: JSONValue]) throws -> String? {
        // The empty string stands in for null across the bridge, as above.
        let path = try runtime.call2(#"""
        (function () {
          var st = (ARG0 && ARG0.result && ARG0.result.status) || {};
          var ps = st.print_stats || {};
          return KhaytMoonraker.metadataPath(ps.filename) || '';
        })()
        """#, [.object(reply)], as: String.self)
        return path.isEmpty ? nil : path
    }

    /// What a Klipper machine is doing, from its own answer.
    ///
    /// Four corrections live inside `lib/moonraker.js`, each found on a real
    /// printer: layers before bytes, the live toolhead rather than head zero,
    /// `print_duration` rather than `total_duration`, and an ETA that refuses
    /// to extrapolate from noise. None of them is re-decided here.
    /// ── AND WHAT THE JOB HAS USED, FROM THE SAME REPLY ───────────────────
    ///
    /// `extractActuals` is handed the RAW response rather than the status this
    /// returns, because what it reads are fields the status does not carry and
    /// deliberately does not: Moonraker's `print_duration`, PrusaLink's
    /// `time_printing`, OctoPrint's `progress.printTime`. Reading them here,
    /// in the same crossing, means a poll cannot end up with a status from one
    /// moment and a measurement from another.
    public func moonrakerStatus(_ reply: [String: JSONValue],
                                hot: [String: JSONValue]?, hotName: String?,
                                fileMeta: [String: JSONValue]? = nil,
                                watching: MoonrakerWatch = .nothing) throws -> PrinterStatus {
        // ARG3 is the slicer's metadata for the file being printed. Without it
        // the adapter extrapolates the time left from however much of the print
        // has happened, which two percent in is worthless — this printer said
        // twenty-two and a half hours on a four-and-a-half-hour file.
        //
        // ARG4 is what `moonrakerDiscover` found. It was `null` here until Oct
        // 2026 — "this app does not discover them yet" — so a Klipper machine
        // on the Mac reported `filamentOut: null` on every poll and the runout
        // alert, switched on by default, could not fire. The module reads the
        // sensors off it; the chamber and head fans are found in the reply by
        // name, so they only need to have been ASKED for (`moonrakerQuery`).
        try runtime.call2(#"""
        (function () {
          var s = KhaytMoonraker.readStatus(ARG0, ARG1, ARG2, ARG4, ARG3);
          s.actuals = KhaytPrinterActuals.extractActuals('moonraker', ARG0, {});
          // What the printer says is wrong (lib/printer-problems.js), from the
          // same reply: a U1's exceptions and power loss when they were asked
          // for, else the print's own state and message.
          var st = (ARG0 && ARG0.result && ARG0.result.status) || {};
          s.problems = KhaytPrinterProblems.problemsFor('moonraker', st);
          return s;
        })()
        """#,
                          [.object(reply),
                           hot.map(JSONValue.object) ?? .null,
                           hotName.map(JSONValue.string) ?? .null,
                           fileMeta.map(JSONValue.object) ?? .null,
                           watching.json],
                          as: PrinterStatus.self)
    }

    /// What an OctoPrint server is doing.
    ///
    /// `printer` is null when `/api/printer` answered 409 — which is not a
    /// fault, it is OctoPrint running with the printer switched off, and
    /// `/api/job` answers fine in exactly that state. `lib/octoprint.js`.
    public func octoprintStatus(printer: [String: JSONValue]?,
                                job: [String: JSONValue]) throws -> PrinterStatus {
        // The JOB response carries `progress.printTime`, which is time already
        // spent printing and a real reading. Its `filament` is not one, and
        // `extractActuals` refuses it — see the note in `printer-actuals.js`
        // about OctoPrint filling that from the file's GCODE analysis.
        try runtime.call2(#"""
        (function () {
          var s = KhaytOctoprint.readStatus(ARG0, ARG1);
          s.actuals = KhaytPrinterActuals.extractActuals('octoprint', ARG1, {});
          return s;
        })()
        """#,
                          [printer.map(JSONValue.object) ?? .null, .object(job)],
                          as: PrinterStatus.self)
    }

    // MARK: - A shop's own reports

    /// A column a report can carry. `key` matches the record field.
    public struct ReportField: Decodable, Sendable, Hashable, Identifiable {
        public let key: String
        public let label: String
        public var id: String { key }
    }

    /// The columns on offer, and the ones a report starts with.
    public func reportFields() throws -> [ReportField] {
        ReportBuilder.fields.map { ReportField(key: $0.key, label: $0.label) }
    }

    public func reportDefaultFields() throws -> [String] { ReportBuilder.defaultFields }

    /// The table a shop asked for.
    ///
    /// Two shared modules, in order: `report-records` turns orders into rows —
    /// resolving the client and machine names, and the three money figures,
    /// from the modules that own them — and `report-builder` selects, filters
    /// and orders. Neither is reimplemented here, which is what makes a report
    /// built on the Mac the same report built in the other app.
    public struct Report: Decodable, Sendable {
        public let headers: [String]
        /// The field each column IS, in the same order. A table that knows a
        /// column holds money can print it as money; one that only has the
        /// header has to guess from a translated word, which is not a thing to
        /// build on.
        public let keys: [String]
        public let rows: [[String]]
        public let total: Int

        public init(headers: [String], keys: [String], rows: [[String]], total: Int) {
            self.headers = headers
            self.keys = keys
            self.rows = rows
            self.total = total
        }
    }

    public func buildReport(orders: [JSONValue], clients: [JSONValue], machines: [JSONValue],
                            settings: [String: JSONValue], language: String,
                            fields: [String], statusIn: [String],
                            from: String, to: String,
                            labels: [String: JSONValue]) throws -> Report {
        // `report-records` still turns orders into rows — it resolves the
        // client and machine names and the three money figures from the
        // modules that own them, and those have not moved yet...
        let records: [JSONValue] = try runtime.call2(#"""
        (function (orders, clients, machines, settings, lang) {
          var records = globalThis.KhaytReportRecords.reportRecords(orders, {
            money: globalThis.KhaytOrderMoney,
            payment: globalThis.KhaytOrderPayment,
            clients: clients, machines: machines,
            ctx: { settings: settings, clients: clients },
            // The shop's own text may be written in more than one language;
            // `content-languages` is what decides which one this reader gets.
            localName: function (row) {
              return globalThis.KhaytContentLanguages.read(row, 'name', lang, settings)
                || (row && row.name) || '';
            },
          });
          return records;
        })(ARG0, ARG1, ARG2, ARG3, ARG4)
        """#, [.array(orders), .array(clients), .array(machines), .object(settings),
               .string(language)], as: [JSONValue].self)

        // ...and `report-builder` selects, filters and orders, natively.
        let report = ReportBuilder.build(records: records, fields: fields,
                                         statusIn: statusIn.map { .string($0) },
                                         from: from, to: to, labels: labels)
        return Report(headers: report.headers, keys: report.keys,
                      // `cell == null ? '' : String(cell)` — the table draws
                      // text, and a number reaches it printed the way the other
                      // app prints one.
                      rows: report.rows.map { $0.map(JSSemantics.text) },
                      total: report.rows.count)
    }

    // MARK: - Saved reports

    /// A report a shop named and wants back.
    public struct SavedReport: Codable, Sendable, Identifiable, Hashable {
        public let id: String
        public let name: String
        public let fields: [String]
        public let statusIn: [String]
        public let from: String
        public let to: String
    }

    /// What is really on the settings, with the junk dropped. `lib/saved-reports.js`
    /// owns the shape so a report saved in one app loads in the other.
    public func savedReports(settings: [String: JSONValue]) throws -> [SavedReport] {
        SavedReports.all(settings: settings).map(Self.decode)
    }

    private static func decode(_ r: SavedReports.Report) -> SavedReport {
        SavedReport(id: r.id, name: r.name, fields: r.fields, statusIn: r.statusIn,
                    from: r.from, to: r.to)
    }

    /// Keep one under a name — replacing, not appending, when the name is reused.
    public func addSavedReport(_ list: [SavedReport], name: String, fields: [String],
                               statusIn: [String], from: String, to: String,
                               id: String) throws -> [SavedReport] {
        SavedReports.add(list.map(Self.encode),
                         spec: ["name": .string(name),
                                "fields": .array(fields.map { .string($0) }),
                                "statusIn": .array(statusIn.map { .string($0) }),
                                "from": .string(from), "to": .string(to)],
                         id: id).map(Self.decode)
    }

    public func removeSavedReport(_ list: [SavedReport], id: String) throws -> [SavedReport] {
        SavedReports.remove(list.map(Self.encode), id: id).map(Self.decode)
    }

    private static func encode(_ r: SavedReport) -> JSONValue {
        .object(["id": .string(r.id), "name": .string(r.name),
                 "fields": .array(r.fields.map { .string($0) }),
                 "statusIn": .array(r.statusIn.map { .string($0) }),
                 "from": .string(r.from), "to": .string(r.to)])
    }

    /// The same table as a CSV, from the module that already escapes it.
    ///
    /// NOT a Swift join. A cell beginning `=` is a formula to a spreadsheet,
    /// and a shop's project names are exactly the sort of free text that
    /// contains a comma, a quote or a newline. `reportToCsv` handles all of it
    /// and is tested for it.
    public func reportToCsv(headers: [String], rows: [[String]]) throws -> String {
        ReportBuilder.csv(headers: headers, rows: rows)
    }

    // MARK: - Duet

    /// The endpoints for one Duet surface, with the password already folded in.
    ///
    /// Read from `lib/duet.js` rather than written here. A Duet is two
    /// protocols behind one name and the difference is not cosmetic: the SBC
    /// surface returns the whole object model in one call and answers 403 for a
    /// missing session, standalone splits the file off and answers 401.
    public struct DuetEndpoints: Decodable, Sendable {
        public let connect: String
        public let live: String
        /// Nil on SBC, which returns the full model from `live`.
        public let file: String?
        /// Nil on SBC. The pre-RRF-3 status endpoint exists only standalone.
        public let legacy: String?
        /// 401 standalone, 403 SBC — the status that means "handshake first".
        public let unauthorized: Int
    }

    public func duetEndpoints(flavour: String, password: String) throws -> DuetEndpoints {
        try runtime.call2(#"""
        (function (f, pw) {
          var ep = globalThis.KhaytDuet.ENDPOINTS[f];
          if (!ep) throw new Error('unknown Duet transport: ' + f);
          return { connect: ep.connect(pw), live: ep.live, file: ep.file || null,
                   legacy: ep.legacy || null, unauthorized: ep.unauthorized };
        })(ARG0, ARG1)
        """#, [.string(flavour), .string(password)], as: DuetEndpoints.self)
    }

    /// What the handshake said. `sessionKey` is nil when the surface grants one
    /// implicitly — a standalone Duet with no password, which is most of them.
    public struct DuetConnect: Decodable, Sendable {
        public let ok: Bool
        public let error: String?
        public let sessionKey: String?
    }

    public func duetConnect(flavour: String, raw: [String: JSONValue]) throws -> DuetConnect {
        try runtime.call2(#"""
        (ARG0 === 'standalone'
          ? globalThis.KhaytDuet.rrConnectResult(ARG1)
          : globalThis.KhaytDuet.dsfConnectResult(ARG1))
        """#, [.string(flavour), .object(raw)], as: DuetConnect.self)
    }

    /// What a Duet is doing, from its object model.
    ///
    /// `file` is nil on SBC — which returns everything in one call — and may
    /// also be nil standalone when that second request failed, which must not
    /// cost the numbers the first one returned.
    public func duetStatus(live: [String: JSONValue],
                           file: [String: JSONValue]?) throws -> PrinterStatus {
        try runtime.call2(#"""
        (function () {
          var s = globalThis.KhaytDuet.statusFromObjectModel(
            ARG0, globalThis.KhaytDuet.objectModel(ARG1), {
              fileProgressPct: globalThis.KhaytPrinterStatus.fileProgressPct,
              extractActuals: globalThis.KhaytPrinterActuals.extractActuals,
              // No stock figures, as with Moonraker here: this app does not
              // carry the shop's filament diameter and density yet, so the
              // documented defaults apply rather than a guess dressed as a
              // measurement.
              stockOpts: {},
            });
          return s;
        })()
        """#, [.object(live), file.map { JSONValue.object($0) } ?? .null], as: PrinterStatus.self)
    }

    /// The pre-RRF-3 `rr_status` shape, for a Duet that refused both object
    /// models. Shared with the Electron app — see `legacyStatus` in duet.js,
    /// which was lifted out of `main.js` when this app needed it too.
    public func duetLegacyStatus(_ data: [String: JSONValue]) throws -> PrinterStatus {
        try runtime.call2(#"""
        globalThis.KhaytDuet.legacyStatus(ARG0, globalThis.KhaytPrinterStatus.normalizeProgress)
        """#, [.object(data)], as: PrinterStatus.self)
    }

    /// What a Repetier-Server printer is doing.
    ///
    /// TWO CALLS, AND THE JOB IS NOT ON THE ONE YOU WOULD ASK.
    ///
    /// `stateList` is the state of the MACHINE — temperatures, active extruder,
    /// layer. `listPrinter` is the state of the JOB — `done`, `job`, `paused`,
    /// `online`. The Electron adapter read `done` and `job` off `stateList`,
    /// where Repetier's own API reference lists neither, so progress was always
    /// 0, the filename always empty, and every Repetier machine looked Idle.
    /// That is fixed in `lib/repetier.js`, and calling it here is how this app
    /// gets the fix rather than the bug.
    ///
    /// `listing` is optional and is allowed to have failed: losing the job must
    /// not cost the temperatures the first call returned — the same rule the
    /// PrusaLink branch follows.
    public func repetierStatus(state: [String: JSONValue],
                               listing: [String: JSONValue]?,
                               slug: String) throws -> PrinterStatus {
        try runtime.call2(#"""
        globalThis.KhaytRepetier.repetierStatus({
          stateData: ARG0, listData: ARG1, slug: ARG2,
          normalizeProgress: globalThis.KhaytPrinterStatus.normalizeProgress,
        })
        """#, [.object(state), listing.map { JSONValue.object($0) } ?? .null, .string(slug)],
              as: PrinterStatus.self)
    }

    /// What a Bambu printer is doing.
    ///
    /// The payload is a `device/{serial}/report` message, straight off MQTT.
    /// `lib/bambu-report.js` — shared, because whether a printer is printing is
    /// not a thing two apps may have separate opinions about. The transport
    /// underneath is NOT shared and cannot be: `lib/bambu.js` is Node's
    /// `Buffer` from its first line, so `BambuMqtt` speaks the same MQTT in
    /// Swift and `BambuCodecParityTests` holds the two to the same bytes.
    ///
    /// Nil for a delta. A Bambu pushes small partial messages continuously and
    /// a full state only when asked; a caller that took the first message
    /// regardless would report a printer as Idle on the strength of a message
    /// that said nothing about what it was doing.
    public func bambuStatus(report payload: String) throws -> PrinterStatus? {
        guard let data = payload.data(using: .utf8),
              let root = try? JSONValue.decode(JSONValue.self, from: data) else { return nil }
        return try bambuStatus(held: root)
    }

    /// The same, over the state held across a persistent connection — the
    /// last full report with every delta since laid over it (`BambuReport.merge`).
    ///
    /// Plus WHAT IS WRONG, when the report says: `print_error` and `hms[]` as
    /// a sentence and the code to look it up by (`lib/bambu-faults.js`). Kept
    /// in `fault`, never in `error` — `error` is what the alert rules read as
    /// "the poll failed", and a printer naming a warning has not gone offline.
    public func bambuStatus(held: JSONValue) throws -> PrinterStatus? {
        guard let parsed = BambuReport.parse(value: held),
              case .object(var fields) = parsed else { return nil }
        // `report`, not `root`: this is a printer's MQTT report, not the book,
        // and `StoreKeysAreTheOtherAppsTests` reads every `root["…"]` as a
        // book key.
        if case .object(let report) = held, let print = report["print"] {
            let fault = try runtime.call2("globalThis.KhaytBambuFaults.faultText(ARG0)",
                                          [print], as: String?.self)
            fields["fault"] = fault.map(JSONValue.string) ?? .null
        }
        let data = try JSONEncoder().encode(JSONValue.object(fields))
        return try JSONDecoder().decode(PrinterStatus?.self, from: data)
    }

    // MARK: - SDCP (Elegoo resin)

    /// The address and the question, from the modules that own both.
    ///
    /// `lib/sdcp.js` is pure and is loaded here directly — framing and status
    /// mapping, no sockets. `lib/sdcp-client.js` above it speaks UDP and a
    /// WebSocket and cannot leave Node, so the WebSocket here is Swift's and
    /// the decision about WHICH frame is the answer is `lib/sdcp-reply.js`,
    /// shared.
    public func sdcpWebsocketUrl(_ host: String) throws -> String {
        try runtime.call2("globalThis.KhaytSdcp.websocketUrl(ARG0)", [.string(host)], as: String.self)
    }

    /// A STATUS_REFRESH, addressed to one mainboard.
    ///
    /// Asked for rather than waiting for the printer's own push: the push
    /// interval is the printer's business, and a poll that sometimes takes ten
    /// seconds because nothing happened to be broadcast reads as a flapping
    /// printer.
    public func sdcpStatusRequest(mainboardId: String) throws -> String {
        try runtime.call2(#"""
        JSON.stringify(globalThis.KhaytSdcp.buildRequest(
          globalThis.KhaytSdcp.CMD.STATUS_REFRESH, { mainboardId: ARG0 }))
        """#, [.string(mainboardId)], as: String.self)
    }

    /// What one frame off the socket turns out to be.
    ///
    /// A mainboard pushes on its own schedule as well as answering, so most
    /// frames are not the answer. Nil means keep listening.
    public enum SdcpFrame: Sendable {
        /// The printer answered, and it answered with a refusal. Distinct from
        /// silence on purpose: letting it time out would report a printer that
        /// DID reply as unreachable.
        case refused(String)
        case status(PrinterStatus)
    }

    /// Whether one frame off the socket is the printer's answer to a command
    /// this app sent — nil to keep listening, `.ok`, or the printer's refusal.
    /// `lib/sdcp-reply.js` `takeAck`: matched on Cmd and RequestID.
    public enum SdcpAck: Sendable, Equatable {
        case ok
        case refused(String)
    }

    public func sdcpAck(frame: String, mainboardId: String, cmd: Int,
                        requestId: String) throws -> SdcpAck? {
        struct Taken: Decodable { let ok: Bool; let error: String? }
        let taken: Taken? = try runtime.call2(#"""
        (function (raw, board, cmd, req) {
          var msg;
          try { msg = JSON.parse(raw); } catch (e) { return null; }
          if (!msg) return null;
          return globalThis.KhaytSdcpReply.takeAck(msg, board, cmd, req) || null;
        })(ARG0, ARG1, ARG2, ARG3)
        """#, [.string(frame), .string(mainboardId), .number(Double(cmd)), .string(requestId)],
                                              as: Taken?.self)
        guard let taken else { return nil }
        return taken.ok ? .ok : .refused(taken.error ?? "the printer refused")
    }

    public func sdcpRead(frame: String, mainboardId: String) throws -> SdcpFrame? {
        struct Taken: Decodable {
            let error: String?
            let status: PrinterStatus?
        }
        let taken: Taken? = try runtime.call2(#"""
        (function (raw, board) {
          var msg;
          // A frame that cannot be read is not a reason to fail the poll — the
          // socket carries the printer's own chatter too.
          try { msg = JSON.parse(raw); } catch (e) { return null; }
          if (!msg) return null;
          return globalThis.KhaytSdcpReply.takeStatus(msg, board) || null;
        })(ARG0, ARG1)
        """#, [.string(frame), .string(mainboardId)], as: Taken?.self)
        guard let taken else { return nil }
        if let error = taken.error { return .refused(error) }
        if let status = taken.status { return .status(status) }
        return nil
    }

    /// What a PrusaLink printer is doing.
    ///
    /// `job` is null when `/api/v1/job` answered 204 — nothing is printing, and
    /// a missing filename must not cost the temperatures the first request did
    /// return. `lib/prusalink.js`.
    public func prusalinkStatus(status: [String: JSONValue],
                                job: [String: JSONValue]?) throws -> PrinterStatus {
        // `extractActuals` reads `raw.job.time_printing`, so the job response
        // is wrapped back under the key it expects rather than passed bare.
        // PrusaLink reports a duration and no filament at any firmware
        // version — a mixed answer, which everything downstream is built to
        // carry rather than round off.
        try runtime.call2(#"""
        (function () {
          var s = KhaytPrusalink.readStatus(ARG0, ARG1);
          s.actuals = KhaytPrinterActuals.extractActuals('prusalink', { job: ARG1 }, {});
          return s;
        })()
        """#,
                          [.object(status), job.map(JSONValue.object) ?? .null],
                          as: PrinterStatus.self)
    }

    /// Is this string the address of a printer on the shop's own network?
    ///
    /// `lib/printer-host.js`, split out of the Electron app's host guard for
    /// exactly this. A public address here is server-side request forgery with
    /// a printer card as the pretext, and the numeric spellings are the sharp
    /// part: `2130706433`, `0x7f000001`, `127.1` and `0177.0.0.1` all reach
    /// loopback and none of them looks like a dotted quad.
    public func printerHostAllowed(_ host: String) throws -> Bool {
        try runtime.call2("KhaytPrinterHost.isAllowedPrinterHost(KhaytPrinterHost.sanitizePrinterHost(ARG0))",
                          [.string(host)], as: Bool.self)
    }

    /// The host with everything that is not a hostname taken out.
    public func printerHost(_ host: String) throws -> String {
        try runtime.call2("KhaytPrinterHost.sanitizePrinterHost(ARG0)", [.string(host)], as: String.self)
    }

    /// What a machine is doing, as every adapter reports it.
    /// Codable, not merely Decodable: `printer-poll-cache` is handed a status
    /// to fold into a machine's cache, so this has to go back across the bridge
    /// as well as come from it — and encoding the real thing rather than a
    /// hand-built subset means the cache cannot quietly lose a field somebody
    /// adds here later.
    public struct PrinterStatus: Codable, Sendable, Equatable {
        public let state: String
        public let progress: Int
        /// `layers` or `bytes` — which signal the percentage came from, because
        /// bytes are not work and a shop reading an ETA deserves to know which.
        ///
        /// NIL FOR EVERY OTHER PROTOCOL, and that is the honest answer rather
        /// than a default: Moonraker is the only one that chooses between two
        /// signals. OctoPrint's `completion` and PrusaLink's `progress` are
        /// percentages their own servers computed, and labelling either "by
        /// file position" would be inventing a fact about someone else's
        /// firmware.
        public let progressSource: String?
        public let filename: String
        /// `var` so the Mac can count it down between whole-percent steps (`TimeLeftAnchor`).
        public var timeRemaining: Double?
        public let tempNozzle: Double?
        public let tempBed: Double?
        public let type: String
        /// WHAT THIS JOB HAS USED SO FAR, when the protocol reports it.
        ///
        /// Read off the same raw reply the status came from, by
        /// `printer-actuals.extractActuals`, which knows what each protocol
        /// means by the fields that look like measurements — Moonraker's
        /// `print_duration` and not `total_duration`, and NOT OctoPrint's
        /// `job.filament`, which is the file's slicing estimate and identical
        /// at 1% and at 99%.
        ///
        /// Nil for a protocol that reports nothing, and nil for a machine that
        /// is not printing. It is per-JOB and resets when the next print
        /// starts, which is why `printer-poll-cache` freezes it on the edge out
        /// of printing rather than reading it when a shop closes the order.
        public let actuals: Actuals?
        /// What is loaded, head by head, when the machine reports it (a
        /// Snapmaker U1 does). Nil or empty means it cannot say.
        public let loaded: [LoadedSlot]?
        /// How many toolheads the printer has, when it says (a Moonraker
        /// machine's object list: four on a U1). Nil for a printer that does
        /// not, and for an AMS's trays, which are not heads.
        public var heads: Int? = nil
        /// What the printer says is wrong, as `lib/printer-problems.js`
        /// findings, when the poll worked them out (Moonraker). Nil for a
        /// protocol whose problems are read from its state word instead.
        public var problems: [JSONValue]? = nil
        /// What the printer says is wrong, in words, with the code to look it
        /// up by — a Bambu's `print_error` / HMS notices (`lib/bambu-faults.js`).
        /// Nil when nothing is, and for every protocol that does not say.
        ///
        /// NOT `error`: `printer-alerts.isFailedPoll` reads `error` as "this
        /// poll failed", so a printer reporting a warning would count toward
        /// the offline alert.
        public let fault: String?

        /// HAS THE PRINTING HEAD RUN OUT. Three-way, and the nil is load-
        /// bearing: a machine with no filament sensor is not a machine with
        /// filament, it is one that cannot say. `lib/filament-sensors.js`
        /// decides, from the sensors `PrinterWatch` discovered; until Oct 2026
        /// this field did not exist here, so `printer-alerts` never saw a
        /// runout on the Mac at all.
        public var filamentOut: Bool? = nil

        // ── THE RICHER CARD ──────────────────────────────────────────────
        //
        // Each one nil when the protocol does not report it, never 0: a fan
        // nobody measured is not a fan that is off. The readers in `lib/`
        // decide what each protocol means by them; see each module's notes
        // for the vendor source of every field.

        /// The live head's set temperature. 0 is "heater off", nil is "not said".
        public var targetNozzle: Double? = nil
        public var targetBed: Double? = nil
        /// The air around the print — a chamber heater, or a sensor named for
        /// the chamber, cavity or enclosure. Nil target for a sensor that has
        /// none (the U1's cavity is measured, not heated).
        public var tempChamber: Double? = nil
        public var targetChamber: Double? = nil
        /// "Layer 412 of 750". Both or neither (`printer-status.layerPair`).
        /// Doubles across the bridge: a Bambu report arrives through
        /// `BambuReport`'s JSON numbers, not as whole Swift integers.
        public var layer: Double? = nil
        public var totalLayers: Double? = nil
        /// The printing head's part fan, 0-100.
        public var fanPart: Double? = nil
        /// Speed and flow overrides as percentages — 100 is "as sliced".
        public var speedFactor: Double? = nil
        public var flowFactor: Double? = nil
        /// The printer's own word on what is wrong, or why it paused. Nil
        /// when it has nothing to say (Klipper's "Printer is ready" is not
        /// news, nor is PrusaLink's "OK").
        public var message: String? = nil

        /// One reading. Null rather than zero for a side nobody measured: a
        /// zero-length or zero-second reading is a printer that has not run,
        /// and reporting it as 0 g would tell a shop the print was free.
        public struct Actuals: Codable, Sendable, Equatable {
            public let durationS: Double?
            public let filamentGrams: Double?
            public let filamentMm: Double?
            /// Which instrument read it.
            public let source: String?
            /// `sliced` when the grams are the print file's own figure for the
            /// plate that ran rather than a reading (a Bambu, sent by the
            /// desktop app — `lib/bambu-sliced.js`). Nil is a measurement.
            public var gramsBasis: String? = nil
            /// `sliced` (the file's prediction) or `observed` (Khayt watched
            /// the job from start to finish — `printer-poll-cache`'s job
            /// clock). Nil is the printer's own reading.
            public var timeBasis: String? = nil
            /// The plate those sliced figures are for.
            public var plate: Int? = nil
        }

        /// Public so a caller with no printer on the network can stand one up —
        /// the snapshot runner and the tests both need a machine that answers,
        /// and neither can put one on this Mac's wifi.
        public init(state: String, progress: Int, progressSource: String?, filename: String,
                    timeRemaining: Double?, tempNozzle: Double?, tempBed: Double?, type: String,
                    actuals: Actuals? = nil, loaded: [LoadedSlot]? = nil, fault: String? = nil) {
            self.state = state; self.progress = progress; self.progressSource = progressSource
            self.filename = filename; self.timeRemaining = timeRemaining
            self.tempNozzle = tempNozzle; self.tempBed = tempBed; self.type = type
            self.actuals = actuals; self.loaded = loaded; self.fault = fault
        }

        /// The layer pair as whole numbers, when the printer gave both.
        public var layers: (current: Int, total: Int)? {
            guard let layer, let totalLayers, layer.isFinite, totalLayers.isFinite,
                  totalLayers > 0, layer >= 0 else { return nil }
            return (Int(layer.rounded()), Int(totalLayers.rounded()))
        }
    }

    /// What has just gone wrong with a printer, and what to remember for next
    /// time.
    ///
    /// `lib/printer-alerts.js` — the thresholds, the cooldowns and the stall
    /// clock, all of it. `enable` replaces the module's Telegram toggles,
    /// because the transport here is a notification on the machine the shop is
    /// sitting at: a shop with no bot would otherwise be told nothing at all,
    /// including that its printer went offline mid-print at two in the morning.
    public func printerAlerts(was: [String: JSONValue], now current: [String: JSONValue],
                              settings: [String: JSONValue], machines: [JSONValue],
                              state: JSONValue, enable: Alerting,
                              at: Date = Date()) throws -> PrinterAlerts {
        try runtime.call2(
            "KhaytPrinterAlerts.computePrinterAlerts(ARG0, ARG1, ARG2, ARG3,"
          + " { alertState: ARG4, machines: ARG5, enable: ARG6 })",
            [.object(was), .object(current), .object(settings), .number(at.timeIntervalSince1970 * 1000),
             state, .array(machines),
             .object(["error": .bool(enable.error), "offline": .bool(enable.offline),
                      "stall": .bool(enable.stall), "runout": .bool(enable.runout)])],
            as: PrinterAlerts.self)
    }

    /// Which of the three a caller wants to hear about.
    public struct Alerting: Sendable, Decodable, Equatable {
        public var error: Bool
        public var offline: Bool
        public var stall: Bool
        /// A spool that ran out mid-print. Missing from this struct until Sep
        /// 2026, so `printer-alerts` read it as off and a runout on the Mac
        /// raised nothing at all.
        public var runout: Bool
        /// The module's own defaults: a machine that faulted, went quiet or ran
        /// out of filament is worth interrupting somebody for; a print that has
        /// not moved might just be a long layer.
        public static let sensible = Alerting(error: true, offline: true, stall: false, runout: true)
        public init(error: Bool, offline: Bool, stall: Bool, runout: Bool = true) {
            self.error = error; self.offline = offline; self.stall = stall; self.runout = runout
        }
    }

    /// Which alert types to compute: what the Mac notification wants, plus
    /// whatever Telegram or ntfy asked for — `lib/alert-routes.js`.
    public func alertEnable(settings: [String: JSONValue]) throws -> Alerting {
        try runtime.call2("KhaytAlertRoutes.enable(ARG0)", [.object(settings)], as: Alerting.self)
    }

    public struct AlertRoutes: Decodable, Sendable, Equatable {
        public var telegram: Bool
        public var ntfy: Bool
        public init(telegram: Bool, ntfy: Bool) { self.telegram = telegram; self.ntfy = ntfy }
    }

    /// Which channels one alert goes to, from the shop's switches.
    public func alertRoutes(type: String, settings: [String: JSONValue]) throws -> AlertRoutes {
        try runtime.call2("KhaytAlertRoutes.routes(ARG0, ARG1)", [.string(type), .object(settings)],
                          as: AlertRoutes.self)
    }

    /// Which channels may carry a print notice's job title and file name
    /// (`KhaytAlertRoutes.noticeNames`): none unless the shop ticked it.
    public func alertNoticeNames(settings: [String: JSONValue]) throws -> AlertRoutes {
        try runtime.call2("KhaytAlertRoutes.noticeNames(ARG0)", [.object(settings)], as: AlertRoutes.self)
    }

    public struct NtfyRequest: Decodable, Sendable, Equatable {
        public let url: String
        public let headers: [String: String]
        public let body: String
        public init(url: String, headers: [String: String], body: String) {
            self.url = url; self.headers = headers; self.body = body
        }
    }

    /// The ntfy request for one alert, or nil when ntfy is not set up.
    public func ntfyRequest(type: String, title: String, body: String,
                            settings: [String: JSONValue]) throws -> NtfyRequest? {
        let raw = try runtime.call2("KhaytAlertRoutes.ntfyRequest({ type: ARG0, title: ARG1, body: ARG2 }, ARG3)",
                                    [.string(type), .string(title), .string(body), .object(settings)],
                                    as: JSONValue.self)
        if case .null = raw { return nil }
        return try JSONDecoder().decode(NtfyRequest.self, from: JSONEncoder().encode(raw))
    }

    /// One head's filament: `lib/loaded-colours.js`'s slot.
    public struct LoadedSlot: Codable, Sendable, Hashable {
        public let slot: Int
        public let hex: String
        public let material: String
        /// Its sensor reports it run out (`lib/head-map.js fromU1`): EMPTY,
        /// whatever colour the printer still remembers for it.
        public var runout: Bool? = nil
        public init(slot: Int, hex: String, material: String, runout: Bool? = nil) {
            self.slot = slot; self.hex = hex; self.material = material; self.runout = runout
        }
    }

    /// Whether one model can start with what is loaded, and what it lacks.
    public struct LoadedFit: Decodable, Sendable, Equatable {
        public let known: Bool
        public let fits: Bool
        public let swaps: Int
        public let matched: [Matched]
        public let missing: [Missing]
        public struct Matched: Decodable, Sendable, Equatable {
            public let hex: String
            public let slot: Int
            public let deltaE: Double
        }
        public struct Missing: Decodable, Sendable, Equatable {
            public let hex: String
            public let nearest: Int?
            public let deltaE: Double?
        }
    }

    /// The ids of the library rows that can start now on a machine with this
    /// loaded. Rows are the book's own `printFiles` records.
    public func readyToPrint(_ rows: [JSONValue], loaded: [LoadedSlot]) throws -> [String] {
        let slots = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(loaded))
        return try runtime.call2("""
        ARG0.filter(function (m) { return m && m.id && KhaytLoadedColours.fit(m, ARG1).fits; })
             .map(function (m) { return String(m.id); })
        """, [.array(rows), slots], as: [String].self)
    }

    /// One machine's waiting jobs, grouped by colour: `lib/swap-queue.js`.
    ///
    /// A PROPOSAL, like the scheduler's: it returns an order and what it saves
    /// against the order given, and writes nothing. `jobs` are in the current
    /// order, each `{ id, colors: [{hex}], material, printTime (hours),
    /// dueDate, priorityLevel, priority }`.
    public func swapQueue(jobs: [JSONValue], loaded: [LoadedSlot], heads: Int,
                          swapMinutes: Double, startHours: Double,
                          now: Date = Date()) throws -> SwapQueue {
        let slots = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(loaded))
        return try runtime.call2(
            "KhaytSwapQueue.plan(ARG0, { loaded: ARG1, heads: ARG2, swapMinutes: ARG3, startHours: ARG4, now: ARG5 })",
            [.array(jobs), slots, .number(Double(heads)), .number(swapMinutes), .number(startHours),
             .number(now.timeIntervalSince1970 * 1000)],
            as: SwapQueue.self)
    }

    /// The shop's minutes per spool change, or the rule's own default — read
    /// from the rule rather than copied, so the two cannot disagree.
    public func swapMinutes(settings: [String: JSONValue]) throws -> Double {
        try runtime.call2("KhaytSwapQueue.swapMinutesFrom(ARG0)", [.object(settings)], as: Double.self)
    }

    /// What grouping one machine's queue by colour would do.
    public struct SwapQueue: Decodable, Sendable, Equatable {
        /// Job ids in the proposed order. The current order when nothing
        /// better keeps every promise.
        public let order: [String]
        public let changed: Bool
        public let swapMinutes: Double
        public let heads: Int
        /// False when the machine reports nothing loaded and nobody typed it:
        /// every colour then counts as a load, in both orders alike.
        public let loadedKnown: Bool
        public let current: Tally
        public let proposed: Tally
        public let saved: Tally
        public let jobs: [Job]

        public struct Tally: Decodable, Sendable, Equatable {
            public let swaps: Int
            public let minutes: Double
        }

        public struct Job: Decodable, Sendable, Equatable {
            public let id: String
            public let position: Int
            public let was: Int
            /// False when the job's models carry no colours: nothing counted.
            public let known: Bool
            public let swapsNow: Int
            public let swapsPlanned: Int
            public let delta: Int
            public let minutesDelta: Double
            /// Hours from now until it comes off, swap time included — in
            /// the current order, and in the proposed one.
            public let finishHoursNow: Double
            public let finishHours: Double
        }
    }

    /// One model against what is loaded.
    public func loadedFit(_ row: JSONValue, loaded: [LoadedSlot]) throws -> LoadedFit {
        let slots = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(loaded))
        return try runtime.call2("KhaytLoadedColours.fit(ARG0, ARG1)", [row, slots], as: LoadedFit.self)
    }

    /// Mark a job as not business, or as business again, through the shared
    /// setter (`lib/business-scope.js`), which removes the field rather than
    /// writing `false` — the shape the other app writes.
    /// Finished jobs charged nothing that still count as trade —
    /// `lib/attention.js`'s `selectUnpricedFinished`.
    public func unpricedFinished(orders: [JSONValue]) throws -> DashboardFacts.Unpriced {
        try runtime.call2("KhaytAttention.selectUnpricedFinished(ARG0)", [.array(orders)],
                          as: DashboardFacts.Unpriced.self)
    }

    public func setNonBusiness(_ order: JSONValue, on: Bool) throws -> JSONValue {
        try runtime.call2("KhaytBusinessScope.setNonBusiness(ARG0, ARG1)", [order, .bool(on)],
                          as: JSONValue.self)
    }

    /// One HTTP call to a smart plug, as `lib/smart-plug.js` builds it.
    public struct PlugRequest: Decodable, Sendable, Equatable {
        public let method: String
        public let url: String
        public let headers: [String: String]
        public let body: String?
    }

    /// What a plug said: on, off or unknown, and its draw when it measures one.
    public struct PlugState: Decodable, Sendable, Equatable {
        public let on: Bool?
        public let watts: Double?
        public init(on: Bool?, watts: Double?) { self.on = on; self.watts = watts }
    }

    /// The request that reads (`status`) or switches (`on`/`off`) a machine's
    /// plug, or nil when it has none usable. `machine` must carry the plug's
    /// secrets OPENED — the caller opens them at the point of use.
    public func plugRequest(machine: JSONValue, action: String) throws -> PlugRequest? {
        let raw = try runtime.call2("KhaytSmartPlug.request(ARG0, ARG1)", [machine, .string(action)],
                                    as: JSONValue.self)
        if case .null = raw { return nil }
        return try JSONDecoder().decode(PlugRequest.self, from: JSONEncoder().encode(raw))
    }

    public func plugAnswer(machine: JSONValue, answer: JSONValue) throws -> PlugState {
        try runtime.call2("KhaytSmartPlug.readAnswer(ARG0, ARG1)", [machine, answer], as: PlugState.self)
    }

    public struct PlugVerdict: Decodable, Sendable, Equatable {
        public let ok: Bool
        /// A locale key, when refused.
        public let reason: String?
    }

    /// May this printer's power be cut now? `live` is the poller's reading.
    public func plugCanTurnOff(live: JSONValue?) throws -> PlugVerdict {
        try runtime.call2("KhaytSmartPlug.canTurnOff(ARG0)", [live ?? .null], as: PlugVerdict.self)
    }

    /// Is an automatic switch-off due, a print having ended at `finishedAt`?
    public func plugAutoOffDue(machine: JSONValue, live: JSONValue?, finishedAt: Date?, now: Date) throws -> Bool {
        try runtime.call2("KhaytSmartPlug.autoOffDue(ARG0, ARG1, ARG2, ARG3)",
                          [machine, live ?? .null,
                           finishedAt.map { .number($0.timeIntervalSince1970 * 1000) } ?? .null,
                           .number(now.timeIntervalSince1970 * 1000)], as: Bool.self)
    }

    // MARK: - The print library in the cloud

    public struct StorageProvider: Decodable, Sendable, Identifiable, Hashable {
        public let id: String
        public let label: String
        /// A template like `https://{account}.r2.cloudflarestorage.com`, or
        /// empty when the shop types the endpoint itself.
        public let endpoint: String?
        public let region: String?
        public let vars: [Var]
        public let cost: String?
        public let egress: String?
        public let note: String?
        public let recommended: Bool?
        public struct Var: Decodable, Sendable, Hashable {
            public let key: String
            public let label: String
            public let hint: String?
        }
    }

    public func storageProviders() throws -> [StorageProvider] {
        try runtime.call2("KhaytStorageProviders.list()", [], as: [StorageProvider].self)
    }

    public struct ResolvedEndpoint: Decodable, Sendable, Equatable {
        public let ok: Bool
        public let endpoint: String?
        public let region: String?
        public let error: String?
    }

    /// The endpoint and region for a provider, from the one or two things only
    /// the shop knows (an account id, a region).
    public func resolveEndpoint(provider: String, vars: [String: String]) throws -> ResolvedEndpoint {
        try runtime.call2("KhaytStorageProviders.resolveEndpoint(ARG0, ARG1)",
                          [.string(provider), .object(vars.mapValues(JSONValue.string))],
                          as: ResolvedEndpoint.self)
    }

    /// Which provider an endpoint belongs to, for a bucket set up elsewhere.
    public func detectProvider(endpoint: String) throws -> String {
        try runtime.call2("KhaytStorageProviders.detect(ARG0)", [.string(endpoint)], as: String.self)
    }

    public struct TierFile: Codable, Sendable, Equatable {
        public let filename: String
        public let fullPath: String
        public let size: Double
        public let mtimeMs: Double
        public let id: String?
        /// The latest of the import, the last print and the last open, when
        /// the caller knows them — a copied file keeps the download's mtime,
        /// so the mtime alone ages a model imported yesterday by years.
        public var lastUsedMs: Double?
        /// A job not yet finished needs this model: never moved off.
        public var inUse: Bool?
        public init(filename: String, fullPath: String, size: Double, mtimeMs: Double, id: String?,
                    lastUsedMs: Double? = nil, inUse: Bool? = nil) {
            self.filename = filename; self.fullPath = fullPath; self.size = size; self.mtimeMs = mtimeMs; self.id = id
            self.lastUsedMs = lastUsedMs; self.inUse = inUse
        }
    }

    public struct TierPlan: Decodable, Sendable {
        public let candidates: [TierFile]
        public let skipped: [String: Int]
        public let bytes: Double
    }

    /// Which models may leave this Mac now, biggest first.
    public func tierPlan(_ files: [TierFile], policy: JSONValue, now: Date) throws -> TierPlan {
        let rows = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(files))
        return try runtime.call2("KhaytPrintLibraryTier.plan(ARG0, ARG1, ARG2)",
                                 [rows, policy, .number(now.timeIntervalSince1970 * 1000)], as: TierPlan.self)
    }

    /// When each model was last used, and whether an open job needs it, by
    /// item folder — `lib/print-library-tier.js usageFromBook`, the rule the
    /// Electron app runs over the same book (#1716). `orders` is the book's
    /// `printLog` as stored; `dirNames` maps a record id to its item folder
    /// (`LibraryLocation.itemDirName`, which has its own parity guard).
    public struct TierUsage: Decodable, Sendable, Equatable {
        public let lastUsedMs: Double
        public let inUse: Bool
    }

    public func tierUsage(printFiles: [JSONValue], orders: [JSONValue],
                          dirNames: [String: String]) throws -> [String: TierUsage] {
        try runtime.call2("KhaytPrintLibraryTier.usageFromBook(\(Self.tierBook))",
                          [.array(printFiles), .array(orders), .object(dirNames.mapValues(JSONValue.string))],
                          as: [String: TierUsage].self)
    }

    /// The listing with what the book knows folded in — `usageFromBook`, then
    /// the module's own `annotate` — ready for `tierPlan`. ONE rule for both
    /// apps: the Mac's Swift copy of it (#1706) is gone.
    public func tierAnnotate(_ files: [TierFile], printFiles: [JSONValue], orders: [JSONValue],
                             dirNames: [String: String]) throws -> [TierFile] {
        let rows = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(files))
        return try runtime.call2(
            "KhaytPrintLibraryTier.annotate(ARG3, KhaytPrintLibraryTier.usageFromBook(\(Self.tierBook)))",
            [.array(printFiles), .array(orders), .object(dirNames.mapValues(JSONValue.string)), rows],
            as: [TierFile].self)
    }

    /// The book `usageFromBook` reads: ARG0 printFiles, ARG1 orders, ARG2 the
    /// id → folder map. An id the map lacks is its own folder name, as the
    /// module's default is.
    private static let tierBook = "{printFiles: ARG0, orders: ARG1, itemDirName: function (id) { "
        + "return Object.prototype.hasOwnProperty.call(ARG2, id) ? ARG2[id] : String(id); }}"

    /// The sidecar's TEXT, exactly as the other app writes it — the same
    /// function and the same `JSON.stringify`, so field order and all match.
    public func sidecarText(size: Int, sha256: String, key: String, provider: String, at: String) throws -> String {
        try runtime.call2("JSON.stringify(KhaytPrintLibraryTier.makeSidecar({size: ARG0, sha256: ARG1, key: ARG2, provider: ARG3, at: ARG4}))",
                          [.number(Double(size)), .string(sha256), .string(key), .string(provider), .string(at)],
                          as: String.self)
    }

    public struct Sidecar: Codable, Sendable, Equatable {
        public let v: Int
        public let size: Double
        public let sha256: String
        public let key: String
        public let provider: String?
        public let at: String?
    }

    /// A sidecar's fields, or nil when it is not one this app can trust.
    public func parseSidecar(_ text: String) throws -> Sidecar? {
        let raw = try runtime.call2("KhaytPrintLibraryTier.parseSidecar(ARG0)", [.string(text)], as: JSONValue.self)
        if case .null = raw { return nil }
        return try JSONDecoder().decode(Sidecar.self, from: JSONEncoder().encode(raw))
    }

    /// `match`, `mismatch` or `unusable` (a multipart etag, which is not an MD5).
    public func etagVerdict(etag: String?, md5: String) throws -> String {
        try runtime.call2("KhaytPrintLibraryTier.etagVerdict(ARG0, ARG1)",
                          [etag.map(JSONValue.string) ?? .null, .string(md5)], as: String.self)
    }

    public struct Verdict: Decodable, Sendable { public let ok: Bool; public let error: String }

    /// Did the bytes that came back match what went up — size, then SHA-256?
    public func verifyRehydrate(_ side: Sidecar, size: Int, sha256: String) throws -> Verdict {
        let raw = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(side))
        return try runtime.call2("KhaytPrintLibraryTier.verifyRehydrate(ARG0, ARG1, ARG2)",
                                 [raw, .number(Double(size)), .string(sha256)], as: Verdict.self)
    }

    public func formatBytes(_ n: Double) throws -> String {
        try runtime.call2("KhaytPrintLibraryTier.formatBytes(ARG0)", [.number(n)], as: String.self)
    }

    public struct PrinterAlerts: Decodable, Sendable {
        public let alerts: [Alert]
        /// The cooldown and stall bookkeeping, opaque and owned by the module.
        /// The caller's only job is to hand the same value back next time.
        public let state: JSONValue

        public struct Alert: Decodable, Sendable, Hashable, Identifiable {
            public var id: String { machineId + ":" + type }
            public let machineId: String
            /// `offline`, `error` or `stall`.
            public let type: String
            /// The module's own sentence. Read for the log; the Mac writes its
            /// own for the notification, because this one is English.
            public let message: String
            public let state: String
            public let filename: String
            public let progress: Double
        }
    }

    // MARK: - What the printer itself remembers

    /// The machine's own job history, mapped.
    ///
    /// `lib/moonraker-history.js`, and the mapping is where the corrections
    /// are: a toolchanger reports `filament_type` once per TOOL, quoted, so a
    /// four-head job reads as a material nobody stocks and the abrasiveness
    /// match misses it entirely. The slicer's thumbnails are dropped here too —
    /// a hundred base64 previews in a store file that syncs is not a history.
    public func printerHistoryJobs(_ raw: [String: JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytMoonrakerHistory.mapJobs(ARG0)", [.object(raw)], as: [JSONValue].self)
    }

    /// Old jobs and new, by job id, newest first. Importing twice adds nothing.
    public func mergePrinterHistory(_ existing: [JSONValue], _ incoming: [JSONValue]) throws -> [JSONValue] {
        try runtime.call2("KhaytMoonrakerHistory.merge(ARG0, ARG1)",
                          [.array(existing), .array(incoming)], as: [JSONValue].self)
    }

    /// What has gone through the machine since a date. `""` means all of it.
    public func printerHistoryTotals(_ jobs: [JSONValue], since: String) throws -> HistoryTotals {
        try runtime.call2("KhaytMoonrakerHistory.totalsSince(ARG0, ARG1)",
                          [.array(jobs), .string(since)], as: HistoryTotals.self)
    }

    public struct HistoryTotals: Decodable, Sendable {
        public let grams: Double
        public let hours: Double
        public let jobs: Int
    }

    /// The shop's book as a file it can hand to somebody else.
    ///
    /// `redactSecrets` is not optional here, and there is no second method
    /// without it. A store copy carries the shop's credentials — which is right
    /// for a backup, where they never leave the Mac, and wrong for a file
    /// emailed to an accountant. The redaction is `lib/store.js`'s, including
    /// the data-driven sweep over shipping and BNPL providers that exists so
    /// that adding a carrier does not quietly export the next one's key.
    public func redactedExport(_ store: [String: JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytStore.buildExportPayload(ARG0, { redactSecrets: true })",
                          [.object(store)], as: [String: JSONValue].self)
    }

    /// Is this file a Khayt store, and is it whole?
    ///
    /// The question a restore has to answer BEFORE it destroys anything.
    /// `looksLikeStore` is the half that matters most: `normalizeStoreSnapshot`
    /// SALVAGES — handed a file that is not ours it recognises nothing and
    /// returns a truthy empty object — so "did it parse" was never the test.
    /// The renderer's own restore refused a falsy snapshot and nothing else,
    /// and picking the wrong `.json` in Settings → Import was enough to zero
    /// all thirty-one collections under a "restored successfully" toast.
    ///
    /// Both halves are asked, and both must pass: a file that is recognisably
    /// ours but whose `printLog` is a string is a truncated or hand-edited
    /// backup, and a shop restoring one wants to be told, not salvaged.
    public func storeIsRestorable(_ snapshot: [String: JSONValue]) throws -> RestoreVerdict {
        try runtime.call2(
            "(function (s) {"
          + "  if (!KhaytStoreValidate.looksLikeStore(s))"
          + "    return { ok: false, ours: false, errors: [], warnings: [] };"
          + "  var v = KhaytStoreValidate.validateStoreSnapshot(s);"
          + "  return { ok: !!v.ok, ours: true, errors: v.errors || [], warnings: v.warnings || [] };"
          + "})(ARG0)",
            [.object(snapshot)], as: RestoreVerdict.self)
    }

    /// What `storeIsRestorable` found.
    public struct RestoreVerdict: Decodable, Sendable {
        /// Safe to put in place of the shop's book.
        public let ok: Bool
        /// It is a Khayt store. False means the shop picked the wrong file,
        /// which is a different sentence from "your backup is damaged".
        public let ours: Bool
        public let errors: [String]
        public let warnings: [String]
    }

    // MARK: - Who the shop's customers are

    /// A customer's name, in the language the shop writes.
    ///
    /// Not the interface language. `read` tries the language asked for ONLY if
    /// the shop writes in it, then the shop's own languages, then anything
    /// filled in at all — so an English interface shows a Turkish shop its
    /// Turkish name rather than the stale `nameEn` from setup.
    public func customerName(_ client: JSONValue, language: String,
                             settings: [String: JSONValue]) throws -> String {
        try runtime.call2("(KhaytContentLanguages.read(ARG0, 'name', ARG1, ARG2) || '')",
                          [client, .string(language), .object(settings)], as: String.self)
    }

    /// The other language's name, straight from the module.
    ///
    /// NOT deduped: a record with one name filled in comes back with the SAME
    /// string, because the fallback has already put that one field in both.
    /// `customerNames` blanks it for a caller that wants a second line;
    /// this one hands back what the module said.
    public func customerAltName(_ client: JSONValue, language: String,
                                settings: [String: JSONValue]) throws -> String {
        try runtime.call2("(KhaytContentLanguages.readAlt(ARG0, 'name', ARG1, ARG2) || '')",
                          [client, .string(language), .object(settings)], as: String.self)
    }

    // MARK: - The catalogue

    /// What a product costs to sell, and why that number and not another.
    ///
    /// `lib/product-price.js`. A typed `priceOverride` beats everything,
    /// including rounding — and ZERO is a real override (a giveaway, a sample,
    /// a part priced inside a bundle), so the test is "is there a number here",
    /// never "is it truthy".
    public func productPrice(_ product: JSONValue, basePrice: Double) throws -> ProductPrice {
        try runtime.call2("KhaytProductPrice.finalPrice(ARG0, ARG1)",
                          [product, .number(basePrice)], as: ProductPrice.self)
    }

    public struct ProductPrice: Decodable, Sendable, Hashable {
        public let base: Double
        public let final: Double
        /// `override`, `rounded` or `base`.
        public let source: String
    }

    // MARK: - What an item is counted in

    /// Every inventory item's unit and what follows from it, keyed by item id.
    ///
    /// One call per book, like `machineKinds`. The module decides — including
    /// that an item with no unit is genuinely grams rather than an unknown, and
    /// that a unit this build has not learned reads as grams rather than
    /// dropping the row off the shelf.
    public func inventoryUnits(_ items: [JSONValue],
                               settings: [String: JSONValue]) throws -> [String: InventoryUnit] {
        try runtime.call2("""
            (function (rows, settings) {
              var out = {};
              rows.forEach(function (item) {
                var unit = KhaytInventoryUnits.unitOf(item);
                var spec = KhaytInventoryUnits.spec(unit);
                var keys = KhaytInventoryUnits.keysFor(unit);
                var rate = KhaytInventoryUnits.costPerRateUnit(
                  item && item.cost, item && item.spoolWeight, unit);
                out[String((item && item.id) || '')] = {
                  unit: unit, unitKey: keys.unit, rateKey: keys.rate,
                  measure: spec.measure, decimals: spec.decimals,
                  low: KhaytInventoryUnits.lowThreshold(item, settings),
                  rate: rate ? rate.value : null
                };
              });
              return out;
            })(ARG0, ARG1)
            """, [.array(items), .object(ruleSettings(settings))], as: [String: InventoryUnit].self)
    }

    /// The units a shop can choose from, for the picker.
    public func inventoryUnitChoices() throws -> [InventoryUnit] {
        try runtime.call2("""
            KhaytInventoryUnits.UNITS.map(function (unit) {
              var spec = KhaytInventoryUnits.spec(unit), keys = KhaytInventoryUnits.keysFor(unit);
              return {unit: unit, unitKey: keys.unit, rateKey: keys.rate,
                      measure: spec.measure, decimals: spec.decimals,
                      low: spec.low, rate: null};
            })
            """, [], as: [InventoryUnit].self)
    }

    public struct InventoryUnit: Decodable, Sendable, Hashable, Identifiable {
        /// `g` | `ml` | `sheet`
        public let unit: String
        public let unitKey: String
        /// What a price is quoted PER — `kg`, `L`, `sheet`. This is the one
        /// place the gram assumption was load bearing rather than cosmetic:
        /// `costPerKilo` on a bottle of resin answered in the wrong
        /// denominator and called it a kilo.
        public let rateKey: String
        /// `mass` | `volume` | `count`
        public let measure: String
        /// How many decimals a quantity is worth writing. Half a sheet is real;
        /// half a gram is not.
        public let decimals: Int
        /// What counts as low, in this item's own unit.
        public let low: Double
        /// What one `rate` unit of it cost, or nil where that is not knowable —
        /// it needs what the item held when it ARRIVED, never what is left.
        public let rate: Double?
        public var id: String { unit }
    }

    // MARK: - What kind of machine this is

    /// Every machine's kind, resolved in ONE crossing.
    ///
    /// The module decides — including the two decisions it would be easy to
    /// re-make in Swift and get subtly wrong: that a machine with no `kind` is
    /// genuinely a filament printer rather than an unknown, and that a kind
    /// this build has not learned is drawn as one rather than not drawn at all.
    /// A newer Khayt writing `kind: "waterjet"` into a synced book must not
    /// make a machine vanish from an older one.
    ///
    /// One call per book, like `printerProfiles`: this is read in view bodies,
    /// and a hop into JavaScript per machine per redraw is a hop for a constant.
    public func machineKinds(_ machines: [JSONValue]) throws -> [String: MachineKind] {
        try runtime.call2("""
            (function (rows) {
              var out = {};
              rows.forEach(function (m) {
                var kind = KhaytMachineKinds.kindOf(m);
                var spec = KhaytMachineKinds.spec(kind);
                var keys = KhaytMachineKinds.keysFor(kind);
                out[String((m && m.id) || '')] = {
                  kind: kind, nameKey: keys.name,
                  consumable: spec.consumable, unit: spec.unit,
                  consumableKey: keys.consumable, unitKey: keys.unit,
                  layered: spec.layered, polled: spec.polled,
                  specs: spec.specs,
                  wear: keys.wear
                };
              });
              return out;
            })(ARG0)
            """, [.array(machines)], as: [String: MachineKind].self)
    }

    /// The kinds a shop can choose from, for the picker.
    public func machineKindChoices() throws -> [MachineKind] {
        try runtime.call2("""
            KhaytMachineKinds.KINDS.map(function (kind) {
              var spec = KhaytMachineKinds.spec(kind), keys = KhaytMachineKinds.keysFor(kind);
              return {kind: kind, nameKey: keys.name, consumable: spec.consumable,
                      unit: spec.unit, consumableKey: keys.consumable, unitKey: keys.unit,
                      layered: spec.layered, polled: spec.polled, specs: spec.specs,
                      wear: keys.wear};
            })
            """, [], as: [MachineKind].self)
    }

    public struct MachineKind: Decodable, Sendable, Hashable, Identifiable {
        /// `fdm` | `resin` | `uv` | `laser` | `cnc`
        public let kind: String
        public let nameKey: String
        /// `filament` | `resin` | `ink` | `sheet` | `stock`
        public let consumable: String
        /// `g` | `ml` | `sheet` — RECORDED, not yet acted on. Khayt's stock,
        /// deduction, waste and reorder rules are written in grams, and
        /// teaching them a second unit changes how a shop's costs are counted.
        /// This is here so that work has something to read.
        public let unit: String
        public let consumableKey: String
        public let unitKey: String
        public let layered: Bool
        /// Whether any protocol in this repo can ask a machine of this kind
        /// what it is doing. False is not an apology — it is what stops a laser
        /// cutter being drawn as a printer that is failing to answer.
        public let polled: Bool
        public let specs: [String]
        public let wear: [Wear]
        public var id: String { kind }

        public struct Wear: Decodable, Sendable, Hashable, Identifiable {
            public let part: String
            public let label: String
            public let unit: String
            public var id: String { part }
        }

        /// Whether a spec row is worth showing for this kind. A laser has no
        /// extruder, and Khayt used to tell it its nozzle was 0.4 mm.
        public func shows(_ field: String) -> Bool { specs.contains(field) }
    }

    // MARK: - The kiosk

    /// One card per machine for a screen across the shop: `lib/kiosk.js`.
    ///
    /// `live` is the band's shape — `{ progress, timeRemaining }` for a printer
    /// that is printing, `{ error }` for one that is not answering — so the
    /// card reads the printer's own progress where there is one and the clock
    /// against the estimate where there is not.
    public func kiosk(machines: [JSONValue], orders: [JSONValue],
                      live: [String: JSONValue], mode: String,
                      now: Date) throws -> [KioskCard] {
        try runtime.call2("""
            (function (a) { return KhaytKiosk.cards(a); })(ARG0)
            """,
            [.object([
                "machines": .array(machines), "orders": .array(orders),
                "live": .object(live), "mode": .string(mode),
                "now": .number(now.timeIntervalSince1970 * 1000),
            ])],
            as: [KioskCard].self)
    }

    public struct KioskCard: Decodable, Sendable, Hashable, Identifiable {
        public var id: String { machineId }
        public let machineId: String
        public let name: String
        /// Empty when it would only repeat the name.
        public let model: String
        /// The job's status, `idle`, or `busy` — printing something the book
        /// has no job for.
        public let state: String
        /// The printer did not answer its last polls.
        public let offline: Bool
        public let orderId: String
        public let project: String
        /// Empty in a mode with no customers.
        public let clientId: String
        public let clientLabel: String
        public let dueDate: String
        /// `printer`, `estimate` or `none` — where `pct` came from.
        public let source: String
        /// 0–100, for the bar. Nil when nothing is known.
        public let pct: Double?
        public let remainingMinutes: Double?
        /// How far past its estimate a print still running is. The bar stops at
        /// 100; this does not.
        public let overrunMinutes: Double
        public let totalHours: Double?
    }

    // MARK: - The next 48 hours on the machines

    /// The band: what each machine is doing, what is queued behind it, and
    /// where the gaps are.
    ///
    /// `now` crosses as a number rather than being read inside the module, the
    /// same as `scheduling` — a band computed from a clock cannot be tested and
    /// cannot be reproduced from a screenshot.
    public func machineBand(machines: [JSONValue], orders: [JSONValue],
                            inventory: [JSONValue], live: [String: JSONValue],
                            now: Date, hours: Double) throws -> MachineBand {
        try runtime.call2("""
            (function (a) { return KhaytMachineBand.band(a); })(ARG0)
            """,
            [.object([
                "machines": .array(machines), "orders": .array(orders),
                "inventory": .array(inventory), "live": .object(live),
                "now": .number(now.timeIntervalSince1970 * 1000),
                "hours": .number(hours),
            ])],
            as: MachineBand.self)
    }

    public struct MachineBand: Decodable, Sendable, Hashable {
        /// When the window opens, epoch milliseconds. The screen reads its
        /// clock marks off THIS rather than off `Date()` at draw time — the
        /// band is recomputed once a minute and a ruler drawn from a different
        /// instant than the blocks would drift against them between ticks.
        public let from: Double
        public let minutes: Double
        public let hours: Double
        public let rows: [Row]
        /// How many machines the totals below are actually over. A shop looking
        /// at "46% utilised" with a printer offline is reading a figure about
        /// two machines that looks like one about three, so the screen says so.
        public let countedMachines: Int
        public let unknownMachines: Int
        public let capacityMinutes: Double
        public let bookedMinutes: Double
        /// Hours the shop has booked its machines OUT of action for.
        ///
        /// Not booked and not free. `utilised` is measured against what is
        /// left after these, because an hour spent servicing a printer is not
        /// an hour the shop failed to sell — charging it to the denominator
        /// makes a shop look idle for the thing that keeps its machines
        /// working.
        public let downMinutes: Double
        public let freeMinutes: Double
        public let utilised: Double

        public struct Row: Decodable, Sendable, Hashable, Identifiable {
            public let machineId: String
            public let name: String
            /// `printing` | `queued` | `down` | `free`
            public let state: String
            /// False for a machine Khayt cannot ask. Such a row draws no blocks
            /// and is left out of the totals — see `lib/machine-band.js`.
            public let known: Bool
            public let blocks: [Block]
            public let gaps: [Gap]
            public let bookedMinutes: Double
            /// Out of action for maintenance, inside the window.
            public let downMinutes: Double
            public let freeMinutes: Double
            public let overrunMinutes: Double
            public let runningOrderId: String?
            public var id: String { machineId }
        }

        public struct Block: Decodable, Sendable, Hashable, Identifiable {
            public let orderId: String
            /// `printing` | `queued` | `blocked` | `down`
            ///
            /// `down` is a maintenance window the shop booked, not work: it has
            /// no order, its `title` is whatever note the shop wrote, and it is
            /// counted in neither the booked hours nor the free ones.
            public let kind: String
            /// True for everything behind the running job. Nothing schedules
            /// those; they are laid end to end, and a shop that reads a
            /// projection as a promise will plan a delivery around it.
            public let projected: Bool
            public let title: String
            public let startMinute: Double
            public let endMinute: Double
            public let minutes: Double
            public let clippedStart: Bool
            public let clippedEnd: Bool
            public let beforeMinutes: Double
            public let afterMinutes: Double
            /// Past the window entirely: named so a shop can see what it just
            /// missed, drawn nowhere, counted in nothing.
            public let beyond: Bool
            public let shortfall: Shortfall?
            public var id: String { orderId }
        }

        public struct Shortfall: Decodable, Sendable, Hashable {
            public let material: String
            public let needs: Double
            public let has: Double
            public let short: Double
        }

        public struct Gap: Decodable, Sendable, Hashable {
            public let startMinute: Double
            public let minutes: Double
        }
    }

    /// What a product's parts add up to: hours, grams and the materials.
    public func productSpecs(_ product: JSONValue) throws -> ProductSpecs {
        let specs = CatalogueSpecs.specs(of: product)
        return ProductSpecs(printHours: specs.printHours, weightGrams: specs.weightGrams,
                            material: specs.material)
    }

    public struct ProductSpecs: Decodable, Sendable, Hashable {
        public init(printHours: Double?, weightGrams: Double?, material: String) {
            self.printHours = printHours; self.weightGrams = weightGrams
            self.material = material
        }
        public let printHours: Double?
        public let weightGrams: Double?
        public let material: String
    }

    /// Every product's name, price and specs in one crossing.
    ///
    /// One call for the whole catalogue rather than three per row — the same
    /// reason `customerNames` exists.
    public func catalogue(_ products: [JSONValue], language: String,
                          settings: [String: JSONValue]) throws -> [CatalogueRow] {
        // THE SPECS ARE WORKED OUT HERE, in `CatalogueSpecs`, and handed in
        // beside each row — which is what lets the module leave the bundle.
        // Price and the language pick stay where they are; one rule each.
        let specs: [JSONValue] = products.map { product in
            let s = CatalogueSpecs.specs(of: product)
            return .object(["printHours": s.printHours.map(JSONValue.number) ?? .null,
                            "weightGrams": s.weightGrams.map(JSONValue.number) ?? .null,
                            "material": .string(s.material)])
        }
        return try runtime.call2("""
            (function (rows, lang, settings, allSpecs) {
              return rows.map(function (p, i) {
                var price = KhaytProductPrice.finalPrice(p, +p.basePrice || 0);
                var specs = allSpecs[i];
                return {
                  id: String(p.id || ''),
                  name: KhaytContentLanguages.read(p, 'name', lang, settings) || '',
                  description: KhaytContentLanguages.read(p, 'description', lang, settings) || '',
                  base: price.base, final: price.final, source: price.source,
                  // The module picks the key; this app translates it. Passing a
                  // translator that returns its own argument is what turns
                  // `describe` from a sentence into a decision — and the
                  // decision is the part that must not be made twice.
                  reason: KhaytProductPrice.describe(price, function (k) { return k; }),
                  margin: p.defaultMargin == null ? null : +p.defaultMargin,
                  printHours: specs.printHours, weightGrams: specs.weightGrams,
                  material: specs.material,
                  parts: (p.parts || []).length,
                  // A data URI or nothing. Only `data:image/` is passed on: the
                  // record is the shop's own, but a `thumbnail` holding a
                  // `file:` or `http:` URL would make every catalogue cell a
                  // request, and one of them a tracking pixel.
                  thumbnail: (typeof p.thumbnail === 'string'
                    && p.thumbnail.slice(0, 11) === 'data:image/') ? p.thumbnail : '',
                  group: String(p.group || '')
                };
              });
            })(ARG0, ARG1, ARG2, ARG3)
            """,
                          [.array(products), .string(language), .object(ruleSettings(settings)),
                           .array(specs)],
                          as: [CatalogueRow].self)
    }

    public struct CatalogueRow: Decodable, Sendable, Hashable, Identifiable {
        public let id: String
        public let name: String
        public let description: String
        public let base: Double
        public let final: Double
        public let source: String
        /// The locale key for why this price and not another, chosen by
        /// `lib/product-price.js`'s own `describe` — not re-derived here.
        public let reason: String
        public let margin: Double?
        public let printHours: Double?
        public let weightGrams: Double?
        public let material: String
        public let parts: Int
        /// The shop's photo of the thing, as a data URI, or empty.
        ///
        /// Carried on the row rather than fetched per cell: it is already in
        /// the record the catalogue was built from, and a grid that goes back
        /// to the store once per product is a grid that stutters.
        public let thumbnail: String
        /// What the shop files this under. The grid groups by it.
        public let group: String
        /// Planned profit per printer hour, from `profitPerHour`. Not part of
        /// what `catalogue` returns — the host fills it in once the ranking has
        /// been worked out, so the table can sort on it like any other column.
        /// Nil for a product with no price or no hours.
        public var perHour: Double?

        public init(id: String, name: String, description: String, base: Double, final: Double,
                    source: String, reason: String, margin: Double?, printHours: Double?,
                    weightGrams: Double?, material: String, parts: Int,
                    thumbnail: String = "", group: String = "", perHour: Double? = nil) {
            self.id = id; self.name = name; self.description = description
            self.base = base; self.final = final; self.source = source
            self.reason = reason
            self.margin = margin; self.printHours = printHours; self.weightGrams = weightGrams
            self.material = material; self.parts = parts
            self.thumbnail = thumbnail; self.group = group
            self.perHour = perHour
        }
    }

    // MARK: - What the cloud holds

    /// Every collection a store carries — `ARRAY_COLLECTIONS` from
    /// `lib/store-validate.js`, read rather than listed a second time. A
    /// comparison that did not know about a collection would report two books
    /// as agreeing about it.
    public func storeCollections() throws -> [String] {
        try runtime.call2("KhaytStoreValidate.ARRAY_COLLECTIONS", [], as: [String].self)
    }

    /// Fold a chain of deltas onto a base, the way a pull does.
    ///
    /// `KhaytSync.applyDeltas` MUTATES the snapshot and returns a report, so
    /// the folded store is returned explicitly here — a rule that mutates and
    /// does not return has done its work inside JavaScriptCore and thrown it
    /// away, which is a trap this app has already fallen into once.
    ///
    /// `appendOnly: []` matches `foldDeltas` in cloud-backend.js exactly.
    /// AND IT SAYS WHAT IT DID. `applyDeltas` returns `{applied, skipped,
    /// removed}` and the first version of this threw that away — so a fold that
    /// applied NOTHING was indistinguishable from one that worked, and the
    /// comparison built on it would have reported the whole book as "newer
    /// here" with nothing to say otherwise. A number nobody can check is not
    /// evidence.
    /// What this device holds that the cloud does not, ready to send.
    ///
    /// One crossing, and the rule on the other side of it is
    /// `lib/cloud-outbox.js` — deliberately NOT the desktop's
    /// `changesSincePush`, which measures against a cursor this app never
    /// wrote and would happily send a stale record over a newer one. See the
    /// module's own note.
    /// The whole store, with every credential masked, as the cloud may hold it.
    ///
    /// Not a courtesy: a host that reads the store from DISK holds the real
    /// `__enc__` secrets, where the desktop's renderer is handed masks and has
    /// always pushed masks. See `forCloud` in `lib/cloud-outbox.js`.
    public func storeForCloud(_ store: [String: JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytCloudOutbox.forCloud(ARG0)", [.object(store)],
                          as: [String: JSONValue].self)
    }

    /// What a phone on the LAN is handed: `storeForCloud`, and the PIN
    /// hashes masked too (`KhaytCloudOutbox.forPhone`).
    public func storeForPhone(_ store: [String: JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytCloudOutbox.forPhone(ARG0)", [.object(store)],
                          as: [String: JSONValue].self)
    }

    public func changesToSend(local: [String: JSONValue],
                              server: [String: JSONValue]) throws -> Outbox {
        try runtime.call2("KhaytCloudOutbox.changesToSend(ARG0, ARG1)",
                          [.object(local), .object(server)], as: Outbox.self)
    }

    /// Merge the cloud's store into this device's book.
    ///
    /// `lib/cloud-inbox.js`, which is the desktop's own `pullMerge` — the same
    /// rule, not a second one. It decides record by record with the higher-rev
    /// rule, adds to the ledgers rather than overwriting them, and does not
    /// touch settings at all.
    ///
    /// THE STORE COMES BACK. The rule mutates the object it is handed, and what
    /// it is handed on this side of the bridge is a copy — so a merge whose
    /// result was dropped would look exactly like a merge that found nothing.
    /// An incoming book (a restore) keeps what belongs to THIS computer:
    /// its slicer settings always, and a device-private value (the ntfy
    /// topic, a webhook URL) wherever the incoming one is only the mask —
    /// `lib/store-secret-paths.js keepMachineLocal`, the shop's decision of
    /// Sep 24 2026 (SEC-011/SEC-014).
    public func keepMachineLocal(local: [String: JSONValue], incoming: [String: JSONValue],
                                 mask: String = "__KHAYT_MASKED__") throws -> [String: JSONValue] {
        try runtime.call2("globalThis.KhaytStoreSecretPaths.keepMachineLocal(ARG0, ARG1, ARG2)",
                          [.object(local), .object(incoming), .string(mask)], as: [String: JSONValue].self)
    }

    /// Tell the shared rule the rev at which this device last agreed with the
    /// cloud on each record (`collection:id` → rev) — `KhaytSync.markSynced`.
    ///
    /// ── WITHOUT IT, AN OVERWRITTEN EDIT IS NEVER REPORTED ────────────────
    ///
    /// `applyDeltas` reports `remote_over_local_edit` only when it knows that
    /// baseline, and says nothing when it does not (a false report teaches a
    /// shop to ignore the message). The desktop learns it as it saves and
    /// syncs; this app never told it, so every whole-book merge replaced
    /// records edited on this Mac without a word. Installed before each merge
    /// from the baseline the Mac keeps on disk.
    @discardableResult
    public func markSynced(_ revs: [String: Double]) throws -> Int {
        guard !revs.isEmpty else { return 0 }
        return Int(try runtime.call2("""
            (function (revs) {
              var snap = {};
              Object.keys(revs).forEach(function (k) {
                var i = k.indexOf(':');
                if (i <= 0) return;
                var c = k.slice(0, i);
                (snap[c] = snap[c] || []).push({ id: k.slice(i + 1), rev: revs[k] });
              });
              return KhaytSync.markSynced(snap);
            })(ARG0)
            """, [.object(revs.mapValues { .number($0) })], as: Double.self))
    }

    /// The baseline the shared rule holds for one record, or nil — for tests.
    public func syncedRev(collection: String, id: String) throws -> Double? {
        try runtime.call2("KhaytSync.syncedRevOf(ARG0, ARG1)",
                          [.string(collection), .string(id)], as: Double?.self)
    }

    public func mergeFromCloud(local: [String: JSONValue],
                               server: [String: JSONValue]) throws -> Merged {
        try runtime.call2("KhaytCloudInbox.merge(ARG0, ARG1)",
                          [.object(local), .object(server)], as: Merged.self)
    }

    public struct Merged: Decodable, Sendable {
        /// The local book with the cloud folded into it.
        public let store: [String: JSONValue]
        /// Records the cloud's copy wrote into this book.
        public let applied: Int
        /// Records this book already had at the same or a higher rev, plus
        /// every ledger entry that was left alone. Normal, and not a fault.
        public let skipped: Int
        /// Records a deletion elsewhere took out of this book.
        public let removed: Int
        /// Local edits thrown away because the record was deleted elsewhere.
        /// Delete wins — but a shop is told, which is what this is for.
        public let conflicts: [JSONValue]
        /// Records and tombstones the inbox left out for an id that cannot be used safely
        /// (lib/store-validate.js isSafeRecordId): `[{collection, id, reason}]`. Absent from an
        /// inbox before #3222.
        public var idRefused: [JSONValue]? = nil

        public init(store: [String: JSONValue], applied: Int, skipped: Int,
                    removed: Int, conflicts: [JSONValue]) {
            self.store = store
            self.applied = applied
            self.skipped = skipped
            self.removed = removed
            self.conflicts = conflicts
        }

        /// Jobs whose invoice number the merge would have dropped, kept (lib/cloud-inbox.js
        /// `keptNumbers`, ids). Absent from an inbox before #3446.
        public var keptNumbers: [JSONValue]? = nil

        /// `keptNumbers` as ids, as JavaScript's `String(id)` reads them.
        public var keptNumberIds: [String] {
            (keptNumbers ?? []).compactMap { v -> String? in
                switch v {
                case .string(let s): return s
                case .number(let n): return JSSemantics.string(n)
                default: return nil
                }
            }
        }

        /// Jobs whose ADDED `numberOwed` marker the merge dropped (lib/cloud-inbox.js
        /// `droppedMarkers`, ids). The cloud and the phones hold the marked copy, so the
        /// host stamps them and the cleared copy goes back up (#3482). Absent before #3482.
        public var droppedMarkers: [JSONValue]? = nil

        /// `droppedMarkers` as ids, as JavaScript's `String(id)` reads them.
        public var droppedMarkerIds: [String] { Self.ids(droppedMarkers) }

        /// Jobs that came with a second number, settled to one (lib/cloud-inbox.js
        /// `settledNumbers`, ids). Absent from an inbox before #3520.
        public var settledNumbers: [JSONValue]? = nil

        /// `settledNumbers` as ids, as JavaScript's `String(id)` reads them.
        public var settledNumberIds: [String] { Self.ids(settledNumbers) }

        /// The records the merge applied, `[{collection, id}]` (lib/cloud-inbox.js `touched`,
        /// #3213 review). Absent from an inbox before it.
        public var touched: [JSONValue]? = nil

        /// The jobs the merge applied, as JavaScript's `String(x.id)`: what a pull numbers on
        /// arrival, and nothing else (renderer/settings.js afterMerge, Dev Hub for Turki, Dec 21).
        public var touchedJobIds: Set<String> {
            var out = Set<String>()
            for case .object(let x) in touched ?? [] where x["collection"] == .string("printLog") {
                switch x["id"] {
                case .string(let s)?: out.insert(s)
                case .number(let n)?: out.insert(JSSemantics.string(n))
                default: continue
                }
            }
            return out
        }

        static func ids(_ list: [JSONValue]?) -> [String] {
            (list ?? []).compactMap { v -> String? in
                switch v {
                case .string(let s): return s
                case .number(let n): return JSSemantics.string(n)
                default: return nil
                }
            }
        }

        public var changed: Int { applied + removed }
    }

    public func foldDeltas(base: [String: JSONValue],
                           deltas: [[String: JSONValue]]) throws -> Folded {
        try runtime.call2("""
            (function (base, payloads) {
              var applied = 0, skipped = 0, removed = 0, conflicts = [];
              for (var i = 0; i < payloads.length; i++) {
                // The stock ledger is append-only (Phase 0.2): a record already here is never replaced
                // by one with the same id, whatever its rev. The phone route's stale check skips the
                // ledger, so this is its only guard.
                var r = KhaytSync.applyDeltas(base, payloads[i],
                  { appendOnly: (KhaytSync.NEVER_DELETED || ['stockMoves', 'stockSuperseded']).slice() }) || {};
                applied += r.applied || 0;
                skipped += r.skipped || 0;
                removed += r.removed || 0;
                if (Array.isArray(r.conflicts)) conflicts = conflicts.concat(r.conflicts);
              }
              return { store: base, applied: applied, skipped: skipped, removed: removed, conflicts: conflicts };
            })(ARG0, ARG1)
            """,
                          [.object(base), .array(deltas.map(JSONValue.object))],
                          as: Folded.self)
    }

    /// The folded store, and what folding it changed.
    /// A delta payload, in the shape `KhaytSync.applyDeltas` consumes.
    ///
    /// `settingsDiffer` is not part of the payload and never goes on the wire:
    /// settings are one object rather than revisioned records, so a delta has
    /// nowhere to put them. It is here so the screen can say that out loud
    /// instead of dropping a shop's setting change without a word.
    public struct Outbox: Codable, Sendable {
        public let deltas: [JSONValue]
        public let tombstones: [JSONValue]
        public let cursor: JSONValue
        public let settingsDiffer: Bool

        public init(deltas: [JSONValue], tombstones: [JSONValue],
                    cursor: JSONValue, settingsDiffer: Bool) {
            self.deltas = deltas
            self.tombstones = tombstones
            self.cursor = cursor
            self.settingsDiffer = settingsDiffer
        }

        public var isEmpty: Bool { deltas.isEmpty && tombstones.isEmpty }
        public var count: Int { deltas.count + tombstones.count }

        /// Only the three fields the fold reads. Sending `settingsDiffer` would
        /// put a fact about this device into a payload every other device folds.
        public var wire: [String: JSONValue] {
            ["deltas": .array(deltas), "tombstones": .array(tombstones), "cursor": cursor]
        }
    }

    public struct Folded: Decodable, Sendable {
        public let store: [String: JSONValue]
        /// Records the chain wrote into the base.
        public let applied: Int
        /// Records the chain carried that the base already had at the same or a
        /// higher rev — normal, and not a fault.
        public let skipped: Int
        /// Records a tombstone in the chain deleted.
        public let removed: Int
        /// What the rule itself reported: an equal-revision tie that took the
        /// incoming copy over one edited here, and a delete that beat an edit.
        /// Dropped until Nov 2026, which is how a phone's "Done" could put a
        /// job's paid amount back to nothing with no notice anywhere.
        public let conflicts: [JSONValue]

        private enum CodingKeys: String, CodingKey { case store, applied, skipped, removed, conflicts }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            store = try c.decode([String: JSONValue].self, forKey: .store)
            applied = try c.decode(Int.self, forKey: .applied)
            skipped = try c.decode(Int.self, forKey: .skipped)
            removed = try c.decode(Int.self, forKey: .removed)
            conflicts = try c.decodeIfPresent([JSONValue].self, forKey: .conflicts) ?? []
        }
    }

    /// Which jobs are late — the attention engine's answer, as a set of ids.
    ///
    /// NOT "unpaid and past its due date", which is what this app worked out
    /// for itself and which is a different question with a much larger answer.
    /// A job that is completed and delivered is not late because its invoice is
    /// unpaid, and a QUOTE has no deadline to miss at all: on the sample book
    /// the Swift rule said eleven and `attention` says two, and both numbers
    /// were on screen at once — the badges from one, the dashboard tile from
    /// the other.
    public func lateOrders(_ orders: [JSONValue], machines: [JSONValue],
                           settings: [String: JSONValue], now: Date = Date()) throws -> Set<String> {
        let ids: [String] = try runtime.call2(
            "Array.from(KhaytDashboardFacts.dashboardFacts({orders: ARG0, machines: ARG1,"
          + " settings: ARG2, now: ARG3, attention: globalThis.KhaytAttention}).lateIds)",
            [.array(orders), .array(machines), .object(ruleSettings(settings)),
             .number(now.timeIntervalSince1970 * 1000)],
            as: [String].self)
        return Set(ids)
    }

    /// What each order is billed, keeps and still owes, in its OWN currency.
    public struct OrderFigures: Decodable, Sendable, Hashable {
        /// What the customer is asked for: the price, or on an exclusive-tax
        /// shop the price plus the tax (`orderGrossRaw`).
        public let billed: Double
        /// What the shop keeps of the price once the tax is taken out — the
        /// figure a margin is a margin on (`computeTax(...).subtotal`).
        public let net: Double
        /// The tax inside or on top of the price. Zero for an unregistered shop.
        public let tax: Double
        /// What is still owed, in the order's own currency (`orderOwedRaw`).
        public let owed: Double
        /// What the order is settled against (`orderDueRaw`): `billed`, except
        /// for an order paid in full before tax on top was owed, which was
        /// settled at its price. The Total a screen shows beside Paid and
        /// Owed — `billed` there read "Total 115, Paid 100, Owed 0" on those
        /// orders (Oct 2026 review). Documents keep `billed`.
        public let due: Double
        /// What the shop EARNED, in the order's own currency: the price less
        /// its credit notes, net of tax — `orderEarnedBase`'s figure before the
        /// conversion, so a margin here is the margin Reports reads. `net` is
        /// the document's split and ignores credit notes, which a margin must
        /// not (a 115 job credited 57.50 kept half of it). Nil from an older
        /// caller; read it through `earnedOrNet`.
        public let earned: Double?
        public var earnedOrNet: Double { earned ?? net }
        /// What the job cost, in the SHOP's currency (`KhaytOrderMoney.jobCost`):
        /// parts, components, overhead, and a product's labour and packaging.
        /// The one place a job's cost is summed on the Mac (`JobCostTests`).
        /// Nil when not worked out.
        public let cost: Double?
        /// The same cost WITHOUT the job's overhead (`jobCost(o, {overhead:
        /// false})`): what the ledger and the desktop's Orders Log measure a
        /// job's margin against. Nil from an older caller; read through
        /// `costForLedger`.
        public let costWithoutOverhead: Double?
        public var costForLedger: Double? { costWithoutOverhead ?? cost }
        /// Shop currency per unit of the job's: its frozen `fxRate`, 1 for a
        /// job in the shop's currency. Every figure above but `cost` is in the
        /// job's currency; times this, the shop's.
        public let fx: Double
        public init(billed: Double, net: Double, tax: Double, owed: Double, due: Double? = nil,
                    earned: Double? = nil, cost: Double? = nil, fx: Double = 1,
                    costWithoutOverhead: Double? = nil) {
            self.billed = billed; self.net = net; self.tax = tax; self.owed = owed; self.due = due ?? billed
            self.earned = earned; self.cost = cost; self.fx = fx
            self.costWithoutOverhead = costWithoutOverhead
        }
        private enum CodingKeys: String, CodingKey { case billed, net, tax, owed, due, earned, cost, fx, costWithoutOverhead }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            billed = try c.decode(Double.self, forKey: .billed); net = try c.decode(Double.self, forKey: .net)
            tax = try c.decode(Double.self, forKey: .tax); owed = try c.decode(Double.self, forKey: .owed)
            due = try c.decode(Double.self, forKey: .due)
            earned = try c.decodeIfPresent(Double.self, forKey: .earned)
            cost = try c.decodeIfPresent(Double.self, forKey: .cost)
            fx = try c.decodeIfPresent(Double.self, forKey: .fx) ?? 1
            costWithoutOverhead = try c.decodeIfPresent(Double.self, forKey: .costWithoutOverhead)
        }
    }

    /// `OrderFigures` for the whole book, keyed by id. ONE CROSSING, like
    /// `owedByOrder` beside it.
    ///
    /// Two screens needed these and had none. The Ledger worked its margin out
    /// of the GROSS price, so a 15% VAT-inclusive job charged 115 that cost 80
    /// read 30.4% where the P&L said 20%. And every row that labels "Owed" in
    /// the order's currency was handed `orderOwedBase` — the shop's — so a
    /// 100 USD job on a riyal shop read "Owed 375.00 USD".
    public func orderFigures(_ orders: [JSONValue], settings: [String: JSONValue],
                             clients: [JSONValue], orders book: [JSONValue] = []) throws -> [String: OrderFigures] {
        // Native since #3134 (`OrderFiguresRule`, held to test/fixtures/order-figures-vectors.json):
        // the same composition of lib/order-money.js, lib/tax.js and the carry the inline script ran.
        try OrderFiguresRule.figures(orders, settings: settings, clients: clients, book: book)
    }

    /// What a payment against this order can be, by `KhaytOrderPayment.cashDue`.
    public struct CashDue: Decodable, Sendable, Equatable {
        public let gross: Double
        public let credited: Double
        public let giftCard: Double
        /// The most cash the order can still take.
        public let cash: Double
        /// `cashDueRaw(order).cash`: the same, UNROUNDED (cashDue is two places; a dinar job owes to
        /// the fils). What a payment plan's `owedNow` reads (#3227). Nil from a bridge that did not say.
        public var cashRaw: Double? = nil
        /// `manualCap(order).cap` (#3055): the most the Record payment sheet may
        /// save as the job's TOTAL paid — what recordPayment's refuseOverCap
        /// refuses above. Unrounded to cents (a dinar's fils count), and never
        /// below what is already paid. Nil from a bridge that did not say.
        public var cap: Double? = nil
        /// lib's `statusOf` for the same order and context (#3145): paid when
        /// what is left is under half a minor unit, judged on the UNROUNDED
        /// sums. Nil from a bridge that did not say.
        public var status: String? = nil
        /// Paid above the job's price now (a price cut after it was paid,
        /// lib `paidAboveBill`'s excess, at the job's digits): what the
        /// sheet's Save asks about (item 80 B). 0 on a payment plan's floor.
        public var aboveBill: Double? = nil
        /// The question a price cut from ANOTHER device left on the job (#120,
        /// lib `order.aboveBillAsk`), as the book keeps it. Nil when none.
        public var ask: AboveBillAsk? = nil
        /// lib `aboveBillNow`: what is paid above the bill now, at the job's
        /// digits (a plan's question is said only while it is above 0).
        public var aboveNow: Double? = nil
        /// lib `owedBackOf` for the job: what it keeps owed back now, with a
        /// question or without (Dec 13). The question's Refund is at most this
        /// (`answerAboveBill`).
        public var owedBack: Double? = nil
    }

    /// `order.aboveBillAsk` (#120, item 105): settled on a merge, answered by
    /// `answerAboveBill`. `planHeld`: a payment plan's recorded rows hold the
    /// money; `repeated`: the same change was settled once before.
    public struct AboveBillAsk: Decodable, Sendable, Equatable {
        public let key: String
        public let amount: Double
        public let at: String?
        public var planHeld: Bool? = nil
        public var repeated: Bool? = nil

        public init(key: String, amount: Double, at: String?, planHeld: Bool? = nil, repeated: Bool? = nil) {
            self.key = key; self.amount = amount; self.at = at; self.planHeld = planHeld; self.repeated = repeated
        }
    }

    /// What `answerAboveBill` did. `order` is the job after it (mutated only
    /// on ok); `refused` is lib's code (no_question, not_kept, plan_recorded,
    /// base_above_bill, a refund's own refusal).
    public struct AboveBillAnswer: Decodable, Sendable {
        public let order: JSONValue
        public let ok: Bool
        public let refused: String?
        public let kept: Double?
        public let refunded: Double?
    }

    /// The shop's answer to a synced cut's question: lib
    /// `KhaytOrderPayment.answerAboveBill(order, answer, ctx)`, nothing worked
    /// out here. `answer` is "keep" or "refund"; a refund is recorded `today`
    /// by `method`.
    public func answerAboveBill(order: JSONValue, answer: String, orders: [JSONValue],
                                settings: [String: JSONValue], clients: [JSONValue] = [],
                                today: String, method: String? = nil) throws -> AboveBillAnswer {
        try refundDoor("answerAboveBill", settings: settings,
                       [order, .string(answer), .array(orders), .array(clients), .string(today),
                        method.map(JSONValue.string) ?? .null], as: AboveBillAnswer.self)
    }

    /// What `settleAboveBill` did to the jobs it was handed: each job it
    /// changed, as it is after.
    public struct AboveBillSettled: Decodable, Sendable {
        public let changed: [JSONValue]
    }

    /// A price cut that arrived from another device (a cloud pull): lib
    /// `KhaytOrderPayment.settleAboveBill(order, ctx)` on each job of `orders`
    /// whose id is in `ids` (every job when nil), nothing worked out here.
    /// What is above the bill is kept owed back and the shop asked; a payment
    /// plan's question is refreshed to what is above the bill now, under the
    /// key the merge computes (#120, item 105). Only the jobs it changed come
    /// back. The same rule the desktop runs after a merge and the Mac's LAN
    /// server after a phone's write.
    public func settleAboveBill(orders: [JSONValue], ids: [String]?, settings: [String: JSONValue],
                                clients: [JSONValue] = [], today: String) throws -> AboveBillSettled {
        try refundDoor("settleAboveBill", settings: settings,
                       [.array(orders), ids.map { .array($0.map(JSONValue.string)) } ?? .null,
                        .array(clients), .string(today)], as: AboveBillSettled.self)
    }

    /// The payment sheet's figures: what is billed, and what is already paid
    /// down without cash — so "owed" previews the way the saved order reads —
    /// and, in the same crossing, the cap a typed payment is refused above.
    /// `clients`: a job with no currency of its own is in its customer's
    /// (lib/order-money.js orderCurrency), so a carry onto it converts as the
    /// rule converts it, and the sheet's cap is the one recordPayment refuses
    /// above (#3147 review).
    public func cashDue(order: JSONValue, settings: [String: JSONValue],
                        orders: [JSONValue] = [], clients: [JSONValue] = []) throws -> CashDue {
        try runtime.call2("(function (o, ctx) { var P = KhaytOrderPayment, r = P.cashDue(o, ctx);"
                        + " if (P.cashDueRaw) r.cashRaw = P.cashDueRaw(o, ctx).cash;"
                        + " if (P.manualCap) r.cap = P.manualCap(o, ctx).cap; r.status = P.statusOf(o, ctx);"
                        // Item 80 B: what was paid above the job's price now (a price cut after
                        // it was paid), as the sheet's Save would ask about it; 0 on a plan's floor.
                        + " if (P.paidAboveBill) { var cut = P.paidAboveBill(o, o.paidAmount,"
                        + " Object.assign({}, ctx, {refuseOverCap: true})); r.aboveBill = cut && !cut.plan ? cut.excess : 0; }"
                        // #120 / item 105: the question a cut on another device left, as kept.
                        + " var q = o.aboveBillAsk; if (q && typeof q === 'object' && q.key != null) {"
                        + " r.ask = {key: String(q.key), amount: +q.amount || 0, at: q.at || null,"
                        + " planHeld: q.planHeld === true, repeated: q.repeated === true};"
                        + " if (P.aboveBillNow) r.aboveNow = P.aboveBillNow(o, ctx); }"
                        // Every job, not only one with a question: the This payment sheet's
                        // "Paid so far" is paid and the money kept owed back (Dec 13).
                        + " if (P.owedBackOf) r.owedBack = P.owedBackOf(o, ctx.orders && ctx.orders.length ? ctx.orders : [o], ctx);"
                        + " return r; })"
                        + "(ARG0, {settings: ARG1, orders: ARG2, clients: ARG3})",
                          [order, .object(settings), .array(orders), .array(clients)], as: CashDue.self)
    }

    /// What every order still owes, in the shop's base currency, keyed by id.
    ///
    /// ONE CROSSING for the whole book. `orderOwedBase` is the rule that
    /// decides whether a customer gets chased, and it subtracts more than a
    /// Swift `price - paidAmount` does: a credit note and a gift-card
    /// redemption both pay an order down, and a foreign-currency order is
    /// converted rather than reported at its face value.
    public func owedByOrder(_ orders: [JSONValue], settings: [String: JSONValue],
                            clients: [JSONValue],
                            currencies: [String: JSONValue], orders book: [JSONValue] = []) throws -> [String: Double] {
        try runtime.call2("""
            (function (rows, ctx, known) {
              var out = {};
              for (var i = 0; i < rows.length; i++) {
                var o = rows[i];
                if (!o || !o.id) continue;
                out[o.id] = KhaytOrderMoney.orderOwedBase(o, ctx, known);
              }
              return out;
            })(ARG0, {settings: ARG1, clients: ARG2, orders: ARG4}, ARG3)
            """,
                          [.array(orders), .object(ruleSettings(settings)), .array(clients), .object(currencies),
                           .array(book)],
                          as: [String: Double].self)
    }

    /// What each job BILLED and was PAID, in the shop's base currency, on the
    /// same terms as `owedByOrder` — so a customer's Billed − Paid is the Owed
    /// printed beside it.
    ///
    /// The customer pane summed the raw `price` and `paidAmount` of every job:
    /// quotes, cancelled and not-business jobs, split parents, foreign
    /// currencies unconverted, and an exclusive shop's pre-tax price beside an
    /// Owed that included the tax. Here a job that cannot owe (`owesAtAll`) bills
    /// nothing, and one that can bills what it is due less its credit notes
    /// (`orderDueRaw − orderCreditedDueRaw`), paid with cash and gift card —
    /// the three figures `orderOwedBase` subtracts.
    public struct BilledAndPaid: Decodable, Sendable, Hashable {
        public let billed: Double
        public let paid: Double
    }

    public func billedAndPaidByOrder(_ orders: [JSONValue], settings: [String: JSONValue],
                                     clients: [JSONValue],
                                     currencies: [String: JSONValue],
                                     orders book: [JSONValue] = []) throws -> [String: BilledAndPaid] {
        try runtime.call2("""
            (function (rows, ctx, known) {
              var M = KhaytOrderMoney, P = globalThis.KhaytOrderPayment, out = {};
              for (var i = 0; i < rows.length; i++) {
                var o = rows[i];
                if (!o || !o.id) continue;
                if (!M.owesAtAll(o)) { out[o.id] = { billed: 0, paid: 0 }; continue; }
                // At the order's saved rate when it has one (orderToBase), the
                // rate orderOwedBase uses, so Billed − Paid stays its Owed.
                out[o.id] = {
                  billed: M.orderToBase(Math.max(0, M.orderDueRaw(o, ctx) - M.orderCreditedDueRaw(o, ctx)), o, ctx, known),
                  // …and a carry onto it, as orderOwedBase counts it (#2981
                  // read): Billed − Paid stays its Owed for a carried job too.
                  paid: M.orderToBase((+o.paidAmount || 0) + (+o.giftCardDiscount || 0)
                                      + (P && P.carriedInOf ? (+P.carriedInOf(o, ctx) || 0) : 0), o, ctx, known),
                };
              }
              return out;
            })(ARG0, {settings: ARG1, clients: ARG2, orders: ARG4}, ARG3)
            """,
                          [.array(orders), .object(ruleSettings(settings)), .array(clients), .object(currencies),
                           .array(book)],
                          as: [String: BilledAndPaid].self)
    }

    /// Every customer's name at once, in the shop's own language.
    ///
    /// ONE CROSSING, not one per row. The two functions above take a single
    /// client and were written for a sheet; a table of thirty-one customers
    /// asking thirty-one times is the reason the list had a Swift fallback
    /// instead — and that fallback was `nameEn` first, which is the shape the
    /// repo's own content-language guard exists to forbid. An Arabic shop saw
    /// its customers listed in English on one screen and in Arabic on another.
    ///
    /// Returned keyed by id, so a caller can look up whatever it is holding.
    public func customerNames(_ clients: [JSONValue], language: String,
                              settings: [String: JSONValue]) throws -> [String: Named] {
        try runtime.call2("""
            (function (rows, lang, settings) {
              var out = {};
              for (var i = 0; i < rows.length; i++) {
                var c = rows[i];
                if (!c || !c.id) continue;
                var name = KhaytContentLanguages.read(c, 'name', lang, settings) || '';
                var alt = KhaytContentLanguages.readAlt(c, 'name', lang, settings) || '';
                // A record with one name filled in reads the SAME string twice:
                // `readAlt` returns the other content language's field, and the
                // fallback has already put that one field in both. The renderer
                // does not dedupe either — it simply has nowhere that shows
                // both. Empty here means "no second line", so a view can render
                // `alt` without checking.
                out[c.id] = { name: name, alt: alt === name ? '' : alt };
              }
              return out;
            })(ARG0, ARG1, ARG2)
            """,
                          [.array(clients), .string(language), .object(ruleSettings(settings))],
                          as: [String: Named].self)
    }

    /// A record's name, and the other language's if the shop writes two.
    public struct Named: Decodable, Sendable, Hashable {
        public let name: String
        public let alt: String
        public init(name: String, alt: String) { self.name = name; self.alt = alt }
    }

    // MARK: - Taking a job

    /// What one part of a job costs to make.
    ///
    /// Material, machine wear, electricity, labour and the failure allowance —
    /// the figure every price is built on top of, and the same function the
    /// calculator screen and the phone's quote endpoint both call.
    /// `machine` supplies the two cost inputs a printer knows about itself, its
    /// power draw and its wear rate — the same two `applyMachineToCalculator`
    /// applies in the Electron calculator, and no others.
    ///
    /// THE RATES ARE NOT OPTIONAL. `computePartBaseCost` adds up six things and
    /// returns a number whether or not it was given them, so a caller that
    /// leaves out wear, power, labour and the failure allowance is quoted the
    /// material and nothing else: 20.40 on a job Khayt's own calculator prices
    /// at 109.43. This app did exactly that, reading five `settings.default*`
    /// keys Khayt has never written. `KhaytPrintRates` is where the real
    /// figures live.
    ///
    /// Anything the PART carries wins over the rates, because a rate is what to
    /// assume and the part is what somebody said.
    public func partCost(_ part: JSONValue, inventory: [JSONValue],
                         settings: [String: JSONValue],
                         machine: JSONValue? = nil, preset: JSONValue? = nil) throws -> Double {
        try runtime.call2("""
            KhaytCalculatorCost.computePartBaseCost(
              KhaytPrintRates.withRates(ARG0, { machine: ARG3, preset: ARG4, settings: ARG2 }),
              { inventory: ARG1, settings: ARG2 })
            """,
                          [part, .array(inventory), .object(settings),
                           machine ?? .null, preset ?? .null], as: Double.self)
    }

    /// The same figure, in the four parts a shop can argue with.
    ///
    /// `material`, `machine`, `labor` and `buffer` sum to exactly what
    /// `partCost` returns — the module folds extra materials and packaging into
    /// the material bucket for precisely that reason. Shown rather than kept,
    /// because a price that quietly grew fivefold needs to be able to say where
    /// it went.
    public func partBreakdown(_ part: JSONValue, inventory: [JSONValue],
                              settings: [String: JSONValue],
                              machine: JSONValue? = nil,
                              preset: JSONValue? = nil) throws -> CostParts {
        try runtime.call2("""
            KhaytCalculatorCost.computePartBreakdown(
              KhaytPrintRates.withRates(ARG0, { machine: ARG3, preset: ARG4, settings: ARG2 }),
              { inventory: ARG1, settings: ARG2 })
            """,
                          [part, .array(inventory), .object(settings),
                           machine ?? .null, preset ?? .null], as: CostParts.self)
    }

    /// Everything about what a part costs, in ONE crossing: the figure, the four
    /// buckets, and **the rates it was worked out at**.
    ///
    /// The rates come back because they have to be written down. The Electron
    /// calculator stores all seven on every part it saves, and its editor reads
    /// them straight back into the form — `$('#wearRate').value = part.wearRate
    /// || ''`. A part saved without them opens there with every rate field
    /// blank, and the next save re-costs it at nothing. So a job taken on this
    /// Mac and edited in Khayt would have lost its price, quietly, on somebody
    /// else's machine.
    // MARK: - Reports the Mac could not draw

    /// How long each machine was out of action, month by month.
    ///
    /// ── THE UNION, NOT THE SUM ────────────────────────────────────────────
    ///
    /// A shop books a printer out for a belt change on Monday to Wednesday,
    /// then adds "waiting for the part" for Tuesday to Thursday. Both are true,
    /// both get recorded, and the machine is unavailable for 72 hours — not 96.
    /// `lib/downtime.js` merges the windows before it counts them, and this
    /// app already relies on that for scheduling; it simply never drew it.
    public struct DowntimeRow: Decodable, Sendable {
        public let machineId: String
        public let name: String
        /// Hours out of action, one per month asked for, in the same order.
        public let hours: [Double]
        public let total: Double
    }
    /// `months` are the periods to count, as `(from, to)` instants.
    public func downtimeHours(machines: [JSONValue],
                              months: [(from: Date, to: Date)]) throws -> [DowntimeRow] {
        let periods = JSONValue.array(months.map { m in
            .object(["from": .number(m.from.timeIntervalSince1970 * 1000),
                     "to": .number(m.to.timeIntervalSince1970 * 1000)])
        })
        return try runtime.call2(#"""
        (function () {
          return (ARG0 || []).map(function (m) {
            var hours = globalThis.KhaytDowntime.hoursByPeriod(m, ARG1);
            return {
              machineId: String(m && m.id || ''),
              name: String((m && (m.name || m.id)) || ''),
              hours: hours,
              total: hours.reduce(function (s, h) { return s + h; }, 0),
            };
          // A machine that has never been out of action is not a row of zeros
          // on a chart of downtime; it is a machine with nothing to say here.
          }).filter(function (r) { return r.total > 0; })
            .sort(function (a, b) { return b.total - a.total; });
        })()
        """#, [.array(machines), periods], as: [DowntimeRow].self)
    }

    /// What the shop spent keeping each machine running, in one year.
    ///
    /// The entries are the book's own service log — the list this app already
    /// reads as `Shop.maintenanceRows` for the machine P&L, stored under the
    /// key `renderer/app-state.js` writes it to. The chart in the other app
    /// read `machine.machMaintLog`, a per-machine property nothing has ever
    /// written, so it totalled zero for every machine and printed "No data
    /// yet" however many services a shop had logged.
    public struct MaintenanceCostRow: Decodable, Sendable {
        public init(machineId: String, name: String, orphan: Bool, total: Double) {
            self.machineId = machineId; self.name = name
            self.orphan = orphan; self.total = total
        }
        public let machineId: String
        public let name: String
        /// The machine has been deleted, and the row is labelled by the id the
        /// entry carries. The money still left the shop.
        public let orphan: Bool
        public let total: Double
    }
    public func maintenanceCost(machines: [JSONValue], entries: [JSONValue], year: Int)
        throws -> [MaintenanceCostRow] {
        KhaytCore.MaintenanceCost
            .byMachine(machines: machines, entries: entries, year: String(year))
            .map { MaintenanceCostRow(machineId: $0.machineId, name: $0.name,
                                      orphan: $0.orphan, total: $0.total) }
    }

    /// What customers have said, month by month.
    public struct RatingTrend: Decodable, Sendable {
        public struct Point: Decodable, Sendable {
            public let month: String
            public let responses: Int
            public let average: Double?
        }
        public let points: [Point]
        public let responses: Int
        public let average: Double?
        public let allTimeResponses: Int
        public let enough: Bool
    }
    /// Native since the port — `KhaytCore.RatingTrend`.
    public func ratingTrend(orders: [JSONValue], months: [String]) throws -> RatingTrend {
        let report = KhaytCore.RatingTrend.trend(orders: orders, months: months)
        return RatingTrend(
            points: report.points.map { RatingTrend.Point(month: $0.month,
                                                          responses: $0.responses,
                                                          average: $0.average) },
            responses: report.responses, average: report.average,
            allTimeResponses: report.allTimeResponses, enough: report.enough)
    }

    /// Where the shop's customers came from, and what they have spent.
    ///
    /// The three filters match what every other money figure on the Reports
    /// screen counts: finished, unvoided, the shop's own business.
    public struct ClientSourceRow: Decodable, Sendable {
        public let source: String
        public let count: Int
        public let revenue: Double
    }
    /// The rows AND what they are a share OF.
    ///
    /// `totalClients` counts every customer in the book; the rows only cover
    /// sources at least one customer carries. A screen that added the rows up
    /// itself would get the same number today and a different one the moment
    /// the rule starts leaving a row out, and then there would be two answers.
    public struct ClientSources: Decodable, Sendable {
        public let rows: [ClientSourceRow]
        public let totalClients: Int
        public let totalRevenue: Double
    }
    /// Every source a customer record can carry, in the order a form offers
    /// them.
    ///
    /// ASKED OF THE RULE, never written down here. A second copy in Swift is a
    /// second list to forget to update, and this one broke before for exactly
    /// that reason: the chart iterated six sources while the intake form
    /// stamped a seventh, so every customer who arrived through the shop's own
    /// form fell out of the report. `test/client-sources-agree.test.js` keeps
    /// the JS writers honest; asking keeps this app honest.
    public func clientSourceNames() throws -> [String] {
        try runtime.call2("globalThis.KhaytClientSources.SOURCES", [], as: [String].self)
    }

    public func clientSources(clients: [JSONValue], orders: [JSONValue],
                              settings: [String: JSONValue]) throws -> ClientSources {
        try runtime.call2(#"""
        (function () {
          var ctx = { settings: ARG2, clients: ARG0 };
          return globalThis.KhaytClientSources.byClient(
            { clients: ARG0, orders: ARG1 },
            {
              revenueOf: function (o) { return globalThis.KhaytOrderMoney.orderEarnedBase(o, ctx); },
              isFinished: function (o) { return globalThis.KhaytOrderStatus.isFinished(o); },
              countsForBusiness: function (o) {
                return globalThis.KhaytBusinessScope
                  ? globalThis.KhaytBusinessScope.countsForBusiness(o) : true;
              },
            });
        })()
        """#, [.array(clients), .array(orders), .object(settings)], as: ClientSources.self)
    }

    /// Whether customers come back — `lib/client-retention.js`.
    ///
    /// The rates count only customers whose first order is old enough to have
    /// had the window, so a shop full of new customers does not read as one
    /// losing them. `today` is the shop's local day; the rule has no clock.
    public struct ClientRetention: Decodable, Sendable {
        public struct Window: Decodable, Sendable, Hashable {
            public let days: Int
            public let eligible: Int
            public let returned: Int
            /// Nil when no customer is old enough — not 0%.
            public let rate: Double?
        }
        public struct Regular: Decodable, Sendable, Hashable, Identifiable {
            public var id: String { clientId }
            public let clientId: String
            public let name: String
            public let orders: Int
            public let visits: Int
            public let firstDay: String
        }
        public let clients: Int
        public let returned: Int
        public let enough: Bool
        public let windows: [Window]
        public let avgDaysToReturn: Double?
        public let top: [Regular]
    }

    public func clientRetention(clients: [JSONValue], orders: [JSONValue], today: String,
                                settings: [String: JSONValue], language: String)
        throws -> ClientRetention {
        try runtime.call2(#"""
        (function () {
          var r = globalThis.KhaytClientRetention.retention(
            { orders: ARG1, today: ARG2 },
            {
              isFinished: function (o) { return globalThis.KhaytOrderStatus.isFinished(o); },
              countsForBusiness: function (o) {
                return globalThis.KhaytBusinessScope
                  ? globalThis.KhaytBusinessScope.countsForBusiness(o) : true;
              },
            });
          var byId = {};
          (ARG0 || []).forEach(function (c) { if (c && c.id != null) byId[String(c.id)] = c; });
          r.top = r.top.map(function (t) {
            var c = byId[t.clientId];
            var name = c ? String(globalThis.KhaytContentLanguages.read(c, 'name', ARG4, ARG3)
              || c.name || c.company || '') : '';
            return Object.assign({}, t, { name: name || t.clientId });
          });
          return r;
        })()
        """#, [.array(clients), .array(orders), .string(today), .object(settings), .string(language)],
            as: ClientRetention.self)
    }

    /// What the shop spent, by category.
    ///
    /// `reclaimsTax` nets the reclaimable VAT off each expense — the figure a
    /// registered shop actually bore, which is what made this disagree with the
    /// P&L before it was lifted.
    public struct ExpenseCategoryRow: Decodable, Sendable {
        public init(category: String, amount: Double, reclaimed: Double, share: Double) {
            self.category = category; self.amount = amount
            self.reclaimed = reclaimed; self.share = share
        }
        public let category: String
        /// What the shop BORE under this category — already net of any tax it
        /// reclaimed, which is the whole point of the rule.
        public let amount: Double
        /// The part of it the shop claims back. Zero unless it is registered.
        public let reclaimed: Double
        /// Of `Spending.total`, not of the gross. The rule divides by its own
        /// denominator so a fully-reclaimable book divides by one, not zero.
        public let share: Double
    }
    /// The categories AND the two figures that go above them. The envelope is
    /// kept whole on purpose: a screen that draws the bars and then adds them
    /// up itself would get a different total the first time a book nets
    /// negative, and then there would be two answers to one question.
    public struct Spending: Decodable, Sendable {
        public init(rows: [ExpenseCategoryRow], total: Double, reclaimed: Double, biggest: Double) {
            self.rows = rows; self.total = total
            self.reclaimed = reclaimed; self.biggest = biggest
        }
        public let rows: [ExpenseCategoryRow]
        public let total: Double
        public let reclaimed: Double
        public let biggest: Double
    }
    public func expenseCategories(_ expenses: [JSONValue], reclaimsTax: Bool)
        throws -> Spending {
        let spending = ExpenseCategories.byCategory(expenses, reclaimsTax: reclaimsTax)
        return Spending(rows: spending.rows.map {
            ExpenseCategoryRow(category: $0.category, amount: $0.amount,
                               reclaimed: $0.reclaimed, share: $0.share)
        }, total: spending.total, reclaimed: spending.reclaimed, biggest: spending.biggest)
    }

    /// Which signal `moonrakerProgress` chose — so a test can hold the screen's
    /// vocabulary to the rule's own rather than to a list typed twice.
    public func moonrakerProgressSource(printStats: JSONValue, virtualSdcard: JSONValue,
                                        displayStatus: JSONValue) throws -> String {
        try runtime.call2("KhaytPrinterStatus.moonrakerProgress(ARG0, ARG1, ARG2).source",
                          [printStats, virtualSdcard, displayStatus], as: String.self)
    }

    /// Which features a shop's chosen mode includes: `lib/feature-tiers.js`.
    ///
    /// ── AND WHY THE MODE IS RESOLVED HERE ─────────────────────────────────
    ///
    /// `enthusiast` is a stored value this app must handle and must not
    /// honour. It is Bed Ready's only mode and was retired as a Khayt one:
    /// `applyMode()` in `renderer/shell.js` migrates any Khayt book carrying
    /// it to `simple`. This app is Khayt, so it reads it the same way — an
    /// enthusiast book opened here would otherwise lose every commerce
    /// surface, which is the opposite of what that migration decided.
    ///
    /// An absent mode is `professional`, which is what a book written before
    /// modes existed means and what `settings-edit` writes.
    public func featureEnabled(_ key: String, mode: String?) throws -> Bool {
        try runtime.call2("""
            (function (key, mode) {
              var T = globalThis.KhaytTiers;
              var m = mode || 'professional';
              if (T.isEnthusiast(m)) m = 'simple';
              return T.isFeatureEnabled(key, m);
            })(ARG0, ARG1)
            """, [.string(key), mode.map { JSONValue.string($0) } ?? .null], as: Bool.self)
    }

    /// Is a stranger's uploaded model safe to write down and hand to a slicer?
    ///
    /// The FACTS are gathered by the host — the size, the opening bytes, and
    /// an archive's member list — because thirty-two megabytes of somebody
    /// else's file has no business crossing into JavaScriptCore to be judged.
    /// The judgement is `lib/upload-scan.js`, so both apps refuse the same
    /// files for the same reasons.
    public struct UploadVerdict: Decodable, Sendable {
        public let ok: Bool
        public let reason: String?
    }
    /// `maxBytes` overrides the rule's own cap, which is the INTAKE route's:
    /// thirty-two megabytes, sized for a stranger posting a file over HTTP. A
    /// model pack a shop already has on its own disk is not that, and routinely
    /// larger — so a local import passes its own budget rather than being told
    /// its file is too big to open.
    public func scanUpload(ext: String, size: Int, header: String,
                           entries: [JSONValue]? = nil,
                           maxBytes: Int? = nil) throws -> UploadVerdict {
        var facts: [String: JSONValue] = [
            "ext": .string(ext), "size": .number(Double(size)), "header": .string(header),
        ]
        if let entries { facts["entries"] = .array(entries) }
        let opts: [String: JSONValue] = maxBytes.map { ["maxBytes": .number(Double($0))] } ?? [:]
        return try runtime.call2("globalThis.KhaytUploadScan.verdict(ARG0, ARG1)",
                                 [.object(facts), .object(opts)], as: UploadVerdict.self)
    }

    /// The statuses `lib/order-status.js` counts as finished — so a Swift
    /// filter can be held to the rule's own vocabulary instead of restating it.
    public func finishedStatuses() throws -> [String] {
        try runtime.call2("globalThis.KhaytOrderStatus.FINISHED_STATUSES", [], as: [String].self)
    }

    /// The seven figures a part is costed at, as `lib/print-rates.js` starts
    /// them — the same numbers the other app's calculator form carries before
    /// a shop touches it. A product part made here must arrive with them, or
    /// it is priced at material cost and nothing else.
    ///
    /// With the shop's own tariff (`settings.elecRate`) over Khayt's 0.18 —
    /// `defaultsFor`, the same layering `ratesFor` starts from.
    public func printRateDefaults(settings: [String: JSONValue] = [:]) throws -> [String: Double] {
        try runtime.call2("KhaytPrintRates.defaultsFor(ARG0)", [.object(settings)], as: [String: Double].self)
    }

    /// The seven figures RESOLVED for one machine and one saved preset.
    ///
    /// The same `ratesFor` the costing itself calls, so a screen that shows a
    /// shop what it is being charged at shows the figures that are actually
    /// used — defaults, then the preset over all seven, then the machine over
    /// the two a printer knows about itself. A screen that recomputed that
    /// order in Swift would be a second opinion, and the first thing to drift.
    public func printRates(machine: JSONValue? = nil,
                           preset: JSONValue? = nil,
                           settings: [String: JSONValue] = [:]) throws -> [String: Double] {
        try runtime.call2("KhaytPrintRates.ratesFor({ machine: ARG0, preset: ARG1, settings: ARG2 })",
                          [machine ?? .null, preset ?? .null, .object(settings)], as: [String: Double].self)
    }

    // MARK: - What a machine is worth, and what fails

    /// Where a machine with depreciation set stands — `lib/depreciation.js`.
    public struct MachineValue: Decodable, Sendable, Equatable {
        public let method: String
        public let price: Double
        public let residual: Double
        public let depreciable: Double
        /// The wear rate a quote on this machine is charged. Nil when it cannot
        /// be worked out yet, and the flat rate stands.
        public let hourlyRate: Double?
        public let monthly: Double?
        public let hoursPerMonth: Double?
        public let hoursRun: Double
        public let lifeHours: Double?
        public let lifeMonths: Double?
        public let toDate: Double?
        public let bookValue: Double?
        public let remainingHours: Double?
        public let remainingMonths: Double?
        public let fullyDepreciated: Bool
        /// What is missing for the figures to be whole: `life`,
        /// `purchaseDate`, `monthlyHours` — or nil.
        public let needs: String?
        /// What the machine has actually printed a month, lately.
        public let recentMonthlyHours: Double?
    }

    /// Every machine with depreciation set, keyed by id, in one crossing.
    /// `today` is the book's own day, `YYYY-MM-DD`.
    public func machineValues(machines: [JSONValue], orders: [JSONValue],
                              today: String) throws -> [String: MachineValue] {
        try runtime.call2("KhaytDepreciation.machineValues(ARG0, ARG1, { today: ARG2 })",
                          [.array(machines), .array(orders), .string(today)],
                          as: [String: MachineValue].self)
    }

    /// One machine's standing, from figures not yet saved — what the machine
    /// sheet shows under its fields as they are typed. Nil without a price.
    public func depreciationStatus(machine: JSONValue, today: String,
                                   hoursRun: Double) throws -> MachineValue? {
        try runtime.call2(
            "KhaytDepreciation.status(ARG0, { today: ARG1, hoursRun: ARG2 })",
            [machine, .string(today), .number(hoursRun)], as: MachineValue?.self)
    }

    /// A failure allowance learned from the book — `lib/failure-rate.js`.
    public struct FailureSuggestion: Decodable, Sendable, Equatable {
        /// The suggested %, or nil when there is not enough to go on.
        public let pct: Double?
        public let failures: Int
        public let attempts: Int
        /// `machine_material`, `machine`, `material` or `shop`.
        public let scope: String
        public let enough: Bool
        public let days: Int
        public let minSample: Int
    }

    public func failureSuggestion(orders: [JSONValue], wasteLog: [JSONValue], today: String,
                                  machineId: String? = nil, material: String? = nil) throws
        -> FailureSuggestion {
        try runtime.call2(
            "KhaytFailureRate.suggest({ orders: ARG0, wasteLog: ARG1 }, { today: ARG2, machineId: ARG3, material: ARG4 })",
            [.array(orders), .array(wasteLog), .string(today),
             machineId.map { .string($0) } ?? .null, material.map { .string($0) } ?? .null],
            as: FailureSuggestion.self)
    }

    /// `consumables` is the shelf of bought-in pieces, so a part's own
    /// consumable lines (magnets, inserts) are priced at today's cost. Left
    /// empty, each line is priced at the `unitCost` it was written with.
    public func costPart(_ part: JSONValue, inventory: [JSONValue],
                         settings: [String: JSONValue],
                         machine: JSONValue? = nil, preset: JSONValue? = nil,
                         consumables: [JSONValue] = []) throws -> CostedPart {
        try runtime.call2("""
            (function (part, inventory, settings, machine, preset, consumables) {
              // The part's own values beat the rates (`withRates`, the same
              // merge the catalogue costs a product's part with), and this
              // merged object is what BOTH the figure and the record are made
              // from — so what gets written down is what was charged, not a
              // second guess at it.
              var costed = KhaytPrintRates.withRates(part, { machine: machine, preset: preset, settings: settings });
              var ctx = { inventory: inventory, settings: settings, consumables: consumables };
              return {
                cost: KhaytCalculatorCost.computePartBaseCost(costed, ctx),
                parts: KhaytCalculatorCost.computePartBreakdown(costed, ctx),
                rates: {
                  wearRate: +costed.wearRate || 0, powerDraw: +costed.powerDraw || 0,
                  elecRate: +costed.elecRate || 0, prepTime: +costed.prepTime || 0,
                  postTime: +costed.postTime || 0, laborRate: +costed.laborRate || 0,
                  failureRate: +costed.failureRate || 0
                }
              };
            })(ARG0, ARG1, ARG2, ARG3, ARG4, ARG5)
            """,
                          [part, .array(inventory), .object(settings),
                           machine ?? .null, preset ?? .null, .array(consumables)], as: CostedPart.self)
    }

    public struct CostedPart: Decodable, Sendable, Hashable {
        public let cost: Double
        public let parts: CostParts
        public let rates: Rates
    }

    /// The seven figures a part is costed at, in the shape the book stores them
    /// — the same seven `renderer/build.js` writes on every part it saves.
    public struct Rates: Decodable, Sendable, Hashable {
        public let wearRate: Double
        public let powerDraw: Double
        public let elecRate: Double
        public let prepTime: Double
        public let postTime: Double
        public let laborRate: Double
        public let failureRate: Double

        /// As a record writes them down.
        public var fields: [String: JSONValue] {
            ["wearRate": .number(wearRate), "powerDraw": .number(powerDraw),
             "elecRate": .number(elecRate), "prepTime": .number(prepTime),
             "postTime": .number(postTime), "laborRate": .number(laborRate),
             "failureRate": .number(failureRate)]
        }
    }

    /// What a part costs, split the way the calculator splits it.
    public struct CostParts: Decodable, Sendable, Hashable {
        /// Filament, plus any extra materials and the packaging share.
        public let material: Double
        /// Wear and electricity.
        public let machine: Double
        /// Preparation and finishing.
        public let labor: Double
        /// The failure allowance, on the sum of the other three.
        public let buffer: Double

        public var total: Double { material + machine + labor + buffer }
    }

    /// A new job, as the book records it.
    ///
    /// `settings` COMES BACK CHANGED: allocating an invoice number and a quote
    /// sequence advances counters the shop owns, and an allocation nobody
    /// writes down hands the same number to the next job. Write both.
    ///
    /// `consumables` is the shelf a product's components are costed from —
    /// the same rows the catalogue prices them with. Left empty, a job with
    /// components is priced and costed as if they were free.
    public func newOrder(_ input: [String: JSONValue], orders: [JSONValue],
                         settings: [String: JSONValue], now: Date,
                         tokens: (tracking: [UInt8], quoteApproval: [UInt8]),
                         consumables: [JSONValue] = [],
                         clients: [JSONValue] = [],
                         idTag: [UInt8]? = nil,
                         offline: Bool = false) throws -> NewOrder {
        let bytes = { (b: [UInt8]) in JSONValue.array(b.map { .number(Double($0)) }) }
        return try runtime.call2(NEW_ORDER_SCRIPT,
                                 [.object(input), .array(orders), .object(settings),
                                  .number(now.timeIntervalSince1970 * 1000),
                                  // `id`: the random tag that keeps the job's id
                                  // unique across computers (`mintOrderId`).
                                  .object(["tracking": bytes(tokens.tracking),
                                           "quoteApproval": bytes(tokens.quoteApproval),
                                           // Handed in only by a test that pins the id.
                                           "id": bytes(idTag ?? (0..<4).map { _ in UInt8.random(in: .min ... .max) })]),
                                  .array(consumables), .array(clients),
                                  // A phone writing its own book: no number allocated, no
                                  // counter moved (`ctx.offline`, lib/order-new.js).
                                  .bool(offline)],
                                 as: NewOrder.self)
    }

    /// A job that failed inspection with QC switched on, kept as a scrapped
    /// record in the QC stage — `lib/reprint.js markScrapped`.
    public func qcMarkScrapped(_ order: JSONValue, at: String) throws -> JSONValue {
        try runtime.call2("KhaytReprint.markScrapped(ARG0, ARG1)", [order, .string(at)], as: JSONValue.self)
    }

    /// What `linkedReprint` made: the new job, the log with it first and the
    /// original carrying `reprintedInto`, and the settings with the invoice
    /// counter advanced — all three written in the same write.
    public struct LinkedReprint: Decodable, Sendable {
        public let order: JSONValue
        public let printLog: [JSONValue]
        public let settings: [String: JSONValue]
    }

    /// A linked reprint of `originalId` through the shared `newOrder`, as the
    /// desktop makes one after a QC failure (`lib/reprint.js create`). `cost`
    /// is `shop` (no charge) or `billable`. Nil when the job is not in the log.
    public func linkedReprint(of originalId: String, printLog: [JSONValue],
                              settings: [String: JSONValue], now: Date,
                              tokens: (tracking: [UInt8], quoteApproval: [UInt8]),
                              inventory: [JSONValue], consumables: [JSONValue], clients: [JSONValue],
                              reason: String, cost: String, partIdBase: String,
                              offlineIdTag: [UInt8]? = nil) throws -> LinkedReprint? {
        let bytes = { (b: [UInt8]) in JSONValue.array(b.map { .number(Double($0)) }) }
        // `offlineIdTag`: the iPhone writing its own book — no number taken,
        // no counter moved (`lib/reprint.js`'s `offline`). The Mac passes nil.
        var tokenRow: [String: JSONValue] = ["tracking": bytes(tokens.tracking), "quoteApproval": bytes(tokens.quoteApproval)]
        if let offlineIdTag { tokenRow["id"] = bytes(offlineIdTag) }
        return try runtime.call2("""
            KhaytReprint.create(ARG0, ARG1, {
              settings: ARG2, now: ARG3, tokens: ARG4, inventory: ARG5, consumables: ARG6,
              clients: ARG7, reason: ARG8, cost: ARG9, partIdBase: ARG10, offline: ARG11 })
            """,
            [.string(originalId), .array(printLog), .object(settings),
             .number(now.timeIntervalSince1970 * 1000),
             .object(tokenRow),
             .array(inventory), .array(consumables), .array(clients),
             .string(reason), .string(cost), .string(partIdBase), .bool(offlineIdTag != nil)],
            as: LinkedReprint?.self)
    }

    /// `lib/order-new.js`'s `inShopCurrency`: a saved job's shipping, extra
    /// lines and agreed prices back in the shop's currency, at today's rate,
    /// for loading it into the new-job sheet again. The sheet reads every
    /// figure as the shop's and `newOrder` converts on save, so a euro job
    /// loaded as stored would be converted twice. Returns
    /// `{ fx, shippingCost, extraLines, parts }`.
    public func inShopCurrency(_ order: JSONValue, settings: [String: JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytOrderNew.inShopCurrency(ARG0, ARG1)", [order, .object(settings)],
                          as: [String: JSONValue].self)
    }

    /// `lib/record-duplicate.js`'s `product`: another of `product` under `id`,
    /// without the original's pictures, papers, SKU or stamps.
    public func duplicateProduct(_ product: JSONValue, id: String, today: String,
                                 suffix: String) throws -> [String: JSONValue] {
        try runtime.call2("KhaytRecordDuplicate.product(ARG0, ARG1)",
                          [product, .object(["id": .string(id), "today": .string(today),
                                             "suffix": .string(suffix)])],
                          as: [String: JSONValue].self)
    }

    // MARK: - Deleting a job or a customer

    /// Every refusal in the book — `lib/record-delete.js verdicts`: job id →
    /// `invoiced` | `paid`, customer id → why and how many. Only the refused
    /// are listed; anything absent may be deleted.
    public struct DeleteVerdicts: Decodable, Sendable, Equatable {
        public struct ClientVerdict: Decodable, Sendable, Equatable {
            public let reason: String
            public let jobs: Int
            public let giftCards: Int
            public let creditNotes: Int
        }
        public let orders: [String: String]
        public let clients: [String: ClientVerdict]
        public init(orders: [String: String] = [:], clients: [String: ClientVerdict] = [:]) {
            self.orders = orders; self.clients = clients
        }
    }

    public func deleteVerdicts(orders: [JSONValue], clients: [JSONValue],
                               giftCards: [JSONValue]) throws -> DeleteVerdicts {
        try runtime.call2("KhaytRecordDelete.verdicts({ printLog: ARG0, clients: ARG1, giftCards: ARG2 })",
                          [.array(orders), .array(clients), .array(giftCards)], as: DeleteVerdicts.self)
    }

    /// One refusal, as `deleteOrders` / `deleteClients` report it.
    public struct DeleteSkip: Decodable, Sendable, Equatable {
        public let id: String
        public let reason: String
        public let jobs: Int?
        public let giftCards: Int?
    }

    /// What a delete changed: the collections to write back, what Undo needs
    /// to put it all back (`deleted`, opaque to Swift), and what was refused.
    public struct Deleted: Decodable, Sendable {
        public let book: [String: JSONValue]
        public let deleted: [JSONValue]
        public let skipped: [DeleteSkip]
        public var deletedIds: [String] {
            deleted.compactMap { if case .object(let o) = $0, case .string(let id)? = o["id"] { id } else { nil } }
        }
    }

    /// `lib/record-delete.js deleteOrders`: delete the jobs the rule allows out
    /// of `book` (`printLog`, `inventory`, `expenses`, `wasteLog`,
    /// `timeEntries`, `loyaltyLedger`), tidying what pointed at them.
    public func deleteOrders(book: [String: JSONValue], ids: [String]) throws -> Deleted {
        try runtime.call2("KhaytRecordDelete.deleteOrders(ARG0, ARG1)",
                          [.object(book), .array(ids.map { .string($0) })], as: Deleted.self)
    }

    /// `restoreOrders`: put back what `deleteOrders` took. Returns the book.
    public func restoreOrders(book: [String: JSONValue], deleted: [JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytRecordDelete.restoreOrders(ARG0, ARG1)",
                          [.object(book), .array(deleted)], as: [String: JSONValue].self)
    }

    /// `deleteClients`: delete the customers the rule allows out of `book`
    /// (`clients`, `printLog`, `giftCards`).
    public func deleteClients(book: [String: JSONValue], ids: [String]) throws -> Deleted {
        try runtime.call2("KhaytRecordDelete.deleteClients(ARG0, ARG1)",
                          [.object(book), .array(ids.map { .string($0) })], as: Deleted.self)
    }

    /// `restoreClients`: put back what `deleteClients` took. Returns the book.
    public func restoreClients(book: [String: JSONValue], deleted: [JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("KhaytRecordDelete.restoreClients(ARG0, ARG1)",
                          [.object(book), .array(deleted)], as: [String: JSONValue].self)
    }

    // MARK: - A printer's working life: in service, under service, retired

    /// `lib/machine-status.js canDelete`: whether a printer may be deleted, and
    /// when it may not, what in the book still names it. `reason` is
    /// `has_history`, `missing` or nil; `by` is collection → how many records
    /// (`printLog`, `machMaintLog`, `printerCompletions`, …).
    public struct MachineDeleteVerdict: Decodable, Sendable, Equatable {
        public let ok: Bool
        public let reason: String?
        public let total: Int
        public let by: [String: Int]
        public init(ok: Bool, reason: String?, total: Int, by: [String: Int]) {
            self.ok = ok; self.reason = reason; self.total = total; self.by = by
        }
    }

    /// `stateOf`: `active`, `service` or `retired`.
    public func machineState(_ machine: JSONValue) throws -> String {
        try runtime.call2("KhaytMachineStatus.stateOf(ARG0)", [machine], as: String.self)
    }

    /// `canDelete` for one printer, against the WHOLE book — every collection
    /// that names a machine counts, including ones added after this was written.
    ///
    /// The rule is asked about the whole book and HANDED only what it reads
    /// (`MachineDeleteBook.trimmed`): which machine each record names. It used
    /// to be handed every field of every record, 26 MB on a shop with a large
    /// library, to count a few ids.
    public func machineCanDelete(book: [String: JSONValue], id: String) throws -> MachineDeleteVerdict {
        try runtime.call2("KhaytMachineStatus.canDelete(ARG0, ARG1)",
                          [.object(MachineDeleteBook.trimmed(book)), .string(id)],
                          as: MachineDeleteVerdict.self)
    }

    /// `canDelete` for several printers in one crossing — the machines screen
    /// asks once a load, not once a card. Trimmed the same way.
    public func machineDeleteVerdicts(book: [String: JSONValue], ids: [String]) throws -> [String: MachineDeleteVerdict] {
        try runtime.call2("""
            (function (b, ids) {
              const out = {};
              for (const id of ids) out[id] = KhaytMachineStatus.canDelete(b, id);
              return out;
            })(ARG0, ARG1)
            """, [.object(MachineDeleteBook.trimmed(book)), .array(ids.map { .string($0) })],
            as: [String: MachineDeleteVerdict].self)
    }

    /// What `remove` did: the machine list as it now stands (unchanged when it
    /// was refused), the record taken out and where it sat, and the verdict.
    public struct MachineRemoved: Decodable, Sendable {
        public let ok: Bool
        public let reason: String?
        public let total: Int
        public let by: [String: Int]
        public let removed: JSONValue?
        public let index: Int?
        public let machines: [JSONValue]
    }

    /// `remove`: delete the printer only when `canDelete` allows.
    public func removeMachine(book: [String: JSONValue], id: String) throws -> MachineRemoved {
        try runtime.call2("""
            (function (b, id) {
              const r = KhaytMachineStatus.remove(b, id);
              return Object.assign({}, r, { machines: Array.isArray(b.machines) ? b.machines : [] });
            })(ARG0, ARG1)
            """, [.object(book), .string(id)], as: MachineRemoved.self)
    }

    /// `setUnderService`: the machine record with the flag, reason and date set
    /// or cleared. `since` is an ISO day, handed in — the rule has no clock.
    public func setUnderService(_ machine: JSONValue, on: Bool, reason: String?,
                                since: String?) throws -> JSONValue {
        var opts: [String: JSONValue] = ["on": .bool(on)]
        if let reason { opts["reason"] = .string(reason) }
        if let since { opts["since"] = .string(since) }
        return try runtime.call2("KhaytMachineStatus.setUnderService(ARG0, ARG1)",
                                 [machine, .object(opts)], as: JSONValue.self)
    }

    /// What `retire` did. `machines` and `printLog` are the two collections it
    /// changes, as they now stand; `unassigned` the unfinished jobs it took the
    /// printer off.
    public struct MachineRetired: Decodable, Sendable {
        public let ok: Bool
        public let reason: String?
        public let machine: JSONValue?
        public let unassigned: [String]
        public let machines: [JSONValue]
        public let printLog: [JSONValue]
    }

    /// `retire`: retired on `at` (ISO day), off every unfinished job.
    public func retireMachine(machines: [JSONValue], printLog: [JSONValue], id: String,
                              at: String, reason: String?) throws -> MachineRetired {
        var opts: [String: JSONValue] = ["at": .string(at)]
        if let reason { opts["reason"] = .string(reason) }
        return try runtime.call2("""
            (function (b, id, o) {
              const r = KhaytMachineStatus.retire(b, id, o);
              return Object.assign({}, r, { machines: b.machines, printLog: b.printLog });
            })({ machines: ARG0, printLog: ARG1 }, ARG2, ARG3)
            """, [.array(machines), .array(printLog), .string(id), .object(opts)], as: MachineRetired.self)
    }

    /// `unretire`: back in service, its history untouched.
    public func unretireMachine(_ machine: JSONValue) throws -> JSONValue {
        try runtime.call2("KhaytMachineStatus.unretire(ARG0)", [machine], as: JSONValue.self)
    }

    // MARK: - A customer's own data (PDPL access and erasure)

    /// `lib/privacy.js buildClientDataExport`: everything the book holds about
    /// one customer — their record, communications, jobs and intake rows —
    /// as the desktop's "Export this customer's data" writes it. Never shop
    /// settings or secrets. `collections` is `{clients, printLog, waitingList,
    /// waitingListHistory}`.
    public func clientDataExport(clientId: String, collections: [String: JSONValue],
                                 nowIso: String? = nil) throws -> JSONValue {
        try runtime.call2("KhaytPrivacy.buildClientDataExport(ARG0, ARG1, ARG2 || undefined)",
                          [.string(clientId), .object(collections), nowIso.map { .string($0) } ?? .null],
                          as: JSONValue.self)
    }

    /// What `lib/privacy.js planClientErasure` says an erasure touches. Read
    /// only: the caller applies it, inside one store write.
    public struct ErasurePlan: Decodable, Sendable, Equatable {
        public struct Counts: Decodable, Sendable, Equatable {
            public let orders: Int
            /// Jobs that keep the customer's name on a full erase, because an
            /// invoice or a payment was recorded on them.
            public let keptNames: Int
            /// Gift cards that keep the holder's name on a full erase, because
            /// they still carry a balance — money the shop owes.
            public let keptCards: Int
            public let loyaltyLedger: Int
            public let intake: Int
            public let communications: Int
        }
        /// `unlink` or `full`.
        public let mode: String
        public let clientId: String
        public let orderIds: [String]
        public let blankNameOrderIds: [String]
        public let keepNameOrderIds: [String]
        public let purgeIntakeIds: [String]
        public let purgeIntakeHistoryIds: [String]
        public let purgeCommLog: Bool
        /// Spent cards whose holder a full erase takes off.
        public let unlinkGiftCardIds: [String]
        /// Cards with a balance, which keep their holder.
        public let keepGiftCardIds: [String]
        /// Whether a full erase blanks `clientId` on the loyalty-ledger rows.
        public let unlinkLoyaltyLedger: Bool
        public let counts: Counts
    }

    /// `lib/privacy.js planClientErasure`. `full` is a full erase; anything
    /// else unlinks.
    public func planClientErasure(clientId: String, collections: [String: JSONValue],
                                  full: Bool) throws -> ErasurePlan {
        try runtime.call2("KhaytPrivacy.planClientErasure(ARG0, ARG1, ARG2)",
                          [.string(clientId), .object(collections), .string(full ? "full" : "unlink")],
                          as: ErasurePlan.self)
    }

    /// What a job's components cost — `lib/order-new.js componentsCost`, the
    /// figure `newOrder` adds to the cart, so a screen previewing the price
    /// adds the same one.
    public func jobComponentsCost(_ components: JSONValue, assemblyQty: Double,
                                  consumables: [JSONValue]) throws -> Double {
        try runtime.call2("KhaytOrderNew.componentsCost(ARG0, ARG1, ARG2)",
                          [components, .number(assemblyQty), .array(consumables)],
                          as: Double.self)
    }

    // MARK: - Several prints that are one object

    /// What a kit's jobs add up to, WITH the count behind each total.
    ///
    /// `measuredTime` and `measuredWeight` are not decoration. Summing
    /// `actualPrintTime` across entries where some are null yields a number
    /// that looks like the kit's total and silently omits whatever was never
    /// measured — the single bug `lib/print-kits.js` exists to avoid — so a
    /// caller that shows a total without its count has reintroduced it at the
    /// last step.
    public struct KitRollup: Decodable, Sendable {
        public let jobs: Int
        public let estHours: Double
        public let estGrams: Double
        public let actualHours: Double
        public let actualGrams: Double
        /// Null when the kit spans two currencies: 12 SAR + 3 EUR is 15 of nothing.
        public let cost: Double?
        public let currency: String?
        public let mixedCurrency: Bool
        public let measuredTime: Int
        public let measuredWeight: Int
        public let costed: Int
    }

    /// How far the estimate was off across the whole kit.
    ///
    /// Absent unless EVERY counted job was measured — a kit where three of four
    /// are measured has a real per-job story and no kit-level delta, because
    /// the estimate covers four jobs and the actual covers three.
    public struct KitAccuracy: Decodable, Sendable {
        public let time: Double?
        public let weight: Double?
    }

    /// One kit: several print-log entries that are one physical object.
    public struct PrintKit: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
        /// The definition is gone and the jobs are not. `groupByKit` keeps
        /// these on purpose: a deleted name must not take the shop's history
        /// off the screen with it, and the kit keeps a name derived from its
        /// own work rather than showing a raw id.
        public let orphaned: Bool
        public let rollup: KitRollup
        public let accuracy: KitAccuracy?
        /// Every job counted AND measured on both axes.
        public let complete: Bool
        /// The order ids, newest-first within the kit, rather than the whole
        /// records — Swift already has those, and crossing them back would be
        /// the largest payload in this file for no new information.
        public let jobIds: [String]
    }

    /// Group the print log into kits, each with its rollup already totalled.
    ///
    /// `isComplete` is asked here rather than exposed as its own bridge: it
    /// takes a kit, and a kit that has crossed into Swift is no longer the
    /// shape it wants.
    public func kits(orders: [JSONValue], defs: [JSONValue]) throws -> [PrintKit] {
        try runtime.call2("""
            (function (a) {
              var g = KhaytPrintKits.groupByKit(a.orders, a.defs);
              return (g.kits || []).map(function (k) {
                return {
                  id: k.id, name: k.name, orphaned: !!k.orphaned,
                  rollup: k.rollup, accuracy: k.accuracy,
                  complete: KhaytPrintKits.isComplete(k),
                  jobIds: (k.entries || []).map(function (e) {
                    return String((e && e.id) || '');
                  }),
                };
              });
            })(ARG0)
            """,
            [.object(["orders": .array(orders), "defs": .array(defs)])],
            as: [PrintKit].self)
    }

    /// Which kit a typed name means, and whether saying it made a new one.
    public struct KitName: Decodable, Sendable {
        public let id: String
        public let name: String
        public let created: Bool
    }

    /// An exact name (ignoring case and repeated spaces) IS that kit.
    ///
    /// Reusing it rather than minting a second one is the whole point: you
    /// print three parts, file them as "Dragon", print the fourth next week,
    /// and reproducing the string from memory must not cost you a second kit
    /// with the rollup split between them.
    ///
    /// The id is supplied rather than minted in JavaScript because minting one
    /// is the host's job — the same reason nothing in `lib/` reads a clock.
    public func resolveKitName(_ name: String, known: [JSONValue],
                               newId: String) throws -> KitName? {
        try runtime.call2("""
            KhaytPrintKits.resolveKitName(ARG0.name, ARG0.defs, function () { return ARG0.newId; })
            """,
            [.object(["name": .string(name), "defs": .array(known),
                      "newId": .string(newId)])],
            as: KitName?.self)
    }

    /// A kit name one or two edits from this one.
    ///
    /// Offered so a near-miss is caught BEFORE it becomes a second kit, and
    /// never acted on: "Leg L" and "Leg R" are one edit apart and genuinely
    /// different, so silently merging them would move somebody's jobs on a
    /// guess.
    public struct NearKitName: Decodable, Sendable {
        public let id: String
        public let name: String
        public let distance: Int
    }

    public func similarKitNames(_ name: String, known: [JSONValue]) throws -> [NearKitName] {
        try runtime.call("KhaytPrintKits", "similarKitNames",
                         [JSONValue.string(name), JSONValue.array(known)],
                         as: [NearKitName].self)
    }

    /// Kit definitions no job points at any more.
    ///
    /// Deliberately NOT the mirror of `orphaned`: that is a job whose
    /// definition is gone, this is a definition whose jobs are.
    public func emptyKitIds(orders: [JSONValue], defs: [JSONValue]) throws -> [String] {
        try runtime.call("KhaytPrintKits", "emptyKitIds",
                         [JSONValue.array(orders), JSONValue.array(defs)],
                         as: [String].self)
    }

    // MARK: - A product's pictures

    /// What a picture IS, which is the question this whole feature turns on.
    ///
    /// A customer looking at a listing is asking something the pictures rarely
    /// answer: is that a render, or is that what arrives? Guessing wrong is a
    /// refund. The labels come from the shared rule rather than a Swift enum,
    /// so adding a kind is one edit in `lib/` and not two that can disagree.
    public struct ProductImageKind: Decodable, Sendable, Identifiable {
        public let key: String
        public let label: String
        public let hint: String
        public var id: String { key }
    }

    /// One picture on a product.
    public struct ProductImage: Decodable, Sendable, Identifiable {
        public let id: String
        /// The file on disk, relative to the `products` folder beside the book.
        public let path: String
        /// A small data URI, which is what the grid draws.
        public let thumbnail: String
        public let kind: String
        public let caption: String
    }

    /// A product's pictures, and the legacy fields kept as a VIEW of the first.
    ///
    /// `imagePath` and `thumbnail` are still written because everything else
    /// reads them — the storefront catalogue, the published portal, label
    /// printing — and renaming the field everywhere at once would be a far
    /// larger and riskier change. They mirror `images[0]`; they are not a
    /// second source of truth.
    public struct ProductPictures: Decodable, Sendable {
        public let images: [ProductImage]
        public let imagePath: String
        public let thumbnail: String
    }

    public func productImageKinds() throws -> [ProductImageKind] {
        try runtime.call2("KhaytProductImages.KINDS", [], as: [ProductImageKind].self)
    }

    /// Read a product's pictures, whatever shape the record arrived in.
    ///
    /// This is the MIGRATION, and it is the reason the module is bundled rather
    /// than rewritten: a product can carry legacy fields, the array, or both,
    /// and "the array wins except when it is empty" has to mean the same thing
    /// in both apps.
    public func productPictures(of product: JSONValue) throws -> ProductPictures {
        try runtime.call("KhaytProductImages", "normalise", [product], as: ProductPictures.self)
    }

    /// The product record with its pictures normalised, for writing back.
    public func applyProductPictures(_ product: JSONValue) throws -> JSONValue {
        try runtime.call("KhaytProductImages", "apply", [product], as: JSONValue.self)
    }

    /// Move a picture to the front. The first is what the grid, the storefront
    /// and the invoice use, so the order is a decision the shop makes rather
    /// than an accident of upload order.
    public func makeProductImagePrimary(_ product: JSONValue, id: String) throws -> JSONValue {
        try runtime.call2("KhaytProductImages.makePrimary(ARG0, ARG1)",
                          [product, .string(id)], as: JSONValue.self)
    }

    /// Take a picture off a product, and say which file is now unreferenced.
    ///
    /// The removed record comes back so the caller can unlink the file — and
    /// the caller must do that only AFTER the save, because cancelling the
    /// sheet has to leave every picture where it was.
    public struct ProductImageRemoval: Decodable, Sendable {
        public let product: JSONValue
        public let removed: ProductImage?
    }

    public func removeProductImage(_ product: JSONValue, id: String) throws -> ProductImageRemoval {
        // `remove` mutates its argument and returns the removed record, which
        // is two results and one return value. Both are carried back rather
        // than calling twice — a second call would operate on a product that
        // had already lost the picture.
        try runtime.call2("""
            (function (p, id) {
              var gone = KhaytProductImages.remove(p, id);
              return { product: p, removed: gone };
            })(ARG0, ARG1)
            """, [product, .string(id)], as: ProductImageRemoval.self)
    }

    /// Say what a picture is. An unknown kind is REFUSED rather than stored,
    /// and the refusal reaches Swift as `changed: false` rather than silently
    /// leaving the record as it was.
    public struct ProductImageKindChange: Decodable, Sendable {
        public let product: JSONValue
        public let changed: Bool
    }

    public func setProductImageKind(_ product: JSONValue, id: String,
                                    kind: String) throws -> ProductImageKindChange {
        try runtime.call2("""
            (function (p, id, k) {
              var ok = KhaytProductImages.setKind(p, id, k);
              return { product: p, changed: !!ok };
            })(ARG0, ARG1, ARG2)
            """, [product, .string(id), .string(kind)], as: ProductImageKindChange.self)
    }

    /// Does this listing show the real thing?
    ///
    /// The question a customer is actually asking, and one a shop should be
    /// able to answer at a glance across a whole catalogue.
    public func productHasRealPhoto(_ product: JSONValue) throws -> Bool {
        try runtime.call("KhaytProductImages", "hasRealPhoto", [product], as: Bool.self)
    }

    /// The id a new picture gets. Minted by the rule so both apps name a file
    /// the same way — the filename on disk is built from it.
    public func productImageId(_ productId: String, index: Int) throws -> String {
        try runtime.call("KhaytProductImages", "imageId",
                         [JSONValue.string(productId), JSONValue.number(Double(index))],
                         as: String.self)
    }

    // MARK: - Storefronts and payment systems, by market

    /// One storefront a shop in this market is likely to be selling through.
    ///
    /// `dir` is the directions it supports: `in` to import orders, `out` to
    /// publish the catalogue. `setup == "subscriber"` means it CAN post orders
    /// and has no webhook UI to paste a URL into — the shop installs a few
    /// lines of code instead, and offering it only a link is offering it a URL
    /// with nowhere to put it.
    public struct Storefront: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let dir: [String]
        public let webhook: Bool?
        public let setup: String?
        public var importsOrders: Bool { dir.contains("in") }
        public var publishesCatalogue: Bool { dir.contains("out") }
        public var needsSubscriberCode: Bool { setup == "subscriber" }
    }

    public struct PaymentSystem: Decodable, Sendable, Identifiable {
        public let id: String
        public let name: String
    }

    /// A market: what it is called, and what it sells and gets paid through.
    public struct IntegrationMarket: Decodable, Sendable {
        /// The country's name, keyed by language — `en` and `ar` today.
        public let country: [String: String]
        public let storefronts: [Storefront]
        public let payments: [PaymentSystem]
    }

    /// The market for a locale, falling back to `en` — the rule's own fallback,
    /// not a Swift one, so a shop running a language with no curated list gets
    /// the same directory in both apps rather than an empty screen in one.
    public func integrationMarket(_ locale: String) throws -> IntegrationMarket {
        try runtime.call("KhaytIntegrations", "forLocale",
                         [JSONValue.string(locale)], as: IntegrationMarket.self)
    }

    /// Which market this shop is in — from where it SELLS, then from what it
    /// reads.
    ///
    /// The two are not the same question, and the directory used to ask only
    /// the second: a Riyadh shop running Khayt in English opened on the United
    /// States market and was offered Shopify and Stripe rather than Salla,
    /// Zid and Mada. Its book had said `country: "SA"` all along.
    ///
    /// The rule is `lib/integrations-registry.js`'s, so both apps open the
    /// directory on the same market for the same shop.
    public func integrationMarketFor(country: String, currency: String,
                                     language: String) throws -> String {
        let js = "KhaytIntegrations.marketFor("
            + "{ country: ARG0, currency: ARG1, language: ARG2 })"
        return try runtime.call2(js,
                                 [.string(country), .string(currency), .string(language)],
                                 as: String.self)
    }

    /// Every market, in the registry's own order, with the name each is shown
    /// under in a given language.
    public struct MarketChoice: Decodable, Sendable, Identifiable {
        public let id: String
        public let title: String
    }

    public func integrationMarkets(in language: String) throws -> [MarketChoice] {
        try runtime.call2("""
            (function (lang) {
              return Object.keys(KhaytIntegrations.MARKETS).map(function (loc) {
                var m = KhaytIntegrations.forLocale(loc);
                return { id: loc, title: m.country[lang] || m.country.en };
              });
            })(ARG0)
            """, [.string(language)], as: [MarketChoice].self)
    }

    /// The two links a shop pastes into its store.
    ///
    /// Built by the registry rather than here. This is a cloud ROUTE SHAPE, and
    /// a route written down twice is one that can disagree — spell it
    /// differently and the shop pastes a URL the cloud does not serve, gets no
    /// orders, and gets no error either, because the store reports a successful
    /// delivery to a 404.
    public func storefrontImportURL(cloud: String, shopId: String, platform: String) throws -> String {
        try runtime.call("KhaytIntegrations", "importUrl",
                         [JSONValue.string(cloud), JSONValue.string(shopId), JSONValue.string(platform)],
                         as: String.self)
    }

    public func storefrontFeedURL(cloud: String, shopId: String, platform: String) throws -> String {
        try runtime.call("KhaytIntegrations", "feedUrl",
                         [JSONValue.string(cloud), JSONValue.string(shopId), JSONValue.string(platform)],
                         as: String.self)
    }

    /// The Medusa subscriber a shop pastes into its own project, and where.
    ///
    /// The URL is embedded in a double-quoted TypeScript string literal, and
    /// the module escapes the two characters that could end it rather than
    /// trusting that the value came from the shop's own settings — "it is our
    /// own URL" being exactly how injection bugs are argued for.
    public func medusaSubscriber(importURL: String) throws -> String {
        try runtime.call("KhaytMedusa", "subscriberSource",
                         [JSONValue.string(importURL)], as: String.self)
    }

    /// What an online order can take off the shelf, and what is left to print.
    ///
    /// `payload` is an intake row exactly as khayt-cloud filed it — the whole
    /// object, not fields picked out of it here. The basket khayt-cloud files
    /// is a flattened string (`• Falcon hood × 6`), and reading it back is
    /// `lib/shelf-sale.js`'s job precisely so there is ONE reader of that
    /// format rather than one per host.
    ///
    /// `stock` is `settings.storefront.stockQty`.
    public func shelfSaleReading(payload: JSONValue, products: [JSONValue],
                                 stock: JSONValue) throws -> JSONValue {
        try runtime.call("KhaytShelfSale", "read",
                         [payload, .object(["products": .array(products), "stock": stock])],
                         as: JSONValue.self)
    }

    /// The same reading, as the ordered list of things to do about it.
    public func shelfSaleEffects(_ reading: JSONValue, at: Date) throws -> [JSONValue] {
        try runtime.call("KhaytShelfSale", "effects",
                         [reading, .string(StoreWriter.iso(at))], as: [JSONValue].self)
    }

    // MARK: - Web-store orders, both ways (lib/webstore-order.js)
    //
    // Through `call2`, not `call`: these carry a stranger's order — the name
    // and contact a storefront customer typed — and `call2` binds arguments
    // as values rather than as source text.

    /// Whether a queue item may become a job by itself, and why not.
    public struct WebStoreDecision: Decodable, Sendable, Equatable {
        public let auto: Bool
        public let platform: String
        public let paid: Bool
        /// `ok`, `hand_request`, `no_reference`, `unpaid` or `payment_unknown`.
        public let reason: String
    }

    public func webStoreDecision(_ payload: JSONValue) throws -> WebStoreDecision {
        try runtime.call2("KhaytWebstoreOrder.decide(ARG0)", [payload], as: WebStoreDecision.self)
    }

    /// Which customer a queue item is: one in the book, or one to create.
    public struct WebStoreCustomer: Decodable, Sendable, Equatable {
        public let clientId: String?
        public let name: String
        /// `email`, `phone`, or nil for a new customer.
        public let matched: String?
        /// The record to add when nobody matched — without an id or a date,
        /// which are the caller's.
        public let create: JSONValue?
    }

    /// Nil when the order names nobody at all.
    public func webStoreCustomer(_ payload: JSONValue, clients: [JSONValue]) throws -> WebStoreCustomer? {
        try runtime.call2("KhaytWebstoreOrder.customerFor(ARG0, ARG1)", [payload, .array(clients)],
                          as: WebStoreCustomer?.self)
    }

    /// One job's progress as the store is told it — the body
    /// docs/handoffs/webstore-order-status.md specifies.
    public struct WebStoreStatus: Codable, Sendable, Equatable {
        public let ref: String
        public let platform: String
        public let jobId: String
        public let status: String
        public let trackingNumber: String?
        public let carrier: String?
        public let carrierName: String?
        public let trackingUrl: String?
        public let shippedAt: String?
        public let deliveredAt: String?
        public let updatedAt: String?
    }

    /// The updates a store has not been told. `sent` is ref to fingerprint.
    public func webStoreStatusesOwed(printLog: [JSONValue], sent: [String: String],
                                     notBefore: String, max: Int = 100) throws -> [WebStoreStatus] {
        try runtime.call2("KhaytWebstoreOrder.pending(ARG0, ARG1, ARG2)",
                          [.array(printLog), .object(sent.mapValues(JSONValue.string)),
                           .object(["notBefore": .string(notBefore), "max": .number(Double(max))])],
                          as: [WebStoreStatus].self)
    }

    /// What makes two updates the same one — what a host remembers it sent.
    public func webStoreFingerprint(_ update: WebStoreStatus) throws -> String {
        let value = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(update))
        return try runtime.call2("KhaytWebstoreOrder.fingerprint(ARG0)", [value], as: String.self)
    }

    /// The body of `PUT /customers`, built by `KhaytCustomerRecords.build`.
    ///
    /// `body` is kept as JSON: the Mac sends it as it came and never reads a
    /// field of it, so a field added to the module reaches the cloud without
    /// a Swift change.
    public struct CustomerRecords: Decodable, Sendable {
        public let body: JSONValue
        public let published: Int
        public let withoutEmail: Int
        public let sharedEmail: Int
        /// What was left out to keep the body under the cloud's 4 MB.
        public let trimmed: Trimmed
        public struct Trimmed: Decodable, Sendable { public let orders: Int; public let people: Int }
    }

    public func customerRecords(clients: [JSONValue], printLog: [JSONValue],
                                settings: [String: JSONValue]) throws -> CustomerRecords {
        try runtime.call2("KhaytCustomerRecords.build(ARG0, ARG1, ARG2)",
                          [.array(clients), .array(printLog), .object(settings)],
                          as: CustomerRecords.self)
    }

    /// Whether this build lets the switch be on, and whether the book has it on.
    public func customerRecordsState(settings: [String: JSONValue]) throws -> (ready: Bool, on: Bool) {
        struct State: Decodable { let ready: Bool; let on: Bool }
        let s = try runtime.call2(
            "({ ready: KhaytCustomerRecords.READY, on: KhaytCustomerRecords.enabled(ARG0) })",
            [.object(settings)], as: State.self)
        return (s.ready, s.on)
    }

    /// `put`, `delete` or `none` — `KhaytCustomerRecords.next`.
    public func customerRecordsNext(on: Bool, fingerprint: String,
                                    memory: (fingerprint: String, at: String)?, now: String) throws -> String {
        let m: JSONValue = memory.map { .object(["fingerprint": .string($0.fingerprint), "at": .string($0.at)]) } ?? .null
        return try runtime.call2("KhaytCustomerRecords.next(ARG0, ARG1, ARG2, ARG3)",
                                 [.bool(on), .string(fingerprint), m, .string(now)], as: String.self)
    }

    /// `KhaytWhatsappStatus.apply`: the clients with their lines moved on.
    public struct WhatsAppApplied: Decodable, Sendable {
        public let clients: [JSONValue]
        public let changed: Int
        public let unmatched: Int
    }

    public func applyWhatsAppStatuses(clients: [JSONValue], items: [JSONValue]) throws -> WhatsAppApplied {
        try runtime.call2("KhaytWhatsappStatus.apply(ARG0, ARG1)", [.array(clients), .array(items)],
                          as: WhatsAppApplied.self)
    }

    /// One line of an online order, priced — `KhaytWebstoreOrder.linePrices`.
    public struct WebStoreLinePrice: Decodable, Sendable, Equatable {
        public let productId: String?
        public let qty: Int
        /// Per one. Nil for a line nothing could price.
        public let unit: Double?
        public let total: Double
        /// `line`, `listed`, `published`, `typed`, `computed` or `none`.
        public let source: String
    }

    public struct WebStorePricing: Decodable, Sendable, Equatable {
        public let lines: [WebStoreLinePrice]
        public let total: Double
        /// False when no line found a price at all.
        public let priced: Bool
    }

    /// Each line at the price the catalogue published for it, times how many.
    /// `computed` is product id → what this app's own price rule makes it, for
    /// a product nothing published.
    ///
    /// `listed` is product id → the price the store LISTS it at now, as last
    /// read back from Khayt Cloud: it wins over the book, whose price may be a
    /// re-price the store is holding for review. A line's own `unitPrice` wins
    /// over both.
    public func webStoreLinePrices(lines: [JSONValue], products: [JSONValue], settings: JSONValue,
                                   computed: [String: Double],
                                   listed: [String: Double] = [:]) throws -> WebStorePricing {
        try runtime.call2("""
            KhaytWebstoreOrder.linePrices(ARG0, { products: ARG1, settings: ARG2, computed: ARG3, listed: ARG4 })
            """,
                          [.array(lines), .array(products), settings,
                           .object(computed.mapValues(JSONValue.number)),
                           .object(listed.mapValues(JSONValue.number))],
                          as: WebStorePricing.self)
    }

    /// What the platform says the customer paid, or nil when it did not say.
    ///
    /// `settings` say whether tax is added on top: a line's price is then the
    /// pre-tax figure, and the customer paid it plus the tax.
    public func webStorePaidTotal(_ payload: JSONValue,
                                  settings: [String: JSONValue] = [:]) throws -> Double? {
        try runtime.call2("KhaytWebstoreOrder.paidTotal(ARG0, {settings: ARG1})",
                          [payload, .object(settings)], as: Double?.self)
    }

    /// What the customer is asked to pay for this order, in its own currency —
    /// `orderGrossRaw`: the price, plus the tax on a shop that adds it on top.
    public func grossRaw(order: JSONValue, settings: [String: JSONValue]) throws -> Double {
        try runtime.call2("KhaytOrderMoney.orderGrossRaw(ARG0, {settings: ARG1})",
                          [order, .object(settings)], as: Double.self)
    }

    public func medusaSubscriberPath() throws -> String {
        try runtime.call2("KhaytMedusa.SUBSCRIBER_PATH", [], as: String.self)
    }

    // MARK: - Drafting a quote from a description

    /// One request to a provider, shaped by whichever one the shop chose.
    ///
    /// Four providers spell structured output three different ways, and none of
    /// that belongs in Swift. This is `buildRequest`'s answer, carried across.
    public struct AiRequest: Decodable, Sendable {
        public let url: String
        public let headers: [String: String]
        /// The JSON body, already shaped. Swift encodes it and sends it; it has
        /// no opinion about what is in it.
        public let body: JSONValue
        public let provider: String
        public let model: String
    }

    /// Why a request could not be built. A configuration fault the shop has to
    /// see, not a network error worth retrying — which is why `buildRequest`
    /// throws rather than returning half a request.
    public struct AiRefused: Error, LocalizedError, Sendable {
        public let sentence: String
        public var errorDescription: String? { sentence }
    }

    /// Build the quote-extraction call for this shop.
    ///
    /// ── CONSENT IS CHECKED HERE, NOT ONLY ON THE SCREEN ───────────────────
    ///
    /// This is the single point where shop data leaves the device, so a caller
    /// that forgets to ask — or a future one that never knew to — still cannot
    /// transmit a feature the owner has not agreed to. `main.js` enforces it at
    /// exactly the same place and says the same thing about why.
    public func aiQuoteRequest(settings: [String: JSONValue], description: String,
                               materials: [JSONValue], apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'quote')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              // The tool's NAME and DESCRIPTION are what the model leans on, so
              // each task gets its own rather than one shared 'quote_extract'.
              var t = KhaytAiTools.resolveTool('quote', KhaytAiQuote.EXTRACTION_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiQuote.buildSystemContext(a.materials),
                prompt: a.description,
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "description": .string(description),
                      "materials": .array(materials), "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// What the model sent back, validated.
    ///
    /// `ok` false is an answer: the model may refuse, run out of tokens, or
    /// return something that is not a draft, and a shop is owed the reason
    /// rather than an empty form.
    public struct AiQuoteDraft: Decodable, Sendable {
        public let ok: Bool
        /// Present only when `ok`. The model's physical facts — never a price.
        public let draft: JSONValue?
        /// Why not, when not.
        public let problem: String?
    }

    /// Read one reply with the provider that shaped it, then validate it.
    ///
    /// Both halves together because a draft that parses and fails validation is
    /// the same outcome to a caller as one that does not parse: nothing usable
    /// arrived, and the sentence differs.
    public func aiQuoteRead(settings: [String: JSONValue],
                            response: JSONValue) throws -> AiQuoteDraft {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              if (!out.ok) {
                return { ok: false, draft: null,
                         problem: KhaytAiTools.describeStop(out.stop) };
              }
              var v = KhaytAiQuote.validateDraft(out.draft);
              if (!v.ok) {
                return { ok: false, draft: null,
                         problem: 'invalid extraction: ' + v.errors.join('; ') };
              }
              return { ok: true, draft: out.draft, problem: null };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response])],
            as: AiQuoteDraft.self)
    }

    /// Turn an accepted draft into a part the calculator can price.
    ///
    /// THE AI FILLS THE FORM; THE CALCULATOR COMPUTES THE PRICE. The module's
    /// own header calls that its governing contract, and it is why nothing here
    /// returns money: the model states physical facts, the shop's own rates turn
    /// them into a figure, and the shop can see and change every one first.
    public func aiQuoteToPart(draft: JSONValue, inventory: [JSONValue],
                              defaults: [String: JSONValue],
                              reclaimsTax: Bool) throws -> JSONValue {
        try runtime.call2("""
            KhaytAiQuote.draftToPart(ARG0, { inventory: ARG1, defaults: ARG2, reclaimsTax: ARG3 })
            """,
            [draft, .array(inventory), .object(defaults), .bool(reclaimsTax)],
            as: JSONValue.self)
    }

    /// The shared retry policy, so the two apps cannot disagree about a 429.
    public struct AiRetry: Decodable, Sendable {
        public let retry: Bool
        public let afterMs: Double
    }

    public func aiRetry(status: Int, attempt: Int, retryAfter: String?) throws -> AiRetry {
        try runtime.call2("""
            (function (a) {
              return {
                retry: KhaytAiTools.shouldRetry(a.status),
                afterMs: KhaytAiTools.retryDelayMs(a.attempt, a.retryAfter),
              };
            })(ARG0)
            """,
            [.object(["status": .number(Double(status)), "attempt": .number(Double(attempt)),
                      "retryAfter": retryAfter.map { JSONValue.string($0) } ?? .null])],
            as: AiRetry.self)
    }

    /// The sentence a shop reads for an HTTP fault — the other app's wording.
    public func aiHttpError(status: Int, body: JSONValue) throws -> String {
        try runtime.call2("KhaytAiTools.describeHttpError(ARG0, ARG1)",
                          [.number(Double(status)), body], as: String.self)
    }

    // MARK: - What to charge, from what this shop has actually made

    /// One finished job the shop can be compared against.
    public struct PriceExample: Decodable, Sendable, Identifiable {
        public let project: String
        public let price: Double
        public let marginPct: Double
        public var id: String { project + "-" + String(price) }
    }

    /// What this shop has actually realized, on jobs like this one.
    ///
    /// ── NO MODEL IS INVOLVED, AND THAT IS THE POINT ───────────────────────
    ///
    /// `buildComparables` is deterministic arithmetic over the shop's own
    /// history. A shop with the assistant switched off entirely — or with no
    /// key, or no wish to send anything anywhere — still gets "six comparable
    /// jobs, median 34%", which is most of the value and none of the risk.
    /// The model only phrases a recommendation on top of numbers that are
    /// already on the screen.
    ///
    /// `basis` says what the answer is made of: `material` when there were at
    /// least three jobs in the same family, `all` when it had to fall back to
    /// every priced job, and `none` when the shop has no priced history yet.
    /// A median over two jobs presented as "your margin" is the sort of figure
    /// that gets acted on and should not be.
    public struct PriceComparables: Decodable, Sendable {
        public let basis: String
        public let material: String
        public let count: Int
        public let avgMarginPct: Double?
        public let medianMarginPct: Double?
        public let minMarginPct: Double?
        public let maxMarginPct: Double?
        public let suggestedMargin: Double?
        /// What to type in the job's margin field — a MARKUP on cost
        /// (`lib/pricing.js`) — to earn `suggestedMargin` on the price.
        /// Nil when no markup can (`KhaytAiPrice.markupFromMargin`).
        public let suggestedMarkup: Double?
        public let examples: [PriceExample]?

        /// Enough history to be worth showing at all.
        public var hasHistory: Bool { count > 0 && basis != "none" }
        /// Made of the same material, rather than of everything the shop sells.
        public var sameMaterial: Bool { basis == "material" }
    }

    /// The shop's own comparable margins for a material.
    ///
    /// `settings` is NOT optional in practice even though the rule tolerates
    /// its absence: without it the margins come back gross, and for an
    /// inclusive-VAT shop that is the margin on money it never kept.
    public func priceComparables(orders: [JSONValue], material: String,
                                 settings: [String: JSONValue]) throws -> PriceComparables {
        try runtime.call2("""
            KhaytAiPrice.buildComparables(ARG0, { material: ARG1, settings: ARG2 })
            """,
            [.array(orders), .string(material), .object(settings)],
            as: PriceComparables.self)
    }

    /// The comparables as the rule shapes them, for handing to its own prompt
    /// builder. Decoding and re-encoding through `PriceComparables` would work
    /// today and lose whatever field is added to the rule tomorrow.
    public func rawPriceComparables(orders: [JSONValue], material: String,
                                    settings: [String: JSONValue]) throws -> JSONValue {
        try runtime.call2("""
            KhaytAiPrice.buildComparables(ARG0, { material: ARG1, settings: ARG2 })
            """,
            [.array(orders), .string(material), .object(settings)], as: JSONValue.self)
    }

    /// Ask the model to weigh those comparables and recommend one.
    ///
    /// Consent is checked here, where the data leaves — the comparables carry
    /// the shop's own project names, prices and margins.
    public func aiPriceRequest(settings: [String: JSONValue],
                               comparables: JSONValue, job: JSONValue,
                               shopName: String, language: String,
                               apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'price')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              var t = KhaytAiTools.resolveTool('price', KhaytAiPrice.PRICE_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiPrice.buildPriceSystem({ shopName: a.shopName, lang: a.lang }),
                prompt: KhaytAiPrice.buildPriceRequest(a.comparables, a.job),
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "comparables": comparables,
                      "job": job, "shopName": .string(shopName),
                      "lang": .string(language), "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// A recommendation, and why.
    public struct PriceSuggestion: Decodable, Sendable {
        public let ok: Bool
        public let suggestedMargin: Double?
        /// The markup on cost that earns `suggestedMargin` — what the job's
        /// margin field takes.
        public let suggestedMarkup: Double?
        public let suggestedPrice: Double?
        public let rationale: String?
        public let problem: String?
    }

    /// Read one back, falling back to the shop's own median when the model
    /// gives nothing usable — which is a real answer, not a failure: the
    /// median was computed here, from this shop's history, before anything was
    /// sent anywhere.
    public func aiPriceRead(settings: [String: JSONValue], response: JSONValue,
                            fallbackMargin: Double?) throws -> PriceSuggestion {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              var fallback = (a.fallback === null) ? null
                : { suggestedMargin: a.fallback, suggestedPrice: null, rationale: '' };
              if (!out.ok) {
                var f = KhaytAiPrice.pickPrice(null, fallback);
                return f
                  ? { ok: true, suggestedMargin: f.suggestedMargin,
                      suggestedMarkup: KhaytAiPrice.markupFromMargin(f.suggestedMargin),
                      suggestedPrice: f.suggestedPrice, rationale: f.rationale, problem: null }
                  : { ok: false, suggestedMargin: null, suggestedPrice: null,
                      rationale: null, problem: KhaytAiTools.describeStop(out.stop) };
              }
              var p = KhaytAiPrice.pickPrice(out.draft, fallback);
              if (!p) {
                return { ok: false, suggestedMargin: null, suggestedPrice: null,
                         rationale: null, problem: 'no margin in the answer' };
              }
              return { ok: true, suggestedMargin: p.suggestedMargin,
                       suggestedMarkup: KhaytAiPrice.markupFromMargin(p.suggestedMargin),
                       suggestedPrice: p.suggestedPrice, rationale: p.rationale, problem: null };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response,
                      "fallback": fallbackMargin.map { JSONValue.number($0) } ?? .null])],
            as: PriceSuggestion.self)
    }

    // MARK: - Sorting linked folders

    /// Ask the assistant what each folder of a linked folder is
    /// (`lib/ai-library.js`). Only folder paths, model counts, sub-folder
    /// names and a few file names go — the disclosure says exactly that.
    /// Consent is checked here, where the data leaves.
    public func aiLibraryRequest(settings: [String: JSONValue], entries: [JSONValue],
                                 apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'library')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              var t = KhaytAiTools.resolveTool('library', KhaytAiLibrary.LIBRARY_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiLibrary.buildLibrarySystem(),
                prompt: KhaytAiLibrary.buildLibraryRequest(a.entries),
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "entries": .array(entries), "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// The assistant's sorting, kept only where it can be believed: a path
    /// that was sent, a role that exists (`readLibraryAnswer`).
    public struct AiLibraryAnswer: Decodable, Sendable {
        public let ok: Bool
        public let roles: [String: String]
        public let names: [String: String]
        public let dropped: Int
        public let problem: String?
        /// The provider's token counts, for `aiUsageRecord`.
        public let usage: JSONValue?
    }

    public func aiLibraryRead(settings: [String: JSONValue], response: JSONValue,
                              sentPaths: [String]) throws -> AiLibraryAnswer {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              // `usageOf` normalises every provider to {inputTokens,
              // outputTokens}; the ledger (`KhaytAiUsage.record`) counts the
              // provider's own spelling. Spelled for it here.
              var u = out.usage
                ? { input_tokens: out.usage.inputTokens, output_tokens: out.usage.outputTokens } : null;
              if (!out.ok) {
                return { ok: false, roles: {}, names: {}, dropped: 0,
                         problem: KhaytAiTools.describeStop(out.stop), usage: u };
              }
              var r = KhaytAiLibrary.readLibraryAnswer(out.draft, a.paths);
              return { ok: true, roles: r.roles, names: r.names, dropped: r.dropped,
                       problem: null, usage: u };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response,
                      "paths": .array(sentPaths.map(JSONValue.string))])],
            as: AiLibraryAnswer.self)
    }

    /// Ask the assistant to group the loose files at the top of a linked
    /// folder (`lib/ai-library.js buildLooseRequest`). Only the files' own
    /// names go, numbered in copy order, at most `LIMITS.looseNames` — the
    /// disclosure says so. Consent is the folder sort's, checked here.
    public func aiLooseRequest(settings: [String: JSONValue], names: [String],
                               apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'library')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              var t = KhaytAiLibrary.looseTool();
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiLibrary.buildLooseSystem(),
                prompt: KhaytAiLibrary.buildLooseRequest(a.names),
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "names": .array(names.map(JSONValue.string)),
                      "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// The assistant's prints for one batch of loose names, kept only where
    /// they can be believed (`readLooseAnswer`): members are indices into
    /// the batch that was sent.
    public struct AiLooseAnswer: Decodable, Sendable {
        public struct Print: Decodable, Sendable, Equatable {
            public let name: String
            public let members: [Int]
        }
        public let ok: Bool
        public let prints: [Print]
        public let dropped: Int
        public let problem: String?
        public let usage: JSONValue?
    }

    public func aiLooseRead(settings: [String: JSONValue], response: JSONValue,
                            count: Int) throws -> AiLooseAnswer {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              var u = out.usage
                ? { input_tokens: out.usage.inputTokens, output_tokens: out.usage.outputTokens } : null;
              if (!out.ok) {
                return { ok: false, prints: [], dropped: 0,
                         problem: KhaytAiTools.describeStop(out.stop), usage: u };
              }
              var r = KhaytAiLibrary.readLooseAnswer(out.draft, a.count);
              return { ok: true, prints: r.prints, dropped: r.dropped, problem: null, usage: u };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response, "count": .number(Double(count))])],
            as: AiLooseAnswer.self)
    }

    /// "Check pictures": one photo, and the print's own preview when there
    /// is one, sent to the assistant (`lib/ai-library.js buildPictureRequest`).
    /// Its OWN consent (`pictures`), and a provider that takes images — a
    /// request is never built otherwise (`AI_FEATURE_NOT_CONSENTED`,
    /// `AI_NO_VISION`). `photo` and `reference` are base64 JPEG.
    public func aiPictureRequest(settings: [String: JSONValue], printName: String, photo: String,
                                 reference: String?, apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'pictures')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              if (!KhaytAiProviders.takesImages(a.settings)) throw new Error('AI_NO_VISION');
              var t = KhaytAiTools.resolveTool('pictures', KhaytAiLibrary.PICTURE_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              var images = KhaytAiLibrary.pictureImages(a.photo, a.reference);
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiLibrary.buildPictureSystem(),
                prompt: KhaytAiLibrary.buildPictureRequest(a.name, images.length > 1),
                images: images,
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "name": .string(printName), "photo": .string(photo),
                      "reference": reference.map(JSONValue.string) ?? .null, "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// Whether the shop's provider takes images at all.
    public func aiTakesImages(settings: [String: JSONValue]) throws -> Bool {
        try runtime.call2("KhaytAiProviders.takesImages(ARG0)", [.object(settings)], as: Bool.self)
    }

    public struct AiPictureAnswer: Decodable, Sendable {
        public let ok: Bool
        /// yes / no / unsure.
        public let verdict: String
        /// attach / ticked / rejected / unticked (`pictureOutcome`).
        public let outcome: String
        public let problem: String?
        public let usage: JSONValue?
    }

    public func aiPictureRead(settings: [String: JSONValue], response: JSONValue,
                              hasReference: Bool) throws -> AiPictureAnswer {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              var u = out.usage
                ? { input_tokens: out.usage.inputTokens, output_tokens: out.usage.outputTokens } : null;
              var v = out.ok ? KhaytAiLibrary.readPictureAnswer(out.draft) : 'unsure';
              return { ok: !!out.ok, verdict: v, outcome: KhaytAiLibrary.pictureOutcome(v, a.ref),
                       problem: out.ok ? null : KhaytAiTools.describeStop(out.stop), usage: u };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response, "ref": .bool(hasReference)])],
            as: AiPictureAnswer.self)
    }

    /// The verdict rule alone, for the Mac to follow it without a reply.
    public func aiPictureOutcome(verdict: String, hasReference: Bool) throws -> String {
        try runtime.call2("KhaytAiLibrary.pictureOutcome(ARG0, ARG1)", [.string(verdict), .bool(hasReference)],
                          as: String.self)
    }

    /// `lib/ai-library.js LIMITS`, for the Mac's batching to agree with.
    public func aiLibraryLimits() throws -> [String: Int] {
        try runtime.call2("KhaytAiLibrary.LIMITS", [], as: [String: Int].self)
    }

    /// One call folded into the book's AI spend ledger (`settings.aiUsage`,
    /// `lib/ai-usage.js record`) — the same ledger the desktop keeps.
    public func aiUsageRecord(ledger: JSONValue, task: String, model: String,
                              usage: JSONValue, now: Date) throws -> JSONValue {
        try runtime.call2("""
            KhaytAiUsage.record(ARG0 && typeof ARG0 === 'object' ? ARG0 : {},
                                { task: ARG1, model: ARG2, usage: ARG3, now: ARG4 })
            """,
            [ledger, .string(task), .string(model), usage, .number(now.timeIntervalSince1970 * 1000)],
            as: JSONValue.self)
    }

    /// This month's AI spend per feature, from `settings.aiUsage` — the
    /// desktop's `aiSpendHtml`, through `KhaytAiUsage.summarize`. Each row's
    /// `labelKey` is the feature's translation key (`ai-privacy`), or nil for
    /// a task no feature names. `estimated` is the model having no price of
    /// its own, so Opus rates were assumed.
    public struct AiSpend: Decodable, Sendable, Equatable {
        public struct Row: Decodable, Sendable, Equatable {
            public let task: String
            public let labelKey: String?
            public let calls: Int
            public let cost: String
        }
        public let month: String
        public let rows: [Row]
        public let total: String
        public let estimated: Bool
    }

    public func aiSpend(settings: [String: JSONValue], now: Date) throws -> AiSpend {
        try runtime.call2("""
            (function (s, now) {
              var U = KhaytAiUsage, P = KhaytAiPrivacy;
              var r = U.summarize(s && s.aiUsage, now);
              return {
                month: r.month,
                rows: r.rows.map(function (row) {
                  var spec = P && P.AI_FEATURES[row.task];
                  return { task: row.task, labelKey: spec ? spec.labelKey : null,
                           calls: row.calls, cost: U.fmtUsd(row.costExact) };
                }),
                total: U.fmtUsd(r.total.cost),
                estimated: U.isEstimatedModel(((s && s.ai) || {}).model),
              };
            })(ARG0, ARG1)
            """,
            [.object(settings), .number(now.timeIntervalSince1970 * 1000)], as: AiSpend.self)
    }

    // MARK: - The environment log (`lib/env-log.js`)

    /// One reading of `envLogs`, the desktop's shape.
    public struct EnvReading: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let timestamp: String
        public let temperature: Double?
        public let humidity: Double?
        public let machineId: String?
        public let notes: String
    }

    /// Why a typed reading cannot be logged — a translation key — or nil.
    public func envLogCheck(temperature: String, humidity: String) throws -> String? {
        let said = try runtime.call2("KhaytEnvLog.check({ temperature: ARG0, humidity: ARG1 })",
                                     [.string(temperature), .string(humidity)], as: JSONValue.self)
        if case .string(let key) = said { return key }
        return nil
    }

    /// The record to append, or `.null` when the check refuses it.
    public func envLogEntry(temperature: String, humidity: String, machineId: String?, notes: String,
                            id: String, now: Date) throws -> JSONValue {
        try runtime.call2("""
            KhaytEnvLog.entry({ temperature: ARG0, humidity: ARG1, machineId: ARG2, notes: ARG3 },
                              { id: ARG4, now: ARG5 })
            """,
            [.string(temperature), .string(humidity), machineId.map(JSONValue.string) ?? .null,
             .string(notes), .string(id), .number(now.timeIntervalSince1970 * 1000)], as: JSONValue.self)
    }

    /// The list and the temperature line, as the desktop draws them.
    public struct EnvLogView: Decodable, Sendable, Equatable {
        public struct Trend: Decodable, Sendable, Equatable {
            public let readings: [Double]
            public let min: Double
            public let max: Double
        }
        public let recent: [EnvReading]
        public let trend: Trend?
    }

    public func envLogView(_ logs: [JSONValue]) throws -> EnvLogView {
        try runtime.call2("""
            (function (logs) {
              // A reading written by hand into an older book can carry a
              // number as text or no notes at all; the list reads what is
              // there rather than refusing the whole log.
              var num = function (v) { var n = +v; return v == null || v === '' || !isFinite(n) ? null : n; };
              return {
                recent: KhaytEnvLog.recent(logs).map(function (r) {
                  return { id: String(r.id == null ? '' : r.id), timestamp: String(r.timestamp || ''),
                           temperature: num(r.temperature), humidity: num(r.humidity),
                           machineId: r.machineId ? String(r.machineId) : null,
                           notes: r.notes == null ? '' : String(r.notes) };
                }),
                trend: KhaytEnvLog.temperatureTrend(logs),
              };
            })(ARG0)
            """,
            [.array(logs)], as: EnvLogView.self)
    }

    // MARK: - The web store's visitors and reviews (`lib/storefront-insights.js`)

    public struct StorefrontInsights: Decodable, Sendable, Equatable {
        public struct Top: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let name: String
            public let orders: Int
            public let carts: Int
        }
        public let empty: Bool
        public let views: Int
        public let carts: Int
        public let orders: Int
        public let conversionPct: Double
        public let top: [Top]
    }

    public func storefrontInsights(_ stats: JSONValue) throws -> StorefrontInsights {
        try runtime.call2("KhaytStorefrontInsights.insights(ARG0)", [stats], as: StorefrontInsights.self)
    }

    public struct ReviewRow: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let stars: Int
        public let comment: String
        public let name: String
        public let day: String
        public let verified: Bool
    }

    public func reviewRows(_ reviews: JSONValue) throws -> [ReviewRow] {
        try runtime.call2("KhaytStorefrontInsights.reviewRows(ARG0)", [reviews], as: [ReviewRow].self)
    }

    /// `{cloud}/review/{shopId}`, or "" without both.
    public func reviewLink(baseUrl: String, shopId: String) throws -> String {
        try runtime.call2("KhaytStorefrontInsights.reviewLink(ARG0, ARG1)",
                          [.string(baseUrl), .string(shopId)], as: String.self)
    }

    // MARK: - What a product costs, and what it is worth

    /// A product priced from its own parts.
    ///
    /// A product's price is COMPUTED, never typed: the calculator's per-part
    /// cost summed over the parts, plus bought-in components, plus the shop's
    /// margin, then whatever rounding it has asked for. `basePrice` is cost
    /// plus margin and `price` is what the shop charges — both are kept,
    /// because a shop that can only see its rounded price cannot tell a healthy
    /// margin from a rounding accident.
    public struct ProductPricing: Decodable, Sendable {
        public let cost: Double
        public let basePrice: Double
        public let price: Double
        public let priceSource: String
        /// How many parts the figures came from. ZERO is the answer that
        /// matters: a product with no parts has no cost, and saying so beats
        /// showing a confident 0.00.
        public let parts: Int
        public let hours: Double
        public let grams: Double
    }

    /// `inventory` and `settings` are the COST CONTEXT and are not optional in
    /// practice: `computePartBaseCost` falls back to renderer globals that do
    /// not exist here, and the resin branch is chosen by looking a part's
    /// filament up in the shelf. Without it a resin part is priced by the
    /// filament formula — a different answer, not a missing one.
    /// A product's parts as a job taken from it holds them, and its labour
    /// and packaging as job-level costs (`lib/product-pricing.js`
    /// `productJobParts`, #2581). With the product's own rates each part is
    /// costed WITHOUT labour and packaging and the two come back once, for
    /// `newOrder`'s `labourCost` / `packagingCost`; without, the parts as
    /// before and both 0. So a job from the product costs what the catalogue says.
    public struct ProductJobParts: Decodable, Sendable {
        public let parts: [JSONValue]
        public let labourCost: Double
        public let packagingCost: Double
    }

    /// `units`: how many of the product the line is (#2586). The rule scales
    /// each part's qty by it, charges prep once and post per unit, and boxes
    /// the line by the product's `perBox`; nothing of that is done in Swift.
    public func productJobParts(_ product: JSONValue, inventory: [JSONValue],
                                settings: [String: JSONValue],
                                consumables: [JSONValue], units: Int = 1) throws -> ProductJobParts {
        try runtime.call2("""
            KhaytProductPricing.productJobParts(ARG0,
              { inventory: ARG1, settings: ARG2, consumables: ARG3, units: ARG4 })
            """,
            [product, .array(inventory), .object(settings), .array(consumables), .number(Double(max(1, units)))],
            as: ProductJobParts.self)
    }

    /// The boxes a line of `units` of this PRODUCT ships in: `lineBoxes` with
    /// the product's own `perBoxOf` (a box each unless it says), which is the
    /// count its packaging is charged at (`productPackagingCost`).
    public func productBoxes(_ product: JSONValue, units: Int) throws -> Double {
        try runtime.call2("KhaytOrderMoney.lineBoxes(ARG0, KhaytProductPricing.perBoxOf(ARG1))",
                          [.number(Double(max(1, units))), product], as: Double.self)
    }

    /// A line's labour (`lib/order-money.js lineLabour`, #2586): prep once
    /// and post per piece for a `labourPerLine` line, the old sum otherwise.
    public func lineLabour(_ line: JSONValue) throws -> Double {
        try runtime.call2("KhaytOrderMoney.lineLabour(ARG0)", [line], as: Double.self)
    }

    /// How many boxes a line of `qty` ships in, `perBox` to a box
    /// (`lib/order-money.js lineBoxes`, #2586): ceil(qty / perBox), 1 a box each.
    public func lineBoxes(qty: Int, perBox: Double?) throws -> Double {
        try runtime.call2("KhaytOrderMoney.lineBoxes(ARG0, ARG1)",
                          [.number(Double(max(1, qty))), perBox.map(JSONValue.number) ?? .null],
                          as: Double.self)
    }

    /// A job's cost (`lib/order-money.js jobCost`): its parts' `baseCost` plus
    /// the job-level costs, each counted unless its flag is false.
    public func jobCost(_ order: JSONValue, components: Bool = true, overhead: Bool = true,
                        labour: Bool = true, packaging: Bool = true) throws -> Double {
        try runtime.call2("KhaytOrderMoney.jobCost(ARG0, ARG1)",
                          [order, .object(["components": .bool(components), "overhead": .bool(overhead),
                                           "labour": .bool(labour), "packaging": .bool(packaging)])],
                          as: Double.self)
    }

    /// Whether a part added BY HAND to this job is marked `orderLevelCosts`
    /// (shares the job's once-costs, so it is costed without its own labour
    /// and packaging). The shop's rule, in one place for every app:
    /// `lib/order-money.js addedPartMark` (Turki, Nov 19: no, for now).
    /// `flipped` asks it with the switch on, for the shared vectors only.
    public func addedPartMark(_ order: JSONValue, flipped: Bool? = nil) throws -> Bool {
        try runtime.call2("""
            (function (order, flip) {
              var M = KhaytOrderMoney, was = M.HAND_PARTS_SHARE_ONCE;
              if (flip !== null) M.HAND_PARTS_SHARE_ONCE = flip;
              try { return M.addedPartMark(order) === true; }
              finally { M.HAND_PARTS_SHARE_ONCE = was; }
            })(ARG0, ARG1)
            """, [order, flipped.map { .bool($0) } ?? .null], as: Bool.self)
    }

    public func priceProduct(_ product: JSONValue, inventory: [JSONValue],
                             settings: [String: JSONValue],
                             consumables: [JSONValue]) throws -> ProductPricing {
        try runtime.call2("""
            KhaytProductPricing.priceProduct(ARG0,
              { inventory: ARG1, settings: ARG2, consumables: ARG3 })
            """,
            [product, .array(inventory), .object(settings), .array(consumables)],
            as: ProductPricing.self)
    }

    /// Only the three fields the pricing rule owns, for writing back.
    ///
    /// Separate from `priceProduct` on purpose: spreading the whole answer onto
    /// a record would put `parts` (a count) over `parts` (the list), which is
    /// the shape of bug that eats data.
    public func productPricingFields(_ product: JSONValue, inventory: [JSONValue],
                                     settings: [String: JSONValue],
                                     consumables: [JSONValue]) throws -> [String: JSONValue] {
        try runtime.call2("""
            KhaytProductPricing.pricingFields(ARG0,
              { inventory: ARG1, settings: ARG2, consumables: ARG3 })
            """,
            [product, .array(inventory), .object(settings), .array(consumables)],
            as: [String: JSONValue].self)
    }

    // MARK: - Asking about the book

    /// The summary the assistant is given, and nothing else.
    ///
    /// ── THIS IS THE PAYLOAD, AND IT IS WORTH LOOKING AT ───────────────────
    ///
    /// `buildShopContext` reduces the whole book — orders, shelf, customers,
    /// settings — to a few hundred bytes of totals and counts. That summary is
    /// the ENTIRE thing the model sees; the system prompt forbids it to invent
    /// anything absent from it. So "the assistant sends your data" has a
    /// precise answer a shop can be shown, rather than a shrug.
    public func shopSummary(collections: [String: JSONValue], now: Date) throws -> JSONValue {
        try runtime.call2("KhaytAiAssistant.buildShopContext(ARG0, { now: ARG1 })",
                          [.object(collections), .number(now.timeIntervalSince1970 * 1000)],
                          as: JSONValue.self)
    }

    /// One question, with the turns before it so a follow-up resolves.
    public func aiAssistantRequest(settings: [String: JSONValue], summary: JSONValue,
                                   question: String, history: [JSONValue],
                                   shopName: String, language: String,
                                   apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'assistant')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              // ASSISTANT_SCHEMA, not null. `resolveTool` falls back to an
              // empty object schema, which is a tool with no field to fill —
              // the model would have nowhere to put the answer and `pickAnswer`
              // would read nothing back.
              var t = KhaytAiTools.resolveTool('assistant', KhaytAiAssistant.ASSISTANT_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiAssistant.buildAssistantSystem({ shopName: a.shopName, lang: a.lang }),
                prompt: KhaytAiAssistant.buildAssistantRequest(a.summary, a.question, a.history),
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "summary": summary,
                      "question": .string(question), "history": .array(history),
                      "shopName": .string(shopName), "lang": .string(language),
                      "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    /// The answer, or the reason there isn't one.
    public struct AiAnswer: Decodable, Sendable {
        public let ok: Bool
        public let answer: String?
        public let problem: String?
    }

    public func aiAssistantRead(settings: [String: JSONValue],
                                response: JSONValue) throws -> AiAnswer {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              if (!out.ok) {
                return { ok: false, answer: null,
                         problem: KhaytAiTools.describeStop(out.stop) };
              }
              var said = KhaytAiAssistant.pickAnswer(out.draft);
              return said
                ? { ok: true, answer: said, problem: null }
                : { ok: false, answer: null, problem: 'no answer in the reply' };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response])],
            as: AiAnswer.self)
    }

    // MARK: - Drafting a message to a customer

    /// What a message can be for. The ids and their words are the rule's, so
    /// the two apps offer a shop the same six.
    public struct ReplyIntent: Decodable, Sendable, Identifiable {
        public let id: String
        public let label: String
    }

    public func replyIntents() throws -> [ReplyIntent] {
        try runtime.call2("KhaytAiReply.REPLY_INTENTS", [], as: [ReplyIntent].self)
    }

    /// Build the drafting call.
    ///
    /// ── THE ONE FEATURE THAT SENDS ANOTHER PERSON'S DATA ──────────────────
    ///
    /// The disclosure names exactly what travels: the customer's name, the
    /// order reference, project, status and due date, and the amount and
    /// outstanding balance. The `client` handed in here is therefore built from
    /// a NAME alone — an email address, a phone number and a postal address are
    /// all on the record this is called beside, and none of them is the shop's
    /// to send on that customer's behalf.
    public func aiReplyRequest(settings: [String: JSONValue], order: JSONValue,
                               clientName: String, intent: String, note: String,
                               currency: String, shopName: String, language: String,
                               apiKey: String) throws -> AiRequest {
        try runtime.call2("""
            (function (a) {
              if (!KhaytAiPrivacy.isFeatureEnabled((a.settings || {}).ai, 'reply')) {
                throw new Error('AI_FEATURE_NOT_CONSENTED');
              }
              var t = KhaytAiTools.resolveTool('reply', KhaytAiReply.REPLY_SCHEMA);
              var settings = { ai: Object.assign({}, (a.settings || {}).ai, { apiKey: a.apiKey }) };
              return KhaytAiProviders.buildRequest(settings, {
                apiKey: a.apiKey,
                system: KhaytAiReply.buildReplySystem({ shopName: a.shopName, lang: a.lang }),
                prompt: KhaytAiReply.buildReplyRequest({
                  order: a.order,
                  // A NAME, and nothing else about the person.
                  client: { name: a.clientName },
                  intent: a.intent, extra: a.note, currency: a.currency,
                }),
                tool: t.tool,
                maxTokens: t.maxTokens,
              });
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "order": order,
                      "clientName": .string(clientName), "intent": .string(intent),
                      "note": .string(note), "currency": .string(currency),
                      "shopName": .string(shopName), "lang": .string(language),
                      "apiKey": .string(apiKey)])],
            as: AiRequest.self)
    }

    public func aiReplyRead(settings: [String: JSONValue],
                            response: JSONValue) throws -> AiAnswer {
        try runtime.call2("""
            (function (a) {
              var out = KhaytAiProviders.readResponse(a.settings, a.data);
              if (!out.ok) {
                return { ok: false, answer: null,
                         problem: KhaytAiTools.describeStop(out.stop) };
              }
              var said = KhaytAiReply.pickMessage(out.draft);
              return said
                ? { ok: true, answer: said, problem: null }
                : { ok: false, answer: null, problem: 'no message in the reply' };
            })(ARG0)
            """,
            [.object(["settings": .object(settings), "data": response])],
            as: AiAnswer.self)
    }

    /// One document that travels with an order.
    public struct OrderDocument: Decodable, Sendable, Identifiable {
        public var id: String { filename }
        public init(filename: String, name: String, packWithOrder: Bool) {
            self.filename = filename; self.name = name; self.packWithOrder = packWithOrder
        }
        public let filename: String
        /// What the shop called it — the name on disk is a timestamp.
        public let name: String
        /// Whether it goes in the customer's box, or stays on the floor's copy.
        public let packWithOrder: Bool
    }

    /// The papers attached to the product this order is for.
    ///
    /// Through `OrderDocs` rather than by reading the product's `docs` here,
    /// because the two-audience split and the absent-flag default ARE the rule
    /// — and defaulting the other way would quietly stop shipping safety sheets
    /// that shops attached before the flag existed.
    public func orderDocuments(order: JSONValue,
                               products: [JSONValue]) throws -> [OrderDocument] {
        OrderDocs.forOrder(order, products: products).map {
            OrderDocument(filename: $0.filename, name: $0.name, packWithOrder: $0.packWithOrder)
        }
    }

    // MARK: - Telling somebody else that an order changed

    /// May an outbound request go to this host AT ALL?
    ///
    /// The NAME layer. Loopback, RFC1918, link-local, cloud metadata, and the
    /// spellings that hide them. This is half of the guard: a public-looking
    /// name can still resolve to an internal address, so every resolved
    /// address has to be asked the same question — see `WebhookClient`.
    public func isBlockedHost(_ host: String) throws -> Bool {
        try runtime.call("KhaytHostRanges", "isBlockedHost",
                         [JSONValue.string(host)], as: Bool.self)
    }

    /// One subscription a shop has set up.
    public struct WebhookSubscription: Decodable, Sendable, Identifiable {
        public let id: String
        public let url: String
        public let events: [String]
        public let secret: String?
        public let enabled: Bool?
    }

    /// Which subscriptions want this event, after the legacy shape is migrated.
    public func webhookSubscriptions(_ webhooks: JSONValue,
                                     event: String) throws -> [WebhookSubscription] {
        try runtime.call2("""
            (function (a) {
              var subs = KhaytWebhookBus.migrateLegacyWebhooks(a.webhooks);
              return KhaytWebhookBus.matchSubscriptions(subs, a.event);
            })(ARG0)
            """,
            [.object(["webhooks": webhooks, "event": .string(event)])],
            as: [WebhookSubscription].self)
    }

    /// One delivery, addressed and ready to post.
    ///
    /// `body` is the FINAL wire body, envelope and all — nothing else may be
    /// added to it, because the signature is over exactly these bytes.
    public struct WebhookDelivery: Decodable, Sendable {
        public let url: String
        /// As it stands in the book. A sealed one is opened at the point of
        /// use, the way the Telegram token is.
        public let secret: String
        public let event: String
        public let deliveryId: String
        public let body: JSONValue
        /// Which subscription it is for — a bus subscription's id, or
        /// `event:<type>` for the signed event webhook, as the desktop's
        /// delivery log names them — and the payload it carried, so the log
        /// can resend it. Nil for a delivery built before either existed.
        public let subscriptionId: String?
        public let payload: JSONValue?
        /// The attempt this is: 1 for a first send, more for a retry.
        public let attempt: Int?
        /// Set for a CONNECTOR listening to this event (`lib/plugin-host.js`
        /// eventTargets), not a webhook: the connector's id and the job. Its
        /// request is built and sent by the connector path, never `url`.
        public let connector: String?
        public let orderId: String?
    }

    /// Every webhook a move owes, to every consumer that asked for it.
    ///
    /// The two systems are kept apart here rather than merged, because they
    /// really are different: the subscription bus fans one event out to many
    /// URLs each with its own secret, and `eventWebhooks` is one URL with one
    /// switch per event. A shop can have both, and then a job that completes
    /// sends to both — which is what the other app does today.
    /// `owed`: these are what a STATUS MOVE owes, and `order` is the job after
    /// it — each subscription delivery's body id is then the move's stable id
    /// (`lib/lan-owed.js effectId`, `_<subscription>` after it), the id the
    /// desktop gives the same move, rather than a random one.
    public func webhookDeliveries(order: JSONValue, effects: [WebhookEffect],
                                  settings: [String: JSONValue], shopName: String,
                                  clientName: String, currency: String,
                                  at: String, nowMs: Double, owed: Bool = false,
                                  owedType: String = "webhook") throws -> [WebhookDelivery] {
        let asked = effects.map { effect -> JSONValue in
            .object(["kind": .string(effect.kind), "event": .string(effect.event),
                     "newStatus": effect.newStatus.map { JSONValue.string($0) } ?? .null])
        }
        return try runtime.call2("""
            (function (a) {
              var settings = a.settings || {}, out = [];
              for (var i = 0; i < a.effects.length; i++) {
                var e = a.effects[i];
                if (e.kind === 'webhook' && typeof KhaytPluginHost !== 'undefined') {
                  // Connectors listening to this event: their own switch,
                  // independent of the shop's webhooks being on (the
                  // desktop's fireWebhook does the same). The signature is
                  // checked where it is sent.
                  var targets = KhaytPluginHost.eventTargets(settings, e.event);
                  for (var t = 0; t < targets.length; t++) {
                    out.push({ url: '', secret: '', event: e.event, deliveryId: '', body: null, attempt: 1,
                               connector: String(targets[t].entry.id),
                               orderId: String((a.order && a.order.id) || '') });
                  }
                }
                if (e.kind === 'webhook') {
                  // The subscription bus. Off entirely unless the shop switched
                  // it on, and then only the subscriptions listening for THIS
                  // event — `matchSubscriptions` also drops the disabled ones.
                  var wh = settings.webhooks || {};
                  if (!wh.enabled) continue;
                  var subs = KhaytWebhookBus.matchSubscriptions(
                    KhaytWebhookBus.migrateLegacyWebhooks(wh), e.event);
                  if (!subs.length) continue;
                  var payload = KhaytWebhookBus.statusPayload(e.event, a.order, e.newStatus);
                  var owedId = a.owed && typeof KhaytLanOwed !== 'undefined' && a.order && a.order.id
                    ? KhaytLanOwed.effectId(a.order.id, KhaytLanOwed.transitionOf(a.order),
                                            KhaytLanOwed.kindOf({ type: a.owedType || 'webhook', event: e.event }))
                    : null;
                  var body = KhaytWebhookBus.buildDeliveryBody(e.event, payload, owedId, a.at);
                  for (var j = 0; j < subs.length; j++) {
                    // The id carries the subscription, so two consumers on one
                    // event do not dedupe each other's delivery away.
                    var id = body.id + '_' + subs[j].id;
                    var one = Object.assign({}, body, { id: id });
                    out.push({
                      // Its own secret, else the shop's one signing secret
                      // (`subscriptionSecret`): the Mac stores none per
                      // subscription, and the desktop's screen has only one.
                      url: subs[j].url, secret: KhaytWebhookBus.subscriptionSecret(subs[j], wh),
                      event: e.event, deliveryId: id, subscriptionId: String(subs[j].id || ''),
                      payload: payload, attempt: 1,
                      body: KhaytWebhookBus.buildWireBody(e.event, one, a.nowMs),
                    });
                  }
                } else if (e.kind === 'order_webhook') {
                  // The single configured URL. https only, and each event has
                  // its own switch which defaults to on.
                  var w = settings.eventWebhooks || {};
                  if (!w.enabled || !/^https:\\/\\//i.test(w.url || '')) continue;
                  if (w.events && w.events[e.event] === false) continue;
                  var built = KhaytWebhooks.buildWebhookEvent(e.event, a.order, {
                    at: a.at, shopName: a.shopName,
                    clientName: a.clientName, currency: a.currency,
                  });
                  out.push({
                    url: w.url, secret: w.secret || '', event: built.event,
                    deliveryId: built.id, subscriptionId: w.id || ('event:' + e.event),
                    payload: built, attempt: 1,
                    body: KhaytWebhookBus.buildWireBody(built.event, built, a.nowMs),
                  });
                }
              }
              return out;
            })(ARG0)
            """,
            [.object(["order": order, "effects": .array(asked),
                      "settings": .object(settings), "shopName": .string(shopName),
                      "clientName": .string(clientName), "currency": .string(currency),
                      "at": .string(at), "nowMs": .number(nowMs), "owed": .bool(owed), "owedType": .string(owedType)])],
            as: [WebhookDelivery].self)
    }

    /// What to do after one attempt. `gone` is a consumer saying stop for good.
    public struct WebhookNext: Decodable, Sendable {
        public let retry: Bool
        public let afterMs: Double
        public let gone: Bool
    }

    public func webhookNext(status: Int, attempt: Int) throws -> WebhookNext {
        try runtime.call2("""
            (function (a) {
              return {
                retry: KhaytWebhookBus.shouldRetry(a.status, a.attempt),
                afterMs: KhaytWebhookBus.backoffDelayMs(a.attempt + 1),
                gone: KhaytWebhookBus.isGone(a.status),
              };
            })(ARG0)
            """,
            [.object(["status": .number(Double(status)), "attempt": .number(Double(attempt))])],
            as: WebhookNext.self)
    }

    // MARK: - The delivery log, retries and resends

    /// The webhooks block after one attempt, and what to do next.
    ///
    /// `lib/webhook-bus.js`'s policy, the desktop's `deliverWebhook` in one
    /// step: the attempt goes into the delivery log (`deliveryRecord`,
    /// `appendDelivery`); a failure worth retrying is queued with its backoff
    /// (`schedulePending`) BEFORE anything waits on it, so a quit mid-backoff
    /// resumes on the next launch; a 410 Gone switches the subscription off
    /// for good; anything else that is over clears the queue entry.
    public struct WebhookAttempt: Decodable, Sendable {
        public let webhooks: JSONValue
        public let retry: Bool
        public let afterMs: Double
        public let gone: Bool
    }

    /// `webhooks` with each of these deliveries on the retry queue
    /// (`settings.webhooks.pending`), due `graceMs` from now: written in the
    /// SAME write as the move that owes them, so a quit or crash before they
    /// are sent leaves them owed, and the next launch's retry sends them with
    /// the same body id (at least once; a receiver dedupes on the id). The
    /// send in this session clears or reschedules each by that id
    /// (`webhookAttempt`). Connectors and deliveries with no subscription are
    /// not on the ladder and are left out, as the ladder leaves them out.
    /// The stable id of what a move owes (`lib/lan-owed.js effectId`), for the
    /// job as the move left it: `owed_<order>_<status>@<its statusHistory
    /// time>_<kind>`. The same move gives the same id on either app.
    public func owedEffectId(order: JSONValue, type: String, event: String?) throws -> String {
        try runtime.call2("""
            (function (a) {
              var L = KhaytLanOwed, o = a.order || {};
              return L.effectId(o.id, L.transitionOf(o), L.kindOf({ type: a.type, event: a.event }));
            })(ARG0)
            """,
            [.object(["order": order, "type": .string(type), "event": event.map(JSONValue.string) ?? .null])],
            as: String.self)
    }

    /// `settings` with what a move owes recorded (`lib/lan-owed.js record`):
    /// one entry per move in `settings.lanOwed`, each effect with its stable
    /// id. The same move recorded twice is recorded once.
    public func lanOwedRecord(settings: JSONValue, order: JSONValue, effects: [JSONValue]) throws -> JSONValue {
        try runtime.call2("KhaytLanOwed.record(ARG0 || {}, ARG1, ARG2)",
                          [settings, order, .array(effects)], as: JSONValue.self)
    }

    /// A customer message owed by a move the job has since moved on from:
    /// marked done, never sent (`lib/lan-owed.js dropAsSuperseded`, #2831).
    public func lanOwedDropAsSuperseded(effect: JSONValue, entry: JSONValue, order: JSONValue) throws -> Bool {
        try runtime.call2("KhaytLanOwed.dropAsSuperseded(ARG0, ARG1, ARG2)",
                          [effect, entry, order], as: Bool.self)
    }

    /// `settings` with a failed send recorded on each of `ids`, by the shared
    /// retry ladder (`lib/lan-owed.js recordFailure`: 1 min, 5 min, 30 min,
    /// 2 h, then every 6 h; given up 48 h after the first failed try, or at
    /// once for a permanent refusal). `outcome` is `{kind, status?}`.
    public func lanOwedRecordFailures(settings: JSONValue, ids: [String], outcome: JSONValue, nowMs: Double) throws -> JSONValue {
        try runtime.call2("""
            (function (s, ids, outcome, now) {
              var L = KhaytLanOwed;
              ids.forEach(function (id) { s = L.recordFailure(s, id, outcome, now); });
              return s;
            })(ARG0 || {}, ARG1, ARG2, ARG3)
            """, [settings, .array(ids.map(JSONValue.string)), outcome, .number(nowMs)], as: JSONValue.self)
    }

    /// Not given up, and its next try has come (`lib/lan-owed.js isDue`).
    public func lanOwedIsDue(effect: JSONValue, nowMs: Double) throws -> Bool {
        try runtime.call2("KhaytLanOwed.isDue(ARG0, ARG1)", [effect, .number(nowMs)], as: Bool.self)
    }

    /// The earliest next try among those waiting, in ms, or nil (`nextDueAt`).
    public func lanOwedNextDueAt(settings: JSONValue) throws -> Double? {
        let n = try runtime.call2("""
            (function (s) { var n = KhaytLanOwed.nextDueAt(s || {}); return n == null ? -1 : n; })(ARG0)
            """, [settings], as: Double.self)
        return n < 0 ? nil : n
    }

    /// `settings` without the owed effects `ids` (`lib/lan-owed.js markDone`).
    public func lanOwedMarkDone(settings: JSONValue, ids: [String]) throws -> JSONValue {
        try runtime.call2("KhaytLanOwed.markDone(ARG0 || {}, ARG1)",
                          [settings, .array(ids.map(JSONValue.string))], as: JSONValue.self)
    }

    public func webhookOwedPending(webhooks: JSONValue, deliveries: [WebhookDelivery],
                                   nowMs: Double, graceMs: Double) throws -> JSONValue {
        let list: [JSONValue] = deliveries.compactMap { d in
            guard d.connector == nil, let sub = d.subscriptionId, !sub.isEmpty else { return nil }
            // Not tried yet, so its 48 h has not started: `waitingOnGate` is
            // schedulePending's "invent no firstAttemptAt" (not stored). The
            // first FAILED try starts it (`webhookAttempt`).
            return .object(["id": .string(d.deliveryId), "subscriptionId": .string(sub),
                            "event": .string(d.event), "payload": d.payload ?? .object([:]),
                            "attempt": .number(Double(d.attempt ?? 1)), "waitingOnGate": .bool(true)])
        }
        guard !list.isEmpty else { return webhooks }
        return try runtime.call2("""
            (function (a) {
              var wh = Object.assign({}, a.webhooks || {});
              for (var i = 0; i < a.list.length; i++) {
                wh.pending = KhaytWebhookBus.schedulePending(wh.pending, a.list[i], a.graceMs, a.nowMs);
              }
              return wh;
            })(ARG0)
            """,
            [.object(["webhooks": webhooks, "list": .array(list), "nowMs": .number(nowMs),
                      "graceMs": .number(graceMs)])],
            as: JSONValue.self)
    }

    public func webhookAttempt(webhooks: JSONValue, delivery: WebhookDelivery, status: Int?,
                               error: String?, nowMs: Double, at: String) throws -> WebhookAttempt {
        try runtime.call2("""
            (function (a) {
              var B = KhaytWebhookBus, wh = Object.assign({}, a.webhooks || {});
              var d = a.delivery, attempt = d.attempt || 1;
              var ok = a.status != null && a.status >= 200 && a.status < 300 && !a.error;
              // The 48 h runs from the FIRST failed try: the pending entry's
              // firstAttemptAt when this is a retry, else now (this failure).
              var prev = (Array.isArray(wh.pending) ? wh.pending : []).filter(function (p) { return p && p.id === d.deliveryId; })[0];
              var firstAt = prev && typeof prev.firstAttemptAt === 'string' && prev.firstAttemptAt ? prev.firstAttemptAt : null;
              var firstMs = firstAt && isFinite(Date.parse(firstAt)) ? Date.parse(firstAt) : a.nowMs;
              var retry = !ok && B.shouldRetry(a.status == null ? 0 : a.status, attempt, firstMs, a.nowMs);
              var gone = !ok && B.isGone(a.status);
              wh.deliveries = B.appendDelivery(wh.deliveries, B.deliveryRecord({
                id: d.deliveryId, subscriptionId: d.subscriptionId, event: d.event, at: a.at,
                status: ok ? 'ok' : (retry ? 'retrying' : 'failed'),
                httpStatus: a.status || null, attempts: attempt,
                error: ok ? null : (a.error || ('HTTP ' + (a.status || '?'))),
                payload: d.payload || {},
              }));
              var afterMs = 0;
              if (retry && !gone) {
                afterMs = B.backoffDelayMs(attempt + 1);
                wh.pending = B.schedulePending(wh.pending, {
                  id: d.deliveryId, subscriptionId: d.subscriptionId, event: d.event,
                  payload: d.payload || {}, attempt: attempt + 1,
                  firstAttemptAt: new Date(firstMs).toISOString(),
                }, afterMs, a.nowMs);
              } else {
                wh.pending = B.removePending(wh.pending, d.deliveryId);
              }
              if (gone) {
                wh.subscriptions = (wh.subscriptions || []).map(function (s) {
                  return s && s.id === d.subscriptionId
                    ? Object.assign({}, s, { enabled: false, disabledReason: 'gone' }) : s;
                });
              }
              return { webhooks: wh, retry: retry && !gone, afterMs: afterMs, gone: gone };
            })(ARG0)
            """,
            [.object(["webhooks": webhooks, "status": status.map { .number(Double($0)) } ?? .null,
                      "error": error.map(JSONValue.string) ?? .null, "nowMs": .number(nowMs),
                      "at": .string(at),
                      "delivery": .object([
                        "deliveryId": .string(delivery.deliveryId),
                        "subscriptionId": .string(delivery.subscriptionId ?? ""),
                        "event": .string(delivery.event),
                        "payload": delivery.payload ?? .object([:]),
                        "attempt": .number(Double(delivery.attempt ?? 1)),
                      ])])],
            as: WebhookAttempt.self)
    }

    /// A delivery rebuilt from the queue or the log, addressed as the shop's
    /// settings now say — or nil when the subscription is gone or off (a
    /// retry for an address the shop took away is not sent). `resend` makes
    /// a fresh id (`<id>_resend`) and a first attempt, the desktop's
    /// `resendWebhookDelivery`; a queued retry keeps its id and its attempt.
    public func webhookRedelivery(_ entry: JSONValue, settings: [String: JSONValue],
                                  resend: Bool, nowMs: Double, at: String) throws -> WebhookDelivery? {
        try runtime.call2("""
            (function (a) {
              var B = KhaytWebhookBus, s = a.settings || {}, e = a.entry || {};
              var sid = String(e.subscriptionId || ''), event = String(e.event || '');
              var id = a.resend ? String(e.id || '') + '_resend' : String(e.id || '');
              var attempt = a.resend ? 1 : (e.attempt || 1);
              var ew = s.eventWebhooks || {};
              if (sid.indexOf('event:') === 0 || (ew.id && sid === ew.id)) {
                if (!ew.enabled || !/^https:\\/\\//i.test(ew.url || '')) return null;
                var built = Object.assign({}, e.payload || {});
                if (!built.event) return null;
                return { url: ew.url, secret: ew.secret || '', event: built.event, deliveryId: id,
                  subscriptionId: sid, payload: built, attempt: attempt,
                  body: B.buildWireBody(built.event, built, a.nowMs) };
              }
              var wh = s.webhooks || {};
              if (!wh.enabled) return null;
              var subs = Array.isArray(wh.subscriptions) && wh.subscriptions.length
                ? wh.subscriptions : B.migrateLegacyWebhooks(wh);
              var sub = subs.filter(function (x) { return x && x.id === sid; })[0];
              if (!sub || sub.enabled === false || !sub.url) return null;
              var body = B.buildDeliveryBody(event, e.payload || {}, id, a.at);
              return { url: sub.url, secret: B.subscriptionSecret(sub, wh), event: event, deliveryId: id,
                subscriptionId: sid, payload: e.payload || {}, attempt: attempt,
                body: B.buildWireBody(event, body, a.nowMs) };
            })(ARG0)
            """,
            [.object(["entry": entry, "settings": .object(settings), "resend": .bool(resend),
                      "nowMs": .number(nowMs), "at": .string(at)])],
            as: WebhookDelivery?.self)
    }

    /// The retries whose time has come — including any that came due while
    /// the app was closed (`duePending`).
    public func webhookDue(_ webhooks: JSONValue, nowMs: Double) throws -> [JSONValue] {
        try runtime.call2("KhaytWebhookBus.duePending((ARG0 || {}).pending, ARG1)",
                          [webhooks, .number(nowMs)], as: [JSONValue].self)
    }

    /// The webhooks block with these queued retries taken off it.
    public func webhookDropPending(_ webhooks: JSONValue, ids: [String]) throws -> JSONValue {
        try runtime.call2("""
            (function (w, ids) {
              var out = Object.assign({}, w || {});
              for (var i = 0; i < ids.length; i++) out.pending = KhaytWebhookBus.removePending(out.pending, ids[i]);
              return out;
            })(ARG0, ARG1)
            """, [webhooks, .array(ids.map(JSONValue.string))], as: JSONValue.self)
    }

    /// A ping to one address: the desktop's "Test (send ping)" body.
    public func webhookPing(url: String, secret: String, nowMs: Double) throws -> WebhookDelivery {
        try runtime.call2("""
            (function (a) {
              var payload = { message: 'Khayt webhook test' };
              return { url: a.url, secret: a.secret, event: 'ping', deliveryId: 'ping_' + a.nowMs,
                subscriptionId: '', payload: payload, attempt: 1,
                body: KhaytWebhookBus.buildWireBody('ping', payload, a.nowMs) };
            })(ARG0)
            """, [.object(["url": .string(url), "secret": .string(secret), "nowMs": .number(nowMs)])],
            as: WebhookDelivery.self)
    }

    /// A sample signed event, the desktop's "Test (send sample)".
    public func eventWebhookSample(url: String, secret: String, shopName: String,
                                   currency: String, at: String, nowMs: Double) throws -> WebhookDelivery {
        try runtime.call2("""
            (function (a) {
              var built = KhaytWebhooks.buildWebhookEvent('created',
                { id: 'SAMPLE-1', project: 'Test order', status: 'pending', paymentStatus: 'unpaid', price: 100 },
                { at: a.at, shopName: a.shopName || 'Khayt', clientName: 'Test client', currency: a.currency });
              return { url: a.url, secret: a.secret, event: built.event, deliveryId: built.id,
                subscriptionId: '', payload: built, attempt: 1,
                body: KhaytWebhookBus.buildWireBody(built.event, built, a.nowMs) };
            })(ARG0)
            """, [.object(["url": .string(url), "secret": .string(secret), "shopName": .string(shopName),
                           "currency": .string(currency), "at": .string(at), "nowMs": .number(nowMs)])],
            as: WebhookDelivery.self)
    }

    /// The subscription events, in catalogue order — what a subscription may
    /// listen to.
    public func webhookEvents() throws -> [String] {
        try runtime.call2("KhaytWebhookBus.EVENTS.slice()", [], as: [String].self)
    }

    // MARK: - SMS

    /// Whether the stored account can send a text (`KhaytSmsRequest.textAccount`).
    public struct SmsAccount: Decodable, Sendable, Equatable {
        public let ok: Bool
        public let provider: String
        public let channel: String
        public let reason: String
    }

    public func smsAccount(settings: [String: JSONValue]) throws -> SmsAccount {
        try runtime.call2("KhaytSmsRequest.textAccount(ARG0)", [.object(settings)], as: SmsAccount.self)
    }

    /// One provider request, built by the shared rule. `error` is the rule's
    /// refusal (a missing SID, a bad URL) in place of a request.
    public struct SmsRequest: Decodable, Sendable {
        public let url: String?
        public let method: String?
        public let headers: [String: String]?
        public let body: String?
        public let contentType: String?
        public let error: String?
    }

    /// `config` carries the secrets ALREADY OPENED — they go into the request
    /// and nowhere else; nothing here keeps or logs one.
    public func smsRequest(provider: String, config: [String: JSONValue], to: String,
                           message: String, channel: String) throws -> SmsRequest {
        try runtime.call2("""
            (function (a) {
              try { return KhaytSmsRequest.buildSmsRequest(a.provider, a.cfg, { to: a.to, message: a.message, channel: a.channel }); }
              catch (e) { return { error: String(e && e.message || e) }; }
            })(ARG0)
            """, [.object(["provider": .string(provider), "cfg": .object(config), "to": .string(to),
                           "message": .string(message), "channel": .string(channel)])],
            as: SmsRequest.self)
    }

    public struct SmsResult: Decodable, Sendable {
        public let ok: Bool
        public let status: Int?
        public let error: String?
    }

    public func smsResult(status: Int, text: String) throws -> SmsResult {
        try runtime.call2("KhaytSmsRequest.readSmsResponse(ARG0, ARG1)",
                          [.number(Double(status)), .string(text)], as: SmsResult.self)
    }

    /// The `type: 'sms'` line a text writes to the customer's log.
    public func smsCommEntry(id: String, at: Date, text: String, orderId: String?,
                             milestone: String?, provider: String) throws -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "at": .string(ISO8601DateFormatter().string(from: at)),
                                      "text": .string(text), "provider": .string(provider)]
        if let orderId { o["orderId"] = .string(orderId) }
        if let milestone { o["milestone"] = .string(milestone) }
        return try runtime.call2("KhaytSmsRequest.commEntry(ARG0)", [.object(o)], as: JSONValue.self)
    }

    /// When this job's update for this milestone was last texted, or nil.
    public func smsSentAt(commLog: [JSONValue], orderId: String, milestone: String) throws -> String? {
        try runtime.call2("KhaytSmsRequest.sentAt(ARG0, ARG1, ARG2)",
                          [.array(commLog), .string(orderId), .string(milestone)], as: String?.self)
    }

    // MARK: - Accounting push

    public struct AccountingDecision: Decodable, Sendable, Equatable {
        public let push: Bool
        public let reason: String
    }

    /// Is this order owed a push now (`KhaytAccountingPush.wouldPush`)?
    public func accountingWouldPush(order: JSONValue, settings: [String: JSONValue]) throws -> AccountingDecision {
        try runtime.call2("KhaytAccountingPush.wouldPush(ARG0, ARG1)", [order, .object(settings)],
                          as: AccountingDecision.self)
    }

    /// The ids a retry sweep sends again: paid, never pushed, a failure on record.
    public func accountingRetryable(orders: [JSONValue], settings: [String: JSONValue]) throws -> [String] {
        try runtime.call2("""
            KhaytAccountingPush.retryable(ARG0, ARG1).map(function (o) { return String(o.id); })
            """, [.array(orders), .object(settings)], as: [String].self)
    }

    /// The JSON one invoice is pushed as, from its invoice row — the row the
    /// accountant's CSV has for it (`invoiceRows`). Nil when the order is not
    /// an invoice at all (a quote, a voided one, nothing to charge).
    public func accountingPayload(order: JSONValue, settings: [String: JSONValue], clients: [JSONValue],
                                  language: String = "en",
                                  currencies: [String: JSONValue]? = nil) throws -> JSONValue? {
        guard let row = try invoiceRows([order], settings: settings, clients: clients,
                                        language: language, currencies: currencies).first else { return nil }
        return try runtime.call2("KhaytAccountingPush.payloadFor(ARG0, ARG1, ARG2)",
                                 [row, order, .object(settings)], as: JSONValue.self)
    }

    public func accountingTestPayload(settings: [String: JSONValue], nowMs: Double) throws -> JSONValue {
        try runtime.call2("KhaytAccountingPush.testPayload(ARG0, ARG1)",
                          [.object(settings), .number(nowMs)], as: JSONValue.self)
    }

    public struct AccountingRequest: Decodable, Sendable {
        public let headers: [String: String]
        public let body: String
    }

    public func accountingRequest(payload: JSONValue, secret: String) throws -> AccountingRequest {
        try runtime.call2("KhaytAccountingPush.request(ARG0, ARG1)", [payload, .string(secret)],
                          as: AccountingRequest.self)
    }

    public struct AccountingOutcome: Decodable, Sendable {
        public let set: [String: JSONValue]
        public let clear: [String]
    }

    public func accountingOutcome(ok: Bool, at: String, error: String?) throws -> AccountingOutcome {
        try runtime.call2("KhaytAccountingPush.outcome(ARG0, ARG1, ARG2)",
                          [.bool(ok), .string(at), error.map(JSONValue.string) ?? .null],
                          as: AccountingOutcome.self)
    }

    // MARK: - The shop's KPI email

    public struct DigestDue: Decodable, Sendable, Equatable {
        public let due: Bool
        public let periodKey: String
        public let reason: String
    }

    /// Is the local KPI email due now (`KhaytEmailDigest.due`)? Local time:
    /// the JavaScript clock reads the Mac's time zone, as the desktop's does.
    public func digestDue(settings: [String: JSONValue], nowMs: Double) throws -> DigestDue {
        try runtime.call2("KhaytEmailDigest.due(ARG0, new Date(ARG1))",
                          [.object(settings), .number(nowMs)], as: DigestDue.self)
    }

    public struct DigestEmail: Decodable, Sendable {
        public let to: String
        public let subject: String
        public let html: String
    }

    /// The email, figures and page both, as the desktop builds it. `test`
    /// for the settings' "Send test" (the desktop's "Test Digest" subject).
    public func digestEmail(orders: [JSONValue], inventory: [JSONValue], waitingList: [JSONValue],
                            clients: [JSONValue], settings: [String: JSONValue], shopName: String,
                            localeTag: String, nowMs: Double, test: Bool,
                            recipient: String? = nil) throws -> DigestEmail {
        try runtime.call2("""
            (function (a) {
              var D = KhaytEmailDigest, now = new Date(a.nowMs);
              var f = D.figures({ orders: a.orders, inventory: a.inventory, waitingList: a.waiting,
                clients: a.clients, settings: a.settings, now: now, locale: a.tag });
              var pad = function (n) { return String(n).padStart(2, '0'); };
              var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
              var to = a.recipient || D.recipient(a.settings.emailDigest, a.settings);
              return {
                to: to,
                subject: D.subject(a.shopName, D.frequencyOf(a.settings.emailDigest), a.test),
                html: D.html(f, { shopName: a.shopName, currency: a.settings.currency || 'SAR', today: today }),
              };
            })(ARG0)
            """, [.object(["orders": .array(orders), "inventory": .array(inventory),
                           "waiting": .array(waitingList), "clients": .array(clients),
                           "settings": .object(settings), "shopName": .string(shopName),
                           "tag": .string(localeTag), "nowMs": .number(nowMs), "test": .bool(test),
                           "recipient": recipient.map(JSONValue.string) ?? .null])],
            as: DigestEmail.self)
    }

    /// The digest block once a period's email went: its key, so neither app
    /// sends it again this period.
    public func digestSent(settings: [String: JSONValue], periodKey: String) throws -> JSONValue {
        try runtime.call2("KhaytEmailDigest.sent(ARG0, ARG1)", [.object(settings), .string(periodKey)],
                          as: JSONValue.self)
    }

    // MARK: - Money received

    /// Where recording a payment would reach outside the shop's own book.
    ///
    /// Ask before writing anything, for the same reason a status change does: a
    /// `payment_received` webhook or a receipt email cannot be sent from here
    /// and cannot be sent afterwards.
    public func paymentOutbound(order: JSONValue, settings: [String: JSONValue],
                                clients: [JSONValue]) throws -> [Outbound] {
        try runtime.call2("KhaytOrderPayment.outboundFor(ARG0, {settings: ARG1, clients: ARG2})",
                          [order, .object(settings), .array(clients)], as: [Outbound].self)
    }

    /// Record what a customer has paid, and what that makes the order.
    ///
    /// The status is DERIVED here, never taken from the caller — a stored
    /// status that disagrees with the arithmetic is how an order sits in
    /// receivables after it was settled.
    ///
    /// `settings` say the tax mode: an exclusive shop is paid price + tax, and
    /// without them a $108.25 payment on a $100 job was clamped to $100.
    public func recordPayment(order: JSONValue, amount: Double, method: String,
                              paidAt: String, today: String,
                              settings: [String: JSONValue] = [:],
                              received: Bool = false, orders: [JSONValue] = [],
                              refuseOverCap: Bool = false,
                              clients: [JSONValue] = [],
                              askOverCap: Bool = false, overpaidWrites: Bool = false,
                              keepExcessAsOwedBack: Bool = false,
                              paymentKey: String? = nil,
                              answer: PriceCutAnswer? = nil,
                              opening: Double? = nil) throws -> PaymentRecorded {
        // `refuseOverCap`: a payment TYPED BY HAND above what is owed is refused
        // (`over_owed`, with the cap), as the desktop's Record payment sheet
        // does (#3055). Money a provider confirmed is never refused for it.
        // `askOverCap` (item 80 B): a price cut below what was paid is ASKED
        // (`ask: "paid_above_bill"`), not refused; `answer` is the shop's
        // answer, worked by lib's resolvePaidAboveBill in the same crossing.
        // All off by default: the Mac's sheet is exactly as before.
        var opt: [String: JSONValue] = ["askOverCap": .bool(askOverCap), "overpaidWrites": .bool(overpaidWrites),
                                        "keepExcessAsOwedBack": .bool(keepExcessAsOwedBack)]
        if let paymentKey { opt["key"] = .string(paymentKey) }
        // The DELTA rule (money fuzz r1, #3187): what the sheet OPENED at (paid + kept still held), so
        // the save is read by its change and never by the figure alone. Absent: the figure rule.
        if let opening { opt["opening"] = .number(opening) }
        if let answer {
            var a: [String: JSONValue] = ["choice": .string(answer.choice.rawValue)]
            if let excess = answer.excess { a["excess"] = .number(excess) }
            opt["answer"] = .object(a)
        }
        return try runtime.call2(PAYMENT_SCRIPT,
                                 [order, .number(amount), .string(method), .string(paidAt), .string(today),
                                  .object(settings), .bool(received), .array(orders), .bool(refuseOverCap),
                                  .array(clients), .object(opt)],
                                 as: PaymentRecorded.self)
    }

    /// The shop's answer to `ask: "paid_above_bill"` (item 80 B): Keep the
    /// difference as owed back, or Refund it now. `excess` is the difference
    /// the sheet showed, so a price moved since is asked again. Pass the
    /// sheet's `paymentKey` with it: an answer is worked once per key.
    public struct PriceCutAnswer: Sendable, Equatable {
        public enum Choice: String, Sendable { case keep, refund }
        public let choice: Choice
        public let excess: Double?
        public init(choice: Choice, excess: Double?) { self.choice = choice; self.excess = excess }
    }

    /// Undo a payment: the money was never received, or was recorded against
    /// the wrong job.
    ///
    /// `orders` is the book (#3097 money review). A job that kept money above its
    /// bill as owed back can have CARRIED it to another job; only the book shows
    /// that, so without it (`nil`, never an empty array, which would read as "no
    /// carries") the shared rule refuses (`owed_back_moved`) rather than delete
    /// money another job is paid with.
    ///
    /// `today`, the shop's local day (#3171): the sheet's kept money is no
    /// longer removed but reversed ON THAT DAY (`order.overpaid.reversals`,
    /// the receipt kept with `amount` lowered and `gross` what it received),
    /// so a month already exported never changes. Nil leaves the rule to
    /// read the device's own day, as before.
    public func clearPayment(order: JSONValue, orders: [JSONValue]? = nil, today: String? = nil) throws -> PaymentRecorded {
        try runtime.call2("(function(){var o = ARG0, c = Array.isArray(ARG1) ? { orders: ARG1 } : {};"
                        + " if (typeof ARG2 === 'string' && ARG2) c.today = ARG2;"
                        + " var r = KhaytOrderPayment.clearPayment(o, c);"
                        + " return { order: o, effects: r.effects.map(function(e){ return e.type; }),"
                        + " webhookEffects: [], refused: r.refused || null };})()",
                          [order, orders.map { JSONValue.array($0) } ?? JSONValue.null, today.map { .string($0) } ?? .null],
                          as: PaymentRecorded.self)
    }

    // MARK: - Money paid after a void (#2960, Figma 220:151)

    /// What a recorded refund of money paid after a void made the order, or
    /// why it was refused (`nothing_owed_back`, `bad_amount`, with `owed`).
    public struct RefundAfterVoid: Decodable, Sendable {
        public let order: JSONValue
        public let refused: String?
        public let owed: Double?
    }

    /// RECORD a refund the shop has already made of money paid after a void —
    /// `KhaytOrderPayment.recordRefundAfterVoid`, the desktop's own rule. It
    /// never moves money; the voided invoice is not touched.
    /// `orders`: the whole book — what is owed back nets the carries live
    /// jobs point at (#2981), and the rule refuses to answer without it.
    ///
    /// Through `recordRefund` (#3055), which sends a voided or credited job to
    /// `recordRefundAfterVoid` and refunds a LIVE job's money received above
    /// the bill (`order.overpaid`): one door, the lib choosing the room.
    ///
    /// `settings` and `clients` are the rule's context, as the desktop passes
    /// them (job-page.js): without them the job's currency fell back to SAR, a
    /// carry in another currency counted as nothing, and on a USD shop a refund
    /// of 300 was accepted on 300 owed back with 200 of it already carried
    /// (#3098 review).
    public func recordRefundAfterVoid(order: JSONValue, amount: Double, at: String,
                                      method: String, orders: [JSONValue],
                                      settings: [String: JSONValue] = [:],
                                      clients: [JSONValue] = []) throws -> RefundAfterVoid {
        try refundDoor("recordRefund", settings: settings,
                       [order, .number(amount), .string(at), .string(method), .array(orders), .array(clients)],
                       as: RefundAfterVoid.self)
    }

    /// ONE crossing for the money-back doors: a refund recorded
    /// (`recordRefund`), the answer to a price cut's question
    /// (`answerAboveBill`, #120 / item 105), and the settle that asks it
    /// (`settleAboveBill`). ARG0 names the door. Sharing it
    /// keeps the Mac's JavaScript crossings at the ceiling
    /// (test/mac-js-ceiling.test.js): no new crossing for a new rule.
    /// `settings` is trimmed here, once, for both (RuleSettingsGuardTests):
    /// ARG0 the door, ARG1 the settings, then the door's own arguments.
    private func refundDoor<T: Decodable>(_ door: String, settings: [String: JSONValue],
                                          _ args: [JSONValue], as type: T.Type) throws -> T {
        try runtime.call2("(function(){var P = KhaytOrderPayment, S = ARG1, o = ARG2;"
                        // ARG2 the book's jobs, ARG3 the ids to settle (null: all), ARG4 clients,
                        // ARG5 the day. Each job settled against the whole book, as lib's callers do;
                        // a job is changed when its JSON is.
                        + " if (ARG0 === 'settleAboveBill') { var os2 = ARG2 || [], ids = ARG3, out = [];"
                        + " var cx = {orders: os2, settings: S, clients: ARG4 || [], today: ARG5};"
                        + " for (var i = 0; i < os2.length; i++) { var j = os2[i];"
                        + " if (!j || typeof j !== 'object' || j.id == null) continue;"
                        + " if (ids && ids.indexOf(String(j.id)) < 0) continue;"
                        + " var was = JSON.stringify(j); P.settleAboveBill(j, cx);"
                        + " if (JSON.stringify(j) !== was) out.push(j); }"
                        + " return {changed: out}; }"
                        + " if (ARG0 === 'answerAboveBill') {"
                        // The book with THIS job object in it, as lib's callers hand it:
                        // the rule reads the job and the book together (owed back, carries).
                        + " var os = (ARG4 || []).map(function (x) { return x && o && x.id === o.id ? o : x; });"
                        + " var a = P.answerAboveBill(o, ARG3,"
                        + " {orders: os, settings: S, clients: ARG5, today: ARG6, method: ARG7 || undefined});"
                        + " a = a || {ok: false, refused: 'no_answer'};"
                        + " return {order: o, ok: a.ok === true, refused: a.refused || null,"
                        + " kept: a.kept == null ? null : a.kept, refunded: a.refunded == null ? null : a.refunded}; }"
                        + " var r = P.recordRefund(o,"
                        + " {amount: ARG3, at: ARG4, method: ARG5}, ARG6, {orders: ARG6, settings: S, clients: ARG7});"
                        + " return { order: o, refused: r.refused || null, owed: r.owed == null ? null : r.owed };})()",
                          [.string(door), .object(ruleSettings(settings))] + args, as: type)
    }

    // MARK: - Carrying money paid after a void onto another job (#2981)

    /// What the after-void rules say about one job, from the whole book:
    /// still owed back (net of live carries), carried beyond what was owed
    /// back, and — on a job money was carried ONTO — how much, from which.
    public struct CarryFacts: Decodable, Sendable, Equatable {
        public let owedBack: Double
        public let excess: Double
        public let carriedIn: Double
        public let carriedFrom: String?
        /// On a job carried onto: what was carried, and why it counts for less
        /// (`carryProblemOf`: old_missing, old_not_voided, currency, capped).
        public let carriedAmount: Double?
        public let problem: String?
        /// Paid before the void (`paidBeforeVoidOf`): owed back too (Dec 4).
        public var paidBeforeVoid: Double? = nil
        /// Received above the bill on a job not voided (`overpaidIn`, one per
        /// key) and refunded out of it (`overpaidRefunded`), #3055.
        public var overpaidIn: Double? = nil
        public var overpaidRefunded: Double? = nil
    }

    /// Every job that holds money paid after a void or a carry, in ONE
    /// crossing (`owedBackOf`, `carryExcessOf`, `carriedInOf`), keyed by id.
    public func carryFacts(_ orders: [JSONValue], settings: [String: JSONValue],
                           clients: [JSONValue]) throws -> [String: CarryFacts] {
        try runtime.call2(#"""
            (function (rows, ctx) {
              var P = globalThis.KhaytOrderPayment, out = {};
              rows.forEach(function (o) {
                if (!o || o.id == null) return;
                var pav = o.paidAfterVoid && typeof o.paidAfterVoid === 'object';
                var cf = o.carriedFrom && typeof o.carriedFrom === 'object';
                // Money paid BEFORE the void is owed back too (Turki, Dec 4):
                // a voided or credited job owes back with no record at all.
                var before = Number(P.paidBeforeVoidOf(o)) || 0;
                // Money received above the bill on a LIVE job (`order.overpaid`,
                // #3055) is owed back too: a job with nothing else is still asked.
                var opIn = Number(P.overpaidIn(o)) || 0, opOut = Number(P.overpaidRefunded(o)) || 0;
                if (!pav && !cf && !(before > 0) && !(opIn > 0)) return;
                var inn = P.carriedInOf(o, ctx);
                var why = cf ? P.carryProblemOf(o, rows, ctx) : null;
                out[String(o.id)] = {
                  owedBack: P.owedBackOf(o, rows, ctx),
                  excess: P.carryExcessOf(o, rows, ctx),
                  paidBeforeVoid: before,
                  carriedIn: inn,
                  carriedFrom: cf ? String(o.carriedFrom.jobId) : null,
                  carriedAmount: cf ? (Number(o.carriedFrom.amount) || 0) : null,
                  problem: why ? String(why.reason) : null,
                  overpaidIn: opIn,
                  overpaidRefunded: opOut
                };
              });
              return out;
            })(ARG0, {settings: ARG1, clients: ARG2, orders: ARG0})
            """#, [.array(orders), .object(ruleSettings(settings)), .array(clients)], as: [String: CarryFacts].self)
    }

    /// What a carry did: the job carried ONTO as written, or why not (the
    /// rule's notice key, and the two currencies for a mismatch).
    public struct CarryDone: Decodable, Sendable {
        public let order: JSONValue
        public let refused: String?
        public let refusedKey: String?
        public let carried: Double?
        public let owed: Double?
        public let from: String?
        public let to: String?
        /// `over_due`: what the picked job still has to cover.
        public let room: Double?
        /// Its effects by type (save, render, order_webhook, accounting).
        public let effects: [String]
        /// The webhook a job made paid by the carry owes (`event: 'paid'`).
        public let webhookEffects: [WebhookEffect]?
    }

    /// CARRY money received after a void onto another job the shop picked —
    /// `KhaytOrderPayment.carryAfterVoid`. Writes ONLY the job carried onto.
    public func carryAfterVoid(from: JSONValue, to: JSONValue, id: String, amount: Double, at: String,
                               orders: [JSONValue], settings: [String: JSONValue],
                               clients: [JSONValue]) throws -> CarryDone {
        try runtime.call2(#"""
            (function (from, to, opts, ctx) {
              var r = KhaytOrderPayment.carryAfterVoid(from, to, opts, ctx);
              var notice = (r.notices || [])[0];
              return { order: to, refused: r.refused || null, refusedKey: notice ? notice.key : null,
                       carried: r.carried == null ? null : r.carried, owed: r.owed == null ? null : r.owed,
                       from: r.from || null, to: r.to || null, room: r.room == null ? null : r.room,
                       effects: (r.effects || []).map(function (e) { return e.type; }),
                       webhookEffects: (r.effects || []).filter(function (e) { return e.type === 'order_webhook'; })
                         .map(function (e) { return { kind: e.type, event: e.event, newStatus: null }; }) };
            })(ARG0, ARG1, {id: ARG2, amount: ARG3, at: ARG4}, {orders: ARG5, settings: ARG6, clients: ARG7})
            """#, [from, to, .string(id), .number(amount), .string(at), .array(orders),
                   .object(ruleSettings(settings)), .array(clients)], as: CarryDone.self)
    }

    /// Take a carry off the job it was carried onto (`removeCarry`): the
    /// money is owed back on the voided job again. Nil `removed`: none was.
    public struct CarryRemoved: Decodable, Sendable {
        public let order: JSONValue
        public let removed: JSONValue?
        /// `no_time` when no moment was given: an undated removal cannot be
        /// placed in the books (journal follow-up, Dec 4), so nothing moved.
        public let error: String?
        /// The rule's `republish_portal`: the job owes more again (#85).
        public let republish: Bool?
    }

    /// `lib/order-payment.js removeCarry`: the carry comes off the job and is
    /// APPENDED to its `carriesRemoved` with `removedAt = now` — never
    /// rewritten, so the books can place it. No `now`: nothing is removed.
    public func removeCarry(_ job: JSONValue, settings: [String: JSONValue],
                            orders: [JSONValue] = [], now: String) throws -> CarryRemoved {
        try runtime.call2("(function (j, s, b, n) { var r = KhaytOrderPayment.removeCarry(j, {settings: s, orders: b, now: n});"
                        + " return { order: j, removed: r.removed || null, error: r.error || null,"
                        + "   republish: (r.effects || []).some(function (e) { return e && e.type === 'republish_portal'; }) };"
                        + " })(ARG0, ARG1, ARG2, ARG3)",
                          [job, .object(ruleSettings(settings)), .array(orders), now.isEmpty ? .null : .string(now)],
                          as: CarryRemoved.self)
    }

    /// `lib/record-delete.js canDeleteOrder(order).reason`: nil when it may go.
    public func deleteReason(order: JSONValue) throws -> String? {
        try runtime.call2("KhaytRecordDelete.canDeleteOrder(ARG0).reason || null", [order], as: String?.self)
    }

    /// The jobs whose carries Fix takes off, newest first — `carriesToUndo`.
    public func carriesToUndo(_ order: JSONValue, orders: [JSONValue]) throws -> [String] {
        try runtime.call2("KhaytOrderPayment.carriesToUndo(ARG0, ARG1, {orders: ARG1}).map(function (j) { return String(j.id); })",
                          [order, .array(orders)], as: [String].self)
    }

    /// What every job owes back, each in the SHOP's currency and summed: the
    /// desktop's Owing row (`renderer/analytics.js`, `owedBackOf` through
    /// `orderToBase`, at the job's own saved rate). `orders` is the WHOLE
    /// book: what each job owes back nets the carries live jobs point at
    /// (#2981), so a subset would count carried money as still owed.
    public func owedBackInBase(orders: [JSONValue], settings: [String: JSONValue],
                               clients: [JSONValue]) throws -> Double {
        try runtime.call2(#"""
            (function (rows, ctx) {
              var M = globalThis.KhaytOrderMoney, P = globalThis.KhaytOrderPayment, sum = 0;
              rows.forEach(function (o) {
                // No record needed: money paid before the void is owed back
                // too (Dec 4); owedBackOf is 0 on a job never voided.
                if (!o) return;
                var back = P.owedBackOf(o, rows, ctx);
                if (!(back > 0)) return;
                var b = Number(M.orderToBase(back, o, ctx));
                if (isFinite(b)) sum += b;
              });
              return Math.round(sum * 100) / 100;
            })(ARG0, {settings: ARG1, clients: ARG2})
            """#, [.array(orders), .object(ruleSettings(settings)), .array(clients)], as: Double.self)
    }

    // MARK: - Pay-later links (Tabby, Tamara)
    //
    // `lib/bnpl-confirm.js` (what a link on a job is, and what each provider's
    // status asks of the shop) and `lib/bnpl-requests.js` (what is sent, and
    // what an answer means). The record-keeping below is the desktop's
    // `renderer/integrations.js` (a new link) and `renderer/bnpl-watch.js` (a
    // check, a capture) — the same calls into the same module, in JavaScript,
    // so both apps write one shape onto the job.

    /// The next request of a flow, or its result (`KhaytBnplRequests.plan`).
    public func bnplPlan(flow: String, args: JSONValue, replies: [BnplReply]) throws -> BnplStep {
        try runtime.call2("KhaytBnplRequests.plan(ARG0, ARG1, ARG2)",
                          [.string(flow), args, .array(replies.map(\.json))], as: BnplStep.self)
    }

    /// What a checkout for this job sends (`KhaytBnplRequests.checkoutArgs`,
    /// which the desktop's pay-later dialog builds from too): what is still
    /// OWED — the bill, tax on top included, less what was paid — its document
    /// number as the reference, and the customer's name, phone and email. Or
    /// `{ refused: 'nothing_owed' }` for a job already settled.
    public func bnplCheckoutArgs(order: JSONValue, provider: String, settings: [String: JSONValue],
                                 clients: [JSONValue], buyerName: String, orders: [JSONValue] = []) throws -> JSONValue {
        // `orders`: the book's jobs, for Tabby's buyer history (the customer's
        // first job and how many others they completed), as the desktop sends.
        try runtime.call2("KhaytBnplRequests.checkoutArgs(ARG0, ARG1, {settings: ARG2, clients: ARG3, buyerName: ARG4, orders: ARG5})",
                          [order, .string(provider), .object(settings), .array(clients), .string(buyerName), .array(orders)],
                          as: JSONValue.self)
    }

    /// The job with a checkout's link remembered on it (`linkRecord` +
    /// `addLink`), or nil when the provider gave no id to follow.
    public func bnplAddLink(order: JSONValue, provider: String, created: BnplResult,
                            amount: Double, currency: String, at: String) throws -> JSONValue? {
        try runtime.call2("""
            (function (order, provider, created, amount, currency, at) {
              var link = KhaytBnplConfirm.linkRecord(provider, created, { amount: amount, currency: currency, at: at });
              if (!link) return null;
              KhaytBnplConfirm.addLink(order, link);
              return order;
            })(ARG0, ARG1, ARG2, ARG3, ARG4, ARG5)
            """, [order, .string(provider), created.json, .number(amount), .string(currency), .string(at)],
            as: JSONValue?.self)
    }

    /// One link worth asking about (`linksToCheck`, `linksToCapture`).
    public struct BnplDue: Decodable, Sendable, Equatable {
        public let orderId: String
        public let provider: String
        public let id: String
        public let currency: String?
        /// For a capture: what Tamara is told about the shipment (`captureShipping`).
        public let shipping: JSONValue?
    }

    public func bnplLinksToCheck(orders: [JSONValue], now: String) throws -> [BnplDue] {
        try runtime.call2("""
            KhaytBnplConfirm.linksToCheck(ARG0, ARG1).map(function (d) {
              return { orderId: d.orderId, provider: d.link.provider, id: d.link.id, currency: d.link.currency || null };
            })
            """, [.array(orders), .string(now)], as: [BnplDue].self)
    }

    public func bnplLinksToCapture(orders: [JSONValue], now: String) throws -> [BnplDue] {
        try runtime.call2("""
            (function (orders, now) {
              return KhaytBnplConfirm.linksToCapture(orders, now).map(function (d) {
                var order = orders.find(function (o) { return o && o.id === d.orderId; });
                return { orderId: d.orderId, provider: d.link.provider, id: d.link.id, currency: d.link.currency || null,
                         shipping: KhaytBnplConfirm.captureShipping(order) };
              });
            })(ARG0, ARG1)
            """, [.array(orders), .string(now)], as: [BnplDue].self)
    }

    /// What a check did to the job, as `renderer/bnpl-watch.js` does it.
    public struct BnplChecked: Decodable, Sendable {
        /// `gone` (the link is no longer open on the job — another run, or the
        /// other app, finished it), `failed` (left open; try again), `paid`,
        /// `closed`, `status` (still open, the provider's status changed) or
        /// `same` (nothing to write).
        public let outcome: String
        public let order: JSONValue
        /// For `paid`: the payment to record (`paymentFor`) — what was already
        /// paid plus the link's amount, by the provider's name.
        public let payment: Payment?
        /// For `failed`: a STEP failed (authorise / capture) — money waiting on
        /// the shop, worth saying, unlike a network blip.
        public let stepFailed: Bool?
        /// For `paid` and an applied held link: the payment as recorded, the
        /// same answer a typed payment gives (webhooks, refusal, owed back).
        public var recorded: PaymentRecorded? = nil
        public struct Payment: Decodable, Sendable, Equatable {
            public let amount: Double
            public let method: String
            public let paidAt: String?
        }
    }

    /// A check's answer written onto the job: the provider's state, and on
    /// `paid` the money recorded by lib/bnpl-confirm.js `recordPaid` (#3141),
    /// in this one crossing. `overpaidWrites`: money above what the job owes
    /// is kept as owed back (`order.overpaid`), and a job already paid in full
    /// moves no money and holds the link for review (`unapplied`), never a
    /// payment capped at the bill.
    public func bnplApplyCheck(order: JSONValue, provider: String, id: String, result: BnplResult,
                               today: String, at: String, settings: [String: JSONValue] = [:],
                               orders: [JSONValue] = [], clients: [JSONValue] = [],
                               overpaidWrites: Bool = true) throws -> BnplChecked {
        try bnpl("check", order: order, provider: provider, id: id, result: result.json, today: today, at: at,
                 settings: settings, orders: orders, clients: clients, overpaidWrites: overpaidWrites)
    }

    /// APPLY a held link to its job now (`applyUnapplied`): what the job owes
    /// onto it, the rest of the link's money owed back. `recorded.refused`
    /// says `over_owed` or `would_lower` and nothing changed; outcome `repeat`
    /// for a link already applied or dismissed.
    public func bnplApplyHeld(order: JSONValue, linkId: String, today: String,
                              settings: [String: JSONValue] = [:], orders: [JSONValue] = [],
                              clients: [JSONValue] = [], overpaidWrites: Bool = true) throws -> BnplChecked {
        try bnpl("apply", order: order, provider: "", id: linkId, result: .null, today: today, at: today,
                 settings: settings, orders: orders, clients: clients, overpaidWrites: overpaidWrites)
    }

    private func bnpl(_ mode: String, order: JSONValue, provider: String, id: String, result: JSONValue,
                      today: String, at: String, settings: [String: JSONValue], orders: [JSONValue],
                      clients: [JSONValue], overpaidWrites: Bool) throws -> BnplChecked {
        try runtime.call2(BNPL_SCRIPT,
            [order, .string(provider), .string(id), result, .string(today), .string(at),
             .object(ruleSettings(settings)), .array(orders), .array(clients), .bool(overpaidWrites), .string(mode)],
            as: BnplChecked.self)
    }

    /// What a Tamara capture did to the job, as `captureShippedTamara` does it.
    public struct BnplCaptured: Decodable, Sendable {
        /// True when the job changed and is worth writing.
        public let changed: Bool
        /// A failure the shop has not been told about yet (said once, not
        /// every run).
        public let sayFailure: Bool
        public let error: String?
        public let order: JSONValue
    }

    public func bnplApplyCapture(order: JSONValue, id: String, result: BnplResult, at: String) throws -> BnplCaptured {
        try runtime.call2("""
            (function (order, id, r, at) {
              var live = (order.bnplLinks || []).find(function (l) { return l && l.provider === 'tamara' && l.id === id; });
              if (!live) return { changed: false, sayFailure: false, order: order };
              if (r && r.ok) {
                if (r.captured) live.capturedAt = at;
                else live.captureDone = true;                  // refunded, cancelled…: never ask again
                if (r.remoteStatus) live.remoteStatus = String(r.remoteStatus);
                delete live.captureError;
                return { changed: true, sayFailure: false, order: order };
              }
              var err = (r && r.error) || '';
              if (r && r.remoteStatus && live.captureError !== err) {
                live.captureError = err;
                return { changed: true, sayFailure: true, error: err, order: order };
              }
              return { changed: false, sayFailure: false, error: err, order: order };
            })(ARG0, ARG1, ARG2, ARG3)
            """, [order, .string(id), result.json, .string(at)], as: BnplCaptured.self)
    }

    // MARK: - The books, as an assistant may ask about them (`khayt-mcp`)
    //
    // Read-only questions about the book, for the MCP server. Every figure is a
    // shared rule's: these only gather what the rules already say into rows an
    // assistant can read. Nothing here writes, and nothing here is arithmetic
    // of its own.

    /// The currency the shop's books are kept in — `KhaytOrderMoney`'s answer
    /// for an order with no customer, so it falls back exactly where the money
    /// rules do.
    public func baseCurrency(settings: [String: JSONValue]) throws -> String {
        try runtime.call2("KhaytOrderMoney.clientCurrency(null, {settings: ARG0})",
                          [.object(settings)], as: String.self)
    }

    /// One job still on the floor.
    public struct OpenOrder: Decodable, Sendable, Equatable {
        public let id: String
        public let project: String
        public let status: String
        /// `KhaytOrderStatus.stageOf` — the same as `status` for open work.
        public let stage: String?
        /// The customer's name in the shop's language, else the name typed on
        /// the job. Never a phone, an email or an address.
        public let client: String
        public let date: String?
        public let dueDate: String?
        /// Days past the promised date, from `lib/attention.js` — nil when the
        /// job is not late (or promised no date).
        public let daysLate: Int?
        /// The job's own currency (`orderCurrency`); the three figures below
        /// are in it.
        public let currency: String
        /// The price as recorded on the job.
        public let price: Double
        /// What is due on it (`orderDueRaw`): price + tax for an exclusive shop.
        public let due: Double
        /// What is still owed (`orderOwedRaw`), after payments, gift cards and
        /// credit notes.
        public let owed: Double
        /// `KhaytOrderPayment.statusOf`.
        public let payStatus: String
    }

    /// The jobs a shop has not finished: the dashboard's ACTIVE statuses
    /// (`lib/dashboard-facts.js`), never a voided one, and quotes too when
    /// asked. Lateness is `lib/attention.js`'s; money is `lib/order-money.js`'s.
    public func openOrders(orders: [JSONValue], clients: [JSONValue],
                           settings: [String: JSONValue], currencies: [String: JSONValue],
                           language: String, now: Date,
                           includeQuotes: Bool = false) throws -> [OpenOrder] {
        try runtime.call2("""
            (function (orders, ctx, known, lang, now, quotes) {
              // The whole book: a carry onto a job counts as paid (#2981).
              ctx.orders = orders;
              var active = KhaytDashboardFacts.ACTIVE_STATUSES;
              var late = {};
              var attn = KhaytAttention.selectAttention({ orders: orders, now: now });
              (attn.items || []).forEach(function (a) {
                if (a && a.kind === 'order' && a.id != null) late[a.id] = a.daysLate;
              });
              // An EMPTY catalogue is no catalogue — it would distrust every code.
              var cat = (known && Object.keys(known).length) ? known : null;
              var byId = {};
              (ctx.clients || []).forEach(function (c) { if (c && c.id) byId[c.id] = c; });
              var text = function (v) { return typeof v === 'string' && v ? v : null; };
              var out = [];
              for (var i = 0; i < orders.length; i++) {
                var o = orders[i];
                if (!o || o.id == null || o.voidedAt) continue;
                if (active.indexOf(o.status) === -1 && !(quotes && o.status === 'quote')) continue;
                var c = o.clientId ? byId[o.clientId] : null;
                var name = (c && KhaytContentLanguages.read(c, 'name', lang, ctx.settings)) || o.client || '';
                out.push({
                  id: String(o.id), project: String(o.project || ''), status: String(o.status),
                  stage: KhaytOrderStatus.stageOf(o), client: String(name),
                  date: text(o.date), dueDate: text(o.dueDate),
                  daysLate: Object.prototype.hasOwnProperty.call(late, o.id) ? late[o.id] : null,
                  currency: String(KhaytOrderMoney.orderCurrency(o, ctx, cat)),
                  price: Number(o.price) || 0,
                  due: KhaytOrderMoney.orderDueRaw(o, ctx),
                  owed: KhaytOrderMoney.orderOwedRaw(o, ctx),
                  payStatus: String(KhaytOrderPayment.statusOf(o, ctx)),
                });
              }
              return out;
            })(ARG0, {settings: ARG2, clients: ARG1}, ARG3, ARG4, ARG5, ARG6)
            """,
            [.array(orders), .array(clients), .object(settings), .object(currencies),
             .string(language), .number(now.timeIntervalSince1970 * 1000), .bool(includeQuotes)],
            as: [OpenOrder].self)
    }

    /// Whole days each job is past its due date, by id —
    /// `KhaytPaymentReminder.daysOverdue`, the figure the payment reminder
    /// selects on. A job with no due date is absent; 0 is due today and a
    /// negative figure is not yet due.
    public func daysPastDue(orders: [JSONValue], clients: [JSONValue] = [],
                            now: Date) throws -> [String: Int] {
        try runtime.call2("""
            (function (orders, now, clients) {
              var out = {};
              for (var i = 0; i < orders.length; i++) {
                var o = orders[i];
                if (!o || o.id == null) continue;
                var d = KhaytPaymentReminder.daysOverdue(o, now,
                  KhaytPaymentTerms.customerOf(o, clients));
                if (d !== null) out[String(o.id)] = d;
              }
              return out;
            })(ARG0, ARG1, ARG2)
            """, [.array(orders), .number(now.timeIntervalSince1970 * 1000), .array(clients)],
            as: [String: Int].self)
    }

    /// One shelf item that is low, running out, or already promised beyond
    /// what is on it.
    public struct StockRow: Decodable, Sendable, Equatable {
        public let id: String
        /// `filament` or `consumable`.
        public let kind: String
        public let label: String
        public let material: String?
        public let color: String?
        /// What it is counted in: grams for filament unless the shop said
        /// otherwise (`lib/inventory-units.js`), the shop's own unit for a
        /// consumable.
        public let unit: String
        public let low: Bool
        /// On the shelf now.
        public let stock: Double
        /// Reserved by open jobs (filament only — `committedByItem`).
        public let committed: Double?
        /// On the shelf less what is reserved (filament only).
        public let available: Double?
        /// Recent use per day, over the trailing 30 days.
        public let perDay: Double
        /// Nil when nothing was used in the window: an unknown future.
        public let daysLeft: Double?
        /// What the reorder rule would ask for.
        public let suggest: Double
        /// True when the rule would draft a purchase order — false when it is
        /// already on one, or nothing needs ordering.
        public let needsOrdering: Bool
    }

    /// What is low or running out, filament and consumables, with the grams
    /// open jobs have reserved. `lib/reorder.js reorderSuggestions` and
    /// `lib/consumable-reorder.js consumableSuggestions`, asked with the
    /// options `needsOrdering` uses, so the list matches the shelf's.
    public func stockRunway(spools: [JSONValue], consumables: [JSONValue],
                            orders: [JSONValue], purchaseOrders: [JSONValue],
                            settings: [String: JSONValue], now: Date,
                            leadDays: Int = 14) throws -> [StockRow] {
        try runtime.call2("""
            (function (a) {
              var str = function (v) { return typeof v === 'string' && v ? v : null; };
              var filament = KhaytReorder.reorderSuggestions(a.spools, a.orders, {
                now: a.now, windowDays: 30, leadDays: a.leadDays, targetDays: 45,
                partGrams: KhaytOrderDeduction.partGramsConsumed,
                isLow: function (item) { return KhaytOrderDeduction.isLowStock(item, a.settings); },
              });
              var draft = {};
              KhaytReorder.itemsNeedingDraftPo(filament, a.purchaseOrders)
                .forEach(function (s) { draft[s.id] = true; });
              var bits = KhaytConsumableReorder.consumableSuggestions(a.consumables, a.orders, {
                now: a.now, windowDays: 30, leadDays: a.leadDays,
              });
              var draftBits = {};
              KhaytConsumableReorder.consumablesNeedingDraftPo(bits, a.purchaseOrders)
                .forEach(function (s) { draftBits[s.id] = true; });
              return filament.map(function (s) {
                return {
                  id: String(s.id), kind: 'filament', label: String(s.label == null ? '' : s.label),
                  material: str(s.item && s.item.material), color: str(s.item && s.item.color),
                  unit: KhaytInventoryUnits.unitOf(s.item), low: !!s.low,
                  stock: Number(s.weight) || 0, committed: Number(s.committedG) || 0,
                  available: Number(s.available) || 0, perDay: Number(s.gramsPerDay) || 0,
                  daysLeft: s.daysLeft == null ? null : s.daysLeft,
                  suggest: Number(s.suggestG) || 0, needsOrdering: !!draft[s.id],
                };
              }).concat(bits.map(function (s) {
                return {
                  id: String(s.id), kind: 'consumable', label: String(s.label == null ? '' : s.label),
                  material: null, color: null, unit: String(s.unit || ''), low: !!s.low,
                  stock: Number(s.stock) || 0, committed: null, available: null,
                  perDay: Number(s.perDay) || 0,
                  daysLeft: s.daysLeft == null ? null : s.daysLeft,
                  suggest: Number(s.suggestQty) || 0, needsOrdering: !!draftBits[s.id],
                };
              }));
            })(ARG0)
            """,
            [.object([
                "spools": .array(spools), "consumables": .array(consumables),
                "orders": .array(orders), "purchaseOrders": .array(purchaseOrders),
                "settings": .object(settings),
                "now": .number(now.timeIntervalSince1970 * 1000),
                "leadDays": .number(Double(leadDays)),
            ])],
            as: [StockRow].self)
    }

    /// A price split into net and tax by the shop's own profile, with the total
    /// the invoice would print — `KhaytTax.computeTax`, whose guarantee is
    /// that `subtotal + taxTotal === total` at 2dp in both modes.
    public struct TaxedAmount: Decodable, Sendable, Equatable {
        public let subtotal: Double
        public let taxTotal: Double
        public let total: Double
        public let mode: String
    }

    public func taxed(_ amount: Double, settings: [String: JSONValue]) throws -> TaxedAmount {
        try runtime.call2("KhaytTax.computeTax(ARG0, KhaytTax.profileFromSettings(ARG1))",
                          [.number(amount), .object(settings)], as: TaxedAmount.self)
    }

    public func raw<T: Decodable>(_ script: String, as type: T.Type) throws -> T {
        let value = try runtime.evaluate("JSON.stringify(\(script))")
        guard let json = value.toString(), let data = json.data(using: .utf8) else {
            throw KhaytJSError.unexpectedResult(script)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

/// The invoice, and the vocabulary it is written in.
///
/// Every helper here is the smallest honest version of the renderer's: `t`
/// reads the catalogue this runtime already loaded, `escapeHtml` escapes the
/// five characters that matter in an attribute, and money is two decimals.
///
/// `shopField` answers with what Swift resolved through the content languages,
/// because which language a shop writes in is the app's question and it has
/// already asked it. It is a LOOKUP, not two special cases: the document asks
/// for `biz`, `addr`, `tagline` and `footer`, and a version that answered
/// `addr` and returned the shop's NAME for everything else printed the name
/// twice at the top of every invoice and put it in the footer as well. The
/// shop's tagline had never appeared on a document.
///
/// `safeCssColor` and `safeBizLogo` REFUSE rather than pass through: a document
/// that goes to a customer must not carry an arbitrary URL or an unvalidated
/// colour out of the settings file.
private let INVOICE_SCRIPT = """
(function () {
  var order = ARG0, settings = ARG1, clients = ARG2, currencies = ARG3;
  var language = ARG4, money = ARG5, sellerFields = ARG6 || {};
  var orders = ARG7 || [];

  // The customer's loyalty tier, from the shared rule rather than from a
  // renderer global. The document takes the record; working it out needs the
  // print log, which is why this script is handed one.
  var clientTier = null;
  try {
    if (order && order.clientId && settings && settings.loyaltyEnabled
        && globalThis.KhaytLoyalty && globalThis.KhaytLoyalty.tierFor) {
      clientTier = globalThis.KhaytLoyalty.tierFor({
        orders: orders, clientId: order.clientId, settings: settings, clients: clients,
      });
    }
  } catch (e) { clientTier = null; }

  var ARABIC_DIGITS = '\u{0660}\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}\u{0667}\u{0668}\u{0669}';
  var locales = globalThis.KhaytLocales || {};
  function say(lang, key, vars) {
    var table = locales[lang] || locales.en || {};
    var s = table[key] || (locales.en || {})[key] || key;
    if (vars) for (var k in vars) s = s.split('{' + k + '}').join(String(vars[k]));
    return s;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function money2(n) {
    var v = +n;
    return (isFinite(v) ? v : 0).toFixed(2);
  }

  var ctx = {
    clientTier: clientTier,
    settings: settings, clients: clients, CURRENCIES: currencies,
    // The book, for the Total / Paid / Balance due rows (invoicePaidRows, #3301): money carried in from a
    // voided invoice counts as paid only when the document can see the job it came from.
    orders: orders,
    i18n: { current: language, tIn: function (l, k, v) { return say(l, k, v); } },
    t: function (k, v) { return say(language, k, v); },
    escapeHtml: esc,
    fmtMoney: money2,
    // formatPrintDate is NOT overridden: turning an ISO string into a date a
    // customer reads is the document's own rule, and this app printed
    // "2026-07-02T14:32:00.000Z" under DATE for as long as it had its own.
    // A field the shop has not filled in is EMPTY, not the shop's name: the
    // document already guards every optional slot, and a name in the footer is
    // worse than no footer.
    shopField: function (base) { return sellerFields[base] || ''; },
    // ── THE SHOP'S OWN MARK, GUARDED THE WAY THE OTHER APP GUARDS IT ──
    //
    // This used to answer the empty string always, so every invoice this app
    // printed carried Khayt's mark where the other app printed the shop's.
    // The worry behind that was right — a document going to a customer must
    // not carry an arbitrary URL out of a settings file — but the answer is
    // the guard, not the refusal: `data:image/` and nothing else, which is
    // `safeBizLogo()` in `renderer/app-helpers.js` exactly.
    safeBizLogo: function () {
      var v = settings.bizLogo;
      return (typeof v === 'string' && v.indexOf('data:image/') === 0) ? v : '';
    },
    safeCssColor: function (v, fallback) {
      return /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? String(v) : fallback;
    },
    // renderClientSub is NOT overridden: the contact line under the bill-to
    // name is the document's own rule, and a host that supplies its own prints
    // a different invoice. Khayt stopped passing one for the same reason.
    BRAND_MARK_SVG: '',
    // ── THE ORDER'S CURRENCY: the order's own, then the CUSTOMER'S, then the
    // shop's — `KhaytOrderMoney.orderCurrency`, the rule Electron's
    // `renderer/currency.js` hands the same document. This skipped the
    // customer, so a USD customer's job with no per-order override was
    // invoiced in riyals on the Mac and in dollars in Khayt. `currencies` is
    // the catalogue, so a code the app does not know falls through to the
    // customer rather than being trusted.
    orderCurrency: function (o) {
      // An EMPTY catalogue is no catalogue — it would distrust every code.
      var known = (currencies && Object.keys(currencies).length) ? currencies : null;
      return globalThis.KhaytOrderMoney.orderCurrency(o, { settings: settings, clients: clients, orders: orders },
                                                       known);
    },
    clientCurrency: function (id) {
      return globalThis.KhaytOrderMoney.clientCurrency(id, { settings: settings, clients: clients, orders: orders });
    },
    payStatus: function (o) {
      return globalThis.KhaytOrderPayment
        ? globalThis.KhaytOrderPayment.statusOf(o, { settings: settings, orders: orders })
        : (o.paymentStatus || 'unpaid');
    },
    // The desktop's own formatter (lib/hijri-date.js). This was a stub that
    // answered '' for every date, so `useHijri` never reached a Mac invoice.
    hijriDate: function (iso, style) {
      return globalThis.KhaytHijriDate ? globalThis.KhaytHijriDate.format(iso, style) : '';
    },
    toArabicNumerals: function (s) {
      return String(s).replace(/[0-9]/g, function (d) { return ARABIC_DIGITS[+d]; });
    },
  };
  for (var key in money) ctx[key] = money[key];
  return KhaytInvoiceDocument.invoiceHtml(order, ctx);
})()
"""

/// The packing slip, delivery note, work order and account statement.
///
/// `lib/shop-documents.js` takes the renderer's helpers as one `ctx`; these
/// are the same helpers INVOICE_SCRIPT builds for the invoice, on the same
/// terms — the runtime's own catalogue for words, `data:image/` only for a
/// logo, and the shared money rules (`KhaytOrderMoney`, `KhaytOrderPayment`)
/// for every figure on a statement, so it reconciles with the invoices.
private let SHOP_PAPER_SCRIPT = """
(function (kind, order, inp, client, orders) {
  var settings = inp.settings || {}, clients = inp.clients || [], language = inp.language || 'en';
  var currencies = (inp.currencies && Object.keys(inp.currencies).length) ? inp.currencies
    : ((globalThis.KhaytCurrencies && globalThis.KhaytCurrencies.CURRENCIES) || {});
  var locales = globalThis.KhaytLocales || {};
  function say(lang, key, vars) {
    var table = locales[lang] || locales.en || {};
    var s = table[key] || (locales.en || {})[key] || key;
    if (vars) for (var k in vars) s = s.split('{' + k + '}').join(String(vars[k]));
    return s;
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var M = globalThis.KhaytOrderMoney, P = globalThis.KhaytOrderPayment, D = globalThis.KhaytPrintDate;
  var known = Object.keys(currencies).length ? currencies : null;
  // The whole book (a carry onto a job counts as paid, #2981).
  var mctx = { settings: settings, clients: clients, orders: inp.orders || [] };
  var tag = D ? D.localeTagFor(language) : 'en-US';
  var logo = (typeof settings.bizLogo === 'string' && settings.bizLogo.indexOf('data:image/') === 0) ? settings.bizLogo : '';
  // `fmtPrice` in `renderer/currency.js`: two decimals and the shop's own
  // mark, on the side its currency writes it, joined by a narrow space.
  function fmtPrice(n) {
    var cur = currencies[settings.currency] || currencies.SAR || { symbol: settings.currency || '', pos: 'after' };
    var num = (Math.round((+n || 0) * 100) / 100).toFixed(2);
    return cur.pos === 'before' ? cur.symbol + '\\u202f' + num : num + '\\u202f' + cur.symbol;
  }
  var ctx = {
    t: function (k, v) { return say(language, k, v); },
    tIn: function (l, k, v) { return say(l, k, v); },
    lang: language,
    escapeHtml: esc,
    settings: settings, clients: clients,
    machines: inp.machines || [], inventory: inp.inventory || [], docs: inp.docs || [],
    shopName: inp.shopName || '',
    safeBizLogo: logo,
    brandMark: '',
    safeCssColor: function (v, fallback) {
      return /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? String(v) : (fallback || '#5E2E14');
    },
    jobRef: function (o) { return String((o && typeof o.jobNumber === 'string' && o.jobNumber) || (o && o.id) || ''); },
    localName: function (c) {
      var C = globalThis.KhaytContentLanguages;
      return String((C ? C.read(c, 'name', language, settings) : '') || (c && (c.name || c.company)) || '');
    },
    formatPrintDate: function (iso) { return D ? D.printDate(iso, tag) : String(iso || ''); },
    today: inp.today,
    // The statement's period (`statementLedger`); absent for every other paper.
    range: inp.range || undefined,
    localeTag: tag,
    fmtPrice: fmtPrice,
    orderRevenueBase: function (o) { return M.orderRevenueBase(o, mctx, known); },
    orderOwedBase: function (o) { return M.orderOwedBase(o, mctx, known); },
    orderToBase: function (n, o) { return M.orderToBase(n, o, mctx, known); },
    payStatus: function (o) { return P ? P.statusOf(o, mctx) : (o.paymentStatus || 'unpaid'); },
  };
  var S = KhaytShopDocuments;
  if (kind === 'packingSlip') return S.packingSlipHtml(order, ctx);
  if (kind === 'deliveryNote') return S.deliveryNoteHtml(order, ctx);
  if (kind === 'workOrder') return S.workOrderHtml(order, ctx);
  if (kind === 'statement') return S.clientStatementHtml(client, orders, ctx);
  throw new Error('unknown paper ' + kind);
})(ARG0, ARG1, ARG2, ARG3, ARG4)
"""

/// The credit note document, with the same ways of saying things the invoice
/// script hands `lib/invoice-document.js` — the locale tables, the escaping,
/// the `data:image/` guard on the shop's logo.
private let CREDIT_NOTE_SCRIPT = """
(function () {
  var order = ARG0, note = ARG1, settings = ARG2, language = ARG3, x = ARG4 || {};
  var locales = globalThis.KhaytLocales || {};
  function say(lang, key, vars) {
    var table = locales[lang] || locales.en || {};
    var s = table[key] || (locales.en || {})[key] || key;
    if (vars) for (var k in vars) s = s.split('{' + k + '}').join(String(vars[k]));
    return s;
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var logo = (typeof settings.bizLogo === 'string' && settings.bizLogo.indexOf('data:image/') === 0)
    ? settings.bizLogo : '';
  var dates = globalThis.KhaytPrintDate;
  var R = KhaytInvoiceReversal;
  var tax = x.taxProfile || undefined, qr = x.qr || undefined, qrSvg = x.qrSvg || '';
  var qrProblem = x.qrProblem || null, vatNumber = x.vatNumber || '', shopAddress = x.shopAddress || '';
  // WHAT THE PAPER SAYS, worked out here when the host asks (#3119, `facts`),
  // in this one crossing: whether the note carries a stamp lib reads
  // (stampedFigures), what it reverses in the invoice's tax, and its ZATCA
  // QR. A note without a usable stamp prints as it was given: the total
  // alone, no seller VAT number or address, no QR. The QR's image is drawn
  // by the host in place of the marker.
  var facts = null, F = x.facts;
  if (F) {
    var st = R.stampedFigures(note && note.vat, note && note.amount);
    var figures = R.creditNoteFigures(order, note, tax, x.digits == null ? undefined : x.digits);
    var q = { show: false };
    if (st && !F.noQr) {
      q = R.creditNoteQr(order, note, { settings: F.qrSettings || settings, sellerName: F.sellerName,
        vatNumber: F.vatNumber, figures: figures });
    }
    facts = { stamped: !!st, figures: figures, qr: q };
    if (!st) { tax = undefined; vatNumber = ''; shopAddress = ''; }
    qr = q.show ? q : undefined;
    if (q.show && q.ok) qrSvg = '<!--khayt-cn-qr-->';
    else if (q.show) qrProblem = (q.missing || []).map(function (k) { return say(language, k); }).join(' · ');
  }
  var doc = R.creditNoteHtml(order, note, {
    t: function (k, v) { return say(language, k, v); },
    i18n: { current: language, tIn: function (l, k, v) { return say(l, k, v); } },
    escapeHtml: esc,
    // At the digits the figures were worked out at when the host says (#3122
    // brings a currency's own); two, as every paper is today, otherwise.
    fmtMoney: function (n) {
      var v = +n;
      v = isFinite(v) ? v : 0;
      if (typeof x.digits === 'number' && x.digits >= 0 && x.digits <= 4) {
        return KhaytInvoiceReversal.roundAt(v, x.digits).toFixed(x.digits);
      }
      return v.toFixed(2);
    },
    formatPrintDate: function (d) {
      return dates ? dates.printDate(d, dates.localeTagFor(language)) : String(d || '');
    },
    settings: settings, shopName: x.shopName, logo: logo, BRAND_MARK_SVG: '',
    currencySymbol: esc(x.currencySymbol), invoiceNumber: x.invoiceNumber, jobRef: x.jobRef,
    clientName: x.clientName, clientSub: x.clientSub, today: x.today,
    // "Print again": a note WITHOUT a snapshot says it is reprinted from
    // current details (#2977); a first print is never marked.
    reprint: x.reprint === true,
    // #3119: what the note reverses in the invoice's tax, and its QR (drawn by the host).
    taxProfile: tax, digits: x.digits == null ? undefined : x.digits,
    qr: qr, qrSvg: qrSvg, qrProblem: qrProblem,
    // The seller as the invoice names them, for a note that kept no snapshot of its own.
    vatNumber: vatNumber, shopAddress: shopAddress
  });
  if (facts) doc.creditNote = facts;
  return doc;
})()
"""

/// A new job, and the counters taking it advanced.
private let NEW_ORDER_SCRIPT = """
(function () {
  var settings = ARG2;
  var order = KhaytOrderNew.newOrder(ARG0,
    { settings: settings, orders: ARG1, now: ARG3, tokens: ARG4, consumables: ARG5, clients: ARG6,
      offline: ARG7 === true });
  return { order: order, settings: settings };
})()
"""

/// Today's standing orders, and the book's three collections afterwards.
private let RECURRING_SCRIPT = """
(function () {
  var clients = ARG0, orders = ARG1, settings = ARG2;
  var tokens = (ARG4 || []).map(function (b) { return { tracking: b }; });
  // Part ids in the desktop's `uid` shape (renderer/util.js).
  var uid = function (prefix) {
    return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5).toUpperCase();
  };
  var r = KhaytRecurringOrders.run(clients, orders, { settings: settings, now: ARG3, tokens: tokens, uid: uid });
  return { orders: orders, clients: clients, settings: settings,
           created: r.created.map(function (o) { return o.id; }) };
})()
"""

/// A failed inspection, as the shared rule writes it.
private let QC_FAILURE_SCRIPT = """
(function () {
  var order = ARG0, inventory = ARG6;
  var r = KhaytQcFailure.record(order, {
    failureType: ARG1, severity: ARG2, reason: ARG3, weight: ARG4, inspector: ARG5
  }, { inventory: inventory, now: ARG7, wasteId: ARG8, defaultReason: ARG9,
       settings: ARG10, machines: ARG11, today: ARG12 });
  // THE WHOLE COST, beside the filament: machine time and electricity
  // (`failed-print-cost`). Attached here rather than inside the shared rule,
  // so the other app's QC path is exactly what it was. `cost` is untouched.
  if (ARG13) KhaytFailedPrintCost.attach(r.waste, order, ARG13,
    { machine: ARG13.machine || null, preset: ARG13.preset || null,
      settings: ARG13.settings || ARG10 || null });
  // THE SHELF COMES BACK. A failed print takes its filament off the spools it
  // was printing from, and the rule mutates the array it is handed — which is
  // a copy on this side of the bridge. Returning the order and the waste row
  // and dropping the inventory would deduct inside JavaScriptCore and throw
  // the result away, which is exactly how the shelf came to overstate stock in
  // the first place.
  return { order: order, waste: r.waste, inventory: inventory,
           deducted: r.deducted, spools: r.spools };
})()
"""

/// Recording a payment, and what the order becomes.
/// The answer a recorded payment gives the host (`PaymentRecorded`), from
/// lib/order-payment.js recordPayment's result `r`: shared by PAYMENT_SCRIPT
/// and the BNPL crossing (`BNPL_SCRIPT`, lib/bnpl-confirm.js recordPaid,
/// #3141), so a confirmed Tabby/Tamara payment answers exactly as a typed one.
private let PAYMENT_SHAPE_JS = """
function khaytPaymentShape(order, r, settings, book, clients) {
  // WITH their arguments, exactly as a move carries them. `effects` keeps the
  // flat list of types — what happened — and this carries what has to be sent.
  var webhookEffects = [];
  (r.effects || []).forEach(function (e) {
    if (e.type === 'webhook' || e.type === 'order_webhook') {
      webhookEffects.push({
        kind: e.type, event: e.event,
        newStatus: typeof e.newStatus === 'string' ? e.newStatus : null,
      });
    }
  });
  // A REFUSAL IS CARRIED, not dropped: without it a refused payment looked
  // like one recorded, on the Mac and on the phone (beta.41 follow-up).
  var said = (r.notices || []).filter(function (n) { return n && (n.type === 'refused' || n.type === 'ask') && n.key; })[0];
  var num = function (v) { return typeof v === 'number' && isFinite(v) ? v : null; };
  return {
    order: order,
    // Item 80 B: the question asked (`paid_above_bill`, ctx.askOverCap), what
    // an answer kept owed back (and more from keep-excess), and the refund
    // "Refund now" names. `repeat` (below) is a repeated answer too.
    ask: typeof r.ask === 'string' ? r.ask : null,
    kept: num(r.kept), keptExtra: num(r.keptExtra), refund: num(r.refund),
    effects: (r.effects || []).map(function (e) { return e.type; }),
    webhookEffects: webhookEffects,
    refused: r.refused || null,
    refusedKey: said ? said.key : null,
    floor: typeof r.floor === 'number' && isFinite(r.floor) ? r.floor : null,
    cap: typeof r.cap === 'number' && isFinite(r.cap) ? r.cap : null,
    // A price cut below what was paid (`paid_above_bill`, #3138): the figures
    // its sentence names, in the job's currency, and whether a plan's words.
    paid: typeof r.paid === 'number' && isFinite(r.paid) ? r.paid : null,
    bill: typeof r.bill === 'number' && isFinite(r.bill) ? r.bill : null,
    excess: typeof r.excess === 'number' && isFinite(r.excess) ? r.excess : null,
    plan: r.plan === true,
    paidAfterVoid: (r.notices || []).some(function (n) { return n && n.type === 'paid_after_void'; }),
    // lib/bnpl-confirm.js recordPaid (#3141): kept as owed back, and whether
    // the link moved no money (already paid: held for review) or had been
    // recorded before (a second check, or another computer's).
    overpaid: typeof r.overpaid === 'number' && isFinite(r.overpaid) ? r.overpaid : 0,
    unapplied: r.unapplied === true,
    repeat: r.repeat === true,
    // The currency the rule worked this job in (lib/order-money.js
    // orderCurrency: the job's, else its customer's, else the shop's), so the
    // refusal names its figures at THAT currency's digits (#3142 review).
    currency: (globalThis.KhaytOrderMoney && typeof KhaytOrderMoney.orderCurrency === 'function')
      ? KhaytOrderMoney.orderCurrency(order, { settings: settings, clients: clients, orders: book })
      : (order.currency || settings.currency || null),
  };
}
"""

/// The Tabby/Tamara crossing (`renderer/bnpl-watch.js`, lib/bnpl-confirm.js):
/// mode `check` writes a check's answer onto the job and, on `paid`, records
/// the money with `recordPaid`; mode `apply` applies a held link
/// (`applyUnapplied`). One crossing for both (the JS ceiling).
private let BNPL_SCRIPT = "(function () {\n" + PAYMENT_SHAPE_JS + """
  var order = ARG0, provider = ARG1, id = ARG2, r = ARG3, today = ARG4, at = ARG5;
  var settings = ARG6 || {}, book = ARG7 || [], clients = ARG8 || [];
  var ctx = { settings: settings, orders: book, clients: clients, overpaidWrites: ARG9 === true };
  var B = KhaytBnplConfirm;
  if (ARG10 === 'apply') {
    var a = B.applyUnapplied(order, id, today, ctx);
    if (a.repeat) return { outcome: 'repeat', order: order };
    a.effects = a.effects || [];
    return { outcome: a.refused ? 'refused' : 'applied', order: order, recorded: khaytPaymentShape(order, a, settings, book, clients) };
  }
  var live = (order.bnplLinks || []).find(function (l) { return l && l.provider === provider && l.id === id; });
  if (!live || live.state !== 'open') return { outcome: 'gone', order: order };
  if (!r || !r.ok) return { outcome: 'failed', order: order, stepFailed: !!(r && r.remoteStatus) };
  if (r.state === 'paid') {
    B.settle(live, 'paid', r.remoteStatus, at);
    if (r.step === 'authorised') live.authorisedAt = live.checkedAt;   // Tamara's 21 days run from here
    var pay = B.paymentFor(order, live, today);
    var out = B.recordPaid(order, live, today, ctx);
    out.effects = out.effects || [];
    return { outcome: 'paid', order: order, payment: pay, recorded: khaytPaymentShape(order, out, settings, book, clients) };
  }
  if (r.state === 'closed') { B.settle(live, 'closed', r.remoteStatus, at); return { outcome: 'closed', order: order }; }
  if (live.remoteStatus !== r.remoteStatus) { B.settle(live, 'open', r.remoteStatus, at); return { outcome: 'status', order: order }; }
  return { outcome: 'same', order: order };
})()
"""

private let PAYMENT_SCRIPT = "(function () {\n" + PAYMENT_SHAPE_JS + """
  var order = ARG0, amount = ARG1, method = ARG2, paidAt = ARG3, today = ARG4;
  // `received`: money already in hand (a provider confirmed it). On a voided
  // invoice it is recorded and the job flagged `paidAfterVoid`, never refused.
  var settings = ARG5 || {}, book = ARG7 || [];
  // Item 80 B (#3150), all OFF unless the host asks: `askOverCap` turns a
  // price cut below what was paid from a refusal into a question;
  // `overpaidWrites` (the name and meaning of the BNPL crossing's, #3160) and
  // `keepExcessAsOwedBack` are the sheet's keep-excess (#3097); `answer`
  // {choice, excess} is the shop's answer, worked by resolvePaidAboveBill
  // through this same call; `key` the sheet's own (once per key).
  var opt = ARG10 || {};
  var pay = { amount: amount, method: method, paidAt: paidAt };
  if (typeof opt.key === 'string') pay.key = opt.key;
  if (typeof opt.opening === 'number') pay.opening = opt.opening;
  var ctx = { today: today, settings: settings, received: ARG6 === true,
              // The book: a carry onto this job counts as paid (#2981).
              orders: book, refuseOverCap: ARG8 === true,
              // The customers: a job with no currency of its own is
              // in its customer's (lib/order-money.js orderCurrency),
              // so its cap and digits are that currency's (#3142).
              clients: ARG9 || [],
              askOverCap: opt.askOverCap === true, overpaidWrites: opt.overpaidWrites === true,
              keepExcessAsOwedBack: opt.keepExcessAsOwedBack === true };
  var r = opt.answer
    ? KhaytOrderPayment.resolvePaidAboveBill(order, Object.assign({}, pay, { excess: opt.answer.excess }),
                                             opt.answer.choice, ctx)
    : KhaytOrderPayment.recordPayment(order, pay, ctx);
  return khaytPaymentShape(order, r, settings, book, ARG9 || []);
})()
"""

/// Moving a job, as the two shared modules do it between them.
///
/// EVERY EFFECT IS CLASSIFIED, and the default case is `unhandled` rather than
/// "ignore". `apply()` returns an ordered list of what a move asks for, and a
/// list this app silently walked past would be how a future effect — a new
/// notification, a new record — goes missing on the Mac and nowhere else.
///
///   performed  this app does it, here or in the write that follows
///   cosmetic   a toast or a redraw; nothing outside this book depends on it
///   outbound   leaves the shop entirely — see below
///   unhandled  reported to the caller, which refuses the move
///
/// `apply()` asks for the webhook, the Telegram message, the email and the
/// portal refresh on EVERY move, because whether any of them reaches anybody
/// depends on what the shop has configured and it is not this module's business
/// to know. `outboundFor()` is what knows, and the caller asks it first: a move
/// that would actually reach somebody is refused before this runs. So finding
/// them here means the shop has none of it switched on, and they are named
/// rather than dropped.
private let MOVE_SCRIPT = """
(function () {
  var order = ARG0, status = ARG1, orders = ARG2, settings = ARG3;
  var inventory = ARG4, consumables = ARG5, machines = ARG6, now = ARG7, today = ARG8;
  var holdReason = ARG9, qc = ARG10;

  var gate = KhaytOrderStatus.gate(order, status, { orders: orders, settings: settings });
  if (!gate.ok) return { ok: false, gate: gate };

  // A finished job moved back gives back what its completion took
  // (`KhaytOrderDeduction.returnForOrder`) — the consumables too. Asked for,
  // because this host can take it back: the spools and consumables a move
  // changes are written with it and restored by its Undo.
  var moveCtx = { now: now, inventory: inventory, consumables: consumables, returnMaterial: true };
  // Present only when there is something to say, because the rules distinguish
  // "no reason given" from "nobody mentioned the reason".
  if (holdReason !== null) moveCtx.holdReason = holdReason;
  // Only a pass reaches here. A failure is a waste entry and a decision about
  // scrapping or reprinting, and it does not end in `completed`.
  if (qc !== null) moveCtx.qc = qc;
  var moved = KhaytOrderStatus.apply(order, status, moveCtx);
  var notices = moved.notices.slice();
  var performed = [], cosmetic = [], outbound = [], unhandled = [], activity = null;
  var webhookEffects = [];

  var COSMETIC = {
    render: 1, toast_updated: 1, toast_updated_undoable: 1,
    // A congratulation when a customer reaches a new tier. Nothing is written.
    tier_check: 1,
    // Writes a local HTML file for the customer to look at. Going stale is not
    // the same as being missed, and it reaches nobody.
    export_status_page: 1
  };
  // Asked for on every move; reaches somebody only when the shop has it
  // configured, which the caller has already checked.
  var OUTBOUND = { webhook: 1, order_webhook: 1, telegram: 1, email: 1, republish_portal: 1 };

  for (var i = 0; i < moved.effects.length; i++) {
    var e = moved.effects[i];
    if (e.type === 'deduct_filament') {
      // ── WHAT THE JOB REALLY USED, WHERE ANYTHING KNOWS IT ───────────────
      //
      // `actualGrams` scales every part's claim to the figure on the record.
      // Absent — every job finished before a shop started recording them — the
      // estimate stands exactly as it always has.
      //
      // Read off the ORDER rather than passed in, so the Mac and Khayt spend
      // the same number from the same field. `promptActuals` writes it before
      // the effects run, and so does `applyMove`; a deduction that read it
      // from an argument would be a second place for the two to disagree.
      //
      // MEASURED OR TYPED, both count. Whether a printer read the figure or
      // the shop did decides whether it is evidence about an ESTIMATE — which
      // is `Quoting`'s question — and not what left the shelf. What left the
      // shelf left it however the shop found out.
      var d = KhaytOrderDeduction.deductForOrder(order, {
        settings: settings, inventory: inventory, consumables: consumables,
        machines: machines, today: today,
        actualGrams: order.actualWeight
      });
      notices = notices.concat(d.notices);
      performed.push(e.type);
    } else if (e.type === 'deduct_packaging') {
      var p = KhaytOrderDeduction.deductPackaging(order, { consumables: consumables });
      notices = notices.concat(p.notices);
      performed.push(e.type);
    } else if (e.type === 'activity_log') {
      activity = e.text;
      performed.push(e.type);
    } else if (e.type === 'save') {
      performed.push(e.type);
    } else if (e.type === 'ensure_survey_token') {
      // The token is minted by the caller, which has a random source.
      performed.push(e.type);
    } else if (COSMETIC[e.type]) {
      cosmetic.push(e.type);
    } else if (OUTBOUND[e.type]) {
      outbound.push(e.type);
      // With their arguments, because two webhooks on one move differ only in
      // what they are called.
      if (e.type === 'webhook' || e.type === 'order_webhook') {
        webhookEffects.push({
          kind: e.type, event: e.event,
          newStatus: typeof e.newStatus === 'string' ? e.newStatus : null,
        });
      }
    } else {
      unhandled.push(e.type);
    }
  }

  return {
    ok: true, gate: gate, order: order, inventory: inventory, consumables: consumables,
    notices: notices, activity: activity,
    performed: performed, cosmetic: cosmetic, outbound: outbound, unhandled: unhandled,
    webhookEffects: webhookEffects
  };
})()
"""

/// The one expression that puts the three modules together.
///
/// `cost` is `KhaytKpiRows.orderCost` — the parts as costed and the stocked
/// share, not shipping (the P&L's cost of goods) — so both apps' dashboards
/// price a job the same way, and the same way the P&L does.
private let KPI_SCRIPT = """
(function () {
  // The rows ARE the book (the Shop hands its whole printLog): the dashboard's
  // outstanding nets a carry onto a job, as the desktop's does (#2981 read).
  var ctx = { settings: ARG2, clients: ARG1, orders: ARG0 };
  // The currencies the shop knows, as the P&L is handed them: a job whose
  // code is not among them is read in its customer's currency there, and was
  // read at face value here — so the goal tile and the month's revenue at the
  // top of the dashboard came to two figures for one month (Oct 2026 review).
  var known = (ARG8 && Object.keys(ARG8).length) ? ARG8 : null;
  var M = globalThis.KhaytOrderMoney;
  var b = globalThis.KhaytKpiRows.bounds(ARG3);
  return globalThis.KhaytKpiRows.kpiRows({
    orders: ARG0, from: b[0], to: b[1],
    // So the rows come back with revenue NET OF TAX — the module resolves the
    // profile from these settings and decides, rather than this host netting it
    // its own way and drifting from the renderer.
    settings: ARG2,
    money: function (o) {
      return {
        revenue: M.orderNetRevenueBase(o, ctx, known),
        // The shared rule (`KhaytKpiRows.orderCost`), the one Khayt's
        // dashboard is to use too. This summed `unitCost × qty` — which only
        // a line priced from a product carries — and left shipping out, so a
        // costed job cost nothing here and the margin disagreed with Khayt's.
        // `consumables`: the shelf a part's magnets are priced from. Without
        // it this host priced them at the cost written on the line while the
        // desktop, which has the shelf as a global, priced them at today's.
        cost: globalThis.KhaytKpiRows.orderCost(o,
          { settings: ARG2, inventory: ARG6 || [], clients: ARG1, consumables: ARG7 || [],
            known: known || undefined, orders: ARG0 }),
        outstanding: M.orderOwedBase(o, ctx, known)
      };
    },
    // Resolved from `clientId` through the content-language rule, exactly as
    // `renderer/analytics.js` does it. This used to read `o.client`, a
    // free-text field a job may carry INSTEAD of a link, which grouped a shop's
    // customers by whatever was typed and in whichever language it was typed
    // in.
    //
    // Nothing on screen shows it yet: `Kpis` decodes the ten figures and drops
    // `topClients`, and the shop's real top-customer list comes from
    // `topLists` below, which rolls up by `clientId` inside the module. This is
    // corrected rather than left wrong so that surfacing the list later is a
    // decoding change and not a silent one — the trap is a field that looks
    // populated and is not.
    clientName: function (o) {
      if (!o.clientId) return "";
      var c = null;
      for (var i = 0; i < ARG1.length; i++) {
        if (ARG1[i] && ARG1[i].id === o.clientId) { c = ARG1[i]; break; }
      }
      if (!c) return "";
      return globalThis.KhaytContentLanguages.read(c, 'name', ARG5, ARG2) || "";
    },
    unassigned: ARG4
  });
})()
"""

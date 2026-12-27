# Khayt — competitive landscape and roadmap (July 2026)

**Status: mostly delivered.** Written 2026-07 as a proposal after reading 13
products Turki collected, plus PrintStash from the earlier review. Section 3 is
no longer a plan — **R1 through R6 shipped in `v3.6.0-beta.1`** on 2026-07-31.
R7 is the only item still open, and it is blocked on hardware, not on code.

Kept as written rather than rewritten into a changelog: the reasoning that
picked these six is worth more than the list, and §5 records what would have
made it wrong. Each item below now says what it became.

Companion to [KHAYT-3.0-ROADMAP.md](./KHAYT-3.0-ROADMAP.md), which remains the
platform north-star. That document answers *"where does Khayt run"*. This one
answers *"what does Khayt do that the field does not"*.

---

## 0. What was actually read

Facts below come from each product's own pages, read July 2026. Three could not
be read and are marked — they are **not** guessed at.

| Product | Category | Model | Read? |
|---|---|---|---|
| [FoxTrack](https://foxtrack.studio/) | **Shop management** — orders, inventory, invoicing, CRM, printer logs | Free / $9 / $29 per month | ✅ |
| [CalcMyPrint](https://calcmyprint.com/) | "3D Printing Business Management Platform" | unknown | ⚠️ JS-only; tagline is all that could be read |
| [Printago](https://printago.io/) | **Print-farm automation** — routing, cloud slicing, Shopify/Etsy | Freemium, unlimited printers | ✅ |
| [Quote3D](https://quote3d.com/) | **Instant-quote widget** for service bureaus | API + embed widget | ✅ |
| [3D Print Price Calculator](https://3dprintpricecalculator.com/) | File → price, very deep cost model | Free web tool | ✅ |
| [3D Price Lab](https://3dpricelab.pamelesxi.gr/) | File → price, 90+ printers, 80+ filaments, in-browser | Free alpha, Pro planned | ✅ |
| [MeshVault](https://www.meshvault.app/) | **Model library** + browser capture from Printables/Thingiverse | $19.99 one-time | ✅ |
| [Meshory](https://meshory.com/) | **Model library**, local-first, 40k models tested | $34.99 one-time | ✅ |
| [PrintStash](https://github.com/xiao-villamor/PrintStash) | Self-hosted asset manager + Moonraker | AGPL, self-host | ✅ |
| [MeshTune](https://meshtune.com/) | Mesh repair/analysis, WASM, nothing uploaded | Free | ✅ |
| [STLMaid](https://www.chapterfour.de/stlmaid/index.html) | Meshmixer replacement — cut, repair, connectors | Paid, 7-day trial | ✅ |
| [Obloid](https://obloid.app/tools/stl-splitter) | Browser tools — splitter, converters, AI generate | Freemium | ✅ |
| [Layova](https://layova.ca/) | unknown | unknown | ❌ 403 |
| RIGHTPrint | unknown | unknown | ❌ not findable |

### The field sorts into four buckets, and Khayt sits in only one

1. **Shop management** — FoxTrack, CalcMyPrint. *Khayt's actual competitors.*
2. **Pricing calculators** — 3DPPC, 3D Price Lab, Quote3D.
3. **Model libraries** — MeshVault, Meshory, PrintStash.
4. **Mesh tools** — MeshTune, STLMaid, Obloid.

Printago is its own thing: farm automation at 3–300 printers. Not Khayt's buyer.

---

## 1. The one finding that matters most

**Every pricing calculator in this list starts from a file. Khayt starts from
numbers the user must already know.**

Verified, not remembered: `lib/calculator-cost.js` takes `printWeight`,
`printTime`, `spoolCost` and `spoolWeight`, and hands a `baseCost` to
`pricing.quoteTotal`. The user supplies the two hardest numbers. 3D Price Lab,
3DPPC and Quote3D all take an STL/3MF/OBJ upload and derive weight and time
themselves — 3D Price Lab in-browser, against 90+ printer profiles and 80+
filaments.

So the insertion point is precise: produce `printWeight` and `printTime` from a
file, and the rest of the chain — cost, margin, tier, quote, order, invoice —
already exists and is already tested.

That is a real gap, and it is the *cheapest* one Khayt can close, because the
machinery is already in the repo and unrelated to it:

- `lib/mf-mesh.js` (402 lines) — parses 3MF into triangle arrays
- `lib/gcode-parse.js` — already reads slicer metadata
- `lib/mf-convert.js` (1,079 lines, 74 tests) — the converter
- `lib/pricing.js` — the cost engine, extracted this month, already pure

Nobody has to invent geometry code. The work is wiring what exists into the
quote, and being honest about the difference between a *sliced* estimate and a
*geometric* one.

**Khayt's unfair advantage here:** the calculators are anonymous one-shot web
tools. Khayt already knows this shop's filament prices, printers, electricity
rate, labour rate and margin — from `settings`. A file-derived estimate in Khayt
is priced with *the shop's own numbers*, and the resulting quote becomes an order,
an invoice and a ZATCA-compliant document. None of them can follow through.

---

## 2. Where Khayt is already ahead, and should stay

Worth naming, because a roadmap that only lists gaps distorts the picture.

- **Money that survives scrutiny** — ZATCA, credit notes netted out of revenue,
  voids and refunds subtracting properly. No calculator does invoicing at all;
  FoxTrack does PDFs, not tax compliance.
- **Nine languages, RTL-first.** The entire field above is English-only.
- **Local-first with opt-in E2E cloud** — Meshory and MeshVault are local-first
  but have no shop layer; FoxTrack and Printago are cloud-only.
- **Organisations** — one passphrase across branches, shipped this month. Nothing
  in this list does multi-branch.
- **A phone companion that works over LAN** with no account.

---

## 3. Roadmap

Ordered by *value per unit of risk*, not by size. Each item says what already
exists, so none of them starts from zero.

### Now — closes the clearest gap  ·  **both shipped**

**R1. File → estimate → quote.** — **shipped [#531], v3.6.0-beta.1**

Drop an STL/3MF/OBJ on the calculator; Khayt
derives volume and bounding box, applies the shop's own filament density, waste
and margin, and produces the quote it already produces.
*Exists:* `mf-mesh.js`, `pricing.js`, the whole settings model.
*Risk:* a geometric estimate is not a sliced estimate. It must be labelled as an
estimate and never presented as slicer truth — the same discipline as the
currency work: no number that looks more certain than it is.
*Wedge:* for 3MF from Orca/Bambu/Prusa, `gcode-parse.js` can read the slicer's
*actual* time and filament, which is exact. Do that first — it is strictly better
and less work than estimating.

**R2. Browse the Bed Ready library properly.** — **shipped [#530], v3.6.0-beta.1**

The panel today is a 560px modal
with a list and "download all" — no search, no filter, no preview, no thumbnails.
Meshory and MeshVault show what this should be.
*Exists:* the whole data path — `lib/makerrun-library.js`, seven IPC channels
including `bedreadyImportToLib(item, vaultId)`, cover fetching, SSRF-guarded
downloads. Only the browsing surface is missing.
*This is the highest ratio of value to new code in the entire document.*

### Next — differentiates rather than catches up  ·  **all three shipped**

**R3. Measured cost, not estimated cost.** — **shipped [#533], v3.6.0-beta.1**

PrintStash pulls *actual* grams and
duration from Moonraker on completion. Khayt logs waste and estimates cost, but
never learns what a job really cost. For a shop, estimate-versus-actual is the
margin question — and Khayt is the only product here that could put both numbers
on the same invoice.
*Exists:* printer polling, `wasteLog`, the full cost engine.

**R4. Settings that worked, remembered.** — **shipped [#534], v3.6.0-beta.1**

PrintStash keeps G-code revisions per
model with `known_good` / `needs_test` / `failed`, one recommended at a time.
Khayt has `printFiles` and reprints but no memory of *which settings succeeded*.
A shop reprinting a part six months later is guessing today.

**R5. Customer uploads a file and gets a price.** — **shipped [#532], v3.6.0-beta.1**

Quote3D's whole business.
Khayt already has `/api/intake` (a customer request form), `/api/quote`, a
storefront catalog and a portal — the pipeline exists, but a customer cannot
attach a model and see a number.
*Depends on R1.* Do not start before it.

### Later — worth doing, not worth rushing

**R6. Model library as a first-class surface.** — **shipped narrowly [#535], v3.6.0-beta.1**

~~Extend R2 beyond Bed Ready:
thumbnails, tags, collections, dedup by content hash, 3D preview.~~ Meshory
charges $34.99 for exactly this. It is a real product on its own — which is the
warning: it is also a *different* product, and Khayt's buyer is a shop, not a
hoarder.

*Done, narrowly, and here is what the list turned out to be worth:* four of the
five already shipped. `renderer/printfiles.js` had thumbnails (embedded and
rendered), tags with filtering, folders as collections, and a 3D preview. Only
**dedup by content hash** was missing — and it is the one item on that list that
serves a shop rather than a hoarder, because it is what connects a repeat
customer's file to the known-good setup (R4) and the measured cost (R3) already
recorded against it.

Built: `lib/model-identity.js`, hashing on import in the main process, an
import-time warning, and a card badge. Two kinds of match, kept apart on
purpose — identical bytes is a certainty, identical geometry is a hint and is
worded as one. Not built: the rest of the Meshory surface. That warning above
was right.

**R7. SDCP resin printers.** — **OPEN: hardware only**
Protocol layer built and tested ([#529]). The socket layer followed on
2026-08-24: a WebSocket client with the socket injected — so opening late,
answering out of order, answering for another machine, saying nothing, and
hanging up mid-handshake are all reachable from tests rather than only from a
printer — plus UDP discovery, the poll branch, and the connection type in the
machine dialog. Discovery matters more here than it looks: SDCP addresses a
printer by a mainboard id that is printed nowhere on the machine, so without a
scan a shop cannot configure one at all.

*Still the only item on this roadmap that is not done, and now blocked on
hardware alone.* What is unproven is exactly one step — whether a real mainboard
answers the `M99999` broadcast and accepts the request frame. The broadcast was
run against a live LAN with no Elegoo on it and behaved: bound, retransmitted
three times, timed out cleanly, found nothing.

[#529]: https://github.com/KhaytApp/Khayt/pull/529

### What shipped beyond the list

Two things came out of building R1–R6 that were not in this document:

- **The order → print-file link** ([#536]). Joins a finished job to the file and
  setup that produced it, so a measured cost (R3) and a known-good setup (R4)
  attach to the model (R6) rather than floating free. Without it the three are
  separate records that happen to be true at the same time.
- **The estimator's constants stopped being guesses** ([#537]). `density ×
  throughput` is grams per hour, which is directly measurable, so
  `estimate-calibration.js` learns it from finished jobs. The old default was
  optimistic by roughly 3× against real ones.

R1's stated wedge — read the slicer's *actual* figures from a 3MF before falling
back to geometry — turned out to expose two bugs that had never worked at all: a
3MF is a ZIP, so reading it as text found nothing, and Bambu/Orca print times
were parsed by a regex that never matched. Both are fixed.

[#530]: https://github.com/KhaytApp/Khayt/pull/530
[#531]: https://github.com/KhaytApp/Khayt/pull/531
[#532]: https://github.com/KhaytApp/Khayt/pull/532
[#533]: https://github.com/KhaytApp/Khayt/pull/533
[#534]: https://github.com/KhaytApp/Khayt/pull/534
[#535]: https://github.com/KhaytApp/Khayt/pull/535
[#536]: https://github.com/KhaytApp/Khayt/pull/536
[#537]: https://github.com/KhaytApp/Khayt/pull/537

### Deliberately not doing

- **Print-farm automation** (Printago). Different buyer, enormous surface.
- **Mesh repair / splitting** (MeshTune, STLMaid, Obloid). Real craft, adjacent
  business, and MeshTune gives it away free. Link out; do not build.
- **AI model generation** (Obloid). Not a shop-management problem.
- **Self-hosting, RBAC, S3, Postgres** (PrintStash). Khayt is a desktop app with
  an opt-in encrypted cloud. That was a decision, not an omission.

---

## 4. On pricing

FoxTrack is the only directly comparable product with public numbers:
**free / $9 / $29 per month.** The library tools are one-time: $19.99 and $34.99.
The calculators are free.

Two products found on 2026-07-31, after the above was written, move that anchor:
**Layers is free** for what it calls full access to core features — and what it
covers is the file→quote→order pipeline, i.e. R1 and R5. **3DPBOSS is one-time
$49/$99/$139.** So the file-to-quote pipeline is something a shop can already get
for nothing, while nobody found so far charges for — or offers — estimate versus
measured actual.

That is a data point about the *field's* anchor, not a recommendation. Khayt does
ZATCA invoicing and nine languages; comparing it to a $9 order tracker on price
alone would undersell it. Positioning is Turki's call — this document only
records what the field charges.

---

## 5. What would make this roadmap wrong

Stated so it can be checked rather than assumed:

- **If shops do not actually want file-based quoting**, R1 and R5 collapse. The
  evidence is that five products in this list are built on it — that is strong,
  but it is evidence about *the market for calculators*, not proof about Khayt's
  existing users. Worth asking a real shop before building R5.
- **If Bed Ready's library is small in practice**, R2's payoff shrinks to a nicer
  modal. Worth checking real library sizes first — one query.
- ~~**Layova and RIGHTPrint are unread.** Either could invalidate a section here.~~
  **Checked 2026-07-31 — and the list itself was the problem.** Neither can be
  read: `layova.ca` returns 403 to any fetch and has no search presence, and
  nothing surfaces under "RIGHTPrint" at all. Two of the thirteen entries are
  therefore unverifiable, which is worth knowing about a list that was used to
  justify a quarter of work.

  Searching for them turned up two directly comparable products that were **not
  in the review**, which is the more useful finding:

  - **[Layers](https://layers.app/)** — customer uploads a model and gets an
    automatic price, plus invoicing, inventory, CRM and multi-currency. That is
    R1 and R5 as a whole product, and it has a **free tier billed as full access
    to core features**. The closest thing to Khayt found so far.
  - **[3DPBOSS](https://3dpboss.com/)** — CRM, production scheduling, inventory
    and margin analytics, one-time $49/$99/$139, built on Notion. No customer
    upload. States plainly that it "does not connect to printers directly".

  **The central claim survives contact with both.** Neither reads actual
  filament or duration from a printer, and neither reports estimate versus
  actual — 3DPBOSS requires that data to be typed in by hand. So R3, and the
  order→file link that makes it answerable per setup, remain the differentiator
  the document said they were. What changes is the pricing read: Layers gives
  away the file-to-quote pipeline, so R1 and R5 are table stakes to *have*, not
  something to charge for.

  *Caveat on all of the above:* these are vendor marketing pages read once, not
  hands-on evaluations. They are enough to place a product, not to trust a
  feature matrix.

---

## 6. Second reading — September 2026

Twenty products Turki collected on 2026-09-12, mostly print-farm tools rather
than the calculators and libraries of §0. Four were read properly; the rest
repeat their categories. **Every claim about Khayt below was checked against the
code, not assumed** — two apparent gaps turned out not to be.

| Product | Category | Model | Read? |
|---|---|---|---|
| [SimplyPrint](https://simplyprint.io/print-farms) | **Fleet automation** — 130+ brands, AI failure detection, usage-based maintenance | SaaS, LAN-only mode available | ✅ |
| [Printago](https://printago.io) | **Farm automation + commerce** — Shopify/Etsy → queue, "Gutenbed" routing, cloud slicing | Freemium, unlimited printers | ✅ (also §0) |
| [Stimalo](https://stimalo.com) | **Shop management** — costing, quoting, orders, FIFO batches | Free / €5.99 mo | ✅ |
| [3D Filament Profiles](https://3dfilamentprofiles.com/) | **Community filament database** — ~24k filaments, 900+ providers | Free, community-edited | ✅ |
| OctoFarm, Repetier-Server, Prusa Connect, 3DPrinterOS, OctoPrint | Fleet control, one of them vendor-locked | mixed | category only |
| Printventory, 3dprintmanager.eu, PrintFarmManager, 3DQue, BuildBee, Printandgo, 3diwell, LutraCAD | Farm / inventory management | mixed | category only |

### The field splits, and the split is the finding

**Fleet-automation-first** (SimplyPrint, Printago, OctoFarm, Repetier,
3DPrinterOS): bulk start, smart routing, cloud slicing, lights-out production,
failure detection. SimplyPrint's and Printago's own pages mention **costing,
invoicing and tax nowhere at all**.

**Books-first** (Stimalo, FoxTrack, Layers from §5, Khayt): what a job cost,
what it earned, who owes what.

Khayt is in the second bucket and should stay there. The first bucket will
out-automate it indefinitely — SimplyPrint claims 130+ printer brands against
Khayt's seven protocols — and competing there is a race Khayt loses while
neglecting the ground it holds.

### Stimalo is the closest competitor yet found

Closer than Layers. Materials, energy, **depreciation**, labour and packaging in
the cost model; four pricing strategies; quote-to-delivery tracking; FIFO
material batches at purchase price; G-code/3MF import auto-filling weight and
time. €5.99/month, with a free tier billed as having no hidden limits.

### Three false alarms, and one difference worth acting on

- **NOT a gap — machine depreciation.** *First written here as a confirmed gap;
  it was not one, and the error is left visible because the way it was made is
  instructive.* `lib/calculator-cost.js` line 52 is
  `wearCost = printTime * part.wearRate` — an hourly machine-wear rate, which is
  depreciation. It defaults to 0.75/hour in `lib/print-rates.js`, is overridden
  per machine, and the Mac app already carries it. The grep that "confirmed" the
  gap looked for `depreciation|amorti|machineWear|machineCost` and the code says
  `wearRate`. **A search that finds nothing has not proved absence — it has
  proved the vocabulary did not match.**
- **A real but much smaller difference.** Khayt asks the shop for the hourly
  figure; a shop that does not know what its printer costs per hour types
  something. Deriving it — purchase price, expected life in hours, salvage —
  would be a better question to ask. That is a usability improvement, not a
  correctness gap, and it is R8 below.
- **NOT a gap — FIFO material batches.** Khayt costs material per spool at that
  spool's own purchase price (`cost / weight * 1000`, see
  `lib/material-cost.js`). Each spool *is* its batch, which is more precise than
  pooling, not less.
- **NOT a gap — e-commerce.** `lib/integrations-registry.js` already carries
  Shopify, Etsy, WooCommerce, Salla, Zid and Medusa.

### The one genuinely new idea

**A community filament database.** ~24,000 filaments from 900+ providers, with
nozzle and plate temperatures, pressure-advance K-values and **HueForge
transmission distances**. Two separate uses: adding a spool becomes a lookup
rather than typing, and the TD data feeds the HueForge work directly. Nothing
else read this round was an idea Khayt did not already have.

### What none of them touch

ZATCA Phase 1 and 2, VAT, Arabic and RTL throughout, Salla and Zid, SAR. §2 said
this and it still holds — but it is worth restating that this is not a feature
list, it is a category the entire field above would have to enter deliberately.
Everything in this section is worth learning from; none of it is worth chasing
at the expense of that.

### Roadmap from this reading

**R8 — derive the wear rate instead of asking for it.** Khayt already costs
machine wear per print hour and has since long before this reading. What it asks
for is the hourly figure itself, which a shop has to work out. Asking instead
for purchase price, expected life and salvage — and computing the rate — is the
same arithmetic moved to the side that has the numbers. Small, and not urgent:
nothing is currently wrong.

**R9 — filament lookup instead of filament typing.** Populate a spool from the
community database. Wants a decision first on whether Khayt queries it live,
ships a snapshot, or contributes back.

**R10 — decide the automation line, in writing.** *(Written 2026-11-04: [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md).)* Khayt now finds printers,
controls them and proposes dispatch. It is not going to do cloud slicing or
lights-out production. Saying where the line falls stops it being redecided one
feature at a time. *(A first draft is in the 2026-10-26 reading; the current text is the
separate file.)*

*Caveat, as §5: vendor marketing pages read once, not hands-on evaluations.
Enough to place a product, not to trust a feature matrix.*

## 7. Third reading — October 2026

On 2026-10-10 every product in §0 and §6 was read again, and the field was searched for
anything new since September. The method is unchanged:

- facts come only from each product's own pages;
- anything that could not be read is marked as unread;
- every claim about Khayt was checked against the code in `lib/`, `renderer/`,
  `mac/KhaytCore/Sources` and `ios/`.

**Ten** apparent gaps turned out not to be gaps. One of them nearly got through for the
same reason §6's did. The verifying grep ran under zsh, which does not word-split
`$S`, so every search for a "missing" feature came back empty. That included searches
for features that exist, such as `wearRate`. A search that finds nothing has still not
proved absence. This time the shell, not the vocabulary, was why it found nothing.

### What changed among products already on the list

| Product | Change since July / September | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/pricing) | **Prices rose about 33%.** Pro went from $9 to **$12/mo**, and Farm from $29 to **$39/mo**. The site now lists tax label and number on invoices ("GST, VAT or sales tax"), any currency, a **bring-your-own-key AI assistant**, and an open-source printer bridge. Its [roadmap](https://foxtrack.studio/roadmap) shows as done: multi-language invoices, Spoolman, API, emailing invoices, and Shopify/Etsy/Woo (in beta). Under consideration: RFID/NFC filament tracking. Mobile is a PWA only. | ✅ |
| [CalcMyPrint](https://www.calcmyprint.com/) | **Read for the first time** (§0 had only its tagline), from its JS bundle. It is a costing and catalogue tool: depreciation, wattage, failure rate, a labour library, a "recipe builder", G-code import, and stock by weight. **No invoicing, tax, portal, app or languages.** Price is €0 / €4.99 / €9.99 per month, still in beta. | ⚠️ JS bundle, not the rendered page |
| [Layers](https://layers.app/plans) | Paid prices are now confirmed: **$49 and $149 per month**, and the free tier allows 5 orders a month. Its UI has 11 languages, **including Arabic and Farsi**. [v1.13.1](https://layers.app/blog/layers-v1-13-1-release-note-more-control-better-workflows-easier-integrations) added an OpenAPI with orders and customers, Excel export, RFQs for CNC and moulding, and shareable part and order URLs. | ✅ (/pricing renders only in JS; /plans was read) |
| [3DPBOSS](https://3dpboss.com/) | No visible change. /pricing returns 404, and prices are still on the home page. | ✅ |
| [Printago](https://printago.io/changelog) | Shipping almost every week. Since September it has added Farm Reports including **Profit**, plus eBay, WooCommerce, **ShipStation** (Walmart/Amazon/BigCommerce), TikTok Shop, Wix and OneDrive. It also offers [**AI Agents**](https://printago.io/features/ai-agents): a CLI plus a **Claude Code skill**. Its [roadmap](https://printago.io/roadmap) lists **Part Estimation** ("so you can quote") as Up Next and a **Quote Portal** as Exploring. It still has nothing on invoicing or tax. | ✅ (docs.printago.io is an empty shell) |
| [SimplyPrint](https://simplyprint.io/blog/simplyprint-client-flashforge-dremel-prusa-klipper/) | **"The Shop"** is a closed pilot. An order comes in, becomes work in the queue, and goes on to packing. The wider release was due "in the next couple of weeks" from 23/09. It also has 15 UI languages, **none of them Arabic**. Still no costing, invoicing or tax. | ⚠️ changelog returned 403 |
| [Stimalo](https://stimalo.com/pricing) | v2.0.0, made by one person in Italy. It is **free for everyone until 31 Dec 2026**. It now has a [find-a-maker marketplace](https://stimalo.com/trova-maker) in Italy (230 makers), and its Italian page lists **AI that scans supplier invoices**. It still issues **no customer invoices**, and it is in IT/EN only. | ✅ (it has no public changelog) |
| [3D Filament Profiles](https://3dfilamentprofiles.com/) | It has grown from about 24k to **34,506 filaments**, with 5,460 TD values. | ✅ through a browser (direct fetches got 429) |
| [3D Print Manager](https://3dprintmanager.eu/) | **Read for the first time** (§6 listed it as category only). Of everything on the list, it is the **closest books-first match**. A LAN agent records actual usage from Bambu AMS, Prusa and Klipper. It costs each print with the real spool price and electricity, turns webshop orders into work orders, reserves filament, and issues **quotes and invoices through Minimax**, or a PDF with an EU payment QR code. Price is €0 / €3.99 / €19.99 / €39.99 per month. It is in HR/EN/DE, on web, Windows and Android. | ✅ |
| [MeshVault](https://www.meshvault.app/) | **It is now free** (it was $19.99), and an Android app and an iOS TestFlight build have appeared. | ✅ |
| [Meshory](https://meshory.com/) | The price goes from $34.99 to **$39.99 on 28 Oct**. It added "AI-powered visual search". | ✅ |
| [PrintStash](https://github.com/xiao-villamor/PrintStash) | v0.13.0. Support for Bambu LAN, PrusaLink, OctoPrint and Elegoo is now in beta. | ✅ |
| [Layova](https://layova.ca/) | **No longer 403** (it was in July). It is a production scheduler: import a 3MF, plan across printers by due date, and warn when a deadline is at risk. No public price. | ⚠️ JS bundle only |
| [Bambu Farm Manager](https://wiki.bambulab.com/en/software/bambu-farm-release-notes/3-0-0) | v3.0.0 adds "Start All" auto-matching by filament and colour, printer groups, and RTSPS video. **No cost, order or customer features.** | ⚠️ wiki read; bambulab.com returned 403 |
| [Print Farm Manager](https://printfarmmanager.com/) | $29 one-time and local. It reports profit per hour and "blocked revenue" from filament risk. No invoicing. | ✅ |
| Quote3D, 3D Price Lab, MeshTune, STLMaid, Obloid, OctoPrint, Repetier, 3DQue | No change that matters to Khayt. Quote3D now has API v2; OctoPrint 2.0 is at rc6. | ✅ |
| [OctoFarm](https://github.com/OctoFarm/OctoFarm) | **Dead.** The last release was in 2022, and octofarm.net now redirects to ad domains. | ✅ |
| Prusa Connect, 3DPrinterOS | Prusa Connect now advertises a "farm mode". Neither has cost, order or invoice features. Prusa's paid tiers could not be read: that pricing page renders only in JS. | ⚠️ partial |
| BuildBee, Print&Go, 3DiWell Farm Manager, Bambu Handy | — | ❌ JS-only, login wall or 403 |
| RIGHTPrint | Still nothing anywhere under that name. | ❌ not findable |

### New since September

| Product | Category | Model | Read? |
|---|---|---|---|
| [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) ([site](https://foggyapps.com/printmate/)) | **Native Apple shop app.** Runs on iPhone, iPad, **Mac** and visionOS, with **25 languages including Arabic** and a **VAT % field**. Its 2026.08.01 release replaced Sales with Orders, quotes, invoices and delivery tracking. 2026.09.01 added **Bambu Lab integration that pre-fills jobs from printer history**, multiple printers, and monthly expenses. | Freemium (5 of each). Subscriptions from $0.99/wk up to about $39.99 lifetime | ✅ App Store page |
| [Printforge CRM](https://crm.printforge.com.au) | **Books-first, web.** STL/G-code cost breakdown, numbered PDF quotes, a **"Claude-powered" AI quote assistant**, a kanban, a Gantt calendar, and **GST/ABN tax invoices** with Stripe. Shareable customer upload links that can be revoked. Timesheets, shipments, Xero, Shopify, Etsy and Home Assistant. Built-in design generators (cookie cutter, stamp, mould). English only. | AUD 0 / 4 / 9 / 18 / 39 per month | ✅ |
| [CalcuMake](https://github.com/cmbaldwin/calcumake) | Books-first, open source (MIT, Rails). Pricing calculator, jobs, invoicing, clients and filament stock. 7 languages **including Arabic**. No tax calculation. | Free, or ¥150 / ¥1,500 per month | ⚠️ README and [Product Hunt](https://www.producthunt.com/products/calcumake); calcumake.com did not load |
| [FilaOps](https://github.com/Blb3D/filaops) | **Self-hosted "Print Farm ERP"** under BSL 1.1. Quotes, sales orders, invoices, payment terms and credit limits, multi-level BOM, MRP and purchasing, **double-entry GL and trial balance**, RBAC and 432 endpoints. | Free self-host; a "PRO" edition has been announced | ✅ |
| [MakerQuote.IO](https://makerquote.digico.com.mt/features) | Quote to invoice in one click, **"VAT-ready" invoices**, stock that deducts itself, shareable quote links, and **AI pricing "based on market rates"**. | Free, or €7.99/mo | ✅ |
| [3DPCC](https://3dpcc.com) | Costing, inventory, catalogue with SKUs, orders, stock reservation, quotes. Web plus an iOS app. No tax. | Free, or $12.50/mo | ✅ |
| [PrintPulse](https://print-pulse.app), [Prinate](https://prinate.app) | Quote, BOM and margin tools. Prinate also has quotes and invoices. Web only, no tax. | €0–19/mo; $0–5.99/mo | ✅ |
| [3dPrintOps](https://apps.apple.com/us/app/3dprintops/id6793183174), [3D Print Cost](https://apps.apple.com/app/id6758351451), [Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) | Native Apple cost apps. 3dPrintOps runs on iPhone, iPad, Mac, **Watch** and Vision. The Spool app **imports history and spools from Bambu's cloud** and calculates drying cost and equipment ROI. | $1.99–$9.99, or a subscription | ✅ App Store pages (two of the release dates look wrong) |
| [Daedalus](https://pkg.go.dev/github.com/philjestin/daedalus) | Open-source desktop app (Wails). Orders from Etsy and Squarespace, printer control, **expense receipt OCR**, and profit per hour. No invoicing. | MIT | ✅ |
| [Bambuddy](https://github.com/Person2099/bambuddy), PrintOps | Self-hosted Bambu control. PrintOps is a fork of Bambuddy with costing and quotes. | AGPL | ⚠️ Bambuddy read through a third-party article |
| Spool: Filament Tracker, SpoolPainter, FilaMan | Spool trackers with Bambu auto-logging or NFC. | — | ⚠️ store listings only |

**No 3D-print shop software aimed at Arabic speakers or at Saudi Arabia was found.** The
only ZATCA-compliant tools that turned up are general accounting packages: Zoho Books,
Qoyod and Wafeq. Reddit threads from 2026 could not be reached through search.

**Meshmill: no 3D-printing product by that name exists.** These were checked:

- [jes/meshmill](https://github.com/jes/meshmill) is CNC CAM software from 2022.
- [make-your-own-world/MeshMill](https://github.com/make-your-own-world/MeshMill) is a
  GPL Windows tool for reducing scan meshes on a CUDA GPU. Its repo was **created on
  2026-10-04**, which makes it the likeliest thing the user saw. It prepares meshes "for
  downstream manufacturing tools", so it sits in the mesh-tools bucket, not with
  shop software.
- meshmill.com is a 2024 GoDaddy page about metaverse content, and meshmill.xyz
  redirects to it.
- meshmill .io, .app, .ai, .co, .net and .dev have no DNS record.
- The App Store has no app by that name in either spelling.
- GitHub search finds 6 repos with that name. None of them is about printing.

### The finding: Arabic stopped being unique, and ZATCA did not

§2 and §6 both counted Arabic and RTL as ground nobody else held. That is no longer true:

- **Layers** has Arabic in its UI.
- **PrintMate** has Arabic, on the Mac and the iPhone, with a VAT field.
- **CalcuMake** has Arabic in its UI.

What is still unique is **tax-compliant invoicing**: ZATCA Phase 1 and 2, VAT net of
revenue, and credit notes. FoxTrack prints a tax label, MakerQuote calls itself
"VAT-ready", Printforge issues GST tax invoices, and 3D Print Manager hands invoicing to
Minimax. None of them does Saudi e-invoicing. A **native Mac app** is no longer unique
either: PrintMate, 3dPrintOps and 3D Print Cost all run on the Mac. Khayt's distinct
combination is now **native Apple app + local-first + ZATCA + printer actuals**. The
copy on the website should lead with that. "We speak Arabic" is now one feature among
several.

The other movement is that **the automation bucket is moving towards books**, as §6
predicted. Printago now has a Profit report, and Part Estimation and a Quote Portal are
on its roadmap. SimplyPrint is building an order-to-queue Shop. Neither has invoicing or
tax yet, and both would have to choose to build it.

### Ten false alarms

Each item below looked like a gap on a competitor's page, and the code shows Khayt
already has it.

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| RFID/NFC spool tags | FoxTrack (under consideration), FilaMan | `ios/KhaytCompanion/NFC/NFCReader.swift` and `NFCEncoder.swift`, `WriteNFCTagSheet.swift`; on the desktop, a hex-dump import in `renderer/inventory.js` |
| AI with your own key | FoxTrack, Printforge | `lib/ai-providers.js` supports Anthropic, OpenAI, Gemini and Ollama. `lib/ai-tools.js` has `quote_extract`, `suggest_price`, `draft_customer_message` and `answer_shop_question` |
| AI pricing | MakerQuote ("market rates") | `lib/ai-price.js` suggests prices from the shop's **own** completed jobs, which is a better basis than "market rates" |
| Multi-language invoices | FoxTrack | `lib/invoice-language.js` |
| Reserving filament for orders | 3D Print Manager, 3DPCC | `committedByItem` in `lib/reorder.js`, and the reserved grams in `renderer/inventory.js` |
| Credit limits | FilaOps | `creditLimit` in `renderer/clients.js`, plus `lib/payment-plan.js` |
| Profit and failure reports | Printago Farm Reports | `lib/pnl-report.js`, `machine-pl.js`, `failed-print-cost.js`, `failure-rate.js` |
| Part Estimation and a Quote Portal | Printago (roadmap) | Shipped in July as R1 and R5 (`lib/public-quote.js`, plus Cloud `mobile/intake.html` and `portal.html`) |
| Recipe/BOM products and platform fees | CalcMyPrint, 3DPPC | `lib/assembly.js`, `print-kits.js`, components in the job margin (#1752), and `lib/platform-fees.js`, which includes eBay |
| Xero/QuickBooks and Home Assistant | Printforge, 3D Print Manager | `lib/accounting-export.js` covers QuickBooks, Xero and Zoho **as file exports, not a live sync**. `lib/smart-plug.js` talks to Home Assistant |

R8 (derived wear rate, `lib/depreciation.js`, #1659) and R9 (the filament catalogue,
`lib/filament-catalog.js`, #1194 and #1747) both shipped after §6 was written. R10, the
written automation line, is **still unwritten**. No document in `docs/` states it.

### Real gaps, verified

- **Bambu jobs have no actual figures.** In `lib/printer-actuals.js`, the `bambu`
  branch says "nothing is claimed here — the shop types these". PrintMate (pre-fill from
  printer history), the Spool app (Bambu cloud import) and 3D Print Manager (AMS usage)
  all fill them in. This is the one place where R3's differentiator does not reach the
  most common printer brand.
  *(Partly closed, Nov 2026: a job Khayt sends now carries the plate's **sliced** grams
  from `slice_info.config` (`lib/bambu-sliced.js`), and its time is how long Khayt
  watched it print (`printer-poll-cache` job clock). A job started elsewhere still
  needs an FTPS RETR. Not yet verified on a real Bambu.)*
- **Scanning a supplier receipt.** Stimalo (AI invoice scanning) and Daedalus (receipt
  OCR) both read supplier documents. In Khayt, `lib/expense-book.js` stores a
  `receiptPath` and the receipt's VAT, but someone has to type it. iOS OCR exists only
  for filament labels (`LabelPhotoOCR.swift`, `FilamentLabelParser.swift`).
  `lib/zatca-qr.js` can *build* the TLV QR code but cannot *read* one.
- **An agent interface to the books.** Printago ships a CLI and a Claude Code skill.
  `KhaytMcp` exists (`mac/KhaytCore/Sources/KhaytMcp/`), but its tools cover only the
  **library**: `search_models`, `get_model` and `library_summary`. There are no tools
  for orders, receivables, stock or the P&L. *(Ranked idea 3 adds them, read-only:
  `open_orders`, `receivables`, `stock_runway`, `profit_and_loss` and `quote_draft`.
  See `mac/README.md`.)*
- **No Saudi accounting export targets.** `accounting-export.js` exports to generic,
  QuickBooks, Xero and Zoho formats. It has nothing for Qoyod, Wafeq or Daftra. Their
  import formats were **not read** this round.
- Smaller items, all real and all low value: an Apple Watch app (3dPrintOps), a count
  of every consumable in one pass (FilaOps), a double-entry ledger (FilaOps), design
  generators (Printforge), and a customer marketplace (Stimalo, Printforge).

### Ranked ideas

The buyer is a small Saudi shop with 2 printers, working in Arabic and English.

1. **Scan the ZATCA QR on a supplier's receipt to file the expense.** Every Saudi
   simplified tax invoice carries a TLV QR code with five fields: tag 1 seller, tag 2
   VAT number, tag 3 timestamp, tag 4 total, and tag 5 VAT. That makes it an exact read,
   with no OCR or AI guesswork, of the one figure a VAT-registered shop has to claim
   back as input tax.
   - *Why:* competitors use AI scanning to get this approximately. Khayt can get it
     exactly, and only in the one market where nobody else is looking.
   - *Exists:* the encoder in `lib/zatca-qr.js`, the barcode scanner on iOS
     (`BarcodeScannerView.swift`), and the expense book's receipt-VAT field.
   - *Effort:* small to medium. A pure `decodeTLV` in lib, plus a scan button on
     iOS and Mac.
   - *Lanes:* lib, then iOS first, then Mac.
2. **Real figures for Bambu jobs.** Take the per-plate sliced grams from the 3MF the
   printer actually ran. When Khayt itself sent the job, it already holds that file
   locally, because `lib/bambu-ftp.js` uploads it. For a job started elsewhere, the
   FTPS client would need a RETR added: today it can only STOR. Take duration from the
   MQTT start and finish timestamps rather than from remaining ÷ percent.
   - The result must be labelled "sliced figure for the plate printed", not
     "measured". That is the same discipline as R1.
   - *Why:* it is the most common printer brand in the market, and three competitors
     fill these figures already.
   - *Effort:* medium. *Lanes:* lib, then Mac, then Electron.
   - **Blocked on hardware:** the only printer on the bench is the U1, so this cannot be
     verified without a Bambu.
3. **Books tools in `KhaytMcp`, read-only.** Add tools for open orders, receivables and
   overdue payments, stock runway, a P&L for a period, and a quote draft.
   - *Why:* Printago and Printforge show that "ask an agent about my shop" is now
     something products ship. Khayt already has the server and the pure lib rules.
   - *Keep it read-only* so the store's write chain is never bypassed.
   - *Effort:* small to medium. *Lane:* Mac.
4. **Reposition on the website.** Change the copy from "Arabic" to "**ZATCA invoicing +
   native Mac/iPhone + local-first + measured cost**". Add a row comparing Khayt with
   FoxTrack's new $12/$39 prices and PrintMate.
   - *Why:* the Arabic claim can now be matched by three products; the ZATCA claim
     cannot.
   - *Effort:* tiny. *Lane:* the khaytapp.com website.
5. **Export formats for Qoyod, Wafeq and Daftra** in `accounting-export.js`. This is
   only worth doing after their import formats have been read. A Saudi shop's
   accountant is more likely to use one of these than Xero.
   - *Effort:* small, once the formats have been read. *Lanes:* lib, then both apps.
6. **Write R10.** SimplyPrint's Shop and Printago's Quote Portal are both moving into
   orders. The line Khayt will not cross (cloud slicing, lights-out production,
   marketplace connectors) should be on paper before the next feature argues it again.

### Deliberately not doing

- **A connector for every marketplace** (ShipStation, TikTok Shop, eBay, Walmart, as in
  Printago). A Saudi shop sells on Salla, Zid and WhatsApp, and Khayt already has those.
  Racing Printago's weekly connector releases means losing.
- **A maker marketplace** (Stimalo's find-a-maker, Printforge). It is a different
  business, two-sided, and needs liquidity Khayt does not have.
- **Design generators** (Printforge's cookie cutter, stamp and mould tools). Mesh tools,
  as in §3: link out rather than build.
- **A double-entry ledger** (FilaOps). Khayt exports to the shop's accountant; becoming
  the accountant's software is a different product.
- **Watch and visionOS apps** (3dPrintOps, PrintMate). Live Activities and Control Center
  already put a print on the wrist and the lock screen.
- **AI "market rate" pricing** (MakerQuote). A price taken from strangers' rates is a
  number the shop never agreed to. `ai-price.js` prices from the shop's own history on
  purpose.

### On pricing, briefly

The field's anchor moved upward:

- FoxTrack: $12 / $39.
- Layers: $49 / $149.
- 3D Print Manager: €3.99–€39.99.
- Printforge: AUD 4–39.

At the free end, MeshVault went free and Stimalo is free until the end of 2026. Native
Apple apps sell one-time for $2–$40. The pattern from §4 holds: plain order tracking is
cheap or free, and nobody charges for tax compliance because nobody else offers it.

*Caveat, as §5 and §6: these are vendor marketing pages read once, not hands-on
evaluations. They are enough to place a product, not to trust a feature matrix. The
App Store figures came through a summarising fetch.*

## Weekly reading — 2026-10-11

The last full reading (§7) was one day earlier, on 2026-10-10. This run **could not read any
product's own pages**: every direct fetch (printago.io, foxtrack.studio, layers.app,
stimalo.com) failed with a DNS error (`ENOTFOUND`) from this environment. Only web search
worked. So the products in §0, §6 and §7 are marked **❌ not re-read** this week, and nothing
about them is claimed. No prices, features or shutdowns are reported as changed.

### What search turned up

| Product | What search showed | Read? |
|---|---|---|
| [PrintTrack](https://hunted.space/product/printtrack) | Free business manager: orders, profit per print, filament cost, PDF invoices. Maker-posted listing. No tax or ZATCA mentioned. | ⚠️ listing snippet only |
| [SpoolDeck](https://appnavigator.io/app/spooldeck/) | Shopify app that turns store orders into print jobs and assigns them to printers. | ⚠️ listing snippet only |
| [Quot3d](https://www.indiehackers.com/post/building-quot3d-6-weeks-from-idea-to-working-product-3d-printing-quote-automation-4cc57160b9) | Quote automation for print shops. Planned tiers $0 / $29 / $79 per month. The post is from December 2025. | ⚠️ build-log post only |
| [PrintQuote](https://apps.shopify.com/3d-print-quote), [3D Print Quote Calculator](https://apps.shopify.com/3d-print-quote-calculator?locale=ja) | Shopify upload-a-file quote apps. | ⚠️ listing snippet only |
| [Craftybase](https://craftybase.com/3d-printing-inventory-software), [Inventora](https://www.inventora.com/3d-printing-inventory-software/) | General maker inventory and COGS tools with a 3D-printing page. They sync with Etsy and Shopify. | ⚠️ snippet only |
| Printago | Search result lists a Maintenance Tracker add-on and Maintenance Mode, P2S support and multi-store Etsy. The entries carry no dates, so none can be tied to this week. | ⚠️ snippet only |

All of these are the same categories as §7 (order-to-job, quote calculators, maker
inventory). None showed invoicing with tax.

### Saudi / Arabic

Search again found **no 3D-print shop software aimed at Saudi Arabia or Arabic speakers**.
ZATCA results were only general e-invoicing products (GoAgile, TallyPrime, Refrens). The
search could not reach any Reddit thread from r/3dprintingbusiness, r/PrintFarm or
r/3Dprinting.

### Verified gaps, false alarms, ranked ideas

No new feature claim about Khayt was made this week, so nothing needed checking against the
code. §7's gaps and ranked ideas stand unchanged. Nothing here changes their order.

### Next reading

Re-read the §0/§6/§7 products from an environment where the fetches resolve, and confirm
the Meshory price change on 28 Oct and the Stimalo free period ending 31 Dec.

*Caveat, as §5–§7: marketing pages and listing snippets, not hands-on evaluations.*

## Weekly reading — 2026-10-25

Nothing material changed, and again nothing could be confirmed from a product's own pages.
Direct fetches of printago.io, foxtrack.studio, stimalo.com and layers.app all failed with
`ENOTFOUND` from this environment, as on 2026-10-11. Only web search worked, so every
product in §0, §6 and §7 is **❌ not re-read** and no price, feature or shutdown is reported
as changed. The Meshory price rise (28 Oct) and the end of Stimalo's free period (31 Dec)
are still unconfirmed.

### What search showed

| Product | What search showed | Read? |
|---|---|---|
| [SimplyPrint](https://simplyprint.io/blog/whats-new-early-2026/) | Early-2026 post: rebuilt Filament Manager (storage locations, NFC tags) and queue additions. Not tied to a date this week. | ⚠️ search snippet only |
| [FoxTrack](https://www.producthunt.com/products/foxtrack/launches/foxtrack) | Product Hunt listing gives a launch date of 22 Apr 2026. Nothing newer found. | ⚠️ snippet only |
| [Printforge CRM](https://www.capterra.com/p/10037915/Printforge/) | Capterra listing repeats §7: STL/G-code costing, quotes, kanban, AI quote assistant, Xero and Shopify. No change visible. | ⚠️ snippet only |
| [AutoQuote3D](https://3dprinting.com/news/autoquote3d-launches-full-platform-to-streamline-3d-printing-quoting-and-order-management), printport, Printelize, DigiFabster | Service-bureau quoting and order platforms (upload a file, get a quote, manage orders). Printelize from €75/month. Undated, so not tied to this week. | ⚠️ snippet only |
| [MakerOS](https://www.tctmagazine.com/makeros-releases-first-version-of-cloud-business-management/) | Cloud business management for makers; the article is undated. | ⚠️ snippet only |

All are in categories §7 already covers (quote calculators, order-to-job, service-bureau
platforms). None showed tax-compliant invoicing, and none is aimed at Saudi Arabia. Reddit
threads were again unreachable through search.

### Verified gaps, false alarms, ranked ideas

No new claim about Khayt was made, so nothing was checked against the code. §7's gaps,
false alarms and ranked ideas stand unchanged.

### Next reading

From an environment where fetches resolve: re-read the §0/§6/§7 products, confirm Meshory's
28 Oct price and Stimalo's free period, and read AutoQuote3D and printport properly.

*Caveat, as §5–§7: search snippets and listings, not hands-on evaluations.*

## Added to the watch list — 2026-10-26

Turki asked about **Spoolara** (Oct 26). Read from search results and crowdfunding trackers;
spoolara.com returned only its title to a fetch, so treat these as ⚠️ snippets.

| Product | What it is | Price | Read? |
|---|---|---|---|
| [Spoolara](https://spoolara.com/) (FantasyDesigns) | Web "3D printing suite". **Library**: store working print files, one-click reprint, tick off parts as they are finished. **Builder**: assemble a project virtually before printing (their GridCube system), with live hardware quantities, filament and print time. Add-ons: Paint Studio (colour schemes), Texture Suite (surface detail), Armory (fit cosplay parts to a mannequin). Files local, on Spoolara Cloud, your own cloud or a NAS. Desktop app "coming soon". | Hobbyist $9.99/mo billed yearly; Maker tier more (5,000 files, unlimited workshops) | ⚠️ snippets ([Kicktraq](https://kicktraq.com/projects/fantasydesigns/spoolara/), [BackerKit](https://www.backerkit.com/projects/fantasydesigns/spoolara), [Tabletop Analytics](https://www.tabletopanalytics.com/project/spoolara-the-3d-printing-suite-55928)) |
| CableScape Builder (FantasyDesigns) | Per a backer note Turki shared: an online builder where each backer saves multiple projects, revisits different configurations, and exports builds; exported files download for local keeping, so designs do not depend on the cloud. | free for backers | ⚠️ quoted by Turki, not read |

Kickstarter 21 Jul – 21 Aug 2026; one tracker shows ~$150k from 848 backers on a $5k goal,
so there is demand, much of it from the creator's own audience. **Bucket: model library**
(with Meshory, MeshVault). No orders, customers, invoices, VAT or printer monitoring were
seen, so it does not compete with Khayt's books.

**Ideas taken (Turki, Oct 26: "adopt any good ideas"), each to be verified against the code first:**
1. **Parts checklist for multi-part prints**: which parts of a job or project are printed,
   a count per part.
2. **Builds**: pick models (or a catalogue product) with quantities and colours, save it as
   a named build, keep several configurations, and see total filament, time, cost, plates
   and hardware before printing. Export a build (Khayt's model bundle format) for keeping.
3. **Hardware / bill of materials** per model or product (screws, magnets, inserts), counted
   into a build. Check `consumables` on products and library records first.

Watch next: Spoolara's desktop app, and any shop or selling features.

## Weekly reading — 2026-10-26

This is the first run since §7 that could read products' own pages. It ran on Turki's Mac,
not in the cloud environment that got `ENOTFOUND` on 2026-10-11 and 2026-10-25. Pages were
read with WebFetch, which summarises through a small model, so each figure is what the page
reported. The three pages that contradicted §7 (Stimalo, MeshVault, Meshory) were fetched a
second time, and they matched. **Method addition:** a page that is JavaScript-only (WebFetch
gets only its title) is read in a headless Chrome running a throwaway profile, which never
touches the user's browser. That is how Watchtower's site was read. A page read this way is
marked "✅ own site, rendered". Every claim about Khayt below was checked against `lib/`,
`renderer/`, `mac/KhaytCore/Sources` and `ios/` on `origin/main` (`9cab627e`).

### The two open items

- **Meshory: confirmed, and not yet in effect.** The banner reads "New licenses go to
  $39.99 on Oct 28. $34.99 until then". It is still one-time, with a 14-day trial and a
  14-day money-back guarantee.
- **Stimalo: there is no free period to end any more.** The pricing page now says Free is
  "€0 forever" and Pro is €5.99/mo or €59.90/yr. No end date or launch offer appears
  anywhere on it.
  - Free quotes and orders can be edited for 60 days, then become a read-only archive.
  - Pro adds FIFO inventory, 3MF import, branded PDFs, shareable quote links and a
    marketplace profile.
  - **§7's "free for everyone until 31 Dec 2026" is replaced by a permanent free tier.**

### Products already on the list

| Product | Change since 2026-10-10 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/pricing) | **There is now a Free tier**: 1 printer, 10 spools, 5 products, and 10 orders / 3 quotes / 3 invoices a month. Pro ($12) and Farm ($39) are unchanged. Pro has repeating invoices and CloudSlicer3D/Etsy file import. Farm has a REST API, webhooks, a print planner, white labelling and 10 seats. Payments go through Polar.sh. On the [roadmap](https://foxtrack.studio/roadmap), white labelling and CloudSlicer3D are done, Print Planner is in progress, and RFID/NFC is still "considering". The page says nothing about tax, VAT or Arabic. | ✅ |
| [Printago](https://printago.io/changelog) | Seven entries since 10 Oct: TikTok Shop (8 Oct), Wix (9 Oct), **Filament Inventory and Spool Tracking that records each print's cost** (19 Oct), Shippo (20 Oct), dual-nozzle Bambu H2D/H2C/X2D (23 Oct), and **QR Workflows** (tags for printers, slots, colours and spools, 24 Oct). On the [roadmap](https://printago.io/roadmap), Part Estimation is still Up Next and the Quote Portal is still Exploring. **Still no invoicing or tax.** | ✅ |
| [SimplyPrint](https://simplyprint.io/blog/3d-print-farm-software-projects-shop/) | **The Shop has not been released.** The 15/10 post is "aiming to release ... within the next month or so", on the Print Farm plan. It covers Shopify, WooCommerce, Etsy, eBay and Amazon, plus per-piece tracking, packing slips, QR labels and stock reservations. Projects is in beta. Still no invoicing or tax. | ✅ (/changelog is a 404) |
| [Stimalo](https://stimalo.com/pricing) | See above: permanently free, plus Pro at €5.99. | ✅ |
| [Meshory](https://meshory.com/) | See above. Search now finds a model "by what it looks like with AI on your own key". Import from Patreon, Printables and MakerWorld is "coming next". | ✅ |
| [MeshVault](https://www.meshvault.app/) | **Correction to §7:** the desktop app costs **USD $19.99** ("store and regional pricing may differ"). It is the **mobile** app that is free, and the iOS app is still on TestFlight. Desktop is at v2.5.0.1. It has the MeshVault Connect extensions (Chrome, Edge, Firefox, Safari) and a LAN server. | ✅ |
| [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) | 2026.10.01 (14 Oct) adds widgets, delivery deadlines on orders and quotes, separate shipping charges, backup reminders and an adjustable printer lifespan. | ✅ |
| [PrintStash](https://github.com/xiao-villamor/PrintStash/releases) | v0.15.0 (22 Oct) makes libraries faster. v0.14.0 (29 Sep) added ZIP import and **AI Search**. | ✅ |
| [Layers](https://layers.app/plans) | $0 (5 orders) / $49 (50) / $149 (100) / Enterprise. The plans page lists EN/FR/ES/PT/DE, so **§7's Arabic claim was not re-confirmed**. §7 read it from the UI, so it is not retracted. No release note is newer than v1.13.1. | ⚠️ |
| [3D Print Manager](https://3dprintmanager.eu/) | No visible change. Its Bambu agent works through Bambu Cloud. | ✅ |
| [Spool calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) | v2.3 (27 Aug). Free, in 26 languages including Arabic. | ✅ |
| [OctoPrint](https://github.com/OctoPrint/OctoPrint/releases) | 2.0.0rc7 came out on 20 Oct. 2.0 is not final yet. | ✅ |
| 3DPBOSS, Print Farm Manager, Printforge, 3DPCC, Prinate, 3dPrintOps, Quote3D, 3D Price Lab, 3DPrinterOS | No change that matters. Prinate's checkout is still early access. | ✅ |
| CalcuMake, FilaOps, MakerQuote, PrintPulse, Daedalus, Bambuddy | No dated change visible. FilaOps PRO is still "Coming soon". | ⚠️ repo or page without dates |
| CalcMyPrint, Layova, Prusa Connect | — | ❌ JS shell or empty page |
| 3D Filament Profiles | — | ❌ HTTP 429 twice |
| Bambu Farm Manager wiki | — | ❌ HTTP 402 |
| MeshTune, STLMaid, Obloid | — | ❌ not found this run |

There were no shutdowns. **No product added ZATCA, Saudi e-invoicing or a Saudi focus.**

### New, or read properly for the first time

| Product | What it is | Price | Read? |
|---|---|---|---|
| [Watchtower](https://www.kicktraq.com/projects/watchtower3d/watchtower-3d-printer-dashboard-and-farm-management/) (watchtower3d) | **A farm dashboard, "100% local, cloud-free".** The site says "Trusted by 100+ print farms"; the beta has a Discord community.<br>**Printers:** Bambu Lab, PrusaLink, OctoPrint, Klipper, Anycubic and Elegoo, found on the network with no plugins. Multi-material: AMS, CFS, QIDI Box, ACE, CANVAS, and toolchangers, **including the Snapmaker U1** by name.<br>**One screen:** "Monitoring, queue, orders, alarms, and analytics"; a testimonial mentions "storefront integration".<br>**Cameras:** 40+ streams, with "AI failure detection".<br>**Queue:** "smart job routing. Upload direct from your slicer. Route each job to the best available printer by type, material, and status; schedule it for now, or later."<br>**Also:** analytics (success rate, material, uptime and cost across the fleet), a live console per printer, filament management with a low-stock notice, alerts by iMessage, SMS, email, Discord and Slack, one file browser across the fleet, smart plugs (auto-discovered, power draw, on/off), and remote access through Tailscale, WireGuard or a Cloudflare tunnel with no Watchtower cloud.<br>**Hardware:** runs on a desktop or a Raspberry Pi, "one per 10–50 printers".<br>**Not seen on the site:** costing, quotes, invoices or tax.<br>**Status:** the campaign ends 31 Oct. Kicktraq shows CAD 289,437 from 1,388 backers on a CAD 10,000 goal. | Lifetime licences at launch; the site contrasts this with "$5 per printer per month". Tier prices are not on the site. Printago's comparison page gives one-time tiers of 5 printers $99, 10 $199, 15 $349, **25 $599**, 50 $899 and 100 $1,349, with early-bird pricing about 40% lower and one year of updates. | ✅ own site, rendered ([watchtower3d.com](https://watchtower3d.com/), in headless Chrome). Kickstarter returned 403, and the funding figures come from the Kicktraq tracker. The tier prices, Auto-Eject and the "farm agent you can text" come only from **competitors' comparison pages** ([Printago](https://printago.io/alternatives/watchtower), [SimplyPrint](https://simplyprint.io/alternatives/watchtower-3d.md)). |
| [AutoQuote3D](https://autoquote3d.com/pricing) | A service-bureau quote widget: upload, slice, price and pay through Stripe, plus a dashboard of quotes, orders and customers. It has **net-terms pay-by-invoice** on Professional, and flat or % add-ons. It has **a REST API, plus an MCP server listed as a Claude connector and a ChatGPT app that can manage quotes, orders and customers**. Languages: EN/FR/IT/HE/DE/ES. Nothing on VAT. | $25 / $50 / $175 per month | ✅ |
| [Printventory](https://printventory.com/) | A free, open-source, local-first library and print tracker. It indexes folders in place, finds duplicates by content hash, tracks print stages (Want → Printed/Failed) and spools (with Spoolman), and auto-detects Klipper, PrusaLink and Bambu printers. It deducts parts stock per print, suggests **AI tags** and has an **MCP server**. No invoicing. | Free | ✅ |
| [Spoolara](https://spoolara.com/) | Confirms the 10-26 watch-list entry, and adds an **Inventory Manager** (spools, resin, nozzles, plates). Its creator menu (Storefront, Coupons, Commercial Licences, Kickstarter delivery) sells *files*, not prints. An Enterprise tier "for studios, shops and teams" is coming soon, and so is the desktop app. No invoicing, tax or quoting. | Free / $9.99 / $19.99 per month (billed annually) | ✅ home page only (docs and pricing load the same SPA shell); Kickstarter 403 |
| [DigiFabster](https://digifabster.com/pricing) | Enterprise quoting with "Shipping & Tax Automation", and processing fees from 4.99% down to 0.99%. | From $990/mo (Growth+Marketing) | ✅ |
| [Printelize](https://printelize.com/) | White-label sales automation for service bureaus. Nothing on invoicing or tax. | — | ⚠️ pricing page not read |
| [PrintQuote](https://apps.shopify.com/3d-print-quote) | A Shopify app where the customer uploads a file for a quote. It has abandoned-quote emails, an approval queue and 15 languages. | Free / $15 / $49 | ✅ |
| MakerOS | **Gone.** makeros.com now redirects to the founder's personal page. Database snippets say Shapeways bought it in 2022. | — | ⚠️ redirect seen; acquisition from snippets only |
| printport | No product site found, only a Capterra listing. | — | ❌ Capterra returned 403 |
| Quot3d | **Not launched.** | — | ❌ quot3d.com does not resolve |
| PrintTrack | Exists only on Product Hunt (0 upvotes). | — | ⚠️ |
| SpoolDeck | No product by that name was found. | — | ❌ |

**Watchtower against Khayt.** It is in the fleet-automation bucket (§6), and it is the
first local-first product there that sells a lifetime licence. Checked against the code:

- **Monitoring.** Khayt covers it with seven protocols. The U1 is the printer on Khayt's own
  bench.
- **Orders and storefronts.** Khayt covers both, and goes much further: Shopify, Etsy,
  WooCommerce, Salla, Zid and Medusa (`lib/integrations-registry.js`), then on to quotes,
  invoices and VAT.
- **Cameras.** Khayt shows one camera per machine (`Machine.swift`, `lib/webcam.js`), not a
  wall of them.
- **AI failure detection from the camera.** **Not in Khayt.** Khayt passes on Bambu's own
  spaghetti codes (`lib/bambu-faults.js`). It runs no camera model of its own: searches for
  `obico`, `failureDetect` and `detectFailure` matched nothing.
- **Routing a job to a fitting printer.** Khayt has this in `lib/auto-dispatch.js` and
  `lib/scheduling.js`, by material and colour. It **proposes and does not press the button**:
  a machine is offered only after someone says its bed is clear (`bedClearedAt`).
- **Scheduling a job "for later".** **Not in Khayt.** No timed start exists (`scheduledAt`,
  `startAt` and `notBefore` matched nothing relevant). Khayt proposes the queue order and a
  person starts the job. That follows from the bed-clear rule, so it is not ranked.
- **Sending the file to the printer.** Covered by `lib/printer-upload.js` and `lib/bambu-ftp.js`.
- **Upload direct from your slicer.** **Not in Khayt**; this is now confirmed on Watchtower's
  own site. See the gaps below and idea 2.
- **Spool tracking and costing.** Khayt covers both, and its costing goes well beyond
  Watchtower's.
- **Smart plugs and power draw.** Khayt reads Shelly, Shelly Gen2, Tasmota and Home Assistant
  plugs, power draw included (`apower`, `lib/smart-plug.js`). **It does not auto-discover
  plugs**: the shop types in the address.
- **SMS, Discord and Slack alerts.** SMS goes through `lib/sms.js` (Twilio and Unifonic),
  WhatsApp through the shop's own account, and Slack and Discord through `settings.webhooks`.
  **iMessage is not supported.** The phone gets push notifications and Live Activities instead.

**Auto-Eject is deliberately absent**: it is the step `auto-dispatch.js` refuses to assume.
The real gaps are the slicer upload (idea 2) and camera failure detection. Plug discovery and
timed starts are small. Watchtower has none of Khayt's books.

**Saudi / Arabic.** Searches in Arabic and English again found **no 3D-print shop software
aimed at Saudi Arabia**. They found only general ZATCA tools (fatora.io, and WooCommerce and
Shopify ZATCA connectors) and service bureaus (NAMI, Shakl3D, Luyten3D). **Reddit could not be
read**: WebFetch is blocked there, and `.json` returned 403. Product Hunt search showed only AI
model generators.

### §7's gaps, checked against today's code

| §7 gap | Status | Where |
|---|---|---|
| Scanning the ZATCA QR on a supplier receipt (ranked idea 1) | **Closed** in all three apps | `decodeTLV` and `receiptToExpenseDraft` in `lib/zatca-qr.js`; on the desktop `renderer/expenses.js`; on the Mac `ReceiptQr.swift`; on the iPhone `Services/ReceiptScan.swift` |
| Books tools in `KhaytMcp` (ranked idea 3) | **Closed**, read-only as proposed | `KhaytMcp/Books.swift`: `open_orders`, `receivables` (with `overdue_only`), `stock_runway`, `profit_and_loss`, `quote_draft` |
| Saudi accounting exports (ranked idea 5) | **Closed for Wafeq and Daftra.** Qoyod was left out on purpose, and the code says why | `lib/accounting-export.js`, under "THE SAUDI PACKAGES". Qoyod takes only its own Excel template |
| Repositioning the website (ranked idea 4) | **Done** | khaytapp.com leads with native Mac and iPhone, local data, measured cost and ZATCA invoices. It has a FoxTrack/PrintMate table "as of 10 October 2026" |
| Real figures for Bambu jobs (ranked idea 2) | **Still open**, and still blocked on hardware | The `bambu` branch of `lib/printer-actuals.js` says "nothing is claimed here", and the Mac has no sliced-figure path either |
| Writing R10, the automation line (ranked idea 6) | **Written in this entry** (see "R10 — the automation line") | One gap was found: a person's own start does not ask about the bed (R10.2) |
| Saving models from the browser (MeshVault, §0) | **Closed** | Save to Khayt works in Safari, Chrome, Edge, Brave, Vivaldi and Firefox (#2060, #2066, #2070) |
| The library as a surface (Meshory/MeshVault, R6) | **Closed, well beyond R6** | Grid redesign, smart folders, Library Health, stacks, Find Similar, model bundles, archives as folders (#2055–#2072) |
| Spoolara idea 3: hardware per model | **False alarm, it already exists** | `ModelConsumables.swift`: magnets, inserts and screws on the model record carry onto the product, the job, the cost (`calculator-cost.js`) and the shelf (`order-deduction.js`) |
| Spoolara ideas 1–2: parts checklist and builds | **In progress, not landed** | Branch `mac/builds` has no commits beyond `main` yet |

### False alarms this week

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| Repeating invoices | FoxTrack Pro | `lib/recurring-orders.js`, `lib/subscriptions.js`, and the recurring block in `renderer/clients.js` |
| Delivery deadlines and a separate shipping charge | PrintMate 2026.10.01 | `dueDate` (`lib/auto-dispatch.js`) and `shippingCost` (`lib/order-new.js`) |
| QR labels for spools | Printago QR Workflows, SimplyPrint Shop | `lib/labels.js` (orders and spools), plus NFC on iOS (§7) |
| Packing slips | SimplyPrint Shop | `renderer/order-flows.js` |
| Smart reorder that uses lead time | 3D Print Manager | `lib/reorder.js` (including the queue's shortfall), `lib/lead-time.js`, `lib/consumable-reorder.js` |
| Profit per hour | Print Farm Manager | `lib/profit-per-hour.js` |
| Following up an unanswered quote | PrintQuote | `lib/quote-followup.js` |
| Spool tracking that costs each print | Printago (19 Oct) | Per-spool costing in `lib/material-cost.js`, long before Printago |
| Content-hash duplicates and print stages | Printventory | `lib/model-identity.js` (R6), plus Library Health and Print next (#2057) |
| Routing jobs to a fitting printer and queueing them to it | Watchtower | `lib/auto-dispatch.js` (it proposes, a person confirms) and `lib/printer-upload.js` |
| Slack and Discord alerts, plug power | Watchtower | `settings.webhooks`, and `lib/smart-plug.js` (Shelly, Tasmota, Home Assistant) |
| An MCP server | AutoQuote3D, Printventory | `KhaytMcp`, read-only on purpose (see R10 below) |

### Real gaps, verified

- **Payment terms per customer.**
  - `paymentTerms`, `netDays` and `termsDays` match nothing in any of the four trees.
  - An invoice shows a due date only for an instalment (`lib/invoice-document.js` line 768).
  - `lib/receivables.js` ages a debt from the order date, not from a due date. So a company
    on net 30 shows as overdue from its first day.
  - AutoQuote3D sells net-terms invoicing as a paid tier.
  - Khayt already has `creditLimit`. The due date is the missing half.
- **Sending from the slicer straight into Khayt.** Watchtower's own site says "Upload direct from
  your slicer". The competitors' pages add that it shows up as a printer in Bambu Studio,
  OrcaSlicer and PrusaSlicer. Khayt does not.
  Neither `lib/lan-server.js` nor `LanServer.swift` has an OctoPrint-style upload route
  (`/api/version`, `/api/files/local`), so a sliced file reaches Khayt only by being saved and
  then dropped in.
- **Searching the library by what a model looks like.**
  - Meshory ("by what it looks like with AI on your own key"), PrintStash (AI Search) and
    Printventory (AI tag suggestions) all have this.
  - Khayt's Find Similar (`LibrarySimilar.swift`) ranks by hash, geometry, group, tags and
    name. No picture is used.
  - `ai-library.js` sorts folder *names*.
  - Searches for `VNClassifyImage`, `featurePrint`, `embedding`, `aiSearch`,
    `semanticSearch` and tag suggestion found nothing.
- **A quote form a shop can embed in its own store.**
  - AutoQuote3D, Quote3D and PrintQuote all put "upload and get a price" on the seller's own
    site.
  - Khayt has the pipeline (`lib/public-quote.js`, and the Cloud page `mobile/intake.html`).
  - The only iframe or embed in `lib/` is the status page (`lib/status-html.js`), so a Salla or
    Zid store has nowhere to put a quote form.
- **AI failure detection from the camera.** Watchtower's own site advertises it, as SimplyPrint
  did in §6. Khayt only passes on Bambu's own detection codes. This is real and stays
  unranked: a small Saudi shop with 2 printers is usually standing next to them, and
  dependable detection needs a model the shop has to trust.
- **Real figures for Bambu jobs.** Still open, as above. Printago (19 Oct) and 3D Print
  Manager now both cost Bambu prints from the printer's own data.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English.

1. **Payment terms on the customer (net 0 / 15 / 30 / 60).**
   - *What:* the invoice prints a due date, receivables age from it, and
     `payment-reminder.js` waits for it.
   - *Why:* a Saudi shop's best customers are companies, schools and government offices, and
     they pay on terms. Today Khayt shows every one of them as late from the first day.
   - *Effort:* small. It needs a field on the customer, a default in settings, and one date
     rule in lib that the invoice, the receivables and the reminder all read.
   - *Lanes:* lib, then Mac, then Electron, then iPhone.
2. **Khayt as a "printer" in the slicer.**
   - *What:* the Mac's LAN server answers the OctoPrint upload API, which Orca, Bambu Studio
     and PrusaSlicer all offer as a physical-printer type. Pressing *Send* puts the sliced
     file into Khayt, with its exact sliced grams and time. Khayt asks which job the file is
     for, or opens a quote from it, then dispatches it as it does today.
   - *Why:*
     - It ends the save-then-drop step.
     - Every job sent this way carries slicer-exact figures, which goes part of the way on
       the Bambu-actuals gap without a Bambu on the bench.
     - Watchtower makes this a headline feature.
   - *Effort:* medium. It needs two routes and an API key per paired slicer, and it must
     never start a print by itself (the `auto-dispatch.js` rule).
   - *Lane:* Mac first. The Electron `lan-server.js` could follow.
3. **Search the library by picture, on the device.**
   - *What:* run Apple Vision over the thumbnails Khayt already renders.
     `VNClassifyImageRequest` gives labels to search, and `LibraryQuery` takes them in.
     `VNGenerateImageFeaturePrintRequest` gives a "looks like" measure, added to Find Similar
     as one more score.
   - *Why:* three library products now sell AI search. Each needs the user's own key or sends
     a picture away. Khayt can do it free, offline, with nothing uploaded, which is the
     website's local-first claim.
   - *Effort:* medium. Vision's labels are English, so Arabic search needs a translation
     table.
   - *Lane:* Mac. KhaytCore can share the labels with the iPhone.
4. **A quote form the shop can embed in its Salla or Zid store.**
   - *What:* a small script or iframe pointed at the shop's Cloud intake, showing the shop's
     own price in SAR with VAT.
   - *Why:* AutoQuote3D, Quote3D and PrintQuote show that the quote belongs on the seller's
     page. Khayt already prices the upload; only the doorway is missing.
   - *Effort:* small to medium. *Lanes:* Cloud, then the website's docs.
5. **Write R10, the automation line.** — **written below, in this entry.** One point the code
   does not yet enforce came out of writing it: a person's own start does not ask about the
   bed. See R10.2.
6. **Real figures for Bambu jobs.** This is §7's idea 2, unchanged and still blocked on
   hardware. Idea 2 above covers jobs sent from the slicer. Jobs started elsewhere still need
   this.
   - *Effort:* medium. *Lanes:* lib, then Mac, then Electron.
7. **Update the comparison table on the website.**
   - *What:* FoxTrack now has a Free tier, and the table is still dated 10 October. Consider
     adding a Watchtower row (local and lifetime-licensed, like Khayt, but with no books).
   - *Effort:* tiny. *Lane:* the khaytapp.com website.

### R10 — the automation line — **written 2026-10-26**

*Superseded by [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md) (2026-11-04). Kept as the first draft.*

Proposed in §6 and left unwritten through §7. It is written now because the field moved
towards automation this month:

- Printago costs spools.
- SimplyPrint's Shop is weeks away.
- Watchtower sells routing "for now, or later" and Auto-Eject.
- AutoQuote3D lets an agent write quotes and orders.

Khayt is books-first. Automation that touches the books or a printer stops at a person. The
four points below say where. Each says where the code holds the line, and each place the
code does not yet hold it is marked as a gap.

**R10.1. No cloud slicing.** Slicing runs the shop's own slicer, on the shop's own machine.
- *Enforced.* The desktop spawns the local slicer binary (`main.js`, `spawn(slicerPath, …)`;
  the paths come from `lib/slicers.js`). The Mac runs it through `SlicerRun.swift` and
  `BoundedProcess.swift`.
- Khayt Cloud is its own repository. Its `src/` has no `child_process`, `spawn` or `execFile`
  at all, so it cannot run a slicer.
- The customer's upload-a-price in R5 is a geometric estimate (`lib/public-quote.js`), labelled
  as one, not a slice.
- *Not a gap.*

**R10.2. A person starts every print, and nothing auto-starts onto a bed nobody cleared.**
This is why Khayt has no "schedule for later", no Auto-Eject and no lights-out queue.
- *Enforced, for everything automatic.* `lib/auto-dispatch.js` and `lib/scheduling.js`
  **propose only**. Neither reaches a socket. `auto-dispatch.js` refuses any machine nobody
  has marked clear since its last print (`bedClearedAt`; the Mac writes it in
  `Shop+Jobs.swift`), and gives that refusal as a reason.
- No timed or deferred start exists: `scheduledAt`, `startAt` and `notBefore` match nothing
  relevant.
- From a phone, the LAN API's printer commands are `pause`, `resume` and `cancel` only
  (`lib/printer-commands.js`, `COMMANDS`). Nothing remote can start a print.
- A store order arriving by Salla or Zid webhook becomes a job, not a print.
- A start happens only behind a person's own action. On the desktop that is a confirm dialog
  (`renderer/machines.js`, `slicer.start_confirm`: "Slice and start printing on {name}?"). On
  the Mac it is the Send sheet's Start switch (`SendToPrinterSheet.swift`).
- **Gap: the person's own start does not ask about the bed.**
  - Neither the desktop's confirm nor the Mac's sheet reads `bedClearedAt`.
  - The Mac's Start switch defaults to on (`@State private var start = true`).
  - So the rule protects every proposal, but not the button press itself.
  - *Fix, small:* when the machine has not been marked clear since its last print, the start
    confirmation says so ("Nobody has said the bed is clear", the words already in
    `Words.swift` as `ad.bed_unknown`) and offers "Bed is clear — start". Same on the desktop.
  - *Lanes:* Mac, then Electron.

**R10.3. No race to add marketplace connectors.**
- The connectors are the ones a Saudi shop sells through: Salla, Zid, WhatsApp, plus
  Shopify, Etsy, WooCommerce and Medusa (`lib/integrations-registry.js`).
- Printago added three this month (Wix, Shippo, TikTok Shop). Following it would be a weekly
  race for a buyer Khayt does not have.
- *Not enforced by code, and it cannot be.* This is a product decision.
  `integrations-registry.js` is where a new one would have to be added, so a PR that adds
  one is where this line gets argued.
- *Not a gap; a decision.*

**R10.4. AI agents read the books. They never write them.**
- *Enforced for the agent interface Khayt ships.* `KhaytMcp` has three tools for the library
  and five for the books (`Server.swift`: "five READ-ONLY questions about the books ... none
  of them writes"). It reads through `Books.open`, which masks secrets first, and
  `Library.bookData`, which never writes (`main.swift`).
- A test proves it on a real file: `McpBooksTests.swift`, "asking every tool leaves the book
  and its folder untouched" (no write, no temporary file, no `.prev`).
- `quote_draft` drafts; it does not save.
- The in-app assistant returns drafts for a person to accept. `lib/ai-tools.js`:
  `draft_customer_message` is "for the owner to review and edit before sending", `quote_extract`
  hands facts to "the shop calculator to price", and `suggest_price` makes a recommendation.
- Why it matters: a write that bypassed the app would bypass the store's write chain and its
  sync merge. AutoQuote3D's connector that lets an agent manage quotes and orders is exactly
  what this point rules out.
- *Boundary, noted, not a gap:* the AI library sort (`lib/ai-library.js`) does shape how
  folders group in the library. That is the library, not the books, and its answers are
  filtered to paths and roles that exist (`readLibraryAnswer`).
- *Not a gap* for what Khayt ships. The LAN API's write routes are for paired phones, and
  pairing a phone is a person's act.

**Where the line moves, if it ever does:** only by a written change to this section. A
feature that crosses one of these four points should say so in its PR and point here.

### Deliberately not doing

- **Agent write access through MCP** (AutoQuote3D). Agents stay read-only, as in §7.
- **Auto-Eject or auto-start** (Watchtower). This is the bed-clear rule in `auto-dispatch.js`.
- **A wall of 40 cameras** (Watchtower). That is a farm's problem; a 2-printer shop's per-machine
  camera is enough.
- **Marketplace connectors** (Printago's Shippo, Wix and TikTok Shop; SimplyPrint's Amazon).
  The reason is the same as in §7.
- **A creator storefront that sells files** (Spoolara). The Vault already covers what a shop needs.

### Next reading

- Has SimplyPrint's Shop launched?
- Did Meshory move to $39.99?
- Has Printago's Part Estimation shipped?
- Check whether Watchtower's tier prices go up on its own site once the licences ship, and how
  far its "orders" go.
- See how the `mac/builds` branch lands.
- Retry 3D Filament Profiles, Layova and the Bambu wiki.
- Look for an official site for printport.

*Caveat, as in §5–§7: these are vendor pages read once through a summarising fetch, not
hands-on evaluations.*

Sources: foxtrack.studio/pricing, foxtrack.studio/roadmap, printago.io/changelog,
printago.io/roadmap, watchtower3d.com (headless Chrome), printago.io/alternatives/watchtower, simplyprint.io/alternatives/watchtower-3d.md,
simplyprint.io/blog/3d-print-farm-software-projects-shop/, kicktraq.com (watchtower3d and
fantasydesigns/spoolara), stimalo.com/pricing, meshory.com, meshvault.app, layers.app/plans,
3dprintmanager.eu, apps.apple.com (PrintMate id6743996044, Spool id6758672926, 3dPrintOps
id6793183174), github.com/xiao-villamor/PrintStash/releases,
github.com/OctoPrint/OctoPrint/releases, autoquote3d.com/pricing, printventory.com,
spoolara.com, digifabster.com/pricing, printelize.com, apps.shopify.com/3d-print-quote,
khaytapp.com.

## Weekly reading — 2026-11-01

Every product in §0, §6, §7 and the 2026-10-11 entry was re-read, plus the watch list, and
the field was searched for new products. Fetches resolved this time, unlike 2026-10-11. Two
limits on this run:

- **Headless Chrome could not be used.** The session's permissions refused it, so a page
  that WebFetch could not render is marked unread. It was not filled in from search
  snippets.
- **Layova was not read on purpose.** Its `robots.txt` now disallows ClaudeBot and
  anthropic-ai, so it was not rendered around that.

App Store and changelog dates that show no year are taken as 2026.

### What the §7 ranked ideas became

Verified in the code, not taken from commit titles:

| §7 idea | State | Where |
|---|---|---|
| 1. Scan the ZATCA QR on a supplier receipt | **Shipped** on all three apps | Decoder in `lib/zatca-qr.js` and `lib/receipt-qr-image.js`; `renderer/expenses.js` (#1825); iOS `ReceiptScan.swift` (#1819), and a receipt's seller added as a supplier (#1845); Mac `ReceiptQr.swift` (#1812) |
| 2. Real figures for Bambu jobs | **Open, still blocked on hardware** | `lib/printer-actuals.js` line 168: "nothing is claimed here — the shop types these" |
| 3. Books tools in `KhaytMcp`, read-only | **Shipped** (#1817) | `open_orders`, `receivables`, `stock_runway`, `profit_and_loss` and `quote_draft` in `mac/KhaytCore/Sources/KhaytMcp/` |
| 4. Reposition the website | **Not checked** | `khayt-website/` is its own repository |
| 5. Saudi accounting exports | **Wafeq and Daftra shipped** (#1815, #1820). **Qoyod is left out on purpose**, because its importer takes only its own Excel template | `lib/accounting-export.js` lines 209–249 |
| 6. Write R10 (the automation line) | **Still unwritten** | Nothing in `docs/` states it |

### Products already on the list

| Product | Change since 2026-10-10 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **Shipped a lot, in five dated releases.** Prices unchanged ($12 / $39). **12 Oct:** marketplace fees per sales channel feed into profit; tracking numbers go back to the store; reminders in five document languages. **13 Oct:** a print planner that matches parts to printers by part height. **15 Oct:** spools are deducted automatically and **a failed print takes only what it used**; **an unknown Bambu spool prompts "add it", prefilled from its RFID chip**; spool holds per order; Telegram alerts; a reorder sheet. Its roadmap lists white labelling and CloudSlicer3D as completed; RFID/NFC is still "considering". Still a web app with no native app. Which five document languages it has, including whether Arabic is one, was not checked. | ✅ |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | **The other fast mover, and Bambu-heavy.** Prices unchanged. **4 Oct:** Bambu RFID spools mount themselves. **12 Oct:** team roles and an activity log. **13 Oct:** a "Live: the farm right now" screen. **15 Oct:** warm-up time counts toward printer hours. **20 Oct:** on a Bambu run-out pause it "books what the spool really gave". **30 Oct:** AMS HT, tool changers and MMU Pro. It reads Bambu through **Bambu Cloud**. Still HR/EN/DE, with no Mac or iOS app. | ✅ |
| [Printago](https://printago.io/changelog) | **19 Oct:** Filament Inventory & Spool Tracking, showing "what every print cost". **20 Oct:** Shippo orders. **23 Oct:** dual-nozzle Bambu. **24 Oct:** QR workflows. On the [roadmap](https://printago.io/roadmap), *Reporting* (material spend, margins) is now **In Progress**; Part Estimation is still Up Next and the Quote Portal is still Exploring. The add-ons that search showed undated last week now carry dates: the Maintenance Tracker is from 2026-03-13 and P2S from 2026-01-18. It offers a CLI, a Claude Code skill and a REST API, with **no MCP**. Still nothing on invoicing or tax. | ✅ |
| [SimplyPrint](https://simplyprint.io/blog) | **The Shop has not launched.** A 15/10 post says "within the next month or so", for the Print Farm plan only. *Projects* (closed beta) shows **print time, cost and filament per variant**, its first costing. No invoicing, tax or quotes. Basic $5.99, Pro $9.99, Print Farm $39.99, Enterprise $299 per month. | ✅ (/changelog is 404) |
| [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) | **2026.10.01 (14 Oct):** **Home Screen widgets for revenue, costs, profit and stock alerts**, delivery deadlines, shipping charged separately, and per-printer lifespan for depreciation. It still has Arabic and a VAT % field. Lifetime price $39.99. | ✅ App Store |
| [Meshory](https://meshory.com/roadmap) | **Correction to §7:** the price is still **$34.99**, and $39.99 starts on **7 Nov**, not 28 Oct. **v1.11 (11 Oct)** adds a print queue, backups, and AI tagging that takes your own key (OpenAI, Claude, Gemini, Ollama). **v1.12 (25 Oct)** adds a vase generator, a nameplate builder, print time and filament estimates, and a G-code layer preview. No Arabic. | ✅ |
| [MeshVault](https://www.meshvault.app/) | **Conflicts with §7.** The page says "A MeshVault licence is USD $19.99"; only the mobile apps are free. Desktop is at v2.5.0.1. | ✅ |
| [Stimalo](https://stimalo.com/pricing) | Pro is €5.99 a month or €59.90 a year, and it is still free until 31 Dec 2026. After 60 days the Free plan becomes read-only. 236 makers (was 230). **The AI supplier-invoice scanning that §7 listed is no longer on the page.** | ⚠️ that claim not found |
| [FilaOps](https://github.com/Blb3D/filaops/releases) | **v4.2.0 (12 Oct):** the server enforces invoice status (draft → sent → void); cost of goods comes from the GL; the public quoter is off by default. **v4.3.0–4.3.2 (14–19 Oct):** serial-number prefixes and Claude models in the AI settings. PRO is still "coming soon". | ✅ |
| [PrintStash](https://github.com/xiao-villamor/PrintStash/releases) | **v0.14.0–0.15.1** (29 Sep–29 Oct) add optional AI search, lib3mf and multi-plate 3MF. For Bambu it captures the file from the printer's **FTPS cache**, and its own notes say **only Moonraker reports measured consumption**. | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) / [PrintOps](https://github.com/ichwars/PrintOps) | The upstream repo is **maziggy/bambuddy**; the URL in §7 was a fork. **v1.2.5.7 (2 Oct):** good or reject outcome per print, and an external order reference on batches. **29 Oct pre-release:** QR spool-to-slot. **PrintOps 1.2.8.0 (15 Oct)** adds feedback per print run; its README calls costing and quotes a "direction", not finished. | ⚠️ releases page partly read |
| [Printventory](https://printventory.com/) | **Read properly for the first time.** It is free, at v3.0.0: a model library and inventory with filament per print, Spoolman sync, maintenance, and parts that deduct per print. It also has an **MCP server**. No costing, orders or invoices, so it is not a books competitor. | ✅ ("what's new" did not load) |
| [3DPCC](https://3dpcc.com) | A new **Mini** tier at $5.83/mo, alongside Pro at $12.50. | ✅ |
| [Layers](https://layers.app/plans) | No release note after v1.13.1. Prices are unchanged, and Arabic is still among its 11 languages. The home page now says CNC online quotes are *not* planned, and laser quotes are "soon". | ✅ |
| [Quot3D](https://quot3d.pages.dev) | It has a site now, with four tiers: $0 / $29 / **$49** / $79 a month. It prices from real slicer profiles (Orca, Bambu, Prusa, SuperSlicer). | ✅ |
| [SpoolDeck](https://spooldeck.com) | **First read.** A Shopify app from New Delhi, at v0.1. It turns each printed part into its own job and shows estimated vs actual margin. GST invoicing is "being built". Prices differ between its own site and the Shopify listing. | ✅ |
| [PrintQuote → Filaquote](https://apps.shopify.com/3d-print-quote) | **First read.** The app is now listed as Filaquote (Munich), at Free / $15 / $49. It reads Bambu and Prusa 3MF, and has no Arabic. | ✅ |
| [Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) | **First read.** **1.1.90 (2 Oct):** a Mac app; Bambu Cloud prints land in a "Print Tray" to log, split by AMS slot; time-of-use electricity rates; NFC. $4.99/mo. No Arabic. | ✅ App Store |
| [FilaMan](https://filaman.app), SpoolPainter (its GitHub releases) | **First read.** Both are open-source NFC spool trackers that converge on the OpenSpool tag format. FilaMan's listing says iOS cannot read Bambu's Mifare Classic tags. | ✅ |
| [OctoPrint](https://github.com/OctoPrint/OctoPrint/releases) | 2.0.0rc7 came out on 20 Oct; stable is still 1.11.8. | ✅ |
| [Prusa Connect](https://www.prusa3d.com/p/prusa-farm/) | The Farm page describes Connect Farm **orders**: enter a part and a quantity and it routes them to printers with matching material. The page has no dates, so it may not be new. No price is published. | ⚠️ |
| 3DPBOSS, Print Farm Manager, Printforge CRM, MakerQuote.IO, PrintPulse, Prinate, Quote3D, 3DPPC, 3D Price Lab, MeshTune, STLMaid, Obloid, 3dPrintOps, 3D Print Cost, Spool cost calculator, Daedalus, CalcuMake, Repetier, 3DQue, 3DPrinterOS | No change that matters. Prinate lists a $199 lifetime price. 3D Price Lab is still a free alpha. Printforge's changelog is behind a login. calcumake.com did not load. | ✅ / ⚠️ |
| OctoFarm | Still dead: the last release is from 2022-12. | ✅ |
| CalcMyPrint, 3D Filament Profiles, Spoolara, PrintTrack (printrack.xyz) | All four returned only a title, or 429, to WebFetch, and Chrome could not be used | ❌ |
| Layova | Its `robots.txt` blocks ClaudeBot | ❌ not read on purpose |
| Bambu Farm Manager | The wiki returned 402 and bambulab.com 403 | ❌ |
| BuildBee, Print&Go, 3DiWell | Not readable or not found again | ❌ |
| RIGHTPrint | Still nothing under that name | ❌ |

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [3D Print Pricing](https://3dprintpricing.pro/) | **Books-first, Russian market.** It has **tax modes** (none, USN 6%, USN 15%, VAT 22%) and issues offers, invoices and UPD documents carrying Честный ЗНАК marking codes. It takes YooKassa payments, connects to Bambu, Anycubic Cloud, Klipper and OctoPrint, and tracks FIFO filament batches and NFC tags. Web, iOS and Android; first iOS release 29 Apr 2026. **It is the first product found that does for another country what Khayt does with ZATCA.** | 0–500 ₽/mo | ✅ |
| [Manuflo](https://manuflo-9y7.pages.dev/) | Shop management: orders, PDF invoices, Stripe deposits, and quotes from an uploaded file priced on slicer data with rules (setup fee, waste, rush, minimum). Etsy and Shopify, Shippo, and live printer data from six brands. An offline web app. No tax and no other languages. | Free / $19 / $39 | ✅ |
| [AutoQuote3D](https://autoquote3d.com/) | An upload-to-quote widget with orders and checkout. It has an **MCP server (OAuth)** and is listed in **Claude's connector directory** and as a ChatGPT app. It launched in 2025; the AI channel is what is new. | Trial; no price shown | ✅ |
| [Print Hive](https://printhiv3d.com/) | Bambu farm management: AI failure detection, AMS tray mapping, and orders turned into jobs. **MCP control** from Claude, Cursor, ChatGPT and others, and named agent roles ("Foreman", "Spool", "Counter"). | Free (2 printers) / $19 / $49 / $99 | ✅ |
| [O.D.I.N.](https://runsodin.pages.dev/) | A self-hosted farm manager with profit and loss per order (Pro). It calls itself "not an ERP". | Free / $20 a month | ✅ |
| [AutoPrintFarm](https://apps.shopify.com/autoprintfarm) | Shopify order to printer, matched by SKU. **Launched 20 Oct 2026.** | Free / $19 | ✅ |
| [PrintRegistry](https://github.com/AlpTekEU/PrintRegistry), [PrintStream](https://github.com/PrintStreamApp/printstream), [Trove](https://github.com/kurenn/trove) | Self-hosted inventory and jobs (beta, launch planned for early 2027); a Bambu farm with a file library and slicing on the server; an MIT desktop model library | mixed | ✅ |
| [3D Print Pro: Cost & Fleet Manager](https://www.producthunt.com/posts/3d-print-pro-cost-fleet-manager) | An offline costing tool, launched on Product Hunt in 2026 | Paid | ⚠️ the Gumroad page showed only its title |

**Reddit could not be read.** WebFetch is blocked on reddit.com, Chrome was unavailable, and
searches limited to the site returned no threads. So nothing is known this week about what
shops on r/3dprintingbusiness, r/PrintFarm or r/3Dprinting say they use.

**Saudi / Arabic: none found again.** Five Arabic and English queries turned up only general
ZATCA e-invoicing tools. The one Saudi result, 3dbluec.sa, is a print service with instant
pricing, not software. Arabic is still only in Layers, PrintMate, CalcuMake and the Spool cost
calculator, and **no new entrant has it**.

### The finding: the field converged on Bambu spools, and nobody added tax

Three products shipped the same thing within one month. FoxTrack prefills a spool from the
Bambu RFID chip (15 Oct). 3D Print Manager mounts RFID spools by itself (4 Oct) and books
what a run-out spool really gave (20 Oct). Spool: Filament Tracker splits Bambu Cloud prints
by AMS slot (2 Oct). This is the gap §7 named as idea 2 — Bambu jobs have no actual figures
— and it is now table stakes. Neither cloud-based product says it measures anything: they
read the slot's own report through **Bambu Cloud**. PrintStash says plainly that only
Moonraker reports measured use.

Costing also kept moving into the automation tools. Printago shows "what every print cost",
SimplyPrint Projects shows cost per variant, and Printago's Reporting is in progress.
**None of them added invoicing or tax.** Outside Saudi Arabia, the books-first-with-local-tax
shape now has one example: 3D Print Pricing in Russia. It confirms the shape, and it does
not compete in Khayt's market.

The other movement is agents. AutoQuote3D sits in Claude's connector directory, and
Printventory and Print Hive ship MCP servers. Khayt's `KhaytMcp` already has read-only
books tools (#1817). **No other product found exposes its books to an agent.** It is a lead
nobody on the website knows about.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| Telegram alerts | FoxTrack, 3D Print Manager, Printforge | `lib/telegram-message.js`, routed by `lib/alert-routes.js` |
| Marketplace fees per channel, in profit | FoxTrack (12 Oct) | `lib/platform-fees.js` (already in §7) |
| Matching parts to printers by height | FoxTrack (13 Oct) | `lib/print-fit.js`: footprint, height, and "fits rotated" |
| A failed print takes only what it used | FoxTrack (15 Oct), 3D Print Manager (20 Oct) | `lib/qc-failure.js` calls `deductActual` with the failed attempt's grams: measured where a printer measured them, typed where it did not |
| A "live farm" screen | 3D Print Manager (13 Oct) | `mac/…/KhaytApp/ShopFloor.swift`, `Kiosk.swift` |
| Per-printer lifespan for depreciation | PrintMate (14 Oct) | `lib/depreciation.js` (R8, #1659) |
| Estimated vs actual margin | SpoolDeck | R3: `lib/printer-actuals.js` and the estimate → actual chain |
| An MCP server | Printventory, Print Hive, AutoQuote3D | `mac/KhaytCore/Sources/KhaytMcp/`, with books tools since #1817 |
| QR labels for spools | Printago (24 Oct), Bambuddy | `lib/labels.js`, `lib/spool-match.js`, `lib/scan.js` |

### Verified gaps

- **Khayt does not read what is in a Bambu AMS slot.** A search of `lib/`, `renderer/` and
  `mac/KhaytCore/Sources` for `tray_type`, `tray_color`, `tray_uuid`, `tag_uid` and `remain`
  matches only `lib/thumbnail-extract.js`, which reads 3MF metadata, not the printer.
  `lib/bambu-report.js` mentions `ams.tray_now` only in order to merge it. So a Bambu spool
  is never prefilled from its RFID chip, and the slot's own remaining percentage is never
  read. FoxTrack and 3D Print Manager both ship this.
- **No money on the Home Screen.** `ios/KhaytWidget/` has a queue widget, a print Live
  Activity and Control Center buttons. Nothing in it mentions revenue, profit or money
  owed. PrintMate shipped those widgets on 14 Oct.
- **One electricity rate, not time-of-use.** `lib/print-energy.js` costs energy as
  `hours × watts ÷ 1000 × tariff`, with one tariff. No file mentions off-peak or
  time-of-use. Two iOS apps now have it. *Whether Saudi commercial tariffs vary by hour was
  not checked*, so this is not ranked.
- Unchanged from §7: Bambu duration and grams (idea 2) and R10.

### Ranked ideas

The buyer is a small Saudi shop with 2 printers, working in Arabic and English.

1. **Read the AMS slot from the Bambu MQTT report.** The fields are `tray_type`,
   `tray_color`, `tray_uuid` and `remain`.
   - *What it gives:* prefill a new spool from the chip, match a slot to a spool already on
     the shelf, and show the printer's own remaining percentage next to Khayt's.
   - *Labelling:* the percentage is the printer's estimate and must be labelled as such, the
     same discipline as R1.
   - *Why:* FoxTrack and 3D Print Manager shipped it this month, and Bambu is the most
     common brand. It also builds half of §7 idea 2.
   - *Effort:* medium. *Lanes:* lib (`bambu-report.js`), then the Mac (`BambuMqtt.swift`),
     then Electron.
   - **Blocked on hardware** for the same reason as §7 idea 2: there is no Bambu on the
     bench.
2. **Put the shop's money on the iPhone Home Screen.** Show today's takings, what is owed
   and low stock, from the snapshot the widgets already read (`WidgetSnapshotStore.swift`).
   - *Why:* a small shop owner checks the phone, not the Mac. PrintMate made this the
     feature of its release.
   - *Effort:* small. *Lane:* iOS.
   - *Privacy:* respect the staff lock, since a widget shows on a lock screen.
3. **Tell people that `khayt-mcp` can read the books.** No product found exposes invoices,
   receivables or the P&L to an agent. AutoQuote3D got into Claude's connector directory
   with quotes alone.
   - *Effort:* tiny for the website and `mac/README.md`; small if a listing is wanted.
   - *Lanes:* website, then Mac.
4. **Write R10, now.** Printago's Reporting, SimplyPrint's Shop and Prusa Connect's farm
   orders are all moving onto the books' ground. Saying in writing where Khayt stops (cloud
   slicing, lights-out production, a connector for every marketplace) is cheaper now than
   after the next feature argues it again.
   - *Effort:* tiny. *Lane:* docs.

### Next reading

- Re-read the ❌ rows (CalcMyPrint, 3D Filament Profiles, Spoolara, PrintTrack, Bambu Farm
  Manager) from a session where headless Chrome is allowed. Leave Layova alone while its
  `robots.txt` excludes ClaudeBot.
- Confirm that Meshory is $39.99 after 7 Nov.
- Check whether SimplyPrint's Shop shipped with any invoicing.
- Check which five document languages FoxTrack has.

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog), [roadmap](https://foxtrack.studio/roadmap), [pricing](https://foxtrack.studio/pricing) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) ·
Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap), [AI agents](https://printago.io/features/ai-agents) ·
SimplyPrint [blog](https://simplyprint.io/blog), [pricing](https://simplyprint.io/pricing) ·
[PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) ·
Meshory [roadmap](https://meshory.com/roadmap) · [MeshVault](https://www.meshvault.app/) ·
Stimalo [pricing](https://stimalo.com/pricing) ·
FilaOps [releases](https://github.com/Blb3D/filaops/releases) ·
PrintStash [releases](https://github.com/xiao-villamor/PrintStash/releases) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · [PrintOps](https://github.com/ichwars/PrintOps) ·
[Printventory](https://printventory.com/) · [3DPCC](https://3dpcc.com) · Layers [plans](https://layers.app/plans) ·
[Quot3D](https://quot3d.pages.dev) · [SpoolDeck](https://spooldeck.com) · [Filaquote](https://apps.shopify.com/3d-print-quote) ·
[Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) · [FilaMan](https://filaman.app) ·
OctoPrint [releases](https://github.com/OctoPrint/OctoPrint/releases) · [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) ·
New: [3D Print Pricing](https://3dprintpricing.pro/) · [Manuflo](https://manuflo-9y7.pages.dev/) ·
[AutoQuote3D](https://autoquote3d.com/) · [Print Hive](https://printhiv3d.com/) · [O.D.I.N.](https://runsodin.pages.dev/) ·
[AutoPrintFarm](https://apps.shopify.com/autoprintfarm) · [PrintRegistry](https://github.com/AlpTekEU/PrintRegistry) ·
[PrintStream](https://github.com/PrintStreamApp/printstream) · [Trove](https://github.com/kurenn/trove) ·
[3D Print Pro (Product Hunt)](https://www.producthunt.com/posts/3d-print-pro-cost-fleet-manager)

*Caveat, as §5–§7: vendor pages read once, not hands-on evaluations. Enough to place a
product, not to trust a feature matrix.*

### Checked against main, 2026-11-07

- **AMS slot (idea 1): still a gap.** No `tray_type`, `tray_color`, `tray_uuid` or `tag_uid`
  anywhere in `lib/`, `renderer/`, `mac/KhaytCore/Sources` or `ios/`. Still blocked on a Bambu
  on the bench.
- **Money widget (idea 2): still a gap.** `ios/KhaytWidget/` has the queue widget, the print
  Live Activity and the Control Center controls; nothing shows takings, money owed or stock.
- **khayt-mcp books tools (idea 3): still untold.** khaytapp.com describes khayt-mcp only as
  letting "an AI assistant search your model library"; `mac/README.md` documents it the same way.
- **R10 (idea 4): done.** Drafted in the 2026-10-26 reading; the current text is
  [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md) (2026-11-04).

## Watch list additions — 2026-11-04 (Turki's links)

Turki sent eight links with the instruction "add any potential competition to the list even
if it's limited to a specific aspect". Most are not shop managers. Each one overlaps Khayt in
one narrow place: plate cycling, U1 fleet control, a farm queue, a cost calculator, spool
counting or order routing. Every claim about Khayt below was checked in `lib/` and
`mac/KhaytCore/Sources` before it was written down.

Three of the sites are single-page apps that render nothing without JavaScript (FlowQ, Print
Planner, and the Microsoft Store page as fetched). For FlowQ and Print Planner the text below
comes from **the strings in the app's own JavaScript bundle**. That shows what the app has
screens for, but not how well any of them work. The Store listing came from the Store's
product API.

| Product | What it is | Overlap with Khayt | Price / licence / maturity | Read? |
|---|---|---|---|---|
| [FARMONE 3D](https://farmone-cwu.pages.dev) | Italian browser tool. It merges several G-code files into one "farm file" that repeats each part N times, with a cooldown and a push-off ejection per part. Cooling waits are set by material and bed area. Profiles for Klipper, Marlin, Prusa and Bambu, plus custom ones. Runs only in the browser, has a safety checklist, and has a page of printer offers (no commission). | **Plate cycling / auto-eject.** Khayt has nothing like it. `lib/auto-dispatch.js` assumes that "none of the printers Khayt talks to can clear their own plate" and waits for a person to press *Bed is clear* (`bedClearedAt`). | No price shown. Licensed for personal use, including your own business. v1.0.0-alpha.2. | ✅ |
| [SnapCon](https://github.com/ezeitoun/SnapCon) | Local-first fleet manager built by someone running **25 Snapmaker U1s**. It has four dashboard views (cards, compact, camera grid, sortable list), a plate map for skipping objects mid-print, bulk bed heating with a stagger so a shared circuit doesn't trip, maintenance schedules with cost and warranty, Telegram/ntfy alerts, user roles with one-time codes, a Cloudflare-tunnel remote access option, an audit log, and Home Assistant. Its queue uses printer pools and can send N copies to every printer or spread them round-robin, with auto-balance between printers in a pool. A Bambu connector arrived in beta in 0.7.2. FlashForge, Creality and generic Moonraker connectors are experimental. | **U1 fleet monitoring and queue**, on the same printer Khayt has on the bench. Khayt already has object exclusion (`lib/exclude-object.js`), maintenance (`lib/maintenance.js`), Telegram/ntfy alerts (`lib/alert-routes.js`), an audit log (`lib/audit-log.js`), Home Assistant smart plugs (`lib/smart-plug.js`) and dispatch proposals (`lib/auto-dispatch.js`). **Not found in Khayt:** staggered bulk bed heating, and spreading N copies across a printer pool in one action. No invoices, quotes or customers. | Free, MIT, JavaScript. 19 stars, created 2026-07-08, pushed 2026-11-03, latest release v0.7.2 (2026-09-16). Buy-me-a-coffee. | ✅ README |
| [FlowQ](https://flowq.infinityflow3d.com/) (Infinity Flow 3D) | Cloud print-farm queue. Printers connect through Infinity Flow's own "tunnel" hardware (Hub, S1+) or a FlowQ Connect agent for Mac and Windows (Linux "coming soon"). Bundle strings include: an **auto-ejection G-code sequence builder**, Shopify and Etsy orders auto-queued through product/listing mappings, filament inventory and usage tracking, AMS tray mapping, Bambu and custom Klipper printers, maintenance windows, Zapier/Make/Open API, and a partner discount programme for paid plans. | **Queue plus auto-eject plus store-to-queue.** Khayt takes Shopify and Etsy orders through the import link (`lib/webstore-order.js`, `CloudIntake.swift`) and proposes dispatch, but has no ejection sequences. | Has "Plans & billing" and plan limits. **No price was visible.** Version unknown. | ⚠️ bundle strings only, page renders empty |
| [FoxTrack](https://foxtrack.studio/) | Re-read. It **resolved this time**; on 2026-10-11 it did not. Shop operations web app: quotes priced from costs that turn into orders and invoices, an order board and fulfilment queue, packing slips, spools with QR labels and automatic deduction, print hours and maintenance, live progress and cameras through the open-source FoxTrack Bridge (Bambu, Klipper, PrusaLink, OctoPrint), Telegram/Discord/email alerts, imports from CloudSlicer3D, Shopify, Etsy and WooCommerce, an AI assistant with your own key, and multi-currency tax labels. Founded by Caleb and Clarissa Ellis of the Fox & Train print shop, made in Singapore. | **The whole shop.** Still Khayt's closest direct competitor, as §0 and §7 say. Still no tax compliance (a tax label, not ZATCA). | Free (1 printer) / Pro $12/mo / Farm $39/mo, the same as §7. Some features are marked beta. | ✅ |
| [Printlooper](https://printlooper.com) | A marketplace with three sides. Designers upload STL/3MF files and earn royalties. Sellers list products (including through Shopify) without holding stock. Suppliers (print farms) declare their materials and lead times and get routed orders. It pays out through Stripe Connect and makes labels through Shippo. | **Order routing to print farms.** A Khayt shop could be a supplier on it. Khayt is not a marketplace. Khayt Vault and makerrun cover the designer side for Khayt's own users. | It links to a pricing page, but no figures were shown. Stage unknown. Stripe Connect is not available in Saudi Arabia. | ✅ home page only |
| [FlowForgeStudio](https://apps.microsoft.com/detail/9NLN89XTDLLK) | Windows price calculator and manager from a Dutch developer (publisher "FlowForgeStudio", support address at ziggo.nl). It computes cost from material, machine wear, electricity, labour and a failure margin, and suggests a price at a chosen margin. Runs locally with no account. Pro adds materials with multicolour costing, a file library, sending phone photos to the PC over home Wi-Fi, and an AI listing writer (MakerWorld titles and tags) with your own key. Dutch and English. | **Quoting / cost calculator.** Khayt's calculator already covers these inputs (`lib/calculator-cost.js`, `lib/depreciation.js`), and Khayt also has the job, invoice and VAT layer FlowForge lacks. | Free; Pro is a one-time in-app purchase (price not shown). Released 2026-09-29, no ratings yet. | ✅ Store product API |
| [Print Planner](https://print-planner-rho.vercel.app) | Small React + Firebase web app: a print queue with priorities, customers (including "VIP"), printers, a "Printer Performance" analytics page, alerts for job added/finished/failed and low filament, an API key, and a guest mode with demo data. | **Job queue / customers.** All of it is already in Khayt. | No price, no maker named. On a default `*.vercel.app` address: an early project. | ⚠️ bundle strings only, page renders empty |
| [FilAccount](https://github.com/CrashTestBrummy/filaccount) | Local-first filament inventory for Windows. The PC holds a SQLite database. A phone pairs over home Wi-Fi with a rotating code and works as the UPC/EAN label scanner, looking spools up in the bundled Open Filament Database. Manual usage and confirmed OrcaSlicer jobs deduct from stock. JSON backups include label photos. | **Filament accounting.** Khayt already has all of it: a barcode on the iPhone (`ios/KhaytCompanion/Models/ProductBarcode.swift`), the bundled OFD catalogue, and grams deducted from print actuals. | "Private beta, proprietary, all rights reserved" (no licence file). 0 stars, created and last pushed 2026-09-22. | ✅ README |
| [PrintTender](https://github.com/frankt2012/PrintTender) | Local-first printer maintenance tracker in Flutter, for macOS (not notarized) and Android, stored in SQLite. Printer inventory with a print-hour odometer, a seeded library of 58 tasks in nine categories, schedules every N print hours and/or every N months graded OK → due soon (85%) → overdue, a daily reminder notification, a maintenance log with parts and cost, JSON backup, and a year board of what was done and what is coming. | **Machine maintenance.** Khayt already schedules by print hours and/or days with a due-soon threshold (`lib/maintenance.js`) and logs maintenance cost per machine (`lib/maintenance-cost.js`). Khayt has no seeded task library and no year-board view. | MIT. 0 stars, created 2026-10-19, last pushed 2026-11-02. | ✅ README |
| [Printforge](https://crm.printforge.com.au/) | **Re-read; already in §7** (2026-10-10), and Turki heard of it as "coming". Unchanged in scope: an Australian web app (NSW, founder Daniel Scott) with STL/G-code costing, numbered quotes, GST/ABN invoices, a 7-stage kanban and farm calendar, a CRM, stock, and Shopify/Etsy/Xero/Stripe/Bambu/Home Assistant integrations. New since §7: cookie-cutter and clicker generators on paid plans, and prices offered in AUD, USD, EUR and GBP. | **The whole shop**, as §7 says. No ZATCA, EN only. Khayt's Xero support is a CSV export (`lib/accounting-export.js`), not a live sync. | Prices unchanged: free, then A$4 / 9 / 18 / 39 a month; 14-day Pro trial. | ⚠️ marketing page only |
| [FilaStash](https://littlecreative.agency/filastash/) | iPhone filament inventory from Little Inspiration Limited. Remaining weight from logged usage or a scale reading, a camera scan of the spool label to fill in its details, storage boxes, spending and colour insights, spools drawn in 3D, backup to Files or iCloud, and iCloud sync on Pro. No printer connection: usage is logged by hand. | **Filament inventory on the phone.** Khayt's iPhone companion already keeps spools, with barcode scanning and grams deducted from print actuals rather than logged by hand. FilaStash's 3D spool view and box locations are presentation Khayt does not have. | Free up to 20 spools; Pro US$4.99 once. v1.2.4 on 2026-10-23, 10 updates since 2026-09-15. | ⚠️ marketing page only |
| [3DPrinterOS](https://www.3dprinteros.com/) | Cloud fleet platform from 3D Control Systems Ltd for schools, universities, makerspaces, enterprises and farms. 200+ printer models (Bambu, Prusa, Ultimaker, Creality, Formlabs, MakerBot, Klipper) through a client on a PC or Raspberry Pi, shared queues with approvals, AutoQueue to free printers, cloud slicing in the browser, per-user and group permissions with quotas and hour or material limits, charging per gram, per job or flat through PaperCut, Stripe or CBORD with refunds for failed prints, "AI Print Guardian" camera failure detection that can pause, SSO, audit log, private-cloud and air-gapped installs. | **Fleet control and charging users for prints**, aimed at institutions rather than shops selling to customers. Khayt relays Bambu's own AI print-monitoring faults (`lib/bambu-faults.js`) but has no camera failure detection of its own, no cloud slicing and no per-user quotas. It has the customer, quote, invoice and VAT layer 3DPrinterOS lacks. | 14-day trial; plans for makers, schools, farms and enterprise, no prices published. Claims 2.5M+ users and 100K+ printers (the page also says 300K+ users). | ⚠️ marketing page only |

### Worth acting on

1. **Files that clear their own bed (FARMONE, FlowQ).** Two separate tools now ship
   push-off ejection G-code, so `auto-dispatch.js` is wrong to assume that *no* printer clears
   its plate. The small, safe step: let a job or file be marked "ejects itself", so that
   after it finishes, dispatch does not wait for a person to confirm the bed is clear.
   Writing ejection G-code inside Khayt is much bigger and riskier, because a bad push-off
   sequence damages a machine. Leave that to the tools above. Worth a ticket. It only
   matters to shops that run sweep sequences, and none of Khayt's known users do yet.
2. **SnapCon, as the U1 peer to watch.** It is free, MIT-licensed, local, and built on a
   25-printer U1 farm, the same printer Khayt treats as its bench. It has no shop layer, so it
   is a complement more than a rival. But a U1 farm choosing a dashboard will find it first.
   Two small ideas from it that Khayt lacks: **staggered bulk bed heating** (it keeps a shared
   circuit from tripping) and **N copies spread over a printer group in one action**. Neither
   is urgent.
3. Nothing else. FoxTrack is unchanged since §7. FlowForgeStudio, Print Planner and FilAccount
   are a subset of what Khayt already has. Printlooper is a marketplace that a Khayt shop
   would sell *through*, not a replacement for Khayt, and its payouts depend on Stripe, which
   is unavailable in Saudi Arabia.

*Caveat, as §5–§7: listing/marketing pages, READMEs and app-bundle strings, not hands-on
evaluations. They are enough to place a product, not to trust a feature matrix.*

### Follow-up, 2026-11-04

Turki asked for the five recommendations from this reading to be done:

1. **Bambu actuals** — in progress on its own branch; grams from the sliced 3MF, labelled as sliced, unverified on real hardware.
2. **"Clears its own plate"** — `clearsOwnBed` on a machine (lib/auto-dispatch.js, lib/machine-edit.js, the Mac machine sheet).
3. **A starter maintenance list** — 13 tasks in `lib/maintenance.js` (`STARTER_TASKS`), offered on the Mac's new-task sheet.
4. **R10 written** — [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md).
5. **Qoyod export — still blocked.** Qoyod's help centre publishes no invoice-import columns: the invoice import takes only the Excel template downloaded from the shop's own Qoyod account, with locked headers and account-filled dropdowns ([sales](https://www.qoyod.com/en/knowledge-base/how-to-import-sales-invoices-via-excel/), [purchases](https://www.qoyod.com/en/knowledge-base/how-to-import-purchase-invoices-via-excel/)). The journal-entry import lists its fields but needs the shop's own account codes and would land sales as entries, not invoices. `lib/accounting-export.js` already says so ("QOYOD IS DELIBERATELY ABSENT"). Unblocking it needs someone with a Qoyod account to download the templates.

## Weekly reading — 2026-11-08

The products in §0, §6, §7, the weekly entries and both watch lists were re-read from their own
pages with WebFetch on Turki's Mac, and the field was searched for new products. Every claim about
Khayt below was checked against `lib/`, `renderer/`, `mac/KhaytCore/Sources` and `ios/` on
`origin/main` (`0722627e`). Limits on this run:

- **Headless Chrome could not be used again.** The session's permissions refused the command, as
  on 2026-11-01. JavaScript-only pages are therefore marked ❌. They were not filled in from search
  snippets.
- **Layova was not read on purpose.** As on 2026-11-01, its `robots.txt` excludes ClaudeBot.
- Changelog dates that show no year are taken as 2026.

### What the 2026-10-26 and 2026-11-01 ranked ideas became

Checked in the code, not taken from commit titles:

| Idea | State | Where |
|---|---|---|
| Payment terms on the customer (10-26 idea 1) | **Shipped** (#2106) | `lib/payment-terms.js`, read by `receivables.js`, `payment-reminder.js` and `invoice-document.js` |
| Khayt as a "printer" in the slicer (10-26 idea 2) | **Shipped on the Mac** (#2107). **Not on Electron** | `LanServer+SlicerUpload.swift` answers `GET /api/version` and `POST /api/files/local`, files land in the "From slicer" inbox (`SlicerInbox.swift`), and `print=true` is ignored. `lib/lan-server.js` has no such route |
| Money on the iPhone Home Screen (11-01 idea 2) | **Shipped** (#2309) | `ios/KhaytWidget/KhaytMoneyWidget.swift`: today's takings, money owed, low spools; no sample figures |
| Tell people `khayt-mcp` reads the books (11-01 idea 3) | **Done in `mac/README.md`** ("Asking an assistant about the library and the books"). The website was not checked: `khayt-website/` is its own repository | `mac/README.md` |
| Read the Bambu AMS slot (11-01 idea 1) | **Still open**, still blocked on a Bambu | No `tray_type`, `tray_color`, `tray_uuid` or `tag_uid` anywhere in the four trees |

### Products already on the list

| Product | Change since 2026-11-01 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **The fastest mover again: eight dated releases.** **28 Oct:** cost fields explain "enter costs without VAT if you reclaim it". **29 Oct:** fleet, cameras and alarms views; Shelly/Tasmota/Kasa plugs; **the Bridge "virtual printer" accepts sliced files from OrcaSlicer and PrusaSlicer**; store orders routed to printers with matching loaded spools (Farm). **30 Oct:** energy use by day from smart plugs; **"Keep the queue going" — after each print the printer asks "Print done. Plate clear?" and sends the next job only on confirmation**; locations; **a setting that makes new quotes and invoices tax-exempt**; invoice a seller for selected orders; bulk mark sent/paid; revenue by seller. **2–3 Nov:** Bridge 2.5.2; SKU search; "For a seller, many orders" invoices; Shippo labels with tracking status. **4 Nov:** delete with a 9-second Undo; double-Save no longer duplicates invoices. **7 Nov:** planner priority and pause; Bridge 2.6.1 with its own queue. Prices not re-read this week. **Arabic appears nowhere in the changelog**; the "five document languages" are still not named. | ✅ |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | **30 Oct:** AMS HT, tool changers, MMU slots, grams per slot. **31 Oct:** order print time, time left and estimated finish, flagged against the due date; scheduled plate runs start within working hours and the agent waits for the real start. **2 Nov:** **skipped objects are counted, so a run keeps only good pieces, and the work order offers a one-click reprint of what is missing.** No price change listed. | ✅ |
| [Printago](https://printago.io/changelog) | **2 Nov: Printago Studio**, a browser slicer on the Bambu Studio and OrcaSlicer engines, for every organisation. [Roadmap](https://printago.io/roadmap): Reporting (incl. margins) still In Progress; **Part Estimation still Up Next; Quote Portal still Exploring**; new: Farmloop integration "for lights-out production" (Up Next), Part & SKU inventory (Exploring), a Shopify Canvas customiser (In Progress). Still nothing on invoicing, tax or MCP. | ✅ |
| [SimplyPrint](https://simplyprint.io/blog) | **The Shop has still not launched.** The newest post is still 15/10 ("a first look at the Shop"). | ✅ blog index only |
| [Meshory](https://meshory.com/) | **Still $34.99.** A "Halloween treat" banner moved the end of the early-access price to **8 Nov** (it said 7 Nov last week); $39.99 after. Languages EN/DE/FR/ES/PT-BR/IT. | ✅ |
| [MeshVault](https://www.meshvault.app/) | Desktop still $19.99; builds now v2.5.6.0 (Windows/Linux) and v2.5.5.1 (macOS). `.mvpack` model bundles. iOS still TestFlight. | ✅ |
| [Stimalo](https://stimalo.com/pricing) | Free "€0 forever"; Pro €5.99/mo or €59.90/yr. **A Black Friday offer, 40% off the first year until 30/11.** The "free for everyone until 31 Dec" line is no longer on the page. Still no customer invoicing listed. | ✅ |
| [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) | No new version: still 2026.10.01 (14 Oct). Arabic still listed; lifetime $39.99. | ✅ (second try; first was 429) |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | **v1.3.0 (7 Nov)**: **energy costed hour by hour at that hour's price**; cancelled prints charged by the share of filament actually fed; running prints priced from their spools; a job whose filament does not match the loaded tray is held for manual start; RFID spools reassign themselves. Daily build: "Any model" jobs go to the printer with the fewest print hours. | ⚠️ first 100k of 145k characters |
| [Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) | 1.1.91 (31 Oct), bug fixes only. Still no Arabic. | ✅ |
| [Layers](https://layers.app/plans) | Unchanged: $0 (5 orders) / $49 / $149. The plans page lists EN/FR/ES/PT/DE; §7's Arabic claim is still not re-confirmed from this page. | ✅ |
| [AutoQuote3D](https://autoquote3d.com/pricing) | Prices now on the page: **$25 / $50 / $175 per month**; invoicing with net terms from $50. Claude connector and ChatGPT app on every plan. Nothing on VAT. | ✅ |
| [Print Hive](https://printhiv3d.com/) | Unchanged: Free (2 printers) / $19 / $49 / $99, MCP control, no costing or invoices. | ✅ |
| [3D Print Pricing](https://3dprintpricing.pro/) | Now **v11.3.0**. Prices shown are 0 / 44 / 74 / 300 / 500 ₽ a month (the 11-01 entry gave a 0–500 ₽ range). Tax modes and the Russian document set unchanged. Marketplace connectors (Ozon, Wildberries, Yandex Market, Avito) are in beta. | ✅ |
| [Manuflo](https://manuflo-9y7.pages.dev/) | Free / $19 / $39 confirmed. Still no tax. The page lists cloud slicing (not noted on 11-01, so possibly not new). | ✅ |
| [O.D.I.N.](https://runsodin.pages.dev/) | v1.0.2 "Public release". Pro $20/mo or $200/yr; an Education tier at $300/yr. "Tracks costs, not taxes"; exports to QuickBooks/Xero. | ✅ |
| [Quot3D](https://quot3d.pages.dev), [SpoolDeck](https://spooldeck.com), [3DPCC](https://3dpcc.com), [Printventory](https://printventory.com/), [Printforge](https://crm.printforge.com.au/), [FARMONE 3D](https://farmone-cwu.pages.dev) | No change that matters. SpoolDeck is still v0.1 with GST invoicing "being built". FARMONE is still v1.0.0-alpha.2. | ✅ |
| [FilaOps](https://github.com/Blb3D/filaops/releases), [PrintStash](https://github.com/xiao-villamor/PrintStash/releases), [SnapCon](https://github.com/ezeitoun/SnapCon/releases), [OctoPrint](https://github.com/OctoPrint/OctoPrint/releases) | **No release since the last reading.** Latest: FilaOps v4.3.2 (19 Oct), PrintStash v0.15.1 (29 Oct), SnapCon v0.7.2 (16 Sep), OctoPrint 2.0.0rc7 (20 Oct; stable 1.11.8). | ✅ |
| [Prusa Connect Farm](https://www.prusa3d.com/p/prusa-farm/) | Same page as last week: orders routed by loaded material; Pro AFS removes parts; cloud, on-prem or local. No prices, no costing or invoicing. | ⚠️ undated |
| Watchtower, Spoolara, CalcMyPrint, 3D Filament Profiles, FlowQ, Print Planner, PrintTrack | WebFetch returned only a title (Watchtower) or was not retried, because these need JavaScript and Chrome was refused | ❌ |
| Layova | `robots.txt` excludes ClaudeBot | ❌ not read on purpose |
| Bambu Farm Manager, BuildBee, Print&Go, 3DiWell, RIGHTPrint | Not retried: unreadable in every run since §7 | ❌ |
| 3DPBOSS, Print Farm Manager, MakerQuote, PrintPulse, Prinate, Quote3D, 3DPPC, 3D Price Lab, MeshTune, STLMaid, Obloid, 3dPrintOps, 3D Print Cost, Spool cost calculator, Daedalus, CalcuMake, Filaquote, FilaMan, FlowForgeStudio, FilAccount, PrintTender, FilaStash, Printlooper, 3DPrinterOS, PrintRegistry, PrintStream, Trove, Repetier, 3DQue | **Not re-read this week.** None had a dated change in the 11-01 or 11-04 readings; they are left for the next full pass | ❌ not re-read |

There were no shutdowns. **No product added ZATCA, Saudi e-invoicing or Arabic.**

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [PolymagicPrice](https://polymagicprice.rphobbyist.com) (RP Hobbyist) | Local-first, in-browser quoting and shop tool: FDM and resin calculators reading G-code/3MF/CXDLPV4, spool stock with a shortfall warning, a capacity planner, a customer CRM with lifetime value, a kanban, AI price hints through a local Ollama. A desktop build on GitHub. **No tax or invoicing stated.** Announced 10 Jan 2026, so new to this list rather than new to the market. | Free, AGPLv3 | ✅ site; features also from [its blog post](https://portfolio-test-cx5.pages.dev/blogs/quit-guessing-your-profits-the-os-for-3d-printing-business-success/) |
| [3D Print Calculator and invoise program](https://www.producthunt.com/p/3d-print-calculator-and-invoise-program) | Cost calculator plus quotes and invoices, by a Norwegian maker for their own sales. No site link, no tax mentioned. About 8 months old. | Paid "Pro" tier, price not shown | ⚠️ Product Hunt thread only |
| [Filament Flow](https://www.producthunt.com/p/filament-flow) | Spool and project cost tracking by the gram. No platform, price or site given. | — | ⚠️ Product Hunt thread only |

Searches also surfaced 3D Systems' **AddiTrak** (on-premises enterprise fleet software) and
Sculpteo's **Fabpilot**; both are industrial and outside Khayt's buyer, so they were not read.

**Reddit could not be read again.** Site-limited searches for r/3dprintingbusiness and
r/PrintFarm returned no threads, and Chrome was unavailable. **Saudi / Arabic: none found
again.** An Arabic and an English query found only general ZATCA tools (Shopify's ZATCA Tools
and QuiXcel connector, Zoho Books), Daftra's print-shop module (traditional printing, not 3D),
and Immensa's in-house inventory system, which is not for sale.

### The finding: FoxTrack built Khayt's last two ideas in a week, and still has no tax

Between 29 Oct and 7 Nov FoxTrack shipped a slicer "virtual printer" (Khayt's 10-26 idea 2,
shipped on the Mac in #2107), a plate-clear prompt before the next job (Khayt's `bedClearedAt`
rule from R10.2), energy from smart plugs, delete-with-Undo and a tax-exempt switch. It is now
closer to Khayt's surface than any other product, and it ships weekly. What it still does not
do is the part Khayt is built on: its tax is a label and a switch, not ZATCA, and Arabic
appears nowhere in its changelog.

The other movement is toward **piece-level truth on the plate**. 3D Print Manager now counts a
skipped object as a missing piece and offers to reprint just that piece; Bambuddy charges a
cancelled print only the filament it actually fed. Khayt can already skip an object on Klipper
(`lib/exclude-object.js`) and already charges a failed print only its used grams
(`lib/qc-failure.js`), but the first does not reach the order (see the gaps).

Printago went the other way, into cloud slicing (Printago Studio). That is the line R10.1
says Khayt will not cross, so it is noted, not chased.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| A "virtual printer" for slicer uploads | FoxTrack Bridge (29 Oct) | `LanServer+SlicerUpload.swift` (#2107), Mac only |
| "Plate clear?" before the next job | FoxTrack (30 Oct) | `bedClearedAt` in `lib/auto-dispatch.js` (R10.2) |
| Routing store orders to printers with the right spool loaded | FoxTrack (29 Oct), Bambuddy | `lib/auto-dispatch.js`, `lib/scheduling.js` (by material and colour) |
| Energy cost from smart plugs | FoxTrack (30 Oct) | `lib/print-energy.js` meters each print from the plug's readings; only a by-day energy report was not found |
| Undo after an edit | FoxTrack (4 Nov) | Undo toasts on status moves (`renderer/order-flows.js`, `runStatusEffects`); whether every *delete* offers Undo was not checked |
| Estimated finish against the due date | 3D Print Manager (31 Oct) | `lib/capacity.js` answers with a date; `lib/scheduling.js` sorts by `dueDate`. An "at risk" flag per order was not found (`atRisk` matches nothing) |
| A cancelled/failed print charged only what it used | Bambuddy (7 Nov) | `lib/qc-failure.js` → `deductActual` with the failed attempt's grams |
| Payment terms and net-terms invoicing | AutoQuote3D | `lib/payment-terms.js` (#2106) |
| Hourly energy price | Bambuddy (7 Nov) | **Not a false alarm, still a gap** — listed below |

### Verified gaps

- **Skipping an object does not reach the order.** `exclude-object.js` is called from
  `renderer/machines.js` and `PrinterControl.swift`, and nothing else reads an exclusion:
  `excludedObjects`/`skippedObjects` match only the module itself. So a 12-part plate with one
  part dropped still completes as 12 good pieces, and nobody is offered a reprint of the one.
  3D Print Manager shipped exactly this on 2 Nov.
- **One VAT rate for every sale; no exempt or zero-rated document.** `lib/vat-return.js` says
  so in its own output: "Khayt applies one rate to every sale, so a shop with mixed or exempt
  rating must split these figures itself." `exempt`, `zeroRated` and `taxExempt` match nothing
  on the sales side in the four trees. FoxTrack added a tax-exempt switch on 30 Oct. *For a
  Saudi shop this matters for exports to customers outside the Kingdom; which ZATCA category a
  given sale needs was **not** checked this run, so this is ranked as research first.*
- **One tax invoice per order; no single invoice for many orders.** Invoices are per order
  (`lib/invoice-document.js`); `lib/shop-documents.js` has a client *statement*
  (`clientStatementHtml`) but no invoice that covers several orders. FoxTrack added "For a
  seller, many orders" on 2 Nov. Now that Khayt has payment terms, a company on net 30 that
  orders weekly gets four invoices a month.
- **Slicer upload is Mac-only.** `lib/lan-server.js` has no `/api/version` or
  `/api/files/local`, so a Windows shop cannot add Khayt as a printer in its slicer.
- **One electricity rate.** Unchanged from 2026-11-01: no time-of-use in `lib/print-energy.js`.
  Bambuddy now prices energy hour by hour. *Still unranked: whether Saudi commercial tariffs
  vary by hour was not checked.*
- Unchanged: the Bambu AMS slot (11-01 idea 1) and Bambu actuals, both blocked on hardware.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English.

1. **A skipped object becomes a missing piece on the order.**
   - *What:* when the shop excludes an object, record it against the running job; at the end
     the job completes with N − k good pieces, the order shows what is short, and "Reprint the
     missing k" makes a job for exactly those.
   - *Why:* it is the honest count, it is the same discipline as R3 (measured, not assumed),
     and the printer on Khayt's bench — the U1, one model per head — is where it happens most.
     3D Print Manager shipped it this week.
   - *Effort:* small to medium. The exclusion already happens; it needs a record on the job,
     a completion rule in lib and a reprint action. *Lanes:* lib, then Mac, then Electron.
2. **One invoice for several orders of the same customer.**
   - *What:* pick a customer's delivered, uninvoiced orders for a period and issue one ZATCA
     invoice with a line per order, due by the customer's payment terms.
   - *Why:* payment terms (#2106) brought in exactly the customers — companies, schools,
     government — who expect one monthly invoice, not one per job.
   - *Effort:* medium: the invoice number, VAT and QR must be issued once, and each order
     must then read as invoiced, not as owing twice. *Lanes:* lib, then Mac, then Electron.
3. **Find out which sales need a zero-rated or exempt VAT line, then add it per document.**
   - *What:* read ZATCA's rules for exports and out-of-scope sales first; only then add a
     per-quote/invoice VAT category that the invoice, the QR and `vat-return.js` all read.
   - *Why:* today a shop selling to a customer abroad either charges 15% wrongly or edits the
     return by hand, and `vat-return.js` already tells it so.
   - *Effort:* research small; build medium. *Lane:* lib first.
4. **Bring the slicer inbox to Electron.** The Mac's route rules are written down in
   `LanServer+SlicerUpload.swift`; `lib/lan-server.js` would answer the same two routes.
   *Effort:* small to medium. *Lane:* Electron.
5. Unchanged and blocked on a Bambu: the AMS slot and Bambu actuals.

### Deliberately not doing

- **A browser slicer** (Printago Studio). R10.1: slicing runs on the shop's own machine.
- **Lights-out production** (Printago's Farmloop integration). R10.2.
- **Russian-style marketplace connectors** (3D Print Pricing's Ozon/Wildberries). R10.3.

### Next reading

- Re-read the ❌ rows with headless Chrome allowed: Watchtower (has it shipped, and its real
  prices), Spoolara, CalcMyPrint, 3D Filament Profiles, FlowQ.
- Re-read the "not re-read" block in full.
- Confirm Meshory is $39.99 after 8 Nov, and whether SimplyPrint's Shop launched.
- Name FoxTrack's five document languages.

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) ·
Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [blog](https://simplyprint.io/blog) · [Meshory](https://meshory.com/) ·
[MeshVault](https://www.meshvault.app/) · Stimalo [pricing](https://stimalo.com/pricing) ·
[PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) ·
[Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) · Layers [plans](https://layers.app/plans) ·
AutoQuote3D [pricing](https://autoquote3d.com/pricing) · [Print Hive](https://printhiv3d.com/) ·
[3D Print Pricing](https://3dprintpricing.pro/) · [Manuflo](https://manuflo-9y7.pages.dev/) ·
[O.D.I.N.](https://runsodin.pages.dev/) · [Quot3D](https://quot3d.pages.dev) · [SpoolDeck](https://spooldeck.com) ·
[3DPCC](https://3dpcc.com) · [Printventory](https://printventory.com/) · [Printforge](https://crm.printforge.com.au/) ·
[FARMONE 3D](https://farmone-cwu.pages.dev) · FilaOps [releases](https://github.com/Blb3D/filaops/releases) ·
PrintStash [releases](https://github.com/xiao-villamor/PrintStash/releases) ·
SnapCon [releases](https://github.com/ezeitoun/SnapCon/releases) ·
OctoPrint [releases](https://github.com/OctoPrint/OctoPrint/releases) · [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) ·
New: [PolymagicPrice](https://polymagicprice.rphobbyist.com) ·
[3D Print Calculator and invoise program](https://www.producthunt.com/p/3d-print-calculator-and-invoise-program) ·
[Filament Flow](https://www.producthunt.com/p/filament-flow)

*Caveat, as §5–§7: vendor pages read once through a summarising fetch, not hands-on
evaluations. Enough to place a product, not to trust a feature matrix.*

## Weekly reading — 2026-11-15

This run re-read every product in §0, §6, §7, the weekly entries and both watch lists, and
searched for new products. It ran on Turki's Mac. Every claim about Khayt below was checked in
`lib/`, `renderer/`, `mac/KhaytCore/Sources` and `ios/` on `origin/main` (`b6a5e1973`).

**Limits on this run:**

- Three parallel readers used WebFetch and the GitHub API. Their sessions could not run headless
  Chrome, so the JavaScript-only pages were rendered afterwards from the main session, in a
  throwaway profile. Those rows are marked "rendered".
- **Reddit was not read.** WebFetch refuses reddit.com and old.reddit.com, and Chrome was not
  tried on it this run. So again nothing is known about what r/3dprintingbusiness, r/PrintFarm
  or r/3Dprinting say they use.
- **Layova was not read on purpose**, because its `robots.txt` still excludes ClaudeBot.

### What the 2026-11-01 ranked ideas became

| 2026-11-01 idea | State | Where |
|---|---|---|
| 1. Read the AMS slot from the Bambu report | **Open, still blocked on hardware** | No `tray_type`, `tray_color`, `tray_uuid` or `tag_uid` in any of the four trees. `remain` appears only as print time remaining (`lib/bambu-report.js` line 41) |
| 2. The shop's money on the iPhone Home Screen | **Shipped** (#2309, 2026-11-07) | `ios/KhaytWidget/MoneyWidgetViews.swift`; widgets also show how old their figures are (`WidgetFreshness.swift`) |
| 3. Tell people that `khayt-mcp` reads the books | **Half done** | `mac/README.md` lists all eight tools with the five books tools (line 1706 on). Its opening line (1685) still calls it a server "over the shop's model library". The website is its own repository and was not checked |
| 4. Write R10 | **Done** (2026-11-04) | [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md) |

Three ideas from the 2026-10-26 reading had also landed in the code without the doc saying so:

- **Payment terms per customer:** #2106 (`lib/payment-terms.js`, `PaymentTerms.swift`).
- **Khayt as a printer in the slicer:** #2107. `LanServer.swift` answers `/api/version` and
  `POST /api/files/local` once a slicer key exists.
- **A quote form for the shop's own store:** #2083 (`QuoteFormEmbed.swift`). It is built, but
  the cloud keeps it **switched off** (`QUOTE_EMBED_ENABLED`) until the privacy policy covers it.

**Picture search in the library** (2026-10-26, idea 3) is still open: no `VNClassifyImage` or
feature-print code in `mac/` or `ios/`.

### Products already on the list

| Product | Change since 2026-11-01 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **The fastest mover again.** Prices unchanged: Free, $12 and $39. Changelog entries:<br>• **2 Nov:** one invoice can bill a seller for many orders.<br>• **3 Nov:** carrier tracking on labels; a delivered parcel marks the order Received.<br>• **7 Nov:** Bridge 2.6.1 with a print queue and backup.<br>• **9 Nov:** restock runs; quote tags carry over to orders.<br>• **10 Nov:** order import grouped by order number; a Print menu with job sheets, packing slips, item cards and labels.<br>Late October: Shippo, ShipStation and EasyPost labels in beta, a tax-exempt switch, invoices marked sent or paid in bulk.<br>**Help pages:** a **UBL XML e-invoice download** and an "Apply tax to shipping" switch.<br>**Open question answered:** the five document languages are **EN/FR/DE/ES/NL, and Arabic is not one of them.** No RTL appears anywhere on the site.<br>The `/roadmap` page now returns 404. | ✅ (roadmap ❌ 404) |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | The top tiers are renamed FARM Core (€19.99) and FARM Connect (€39.99).<br>• **31 Oct:** print time and expected finish per order; a scheduled run waits for the printer's real start.<br>• **1 Nov:** the finish time is coloured against the due date.<br>• **2 Nov:** **objects skipped mid-print are counted, with a one-click reprint of the missing pieces.**<br>Still HR/EN/DE. Bambu is still read through Bambu Cloud. | ✅ |
| [Printago](https://printago.io/changelog) | **2 Nov: Printago Studio**, a full slicer in the browser on the Bambu Studio and OrcaSlicer engines. On the [roadmap](https://printago.io/roadmap), Reporting is still In Progress, Part Estimation is still Up Next, and Quote Portal and Part & SKU Inventory are Exploring. Still no invoicing or tax. | ✅ |
| [SimplyPrint](https://simplyprint.io/blog) | **The Shop has still not launched.** The newest post is still 15 Oct, and `/shop` returns 404. Prices unchanged. No invoicing or tax anywhere. | ✅ |
| [Meshory](https://meshory.com/roadmap) | **Confirmed at $39.99** ("Early access ended Nov 7"). **v1.13 (8 Nov):** imports from Patreon, MakerWorld and Printables, model sets, print history, and six UI languages (no Arabic). **An MCP server is "In progress"**, and filament inventory is "Planned". | ✅ |
| [MeshVault](https://www.meshvault.app/) | Downloads now point to **v2.6.1.0** (was v2.5.0.1). The page shows the desktop price as **A$19.99**, so the "USD $19.99" of 2026-10-26 may have been a regional rendering. The iOS app is still on TestFlight. | ✅ |
| [Stimalo](https://stimalo.com/pricing) | Black Friday: 40% off the first year of Pro until 30 Nov. The page counts 3,345 registered makers, 251 of them on Find a Maker. Still EN/IT. | ✅ |
| [FilaOps](https://github.com/Blb3D/filaops/releases) | **v4.4.0 (12 Nov):** planned orders release into production orders (behind a flag), and a Print Batches page that needs non-Core features. No PRO release note. | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | **v1.3.0 (7 Nov) adds costing:** wear per printing hour, **hourly electricity prices from a Home Assistant sensor**, and Recalculate Costs. It also unassigns AMS spools, and returns RFID spools automatically. **v1.3.1 (11 Nov):** "any model" jobs go to the printer with the fewest print hours. Still no invoicing or VAT. | ✅ GitHub API |
| [PrintOps](https://github.com/ichwars/PrintOps) | v1.2.8.3 (12 Nov): Bambuddy integration work and six dependency vulnerabilities fixed. | ✅ GitHub API |
| [Watchtower](https://watchtower3d.com/pricing) | **The tier prices are now on its own site**, so they no longer rest on competitors' comparison pages. Kickstarter price / retail, one-time: Hobby $59 / $99 (5 printers), Basic $119 / $199 (10), Pro $209 / $349 (15), Farm $359 / $599 (25), Farm Plus $539 / $899 (50), Farm Ultra $809 / $1,349 (100). **Basic adds "AI spaghetti detection", "Automatic part ejection" and "Auto-ready between jobs".** Pro adds Etsy and Shopify plus a "farm agent (text based queries and control)". Its home page still says "Live Now On Kickstarter". Still no costing beyond fleet analytics, and no quotes or invoices. | ✅ rendered |
| [Spoolara](https://spoolara.com/) | **First full read of its own page.** Hobbyist $9.99/mo billed yearly ($14.99 monthly), Maker $19.99 ($29.99). The desktop app is still "Coming soon", and Enterprise "for studios, shops and teams" is still "Coming soon". The Inventory Manager tracks spools, resin, nozzles, plates and tools with low-stock flags. Still sells files, not prints. No orders, invoices or tax. | ✅ rendered |
| [CalcMyPrint](https://calcmyprint.com/) | **First rendered read** (§7 had only its JS bundle). A costing and inventory tool: product recipes, G-code import, depreciation, defect rate, FDM and SLA, supplies. Web, iOS and Android. "Hobby plan is free during Beta!" Still no invoicing, tax or languages beyond English. | ✅ rendered |
| [PrintTender](https://github.com/frankt2012/PrintTender) | v1.1.0 (2 Nov) adds an Android tablet layout; v1.3.0 (6 Nov) adds update checks. | ✅ GitHub API |
| [FilaStash](https://littlecreative.agency/filastash/) | 1.2.6 (5 Nov): Traditional Chinese, hex colours, VoiceOver. | ✅ |
| [Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) | 1.1.91 (31 Oct), bug fixes only. | ✅ |
| [PrintStream](https://github.com/PrintStreamApp/printstream) | v1.3.19–1.3.22 (2–13 Nov), dispatch fixes only. | ✅ GitHub API |
| [O.D.I.N.](https://runsodin.pages.dev/) | **The site no longer resolves** (DNS failure, twice). It may have moved or shut down; re-check next week. | ❌ ENOTFOUND |
| [CalcuMake](https://github.com/cmbaldwin/calcumake) | calcumake.com does not resolve. The repo has had only security bumps (23–24 Oct) and no feature work since May. | ⚠️ repo only |
| PrintMate, Layers, Printforge CRM, 3DPCC, Manuflo, 3D Print Pricing, Quot3D, SpoolDeck, Filaquote, AutoQuote3D, MakerQuote.IO, Prinate, PrintPulse, 3DPBOSS, Print Farm Manager, Printventory, PrintStash, SnapCon, FARMONE 3D, Printlooper, FlowForgeStudio, FilAccount, Print Hive, AutoPrintFarm, PrintRegistry, Trove, FilaMan, Spool cost calculator, 3dPrintOps, OctoPrint, Prusa Connect Farm, 3DPrinterOS, Quote3D, 3D Price Lab, 3DPPC, MeshTune, Daedalus | **No change that matters.** OctoPrint 2.0 is still at rc7. PrintMate is still at 2026.10.01, with Arabic and a VAT field. Quote3D's pricing page and its FAQ disagree about the free plan. | ✅ |
| OctoFarm | Still dead: last push May 2023. | ✅ |
| FlowQ | Login wall; the rendered page shows only usage counters. | ⚠️ rendered, login wall |
| 3D Filament Profiles | 429 to WebFetch, and **403 Forbidden** even when rendered in Chrome. | ❌ |
| Print Planner, Bambu Farm Manager, PrintTrack (main page) | Title only, 402, or not rendered this run. | ❌ |
| STLMaid, Obloid, BuildBee, Print&Go, 3DiWell, RIGHTPrint | Not found or not read again. | ❌ |
| Layova | `robots.txt` blocks ClaudeBot. | ❌ not read on purpose |

**No shutdowns confirmed** (O.D.I.N. is only unresolved). **No product added ZATCA, Saudi
e-invoicing or Arabic.** FoxTrack's document languages, the open question from last week, turn out
to exclude Arabic.

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [3D Print Farm](https://www.3dprint.farm/) ("a 3D Print Land product", UK) | **Shop and farm desktop app**, Windows plus Android. Imports orders from eight stores, including TikTok Shop UK, plus CSV. Assigns them to printers by "production recipes". **QC sign-off per unit, where a rejection creates a linked reprint.** LAN control of Bambu, PrusaLink, OctoPrint, Klipper and Elegoo. Material reservations, a read-only workshop wall display, signed local webhooks, and roles. Screenshots show v0.0.2. No invoicing or tax on the page. | Free (3 printers) / £5 / £15 / from £39 a month | ✅ home and /pricing |
| [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) | **iPhone seller-profit app.** A profit "receipt" per order with the whole Etsy and eBay fee stack, ad fees included. **Reads print time and grams from a camera photo of the slicer screen.** Barcode spools, sales at fairs, a "what to print next" list, stock forecasts, widgets. v1.1.4 (14 Sep) to v1.5.1 (Nov). EN/DE/ES, no invoicing. | Free; Pro $17.99/mo, $149.99/yr or $349 lifetime | ✅ App Store |
| [Printfarm](https://www.printfarm.tools/) | **Filament, cost and catalogue tool.** **Imports a supplier's PDF invoice, matches its lines to catalogue filaments and creates the spools.** Spools by room, rack and shelf; AMS slots; drying cycles; reel tare; Square consignment import. Private beta with a waitlist. | Free in beta | ✅ |
| [Artisan Hub](https://github.com/norjms/artisan-hub) | Self-hosted shop hub (AGPL): models as products with a bill of materials, a **licence check before a model can be listed for sale**, Woo, Shopify and Etsy with pooled stock, a farm queue, Spoolman and InvenTree, MCP. Created 10 Nov 2026. | Free | ✅ README |
| [FarmSlicer](https://farmslicer.com) | Self-hosted OrcaSlicer plus farm manager (AGPL). It **holds a plate whose G-code does not fit the printer model** for an admin to approve. Repo created 26 Oct 2026. | Free | ✅ |
| [BamDude](https://bamdude.top) | Bambu farm manager (AGPL): a virtual printer for the slicer, staggered starts, swap mode for A1s, a Telegram bot, Prometheus. OrcaSlicer plugin on 5 Nov 2026. No costs or invoicing. | Free | ✅ |
| [Pocket Print Farm](https://github.com/abjelosevic88/pocket-homelab-print-farm) | Single-binary Go farm manager: cost per print with a suggested price, and a draft invoice through a sibling app. 1 commit, 11 Nov 2026. | MIT | ✅ README |
| Older, first seen this week: [3D Print Desk](https://3dprintdesk.com) (South Africa: CRM with health scores, **quotes tracked as sent, viewed and accepted**, $0 / $19), [Calcura3D](https://www.calcura3d.com/en) (quote-open notifications, $39), [LayerMath](https://layermath.com) (UK: back-solves a listing price from a target margin; UK/EU VAT and reverse charge), [3D PrintForce](https://3dprintforce.com) (fee profiles, Etsy, SimplyPrint routing) | Quote and pricing tools | mixed | ✅ (3D Print Desk through its `/llms.txt`) |
| Small GitHub projects, Oct–Nov 2026: farmhand, Open3DFarmManager, Overprint, local-print-factory, LayerPal and flibuddy (iPhone and Flipper apps for Bambuddy), FilMaNH (Bambu spool manager in 7 languages; *much more since, see the correction of 2026-12-27*), two OrcaSlicer quoting services | Farm and monitoring only | free | ✅ READMEs |

**Saudi / Arabic: none again.** Arabic and English queries found only Pea3D (free Arabic web
cost calculators: no SAR, no VAT, no shop features), Khamsat freelancer listings, and Saudi service
bureaus (NAMI, Abaad, Immensa). Arabic shop software is still Layers, PrintMate, CalcuMake (whose
site is now down) and the Spool cost calculator, and **none of them does ZATCA**.

### The finding: the open-source Bambu tools started costing, and the field is still tax-blind

- **Bambuddy now costs prints:** wear per hour, and hourly electricity from Home Assistant. With
  PrintOps and FilMaNH, the self-hosted Bambu crowd now does what Printago and SimplyPrint did in
  October, which is to put a cost on each print. **Nobody in that group invoices** (true in November; FilMaNH does since 12 December, see 2026-12-27).
- **The automation tools moved again on Khayt's R10 lines, not on books:**
  - Printago now slices in the browser (R10.1).
  - Watchtower sells part ejection and "auto-ready between jobs" on its second-cheapest tier (R10.2).
  - Watchtower's farm agent takes control by text (R10.4).

  Khayt's answers are already written down: `clearsOwnBed` (2026-11-04) covers the honest part
  of "auto-ready", and the rest is declined in [KHAYT-AUTOMATION-LINE.md](./KHAYT-AUTOMATION-LINE.md).
- **Khayt's agent lead narrows.** Meshory's MCP server is in progress, and Artisan Hub, Print Hive
  and Printventory already ship one. None of them exposes invoices or receivables.
- **New tax engines appeared, none of them Saudi.** FoxTrack added a UBL e-invoice download and
  a tax-exempt switch, and LayerMath handles UK/EU reverse charge. Both are Europe-shaped, and
  ZATCA is still Khayt's alone.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| QC sign-off with a linked reprint | 3D Print Farm | `lib/reprint.js`, shared by both apps, and `lib/qc-failure.js` |
| Material reserved against orders | 3D Print Farm | `committedByItem` in `lib/reorder.js` (§7) |
| A read-only wall display | 3D Print Farm, Artisan Hub | `ShopFloor.swift`, `Kiosk.swift` |
| Signed outbound webhooks | 3D Print Farm | `lib/webhook-send.js`: `X-Khayt-Signature` (HMAC-SHA256 of the body) and a timestamped `-V2` |
| A licence check before selling a model | Artisan Hub | `ModelLicence.swift` (`sellable`). It **warns** on NonCommercial; it does not block |
| The whole marketplace fee stack in profit | SpoolPilot, 3D PrintForce | `lib/platform-fees.js`, grossed up into the price since October |
| A price worked back from a target margin after fees | LayerMath | the gross-up in `lib/pricing.js` and `lib/platform-fees.js`; `BreakEven.swift` |
| "What to print next" | SpoolPilot | Print next (#2057) and Next up (#2245) |
| Drying cycles and reel tare | Printfarm | `FilamentDryness.swift`; tare in `lib/filament-catalog.js` and `lib/spoolman-import.js` |
| A tax-exempt sale | FoxTrack | `lib/vat-return.js` has a zero-rated box. Khayt applies **one shop-level rate** on purpose, and says so on the return (line 164) |
| Tax on shipping | FoxTrack | Shipping is a line inside the price (`lib/pricing.js` line 186), so VAT is charged on it with everything else; there is nothing to switch |
| Billing one customer for many orders | FoxTrack (2 Nov) | A customer statement (`renderer/clients.js`, "Print statement"). One *tax invoice* covering several orders was not looked for further |
| Sending from the slicer | BamDude, Watchtower | #2107 (Mac) |
| A Telegram channel | BamDude | `lib/telegram-message.js` (outbound alerts; there is no inbound bot) |

### Verified gaps

- **An object skipped mid-print is not booked on the job.**
  - `lib/exclude-object.js` excludes an object on Klipper. Its own header says an object dropped by
    mistake "is scrap, and the shop finds out at the end".
  - The Mac (`PrinterControl.swift`) and the desktop (`renderer/machines.js`) send the command.
  - Nothing records the excluded object against the job. `lib/order-*.js`, `lib/printer-actuals.js`
    and `lib/qc-*.js` never mention it, and `lib/reprint.js` reprints a whole job, with no quantity.
  - So a 4-part U1 plate with one part excluded completes as if all four were made.
  - 3D Print Manager shipped counting skipped objects with a reprint of only the missing pieces
    (2 Nov).
- **Whether the customer opened a quote is not recorded.** No `viewedAt` or similar exists in
  `lib/`, `renderer/`, `mac/KhaytCore/Sources` or `ios/`, so `lib/quote-followup.js` follows up
  without knowing. 3D Print Desk and Calcura3D both track it. *The Cloud's portal is its own
  repository and was not checked*; it may log views that the apps do not read.
- **No download of an invoice's UBL XML.**
  - Khayt builds the ZATCA UBL XML: `renderer/invoicing.js` is the only source file with
    `cbc:`/`urn:oasis`. `ZatcaSubmit.swift` carries the Phase 2 submission rules.
  - Nothing saves that XML for the shop or its accountant. A search for `.xml` exports finds only
    3MF and Orca files.
  - FoxTrack offers the download.
  - *Not ranked high:* whether a Saudi B2B buyer or accountant asks for the XML was not checked.
- **A supplier's PDF invoice does not become spools.** Khayt reads the ZATCA QR on a receipt into
  an expense (§7 idea 1) and matches a supplier invoice to its purchase order
  (`lib/supplier-invoice.js`). Nothing parses a PDF's lines, and a ZATCA QR carries no lines.
  Printfarm does this. It needs line OCR, the guesswork §7 avoided, so it is not ranked.
- **Photo of the slicer screen → grams and time** (SpoolPilot). Not in Khayt. A 3MF or G-code
  file already gives the exact figures (R1), and #2107 sends them straight from the slicer, so
  this is not ranked.
- **Hourly electricity prices** (Bambuddy, and two iOS apps on 2026-11-01). Still one tariff in
  `lib/print-energy.js`. Still unranked, because whether Saudi commercial tariffs vary by hour was
  not checked.
- Unchanged: the AMS slot (blocked on hardware), and picture search in the library.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English.

1. **Book an excluded object on the job, and offer to reprint only the missing pieces.**
   - *What:* when an object is excluded, record its name and count on the job, and show it on
     completion as "3 of 4 made". Then offer a linked reprint (`lib/reprint.js`) for the missing
     quantity only. The excluded part's filament goes to waste, as `qc-failure.js` already books a
     failure.
   - *Why:* this is the U1 case that `exclude-object.js` was written for. Without it the job's
     piece count and cost per piece are wrong in exactly the moment the feature saves the plate.
     3D Print Manager shipped it on 2 Nov.
   - **Not blocked on hardware:** the U1 on the bench runs Klipper.
   - *Effort:* small to medium. *Lanes:* lib (`exclude-object` → order record, then `reprint` with
     a quantity), then Mac, then Electron.
2. **Record when a customer opens a quote, and let the follow-up use it.**
   - *What:* the portal or quote link stamps the first open. `quote-followup.js` then distinguishes
     "not opened" from "opened, no answer".
   - *Why:* a Saudi shop sends quotes by WhatsApp, and "seen" is the question the owner asks
     before chasing. 3D Print Desk and Calcura3D track it.
   - *Effort:* small. *Lanes:* Cloud first (check what it already logs), then lib, then the Mac
     and the iPhone.
3. **Save an invoice's UBL XML.**
   - *What:* "Save XML" beside the PDF, for an invoice that has one. The builder already exists.
   - *Effort:* tiny on the desktop. On the Mac, the XML builder lives only in
     `renderer/invoicing.js`, so it would need porting first.
   - Only worth doing if an accountant asks for it, so ask a real shop first.
4. **Finish telling people that `khayt-mcp` reads the books.**
   - *What:* fix the opening line of `mac/README.md`, and the website copy.
   - *Why:* four library and farm tools now ship MCP, and Meshory's is coming. None of them exposes
     receivables or a P&L.
   - *Effort:* tiny. *Lanes:* docs, website.
5. **Refresh the website comparison table.**
   - *What:* add Watchtower's published prices, FoxTrack's documents in five languages with no
     Arabic, and Meshory at $39.99.
   - *Effort:* tiny. *Lane:* website.
6. Carried over and still blocked on hardware: the **AMS slot**. Still open and medium: **picture
   search** in the library.

### Deliberately not doing

- **A slicer in the browser** (Printago Studio, FarmSlicer). This is R10.1.
- **Part ejection, "auto-ready" without a person, or an agent that controls printers by text**
  (Watchtower). These are R10.2 and R10.4. `clearsOwnBed` is as far as Khayt goes.
- **TikTok Shop UK and the other marketplace connectors** (3D Print Farm). This is R10.3.
- **Reading an invoice PDF with OCR** (Printfarm). The exact ZATCA QR read is the Saudi answer,
  and it shipped.

### Next reading

- Has SimplyPrint's Shop launched, and with what?
- Is O.D.I.N. gone, or has it moved?
- Has Meshory's MCP shipped, and does it touch anything beyond the library?
- Has Watchtower's site moved from Kickstarter prices to retail?
- Try Reddit through headless Chrome, unless its `robots.txt` excludes that.
- Retry 3D Filament Profiles, which now returns 403 even when rendered.

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog), [pricing](https://foxtrack.studio/pricing), [help: quotes](https://foxtrack.studio/help/quotes), [help: invoices](https://foxtrack.studio/help/invoices) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) ·
Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [blog](https://simplyprint.io/blog), [pricing](https://simplyprint.io/pricing) ·
Meshory [home](https://meshory.com/), [roadmap](https://meshory.com/roadmap) · [MeshVault](https://www.meshvault.app/) ·
Stimalo [pricing](https://stimalo.com/pricing) · FilaOps [releases](https://github.com/Blb3D/filaops/releases) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · PrintOps [releases](https://github.com/ichwars/PrintOps/releases) ·
Watchtower [home](https://watchtower3d.com/), [pricing](https://watchtower3d.com/pricing) (rendered) · [Spoolara](https://spoolara.com/) (rendered) ·
[CalcMyPrint](https://www.calcmyprint.com/) (rendered) · [FlowQ](https://flowq.infinityflow3d.com/) (rendered) ·
[PrintTender](https://github.com/frankt2012/PrintTender/releases) · [FilaStash](https://littlecreative.agency/filastash/) ·
[Spool: Filament Tracker](https://apps.apple.com/app/id6756892049) · [PrintStream](https://github.com/PrintStreamApp/printstream/releases) ·
[PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) · Layers [plans](https://layers.app/plans) ·
[Printforge CRM](https://crm.printforge.com.au) · [3DPCC](https://3dpcc.com) · [Manuflo](https://manuflo-9y7.pages.dev/) ·
[3D Print Pricing](https://3dprintpricing.pro/) · [Quot3D](https://quot3d.pages.dev) · [SpoolDeck](https://spooldeck.com) ·
[Filaquote](https://apps.shopify.com/3d-print-quote) · [AutoQuote3D](https://autoquote3d.com/pricing) · [Print Hive](https://printhiv3d.com) ·
[AutoPrintFarm](https://apps.shopify.com/autoprintfarm) · [Printlooper](https://printlooper.com) · [FARMONE 3D](https://farmone-cwu.pages.dev) ·
[Quote3D](https://quote3d.com/pricing) · OctoPrint [releases](https://github.com/OctoPrint/OctoPrint/releases) · [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) ·
New: [3D Print Farm](https://www.3dprint.farm/) · [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) ·
[Printfarm](https://www.printfarm.tools/) · [Artisan Hub](https://github.com/norjms/artisan-hub) · [FarmSlicer](https://farmslicer.com) ·
[BamDude](https://bamdude.top) · [Pocket Print Farm](https://github.com/abjelosevic88/pocket-homelab-print-farm) ·
[3D Print Desk](https://3dprintdesk.com) · [Calcura3D](https://www.calcura3d.com/en) · [LayerMath](https://layermath.com) ·
[3D PrintForce](https://3dprintforce.com) · [Pea3D](https://pea3d.com/ar)

*Caveat, as §5–§7: these are vendor pages read once, not hands-on evaluations. They are enough to
place a product, not to trust a feature matrix. Some rows come from parallel readers working
through a summarising fetch.*

## Weekly reading — 2026-11-22

Every product in §0, §6, §7, the weekly entries and the two watch lists was re-read, and the
field was searched for new products. This is the first full reading since 2026-11-01. It ran
on Turki's Mac and fetches resolved. Three limits on this run:

- **Headless Chrome could not be used, again.** The session's permissions refused every
  form of the command, so a page that WebFetch could not render is marked ❌ and was not
  filled in from search snippets.
- **Reddit could not be read.** WebFetch refuses reddit.com, search restricted to it is
  refused, and the Chrome and RSS routes were blocked before they reached Reddit.
- **Layova was not read on purpose.** Its `robots.txt` still disallows ClaudeBot and
  anthropic-ai.

Pages were read with WebFetch, which summarises through a small model, so quotes are as it
returned them. Release dates that show no year are taken as 2026. Every claim about Khayt
below was checked against `lib/`, `renderer/`, `mac/KhaytCore/Sources` and `ios/` at
`9d0d89462`.

### What the earlier ideas became

Verified in the code, not taken from commit titles:

| Idea | State | Where |
|---|---|---|
| Payment terms per customer (10-26 idea 1) | **Shipped** | `lib/payment-terms.js` (`paymentTermsDays`, due date = invoice date + terms), read by `lib/receivables.js`, `lib/payment-reminder.js` and `lib/invoice-document.js`; ported as `KhaytCore.PaymentTerms` |
| Khayt as a "printer" in the slicer (10-26 idea 2) | **Shipped on the Mac** | `LanServer+SlicerUpload.swift`: `GET /api/version` and `POST /api/files/local`, behind a slicer key. The Electron `lib/lan-server.js` has no such route |
| The shop's money on the iPhone Home Screen (11-01 idea 2) | **Shipped** | `ios/KhaytWidget/KhaytMoneyWidget.swift`, `MoneyWidgetViews.swift`: takings, what is owed, low spools |
| Real figures for Bambu jobs (§7 idea 2) | **Partly shipped**, as the §7 note says | `lib/bambu-sliced.js`; `lib/printer-actuals.js` now sets the source `bambu-sliced`. A job started elsewhere is still typed |
| "Clears its own plate" (11-04) | **Shipped** | `clearsOwnBed` in `lib/auto-dispatch.js` and `lib/machine-edit.js` |
| Tell people `khayt-mcp` reads the books (11-01 idea 3) | **Done in `mac/README.md`** ("over the shop's model library and, read-only, its books"). The website was **not checked**: it is its own repository | `mac/README.md` |
| Read the AMS slot (11-01 idea 1) | **Still a gap**, still blocked on hardware | `tray_type`, `tray_color`, `tray_uuid` and `tag_uid` match nothing in the four trees |
| Search the library by picture (10-26 idea 3) | **Still a gap** | `VNClassifyImage`, `VNGenerateImageFeaturePrint` and `featurePrint` match nothing in `mac/` or `ios/` |
| Time-of-use electricity (11-01, unranked) | **Still a gap** | `lib/print-energy.js` costs at one tariff; no off-peak or time-of-use name matches |
| R10.2: a person's own start does not ask about the bed | **Still open** | `SendToPrinterSheet.swift` does not mention the bed |
| An embeddable quote form (10-26 idea 4) | **Not checked.** It would live in Khayt Cloud, which is its own repository. Nothing in `lib/` changed | — |
| Spoolara's builds and parts checklist (10-26) | **Not found** under `SavedBuild`, `ModelBuild`, `partsDone` or `printedParts`. That is a search by name, so it shows the names did not match, not that the feature is absent | — |

### Products already on the list

| Product | Change since 2026-11-01 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **Still the fastest mover: six dated releases, 2–10 Nov.** Prices unchanged (Free / $12 / $39). **2 Nov:** drag to reorder document lines, a SKU column. **3 Nov:** "When the carrier says a parcel is delivered, FoxTrack marks the order Received for you." **4 Nov:** delete with Undo. **7 Nov:** Planner "Plan first" and "Pause"; Bridge 2.6.1 with a print queue, share links, backup and more smart plugs. **9 Nov:** "A quote's tax, line print times and line photos carry over when it becomes an order." **10 Nov:** a Print menu (job sheet, packing slip, item cards, label), box type and size on orders. Entries dated before 1 Nov that the last reading missed: print for stock and restock runs (19 Oct); "Orders for other sellers", one invoice billing a seller for N orders, and labels through the shop's own Shippo, ShipStation or EasyPost (24 Oct); tags on orders and customers (28 Oct); a fleet view, a camera wall, smart plugs and **a virtual printer for OrcaSlicer and PrusaSlicer** (29 Oct); energy by day from plugs, "Print done. Plate clear?", and **a switch that opens every new quote and invoice as tax-exempt** (30 Oct). Tax is still a label, one rate, a tax-on-shipping switch and that exempt switch. **The five document languages are still not named**; the docs imply Dutch and English. Arabic and right-to-left appear nowhere. | ⚠️ /roadmap now returns 404 |
| [Printago](https://printago.io/changelog) | **2 Nov: Printago Studio**, "a full slicer in your browser", with 60 free minutes of cloud slicing a month. **17 Nov: AI failure detection and MCP.** Detection is "free until 2027" and is "run in partnership with OctoEverywhere". **"AI assistants like Claude and ChatGPT can now run your farm through MCP"**; the connector can be set read-only and "can never touch API keys, members or billing". The 11-01 entry recorded "no MCP". Also routing rules by tag, order source, SKU and nozzle size, and order data printed on parts. The roadmap has not moved: Reporting In Progress, Part Estimation Up Next, Quote Portal Exploring. **Still no invoicing, quotes or tax.** | ✅ |
| [SimplyPrint](https://simplyprint.io/blog) | **The Shop has still not launched.** The newest post is still 15/10 and still says "within the next month or so"; that month has passed. Projects is still in closed beta. Prices unchanged. | ✅ |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | **31 Oct:** "How long an order prints", and scheduled runs that wait for the printer's real start. **2 Nov:** "objects you skip on the printer are counted": a run keeps only its good pieces and offers a one-click reprint of the missing ones. **19 Nov:** a currency setting that changes the sign and does not convert. Prices unchanged (€0 / 3.99 / 19.99 / 39.99). Still HR/EN/DE, with no Mac or iOS app. | ✅ |
| [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) | **2026.11.01 (about 21 Nov):** a statistics dashboard; "open any filament to see every print that used it"; a Quick Actions widget; Control Center and Siri actions; more currencies. **"VAT is now off by default when you set up the app."** Arabic is still one of 25 languages. Lifetime $39.99. | ✅ App Store |
| [Stimalo](https://stimalo.com/pricing) | The pricing page says Free is "€0 forever", as on 10-26. The home page still carries "Free for everyone until December 31st, 2026", which seems to refer to the maker listing; the page does not say. A dated Black Friday offer: 40% off the first year until 30/11. 256 makers (was 236). AI invoice scanning is still absent, and it still issues no customer invoices. | ✅ |
| [Meshory](https://meshory.com/roadmap) | **The price is now $39.99**, as announced. **v1.13 (8 Nov):** imports from Patreon, MakerWorld and Printables through a "Meshory Capture" browser extension; five more interface languages, "drafted with AI" (no Arabic); model sets; **creator, licence and commercial-print permission per file, with a licence filter**; a print history view. In progress: **an "MCP server for AI assistants"**. Planned: filament inventory. | ✅ |
| [MeshVault](https://www.meshvault.app/) | v2.6.2.0 (was v2.5.0.1). The page now prices the licence at **"A$19.99"**; the last two readings recorded "USD $19.99". Fetched twice, same answer. Whether the price changed or the page shows a regional figure is not known. iOS is still on TestFlight. | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) / [PrintOps](https://github.com/ichwars/PrintOps/releases) | **Bambuddy moved furthest on costing.** **v1.3.0 (7 Nov):** energy costed at each hour's own price; "Recalculate Costs" from current spool prices; a cancelled print charged by the share of filament fed; wear cost per printing hour. **v1.3.1 (11 Nov):** a print that failed before its first layer no longer charges a whole spool. **v1.3.2 (20 Nov):** a maintenance log. No quotes or invoices. PrintOps reached 1.2.8.4 (20 Nov); its README still calls invoices a direction, not a feature. | ✅ |
| [OctoPrint](https://github.com/OctoPrint/OctoPrint/releases) | **2.0 is final:** 2.0.0 on 16 Nov, 2.0.1 on 18 Nov. | ✅ |
| [Prusa Connect](https://www.prusa3d.com/p/prusa-farm/) | The Farm page now says "Announced at Formnext 2026": a new Prusa Connect with a Farm Mode Extension that "handles orders, scheduling, reports, and material tracking", in a cloud version and an on-prem one that works with no internet. No price, costing, quotes or invoices. | ⚠️ connect.prusa3d.com is a login page |
| [3DPrinterOS](https://www.3dprinteros.com/pricing) | **A price is now published:** "Premium costs $19 a month for 2 printers and 1 user". Education and Enterprise are by quote. | ✅ |
| [FilaOps](https://github.com/Blb3D/filaops/releases) | v4.4.0 (12 Nov): items can be deactivated, planned orders partly released, and a cost-data migration with no downgrade. Nothing on invoices or tax. | ✅ |
| [Print Hive](https://printhiv3d.com/) | No dates on the site. Now also lists the Snapmaker U1, Flashforge, Creality K2 Plus and Elegoo, with Prusa in beta, and says MCP production actions "require operator approval first". Prices unchanged. | ✅ |
| [Layers](https://layers.app/whats-new) | No release note after v1.13.1. An unversioned entry dated 10 Oct, missed last time: "Rebuild Customer storefront". The site's language switcher has five languages and no Arabic; its FAQ still lists Arabic among the app's languages. Prices unchanged. | ✅ |
| [Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) | v2.4 (about 19 Nov): favourite printers and brand filters. Free, 26 languages including Arabic. | ✅ App Store |
| [FilaStash](https://littlecreative.agency/filastash/) | 1.2.5 (29 Oct) and 1.2.6 (5 Nov): reorderable storage locations and Traditional Chinese. | ✅ |
| [PrintTender](https://github.com/frankt2012/PrintTender/releases) | v1.1.0–v1.4.0 (2–16 Nov): a tablet layout and update checks. | ✅ |
| [Printlooper](https://printlooper.com/pricing) | **Prices read for the first time.** Designer $0 / $14 / $29, seller $19 / $39, print shop $0 / $14 / $29 a month; Shopify order fee 5% + $0.79 or 4%. Suppliers are in the US. | ✅ |
| [Quote3D](https://quote3d.com/en/pricing) | Tiers recorded for the first time: $0 / $19.99 / $49.99 / $99.99 a month. The home page and the pricing page disagree about the free allowance. | ✅ |
| [3D Print Pricing](https://3dprintpricing.pro/) | v11.3.8, undated. Tax modes unchanged. Prices as shown now: 0 / 44 / 74 / 300 / 500 ₽ a month. It claims 8,272 workshops. | ⚠️ changelog did not render |
| [Printelize](https://printelize.com/) | **Its "Pricing plans" link now serves gambling spam**, under a 2022 copyright footer. The site looks compromised or abandoned. Read once. | ⚠️ |
| [SpoolDeck](https://spooldeck.com) | Still v0.1; GST invoicing is still "being built out". | ✅ |
| 3DPBOSS, Printforge CRM, MakerQuote.IO, 3DPCC, PrintPulse, Prinate, Manuflo, Print Farm Manager, Daedalus, CalcuMake (repo), 3dPrintOps, 3D Print Cost, Spool: Filament Tracker, PrintStash, Trove, PrintRegistry, MeshTune, STLMaid, Obloid, FilaMan, 3DPPC, 3D Price Lab, AutoQuote3D, Quot3D, Filaquote, DigiFabster, FlowForgeStudio, AutoPrintFarm, SnapCon, FARMONE, PrintStream, Repetier, 3DQue, Print&Go, FilAccount | No dated change that matters. AutoQuote3D's net terms are "14 days by default, up to 90". Printventory is still v3.0.0. | ✅ / ⚠️ |
| CalcMyPrint, Spoolara, Watchtower, FlowQ, Print Planner, PrintTrack, 3D Filament Profiles (429) | WebFetch got only a title, and Chrome could not be used. **So whether Watchtower shipped its licences, and whether Spoolara's desktop app is out, are both unknown.** | ❌ |
| Bambu Farm Manager | The wiki returned 402 | ❌ |
| O.D.I.N., calcumake.com | DNS failure | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |
| BuildBee, 3DiWell, RIGHTPrint | A logo only, or not findable | ❌ |

There were no shutdowns. **No product added ZATCA, Saudi e-invoicing or Arabic.**

### New products

None is a books-first shop tool with tax compliance, and none is aimed at Saudi Arabia.

| Product | Category | Model | Read? |
|---|---|---|---|
| [3DPrintForge](https://github.com/skynett81/3dprintforge) | **Self-hosted printer panel with a business layer.** Cost estimator, customers, orders and invoices tied to print history, a public shop with margin per product, purchase orders and a reorder engine. Bambu LAN with AMS sync, PrusaLink, OctoPrint, Klipper, and the **Snapmaker U1** by name. An MCP server that controls the fleet and stock. English only. No quotes or tax. | AGPL, free; v1.1.24, 4 stars | ✅ README and docs |
| [3D Print Calculator](https://3dprintcalc.no/welcome) | **Quote to invoice, on the web and Android.** Costing, quote and invoice PDFs by email, jobs, customers, filament stock, an online store, customer requests that become jobs, and shipping labels on Pro. "11 languages", not listed. Tax is not mentioned. | Free; Pro price not shown | ✅ |
| [LayerMath](https://layermath.com) | Pricing for Etsy sellers. **VAT handling: UK/EU VAT, B2B reverse charge, US sales tax defaults.** Etsy order sync, fee estimates, filament stock. No quote or invoice documents. | £0 / £5 / £9 a month | ✅ |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) | **An iPhone spool app that became a LAN printer monitor.** 2.0.0 (about 19 Nov) connects to Klipper, Bambu LAN, PrusaLink and others, deducts filament per print, and shows the spool in each AMS slot. NFC for six tag formats. Premium has shared workshops, widgets and an "accounting export". **36 languages, Arabic included.** No orders or invoices. | $2.99 a month / $79.99 lifetime | ✅ App Store |
| [Spooly](https://apps.apple.com/app/id6759335319) | Filament manager for iPhone and iPad. It imports finished prints from Bambu, Prusa and Anycubic, deducts the right spool and assigns AMS slots by itself. Pro adds projects, orders and a cost breakdown PDF for the customer. No tax. 12 languages, no Arabic. | Free to 20 spools; $2.99 a month | ✅ App Store |
| [U1 Print Hub](https://github.com/dlgambill/u1hub) | **A second free farm dashboard for the Snapmaker U1**, beside SnapCon. It sends prints to idle printers matched by colour and material, keeps filament stock and a maintenance log, and estimates "whether a print is worth printing". Optional AI pre-flight checks with the user's own key. | MIT, 72 stars | ✅ README |
| [print-farm-manager](https://github.com/joeltelling/print-farm-manager) | Self-hosted, multi-brand farm dispatch that asks an operator to confirm before the next job. No orders or costing. Not the same as printfarmmanager.com. | MIT, 224 stars | ✅ README |
| [Pandaroo](https://github.com/piitaya/pandaroo), [SpoolLab](https://apps.apple.com/bj/app/id6760185870), [Filamuze](https://apps.apple.com/app/id6769748856), [3D PrintWiz](https://apps.apple.com/us/app/-/id6761499539) | Spool trackers and a cost app. Pandaroo identifies Bambu spools by RFID and has a read-only MCP server. Filamuze has Hebrew and right-to-left, and no Arabic. | Free to $9.99 | ✅ |
| [BatchBoard](https://apps.shopify.com/batchboard) | Shopify app, **launched 13 Oct 2026.** It groups every owed part into one batch per filament and colour: "Orders arrive by customer. You print by spool." | $15 a month | ✅ |
| [PrinTopic Configurator](https://apps.shopify.com/printopic-configurator), [MakeQuote](https://apps.shopify.com/makequote), [Tally 3d](https://apps.shopify.com/tally-3d) | Shopify apps: a live product personaliser that attaches the print file to the order (launched 2 Nov 2026), and two upload-to-quote apps. | Free to $99 a month | ✅ |
| [Kiln](https://github.com/codeofaxel/kiln) | An open-source MCP server that lets an agent slice and print, and outsource through Craftcloud for a 5% fee. | AGPL | ✅ README |
| [STL Shelf](https://stl-shelf.com/) | Model library with version history, hosted or self-hosted. | Free / $10.99 / $35.99 a month | ✅ |
| [Printuple](https://play.google.com/store/apps/details?id=com.printuple) | Phone-first order hub with printer control and AMS levels. | unknown | ⚠️ listing snippet only |
| Bambu Lab Fleet Hub | A network appliance that gives a business a local API to its Bambu printers. | — | ⚠️ All3DP article only; no Bambu page read |

Seen in search snippets only and not read: Inventora, 3DPrintDesk, SeekMake, Printerhive,
AutoFarm3D, SpoolStack and about twenty calculators. They are candidates for next week, not
entries.

**Saudi / Arabic: none found again**, from 15 regional queries in Arabic and English and one
more in the product search. What turned up is adjacent:

- [Pea3D](https://pea3d.com/ar/): free print-cost calculators with an Arabic interface (and
  six other languages). No orders, stock or documents.
- [Qeemah](https://qeemah-marketing.pages.dev/en/industries/printing-advertising/in-taif/):
  a Saudi cloud ERP that claims a ZATCA Phase 2 clearance engine, for **paper and
  advertising** printers. It does not mention 3D printing.
- Arrab Ai's store has a tool that joins and reverses Arabic letters for slicers. PrintView3D
  is a free file viewer with Arabic.
- No Saudi print service with instant online pricing was found.

Arabic among competitors is now Layers (its FAQ), PrintMate, CalcuMake, the Spool cost
calculator and **Spool Master**.

### The finding: agents can now run a farm, and the books are still Khayt's alone

On 1 Nov the claim was that no other product exposes its books to an agent. Three weeks on,
MCP is common: Printago shipped a server that can "run your farm" (17 Nov), Meshory has one
in progress, and 3DPrintForge, Pandaroo, Print Hive and Kiln each have one. **None of them
reads invoices, receivables or a P&L**, because none of those products has them. So the
lead holds, but only for the books. The agent interface itself is now ordinary.

They also differ from Khayt on writing. Printago's server and Kiln act on printers and
orders. Print Hive asks an operator to approve first. Khayt's stays read-only by R10.4.

The second movement is that **failure detection became free**. Printago gives it to every
store until 2027 by partnering with OctoEverywhere instead of building a model. The gap
recorded on 10-26 is unchanged in Khayt, and it stays unranked for the same reason.

The third is the Snapmaker U1. It is the printer on Khayt's bench, and it now has two free
farm dashboards (SnapCon, U1 Print Hub) and is named by 3DPrintForge and Print Hive.
None of the four has quotes or tax.

**Nobody added tax compliance.** FoxTrack added a tax-exempt switch and PrintMate turned
VAT off by default. Both are moves away from tax, not towards it.

### False alarms

Each looked like a gap on a competitor's page, and the code shows Khayt has it.

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| A virtual printer for the slicer | FoxTrack (29 Oct) | `LanServer+SlicerUpload.swift`, on the Mac |
| "Print done. Plate clear?" | FoxTrack (30 Oct) | `bedClearedAt` in `lib/auto-dispatch.js` |
| Carrier says delivered, so the order is marked | FoxTrack (3 Nov) | `lib/carriers.js`: `parseWebhook` and `advanceShippingStatus`, for SMSA, Aramex and SPL |
| Shipping labels from the shop's own carrier account | FoxTrack (24 Oct) | `createShipment` in `lib/carriers.js`. Khayt has the Saudi carriers, not Shippo or EasyPost, on purpose (R10.3) |
| Energy from smart plugs | FoxTrack (30 Oct) | `lib/print-energy.js` adds up a plug's watt-hours per job (`actualEnergyWh`) |
| One document for a customer's many orders | FoxTrack (24 Oct) | The account statement in `lib/shop-documents.js` (`statementOrders`, `statementFigures`). It is a statement, not one invoice |
| Print for stock | FoxTrack (19 Oct) | `lib/shelf-sale.js`; `lib/business-scope.js` knows a job made for the shop's own shelf |
| Tags, delete with Undo | FoxTrack (28 Oct, 4 Nov) | `lib/tags.js`, `lib/stock-undo.js`, `lib/record-delete.js` |
| Every print that used a spool | PrintMate (Nov) | `lib/lot-trace.js`, `lib/filament-report.js` |
| Control Center and Siri actions | PrintMate (Nov) | `ios/KhaytCompanion/Services/ShopIntents.swift`, `ios/KhaytWidget/ShopControls.swift` |
| Wear per hour, and a failed print charged for what it used | Bambuddy (7–11 Nov) | `wearRate` in `lib/calculator-cost.js`; `lib/qc-failure.js` (11-01) |
| Licence and commercial-print permission per model | Meshory v1.13 | `lib/model-licence.js`, `ModelLicence.swift`, and `commercialUse` in `lib/makerrun-terms.js` |
| Import from Printables and MakerWorld | Meshory v1.13 | Save to Khayt (10-26) |
| An MCP server | Printago, Meshory, 3DPrintForge, Pandaroo | `KhaytMcp`, read-only |
| Print by spool, not by order | BatchBoard | `lib/swap-queue.js` orders one machine's waiting jobs so spools change less often |
| Drying and humidity for spools | Spool Master, Filamuze | `lib/filament-dryness.js`, `lib/env-log.js` |
| A supplier's invoice checked against the order | Spooly (invoice import) | `lib/supplier-invoice.js`, and the receipt QR scan (§7 idea 1) |

### Verified gaps

- **Every sale carries the shop's one VAT rate.** `lib/vat-return.js` line 164 says so in
  the shop's own return: "Khayt applies one rate to every sale, so a shop with mixed or
  exempt rating must split these figures itself." `vatExempt`, `taxExempt`, `zeroRated`,
  `vatCategory` and `isExport` match nothing in any of the four trees. So a sale that should
  carry no VAT cannot be recorded as one. FoxTrack has an exempt switch and LayerMath has
  reverse charge. Which Saudi sales qualify **was not read from ZATCA this run**.
- **A print with skipped objects still counts every piece.** `lib/exclude-object.js` is the
  only file in `lib/` that mentions excluded objects, and nothing in it touches a job's
  quantity or grams. 3D Print Manager (2 Nov) counts the skipped objects, keeps the good
  pieces and offers a reprint of the rest.
- **One electricity tariff.** Unchanged from 11-01. Bambuddy is now the third product with a
  price per hour of the day. Whether Saudi commercial tariffs vary by hour is **still not
  checked**, so it stays unranked.
- **The desktop cannot be a "printer" in the slicer.** The Mac can; `lib/lan-server.js` has
  no upload route. FoxTrack's Bridge now does this on every platform.
- Unchanged: the AMS slot (now also read by Spool Master, Spooly, SpoolLab, Pandaroo and
  3DPrintForge), search by picture, camera failure detection, and R10.2.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English.

1. **A sale that carries no VAT, with its reason.**
   - *What:* mark an order or a customer as zero-rated or exempt. The invoice prints the
     reason, and the VAT return puts the sale on its own line instead of asking the shop to
     split the figures by hand.
   - *Why:* this is the one tax case Khayt's own return admits it cannot handle. Tax is the
     ground nobody else holds, so a hole there costs more than a hole anywhere else.
   - *First:* read ZATCA's rules for zero-rated and exempt supplies and for what the invoice
     must show. Nothing should be built from a competitor's switch.
   - *Effort:* medium. *Lanes:* lib (`order-money`, `invoice-document`, `vat-return`), then
     Mac, Electron and iPhone.
2. **Skipped objects become missing pieces.**
   - *What:* when objects are excluded during a print, the job records "7 of 9 good", stock
     and cost follow the 7, and Khayt offers to reprint the 2.
   - *Why:* the U1 runs Klipper, where skipping a failed object is an ordinary move, and
     today the job's count is wrong afterwards without anyone being told.
   - *Effort:* small to medium. *Lanes:* lib (`exclude-object.js`, `order-deduction.js`),
     then Mac, then Electron.
3. **Say on the website what the agent can read.** Printago's announcement makes "connect
   Claude to your farm" something buyers will now look for. Khayt's answer is different, and
   it suits a books product: the assistant reads orders, money owed and the P&L, and
   cannot change them. `mac/README.md` now says it; check that khaytapp.com does.
   - *Effort:* tiny. *Lane:* website.
4. **Read the AMS slot.** This is 11-01's idea 1, unchanged and still blocked on a Bambu on
   the bench. Five more products were found shipping it, so the cost of waiting rose.
   - *Effort:* medium. *Lanes:* lib, then Mac, then Electron.
5. **The slicer upload on the desktop.** Port the Mac's two routes to `lib/lan-server.js`
   under the same key and the same rule that nothing starts by itself.
   - *Why:* Windows and Linux shops still save a file and drop it in.
   - *Effort:* small to medium. *Lane:* Electron.
6. **Search the library by picture.** This is 10-26's idea 3, unchanged. Meshory widened
   its lead in the library this month.
   - *Effort:* medium. *Lane:* Mac.

### Deliberately not doing

- **A slicer in the browser** (Printago Studio). R10.1.
- **An agent that starts prints or enters orders** (Printago, Kiln). R10.4.
- **Shippo, ShipStation and EasyPost** (FoxTrack). R10.3; the Saudi carriers are in.
- **A product personaliser for the storefront** (PrinTopic). It is a mesh tool, as in §3.
- **The order number printed into the part** (Printago). The label already carries it.

### Next reading

- Get headless Chrome allowed for the session, then read Watchtower (did the licences
  ship, and at what price?), Spoolara (desktop app, Enterprise tier), CalcMyPrint, FlowQ,
  PrintTrack and 3D Filament Profiles.
- Try Reddit through Chrome on old.reddit.com and through the RSS feeds. Both are untested,
  not failed.
- Has SimplyPrint's Shop launched? Is MeshVault A$19.99 or US$19.99?
- Read 3D Print Calculator's language list and tax handling, and Printuple's own site.
- Which five document languages does FoxTrack have?
- Read ZATCA's own pages on zero-rated and exempt supplies before idea 1 is built.

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog), [pricing](https://foxtrack.studio/pricing) ·
Printago [changelog](https://printago.io/changelog), [MCP](https://printago.io/features/mcp-server), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [blog](https://simplyprint.io/blog), [pricing](https://simplyprint.io/pricing) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) ·
[PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) ·
Stimalo [pricing](https://stimalo.com/pricing) · Meshory [roadmap](https://meshory.com/roadmap) ·
[MeshVault](https://www.meshvault.app/) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · PrintOps [releases](https://github.com/ichwars/PrintOps/releases) ·
OctoPrint [releases](https://github.com/OctoPrint/OctoPrint/releases) ·
Prusa [Farm](https://www.prusa3d.com/p/prusa-farm/), [Formnext 2026](https://www.prusa3d.com/p/formnext-2026/) ·
3DPrinterOS [pricing](https://www.3dprinteros.com/pricing) · FilaOps [releases](https://github.com/Blb3D/filaops/releases) ·
[Print Hive](https://printhiv3d.com/) · Layers [what's new](https://layers.app/whats-new), [plans](https://layers.app/plans) ·
[FilaStash](https://littlecreative.agency/filastash/) · PrintTender [releases](https://github.com/frankt2012/PrintTender/releases) ·
Printlooper [pricing](https://printlooper.com/pricing) · Quote3D [pricing](https://quote3d.com/en/pricing) ·
[3D Print Pricing](https://3dprintpricing.pro/) · [Printelize](https://printelize.com/) · [SpoolDeck](https://spooldeck.com) ·
AutoQuote3D [pricing](https://autoquote3d.com/pricing) · [Layova robots.txt](https://layova.ca/robots.txt) ·
New: [3DPrintForge](https://github.com/skynett81/3dprintforge) · [3D Print Calculator](https://3dprintcalc.no/welcome) ·
[LayerMath](https://layermath.com) · [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) ·
[Spooly](https://apps.apple.com/app/id6759335319) · [U1 Print Hub](https://github.com/dlgambill/u1hub) ·
[print-farm-manager](https://github.com/joeltelling/print-farm-manager) · [Pandaroo](https://github.com/piitaya/pandaroo) ·
[SpoolLab](https://apps.apple.com/bj/app/id6760185870) · [Filamuze](https://apps.apple.com/app/id6769748856) ·
[3D PrintWiz](https://apps.apple.com/us/app/-/id6761499539) · [BatchBoard](https://apps.shopify.com/batchboard) ·
[PrinTopic Configurator](https://apps.shopify.com/printopic-configurator) · [MakeQuote](https://apps.shopify.com/makequote) ·
[Tally 3d](https://apps.shopify.com/tally-3d) · [Kiln](https://github.com/codeofaxel/kiln) · [STL Shelf](https://stl-shelf.com/) ·
[Printuple](https://play.google.com/store/apps/details?id=com.printuple) ·
[Fleet Hub (All3DP)](https://all3dp.com/4/bambu-lab-quietly-launches-fleet-hub-for-custom-printer-fleet-integration/) ·
[Pea3D](https://pea3d.com/ar/) · [Qeemah](https://qeemah-marketing.pages.dev/en/industries/printing-advertising/in-taif/)

*Caveat, as §5–§7: vendor pages read once through a summarising fetch, not hands-on
evaluations. Enough to place a product, not to trust a feature matrix.*

## Weekly reading — 2026-11-29

Every product in §0, §6, §7, the weekly entries and the watch lists was re-read, the field was
searched for new products, and, for the first time, the Bed Ready converter's rivals were read as
a group. It ran on Turki's Mac, with five parallel readers using WebFetch and the GitHub REST
API. Every claim about Khayt below was checked against `lib/`, `renderer/`, `mac/KhaytCore/Sources`
and `ios/` at `a902cf637`, and every claim about Bed Ready against `~/dev/bedready/src`.

**Limits on this run:**

- **Headless Chrome could not be used, a fourth week running.** Every session's permissions
  refused it, and curl too. So JavaScript-only pages are ❌ again: Watchtower, Spoolara,
  CalcMyPrint, FlowQ, Print Planner, FlowForgeStudio, 3D Print Desk and Printuple's Play listing.
- **Reddit could not be read.** WebFetch refuses reddit.com and old.reddit.com, and the curl
  route to its `robots.txt` was refused before it ran. Nothing is known about what shops on
  r/3dprintingbusiness, r/PrintFarm or r/3Dprinting say they use.
- **Layova was not read on purpose** (`robots.txt` excludes ClaudeBot).
- Pages came through a summarising fetch, so quotes are as it returned them. Dates without a
  year are taken as 2026.

### What the 2026-11-22 ranked ideas became

| Idea | State | Where |
|---|---|---|
| 1. A sale that carries no VAT, with its reason | **Still a gap** | `vatExempt`, `taxExempt`, `zeroRated`, `vatCategory`, `isExport` and `exemptReason` match nothing in the four trees; `lib/vat-return.js` still tells the shop to split mixed rating itself |
| 2. Skipped objects become missing pieces | **Still a gap** | `excludedObjects`, `skippedObjects`, `excludedCount` and `missingPieces` match nothing; `lib/exclude-object.js` is still the only place an exclusion lives |
| 3. Say on the website what the agent can read | **Done** in the local checkout of the website repository; whether it is live was not checked | `khayt-website/index.html`: khayt-mcp "lets an AI assistant such as Claude Desktop search your model library, read your books — open orders, who owes what, how long your stock will last, profit and loss" |
| 4. Read the AMS slot | **Still a gap**, blocked on a Bambu | `tray_type`, `tray_color`, `tray_uuid` and `tag_uid` match nothing |
| 5. The slicer upload on the desktop | **Shipped** (#2671, the Nov 22 desktop train) | `lib/main/slicer-upload.js` answers `GET /api/version` and `POST /api/files/local` "answer for answer" with the Mac. It is off by default (`slicerUploadAccept` in `lib/main/connector-local.js`) and never starts a print |
| 6. Search the library by picture | **Still a gap** | `VNClassifyImage`, `VNGenerateImageFeaturePrint` and `featurePrint` match nothing in `mac/` or `ios/` |

### Products already on the list

| Product | Change since 2026-11-22 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **No new release**: the newest changelog entry is still 10 Nov. Prices unchanged (Free / $12 / $39). **The open question is answered:** the help pages name the five document languages as **English (US), French, German, Spanish and Dutch**. No Arabic, RTL or ZATCA, and `help/invoices` says "FoxTrack cannot print a QR code on the invoice". The UBL XML download is still there | ✅ |
| [Printago](https://printago.io/changelog) | **24 Nov, "Routing Preferences and Studio Color Mixing":** rules for which free printer takes a job (AMS printers kept for multicolour, large parts to the biggest bed, wear spread evenly), with Printer Matching explaining each choice; **a print-time and filament estimate on every 3MF**; Studio mixes 2–3 loaded filaments into a new colour. Roadmap unmoved: Reporting In Progress, Part Estimation Up Next, Quote Portal Exploring. Still no invoices or tax | ✅ |
| [SimplyPrint](https://simplyprint.io/blog/pooled-filament-stock-farm-layout-shop-update/) | **28 Nov post: the Shop is "already running for a small group of print farms"** on Print Farm and Enterprise, and is still not generally launched. WooCommerce is ready, Amazon and eBay are ready to test, and Etsy and Shopify await app review. The same post adds **pooled filament stock** (Free up to 15 materials), a farm layout map (racks, floor plan, 3D), printer reservations, a **carbon footprint per print**, and Japanese. `/shop` is still 404. Prices unchanged | ✅ |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | 26 Nov: change or confirm the account email, with bounce flags. Nothing on printing or money | ✅ |
| [Meshory](https://meshory.com/roadmap) | **v1.14 (22 Nov): the MCP server shipped.** Claude Code and Codex connect from Settings. It sees only the folders and collections the user shares, and **every change it proposes waits for the user's approval in Meshory**. Also a Firefox extension, six more import sites, Move to…, CSV export and a clicker builder. Filament inventory is still "Planned". **Black Friday: $29.99 one-time until 30 Nov** (list $39.99); Lifetime $69. No Arabic | ✅ |
| [MeshVault](https://www.meshvault.app/) | **The open question is answered as far as the page can answer it:** the only price shown is **A$19.99** (one-time, up to 10 devices), with no US$ figure anywhere. Still v2.6.2.0 | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | No stable release after v1.3.2. **Pre-release v1.3.3b1-daily (28 Nov):** a print charge can include energy and wear as well as filament, reprints are priced at the spools they use, and a deposit can repay a negative wallet balance. Also P3C/AMS 3P, a Connect-slicer page, an inventory CSV and Brother QL labels. Still no invoices or quotes | ✅ GitHub API |
| [PrintOps](https://github.com/ichwars/PrintOps/releases) | **v1.2.8.5 (28 Nov):** a 30-day material forecast; shortages go to a shopping list that becomes **purchase-order drafts**; partial and final goods receipts update stock; numbering for spools, POs and receipts; quotes searchable by customer. A Lexware guide is linked (not read) | ✅ GitHub API |
| [SnapCon](https://github.com/ezeitoun/SnapCon/releases) | **v2026.11.0 and .1 (27 Nov):** calendar versions; uploads read back from the printer and checked; a durable queue; a **model library**; print history; Fleet Utilization with CSV; a virtual U1 simulator; **energy cost per printer, and grams and cost per filament on each model page**. Still no quotes, invoices or tax | ✅ GitHub API |
| [Artisan Hub → OpenPrintHQ](https://github.com/norjms/openprinthq) | **Renamed**, and merged with its farm, laser and UI repos (25 Nov). It now calls itself an "inventory and sales hub for small 3D print businesses" with a web store, and added laser, sublimation and graphic-art products (23 Nov). Still no invoicing or tax named | ✅ |
| [Kiln](https://github.com/codeofaxel/kiln/releases) | **v1.6.0 (25 Nov):** a one-line installer into AI apps; the Snapmaker U1 and Core One among six new printers; a model check before a print service quotes; **owner approval of every order** before an outsourced print starts | ✅ GitHub API |
| [PrintStream](https://github.com/PrintStreamApp/printstream/releases) | v1.3.23–1.3.25 (26–27 Nov): printer faults in job history; model import from MakerWorld, Printables or a link | ✅ GitHub API |
| [FilaOps](https://github.com/Blb3D/filaops) | No release. Commits (22–23 Nov): a portal quote keeps its subtotal, tax and shipping when it becomes an order; quote discounts; half-even rounding | ✅ commits |
| [PrintTender](https://github.com/frankt2012/PrintTender/releases) | v1.5.0 (28 Nov): maintenance per nozzle, snoozing tasks | ✅ |
| [OctoPrint](https://github.com/OctoPrint/OctoPrint/releases) | 2.0.2 (25 Nov), bug fixes | ✅ |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) | Eight releases up to **2.0.13 (about 28 Nov)**: a stop alert that names the cause (jam, run-out, temperature); Bambu, Elegoo and Creality out of beta. Prices now $2.99/mo, **$19.99/yr** and $79.99 lifetime. Arabic still included | ✅ App Store |
| [Spooly](https://apps.apple.com/app/id6759335319) | 10.0.0 and **10.2.0 (about 25–28 Nov)**: Wi-Fi to the **Snapmaker U1** and Creality K1/K2 (beta), live progress for Prusa and Anycubic. $2.99/mo or $24.99/yr. No Arabic | ✅ App Store |
| [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) | 1.5.2–1.5.3 (16–20 Nov): sort products by margin, a "Try a sale" discount simulator, delete with Undo, finances by date range | ✅ App Store |
| [BatchBoard](https://apps.shopify.com/batchboard) | **"This app is not currently available on the Shopify App Store."** The listing does not say whether for good | ⚠️ |
| [Printelize](https://printelize.com/) | Read cleanly this time, with no gambling content. The pricing link that served it on 11-22 was not re-fetched, so it is not cleared | ✅ home only |
| [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) | Adds that Connect Extensions can be custom, "such as a Slack bot or AI agents". Still no price | ✅ |
| [3D Print Calculator](https://3dprintcalc.no/pricing) | Pro is **$2.99/mo**. The Pro calculator "includes VAT, discounts & fees", and invoicing goes through **Fiken**, Stripe and PayPal (the last two "still being tested"). The "11 languages" are still not named | ⚠️ languages not rendered |
| [Stimalo](https://stimalo.com/pricing) | Black Friday (40% off the first year) is still shown "until 30/11", so prices after it ends could not be read yet | ✅ |
| Layers, PrintMate, Printforge CRM, 3D Print Pricing (now v12.0.0), Manuflo, 3D Print Farm, Calcura3D, LayerMath, 3DPrinterOS, Print Hive, AutoQuote3D, Printventory, U1 Print Hub, 3DPrintForge, print-farm-manager, Pandaroo, Trove, PrintRegistry, PrintStash (a rebrand to "Encaje" in commits), Pocket Print Farm (v0.3.0, empty notes), FarmSlicer, BamDude, FARMONE, Repetier, 3DQue, STL Shelf, FilaStash, Spool: Filament Tracker, Spool cost calculator, Printfarm, FilaMan, SpoolLab, Filamuze, 3dPrintOps, Quote3D, Quot3D, MakerQuote.IO, 3DPCC, Prinate, PrintPulse, 3DPBOSS, Print Farm Manager, SpoolDeck, Printlooper, DigiFabster, PolymagicPrice, Filaquote, MakeQuote, Tally 3d, PrinTopic, AutoPrintFarm, 3D Price Lab, 3DPPC, MeshTune | **No dated change that matters.** PrintMate's 2026.11.01 (20 Nov) was already in the 11-22 entry | ✅ / ⚠️ |
| CalcuMake | Repo unchanged; calcumake.com still fails DNS | ⚠️ repo only |
| O.D.I.N. | DNS failure for the **third week running** | ❌ ENOTFOUND |
| OctoFarm | Still dead (last push May 2023) | ✅ |
| Watchtower, Spoolara, CalcMyPrint, FlowQ, Print Planner, FlowForgeStudio, 3D Print Desk | Title only, and Chrome was refused. **Watchtower's shipping status and Spoolara's desktop app are still unknown** | ❌ |
| 3D Filament Profiles | 429 again | ❌ |
| Bambu Farm Manager | The wiki returned 402 | ❌ |
| Printuple | **No own site found**: printuple.com is 404 and printuple.app has no DNS. The Play listing is JavaScript-only | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |
| BuildBee, 3DiWell, RIGHTPrint, STLMaid, Obloid | Not readable or not found, as in every run since §7 | ❌ |

**No shutdowns confirmed.** O.D.I.N. has been unresolved for three weeks, and BatchBoard is
delisted. **No product added ZATCA, Saudi e-invoicing or Arabic.**

### New products

None is books-first with tax compliance, and none is aimed at Saudi Arabia.

| Product | Category | Model | Read? |
|---|---|---|---|
| [BamBuddy (iOS)](https://apps.apple.com/us/app/bambuddy/id6790214398) (WeMeekIt; not the Bambuddy project) | **A native Apple Bambu monitor that grew a farm mode** (2.1, 9 Nov): one queue for all printers, an empty-plate check, filament shopping lists, **PDF print reports and quotes**, scheduling and automations. LAN, or a self-hosted Bambuddy server. iPhone, iPad, Mac, Watch, TV and Vision. 12 languages, no Arabic | Free (1 printer); Pro ≈ $1.99/mo, $12.99/yr, $24.99 lifetime | ✅ App Store |
| [FarmPrint](https://github.com/blackburndesigned/farmprint-app) | Local-first desktop app (GPL, created 19 Nov, v0.9). It splits each order into parts and colours, assigns printers, **exports plates to Bambu Studio, Orca or PrusaSlicer**, and prints packing cards with a parts checklist. Also a status board, leftover stock, and money and material reports | Free | ✅ README |
| [Logic Print Hub](https://github.com/LogicRepairs/logic-print-hub-releases) | Mac and Windows desktop app (created 21 Nov, "early"): one order queue that **starts Bambu LAN prints by itself when safety checks pass**, and local customers | Price not stated | ✅ README |
| [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) | Self-hosted request queue for one owner and friends (MIT, 6 Nov): MakerWorld/Printables links or uploads, a 3D preview with a plate-fit check, material cost per person, prepayment and credit balances. DE/EN/FR | Free | ✅ README |
| [Print Farm ERP](https://github.com/sntbi/print-farm-erp) | One Buenos Aires shop's own system (25 Nov): orders with discounts, invoices, cash in and out, filament stock, a queue on Bambu's cloud, a delivery calendar, a Gemini chat assistant. Spanish. Tax is not mentioned | Private build | ✅ README |
| [Fleet View](https://github.com/JakubDotPy/connect-fleet-view) | Prusa Connect extension (MIT, 17 Nov): the farm drawn as racks, shelves and slots, with pause, stop and preheat per shelf | Free | ✅ README |
| [Profit Print](https://apps.apple.com/us/app/id6757280580) (3DPrinter Cost Calculator) | iOS calculator with quotes from draft to paid, invoices, and **US sales tax (no VAT)** | Free; Pro $4.99/yr or $19.99 lifetime | ✅ App Store |
| [SpoolStack](https://apps.apple.com/us/app/spoolstack/id6762043296), [3D Printer Toolkit](https://apps.apple.com/ca/app/3d-printer-toolkit/id6785192015) | Spool inventory with filament on order and reorder links; hole and thread compensation with QR part labels | Free to $49.99/yr | ✅ App Store |
| [Printerhive](https://printerhive.com), [3DCDesign](https://apps.apple.com/us/app/3dcdesign/id6621198431), BambuFarm, PandaWatch, Make3D, 3D Print Assistant | **Older; first read this week.** Printerhive is a Bambu-first cloud farm tool on a Raspberry Pi (EN/CS, no invoicing). 3DCDesign (since Aug 2024) has quotes, invoices with a payment QR, customers, stock and purchase orders on its top tier. The rest are monitors and spool apps | mixed | ✅ |
| Inventora | Generic Shopify maker inventory since 2021, nothing specific to 3D printing | $23–$120/mo | ✅ — not a competitor |

Seen in snippets only, not read: two Google Play quote-and-invoice calculators ("3D Print Pricing &
Cost", "3D Print Cost Calculator IQ"), Tag My Spool, ODIN PFM (an iOS client for O.D.I.N.), and
SeekMake (a manufacturing marketplace; its site returned an error).

**Saudi / Arabic: none found again.** Three Arabic queries found only Pea3D, which is already
listed. "ZATCA 3D printing" found only general e-invoicing tools (FatooraZ, Mu'tamad and ZATCA
Tools on Shopify, Odoo modules, Zoho).

### Bed Ready converter

Bed Ready's own comparison page (`compare-u1-converters/page.tsx`) is dated **2 November**. It
lists u1convert, bl2u1, U1 Forge, any2orca/b2o, the MakerWorld→U1 extension and PaintPort. **Neither
LayerHound nor SlicerBridge is on it.**

**[LayerHound](https://layerhound.com/)**, by FilamentHound. Read: the home page, the sitemap and
all four `/convert/` pages; `/changelog` is 404.

- **Targets are unchanged since 26 Nov:**
  - the Snapmaker U1, opened in Snapmaker Orca;
  - the Flashforge AD5X / Adventurer 5X;
  - the Adventurer 5M / 5M Pro, which is single-extruder;
  - the Creator 5 / 5 Pro.

  The Flashforge files open in Flash Studio. The site now shows **v0.6.0**.
- **It reads more than the 26 Nov note said.** Unknown whether that is new or was simply not
  recorded then.
  - 3MF projects from Bambu Studio, OrcaSlicer, PrusaSlicer, SuperSlicer, Creality Print,
    Anycubic Slicer Next and Snapmaker Orca.
  - Downloads from MakerWorld, Printables and Creality Cloud.
  - Meshy exports, and plain 3MF with coloured faces.
- **What it keeps:** settings, supports, plates, paint, filament changes and Bambu colour mixing.
- **What it changes:**
  - It swaps in the maker's stock profile and start/end G-code.
  - It **caps speeds and accelerations, with a one-click "reconvert at the original speeds"**,
    and caps temperatures per printer.
  - It maps up to 4 filaments to slots; past 4 it offers swap pauses or shared slots. On the
    single-extruder 5M it offers swap pauses or one colour.
- **Other features:**
  - a nozzle picker (U1 0.2–0.8, Flashforge 0.25–0.8);
  - plates centred, never scaled;
  - **batch conversion** and a **change report**;
  - installable, and **"works offline after the first load"**.

  "Never uploaded"; free; no account; English only.
- **Business model:** not stated. Every page carries a FilamentHound banner. FilamentHound is a
  filament price tracker, and its `/about` page says retailer clicks are affiliate links.

**Others found:**

| Tool | Targets | Reads | How | Price | Read? |
|---|---|---|---|---|---|
| [SlicerBridge](https://glama.ai/mcp/servers/v9m7i47pwi) | **35 printers**: Bambu, Creality K2/K1C, Elegoo Centauri, Anycubic Kobra S1/3, Flashforge AD5X/C5, QIDI, Prusa, Snapmaker | Bambu, Orca and forks; not PrusaSlicer | Desktop CLI **plus an MCP server** | Free, GPLv3 | ✅ Glama listing |
| [3MF to U1](https://chromewebstore.google.com/detail/doldcglleomcokhogkmlmdgfbcnaaenk) (Chrome) | U1 | Bambu/Orca, Prusa/SuperSlicer | An extension that catches downloads | Not stated | ✅ v1.1.5, ~4k users |
| [btu](https://pkg.go.dev/github.com/nzlov/btu) | U1 | Bambu Studio | Go CLI with Full Spectrum modes and swap planning across plates | Free, MIT | ✅ |
| [objera Bambu→U1](https://forum.snapmaker.com/t/bambu-to-snapmaker-u1-3mf-converter/42415) | U1 | Bambu, MakerWorld | Browser | Free | ⚠️ forum post only |
| [Flip3D Bambu→Prusa](https://flip3d.app/tools/bambu-3mf-to-prusa) | PrusaSlicer / plain 3MF | Bambu, Orca | Browser, local | Free | ✅ |
| [bl2u1](https://bl2u1.nbn.cat/), [U1 Forge](https://inkwell.wiki/snapmaker-u1-3mf-forge) | Already on Bed Ready's page, unchanged in scope | | | | ✅ |

Seen in snippets only: a "Bambu Converter" Chrome extension (U1 and Creator 5), a paid HueForge
3MF export plugin that retargets to Prusa, Creality, Anycubic and Elegoo, and u1convert (title only).

**Checked against `~/dev/bedready/src`:**

| Rival feature | Bed Ready | Where |
|---|---|---|
| Batch conversion | **Has it** (a false alarm) | `batchConvert` in `convert/page.tsx` returns a ZIP |
| A report of what changed | **Has it** | the diff panel in `convert/page.tsx` (`diff.clamped`, `diffClamped`) |
| Speed and acceleration caps | **Has it** | the U1 ceilings in `lib/convert.ts` (line 871 on) |
| A nozzle picker | **Has it** | 0.2–0.8 derived from the tested 0.4, plus High Flow (`lib/u1-high-flow.ts`) |
| **The Flashforge AD5X / Adventurer 5M / Creator 5 as targets** | **Gap** | `lib/targets.ts` holds the U1; the Bambu X1C, P1S and A1; the Prusa MK4/MK4S + MMU3 and CORE One INDX 4T/8T; and the Creality K2 Plus. "flashforge" appears only on the comparison page, as an any2orca input |
| **"Reconvert at the original speeds"** | **Gap** | nothing skips the clamp; `keepSpeed`, `uncap` and `originalSpeed` match nothing |
| **Works offline / installable** | **Gap** | `src/app/manifest.ts` exists, but there is no service worker in `src/` or `public/` |
| Meshy exports by name | **Not found by name.** Whether a Meshy 3MF already converts as "coloured faces" is untested | — |
| 35 targets and an MCP server (SlicerBridge) | Bed Ready has 9 targets and no MCP | `lib/targets.ts` |

### The finding: the agent interface splits on writing, and the books are still Khayt's alone

- **Three products now answer R10.4's question three different ways:**
  - Meshory shipped MCP with writes gated by the user's approval in the app.
  - Kiln asks the owner to approve every order.
  - Printago's farm MCP (17 Nov) acts directly.

  Khayt's answer (agents read the books and never write them) is still the strictest. **No MCP
  server found reads invoices, receivables or a P&L**, apart from Khayt's.
- **Costing spread further into the free self-hosted tools, and none of them invoices or handles
  tax.**
  - SnapCon now costs filament and energy for each U1 print.
  - Bambuddy's daily build charges energy and wear.
  - PrintOps added purchase orders with goods receipts.
- **Arabic and tax did not move.** FoxTrack's document languages are confirmed as
  EN/FR/DE/ES/NL. Its help says outright that it cannot print a QR code on an invoice, and a
  Saudi simplified tax invoice requires one.
- **Bed Ready's ground moved more than Khayt's this week.**
  - LayerHound covers Flashforge's multicolour machines and works offline.
  - SlicerBridge claims 35 targets behind an MCP server.

  Bed Ready's comparison page, dated 2 Nov, names neither.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| A slicer "virtual printer" on Windows/Linux | FoxTrack Bridge, Bambuddy's Connect-slicer page | `lib/main/slicer-upload.js` (#2671) |
| A print-time and filament estimate on every 3MF | Printago (24 Nov) | R1: the 3MF's own sliced figures, else a geometric estimate (`lib/public-quote.js`, `lib/gcode-parse.js`) |
| Routing a job to a fitting printer | Printago's routing preferences | `lib/auto-dispatch.js`, `lib/print-fit.js` (it proposes; a person confirms) |
| Energy and wear in a print's charge | Bambuddy daily, SnapCon | `lib/print-energy.js`, and `wearRate` in `lib/calculator-cost.js` |
| Purchase orders and goods receipts | PrintOps 1.2.8.5, 3DCDesign | `lib/purchase-orders.js` (`receive`). Whether a PO can be received in parts was not checked |
| A material forecast | PrintOps | `stock_runway` in `KhaytMcp`, and `lib/reorder.js` |
| Filament already on order is counted | SpoolStack | `lib/reorder.js` skips items that already have an open (draft/ordered) purchase order |
| A stop alert that names the cause | Spool Master 2.0.13 | `lib/printer-alerts.js`, `lib/bambu-faults.js` (run-out, jam and others) |
| A deposit against an order | Bambuddy daily, PleasePrintIt | `paidAmount` deposits, carried through `lib/split-order.js` |
| A licence check before a model is sold | OpenPrintHQ | `ModelLicence.swift` (`sellable`) warns, as recorded on 11-15 |
| A wall or status board | FarmPrint, SimplyPrint's layout map | `ShopFloor.swift`, `Kiosk.swift` |
| An empty-plate check before the next print | BamBuddy (iOS), Logic Print Hub | `bedClearedAt` in `lib/auto-dispatch.js`, and the iPhone's "Bed is clear" (#2694) |

### Verified gaps

- **Unchanged from 11-22**, each re-checked above:
  - the zero-rated or exempt sale;
  - skipped objects;
  - the AMS slot;
  - picture search;
  - camera failure detection;
  - one electricity tariff.
- **Stock counted as "how many can I build from the parts on hand"** (OpenPrintHQ).
  - `canBuild`, `buildable` and `maxBuild` match nothing.
  - `lib/shelf-sale.js` counts finished pieces on the shelf, not kits that could be assembled.
  - This was checked by name only, so it is not ranked.
- **A carbon footprint per print** (SimplyPrint). Nothing matches `carbon` except the carbon filter
  and rods in the maintenance list. Not ranked: no Saudi buyer was found asking for it.
- **Printer reservations** (SimplyPrint). Nothing matches. Not ranked, because a 2-printer shop can
  see both of its printers.
- **Bed Ready:** Flashforge targets, a "keep the original speeds" choice, and offline use (see
  above).

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English. Bed
Ready's buyer is a hobbyist.

1. **A sale that carries no VAT, with its reason.** This is 11-22's idea 1, unchanged and still
   first. Tax is the one ground nobody else holds, and Khayt's own return admits the hole.
   - *First:* read ZATCA's rules for zero-rated and exempt supplies.
   - *Effort:* medium. *Lanes:* lib (`order-money`, `invoice-document`, `vat-return`), then Mac,
     Electron and iPhone.
2. **Skipped objects become missing pieces.** This is 11-22's idea 2, unchanged. SnapCon now gives
   free U1 farms a cost per model, so a U1 shop's piece count matters more, not less.
   - *Effort:* small to medium. *Lanes:* lib, then Mac, then Electron.
3. **Bed Ready: add LayerHound and SlicerBridge to the comparison page.**
   - *What:* add both rows and re-date the page, keeping the page's own rule that every claim
     comes from the rival's page. Say honestly that LayerHound covers Flashforge and works
     offline, and that Bed Ready does neither.
   - *Why:* the page is how a U1 owner searching "U1 3mf converter" finds Bed Ready. It is four
     weeks old, and two rivals are missing.
   - *Effort:* tiny. *Lane:* the bedready.io website (its own repository).
4. **Bed Ready: let the user keep the creator's speeds, with a warning.**
   - *What:* a choice beside the change report that leaves speeds and accelerations as the source
     file set them, and says the printer's limits may then be exceeded.
   - *Why:* LayerHound offers this in one click. Today Bed Ready's report shows that a speed was
     capped but gives no way to keep it.
   - *Effort:* small. *Lane:* bedready.io (`lib/convert.ts`).
5. **Bed Ready: the Flashforge AD5X and Creator 5 as targets.**
   - *Why:* LayerHound, SlicerBridge and a Chrome extension all target them. Bed Ready's list
     stops at the U1, Bambu, Prusa and Creality.
   - *First:* a real Flash Studio or Orca export for each machine, the same rule as the U1's
     tested 0.4 profile. A derived profile must be labelled as one.
   - *Effort:* medium per printer. *Lane:* bedready.io.
6. **Refresh the website comparison table.**
   - FoxTrack's documents are now confirmed as EN/FR/DE/ES/NL with no Arabic, and its help says it
     cannot print an invoice QR.
   - Meshory has MCP.
   - SimplyPrint's Shop is still limited to a few farms.
   - MeshVault is priced in A$.
   - *Effort:* tiny. *Lane:* khaytapp.com.
7. Carried over: **the AMS slot** (blocked on a Bambu) and **picture search** (medium, Mac).

### Deliberately not doing

- **Agent writes behind an approval prompt** (Meshory) **or with none** (Printago). R10.4 holds:
  `KhaytMcp` reads the books and never writes them, and an approval prompt is not the store's
  write chain.
- **Starting the next print by itself when "safety checks pass"** (Logic Print Hub). This is R10.2.
- **Exporting plates to the slicer from an order** (FarmPrint). Slicing stays in the shop's own
  slicer (R10.1), and the slicer already sends to Khayt (#2107, #2671).
- **Pooled filament stock across a farm, layout maps, a carbon footprint** (SimplyPrint). These
  are farm-scale problems, not a 2-printer shop's.
- **An MCP server in Bed Ready** (SlicerBridge). Bed Ready is a browser tool for hobbyists.

### Next reading

- Get headless Chrome or curl allowed for the session. Watchtower, Spoolara, CalcMyPrint and FlowQ
  have now gone four weeks unread, and Reddit has never been read.
- Read Stimalo's and Meshory's prices after Black Friday ends on 30 Nov.
- Is BatchBoard delisted for good? Is O.D.I.N. gone?
- Has SimplyPrint's Shop opened to all Print Farm plans, and does it invoice?
- Read 3D Print Calculator's language list.
- Read ZATCA's own pages on zero-rated and exempt supplies before idea 1 is built.

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog), [pricing](https://foxtrack.studio/pricing), [help: invoices](https://foxtrack.studio/help/invoices), [help: customers](https://foxtrack.studio/help/customers), [help: documents](https://foxtrack.studio/help/documents) ·
Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [blog](https://simplyprint.io/blog), [28 Nov post](https://simplyprint.io/blog/pooled-filament-stock-farm-layout-shop-update/), [pricing](https://simplyprint.io/pricing) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) · Meshory [roadmap](https://meshory.com/roadmap) · [MeshVault](https://www.meshvault.app/) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · PrintOps [releases](https://github.com/ichwars/PrintOps/releases) ·
SnapCon [releases](https://github.com/ezeitoun/SnapCon/releases) · [OpenPrintHQ](https://github.com/norjms/openprinthq) ·
Kiln [releases](https://github.com/codeofaxel/kiln/releases) · PrintStream [releases](https://github.com/PrintStreamApp/printstream/releases) ·
[FilaOps](https://github.com/Blb3D/filaops) · PrintTender [releases](https://github.com/frankt2012/PrintTender/releases) ·
OctoPrint [releases](https://github.com/OctoPrint/OctoPrint/releases) ·
[Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) · [Spooly](https://apps.apple.com/app/id6759335319) ·
[SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) · [BatchBoard](https://apps.shopify.com/batchboard) ·
[Printelize](https://printelize.com/) · [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) ·
3D Print Calculator [pricing](https://3dprintcalc.no/pricing) · Stimalo [pricing](https://stimalo.com/pricing) ·
Layers [what's new](https://layers.app/whats-new) · [PrintMate](https://apps.apple.com/us/app/3d-print-cost-sales-printmate/id6743996044) ·
[3D Print Pricing](https://3dprintpricing.pro/) · [3D Print Farm](https://www.3dprint.farm/pricing) · [Print Hive](https://www.printhiv3d.com/pricing) ·
AutoQuote3D [pricing](https://autoquote3d.com/pricing) · 3DPrinterOS [pricing](https://www.3dprinteros.com/pricing) ·
New: [BamBuddy (iOS)](https://apps.apple.com/us/app/bambuddy/id6790214398) · [FarmPrint](https://github.com/blackburndesigned/farmprint-app) ·
[Logic Print Hub](https://github.com/LogicRepairs/logic-print-hub-releases) · [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) ·
[Print Farm ERP](https://github.com/sntbi/print-farm-erp) · [Fleet View](https://github.com/JakubDotPy/connect-fleet-view) ·
[Profit Print](https://apps.apple.com/us/app/id6757280580) · [SpoolStack](https://apps.apple.com/us/app/spoolstack/id6762043296) ·
[3D Printer Toolkit](https://apps.apple.com/ca/app/3d-printer-toolkit/id6785192015) · [Printerhive](https://printerhive.com) ·
[3DCDesign](https://apps.apple.com/us/app/3dcdesign/id6621198431) · [BambuFarm](https://apps.apple.com/us/app/bambufarm-3d-printer-monitor/id6757677427) ·
[PandaWatch](https://apps.apple.com/us/app/pandawatch/id6758112923) · [Inventora](https://apps.shopify.com/inventora) ·
Bed Ready converter: [LayerHound](https://layerhound.com/) ([U1](https://layerhound.com/convert/snapmaker-u1), [AD5X](https://layerhound.com/convert/flashforge-ad5x), [5M](https://layerhound.com/convert/flashforge-adventurer-5m), [Creator 5](https://layerhound.com/convert/flashforge-creator-5)) ·
[FilamentHound about](https://filamenthound.com/about) · [SlicerBridge](https://glama.ai/mcp/servers/v9m7i47pwi) ·
[3MF to U1](https://chromewebstore.google.com/detail/doldcglleomcokhogkmlmdgfbcnaaenk) · [bl2u1](https://bl2u1.nbn.cat/) ·
[U1 Forge](https://inkwell.wiki/snapmaker-u1-3mf-forge) · [btu](https://pkg.go.dev/github.com/nzlov/btu) ·
[objera (forum)](https://forum.snapmaker.com/t/bambu-to-snapmaker-u1-3mf-converter/42415) · [Flip3D](https://flip3d.app/tools/bambu-3mf-to-prusa)

*Caveat, as §5–§7: vendor pages, READMEs and store listings read once through a summarising
fetch, not hands-on evaluations. Enough to place a product, not to trust a feature matrix.*

---

## Weekly reading — 2026-12-06

Every product in §0, §6, §7, the weekly entries and the watch lists was re-read, the field was
searched for new products, and the Bed Ready converter's rivals were read again. The baseline is
the **2026-11-29 reading, which is still in open PR #2765 and not yet on `main`**; "since 11-29"
below means since that entry. It ran on Turki's Mac with five parallel readers using WebFetch,
WebSearch and the read-only GitHub API. Every claim about Khayt below was checked against `lib/`,
`renderer/`, `mac/KhaytCore/Sources` and `ios/` at `5f3a213fb`, and every claim about Bed Ready
against `~/dev/bedready/src` as it stands on disk.

**Limits on this run:**

- **Headless Chrome could not be used, a fifth week running.** Every form of the command needed an
  approval a non-interactive session cannot give. Watchtower, Spoolara and CalcMyPrint are ❌ again
  (title only).
- **Reddit could not be read.** WebFetch refuses old.reddit.com and the `.rss` feed; a
  `site:reddit.com` search returned no Reddit results; a search restricted to reddit.com fails with
  "domains are not accessible to our user agent".
- **ZATCA's own documents could not be read.** WebFetch returned the four PDFs as undecodable
  binary, and a local `pdftotext` was not permitted. What is written below about ZATCA comes from
  search summaries of those PDFs and is marked as leads, not facts.
- **Git history in `~/dev/bedready` could not be read** (not permitted), so what changed in Bed Ready
  since 11-29 is not known; only its current state is.
- **Layova was not read on purpose** (`robots.txt` excludes ClaudeBot).
- App Store pages give "N days ago"; dates marked "~" are today minus N.

### What the 2026-11-29 ranked ideas became

| Idea | State | Where |
|---|---|---|
| 1. A sale that carries no VAT, with its reason | **Still a gap** | `vatExempt`, `taxExempt`, `zeroRated`, `vatCategory`, `isExport` and `exemptReason` match nothing outside docs and tests. `lib/vat-return.js` line 164 still says "Khayt applies one rate to every sale". `TaxCategory` and `VATEX` match nothing in `lib/`, `mac/KhaytCore/Sources/KhaytCore` or `ios/` |
| 2. Skipped objects become missing pieces | **Still a gap** | `excludedObjects`, `skippedObjects`, `excludedCount` and `missingPieces` match nothing in code |
| 3. Bed Ready: add LayerHound and SlicerBridge to the comparison page | **Not done** | `compare-u1-converters/page.tsx` still has `UPDATED = "2 November 2026"`. "LayerHound" appears only in `lib/convert.ts` comments (the 26 Nov side-by-side tests) |
| 4. Bed Ready: keep the creator's speeds | **Still a gap** | `keepSpeed`, `originalSpeed` and `uncap` match nothing |
| 5. Bed Ready: Flashforge targets | **Still a gap**, though the target list grew | `lib/targets.ts` now lists **21 targets**: the U1 plus the Bambu X1C, P1S, A1, A1 mini, A1 (no AMS), P2S and H2D; Prusa MK4/MK4S + MMU3, MK4S, CORE One INDX 4T/8T and XL 5T/2T; Anycubic Kobra S1 and Kobra 3; Creality Hi, K2 Plus and Ender-3 V3; Elegoo Centauri Carbon + CANVAS. Six carry a `2026-12-03` comment. The 11-29 entry counted 9; whether the rest were missed then or added since is not known (see limits). No Flashforge |
| 6. Refresh the website comparison table | **Not checked**: khaytapp.com is its own repository | — |
| Carried: AMS slot, picture search | **Still gaps** | `tray_type`, `tray_color`, `tray_uuid`, `tag_uid`, `VNClassifyImage` and `featurePrint` match nothing in code |

### Products already on the list

| Product | Change since 2026-11-29 | Read? |
|---|---|---|
| [Printago](https://printago.io/changelog) | **2 Dec, "Part Versions, Plate Tags, and Queue Redesign":** replacing a part's file keeps a version; plates can print snap-off tags naming their orders; the queue can be edited from a phone; **"reprint only skipped objects"**; Studio's assistant takes a pointed-at model. **Roadmap moved:** In Progress is now Printer Compatibility, Reporting and Canvas Tool; Up Next is **Farmloop Integration** and Part Estimation; Exploring is Quote Portal and **"Part & SKU Inventory"**. Still no invoices, quotes or tax | ✅ changelog, roadmap |
| [SimplyPrint](https://simplyprint.io/blog) | No post after 28 Nov. The Shop is still for "a small group of print farms" on Print Farm and Enterprise; Etsy "roughly two weeks away", Shopify "between two weeks and a month". **The post does not mention invoicing, tax or payments.** Free / $5.99 / $9.99 / $39.99 / $299 | ✅ |
| [Meshory](https://meshory.com/roadmap) | **v1.15.0 (3 Dec):** library folders, estimates for a chosen printer, QIDI Studio 3MF. **Holiday sale $32.99 until 4 Jan** (list $39.99); **Lifetime $69, "rising to $99 on Jan 1"**. A ChatGPT remote relay is "built and being tested". No Arabic | ✅ roadmap, pricing |
| [MeshVault](https://www.meshvault.app/) | **v2.7.3.0** desktop (server 2.7.2.0), undated. **The page now shows US$19.99**; on 11-29 it showed A$19.99. A regional page and a price change cannot be told apart | ✅ (`/changelog` 404) |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | Stable still v1.3.2. **Daily 1.3.3b1 (5 Dec) adds SAR as a cost currency**, shipping its own glyph for the new riyal sign (U+20C1) | ✅ GitHub API |
| [BamDude](https://github.com/kainpl/bamdude/releases) | **v0.7.4 (2 Dec), v0.7.5 (6 Dec): MCP reports including "orders with cost and margin"**, personal data behind its own opt-in, ready-made packages for Claude Desktop and Claude Code. Also dispatch notes, printable write-off acts (`WO-…`), a SKU per variant, external order IDs, electricity price history, wear per hour | ✅ GitHub API |
| [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) | 1.9.0–1.11.3 (4–5 Dec): **the Saudi riyal as a currency (1.10.0)**, Spoolman import, several files per order; a "Farm edition" beta in a separate repo | ✅ commits |
| [FarmPrint](https://github.com/blackburndesigned/farmprint-app/releases) | v0.9.37 (2 Dec): Insights as PDF, batch kitting cards. v0.9.38–39 (4 Dec): **part costs; a product price fixed or the sum of its parts** | ✅ GitHub API |
| [SnapCon](https://github.com/ezeitoun/SnapCon/releases) | v2026.11.2 (30 Nov): U1 camera video (on the paxx12 extended firmware), firmware detection, remote access on Linux/Docker | ✅ GitHub API |
| [OpenPrintHQ](https://github.com/norjms/openprinthq) | 16 PRs on 30 Nov, no release: **the Snapmaker U1 as a Klipper printer**, Bambu H3C, U1 toolhead slots | ✅ commits |
| [Kiln](https://github.com/codeofaxel/kiln) | No release. Commits 1–6 Dec point to a paid tier: a **contributor licence agreement** (4 Dec), "Kiln Pro" wording, a free-week checkout (6 Dec) | ✅ commits |
| [PrintStream](https://github.com/PrintStreamApp/printstream/releases) | v1.4.0–1.4.6 (30 Nov–6 Dec): six more languages (no Arabic), a workspace currency, order part counting fixed | ✅ GitHub API |
| [PrintOps](https://github.com/ichwars/PrintOps) | No release. Commits: Spoolman RFID, spool CSV, nozzle-aware dispatch | ✅ commits |
| [FilaMan](https://github.com/Fire-Devils/filaman-system/releases), [PrintStash](https://github.com/xiao-villamor/PrintStash), Pocket Print Farm | FilaMan v3.4–3.6 (3–5 Dec): Russian, UAH. PrintStash: analytics work (4–5 Dec); "Encaje" not seen in the commits read. Pocket Print Farm: an AI "Insights" reader over printers, spools and costs (1–2 Dec) | ✅ |
| [BamBuddy (iOS)](https://apps.apple.com/us/app/bambuddy/id6790214398) | **2.1 → 2.4.** 2.3 (28 Nov): Printer Doctor, Apple Watch. 2.4 (~3 Dec): **a 30-day stock forecast** and on-device AI print monitoring (iOS 27). No Arabic | ✅ App Store |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) | 2.0.13 → **2.0.18** (~4–5 Dec): Turkish lira and 15 more currencies, thermal labels, Snapmaker U1, cameras. Arabic still in | ✅ App Store |
| [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) | 1.5.4 (~3 Dec): "Runs out first", Reorder on Amazon, "Honest profit" (an unpriced filament no longer counts as free). 1.5.5 (~5 Dec): a **"Count stock"** screen. Pro shown as $17.99/mo, $149.99/yr, $349 lifetime | ✅ App Store |
| [Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926), [3D Printer Toolkit](https://apps.apple.com/ca/app/3d-printer-toolkit/id6785192015) | v2.5 (~5 Dec): Bambu H3C/P3C, 342 Bambu colours; Arabic still in. Toolkit 6.4 (28 Nov) and 7.3 (~5 Dec): part photos on labels, a Bluetooth printer build | ✅ App Store |
| [Stimalo](https://stimalo.com/pricing) | Black Friday over: Pro is **€5.99/mo or €59.90/yr** | ✅ |
| [3D Print Pricing](https://3dprintpricing.pro/) | v12.1.0 (was 12.0.0). The changelog shows no entries, so what changed is unknown | ⚠️ |
| [Printelize](https://printelize.com/en/ProPricingPlans) | **The pricing link still serves gambling spam**; the home page is clean | ✅ |
| [AutoQuote3D](https://autoquote3d.com/pricing) | Now names an "official Claude connector and ChatGPT app"; "tools that make changes are flagged so the assistant asks for your approval first". Undated ("Prices as of October 2026") | ✅ |
| [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/), [3DPrinterOS](https://www.3dprinteros.com/pricing) | Prusa: still no price. 3DPrinterOS: a "save up to 50% on your first year" pop-up, no end date | ✅ |
| [3D Print Calculator](https://3dprintcalc.no/welcome) | "Available in 11 languages", still none named; only English shows | ⚠️ |
| [BatchBoard](https://apps.shopify.com/batchboard) | **Still delisted**, a second week | ✅ |
| FoxTrack, 3D Print Manager, Layers, Print Hive, Printlooper, Quote3D, SpoolDeck, 3D Print Farm, LayerMath, Printerhive, 3DPBOSS, MakerQuote.IO, DigiFabster, Print Farm Manager, 3DPPC, Manuflo, Filaquote, Quot3D, PrintMate, Spooly, Profit Print, SpoolStack, SpoolLab, Filamuze, 3D PrintWiz, 3DCDesign, STL Shelf, FilaStash, Printventory, MeshTune, MakeQuote, Tally 3d, PrinTopic, Pea3D, FilaOps, PrintTender, OctoPrint, 3DPrintForge, U1 Print Hub, print-farm-manager, Pandaroo, Logic Print Hub, Print Farm ERP, Fleet View, CalcuMake, FarmSlicer, PrintRegistry | **No dated change that matters.** FoxTrack's newest entry is still 10 Nov. 3DPrintForge's latest release is v1.1.25 (12 Jul), not the v1.1.24 recorded on 11-22 | ✅ |
| Watchtower, Spoolara, CalcMyPrint | Title only. **Watchtower's licences and Spoolara's desktop app are still unknown**, five weeks on | ❌ |
| FlowQ | Menus only | ⚠️ |
| Print Planner, FlowForgeStudio, 3D Print Desk, Prinate, PrintPulse, 3DPCC, 3D Price Lab, Calcura3D, PolymagicPrice, AutoPrintFarm, 3dPrintOps, Trove | No own URL or repository found this run (one search each, or a combined search) | ❌ not found |
| O.D.I.N. | No repository found, and the domain has failed for weeks. **Treat as gone** until it reappears | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |

**No shutdowns confirmed** (BatchBoard delisted; O.D.I.N. presumed gone). **No product added ZATCA or
Saudi e-invoicing.** For the first time, **the Saudi riyal itself moved**: Bambuddy and PleasePrintIt
added SAR in the same week.

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [I3D](https://github.com/moh-a001/I3D) (3 Dec) | **The first Arabic-first 3D-printing shop tool found in ten weeks of looking.** A Google Sheets app: customers, orders, payments, expenses. No invoices, VAT or ZATCA named | **PolyForm Noncommercial** (commercial use forbidden), 0 stars | ✅ README |
| [SlicERP](https://github.com/SimonKronenberger/SlicERP) (4 Dec) | Windows app: costing, quotes, order confirmations and invoices **with VAT shown net / VAT / gross** (off for small businesses), stock, bought-in parts with restock links, a minimum price, a year-end archive, and "Create a new order?" when the slicer prints. German market | Free, not open source | ✅ README |
| [PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) (updated 4 Dec) | WooCommerce quoting plugin: instant price from STL/3MF, an approval queue, **counter-offers**, PDF quotes, an invoice email for a manual quote. Tax from WooCommerce, with EU reverse charge | Free to 5 paid orders a month; paid plans unpriced | ✅ |
| [3DPrint_Ledger](https://github.com/postmanpat-303/3DPrint_Ledger), [3dp-mission-control](https://github.com/jeebot678/3dp-mission-control), [Cotiza3D](https://github.com/Gamavg06/Cotiza3D), [ido3dprint-mcp](https://github.com/allofdaniel/ido3dprint-mcp) | Small new repos (27 Nov–4 Dec): a desktop ledger with partial payments and a reseller "Repeat last order"; Etsy/eBay orders with QuickBooks reports; a Mexican quote app sharing PDFs over WhatsApp; a public MCP server that quotes in KRW | MIT / Commons Clause / open; 0 stars | ✅ READMEs |
| [u1-print-farm](https://github.com/kbaker827/u1-print-farm) (3 Dec), [PrintPort](https://github.com/Tinzia-Labs/PrintPort) (4 Dec) | **A third free Snapmaker U1 farm dashboard** (queue, auto-dispatch, Prometheus); a spool manager that reads a label photo with AI | MIT, AGPL | ✅ READMEs |
| [3D Print Quote Calculator](https://apps.shopify.com/3d-print-quote-calculator) | Shopify upload-to-quote app (launched 20 May 2026); 8 widget languages, no Arabic | Free to $29/mo | ✅ |
| [Craftybase → Stocksmith](https://craftybase.com/3d-printing-inventory-software) | Maker inventory and cost of goods with a 3D-printing page; **being renamed Stocksmith**. No quotes, invoices or VAT shown | Trial; prices not on that page | ✅ |
| [3D Print Cost](https://apps.apple.com/app/id6758351451) | iOS/Mac calculator with an itemised PDF invoice | $1.99 | ✅ App Store |
| HEXOstudios | Mac model library (listed 26 Nov). No business features, no Arabic | Free / $24.99 one-time | ⚠️ AlternativeTo listing only |

Seen in search snippets only, not read: SpoolTap (Android), Spool Buddy, Spool Shelf, SpoolSmart,
PolyStock, SpoolEase, and Prusa's turnkey print-farm offer (19 Nov).

**Saudi / Arabic:** I3D is the one find, and it is a spreadsheet with no tax documents under a
licence that forbids commercial use, so it is a signal, not a rival. Arabic searches otherwise
returned only Pea3D (unchanged). Salla's "3D images" app shows product models and has nothing to do
with books.

### Bed Ready converter

**[LayerHound](https://layerhound.com/)** is at **v0.7.0** (was 0.6.0). `/changelog` is still 404, so what
0.7.0 changed cannot be read. Targets unchanged: the sitemap still has the same four `/convert/`
pages (U1, AD5X, Adventurer 5M/5M Pro, Creator 5/5 Pro). It still caps speeds with "reconvert at the
original speeds", still says "After the page has loaded once, it works offline too", and is still
English only.

**Others:**

| Tool | Targets | Reads | How | Price | Read? |
|---|---|---|---|---|---|
| **[FilaShift](https://filashift.com)**, new to the list | **239 printers, 16 brands**; "convert for up to 9 more printers at once, downloaded as one ZIP" | Bambu, Orca, Prusa 3MF; MakerWorld, Printables; STL | Browser | Free (AGPL) with affiliate links | ✅ v3.2.16; slicer tests dated 24 and 30 Nov |
| **[FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter)**, new | AD5X, 5M/5M Pro, Creator 5/5 Pro | Bambu, Orca, Creality, Anycubic, Snapmaker Orca, Flash Studio | Docker web UI, CLI, desktop, **an OrcaSlicer 2.5 plugin tab** | Free (AGPL) | ✅ README; no releases |
| any2u1 (on the any2orca library) | U1 | Bambu, Orca, Creality, Anycubic, Elegoo, Flash Studio, QIDI, Prusa | Extension (Chrome, Brave, Edge, Firefox) | Free (AGPL) | ✅ **v0.2.0, 1 Dec** |
| MakerWorld to Snapmaker U1 | U1 | MakerWorld / Bambu | Extension | Free | ✅ **v1.10.0, 2 Dec**: switches to hybrid tree supports when adaptive layer height is found |
| 3MF Converter (Chrome, "paclf…") | U1, Creator 5, **Creality SPARKX i8** | Bambu | Extension | "Free forever" | ⚠️ store page looped; read from a mirror (v3.4.0, 21 Oct) |
| [bl_to_std](https://pkg.go.dev/github.com/BryanSmee/bl_to_std), Objera | U1 | Bambu | Go library (12 Oct); browser | Free | ✅ / ⚠️ forum post only |
| SlicerBridge, 3MF to U1, btu, Flip3D, bl2u1, U1 Forge | Unchanged | | | | ✅ |
| u1convert.com | U1 | | | | ⚠️ title only |

**Checked against `~/dev/bedready/src`:**

| Rival feature | Bed Ready | Where |
|---|---|---|
| Export to STL | **Has it** (false alarm) | `toStl` → `threeMFToSTL` in `convert/page.tsx` |
| Split per plate or per part | **Has it** | `splitExport` in `convert/page.tsx` |
| Swap pauses beyond the toolheads | **Has it** | `swapPauses`; `singleNozzleColourChanges` for single-nozzle targets |
| Languages beyond English | **Has it, with Arabic**; rivals have one to four | `messages/`: ar, de, en, es, fr, ja, zh |
| One file to several printers at once, as one ZIP (FilaShift) | **Not found by name.** Batch converts many files to one target | — |
| A bed-footprint preview, a spool-sufficiency estimate (FilaShift) | **Not found by name** | — |
| Keep the original speeds (LayerHound) | **Gap** | as above |
| Offline / installable (LayerHound) | **Gap** | `src/app/manifest.ts`, no service worker |
| Flashforge targets (LayerHound, FF-3MF-Converter, 3MF Converter) | **Gap** | `lib/targets.ts` |

### The finding: the riyal arrived in the field, and nobody followed it to the tax

- **Saudi Arabia became visible to the open-source tools.** Bambuddy (about 3,500 stars) and
  PleasePrintIt added SAR within a day of each other, Bambuddy with the new riyal glyph, and an
  Arabic-first shop app (I3D) appeared. None of them issues a tax invoice, so all three stop at the
  currency sign. What comes after it (the ZATCA QR in `lib/zatca-qr.js`, Arabic documents, the VAT
  return) is still Khayt's alone, but no longer unseen ground.
- **The agent interface reached the books for the first time.** BamDude's MCP reports "orders with
  cost and margin", so the 11-22 claim that no other agent reads money needs narrowing. It still
  holds for **invoices, receivables, tax and a P&L**, which BamDude does not have. AutoQuote3D now
  names a Claude connector that asks before it writes.
- **Skipped objects became a competitor feature.** Printago shipped "reprint only skipped objects"
  on 2 Dec; 3D Print Manager did on 2 Nov. Khayt's idea 2 has waited two readings while two rivals
  shipped it.
- **Bed Ready's field doubled again.** FilaShift claims 239 printers and four languages;
  FF-3MF-Converter lives inside OrcaSlicer; three tools now target Flashforge. Bed Ready still leads
  on languages (seven, with Arabic and Japanese) and on how much of the file it keeps. It trails on
  breadth and offline use.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| The new riyal sign | Bambuddy daily | `RiyalMark.swift`, `Money.swift`, `lib/invoice-document.js` (U+20C1) |
| A minimum price | SlicERP | `minPrice` in `lib/public-quote.js` and `lib/quote-sheet.js`; `minOrderAmount` in `lib/settings-edit.js` |
| Repeat the last order | 3DPrint_Ledger | `duplicateOrder` in `renderer/order-flows.js`; "order again" in `lib/customer-records.js` |
| A year-end archive | SlicERP | `batchArchiveOrders` in `renderer/logs.js` |
| Sharing a quote over WhatsApp | Cotiza3D | `lib/whatsapp-message.js`, `lib/whatsapp-send.js`, `lib/wa-template.js` |
| A 30-day stock forecast, "runs out first" | BamBuddy iOS 2.4, SpoolPilot | `lib/forecast.js`, `lib/reorder.js`, `stock_runway` in `KhaytMcp` |
| Bought-in parts with stock | SlicERP | `ModelConsumables.swift`, `lib/consumable-reorder.js` |
| Part costs summed into a product's price | FarmPrint 0.9.38 | consumables on the model carry into `lib/calculator-cost.js` (10-26 false alarm) |
| An agent connector that asks before writing | AutoQuote3D, Meshory | `KhaytMcp`, which does not write at all (R10.4) |
| AI import of a supplier invoice | Spooly Pro | `lib/supplier-invoice.js` and the receipt QR scan (11-22) |

### Verified gaps

- **Unchanged, each re-checked above:** the zero-rated or exempt sale, skipped objects, the AMS
  slot, picture search, camera failure detection, one electricity tariff.
- **ZATCA's tax categories are not modelled.** No `TaxCategory`, `VATEX` or category code in `lib/`,
  KhaytCore or `ios/`. This is idea 1 seen from the e-invoice side. Search summaries of ZATCA's XML
  standard say (*unverified*): each line carries category S, Z, E or O, and Z, E and O lines carry a
  `VATEX-SA-…` reason code (exports of goods and services are 32 and 33). **Confirm from the PDF
  before building.**
- **A shelf count** (SpoolPilot's "Count stock"). `stocktake`, `stockCount` and `countStock` match
  only storefront stock fields, not a counting screen. By name only, so not ranked.
- **A quote the customer can counter** (PrintPrice, PleasePrintIt). `counterOffer`, `requestChanges`
  and `proposePrice` match nothing. Not ranked: a Saudi shop haggles on WhatsApp, which Khayt already
  sends from.
- **Bed Ready:** Flashforge targets, keeping the creator's speeds, offline use, and (by name) one
  file to many printers.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English. Bed
Ready's buyer is a hobbyist.

1. **A sale that carries no VAT, with its reason.** Still first.
   - *Why:* the riyal arriving in other tools makes tax the line that separates Khayt from them,
     and this is the hole Khayt's own return admits.
   - *What changed:* the search leads give the shape. Each line gets a category (S/Z/E/O) and, off
     S, a `VATEX-SA` reason; the invoice prints it; the return gives it its own box.
   - *First:* open ZATCA's XML Implementation Standard and Tax Invoicing guideline by hand (URLs in
     the sources); this run could not.
   - *Effort:* medium. *Lanes:* lib (`order-money`, `invoice-document`, `vat-return`), then Mac,
     Electron and iPhone.
2. **Skipped objects become missing pieces, with a reprint of just those.** 11-22's idea 2. More
   urgent, same rank: Printago (2 Dec) and 3D Print Manager both have it now.
   - *Effort:* small to medium. *Lanes:* lib (`exclude-object.js`, `order-deduction.js`), then Mac,
     then Electron.
3. **Bed Ready: bring the comparison page up to date.**
   - *What:* add LayerHound, SlicerBridge, **FilaShift** and **FF-3MF-Converter**, and re-date it.
   - *Why:* it is five weeks old and four tools a U1 or Flashforge owner will find are missing. Say
     plainly that Bed Ready has seven languages with Arabic, where the rivals have one to four.
   - *Effort:* tiny. *Lane:* bedready.io.
4. **Bed Ready: work offline.** A service worker beside the existing `manifest.ts`, so the converter
   loads with no connection after the first visit, as LayerHound's does.
   - *Effort:* small. *Lane:* bedready.io.
5. **Bed Ready: keep the creator's speeds, with a warning.** 11-29's idea 4, unchanged.
   - *Effort:* small. *Lane:* bedready.io (`lib/convert.ts`).
6. **Say on khaytapp.com what comes after the riyal sign.**
   - *What:* one line answering "which 3D-printing software issues a ZATCA invoice in Arabic?" —
     the QR, the documents and the return.
   - *Why:* the open-source field now shows SAR, and a Saudi shop comparing tools will see the
     currency in several of them.
   - *Effort:* tiny. *Lane:* website (its own repository).
7. Carried over: **Bed Ready Flashforge targets** (medium per printer, a real export first), **the
   AMS slot** (blocked on a Bambu), **picture search** (medium, Mac).

### Deliberately not doing

- **An agent that writes, even behind an approval prompt** (AutoQuote3D, Meshory). R10.4.
- **Snap-off plate tags naming the order** (Printago). As on 11-22: the label already carries it.
- **A quote the customer counters in the app** (PrintPrice). The haggling happens on WhatsApp.
- **Printable write-off acts** (BamDude). Waste is already logged (`/api/waste`); a signed form for
  it is an Eastern-European bookkeeping custom, not a Saudi one.
- **239 printers in Bed Ready** (FilaShift). Each target needs a real export to test against, and a
  derived profile is labelled as one.

### Next reading

- Get headless Chrome, `pdftotext` or curl allowed for the scheduled session: Watchtower, Spoolara
  and CalcMyPrint have gone five weeks unread, Reddit has never been read, and ZATCA's own PDFs could
  not be opened.
- Merge or close PR #2765 (the 11-29 reading). Both it and this entry append to the end of this file.
- Is MeshVault US$ or A$? Did Meshory's lifetime go to $99 on 1 Jan?
- What did LayerHound 0.7.0 change? Does FilaShift's 239 include Flashforge and the U1?
- Does SimplyPrint's Shop invoice once Etsy and Shopify land? Does Kiln go paid?

### Sources

Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [28 Nov post](https://simplyprint.io/blog/pooled-filament-stock-farm-layout-shop-update/), [pricing](https://simplyprint.io/pricing) ·
Meshory [roadmap](https://meshory.com/roadmap), [pricing](https://meshory.com/pricing) · [MeshVault](https://www.meshvault.app/) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · BamDude [releases](https://github.com/kainpl/bamdude/releases) ·
[PleasePrintIt](https://github.com/neodk2004/pleaseprintit) · FarmPrint [releases](https://github.com/blackburndesigned/farmprint-app/releases) ·
SnapCon [releases](https://github.com/ezeitoun/SnapCon/releases) · [OpenPrintHQ](https://github.com/norjms/openprinthq) ·
[Kiln](https://github.com/codeofaxel/kiln) · PrintStream [releases](https://github.com/PrintStreamApp/printstream/releases) ·
[PrintOps](https://github.com/ichwars/PrintOps) · FilaMan [releases](https://github.com/Fire-Devils/filaman-system/releases) ·
[PrintStash](https://github.com/xiao-villamor/PrintStash) · [3DPrintForge](https://github.com/skynett81/3dprintforge) ·
[BamBuddy (iOS)](https://apps.apple.com/us/app/bambuddy/id6790214398) · [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) ·
[SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) · [Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) ·
[3D Printer Toolkit](https://apps.apple.com/ca/app/3d-printer-toolkit/id6785192015) · Stimalo [pricing](https://stimalo.com/pricing) ·
[3D Print Pricing](https://3dprintpricing.pro/) · Printelize [pricing link](https://printelize.com/en/ProPricingPlans) ·
AutoQuote3D [pricing](https://autoquote3d.com/pricing) · [Prusa Farm](https://www.prusa3d.com/p/prusa-farm/) ·
3DPrinterOS [pricing](https://www.3dprinteros.com/pricing) · 3D Print Calculator [welcome](https://3dprintcalc.no/welcome) ·
[BatchBoard](https://apps.shopify.com/batchboard) · FoxTrack [changelog](https://foxtrack.studio/changelog) ·
3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) · Layers [what's new](https://layers.app/whats-new) ·
New: [I3D](https://github.com/moh-a001/I3D) · [SlicERP](https://github.com/SimonKronenberger/SlicERP) ·
[PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) · [3DPrint_Ledger](https://github.com/postmanpat-303/3DPrint_Ledger) ·
[3dp-mission-control](https://github.com/jeebot678/3dp-mission-control) · [Cotiza3D](https://github.com/Gamavg06/Cotiza3D) ·
[ido3dprint-mcp](https://github.com/allofdaniel/ido3dprint-mcp) · [u1-print-farm](https://github.com/kbaker827/u1-print-farm) ·
[PrintPort](https://github.com/Tinzia-Labs/PrintPort) · [3D Print Quote Calculator](https://apps.shopify.com/3d-print-quote-calculator) ·
[Craftybase](https://craftybase.com/3d-printing-inventory-software) · [3D Print Cost](https://apps.apple.com/app/id6758351451) ·
Bed Ready converter: [LayerHound](https://layerhound.com/), [sitemap](https://layerhound.com/sitemap.xml) · [FilaShift](https://filashift.com) ·
[FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter) · [bl_to_std](https://pkg.go.dev/github.com/BryanSmee/bl_to_std) ·
[SlicerBridge](https://glama.ai/mcp/servers/v9m7i47pwi) · [3MF to U1](https://chromewebstore.google.com/detail/doldcglleomcokhogkmlmdgfbcnaaenk) ·
[btu](https://pkg.go.dev/github.com/nzlov/btu) · [Flip3D](https://flip3d.app/tools/bambu-3mf-to-prusa) · [bl2u1](https://bl2u1.nbn.cat/) ·
[U1 Forge](https://inkwell.wiki/snapmaker-u1-3mf-forge) ·
ZATCA, **not readable this run**: [XML Implementation Standard](https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf) ·
[Tax Invoicing guideline](https://zatca.gov.sa/en/HelpCenter/guidelines/Documents/Guideline-for-Tax-Invoicing-and-Records-under-VAT-Provisions.pdf) ·
[E-Invoicing Detailed Guideline](https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-Invoicing_Detailed__Guideline.pdf) ·
[VAT Implementing Regulations](https://zatca.gov.sa/en/RulesRegulations/Taxes/Documents/Implmenting%20Regulations%20of%20the%20VAT%20Law_EN.pdf)

*Caveat, as §5–§7: vendor pages, READMEs and store listings read once through a summarising
fetch, not hands-on evaluations. Enough to place a product, not to trust a feature matrix.*

---

## Weekly reading — 2026-12-13

Every product in §0, §6, §7, the weekly entries and the watch lists was re-read, the field was
searched for new products, and the Bed Ready converter's rivals were read again. The baseline is
the 2026-12-06 entry above (the 11-29 one, PR #2765, has since merged). It ran on Turki's Mac with
five parallel readers using WebFetch, WebSearch and the read-only GitHub API. Every claim about
Khayt below was checked against `lib/`, `renderer/`, `mac/KhaytCore/Sources` and `ios/` at
`2aed08470`, and every claim about Bed Ready against `~/dev/bedready/src` as it stands on disk.

**Limits on this run:**

- **Headless Chrome could not be used, a sixth week running.** The command needs an approval a
  non-interactive session cannot give, even wrapped in a script. Watchtower, Spoolara, CalcMyPrint,
  FlowQ and Print Planner are ❌ (title only).
- **Reddit could not be read.** WebFetch refuses www.reddit.com and old.reddit.com (including
  `new.json`); `site:reddit.com` searches returned no threads.
- **ZATCA's own PDFs still could not be read.** WebFetch saved the XML Implementation Standard and
  the imports/exports guideline as compressed binary, and no PDF tool is installed. What is said
  below about tax categories comes from ZATCA's developer forum and a third party, and is marked.
- **Git history in `~/dev/bedready` could not be read.** `.git/logs/HEAD` shows one fast-forward
  pull around 12 Dec; what it brought is not known.
- **Two readers had no shell**, so GitHub was read through web commit pages for those products.
- App Store pages give "N days ago"; dates marked "~" are today minus N.

### What the 2026-12-06 ranked ideas became

| Idea | State | Where |
|---|---|---|
| 1. A sale that carries no VAT, with its reason | **Still a gap, and last week's evidence was incomplete** | `vatExempt`, `taxExempt`, `zeroRated`, `vatCategory`, `isExport`, `exemptReason` and `VATEX` still match nothing in code; `lib/vat-return.js` line 171 still says "Khayt applies one rate to every sale". **But `TaxCategory` does exist:** `buildZatcaInvoiceXml` in `renderer/invoicing.js` (line 1095) writes the Phase 2 XML with `<cac:TaxCategory><cbc:ID>S</cbc:ID>` and `<cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID>` **hard-coded**, on a single `InvoiceLine`. The 12-06 entry grepped only `lib/`, KhaytCore and `ios/`, so it missed this. The category field is there; only its value is fixed |
| 2. Skipped objects become missing pieces | **Still a gap** | `excludedObjects`, `skippedObjects`, `excludedCount`, `missingPieces` match nothing. A **third** rival shipped it this week (PrintStream 1.4.6) |
| 3. Bed Ready: bring the comparison page up to date | **Not done** | `compare-u1-converters/page.tsx` still says `UPDATED = "2 November 2026"`, and its own languages row says 7 where `messages/` now holds 9 |
| 4. Bed Ready: work offline | **Still a gap** | no `serviceWorker`, `sw.js`, `workbox` or `serwist` outside `node_modules`; `manifest.ts` is bare |
| 5. Bed Ready: keep the creator's speeds | **Still a gap** | "Keep creator's settings" (`profileMode === "preserve"`) still passes through the `U1_CLAMP_KEYS` clamp in `lib/convert.ts` with no bypass |
| 6. Say on khaytapp.com what comes after the riyal sign | **Not checked**: its own repository | — |
| Carried: AMS slot, picture search | **Still gaps** | `tray_type`, `tray_uuid`, `tag_uid`, `VNClassifyImage`, `featurePrint` match nothing |

**What did ship this week that bears on the field** (from `git log` on `main`, 6–13 Dec, 209
commits): an issued invoice keeps the tax and seller it was issued with (`order.invoiceTax`, #3120);
credit notes carry the seller's VAT number, reverse VAT at the invoice's rate and print the ZATCA QR
(#3132, Mac #3146, iPhone #3137); revenue nets each job in its own issued tax (#3148); the slicer
plugin's shop price ships with the shop's tax, off by default (#3186, Mac #3196); and stock-ledger
Phase 0 (#3176, #3189, #3220). None of the ranked ideas moved.

### Products already on the list

| Product | Change since 2026-12-06 | Read? |
|---|---|---|
| [Printago](https://printago.io/changelog) | **9 Dec, "Print Now, Fuse 1.6.0, and the Bambu Lab P3C":** send a job straight to one printer with chosen spools; Fuse gets a password and API keys; Spoolman inside Fuse; any model as a virtual printer; **plate tags can print the customer's name**. **7 Dec terms update:** "Printago Studio's assistant can learn from how it is used" (with an opt-out). Roadmap unchanged. Still no invoices, quotes or tax | ✅ changelog, roadmap |
| [SimplyPrint](https://simplyprint.io/blog) | **No change.** No post after 28 Nov; changelog 3 Dec. E-commerce page: Shopify, WooCommerce, Amazon, eBay "Coming soon", Etsy "Selected sellers". **The Shop still does not invoice.** Free / $5.99 / $9.99 / $39.99 / $299 | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | **v1.4.0 stable (11 Dec), skipping 1.3.3: "Saudi riyal (SAR) as a cost currency" is now in a stable release**, and **"An MCP endpoint for AI assistants"** (off by default, scoped to an API key). Also queue-job labels "such as an order number" carried into the print log, a charging policy that adds energy and printer wear, reprints billed at the spools used, maintenance due after N prints or grams, Brother QL labels, the P3C. Daily 1.4.1b1 (12 Dec): "Abrasive wear cost per printing hour" | ✅ GitHub API |
| [PrintStash](https://github.com/xiao-villamor/PrintStash/releases) | **v0.16.0 (2 Dec, missed on 12-06): "reusable profit margin and tax templates" and "MCP support and OAuth connections for assistants like Claude".** **v0.17.0 (9 Dec): relicensed from AGPL-3.0 to the Elastic License 2.0** (source-available, not open source); user-built dashboards; Orca ↔ Bambu Studio project conversion. 0.17.1 (10 Dec): German, Chinese. PR #800 (12 Dec): reserve filament across the queue and flag the first short plate | ✅ GitHub API |
| [SlicERP](https://github.com/SimonKronenberger/SlicERP/releases) | **v1.4.2 (10 Dec): open source (GPL-3.0), and business invoicing**: consecutive numbers per year, issued invoices that cannot change, a cancellation invoice, a change log, **ZUGFeRD/Factur-X e-invoice XML**, a DATEV booking export; invoiced orders can no longer be deleted. v1.4.1 (7 Dec): **reads the Bambu AMS read-only and notes the slot per filament**, failed-print causes, letterhead, payment with a filament spool, a full machine-hour rate. **The first rival found that issues a structured e-invoice.** German market | ✅ GitHub API |
| [Meshory](https://meshory.com/pricing) | **Holiday sale cut again to $29.99** (was $32.99; list $39.99; ends 4 Jan). Lifetime $69, "$99 from Jan 1, 8 AM UTC". No release after v1.15.0 (3 Dec); ChatGPT relay still "switching it on and testing". **New: a free in-browser [3MF converter](https://meshory.com/3mf-converter)** (see Bed Ready below). No Arabic | ✅ roadmap, pricing |
| [MeshVault](https://www.meshvault.app/) | **Settled: the price is US$19.99**; the page points to the Mac App Store for regional prices. Windows installer 2.7.3.1. No dated changelog (`/changelog` 404) | ✅ |
| [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) | 1.13.0–1.16.0 (6–11 Dec): a cost estimate usable as the price, prepaid credit taken on acceptance, customers edit their own requests while new, notifications by email/ntfy/Apprise, up to 20 G-code files per order, a size check that allows rotation. **The Farm edition reached v1.0.0 (12 Dec)** | ✅ GitHub API |
| [FarmPrint](https://github.com/blackburndesigned/farmprint-app/releases) | v0.9.40 (8 Dec): **an order line can hold only some parts of a product** ("Desk Tray · without Lid"), priced by those parts. v0.9.42 (9 Dec): filament tracking, grams off the open spool when a part is printed, a failed print asks how much it used | ✅ GitHub API |
| [PrintStream](https://github.com/PrintStreamApp/printstream/releases) | v1.4.6–1.4.11 (6–9 Dec): **"re-printing a plate now leaves out the same objects the original print left out"**; per-part progress and "Confirm good" | ✅ GitHub API |
| [Kiln](https://github.com/codeofaxel/kiln) | v1.6.1 (11 Dec), still AGPL. **The paid tiers are older than last week:** the README has listed Free / Pro $49 / Business $199 a month and a 5% fee on outsourced orders since 22 Nov at the latest | ✅ GitHub API |
| [FilaMan](https://github.com/Fire-Devils/filaman-system/releases), [PrintOps](https://github.com/ichwars/PrintOps), [PrintTender](https://github.com/frankt2012/PrintTender), [u1-print-farm](https://github.com/kbaker827/u1-print-farm), [U1 Print Hub](https://github.com/dlgambill/u1hub), [OpenPrintHQ](https://github.com/norjms/openprinthq) | FilaMan 3.7–3.10.1 (6–12 Dec): an event log with exact undo, RFID UID on import, Anycubic ACE RFID. PrintOps 1.2.8.7: Bambuddy features ported. PrintTender 1.6–1.7.1 (11–12 Dec): Moonraker job history, **a spare-parts shelf a job log draws down**. u1-print-farm 0.3–0.5 (8 Dec): **quiet hours** for auto-start. U1 Print Hub 2.53.1: matching checks material, not just colour. OpenPrintHQ: Klipper MJPEG cameras | ✅ |
| [FilaOps](https://github.com/Blb3D/filaops) | 9 Dec: a **PRO early-access list** (B2B portals, QuickBooks, AI scheduling), no price | ✅ |
| [I3D](https://github.com/moh-a001/I3D) | **12 Dec: an offline Android app** (Capacitor) with XLSX export, ported from the Google Sheets original. README and licence not re-read | ✅ commit file list |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) | Eight builds, 2.0.19 → **2.1.2** (~7–12 Dec): Flashforge, start prints from stock, deduction for prints finished while closed, Norwegian. (The 16 currencies were 2.0.19, not 2.0.18 as 12-06 said.) Arabic still in | ✅ App Store |
| [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961), [Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) | SpoolPilot 1.5.6 (~9 Dec): grouped counts for multi-file products, stock from a slicer scan. Spool cost calculator 2.5.1 (~9 Dec): foldable-iPhone layout; Arabic still in | ✅ App Store |
| [3DPrinterOS](https://www.3dprinteros.com/pricing) | **Premium $19/month for 2 printers and 1 user** is now shown; when it appeared is unknown | ✅ |
| [3D Print Pricing](https://3dprintpricing.pro/) | v12.2.0 (was 12.1.0); the changelog page is empty. Russian invoice/act/waybill/UPD and tax modes (USN, VAT 22%) | ⚠️ |
| [PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) | v1.8.6 (11 Dec): upload progress, "shape-based or minutes per gram" print time, max volumetric speed per material | ✅ |
| [Printforge](https://crm.printforge.com.au) | Undated, first recorded: an **"AI Quote Assistant" that drafts quotes "using Claude"**, a TAX INVOICE header with GST/ABN, a PAID watermark | ⚠️ marketing page only |
| [Printlooper](https://printlooper.com), [Print Hive](https://www.printhiv3d.com/) | Undated, first recorded: Printlooper "Claude and ChatGPT integrations" and a Partner API; Print Hive "AI agents connect through MCP". Not known whether new | ✅ |
| [Tally 3d](https://apps.shopify.com/tally-3d) | **The listing is now "OnlyShirtz"**, print-on-demand apparel, no 3D printing. Pivot or wrong earlier read cannot be told apart. **Drop from the list** | ✅ |
| [Printelize](https://printelize.com/en/ProPricingPlans), [BatchBoard](https://apps.shopify.com/batchboard) | Pricing link still gambling spam; BatchBoard still delisted (third week each) | ✅ |
| FoxTrack, 3D Print Manager, Layers, Stimalo, AutoQuote3D, Prusa Farm, 3D Print Calculator, Quote3D, 3D Print Farm, LayerMath, Printerhive, 3DPBOSS, MakerQuote.IO, DigiFabster, Print Farm Manager, 3DPPC, Manuflo, Filaquote, PrintMate, FarmSlicer, PrintRegistry, Craftybase, 3D Print Quote Calculator, BamDude, SnapCon, Pocket Print Farm, Pandaroo, Logic Print Hub, Print Farm ERP, Fleet View, STL Shelf, Printventory, 3DPrint_Ledger, 3dp-mission-control, Cotiza3D, ido3dprint-mcp, PrintPort, BamBuddy iOS, 3D Printer Toolkit, 3D Print Cost, Profit Print, SpoolStack, SpoolLab, Filamuze, 3D PrintWiz, Spooly, 3DCDesign, FilaStash, SpoolDeck, MakeQuote, PrinTopic, Pea3D, HEXOstudios, MeshTune, FlowForgeStudio, FilAccount | **No dated change that matters.** FoxTrack's newest entry is still 10 Nov. HEXOstudios was read on its own App Store page for the first time (1.2.1, 20 Nov; no Arabic) | ✅ |
| 3DPrintForge, print-farm-manager, OctoPrint | Pushes to non-default branches (8, 10 Dec) not inspected; OctoPrint 2.0.3 (8 Dec) security fixes only were read | ⚠️ |
| Watchtower, Spoolara, CalcMyPrint, FlowQ, Print Planner | Title only. **Spoolara and Watchtower unread a sixth week** | ❌ |
| Quot3D, FARMONE 3D, CalcuMake site | Timed out; timed out; domain does not resolve | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |

**No shutdowns confirmed. No product added ZATCA or Saudi e-invoicing.** Bambuddy's SAR is now in
a stable release.

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [LayerFlow3D](https://layerflow3d.com) | **Shop production SaaS**: orders, queue, filament, pre-printed stock, a storefront page with price suggestions, working-hours schedule, AMS spool import, read-only printer links (Bambu, Klipper, Prusa, Creality, Anycubic, Elegoo, Flashforge). **Arabic among its ten languages.** **An MCP connector** for Claude, ChatGPT and Cursor (the site contradicts itself on which plan may write). Tax: "VAT is not included and is added at checkout"; no invoice generation; CSV exports only. Changelog 2.12 (25 Oct) → **2.30.1 (10 Dec)** | Free (2 printers) / $10 / $25 / $69 a month | ✅ site, changelog |
| [Katman](https://github.com/omersari03/katman) | **Offline Electron desktop shop app (Turkish)**: orders with deposits, production, filament stock, several cash/bank accounts with transfers, commissions, 10 reports to Excel/PDF/CSV, STL analysis, a shipping label; a failed print's filament charged to the order; permanent delete refused on a record in use. No tax, KDV or invoices. v0.5.0 (8 Dec) → v0.18.0 (12 Dec) | MIT | ✅ README |
| [Superslice](https://superslice.co) | **Slicing API for quotes**: runs each brand's own pinned slicer behind `POST /v1/slices` with a signed webhook; WooCommerce plugin (9 Dec), Shopify in review. Its December report: 59/60 weights and 50/60 times exact | Free 50 slices / $15 / $29 a month | ✅ site, README |
| [Print Farm OS](https://github.com/projectbin07-stack/print-farm-os), [Print Quote Forge](https://github.com/jackson9413/printquote-forge), [3D Print Farm Management System](https://github.com/theuss-slv/3d-print-farm-management-system) | Local Bambu farm manager with a Gantt plan (9 Dec, simulator-tested only); a Python quote workbench that scores quotes 0–100 (8 Dec); an on-premise corporate farm system with offline licensing (12 Dec) | Open source / licence-keyed | ✅ READMEs |
| [Filament Inventory (fdaira)](https://github.com/fdaira/filament-inventory), [SpoolBook](https://github.com/lundo-moko-breko/SpoolBook), [Scrap Label Recovery](https://github.com/flexEST/scrap-label-recovery) | Spool inventory with an **MCP server** and a Wi-Fi scale; a filament desktop app that warns when a spool has been out of dry storage too long; a tool that matches unlabelled spools to the ledger by weight | Open source | ✅ READMEs |
| [IAP-HQ](https://github.com/PianoMan51/iap-hq), [Telegram Printer Farm](https://github.com/nothingmn/telegram-printer-farm) | One shop's own system, shown publicly: Claude Code inside the shop app turns a contact-form request into a prompt. A Prusa Connect farm run from a Telegram group | Not for sale / open source | ✅ READMEs |
| PlateRunner | Farm dashboard for "small sellers" as a Home Assistant app | All rights reserved | ⚠️ add-on README only; platerunner3d.com did not resolve |

Seen only as one-line GitHub descriptions, not read: Spoolroom, SpoolNest, PixxelSpool,
AMS-AutoSpool, SpoolOS, SpoolPrint, SpoolVault, filamentdb, spool-shelf (possibly 12-06's "Spool
Shelf"), a second "SpoolPilot" (not the App Store one), and seven small farm dashboards. Product Hunt
turned up only marketplaces (PrintLoco, Niro 3D, FabFlow), not shop tools.

**Saudi / Arabic:** three Arabic searches found only Pea3D (unchanged). **LayerFlow3D is the first
shop-management SaaS found that lists Arabic**, a second after PrintMate's iOS app; it has no
invoice at all, let alone ZATCA.

**ZATCA, partly read:** ZATCA's developer forum ([thread 967](https://zatca1.discourse.group/t/multiple-vatex-reasons-for-the-same-vat-category/967))
quotes the validation rule `[BR-KSA-CL-04] … If VAT category Code (BT-118) is 'Z', or 'E' or 'O'`,
and a reply (7 May 2024, not shown to be ZATCA staff) says one category carries one exemption
reason, and suggests separate invoices for exported goods (Article 32) and services (Article 33).
`VATEX-SA-32`/`-33` are still from a third party (cleartax). **Still confirm from the PDF.**

### Bed Ready converter

**[LayerHound](https://layerhound.com/)**: nothing visible changed. Still **v0.7.0**, `/changelog`
still 404, the same four `/convert/` pages (U1, AD5X, Adventurer 5M/5M Pro, Creator 5/5 Pro), speeds
capped with "One click reconverts with the original speeds", "works offline after the page has
loaded once", installable, no language switcher, free.

**Others:**

| Tool | Targets | Reads | How | Price | Read? |
|---|---|---|---|---|---|
| [FilaShift](https://filashift.com) | 239 printers, 16 brands; **answers 12-06's question: it includes 13 Flashforge models and the U1** | Bambu, Orca, Prusa 3MF; MakerWorld, Printables; STL | Browser | Free (AGPL), affiliate links | ✅ **v3.4.4** (was 3.2.16): choose plates; one file, one per plate or a ZIP; "My spools" |
| **[Retarget3MF](https://retarget3mf.app/)**, new | 39 printers, 8 brands, **all five Flashforge**; no U1 | MakerWorld, Printables, Creality Cloud, Snapmaker Space; Orca, Anycubic | Browser that **"works offline after the first visit"**, desktop app, extension | Free (AGPL) | ✅ extension v0.1.4 (6 Nov) |
| **[3MF Passport](https://3mfpassport.com/)**, new | 146 printers, 7 brands; no U1 | MakerWorld, Printables, Creality Cloud, others | **Server upload** (kept 60 min); plate-fit preview; drops the author's speeds | Free (AGPL), donations | ✅ no version |
| **[Meshory 3MF Converter](https://meshory.com/3mf-converter)**, new (Beta) | 8 slicers as destinations (Orca with 1,172 presets, Flash Studio, Snapmaker Orca …) | the same slicers | Browser | Free; funnel to the $29.99 app | ✅ six languages, no Arabic |
| **[Snapmaker/3mf-engine](https://github.com/Snapmaker/3mf-engine)**, new | U1 | Bambu; Creality and Orca detection; STL, GLB | C++ kernel for a "snapmaker-3mf-agent" host (that repo 404s) | Apache-2.0 | ✅ **created 2 Dec by Snapmaker itself**; commits 3, 7, 10 Dec |
| [Platewright Studio](https://github.com/OnQuill/Platewright-Studio), [flashforge-bridge](https://github.com/zamora322/flashforge-bridge), YAB3D, new | U1 + 5 Flashforge; 5 Flashforge; U1 | various | Windows app that test-slices; Tauri app; Chrome extension | Free closed / unstated | ✅ (10 Dec; 4 Dec; v1.5.4.0, 13 Nov) |
| MakerWorld to Snapmaker U1 | U1 | MakerWorld | Extension | Free | ✅ v1.10.1 (7 Dec), no notes |
| any2u1, FF-3MF-Converter, 3MF Converter, 3MF to U1, SlicerBridge, bl_to_std, btu, Flip3D, bl2u1, U1 Forge | Unchanged (FF-3MF-Converter: v0.6.x prep merged 4 Dec, no release) | | | | ✅ |
| u1convert.com | | | | | ⚠️ title only |

Nine more 0–1-star converter repos (to Elegoo CC2, Centauri Carbon + Canvas, Creator 5 Pro, Prusa,
Orca) were seen as descriptions only.

**Checked against `~/dev/bedready/src`:**

| Rival feature | Bed Ready | Where |
|---|---|---|
| Languages | **Has it, ahead: 9** (ar, de, en, es, fr, ja, pt-BR, tr, zh; 12-06 counted 7). Rivals: LayerHound 1, Meshory 6, FilaShift 4 | `messages/` |
| Browser extension | **Has it** | `extension/` |
| Bed-fit check | **Has it, as text** | `lib/fit.ts`, `lib/fit-check.ts` |
| A visual plate-fit preview (3MF Passport, FilaShift) | **Not found by name** | `BedPreview`, `PlatePreview`, `PlateFit` match nothing |
| Spool sufficiency (FilaShift) | **Gap** | `matchToSpools` matches colours only |
| One file to several printers (FilaShift) | **Gap** | `batchConvert` is many files to one target |
| Offline (LayerHound, Retarget3MF) | **Gap** | as above |
| Keep the creator's speeds (LayerHound, FilaShift) | **Gap** | as above |
| Flashforge (now **seven** rivals) | **Gap** | no match in `lib/targets.ts` (still 21 targets) |

### The finding: the agent door opened across the field, and an e-invoice appeared — in Germany

- **MCP became ordinary in one week.** Bambuddy (stable, about 3,500 stars), PrintStash and
  LayerFlow3D added an assistant connection, beside BamDude, AutoQuote3D, Print Hive, Printventory
  and fdaira's spool tracker. Khayt's read-only `KhaytMcp` is no longer early; what still separates
  it is what it can read (invoices, receivables, VAT, a P&L), not that it exists. Printago's
  assistant now learns from use; Khayt's local, read-only one is the opposite story.
- **The first structured e-invoice in the field is German.** SlicERP's ZUGFeRD/Factur-X XML with
  immutable invoices and cancellation invoices is the Factur-X twin of Khayt's ZATCA Phase 2 work.
  It does not touch Saudi tax, but it shows the field can reach this layer.
- **Khayt's own XML shows exactly where idea 1 goes in.** `buildZatcaInvoiceXml` already emits
  `TaxCategory` and `ClassifiedTaxCategory`, fixed at `S`. A zero-rated or exempt sale is a value
  and a reason code in a field that already exists, plus the return's box.
- **Arabic reached a shop SaaS without tax.** LayerFlow3D lists Arabic and ships an MCP connector,
  but issues no invoice. Arabic alone has not been a moat since October; Arabic plus ZATCA still is.
- **Skipped objects: three rivals now.** PrintStream joined Printago and 3D Print Manager.
- **Bed Ready: Flashforge is the crowded target, and Snapmaker is writing its own converter.**
  Seven tools target Flashforge; Retarget3MF works offline. A U1 converter from Snapmaker itself
  would sit inside Snapmaker's software, which is Bed Ready's main U1 audience.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| Tax category in the e-invoice XML | SlicERP | `buildZatcaInvoiceXml`, `renderer/invoicing.js` (fixed at `S`; see idea 1) |
| Consecutive invoice numbers, a cancellation invoice | SlicERP | `nextInvoiceNumber` / `invNumPrefix` in `renderer/invoicing.js`; `voidInvoice`, `generateCreditNote` |
| Issued invoices that do not change | SlicERP | `order.invoiceTax` (#3120), `stampIssuedInvoice` |
| Failed-print causes | SlicERP, PrintStash | `failureType` in `lib/qc-failure.js` and `lib/waste-entry.js` |
| A failed print's true cost | Katman, FarmPrint | `lib/failed-print-cost.js` |
| Abrasive filament wear | Bambuddy 1.4.1b1 | `abrasivenessFor` in `lib/nozzle-wear.js` (nozzle life; not priced, see gaps) |
| Printer wear and energy in the price | Bambuddy 1.4.0 | `wearRate` and `powerCost` in `lib/calculator-cost.js`; derived wear in `lib/print-rates.js` |
| Reserving filament across the queue | PrintStash PR #800 | `overcommitWarnings` in `lib/reorder.js`; `Shop+Overcommit.swift` |
| Volume price breaks | Print Quote Forge, SlicERP | `activePriceTier` in `lib/pricing.js` |
| Marketplace / platform fees | SlicERP, Spool cost calculator | `lib/platform-fees.js` |
| Net payment terms | AutoQuote3D | `paymentTermsDays` in `lib/payment-terms.js` |
| Pre-printed stock sold off the shelf | LayerFlow3D | `lib/shelf-sale.js` |
| An AI that drafts a quote from a description | Printforge | `lib/ai-quote.js` (fills the form; the calculator prices) |
| Spare parts drawn down by work | PrintTender | `ModelConsumables.swift`, `lib/consumable-reorder.js` (12-06), `lib/maintenance-cost.js` |
| Working hours in the schedule | LayerFlow3D | `lib/working-week.js` |
| An MCP connection | Bambuddy, PrintStash, LayerFlow3D | `KhaytMcp` (read-only, R10.4) |
| Customer name on the plate tag | Printago | the job label (11-22 and 12-06) |

### Verified gaps

- **Unchanged, each re-checked above:** the zero-rated or exempt sale (now with its insertion point
  found), skipped objects, the AMS slot, picture search, camera failure detection, one electricity
  tariff.
- **The AMS slot, again, with a new shape.** SlicERP reads the AMS read-only over LAN (IP, serial,
  access code) and compares it with the order. `tray_type`, `tray_uuid`, `tag_uid` match nothing.
  Still blocked on having a Bambu to test against.
- **Maintenance due by print count or grams** (Bambuddy, PrintOps). `lib/maintenance.js` schedules
  by `intervalHours` only. Small; not ranked.
- **Several cash and bank accounts with transfers** (Katman). No `bankAccount`, `cashAccount` or
  `accountTransfer` in `lib/`; payments carry a `paymentMethod`. Not ranked: a two-printer shop
  reconciles one bank.
- **An order line holding only some parts of a product** (FarmPrint). By name only
  (`includedParts`, `partSubset` match nothing); not ranked.
- **Abrasive wear priced into the job** (Bambuddy daily). Khayt tracks it for nozzle life only.
  Not ranked; beta-only upstream.
- **Bed Ready:** Flashforge targets, keeping the creator's speeds, offline use, one file to many
  printers, spool sufficiency, and the comparison page's own languages row (says 7, has 9).

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English. Bed
Ready's buyer is a hobbyist.

1. **A sale that carries no VAT, with its reason.** Still first, and now smaller than it looked.
   - *What changed:* the field is already in Khayt's Phase 2 XML (`TaxCategory`, fixed at `S`).
     The work is a category (S/Z/E/O) and reason on the line, carried into that XML, the printed
     invoice and the return's boxes; `vat-return.js`'s "one rate" warning then goes.
   - *Why:* SlicERP shows a rival can reach structured e-invoicing; Khayt's XML is ahead but
     cannot say "export".
   - *First:* read ZATCA's XML standard by hand (the forum confirms `BR-KSA-CL-04`; the reason
     codes still need the PDF).
   - *Effort:* medium. *Lanes:* lib, Electron (`renderer/invoicing.js`), Mac, iPhone.
2. **Skipped objects become missing pieces, with a reprint of just those.** Unchanged rank; a
   third rival (PrintStream) shipped it.
   - *Effort:* small to medium. *Lanes:* lib (`exclude-object.js`, `order-deduction.js`), Mac,
     Electron.
3. **Bed Ready: bring the comparison page up to date, and fix its own languages row.** Add
   LayerHound, FilaShift, Retarget3MF, 3MF Passport, the Meshory converter and SlicerBridge; say
   **nine** languages with Arabic. *Effort:* tiny. *Lane:* bedready.io.
4. **Say what `KhaytMcp` reads that the others cannot.** Seven tools now have an assistant
   connection; none reads invoices, receivables or VAT. One paragraph on khaytapp.com and in the Mac
   app's assistant settings: read-only, local, the books. *Effort:* tiny. *Lanes:* website, Mac.
5. **Bed Ready: work offline.** Two rivals (LayerHound, Retarget3MF) do. *Effort:* small.
   *Lane:* bedready.io.
6. **Bed Ready: keep the creator's speeds, with a warning.** Unchanged. *Effort:* small.
   *Lane:* bedready.io (`lib/convert.ts`).
7. **Bed Ready: watch Snapmaker's own engine.** `Snapmaker/3mf-engine` is Apache-2.0; if it lands
   in Snapmaker Orca, a U1 owner may never need a converter. Read it next week before planning
   more U1 work. *Effort:* none yet.
8. Carried over: **Bed Ready Flashforge targets** (medium per printer, a real export first), **the
   AMS slot** (blocked on a Bambu), **picture search** (medium, Mac).

### Deliberately not doing

- **An agent that writes, or that learns from the shop's use** (LayerFlow3D Ultimate, Printago
  Studio). R10.4.
- **Several bank accounts with transfers** (Katman). A bookkeeping layer for a bigger shop.
- **Quiet hours for auto-start** (u1-print-farm). Khayt does not start prints on its own.
- **239 printers in Bed Ready** (FilaShift), as on 12-06.

### Next reading

- Get headless Chrome or a PDF tool allowed for the scheduled session: Spoolara and Watchtower are
  six weeks unread, Reddit has never been read, and ZATCA's PDFs are still closed.
- Did Meshory's lifetime go to $99 on 1 Jan? Does LayerFlow3D add invoices or tax?
- Does `Snapmaker/3mf-engine` reach Snapmaker Orca? What is in `snapmaker-3mf-agent`?
- Drop Tally 3d from the list.

### Sources

Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
SimplyPrint [blog](https://simplyprint.io/blog), [pricing](https://simplyprint.io/pricing), [e-commerce](https://simplyprint.io/integrations/category/ecommerce) ·
Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) · PrintStash [releases](https://github.com/xiao-villamor/PrintStash/releases) ·
SlicERP [releases](https://github.com/SimonKronenberger/SlicERP/releases) · Meshory [roadmap](https://meshory.com/roadmap), [pricing](https://meshory.com/pricing) ·
[MeshVault](https://www.meshvault.app/) · [PleasePrintIt](https://github.com/neodk2004/pleaseprintit), [Farm](https://github.com/neodk2004/pleaseprintit-farm) ·
FarmPrint [releases](https://github.com/blackburndesigned/farmprint-app/releases) · PrintStream [releases](https://github.com/PrintStreamApp/printstream/releases) ·
[Kiln](https://github.com/codeofaxel/kiln) · FilaMan [releases](https://github.com/Fire-Devils/filaman-system/releases) ·
[PrintOps](https://github.com/ichwars/PrintOps) · [PrintTender](https://github.com/frankt2012/PrintTender) ·
[u1-print-farm](https://github.com/kbaker827/u1-print-farm) · [U1 Print Hub](https://github.com/dlgambill/u1hub) ·
[OpenPrintHQ](https://github.com/norjms/openprinthq) · [FilaOps](https://github.com/Blb3D/filaops) · [I3D](https://github.com/moh-a001/I3D) ·
[Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) · [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) ·
[Spool cost calculator](https://apps.apple.com/us/app/spool-3d-print-cost-calculator/id6758672926) · [HEXOstudios](https://apps.apple.com/app/id6793821149) ·
3DPrinterOS [pricing](https://www.3dprinteros.com/pricing) · [3D Print Pricing](https://3dprintpricing.pro/) ·
[PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) · [Printforge](https://crm.printforge.com.au) ·
[Printlooper](https://printlooper.com) · [Print Hive](https://www.printhiv3d.com/) · [Tally 3d](https://apps.shopify.com/tally-3d) ·
FoxTrack [changelog](https://foxtrack.studio/changelog) · 3D Print Manager [changelog](https://3dprintmanager.eu/changelog.php) ·
New: [LayerFlow3D](https://layerflow3d.com), [changelog](https://layerflow3d.com/changelog/) · [Katman](https://github.com/omersari03/katman) ·
[Superslice](https://superslice.co) · [Print Farm OS](https://github.com/projectbin07-stack/print-farm-os) ·
[Print Quote Forge](https://github.com/jackson9413/printquote-forge) · [3D Print Farm Management System](https://github.com/theuss-slv/3d-print-farm-management-system) ·
[Filament Inventory](https://github.com/fdaira/filament-inventory) · [SpoolBook](https://github.com/lundo-moko-breko/SpoolBook) ·
[Scrap Label Recovery](https://github.com/flexEST/scrap-label-recovery) · [IAP-HQ](https://github.com/PianoMan51/iap-hq) ·
[Telegram Printer Farm](https://github.com/nothingmn/telegram-printer-farm) · [PlateRunner add-ons](https://github.com/Robhoul1405/platerunner-addons) ·
Bed Ready converter: [LayerHound](https://layerhound.com/), [sitemap](https://layerhound.com/sitemap.xml) · [FilaShift](https://filashift.com) ·
[Retarget3MF](https://retarget3mf.app/) · [3MF Passport](https://3mfpassport.com/) · [Meshory 3MF Converter](https://meshory.com/3mf-converter) ·
[Snapmaker/3mf-engine](https://github.com/Snapmaker/3mf-engine) · [Platewright Studio](https://github.com/OnQuill/Platewright-Studio) ·
[flashforge-bridge](https://github.com/zamora322/flashforge-bridge) · [FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter) ·
[SlicerBridge](https://glama.ai/mcp/servers/v9m7i47pwi) · [3MF to U1](https://chromewebstore.google.com/detail/doldcglleomcokhogkmlmdgfbcnaaenk) ·
ZATCA: [developer forum, thread 967](https://zatca1.discourse.group/t/multiple-vatex-reasons-for-the-same-vat-category/967) ·
**not readable this run**: [XML Implementation Standard](https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf) ·
[Guideline on Imports and Exports](https://zatca.gov.sa/en/HelpCenter/guidelines/Documents/Guideline-on-Imports-and-Exports-under-VAT-Provision.pdf) ·
third party: [cleartax](https://cleartax.com/sa/vat-category-code-ksa-invoicing)

*Caveat, as §5–§7: vendor pages, READMEs and store listings read once through a summarising
fetch, not hands-on evaluations. Enough to place a product, not to trust a feature matrix.*

---

## Weekly reading — 2026-12-20

Every product in §0, §6, §7, the weekly entries and the watch lists was re-read, the field was
searched for new products, and the Bed Ready converter's rivals were read again. The baseline is
the 2026-12-13 entry above. It ran on Turki's Mac with four parallel readers using WebFetch,
WebSearch and the read-only GitHub API. Every claim about Khayt below was checked against `lib/`,
`renderer/`, `mac/KhaytCore/Sources` and `ios/` at `b104ae949`, and every claim about Bed Ready
against `~/dev/bedready/src` as it stands on disk.

**Limits on this run:**

- **Headless Chrome could not be used, a seventh week running.** It was tried directly and as a
  script; both need an approval a non-interactive session cannot give. Watchtower, Spoolara,
  CalcMyPrint, FlowQ and Print Planner are ❌ (title only; CalcMyPrint's sitemap read, 8 undated
  pages).
- **Reddit could not be read.** WebFetch still refuses www.reddit.com; `site:reddit.com` searches
  returned no threads.
- **ZATCA's own PDFs still could not be read.** The XML standard comes back as compressed binary,
  and no PDF tool (`pdftotext`, poppler, `qpdf`, `mutool`, `pypdf`) is installed. Nothing was
  installed. What is said below about exemption codes is from ZATCA's developer forum, not ZATCA
  itself.
- **Git history in `~/dev/bedready` could not be read** (`git log` refused); `.git/logs/HEAD`
  still shows the last fast-forward around 12 Dec, so later Bed Ready changes are not in this copy.
- One reader lost its shell partway, so its GitHub searches went through WebFetch on
  `api.github.com`; some result pages were cut at 100k characters and may have missed repos.

### What the 2026-12-13 ranked ideas became

| Idea | State | Where |
|---|---|---|
| 1. A sale that carries no VAT, with its reason | **Still a gap** | `vatExempt`, `taxExempt`, `zeroRated`, `vatCategory`, `isExport`, `exemptReason`, `VATEX` match nothing; `buildZatcaInvoiceXml` still writes `<cbc:ID>S</cbc:ID>` at `renderer/invoicing.js` lines 1174 and 1197; `lib/vat-return.js` line 171 still says "Khayt applies one rate to every sale" |
| 2. Skipped objects become missing pieces | **Still a gap** | `excludedObjects`, `skippedObjects`, `excludedCount`, `missingPieces` match nothing. Bambuddy's daily (19 Dec) makes Skip Objects survive a restart: a **fourth** rival |
| 3. Bed Ready: comparison page | **Not done** | `compare-u1-converters/page.tsx` still `UPDATED = "2 November 2026"` (line 31), languages row still "7" (line 128) where `messages/` holds 9 |
| 4. Say what `KhaytMcp` reads | **Not checked**: khaytapp.com is its own repository | — |
| 5. Bed Ready: offline | **Still a gap** | no service worker outside `node_modules` |
| 6. Bed Ready: keep the creator's speeds | **Still a gap** | the `U1_CLAMP_KEYS` clamp still applies in "preserve" mode (`lib/convert.ts` ~line 1033) |
| 7. Bed Ready: watch Snapmaker's engine | **Answered, see below** | Snapmaker Orca v2.5.0-alpha (17 Dec) adapts third-party 3MF files to the U1 |
| Carried: AMS slot, picture search | **Still gaps** | `tray_type`, `tray_uuid`, `tag_uid`, `VNClassifyImage`, `featurePrint` match nothing |

**What shipped this week** (`main`, 13–20 Dec, about 200 commits): QC failure from a paired phone
(LAN `POST /api/orders/:id/qc-fail`, #3432; Mac #3462; iPhone #3433); cancel, deliver and
duplicate a job from a phone (#3409, #3373); phone jobs numbered on arrival so no invoice number is
lost to sync (#3446, #3481, #3482); invoices print the shop's own tax words (#3396); linked folders
on the desktop (#3394, #3479); group pictures in the library (#3483, #3485); the Mac as a camera
uploader (#3484); release 4.15.0 (#3452) and Mac beta.46/47. None of the ranked ideas moved.

### Products already on the list

| Product | Change since 2026-12-13 | Read? |
|---|---|---|
| [FoxTrack](https://foxtrack.studio/changelog) | **Correction: 12-13's "newest entry is still 10 Nov" was wrong.** The changelog runs 16 Nov → 19 Dec. **14 Dec: bulk invoice actions, combined invoices (several orders on one), deposit invoices, repeating invoices**, 17 automation templates, stock sync to Shopify/WooCommerce/Etsy. 19 Dec: a sample order, free-plan limit warnings. 10–11 Dec: **an MCP connector** (Pro and up, read-only by default). Earlier, first recorded here: **a tax-exempt switch (30 Oct)**, credit notes (2 Oct), store sales tax kept out of revenue (1 Dec) | ✅ changelog |
| [LayerFlow3D](https://layerflow3d.com/changelog/) | **2.31.0 (16 Dec): the assistant can now change records** (write off spools, set grams left, link prints to orders, edit orders and filament prices), saying what it will do and waiting for approval; it "never starts, stops or controls a printer". **2.34.0 (17 Dec):** the assistant covers shipments, search, the activity log and "an order's fiscal receipts" (country and form not stated); deleted orders go to a restorable Trash; quote costing; revenue visibility by team role. Pricing settles 12-13's contradiction: Base reads, Pro and Ultimate write. **Still no invoices or VAT** | ✅ changelog, pricing |
| [SimplyPrint](https://simplyprint.io/blog) | **Blog, 16 Dec: the Shop and Projects reach every Print Farm and Enterprise account in January.** Etsy approved; eBay, Amazon, WooCommerce ready for beta; Shopify in review; ShipStation and Odoo being tested. Changelog 16–18 Dec: display screens, a phone app for the Shop (labels, pack, ship), QR stickers that clear the bed or pause, which spool feeds which nozzle, the P3C. **Still no invoice or tax.** Prices unchanged | ✅ blog, pricing, changelog (first 100k of 164k characters) |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | No stable after v1.4.0. Daily 20261219: **an MCP tool `camera_snapshot`** (one frame, only for keys allowed the camera), abrasive wear per printing hour (still beta), one queued job for several printer models, stock by colour, DYMO labels, Czech; Skip Objects survives a restart; filament that cost nothing is no longer charged the default price | ✅ GitHub API |
| [Meshory](https://meshory.com/pricing) | **v1.16.0 (15 Dec):** hide a collection, Linux ARM64. Prices unchanged: sale $29.99 (list $39.99, ends 4 Jan), lifetime $69, "$99 from Jan 1". Its MCP server (since v1.14) "waits for you to approve" changes. No Arabic | ✅ pricing, roadmap |
| [PrintStream](https://github.com/PrintStreamApp/printstream/releases) | v1.4.12–1.4.18 (13–16 Dec): **an AMS slot menu inside the print dialog** (edit, load, unload, rescan), a warning a week before the Bambu sign-in expires, stored secrets encrypted | ✅ GitHub API |
| [PrintStash](https://github.com/xiao-villamor/PrintStash) | No release after 0.17.1. `main` 15–20 Dec: a Costs redesign (lots, cost per piece, shipping per lot, expenses by month, reports by period), Home widgets. Nothing on tax | ✅ GitHub API |
| [Superslice](https://superslice.co) | **The Shopify app is live** (was in review). The accuracy report now covers 100 prints and 5 slicers, 99/100 weights exact. Prices unchanged | ✅ |
| [PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) | 1.8.7 → **1.8.10 (19 Dec):** in tax-inclusive shops the print line shows its tax; packaging weight; a documented developer API; multi-colour files go to a manual price | ✅ |
| [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) (+ Farm) | 1.17.0–1.19.0 (13–18 Dec): a public "How it works" page, Moonraker ticks each G-code file printed, demo mode, OpenID Connect sign-in, browser push. Farm 1.1.0–1.2.0 the same | ✅ GitHub API |
| [FilaMan](https://github.com/Fire-Devils/filaman-system/releases) | v3.11.0–3.14.0 (13–19 Dec): P3C with AMS 3P, airtight storage and resealed spools, minimum stock, scale drops counted as use (3 g noise floor), PrusaLink beta, five languages (no Arabic) | ✅ GitHub API |
| [SpoolBook](https://github.com/lundo-moko-breko/SpoolBook) | v0.3.0 (13–17 Dec): Bambu A1 and Anycubic printing over LAN with spool deduction, **live AMS slots**, **camera failed-print detection with a plate check** (#45), an OrcaSlicer bridge | ✅ commits |
| [Katman](https://github.com/omersari03/katman) | v0.20.0 (18 Dec): production and waste in the print history; one date range across dashboard, finance and reports. Still no tax | ✅ GitHub API |
| [Kiln](https://github.com/codeofaxel/kiln), [FilaOps](https://github.com/Blb3D/filaops), [PrintOps](https://github.com/ichwars/PrintOps), [PrintTender](https://github.com/frankt2012/PrintTender), [OpenPrintHQ](https://github.com/norjms/openprinthq) | Kiln commits 18–20 Dec: find a model on disk, AMS dryer start, a "kiln-pro" manifest (pricing not re-read). FilaOps: sales orders held until production receipts are in; zero-price lines. PrintOps: one human approval for sensitive changes. **PrintTender v1.8.0 (19 Dec): a Windows installer.** OpenPrintHQ: a Developer Mode warning | ✅ |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949), [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) | Spool Master 2.1.3–2.1.4 (~18–19 Dec): stock syncs across devices; 36 languages incl. Arabic; $2.99/month, $19.99/year, $79.99 lifetime. SpoolPilot 1.5.7 (~17 Dec): Siri and Shortcuts, Spotlight, undo a sale | ✅ App Store |
| [PrintMate](https://apps.apple.com/app/id6743996044) | No new build. First recorded: its 2026.11.01 build (20 Nov) **turned VAT off by default**; PDF quotes and invoices since August; Arabic | ✅ |
| [Craftybase](https://craftybase.com) | **Renamed Stocksmith** (craftybase.com redirects to stocksmith.io); the rename date is not on the page | ✅ |
| [Print Hive](https://www.printhiv3d.com/pricing), [Quot3D](https://quot3d.pages.dev), [FARMONE 3D](https://farmone-cwu.pages.dev) | Print Hive pricing first recorded: Free (2 printers) / $19 / $49 / $99. Quot3D read for the first time since timing out: Free / $29 / $49 / $79, AI chat quoting over MCP. FARMONE 3D: v1.0.0-alpha.2, a browser G-code merger. None dated | ✅ |
| 3DPrinterOS, 3D Print Manager, 3DPBOSS | 3DPrinterOS: a "save up to 50% on your first year" pop-up, undated. 3D Print Manager: light theme (18 Dec). 3DPBOSS: "the Notion Free plan no longer works" (undated) | ✅ |
| 3D Print Pricing, Printforge, Printlooper, Printventory, Print Farm ERP, I3D, print-farm-manager | 3D Print Pricing v12.4, empty changelog. The others are undatable or pushed only to non-default branches | ⚠️ |
| Printago, SlicERP, FarmPrint, MeshVault, Spool cost calculator, HEXOstudios, u1-print-farm, U1 Print Hub, Print Farm OS, Filament Inventory, OctoPrint, 3DPrintForge, Stimalo, AutoQuote3D, DigiFabster, MakerQuote.IO, Quote3D, Printerhive, Filaquote, Logic Print Hub, and the rest of 12-13's "no change" row | **No dated change.** Printago's newest is still 9 Dec; SlicERP has not pushed since 10 Dec | ✅ |
| Watchtower, Spoolara, CalcMyPrint, FlowQ, Print Planner | Title only. **Spoolara and Watchtower unread a seventh week** | ❌ |
| Pea3D | HTTP 503 on `/ar/` and the home page | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |

**No shutdowns. No product added ZATCA, Saudi e-invoicing or a VAT category with a reason.**
FoxTrack's tax-exempt switch (30 Oct, first recorded here) is the nearest any rival comes.

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [AdditiveOps](https://github.com/fafadiatech/additiveops) | Farm operations on ERPNext/Frappe v16: paid orders from Etsy/Shopify/WooCommerce; quotes from a parameter catalogue, **each saved quote keeps a snapshot of its parameters**; taxes applied when a quote becomes a sales order; jobs routed by material and build volume; **post-processing steps completed or waived with a reason before "Ready to Ship"** (14 Dec, 7 commits) | MIT | ✅ README |
| [Open Print Farm](https://opf.iiteg.com) | Windows farm queue: a 48-hour timeline per printer, Orca's Prepare/Preview built in, LAN only; estimates use working hours, days and **changeover time**; a Home Assistant add-on (18 Dec) keeps the queue running with the PCs off. No cost, orders or tax | Free, AGPL, v0.3.1 | ✅ site, README |
| [PrintBill-rs](https://github.com/PrintBill/PrintBill-rs) | Offline Windows app: a Bambu sliced file becomes a PDF cost statement; a professional mode adds VAT and IBAN, and says it is "not an official tax invoice". English, Dutch (14 Dec) | MIT, v1.2.2 | ✅ README |
| [LayerYard](https://github.com/mychaelgo/layeryard) | Self-hosted mixed-brand farm manager, status only so far (U1, X2D, Kobra X); orders and costing planned (16 Dec) | AGPL | ✅ README |
| [Piezelio MCP](https://github.com/jaimehgb/piezelio-mcp), [FabRouter](https://github.com/FabRouter/fabrouter), [Print Numbers](https://printnumbers.com) | MCP price estimators. Piezelio quotes **in EUR with IVA included**, split into making and shipping; FabRouter gives a price **range** and says 26 of 29 real quotes fell inside it; Print Numbers is a free settings database and calculator with an `/mcp` endpoint | Free | ✅ READMEs, site |
| [inovahub3d](https://github.com/WillianGiacomelli/inovahub3d-showcase) | One Brazilian shop's own system, shown publicly: prices from a sliced 3MF, stock changed only by recorded movements, a **read-only MCP server** | Not for sale | ✅ README |
| [Printlooper AI plugin](https://github.com/Printlooper/printlooper-ai-plugin) (known product, new repo 14 Dec) | A remote MCP server in Claude's connector directory that **writes** (listings, prices, materials), each write marked for the assistant to ask first; OAuth 2.1 with PKCE | Credits | ✅ README |

Seen as GitHub descriptions only, not read: 3d-business-manager, printready, PrintFarm-Orchestrator,
RRFarm, bambu-negocio, BambuTagger-SpoolBuddy, spool-rack, spool-me-once, flowspool-label-studio,
Nias Workshop filament tracker, 3D-Druckkalkulation, morphem, ronniepersson/spool. Product Hunt:
only Print Numbers.

**Saudi / Arabic:** three Arabic searches found only Pea3D (503 this week) and general Saudi
accounting software (Qoyod, Daftra) with nothing for 3D printing. Arabic in the field is unchanged:
Spool Master, Spool cost calculator, PrintMate, LayerFlow3D.

**ZATCA, partly read:** ZATCA's developer forum ([thread 7451](https://zatca1.discourse.group/t/regarding-the-two-new-vat-exemption-reason-code-and-reason-text/7451),
posters not shown to be staff) says the SDK 3.4.2 release notes add two codes under category Z:
`VATEX-SA-32(bis)` (supply under a customs suspension arrangement) and `VATEX-SA-ROYALDECREE`
(supply whose VAT the government bears). Third parties disagree on what `VATEX-SA-29` covers. **The
reason-code list must come from ZATCA's own PDF before idea 1 is built.**

### Bed Ready converter

**[LayerHound](https://layerhound.com/)**: nothing visible changed. Still **v0.7.0**, `/changelog`
404, the same four `/convert/` pages (U1, AD5X, Adventurer 5M/5M Pro, Creator 5/5 Pro). Speeds are
capped only above the stock profile, with a one-click reconvert at the original speeds; "works
offline too" after one load; several files to one printer; free; no language switcher. The U1 page
caps temperatures (300 °C nozzle, 100 °C bed) and warns when a plate is too big.

**[Retarget3MF](https://github.com/retarget3mf/retarget3mf)**: **quiet.** No release after v0.1.4
(6 Nov), no commits since 6 Dec, repo last pushed 6 Nov. The site still lists 39 printers in 8
brands (all five Flashforge, no U1), seven output slicers and the per-conversion change report;
`app.retarget3mf.app` shows no detail without JavaScript.

**The news: Snapmaker's own slicer now does part of the job.** [Snapmaker/OrcaSlicer
v2.5.0-alpha](https://github.com/Snapmaker/OrcaSlicer/releases) (17 Dec), release-note item 5:
"When opening third-party 3MF files, the print settings are automatically adapted to the Snapmaker
U1." The notes do not name `Snapmaker/3mf-engine` (no push since 10 Dec; its sister
`3mf-standards-wiki` was committed 11 and 18 Dec), and `snapmaker-3mf-agent` still 404s. A wiki page
titled "U1 3MF Converter User Guide" exists; only its title could be read.

| Tool | Targets | Reads | How | Price | Read? |
|---|---|---|---|---|---|
| [FilaShift](https://filashift.com) | 239 printers, 16 brands | Bambu, Orca, Prusa 3MF; MakerWorld, Printables; STL | Browser | Free (AGPL), affiliate links | ✅ **v3.6.1** (was 3.4.4): **3.5 test-slices the result in the browser with OrcaSlicer 2.5.4** (pass/fail); 3.6 "FilaShift for Business". The bed check is width × depth with a 90° turn; height is not checked |
| [3MF Passport](https://3mfpassport.com/) | 146 printers, 7 brands; no U1 | MakerWorld, Printables, Creality Cloud, makeronline, Snapmaker Space | Server upload (60 min) | Free (AGPL) | ✅ no version; PrusaSlicer "on its way"; a logo stamp tool |
| [Meshory 3MF Converter](https://meshory.com/3mf-converter) | 8 slicers | the same | Browser | Free; funnel to the app | ✅ unchanged; six languages, no Arabic |
| [Platewright Studio](https://github.com/OnQuill/Platewright-Studio) | U1, Creator 5, AD5X, Adventurer 5M | Bambu, Orca, Prusa | Windows app that test-slices | Free, closed | ✅ v3.2.1–3.2.3 (14–19 Dec), "Shared Setups" |
| [flashforge-bridge](https://github.com/zamora322/flashforge-bridge) | 5 Flashforge | MakerWorld/Bambu | Tauri app, offline | **Apache-2.0** (added 19 Dec) | ✅ **v0.4.0 (19 Dec): keeps the creator's speeds**; a live colour/material editor |
| [FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter) | 5 Flashforge | Bambu, Orca, Prusa | Docker, executables, **a new OrcaSlicer 2.5 plugin** | Open source | ✅ v0.6.1 (4 Dec), v0.6.2 (18 Dec) |
| MakerWorld to Snapmaker U1 | U1 | MakerWorld | Extension | Free | ✅ still v1.10.1, 470 daily users |
| u1convert.com | | | | | ⚠️ title only |

**New, descriptions only (none run):** "Any3MF" (`tierdogan/any3mf-profiles`, 19 Dec, AGPL
profiles to open MakerWorld 3MF projects on "300+ printers"; no site found, unconfirmed); four
single-printer Chrome extensions by Dilermas (U1, AD5X, Kobra 4, SPARKX i7; 11–13 Dec); Kobra X,
Creator 5 Pro and a Portuguese to-Orca converter; a Chrome store item "Bambu Converter — Snapmaker &
Flashforge" (not opened).

**Checked against `~/dev/bedready/src`:**

| Rival feature | Bed Ready | Where |
|---|---|---|
| Languages | **Has it, ahead: 9** | `messages/` |
| Flashforge (now in nine tools, counting the Dilermas AD5X extension) | **Gap**: 21 targets, none Flashforge | `src/lib/targets.ts` |
| Offline (LayerHound, Retarget3MF, flashforge-bridge) | **Gap** | no service worker outside `node_modules` |
| Keep the creator's speeds (LayerHound, FilaShift, **flashforge-bridge 0.4**) | **Gap**: "preserve" is the default, but `U1_CLAMP_KEYS` (17 speeds, 8 accelerations, 2 nozzle temperatures) always caps | `src/lib/convert.ts` ~1033 |
| Test-slice the output (FilaShift 3.5, Platewright) | **Not checked in `src/`**: new this week, check next week | — |
| Visual plate-fit preview | **Not found by name** | — |
| Spool sufficiency; one file to many printers | **Gaps** | `matchToSpools` matches colours only; `batchConvert` is many-to-one (`convert/page.tsx` ~1151) |
| Comparison page | **Stale**: 2 Nov, "7" languages, none of the new rivals | `compare-u1-converters/page.tsx` lines 31, 128 |

### The finding: rivals reached the invoice drawer, and Saudi tax is still nobody's

- **FoxTrack invoices in depth, and was misread as idle.** Combined, deposit and repeating invoices,
  bulk actions, credit notes and a tax-exempt switch: the closest any rival has come to Khayt's
  invoice layer. It still has no VAT category with a reason, no e-invoice XML, no ZATCA.
- **Assistants started writing.** LayerFlow3D (Pro), Meshory, Printlooper and PrintOps now let an
  assistant change records after asking. FoxTrack ships read-only by default, like `KhaytMcp`.
  Read-only is now a stance to explain, not a stage to apologise for.
- **SimplyPrint's Shop goes wide in January**, with marketplace sync and shipping, and **still no
  invoice**. A shop selling through it would need Khayt's books next to it.
- **Two tax-shaped gaps surfaced from rivals' features:** a tax invoice for a deposit taken
  (FoxTrack's deposit invoices; Khayt's proforma is explicitly "not a tax invoice") and one invoice
  for several jobs. Both weigh more in Saudi Arabia than elsewhere, because each ZATCA invoice is
  its own cleared document.
- **Bed Ready: Snapmaker's own Orca alpha adapts third-party 3MF files to the U1.** If it ships
  stable, a U1 owner's first converter is inside their slicer. Bed Ready's remaining edges are nine
  languages, the browser (no install) and targets other than the U1.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| Repeating invoices | FoxTrack | standing orders in `lib/recurring-orders.js` (a scheduled job, invoiced as any job) |
| Deposits | FoxTrack | the deposit and payment plan in `lib/payment-plan.js`; milestone proformas in `Milestones.swift` (but see gaps: no *tax* invoice for a deposit) |
| Credit notes; tax shown on a tax-inclusive line | FoxTrack, PrintPrice | `generateCreditNote` (12-13); invoices print the shop's own tax words (#3396) |
| A quote that keeps what it said | AdditiveOps | `lib/quote-revision.js` (`quoteRevisions[]`, `quoteVersion`); repricing asks first (`Shop+Reprice.swift`) |
| "Not a tax invoice" on a non-invoice document | PrintBill-rs | the proforma's title and watermark (`renderer/invoicing.js` ~888, `lib/invoice-document.js`) |
| Working hours and days in estimates | Open Print Farm | `lib/working-week.js`; `finishingDays` and `dispatchDays` in `lib/lead-time.js` |
| A customer's statement | FoxTrack (combined invoices) | `statementFigures` in `lib/shop-documents.js` (a statement, not an invoice; see gaps) |
| Minimum stock | FilaMan | `lib/reorder.js` |
| Stock changed only through recorded movements | inovahub3d | stock-ledger Phase 0 (`lib/stock-ledger.js`, `StockLedger.swift`) |
| An MCP connection | FoxTrack, Quot3D, Print Numbers, inovahub3d | `KhaytMcp` (nine read-only tools: `open_orders`, `receivables`, `profit_and_loss`, `stock_runway`, `quote_draft`, …) |

### Verified gaps

- **Unchanged, each re-checked above:** the zero-rated or exempt sale, skipped objects, the AMS
  slot (PrintStream now edits slots inside its print dialog; SpoolBook shows them live), picture
  search, camera failure detection (SpoolBook #45 joins), one electricity tariff.
- **New: a tax invoice for a deposit received.** FoxTrack issues deposit invoices. Khayt takes
  deposits (`lib/payment-plan.js`) and sends milestone proformas, which `renderer/invoicing.js`
  (~line 888) says are "not a tax invoice"; `advance payment`, `prepayment` and `depositInvoice`
  match nothing. Whether Saudi VAT falls due when a deposit is received must be confirmed from
  ZATCA's own guidance before this is built.
- **New: one invoice for several jobs of one customer** (FoxTrack's combined invoices). `combined
  invoice`, `consolidat`, `invoiceGroup` and `multiOrder` match nothing; the nearest is the account
  statement. By name only.
- **Not found by name, not ranked:** restoring a deleted job (LayerFlow3D's Trash; no
  `restoreOrder` or `undelete`), a camera frame over MCP (Bambuddy; `KhaytMcp` has no camera tool),
  changeover time between jobs (Open Print Farm), a finishing checklist that blocks shipping
  (AdditiveOps).
- **Bed Ready:** Flashforge targets, keeping the creator's speeds, offline, one file to many
  printers, spool sufficiency, the stale comparison page, and (unchecked) test-slicing the output.

### Ranked ideas

The buyer is unchanged: a small Saudi shop with 2 printers, working in Arabic and English. Bed
Ready's buyer is a hobbyist.

1. **A sale that carries no VAT, with its reason.** Still first. The insertion point is known
   (`TaxCategory` fixed at `S`), and FoxTrack's exempt switch shows the field moving toward it.
   - *First:* get ZATCA's reason-code list from its own PDF (needs a PDF tool or Chrome approved for
     the scheduled session); add the two codes the forum says SDK 3.4.2 brought, once confirmed.
   - *Effort:* medium. *Lanes:* lib, Electron (`renderer/invoicing.js`), Mac, iPhone.
2. **A tax invoice for a deposit, netted on the final invoice.** New. A Saudi shop that takes 50%
   up front gives the customer a proforma today; if VAT is due on receipt, the shop owes it before
   Khayt shows it on the return.
   - *First:* confirm the tax point for advance payments from ZATCA's guidance, not a third party.
   - *Effort:* medium (a new document kind in the numbering, the final invoice's deduction line, the
     return). *Lanes:* lib, Electron, Mac, iPhone.
3. **Skipped objects become missing pieces, with a reprint of just those.** Four rivals now.
   *Effort:* small to medium. *Lanes:* lib, Mac, Electron.
4. **One invoice for several jobs of one customer.** New. A business customer that orders weekly
   wants one tax invoice a month, not four. *Effort:* medium (numbering, ZATCA XML with several
   lines, payments spread back to jobs). *Lanes:* lib, Electron, Mac.
5. **Bed Ready: bring the comparison page up to date, and say what Snapmaker Orca's alpha does.**
   Nine languages; add FilaShift, Retarget3MF, 3MF Passport, Meshory and flashforge-bridge.
   *Effort:* tiny. *Lane:* bedready.io.
6. **Say what `KhaytMcp` reads, and why it does not write.** With four rivals' assistants now
   writing, read-only and local is a choice to state. *Effort:* tiny. *Lanes:* website, Mac.
7. **Bed Ready: work offline**, and **keep the creator's speeds with a warning.** flashforge-bridge
   0.4 joined the rivals that keep speeds. *Effort:* small each. *Lane:* bedready.io.
8. Carried over: **Bed Ready Flashforge targets** (medium per printer), **the AMS slot** (blocked on
   a Bambu), **picture search** (medium, Mac).

### Deliberately not doing

- **An assistant that writes** (LayerFlow3D Pro, Meshory, Printlooper), even with approval. R10.4.
- **A camera frame through MCP** (Bambuddy). A shop's camera sees customers' parts and the room;
  not unless the owner asks.
- **Marketplace stock sync** (FoxTrack, SimplyPrint) as a priority: a Saudi shop sells through
  Salla and Zid, whose order webhooks Khayt already takes.
- **239 printers in Bed Ready** (FilaShift), as on 12-06.

### Next reading

- Get headless Chrome or a PDF tool allowed for the scheduled session: Spoolara and Watchtower are
  seven weeks unread, Reddit has never been read, and ZATCA's PDFs (exemption codes, the tax point
  for advance payments) now block ideas 1 and 2.
- Does Snapmaker Orca 2.5 leave alpha with the U1 adaptation, and does it use `3mf-engine`?
- What are LayerFlow3D's "fiscal receipts"? Did Meshory's lifetime go to $99 on 1 Jan? Does
  SimplyPrint's January Shop add invoices?
- Does Bed Ready test-slice its output? (FilaShift 3.5 and Platewright do.)

### Sources

FoxTrack [changelog](https://foxtrack.studio/changelog) · LayerFlow3D [changelog](https://layerflow3d.com/changelog/), [pricing](https://layerflow3d.com/pricing/) ·
SimplyPrint [blog](https://simplyprint.io/blog), [pricing](https://simplyprint.io/pricing) · Bambuddy [releases](https://github.com/maziggy/bambuddy/releases) ·
Meshory [pricing](https://meshory.com/pricing), [roadmap](https://meshory.com/roadmap) · PrintStream [releases](https://github.com/PrintStreamApp/printstream/releases) ·
[PrintStash](https://github.com/xiao-villamor/PrintStash) · [Superslice](https://superslice.co) · [PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/) ·
[PleasePrintIt](https://github.com/neodk2004/pleaseprintit) · FilaMan [releases](https://github.com/Fire-Devils/filaman-system/releases) ·
[SpoolBook](https://github.com/lundo-moko-breko/SpoolBook) · [Katman](https://github.com/omersari03/katman) · [Kiln](https://github.com/codeofaxel/kiln) ·
[FilaOps](https://github.com/Blb3D/filaops) · [PrintOps](https://github.com/ichwars/PrintOps) · [PrintTender](https://github.com/frankt2012/PrintTender) ·
[OpenPrintHQ](https://github.com/norjms/openprinthq) · Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
[SlicERP](https://github.com/SimonKronenberger/SlicERP/releases) · [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949) ·
[SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961) · [PrintMate](https://apps.apple.com/app/id6743996044) ·
[Stocksmith (was Craftybase)](https://stocksmith.io) · [Print Hive](https://www.printhiv3d.com/pricing) · [Quot3D](https://quot3d.pages.dev) ·
[FARMONE 3D](https://farmone-cwu.pages.dev) · [3DPrinterOS](https://www.3dprinteros.com/pricing) · [3D Print Manager](https://3dprintmanager.eu/changelog.php) ·
[3DPBOSS](https://3dpboss.com) · [Stimalo](https://stimalo.com/pricing) · [AutoQuote3D](https://autoquote3d.com/pricing) · [MeshVault](https://www.meshvault.app/) ·
New: [AdditiveOps](https://github.com/fafadiatech/additiveops) · [Open Print Farm](https://opf.iiteg.com), [Home Assistant add-on](https://github.com/Artis-98/opf-home-assistant) ·
[PrintBill-rs](https://github.com/PrintBill/PrintBill-rs) · [LayerYard](https://github.com/mychaelgo/layeryard) · [Piezelio MCP](https://github.com/jaimehgb/piezelio-mcp) ·
[FabRouter](https://github.com/FabRouter/fabrouter) · [Print Numbers](https://printnumbers.com) · [inovahub3d](https://github.com/WillianGiacomelli/inovahub3d-showcase) ·
[Printlooper AI plugin](https://github.com/Printlooper/printlooper-ai-plugin) ·
Bed Ready converter: [LayerHound](https://layerhound.com/), [sitemap](https://layerhound.com/sitemap.xml) · [Retarget3MF](https://github.com/retarget3mf/retarget3mf), [site](https://retarget3mf.app) ·
[Snapmaker OrcaSlicer releases](https://github.com/Snapmaker/OrcaSlicer/releases) · [Snapmaker/3mf-engine](https://github.com/Snapmaker/3mf-engine) ·
[Snapmaker wiki guide](https://wiki.snapmaker.com/en/resource_hub/u1_3mf_converter_user_guide.md) · [FilaShift](https://filashift.com) · [3MF Passport](https://3mfpassport.com/) ·
[Meshory 3MF Converter](https://meshory.com/3mf-converter) · [Platewright Studio](https://github.com/OnQuill/Platewright-Studio) ·
[flashforge-bridge](https://github.com/zamora322/flashforge-bridge) · [FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter) ·
[MakerWorld to Snapmaker U1](https://addons.mozilla.org/firefox/addon/makerworld-to-snapmaker-u1/) · [any3mf-profiles](https://github.com/tierdogan/any3mf-profiles) ·
ZATCA: [developer forum, thread 7451](https://zatca1.discourse.group/t/regarding-the-two-new-vat-exemption-reason-code-and-reason-text/7451) ·
**not readable this run**: [XML Implementation Standard](https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf)

*Caveat, as §5–§7: vendor pages, READMEs and store listings read once through a summarising
fetch, not hands-on evaluations. Enough to place a product, not to trust a feature matrix.*

---

## Weekly reading — 2026-12-27

The products in §0, §6, §7, the weekly entries and the watch lists were read again where they could
be (the ❌ rows of the first table name those that were not), the field was searched for new
products, and the Bed Ready converter's rivals were read again. The baseline is the 2026-12-20
entry above. Every claim about Khayt was checked against `lib/`, `renderer/`,
`mac/KhaytCore/Sources` and `ios/` at `7f179c479`, and every claim about Bed Ready against
`~/dev/bedready/src` as it stands on disk (last fast-forward about 12 Dec).

**What this run could do for the first time:**

- **Headless Chrome worked** (throwaway profile), after seven weeks without it. Watchtower and
  Spoolara were read for the first time since 15 Nov, and CalcMyPrint and the Snapmaker wiki guide
  in full.
- **ZATCA's own PDFs were read**: the XML Implementation Standard v1.2, the VAT Implementing
  Regulations, and ZATCA's guideline on the 2025 amendments. This answers the two questions that
  blocked ideas 1 and 2 last week.

**Limits:**

- **Reddit is not read, on purpose.** Its `robots.txt` now says `User-agent: * / Disallow: /`.
  Future runs should stop trying.
- The English VAT regulations PDF shows no amendment later than November 2021. ZATCA's guideline on
  the 2025 amendments does not mention a change to Article 53 (tax invoices). The current
  consolidated text was not found, so **an accountant should confirm the rules below before code
  depends on them.**
- FlowQ (login wall) and Print Planner ("Loading…") still show nothing useful.

### Correction: Khayt has ZATCA Phase 1, not Phase 2

Earlier entries, including the 2026-12-13 comparison with SlicERP, credit Khayt with "ZATCA Phase 2
work". That is out of date. **Since #3604 (24 Dec) Khayt no longer sends invoices to ZATCA**: what
was built did not meet Phase 2's rules. Invoices carry the **Phase 1 QR code only**
(`ZATCA_SENDING` in `lib/zatca-submit.js`), and the README and Store listing now say so (#3600,
#3592). Any comparison with a rival must use "Phase 1 QR".

### What the 2026-12-20 ranked ideas became

| Idea | State | Where |
|---|---|---|
| 1. A sale that carries no VAT, with its reason | **Still a gap, now unblocked and smaller** (see the finding) | `vatExempt`, `zeroRated`, `vatCategory`, `isExport`, `exemptReason`, `VATEX` match nothing; `lib/vat-return.js` line 84 "no per-order zero-rating" and line 171 "one rate to every sale". Related but different: #3632 marks an invoice issued while the *whole shop* charges no VAT |
| 2. A tax invoice for a deposit | **Overstated last week; downgraded** (see the finding) | `lib/payment-terms.js` `invoiceDate`, `lib/pnl-report.js` `taxPointDate` |
| 3. Skipped objects become missing pieces | **Still a gap** | Khayt can itself drop an object from a running Klipper print (`lib/exclude-object.js`, `DropObjectSheet.swift`), but `skippedObjects`, `excludedCount`, `missingPieces` match nothing, so the job's piece count never learns of it |
| 4. One invoice for several jobs | **Still a gap; the rule is now known** | `combinedInvoice`, `consolidat`, `invoiceGroup`, `multiOrder` match nothing relevant |
| 5. Bed Ready: comparison page | **Not done** | `compare-u1-converters/page.tsx` line 31 still "2 November 2026", line 128 still "7" languages; `messages/` holds 9 |
| 6. Say what `KhaytMcp` reads | **Not checked**: khaytapp.com is its own repository | — |
| 7. Bed Ready: offline; keep the creator's speeds | **Still gaps** | no service worker; `U1_CLAMP_KEYS`, `lib/convert.ts` line 1033 |
| 8. Carried: Flashforge, AMS slot, picture search | **Still gaps** | no Flashforge in `src/lib/targets.ts`; `tray_type`, `tray_uuid`, `tag_uid`, `VNClassifyImage` match nothing. The U1's own spool tags *are* read (`lib/rfid-tray.js`) |

**What shipped this week** (138 commits since 20 Dec): sending a print from a phone, on the shop's
network and away from it (#3503–#3505, #3527, #3529); remote cameras on the desktop (#3531); phone
purchase orders (#3500, #3502); Duplicates and Compare in Print Files (#3183); a job without a price
waits instead of counting as free (#3615); the ZATCA change above; a round of converter fixes; 4.16.0
and 4.17.0. None of the ranked ideas moved.

### Products already on the list

| Product | Change since 2026-12-20 | Read? |
|---|---|---|
| [LayerFlow3D](https://layerflow3d.com/changelog/) | **2.37.0 (24 Dec): the assistant can take an order from start to finish** (client, print model, queue, printer, board, shipped); print time and grams saved per printer model; more deletions go to Trash. 2.37.2 (24 Dec): add a filament type inside an order; an unfinished order keeps its input. Arabic stays. **Still no invoices or VAT**; "fiscal receipts" still undefined | ✅ changelog, pricing |
| [Printago](https://printago.io/changelog) | **23 Dec: Custom Actions**, a shop's own menu entries that open its page or send a signed request with the selected orders, parts or jobs. 21 Dec: Fuse 1.6.1 (H2C; a refused print charges no filament). Roadmap: a reports hub in progress, estimates next, a **quote portal** being explored. No invoices, quotes or tax today | ✅ changelog, roadmap |
| [Watchtower](https://watchtower3d.com/pricing) | **First read since 15 Nov: now on sale at retail prices.** $99 (5 printers) to $1,349 (100), with one year of updates. Failure detection and automatic part ejection from Basic ($199); Etsy, Shopify, REST API and a text-message farm assistant from Pro ($349). No costing, quotes, invoices or tax | ✅ rendered |
| [Spoolara](https://spoolara.com) | **First read since 15 Nov: prices unchanged** ($9.99 / $19.99 a month, billed yearly). The desktop app and Enterprise are still "Coming soon". No orders, invoices or tax seen | ✅ rendered |
| [MeshVault](https://www.meshvault.app/) | **The iPhone and iPad app is on the App Store, free** (was TestFlight). Desktop US$19.99 | ✅ |
| [Printventory](https://printventory.com/) | 3.0.1: "Printed" no longer resets on upgrade | ✅ |
| [Meshory](https://meshory.com/roadmap) | No release after 1.16. Sale $29.99 until 4 Jan. Next: resin files, Revit, Silhouette. No Arabic | ✅ |
| [Bambuddy](https://github.com/maziggy/bambuddy/releases) | **v1.4.1 stable (23 Dec):** stock by colour, plate copies, DYMO labels, camera snapshots for assistants, 4 security updates | ✅ GitHub API |
| [PleasePrintIt](https://github.com/neodk2004/pleaseprintit) | 1.19.1–1.21.1 (22–23 Dec): a printer script reports the grams really used and **the customer sees "Cost (measured)"** | ✅ GitHub API |
| [Katman](https://github.com/omersari03/katman) | 0.27.1–0.30.0 (24–25 Dec): Android app, iPhone web app with **offline order entry**, Trendyol and Dolap prices, opens a product in Bambu Studio and takes the changes back. No tax | ✅ GitHub API |
| [I3D](https://github.com/moh-a001/I3D) | **v0.6.0 (24 Dec): now MIT** (was noncommercial): a free, offline Android shop app **in Arabic and English** with customers, orders, stock, expenses and balances. No invoice, VAT or ZATCA named | ✅ GitHub API |
| [SpoolBook](https://github.com/lundo-moko-breko/SpoolBook) | 0.4.0–0.4.1 (23–26 Dec): failed-print detection **on the shop's own computer** with Obico's open model, cleared-plate detection, **quiet hours for alerts**, Trash | ✅ GitHub API |
| [SnapCon](https://github.com/ezeitoun/SnapCon/releases) | 2026.12.0 (26 Dec): phone layout, Flashforge Creator 5 (experimental) | ✅ GitHub API |
| [Kiln](https://github.com/codeofaxel/kiln) | 1.6.2–1.6.3 (22–23 Dec): an approval also asks whether the bed is empty | ✅ GitHub API |
| [PrintStream](https://github.com/PrintStreamApp/printstream/releases), [PrintStash](https://github.com/xiao-villamor/PrintStash), [FilaMan](https://github.com/Fire-Devils/filaman-system/releases), [PrintBill-rs](https://github.com/PrintBill/PrintBill-rs), [PrintTender](https://github.com/frankt2012/PrintTender), [FabRouter](https://github.com/FabRouter/fabrouter) | PrintStream 1.5.0 (H3C/P3C, simulated only). PrintStash: 511 commits, no release. FilaMan 3.14.1–3.16.1 (HueForge export). PrintBill-rs 1.3–1.6.2 (payment status). PrintTender 1.8.1 and FabRouter 0.3.24–0.3.27: small | ✅ GitHub API |
| [3D Print Manager](https://3dprintmanager.eu/changelog.php) | 21 Dec: link a finished print to its work order afterwards, and unlink it | ✅ |
| [Spool Master](https://apps.apple.com/us/app/spool-master/id6757678949), [PrintMate](https://apps.apple.com/app/id6743996044), [SpoolPilot](https://apps.apple.com/us/app/spoolpilot-3d-print-profit/id6796133961), [AutoQuote3D](https://autoquote3d.com/pricing), [PrintPrice](https://wordpress.org/plugins/printprice-3d-calculator/), [Pea3D](https://pea3d.com/ar/) | Pages read; no dated change established (store version histories were not visible). Pea3D is back after last week's 503: Arabic cost calculators only | ⚠️ page only |
| FoxTrack, SimplyPrint, CalcMyPrint, Stimalo, SlicERP, FarmPrint, PrintOps, OpenPrintHQ, FilaOps, u1hub, BamDude, 3DPrintForge, OctoPrint, AdditiveOps, LayerYard, Print Farm OS, print-farm-manager, CalcuMake, 3DPrint_Ledger, Piezelio | **No release or changelog entry since the last reading.** FoxTrack's newest is still 19 Dec, SimplyPrint's 18 Dec; its Shop is still due in January | ✅ |
| Superslice, Print Hive, 3DPrinterOS, Quot3D, FARMONE 3D, Stocksmith, 3DPBOSS, 3D Print Pricing, Printforge, Printlooper, MakerQuote.IO, DigiFabster, Printerhive, Filaquote, HEXOstudios, Spool cost calculator, Prusa's farm tools and the rest of the older watch lists | **Not re-read this week** | ❌ |
| FlowQ, Print Planner | Login wall; "Loading…" | ❌ |
| Layova | `robots.txt` blocks ClaudeBot | ❌ not read on purpose |

**No shutdowns seen. No product added ZATCA or Saudi e-invoicing.**

### New products

| Product | Category | Model | Read? |
|---|---|---|---|
| [**Layerholm**](https://github.com/layerholm/layerholm) (26 Dec) | German, self-hosted (Windows, Pi, Docker, Home Assistant): filament, live printers and AMS, power and wear costs, purchasing, stock-take, and optional **customers, quotes, invoices and payment demands**. **Issues German e-invoices (XRechnung and ZUGFeRD)**; its README says 36 sample documents passed the official KoSIT checker. Read-only by default; roles, API, MCP | MIT | ✅ README |
| [OpenFarm](https://getopenfarm.github.io) | Self-hosted farm queue that **explains why each job waits**; a print starts only on a cleared bed; spools to the gram; Bambu and U1. Age unknown | AGPL | ✅ site |
| [Filament IQ](https://github.com/xxDeadMaster/filament-iq) (23 Dec) | iPhone app "for running a 3D printing business": read-only printer status, Lock Screen widget | No licence stated | ✅ README |
| [Cotizador 3D](https://github.com/diegomgg22-dot/cotizador-3d) (18 Dec) | Mexican quote calculator with taxes and fees, sent over WhatsApp | MIT | ✅ README |
| [printshop](https://github.com/daviscollins/printshop) (25 Dec) | One maker's shop system; **orders read from a screenshot, PDF or email** | MIT | ✅ README |
| [Bambuddy Bridge](https://github.com/chrism2015a/bambuddy-bridge) (24 Dec), [Druckregal](https://github.com/futurelook/druckregal) (27 Dec), [slicebook](https://github.com/WorldOfGZ/slicebook) (21 Dec) | WooCommerce orders into Bambuddy; a German file and history shelf; versions of one model compared in 3D | open source | ✅ READMEs |
| [3D Print Profit](https://apps.apple.com/app/id6804460651) (v1.1, 3 Oct) | iPhone costing with PDF quotes, English and Turkish; no tax | Subscription | ✅ App Store |
| OpenMakerLedger (21 Dec) | Costing and store bridge with MCP | — | ⚠️ one-line README |

Seen as descriptions only: alpha-spoolqueue-farm, printq, printhub, LayerDeck, itzstats, smart-spool,
printroom-community, filotheque, klipper-filament-shelf, printpilot, 3dHub, polyvault-3d. Product
Hunt: nothing new this week.

**Saudi / Arabic:** Arabic searches found only general accounting (Daftra, Qoyod, Alameen). Arabic in
the field: I3D (now free for business use), LayerFlow3D, PrintMate, Spool Master, Spool cost
calculator.

### Correction: FilMaNH is no longer only a spool manager

Its developer wrote to us (#3653) that our November note is out of date. The project's README and
handbook, read on 27 Dec at v2.6.0 (26 Dec), agree:

- **Sales, for businesses in Germany and Austria** (by the developer's note since 1.7.0, 12 Dec):
  quotes, orders, delivery notes, invoices that are e-invoices too, payment reminders, supplier
  invoices and the figures for the tax return. The developer also names bank statement matching and
  a DATEV export; those two were not looked up.
- **Printers:** Bambu Lab and the Snapmaker U1. Klipper, Creality, Prusa, Anycubic, Elegoo and
  Flashforge are experimental.
- **Production:** a print plan across all printers, stock of finished items, and a model catalogue
  that repairs meshes.
- **Where:** macOS, Windows, Android and a Raspberry Pi station; the iPhone app is in beta. Free,
  no account, no cloud, 7 languages.

It belongs beside Layerholm, FoxTrack and SlicERP on the invoicing list, and is read every week from
now on. No Arabic and no Saudi or Gulf tax were seen.

### Bed Ready converter

**[LayerHound](https://layerhound.com/)**: **now v0.10.0** (was 0.7.0). Its sitemap still lists the
same four `/convert/` pages (U1, AD5X, Adventurer 5M, Creator 5) and two guides; those pages were
not opened this week. The home page names the same printers and reads Bambu, Orca, Prusa, SuperSlicer,
Creality Print, Anycubic Slicer Next, Snapmaker Orca and Meshy files. New on the page: a **"Report a
problem" form** that sends the conversion's details and never the file, and help pages for wrong
colours and missing settings. English only.

**[Retarget3MF](https://github.com/retarget3mf/retarget3mf)**: **quiet.** No release or commit since
6 Nov. Still 39 printers in 8 brands, all five Flashforge, no U1. PrusaSlicer 3.0 projects are not
supported yet. Its web app could be opened for the first time: a printer picker and a drop box.

**Snapmaker's own slicer moved from alpha to beta.** [Snapmaker Orca v2.5.0-beta](https://github.com/Snapmaker/OrcaSlicer/releases)
(24 Dec) keeps "When opening third-party 3MF files, the print settings are automatically adapted to
the Snapmaker U1", and adds a **"Skip Parts" option**. The stable 2.4.3 (21 Dec) does not have the
adaptation. The [Snapmaker wiki guide](https://wiki.snapmaker.com/en/resource_hub/u1_3mf_converter_user_guide.md)
to converting for the U1 sends people to **u1convert.com, not to Bed Ready**.

| Tool | Change | Read? |
|---|---|---|
| [FilaShift](https://filashift.com) | **v3.6.3:** 239 printers; "Keep the designer's speeds"; one file to up to 9 more printers at once; dated test-slice results | ✅ |
| [flashforge-bridge](https://github.com/zamora322/flashforge-bridge) | **v0.5.0 (27 Dec):** a conversion report with a spool load sheet; a designer/printer speed switch; reduces to 4 colours; English, Spanish, Japanese | ✅ |
| [FF-3MF-Converter](https://github.com/GhsVilela/FF-3MF-Converter) | **v1.0.0 (23 Dec):** desktop apps and an Orca 2.5 plugin | ✅ |
| [FlashForge Footsy](https://github.com/chriuus/FlashForge-Footsy) (**new**, 26 Dec) | Android, Creator 5, per plate; not tried on a printer. AGPL | ✅ README |
| [Platewright Studio](https://github.com/OnQuill/Platewright-Studio), [any3mf-profiles](https://github.com/tierdogan/any3mf-profiles) | No release since 19 Dec; one profile commit | ✅ |
| 3MF Passport, Meshory converter, browser extensions | Not re-read this week | ❌ |

**Checked against `~/dev/bedready/src`:**

| Rival feature | Bed Ready | Where |
|---|---|---|
| Spool load sheet (flashforge-bridge) | **Has it** | `src/lib/load-sheet.ts` |
| Does the file fit the bed | **Has it, per plate** | `src/lib/fit.ts`, `fit-check.ts` |
| Test-slicing (last week's open question) | **Partly.** Real slicers check sample outputs in development; a user's own file is not test-sliced | `scripts/slicer-golden.mjs` |
| Languages | **Ahead: 9** | `messages/` |
| Flashforge; offline; keep the creator's speeds | **Gaps** | `src/lib/targets.ts`; no service worker; `lib/convert.ts` line 1033 |
| One file to several printers at once (FilaShift) | **Gap** (2026-12-20 check, same copy on disk) | `convert/page.tsx` |

### The finding: ZATCA's own rules make two ideas buildable and shrink a third

**From the [XML Implementation Standard](https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf), page 32–33**, the VAT categories and reason codes:

| Category | Codes | For a print shop |
|---|---|---|
| S, standard rate | — | almost every sale |
| Z, zero-rated | `VATEX-SA-32` export of goods; `-33` export of services; `-34-1` to `-34-5` transport; `-35` medicines and medical equipment; `-36` metals; `-EDU`, `-HEA` education and health for citizens; `-MLTRY` military goods | **32 and 33 are the likely ones** |
| E, exempt | `VATEX-SA-29`, `-29-7` financial and life insurance; `-30` real estate | not a print shop's |
| O, outside VAT | `VATEX-SA-OOS`, reason in free text | rare |

`EDU` and `HEA` also need the buyer's name and national ID. The two codes last week's forum post
named are not in this version (1.2). The 2025 guideline confirms a new Article 32 *bis* for customs
suspension zones, which fits one of them.

**From the VAT Implementing Regulations:**

- **Article 53(5)(k):** an invoice not taxed at the basic rate must carry **a sentence explaining the
  tax treatment**. This is a rule for the *printed* invoice, so it applies with Phase 1 only.
- **Exports:** goods are zero-rated only if the shop keeps proof they left within **90 days**.
- **Article 53(4):** one summary invoice may cover several supplies to **the same customer within one
  calendar month**, issued **by the 15th of the next month**. Article 53(1)(c) ties this to supplies
  under SAR 1,000.
- **Deposits:** money received *before* the supply does need a tax invoice (53(1)(a), 53(7)(b)).
- **2025 change:** credit and debit notes are due **within 15 days after the end of the month** of
  the event that caused them (guideline, section on Article 54).

**What this does to the deposit idea.** Last week's entry said a shop could owe VAT on a deposit
before Khayt shows it. **That was wrong for an accepted job.** Khayt dates the whole invoice to the
day the job is booked or the quote accepted, and puts the *full* VAT in that period
(`invoiceDate`, `taxPointDate`). A deposit taken after that is already covered. What a deposit
invoice would add is timing (paying VAT on the balance later) and the rare deposit on a quote not yet
accepted.

**The rivals:** Layerholm and FilMaNH join SlicERP as German tools with a government-format e-invoice,
and both are free. FoxTrack still leads on everyday invoicing. For Saudi tax the field is still
empty, but Khayt's lead is now the Phase 1 QR, the VAT return and Arabic paper, not e-invoicing.

### False alarms

| Looked missing | Competitor | Where it is in Khayt |
|---|---|---|
| **Getting a deleted job back** (a correction: last week's entry said "not found") | LayerFlow3D, SpoolBook | Undo right after deleting: `restoreOrders` in `lib/record-delete.js`, since #1893 (16 Oct), in `renderer/order-flows.js` and `Shop+Delete.swift`. There is no Trash to open days later |
| Payment demands | Layerholm | `lib/payment-reminder.js` (grace days, a pause between, a maximum) |
| A queue that says why a job waits; only a cleared bed prints | OpenFarm, Kiln | `lib/auto-dispatch.js` (reasons per printer; `bedClearedAt`) |
| Real grams and hours from the printer | PleasePrintIt | `lib/printer-actuals.js` (kept for the shop, not shown to the customer) |
| Sending an order event to the shop's own server | Printago Custom Actions | `lib/webhook-send.js`, `lib/webhook-bus.js` (on events, not from a menu) |
| Skipping one failed object mid-print | Snapmaker Orca 2.5 | `lib/exclude-object.js`, `DropObjectSheet.swift` (Klipper) |

### Verified gaps

- **Unchanged:** a zero-rated or exempt sale; one invoice for several jobs; skipped objects in the
  piece count; Bambu AMS slots; picture search. Failure detection on the shop's own computer is still
  absent; Khayt passes on what the printer itself reports (`lib/bambu-faults.js`).
- **New, small: the credit-note deadline.** Khayt makes credit notes, but a search for a deadline
  (`creditNoteDue`, `creditNoteDeadline`, "15 days") finds nothing in `lib/` or `renderer/`.
- **Not found by name, not ranked:** quiet hours for alerts (SpoolBook), linking a finished print to
  a job afterwards (3D Print Manager), a stock-take screen for spools (Layerholm), offline order
  entry on Android (Katman, I3D).
- **Bed Ready:** Flashforge, offline, keeping the creator's speeds, one file to several printers, and
  the stale comparison page.

### Ranked ideas

**The buyer changed on 26 December: a small print shop anywhere in the world**, with Saudi Arabia as
the second look, not the first. The order below was still made for a small Saudi shop with 2 printers;
the next review ranks for the world first. Bed
Ready's buyer is a hobbyist.

1. **A sale that carries no VAT, with its reason.** Still first, and no longer blocked. With sending
   to ZATCA switched off, it needs no XML: a choice on the job (standard, export of goods, export of
   services, other with a reason), the sentence on the invoice in Arabic and English, and box 2 of
   the VAT return. Store ZATCA's code beside it for any future e-invoice.
   - *Why:* a shop posting one print abroad must today split its return by hand.
   - *Watch:* remind the shop to keep export proof (90 days).
   - *Effort:* small to medium. *Parts:* shared `lib/`, Electron, Mac, iPhone.
2. **One monthly invoice for a regular customer.** The rule is known: same customer, one calendar
   month, issued by the 15th of the next.
   - *Why:* a café ordering weekly wants one paper, not four.
   - *First:* ask an accountant about the SAR 1,000 condition, and decide what happens to the number
     each job already gets when it is booked.
   - *Effort:* medium. *Parts:* shared `lib/`, Electron, Mac.
3. **Skipped objects become missing pieces, with a reprint of just those.** Khayt already sends the
   skip command; the job should remember it. Snapmaker Orca's "Skip Parts" will make this more common
   on the U1. *Effort:* small to medium. *Parts:* shared `lib/`, Mac, Electron.
4. **Bed Ready: bring the comparison page up to date.** Nine languages, the new rivals, and what
   Snapmaker Orca 2.5 beta now does by itself. It should be ready before 2.5 is stable. Asking
   Snapmaker to list Bed Ready on its wiki guide is a free extra, for Turki to decide.
   *Effort:* tiny. *Part:* bedready.io.
5. **A reminder before the credit-note deadline.** New. When an invoiced job is cancelled or
   returned without a credit note, say the date it is due. *Effort:* small. *Parts:* shared `lib/`,
   Electron, Mac.
6. **Bed Ready: work offline, and keep the creator's speeds with a warning.** FilaShift and
   flashforge-bridge now both offer the speed choice. *Effort:* small each. *Part:* bedready.io.
7. **Say what `KhaytMcp` reads, and why it does not write.** LayerFlow3D's assistant now runs a whole
   order. *Effort:* tiny. *Parts:* website, Mac.
8. Carried over: **Bed Ready Flashforge targets** (medium per printer), **Bambu AMS slots** (blocked
   on a Bambu), **picture search** (medium, Mac), and **a deposit tax invoice** (downgraded above).

### Deliberately not doing

- **Reopening ZATCA Phase 2** because two German tools issue e-invoices. Switching it off was decided
  on 24 Dec; the codes above are recorded for when it is taken up again.
- **An assistant that writes** (LayerFlow3D). R10.4, unchanged.
- **Custom menu actions** (Printago): a two-printer shop has no server to receive them.

### Next reading

- Read the products marked ❌ "Not re-read this week" first; headless Chrome now works for them.
- Find the current consolidated VAT regulations and check Article 53 against the text used here.
- Does Snapmaker Orca 2.5 go stable with the U1 adaptation?
- Does SimplyPrint's January Shop add invoices? Does Meshory's price rise after 4 Jan?

### Sources

LayerFlow3D [changelog](https://layerflow3d.com/changelog/), [pricing](https://layerflow3d.com/pricing/) · Printago [changelog](https://printago.io/changelog), [roadmap](https://printago.io/roadmap) ·
FoxTrack [changelog](https://foxtrack.studio/changelog) · SimplyPrint [blog](https://simplyprint.io/blog) · Meshory [roadmap](https://meshory.com/roadmap) · [Stimalo](https://stimalo.com/pricing) ·
[3D Print Manager](https://3dprintmanager.eu/changelog.php) · [AutoQuote3D](https://autoquote3d.com/pricing) · [Pea3D](https://pea3d.com/ar/) · the links in the tables above ·
Bed Ready converter: [LayerHound](https://layerhound.com/), [sitemap](https://layerhound.com/sitemap.xml) · [Retarget3MF](https://github.com/retarget3mf/retarget3mf), [site](https://retarget3mf.app) ·
[Snapmaker OrcaSlicer releases](https://github.com/Snapmaker/OrcaSlicer/releases) · [Snapmaker/3mf-engine](https://github.com/Snapmaker/3mf-engine) ·
ZATCA: [XML Implementation Standard v1.2](https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf) ·
[guideline on the VAT regulation amendments](https://zatca.gov.sa/en/HelpCenter/guidelines/Documents/Amendments-to-the-Implementing-Regulation-of-%28VAT%29.PDF) · [VAT Implementing Regulations, English](https://zatca.gov.sa/en/RulesRegulations/Taxes/Documents/Implmenting%20Regulations%20of%20the%20VAT%20Law_EN.pdf)

*Caveat, as §5–§7: vendor pages, READMEs and store listings read once, not hands-on evaluations.
Enough to place a product, not to trust a feature matrix. The tax reading is a summary of ZATCA's
documents, not tax advice.*

# Khayt versioning

Khayt uses [Semantic Versioning 2.0.0](https://semver.org/) as `MAJOR.MINOR.PATCH` (`X.Y.Z`).

**Current release lines** (last verified 2026-08-27 against `gh release list` and a fetch of every published manifest):

- **Stable:** `4.17.x` — latest tag **v4.17.1**, until **v4.17.2** (cut 2026-12-24, an urgent patch on 4.17.1, cut from the branch `release/4.17.2`: Khayt doesn't slice a file without settings of its own for a Bambu Lab printer, or with Bambu Studio, because the result could lack the printer's own start code; a quote without a weight changes nothing; "Before you update": check files sliced for a Bambu and those quotes, and a known issue in files converted for a printer from the slicer's own list. Windows and Linux.) is tagged and published. v4.17.1 was published 2026-12-24 (cut the same day, an urgent patch on 4.17.0: when two devices changed the same job, one change, even a payment, could be lost without a message: the replaced copy is now kept and the shop is told, with the amount if it was a payment. Nothing else; no "Before you update" items. Windows and Linux.). v4.17.0 was published 2026-12-23 (cut the same day, a minor cut: every send checks which printer a file is for, a paired phone can pause, resume, stop and send to a printer (Wi-Fi or Khayt Cloud), "Use this computer for cameras", Duplicates in Print Files, no conversion to two-nozzle Bambus, no old printer's G-code in converted projects, each filament keeps its own temperature, a split plate keeps its prime tower, dropping files works again; "Before you update": convert projects made for another printer again. Windows and Linux.). v4.16.0 was published 2026-12-21 (cut the same day, a minor cut: phone jobs numbered by the shop's computer as they arrive (printed with the day numbered), Settings ▸ Invoice numbering's "Number them here…", Sort linked folders… with group pictures, "Can watch cameras" for viewers, Help ▸ Join the Khayt community…, three-decimal currencies kept to the fils, a payment QR for what is still owed, a phone's Fail QC needs a severity; no "Before you update" items. Windows and Linux.). v4.15.0 was published 2026-12-19 (cut 2026-12-18, a minor cut: Help ▸ Report a problem or idea…, Jobs as Board, List and Table, a new Today, paired phones fail QC at the bench and cancel or deliver jobs, folders indexed where they are, a larger camera view, your price in OrcaSlicer, a Khayt Cloud data export, a read-only USB printer preview, the Mac's words in every language, money grouped on screen, a credit note needs an amount, a job in QC is failed and never cancelled, a zip of over 100,000 files refused; "Before you update": connectors wait for each computer's confirmation (since 4.14.0), API tokens can no longer move a job into or out of a quote, and a past month's cash flow and journal can change (export it first). Windows and Linux.). v4.14.0 was published 2026-12-09 (cut 2026-12-08, a minor cut: phones pair by number only (PIN-paired phones get 7 days), money paid above a bill kept as owed back, a price cut below what was paid asks Refund now or Keep as owed back, issued invoices keep their tax and seller, credit notes numbered with their VAT and QR, editable expenses that respect filed VAT returns, statements for a date range, the Queue's 48-hour machine band, smart folders, a several-file quote form, older backup copies and a low-disk warning; "Before you update": phones pair by number only, and API tokens can no longer change machines. Windows and Linux.). v4.13.0 was published 2026-12-03 (cut 2026-12-03, a minor cut: Khayt for OrcaSlicer ("Accept files from slicers"), PIN recovery on the sign-in pad, Printed outside Khayt, a printer's heads drawn as nozzles, Slice & print's choice sheet and loaded-head check, printer-fit chips and Ranges in the library, a quote form for your store; no "Before you update" items. Windows and Linux.), tagged the same day. v4.12.0 was published 2026-11-26 (the previous was v4.11.0, published 2026-11-20) ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a minor cut and tagged the same day. Settings ▸ General ▸ Internet use: one "Make no internet calls" switch, which can also reach the shop's other computers through Khayt Cloud; pair a phone by a number, with a role; Connected apps on screen (off by default); each machine card says what its printer needs, and Machine P&L says how often each printer's prints came out right; the "Before you update" items in the shop's language. Windows and Linux. The previous stable, v4.11.0, a minor cut, brought: A major change, with a "Before you update" gate: prep is charged once per line, finishing per piece and packaging by the box, and a product's labour is carried once on the job (update every computer first); with the staff lock on, sending a file or controlling a printer needs someone signed in. Every way into a job opens the job page or the job sheet, which now hold everything the old editor did; a job's price can be recalculated from its parts; cost of goods counts a job's cost in the shop's own currency. Windows and Linux. The previous stable, v4.10.3, a patch cut, brought: A privacy patch: crash reporting no longer contacts Sentry at all unless you opted in (the crash reporter starts only with consent, and never sends session heartbeats). Windows and Linux. The previous stable, v4.10.2, a patch cut, brought: A security patch: a crafted G-code file, 3MF or zip can no longer freeze Khayt or make it write far more than the file holds (print time, mesh and colour reading now scan linearly; a zip's stored members are counted at what they really write). Windows and Linux. The one before, v4.10.1, a patch cut, brought: A patch cut the day after 4.10.0: changing the parts of a job priced from agreed prices updates its price again (4.10.0 kept the old price), a quote that was followed up or messaged about is never re-priced without asking, and the library's 3MF colours are read once more in the background. Windows and Linux. The previous stable, v4.10.0, a minor cut, brought: A job page, and one sheet to start or edit a job (Job, Parts, Price) with a Markup field and the new total shown before saving; Settings in 14 panes in a sidebar; Simple mode trimmed to what a small shop uses, with Loyalty, Expenses, Money and Khayt Cloud; one status palette with printing in amber; a customer's address in fields, and a job's customer can be changed until it is invoiced or paid; library colours are the colours the print uses, with hover text for the colours and the swaps, and a 3MF over 400 MB shows its colours; Arabic: تطبيق خيط, سحابة خيط and the new stage names; and fixes (the data file is never missing while it is saved, a customer's currency never revalues their jobs, splitting a job keeps its currency). Windows and Linux. A major change: the update asks before it installs. The previous stable, v4.9.0, brought: Pickup hours and a map link on the customer's order page; VOID and CREDITED stamps on invoices; a Bambu print that fails raises the printer alert; event-webhook retries keep what they send across a restart; editing a job's shipping, discount or extra charges keeps the right price; no duplicate invoice numbers each January when the format has no year; and an accepted quote's invoice has one date everywhere. Windows and Linux. The previous stable, v4.8.0, brought: Security hardening, and restoring a backup works again; customer portal answers arrive on their own; the true cost of a failed print (machine time and electricity beside the filament); energy per print and per machine from the smart plug; a failure allowance from your own history; why a Bambu printer stopped; Library Health and Find Similar; automatic customer updates on WhatsApp; Spoolman import; two new Analytics cards; the cross-shop portal switch; Arabic layout fixes; crash reports scrubbed before they leave; and fixes from the desktop review (job times no longer shift by the time-zone offset on save, and moving several jobs follows the one-job rules). Windows and Linux. The previous stable, v4.7.0, brought: Care plans per printer model, with "Not needed" and a Parts to buy list; a multi-plate project splits into one file per plate for the Snapmaker U1, with an option to keep the prime tower; a paired phone can add a photo to a job, and each photo says where it came from; the delivery note and work order are addressed to the customer. Windows and Linux. v4.6.0 brought a webhook delivery log with Resend; a photo of every finished print from the printer's camera; deleting an environment reading; the customer's order page shows the carrier and tracking; HueForge portraits start at Bed Ready's tested settings (3.2 mm, matched by lightness before hue); only the shop's owner can create or revoke an API token; jobs, reweighs and waiting-list answers made over the LAN are kept by the next save, and a LAN move runs the board's rules; an owner whose role was named in Arabic, Japanese, Turkish or Chinese is no longer read as staff. Windows and Linux. Previous: **v4.5.0**, published 2026-11-06, a minor cut and tagged the same day. Before it, **v4.4.2**, published 2026-11-05, a patch cut and tagged the same day. A pay-later link (Tabby, Tamara or Stripe) asks for what is still owed rather than the whole price again; a shop's own Stripe success and cancel pages are used; Tabby is told when you first knew the customer and how many of their jobs you completed. Windows and Linux. Previous: **v4.4.1**, published 2026-11-05, a patch cut and tagged the same day. Quote-form requests that carry a .step or .stp file are taken in from Khayt Cloud and saved with the quote, rather than left waiting on the server. Windows and Linux. Previous: **v4.4.0**, published 2026-11-05, a minor cut and tagged the same day. A printed invoice's quantity and payment rows are in the invoice's own ink; a notice's Undo works again; a Salla or Zid order becomes a real job matched to your catalogue by SKU or name; the QC failed and RMA opened webhooks send; a deposit paid on the customer portal records itself, and payment reminders ask for what is owed in the job's currency; a customer billed in another currency sees that currency throughout, and the ZATCA QR states riyals; two computers on one book no longer give two jobs the same number, and documents that already share one are flagged. Windows and Linux. Previous: **v4.3.0**, published 2026-11-04, a minor cut and tagged the same day. Khayt's new look is the default: a navy sidebar with line icons, grouped Work, Shop, Money and Tools, one colour per job stage shared with the Mac and iPhone, and a deep-navy dark mode; a shop on Workbench moves to it once, and the update explains this and asks before it installs. The new Khayt icon and mark, which also print on invoices and quotes; a printer can be marked "Clears its own plate", and its maintenance log offers common starter tasks; a Bambu job Khayt sends carries the file's sliced grams and the time Khayt watched it print. Windows and Linux. Previous: **v4.2.2**, published 2026-11-03, a patch cut and tagged the same day: a milestone invoice prints as a proforma for that part of the job (no invoice number, no ZATCA QR; the job keeps its one tax invoice); the shop's payment link can be set in Settings ▸ Khayt Cloud, and the customer's page shows Pay beside it; publishing a job that came from the quote form tells Khayt Cloud which request it was, so the customer is emailed their tracking link once. Windows and Linux. Before that: **v4.2.1**, published 2026-11-03, a patch cut and tagged the same day: the End of Day Report counts the hours logged (it always read 0), puts a job finished after midnight under the shop's own day, and calls its waste figure "Filament Wasted"; a job for a client who pays in another currency is converted into that currency when it is saved, at the rate in Settings (it used to keep the shop-currency figure under the client's currency), and the calculator says what the job will be saved as. Windows and Linux. The previous was v4.2.0, published 2026-11-01, a minor release cut and tagged the same day: HueForge, the filament-painting tab that was in Bed Ready only, is in Khayt too, under Work beside Converter in Simple and Professional (picture to layered relief or flat painting for the Snapmaker U1, palette from the shop's own spools, calibration card, hanger hole, area colour fixes, tiles). Windows and Linux. The previous was v4.1.2, published 2026-11-01: a patch cut and tagged the same day: a cancelled job is no longer counted as open work (no false "spool over-committed" warning, no place in the dashboard's active, due-today and per-machine counts, no due-date reminders), and about 270 strings that were still English in German, Spanish, French and Chinese are translated. Windows and Linux. The previous was v4.1.1, published 2026-10-31: a patch cut and tagged the same day: "Generate Proforma" prints a real proforma, titled and watermarked as one, with no ZATCA QR and the job's own number under "No." and in the payment QR, instead of a tax invoice with a new title, and it writes nothing to the job. Windows and Linux. The previous was v4.1.0, published 2026-10-31: a minor release cut and tagged the same day that changes nothing in Khayt itself: its only entries (HueForge calibration card, hanger, colour fixes, tiles) are in Bed Ready, the separate app (renderer/bedready.html), and reach users only through a Bed Ready release. Khayt 4.1.0 behaves exactly like 4.0.0. Windows and Linux. The previous stable was v4.0.0, published 2026-10-31 — a major version number to match Khayt for macOS 4.x, which keeps the same book and the same shop rules; nothing moved and no data changed, so there is no consent screen. It also flags a remix of a model that may not be sold, as the Mac does. Windows and Linux. The previous stable was v3.11.35, published 2026-10-30 — a patch cut and tagged the same day: the job and product editors warn "Not licensed for sale" for a non-commercial or expired model licence and show a CC BY model's credit; Aged Receivables shows each invoice's due date from the customer's payment terms and splits overdue from not yet due; and a Khayt Cloud quote-form quote opens priced at cost plus the default margin, as on the Mac. Windows and Linux. The previous stable was v3.11.34, published 2026-10-29 — a patch cut and tagged the same day: "Create quote" for a Khayt Cloud quote-form request opens the quote costed at the shop's own rates from the form's signed weight and print time (the price stays for the shop to set), with a note of the instant price the customer was shown. Windows and Linux. The previous stable was v3.11.33, published 2026-10-29 — a patch cut and tagged the same day: "Create quote" for a Khayt Cloud quote-form request with a G-code file now imports it (the desktop tells Khayt Cloud it keeps every file type, so the cloud no longer refuses to delete a G-code request). Windows and Linux. The previous stable was v3.11.32, published 2026-10-29 — a patch cut and tagged the same day: "Create quote" for a Khayt Cloud quote-form request saves the customer's model file with the quote (size and SHA-256 checked) before the request is deleted, and Dismiss asks first while the file is kept. Windows and Linux. Previous: **v3.11.31**, published 2026-10-29, a patch cut and tagged the same day: the colour planner's "Add to calculator" costs a print's time in hours, not minutes (a 5-hour print had been costed as 300 hours), and saving the desktop's Telegram settings keeps the Mac's own Telegram switches. Windows and Linux. Previous: **v3.11.30**, published 2026-10-26, a patch cut and tagged the same day: models archived on the Mac leave the desktop library and the library the desktop serves to the iPhone, with an Archived chip to see them. Windows and Linux. Previous: **v3.11.29**, published 2026-10-25, a patch cut and tagged the same day: the Khayt Cloud plan picker says that over a smaller plan's limit the vault becomes read-only and files still over it 90 days after Khayt's email are deleted (Turki, 2026-10-25), not "Nothing is deleted". Windows and Linux. Previous: **v3.11.28**, published 2026-10-24, a patch cut and tagged the same day: **a major change, behind the update consent gate**: WhatsApp Business campaigns send an approved template, only to customers who agreed to offers on WhatsApp (Turki, 2026-10-24); plus choosing a Khayt Cloud plan in Settings (free during the beta) and a library kept in the Khayt Vault staying there. Windows and Linux. Previous: **v3.11.27**, published 2026-10-23, a patch cut and tagged the same day: **a major change, behind the update consent gate**: the catalogue counts each part's quantity in a product's cost; a part with no rates of its own is costed at the shop's default rates; a VAT return marked filed keeps its figures and later changes land in the next open period (Turki, 2026-10-23), with Mark as filed and quarterly/monthly filing on the desktop; plus the machine card's full printer reading, desktop pause/resume/cancel, and Snapmaker Orca 2.4-clean U1 conversions. Windows and Linux. Previous: **v3.11.26**, published 2026-10-21, a patch cut and tagged the same day: a saved catalogue price never changes on its own: an untouched save keeps it, a pricing edit says "was → now" first. Windows and Linux. Previous: **v3.11.25**, published 2026-10-21, a patch cut and tagged the same day: **a major change, behind the update consent gate**: VAT is counted when the invoice is issued, not when the job is finished (Turki, 2026-10-21); gross margin no longer counts shipping as a cost; the custom report's Price is revenue excluding tax; with the operator lock on a manager can read Settings but not change them. Windows and Linux. Previous: **v3.11.24**, published 2026-10-21, a patch cut and tagged the same day: a full customer erase takes the customer's tracking pages down from Khayt Cloud and clears them from spent gift cards and loyalty history, plus the shared fixes from the native Mac beta.1 review; **Windows and Linux only** — the Electron Mac build stopped at v3.11.23 now that the native Mac app is in beta. Previous: **v3.11.23**, published 2026-10-21, a patch cut and tagged the same day, all three platforms: a printer's API key or Bambu access code goes only to a printer whose address resolves to your own network (resolved and pinned), and a locked-out LAN PIN guesser stays locked out (live lockouts never evicted; IPv6 counted per /64). Previous: **v3.11.22**, published 2026-10-21, a patch cut and tagged the same day, all three platforms: the app asks once about sharing crash reports, and sends an anonymous once-a-day install count (platform, version, channel, first-this-week/month/ever; no id; switch in Settings → Crash Reports & Usage); a printer retired by its date alone leaves the lead time and overhead rate. Previous: **v3.11.21**, published 2026-10-20, a patch cut and tagged the same day, all three platforms: with the operator lock on, only a role that can change Settings can sign a paired phone out (a manager, who can only read Settings, no longer sees "Sign out…"). Previous: **v3.11.20**, published 2026-10-20, a patch cut and tagged the same day, all three platforms: every date in the app follows the language chosen in Khayt on Windows and Linux (until now all of them showed in US English); Arabic reads "20 أكتوبر 2026", Gregorian with Western digits. Previous: **v3.11.19**, published 2026-10-20, a patch cut and tagged the same day, all three platforms: a paired phone can be signed out on its own from Settings → Online → LAN API → Paired phones; it is told so and asks for the PIN again, and the other phones stay paired (until now only changing the PIN, which signs every phone out, could cut off a lost one). Previous: **v3.11.18**, published 2026-10-19, a patch cut and tagged the same day, all three platforms: a paired iPhone can search the desktop's library and get the shop's own price for a model and quantity, from the slicer's figures or by measuring the file on the computer (owner only). Previous: **v3.11.17**, published 2026-10-19, a patch cut and tagged the same day, all three platforms: a paired iPhone registers once with the LAN PIN and signs every request after that, so the PIN no longer crosses the shop's Wi-Fi with each request (changing the PIN removes every registered phone; a phone that has not registered keeps sending the PIN). Previous: **v3.11.16**, published 2026-10-19, a patch cut and tagged the same day, all three platforms: the LAN server needs a PIN of 8 characters or more and reads it only from the app, a printer with history is retired instead of deleted, saved passwords and tokens go only to the address saved with them, opened and attached files are checked where they really lead, a paired iPhone can check the computer's identity, and money and stock fixes (quotes and cancelled jobs no longer count as owed, deposits on tax-on-top shops are judged against price + tax, switching off two-rate tax turns it off). Carries a **Before you update** notice. Previous: **v3.11.15**, published 2026-10-18, a patch cut and tagged the same day, all three platforms: Arabic Lot recall counts jobs correctly at every number (it used one plural form for every count above one). Previous: **v3.11.14**, published 2026-10-18, a patch cut and tagged the same day, all three platforms: Inventory has a Lot recall that lists every job a filament lot went into (failed prints included, copyable as CSV); a spool's usage history shows the lot of each use, and switching spools mid-job and test prints record it; and a spool's "Total consumed" no longer drops when a delivery is received. Previous: **v3.11.13**, published 2026-10-16, a patch cut and tagged the same day, all three platforms: marketplace fee lines are grossed up so the shop keeps its price after the fee (quotes with one rise slightly; this release asks before it installs), and a typed percentage line can be ticked as a platform fee; an invoiced or paid job can no longer be deleted and is offered Cancel instead, and deleting a job keeps its expenses and spool usage, unlinked; Full erase keeps the customer's name on invoiced or paid jobs; and a job sent to a printer from the board records the machine that printed it. Previous: **v3.11.12**, published 2026-10-16, a patch cut and tagged the same day, all three platforms: a quote moved out of the Quote column (dragged, from the Job menu or the batch bar) gets an invoice number; the bank-transfer QR reference, a credit note's "reversal of", Tabby and Tamara links and the invoice export use the number the invoice prints, so a shop whose invoice prefix differs from its numbering prefix no longer gets payments against a different number; invoice numbers come from the same rule as the Mac's; and a machine bought as an expense and also depreciated is counted once in the P&L, with a new Equipment expense category. Previous: **v3.11.11**, published 2026-10-13, a patch cut and tagged the same day, all three platforms: deleting a model asks whether to remove it from this computer only (the default, kept online and in the library, once its online copy is proven) or delete it completely, online copy included; Tamara is told when a job ships, so the shop is paid sooner than Tamara's own capture at 21 days; Tabby links in riyals use Tabby's Saudi server (api.tabby.sa); the AI spend panel counts the desktop's calls again (they were recorded as $0); and a photo removed on the desktop stays removed on the Mac. Previous: **v3.11.10**, published 2026-10-12, a patch cut and tagged the same day, all three platforms: models the Mac added from your storage bucket without downloading them open on the desktop: opening one downloads it, checks it against the size (and a plain-MD5 checksum) the bucket gave, and reads it like an import, naming a duplicate already in the library; and "move unused models to the bucket" only looks in Khayt's own model folders, so it can no longer upload and remove a model file kept in a folder of your own or the Mac's marker for a model still in the bucket. Previous: **v3.11.9**, published 2026-10-11, a patch cut and tagged the same day, all three platforms: Expenses › Add from receipt reads a Saudi tax invoice's QR code from a photo, screenshot, PDF (macOS/Windows) or pasted text and fills the Add Expense form; accounting export offers Wafeq and Daftra, and no export can carry a spreadsheet formula; Tabby and Tamara payments are authorised or captured and recorded by the app while it is open (links sent before 3.11.9 are not tracked); the Expenses date filter applies and an attached receipt is saved with its expense (both broken since May); an exported book masks staff PIN hashes; a PIN typed in Arabic digits matches. Previous: **v3.11.8**, published 2026-10-08, a patch cut and tagged the same day, all three platforms: "Slice for exact quote" works on a plain STL or a mesh-only 3MF with OrcaSlicer and Bambu Studio, sliced on the printer last used in that slicer with a print profile and filament it accepts (named in the calculator's note), and a slicer that crashes is said to have crashed; and with the site filter on, a job, machine or spool still naming a deleted site is shown as unplaced instead of hidden from every site; and a customer's rating from the status page is kept (it was saved, then reported as failed, and could be overwritten by the window's next save). Supersedes **v3.11.7**, published 2026-10-08 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: "Slice for exact quote" works with OrcaSlicer, Bambu Studio and Snapmaker Orca (they were run with PrusaSlicer's options), and a failed slice says the slicer's own reason; a printer starting or finishing a job no longer throws away an edit open on another job; logged labour comes off net profit as its own P&L line, so **net profit moves down for a shop that uses the time log**; the per-location and per-machine P&L add up to the P&L; deleting an operator with work on record makes them inactive; client retention and the Kiosk view corrected; and a staff PIN that reached the desktop only as the sync mask is refused rather than cleared. Supersedes **v3.11.6**, published 2026-10-06 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: the converter converts or saves one plate of a multi-plate project, matches a file's colours to the spools loaded on the printer, and gains the Prusa MK4S + MMU3 and CORE One INDX targets (a Bambu or Orca file for them still saves as a Generic 3MF: the PrusaSlicer project is held until it is checked in PrusaSlicer); a copy of the book is kept the first time a new version opens it; Settings › Backups always lists the daily backups; a print file's preview survives an offline library folder; and straight-line depreciation and a part's own consumables no longer inflate the P&L. Supersedes **v3.11.5**, published 2026-10-04 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: a quote from a product with components shows its full price (it was saved higher than shown) and a job's margin counts them; and a tester's calculator report: a project total that follows the form, multicolour lines with purge, consumables per piece and on print files, every plate of a multi-plate 3MF (with a single-plate pick), and Browse catalog on the shared ~2,100-filament catalogue with Bambu's real PLA Matte colours. Supersedes **v3.11.4**, published 2026-10-03 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: shops that add tax on top are billed, paid, capped and reported on price plus tax (payment box, plans, price edits, tracking page, cash flow), with orders settled before the release kept settled; profit and the forecast/client reports net of collected tax; campaign emails escape customer names; marking shipped fires order_shipped; supports in the weight estimate; finished-print records merged rather than overwritten. Supersedes **v3.11.3**, published 2026-10-02 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: three security fixes (the data file owner-only, webhooks sent to the checked address with a replay-proof signature, an older cloud copy refused unless trusted), accounting sync https-only, reopening a finished job giving its filament back with a stock-aware Undo, and library tiering that keeps models in use and brings Drive models back. Supersedes **v3.11.2**, published 2026-10-02 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: a data-loss fix (a job missing its date, status or project was dropped on load and erased by the next save; it is now kept, read as blank), the shop's own electricity price in Settings › Business, a print-library selection that only ever holds what is on screen (Delete refuses anything hidden), and the Prusa multi-material converter targets named correctly. Supersedes **v3.11.1**, published 2026-10-01 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: security fixes so that the outgoing event webhook's address stays off the cloud backup and paired phones, and an export with secrets hidden (and the iCloud copy) leaves out customer survey links and the wrapped cloud data key; plus the Arabic reorder quantity labelled in grams. Supersedes **v3.11.0**, published 2026-10-01 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a minor cut and tagged the same day, all three platforms: a job's cost of goods is only what came off the shelf (electricity, machine wear and labour no longer come off profit twice), machine depreciation as its own P&L line and the wear rate quotes charge, the machine table agreeing with the shop P&L, "keep a copy of every model" honoured for Google Drive and the bucket, and خيط for filament throughout the Arabic. **Net profit and gross margin figures move up.** Supersedes **v3.10.1**, published 2026-09-26 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day, all three platforms: net profit that counted filament twice now counts it once, when it is used (filament bought is stock), with filament wasted on failed prints as its own P&L line; a replayed Salla/Zid/carrier webhook refused for thirty days across restarts; and the Arabic review fixes. Supersedes **v3.10.0**, published 2026-09-26 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a minor cut and tagged the same day, all three platforms: choosing which products go on the web store (an "On store" box per product, stored on the record so the Mac sees it) and a review of the listings before publishing, pricing a multi-plate 3MF on every plate's time and filament, and the storefront catalogue built in one shared module the native Mac app publishes through too. Supersedes **v3.9.2**, published 2026-09-25 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut and tagged the same day: the first Electron release with a macOS build since v3.7.0 (BUILD_MAC is on until the native Mac app reaches beta, and build-mac now launches the notarized zip before publish), plus cloud sync that stops retrying a refusal it cannot fix (401/403/412/413) and shows the cloud's reason. Supersedes **v3.9.1**, published 2026-09-24 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), a patch cut from `main` and tagged the same day: the file-safety fixes (library deletes go to the Trash, a new ZATCA key keeps the old one, the Saudi-night daily backup no longer overwrites the previous day, a full wipe keeps one copy of the book), separate backup pools for dailies and sync snapshots, and security fixes (a phone could overwrite settings or printer keys; slicer settings are per-computer; the ntfy topic and webhook URLs stay off the cloud). `BUILD_MAC` is still false. Supersedes **v3.9.0**, published 2026-09-23 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), cut from `main` and tagged the same day with no beta line: two cloud-sync fixes (a shop near its plan's size, and a shop whose cloud copy was gone, could each stop syncing for good), two security fixes (carrier API keys and webhook secrets stored in the clear; outbound addresses into a Tailscale network), online Salla/Zid orders taking stock off the shelf, and the integrations directory following the shop's country rather than the interface language. `BUILD_MAC` is still false, so it carries no macOS build either. Supersedes **v3.8.0**, published 2026-09-21 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), cut from `main` with **no beta line at all** — `3.8.0` ran no pre-release, so nothing on it was soaked before the stable tag; the previous stable had `beta.25` behind it. **`BUILD_MAC` was deliberately left false for this cut**, so `v3.8.0` carries no macOS build and `carry-mac-manifest` republishes `v3.7.0`'s `latest-mac.yml` under it: a macOS shop on the Electron app stays on 3.7.0 and is not offered 3.8.0. That is the intended direction now that Khayt for macOS is its own app. Supersedes v3.7.0 (2026-09-11). The previous stable entry read: `3.7.x` — latest tag **v3.7.0**, published 2026-09-11 ([releases/latest](https://github.com/khaytapp/Khayt/releases/latest)), cut from `main` rather than promoted from `v3.7.0-beta.25` unchanged — 225 commits had landed since that cut. Supersedes v3.6.0 (2026-08-21), which superseded v3.5.3 (2026-08-01)
- **Beta / RC:** **the `3.7.0` line is CLOSED**, promoted to stable as `v3.7.0` on 2026-09-11. Its newest pre-release was **`v3.7.0-beta.25`** (2026-09-03), for all three platforms, which was the promotion candidate and is superseded by the stable tag rather than withdrawn. `v3.7.0-beta.21` (2026-09-01) was the previous candidate and is superseded rather than withdrawn. Latest *published* pre-release is therefore **v3.7.0-beta.22** — **do not recommend anything before it to a shop that does not write English or Arabic**: its own name, its clients' names and the seller address on its ZATCA e-invoices all came out blank. **A candidate is named `-beta.N` here, and the candidacy lives in docs/RELEASE-HOLD.md rather than in the version string** — see the channel warning below. The line has run `beta.1` (delta cloud writes), `beta.2` (a print library that can outgrow its disk), `beta.3` (a macOS build of `beta.2`), `beta.4` (storage-provider signup links), `beta.5` (printers and models, first all-platform cut on this line), `beta.6` and `beta.9` (the vendor audits), `beta.7` (Medusa and both kinds of Duet), `beta.8` (installable designs and cost per model), `beta.10` (the audit method's last three surfaces), `beta.11` and `beta.12` (the verification-code dialog, which could not run) `beta.13` (the cloud sign-in freeze that stopped it running, and the review around it) `beta.14` (the nozzle counter that had never counted, its sourced replacement table, the printer facts sweep and the catalogue) `beta.15` (the catalogue photo picker, one file per photo, and the nozzle warning reaching a dashboard) `beta.16` (a shop picks one or two of nine content languages — and the eighteen places that had been reading that text as an English-or-Arabic pair, across the app, the LAN server, the cloud backend and the storefront) `beta.17` (the storefront syncing what the catalogue already knows, a print markable as not business, the machines page showing what each printer is doing, and hover descriptions that appear) `beta.18` (a camera-header XSS, a four-day default working week, a catalogue that discarded every description typed into it, and the last English strings in the interface) `beta.19` (a readable public web address for a shop, and cloud emails in both languages) `beta.20` (the Medusa subscriber fetching material from the product rather than the line, and retrying a failed import instead of logging it) `beta.21` (a catalogue publishing the print time, weight and material it already knew, and publishing the photo rather than the 240px grid thumbnail that had been serving as a storefront's hero image) `beta.22` (not sending a photo the cloud would drop, and not sending each listing's main photo twice) and **`v3.7.0-beta.23`** (a print file bigger than about 50 MB could not be read at all — four different size ceilings governed one act of reading, and past any of them the answer was silence; measuring a mesh also cost about six times the file's own size in memory, so a 250 MB model wanted 1.5 GB and a 200 MB 3MF wanted ten. Plus one action row and one overflow menu across eight screens, and forty strings that were still English in German, Spanish, French and Chinese). and **`v3.7.0-beta.25`** (three weeks of review across twenty-two passes: a payment plan that billed the deposit twice and an order that then never settled; loyalty points awarded for cancelled, refunded and personal jobs; a VAT return that declared no VAT at all, and a tax summary that only suited one country; two shop-floor tablets losing each other's work; crash recovery preferring a two-month-old file; every backup silently off above 20 MB; a customer-facing invoice QR that scanned and was invalid; a delivered order showing no progress to the customer; and sixty-five messages that were only ever in English). The `3.6.0` line closed when `v3.6.0-rc.4` was promoted to stable on 2026-08-21; it ran `beta.1`–`beta.19` then `rc.1`–`rc.4`.

  > **`-rc` IS NOT THE SAME CHANNEL AS `-beta`, and this file used to say it was.**
  > electron-updater's `GitHubProvider` walks `releases.atom` and its ladder knows
  > `alpha` and `beta` only; every other prerelease name is a *custom channel* that
  > matches itself and nothing else. Measured against the real feed with the real
  > library on 2026-08-29: an install on `3.7.0-beta.10` offered an `rc` build is
  > told about `v3.7.0-beta.10` — the version it already has — and an install on an
  > `rc` is never offered a newer `beta`. The 3.6.0 line's four candidates were
  > therefore very likely never installed by a beta user; nobody noticed, because
  > promotion goes rc → stable and stable installs take the newest entry regardless.
  > `test/updater-channel-ladder.test.js` fails any version off that ladder.
  >
  > The release published under that tag on 2026-08-29 **was deleted**, and no
  > `3.7.0-rc` tag stands today — verified 2026-08-31 against `gh release list`:
  > the only `-rc` entries left are `v3.6.0-rc.1`–`rc.4`, which are legitimate
  > history from the closed 3.6.0 line. It had to go because nothing could
  > install it and it sorted above the candidate that replaced it. See
  > [docs/BETA-RELEASE.md](./docs/BETA-RELEASE.md)
- **`BUILD_MAC` IS OFF: the native Mac app reached beta, so Electron cuts are Windows and Linux.**
  The repository variable was deleted on 2026-10-21 and `latest-mac.yml` is carried forward
  from `v3.11.23`, the last Electron release with a Mac build. The history: the maintainer's decision, 2026-09-25. `v3.8.0`, `v3.9.0` and `v3.9.1` shipped
  Windows/Linux only, so a macOS shop on the Electron app was held at `v3.7.0`.
  Khayt for macOS (the native app, `mac/`, on its own `4.0.0-alpha.N` line) is
  meant to replace it — but not before it is a beta. So: set `BUILD_MAC` to
  `true` for every Khayt Electron cut, and turn it off only once a
  `4.0.0-beta.N` of the native app has shipped. The Mac session knows to say so.
  `build-mac` launches the notarized zip before publish, like the other two.
- **macOS MAY run behind, and right now does not — `v3.7.0` carries a real mac build, verified 2026-09-11 (4m43s, its own `latest-mac.yml`).** A mac build bills at roughly 10× the others, so `BUILD_MAC` is set per cut rather than always. **As of `v3.7.0-beta.16` macOS is CURRENT** — verified 2026-08-31 against the published assets: `beta.13`, `beta.14`, `beta.15` and `beta.16` each carry a real `arm64.dmg` (~161 MB) and their own `latest-mac.yml`, not a carried one. This bullet said macOS was on `beta.8`, two cuts back, for six cuts after it stopped being true; it is the claim most likely to be read at cut time when deciding whether to set `BUILD_MAC`, so **check the assets on the last release rather than this line**. When mac IS skipped, `carry-mac-manifest` republishes the last built release's `latest-mac.yml` under each newer tag — in the **relative** `../v3.7.0-beta.N/` form, so the assets it names resolve from the newer feed. A verbatim copy would name files the newer release does not contain.
- **The `beta.4` trap is resolved, and the lesson is not.** `main` carried version `3.7.0-beta.4` for most of 2026-08-23 with no `v3.7.0-beta.4` tag on the remote, so release CI never ran and no installer existed while `package.json` looked finished. It was tagged from `11ef165` and published the same day. **A merged version bump is evidence the *cut* landed and nothing more** — check with `git ls-remote --tags origin` or `gh release list`, never by reading `package.json`.
- **Bed Ready:** a different app from the same repo, on its **own** version line
  with its own downloads repo — **1.4.0 shipped 2026-10-31** (`bedready-v1.4.0`: HueForge calibration card, relief hanger,
  per-area colour fixes and tiles; a minor because they are features). 1.3.0 was 2026-10-05 (macOS 13 or later). **1.2.0 shipped 2026-08-27** (`bedready-v1.2.0`,
  marked Latest at the time, all three platforms; 1.1.0 was 2026-08-12, 1.0.0 was 2026-08-03,
  and the `1.0.0-beta.*` line is closed). 1.2.0 rather than 1.1.1 because it
  carries installable designs, a feature — the same rule that made 1.1.0 a minor
  for Kits. It does not follow Khayt's numbers at all; see
  [Bed Ready](#bed-ready) below.

Beta pre-releases may ship alongside stable. For the stable channel's current
policy — and for the **soak the 3.7.0 line has to serve before it can be
promoted**, which ten cuts in six days has not met — see
[docs/RELEASE-HOLD.md](./docs/RELEASE-HOLD.md).

> These numbers go stale quickly. `package.json` and the published tags are the
> truth — check with `git ls-remote --tags` before relying on this section.

## How your labels map to version numbers

| What you call it | Semver bump | On the current `3.5` line | Git tag |
|------------------|-------------|---------------------------|---------|
| **Minor updates** (day-to-day) | **Patch** | `3.5.3` → `3.5.4` | `v3.5.4` |
| **Significant updates** | **Minor** | `3.5.3` → `3.6.0` | `v3.6.0` |
| **Major updates** | **Major** | `3.5.3` → `4.0.0` | `v4.0.0` |

The pattern you described (`1.1.x` / `1.x` / `X.x.x`) is the same rule on any base: **patch** changes the last number, **significant** changes the middle number, **major** changes the first number. Today that base is **3.5**, not 1.1.

## Single source of truth

- App version: `package.json` → `"version"`
- In-app **Settings → About**: `app.getVersion()` (Electron reads `package.json`)
- GitHub Releases / auto-update: tag `vX.Y.Z` must match `package.json` (e.g. `v3.5.3` and version `3.5.3`)

## How to bump

```bash
# Patch — minor day-to-day update (3.5.3 → 3.5.4)
npm run version:patch

# Minor — significant update (3.5.x → 3.6.0)
npm run version:minor

# Major — breaking / milestone (3.x.x → 4.0.0)
npm run version:major

# Beta — pre-release on the next minor (3.5.3 → 3.6.0-beta.1; 3.6.0-beta.11 → 3.6.0-beta.12)
npm run version:beta
```

`version:beta` behaves differently depending on where you start, which is easy
to get wrong: from a **stable** version it bumps the minor and starts at
`beta.1` (`3.5.3` → `3.6.0-beta.1`); from an existing beta it only increments
the counter (`3.6.0-beta.11` → `3.6.0-beta.12`). See `scripts/bump-version.js`.

This is why a beta never sits on the *current* stable line: a `3.5.4-beta.1`
would sort BELOW the shipped `v3.5.3` and would never be offered as an update.

Each command updates `package.json` and `package-lock.json`. Before tagging, fold the `changelog.d/` fragments (`npm run changelog:fold`) and write the version's section in `CHANGELOG.md` from `[Unreleased]`.

## Release checklist

> **Cut and tag on the same day.** Steps 1–5 are one sitting, not a plan for
> later. `v3.8.0` was cut on 2026-09-18 and tagged on the 21st, and in those
> three days `main` took 65 commits. The cost was not tidiness:
>
> - the notes described a build nobody would receive — six shop-facing changes
>   were in the tag and not in its notes, including a fix for an "Export all
>   data (CSV)" that wrote mostly empty columns;
> - `## [3.8.0]`, `ROADMAP.md`, `VERSIONING.md`, `docs/BETA-RELEASE.md` and
>   `docs/RELEASE-HOLD.md` all claimed a stable published on a day no tag
>   existed;
> - twelve entries sat in `[Unreleased]` belonging to a release already written,
>   and `scripts/check-changelog.js` rightly refused to let them be filed into a
>   section a later PR had not written.
>
> None of that is visible on the day of the cut. It appears only when the tag is
> late, which is exactly when nobody is looking for it. If the tag has to wait,
> expect to redo step 1 against what `main` has become, and re-date the section
> to the day it actually ships.

0. Fold the pull requests' entries in: `npm run changelog:fold`. It moves every
   `changelog.d/*.md` fragment to the top of `[Unreleased]`, newest first, and
   deletes the files. `cut-release.yml` and `mac/release-local.sh` refuse to
   tag or release while a fragment is still waiting.
1. Move notes from `CHANGELOG.md` `[Unreleased]` into `## [X.Y.Z]`.
2. Run the appropriate `npm run version:*` command.
3. Commit: `chore: release vX.Y.Z`
4. Merge to `main` if needed.
   One exception, for an urgent fix to the version that is out while `main` holds work that is not ready:
   a branch `release/X.Y.Z` (the Mac: `release/mac-X.Y.Z-beta.N`) cut from the published release's own commit,
   with CI green for a push of exactly that commit. `scripts/check-release-branch.js` says whether it may be
   released, and then the tag is made only by the `Cut release tag` workflow, never by hand.
5. Tag the merge commit on `main`, then push the tag **to the repository where
   release CI runs — `KhaytApp/Khayt`**:

   ```bash
   git tag -a vX.Y.Z <merge-commit> -m "vX.Y.Z"
   git push <remote> vX.Y.Z      # the remote pointing at KhaytApp/Khayt
   ```

   Check first with `git remote -v`. In a direct clone that is `origin`; if you
   work from a fork it is usually `upstream`, and pushing the tag to the fork
   builds nothing at all.
6. CI **Build & Release** builds installers from the tag (`on: push: tags: v*`).

7. Verify the published build. **All three platforms are launched for you**:
   `build-linux` runs `scripts/verify-release.mjs` against the AppImage it just
   built, under xvfb; `build-windows` INSTALLS the Setup exe it just built
   (silently, into a scratch folder) and launches what it installed; and
   `build-mac` extracts the notarized zip with `ditto` and launches it. `publish`
   waits on all three, and `submit-store` on the Windows one — so a build that
   does not open, or an installer that does not install, stays a draft. Read
   the steps' logs before announcing.
   It exists because `v3.8.0` shipped with no launch check at all: the script
   was macOS-only, asked for `Khayt-<version>-arm64-mac.zip`, and a cut with
   `BUILD_MAC` unset has no such asset (404).

   `npm run verify:release <tag>` checks the published build for the platform
   it runs on — the arm64 .app on a Mac, the AppImage on Linux, the installed
   Setup exe on Windows. Windows signing is still unchecked: that build is
   unsigned today (see `WIN_CSC_LINK`).

   The manifests are what `electron-updater` actually reads. Worth checking by
   hand:

   ```bash
   # every file latest.yml / latest-linux.yml names must exist, and its
   # sha512 and size must match, or an update is refused on the client
   curl -sL .../v<X.Y.Z>/latest.yml
   openssl dgst -sha512 -binary <asset> | openssl base64 -A
   ```

   For `v3.8.0` all three (Setup .exe, AppImage, .deb) matched.

> **The workflow that runs is the one in the commit you tag**, not the one on
> `main`. Tagging an older commit runs that commit's `.github/workflows/release.yml`
> — and if the tag pattern it needs was added later, nothing runs at all, with no
> error anywhere. Tag the tip, or a commit you have checked contains the workflow
> you expect.

## Pre-release tags

Use `npm run version:beta` then tag the resulting version (e.g. `v3.6.0-beta.1`). CI treats `-beta`, `-rc` and `-alpha` as GitHub pre-releases. Stable installs must not auto-update to pre-releases — see `lib/updater.js`.

**`version:beta` only advances a `beta.N`.** Its matcher is `/^beta\.(\d+)$/`, so
on any other prerelease it falls through to the "start a new line" branch and
rolls the **minor**: from `3.6.0-rc.2` it produces `3.7.0-beta.1`, not
`3.6.0-rc.3`. Cutting the next `rc` — or any prerelease that is not a `beta` —
is therefore an explicit `set`:

```bash
node scripts/bump-version.js set 3.6.0-rc.3
```

The same applies in the other direction when promoting: `npm run version:minor`
increments unconditionally and turns `3.6.0-rc.3` into `3.7.0`, so a promotion to
stable is `set 3.6.0` as well.

## Bed Ready

Bed Ready is a separate flavor built from this same repo (`KHAYT_FLAVOR=bedready`,
see `lib/flavor.js`). Its versioning is **independent of Khayt's** in every way
that matters:

| | Khayt | Bed Ready |
|---|---|---|
| version line | `3.x` | `1.x` |
| where the number lives | `package.json` | the **workflow input**, via `BEDREADY_VERSION` |
| how it is released | push a `vX.Y.Z` tag | **run the workflow**, no tag here |
| tag | `vX.Y.Z` in `KhaytApp/Khayt` | `bedready-vX.Y.Z`, created in `KhaytApp/bedready` |
| downloads | `KhaytApp/Khayt` releases | **`KhaytApp/bedready`** releases |

**There is no `npm run version:*` step.** `scripts/build-bedready.mjs` swaps the
version into `package.json` only for the duration of the build and restores the
source byte-identically; nothing is committed. So a release is just a run:

```
Actions -> "Build & Release" -> Run workflow
  Use workflow from: main (or the commit's branch)
  Bed Ready version:  1.0.1                # no "v", no "bedready-" prefix
```

or from the terminal:

```bash
gh workflow run "Build & Release" --repo KhaytApp/Khayt \
  -f bedready_version=1.0.1
```

The version you type **is** the version, and the release tag
`bedready-v1.0.1` is created in `KhaytApp/bedready` by the workflow.

**Then verify it, on a Mac:**

```bash
node scripts/verify-release.mjs bedready-v1.2.0
```

It downloads the published arm64 build, launches it and checks that it comes up
as Bed Ready. That is not the same question CI answers: CI proves the SOURCE is
good, and this proves the PACKAGING is — including the `flavor` marker, which
exists only in build output and which `test:e2e:bedready` cannot see, because
that test sets `KHAYT_FLAVOR=bedready` and so never uses the marker at all.
Without the marker the app opens no window (a Bed Ready bundle has no
`renderer/index.html` to fall back to) and the only symptom is a launch timeout.

The same command verifies Khayt, with a `vX.Y.Z` tag.

**Do not tag `bedready-v*` in `KhaytApp/Khayt`.** It no longer triggers anything,
and it actively breaks Khayt's updater: electron-updater picks a release by walking
that repo's `releases.atom`, and the feed lists **tags**, whether or not a release
exists for them. A `bedready-v*` tag sitting there shows up in Khayt's own update
feed; whenever it is the newest entry, a Khayt user with beta updates on resolves
it and then asks for
`/KhaytApp/Khayt/releases/download/bedready-v1.0.0/latest-mac.yml`, which is a 404
because that release is in the other repo. Their update check just fails. That is
why the trigger moved.

Two things that are easy to get wrong:

- **The two lanes are told apart by the EVENT, not the tag name.** A tag push runs
  Khayt's five jobs; a workflow dispatch runs Bed Ready's five. Neither can be
  triggered by the other, and a dispatch no longer needs `startsWith` guards on a
  ref name that would be a branch.
- **Publishing needs the `BEDREADY_RELEASE_TOKEN` secret** — a PAT with
  `contents:write` on `KhaytApp/bedready`. The automatic `GITHUB_TOKEN` is scoped
  to one repo and cannot create a release in another. Without it the lane stops
  on its first step and says so.

Bed Ready releases are marked pre-release for `-beta`/`-rc`/`-alpha` exactly as
Khayt's are.

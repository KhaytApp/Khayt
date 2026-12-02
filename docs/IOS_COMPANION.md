# Khayt for iPhone

The native iPhone app. The computer (the native Mac app, or the Electron desktop)
remains the **book of record**: `khayt-store.json` lives there, and that is the copy
a shop backs up and bills from. The phone is not a live view of it.

**Full parity, not a companion (decided Dec 1 2026).** The iPhone gets the same
features as the Mac and the desktop, each in a phone-sized form, using the same
shared rules (`lib/` through `KhaytCore`) and writing the same records. A feature
the phone lacks is a gap to close, not a design choice; "Not on the phone yet" below
lists them. The file keeps its old name so links to it keep working.

**Minimum iOS: 27** (since Oct 2026). Nothing below iOS 27 is supported, so
no `#available` checks for older versions. CI builds and tests on GitHub's
`xcode-27` image (Xcode 27.0, iPhone 18 Pro on iOS 27.0); `macos-latest` has
only Xcode 26.

## How it actually works now

Three things changed the shape of this app, and anything written before them is
misleading:

1. **The phone runs the shop's own business logic.** `mac/KhaytCore` builds for
   iOS and the companion links it, so the tax engine, pricing and money rules are
   the same code the Mac computes with — running in JavaScriptCore on the phone,
   with nothing bundled and no second implementation. See the `KhaytCore` section
   of [CLAUDE.md](../CLAUDE.md).

2. **The phone keeps a working set of the shop's records.** Not the whole book:
   `printLog` is about half of a real store and `printFiles` another quarter, all
   of it history no companion screen has ever shown. What travels is
   `BookScope.workingSet` — the settings, every *unfinished* order whatever its
   age, the newest 200 finished ones, the clients, spools, machines and
   waiting list, and — for the calculator and the receipt scanner — the presets,
   consumables, suppliers and the newest 1,000 expenses. The phone reads from that, so the screens work with the Mac
   switched off.

   It is **partial, and it knows it.** A scope file beside the book records which
   collections are complete and which are windowed, so a screen can say "200 of
   3,140" rather than reporting a three-year-old shop as having done 200. A phone
   that does not know what it is missing answers "no" to "may I total this".

3. **The phone finds the Mac by itself.** The Mac advertises `_khayt._tcp` under
   the shop's own name, so pairing is a list to tap rather than an IP to type.
   Typing an address by hand is still there, demoted, because an older Electron
   desktop does not advertise and some networks block Bonjour.

**The two computers serve almost the same routes, not quite.** Both serve the
REST surface (orders, inventory, clients, waiting list, waste, machines, quote,
expense), pairing and signed requests, live printers, the library and job photos.
The printer controls (pause, resume, stop, trays), time-lapses and the list of
paired phones are the Mac's only. Only the **native Mac** serves the book itself (`GET /api/store`,
`/api/store/settings`, `POST /api/store/deltas`), so a phone that keeps the book
and writes into it works against a Mac. Paired to the Electron desktop, those
features say "Needs the Khayt Mac app" rather than fail. [LAN_API.md](./LAN_API.md)
marks which app serves what; do not assume a route exists on both.

## Feature set

| Area | What the phone does |
|------|---------------------|
| **Pairing** | Pick the shop off the Wi-Fi (Bonjour `_khayt._tcp`), then the owner PIN once (the phone enrols a device key and signs from then on), or pair by code with a role (owner, manager, operator, viewer). A manual address is kept for networks that block Bonjour |
| **Home** | What needs you (late jobs, thin shelf, waiting people, quotes), this month's and this year's takings, money owed, End of Day |
| **Orders** | Board and list by stage, filters, history; the order page with its stage track, parts, money, photos, time-lapse, "Printing on", Printed outside Khayt; new order or quote; edit; record a payment; ship; WhatsApp update; proforma and invoice pages; the customer portal link |
| **Quotes** | Price a part from the library or a file (`/api/quote`), the calculator, approve or decline |
| **Machines** | Live status, pause / resume / stop, bed clear, the spool in each head, printer care, success rate, camera |
| **Inventory** | Spools with search and low-stock filter, add (label photo, barcode, NFC, manual), edit, delete, write an NFC tag, the shopping list, consumables |
| **Clients** | List and customer page with their jobs and what they owe |
| **Intake** | Walk-ins and the waiting list: take one into the queue (once), remind, dismiss |
| **Money** | Expenses with receipt scanning (ZATCA QR), suppliers, failed-print waste |
| **Library** | The shop's models with search, folders, filters, pricing; a picture cache kept for away from the shop |
| **Settings** | Connection, language (9), appearance, notifications, Internet use switch, app lock (Face ID / passcode), connectors, the shop's paired phones and slicer prices (owner, read-only) |
| **Floor mode** | A phone paired as operator or viewer: the floor's screens only, every write over the wire |
| **Away from the shop** | Khayt Cloud sign-in: the same book and live printer rows when the Mac is out of reach |
| **System** | Home Screen widget, Live Activities, Spotlight (jobs), Shortcuts (open a job, advance a job, filament left), notifications |

## Live Activities

`PrintActivities` starts one Live Activity per printing machine, from the live
readings the app already receives, and ends it with the outcome
`FinishDetector` would give. The rules are `PrintActivityPlan`, which is pure
and tested in `PrintActivityTests`.

- The state carries the print's END time, so `Text(timerInterval:)` counts down
  with the app closed and no update arriving.
- The type is `KhaytWidget/PrintActivity.swift`, compiled into both the app and
  the widget extension: the KhaytWidget folder is a member of the app target,
  with exceptions.
- Apple allows starting one only while the app is in the foreground. Starting
  and updating one with the app closed needs ActivityKit push from Khayt Cloud,
  which isn't built yet.
- A Live Activity lasts at most 8 hours, so a longer print's activity ends
  before the print does.

## LAN API

[LAN_API.md](./LAN_API.md) is the reference, and marks which app serves each route.
In short:

| What | Routes | Native Mac | Electron |
|------|--------|:---:|:---:|
| The book, as a working set, and writing into it | `GET /api/store`, `GET /api/store/settings`, `POST /api/store/deltas` | ✅ | — |
| Discovery | `_khayt._tcp` (Bonjour; the Mac adds a TXT `store` flag) | ✅ | ✅ |
| Status, queue, identity | `GET /api/status`, `GET /api/queue`, `GET /api/identity` | ✅ | ✅ |
| Pairing and signed requests | `POST /api/devices`, pair by code | ✅ | ✅ |
| REST records | `/api/orders`, `/api/inventory`, `/api/clients`, `/api/waiting-list`, `/api/waste`, `/api/machines`, `POST /api/expense`, `POST /api/quote` | ✅ | ✅ |
| Live printers, bed clear | `GET /api/machines/live`, `POST /api/printer/{id}/bed-clear` | ✅ | ✅ |
| Printer controls | `POST /api/printer/{id}/{pause,resume,stop}`, `GET`/`POST …/trays` | ✅ | — |
| Library | `GET /api/library`, thumbnails, `POST /api/library/{id}/estimate` | ✅ | ✅ |
| A job's photos and prints | `POST /api/orders/{id}/photos`, `/printed-outside`, `GET /api/machines/{id}/history` | ✅ | ✅ |
| A job's time-lapse | `GET /api/orders/{id}/timelapse`, `POST …/timelapse/keep` | ✅ | — |
| The shop's paired phones | `GET /api/devices`, `GET /api/devices/connectors` | ✅ | — |

A create sent over the wire carries an `Idempotency-Key` (one per form), so Save
again after a timeout is replayed, not created twice.

## NFC write

After reading a filament tag, scanning a label, or reviewing spool details, use **Write to NFC tag** to encode data onto a blank writable NTAG sticker.

| Standard | MIME type | Printers / firmware |
|----------|-----------|---------------------|
| **OpenSpool** | `application/json` | Snapmaker U1 **extended firmware** (community), Bambu via OpenSpool reader |
| **OpenTag3D** | `application/opentag3d` | Bambu Lab, Creality, generic |
| **OpenPrintTag** | `application/vnd.openprinttag` | Prusa MK4 / XL / MINI |

Encoding mirrors desktop `renderer/inventory.js` parsers (`NFCParser` / `NFCEncoder`). Requires a physical iPhone with NFC and paid Apple Developer entitlements (`NDEF` + `TAG`).

### Who can use NFC write?

Any individual with an **iPhone + blank NTAG tags** can write tags from the app. Whether the **printer recognizes** the tag depends on firmware:

| Setup | NFC write from Khayt | Printer reads tag |
|-------|----------------------|-------------------|
| **Bambu / Creality / generic** | Yes — pick **OpenTag3D** | If printer/firmware supports OpenTag3D |
| **Prusa** | Yes — pick **OpenPrintTag** | Prusa with OpenPrintTag support |
| **Snapmaker U1 stock firmware** | Tags can be written, but printer **won’t** read them | Official Snapmaker Mifare Classic tags only |
| **Snapmaker U1 extended firmware** | Yes — pick **OpenSpool** (NTAG215/216 recommended) | Yes, via [paxx12 extended firmware](https://snapmakeru1-extended-firmware.pages.dev/rfid_support) |

**Important:** Snapmaker U1 extended firmware is **not** issued by Snapmaker. It is **community/third-party** firmware (e.g. paxx12). Stock U1 firmware only reads proprietary Snapmaker tags. Installing extended firmware is optional and at your own risk.

## Not on the phone yet

Parity gaps, in the order they are being closed (plan approved Dec 1 2026). Each is
drawn in Figma (file `R9W19Jakt19nKs1yM5GEde`) and signed off before it is built.

1. Void an invoice and issue a credit note. There is no separate refund record: a credit note is the reversal.
2. Pay links (Khayt Cloud), payment plans, and Tabby/Tamara links (the keys stay on the Mac, so the Mac makes the link).
3. Reports: P&L, cash flow and forecast. The phone's book is cut to a window, so a period it cannot see whole says so.
4. Sending a sliced file to a printer (through the Mac, which holds the file and the printer's access code).
5. Milestone invoices, purchase orders and gift cards. Each needs its records allowed from a phone (`LanServer.phoneWritable`) and sent to it (`BookScope.workingSet`).
6. Portfolio and campaigns. A campaign is sent by the Mac, which holds the email and SMS keys.
7. Vault and MakerRun.

**Writes land on the phone first.** Advancing or assigning a job, raising an
order, booking in or correcting a spool, deleting a spool, triaging a walk-in,
marking a job shipped, logging waste and filing an expense without a receipt are
all written into the phone's book (`BookWriter`) and sent on: to the Mac with
`POST /api/store/deltas`, or through Khayt Cloud when the Mac is out of reach.
A deletion travels as a tombstone, which `StoreWriter.update` records for every
record a write removes. Still sent over the wire, so they need the Mac or desktop
in reach: a quote (a live question about today's prices) and an expense with a
receipt photo (the receipt is a file kept on the computer, `POST /api/expense`).

## iPhone Duo

Apple's foldable (on sale 23 Oct 2026): a 5.4" outer display (compact width)
and a 7.6" inner one (regular width and height). Everything here is from
developer.apple.com — the preparation guide, the "Prepare your app" and "Design
for iPhone Duo" tech talks and the iPhone Duo group-lab Q&A on the forums.

**Done (Oct 2026):**
- **Native `TabView` (`sidebarAdaptable`), not our own bar.** Only system tab
  bars move to the trailing edge of the outer display and become a sidebar on
  the inner one; Apple's Q&A says custom bars do not adapt. An iPhone tab bar
  holds five, so compact width shows Home, Orders, Inventory, Machines and
  Clients, and Settings opens from Home's gear. In regular width Settings is a
  sidebar-only tab (`TabLayoutTests`).
- **No screen or orientation APIs.** Nothing uses `UIScreen.main`,
  `UIDevice.orientation` or `userInterfaceIdiom`. The inner display ignores
  `UISupportedInterfaceOrientations`, so layout follows size classes only.

**Split views in regular width (Oct 2026).** Orders and Inventory use
`NavigationSplitView` when the horizontal size class is regular, and keep
their pushed page in compact. Home rearranges into two columns. Built with
Xcode 27.1 RC (`/Applications/Xcode-27.1.app`, beside the App Store 27.0) and
checked on the iPhone Duo simulator, folded and unfolded. Posture changes only
from Device Hub. When unfolded, `simctl io screenshot` needs
`--display=<inner UUID>` (`simctl io <dev> enumerate`).

**Still to do:**
- Shipping builds from Xcode 27.1. The App Store has only 27.0; the RC is accepted for submission.
- The partially folded pose.
- `ReservedRegion` for the hinge, and whether `defaultAdaptableTabBarPlacement`
  opens the sidebar on the inner display. Its published doc says iPadOS only.
- Duo screenshots, which App Store Connect requires from April 2027.

## UI redesign

Copy the prompt in [IOS_UI_REDESIGN_PROMPT.md](./IOS_UI_REDESIGN_PROMPT.md) into a design AI.

## Repo layout

```
ios/KhaytCompanion/          SwiftUI app
ios/KhaytWidget/             Widget extension source (target bundled in project)
ios/KhaytCompanion.xcodeproj
docs/LAN_API.md
```

## Security

- Owner PIN in iOS Keychain  
- HTTP on trusted LAN only  
- App Group `group.com.khaytapp.companion` for widget snapshot

### The app lock: what it does and does not protect against

The lock when Khayt opens (Settings › Security) uses the iPhone's own Face ID
or passcode (`LocalAuthentication`). It protects the shop's book from someone
holding the phone **while it is unlocked**, who does not know its passcode.
By design (security review LOW-1, Nov 26 2026), it does **not** protect
against:

- **Someone who knows the iPhone's passcode.** "Use passcode" accepts it
  (`.deviceOwnerAuthentication`), as the iPhone's own apps do.
- **An iPhone with no passcode.** Nothing can be checked, so Khayt does not
  lock (it fails open rather than lock with no way in), and Settings says so.
- **A face added to Face ID later.** The enrolled set is not pinned
  (`evaluatedPolicyDomainState`): adding a face needs the passcode anyway.

Turning the lock off, or giving it longer in the background, asks Face ID or
the passcode first. A shorter time asks nothing.

**Open (security LOW-3).** The book's `network` block (`/api/store`,
`/api/store/settings`) arrives over the shop's http without a reply MAC, and
`PhoneOutbound.effective` believes it. Someone able to tamper with the shop
Wi-Fi could make a book-holding phone read the switch as off; the phone then
talks only to the shop's own cloud. The fix needs the Mac and the desktop to
sign those answers (`x-khayt-reply-mac`, as `/api/devices/self`), so it is
not an iPhone-only change.

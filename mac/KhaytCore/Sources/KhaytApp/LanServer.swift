import CryptoKit
import KhaytWidgetData
import Foundation
import Network
import SystemConfiguration
import KhaytCore

/// The phone's way in: a small HTTP server on the shop's own network.
///
/// ── WHAT THIS IS, AND IS NOT ──────────────────────────────────────────────
///
/// The Windows and Linux app runs `lib/lan-server.js` — 3,200 lines of Node
/// HTTP that serve a phone the live queue, take a customer's print request,
/// show a quote to approve, feed a calendar and answer webhooks. None of that
/// can run here: it wants `node:http`, `node:fs` and `node:crypto` at module
/// scope. What CAN run here is everything that is a rule rather than
/// plumbing, and that has been lifted out as it is needed: the lockout in
/// front of the PIN (`lib/lan-auth.js`) and what the phone is shown
/// (`lib/lan-pages.js`). This file is the plumbing — a listener, an HTTP/1.1
/// parser wide enough for what phones send, the gate, and a route table —
/// and it serves the SAME BYTES the Node server serves, from the same
/// modules, which `LanServerTests` holds it to.
///
/// What is served here now: the live queue page, the status and queue APIs,
/// the store and its deltas, the three files that make the queue installable
/// on a phone's home screen, the customer intake form and its estimate, the
/// quote page and its approval, the order's own tracking page and survey, and
/// `/calendar.ics`, and the other app's `/status/<id>` address for that same
/// tracking page, the signed Salla and Zid order webhooks, and the SMSA, Aramex
/// and Saudi Post status webhooks. It arrived one slice at a time; the last
/// slice (Nov 2026) is the REST API — `/api/orders`, `/api/clients`,
/// `/api/inventory`, `/api/waste`, `/api/waiting-list`, `/api/machines` — and
/// the printer webhook, behind the PIN or a scoped API token
/// (`LanServer+Rest`). The public tunnel is not here.
///
/// That list is not decoration: `OnlinePaneTruthTests` reads this route table
/// and fails the build if the Online settings pane sends a shop to the other
/// app for something answered here. The pane said exactly that about three of
/// them for three releases after they landed.
///
/// ── THE GATE ──────────────────────────────────────────────────────────────
///
/// Owner data (names of customers and jobs) is behind the shop's PIN, sent
/// as `x-khayt-pin` — the header only, on every API route, read or write: a
/// PIN in an address lands in logs, history and every proxy on the way, and
/// the phone has always sent the header. The one place `?pin=` is still read
/// is the queue page's old bookmark, which trades it once for a session
/// cookie. A PIN shorter than `minimumPin` opens nothing (see `pinGate`).
/// Ten wrong PINs from one address (or one IPv6 /64 — see
/// `pinThrottleKey`) lock it out
/// for a minute, and fifty from everyone together lock the PIN for a minute
/// that doubles each time it trips again (`pinGate`) — the rule is `lan-auth`'s, run in JavaScriptCore, so the two
/// apps cannot come to disagree about what a lockout is. The comparison is
/// constant-time and in Swift: a primitive, not a rule (see lan-auth.js).
/// Every response carries the same four security headers, JSON included,
/// set once before any route runs — the shape the Node server arrived at
/// after finding a route that had forgotten them.
@MainActor
final class LanServer {

    /// Where the listener binds. A test binds loopback on an ephemeral port;
    /// a shop binds every interface so a phone on the Wi‑Fi can reach it.
    enum Bind: Sendable { case loopback, lan }

    /// What the server needs from the shop, as closures so a test can hand it
    /// a fixture book and a fixed clock.
    struct Host {
        /// The book, as `lan-pages` reads it: printLog, waitingList, settings, machines.
        var store: @MainActor () -> [String: JSONValue]
        /// The owner PIN, opened. Empty means "not configured": owner routes refuse.
        var pin: String
        var engine: KhaytEngine
        /// The wall clock, for the page's "Updated 09:16", sessions and dates.
        var now: () -> Date = { Date() }
        /// Seconds on a clock that only goes forward, for the wrong-PIN
        /// lockouts and the whole-server throttle — the pairing window's clock
        /// (`LanPairingWindow.monotonic`). On the wall clock, setting the Mac's
        /// date forward a minute lifted every lockout, and setting it back
        /// held a shut address shut. Injectable so a test can move it.
        var lockoutClock: () -> TimeInterval = LanPairingWindow.monotonic
        /// The time as the page prints it. Injectable so a test can render the
        /// same page twice and compare.
        var nowText: () -> String = { LanServer.clockText(Date()) }
        /// A PWA icon by file name, or nil.
        var icon: (String) -> Data? = { LanServer.bundledIcon($0) }
        /// How long a connection may say nothing before it is let go. Fifteen
        /// seconds is far longer than a phone on the same network needs and far
        /// shorter than "never" — see `readTimeout` on the server. Settable so a
        /// test can shorten it for ITS OWN server rather than for every server
        /// running at the same time.
        var readTimeout: TimeInterval = 15
        /// How long a kept-alive connection waits for its next request
        /// (`LanServer.keepAliveIdle`). Settable for the same reason: a test
        /// that builds a full house of idle connections on a slow runner had
        /// its first ones let go before its last one was open.
        var keepAliveIdle: TimeInterval = LanServer.keepAliveIdle
        /// The phones enrolled to sign their requests instead of sending the
        /// PIN. The app hands over the Keychain's; a test gets its own.
        var devices: LanDevices = .inMemory()
        /// The window the owner opens for a new phone (`LanPairingWindow`).
        /// Nil — a test that never asked for one — is a window never opened:
        /// enrolment is refused `pairing-closed`.
        var pairing: LanPairingWindow? = nil
        /// The window the owner opens for a slicer plugin
        /// (`LanConnectorPairing`). Nil: never opened, `pairing-closed`.
        var connectorPairing: LanConnectorPairing? = nil
        /// The window a PHONE may ask to pair by code in (the same state
        /// machine, the phone's prefixes). Nil: the route is a 404.
        var phonePairing: LanConnectorPairing? = nil
        /// "Show prices in OrcaSlicer" (Connected apps ▸ Slicers), off by
        /// default. Off, every connector is answered `{"prices":"off"}`
        /// whatever its grant. A test that never sets it has prices off.
        var connectorPrices: @MainActor () -> Bool = { false }
        /// What `lib/connector-price.js` prices a slice with: the shop's
        /// settings, shelf, printer presets and overhead per print hour. Nil:
        /// no price is answered (`off`).
        var slicePriceContext: (@MainActor () -> JSONValue)? = nil
        /// This Mac's identity key (`LanIdentity`), asked for when a route
        /// needs it. A test hands its own, so parallel tests never share one.
        var identity: @Sendable () -> Curve25519.Signing.PrivateKey? = { LanIdentity.key() }
        /// The shop's library for the phone (`Shop+PhoneLibrary`): a page of
        /// it, a model's picture, a model's price. Unset, the routes are not
        /// here at all, and the phone reads the 404 as "this Mac predates it".
        var library: (@MainActor (_ q: String, _ folder: String, _ offset: Int, _ limit: Int,
                                  _ filter: Shop.PhoneLibraryFilter) async -> JSONValue)? = nil
        var libraryThumb: (@MainActor (_ id: String) async -> (Data, String)?)? = nil
        var libraryEstimate: (@MainActor (_ id: String, _ plate: Int?, _ qty: Int) async -> (Int, String))? = nil
        /// The calendar subscription token (`settings.lanApi.calendarToken`),
        /// opened. Empty means the feed opens to nobody — never to the owner PIN.
        var calendarToken: String = ""
        /// The legacy intake token (`settings.lanApi.intakeToken`), opened.
        /// Empty means the header route is closed; the cookie route is open.
        var intakeToken: String = ""
        /// Write one intake entry into the book's `waitingList`. Throws when
        /// the book cannot be written, which the customer is told is OUR
        /// failure, not theirs.
        var record: (JSONValue) async throws -> Void = { _ in throw CocoaError(.fileWriteUnknown) }
        /// A phone sent the owner PIN on a request (item 67): its address and
        /// the app build its User-Agent named, for the owner's list.
        var pinPhoneSeen: (@MainActor (_ address: String, _ build: String?) -> Void)? = nil
        /// The date phones on the PIN must pair by number by, as the Shop
        /// stamped it at start (#3106 review 3): never a live book read, so a
        /// settings save or a sync between starts cannot move it.
        var pinPhonesUntil: String? = nil
        /// A signed request was answered from this address: a phone there has
        /// paired by number, and leaves the list.
        var signedPhoneSeen: (@MainActor (_ address: String) -> Void)? = nil
        /// The id an entry is minted with — the Node server's `uniqueLanId`.
        var mintId: () -> String = { LanServer.uniqueId("intake") }
        /// Random bytes for a session token, hex. Injectable for a test.
        var token: () -> String = { LanServer.randomToken() }
        /// Apply a customer's approval to the book, inside the write. Returns
        /// the approved record, or nil when the rule refused on the book as it
        /// is NOW (it moved underneath the phone). Throws when the book cannot
        /// be written, and `QuotePriceMoved` when the job asks for more than
        /// the last argument, the price and currency the page showed.
        var approve: (String, String, JSONValue?) async throws -> JSONValue? = { _, _, _ in throw CocoaError(.fileWriteUnknown) }
        /// Fold a paired phone's changes into the shop's book, inside the write.
        ///
        /// `nil` — the DEFAULT — means this Mac does not take changes from a
        /// phone, and the route says so plainly. Every other write closure here
        /// defaults to throwing, which is right for a capability the app always
        /// has and a test may stub. This one is different: taking a phone's
        /// edits is a decision about a shop's book, and it should be switched on
        /// by the app deliberately rather than be on by construction and fail
        /// with a file error when nobody wired it.
        var fold: ((_ payload: [String: JSONValue]) async throws -> KhaytEngine.Folded)? = nil
        /// Write a customer's survey onto the order that holds `token`, inside
        /// the write. Returns false when no order holds it any more (spent by
        /// a concurrent submit, or never issued). Throws when the book cannot
        /// be written.
        var survey: (_ token: String, _ rating: Double, _ comment: String?, _ nowIso: String) async throws -> Bool
            = { _, _, _, _ in throw CocoaError(.fileWriteUnknown) }
        /// Measure an uploaded mesh. The bytes are written to a scratch file,
        /// read, and deleted — Khayt does not keep a stranger's model on the
        /// shop's disk, which keeps retention and consent simple.
        var measure: @Sendable (Data, String) throws -> JSONValue? = { data, ext in
            try LanServer.measureUpload(data, ext: ext)
        }
        /// The listener went down AFTER it was up, and could not be brought
        /// back. The shop is told through this — the Online pane shows it —
        /// because a server that believes it is running while nothing listens
        /// is the one failure a shop cannot see.
        var failed: @MainActor (String) -> Void = { _ in }
        /// Slice a CLEARED upload with the shop's own slicer and take the
        /// slicer's own figures. Nil when the shop has not turned this on, has
        /// no slicer, or the slice produced nothing usable — in every case the
        /// caller falls back to measuring the shape, which is what it did
        /// before this existed.
        var sliceUpload: (Data, String) async -> JSONValue? = { _, _ in nil }
        /// The storefront webhook secrets, opened, by platform (`salla`,
        /// `zid`) — `settings.lanApi.sallaWebhookSecret` and
        /// `zidWebhookSecret`. A platform with none is refused outright, as the
        /// Node server refuses it: an unsigned order is anyone on the network
        /// writing into the shop's queue.
        var storefrontSecrets: [String: String] = [:]
        /// Record a signed storefront order, INSIDE the write. Returns the row
        /// written, or nil when the book already held it (a retry that lost the
        /// race to its own first delivery). Throws when the book cannot be
        /// written.
        var storefrontOrder: (_ source: String, _ payload: JSONValue) async throws -> JSONValue?
            = { _, _ in throw CocoaError(.fileWriteUnknown) }
        /// The carriers' webhook secrets, opened, by carrier id —
        /// `settings.shipping.<id>.webhookSecret`. None configured is 403.
        var carrierSecrets: [String: String] = [:]
        /// Where the webhook signatures already accepted are remembered, so a
        /// replay is refused across a restart. Nil keeps them in memory only
        /// (tests). This Mac's own file beside the book, never in the book:
        /// what one machine has received is not something to sync.
        var replayFile: URL?
        /// Where a money write's `Idempotency-Key` answers are kept, so a
        /// phone's retry after a Mac restart still replays (LanServer+
        /// Idempotency). This Mac's own file beside the book; nil (tests)
        /// keeps them in memory only.
        var idempotencyFile: URL?
        /// What a customer's upload is priced from — `Shop.pricingBook`:
        /// settings, presets, the shelf and the log. Separate from `store`,
        /// which is the phone's book and has no presets or shelf in it.
        var pricing: @MainActor () -> [String: JSONValue] = { [:] }
        /// Every machine with its latest printer reading — `/api/machines/live`.
        /// From memory, never a poll: the phone asks every few seconds.
        var machinesLive: @MainActor () -> [JSONValue] = { [] }
        /// Pause, resume or stop a print for a paired phone —
        /// `Shop.phonePrinterCommand`. Unset, the route is not here and the
        /// phone reads the 404 as "this Mac predates it".
        var printerCommand: (@MainActor (_ machineId: String, _ verb: PrinterVerb) async -> (Int, String))? = nil
        /// "Bed is clear" / "Taken off" from a paired phone
        /// (`Shop.phoneBedClear`): the same stamp the Mac's own button writes.
        /// Unset, the route is not here and the phone reads the 404 as "this
        /// Mac predates it".
        var bedClear: (@MainActor (_ machineId: String) async -> (Int, String))? = nil
        /// Send to printer from a paired phone (`Shop+PhonePrinterSend`): the
        /// files a job could send, the send, and how it went. Unset, the routes
        /// are not here, `/api/devices/self` does not say `printer-send`, and
        /// the phone hides the button.
        var printerFiles: (@MainActor (_ machineId: String, _ jobId: String?) async -> (Int, String))? = nil
        /// `who`: `device:<id>`, the signed device asking; a send is answered only to it.
        var printerSend: (@MainActor (_ machineId: String, _ body: JSONValue?, _ who: String) async -> (Int, String))? = nil
        var printerSendStatus: (@MainActor (_ sendId: String, _ who: String) async -> (Int, String))? = nil
        /// A paired phone keeping a printer's camera awake for 90 s
        /// (`Shop.phoneCameraAwake`). Unset, the route is not here and the
        /// phone reads the 404 as "this Mac predates it".
        var cameraAwake: (@MainActor (_ machineId: String) async -> (Int, String))? = nil
        /// Fail QC from a paired phone (`Shop.phoneQcFail`): the desktop's
        /// `lib/lan-rest.js orderQcFail` on this Mac. Unset, the route is not
        /// here and `can` does not say "qc-fail".
        var qcFail: (@MainActor (_ orderId: String, _ body: Data) async -> (Int, String))? = nil
        /// A printer's recent prints, as `lib/printed-outside.js prints` reads
        /// this Mac's two GETs (`Shop.outsideReads`). Nil: the phone's
        /// "Printed outside Khayt" routes are not served (page 29, frame 6).
        var printedOutsideReads: (@MainActor (_ machineId: String) async throws -> JSONValue)? = nil
        /// Whether a job has a time-lapse, and "Keep as proof": the Mac
        /// copies it from the printer into the job's files
        /// (`Shop.phoneTimelapse`, `Shop.phoneKeepTimelapse`). Unset, the
        /// routes are not here (404).
        var timelapse: (@MainActor (_ jobId: String) async -> (Int, String))? = nil
        var keepTimelapse: (@MainActor (_ jobId: String) async -> (Int, String))? = nil
        /// Another of a job, built here by the shop's rule (`Shop.phoneDuplicate`,
        /// `DuplicateJob`). Unset, the route is not here (404).
        var duplicate: (@MainActor (_ jobId: String, _ body: Data, _ viaToken: Bool) async -> (Int, String))? = nil
        /// The spool tags a printer's heads read, and saying which of the
        /// shop's spools is in a head (`Shop.phoneTrays`, `Shop.phoneLinkTray`).
        /// Unset, the routes are not here (404).
        var trays: (@MainActor (_ machineId: String) async -> (Int, String))? = nil
        var linkTray: (@MainActor (_ machineId: String, _ head: Int, _ body: Data) async -> (Int, String))? = nil
        /// An owner's phone turning the shop's "Make no internet calls" on or
        /// off (`Shop.phoneSetOutbound`). Unset, the route is not here (404)
        /// and `/api/devices/self` does not advertise it.
        var networkSwitch: (@MainActor (_ body: Data, _ deviceName: String) async -> (Int, String))? = nil
        /// A paired phone's photo of a job (`Shop.phoneAddJobPhoto`): the JPEG
        /// it sent, filed as the Mac's own Add Photo files one.
        var addJobPhoto: (@MainActor (_ jobId: String, _ data: Data) async -> (Int, String))? = nil
        /// A phone's expense, receipt and all (`Shop.phoneAddExpense`).
        var addExpense: (@MainActor (_ body: Data) async -> (Int, String))? = nil
        /// "Import once" (item 12): a phone hands the owner the edits it made
        /// before it lost `book:write` (`Shop.phoneImportRequest`), and reads
        /// the owner's decision back (`Shop.phoneImportDecision`). By the
        /// SIGNED device id: only the phone that sent a request reads it.
        var importRequest: (@MainActor (_ device: String, _ body: Data) async -> (Int, String))? = nil
        var importDecision: (@MainActor (_ device: String, _ id: String) async -> (Int, String))? = nil
        var importCleared: (@MainActor (_ device: String, _ id: String) async -> (Int, String))? = nil
        /// Put a carrier's event on the book, INSIDE the write. Returns the job
        /// it moved, or nil when the book as it is now had nothing to move.
        var carrierEvent: (_ event: JSONValue, _ at: String) async throws -> JSONValue?
            = { _, _ in throw CocoaError(.fileWriteUnknown) }
        /// The slicer upload's API key (`SlicerKey`), or nil while the shop
        /// has not switched "Accept files from slicers" on — and then the
        /// OctoPrint routes are not here at all (see `LanServer+SlicerUpload`).
        /// Asked per request, so the switch and Regenerate take effect at once.
        var slicerKey: @MainActor () -> String? = { nil }
        /// "Accept files from slicers" (`SlicerKey.accepting`): a paired
        /// plugin's routes answer only while it is on (`connectorsOn`). Off
        /// unless the app says otherwise.
        var slicersAccepting: @MainActor () -> Bool = { false }
        /// File one upload into the "From slicer" inbox: the G-code the server
        /// wrote to a scratch file, and the name the slicer gave it (already
        /// made safe). Throws when the inbox cannot take it.
        var slicerReceive: @MainActor (_ file: URL, _ name: String) async throws -> Void
            = { _, _ in throw CocoaError(.fileWriteUnknown) }
        /// File a paired slicer plugin's upload (`LanServer+Connector`), its
        /// hash already checked. Throws `SlicerInbox.Duplicate` / `Full`.
        var connectorReceive: @MainActor (_ file: URL, _ name: String, _ origin: SlicerOrigin) async throws -> SlicerUpload
            = { _, _, _ in throw CocoaError(.fileWriteUnknown) }
        /// Where a paired plugin's slice records are kept across a restart
        /// (`LanServer+Connector`): beside the inbox, never in the book. Nil
        /// keeps them in memory only.
        var sliceFolder: URL? = nil
        /// A slicer plugin announced a file whose bytes are already waiting in
        /// the inbox (`LanServer+Connector`): the shop is told, nothing is added.
        var slicerDuplicateSeen: @MainActor (_ name: String) -> Void = { _ in }
        /// What is waiting in the inbox now — for a plugin's dedupe and the
        /// inbox's state, never its contents.
        var slicerInbox: @MainActor () -> [SlicerUpload] = { [] }
        /// The most one slicer upload may be, multipart and all.
        var slicerMaxBytes: Int = LanServer.maxInflate
        /// Where an upload's body is streamed while it arrives.
        var slicerScratch: URL = FileManager.default.temporaryDirectory
        /// What the REST routes read (`LanServer+Rest`): the phone's book plus
        /// the clients and the shelf, which `/api/store` does not carry. Nil
        /// reads `store`.
        var restBook: (@MainActor () -> [String: JSONValue])? = nil
        /// Run a `lib/lan-rest.js` write INSIDE the book's write and say what
        /// it answered (`Shop.lanRestWrite`). Nil — the default — means this
        /// server takes no REST writes, and those routes are not here: taking
        /// changes from a script is the app's decision, as `fold` is.
        var restWrite: ((_ op: String, _ args: [JSONValue]) async throws -> KhaytEngine.LanRestOutcome)? = nil
        /// The printer webhook's token (`settings.lanApi.webhookToken`),
        /// opened. Empty means the webhook refuses everybody.
        var printerWebhookToken: String = ""
        /// Two random bytes, hex — the random half of a new record's id.
        var randomHex: () -> String = { LanServer.randomToken(bytes: 2) }
        /// `n` random bytes for a new job's tokens (`lib/order-new.js`
        /// `ctx.tokens`): its tracking link, its quote approval and its id tag.
        var randomBytes: (_ n: Int) -> [UInt8] = { n in (0..<n).map { _ in UInt8.random(in: 0...255) } }
    }

    struct Request {
        let method: String
        let path: String
        var query: [String: String]
        let headers: [String: String]   // lower-cased names
        let body: Data
        let remote: String
        /// The request-target exactly as on the request line, still
        /// percent-encoded: what a signed request signs (`LanDevices`).
        var target: String = ""
        /// A body streamed to disk instead of held in `body` — only a slicer
        /// upload (`LanServer+SlicerUpload`). Deleted once answered.
        var bodyFile: URL? = nil
        /// The connection may carry another request after this one: HTTP/1.1,
        /// the client did not say `Connection: close`, and nothing arrived past
        /// this request's own bytes (see `serve`). Set by `readRequest`.
        var persistent = false
        /// An API token was presented, verified, and holds the scope this
        /// route needs (`LanServer+Rest`). Set by the server, never the wire.
        var tokenScoped = false
        /// The verified token's own name (and id), for the audit actor when
        /// `tokenScoped`. Set by the server, never the wire.
        var tokenName: String? = nil
        /// A connector's file upload, judged and verified at its head
        /// (`LanServer+Connector`): the SHA-256 of the bytes actually spooled.
        /// Set by the server, never the wire.
        var spooledSha256: String? = nil
    }

    struct Response {
        var status: Int
        var headers: [String: String] = [:]
        var body: Data = Data()

        static func json(_ status: Int, _ body: String) -> Response {
            Response(status: status, headers: ["Content-Type": "application/json"], body: Data(body.utf8))
        }
        static func redirect(_ location: String) -> Response {
            Response(status: 302, headers: ["Location": location, "Cache-Control": "no-cache"])
        }
        /// JSON a customer's browser may read from any origin — the intake
        /// routes, which the Node server answers with `Access-Control-Allow-Origin: *`.
        static func open(_ status: Int, _ body: String) -> Response {
            Response(status: status,
                     headers: ["Content-Type": "application/json", "Access-Control-Allow-Origin": "*"],
                     body: Data(body.utf8))
        }
        static func html(_ status: Int, _ html: String, extra: [String: String] = [:]) -> Response {
            var headers = ["Content-Type": "text/html; charset=utf-8"]
            for (k, v) in extra { headers[k] = v }
            return Response(status: status, headers: headers, body: Data(html.utf8))
        }
    }

    let host: Host
    private var listener: NWListener?
    private(set) var port: UInt16 = 0
    private(set) var running = false
    /// Whether the running listener is advertising over Bonjour, and what it
    /// was started with — so a refused advert can be dropped and the same
    /// port listened on again without it.
    private var advertising = false
    private var startedWith: (port: UInt16, bind: Bind)?
    /// Failed PINs by address — the Node server's `failedAttempts` map.
    private var failures: [String: KhaytEngine.LanFailures] = [:]
    /// Intake form sessions by token — the Node server's `intakeSessions`.
    private var sessions: [String: (created: Date, ip: String)] = [:]
    /// Form opens and form submissions per address, each its own bucket.
    private var grants: [String: KhaytEngine.LanFailures] = [:]
    private var submits: [String: KhaytEngine.LanFailures] = [:]
    private var surveys: [String: KhaytEngine.LanFailures] = [:]
    private var estimates: [String: KhaytEngine.LanFailures] = [:]
    /// A device id, FROM ONE ADDRESS, whose signature failed on a large body
    /// after its head passed without one (LAN audit, Dec 6, item 5; review
    /// HIGH-1): the large-upload head checks only that the id is enrolled, so
    /// a sniffed id could send big bodies that fail only once read.
    ///
    /// Keyed by the id AND the full address (`headStrikeKey`), so a stranger
    /// forging the owner's id strikes only their own address, never the
    /// phone's. Counted only for a body over `maxBody`, which can reach the
    /// full check only through a passed head, never for a bare request that
    /// failed for want of headers. Cleared when that id from that address
    /// verifies in full. Two in ten minutes and that pair's large heads are
    /// answered 429 (`device-busy`). The phone does not retry it by itself:
    /// it shows the refusal and the person tries again. What matters is that
    /// it is never `device-auth`, which the phone reads as "pair again".
    var headStrikes: [String: (count: Int, since: Date)] = [:]
    nonisolated static let headStrikeLimit = 2
    /// A random key drawn once per launch, signed under when a webhook has no
    /// secret, so a refusal costs the same either way. Never accepted.
    nonisolated static let launchKey: String = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    nonisolated static func headStrikeKey(_ id: String, _ remote: String) -> String { id + "|" + remote }
    nonisolated static let headStrikeWindow: TimeInterval = 600
    /// Wrong slicer API keys, by visitor — their own bucket, so a slicer with
    /// a stale key cannot lock the owner's phone out of the PIN.
    var slicerFailures: [String: KhaytEngine.LanFailures] = [:]
    /// Slicer uploads being received right now (`maxSlicerUploads`) — the
    /// OctoPrint path and a paired plugin's files together.
    var slicerUploads = 0
    /// Slices paired plugins announced (`LanServer+Connector`), by slice id.
    /// In memory: a restart forgets them, and a plugin announces again.
    var connectorSlices: [String: ConnectorSlice] = [:] {
        didSet { if slicesLoaded { persistSlices(old: oldValue) } }
    }
    /// Whether `connectorSlices` has been read back from `Host.sliceFolder`.
    var slicesLoaded = false
    /// Each connector's recent requests, by bucket (`connectorRates`).
    var connectorHits: [String: [String: [TimeInterval]]] = [:]

    // ── ONE COUNTER UPDATE AT A TIME ──────────────────────────────────────
    //
    // Every counter here — wrong PINs, forms opened, estimates asked — is a
    // read, an `await` on the engine, and a write of what the engine said.
    // The main actor lets another request run at that `await`, so sixteen
    // requests sent together all read the SAME old count and each wrote back
    // "one more": sixteen guesses at the PIN for the price of one. The lock
    // makes the read-decide-write one step. Oct 2026 review.
    private var counting = false
    private var countWaiters: [CheckedContinuation<Void, Never>] = []
    func lockCounters() async {
        guard counting else { counting = true; return }
        await withCheckedContinuation { countWaiters.append($0) }
    }
    func unlockCounters() {
        if countWaiters.isEmpty { counting = false } else { countWaiters.removeFirst().resume() }
    }

    /// One step of a per-visitor rate limit, under the lock, keyed on the
    /// visitor's `throttleKey` (a stranger's IPv6 /64, not one of its billions
    /// of addresses; a device on the shop's own network by its own address). False when the visitor is over the limit; true when allowed
    /// or when the rule could not be run (as before).
    private func rateStep(_ map: ReferenceWritableKeyPath<LanServer, [String: KhaytEngine.LanFailures]>,
                          _ request: Request, now: Date, limit: Int) async -> Bool {
        await lockCounters()
        defer { unlockCounters() }
        let key = Self.throttleKey(request.remote)
        let step = try? await host.engine.lanIntakeRate(self[keyPath: map][key], now: now, limit: limit)
        if let step {
            self[keyPath: map][key] = step.rec
            sweep(&self[keyPath: map], now: now)
        }
        return step?.allowed != false
    }
    /// What was quoted, by reference — so a submitted form is attached to the
    /// figure THIS server produced and not to whatever the browser posts back.
    private var quoted: [String: (quote: JSONValue, at: Date, ip: String)] = [:]
    /// Failed webhook signatures, by address AND channel — the Node server's
    /// `${ip}:wh:${channel}` keys. Its own map, so a misconfigured storefront
    /// hammering a wrong secret cannot lock the owner out of the queue, and a
    /// guessed PIN cannot lock a storefront out of delivering.
    var webhookFailures: [String: KhaytEngine.LanFailures] = [:]
    /// Wrong API tokens, by visitor — the Node server's `${ip}:apitok`
    /// bucket: their own count, so a script with a revoked token cannot lock
    /// the owner's phone out of the PIN, nor a PIN guesser lock out a script.
    var tokenFailures: [String: KhaytEngine.LanFailures] = [:]
    /// Signatures accepted lately, oldest first, with when each stops counting.
    ///
    /// ── SEC-010: TEN MINUTES WAS THE WHOLE DEFENCE ────────────────────────
    ///
    /// Salla, Zid and the carriers sign the BODY and nothing else: no
    /// timestamp, no nonce, so a captured delivery stays validly signed for
    /// ever. This was the Node server's `isReplayedWebhook` LRU: 500 entries,
    /// ten minutes, in memory. So the same delivery was accepted again ten
    /// minutes later, after 500 newer ones, or after any restart of the app.
    /// The book limits the damage (an order is recorded once per platform id,
    /// and a carrier event never moves a parcel backwards), but it should not
    /// be the only thing standing there.
    ///
    /// Now thirty days and 10,000 entries, written to disk. The senders
    /// retry for hours, not weeks, so nothing genuine is refused; a stored
    /// entry is a SHA-256 of the signature, so the file holds nothing that
    /// could be replayed itself.
    private var seenSignatures: [(signature: String, until: Date)] = []
    private var seenLoaded = false
    nonisolated static let seenSignatureMax = 10_000
    nonisolated static let seenSignatureTTL: TimeInterval = 30 * 24 * 60 * 60
    /// Meshes being measured right now. Reading a 32 MB model is not free, and
    /// three at once is a shop's machine given over to strangers.
    private var measuring = 0
    nonisolated static let maxMeasuring = 3
    /// The owner's phone pricing from the library, counted apart: a model a
    /// drive keeps online is downloaded to be measured, and that must not take
    /// the slots a customer's intake estimate needs (alpha.84 review). One at
    /// a time — it is one person's phone.
    private var libraryMeasuring = 0
    nonisolated static let maxLibraryMeasuring = 1
    /// Where an upload is measured: dispatch's threads, never the cooperative
    /// pool — see `estimate`. Concurrent, and bounded by `maxMeasuring`.
    nonisolated static let measureQueue = DispatchQueue(label: "khayt.lan.measure", qos: .utility,
                                                        attributes: .concurrent)
    nonisolated static let maxUpload = 32 * 1024 * 1024
    /// Above this a model is measured but not walked for risk — the walk is
    /// the expensive half, and the shop can re-check it on a real printer.
    nonisolated static let maxRiskBytes = 8 * 1024 * 1024
    nonisolated static let quoteTTL: TimeInterval = 2 * 60 * 60
    static let maxFailureKeys = 5000
    static let maxBody = 1_048_576
    /// A body larger than `maxBody` is read only for the upload route, only up
    /// to `maxUpload`, and only this many at once. Before this the 1 MB cap
    /// was checked first for every route, so the 32 MB `maxUpload` the
    /// estimate route advertises could never be reached — a customer's 2 MB
    /// model was a 413. Capped in number because 64 connections each holding
    /// 32 MB is two gigabytes of a shop's memory handed to strangers.
    nonisolated static let maxLargeBodies = 3
    private var largeBodies = 0
    /// What an upload may inflate to, whatever its size: 250× a 32 MB upload
    /// is eight gigabytes of inflating for one request. A real model pack of
    /// that size is far under this.
    nonisolated static let maxInflate = 1 << 30

    nonisolated static let importRequestPath = "/api/store/import-request"

    /// `POST /api/store/import-request`, judged from the request line.
    nonisolated static func isImportRequest(method: String, target: String) -> Bool {
        guard method.uppercased() == "POST" else { return false }
        var path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        return path == importRequestPath
    }

    /// The request id of `GET /api/store/import-request/<id>`, or nil.
    nonisolated static func importDecisionId(_ path: String) -> String? {
        let prefix = importRequestPath + "/"
        guard path.hasPrefix(prefix) else { return nil }
        let id = String(path.dropFirst(prefix.count))
        return ImportRequests.plausibleId(id) ? id : nil
    }

    /// Paths a body over `maxBody` may be sent to — the estimate route under
    /// both of its names.
    nonisolated static func takesLargeBody(method: String, target: String) -> Bool {
        guard method.uppercased() == "POST" else { return false }
        var path = String(target.split(separator: "?", maxSplits: 1).first ?? "")
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        return path == "/api/intake/estimate" || path == "/v1/intake/estimate"
    }

    /// Why a request was not read: too big for its route, or every
    /// large-body slot is taken.
    enum ReadRefusal: Error {
        case tooLarge, busy, off
        /// Not let in, judged from the head: no session, no token, or the
        /// owner PIN's own answer (401 wrong, 429 locked out, 421 a name that
        /// is not this network's).
        case refused(Response)
    }

    /// Whether this connection holds one of the `maxLargeBodies` slots, or
    /// one of the slicer upload's.
    final class LargeBodySlot { var held = false; var slicer = false }

    /// How long a client may take to finish sending its request.
    ///
    /// ── A HAND-ROLLED LISTENER GETS NO DEFAULTS ───────────────────────────
    ///
    /// Node's http server applies `headersTimeout` and `requestTimeout` on its
    /// own, so the other app has always been covered by machinery it never had
    /// to ask for. `NWListener` gives nothing: a client that connected and said
    /// nothing, or sent a `Content-Length` and then no body, was waited on for
    /// ever — no answer, no close, the connection and its task held until the
    /// app quit.
    ///
    /// That is a shop's Wi-Fi, so anyone on it could hold as many as they
    /// liked. Fifteen seconds is far longer than a phone on the same network
    /// needs and far shorter than "never".
    ///
    /// ── AND IT BELONGS TO THE SERVER, NOT TO THE PROCESS ──────────────────
    ///
    /// It was a `static var` so a test could shorten it — fifteen real seconds
    /// per connection is a test people stop running. But Swift Testing runs a
    /// suite's tests IN PARALLEL, and three of them each set the static, ran,
    /// and put it back. One test's restore landed while another was still
    /// waiting on a connection, so that connection got the full fifteen
    /// seconds, outlived the probe's eight, and reported "held open" — a
    /// failure with nothing wrong in the server at all. It passed locally and
    /// failed on a slower runner, which is what a race looks like.
    ///
    /// Per-server, it is not shared and there is nothing to restore.
    var readTimeout: TimeInterval { host.readTimeout }

    init(host: Host) {
        self.host = host
        idempotency.file = host.idempotencyFile
        idempotency.load(now: host.now())
    }

    /// What a phone sees in the list.
    ///
    /// The shop's own name, because "Ward" is what somebody standing in Ward
    /// recognises and "Turki's MacBook Pro" — the Bonjour default — is what they
    /// have to guess at in a building with three Macs.
    ///
    /// It is broadcast in the clear to everything on the network, which is worth
    /// saying out loud and is not a new exposure: `/intake` already serves this
    /// shop's name to anyone on the LAN with no PIN at all, because it is the
    /// page customers are meant to open. A name that is already public cannot be
    /// leaked by publishing it again.
    ///
    /// Bonjour allows 63 bytes and the system de-duplicates collisions itself by
    /// appending a number, so neither is handled here. Empty falls back to the
    /// product name rather than to an empty entry in a list, which is
    /// unselectable and looks broken.
    nonisolated static func advertisedName(_ store: [String: JSONValue]) -> String {
        guard case .object(let settings)? = store["settings"],
              case .string(let name)? = settings["shopName"] else { return "Khayt" }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "Khayt" }
        // Truncated by BYTES, not characters: an Arabic shop name is two bytes a
        // letter, so a 40-character name is 80 bytes and the service silently
        // fails to register rather than appearing with a shortened label.
        var bytes = Array(trimmed.utf8)
        guard bytes.count > 63 else { return trimmed }
        bytes = Array(bytes.prefix(63))
        // Dropping whole bytes can split a character in half; walk back until
        // what is left is a string again.
        while !bytes.isEmpty, String(bytes: bytes, encoding: .utf8) == nil { bytes.removeLast() }
        return String(bytes: bytes, encoding: .utf8) ?? "Khayt"
    }

    // MARK: - Listening

    /// Start, and return the port actually bound (asked for 0, given one).
    func start(port wanted: UInt16, bind: Bind) async throws -> UInt16 {
        // A paired plugin's slice records, read back and swept at launch
        // (`LanServer+Connector`): expired and week-old ones go now.
        pruneSlices()
        return try await start(port: wanted, bind: bind, advertise: true)
    }

    private func start(port wanted: UInt16, bind: Bind, advertise: Bool) async throws -> UInt16 {
        stop()
        startedWith = (wanted, bind)
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let nwPort = NWEndpoint.Port(rawValue: wanted) ?? .any
        let listener: NWListener
        switch bind {
        case .loopback:
            params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: nwPort)
            listener = try NWListener(using: params)
        case .lan:
            listener = try NWListener(using: params, on: nwPort)
        }
        self.listener = listener

        // ── TELL THE NETWORK WE ARE HERE ──────────────────────────────────
        //
        // Pairing a phone means typing an IP address and a port off a Mac's
        // Settings screen, on a phone, into a wizard — a shop's worst five
        // minutes with this product, and the step that fails when somebody
        // reads a 1 as a 7 or the router hands the Mac a new address next week.
        // None of that is necessary: this is a Bonjour service, and a phone can
        // be shown a list of shops rather than an empty text field.
        //
        // ONLY ON `.lan`, and this is the whole reason the switch above is not
        // just about binding. A loopback server is reachable by nothing but this
        // Mac, so advertising it would put a shop on a phone's list that the
        // phone can never connect to — a setup step that looks like it is
        // working right up until it does not.
        advertising = false
        if case .lan = bind, advertise {
            advertising = true
            var txt = NWTXTRecord()
            // The LAN API this build speaks, so a much older phone can decline
            // rather than half-work.
            txt["v"] = "1"
            // Whether `GET /api/store` is here. It is the one thing a phone most
            // needs to know BEFORE it pairs, because it is the difference
            // between a companion that can work away from the desk and one that
            // empties the moment it loses the Mac — and only the native app
            // serves it, not the Electron desktop most shops still run.
            //
            // A property of the build, never of the moment, which is why it is
            // safe to broadcast. The PIN is deliberately NOT advertised: it can
            // change while the server is up, and a stale "no PIN needed" is a
            // phone confidently telling a shop the wrong thing. A 401 says it
            // accurately and costs one request.
            txt["store"] = "1"
            listener.service = NWListener.Service(name: Self.advertisedName(host.store()),
                                                 type: "_khayt._tcp",
                                                 txtRecord: txt)
        }

        let bound: UInt16 = try await withCheckedThrowingContinuation { cont in
            // The handler fires for every state for the listener's whole
            // life; the continuation may be resumed exactly once.
            let once = Once()
            listener.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    if once.first() { cont.resume(returning: listener.port?.rawValue ?? wanted) }
                case .failed(let error):
                    if once.first() { cont.resume(throwing: error) }
                    // AFTER READY IS STILL A FAILURE. The Bonjour advert is
                    // registered once the socket is up, and when it is refused
                    // the framework cancels the socket and reports `failed` —
                    // after this continuation already said "ready". Ignored,
                    // that left a server that believed it was running.
                    else { Task { @MainActor [weak self] in self?.failedAfterReady(error) } }
                case .cancelled:
                    if once.first() { cont.resume(throwing: CancellationError()) }
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in
                Task { @MainActor [weak self] in
                    guard let self else { connection.cancel(); return }
                    // A CAP ON CONNECTIONS, in all and per address: each one
                    // can hold a megabyte of body, and nothing stopped a
                    // visitor opening thousands. Sep 2026 scan.
                    let who = Self.throttleKey(Self.remote(of: connection))
                    // A connection only WAITING for its next request (keep-
                    // alive) gives way to one with a request: the oldest idle
                    // one from this address, else the oldest idle one at all,
                    // is closed and this one is served. Its count goes when
                    // its `serve` unwinds, a moment later.
                    switch Self.makeRoom(self.waiting, who: who, open: self.open, openByWho: self.openBy[who] ?? 0) {
                    case .free: break
                    case .refuse: connection.cancel(); return
                    case .close(let victim):
                        self.waiting[victim].connection.cancel()
                        self.waiting.remove(at: victim)
                    }
                    self.open += 1
                    self.openBy[who, default: 0] += 1
                    defer {
                        self.open -= 1
                        self.openBy[who, default: 1] -= 1
                        if self.openBy[who] == 0 { self.openBy.removeValue(forKey: who) }
                    }
                    await self.serve(connection)
                }
            }
            listener.start(queue: DispatchQueue(label: "khayt.lan.listener"))
        }
        port = bound
        running = true
        return bound
    }

    func stop() {
        listener?.cancel()
        listener = nil
        running = false
        port = 0
    }

    /// The listener failed after it was up. If it was advertising, the advert
    /// is the likely cause — a refused Bonjour registration takes the socket
    /// down with it — so listen again on the same port WITHOUT it: a phone can
    /// still connect by address, which beats a shop with no server at all.
    /// Otherwise, or if that fails too, say so.
    func failedAfterReady(_ error: Error) {
        running = false
        guard let was = startedWith else { host.failed(Self.plain(error)); return }
        if advertising {
            Task { @MainActor [weak self] in
                guard let self else { return }
                do { _ = try await self.start(port: was.port, bind: was.bind, advertise: false) }
                catch { self.host.failed(Self.plain(error)) }
            }
        } else {
            host.failed(Self.plain(error))
        }
    }

    /// The system's words for a failure, not Swift's description of its type —
    /// "Address already in use", never "POSIXErrorCode(rawValue: 48): …".
    nonisolated static func plain(_ error: Error) -> String {
        if let nw = error as? NWError, case .posix(let c) = nw {
            return String(cString: strerror(c.rawValue))
        }
        return error.localizedDescription
    }

    /// Whether the running listener is advertising — for the tests.
    var isAdvertising: Bool { advertising }

    // MARK: - One connection

    private func serve(_ connection: NWConnection) async {
        let queue = DispatchQueue(label: "khayt.lan.connection")
        connection.start(queue: queue)
        defer { connection.cancel() }
        let remote: String = {
            if case .hostPort(let h, _) = connection.endpoint { return "\(h)" }
            return "?"
        }()
        // ── THE READ IS BOUNDED, BY CANCELLING THE CONNECTION ─────────────
        //
        // A deadline that cancels the connection rather than a race between
        // two tasks, and the difference is the whole reason this works. A read
        // parks in a continuation waiting on `NWConnection.receive`, and
        // CANCELLING THAT TASK DOES NOT RESUME IT — only the connection's own
        // callback does. A task group would therefore wait for a child that can
        // never finish: a deadlock that holds the connection exactly as long as
        // having no timeout at all did. Measured, not reasoned about — the
        // first version of this fix was that deadlock and the stalled
        // connection was still open twenty seconds later.
        //
        // Cancelling the CONNECTION is what unblocks the read: the pending
        // receive fires with an error, `readRequest` throws, and this function
        // unwinds normally. The client sees the connection close, which is what
        // a read timeout looks like on the wire.
        //
        // ── AND IT TIMES THE CLIENT, NOT THE SERVER ───────────────────────
        //
        // The deadline was a `Task.sleep` on the main actor, started here and
        // running through every hop the read made back to it. On a busy main
        // actor the hops alone outlasted it, so a client that had sent its
        // whole request was reset (-1005) for the server's own slowness. The
        // deadline now lives in `gather`, on the connection's queue, and only
        // runs while the read is waiting for the client's bytes. Oct 2026.
        let slot = LargeBodySlot()
        defer { if slot.held { largeBodies -= 1 } }
        defer { if slot.slicer { slicerUploads -= 1 } }
        do {
            // ── ONE CONNECTION, SEVERAL REQUESTS (keep-alive) ─────────────
            //
            // Every reply said `Connection: close`, so a phone opening the
            // dashboard paid a new TCP handshake for each of its dozen
            // requests. Now an ordinary HTTP/1.1 request leaves the connection
            // open for the next, idle for at most `keepAliveIdle` and for at
            // most `keepAliveMax` requests. Uploads, large bodies, refusals
            // and anything pipelined still close after their answer, exactly
            // as before.
            var served = 0
            var idle: TimeInterval? = nil
            let who = Self.throttleKey(Self.remote(of: connection))
            while true {
                // Waiting for a NEXT request is what may be given up for a new
                // connection at the cap (see the listener).
                let id = ObjectIdentifier(connection)
                if idle != nil { self.waiting.append(IdleConnection(id: id, who: who, connection: connection)) }
                let read: Request?
                do {
                    defer { self.waiting.removeAll { $0.id == id } }
                    read = try await readRequest(connection, on: queue, remote: remote, slot: slot, idle: idle)
                }
                guard let request = read else { return }
                // The spooled body goes once it is answered, BEFORE the answer is
                // written: removed in a defer it outlived the reply, and a client
                // that looked straight after its 201 could still find it.
                let response: Response
                do {
                    defer { if let file = request.bodyFile { try? FileManager.default.removeItem(at: file) } } // scratch
                    response = await respond(to: request)
                }
                served += 1
                let again = Self.staysOpen(request, served: served, slotHeld: slot.held || slot.slicer)
                try await write(response, method: request.method, to: connection, keepAlive: again)
                guard again else { return }
                idle = host.keepAliveIdle
            }
        // ── A REFUSAL FROM THE HEAD IS ANSWERED, THEN LINGERED ON ─────────
        //
        // Each of these is decided before the body is read, so the client is
        // still sending it when the answer goes. Closing at once, with its
        // bytes unread, makes the kernel answer them with a RESET, and a reset
        // can throw away the answer before the client reads it: measured, 6 of
        // 40 URLSession uploads of an oversized body got "connection lost"
        // (-1005) instead of the 403, and on CI the same race showed as a
        // 15-minute timeout (LanConnectorScopeTests, Nov 15). So the answer is
        // written, our side is closed, and what the client still sends is
        // read and thrown away for a short, bounded while (`linger`) before
        // the connection goes. The body is never kept or looked at.
        } catch let error as URLError where error.code == .dataLengthExceedsMaximum {
            try? await write(.open(413, #"{"error":"Request too large"}"#), method: "POST", to: connection)
            await Self.linger(connection, on: queue)
        } catch ReadRefusal.tooLarge {
            try? await write(.open(413, #"{"ok":false,"reason":"too-large"}"#), method: "POST", to: connection)
            await Self.linger(connection, on: queue)
        } catch ReadRefusal.busy {
            try? await write(.open(503, #"{"ok":false,"reason":"busy"}"#), method: "POST", to: connection)
            await Self.linger(connection, on: queue)
        } catch ReadRefusal.off {
            try? await write(.open(403, #"{"ok":false,"reason":"off"}"#), method: "POST", to: connection)
            await Self.linger(connection, on: queue)
        } catch ReadRefusal.refused(let answer) {
            try? await write(answer, method: "POST", to: connection)
            await Self.linger(connection, on: queue)
        } catch {
            // A client that hung up mid-request, a read that ran out of time,
            // or a listener being stopped.
        }
    }

    /// Read one HTTP/1.1 request: the head to the blank line, then as much
    /// body as Content-Length says, capped. Nil when the client sent nothing.
    ///
    /// Both phases — the head, then the body — are read on the connection's
    /// own `queue` by `gather`, and share one `readTimeout` of time spent
    /// waiting for the client. The main actor is visited once between them
    /// (the large-body questions) and that visit is not on the clock. No
    /// deadline outlives the read, so a slow READER is never cut off halfway
    /// through the answer it asked for.
    private func readRequest(_ connection: NWConnection, on queue: DispatchQueue, remote: String,
                             slot: LargeBodySlot = LargeBodySlot(),
                             idle: TimeInterval? = nil) async throws -> Request? {
        let headEnd = Data("\r\n\r\n".utf8)
        // A kept-alive connection waits `idle` for its next request; the first
        // waits the whole read timeout, as it always did.
        let headPhase = try await Self.gather(connection, on: queue, from: Data(), timeout: idle ?? readTimeout) { buffer in
            if buffer.count > 64 * 1024 { throw URLError(.badServerResponse) }
            return buffer.range(of: headEnd) != nil
        }
        // The client hung up before the blank line.
        let buffer = headPhase.data
        guard !headPhase.ended, let headRange = buffer.range(of: headEnd) else { return nil }
        let head = String(decoding: buffer[buffer.startIndex..<headRange.lowerBound], as: UTF8.self)
        var lines = head.components(separatedBy: "\r\n")
        let requestLine = lines.removeFirst().split(separator: " ", maxSplits: 2).map(String.init)
        guard requestLine.count >= 2 else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[name] = value
        }
        var body = Data(buffer[headRange.upperBound...])
        // A length that is not a number, or is negative, is refused rather
        // than read as zero: a signed request hashes exactly `length` bytes,
        // and every byte the route reads must be one that was signed.
        guard let length = Int(headers["content-length"] ?? "0"), length >= 0 else {
            throw URLError(.badServerResponse)
        }
        // Only Content-Length bodies are read. A chunked body would be taken
        // as no body at all, or, sent with a length too, have its chunk
        // framing read as content (into a slicer's G-code). Refused instead.
        if let coding = headers["transfer-encoding"], !coding.isEmpty, coding.lowercased() != "identity" {
            throw ReadRefusal.refused(.json(411, #"{"error":"Send a Content-Length, not a chunked body"}"#))
        }
        // A slicer's upload goes to DISK, judged from the head first — see
        // `LanServer+SlicerUpload`. Nothing else here reads to a file.
        // A paired plugin's file: to disk as well, judged (and its signature
        // checked whole) from the head first — see `LanServer+Connector`.
        if Self.isConnectorFileUpload(method: requestLine[0], target: requestLine[1]) {
            return try await readConnectorFile(connection, on: queue, requestLine: requestLine, headers: headers,
                                               start: body, length: length, remote: remote, slot: slot)
        }
        if Self.isSlicerUpload(method: requestLine[0], target: requestLine[1]) {
            return try await readSlicerUpload(connection, on: queue, requestLine: requestLine, headers: headers,
                                              start: body, length: length, remote: remote, slot: slot)
        }
        if length > Self.maxBody, Self.isImportRequest(method: requestLine[0], target: requestLine[1]) {
            // A phone's refused edits, split by the phone at 2,000 records or
            // 4 MB: the expense's terms — signed, judged from the head, the
            // shared slots.
            guard length <= ImportRequests.maxBody else { throw ReadRefusal.tooLarge }
            guard LanDevices.isSigned(headers) else {
                throw ReadRefusal.refused(.json(403, #"{"ok":false,"reason":"device-key-required"}"#))
            }
            let probe = Request(method: "POST", path: Self.importRequestPath, query: [:],
                                headers: headers, body: Data(), remote: remote)
            if let refused = await pinGate(probe, headOnly: true) { throw ReadRefusal.refused(refused) }
            guard largeBodies < Self.maxLargeBodies else { throw ReadRefusal.busy }
            largeBodies += 1
            slot.held = true
        } else if length > Self.maxBody, Self.isExpenseUpload(method: requestLine[0], target: requestLine[1]) {
            // A phone's expense with its receipt: the same terms as its photo
            // of a job, below — signed, judged from the head, sharing the slots.
            guard length <= ExpenseReceipt.maxBody else { throw ReadRefusal.tooLarge }
            guard LanDevices.isSigned(headers) else {
                throw ReadRefusal.refused(.json(403, #"{"ok":false,"reason":"device-key-required"}"#))
            }
            let probe = Request(method: "POST", path: "/api/expense", query: [:],
                                headers: headers, body: Data(), remote: remote)
            if let refused = await pinGate(probe, headOnly: true) { throw ReadRefusal.refused(refused) }
            guard largeBodies < Self.maxLargeBodies else { throw ReadRefusal.busy }
            largeBodies += 1
            slot.held = true
        } else if length > Self.maxBody, Self.isJobPhotoUpload(method: requestLine[0], target: requestLine[1]) {
            // A phone's photo of a job: past a megabyte, up to the photo cap,
            // for a SIGNED enrolled phone only — judged from the head before a
            // byte of body is read, and sharing the large-body slots.
            guard length <= OrderPhoto.maxBytes else { throw ReadRefusal.tooLarge }
            guard LanDevices.isSigned(headers) else {
                throw ReadRefusal.refused(.json(403, #"{"ok":false,"reason":"device-key-required"}"#))
            }
            let probe = Request(method: "POST", path: "/api/orders/x/photos", query: [:],
                                headers: headers, body: Data(), remote: remote)
            if let refused = await pinGate(probe, headOnly: true) { throw ReadRefusal.refused(refused) }
            guard largeBodies < Self.maxLargeBodies else { throw ReadRefusal.busy }
            largeBodies += 1
            slot.held = true
        } else if length > Self.maxBody {
            // Only the upload route reads past a megabyte, and the slot is
            // taken BEFORE the first byte of body is awaited — with no
            // suspension between the check and the claim.
            guard Self.takesLargeBody(method: requestLine[0], target: requestLine[1]) else {
                throw URLError(.dataLengthExceedsMaximum)
            }
            guard length <= Self.maxUpload else { throw ReadRefusal.tooLarge }
            // ── ASKED BEFORE THE BODY, NOT AFTER ──────────────────────────
            //
            // The off switch and the visitor's session were checked by the
            // route — after this function had read up to 32 MB into memory
            // for a stranger with no session, or for a shop that has quoting
            // turned off. The head is all either question needs, so they are
            // answered from it, and the slot and the body are only taken by a
            // request the route would actually measure. Oct 2026 review.
            // In the route's order: the session, then the switch.
            if let refused = await largeUploadRefusal(headers: headers, remote: remote) {
                throw ReadRefusal.refused(refused)
            }
            guard Self.quotingIsOn(host.store()) else { throw ReadRefusal.off }
            guard largeBodies < Self.maxLargeBodies else { throw ReadRefusal.busy }
            largeBodies += 1
            slot.held = true
        }
        if body.count < length {
            // What is left of the client's time; a body that ends early is
            // taken short, as it always was.
            let left = idle == nil ? readTimeout - headPhase.waited : readTimeout
            body = try await Self.gather(connection, on: queue, from: body, timeout: left) { $0.count >= length }.data
        }
        // Bytes past the stated length (a pipelined request, or a client
        // that over-sent) are not this request's body — and since they are
        // dropped, the connection must not be read again: it closes.
        let overSent = body.count > length
        if overSent { body = Data(body.prefix(length)) }
        // The target: path and query, the query percent-decoded.
        let target = requestLine[1]
        let components = URLComponents(string: target.hasPrefix("/") ? "http://localhost\(target)" : target)
        var query: [String: String] = [:]
        for item in components?.queryItems ?? [] { query[item.name] = item.value ?? "" }
        var request = Request(method: requestLine[0].uppercased(), path: components?.path ?? target,
                              query: query, headers: headers, body: body, remote: remote, target: target)
        request.persistent = !overSent && Self.wantsKeepAlive(version: requestLine.count > 2 ? requestLine[2] : "",
                                                               connection: headers["connection"])
        return request
    }

    /// How long a kept-alive connection waits for its next request, and how
    /// many it carries before closing anyway.
    nonisolated static let keepAliveIdle: TimeInterval = 5
    nonisolated static let keepAliveMax = 100

    /// HTTP/1.1 is persistent unless the client says `close`; HTTP/1.0 is
    /// not, and this server does not speak 1.0's keep-alive.
    nonisolated static func wantsKeepAlive(version: String, connection: String?) -> Bool {
        guard version.uppercased() == "HTTP/1.1" else { return false }
        let tokens = (connection ?? "").lowercased().split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        return !tokens.contains("close")
    }

    /// Whether this connection is read again after this answer.
    nonisolated static func staysOpen(_ request: Request, served: Int, slotHeld: Bool) -> Bool {
        request.persistent && request.bodyFile == nil && !slotHeld && served < keepAliveMax
    }

    /// What one phase of reading a request came back with.
    struct Gathered: Sendable {
        let data: Data
        /// The client ended the stream before `enough` was satisfied.
        let ended: Bool
        /// How long was spent waiting for the CLIENT's bytes — the only time
        /// the read deadline is charged for.
        let waited: TimeInterval
    }

    /// Read from `connection` until `enough` says the bytes are complete, the
    /// client ends the stream, or `timeout` passes — all of it on the
    /// connection's own serial queue, never the main actor.
    ///
    /// ── WHY NOT A LOOP OF `await receive` ON THE MAIN ACTOR ───────────────
    ///
    /// That is what this was, with the deadline a `Task.sleep` on the same
    /// actor. Every 64 KB chunk was one hop back to the main actor, so a
    /// megabyte was seventeen hops, and every hop waited behind whatever else
    /// the main actor had queued — a busy window on a shop's Mac, or the whole
    /// test bundle on CI, where every `@MainActor` test shares it. The
    /// deadline counted that waiting against the CLIENT: a phone that had sent
    /// its whole model in a second was cut off at fifteen because the SERVER
    /// had not got round to reading it, and saw "the network connection was
    /// lost". That is `Alpha63ReviewTests`' CI flake (-1005, Oct 2026), and
    /// `LanBusyMainActorTests` holds it.
    ///
    /// Here the next `receive` is asked for inside the previous one's
    /// callback, on the queue, so the only time on the clock is time spent
    /// waiting for the client. The deadline still works the only way that
    /// does (see `serve`): it cancels the connection, which makes the pending
    /// `receive` fail and the phase throw.
    /// How long, and how much, a refused request's remaining body is read
    /// and dropped before its connection closes (`linger`).
    nonisolated static let lingerSeconds: TimeInterval = 2
    nonisolated static let lingerBytes = 64 * 1024 * 1024

    /// Close our side, then read and DROP what the client is still sending,
    /// until it is done, `lingerBytes` have passed or `lingerSeconds` are up.
    /// Nothing read is kept. Ends by itself; the caller's `cancel` follows.
    nonisolated static func linger(_ connection: NWConnection, on queue: DispatchQueue) async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            Linger(connection: connection, queue: queue, cont: cont).start()
        }
    }

    /// One `linger`, touched only on the connection's serial `queue`.
    private final class Linger: @unchecked Sendable {
        private let connection: NWConnection
        private let queue: DispatchQueue
        private var cont: CheckedContinuation<Void, Never>?
        private var dropped = 0

        init(connection: NWConnection, queue: DispatchQueue, cont: CheckedContinuation<Void, Never>) {
            self.connection = connection
            self.queue = queue
            self.cont = cont
        }

        func start() {
            queue.async { [self] in
                // Our side is done: the client reads the answer and an end.
                connection.send(content: nil, contentContext: .finalMessage, isComplete: true,
                                completion: .contentProcessed { _ in })
                // The deadline cancels the connection, which ends a pending
                // receive with an error (the same reason `gather` does it so).
                let connection = self.connection
                queue.asyncAfter(deadline: .now() + LanServer.lingerSeconds) { [self] in
                    if cont != nil { connection.cancel(); finish() }
                }
                step()
            }
        }

        private func step() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [self] data, _, complete, error in
                dropped += data?.count ?? 0
                if complete || error != nil || dropped >= LanServer.lingerBytes { finish(); return }
                step()
            }
        }

        private func finish() {
            guard let cont else { return }
            self.cont = nil
            cont.resume()
        }
    }

    nonisolated static func gather(_ connection: NWConnection, on queue: DispatchQueue,
                                   from start: Data, timeout: TimeInterval,
                                   enough: @escaping @Sendable (Data) throws -> Bool) async throws -> Gathered {
        try await withCheckedThrowingContinuation { cont in
            Gather(connection: connection, queue: queue, buffer: start, enough: enough, cont: cont)
                .start(timeout: timeout)
        }
    }

    /// The state of one `gather`. Every member is touched only on `queue`,
    /// which is serial — the connection's callbacks and the deadline both
    /// run there — so there is nothing to lock.
    private final class Gather: @unchecked Sendable {
        private let connection: NWConnection
        private let queue: DispatchQueue
        private var buffer: Data
        private let enough: @Sendable (Data) throws -> Bool
        private var cont: CheckedContinuation<Gathered, Error>?
        private var deadline: DispatchWorkItem?
        private var began = DispatchTime.now()

        init(connection: NWConnection, queue: DispatchQueue, buffer: Data,
             enough: @escaping @Sendable (Data) throws -> Bool, cont: CheckedContinuation<Gathered, Error>) {
            self.connection = connection
            self.queue = queue
            self.buffer = buffer
            self.enough = enough
            self.cont = cont
        }

        func start(timeout: TimeInterval) {
            queue.async { [self] in
                began = .now()
                let connection = self.connection
                let item = DispatchWorkItem { connection.cancel() }
                deadline = item
                queue.asyncAfter(deadline: .now() + max(timeout, 0.001), execute: item)
                step()
            }
        }

        private func step() {
            do {
                if try enough(buffer) { return finish(.success(gathered(ended: false))) }
            } catch {
                return finish(.failure(error))
            }
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [self] data, _, complete, error in
                if let error { return finish(.failure(error)) }
                if let data { buffer.append(data) }
                guard complete else { return step() }
                do {
                    finish(.success(gathered(ended: !(try enough(buffer)))))
                } catch {
                    finish(.failure(error))
                }
            }
        }

        private func gathered(ended: Bool) -> Gathered {
            let waited = Double(DispatchTime.now().uptimeNanoseconds - began.uptimeNanoseconds) / 1e9
            return Gathered(data: buffer, ended: ended, waited: waited)
        }

        private func finish(_ result: Result<Gathered, Error>) {
            deadline?.cancel()
            deadline = nil
            guard let cont else { return }
            self.cont = nil
            cont.resume(with: result)
        }
    }

    private func write(_ response: Response, method: String, to connection: NWConnection,
                       keepAlive: Bool = false) async throws {
        var lines = ["HTTP/1.1 \(response.status) \(Self.reason(response.status))"]
        var headers = Self.connectionHeaders(Self.cachePolicy(response.headers), keepAlive: keepAlive)
        headers["Content-Length"] = String(response.body.count)
        for (name, value) in headers.sorted(by: { $0.key < $1.key }) { lines.append("\(name): \(value)") }
        var data = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
        if method != "HEAD" { data.append(response.body) }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { cont.resume(throwing: error) } else { cont.resume() }
            })
        }
    }

    /// JSON from this Mac carries the shop's data — the whole book on
    /// `/api/store` — so it is never kept by whatever asked for it: a phone's
    /// URLCache wrote these to disk (iPhone #3029). `no-store` on every JSON
    /// answer that says nothing of its own; a route that sets its own policy
    /// keeps it, and pictures and pages are not JSON.
    nonisolated static func cachePolicy(_ headers: [String: String]) -> [String: String] {
        guard !headers.keys.contains(where: { $0.caseInsensitiveCompare("Cache-Control") == .orderedSame }),
              let type = headers.first(where: { $0.key.caseInsensitiveCompare("Content-Type") == .orderedSame })?.value,
              type.lowercased().hasPrefix("application/json") else { return headers }
        var out = headers
        out["Cache-Control"] = "no-store"
        return out
    }

    /// `Connection` (and `Keep-Alive`) as this answer leaves the connection.
    nonisolated static func connectionHeaders(_ headers: [String: String], keepAlive: Bool) -> [String: String] {
        var out = headers
        if keepAlive {
            out["Connection"] = "keep-alive"
            out["Keep-Alive"] = "timeout=\(Int(keepAliveIdle)), max=\(keepAliveMax)"
        } else {
            out["Connection"] = "close"
            out["Keep-Alive"] = nil
        }
        return out
    }

    nonisolated static func reason(_ status: Int) -> String {
        switch status {
        case 200: "OK"; case 302: "Found"; case 400: "Bad Request"; case 401: "Unauthorized"
        case 404: "Not Found"; case 409: "Conflict"; case 413: "Payload Too Large"
        case 403: "Forbidden"; case 415: "Unsupported Media Type"; case 429: "Too Many Requests"
        case 503: "Service Unavailable"; case 201: "Created"; case 500: "Internal Server Error"
        default: "OK"
        }
    }

    /// What this server answers, for the 404 to offer whoever typed the wrong
    /// thing — and ONLY what this server answers.
    ///
    /// It used to recite `lan-pages`' list, which is the Node server's: sixteen
    /// endpoints, eleven of which 404 here. That is wrong twice over. A phone
    /// told `/api/clients` is available tries it and is refused, and a stranger
    /// on the shop's Wi‑Fi who mistypes a path is handed the shop's whole
    /// integration surface — which storefront, which courier — without ever
    /// showing a PIN.
    ///
    /// `LanEndpointsTests` asks this server for every line of it and fails if
    /// one is not routed, so the list cannot drift from the table below.
    nonisolated static let endpoints = [
        "/", "/session", "/intake", "/manifest.json", "/sw.js",
        "/api/status", "/api/queue", "/api/machines/live", "/api/store", "/api/store/settings", "/api/store/deltas",
        "/api/identity", "/api/proof", "/api/devices",
        "/api/library", "/api/library/:id/thumb", "/api/library/:id/estimate",
        "/api/intake", "/api/intake/estimate", "/api/survey",
        "/order/:id", "/order/:id/quote", "/order/:id/approve", "/status/:id",
        "/calendar.ics",
        // The REST API (`LanServer+Rest`). The ones with an id, and the
        // printer webhook, are not advertised: a 404 is served before any gate.
        "/api/orders", "/api/machines", "/api/inventory", "/api/waiting-list", "/api/clients",
        "/api/waste", "/api/quote",
    ]

    // MARK: - The routes

    func respond(to request: Request) async -> Response {
        var response = await route(request)
        // ── PHONES STILL ON THE PIN (item 67) ──────────────────────────
        //
        // Every answer to a PIN-only phone says by when it must pair by
        // number, success or refusal, during the grace and after it.
        if PinPhoneGrace.isPinOnlyPhone(request.headers), pinPairingRetired, let until = pinPhonesUntil {
            response.headers[PinPhoneGrace.header] = until
        }
        // Set for every response, JSON included, whatever the route did.
        let security = (try? await host.engine.lanSecurityHeaders()) ?? [:]
        for (name, value) in security where response.headers[name] == nil { response.headers[name] = value }
        return response
    }

    private func route(_ request: Request) async -> Response {
        let engine = host.engine
        let store = JSONValue.object(host.store())
        // `/v1` is the documented public surface and maps onto the same
        // handlers as `/api`, exactly as the Node server treats it.
        var path = request.path
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        if path == "/v1" || path.hasPrefix("/v1/") { path = "/api" + path.dropFirst(3) }
        let isGet = request.method == "GET" || request.method == "HEAD"
        // ── AN API TOKEN, BEFORE ANY ROUTE (`LanServer+Rest`) ────────────
        //
        // As the Node server: a bearer on any route that is not always public
        // is judged here — a wrong one is 401 and counted, one without the
        // scope this route needs is 403 — and one that holds it stands in for
        // the PIN on this request only.
        var request = request
        if !Self.isAlwaysPublic(path: path, method: request.method),
           let bearer = ApiTokens.bearer(from: request.headers["authorization"]) {
            if let refused = await apiTokenGate(&request, bearer: bearer, path: path) { return refused }
        }
        if let refused = connectorRefusal(request.headers, path: path) { return refused }
        // A paired slicer plugin's own routes (`LanServer+Connector`), exact
        // paths, 404 while "Pair a slicer" is off. The pairing routes below.
        // A phone pairing by code, and what a paired device is (`roleRefusal`).
        if let answered = await phonePairRoute(request, path: path) { return answered }
        if path == "/api/devices/self", isGet { return await deviceSelf(request) }
        // The owner's read-only views: the paired phones, and prices in the
        // slicer (`LanServer+OwnerViews`). Exact paths, GET only.
        if let answered = await ownerViewRoute(request, path: path) { return answered }
        if let answered = await connectorRoute(request, path: path) { return answered }
        if let answered = await restRoute(request, path: path, isGet: isGet) { return answered }

        switch (path, isGet) {
        case ("/api/status", true):
            // Without `?format=json` a browser gets the intake form, as on the PC.
            if request.query["format"] != "json" { return .redirect("/intake") }
            let body = (try? await engine.lanStatusBody(store: store, today: Self.localDay(host.now()))) ?? "{}"
            // ── THE SHOP'S "MAKE NO INTERNET CALLS", FOR A PAIRED PHONE ───
            //
            // A phone in a floor role (operator, viewer) holds no copy of the
            // book, so it cannot read `settings.network` and would go on
            // calling out. Its status answer carries `network: {offline,
            // keep}`, the rule's own reading. ONLY for a request whose device
            // signature verified, and signed back (`signedForPhone`) so a
            // device on the Wi-Fi cannot tell the phone the switch is off.
            // Anyone else gets the public counts, unchanged.
            //
            // `!request.tokenScoped`: a scoped API token makes `pinGate`
            // answer nil without verifying anything. This route is always
            // public, so a token is never judged here today; said outright so
            // that stays true if it ever is.
            if !request.tokenScoped, LanDevices.isSigned(request.headers), await pinGate(request) == nil,
               case .object(var counts)? = try? JSONDecoder().decode(JSONValue.self, from: Data(body.utf8)),
               case .object(let book) = store,
               let network = try? await engine.outboundShopSwitch(settings: book["settings"] ?? .object([:])) {
                counts["network"] = network
                var answer = signedForPhone(.json(200, Self.jsonText(.object(counts))), request)
                // NEVER the block without its signature: a phone removed
                // while the rule was being asked has no key to sign with, and
                // gets the public counts like anyone else.
                if answer.headers["x-khayt-reply-mac"] != nil {
                    answer.headers["Cache-Control"] = "no-store"
                    return answer
                }
            }
            return .json(200, body)

        // ── WHO THIS MAC IS (see `LanIdentity`) ──────────────────────────
        //
        // The public key behind the PIN, for a paired phone to pin; and, with
        // no PIN at all, a signature over a nonce the phone chose, so it can
        // tell this Mac from a device that took its Bonjour name BEFORE it
        // sends the PIN anywhere new. The signature reveals nothing about
        // the PIN, which is why the second route may be open.
        case ("/api/identity", true):
            if let refused = await pinGate(request) { return refused }
            guard let key = LanIdentity.publicKey(host.identity()) else { return .json(503, #"{"error":"no_identity"}"#) }
            return .json(200, #"{"alg":"ed25519","publicKey":"\#(key)"}"#)

        case ("/api/proof", true):
            guard let nonce = request.query["nonce"], LanIdentity.plausibleNonce(nonce) else {
                return .json(400, #"{"error":"nonce"}"#)
            }
            guard let sig = LanIdentity.proof(nonce: nonce, key: host.identity()) else { return .json(503, #"{"error":"no_identity"}"#) }
            return .json(200, #"{"alg":"ed25519","sig":"\#(sig)"}"#)

        // ── A PHONE ENROLS, AND THE PIN STOPS TRAVELLING (see `LanDevices`) ──
        //
        // ── ONLY WHILE THE OWNER HAS OPENED A WINDOW (`LanPairingWindow`) ──
        //
        // Closed, the answer comes before the PIN is read: it counts towards
        // no lockout and says nothing about whether the PIN was right. Open,
        // `pinGate` judges the PIN against the window's own count, so guesses
        // made outside it cannot hold the shop's new phone out.
        case ("/api/devices", false) where request.method == "POST":
            guard Self.hostIsLocal(request.headers["host"]) else {
                return .json(421, #"{"error":"host-not-local"}"#)
            }
            // ── PHONES PAIR BY NUMBER: THE PIN PATH IS RETIRED (item 48 B) ──
            //
            // Answered before the window, the PIN, or any count is looked at:
            // the same 410 for a right PIN, a wrong one, none, or a locked-out
            // address, so it says nothing about the PIN, and nothing is enrolled.
            // test/fixtures/pin-pairing-retired-vectors.json, shared with the
            // desktop and read by the phone.
            if pinPairingRetired { return .json(410, Self.pinPairingRetiredBody) }
            guard host.pairing?.isOpen() == true else { return .json(403, LanPairingWindow.closedBody) }
            if let refused = await pinGate(request) { return refused }
            // Re-asked: another phone may have paired, or the clock run out,
            // while the PIN was being checked.
            guard let window = host.pairing, window.isOpen() else { return .json(403, LanPairingWindow.closedBody) }
            guard let identity = host.identity() else { return .json(503, #"{"error":"no_identity"}"#) }
            guard case .object(let asked)? = Self.body(request.body),
                  case .string(let publicKey)? = asked["publicKey"] else {
                return .json(400, #"{"error":"publicKey"}"#)
            }
            var name = ""
            if case .string(let given)? = asked["name"] { name = given }
            guard let enrolled = try? host.devices.enrol(phonePublic: publicKey, name: name, pin: host.pin,
                                                         identity: identity, now: host.now()) else {
                return .json(400, #"{"error":"publicKey"}"#)
            }
            window.paired(name: String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(LanDevices.maxName)))
            return .json(200, #"{"deviceId":"\#(enrolled.deviceId)","publicKey":"\#(enrolled.publicKey)","sig":"\#(enrolled.sig)"}"#)

        // ── A SLICER PLUGIN ASKS TO PAIR (`LanConnectorPairing`) ─────────
        //
        // No PIN: a connector must never learn it. Only while the owner has
        // clicked Pair a slicer, and only a request; the owner approves on the
        // Mac after both screens show the same check number. Commit, then
        // reveal (v2): this route takes only the plugin's commitment, and the
        // reveal route below its key. A v1 body (a bare publicKey) is told to
        // upgrade before any key is drawn. Exact paths: a connector's routes
        // never match by prefix (Mac review of #2484).
        case ("/api/connectors/pair", false) where request.method == "POST":
            guard Self.hostIsLocal(request.headers["host"]) else {
                return .json(421, #"{"error":"host-not-local"}"#)
            }
            // Off is said as off; pairing-closed is for ON with no window.
            guard connectorsOn else { return Self.connectorsOff }
            guard let window = host.connectorPairing, window.isOpen() else {
                return .json(403, LanConnectorPairing.closedBody)
            }
            guard case .object(let asked)? = Self.body(request.body) else {
                return .json(400, #"{"error":"commit"}"#)
            }
            guard case .number(let v)? = asked["v"], v == 2, case .string(let commit)? = asked["commit"] else {
                return .json(400, LanConnectorPairing.upgradeBody)
            }
            guard let identity = host.identity() else { return .json(503, #"{"error":"no_identity"}"#) }
            func text(_ key: String) -> String {
                if case .string(let given)? = asked[key] { return given }
                return ""
            }
            do throws(LanConnectorPairing.Refusal) {
                let offer = try window.request(commitment: commit, name: text("name"), app: text("app"),
                                               version: text("version"), address: request.remote,
                                               identity: identity)
                return .json(200, #"{"pairId":"\#(offer.pairId)","pollSecret":"\#(offer.pollSecret)","deviceId":"\#(offer.deviceId)","publicKey":"\#(offer.publicKey)","sig":"\#(offer.sig)","identity":"\#(offer.identity)"}"#)
            } catch .closed {
                return .json(403, LanConnectorPairing.closedBody)
            } catch .busy {
                return .json(409, LanConnectorPairing.busyBody)
            } catch {
                return .json(400, #"{"error":"commit"}"#)
            }

        // The plugin reveals the key and nonce it committed to. A mismatch, a
        // malformed body or a late reveal expires the offer; the check number
        // exists only after a match. `x-khayt-poll` proves it is the asker.
        case (let p, false) where request.method == "POST"
                && p.hasPrefix("/api/connectors/pair/") && p.hasSuffix("/reveal")
                && LanConnectorPairing.plausiblePairId(String(p.dropFirst("/api/connectors/pair/".count).dropLast("/reveal".count))):
            let pairId = String(p.dropFirst("/api/connectors/pair/".count).dropLast("/reveal".count))
            guard Self.hostIsLocal(request.headers["host"]) else {
                return .json(421, #"{"error":"host-not-local"}"#)
            }
            guard connectorsOn else { return Self.connectorsOff }
            guard let window = host.connectorPairing else { return .json(404, #"{"state":"unknown"}"#) }
            var publicKey = "", nonce = ""
            if case .object(let shown)? = Self.body(request.body) {
                if case .string(let k)? = shown["publicKey"] { publicKey = k }
                if case .string(let n)? = shown["nonce"] { nonce = n }
            }
            switch window.reveal(pairId: pairId, secret: request.headers["x-khayt-poll"] ?? "",
                                 publicKey: publicKey, nonce: nonce) {
            case .accepted: return .json(200, #"{"state":"waiting"}"#)
            case .unknown: return .json(404, #"{"state":"unknown"}"#)
            case .already: return .json(409, #"{"reason":"already-revealed"}"#)
            case .refused: return .json(403, #"{"state":"expired","reason":"bad-reveal"}"#)
            }

        // How the owner answered. `x-khayt-poll` is the secret the request
        // was given, so only the plugin that asked hears the answer.
        case (let p, true) where p.hasPrefix("/api/connectors/pair/")
                && LanConnectorPairing.plausiblePairId(String(p.dropFirst("/api/connectors/pair/".count))):
            let pairId = String(p.dropFirst("/api/connectors/pair/".count))
            guard Self.hostIsLocal(request.headers["host"]) else {
                return .json(421, #"{"error":"host-not-local"}"#)
            }
            guard connectorsOn else { return Self.connectorsOff }
            guard let window = host.connectorPairing,
                  let outcome = window.poll(pairId: pairId, secret: request.headers["x-khayt-poll"] ?? "") else {
                return .json(404, #"{"state":"unknown"}"#)
            }
            return .json(200, #"{"state":"\#(outcome.rawValue)"}"#)

        case ("/api/queue", true):
            if let refused = await pinGate(request) { return refused }
            let body = (try? await engine.lanQueueBody(store: store)) ?? "[]"
            return .json(200, body)

        // ── LIVE PRINTERS, FOR THE PHONE ──────────────────────────────────
        //
        // The shape `lib/lan-server.js` answers, which the phone's
        // `MachineLiveStatus` decodes — so the phone tracks prints against this
        // Mac as it does against the desktop app, instead of falling back to
        // the book's last status. Read from what `PrinterWatch` already holds:
        // no printer is asked anything on this path.
        case ("/api/machines/live", true):
            if let refused = await pinGate(request) { return refused }
            let rows = host.machinesLive()
            guard let data = try? JSONEncoder().encode(rows) else { return .json(500, #"{"error":"encode"}"#) }
            return .json(200, String(decoding: data, as: UTF8.self))

        // ── WHAT A PHONE CARRIES, WHICH IS NOT THE WHOLE BOOK ─────────────
        //
        // Every other route here answers a QUESTION: what is in the queue, what
        // is on the machines. That shape assumes the asker is a screen with a
        // live connection, and it is why the phone empties the moment this Mac
        // is out of reach — a cached reply to `/api/queue` shows the queue and
        // nothing else, and cannot answer a question nobody thought to ask in
        // advance.
        //
        // This hands over enough of the book that the asker can stop asking.
        // Enough, and not all of it: `printLog` is half a shop's store and
        // `printFiles` another quarter, all of it history that no companion
        // screen has ever shown. `BookScope` is the rule about which parts
        // travel and it lives in KhaytCore so this app and the phone cannot
        // hold different opinions about it.
        //
        // `?scope=whole` is here for the one caller that legitimately wants
        // everything — a restore, or a person with curl — and is never what the
        // phone asks for.
        //
        // MASKED, and not as a courtesy. This app reads the store from DISK, so
        // what it holds includes the real `__enc__` credentials — a printer's
        // password, a shop's cloud token. The renderer has never had those and
        // has always pushed masks. `forCloud` is the rule that draws that line
        // and it is `lib/cloud-outbox.js`'s, not a second one written here for
        // the phone: a device on the LAN is exactly as entitled to a shop's
        // secrets as the cloud is, which is to say not at all. And to one thing
        // less: `forPhone` also masks the staff PIN hashes, which the shop's
        // other computers need through the cloud and a phone never does.
        //
        // Behind the same PIN as the queue. Anyone who can read this can read
        // the shop's client list, so it is the owner PIN that gates it, and
        // `pinGate` does the constant-time compare and the lockout.
        case ("/api/store", true):
            if let refused = await pinGate(request) { return refused }
            let seal = storeSeal(request)
            if seal.flag == .badSeal { return await storeAnswer(.json(400, #"{"reason":"bad-seal"}"#), seal) }
            guard let masked = try? await engine.storeForPhone(host.store()) else {
                // Deliberately not an empty book. A phone that took `{}` for an
                // answer would replace a shop it already had with nothing.
                return await storeAnswer(.json(500, #"{"error":"The book could not be prepared to send"}"#), seal, sealing: false)
            }
            let whole = request.query["scope"] == "whole"
            // ── THE WHOLE BOOK IS THE OWNER'S (Dec 3, #2934 read) ─────────
            // `book:read` (a manager) opens the working-set cut, which leaves
            // staff hours and pay behind. `?scope=whole` sent everything —
            // the time log included — to any device holding `book:read`; the
            // app never asks for it, but a manager's key could. The owner PIN
            // or an owner's phone only; anyone else is told what it lacked.
            if whole, await restActor(request).ownerRole != true {
                return await storeAnswer(.json(403, #"{"reason":"role-scope","required":"owner"}"#), seal, sealing: false)
            }
            // OFF THE MAIN ACTOR. Cutting the book and encoding it ran right
            // here, on the main actor — and `?scope=whole` on a 15 MB book is
            // seconds of JSON with the window frozen, repeatable by any paired
            // phone. Only the clock is read here; the cut and the encode run
            // on a Dispatch thread (not the cooperative pool — see `PinWork`).
            let now = host.now()
            guard let body = await PinWork.run({ Self.storeBody(masked: masked, whole: whole, now: now) }) else {
                return await storeAnswer(.json(500, #"{"error":"The book could not be prepared to send"}"#), seal, sealing: false)
            }
            return await storeAnswer(.json(200, body), seal, sealing: true)

        // ── THE SHOP'S SETTINGS, ON THEIR OWN ─────────────────────────────
        //
        // Cloud deltas never carry `settings` ("settings stay on this Mac"),
        // and a phone signed in to Khayt Cloud refreshes from the cloud. So a
        // connector installed here (`settings.plugins`), a currency or a tax
        // mode changed here, reached such a phone only when it re-paired and
        // took the whole book. This is the small read it makes instead, after
        // a refresh round, whenever this Mac answers (Nov 2026: connectors
        // launch gate; not put in the cloud copy, which /privacy describes).
        //
        // Exactly the settings `/api/store` already hands the phone: the
        // same `storeForPhone` mask (every path in `lib/store-secret-paths.js`,
        // connector secrets included), behind the same PIN gate. A copy that
        // cannot be prepared is a 500, never `{}` — the phone replaces its
        // settings with what this says.
        case ("/api/store/settings", true):
            if let refused = await pinGate(request) { return refused }
            let seal = storeSeal(request)
            if seal.flag == .badSeal { return await storeAnswer(.json(400, #"{"reason":"bad-seal"}"#), seal) }
            guard let masked = try? await engine.storeForPhone(host.store()) else {
                return await storeAnswer(.json(500, #"{"error":"The settings could not be prepared to send"}"#), seal, sealing: false)
            }
            let now = host.now()
            guard let body = await PinWork.run({ Self.settingsBody(masked: masked, now: now) }) else {
                return await storeAnswer(.json(500, #"{"error":"The settings could not be prepared to send"}"#), seal, sealing: false)
            }
            return await storeAnswer(.json(200, body), seal, sealing: true)

        // ── AND THE WAY BACK ──────────────────────────────────────────────
        //
        // A phone that holds the shop's records can be edited while this Mac is
        // switched off. This is where those edits come home.
        //
        // The payload is an OUTBOX — `{deltas, tombstones, cursor}` — computed
        // on the phone by `KhaytCloudOutbox.changesToSend`, which is the rule
        // the desktop already pushes with. It is folded here by
        // `KhaytSync.applyDeltas`, which is the rule every device already pulls
        // with. Neither end has a private theory about what a change is, and
        // that is the only reason a phone may write to a shop's book at all.
        //
        // What protects the book is not this route. It is the host's fold:
        // `Shop.refuseIfStale` (a phone that sends `handlesStale: true` and
        // edited an older copy than the book holds gets 409 {error:'stale'},
        // nothing applied), then `applyDeltas`'s higher-rev rule, inside the
        // host's own writer, which reads inside the write and swaps
        // atomically. This route's job is to check the PIN, refuse nonsense,
        // and say what happened.
        //
        // ── IMPORT ONCE: A PHONE HANDS THE OWNER ITS REFUSED EDITS (item 12) ──
        //
        // Signed phones only (never an API token): the request is the phone's
        // whole records, kept for the owner in a private sidecar, and the
        // decision is read back by THAT device alone. The role check
        // (`import:write`) is `pinGate`'s, as for every route. A retry with
        // the same Idempotency-Key replays; the same request id with the same
        // digests is the same answer anyway (`ImportRequests.accept`).
        case (Self.importRequestPath, false) where request.method == "POST" && host.importRequest != nil:
            guard Self.isJSON(request.headers["content-type"]) else {
                return .json(415, #"{"error":"Content-Type must be application/json"}"#)
            }
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers),
                  let device = request.headers["x-khayt-device"] else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            return await once(request, path: path) {
                let (status, body) = await host.importRequest!(device, request.body)
                return .json(status, body)
            }

        case (_, true) where host.importDecision != nil && Self.importDecisionId(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers),
                  let device = request.headers["x-khayt-device"] else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.importDecision!(device, Self.importDecisionId(path)!)
            return .json(status, body)

        case (_, false) where request.method == "DELETE" && host.importCleared != nil
                && Self.importDecisionId(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers),
                  let device = request.headers["x-khayt-device"] else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.importCleared!(device, Self.importDecisionId(path)!)
            return status == 204 ? Response(status: 204, headers: [:], body: Data()) : .json(status, body)

        // OFF BY DEFAULT: `host.fold` is nil unless the app sets it.
        case ("/api/store/deltas", false) where request.method == "POST":
            // JSON only. A cross-origin page can send a "simple" POST (form or
            // text/plain) without a preflight; it cannot send application/json.
            // The phone has always sent it. Sep 2026 review.
            guard Self.isJSON(request.headers["content-type"]) else {
                return .json(415, #"{"error":"Content-Type must be application/json"}"#)
            }
            if let refused = await pinGate(request) { return refused }
            // SIGNED for a key-paired phone (#3237 review MED 2): the 200, its ledgerRefused/idRefused
            // and the 413 ledger-too-large, so nothing on the Wi-Fi can forge a refusal that makes a
            // phone set a real row aside, or a 200 that makes it think a change landed. Only when the
            // request was signed (verified above, in pinGate); a PIN-only or token-scoped request is
            // never signed, as on every other signing route.
            let folded = await foldFromPhone(request)
            return !request.tokenScoped && LanDevices.isSigned(request.headers) ? signedForPhone(folded, request) : folded

        case ("", true), ("/", true):
            if case .object(let settings)? = host.store()["settings"], settings["onlineEnabled"] == .bool(true) {
                return .redirect("/intake")
            }
            // ── THE PIN LEAVES THE ADDRESS BAR ────────────────────────────
            //
            // A browser opened the queue as `/?pin=1234`, and the page reloads
            // itself every 30 s — so the PIN sat in the address bar, the
            // history and every reload, in clear over plain HTTP. Now a PIN is
            // exchanged ONCE for a session cookie (HttpOnly, SameSite=Strict,
            // this page only) and the browser sent back to a clean address. The
            // phone app sends the PIN in a header and is unaffected. Sep 2026.
            if let bookmarked = request.query["pin"] {
                if let refused = await pinGate(request, formPin: bookmarked) { return refused }
                return sessionResponse(to: "/")
            }
            if !(Self.hostIsLocal(request.headers["host"]) && hasSession(request)) {
                if request.headers["x-khayt-pin"] == nil, !LanDevices.isSigned(request.headers) { return Self.pinForm() }
                if let refused = await pinGate(request) { return refused }
            }
            let html = (try? await engine.lanQueuePage(store: store, now: host.nowText())) ?? ""
            return Response(status: 200,
                            headers: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache"],
                            body: Data(html.utf8))

        // Opened by hand, it is the queue's door.
        case ("/session", true):
            return .redirect("/")

        // The PIN form's answer: in the body, never the address.
        case ("/session", false) where request.method == "POST":
            // A form posts `+` for a space; URLComponents reads it literally.
            let body = String(decoding: request.body, as: UTF8.self).replacingOccurrences(of: "+", with: "%20")
            let form = URLComponents(string: "http://x/?" + body)?
                .queryItems ?? []
            let typed = form.first { $0.name == "pin" }?.value ?? ""
            if let refused = await pinGate(request, formPin: typed) {
                return refused.status == 401 ? Self.pinForm(wrong: true) : refused
            }
            return sessionResponse(to: "/")

        case ("/intake", true):
            return await intakePage(request, store: store)

        case (_, true) where Self.quotePath(path) != nil:
            return await quotePage(request, id: Self.quotePath(path)!, store: store)

        case (_, false) where request.method == "POST" && Self.approvePath(path) != nil:
            return await quoteApprove(request, id: Self.approvePath(path)!, store: store)

        // ── THE LIBRARY, FOR THE OWNER'S PHONE (see `Shop+PhoneLibrary`) ──
        case ("/api/library", true) where host.library != nil:
            if let refused = await pinGate(request) { return refused }
            let page = await host.library!(request.query["q"] ?? "", request.query["folder"] ?? "",
                                     Int(request.query["offset"] ?? "") ?? 0, Int(request.query["limit"] ?? "") ?? 50,
                                     Shop.PhoneLibraryFilter(colour: request.query["colour"], type: request.query["type"]))
            let body = (try? String(decoding: JSONEncoder().encode(page), as: UTF8.self)) ?? "{}"
            return .json(200, body)

        // ── AN OWNER'S PHONE FLIPS "MAKE NO INTERNET CALLS" ──────────────
        //
        // `POST /api/network/switch`. SIGNED PHONES ONLY, and the OWNER'S:
        // the gate runs first (host, PIN, signature, and the device's role;
        // the shared rule answers `owner` for a route its table does not
        // name, so a manager's phone gets the signed `role-scope` 403 there).
        // The answer is SIGNED BACK on every status a phone acts on, so it
        // shows "Done" only when this Mac really said so.
        case (_, false) where request.method == "POST" && host.networkSwitch != nil && path == Self.networkSwitchPath:
            if let refused = await pinGate(request) { return refused }
            // NOT an API token: `pinGate` lets a token-scoped request through
            // without verifying any device signature, and `isSigned` only
            // says the header is THERE. No token scope names this route today;
            // this keeps it so if one ever does (review, Nov 23).
            guard !request.tokenScoped, LanDevices.isSigned(request.headers), let id = request.headers["x-khayt-device"] else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.networkSwitch!(request.body, host.devices.name(of: id) ?? "")
            return signedForPhone(.json(status, body), request)

        // ── A PHONE SAYS THE BED IS CLEAR ────────────────────────────────
        //
        // `POST /api/printer/{machineId}/bed-clear`: the phone's "Bed is
        // clear" and "Taken off". SIGNED PHONES ONLY, like the commands below:
        // it changes what the dispatcher may offer next. The gate runs first
        // (host, PIN, and the device's ROLE: `machines:control` in
        // `lib/device-roles.js`, so a viewer's phone is refused there).
        case (_, false) where request.method == "POST" && host.bedClear != nil
                && Self.bedClearPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            // `!tokenScoped`: an API token skips the signature check in
            // `pinGate`, so a route for signed phones refuses one itself
            // (Nov 26 review, L5).
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.bedClear!(Self.bedClearPath(path)!)
            return .json(status, body)

        // ── A PHONE KEEPS A PRINTER'S CAMERA AWAKE ───────────────────────
        //
        // `POST /api/machines/{machineId}/camera/awake`: a 90-second lease,
        // renewed by the phone every 45 while its camera page is open
        // (`Shop+PhoneCamera.swift`). SIGNED PHONES ONLY; the gate's role
        // check asks `machines:read` (`lib/device-roles.js`). Answers are
        // signed back: the phone acts on `needed:false` by stopping.
        case (_, false) where request.method == "POST" && host.cameraAwake != nil
                && Self.cameraAwakePath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.cameraAwake!(Self.cameraAwakePath(path)!)
            return signedForPhone(.json(status, body), request)

        // ── A PHONE FAILS A JOB AT QC ────────────────────────────────────
        //
        // `POST /api/orders/{id}/qc-fail`, as `lib/lan-server.js` serves it:
        // the failure, its waste row, the grams off the shelf and the ending
        // the shop's QC setting decides, in one write (`Shop+PhoneQcFail`).
        // SIGNED PHONES ONLY; the gate's role check asks `orders:write`. An
        // Idempotency-Key is REQUIRED: a retry without one would fail the job
        // a second time, or be refused for its own success. Refusals and a
        // busy book are not kept, so a retry after the shop changed its
        // setting is judged again. Every answer is signed back.
        case (_, false) where request.method == "POST" && host.qcFail != nil
                && Self.qcFailPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            guard request.headers["idempotency-key"] != nil else {
                return signedForPhone(.json(400, #"{"error":"An Idempotency-Key header is required.","code":"idempotency_key_required"}"#), request)
            }
            let id = Self.qcFailPath(path)!
            let answer = await once(request, path: Self.routePath(request.path)) {
                let (status, body) = await self.host.qcFail!(id, request.body)
                var out = Response.json(status, body)
                if status == 503 { out.headers["Retry-After"] = "2" }
                if status != 200 { out.headers[Self.notKeptHeader] = "1" }
                return out
            }
            return signedForPhone(answer, request)

        // `GET /api/orders/{id}/timelapse`: whether the job has a
        // time-lapse on its printer, kept or not. SIGNED PHONES ONLY (an API
        // token's `orders:read` does not open it: the answer holds a
        // printer's address). The gate's role check asks `orders:read`.
        case (_, true) where request.method == "GET" && host.timelapse != nil && Self.timelapseReadPath(Self.encodedRoutePath(request)) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                // NOT signed: nothing on this path verified a signature (a token skips pinGate's check), and a
                // reply MAC over a nonce the caller chose would hand it a signature under another phone's key.
                // The desktop signs only a verified device too (#3411 review).
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.timelapse!(Self.timelapseReadPath(Self.encodedRoutePath(request))!)
            // SIGNED BACK. The answer carries `url`, which the phone opens:
            // unsigned, anything on the Wi-Fi answering in the Mac's place
            // could hand the phone any address (iPhone lane's review).
            return signedForPhone(.json(status, body), request)

        // `POST /api/orders/{id}/timelapse/keep`: the Mac copies the video
        // from the printer into the job's files. It writes the job and up to
        // 150 MB of disk, so: a signed phone, and `orders:write`
        // (`lib/device-roles.js`), the phone's orders/edit.
        case (_, false) where request.method == "POST" && host.keepTimelapse != nil && Self.timelapseKeepPath(Self.encodedRoutePath(request)) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)   // unsigned: see the GET above
            }
            // No body is taken, as on the desktop (lib/lan-server.js): the phone sends none, so
            // nothing in a request can name a file. Signed, as every answer here is.
            if !request.body.isEmpty {
                return signedForPhone(.json(413, #"{"ok":false,"reason":"no-body-expected"}"#), request)
            }
            if let type = request.headers["content-type"]?.trimmingCharacters(in: .whitespaces), !type.isEmpty,
               !Self.isJSONType(type) {
                return signedForPhone(.json(415, #"{"ok":false,"reason":"unsupported-type"}"#), request)
            }
            let (status, body) = await host.keepTimelapse!(Self.timelapseKeepPath(Self.encodedRoutePath(request))!)
            return signedForPhone(.json(status, body), request)

        // `POST /api/orders/{id}/duplicate`: another of a job, built HERE by
        // the shop's own rule (`DuplicateJob`), the phone naming only the job
        // and at most its name, due day and machine. A signed, enrolled phone
        // only: the PIN alone or an API token is 403 device-key-required.
        // The gate asks `orders:write`, or `quote:write` for a quote's copy
        // (and for a job it cannot find). EVERY answer is signed over this
        // request's nonce, the idempotency layer's own too: a replayed 201
        // must read as the copy made, never as "unknown" (Fable H1 on #3373).
        // A book not read yet is 503 busy, never kept for the key.
        case (_, false) where request.method == "POST" && host.duplicate != nil && Self.duplicatePath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let jobId = Self.duplicatePath(path)!
            let copy = host.duplicate!
            let answer = await once(request, path: path) {
                let (status, body) = await copy(jobId, request.body, request.tokenScoped)
                var response = Response.json(status, body)
                if status == 503 { response.headers["Retry-After"] = "2" }
                return response
            }
            return signedForPhone(answer, request)

        // `GET /api/printer/{machineId}/trays`: the spool tags the heads
        // read, each matched against the shelf. SIGNED PHONES ONLY (never an
        // API token, never the PIN alone): the answer names the shop's
        // spools. The gate's role check asks `inventory:read`.
        case (_, true) where request.method == "GET" && host.trays != nil && Self.trayReadPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.trays!(Self.trayReadPath(path)!)
            // Signed back: the phone offers a spool to link on this answer,
            // so it must know the Mac said it and nothing on the Wi-Fi did.
            return signedForPhone(.json(status, body), request)

        // `POST /api/printer/{machineId}/trays/{head}/spool`: which spool is
        // in that head. It writes the machine's record and may add one spool,
        // so: a signed phone, and `inventory:write` (`lib/device-roles.js`),
        // which a viewer's phone does not hold.
        case (_, false) where request.method == "POST" && host.linkTray != nil && Self.trayLinkPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let asked = Self.trayLinkPath(path)!
            // Idempotency-Key: a retry replays the first answer instead of
            // adding a second spool (`once`, review M3).
            let answer = await once(request, path: path) {
                let (status, body) = await host.linkTray!(asked.id, asked.head, request.body)
                return .json(status, body)
            }
            return signedForPhone(answer, request)

        // ── PRINTED OUTSIDE KHAYT, FROM A PHONE (page 29, frame 6) ───────
        //
        // SIGNED PHONES ONLY, like bed-clear: the gate asks the device's role
        // (`machines:read`, `orders:write` in `lib/device-roles.js`), and a
        // bare PIN or an API token is refused here. Answers are signed back.
        case (_, true) where host.printedOutsideReads != nil && Self.historyPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            return signedForPhone(await printedOutsideHistory(Self.historyPath(path)!), request)
        case (_, false) where request.method == "POST" && host.printedOutsideReads != nil
                && Self.printedOutsidePath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            // Through `once`, after the gate: the phone sends an Idempotency-Key
            // with it (iPhone L15), and a retry replays the first answer.
            let orderId = Self.printedOutsidePath(path)!
            let answer = await once(request, path: Self.routePath(request.path)) {
                await printedOutsideKeep(request, orderId: orderId)
            }
            return signedForPhone(answer, request)

        // ── A PHONE SENDS A JOB'S FILE TO A PRINTER (`Shop+PhonePrinterSend`) ──
        //
        // SIGNED PHONES ONLY, like the commands below: a send may start a
        // print. The gate runs first (host, PIN, and the device's ROLE:
        // `machines:control` and the shop's per-printer "send"); an API token
        // skips the signature check there, so it is refused here.
        case (_, true) where host.printerFiles != nil && Self.printerFilesPath(path) != nil,
             (_, false) where host.printerSend != nil && request.method == "POST" && Self.printerSendPath(path) != nil,
             (_, true) where host.printerSendStatus != nil && Self.printerSendStatusPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let who = "device:" + (request.headers["x-khayt-device"] ?? "")
            let (status, body): (Int, String)
            if let id = Self.printerFilesPath(path) {
                (status, body) = await host.printerFiles!(id, request.query["job"])
            } else if let id = Self.printerSendPath(path) {
                // At most 4 KB, read as one JSON value; `readBody` does the rest.
                let value = request.body.count <= 4096 ? Self.body(request.body) : nil
                (status, body) = await host.printerSend!(id, value, who)
            } else {
                (status, body) = await host.printerSendStatus!(Self.printerSendStatusPath(path)!, who)
            }
            return signedForPhone(.json(status, body), request)

        // ── A PHONE TELLS A PRINTER WHAT TO DO ───────────────────────────
        //
        // SIGNED PHONES ONLY. Every other phone route also opens to the owner
        // PIN sent bare; this one moves a machine mid-print, so it takes the
        // enrolled device's signature (`LanDevices`) and nothing less. The
        // gate still runs first, for the host check and the PIN being set.
        case (_, false) where request.method == "POST" && host.printerCommand != nil
                && Self.printerPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            guard LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (id, verb) = Self.printerPath(path)!
            let (status, body) = await host.printerCommand!(id, verb)
            return .json(status, body)

        // ── A PHONE ADDS A PHOTO TO A JOB (`Shop+PhonePhotos`) ───────────
        //
        // SIGNED PHONES ONLY, like the printer route: the body is the JPEG
        // itself, and an API token never reaches this.
        case (_, false) where request.method == "POST" && host.addJobPhoto != nil
                && Self.jobPhotoPath(path) != nil:
            if let refused = await pinGate(request) { return refused }
            // `pinGate` lets a token-scoped request through, and `isSigned`
            // only asks whether the device header is THERE, so an API token
            // with any value in that header reached this "signed phones only"
            // route (beta.34 pre-release review). A token never does.
            guard !request.tokenScoped, LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            let (status, body) = await host.addJobPhoto!(Self.jobPhotoPath(path)!, request.body)
            return .json(status, body)

        // ── A PHONE FILES AN EXPENSE WITH ITS RECEIPT (`Shop+PhoneExpense`) ──
        //
        // Signed phones only, as above: the body carries a supplier's paper.
        case ("/api/expense", false) where request.method == "POST" && host.addExpense != nil:
            if let refused = await pinGate(request) { return refused }
            guard LanDevices.isSigned(request.headers) else {
                return .json(403, #"{"ok":false,"reason":"device-key-required"}"#)
            }
            return await once(request, path: path) {
                let (status, body) = await host.addExpense!(request.body)
                var answer = Response.json(status, body)
                // A refusal (a filed return, a lost setting) is NOT kept against the
                // key: the phone keeps its key, and a kept 409 would answer the same
                // draft for 48 h after the owner fixed the cause (#3006 read).
                if status == 409 { answer.headers[Self.notKeptHeader] = "1" }
                return answer
            }

        case (_, true) where host.libraryThumb != nil && Self.libraryPath(path)?.action == "thumb":
            if let refused = await pinGate(request) { return refused }
            guard let found = await host.libraryThumb!(Self.libraryPath(path)!.id) else {
                return .json(404, #"{"error":"no-thumbnail"}"#)
            }
            return Response(status: 200, headers: ["Content-Type": found.1,
                                                   "Cache-Control": "private, max-age=300"], body: found.0)

        case (_, false) where request.method == "POST" && host.libraryEstimate != nil
                && Self.libraryPath(path)?.action == "estimate":
            if let refused = await pinGate(request) { return refused }
            guard libraryMeasuring < Self.maxLibraryMeasuring else {
                var busy = Response.json(503, #"{"ok":false,"reason":"busy"}"#)
                busy.headers["Retry-After"] = "5"
                return busy
            }
            libraryMeasuring += 1
            defer { libraryMeasuring -= 1 }
            let plate = request.query["plate"].flatMap { Int($0) }
            let qty = Int(request.query["qty"] ?? "1") ?? 1
            let (status, body) = await host.libraryEstimate!(Self.libraryPath(path)!.id, plate, qty)
            return .json(status, body)

        case (_, true) where Self.trackingPath(path) != nil:
            return await trackingPage(request, id: Self.trackingPath(path)!, store: store)

        // The other app's address for the same page, behind the same token.
        case (_, true) where Self.statusPath(path) != nil:
            return await trackingPage(request, id: Self.statusPath(path)!, store: store)

        case (Self.storefrontHookPath + "salla", false) where request.method == "POST":
            return await storefrontHook(request, source: "salla")

        case (Self.storefrontHookPath + "zid", false) where request.method == "POST":
            return await storefrontHook(request, source: "zid")

        case (_, false) where request.method == "POST" && Self.carrierHookId(path) != nil:
            return await carrierHook(request, carrier: Self.carrierHookId(path)!)

        case ("/api/survey", false) where request.method == "POST":
            return await surveySubmit(request)

        case ("/calendar.ics", true):
            return await calendar(request, store: store)

        case ("/api/intake/estimate", false) where request.method == "POST":
            return await estimate(request, store: store)

        case ("/api/intake", false) where request.method == "POST":
            return await intakeSubmit(request, store: store)

        case ("/manifest.json", true):
            let body = (try? await engine.lanManifestBody(store: store)) ?? "{}"
            return Response(status: 200, headers: ["Content-Type": "application/manifest+json"], body: Data(body.utf8))

        case ("/sw.js", true):
            let js = (try? await engine.lanServiceWorker()) ?? ""
            return Response(status: 200,
                            headers: ["Content-Type": "application/javascript", "Service-Worker-Allowed": "/"],
                            body: Data(js.utf8))

        // ── KHAYT AS A PRINTER IN THE SLICER (`LanServer+SlicerUpload`) ──
        //
        // The two OctoPrint routes a slicer's "Send" uses. While the shop has
        // not switched them on they are not here: the default 404 below.
        case ("/api/version", true) where host.slicerKey() != nil:
            return await slicerVersion(request)

        case ("/api/files/local", false) where request.method == "POST" && host.slicerKey() != nil:
            return await slicerUpload(request)

        case ("/icon-192.png", true), ("/icon-512.png", true), ("/icon-maskable-512.png", true):
            let name = String(path.dropFirst())
            // The size the manifest asked for — not one file for all three.
            let png = host.icon(name) ?? Self.onePixel
            return Response(status: 200,
                            headers: ["Content-Type": "image/png", "Cache-Control": "public, max-age=86400"],
                            body: png)

        default:
            let body = (try? await engine.lanNotFoundBody(endpoints: Self.endpoints))
                ?? #"{"error":"Not found"}"#
            return .json(404, body)
        }
    }

    // MARK: - The intake form

    /// `GET /intake`. A visitor with a live session gets the form; one without
    /// gets the form AND a session cookie, unless this address has opened the
    /// form too often, which gets the "too many requests" page.
    private func intakePage(_ request: Request, store: JSONValue) async -> Response {
        let engine = host.engine
        let now = host.now()
        // The upload widget is offered exactly when the shop turned public
        // pricing on — which is also exactly when `/api/intake/estimate` will
        // answer. A widget whose request would be refused is worse than none.
        let page = (try? await engine.lanIntakePage(store: store,
                                                    quoteEnabled: Self.quotingIsOn(host.store()))) ?? ""
        let limits = try? await engine.lanIntakeLimits()
        if hasSession(request, now: now, sessionMs: limits?.SESSION_MS ?? 14_400_000) {
            return .html(200, page, extra: ["Cache-Control": "no-cache"])
        }
        let allowed = await rateStep(\.grants, request, now: now, limit: Int(limits?.SESSION_GRANT_LIMIT ?? 40))
        guard allowed else {
            let tooMany = (try? await engine.lanIntakeTooManyPage()) ?? ""
            return .html(429, tooMany)
        }
        let token = grantSession(ip: request.remote, now: now, sessionMs: limits?.SESSION_MS ?? 14_400_000)
        let cookie = "\(limits?.COOKIE ?? "khayt_intake")=\(token); HttpOnly; Path=/; SameSite=Lax; Max-Age=\(Int((limits?.SESSION_MS ?? 14_400_000) / 1000))"
        return .html(200, page, extra: ["Cache-Control": "no-cache", "Set-Cookie": cookie])
    }

    /// `POST /api/intake`. The gate is the session cookie (or the legacy
    /// intake token header); then the submission rate; then the rule; then
    /// the book. The answers, in that order, are the Node server's.
    private func intakeSubmit(_ request: Request, store: JSONValue) async -> Response {
        let engine = host.engine
        let now = host.now()
        let limits = try? await engine.lanIntakeLimits()
        // NOT the owner PIN, unlike the estimate: a submission records the
        // CUSTOMER's own consent (PDPL) to the notice they were shown, and a
        // shop filing from its phone cannot truthfully give it for them. The
        // phone quotes through the estimate and its own order path instead.
        guard hasSession(request, now: now, sessionMs: limits?.SESSION_MS ?? 14_400_000) || hasIntakeToken(request) else {
            return .open(401, #"{"error":"Unauthorized"}"#)
        }
        let allowed = await rateStep(\.submits, request, now: now, limit: Int(limits?.SUBMIT_LIMIT ?? 20))
        guard allowed else {
            return .open(429, #"{"error":"Too many submissions — try again later"}"#)
        }
        guard let body = Self.body(request.body), case .object = body else {
            return .open(400, #"{"error":"Invalid request — please check your submission and try again"}"#)
        }
        var shopName = "this shop"
        if case .object(let settings)? = host.store()["settings"], case .string(let name)? = settings["shopName"],
           !name.isEmpty { shopName = name }
        var estimateRef: String?
        if case .object(let posted) = body, case .string(let ref)? = posted["estimateRef"] { estimateRef = ref }
        let priced = recallQuote(estimateRef, ip: request.remote, now: now)
        guard let outcome = try? await engine.lanIntakeSubmission(body: body, shopName: shopName, id: host.mintId(),
                                                                  nowIso: Self.isoNow(now), quoted: priced) else {
            return .open(500, #"{"error":"The shop could not record your request right now. Please try again shortly."}"#)
        }
        guard outcome.ok, let entry = outcome.entry else {
            let error = outcome.error ?? "Invalid request"
            let escaped = (try? String(decoding: JSONEncoder().encode(error), as: UTF8.self)) ?? "\"Invalid request\""
            return .open(Int(outcome.status ?? 400), "{\"error\":\(escaped)}")
        }
        do { try await host.record(entry) } catch is IntakeFull {
            return .open(503, #"{"error":"The shop is not taking new requests right now. Please try again later."}"#)
        } catch {
            return .open(500, #"{"error":"The shop could not record your request right now. Please try again shortly."}"#)
        }
        return .open(200, #"{"ok":true}"#)
    }

    private func hasSession(_ request: Request, now: Date, sessionMs: Double) -> Bool {
        let cookies = Self.cookies(request.headers["cookie"] ?? "")
        guard let token = cookies["khayt_intake"], let session = sessions[token] else { return false }
        if now.timeIntervalSince(session.created) * 1000 > sessionMs {
            sessions.removeValue(forKey: token)
            return false
        }
        if !session.ip.isEmpty, session.ip != request.remote { return false }
        return true
    }

    /// Would the estimate route let this visitor in — the owner PIN, an
    /// intake session from this address, or the intake token — judged from
    /// the HEAD alone, so a large body is refused before it is read. The
    /// route asks again.
    func mayUploadLarge(headers: [String: String], remote: String) async -> Bool {
        await largeUploadRefusal(headers: headers, remote: remote) == nil
    }

    /// Nil when the head may send its large body; the answer otherwise.
    ///
    /// The owner PIN was never tried here, so the shop's own phone quoting a
    /// model over a megabyte was refused 401 by the head while the same PIN
    /// opened the route for a smaller one (alpha.63 review). It is tried
    /// exactly when the route tries it — when a PIN is SENT — and a wrong one
    /// is counted here, once: the request ends at the head and the route never
    /// runs to count it again. A locked-out PIN answers 429, as `pinGate` does.
    func largeUploadRefusal(headers: [String: String], remote: String) async -> Response? {
        let probe = Request(method: "POST", path: "/api/intake/estimate", query: [:],
                            headers: headers, body: Data(), remote: remote)
        if probe.headers["x-khayt-pin"] != nil || LanDevices.isSigned(probe.headers) {
            return await pinGate(probe, headOnly: true).map(Self.openToAnyOrigin)
        }
        let limits = try? await host.engine.lanIntakeLimits()
        guard hasIntakeToken(probe) || hasSession(probe, now: host.now(), sessionMs: limits?.SESSION_MS ?? 14_400_000) else {
            return .open(401, #"{"error":"Unauthorized"}"#)
        }
        // The visitor's hourly allowance, LOOKED AT from the head and not
        // spent (the route spends it): a visitor already at the limit is
        // refused before 32 MB is read (LAN audit, Dec 6, item 5).
        if estimatesSpent(probe, now: host.now()) { return .open(429, #"{"error":"Too many estimates — try again later"}"#) }
        return nil
    }

    /// `POST /api/devices` once phones pair by number: the shared fixture's body.
    nonisolated static let pinPairingRetiredBody =
        #"{"reason":"pin-pairing-retired","error":"This computer pairs phones by number only."}"#

    /// Pairing a phone with the PIN is retired whenever pairing by number is
    /// on for this server: one switch, so a developer who turns the code
    /// path off gets the PIN path back rather than no way to pair at all.
    /// A server with no code-pairing window wired cannot pair by number, so
    /// it keeps the PIN path too.
    var pinPairingRetired: Bool {
        guard let window = host.phonePairing else { return false }
        return window.enabledHere ?? LanConnectorPairing.phoneCodeEnabled
    }

    /// The date phones on the PIN must pair by number by: the Shop's stamp,
    /// held for this server's life (#3106 review 3).
    var pinPhonesUntil: String? { host.pinPhonesUntil }

    /// An owner route's refusal, readable by the intake page's origin like
    /// every other intake answer.
    nonisolated static func openToAnyOrigin(_ response: Response) -> Response {
        var out = response
        out.headers["Access-Control-Allow-Origin"] = "*"
        return out
    }

    private func hasIntakeToken(_ request: Request) -> Bool {
        guard !host.intakeToken.isEmpty else { return false }
        let provided = (request.headers["x-khayt-intake-token"] ?? "").trimmingCharacters(in: .whitespaces)
        return !provided.isEmpty && Self.constantTimeEqual(provided, host.intakeToken)
    }

    /// The most intake sessions held at once.
    nonisolated static let maxIntakeSessions = 500
    /// The most intake sessions one visitor (`throttleKey`, its full on-link
    /// address) holds at once. Loopback is exempt (see `grantSession`).
    nonisolated static let maxSessionsPerVisitor = 20

    /// The sessions with room made for one more from `ip` (see `grantSession`).
    nonisolated static func makingRoom(_ sessions: [String: (created: Date, ip: String)], for ip: String,
                                       onLink: [LanOnLink.Prefix] = LanOnLink.prefixes())
        -> [String: (created: Date, ip: String)] {
        var out = sessions
        // Per visitor first: one address keeps at most `maxSessionsPerVisitor`,
        // its own oldest going, so it cannot push everyone else's out.
        //
        // By its FULL on-link address (`throttleKey`), not its /64 (#3103
        // re-check): every phone on the shop's Wi-Fi shares fe80::/64, so a
        // /64 cap made all of them one visitor that one device could empty.
        // Loopback has no per-visitor cap at all: a tunnel or proxy on this
        // Mac brings every customer in from 127.0.0.1 or ::1, so it is not one
        // visitor; only the global cap bounds it. The interfaces are read once
        // (`onLink`), not once per stored session.
        if !isLoopback(ip) {
            let visitor = throttleKey(ip, onLink: onLink)
            let mine = out.filter { throttleKey($0.value.ip, onLink: onLink) == visitor }
            if mine.count >= maxSessionsPerVisitor,
               let oldest = mine.min(by: { $0.value.created < $1.value.created })?.key {
                out.removeValue(forKey: oldest)
            }
        }
        // At the global cap, the oldest session of the /64 holding the most
        // goes: a stranger minting addresses fills only its own prefix.
        if out.count >= maxIntakeSessions {
            let byVisitor = Dictionary(grouping: out, by: { guessKey($0.value.ip) })
            if let biggest = byVisitor.max(by: { $0.value.count < $1.value.count })?.value,
               let oldest = biggest.min(by: { $0.value.created < $1.value.created })?.key {
                out.removeValue(forKey: oldest)
            }
        }
        return out
    }


    /// The most intake-form requests waiting at once; past it the form is
    /// refused (503) until the shop works through them (LAN audit, Dec 6).
    nonisolated static let maxWaitingFromIntake = 500

    /// Requests the intake form left in the waiting list and nobody has
    /// taken yet (`lib/lan-intake.js`: `source: 'intake_form'`, `status: 'active'`).
    nonisolated static func waitingFromIntake(_ list: [JSONValue]) -> Int {
        list.reduce(0) { n, row in
            guard case .object(let o) = row, o["source"] == .string("intake_form"), o["status"] == .string("active") else { return n }
            return n + 1
        }
    }

    /// The intake form is full: refused, nothing written.
    struct IntakeFull: Error {}

    private func grantSession(ip: String, now: Date, sessionMs: Double) -> String {
        // Sessions only ever expired when their own token came back; sweep on
        // grant, as the Node server learned to.
        sessions = sessions.filter { now.timeIntervalSince($0.value.created) * 1000 <= sessionMs }
        // Capped (LAN audit, Dec 6): a visitor rotating addresses could
        // otherwise grow the map without bound inside one session lifetime.
        // The oldest go first.
        sessions = Self.makingRoom(sessions, for: ip)
        let token = host.token()
        sessions[token] = (created: now, ip: ip)
        return token
    }

    func sweep(_ map: inout [String: KhaytEngine.LanFailures], now: Date) {
        guard map.count > Self.maxFailureKeys else { return }
        let ms = now.timeIntervalSince1970 * 1000
        map = map.filter { $0.value.resetAt > ms }
        while map.count > Self.maxFailureKeys, let any = map.keys.first { map.removeValue(forKey: any) }
    }

    nonisolated static func cookies(_ header: String) -> [String: String] {
        var out: [String: String] = [:]
        for part in header.split(separator: ";") {
            let pair = part.trimmingCharacters(in: .whitespaces)
            guard let eq = pair.firstIndex(of: "=") else { continue }
            out[String(pair[..<eq])] = String(pair[pair.index(after: eq)...])
        }
        return out
    }

    /// The shop's clock as JavaScript's `toISOString()` prints it.
    nonisolated static func isoNow(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: date)
    }

    /// `prefix-<ms since epoch>-<4 hex>` — the Node server's `uniqueLanId`.
    nonisolated static func uniqueId(_ prefix: String) -> String {
        let ms = Int(Date().timeIntervalSince1970 * 1000)
        let hex = String(format: "%04x", Int(UInt16.random(in: 0...UInt16.max)))
        return "\(prefix)-\(ms)-\(hex)"
    }

    nonisolated static func randomToken(bytes: Int = 32) -> String {
        (0..<bytes).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }

    // MARK: - The customer's quote

    /// `/order/<id>/quote` → the id, with only the characters the Node route keeps.
    nonisolated static func quotePath(_ path: String) -> String? { orderPath(path, suffix: "/quote") }
    nonisolated static func approvePath(_ path: String) -> String? { orderPath(path, suffix: "/approve") }
    nonisolated static func orderPath(_ path: String, suffix: String) -> String? {
        guard path.hasPrefix("/order/"), path.hasSuffix(suffix) else { return nil }
        let raw = String(path.dropFirst("/order/".count).dropLast(suffix.count))
        guard !raw.isEmpty, !raw.contains("/") else { return nil }
        return raw.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    private func order(_ id: String) -> JSONValue? {
        guard case .array(let log)? = host.store()["printLog"] else { return nil }
        return log.first { if case .object(let o) = $0, o["id"] == .string(id) { return true } else { return false } }
    }

    /// `GET /order/:id/quote`: the page a customer approves from, behind the
    /// job's own token — the same four answers as the Node route.
    private func quotePage(_ request: Request, id: String, store: JSONValue) async -> Response {
        let engine = host.engine
        let html: (Int, String) -> Response = { status, body in
            .html(status, body, extra: ["Cache-Control": "no-cache"])
        }
        guard case .object(let order)? = order(id) else {
            return html(404, (try? await engine.lanQuoteNotice("quote_not_found")) ?? "")
        }
        let token = (request.query["token"] ?? "").trimmingCharacters(in: .whitespaces)
        guard case .string(let expected)? = order["quoteApprovalToken"], !expected.isEmpty, !token.isEmpty,
              Self.constantTimeEqual(token, expected) else {
            return html(403, (try? await engine.lanQuoteNotice("invalid_link")) ?? "")
        }
        let status = Shop.plainString(order["status"]) ?? ""
        let hasQuote = Shop.plainBool(order["hasQuote"]) ?? false
        let alreadyApproved = status != "quote" && !(status == "on_hold" && hasQuote)
        let today = Self.localDay(host.now())
        var expired = false
        if !alreadyApproved {
            expired = (try? await engine.lanQuoteExpired(order: .object(order), today: today)) ?? false
        }
        let shopName = (try? await engine.lanQuoteShopName(store: store)) ?? "Khayt"
        // The JOB's currency: a quote in dollars said its figure in the shop's riyals.
        let book = quoteBook
        let currency = PortalPaymentQuestion.quoteCurrency(.object(order), settings: Shop.settings(book),
                                                           clients: Shop.rows(book, "clients"))
        let page = (try? await engine.lanQuotePage(order: .object(order), shopName: shopName,
                                                    approvePath: "/order/\(id)/approve", approvalToken: expected,
                                                    alreadyApproved: alreadyApproved, expired: expired,
                                                    currencyLabel: currency, lang: quoteLang(order))) ?? ""
        return html(200, page)
    }

    /// The book WITH the shop's customers. `host.store()` has none (it is what
    /// a phone may be handed), so a customer's own currency and language were
    /// never found here.
    private var quoteBook: [String: JSONValue] { host.restBook?() ?? host.store() }

    /// The customer's language, else the shop's (`lib/lan-quote-page.js
    /// pageLang`): only the sentences about the price are translated.
    private func quoteLang(_ order: [String: JSONValue]) -> String {
        let book = quoteBook
        let customer = order["clientId"].flatMap { id in
            Shop.rows(book, "clients").compactMap(Shop.asObject).first { $0["id"] == id }
        }
        if let own = Shop.plainString(customer?["messageLang"]), !own.isEmpty { return own }
        if let shops = Shop.plainString(Shop.settings(book)["lang"]), !shops.isEmpty { return shops }
        return "en"
    }

    /// `POST /order/:id/approve`: the customer's yes. Decided on the book as
    /// it is, then applied inside the write on the newest book.
    private func quoteApprove(_ request: Request, id: String, store: JSONValue) async -> Response {
        let engine = host.engine
        var parsed: [String: JSONValue] = [:]
        let trimmed = String(decoding: request.body, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            guard let body = Self.body(request.body), case .object(let o) = body else {
                return .json(400, #"{"error":"Invalid JSON"}"#)
            }
            parsed = o
        }
        if case .string(let action)? = parsed["action"], action != "approve" {
            return .json(400, #"{"error":"Invalid action"}"#)
        }
        guard case .object(let order)? = order(id) else {
            return .html(404, (try? await engine.lanQuoteNotice("order_not_found")) ?? "")
        }
        var token = (request.query["token"] ?? "")
        if token.isEmpty, case .string(let t)? = parsed["approvalToken"] { token = t }
        token = token.trimmingCharacters(in: .whitespaces)
        guard case .string(let expected)? = order["quoteApprovalToken"], !expected.isEmpty, !token.isEmpty,
              Self.constantTimeEqual(token, expected) else {
            return .html(403, (try? await engine.lanQuoteNotice("invalid_link_approve")) ?? "")
        }
        let nowIso = Self.isoNow(host.now())
        // What the page showed: an approval counts only for that price.
        var shown: [String: JSONValue] = [:]
        shown["price"] = parsed["seenPrice"]
        shown["currency"] = parsed["seenCurrency"]
        let seen: JSONValue = .object(shown)
        guard let probe = try? await engine.lanQuoteApply(store: .object(quoteBook), orderId: id, nowIso: nowIso,
                                                             seen: seen), probe.found else {
            return .html(404, (try? await engine.lanQuoteNotice("order_not_found")) ?? "")
        }
        if probe.error == "expired" { return .html(410, (try? await engine.lanQuoteNotice("expired")) ?? "") }
        if probe.error == "price_changed" { return await quotePriceChanged(order) }
        if probe.error != nil { return .html(409, (try? await engine.lanQuoteNotice("cannot_approve")) ?? "") }
        // Inside the write, on the newest book. A refusal there means the job
        // moved underneath the phone; the page the customer sees is still the
        // one the probe decided, as on the Node server.
        // One is said: a price that rose in between is never agreed to.
        do { _ = try await host.approve(id, nowIso, seen) } catch is QuotePriceMoved {
            return await quotePriceChanged(order)
        } catch {
            return .json(500, #"{"error":"The shop could not record your approval right now. Please try again shortly."}"#)
        }
        var project = id
        if case .object(let approved)? = probe.order, let p = Shop.plainString(approved["project"]), !p.isEmpty { project = p }
        let page = (try? await engine.lanQuoteNotice("approved", project: project)) ?? ""
        return .html(200, page)
    }

    /// 412: the quote changed since the customer opened it. Their page says so
    /// and loads again with the new price.
    private func quotePriceChanged(_ order: [String: JSONValue]) async -> Response {
        .html(412, (try? await host.engine.lanQuoteNotice("price_changed", lang: quoteLang(order))) ?? "")
    }

    // MARK: - The customer's order page

    /// `/order/<id>`, `/order/<id>/status`, with or without a trailing slash —
    /// the id as the Node route keeps it. Not `/quote` or `/approve`.
    nonisolated static func trackingPath(_ path: String) -> String? {
        guard path.hasPrefix("/order/") else { return nil }
        var raw = String(path.dropFirst("/order/".count))
        if raw.hasSuffix("/") { raw.removeLast() }
        if raw.hasSuffix("/status") { raw = String(raw.dropLast("/status".count)) }
        guard !raw.isEmpty, !raw.contains("/") else { return nil }
        return raw.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    /// `/status/<id>` and `/status/<id>.html` — the address the OTHER app gives
    /// a customer for the same page.
    ///
    /// The Node server writes a status page to disk per order and serves it
    /// from there; this app draws the live one at `/order/<id>/status`. Same
    /// page to the customer, same tracking token in front of it, different
    /// address — so a link a shop had already sent out, or copied from the
    /// other app, answered 404 here.
    ///
    /// The `.html` suffix is stripped because Node strips it, and a customer
    /// who has the link has whichever form was generated.
    /// `/api/library/{id}/{action}`, with the id as the path decoded it.
    nonisolated static func libraryPath(_ path: String) -> (id: String, action: String)? {
        guard path.hasPrefix("/api/library/") else { return nil }
        let parts = path.dropFirst("/api/library/".count).split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, ["thumb", "estimate"].contains(String(parts[1])) else { return nil }
        return (String(parts[0]), String(parts[1]))
    }

    nonisolated static func statusPath(_ path: String) -> String? {
        guard path.hasPrefix("/status/") else { return nil }
        var raw = String(path.dropFirst("/status/".count))
        if raw.hasSuffix("/") { raw.removeLast() }
        if raw.lowercased().hasSuffix(".html") { raw = String(raw.dropLast(5)) }
        guard !raw.isEmpty, !raw.contains("/") else { return nil }
        let id = raw.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
        return id.isEmpty ? nil : id
    }

    /// `GET /order/:id`: a quote is sent to its quote page; anything else is
    /// the tracking page behind the order's tracking token.
    private func trackingPage(_ request: Request, id: String, store: JSONValue) async -> Response {
        let engine = host.engine
        let html: (Int, String) -> Response = { status, body in
            .html(status, body, extra: ["Cache-Control": "no-cache"])
        }
        guard case .object(let order)? = order(id) else {
            return html(404, (try? await engine.lanOrderNotice("order_not_found")) ?? "")
        }
        if Shop.plainString(order["status"]) == "quote" {
            return Response(status: 302, headers: ["Location": "/order/\(id)/quote", "Cache-Control": "no-cache"])
        }
        let token = (request.query["token"] ?? "").trimmingCharacters(in: .whitespaces)
        guard case .string(let expected)? = order["trackingToken"], !expected.isEmpty, !token.isEmpty,
              Self.constantTimeEqual(token, expected) else {
            return html(403, (try? await engine.lanOrderNotice("invalid_tracking_link")) ?? "")
        }
        let page = (try? await engine.lanTrackingPage(order: .object(order), store: store)) ?? ""
        return html(200, page)
    }

    /// `POST /api/survey`: the one public write without a PIN, so it is
    /// rate-limited per address and finds its order by token alone.
    private func surveySubmit(_ request: Request) async -> Response {
        let engine = host.engine
        let now = host.now()
        let limit = (try? await engine.lanSurveyLimit()) ?? 30
        guard await rateStep(\.surveys, request, now: now, limit: limit) else {
            return .open(429, #"{"error":"Too many attempts — try again later"}"#)
        }
        guard let body = Self.body(request.body), case .object = body else {
            return .open(400, #"{"error":"Invalid request"}"#)
        }
        guard let check = try? await engine.lanSurveyCheck(body: body) else {
            return .open(400, #"{"error":"Invalid request"}"#)
        }
        guard check.ok, let token = check.token, let rating = check.rating else {
            let error = check.error ?? "Invalid payload"
            let escaped = (try? String(decoding: JSONEncoder().encode(error), as: UTF8.self)) ?? "\"Invalid payload\""
            return .open(Int(check.status ?? 400), "{\"error\":\(escaped)}")
        }
        do {
            let written = try await host.survey(token, rating, check.comment, Self.isoNow(now))
            guard written else { return .open(404, #"{"error":"Invalid or expired survey token"}"#) }
        } catch {
            return .open(400, #"{"error":"The shop could not record your feedback right now. Please try again shortly."}"#)
        }
        return .open(200, #"{"ok":true}"#)
    }

    // MARK: - Pricing a model the customer uploaded

    /// `POST /api/intake/estimate` — a stranger's file, in, and a number out.
    ///
    /// The order of the refusals is the Node route's, and the order matters:
    /// the off switch is answered BEFORE a single byte is read, because
    /// accepting 32 MB and then saying no turns an off switch into an upload
    /// target. For a body over `maxBody` that promise is kept by
    /// `readRequest`, which asks the off switch and the session from the head
    /// before it reads (it did not, until the Oct 2026 review); a body under a
    /// megabyte is read first, as every route's is, and refused here.
    /// The shop's own ceiling on estimates per visitor per hour.
    func estimatesPerHour() -> Int {
        var perHour = 12
        if case .object(let settings)? = host.store()["settings"],
           case .object(let lan)? = settings["lanApi"], case .object(let cfg)? = lan["intakeQuote"],
           let typed = Shop.plainNumber(cfg["hourlyLimit"]), typed >= 1 {
            // Clamped as a Double first: `Int(1e20)` traps, and this runs on a
            // request anyone on the shop's Wi-Fi can make.
            perHour = typed.isFinite ? Int(min(10_000, typed)) : 10_000
        }
        return perHour
    }

    /// This visitor has used its hourly allowance: looked at, not spent.
    func estimatesSpent(_ request: Request, now: Date) -> Bool {
        guard let rec = estimates[Self.throttleKey(request.remote)] else { return false }
        return rec.resetAt > now.timeIntervalSince1970 * 1000 && rec.count >= Double(estimatesPerHour())
    }

    private func estimate(_ request: Request, store: JSONValue) async -> Response {
        let engine = host.engine
        let now = host.now()
        let limits = try? await engine.lanIntakeLimits()
        // A PIN that is sent is the PIN's answer, whatever else came with it:
        // locked out is 429 and a wrong one 401, as on every owner route.
        let owner: Bool
        switch await ownerPinRefusal(request) {
        case .some(.some(let refused)): return Self.openToAnyOrigin(refused)
        case .some(.none): owner = true
        case .none: owner = false
        }
        guard owner || hasSession(request, now: now, sessionMs: limits?.SESSION_MS ?? 14_400_000) || hasIntakeToken(request) else {
            return .open(401, #"{"error":"Unauthorized"}"#)
        }
        let perHour = estimatesPerHour()
        // The owner's own phone is not a visitor: its quotes do not spend a
        // customer's hourly allowance. The PIN lockout and `maxMeasuring`
        // still bound it.
        if !owner, !(await rateStep(\.estimates, request, now: now, limit: perHour)) {
            return .open(429, #"{"error":"Too many estimates — try again later"}"#)
        }
        guard Self.quotingIsOn(host.store()) else {
            return .open(403, #"{"ok":false,"reason":"off"}"#)
        }
        // The name is only ever used to pick a reader — never to open, write or
        // serve anything — so its extension is all that is kept.
        let ext = Self.uploadExtension(request.query["name"] ?? "")
        guard Self.readableUploads.contains(ext) else {
            return .open(400, #"{"ok":false,"reason":"unsupported"}"#)
        }
        guard request.body.count <= Self.maxUpload else {
            return .open(413, #"{"ok":false,"reason":"too-large"}"#)
        }
        guard !request.body.isEmpty else {
            return .open(400, #"{"ok":false,"reason":"no-numbers"}"#)
        }
        guard measuring < Self.maxMeasuring else {
            return .open(503, #"{"ok":false,"reason":"busy"}"#)
        }
        // ── THE SLOT IS TAKEN BEFORE THE FIRST AWAIT ──────────────────────
        //
        // It was taken after the scan below, which awaits the engine — so any
        // number of requests could pass the check above while the first was
        // still being scanned, and the cap of three meant nothing to a burst.
        // Taken here, with no suspension between the check and the claim, and
        // given back on every path out by the `defer`. Oct 2026 review.
        measuring += 1
        defer { measuring -= 1 }
        // ── LOOKED AT BEFORE IT IS USED ───────────────────────────────────
        //
        // The file is about to be measured, and where the shop has turned
        // slicing on it will be written down and handed to a native binary.
        // So it is inspected first: is it the kind of file its name claims,
        // does an archive name members outside where it would be opened, does
        // it expand out of all proportion. The judgement is the shared rule's.
        //
        // What this does NOT promise is stated where the shop reads it: a
        // parser bug in somebody else's C++ is not something a structural
        // check can see.
        let facts = Self.uploadFacts(request.body, ext: ext)
        if let verdict = try? await engine.scanUpload(ext: ext, size: request.body.count,
                                                      header: facts.header, entries: facts.entries),
           !verdict.ok {
            let reason = verdict.reason ?? "refused"
            let escaped = (try? String(decoding: JSONEncoder().encode(reason), as: UTF8.self)) ?? "\"refused\""
            return .open(400, "{\"ok\":false,\"reason\":\(escaped)}")
        }

        // What the file says it is: a sliced file is taken at the slicer's own
        // figures, a mesh is measured here.
        let intake: JSONValue?
        if ext == "gcode" || ext == "gco" {
            intake = try? await engine.gcodeIntake(text: String(decoding: request.body, as: UTF8.self))
        } else if let sliced = await host.sliceUpload(request.body, ext) {
            // THE SLICER'S OWN FIGURES, where the shop has asked for them.
            // Geometry cannot know about purge — on the shop's four-colour
            // dragon the slicer said 57 g where the shape said 13 — so when
            // there is a real answer to be had, it wins.
            intake = sliced
        } else {
            // OFF the main actor, and with the inflate capped at 250× what
            // was sent: a small deflate bomb measured here froze the shop's
            // window, and `maxMeasuring` meant nothing while every
            // measurement queued on the one thread. Sep 2026 scan.
            //
            // ── AND OFF THE COOPERATIVE POOL ──────────────────────────────
            //
            // It ran in `Task.detached`, which is the same small pool every
            // `await` in the app resumes on — one thread per core. Reading a
            // model is seconds of synchronous work, and three at once (the
            // cap) on a three-core machine took EVERY thread: the engine, the
            // other requests and the window's own tasks waited until the
            // meshes were done. On CI's three-core runner a test that held its
            // measurements open hung the whole suite for six hours, because
            // the code that would have let them go needed a pool thread too.
            // A queue of its own spends dispatch's threads, not the pool's.
            // Oct 2026.
            let measure = host.measure
            let body = request.body
            let budget = min(max(body.count, 1) * 250, LanServer.maxInflate)
            intake = await withCheckedContinuation { (done: CheckedContinuation<JSONValue?, Never>) in
                LanServer.measureQueue.async {
                    let measured = try? Zip.$inflateBudget.withValue(budget) { try measure(body, ext) }
                    done.resume(returning: measured ?? nil)
                }
            }
        }
        guard let intake else {
            return .open(400, #"{"ok":false,"reason":"no-numbers"}"#)
        }
        let qty = max(1, min(1000, Int(request.query["qty"] ?? "1") ?? 1))
        guard let quote = try? await engine.publicQuote(intake: intake, store: .object(host.pricing()), qty: qty),
              case .object(let q) = quote else {
            return .open(500, #"{"ok":false,"reason":"no-price"}"#)
        }
        guard q["ok"] == .bool(true) else {
            let reason = Shop.plainString(q["reason"]) ?? "no-price"
            let escaped = (try? String(decoding: JSONEncoder().encode(reason), as: UTF8.self)) ?? "\"no-price\""
            return .open(200, "{\"ok\":false,\"reason\":\(escaped)}")
        }
        // A reference, not just a number: when the form is submitted the entry
        // is attached to what THIS server said, never to what a browser posts.
        let ref = Self.randomToken(bytes: 12)
        sweepQuotes(now: now)
        quoted[ref] = (quote: quote, at: now, ip: request.remote)
        var answer: [String: JSONValue] = ["ok": .bool(true), "ref": .string(ref), "binding": .bool(false)]
        for key in ["price", "currency", "qty", "grams", "hours", "exact", "slicer", "reliable"] {
            if let value = q[key] { answer[key] = value }
        }
        let body = (try? String(decoding: JSONEncoder().encode(JSONValue.object(answer)), as: UTF8.self)) ?? "{}"
        return .open(200, body)
    }

    /// The figure this server quoted, for a reference the same visitor holds.
    /// Nil for a reference that has expired, was never issued, or belongs to
    /// somebody else — in every case the request is simply taken unpriced.
    func recallQuote(_ ref: String?, ip: String, now: Date) -> JSONValue? {
        guard let ref, !ref.isEmpty, let held = quoted[ref] else { return nil }
        guard now.timeIntervalSince(held.at) <= Self.quoteTTL, held.ip == ip else { return nil }
        return held.quote
    }

    private func sweepQuotes(now: Date) {
        quoted = quoted.filter { now.timeIntervalSince($0.value.at) <= Self.quoteTTL }
    }

    nonisolated static func quotingIsOn(_ store: [String: JSONValue]) -> Bool {
        guard case .object(let settings)? = store["settings"],
              case .object(let lan)? = settings["lanApi"],
              case .object(let cfg)? = lan["intakeQuote"] else { return false }
        return cfg["enabled"] == .bool(true)
    }

    /// The readers this app has. G-code is read as text; the three mesh
    /// formats are measured by `Mesh`.
    nonisolated static let readableUploads: Set<String> = ["stl", "obj", "3mf", "gcode", "gco"]

    nonisolated static func uploadExtension(_ name: String) -> String {
        let tail = name.split(separator: ".").last.map(String.init) ?? ""
        return tail.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    /// What a stranger's file looks like from the outside, for the scan.
    ///
    /// The opening bytes and — for an archive — its member list, read from the
    /// central directory without unpacking anything. Nothing here decides;
    /// `lib/upload-scan.js` does, on these facts.
    nonisolated static func uploadFacts(_ data: Data, ext: String) -> (header: String, entries: [JSONValue]?) {
        let header = data.prefix(16).map { String(format: "%02x", $0) }.joined()
        guard ext == "3mf" else { return (header, nil) }
        // A zip is read from a file, so this is the one point the bytes touch
        // disk before they have been cleared — in a directory of our own, and
        // removed on the way out whatever happens.
        guard let scratch = try? SlicerRun.scratch() else { return (header, []) }
        defer { try? FileManager.default.removeItem(at: scratch) }
        let file = scratch.appending(path: "upload.3mf")
        guard (try? data.write(to: file, options: .atomic)) != nil,
              let entries = try? Zip.entries(of: file) else { return (header, []) }
        return (header, entries.map {
            .object(["name": .string($0.name),
                     "size": .number(Double($0.size)),
                     "compressedSize": .number(Double($0.compressedSize))])
        })
    }

    /// Measure an uploaded mesh, in the shape `publicQuote` reads.
    ///
    /// Written to a scratch file because every reader here takes a URL — a
    /// 3MF is a zip and is read by seeking, not streaming — and deleted on the
    /// way out whatever happens. `areaMm2` comes from the same walk that
    /// produces the risk analysis, and only under the risk cap: without it the
    /// estimator falls back to its constant, which it says it supports.
    nonisolated static func measureUpload(_ data: Data, ext: String) throws -> JSONValue? {
        let scratch = FileManager.default.temporaryDirectory
            .appending(path: "khayt-intake-\(UUID().uuidString).\(ext)")
        try data.write(to: scratch, options: .atomic)
        defer { try? FileManager.default.removeItem(at: scratch) }

        guard let measured = try Mesh.readGeometry(scratch, ext: ext), measured.volumeMm3 > 0 else { return nil }
        var geometry: [String: JSONValue] = [
            "volumeMm3": .number(measured.volumeMm3),
            "triangleCount": .number(Double(measured.triangleCount)),
            "bbox": .object(["x": .number(measured.x), "y": .number(measured.y), "z": .number(measured.z)]),
        ]
        if data.count <= maxRiskBytes,
           let walked = try? Mesh.overhangs(of: scratch),
           case .number(let area)? = walked["totalAreaMm2"], area > 0 {
            geometry["areaMm2"] = .number(area)
        }
        return .object(["source": .string("geometry"), "exact": .bool(false),
                        "geometry": .object(geometry)])
    }

    // MARK: - The calendar

    /// `GET /calendar.ics`: the shop's due dates, for the calendar token ONLY.
    ///
    /// It took the owner PIN too — from `?pin=` or the header, compared with
    /// no lockout, no throttle and no Host check, because a calendar app polls
    /// on a schedule of its own. That made it an unlimited PIN oracle: guess
    /// here until a 200, then open `/api/store` and write `/api/store/deltas`.
    /// The token is 128 random bits and minted for every shop
    /// (`ensureCalendarToken`); the link the app shows has always carried it.
    /// Oct 2026 review.
    private func calendar(_ request: Request, store: JSONValue) async -> Response {
        let token = (request.query["token"] ?? "").trimmingCharacters(in: .whitespaces)
        let byToken = !host.calendarToken.isEmpty && !token.isEmpty && Self.constantTimeEqual(token, host.calendarToken)
        guard byToken else {
            return Response(status: 401, headers: ["Content-Type": "text/plain; charset=utf-8"],
                            body: Data("Unauthorized — use the calendar subscription link from Khayt Settings → Online.".utf8))
        }
        let ics = (try? await host.engine.lanCalendarFeed(store: store)) ?? ""
        return Response(status: 200,
                        headers: ["Content-Type": "text/calendar; charset=utf-8",
                                  "Content-Disposition": "attachment; filename=\"khayt-orders.ics\"",
                                  "Cache-Control": "no-cache"],
                        body: Data(ics.utf8))
    }

    /// The whole `GET /api/store` reply body, from the masked book.
    ///
    /// `nonisolated` and pure so the route can run it off the main actor. An
    /// ENVELOPE, not a bare store. The records alone cannot say what was left
    /// out, and a partial book that cannot say it is partial is worse than
    /// none: a screen would count 200 orders and report a three-year-old shop
    /// as having done 200.
    nonisolated static func storeBody(masked: [String: JSONValue], whole: Bool, now: Date) -> String? {
        let cut = whole
            ? (store: masked, taken: BookScope.Taken(
                collections: [:], omitted: [], takenAt: StoreWriter.iso(now)))
            : BookScope.take(from: masked, now: now)
        return envelope(store: cut.store, taken: cut.taken, whole: whole)
    }

    /// `{ settings, servedAt }` for `/api/store/settings`: the masked book's
    /// settings object, whole. Nil (so a 500) when it has none to send — a
    /// phone told `{}` would replace the shop's settings with nothing.
    nonisolated static func settingsBody(masked: [String: JSONValue], now: Date) -> String? {
        guard case .object(let settings)? = masked["settings"], !settings.isEmpty else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(JSONValue.object([
            "settings": .object(settings),
            "servedAt": .string(StoreWriter.iso(now)),
        ])) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// `{ scope, store }` — what travelled, and the description of what did not.
    ///
    /// Hand-assembled around one `JSONEncoder` pass each rather than a single
    /// Codable wrapper, because `store` is `[String: JSONValue]` and the scope
    /// is a struct; a wrapper would need `JSONValue` to swallow the struct or
    /// the struct to be expressed as `JSONValue`, and both are more code than
    /// two encodes and a bracket.
    nonisolated static func envelope(store: [String: JSONValue],
                                     taken: BookScope.Taken, whole: Bool) -> String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let scopeData = try? encoder.encode(taken),
              let storeData = try? encoder.encode(JSONValue.object(store)) else { return nil }
        let scope = String(decoding: scopeData, as: UTF8.self)
        let book = String(decoding: storeData, as: UTF8.self)
        return #"{"whole":\#(whole),"scope":\#(scope),"store":\#(book)}"#
    }

    /// `POST /api/store/deltas` — a phone's changes, folded into the book.
    private func foldFromPhone(_ request: Request) async -> Response {
        guard let fold = host.fold else {
            // Not an error and not a failure — a capability this build does not
            // offer. Said in a way a phone can act on: keep the edits, stop
            // asking.
            return .json(405, #"{"error":"This Mac does not take changes from a phone."}"#)
        }
        guard let body = Self.body(request.body),
              case .object(let payload) = body else {
            return .json(400, #"{"error":"Invalid request"}"#)
        }
        // Shape, before the engine sees it. `applyDeltas` reads `deltas` and
        // `tombstones` as arrays; handing it an object or a string is a way to
        // find out what a JavaScript runtime does with the unexpected, which is
        // not a question a shop's book should be the subject of.
        guard case .array(let sentDeltas)? = payload["deltas"],
              case .array(let sentTombstones)? = payload["tombstones"] else {
            return .json(400, #"{"error":"Expected {deltas, tombstones, cursor}"}"#)
        }
        // ── ONLY WHAT A PHONE WRITES ────────────────────────────────────────
        //
        // `applyDeltas` takes a record for any collection by name, and so did
        // this route — so anyone holding the owner PIN could create an
        // operator with no PIN and the `owner` role, promote one, strip a PIN
        // by sending the record without it, or tombstone a staff member: on a
        // desktop with the operator lock on, owner rights from a phone. The
        // companion writes the collections in `phoneWritable` and nothing else
        // (BookWriter.swift; PhoneWritableContractTests keeps the two equal), so
        // anything else is dropped and counted as skipped — and, since Nov
        // 2026, as `dropped` on its own, so a phone can tell "refused, will
        // never land" from "the Mac had a newer copy". Dropped, not
        // refused: a 4xx keeps a phone resending the same batch for ever, and
        // its real edits would be stuck behind the one it can never deliver.
        let named: (JSONValue) -> String? = {
            if case .object(let o) = $0, case .string(let c)? = o["collection"] { return c }
            return nil
        }
        let deltas = sentDeltas.filter { named($0).map(Self.phoneWritable.contains) ?? false }
        // A ledger record is never deleted (StoreWriter.neverDeleted): its tombstone is IGNORED, and
        // answered as delivered, not dropped. A phone marks nothing synced while anything is dropped
        // (KhaytAPIClient), so one ledger tombstone would hold its whole outbox for ever.
        let ledgerTombstones = sentTombstones.filter { named($0).map(StoreWriter.neverDeleted.contains) ?? false }.count
        let tombstones = sentTombstones.filter {
            named($0).map { Self.phoneWritable.contains($0) && !StoreWriter.neverDeleted.contains($0) } ?? false
        }
        let dropped = (sentDeltas.count - deltas.count) + (sentTombstones.count - tombstones.count - ledgerTombstones)
        // ── THE DOORS (Mac audit M3, lib's one rule at every door) ──────────
        //
        // A record or tombstone whose id cannot be carried safely (isSafeRecordId) is left out and
        // named `unsafe_id`; then the ledger rows are judged (LedgerDoor.check, refuse mode): an
        // invalid row is left out and named, and a write over a cap (50,000 rows of a collection, or
        // one row past COVERS_CAP × 512 bytes) is refused WHOLE, 413 `ledger-too-large`, nothing
        // applied. What is left out is SKIPPED, never `dropped`: a phone marks nothing synced while
        // anything is dropped, so a row that will never land would hold its whole outbox for ever
        // (the sync wedge #3220's review designed out). It is named in `ledgerRefused` / `idRefused`.
        var idRefused: [LedgerDoor.Refused] = []
        let safeDeltas = deltas.filter { d in
            guard case .object(let o) = d, case .object(let r)? = o["record"] else { return true }
            if LedgerDoor.isSafeRecordId(r["id"]) { return true }
            idRefused.append(.init(collection: named(d) ?? "", id: LedgerDoor.idForReply(r["id"]), reason: "unsafe_id"))
            return false
        }
        let safeTombstones = tombstones.filter { t in
            guard case .object(let o) = t else { return true }
            if LedgerDoor.isSafeRecordId(o["id"]) { return true }
            idRefused.append(.init(collection: named(t) ?? "", id: LedgerDoor.idForReply(o["id"]), reason: "unsafe_id"))
            return false
        }
        // A purchase-order batch is ONE Receive (the order, the spool or consumable, the expense):
        // a record of it left out would land the rest, so an unsafe id refuses it whole
        // (Fable, #3500; lib/lan-store-deltas.js screen).
        if !idRefused.isEmpty && PurchaseOrderBatch.touches(payload) {
            return .json(409, Self.jsonText(PurchaseOrderBatch.unsafeIdBody(idRefused.map(\.json))))
        }
        let doorDeltas: [JSONValue]
        let ledgerRefused: [LedgerDoor.Refused]
        switch LedgerDoor.check(safeDeltas, mode: .refuse) {
        case .tooLarge(let collection):
            return .json(413, Self.jsonText(.object(["reason": .string("ledger-too-large"), "collection": .string(collection)])))
        case .ok(let kept, let refused):
            doorDeltas = kept; ledgerRefused = refused
        }
        let doorSkipped = idRefused.count + ledgerRefused.count
        func answer(applied: Int, skipped: Int, removed: Int) -> Response {
            var out: [String: JSONValue] = ["applied": .number(Double(applied)), "skipped": .number(Double(skipped)),
                                            "removed": .number(Double(removed)), "dropped": .number(Double(dropped))]
            if !ledgerRefused.isEmpty { out["ledgerRefused"] = .array(ledgerRefused.map(\.json)) }
            if !idRefused.isEmpty { out["idRefused"] = .array(idRefused.map(\.json)) }
            return .json(200, Self.jsonText(.object(out)))
        }
        var allowed: [String: JSONValue] = payload
        allowed["deltas"] = JSONValue.array(doorDeltas)
        allowed["tombstones"] = JSONValue.array(safeTombstones)
        guard !doorDeltas.isEmpty || !safeTombstones.isEmpty else {
            // Nothing to do, and worth answering rather than writing the book
            // to say so: a write with no change still rewrites the file and
            // still rolls `.prev`.
            return answer(applied: 0, skipped: dropped + ledgerTombstones + doorSkipped, removed: 0)
        }
        do {
            let folded = try await fold(allowed)
            return answer(applied: folded.applied, skipped: folded.skipped + dropped + ledgerTombstones + doorSkipped,
                          removed: folded.removed)
        } catch let refused as Shop.RefusedPhoneWrite {
            // An expense the filed-return rules refuse: nothing was applied.
            // The phone undoes those keys and says why; never rebases them.
            return .json(409, refused.body)
        } catch let unchecked as Shop.UncheckedPurchaseOrders {
            // A purchase-order batch the Mac cannot check whole (`PurchaseOrderBatch`):
            // nothing was applied. The phone sends it again with what it lacked.
            return .json(409, Self.jsonText(unchecked.body))
        } catch let stale as Shop.StalePhoneWrite {
            // Made from a copy the Mac has since changed: nothing was applied.
            // The phone pulls again and redoes the edit on the Mac's copy.
            return .json(409, stale.body)
        } catch {
            // The book was not written. The phone keeps its changes and tries
            // again — which is why it must not read this as "delivered".
            return .json(500, #"{"error":"The change could not be written to the book."}"#)
        }
    }

    // MARK: - Request bodies

    /// A request's body as JSON, or nil — and nil, without reading it, when it
    /// nests deeper than any request a phone, a storefront or the order form
    /// sends.
    ///
    /// Past 64 levels the book's reader hands the text to `JSONDecoder`, which
    /// recurses once per level, and a request is served on a thread with a
    /// small stack: a few hundred `[` from anyone on the shop's Wi-Fi were a
    /// crash of the whole app (review of #1861, Oct 2026). The intake and the
    /// storefront webhooks read their body before any PIN or signature, so
    /// the depth is counted first, in one pass that recurses on nothing.
    nonisolated static func body(_ data: Data) -> JSONValue? {
        guard nesting(data, limit: maxBodyDepth) <= maxBodyDepth else { return nil }
        return try? JSONValue.decode(JSONValue.self, from: data)
    }

    /// Deeper than any real request: the phone's deltas are a record inside an
    /// array inside an object, and a storefront order is a handful of levels.
    nonisolated static let maxBodyDepth = 32

    /// How deep `data` nests, counting `[` and `{` outside strings. Stops
    /// counting once it passes `limit`.
    nonisolated static func nesting(_ data: Data, limit: Int) -> Int {
        var depth = 0, deepest = 0
        var inString = false, escaped = false
        for byte in data {
            if inString {
                if escaped { escaped = false }
                else if byte == UInt8(ascii: "\\") { escaped = true }
                else if byte == UInt8(ascii: "\"") { inString = false }
                continue
            }
            switch byte {
            case UInt8(ascii: "\""): inString = true
            case UInt8(ascii: "["), UInt8(ascii: "{"):
                depth += 1
                if depth > deepest {
                    deepest = depth
                    if deepest > limit { return deepest }
                }
            case UInt8(ascii: "]"), UInt8(ascii: "}"): depth = max(0, depth - 1)
            default: break
            }
        }
        return deepest
    }

    // MARK: - Storefront order webhooks

    /// The collections a phone may change: what the companion writes
    /// (`ios/KhaytCompanion/Services/BookWriter.swift`). See `foldFromPhone`.
    /// `clients` carries a WhatsApp update's line in the customer's comms log,
    /// and `suppliers` the receipt card's "Add as supplier" (Oct 2026). Before
    /// `clients` was here, that line was dropped as skipped with a 200 over
    /// LAN, the phone counted it delivered, and it never reached the book.
    /// `machMaintTasks` and `machMaintLog` are the phone's printer care (Done /
    /// Not needed, Nov 2026, #2288), and `waitingListHistory` an enquiry the
    /// phone declines — the same mistake again until a test
    /// (`PhoneWritableContractTests`) read the phone's own writer.
    /// `consumables`: a job the phone finishes takes its packaging and other
    /// consumables off the shelf in the same write (`BookWriter` `putBack`).
    /// The test read only direct root assignments, so it missed that write, the Mac
    /// dropped it with a 200, and the phone's outbox never drained (iPhone
    /// sync audit H2, Dec 2).
    /// `stockMoves` and `stockSuperseded` (stock ledger Phase 0.2, Fable blocker 5): no phone writes
    /// them yet, but one will in Phase 1, and an older Mac that dropped them with a 200 would let the
    /// phone count its batch delivered while the records never landed. Carried from now; the
    /// winner fold is 0.3, and their tombstones are dropped (above).
    /// `purchaseOrders` (Dec 2026): the phone lists, raises and receives orders. A Receive
    /// sends the order, the spool or consumable and the expense, whole, in one batch
    /// (`test/fixtures/po-phone-write-vectors.json`); the phone applies the rule
    /// (`lib/purchase-orders.js receive`) and this Mac folds what arrives.
    nonisolated static let phoneWritable: Set<String> = [
        "printLog", "inventory", "waitingList", "expenses", "wasteLog", "clients", "suppliers",
        "machMaintTasks", "machMaintLog", "waitingListHistory", "consumables",
        "stockMoves", "stockSuperseded",
        "purchaseOrders",
    ]

    nonisolated static let storefrontHookPath = "/api/webhook/"
    /// Where each platform's secret is kept under `settings.lanApi`.
    nonisolated static let storefrontSecretField = ["salla": "sallaWebhookSecret", "zid": "zidWebhookSecret"]

    /// `POST /api/webhook/salla` and `/api/webhook/zid`: a storefront telling
    /// the shop it has an order.
    ///
    /// The answers, in the Node server's order: locked out 429, no secret
    /// configured 403, a signature that does not match 401 (and a failure
    /// counted), a replay of a signature already seen 409, an order the book
    /// already holds 200 `duplicate`, and otherwise the order is recorded and
    /// 200. What the order IS — its row, the platform's id, the shelf — is
    /// `lib/storefront-webhook.js`, the rule the Node server runs.
    private func storefrontHook(_ request: Request, source: String) async -> Response {
        let now = host.now()
        let key = Self.guessKey(request.remote) + ":wh:" + source
        let record = webhookFailures[key]
        // THE SIGNATURE IS JUDGED BEFORE THE LOCKOUT. A storefront or a carrier
        // reaches this Mac through a proxy or tunnel the shop runs, so every
        // delivery arrives from one address: ten unsigned requests a minute
        // from anyone kept that address locked out, and the genuine, correctly
        // signed deliveries were answered 429 before their signature was
        // looked at — orders silently never arrived. A valid signature now
        // passes whatever the lockout says; only a request that FAILS it is
        // throttled and counted.
        let lockedOut = (try? await host.engine.lanIsLockedOut(record, now: now)) == true
        // No secret set answers as a wrong signature, and is counted as one
        // (LAN audit, Dec 6, item 6): before auth a stranger learns nothing
        // of what this shop set up. Never an HMAC under an empty key.
        let secret = host.storefrontSecrets[source] ?? ""
        // Unset: an HMAC under this launch's own random key, then refused, so
        // the time taken does not say whether a secret is set (review item 5).
        let signingKey = secret.isEmpty ? Self.launchKey : secret
        let header = source == "salla" ? "x-salla-signature" : "x-zid-signature"
        let provided = request.headers[header] ?? ""
        let signed = Self.constantTimeEqual(provided, Self.webhookSignature(request.body, secret: signingKey))
        guard signed, !secret.isEmpty else {
            if lockedOut { return .json(429, #"{"error":"Too many attempts — try again in 1 minute"}"#) }
            if let bumped = try? await host.engine.lanBumpFailure(record, now: now) {
                webhookFailures[key] = bumped
            }
            sweepWebhookFailures(now: now)
            return .json(401, #"{"error":"Invalid signature"}"#)
        }
        if replayed(provided, now: now) {
            return .json(409, #"{"error":"Duplicate delivery ignored"}"#)
        }
        // A body that is not JSON is recorded as an order with nothing in it,
        // exactly as the Node server's `safeJsonParse` hands the rule
        // `undefined`: it is signed, so it IS the storefront, and a row the
        // shop can see beats a delivery silently dropped.
        let payload = Self.body(request.body) ?? .null
        // The early answer, from the book as it is before any write, so a
        // provider's retry costs nothing. The rule asks again inside the write.
        if (try? await host.engine.storefrontAlreadyRecorded(
                source: source, payload: payload, printLog: host.store()["printLog"] ?? .array([]))) == true {
            return .json(200, #"{"ok":true,"duplicate":true}"#)
        }
        do {
            guard try await host.storefrontOrder(source, payload) != nil else {
                return .json(200, #"{"ok":true,"duplicate":true}"#)
            }
            return .json(200, #"{"ok":true}"#)
        } catch {
            // Not recorded, so not seen: the provider's genuine retry of this
            // delivery must be tried again, not refused as a replay for the
            // life of the replay window.
            forgetSeen(provided)
            // Not the error itself: its words can carry a path, a store field or
            // a library's internals, and this answer goes to whoever called
            // (beta.40 full review). The provider retries either way.
            return .json(400, Self.errorBody("The event could not be recorded"))
        }
    }

    // MARK: - Carrier status webhooks

    nonisolated static let carrierHookIds = ["smsa", "aramex", "spl"]

    /// The carrier a path names, for `/api/webhook/smsa|aramex|spl`, else nil.
    nonisolated static func carrierHookId(_ path: String) -> String? {
        guard path.hasPrefix(storefrontHookPath) else { return nil }
        let id = String(path.dropFirst(storefrontHookPath.count))
        return carrierHookIds.contains(id) ? id : nil
    }

    /// `POST /api/webhook/smsa|aramex|spl`: a carrier saying where a parcel is.
    ///
    /// The Node server's answers, in its order: locked out 429, no secret 403,
    /// a signature that does not match 401 (counted), a replay 409, a payload
    /// with no tracking number and status Khayt can read 422 — said only to a
    /// sender that already proved it holds the secret, so it leaks nothing —
    /// and otherwise 200. A tracking number the shop does not hold is ALSO 200:
    /// a different answer would tell whoever holds the secret which parcels
    /// this shop has. Reading the payload and moving the job are
    /// `lib/carrier-webhook.js`.
    private func carrierHook(_ request: Request, carrier: String) async -> Response {
        let now = host.now()
        let key = Self.guessKey(request.remote) + ":wh:" + carrier
        let record = webhookFailures[key]
        // THE SIGNATURE IS JUDGED BEFORE THE LOCKOUT. A storefront or a carrier
        // reaches this Mac through a proxy or tunnel the shop runs, so every
        // delivery arrives from one address: ten unsigned requests a minute
        // from anyone kept that address locked out, and the genuine, correctly
        // signed deliveries were answered 429 before their signature was
        // looked at — orders silently never arrived. A valid signature now
        // passes whatever the lockout says; only a request that FAILS it is
        // throttled and counted.
        let lockedOut = (try? await host.engine.lanIsLockedOut(record, now: now)) == true
        // No secret set answers as a wrong signature (LAN audit, Dec 6, item 6).
        let secret = host.carrierSecrets[carrier] ?? ""
        let signingKey = secret.isEmpty ? Self.launchKey : secret
        let provided = request.headers["x-khayt-signature"] ?? request.headers["x-signature"] ?? ""
        let signed = Self.constantTimeEqual(provided, Self.webhookSignature(request.body, secret: signingKey))
        guard signed, !secret.isEmpty else {
            if lockedOut { return .json(429, #"{"error":"Too many attempts — try again in 1 minute"}"#) }
            if let bumped = try? await host.engine.lanBumpFailure(record, now: now) {
                webhookFailures[key] = bumped
            }
            sweepWebhookFailures(now: now)
            return .json(401, #"{"error":"Invalid signature"}"#)
        }
        if replayed(provided, now: now) {
            return .json(409, #"{"error":"Duplicate delivery ignored"}"#)
        }
        let payload = Self.body(request.body) ?? .null
        var config: JSONValue = .object([:])
        if case .object(let settings)? = host.store()["settings"], case .object(let shipping)? = settings["shipping"],
           let mine = shipping[carrier] { config = mine }
        guard let event = try? await host.engine.carrierEvent(carrier: carrier, payload: payload, config: config) else {
            forgetSeen(provided)
            return .json(422, #"{"error":"Signature valid, but this payload carried no tracking number and status Khayt could read.","carrier":"\#(carrier)"}"#)
        }
        var at = StoreWriter.iso(now)
        if case .object(let e) = event, case .string(let when)? = e["at"], !when.isEmpty { at = when }
        // Nothing to move — an unknown parcel, or an event that arrived out of
        // order — is answered without a write.
        let early = try? await host.engine.carrierApply(store: .object(host.store()), event: event, at: at)
        guard early?.outcome == "advanced" else { return .json(200, #"{"ok":true}"#) }
        do {
            _ = try await host.carrierEvent(event, at)
            return .json(200, #"{"ok":true}"#)
        } catch {
            forgetSeen(provided)   // see storefrontHook: a failed delivery was never taken
            // Not the error itself: its words can carry a path, a store field or
            // a library's internals, and this answer goes to whoever called
            // (beta.40 full review). The provider retries either way.
            return .json(400, Self.errorBody("The event could not be recorded"))
        }
    }

    /// `'sha256=' + hex(HMAC-SHA256(secret, body))` — over the raw bytes, as
    /// both storefronts sign and as the Node server checks.
    nonisolated static func webhookSignature(_ body: Data, secret: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: body, using: SymmetricKey(data: Data(secret.utf8)))
        return "sha256=" + mac.map { String(format: "%02x", $0) }.joined()
    }

    /// Whether this signature was seen within the last ten minutes, and if
    /// not, remember it. A captured delivery replayed byte for byte is
    /// refused; a genuine retry past the window is caught by the book instead.
    private func replayed(_ signature: String, now: Date) -> Bool {
        guard !signature.isEmpty else { return false }
        loadSeen()
        let key = Self.seenKey(signature)
        seenSignatures.removeAll { $0.until <= now }
        if seenSignatures.contains(where: { $0.signature == key }) { return true }
        seenSignatures.append((key, now.addingTimeInterval(Self.seenSignatureTTL)))
        if seenSignatures.count > Self.seenSignatureMax {
            seenSignatures.removeFirst(seenSignatures.count - Self.seenSignatureMax)
        }
        saveSeen()
        return false
    }

    /// Take back a signature `replayed` remembered, for a delivery that then
    /// failed. It is remembered BEFORE processing so two copies arriving
    /// together are not both processed; a delivery that was not taken must
    /// not stay remembered, or the provider's retry is refused as a replay.
    private func forgetSeen(_ signature: String) {
        guard !signature.isEmpty else { return }
        let key = Self.seenKey(signature)
        let before = seenSignatures.count
        seenSignatures.removeAll { $0.signature == key }
        if seenSignatures.count != before { saveSeen() }
    }

    /// What is stored for a signature: its SHA-256, hex.
    nonisolated static func seenKey(_ signature: String) -> String {
        SHA256.hash(data: Data(signature.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private struct SeenEntry: Codable { let k: String; let u: Double }

    private func loadSeen() {
        guard !seenLoaded else { return }
        seenLoaded = true
        guard let file = host.replayFile, let data = try? Data(contentsOf: file),
              let rows = try? JSONDecoder().decode([SeenEntry].self, from: data) else { return }
        let kept = Set(seenSignatures.map(\.signature))
        seenSignatures = rows.filter { !kept.contains($0.k) }
            .map { ($0.k, Date(timeIntervalSince1970: $0.u)) } + seenSignatures
    }

    private func saveSeen() {
        guard let file = host.replayFile else { return }
        let rows = seenSignatures.map { SeenEntry(k: $0.signature, u: $0.until.timeIntervalSince1970) }
        guard let data = try? JSONEncoder().encode(rows) else { return }
        // Not fatal: a Mac that cannot write here still refuses replays in
        // memory, as it always did. Owner-only (0600), as every file of this
        // Mac's beside the book: `.atomic` made it 0644.
        try? StoreWriter.writePrivate(data, to: file)
    }

    func sweepWebhookFailures(now: Date) {
        guard webhookFailures.count > Self.maxFailureKeys else { return }
        let ms = now.timeIntervalSince1970 * 1000
        webhookFailures = webhookFailures.filter { $0.value.resetAt > ms }
        while webhookFailures.count > Self.maxFailureKeys, let any = webhookFailures.keys.first {
            webhookFailures.removeValue(forKey: any)
        }
    }

    /// `{"error": "..."}`, escaped properly — an error's description can hold
    /// a quote.
    nonisolated static func errorBody(_ message: String) -> String {
        let data = (try? JSONEncoder().encode(["error": message])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - The PIN

    /// The shop's own phone, quoting a file a customer sent it: the owner PIN
    /// — the gate every other phone route uses — also opens the intake
    /// ESTIMATE (never the intake form: see `intakeSubmit`). The phone holds
    /// no intake session and its copy of the intake token is masked (iOS
    /// handoff, Oct 2026). Only tried when a PIN is SENT, so a customer's
    /// session or token is decided exactly as before; a wrong one counts
    /// towards the PIN lockout like any other route's.
    ///
    /// Nil when no PIN was sent; `.some(nil)` when it opens; `.some(refusal)`
    /// with `pinGate`'s answer when it does not — 429 when locked out, so the
    /// phone can say "wait" rather than "wrong PIN".
    /// 403 `connector-scope` when the request names an enrolled connector
    /// (`LanDevices.isRestricted`) and asks for anything outside
    /// `/api/connectors/`. Judged on the id alone, whenever the header names
    /// one, before any signature or route: whether the signature is good, a
    /// connector's key never opens the book. `request.path` arrives
    /// percent-decoded (`URLComponents.path`), so `%2e%2e` is `..` here.
    /// When pairing adds real `/api/connectors/` routes, they match exact
    /// paths, never a prefix. Run before every route and again in `pinGate`, which the
    /// large-upload heads call before `route` ever sees the request.
    func connectorRefusal(_ headers: [String: String], path: String) -> Response? {
        guard let id = headers["x-khayt-device"],
              LanDevices.isRestricted(kind: host.devices.kind(of: id)) else { return nil }
        if path.hasPrefix(LanDevices.connectorPrefix), !path.contains("/../"), !path.hasSuffix("/..") {
            return nil
        }
        return .json(403, #"{"ok":false,"reason":"connector-scope"}"#)
    }

    // ── A PHONE'S ROLE, CHECKED ON EVERY REQUEST IT SIGNS (C9) ───────────
    //
    // A paired phone carries a role (owner, manager, operator, viewer), and
    // the role is a set of scopes (`lib/device-roles.js`). The computer
    // enforces it, not the phone: a request whose signature passed is asked
    // of the shared rule with the path THE ROUTER ROUTES ON (`request.path`,
    // percent-decoded once here; the rule decodes each segment again and
    // refuses anything that then holds a slash, a dot segment or a control
    // character). A route the rule does not name is the owner's.
    //
    // This runs in `pinGate`, the one place a device's signature is accepted
    // for the book's routes, so no route can accept a phone's key without it.
    // The owner PIN and API tokens are unchanged. Roles hold with the staff
    // lock off (D-P5): a role is a grant to that device.
    //
    // 403 `{"reason":"role-scope","required":…}`, the shape an API token gets
    // for a scope it lacks. A rule that cannot be asked refuses: closed.
    func roleRefusal(_ request: Request, sign: Bool = true) async -> Response? {
        // Signed for the phone only when its request was verified in full.
        func signedForPhone(_ response: Response, _ request: Request) -> Response {
            sign ? self.signedForPhone(response, request) : response
        }
        guard let id = request.headers["x-khayt-device"], let stored = host.devices.rulesRecord(id) else {
            return .json(401, #"{"reason":"device-unknown"}"#)
        }
        let device = KhaytEngine.deviceRecord(stored: stored)
        // ── A KEY SENT TWICE IS NOT READ (Nov 26 review, MED-1) ──────────
        // The rule below reads the body with JavaScript, where the LAST of a
        // repeated key wins; the routes read it in Swift, where the FIRST
        // does. `{"status":"pending","status":null}` was no status to the
        // rule (orders:write) and "pending" to the route: an operator's phone
        // moved quotes on and priced jobs. No real client repeats a key, so
        // the whole body is refused before either reads it.
        if !request.body.isEmpty, JSONRepeatedKeys.found(in: request.body) {
            return signedForPhone(.json(400, #"{"ok":false,"reason":"repeated-key"}"#), request)
        }
        // The rule is asked about the REQUEST, not only the route: on a job
        // write the body decides too (a price, a new quote, or moving a quote
        // on is pricing, `quote:write`, whatever route carries it).
        let write = jobWrite(request)
        guard let answer = try? await host.engine.deviceAllowsRequest(
            device, path: request.path, method: request.method,
            bodyText: write.map { _ in String(decoding: request.body, as: UTF8.self) }, job: write?.job) else {
            return signedForPhone(.json(403, #"{"reason":"role-scope","required":"owner"}"#), request)
        }
        if answer.ok {
            // ── AND THE SHOP'S OWN PER-PRINTER LIMITS (Nov 26 review, MED-5) ──
            // The role table gives every operator `machines:control`. A shop
            // that took printer control away from operators (Roles ▸
            // Printers, `settings.roleLimits`) is obeyed here as at the Mac
            // (`printerRoleHas`): the same rule, `KhaytRbac.canPrinter`.
            guard answer.required == "machines:control" else { return nil }
            guard let role = try? await host.engine.deviceRole(device),
                  // The route's own spelling (`/v1` as `/api`, no trailing slash): judged
                  // on the raw path, `/v1/printer/M1/send` read as "control" and was
                  // then ROUTED as a send, past a shop that took Send away (beta.48 review, H1).
                  await printerRoleAllows(role, verb: Self.printerVerb(forPath: Self.routePath(request.path))) else {
                return signedForPhone(.json(403, #"{"reason":"role-scope","required":"machines:control"}"#), request)
            }
            return nil
        }
        let body = (try? JSONEncoder().encode(["reason": "role-scope", "required": answer.required ?? "owner"])) ?? Data()
        // Signed back: a phone acts on this answer (it steps down to its floor
        // mode), so a device on the Wi-Fi must not be able to forge it.
        return signedForPhone(.json(403, String(decoding: body, as: UTF8.self)), request)
    }

    /// A write to `/api/orders` or `/api/orders/<id>`: the stored job the
    /// path names (nil for a create, or an id the book does not have). Nil
    /// for every other request, whose body the rule does not read.
    ///
    /// And `/api/orders/<id>/duplicate`: whether the copy is a job or a quote
    /// is the ORIGINAL's, so the rule is handed it (`requiredScopeFor` asks
    /// `quote:write` for a quote's copy, and for a job it cannot find).
    func jobWrite(_ request: Request) -> (job: JSONValue?, Void)? {
        guard ["POST", "PATCH", "PUT"].contains(request.method) else { return nil }
        if request.method == "POST", let id = Self.duplicatePath(Self.routePath(request.path)) {
            guard case .array(let orders)? = host.store()["printLog"] else { return (nil, ()) }
            return (orders.first { if case .object(let o) = $0 { return o["id"] == .string(id) }; return false }, ())
        }
        let parts = Self.routePath(request.path).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        // ["", "api", "orders"] or ["", "api", "orders", "<id>"]
        guard parts.count == 3 || parts.count == 4, parts[1] == "api", parts[2] == "orders" else { return nil }
        guard parts.count == 4, case .array(let orders)? = host.store()["printLog"] else { return (nil, ()) }
        let found = orders.first { if case .object(let o) = $0 { return o["id"] == .string(parts[3]) }; return false }
        return (found, ())
    }

    /// The answer with `x-khayt-reply-mac`, as a connector's answers carry
    /// (`replyMac`: the request's nonce, the status and the body's hash, under
    /// the device's key). ONLY called after this request's own signature
    /// passed: signing an answer to an unverified request would hand anyone
    /// who names a device id a signed refusal to replay at that phone.
    func signedForPhone(_ response: Response, _ request: Request) -> Response {
        guard let id = request.headers["x-khayt-device"], let nonce = request.headers["x-khayt-nonce"],
              let key = host.devices.phoneKey(id) else { return response }
        var r = response
        r.headers["x-khayt-reply-mac"] = Self.replyMac(key: key, nonce: nonce, status: r.status, body: r.body)
        return r
    }

    // ── SIGNED AND SEALED BOOKS (#3151; ~/Khayt-proposals/lan-store-seal.md) ─────
    //
    // `/api/store` and `/api/store/settings` hand a phone the shop's clients and
    // money. Over plain HTTP on the shop's Wi-Fi they went back unsigned and in
    // the clear. Now every answer to a VERIFIED device signature is signed, and
    // a phone that asks with `?seal=1` gets the book sealed under a key derived
    // from its own (KhaytCore `LanStoreSeal`, held to the shared vectors). The
    // flag is read from the target the request MAC already verified, raw: a
    // `?seal=1` stripped on the way fails that MAC (401), never the book in the
    // clear. A PIN-only caller or a scoped API token has no device key: any
    // `seal` from one is 400, and without one it is answered as before.

    /// What a store request asked for and who may read the answer, CAPTURED ONCE, before any await.
    ///
    /// ── NEVER RE-READ AFTER AN AWAIT (#3225 review, MEDIUM) ─────────────────
    ///
    /// The device key was looked up again when the answer was made, after the book had been cut
    /// (`storeForPhone`, `restActor`, `PinWork`). A phone removed in that window (Remove, a PIN change,
    /// an eviction) had no key by then, and the answer went back as it was: the plain book, unsigned, to a
    /// request that asked `seal=1`. The review's probe leaked 140 times in 240. Now the key and the nonce
    /// are taken with the flag, from the request that verified, and that is what the answer is sealed and
    /// signed under, whatever happens to the device list meanwhile.
    struct StoreSeal: Sendable {
        struct Signer: Sendable { let key: Data; let nonce: String }
        let flag: LanStoreSeal.Flag
        let signer: Signer?
        let method: String
        let target: String
    }

    func storeSeal(_ request: Request) -> StoreSeal {
        let target = request.target.isEmpty ? request.path : request.target
        let signer = storeSigner(request)
        return StoreSeal(flag: LanStoreSeal.flag(target: target, signed: signer != nil),
                         signer: signer, method: request.method, target: target)
    }

    /// The device key and nonce of a request whose DEVICE signature verified (`pinGate` let it through on
    /// it), or nil: a PIN, a scoped token, or no key held.
    func storeSigner(_ request: Request) -> StoreSeal.Signer? {
        guard !request.tokenScoped, LanDevices.isSigned(request.headers),
              let id = request.headers["x-khayt-device"], let nonce = request.headers["x-khayt-nonce"],
              let key = host.devices.phoneKey(id) else { return nil }
        return StoreSeal.Signer(key: key, nonce: nonce)
    }

    /// The answer as sent: sealed when the flag asked for it and `sealing` (the book itself: a refusal is
    /// signed, never sealed), then signed over the bytes on the wire, for any request whose device
    /// signature verified. A seal that cannot be made is a signed 500, never the plain book. And a request
    /// that asked for a seal is never answered in the clear: with no signer (which `flag` rules out, said
    /// outright here) it is a 500, unsigned and empty of the book.
    ///
    /// OFF THE MAIN ACTOR, like the cut and the encode before it: sealing and hashing a 15 MB book is
    /// tens of milliseconds of window held still, on demand from any paired phone.
    func storeAnswer(_ response: Response, _ seal: StoreSeal, sealing: Bool = false) async -> Response {
        guard let signer = seal.signer else {
            if seal.flag == .sealed { return .json(500, #"{"error":"The book could not be sealed"}"#) }
            return response
        }
        let target = seal.target
        let method = seal.method
        let wantsSeal = sealing && seal.flag == .sealed && response.status == 200
        return await PinWork.run {
            var r = response
            if wantsSeal {
                guard let sealed = LanStoreSeal.seal(r.body, deviceKey: signer.key, method: method, target: target,
                                                     nonce: signer.nonce, status: 200) else {
                    r = .json(500, #"{"error":"The book could not be sealed"}"#)
                    r.headers["x-khayt-reply-mac"] = LanStoreSeal.replyMac(key: signer.key, nonce: signer.nonce, status: r.status, body: r.body)
                    r.headers["Cache-Control"] = "no-store"
                    return r
                }
                r.body = sealed
                // A hint only: no MAC covers it, and the phone never decides from it.
                r.headers["x-khayt-sealed"] = "1"
            }
            r.headers["x-khayt-reply-mac"] = LanStoreSeal.replyMac(key: signer.key, nonce: signer.nonce, status: r.status, body: r.body)
            r.headers["Cache-Control"] = "no-store"
            return r
        }
    }

    /// Whether a phone's `role` may do `verb` ("control", "send") to the
    /// printers, by the shop's own limits (`settings.roleLimits`,
    /// `KhaytRbac.canPrinter`): what the role gate asks, and what devices/self
    /// asks before it offers a button.
    func printerRoleAllows(_ role: String, verb: String) async -> Bool {
        var limits: JSONValue?
        if case .object(let settings)? = host.store()["settings"] { limits = settings["roleLimits"] }
        return (try? await host.engine.rbacCanPrinter(role: role, verb: verb, lockEnabled: true, limits: limits)) == true
    }

    /// `GET /api/devices/self`: what the device that signed this request is:
    /// its id, its role as the rule reads it, and the scopes that role holds.
    /// The phone draws its screens from this; the 403 above is the check.
    func deviceSelf(_ request: Request) async -> Response {
        if let refused = await pinGate(request) { return refused }
        guard LanDevices.isSigned(request.headers), let id = request.headers["x-khayt-device"],
              let stored = host.devices.rulesRecord(id) else {
            return .json(403, #"{"reason":"device-auth"}"#)
        }
        let device = KhaytEngine.deviceRecord(stored: stored)
        // `scopes`: what this phone HOLDS, its role's and the owner's grants that
        // count on it (`heldScopes`; J11 B2: orders:cancel on a ticked manager).
        guard let role = try? await host.engine.deviceRole(device),
              let scopes = try? await host.engine.deviceHeldScopes(device) else {
            return .json(500, #"{"reason":"role"}"#)
        }
        // `can`: the phone writes this Mac serves that are not a scope in the
        // role table, so a phone offers a control only where it will work. A
        // list, so later ones can be added; an older Mac sends none.
        var can: [JSONValue] = []
        if host.networkSwitch != nil, role == "owner" { can.append(.string("network-switch")) }
        // "Keep as proof": said when this Mac serves it, to a phone whose role may ask.
        if host.keepTimelapse != nil, scopes.contains("orders:write") { can.append(.string("timelapse-keep")) }
        // "Duplicate job": this Mac builds the copy by the shop's rule (`DuplicateJob`).
        // A phone whose role also holds `quote:write` may copy a quote.
        if host.duplicate != nil, scopes.contains("orders:write") { can.append(.string("duplicate-job")) }
        // The spool-tag routes: said when this Mac serves them, to a phone
        // whose role may at least read them.
        if host.trays != nil, scopes.contains("inventory:read") { can.append(.string("trays")) }
        // The owner's read-only views (`LanServer+OwnerViews`).
        if role == "owner" { can.append(.string("devices")); can.append(.string("slicer-prices")) }
        // This Mac signs every /api/store/deltas reply (#3237): a phone that has read it here, signed,
        // trusts no unsigned deltas answer from this Mac to drop a row or mark one delivered.
        can.append(.string("signs-deltas"))
        // Sealed books (#3151): this Mac answers `/api/store?seal=1` sealed. A Mac before it ignores the
        // flag and answers plain and unsigned, which a phone that asked refuses, so the phone asks only
        // when this signed list says so (and, having seen it once from this Mac, keeps asking: a list
        // without it later is a downgrade, not a reason to stop).
        if scopes.contains("book:read") { can.append(.string("store-seal")) }
        // J11 B2: cancelling a job (orders:cancel), declining a quote (quote:write)
        // and handing a finished job over (orders:write), all served here.
        if scopes.contains("orders:cancel") { can.append(.string("cancel-job")) }
        if scopes.contains("quote:write") { can.append(.string("decline-quote")) }
        if scopes.contains("orders:write") { can.append(.string("mark-delivered")) }
        // Fail QC at the bench (`Shop+PhoneQcFail`): whoever moves jobs, as the desktop says it.
        if host.qcFail != nil, scopes.contains("orders:write") { can.append(.string("qc-fail")) }
        // Send to printer (`Shop+PhonePrinterSend`): all three routes and the relay verbs are served,
        // to a role that may send there: the shop's per-printer limit (`settings.roleLimits`) is the
        // one the route asks, so a phone is not offered a button that is always refused.
        if host.printerSend != nil, scopes.contains("machines:control"), await printerRoleAllows(role, verb: "send") {
            can.append(.string("printer-send"))
        }
        // `computer`: this Mac's own id (`linkedComputerId`), which a phone names on the jobs it
        // makes offline so that only this Mac numbers them (InvoiceNumberOwed; the desktop's same
        // field, #3446). Signed, and to a paired device only: this route is past the device check.
        let answer: JSONValue = .object(["deviceId": .string(id), "role": .string(role),
                                         "scopes": .array(scopes.map(JSONValue.string)),
                                         "can": .array(can),
                                         "computer": .string(Shop.linkedComputerId())])
        // Signed back: the phone draws its screens, and keeps or drops its
        // copy of the book, on this answer.
        return signedForPhone(.json(200, Self.jsonText(answer)), request)
    }

    // ── A PHONE ASKS TO PAIR BY CODE (C1) ─────────────────────────────────
    //
    // The slicer plugin's reviewed flow (commit, reveal, a check number on
    // both screens, Approve on the Mac) with the phone's own prefixes, so an
    // offer made to one kind can never be replayed as the other. No PIN is
    // sent. Dark until the phone ships: 404 unless the Mac has it switched on
    // (`LanConnectorPairing.phoneCodeEnabled`), and then only while the owner
    // has opened Pair a phone. Exact paths, never a prefix match.
    static let phonePairPath = "/api/devices/pair"
    static let networkSwitchPath = "/api/network/switch"

    func phonePairRoute(_ request: Request, path: String) async -> Response? {
        guard path == Self.phonePairPath || path.hasPrefix(Self.phonePairPath + "/") else { return nil }
        guard let window = host.phonePairing, window.enabledHere ?? LanConnectorPairing.phoneCodeEnabled else {
            return .json(404, #"{"error":"not_found"}"#)
        }
        // The code path lives INSIDE Pair a phone: once that window is shut
        // (a phone paired with the PIN, the time ran out, the person stopped
        // it), this one is shut with it, whatever its own clock says. Review
        // of the first draft: a PIN pairing left it taking offers.
        if host.pairing?.isOpen() != true, window.isOpenNow { window.close() }
        guard Self.hostIsLocal(request.headers["host"]) else { return .json(421, #"{"error":"host-not-local"}"#) }
        let isGet = request.method == "GET"
        let rest = String(path.dropFirst(Self.phonePairPath.count))
        if rest.isEmpty {
            guard request.method == "POST" else { return .json(405, #"{"error":"method"}"#) }
            guard window.isOpen() else { return .json(403, LanConnectorPairing.closedBody) }
            guard case .object(let asked)? = Self.body(request.body),
                  case .number(let v)? = asked["v"], v == 2, case .string(let commit)? = asked["commit"] else {
                return .json(400, #"{"error":"commit"}"#)
            }
            guard let identity = host.identity() else { return .json(503, #"{"error":"no_identity"}"#) }
            func text(_ key: String) -> String {
                if case .string(let given)? = asked[key] { return given }
                return ""
            }
            do throws(LanConnectorPairing.Refusal) {
                let offer = try window.request(commitment: commit, name: text("name"), app: text("app"),
                                               version: text("version"), address: request.remote, identity: identity)
                let body: JSONValue = .object([
                    "pairId": .string(offer.pairId), "pollSecret": .string(offer.pollSecret),
                    "deviceId": .string(offer.deviceId), "publicKey": .string(offer.publicKey),
                    "sig": .string(offer.sig), "identity": .string(offer.identity)])
                return .json(200, Self.jsonText(body))
            } catch .closed {
                return .json(403, LanConnectorPairing.closedBody)
            } catch .busy {
                return .json(409, LanConnectorPairing.phoneBusyBody)
            } catch {
                return .json(400, #"{"error":"commit"}"#)
            }
        }
        // `/api/devices/pair/<pairId>` and `/api/devices/pair/<pairId>/reveal`.
        let parts = rest.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard let pairId = parts.first, LanConnectorPairing.plausiblePairId(pairId) else {
            return .json(404, #"{"state":"unknown"}"#)
        }
        let secret = request.headers["x-khayt-poll"] ?? ""
        if parts.count == 1, isGet {
            guard let outcome = window.poll(pairId: pairId, secret: secret) else { return .json(404, #"{"state":"unknown"}"#) }
            return .json(200, #"{"state":"\#(outcome.rawValue)"}"#)
        }
        // The phone gives its own request up. Its poll secret is the proof;
        // an approval already given is not undone (409 says how it went).
        if parts.count == 1, request.method == "DELETE" {
            switch window.cancel(pairId: pairId, secret: secret) {
            case .cancelled: return .json(200, #"{"state":"cancelled"}"#)
            case .answered(let outcome): return .json(409, #"{"state":"\#(outcome.rawValue)"}"#)
            case .unknown: return .json(404, #"{"state":"unknown"}"#)
            }
        }
        if parts.count == 2, parts[1] == "reveal", request.method == "POST" {
            var publicKey = "", nonce = ""
            if case .object(let shown)? = Self.body(request.body) {
                if case .string(let k)? = shown["publicKey"] { publicKey = k }
                if case .string(let n)? = shown["nonce"] { nonce = n }
            }
            switch window.reveal(pairId: pairId, secret: secret, publicKey: publicKey, nonce: nonce) {
            case .accepted: return .json(200, #"{"state":"waiting"}"#)
            case .unknown: return .json(404, #"{"state":"unknown"}"#)
            case .already: return .json(409, #"{"reason":"already-revealed"}"#)
            case .refused: return .json(403, #"{"state":"expired","reason":"bad-reveal"}"#)
            }
        }
        return .json(404, #"{"state":"unknown"}"#)
    }

    /// `route`'s own spelling of a path: no trailing slash, `/v1` as `/api`.
    nonisolated static func routePath(_ raw: String) -> String {
        var path = raw
        if path.count > 1, path.hasSuffix("/") { path.removeLast() }
        if path == "/v1" || path.hasPrefix("/v1/") { path = "/api" + path.dropFirst(3) }
        return path
    }

    private func ownerPinRefusal(_ request: Request) async -> Response?? {
        guard request.headers["x-khayt-pin"] != nil || LanDevices.isSigned(request.headers) else { return nil }
        return .some(await pinGate(request))
    }

    /// Nil when the caller may pass; the refusal to send otherwise. The same
    /// answers, in the same order, as the Node server's `checkPinForGet`.
    ///
    /// Where the PIN may come from: the `x-khayt-pin` header — or `formPin`,
    /// which the caller reads out of the `/session` form's body or the queue
    /// page's old `/?pin=` bookmark. A `?pin=` on an API route is ignored, not
    /// accepted, read or write: it was accepted on every GET, so the PIN sat
    /// in the address of every phone-made link, in clear over plain HTTP.
    /// The phone sends the header and always has. Oct 2026 review.
    ///
    /// A request carrying the device headers is judged by them alone
    /// (`LanDevices`), wherever the PIN would have been: the same host and
    /// PIN-configured checks first, and no wrong-PIN count, since a 256-bit
    /// key is not a thing to guess. `headOnly` is the large-upload head,
    /// which has no body to check the signature over yet.
    func pinGate(_ request: Request, formPin: String? = nil, headOnly: Bool = false) async -> Response? {
        // A scoped API token stands in for the PIN — but ONLY on a route that
        // is part of the scope model and whose scope the token holds, which
        // `apiTokenGate` decided before any route ran. Anywhere else the PIN
        // still applies, so a token can never widen what it opens.
        if request.tokenScoped && formPin == nil { return nil }
        // DNS REBINDING: a web page the owner visits can point its own name at
        // this Mac and read the book through the owner's browser, same-origin.
        // A phone or a browser reaching the shop's book uses an address, a
        // `.local` name or `localhost` — never somebody else's domain.
        // Webhooks and the customer pages are not gated here, so a shop that
        // forwards a public domain to them is unaffected. Sep 2026 scan.
        guard Self.hostIsLocal(request.headers["host"]) else {
            return .json(421, #"{"error":"host-not-local"}"#)
        }
        guard !host.pin.isEmpty else {
            return .json(401, #"{"error":"Configure a LAN PIN in Khayt settings to access this data"}"#)
        }
        // ── A SHORT PIN OPENS NOTHING ─────────────────────────────────────
        //
        // Eight characters was the Online pane's rule only: a four-digit PIN
        // saved before it — or by the other app — kept opening the whole book
        // to anyone on the Wi-Fi, and ten thousand guesses is a day at the
        // per-address limit. Refused here, whoever wrote it, until the shop
        // sets a new one; the app says so in the Online pane. Oct 2026 review.
        guard !Self.pinTooShort(host.pin) else {
            return .json(401, #"{"reason":"pin-too-short","error":"The LAN PIN is too short. Set a new one of at least 8 characters in Khayt settings to access this data"}"#)
        }
        if let refused = connectorRefusal(request.headers, path: Self.routePath(request.path)) { return refused }
        if formPin == nil, LanDevices.isSigned(request.headers) {
            if headOnly, let id = request.headers["x-khayt-device"],
               let s = headStrikes[Self.headStrikeKey(id, request.remote)],
               host.now().timeIntervalSince(s.since) < Self.headStrikeWindow, s.count >= Self.headStrikeLimit {
                return .json(429, #"{"reason":"device-busy","error":"Too many failed uploads from here — try again later"}"#)
            }
            let verdict = host.devices.verify(headers: request.headers, method: request.method,
                                              target: request.target.isEmpty ? request.path : request.target,
                                              body: request.body, pin: host.pin,
                                              now: host.now(), headOnly: headOnly)
            guard verdict == .pass else {
                if !headOnly, request.body.count > Self.maxBody, verdict == .refused("device-auth", now: nil),
                   let id = request.headers["x-khayt-device"], host.devices.rulesRecord(id) != nil {
                    // An enrolled id whose signature is wrong on a body that
                    // came in through a head check: a strike for that address.
                    let now = host.now()
                    let key = Self.headStrikeKey(id, request.remote)
                    var s = headStrikes[key] ?? (0, now)
                    if now.timeIntervalSince(s.since) >= Self.headStrikeWindow { s = (0, now) }
                    s.count += 1
                    headStrikes[key] = s
                    if headStrikes.count > 1000 {
                        headStrikes = headStrikes.filter { now.timeIntervalSince($0.value.since) < Self.headStrikeWindow }
                    }
                }
                var refusal = Response.json(401, LanDevices.body(verdict))
                // ── "YOU ARE SIGNED OUT" IS SIGNED ───────────────────────
                //
                // A phone that hears `device-revoked` drops its key and its
                // copy of the book. Unsigned, anything on the Wi-Fi could say
                // it. So the refusal carries `x-khayt-reply-mac` under the
                // key the phone had, over this request's nonce, the status
                // and the body (`replyMac`, as `/api/devices/self`), and only
                // when the request itself verified under that key.
                if verdict == .refused("device-revoked", now: nil), !headOnly,
                   let nonce = request.headers["x-khayt-nonce"],
                   let key = host.devices.revokedReplyKey(headers: request.headers, method: request.method,
                                                          target: request.target.isEmpty ? request.path : request.target,
                                                          body: request.body, now: host.now()) {
                    refusal.headers["x-khayt-reply-mac"] = Self.replyMac(key: key, nonce: nonce, status: refusal.status, body: refusal.body)
                    refusal.headers["Cache-Control"] = "no-store"
                }
                // ── "YOUR CLOCK IS OFF" IS SIGNED TOO ────────────────────
                //
                // `device-clock` carries this Mac's `now`, and a phone resets
                // its offset to it. Unsigned, anything on the Wi-Fi could
                // steer a phone's clock. `verify` checks the request MAC
                // BEFORE the skew, so on a whole request (not a large-upload
                // head, whose MAC waits for the body) `device-clock` means the
                // signature verified: signed under that phone's key, over its
                // nonce. A request whose MAC failed is `device-auth`, unsigned.
                if case .refused("device-clock", _) = verdict, !headOnly,
                   let id = request.headers["x-khayt-device"], let nonce = request.headers["x-khayt-nonce"],
                   let key = host.devices.phoneKey(id) {
                    refusal.headers["x-khayt-reply-mac"] = Self.replyMac(key: key, nonce: nonce, status: refusal.status, body: refusal.body)
                    refusal.headers["Cache-Control"] = "no-store"
                }
                return refusal
            }
            // Verified in full: this id from this address has no strikes.
            if !headOnly, let id = request.headers["x-khayt-device"] {
                headStrikes.removeValue(forKey: Self.headStrikeKey(id, request.remote))
            }
            // The key is good: now what this PHONE's role opens (C9). On a
            // large-upload HEAD the MAC was not checked (there is no body
            // yet), so a refusal is NOT signed: a sniffed device id must not
            // get answers signed for a nonce of its choosing (whole-server
            // audit MED-1, Dec 2). The route signs once the body verifies.
            if !headOnly { let remote = request.remote; await MainActor.run { host.signedPhoneSeen?(remote) } }
            return await roleRefusal(request, sign: !headOnly)
        }
        // After the grace (item 67), a phone still sending the PIN is told to
        // pair by number BEFORE the PIN is read or counted: the same 401
        // whatever PIN it sent, and nothing added to any lockout.
        if formPin == nil, pinPairingRetired,
           case .refuse(let pairBy) = PinPhoneGrace.verdict(headers: request.headers, now: host.now(),
                                                           until: pinPhonesUntil) {
            var refused = Response.json(401, PinPhoneGrace.body(pairBy: pairBy))
            refused.headers[PinPhoneGrace.header] = pairBy
            return refused
        }
        let provided = (formPin ?? Self.pinProvided(request)).trimmingCharacters(in: .whitespaces)
        // Under the counter lock: see `lockCounters`.
        await lockCounters()
        defer { unlockCounters() }
        // The lockout arithmetic runs on the monotonic clock, never the wall
        // clock (see `Host.lockoutClock`). Every count below — per address,
        // whole server, the sweep — reads this one `now`, so they agree.
        let now = Date(timeIntervalSince1970: host.lockoutClock())
        // ── ONLY A STRANGER GETS THIS FAR ─────────────────────────────────
        //
        // An enrolled phone signs and has returned above, before any counter.
        // So everything below is a caller without a device key, and it is
        // counted as one: per IPv6 /64, link-local and the shop's own prefix
        // included (`pinThrottleKey`), and against ONE budget for the whole
        // server. Keyed by full address with the whole-server budget off on
        // the LAN, a phone on the Wi-Fi rotating its link-local or SLAAC
        // address had a fresh ten guesses a minute per address — unlimited
        // guessing. Oct 2026 review.
        let key = Self.pinThrottleKey(request.remote)
        let record = failures[key]
        // ── WHILE A PAIRING WINDOW IS OPEN, ITS OWN COUNT DECIDES ─────────
        //
        // The lockout below is what a guesser on the Wi-Fi holds shut, and
        // the phone being paired asks through it (its PIN check, its identity,
        // its enrolment). For the window the owner opened, the window's count
        // stands in for it: wrong PINs still add to the lockout here, for
        // after the window. In the window, `perAddress` wrong PINs shut that
        // address out of it, and `maxWrong` from all addresses close it.
        if let window = host.pairing, window.isOpen() {
            // Per address: one guesser is shut out of the window, not the
            // window shut for everyone (`LanPairingWindow`).
            if window.lockedOut(key) { return .json(429, LanPairingWindow.lockedBody) }
            guard Self.constantTimeEqual(provided, host.pin) else {
                if let bumped = try? await host.engine.lanBumpFailure(record, now: now) {
                    failures[key] = bumped
                }
                window.noteWrong(from: key)
                sweepFailures(now: now)
                return .json(401, #"{"error":"Unauthorized"}"#)
            }
            // A right PIN does NOT clear the count (see below).
            return nil
        }
        if (try? await host.engine.lanIsLockedOut(record, now: now)) == true {
            return .json(429, #"{"error":"Too many attempts — try again in 1 minute"}"#)
        }
        // ── THE MAC ITSELF IS NOT ON THE WHOLE-SERVER BUDGET ──────────────
        //
        // A home network is one /64, so a guesser on the Wi-Fi can hold that
        // budget shut — and with it the owner's own browser on this Mac (the
        // queue page's PIN-for-cookie exchange). Loopback never draws from it
        // and never spends it. It keeps its OWN per-address lockout, not
        // skipped: a tunnel or proxy the shop runs arrives as loopback too.
        let fromThisMac = Self.isLoopback(request.remote)
        if !fromThisMac,
           let g = try? await host.engine.lanGlobalThrottle(throttle, now: now, failed: false), g.blocked {
            return .json(429, #"{"error":"Too many attempts — try again later"}"#)
        }
        guard Self.constantTimeEqual(provided, host.pin) else {
            if let bumped = try? await host.engine.lanBumpFailure(record, now: now) {
                failures[key] = bumped
            }
            if !fromThisMac, let g = try? await host.engine.lanGlobalThrottle(throttle, now: now, failed: true) {
                throttle = Self.backedOff(g.state, was: throttle, trips: &throttleTrips, now: now)
            }
            sweepFailures(now: now)
            return .json(401, #"{"error":"Unauthorized"}"#)
        }
        // A right PIN does NOT clear its /64's count (#3103 follow-up, Dev Hub
        // Dec 7): the PIN is the lowest-entropy secret, and with guesses counted
        // per /64 a genuine phone's right PIN on the same prefix would keep
        // resetting a guesser's count. The count only expires; an owner who
        // mistyped twice carries those two for a minute.
        throttleTrips = 0
        if formPin == nil, PinPhoneGrace.isPinOnlyPhone(request.headers) {
            let remote = request.remote
            let build = PinPhoneGrace.build(fromUserAgent: request.headers["user-agent"])
            await MainActor.run { host.pinPhoneSeen?(remote, build) }
        }
        return nil
    }

    /// Is this remote address this Mac — `127.0.0.0/8`, `::1`, or IPv4-mapped loopback?
    nonisolated static func isLoopback(_ remote: String) -> Bool {
        let bare = String(remote.split(separator: "%", maxSplits: 1).first ?? "")
        if let v4 = IPv4Address(bare) { return v4.isLoopback }
        guard let v6 = IPv6Address(bare) else { return false }
        if let v4 = v6.asIPv4 { return v4.isLoopback }
        return v6.isLoopback
    }

    /// The PIN a request carries: the header, and nothing else.
    nonisolated static func pinProvided(_ request: Request) -> String {
        request.headers["x-khayt-pin"] ?? ""
    }

    /// The shortest owner PIN the server accepts — the Online pane's rule,
    /// held here too so a PIN saved before it (or by the other app) cannot
    /// open the book.
    nonisolated static let minimumPin = 8

    /// Whether an opened PIN is long enough to guard the book. Empty is "not
    /// configured", which is a different message, so it is not "too short".
    nonisolated static func pinTooShort(_ opened: String) -> Bool {
        let p = opened.trimmingCharacters(in: .whitespaces)
        return !p.isEmpty && p.count < minimumPin
    }

    /// `application/json`, with or without parameters (`; charset=utf-8`).
    nonisolated static func isJSON(_ contentType: String?) -> Bool {
        guard let type = contentType?.split(separator: ";").first else { return false }
        return type.trimmingCharacters(in: .whitespaces).lowercased() == "application/json"
    }

    /// Connections open now, in all and per `throttleKey`.
    private var open = 0
    private var openBy: [String: Int] = [:]
    /// A kept-alive connection waiting for its next request, oldest first.
    struct IdleConnection {
        let id: ObjectIdentifier
        let who: String
        let connection: NWConnection
    }
    var waiting: [IdleConnection] = []
    /// `Idempotency-Key` answers, per scope and key (`LanServer+Idempotency`).
    let idempotency = LanIdempotencyStore()

    /// Which idle connection to close for a new one: the oldest from the same
    /// address when that address is at its cap, else the oldest of all.
    nonisolated static func idleToClose(_ idle: [IdleConnection], who: String, addressOnly: Bool) -> Int? {
        if let mine = idle.firstIndex(where: { $0.who == who }) { return mine }
        return addressOnly ? nil : (idle.isEmpty ? nil : 0)
    }

    enum Room: Equatable { case free, close(Int), refuse }

    /// Whether a new connection from `who` is served, and which idle one gives
    /// way for it. An address AT ITS OWN CAP only ever closes one of its own
    /// idle connections — also when the server as a whole is full. That case
    /// read `addressOnly: atAddressCap && !atCap`, so a host already holding
    /// its 16 could, once the server was full, close the phones' idle
    /// connections one by one and take every slot (pre-release review M4,
    /// Dec 2).
    nonisolated static func makeRoom(_ idle: [IdleConnection], who: String, open: Int, openByWho: Int) -> Room {
        let atCap = open >= maxConnections
        let atAddressCap = openByWho >= maxConnectionsPerAddress
        guard atCap || atAddressCap else { return .free }
        return idleToClose(idle, who: who, addressOnly: atAddressCap).map(Room.close) ?? .refuse
    }

    nonisolated static let maxConnections = 64
    nonisolated static let maxConnectionsPerAddress = 16

    nonisolated static func remote(of connection: NWConnection) -> String {
        if case .hostPort(let h, _) = connection.endpoint { return "\(h)" }
        return "?"
    }

    /// Browser queueSessions for the queue page: token → when it stops working.
    private var queueSessions: [String: Date] = [:]
    nonisolated static let sessionLife: TimeInterval = 12 * 3600
    nonisolated static let maxSessions = 200

    /// A fresh 256-bit session, set as a cookie, and the browser sent on.
    ///
    /// The `Secure` cookie flag is NOT set: this server speaks plain HTTP,
    /// and a browser would refuse to send a Secure cookie back over it — the
    /// flag would only break the session.
    private func sessionResponse(to location: String) -> Response {
        let now = host.now()
        queueSessions = queueSessions.filter { $0.value > now }
        while queueSessions.count >= Self.maxSessions, let oldest = queueSessions.min(by: { $0.value < $1.value })?.key {
            queueSessions.removeValue(forKey: oldest)
        }
        var rng = SystemRandomNumberGenerator()
        let token = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &rng)) }.joined()
        queueSessions[token] = now.addingTimeInterval(Self.sessionLife)
        return Response(status: 303, headers: [
            "Location": location, "Cache-Control": "no-store",
            "Set-Cookie": "khayt_lan=\(token); Path=/; HttpOnly; SameSite=Strict; Max-Age=\(Int(Self.sessionLife))",
        ])
    }

    /// Does this request carry a live session?
    private func hasSession(_ request: Request) -> Bool {
        guard let token = Self.cookie("khayt_lan", in: request.headers["cookie"]),
              let until = queueSessions[token] else { return false }
        if until <= host.now() { queueSessions.removeValue(forKey: token); return false }
        return true
    }

    /// One cookie's value out of a `Cookie:` header; nil when it is absent.
    nonisolated static func cookie(_ name: String, in header: String?) -> String? {
        for part in (header ?? "").split(separator: ";") {
            let kv = part.trimmingCharacters(in: .whitespaces).split(separator: "=", maxSplits: 1)
            if kv.count == 2, kv[0] == name { return String(kv[1]) }
        }
        return nil
    }

    /// The smallest page that asks for the PIN, and posts it.
    nonisolated static func pinForm(wrong: Bool = false) -> Response {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Khayt</title><style>body{font-family:-apple-system,system-ui,sans-serif;background:#0f172a;color:#e2e8f0;
        display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}form{display:flex;gap:8px}
        input,button{font-size:18px;padding:10px 14px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#e2e8f0}
        input{\(wrong ? "border-color:#f87171;" : "")width:9em}</style></head><body>
        <form method="post" action="/session"><input type="password" name="pin" inputmode="numeric"
        autocomplete="current-password" placeholder="PIN" autofocus><button type="submit">&rarr;</button></form>
        </body></html>
        """
        return Response(status: wrong ? 401 : 200,
                        headers: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"],
                        body: Data(html.utf8))
    }

    /// The whole server's wrong-PIN budget — see `KhaytEngine.lanGlobalThrottle`.
    private var throttle = KhaytEngine.LanThrottle()
    /// How many times in a row the whole-server budget has tripped (`backedOff`).
    private var throttleTrips = 0

    /// Is this `Host` header one a phone or the shop's own browser would send:
    /// an IP address, `localhost`, or a Bonjour `.local` name? Anything else
    /// is somebody's domain pointed at this Mac. No header at all is not a
    /// browser (every browser sends one), and is let through.
    nonisolated static func hostIsLocal(_ header: String?) -> Bool {
        guard var h = header?.trimmingCharacters(in: .whitespaces).lowercased(), !h.isEmpty else { return true }
        if h.hasPrefix("[") {                                  // [v6]:port
            guard let close = h.firstIndex(of: "]") else { return false }
            h = String(h[h.index(after: h.startIndex)..<close])
            return IPv6Address(h) != nil
        }
        if let colon = h.lastIndex(of: ":"), h.firstIndex(of: ":") == colon { h = String(h[..<colon]) }
        if h.hasSuffix(".") { h.removeLast() }
        if IPv4Address(h) != nil || IPv6Address(h) != nil { return true }
        return h == "localhost" || h.hasSuffix(".local")
    }

    /// The key every per-visitor limit counts against — webhook signatures,
    /// forms, estimates and open connections (wrong PINs count against
    /// `pinThrottleKey`, stricter): the address, or for
    /// a GLOBAL IPv6 address from beyond this Mac's own network its /64 (an
    /// IPv4-mapped address counts as its IPv4 address).
    ///
    /// ── A /64 IS ONE ATTACKER ONLY WHEN IT IS SOMEBODY ELSE'S ────────────
    ///
    /// The /64 went in so a stranger with a whole prefix of addresses could
    /// not have a fresh lockout per address. But the shop's OWN network is a
    /// /64 too: every phone on the Wi-Fi has a link-local `fe80::` address
    /// (which is what a Bonjour-found Mac is reached over) and a SLAAC address
    /// in the router's prefix. Keyed by /64, they were all ONE visitor — ten
    /// wrong PINs from anyone on the Wi-Fi locked the owner's iPhone out with
    /// the right PIN, and every IPv6 device shared one intake budget and one
    /// slice of the connection cap. So link-local, unique-local (`fc00::/7`),
    /// loopback, and any address inside a prefix on one of this Mac's own
    /// interfaces is keyed by its FULL address. Oct 2026 review.
    nonisolated static func throttleKey(_ remote: String) -> String {
        throttleKey(remote, onLink: LanOnLink.prefixes())
    }

    /// `throttleKey` against a given list of this Mac's own prefixes — the
    /// seam the tests use, so they do not depend on the Wi-Fi they run on.
    nonisolated static func throttleKey(_ remote: String, onLink: [LanOnLink.Prefix]) -> String {
        let bare = String(remote.split(separator: "%", maxSplits: 1).first ?? "")
        guard bare.contains(":"), let v6 = IPv6Address(bare) else { return bare }
        if let v4 = v6.asIPv4 { return "\(v4)" }
        let bytes = [UInt8](v6.rawValue)
        let hex = { (b: ArraySlice<UInt8>) in b.map { String(format: "%02x", $0) }.joined() }
        if LanOnLink.keyedByFullAddress(bytes, onLink: onLink) { return "v6:" + hex(bytes[...]) }
        return "v6/64:" + hex(bytes.prefix(8))
    }

    /// The map of failed addresses cannot grow without bound — an attacker
    /// with many addresses would otherwise fill memory one wrong PIN at a
    /// time. Expired records go first; the cap is the Node server's.
    ///
    /// A LIVE LOCKOUT IS NEVER THE ONE EVICTED: dropping one hands its owner
    /// a fresh ten guesses, so filling the map was a way to unlock yourself.
    /// Past the cap only buckets still counting go; if every one left is a
    /// lockout the map is let grow, and the whole-server budget bounds how
    /// fast it can (fifty wrong PINs a minute is five lockouts).
    private func sweepFailures(now: Date) {
        guard failures.count > Self.maxFailureKeys else { return }
        failures = Self.swept(failures, now: now, cap: Self.maxFailureKeys)
    }

    /// `sweepFailures`' rule, on its own so a test can hold it.
    nonisolated static func swept(_ map: [String: KhaytEngine.LanFailures], now: Date,
                                  cap: Int) -> [String: KhaytEngine.LanFailures] {
        let ms = now.timeIntervalSince1970 * 1000
        var out = map.filter { $0.value.resetAt > ms }
        guard out.count > cap else { return out }
        let counting = out.filter { $0.value.count < perAddressLimit }.keys
        for key in counting.prefix(out.count - cap) { out.removeValue(forKey: key) }
        return out
    }

    /// `lib/lan-auth.js PER_IP_LIMIT` — a bucket at this count is a lockout.
    nonisolated static let perAddressLimit: Double = 10

    /// The key a wrong PIN counts against: the address, and for ANY IPv6
    /// address its /64 — the shop's own network included, unlike
    /// `throttleKey`. A phone owns its whole /64 of SLAAC addresses and can
    /// mint link-local ones, so on the PIN path a full address is not one
    /// guesser. The owner's own phones sign and never reach this count.
    nonisolated static func pinThrottleKey(_ remote: String) -> String { guessKey(remote) }

    /// The key every count of WRONG GUESSES at a secret is kept under — the
    /// PIN, an API token, a webhook signature, the printer webhook's token,
    /// the slicer key: the address, and for ANY IPv6 address its /64, on-link
    /// included (LAN audit, Dec 6). A device owns its whole /64 and can mint
    /// link-local addresses, so a full address let a guesser rotate into a
    /// fresh budget. A genuine device never fails these, so sharing a /64
    /// costs nobody anything. The connection cap and the intake budgets stay
    /// on `throttleKey`, where a shared /64 would throttle the shop's own
    /// phones together (Oct 2026); they have whole-server caps beside them.
    nonisolated static func guessKey(_ remote: String) -> String {
        let bare = String(remote.split(separator: "%", maxSplits: 1).first ?? "")
        guard bare.contains(":"), let v6 = IPv6Address(bare) else { return bare }
        if let v4 = v6.asIPv4 { return "\(v4)" }
        return "v6/64:" + [UInt8](v6.rawValue).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// The whole-server budget, with backoff: each time it trips again the
    /// cooldown doubles, up to `maxCooldownDoublings`. Fifty a minute alone is
    /// seventy thousand guesses a day; doubling makes a guesser that never
    /// stops wait sixteen minutes for each fifty. A right PIN, or a quiet
    /// stretch as long as the longest cooldown, starts the count again.
    nonisolated static let maxCooldownDoublings = 4
    nonisolated static func backedOff(_ next: KhaytEngine.LanThrottle, was: KhaytEngine.LanThrottle,
                                      trips: inout Int, now: Date) -> KhaytEngine.LanThrottle {
        guard next.blockedUntil > was.blockedUntil else { return next }   // did not trip
        let ms = now.timeIntervalSince1970 * 1000
        let longest = 60_000 * Double(1 << maxCooldownDoublings)
        trips = ms > was.blockedUntil + longest ? 1 : trips + 1
        var out = next
        out.blockedUntil = ms + 60_000 * Double(1 << min(trips - 1, maxCooldownDoublings))
        return out
    }

    /// Constant-time, in Swift, on the platform's own primitive shape: every
    /// byte is compared whatever the first mismatch, and a length difference
    /// is folded in rather than returned early.
    nonisolated static func constantTimeEqual(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        var diff = x.count ^ y.count
        for i in 0..<max(x.count, y.count) {
            let l = i < x.count ? x[i] : 0
            let r = i < y.count ? y[i] : 0
            diff |= Int(l ^ r)
        }
        return diff == 0
    }

    // MARK: - Small things

    /// `YYYY-MM-DD` in this Mac's own day, as the Node server's `localDay`.
    nonisolated static func localDay(_ date: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    /// The time as the queue page prints it — the Node server's
    /// `toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })`.
    /// `[]` there is the browser's locale; here it is this Mac's, with the
    /// digits this Mac asked for (`Digits`).
    nonisolated static func clockText(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Digits.macLocale
        f.timeStyle = .short
        f.dateStyle = .none
        return f.string(from: date)
    }

    nonisolated static func bundledIcon(_ name: String) -> Data? {
        let base = name.replacingOccurrences(of: ".png", with: "")
        guard let url = AppResources.bundle.url(forResource: base, withExtension: "png") else { return nil }
        return try? Data(contentsOf: url)
    }

    /// A one-pixel PNG, for a build with no icon — the Node server's fallback.
    static let onePixel = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!

    /// The address a phone should be told: Wi‑Fi/LAN IPv4 (192.168.x, 10.x,
    /// 172.16–31.x) over anything else, loopback never — the Node server's
    /// `pickLanIPv4`, on getifaddrs.
    /// This Mac's Bonjour name, without `.local` (System Settings ▸ General ▸
    /// Sharing ▸ Local hostname), or nil.
    nonisolated static func localHostName() -> String? {
        guard let name = SCDynamicStoreCopyLocalHostName(nil) as String?, !name.isEmpty else { return nil }
        return name
    }

    /// `http://<name>.local:<port>` first, then `http://<ip>:<port>`; either
    /// may be missing. No trailing slash: it is typed into a slicer.
    nonisolated static func slicerAddresses(localName: String?, ip: String?, port: UInt16) -> [String] {
        var out: [String] = []
        if let name = localName?.trimmingCharacters(in: .whitespaces), !name.isEmpty {
            out.append("http://\(name).local:\(port)")
        }
        if let ip, !ip.isEmpty { out.append("http://\(ip):\(port)") }
        return out
    }

    nonisolated static func lanIPv4() -> String? {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return nil }
        defer { freeifaddrs(head) }
        var candidates: [(name: String, address: String)] = []
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let entry = cursor {
            defer { cursor = entry.pointee.ifa_next }
            guard let addr = entry.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
                  (Int32(entry.pointee.ifa_flags) & IFF_UP) != 0,
                  (Int32(entry.pointee.ifa_flags) & IFF_LOOPBACK) == 0 else { continue }
            var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &buffer, socklen_t(buffer.count),
                              nil, 0, NI_NUMERICHOST) == 0 else { continue }
            candidates.append((String(cString: entry.pointee.ifa_name), String(cString: buffer)))
        }
        let ranked = candidates.sorted { a, b in Self.rank(a) < Self.rank(b) }
        return ranked.first?.address
    }

    nonisolated private static func rank(_ c: (name: String, address: String)) -> Int {
        var score = 10
        if c.address.hasPrefix("192.168.") { score = 0 }
        else if c.address.hasPrefix("10.") { score = 1 }
        else if c.address.hasPrefix("172.") { score = 2 }
        if c.name.hasPrefix("en") { score -= 5 }   // Wi‑Fi and Ethernet before VPNs and bridges
        return score
    }
}

/// A flag that is true for exactly one caller, from any thread.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var fired = false
    func first() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if fired { return false }
        fired = true
        return true
    }
}

// MARK: - The shop's side

/// What the server was started with. Equatable so a save that changed none of
/// it leaves the server running rather than dropping every phone's connection.
struct LanConfig: Equatable, Sendable {
    var enabled: Bool
    var port: UInt16
    var bindLan: Bool
    /// The PIN as STORED — sealed — not opened. Comparing sealed strings is
    /// enough to know whether it changed, and keeps the opened PIN out of one
    /// more place.
    var pin: String
    /// The storefront webhook secrets as STORED — sealed — for the same
    /// reason: a changed secret has to restart the server, because it is
    /// opened once at start and never read back out of the book per request.
    var storefrontSecrets: [String: String] = [:]
    /// The carriers' webhook secrets as STORED, for the same reason.
    var carrierSecrets: [String: String] = [:]
    /// The intake form's and the calendar feed's tokens as STORED, for the
    /// same reason. They were not here, so a token rotated by the other app
    /// or a sync left the OLD one opening the form and the feed until this
    /// Mac restarted. Oct 2026 review.
    var intakeToken: String = ""
    var calendarToken: String = ""
    /// The printer webhook's token as STORED, for the same reason.
    var webhookToken: String = ""
}

extension Shop {
    /// The LAN block of the settings, read the way the Electron page reads it.
    var lanConfig: LanConfig {
        let lan = SettingsReader(settings: SettingsReader(settings: settingsDict).object("lanApi"))
        let raw = lan.number("port", 3219)
        let port = (raw >= 1 && raw <= 65535) ? UInt16(raw) : 3219
        return LanConfig(enabled: lan.flag("enabled"), port: port, bindLan: lan.flag("bindLan"), pin: lan.text("pin"),
                         storefrontSecrets: ["salla": lan.text("sallaWebhookSecret"),
                                             "zid": lan.text("zidWebhookSecret")],
                         carrierSecrets: carrierSecretsStored,
                         intakeToken: lan.text("intakeToken"), calendarToken: lan.text("calendarToken"),
                         webhookToken: lan.text("webhookToken"))
    }

    /// The address a phone is told, while the server is up.
    var lanURL: String? {
        #if DEBUG
        if let pretend = Self.pretendLanURL { return pretend }
        #endif
        guard let server = lanServer, server.running, let running = lanRunning else { return nil }
        let host = running.bindLan ? (LanServer.lanIPv4() ?? "127.0.0.1") : "127.0.0.1"
        return "http://\(host):\(server.port)/"
    }

    /// What the snapshot runner shows instead of asking a server that is not
    /// running there (the website's screenshots). Nil in the app, always.
    nonisolated(unsafe) static var pretendSlicerAddresses: [String]?

    #if DEBUG
    /// The help screenshots' address for "Pair a phone" (`SnapshotHelp`):
    /// a TEST-NET documentation address (RFC 5737), never a real one. DEBUG
    /// only, and nil except while that one slot is photographed.
    nonisolated(unsafe) static var pretendLanURL: String?
    #endif

    /// The addresses a SLICER is given, best first, while the server is on
    /// the network: this Mac's Bonjour name (`Workshop-Mac.local`), which a
    /// new DHCP lease or another Wi‑Fi does not change, then its IPv4 as the
    /// fallback for a network without Bonjour. OrcaSlicer stores what it is
    /// given, and an IP that moved broke that silently (launch review item
    /// 6, Dec 1). The server accepts `.local` hosts (`hostIsLocal`).
    var slicerAddresses: [String] {
        if let pretend = Self.pretendSlicerAddresses { return pretend }
        guard let server = lanServer, server.running, lanRunning?.bindLan == true else { return [] }
        return LanServer.slicerAddresses(localName: LanServer.localHostName(), ip: LanServer.lanIPv4(), port: server.port)
    }

    /// Make the running server match the book: start it, stop it, or restart
    /// it when the port or the PIN changed. Called from every `load`, which is
    /// also every save.
    ///
    /// Only a real book autostarts. The sample is opened by every test in the
    /// suite, in parallel, and a listener per test on one port is a suite that
    /// fails on whichever test came second.
    func syncLanServer() async {
        guard source.build != nil else { return }
        let wanted = lanConfig
        guard wanted.enabled else { stopLanServer(); return }
        if let running = lanRunning, running == wanted, lanServer?.running == true { return }
        await startLanServer()
    }

    func startLanServer() async {
        // The date phones on the PIN must pair by number by (item 67): set
        // once, never moved later, before the server answers anyone.
        await stampPinPhonesUntil()
        // A restart (a settings save) keeps an open pairing window; a start
        // that fails, or comes up on loopback, closes it below.
        stopLanServer(keepPairing: true)
        lanProblem = nil
        guard let engine else { lanPairing.serverStopped(); lanConnectorPairing.serverStopped(); lanPhonePairing.serverStopped(); lanProblem = words.callIt("mac.move_no_engine"); return }
        let config = lanConfig
        // Sealed on disk by whichever app wrote it; opened here, once, and
        // handed to the server — never read back out of the book per request.
        let pin = (try? await Secrets.open(config.pin, for: source)) ?? ""
        let intakeToken = (try? await Secrets.open(config.intakeToken, for: source)) ?? ""
        let calendarToken = await ensureCalendarToken()
        var host = LanServer.Host(store: { [weak self] in self?.lanBook ?? [:] }, pin: pin, engine: engine)
        host.intakeToken = intakeToken
        host.calendarToken = calendarToken
        host.devices = lanDeviceStore
        host.pairing = lanPairing
        host.connectorPairing = lanConnectorPairing
        host.phonePairing = lanPhonePairing
        host.pinPhoneSeen = { [weak self] address, build in self?.notePinPhone(address, build: build) }
        host.signedPhoneSeen = { [weak self] address in self?.forgetPinPhone(address) }
        host.pinPhonesUntil = pinPhonesStamp
        // "Show prices in OrcaSlicer": this Mac's, beside "Pair a slicer".
        host.connectorPrices = { LanConnectorPairing.pricesOn }
        host.slicePriceContext = { [weak self] in self?.slicePriceContext ?? .object([:]) }
        host.library = { [weak self] q, folder, offset, limit, filter in
            await self?.phoneLibrary(q: q, folder: folder, offset: offset, limit: limit, filter: filter) ?? .object([:])
        }
        host.libraryThumb = { [weak self] id in await self?.phoneLibraryThumb(id) }
        host.libraryEstimate = { [weak self] id, plate, qty in
            await self?.phoneLibraryEstimate(id, plate: plate, qty: qty) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        var secrets: [String: String] = [:]
        for (platform, sealed) in config.storefrontSecrets where !sealed.isEmpty {
            secrets[platform] = (try? await Secrets.open(sealed, for: source)) ?? ""
        }
        host.storefrontSecrets = secrets
        host.pricing = { [weak self] in self?.pricingBook ?? [:] }
        host.machinesLive = { [weak self] in self?.machinesLive() ?? [] }
        host.printerCommand = { [weak self] id, verb in
            await self?.phonePrinterCommand(id, verb) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.networkSwitch = { [weak self] body, name in
            await self?.phoneSetOutbound(body: body, deviceName: name) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.printedOutsideReads = { [weak self] id in
            guard let self else { return .array([]) }
            return try await self.outsideReads(machineId: id)
        }
        host.cameraAwake = { [weak self] id in
            await self?.phoneCameraAwake(id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.qcFail = { [weak self] id, body in
            await self?.phoneQcFail(id, body: body) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.bedClear = { [weak self] id in
            await self?.phoneBedClear(id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.printerFiles = { [weak self] id, job in
            await self?.phonePrinterFiles(id, jobId: job) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.printerSend = { [weak self] id, body, who in
            await self?.phonePrinterSend(id, body: body, who: who) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.printerSendStatus = { [weak self] id, who in
            self?.phonePrinterSendStatus(id, who: who) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.timelapse = { [weak self] id in
            await self?.phoneTimelapse(id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.keepTimelapse = { [weak self] id in
            await self?.phoneKeepTimelapse(id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.duplicate = { [weak self] id, body, viaToken in
            await self?.phoneDuplicate(id, body: body, viaToken: viaToken) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.trays = { [weak self] id in
            await self?.phoneTrays(id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.linkTray = { [weak self] id, head, body in
            await self?.phoneLinkTray(id, head: head, body: body) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.addJobPhoto = { [weak self] id, data in
            await self?.phoneAddJobPhoto(id, data) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.addExpense = { [weak self] body in
            await self?.phoneAddExpense(body) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.importRequest = { [weak self] device, body in
            await self?.phoneImportRequest(device: device, body: body) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.importDecision = { [weak self] device, id in
            await self?.phoneImportDecision(device: device, id: id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.importCleared = { [weak self] device, id in
            await self?.phoneImportCleared(device: device, id: id) ?? (503, #"{"ok":false,"reason":"busy"}"#)
        }
        host.failed = { [weak self] said in
            guard let self else { return }
            self.lanPairing.serverStopped()
            self.lanConnectorPairing.serverStopped(); self.lanPhonePairing.serverStopped()
            self.lanProblem = self.words.callIt("mac.lan_failed", ["error": .string(said)])
        }
        var carrierSecrets: [String: String] = [:]
        for (carrier, sealed) in config.carrierSecrets where !sealed.isEmpty {
            carrierSecrets[carrier] = (try? await Secrets.open(sealed, for: source)) ?? ""
        }
        host.carrierSecrets = carrierSecrets
        host.replayFile = source.build?.storeURL.deletingLastPathComponent()
            .appending(path: "khayt-mac-webhook-seen.json")
        host.idempotencyFile = source.build?.storeURL.deletingLastPathComponent()
            .appending(path: "khayt-mac-idempotency.json")
        host.carrierEvent = { [weak self] event, at in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.recordCarrierEvent(event, at: at)
        }
        host.storefrontOrder = { [weak self] platform, payload in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.recordStorefrontOrder(platform, payload: payload)
        }
        host.record = { [weak self] entry in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            try await self.recordIntake(entry)
        }
        host.approve = { [weak self] id, nowIso, seen in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.approveQuote(id, nowIso: nowIso, seen: seen)
        }
        host.sliceUpload = { [weak self] data, ext in
            guard let self else { return nil }
            return await self.sliceCustomerUpload(data, ext: ext)
        }
        host.survey = { [weak self] token, rating, comment, nowIso in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.recordSurvey(token: token, rating: rating, comment: comment, nowIso: nowIso)
        }
        // A paired phone's changes, folded into the book. Switched on here and
        // nowhere else: the capability is nil by default precisely so that
        // taking a phone's edits is something this app decides to do.
        host.fold = { [weak self] payload in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.foldFromPhone(payload)
        }
        // The REST API (`LanServer+Rest`): what the routes read, and their
        // writes through the book's own write chain. The printer webhook's
        // token is sealed on disk like the PIN, and opened here, once.
        host.restBook = { [weak self] in self?.lanRestBook ?? [:] }
        host.restWrite = { [weak self] op, args in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.lanRestWrite(op, args: args)
        }
        if !config.webhookToken.isEmpty {
            host.printerWebhookToken = (try? await Secrets.open(config.webhookToken, for: source)) ?? ""
        }
        // Khayt as a printer in the slicer: off until the shop switches it on
        // (`SlicerKey`), asked per request so the switch needs no restart.
        host.slicerKey = { SlicerKey.active() }
        // And a paired plugin only while the same switch is on.
        host.slicersAccepting = { SlicerKey.accepting }
        host.slicerReceive = { [weak self] file, name in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            try await self.receiveSlicerUpload(file, name: name)
        }
        // A paired slicer plugin's file (`LanServer+Connector`): dark while
        // "Pair a slicer" is off, like the pairing itself.
        host.connectorReceive = { [weak self] file, name, origin in
            guard let self else { throw CocoaError(.fileWriteUnknown) }
            return try await self.receiveConnectorUpload(file, name: name, origin: origin)
        }
        host.slicerInbox = { [weak self] in self?.slicerUploads ?? [] }
        host.slicerDuplicateSeen = { [weak self] name in self?.slicerDuplicate = name }
        if let root = slicerInboxRoot {
            host.sliceFolder = SlicerInbox.sliceRecords(root: root)
            host.slicerScratch = SlicerInbox.incoming(root: root)
            // Nothing is uploading before the server starts, so whatever is
            // here was left by a quit or a crash mid-upload: up to a GiB a
            // file, in a folder nobody sees.
            SlicerInbox.sweepIncoming(root: root)
        }
        await reloadSlicerInbox()
        // The upload key into its cache OFF the main actor, so the first request
        // does not wait on the Keychain on the main thread (review item 7).
        if SlicerKey.accepting { _ = await Task.detached { SlicerKey.current() }.value }
        let server = LanServer(host: host)
        do {
            _ = try await server.start(port: config.port, bind: config.bindLan ? .lan : .loopback)
            lanServer = server
            lanRunning = config
            lanCalendarToken = calendarToken
            // On loopback no phone can reach it, so there is nothing to pair.
            if !config.bindLan { lanPairing.serverStopped(); lanConnectorPairing.serverStopped(); lanPhonePairing.serverStopped() }
            // The server refuses a short PIN on every owner route; the shop
            // is told why here rather than finding its phone locked out.
            if LanServer.pinTooShort(pin) {
                lanProblem = words.callIt("mac.lan_pin_too_short_stored",
                                          ["n": .number(Double(LanServer.minimumPin))])
            }
        } catch {
            lanPairing.serverStopped()
            lanConnectorPairing.serverStopped(); lanPhonePairing.serverStopped()
            lanProblem = Self.lanFailure(error, port: Int(config.port), words: words)
        }
    }

    /// A failure to start, as a sentence.
    ///
    /// Settings → Online printed Swift's own description of the error —
    /// "POSIXErrorCode(rawValue: 48): Address already in use" — which tells a
    /// shop nothing it can act on. The two a shop actually meets are named;
    /// anything else keeps the old line, with the system's words rather than
    /// the type's.
    static func lanFailure(_ error: Error, port: Int, words: Words) -> String {
        let code: POSIXErrorCode? = {
            if case .posix(let c)? = error as? NWError { return c }
            return (error as? POSIXError)?.code
        }()
        let port = String(port)
        switch code {
        case .EADDRINUSE?:
            return words.callIt("mac.lan_port_busy", ["port": .string(port)])
        case .EACCES?, .EPERM?:
            return words.callIt("mac.lan_port_denied", ["port": .string(port)])
        case .EADDRNOTAVAIL?:
            return words.callIt("mac.lan_no_address")
        default:
            return words.callIt("mac.lan_failed", ["error": .string(LanServer.plain(error))])
        }
    }

    /// A customer's request, into the book's waiting list — the entry the
    /// shared rule built, appended inside the write, then the window reloads
    /// from the file so the request is on the Waiting screen at once.
    /// A phone's write made from a copy the Mac has since changed (#2854
    /// money review).
    ///
    /// The phone sends `baseRev` on each delta and tombstone of a record it
    /// edited: the rev it read before editing (`BookReader.annotated`). A
    /// whole-job write — a void, a credit — folded by "the later one wins"
    /// replaced a payment the Mac recorded after the phone's pull, whenever
    /// the phone's clock ran ahead. So, from a phone that says it can take the
    /// answer (`handlesStale: true`, #3013 onwards), a batch with any stale
    /// entry is refused WHOLE — nothing is written — and the phone pulls again
    /// and redoes its edit on the Mac's copy. A phone that does not say so
    /// folds as before: refusing it would stop every LAN edit it sends, since
    /// it cannot read the reply (#3017 review).
    struct StalePhoneWrite: Error, Equatable {
        /// `rev` is nil when the record is gone from the book (deleted since
        /// the phone's pull): stale, and said as `"rev": null`.
        struct Record: Equatable { let collection: String; let id: String; let baseRev: JSONValue; let rev: Double? }
        let records: [Record]
        /// `409 {error:'stale', stale:[{collection,id,baseRev,rev}]}` — deltas
        /// in payload order, then tombstones in payload order, the shape
        /// `lib/sync.js staleDeltas` gives. Every number in it is finite (a
        /// non-finite baseRev is echoed as null), so it always encodes.
        var body: String {
            let list = records.map { r -> JSONValue in
                .object(["collection": .string(r.collection), "id": .string(r.id),
                         "baseRev": r.baseRev, "rev": r.rev.map(JSONValue.number) ?? .null])
            }
            let v: JSONValue = .object(["error": .string("stale"), "stale": .array(list)])
            return (try? String(decoding: JSONEncoder().encode(v), as: UTF8.self)) ?? #"{"error":"stale","stale":[]}"#
        }
    }

    /// The batch carries the capability: its phone can read a 409 stale.
    nonisolated static func handlesStale(_ payload: [String: JSONValue]) -> Bool {
        payload["handlesStale"] == .bool(true)
    }

    // ── AN EXPENSE INSIDE A FILED VAT RETURN, FROM A PHONE (#87) ─────────
    //
    // The phone checks its own expenses before it sends (KhaytCore
    // `ExpenseRefusals`, the same rules as here), but only against the
    // settings of its last pull: the owner may have filed the quarter since.
    // So the Mac asks the rules again, inside the write, on the book as it is:
    // a NEW expense is an add (`refuseIfStale` never sees it: no baseRev), an
    // edit is judged against the Mac's own copy, a tombstone is a delete.
    // A phone that says `handlesRefused` is answered 409, nothing of the batch
    // applied, with every refused key named (and `stale` beside it when that
    // applies too); a phone that does not is folded as before, and what the
    // book held is kept and the fact logged, so the owner sees it.

    /// One expense the rules refuse: its key, why, and the filed period when that is why.
    struct RefusedExpense: Equatable, Sendable {
        let id: String
        let reason: String
        let period: String?
        var json: JSONValue {
            var o: [String: JSONValue] = ["collection": .string("expenses"), "id": .string(id), "reason": .string(reason)]
            if let period { o["period"] = .string(period) }
            return .object(o)
        }
    }

    /// The reasons a phone's expense is refused for: the filed-return rules
    /// only. A malformed record is the fold's business, as before.
    nonisolated static let expenseRefusalReasons: Set<String> = ["filed_period", "bad_date", "settings_lost", "no_settings"]

    /// The batch carries the capability: its phone can read a 409 refused.
    nonisolated static func handlesRefused(_ payload: [String: JSONValue]) -> Bool {
        payload["handlesRefused"] == .bool(true)
    }

    /// Every expense in the batch the rules refuse, deltas in payload order
    /// then tombstones, judged against `root` (the book inside the write).
    nonisolated static func refusedExpenses(_ payload: [String: JSONValue], root: [String: JSONValue]) -> [RefusedExpense] {
        var held: [String: JSONValue] = [:]
        var all: [JSONValue] = []
        if case .array(let rows)? = root["expenses"] {
            all = rows
            for row in rows { if case .object(let o) = row, case .string(let id)? = o["id"], held[id] == nil { held[id] = row } }
        }
        let settings = root["settings"]
        var out: [RefusedExpense] = []
        func take(_ id: String, _ r: ExpenseRefusals.Refusal?) {
            guard let r, expenseRefusalReasons.contains(r.refused) else { return }
            out.append(RefusedExpense(id: id, reason: r.refused, period: r.period))
        }
        if case .array(let deltas)? = payload["deltas"] {
            for case .object(let d) in deltas where d["collection"] == .string("expenses") {
                guard case .object(let rec)? = d["record"], case .string(let id)? = rec["id"], !id.isEmpty else { continue }
                if let mine = held[id] {
                    if let r = rawEditRefusal(mine: mine, rec: rec, settings: settings, all: all) {
                        out.append(RefusedExpense(id: id, reason: r.refused, period: r.period))
                    }
                } else {
                    take(id, ExpenseRefusals.add(day: rec["date"], settings: settings))
                }
            }
        }
        if case .array(let tombs)? = payload["tombstones"] {
            for case .object(let t) in tombs where t["collection"] == .string("expenses") {
                guard case .string(let id)? = t["id"], let mine = held[id] else { continue }
                take(id, ExpenseRefusals.delete(expense: mine, settings: settings))
            }
        }
        return out
    }

    /// A phone's EDIT of an expense, judged on the record the fold will STORE
    /// (#3061 review 1): `applyDeltas` keeps the phone's record verbatim and the
    /// VAT return reads its raw `date`, `amount` and `vatAmount`, so a form-merge
    /// judgement (`ExpenseRefusals.edit`, which parses and fills gaps) let a
    /// blank date, a zero or a "115 then 9999" through.
    ///
    /// - The Mac's copy in a filed return: ANY raw difference in date, amount,
    ///   vatAmount or category (exact values, a blank category kept as blank or
    ///   `other`) is `filed_period`, and so is any reason the edit rule gives.
    /// - Otherwise: a raw incoming date inside a filed return is `filed_period`
    ///   (moved INTO it); then the edit rule, as before.
    nonisolated static func rawEditRefusal(mine: JSONValue, rec: [String: JSONValue], settings: JSONValue?,
                                           all: [JSONValue]) -> ExpenseRefusals.Refusal? {
        guard case .object(let old) = mine else { return nil }
        let s: [String: JSONValue] = { if case .object(let o)? = settings { return o }; return [:] }()
        func filedMark(_ v: JSONValue?) -> ExpenseRefusals.Mark? {
            ExpenseRefusals.coveringMark(s, v) ?? ExpenseRefusals.rawFiledMark(s, v)
        }
        let rule = ExpenseRefusals.edit(expense: mine, input: .object(rec), settings: settings,
                                        settingsLoaded: nil, expenses: all)
        if let mark = filedMark(old["date"]) {
            func blank(_ v: JSONValue?) -> Bool {
                switch v { case .none, .null?: return true; case .string(let x)?: return x.isEmpty; default: return false }
            }
            let categorySame = old["category"] == rec["category"]
                || (blank(old["category"]) && (blank(rec["category"]) || rec["category"] == .string("other")))
            let moved = old["date"] != rec["date"] || old["amount"] != rec["amount"]
                || old["vatAmount"] != rec["vatAmount"] || !categorySame
            if moved || rule != nil { return ExpenseRefusals.Refusal("filed_period", period: mark.period) }
            return nil
        }
        if let mark = filedMark(rec["date"]) { return ExpenseRefusals.Refusal("filed_period", period: mark.period) }
        guard let rule, expenseRefusalReasons.contains(rule.refused) else { return nil }
        return rule
    }

    /// `409 {error:'refused', refused:[…], stale?:[…]}`: nothing of the batch applied.
    /// A phone's purchase-order batch without what keeps it whole: 409 with the
    /// body `PurchaseOrderBatch.refusal` gives, nothing applied.
    struct UncheckedPurchaseOrders: Error, Equatable {
        let body: JSONValue
    }

    struct RefusedPhoneWrite: Error, Equatable {
        let refused: [RefusedExpense]
        let stale: [StalePhoneWrite.Record]
        var body: String {
            var o: [String: JSONValue] = ["error": .string("refused"), "refused": .array(refused.map(\.json))]
            if !stale.isEmpty {
                o["stale"] = .array(stale.map { r in
                    .object(["collection": .string(r.collection), "id": .string(r.id),
                             "baseRev": r.baseRev, "rev": r.rev.map(JSONValue.number) ?? .null])
                })
            }
            let enc = JSONEncoder(); enc.outputFormatting = [.sortedKeys]
            return (try? String(decoding: enc.encode(JSONValue.object(o)), as: UTF8.self)) ?? #"{"error":"refused","refused":[]}"#
        }
    }

    /// The one check before a phone's batch is folded: a refusal the phone can
    /// read (refused, with stale beside it), else a stale batch, else nothing.
    nonisolated static func refuseIfRefusedOrStale(_ payload: [String: JSONValue], root: [String: JSONValue]) throws {
        // First: a purchase-order batch must be checkable whole (Fable, #3500).
        if let body = PurchaseOrderBatch.refusal(payload, root: root) { throw UncheckedPurchaseOrders(body: body) }
        let refused = handlesRefused(payload) ? refusedExpenses(payload, root: root) : []
        if !refused.isEmpty {
            throw RefusedPhoneWrite(refused: refused, stale: handlesStale(payload) ? staleWrites(payload, root: root) : [])
        }
        try refuseIfStale(payload, root: root)
    }

    /// The one check, for `foldFromPhone` and for anything standing in for it:
    /// throws when a phone that handles the answer sent a stale batch.
    nonisolated static func refuseIfStale(_ payload: [String: JSONValue], root: [String: JSONValue]) throws {
        guard handlesStale(payload) else { return }
        let stale = staleWrites(payload, root: root)
        if !stale.isEmpty { throw StalePhoneWrite(records: stale) }
    }

    /// The writes in a phone's batch made from an older copy than the book
    /// holds — `lib/sync.js staleDeltas`, in Swift (no engine call), held to
    /// `test/fixtures/sync-baserev-vectors.json`:
    /// - only an entry WITH a `baseRev` (not null) is checked: a record the
    ///   phone created, or an older phone, folds as before;
    /// - an entry with an empty collection is skipped, and a DELTA with an
    ///   empty id (a tombstone is judged whatever its string id, as in JS);
    /// - the book's rev is `revOf`: a positive number, anything else 0; the
    ///   FIRST row with an id is the one read;
    /// - a phone `baseRev` that is not a finite number is stale, echoed as null;
    /// - a DELTA whose record is gone from the book is stale, rev nil; a
    ///   TOMBSTONE whose record is gone is not — the delete already happened;
    /// - deltas in payload order, then tombstones in payload order.
    nonisolated static func staleWrites(_ payload: [String: JSONValue], root: [String: JSONValue]) -> [StalePhoneWrite.Record] {
        // One id map per collection, built when first asked, first row wins
        // (#3017 review: a scan per entry).
        var maps: [String: [String: [String: JSONValue]]] = [:]
        func held(_ collection: String, _ id: String) -> [String: JSONValue]? {
            if maps[collection] == nil {
                var m: [String: [String: JSONValue]] = [:]
                if case .array(let rows)? = root[collection] {
                    for row in rows {
                        if case .object(let o) = row, case .string(let rid)? = o["id"], m[rid] == nil { m[rid] = o }
                    }
                }
                maps[collection] = m
            }
            return maps[collection]?[id]
        }
        func check(_ collection: String, _ id: String, _ base: JSONValue, goneIsStale: Bool) -> StalePhoneWrite.Record? {
            let asked = jsNumber(base)
            let echoed: JSONValue = asked.isNaN ? .null : .number(asked)
            guard let current = held(collection, id) else {
                return goneIsStale ? .init(collection: collection, id: id, baseRev: echoed, rev: nil) : nil
            }
            let rev = revOf(current["rev"])
            return (asked.isNaN || rev != asked) ? .init(collection: collection, id: id, baseRev: echoed, rev: rev) : nil
        }
        var out: [StalePhoneWrite.Record] = []
        if case .array(let deltas)? = payload["deltas"] {
            for delta in deltas {
                guard case .object(let d) = delta, let base = d["baseRev"], base != .null,
                      case .string(let collection)? = d["collection"], !collection.isEmpty,
                      !StoreWriter.neverDeleted.contains(collection),
                      case .object(let rec)? = d["record"], case .string(let id)? = rec["id"], !id.isEmpty else { continue }
                if let r = check(collection, id, base, goneIsStale: true) { out.append(r) }
            }
        }
        if case .array(let tombstones)? = payload["tombstones"] {
            for tomb in tombstones {
                // A tombstone needs a string id, not a non-empty one — lib/sync.js
                // checks `typeof id === 'string'` here and `!id` for a delta, and
                // the two apps answer alike (#3017 review).
                guard case .object(let t) = tomb, let base = t["baseRev"], base != .null,
                      case .string(let collection)? = t["collection"], !collection.isEmpty,
                      !StoreWriter.neverDeleted.contains(collection),
                      case .string(let id)? = t["id"] else { continue }
                if let r = check(collection, id, base, goneIsStale: false) { out.append(r) }
            }
        }
        return out
    }

    /// `revOf` in lib/sync.js: a record's rev when it is a positive number,
    /// otherwise 0.
    nonisolated static func revOf(_ v: JSONValue?) -> Double {
        if case .number(let n)? = v, n > 0, n.isFinite { return n }
        return 0
    }

    /// JavaScript's whitespace for `trim()`: Unicode spaces (Zs), the line
    /// ends, tab, VT, FF and U+FEFF — not U+0085, and not U+200B.
    nonisolated static let jsSpace = CharacterSet.whitespaces
        .union(CharacterSet(charactersIn: "\n\r\u{0B}\u{0C}\u{2028}\u{2029}\u{FEFF}"))
        .subtracting(CharacterSet(charactersIn: "\u{0085}\u{200B}"))

    /// A phone's baseRev as `lib/sync.js` reads it (`base()`): a number when it
    /// is a finite number or a string `Number()` reads as one (decimal,
    /// exponent, `0x`/`0o`/`0b`, JS whitespace trimmed); NaN for anything
    /// else — a bool, an empty or blank string, junk, or a non-finite value
    /// (#3017 review). NaN is stale, and echoed as null.
    nonisolated static func jsNumber(_ v: JSONValue) -> Double {
        switch v {
        case .number(let n): return n.isFinite ? n : .nan
        case .string(let s):
            let t = s.trimmingCharacters(in: jsSpace)
            if t.isEmpty { return .nan }
            let n: Double?
            if t.range(of: #"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"#, options: .regularExpression) != nil {
                n = Double(t)
            } else if let r = [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)].first(where: { t.hasPrefix($0.0) }),
                      case let digits = t.dropFirst(2), !digits.isEmpty, digits.allSatisfy({ $0.isHexDigit && Int(String($0), radix: r.1) != nil }) {
                // Digits only after the prefix: `UInt64(_:radix:)` takes a
                // leading "+" ("0x+8" → 8), where JS gives NaN (#3017 review).
                n = UInt64(digits, radix: r.1).map { Double($0) }
            } else {
                n = nil
            }
            guard let n, n.isFinite else { return .nan }
            return n
        default: return .nan   // null is never asked (skipped before), a bool, an object, an array
        }
    }

    /// Fold a phone's outbox into the book, inside the write.
    ///
    /// The same shape as `recordIntake` beside it, and for the same reasons:
    /// the book is read inside the write, ownership is checked before the read
    /// and again before the swap, and the app reloads from disk afterwards so
    /// its screens show what was actually written rather than what it believes
    /// it wrote.
    ///
    /// Two things protect the book. `refuseIfStale` first: a phone that
    /// handles the answer is refused, whole, when it edited an older copy than
    /// the book holds. Then `KhaytSync.applyDeltas`: a record this Mac already
    /// holds at an equal or newer revision is skipped.
    func foldFromPhone(_ payload: [String: JSONValue]) async throws -> KhaytEngine.Folded {
        guard let build = source.build else { throw CocoaError(.fileWriteNoPermission) }
        guard let engine else { throw CocoaError(.fileWriteUnknown) }
        var result: KhaytEngine.Folded?
        var losses: [SyncLoss] = []
        var settledHere: [String] = []
        var books: (before: [String: JSONValue], after: [String: JSONValue])?
        let keepAt = SyncLosses.fileURL(for: build.storeURL)
        // lock: system — a paired phone's changes; the LAN server gates them with the owner LAN PIN and the phone-writable allowlist.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
            recordingDeletes: false
        ) { root in
            // Read against the book AS IT IS INSIDE THE WRITE: a payment
            // recorded a moment ago is in `root` here. Throwing writes nothing.
            try Self.refuseIfRefusedOrStale(payload, root: root)
            // A phone that cannot read the refusal (no `handlesRefused`): folded
            // as before, but what it changed against the filed return is kept
            // and logged — never silently (#87).
            let unheard = Self.handlesRefused(payload) ? [] : Self.refusedExpenses(payload, root: root)
            var guarded = await Self.phoneConnectorValues(payload, root: root, engine: engine)
            let before = root
            // A PHONE NEVER NUMBERS (Fable L7 on #3520; lib/lan-store-deltas.js phoneNeverNumbers): a
            // phone's copy of a job carries the book's number fields, a new job none. So an issue
            // moment never comes from a phone, and a number reaches this Mac only from a computer.
            // The ids it put back are stamped above the phone's rev, so the phone re-reads them.
            let restored = InvoiceNumberOwed.phoneNeverNumbers(&guarded, before: Self.rows(before, "printLog"))
            let folded = try await engine.foldDeltas(base: root, deltas: [guarded])
            // WHAT THE PHONE'S COPY REPLACED IS KEPT, as a cloud pull keeps it.
            // The Mac records a payment (rev 8); the phone, still holding rev
            // 7, marks the job done and sends its own rev 8. The rule takes
            // the later one, whole, and the payment is gone — correctly by the
            // rule, and silently until now. Only what was REPLACED is kept
            // here: a delete made on the phone is the phone's to make.
            var after = folded.store
            // The phone's copy holds neither what this Mac read out of a model's file nor Meta's reports.
            ModelReadings.keep(from: before, in: &after)
            losses = SyncLosses.compute(before: before, after: after, conflicts: folded.conflicts)
                .filter { $0.kind == .replaced }
            losses += SyncLosses.staleReplacements(before: before, after: after, payload: guarded,
                                                   already: Set(losses.map { $0.collection + ":" + $0.recordId }))
            // And the other way: the phone's payment on a job this book holds a newer copy of.
            losses += SyncLosses.overWifi(book: folded.store, payload: guarded, kept: SyncLosses.keptKeys(for: build.storeURL))
            losses = SyncLosses.ownMoney(losses, before: before, after: after)
            // INVOICE NUMBERS (Dev Hub, Dec 18; `numberArrivals`): a number the book held is never
            // dropped by the phone's stale copy, and a job a phone made offline naming THIS Mac is
            // numbered here, on arrival, from this Mac's counter, inside this write.
            // Only the jobs THIS write brought in are numbered (`broughtIds`, lib/lan-store-deltas.js
            // fold, Dec 21), dated by this write's moment.
            let now = Date()
            let arrivals = try await Self.numberArrivals(
                &after, held: Self.rows(before, "printLog"), computer: Self.linkedComputerId(),
                engine: engine, year: Calendar.book.component(.year, from: now),
                restored: restored, only: Self.broughtIds(guarded), now: now)
            losses = Self.dropNumberOnlyLosses(losses, kept: arrivals.kept, book: after)
            settledHere = arrivals.settled
            if !unheard.isEmpty {
                let seen = Set(losses.map { $0.collection + ":" + $0.recordId })
                // Only what the fold actually changed: a delta the Mac's newer
                // copy outranked was skipped, and is neither a loss nor news.
                let changed = unheard.filter { r in
                    Self.rows(before, "expenses").first(where: { Self.recordId($0) == r.id })
                        != Self.rows(after, "expenses").first(where: { Self.recordId($0) == r.id })
                }
                for r in changed where !seen.contains("expenses:" + r.id) {
                    guard let mine = Self.rows(before, "expenses").first(where: { Self.recordId($0) == r.id }) else { continue }
                    losses.append(SyncLoss(kind: .replaced, collection: "expenses", recordId: r.id, record: mine,
                                           replacedBy: Self.rows(after, "expenses").first { Self.recordId($0) == r.id }))
                }
                for r in changed {
                    Self.appendActivity(&after, text: Self.unheardExpenseLine(r), ref: r.id, root: after,
                                        action: "expense", actor: nil)
                }
            }
            try SyncLosses.keep(losses, at: keepAt)
            root = after
            result = folded
            books = (before, after)
        }
        announceSyncLosses(losses, file: keepAt)
        await load(source)
        if let books {
            keepPagesGone(Self.pagesGone(before: books.before, after: books.after, me: Self.linkedComputerId()))
            republishMovedPages(before: books.before, after: books.after)
        }
        announceVoidedNumbers(settledHere)
        guard let result else { throw CocoaError(.fileWriteUnknown) }
        return result
    }

    /// The ids of the jobs a phone's write brought in: every `printLog` delta's record id, as
    /// JavaScript's `String(d.record.id)` (lib/lan-store-deltas.js fold). Only these are numbered
    /// on arrival, so a stale Mac never numbers a job it merely held waiting, which a computer
    /// standing in for it may have numbered meanwhile (Dev Hub for Turki, Dec 21).
    nonisolated static func broughtIds(_ payload: [String: JSONValue]) -> Set<String> {
        guard case .array(let deltas)? = payload["deltas"] else { return [] }
        var out = Set<String>()
        for case .object(let d) in deltas {
            guard d["collection"] == .string("printLog"), case .object(let record)? = d["record"],
                  let id = InvoiceNumberOwed.idKey(record) else { continue }
            out.insert(id)
        }
        return out
    }

    /// A phone's batch with each job's and customer's connector values held to
    /// what a phone may change (`lib/plugin-host.js` phoneRecord): the declared
    /// fields of a connector that is on and whose signature verifies here.
    /// Anything else under `plugins` stays as this Mac's copy has it.
    nonisolated static func phoneConnectorValues(_ payload: [String: JSONValue], root: [String: JSONValue],
                                                 engine: KhaytEngine) async -> [String: JSONValue] {
        guard case .array(let deltas)? = payload["deltas"] else { return payload }
        let settings = root["settings"] ?? .null
        var reviewed: [String] = []
        if case .object(let st) = settings, case .array(let entries)? = st["plugins"],
           let keys = try? await engine.pluginSigningKeys() {
            for entry in entries {
                guard case .object(let e) = entry, case .string(let id)? = e["id"], let manifest = e["manifest"],
                      let canonical = try? await engine.pluginCanonicalJSON(manifest),
                      Connectors.reviewedBy(manifest: manifest, canonical: canonical, keys: keys) != nil else { continue }
                reviewed.append(id)
            }
        }
        let attachFor = ["printLog": "order", "clients": "customer"]
        var heldBy: [String: [String: JSONValue]] = [:]
        for coll in attachFor.keys {
            guard case .array(let rows)? = root[coll] else { continue }
            var byId: [String: JSONValue] = [:]
            for row in rows { if case .object(let o) = row, case .string(let id)? = o["id"] { byId[id] = row } }
            heldBy[coll] = byId
        }
        var out: [JSONValue] = []
        for delta in deltas {
            guard case .object(var d) = delta, case .string(let coll)? = d["collection"],
                  let attach = attachFor[coll], let record = d["record"], case .object(let r) = record else {
                out.append(delta); continue
            }
            var held: JSONValue = .null
            if case .string(let id)? = r["id"] { held = heldBy[coll]?[id] ?? .null }
            // Fail closed: a record the rule could not read keeps this Mac's values.
            if let checked = try? await engine.pluginPhoneRecord(record, held: held, settings: settings,
                                                                 attach: attach, reviewedIds: reviewed) {
                d["record"] = checked
            } else {
                var kept = r
                if case .object(let h) = held, let p = h["plugins"] { kept["plugins"] = p } else { kept.removeValue(forKey: "plugins") }
                d["record"] = .object(kept)
            }
            out.append(.object(d))
        }
        var guarded = payload
        guarded["deltas"] = .array(out)
        return guarded
    }

    func recordIntake(_ entry: JSONValue) async throws {
        guard let build = source.build else { throw CocoaError(.fileWriteNoPermission) }
        // lock: system — a customer's request through the LAN intake form; the intake has its own session and rate limits.
        // On the write chain. `try await StoreWriter.update(storeURL:…)` with
        // no `await` inside the closure compiles to the SYNCHRONOUS update,
        // so a customer on the shop's Wi-Fi froze the window for a whole-book write.
        try await StoreWriter.updateOffMain(build) { root in
            var list: [JSONValue] = []
            if case .array(let had)? = root["waitingList"] { list = had }
            if LanServer.waitingFromIntake(list) >= LanServer.maxWaitingFromIntake { throw LanServer.IntakeFull() }
            list.append(entry)
            root["waitingList"] = .array(list)
        }
        await load(source)
    }

    /// A signed storefront order, into the book: the shared rule run INSIDE
    /// the write, on the newest book, because its duplicate check and the
    /// shelf it takes from are both read-modify-writes. Returns the row
    /// written, or nil when the book already held the order.
    ///
    /// The new row is stamped, and so is nothing else: `settings` is not a
    /// record, and a revision the order never had would be invented.
    func recordStorefrontOrder(_ platform: String, payload: JSONValue) async throws -> JSONValue? {
        guard let build = source.build, let engine else { throw CocoaError(.fileWriteNoPermission) }
        let now = Date()
        let id = LanServer.uniqueId(platform)
        var written: JSONValue?
        // lock: system — a signed storefront webhook (Salla/Zid); authenticated by its HMAC secret.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
        ) { root in
            written = try await Self.recordStorefront(into: &root, engine: engine, platform: platform,
                                                      payload: payload, id: id, now: now)
        }
        if written != nil {
            await load(source)
            afterStorefrontOrder(platform, order: written)
        }
        return written
    }

    /// The mutation `recordStorefrontOrder` runs inside the write — separate
    /// so a test can run exactly it against a real file, rather than a copy
    /// of it assembled in the test.
    static func recordStorefront(into root: inout [String: JSONValue], engine: KhaytEngine,
                                 platform: String, payload: JSONValue, id: String,
                                 now: Date) async throws -> JSONValue? {
        let result = try await engine.storefrontRecord(
            source: platform, payload: payload, store: .object(root), id: id,
            day: LanServer.localDay(now), at: StoreWriter.iso(now))
        guard !result.duplicate, case .object(var next) = result.store,
              case .object(var order)? = result.order else { return nil }
        StoreWriter.stamp(&order)
        // The rule puts the new order at the TOP of the log; stamp it there.
        if case .array(var log)? = next["printLog"], !log.isEmpty {
            log[0] = .object(order)
            next["printLog"] = .array(log)
        }
        root = next
        return .object(order)
    }

    /// Each carrier's webhook secret as stored, sealed — `settings.shipping`.
    var carrierSecretsStored: [String: String] {
        var out: [String: String] = [:]
        guard case .object(let shipping)? = settingsDict["shipping"] else { return out }
        for id in LanServer.carrierHookIds {
            if case .object(let cfg)? = shipping[id], case .string(let secret)? = cfg["webhookSecret"] {
                out[id] = secret
            }
        }
        return out
    }

    /// A carrier's status update, onto the book: the shared rule run INSIDE
    /// the write on the newest book, so two events arriving together cannot
    /// each build the trail from the same base. Returns the job it moved.
    func recordCarrierEvent(_ event: JSONValue, at: String) async throws -> JSONValue? {
        guard let build = source.build, let engine else { throw CocoaError(.fileWriteNoPermission) }
        var moved: JSONValue?
        // lock: system — a signed carrier webhook; authenticated by its secret.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
        ) { root in
            moved = try await Self.applyCarrierEvent(into: &root, engine: engine, event: event, at: at)
        }
        if moved != nil { await load(source) }
        return moved
    }

    /// The mutation `recordCarrierEvent` runs inside the write, separate so a
    /// test runs exactly it against a real file. The job it moves is stamped,
    /// and nothing else.
    static func applyCarrierEvent(into root: inout [String: JSONValue], engine: KhaytEngine,
                                  event: JSONValue, at: String) async throws -> JSONValue? {
        let result = try await engine.carrierApply(store: .object(root), event: event, at: at)
        guard result.outcome == "advanced", case .object(var next) = result.store,
              case .object(var order)? = result.order, case .string(let id)? = order["id"] else { return nil }
        StoreWriter.stamp(&order)
        if case .array(var log)? = next["printLog"],
           let i = log.firstIndex(where: { if case .object(let o) = $0 { return o["id"] == .string(id) } else { return false } }) {
            log[i] = .object(order)
            next["printLog"] = .array(log)
        }
        root = next
        return .object(order)
    }

    /// The link a customer approves a quote from: this Mac's address, the job,
    /// and the job's own approval token — minted now if the job has none, the
    /// way the Electron renderer's `ensureQuoteApprovalToken` mints it — and
    /// written into the book so the server recognises it. Nil while the
    /// server is off: a link nobody can open is worse than none.
    func quoteLink(for jobId: String) async -> String? {
        // Minting a customer-facing link into the job is editing it (the
        // staff lock); the note that said "the inspector decides" was not
        // true — the inspector asked only whether the book was writable.
        guard permitted("orders", "edit"), priceNotSet(jobId) == nil else { return nil }
        guard let base = lanURL, let build = source.build else { return nil }
        let token: String
        do {
            token = try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: jobId) { record in
                if case .string(let had)? = record["quoteApprovalToken"], !had.isEmpty { return had }
                let minted = LanServer.randomToken(bytes: 16)
                record["quoteApprovalToken"] = .string(minted)
                return minted
            } ?? ""
        } catch { return nil }
        await load(source)
        let id = jobId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? jobId
        let tok = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token
        return "\(base)order/\(id)/quote?token=\(tok)"
    }

    /// Approve a quote from the customer's page: the shared rule applied
    /// inside the write, on the newest book, so a job that moved underneath
    /// the phone is left alone. Returns the approved record, or nil when the
    /// rule refused on the book as it is now. `seen`: what their page showed.
    func approveQuote(_ jobId: String, nowIso: String, seen: JSONValue? = nil) async throws -> JSONValue? {
        guard let build = source.build, let engine else { throw CocoaError(.fileWriteNoPermission) }
        var approved: JSONValue?
        // lock: system — a customer approving their own quote through the tokened LAN page.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
        ) { root in
            approved = try await Self.applyQuoteApproval(into: &root, engine: engine, jobId: jobId, nowIso: nowIso,
                                                         seen: seen)
        }
        await load(source)
        // Said, and the `quote_approved` webhook — what Electron does with the
        // same approval (`Shop+ArrivedByItself.swift`) — once the customer's
        // page has its answer (`sendLanOutward`).
        if approved != nil { sendLanOutward { shop in await shop.afterLanApproval(approved) } }
        return approved
    }

    /// The approval itself, inside the write: the job into Pending with its
    /// trail, its INVOICE NUMBER from the shop's counter
    /// (`askForInvoiceNumber`, never a second one), and its models off Print next.
    /// Used by the customer's page (`approveQuote`) and by the REST route
    /// (`POST /api/orders/:id/approve`, `applyLanRestWrite`), so both make the
    /// same approval. Nil, with the book untouched, when the rule refused.
    nonisolated static func applyQuoteApproval(into root: inout [String: JSONValue], engine: KhaytEngine,
                                               jobId: String, nowIso: String,
                                               seen: JSONValue? = nil) async throws -> JSONValue? {
        let result = try await engine.lanQuoteApply(store: .object(root), orderId: jobId, nowIso: nowIso, seen: seen)
        // Thrown, so the write is dropped and the customer is told.
        if result.error == "price_changed" { throw QuotePriceMoved() }
        guard result.found, result.error == nil, let printLog = result.printLog else { return nil }
        let before = Shop.rows(root, "printLog").first(where: { Shop.recordId($0) == jobId })
        root["printLog"] = printLog
        // Its invoice number, and the counter that issued it, in this same write.
        var yes = result.order
        if let order = result.order {
            let numbered = try await Shop.askForInvoiceNumber(
                .customerAccepted, order: order, settings: Shop.settings(root), orders: Shop.rows(root, "printLog"),
                clients: Shop.rows(root, "clients"), engine: engine,
                computer: Shop.linkedComputerId(), now: CameraUpload.date(nowIso) ?? Date())
            // Numbered, or marked and claimed to be numbered in its turn (`NumberWait`).
            if numbered.order != order {
                root["printLog"] = .array(Shop.rows(root, "printLog").map { Shop.recordId($0) == jobId ? numbered.order : $0 })
                if numbered.number != nil { root["settings"] = numbered.settings }
                yes = numbered.order
            }
        }
        // The customer said yes: the job's models come off Print next in
        // this same write, as they do for a quote accepted on the Mac.
        Shop.clearPrintNext(&root, acceptedFrom: before,
                            now: Shop.rows(root, "printLog").first(where: { Shop.recordId($0) == jobId }))
        // ── OWED BEFORE IT IS SENT ────────────────────────────────────────
        //
        // The `quote_approved` webhook, on the retry queue in this same
        // write (`applyMove` does the same for a move): sent after the
        // customer's page has its answer, so a quit or a crash in between
        // would otherwise lose it. The next launch sends what this session
        // did not, with the same id.
        if case .object(let job)? = yes, case .object(var settings)? = root["settings"] {
            let owed = await Shop.approvalWebhooks(job: job, settings: settings,
                                                   clients: Shop.rows(root, "clients"), engine: engine)
            if !owed.isEmpty, let pending = try? await engine.webhookOwedPending(
                webhooks: settings["webhooks"] ?? .object([:]), deliveries: owed,
                nowMs: Date().timeIntervalSince1970 * 1000, graceMs: Shop.owedWebhookGraceMs) {
                settings["webhooks"] = pending
                root["settings"] = .object(settings)
            }
        }
        return yes
    }

    /// Price a customer's cleared upload by slicing it.
    ///
    /// Everything here is conditional on the shop having said so: the switch
    /// is off in a fresh book, and without it this returns nil and the caller
    /// estimates from the shape exactly as before. The slicer is the one the
    /// shop chose for this, else its default.
    ///
    /// The bytes go to a scratch directory and the whole directory is removed
    /// on the way out, whatever happened — a stranger's model is not something
    /// to leave lying on a shop's disk.
    func sliceCustomerUpload(_ data: Data, ext: String) async -> JSONValue? {
        let lan = SettingsReader(settings: SettingsReader(settings: settingsDict).object("lanApi"))
        let quote = SettingsReader(settings: lan.object("intakeQuote"))
        guard quote.flag("sliceUploads"), let engine else { return nil }

        // The one the shop chose for this, else its default. A chosen slicer
        // that has since been removed falls back rather than failing: the
        // customer gets the estimate, not an error about the shop's settings.
        let chosen = quote.text("sliceWithId")
        var slicer = chosen.isEmpty ? nil : slicers.first { $0.id == chosen }
        if slicer == nil { slicer = try? await engine.defaultSlicer(settings: settingsDict) }
        guard let slicer, (try? await engine.mayLaunchAsSlicer(path: slicer.path)) == true else { return nil }

        guard let dir = try? SlicerRun.scratch() else { return nil }
        defer { try? FileManager.default.removeItem(at: dir) }
        let model = dir.appending(path: "upload.\(ext)")
        let output = dir.appending(path: "out.gcode")
        guard (try? data.write(to: model, options: .atomic)) != nil else { return nil }
        // Its shapes only: a 3MF's own settings can name a command the slicer
        // runs (`SlicerRun.keepOnlyTheModel`). Unreadable is not sliced.
        // Off the main actor and on the measuring queue, like the slice: it
        // unpacks a stranger's zip, and on the shop's main actor a large one
        // froze the window (alpha.82 review). Held to 64 MB unpacked — a
        // customer's model, not a project archive.
        if ext.lowercased() == "3mf" {
            let stripped: Bool = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
                LanServer.measureQueue.async {
                    done.resume(returning: (try? SlicerRun.keepOnlyTheModel(model, limit: 64 << 20)) != nil)
                }
            }
            guard stripped else { return nil }
        }
        // A customer's upload is nearly always a bare mesh, and an Orca fork
        // will not slice one without a printer, print and filament profile —
        // its built-in defaults fail its own validation (#1778). It goes in as a
        // PROJECT carrying them, never with preset flags: Snapmaker Orca
        // segfaults on those (`SlicerRun.sliceInput`).
        // Sliced as the material it is priced with: the spool the shop chose for quotes.
        let spool = quote.text("filamentId")
        let priced = spool.isEmpty ? nil : inventoryRows.lazy.compactMap { Shop.asObject($0) }.first { $0["id"] == .string(spool) }
        var material: String?
        if case .string(let name)? = priced?["material"] { material = name }
        let input = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: slicer.args,
                                               model: model, outDir: dir, material: material)
        // Never sliced with the slicer's own defaults: no figures, and the
        // quote falls back to the estimate it would give with no slicer.
        if input.stops { return nil }
        let sliceable = input.model
        guard let argv = try? await engine.sliceArgv(template: slicer.args, model: sliceable.path,
                                                     output: output.path, outdir: dir.path,
                                                     slicer: slicer.path, presets: .null) else { return nil }
        // OFF THE MAIN ACTOR. A slice takes up to three minutes and `slice`
        // blocks for all of it; run here, on the shop's main actor, a stranger's
        // upload froze the whole app — and a slicer that never exited froze it
        // for good.
        //
        // And off the cooperative pool, on the measuring queue: three-minute
        // blocking slices, three at once, would hold every pool thread on a
        // three-core Mac (see `LanServer.estimate`). Oct 2026.
        let text: String? = await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            LanServer.measureQueue.async {
                guard (try? SlicerRun.slice(sliceable, with: slicer, argv: argv, allowed: true, figuresOnly: true)) != nil,
                      let gcode = SlicerRun.gcode(in: dir, expected: output),
                      let made = try? Data(contentsOf: gcode, options: .mappedIfSafe),
                      SlicerRun.keptStartCode(made, of: sliceable, slicer: slicer) else {
                    done.resume(returning: nil); return
                }
                done.resume(returning: try? SlicerRun.totalsText(of: gcode))
            }
        }
        guard let text else { return nil }
        return try? await engine.gcodeIntake(text: text)
    }

    /// The link a customer follows their order from: this Mac's address, the
    /// job, and the job's own tracking token — minted into the job the first
    /// time, as the Electron renderer's `ensureTrackingToken` mints it.
    func trackingLink(for jobId: String) async -> String? {
        // Minting a customer-facing link into the job is editing it (the
        // staff lock); the note that said "the inspector decides" was not
        // true — the inspector asked only whether the book was writable.
        guard permitted("orders", "edit") else { return nil }
        guard let base = lanURL, let build = source.build else { return nil }
        let token: String
        do {
            token = try await StoreWriter.updateRecordOffMain(build, collection: "printLog", id: jobId) { record in
                if case .string(let had)? = record["trackingToken"], !had.isEmpty { return had }
                let minted = LanServer.randomToken(bytes: 16)
                record["trackingToken"] = .string(minted)
                return minted
            } ?? ""
        } catch { return nil }
        await load(source)
        let id = jobId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? jobId
        let tok = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token
        return "\(base)order/\(id)?token=\(tok)"
    }

    /// A customer's survey, onto the order that holds the token — found inside
    /// the write, by constant-time compare, so a token spent by a concurrent
    /// submit is not spent twice. False when no order holds it.
    func recordSurvey(token: String, rating: Double, comment: String?, nowIso: String) async throws -> Bool {
        guard let build = source.build, let engine else { throw CocoaError(.fileWriteNoPermission) }
        var written = false
        // lock: system — a customer's survey through the tokened LAN page.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
        ) { root in
            guard case .array(var log)? = root["printLog"] else { return }
            for i in log.indices {
                guard case .object(let order) = log[i], case .string(let held)? = order["surveyToken"],
                      !held.isEmpty, LanServer.constantTimeEqual(token, held) else { continue }
                log[i] = try await engine.lanSurveyPatch(order: .object(order), rating: rating, comment: comment, nowIso: nowIso)
                written = true
                break
            }
            if written { root["printLog"] = .array(log) }
        }
        if written { await load(source) }
        return written
    }

    /// The calendar token, opened — minted and sealed into the book the first
    /// time the server starts, as the Electron main process's
    /// `ensureLanCalendarToken` does. Plumbing with a Keychain in it, not a
    /// rule; the feed itself is the shared module's.
    func ensureCalendarToken() async -> String {
        let lan = SettingsReader(settings: SettingsReader(settings: settingsDict).object("lanApi"))
        let stored = lan.text("calendarToken")
        if !stored.isEmpty { return (try? await Secrets.open(stored, for: source)) ?? "" }
        guard let build = source.build else { return "" }
        let minted = LanServer.randomToken(bytes: 16)
        guard let sealed = try? await Secrets.seal(minted, for: build) else { return "" }
        do {
            // lock: system — the calendar feed's token, minted when the LAN server starts.
            try await StoreWriter.updateOffMain(build) { root in
                var settings: [String: JSONValue] = [:]
                if case .object(let s)? = root["settings"] { settings = s }
                var lanApi: [String: JSONValue] = [:]
                if case .object(let l)? = settings["lanApi"] { lanApi = l }
                // Another writer may have minted one first; keep theirs.
                if case .string(let had)? = lanApi["calendarToken"], !had.isEmpty { return }
                lanApi["calendarToken"] = .string(sealed)
                settings["lanApi"] = .object(lanApi)
                root["settings"] = .object(settings)
            }
        } catch { return "" }
        return minted
    }

    /// The link a calendar app subscribes to, while the server is up.
    var calendarLink: String? {
        guard let base = lanURL, let token = lanCalendarToken, !token.isEmpty else { return nil }
        return "\(base)calendar.ics?token=\(token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token)"
    }

    /// Stopping closes an open pairing window (`LanPairingWindow`): no phone
    /// can reach a server that is not there. `keepPairing` is a restart.
    func stopLanServer(keepPairing: Bool = false) {
        if !keepPairing { lanPairing.serverStopped(); lanConnectorPairing.serverStopped(); lanPhonePairing.serverStopped() }
        lanServer?.stop()
        lanServer = nil
        lanRunning = nil
    }

    /// The Online pane's fields, the secrets aside.
    static func lanForm(enabled: Bool, port: Int, bindLan: Bool,
                        intakeQuote: [String: JSONValue]?) -> [String: JSONValue] {
        var lan: [String: JSONValue] = ["enabled": .bool(enabled), "port": .number(Double(port)),
                                        "bindLan": .bool(bindLan)]
        // Kept whole rather than spread, as the other app's page keeps it, so
        // an older book without the key simply arrives as "off".
        if let intakeQuote { lan["intakeQuote"] = .object(intakeQuote) }
        return lan
    }

    /// Save the Online pane. A typed PIN is sealed for the book before it goes
    /// in, the way a printer key is; a blank one keeps the stored PIN, which
    /// is the rule's own reading of a blank.
    ///
    /// `opened` is the pane's own `lanForm` of what it opened with, so the
    /// fields nobody touched are kept as the book holds them (`RoundTrip`).
    /// The printer webhook token in the book, opened; nil when there is none
    /// or it cannot be opened (#104).
    func openPrinterWebhookToken() async -> String? {
        let lan = SettingsReader(settings: SettingsReader(settings: settingsDict).object("lanApi"))
        let sealed = lan.text("webhookToken")
        guard !sealed.isEmpty, let opened = try? await Secrets.open(sealed, for: source), !opened.isEmpty else { return nil }
        return opened
    }

    func saveLanSettings(enabled: Bool, port: Int, pin typed: String, bindLan: Bool,
                         intakeQuote: [String: JSONValue]? = nil,
                         storefrontSecrets typedSecrets: [String: String] = [:],
                         printerWebhookToken typedToken: String = "",
                         opened: [String: JSONValue]?) async {
        var lan = Self.lanForm(enabled: enabled, port: port, bindLan: bindLan, intakeQuote: intakeQuote)
        let trimmed = typed.trimmingCharacters(in: .whitespaces)
        if !trimmed.isEmpty, let build = source.build {
            do { lan["pin"] = .string(try await Secrets.seal(trimmed, for: build)) }
            catch { settingsProblem = ErrorText.plain(error); return }
        }
        // Blank keeps what is stored, as it does for the PIN; anything typed is
        // sealed before it goes near the book.
        for (platform, typedSecret) in typedSecrets {
            let secret = typedSecret.trimmingCharacters(in: .whitespaces)
            guard !secret.isEmpty, let build = source.build,
                  let field = LanServer.storefrontSecretField[platform] else { continue }
            do { lan[field] = .string(try await Secrets.seal(secret, for: build)) }
            catch { settingsProblem = ErrorText.plain(error); return }
        }
        // The printer webhook token (#104): the same key the desktop writes,
        // sealed. Blank keeps what is stored; a short one is never written.
        let token = typedToken.trimmingCharacters(in: .whitespaces)
        if !token.isEmpty {
            guard token.count >= LanServer.webhookTokenMinimum else {
                settingsProblem = words.callIt("mac.ph_too_short"); return
            }
            if let build = source.build {
                do { lan["webhookToken"] = .string(try await Secrets.seal(token, for: build)) }
                catch { settingsProblem = ErrorText.plain(error); return }
            }
        }
        await saveSettings(["lanApi": .object(lan)], opened: opened.map { ["lanApi": .object($0)] })
        // NOW, not on the next tick. The publisher runs ninety seconds after
        // launch and then every six hours, so a shop that switched storefront
        // pricing on (or changed a margin) waited up to six hours for its
        // storefront to hear about it, with nothing on screen to say so.
        if intakeQuote != nil { await publishQuoteSheet() }
    }
}

extension LanServer {
    /// One machine as `/api/machines/live` answers it — `lib/lan-server.js`,
    /// field for field, integers rounded as it rounds them.
    nonisolated static func liveRow(id: String, name: String, apiType: String?,
                                    reading: PrinterWatch.Reading?,
                                    needs: KhaytEngine.PrinterNeeds = .none) -> JSONValue {
        let type = (apiType ?? "").trimmingCharacters(in: .whitespaces)
        let s = reading?.status
        func int(_ v: Double?) -> JSONValue { v.map { .number(($0).rounded()) } ?? .null }
        func text(_ v: String?) -> JSONValue { (v ?? "").isEmpty ? .null : .string(v!) }
        return .object([
            "id": .string(id), "name": .string(name),
            "hasPrinterApi": .bool(!type.isEmpty && type != "none"),
            "state": text(s?.state),
            "progress": s.map { .number(Double($0.progress)) } ?? .null,
            "filename": text(s?.filename),
            "timeRemaining": int(s?.timeRemaining),
            "tempNozzle": int(s?.tempNozzle),
            "tempBed": int(s?.tempBed),
            "error": text(reading?.problem),
            "lastUpdated": reading.map { .string(StoreWriter.iso($0.at)) } ?? .null,
            // When it last ANSWERED (`lastUpdated` moves on a failed poll
            // too), and why it is not answering in a word no language
            // changes: `error` is a sentence in the shop's language.
            "lastOkAt": (reading?.lastOkAt).map { .string(StoreWriter.iso($0)) } ?? .null,
            "errorCode": text(reading?.problem == nil ? nil : (reading?.problemCode ?? "unreachable")),
            "httpStatus": (reading?.problem == nil ? nil : reading?.httpStatus).map { .number(Double($0)) } ?? .null,
            // The printer's own word for itself, else the type the shop set.
            "apiType": text((s?.type ?? "").isEmpty ? type : s?.type),
            // What it needs from a person, worked out HERE by the shared rules
            // (`lib/printer-problems.js`, `lib/waiting-at-machine.js`) so the
            // phone never works them out itself. Always lists: empty means
            // "nothing needed", which an older Mac says by leaving them out.
            "problems": .array(needs.problems),
            "waiting": .array(needs.waiting),
        ])
    }
}

extension Shop {
    /// `/api/machines/live`: every machine still in use, with what its printer
    /// last said. A retired printer is history, not something to watch.
    func machinesLive() -> [JSONValue] {
        machinesInUse.map { m in
            LanServer.liveRow(id: m.id, name: m.name, apiType: m.printerApi?.type,
                              reading: printers.readings[m.id], needs: machineNeeds[m.id] ?? .none)
        }
    }
}

/// The job asks for more, or in another currency, than the page the customer
/// approved from.
struct QuotePriceMoved: Error {}

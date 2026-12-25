import Foundation

extension Int {
    /// A figure from the shop's book, a printer, a server, a spool's tag or a
    /// photographed label, as a whole number. `Int(x)` ends the app when x is
    /// not finite or past about 9.2e18, and one such figure on Today would end
    /// it at every start. This is 0 when x is not finite and stops at 1e15.
    /// Like `Int(x)` it drops the fraction: round first where that is meant.
    /// `HeldNumbersTests` looks for places that don't use it.
    nonisolated init(held x: Double) {
        self = x.isFinite ? Int(Swift.min(Swift.max(x, -1e15), 1e15)) : 0
    }
}

struct ShopStatus: Codable, Sendable {
    let queued: Int
    let pending: Int
    let printing: Int
    let post: Int
    let qc: Int
    let completedToday: Int

    enum CodingKeys: String, CodingKey {
        case queued, pending, printing, post, qc
        case completedToday = "completed_today"
    }
}

struct QueueOrder: Codable, Identifiable, Sendable {
    let id: String
    /// The readable half of a new job's id (lib/order-new.js `mintOrderId`):
    /// `INV-2026-0042` for an id `INV-2026-0042-k7qx`. Absent on older jobs.
    var jobNumber: String? = nil
    /// What a person reads for the job; `id` stays the key.
    var reference: String { (jobNumber?.isEmpty == false ? jobNumber : nil) ?? id }
    let project: String?
    let client: String?
    let status: String
    let machine: String?
    let machineId: String?
    let dueDate: String?
    /// Rush or not.
    ///
    /// ── THIS FIELD BROKE THE QUEUE SCREEN FOR EVERY SHOP ─────────────────
    ///
    /// It was `String?`, and the desktop has never sent a string.
    /// `lib/order-new.js` writes `priority: false` on every order it creates and
    /// `lib/order-edit.js` writes `priority: wanted !== 'normal'` — a BOOLEAN,
    /// always, with the word kept separately in `priorityLevel`. `queueJson`
    /// passes the field straight through, so both servers put a boolean on the
    /// wire.
    ///
    /// A `Codable` mismatch is not a blank field, it throws — and it throws for
    /// the whole array, so ONE order was enough to empty the queue screen. The
    /// screen this app opens on could not load a single real shop's queue.
    ///
    /// The contract check that exists to catch exactly this could not see it:
    /// `scripts/ios-contract-capture.mjs` built its fixture with
    /// `priority: 'high'`, a shape the desktop does not write, so the guard
    /// certified a contract that does not hold anywhere but in the guard. The
    /// fixture is corrected alongside this.
    ///
    /// Read leniently rather than retyped to `Bool?`, because both spellings are
    /// now loose in the world: an older book holds booleans, and nothing stops a
    /// server sending the word later. A field this app does not draw must never
    /// again be the reason a screen is empty.
    let priority: String?
    /// A voided job, when this one was rebuilt from History (`init(entry:)`).
    /// Never on the wire: the queue only ever holds live jobs.
    var voided = false

    private enum CodingKeys: String, CodingKey {
        case id, jobNumber, project, client, status, machine, machineId, dueDate, priority
    }

    /// Spelled out because `init(from:)` above suppresses the synthesized one,
    /// and the tests build these directly.
    ///
    /// `jobNumber` is last and defaulted so the tests' rows still read, but every
    /// rebuild of a real job passes it on — a rebuild that drops it shows the
    /// person the id's random tag (test/job-reference-display.test.js checks).
    init(id: String, project: String?, client: String?, status: String,
         machine: String?, machineId: String?, dueDate: String?, priority: String?,
         jobNumber: String? = nil) {
        self.id = id; self.project = project; self.client = client; self.status = status
        self.jobNumber = jobNumber
        self.machine = machine; self.machineId = machineId
        self.dueDate = dueDate; self.priority = priority
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        jobNumber = try? c.decodeIfPresent(String.self, forKey: .jobNumber)
        project = try c.decodeIfPresent(String.self, forKey: .project)
        client = try c.decodeIfPresent(String.self, forKey: .client)
        status = try c.decode(String.self, forKey: .status)
        machine = try c.decodeIfPresent(String.self, forKey: .machine)
        machineId = try c.decodeIfPresent(String.self, forKey: .machineId)
        dueDate = try c.decodeIfPresent(String.self, forKey: .dueDate)
        priority = Self.priorityText(c, forKey: .priority)
    }

    /// The word, whichever way it arrived — and nil rather than a throw for
    /// anything else, because no screen draws this and none should fail for it.
    private static func priorityText(_ c: KeyedDecodingContainer<CodingKeys>,
                                     forKey key: CodingKeys) -> String? {
        if let text = try? c.decodeIfPresent(String.self, forKey: key) { return text }
        if let flag = try? c.decodeIfPresent(Bool.self, forKey: key) {
            return flag ? "high" : "normal"
        }
        return nil
    }

    /// A rush job: any priority other than normal (the desk writes `true` or
    /// a word such as "high"; `false`/"normal" is an ordinary job).
    var isRush: Bool {
        guard let p = priority?.trimmingCharacters(in: .whitespaces).lowercased(), !p.isEmpty else { return false }
        return !["normal", "false", "low", "0"].contains(p)
    }

    var displayTitle: String {
        (project?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? reference
    }

    var displayClient: String {
        client?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "—"
    }

    /// The same order with its printer named.
    ///
    /// ── WHY AN ASSIGNED JOB READ AS "UNASSIGNED" ─────────────────────────
    ///
    /// An order carries `machineId`. It does not carry the printer's NAME:
    /// `lib/order-new.js` writes `machineId` and nothing else, and `queueJson`
    /// passes `machine` straight through — so for every job a shop assigned at
    /// the desk, the phone received `machine: null` and drew the row without a
    /// printer, and the detail sheet printed "Unassigned".
    ///
    /// The one exception made it look like a display quirk rather than a gap:
    /// when the PHONE assigns a machine, `lib/lan-server.js` looks the name up
    /// and writes both fields. So the same job read as unassigned until somebody
    /// reassigned it from the phone, and then named itself correctly.
    ///
    /// The id was always there and so was the machine list. This joins them.
    func namingMachine(from machines: [MachineInfo]) -> QueueOrder {
        // A name already on the order wins: it is what the desktop recorded at
        // assignment time, and a machine since renamed should not silently
        // rewrite the history of a job.
        if let machine, !machine.isEmpty { return self }
        guard let machineId, !machineId.isEmpty,
              let named = machines.first(where: { $0.id == machineId })?.name,
              !named.isEmpty else { return self }
        var renamed = QueueOrder(id: id, project: project, client: client, status: status,
                                machine: named, machineId: machineId,
                                dueDate: dueDate, priority: priority, jobNumber: jobNumber)
        renamed.voided = voided
        return renamed
    }
}

/// How much of a collection this phone is carrying, when it carries only part.
///
/// A list that simply stops is a shop concluding it has done two hundred jobs.
struct HeldWindow: Equatable, Sendable {
    let sent: Int
    let available: Int
}

struct MachineInfo: Codable, Identifiable, Sendable {
    let id: String
    let name: String?
    let type: String?
    let status: String?
    /// Whether this machine can be asked what it is doing right now.
    ///
    /// ── IT IS DERIVED, AND THE BOOK DOES NOT CARRY IT ────────────────────
    ///
    /// `lib/lan-server.js` computes this on the way out:
    /// `!!(m.printerApi?.type && m.printerApi.type !== 'none')`. A stored
    /// machine has no such field — it has the `printerApi` object the answer is
    /// derived from.
    ///
    /// That stopped mattering the moment the screens started reading the book
    /// instead of the wire: a raw record decoded to `nil`, `MachinesView` read
    /// that as false, and every machine in a shop — including the ones with a
    /// printer connected — was labelled "No live connection".
    ///
    /// The shop's sample book could not show it: not one of its five machines
    /// has a `printerApi` configured, so both paths agreed on false and the gap
    /// was invisible to a fixture. It takes a shop with a printer plugged in.
    ///
    /// So the rule is applied here, where both paths pass: the wire's boolean
    /// when it is sent, derived from `printerApi` when it is not.
    var hasPrinterApi: Bool?
    /// The connection's protocol (`printerApi.type`: `moonraker`, `bambu`…),
    /// when this came from the book; the wire sends only `hasPrinterApi`.
    /// Never encoded: it is the book's, read here.
    var printerApiKind: String?
    /// Set by hand on the Mac when a machine is down for a while.
    var isOffline: Bool?
    /// When the machine was retired. The Mac keeps a retired machine in the
    /// book, with `status: "retired"`, so past orders still name it.
    var retiredAt: String?
    /// The nozzle size in mm, as set on the machine (`nozzleDiameter`). One
    /// for every head: no head carries its own yet. Never invented.
    var nozzleDiameter: Double?

    /// Gone from the shop: kept only so past orders can still name it.
    /// The same rule as `lib/machine-status.js` `isRetired`: an empty
    /// `retiredAt` is not a retirement.
    var isRetired: Bool {
        stateWord == "retired" || !(retiredAt ?? "").trimmingCharacters(in: .whitespaces).isEmpty
    }
    /// Temporarily out (`isUnderService` in `lib/machine-status.js`): the flag
    /// set on the Mac, or an older book's `status: "offline"`.
    var isUnderService: Bool { !isRetired && (isOffline == true || stateWord == "offline") }
    /// Whether a new order, or a reassignment, may be put on this machine.
    var isAssignable: Bool { !isRetired && !isUnderService }

    private var stateWord: String { (status ?? "").trimmingCharacters(in: .whitespaces).lowercased() }

    private enum CodingKeys: String, CodingKey {
        case id, name, type, status, hasPrinterApi, printerApi, isOffline, retiredAt, nozzleDiameter
    }

    private struct PrinterApi: Decodable { let type: String? }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        type = try c.decodeIfPresent(String.self, forKey: .type)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        isOffline = try? c.decodeIfPresent(Bool.self, forKey: .isOffline)
        retiredAt = try? c.decodeIfPresent(String.self, forKey: .retiredAt)
        // A number, or the number a form saved as text ("0.4"); nothing else.
        let nozzle = (try? c.decodeIfPresent(Double.self, forKey: .nozzleDiameter))
            ?? (try? c.decodeIfPresent(String.self, forKey: .nozzleDiameter)).flatMap { $0.flatMap { Double($0.trimmingCharacters(in: .whitespaces)) } }
        nozzleDiameter = nozzle.flatMap { $0 > 0 && $0.isFinite ? $0 : nil }
        if let sent = try c.decodeIfPresent(Bool.self, forKey: .hasPrinterApi) {
            hasPrinterApi = sent
        } else if let api = try? c.decode(PrinterApi.self, forKey: .printerApi) {
            // `lib/lan-server.js`'s rule, and "none" is a configured absence
            // rather than a connection.
            let kind = api.type
            hasPrinterApi = (kind != nil && !kind!.isEmpty && kind != "none")
            printerApiKind = hasPrinterApi == true ? kind : nil
        } else {
            hasPrinterApi = nil
        }
    }

    init(id: String, name: String?, type: String?, status: String?, hasPrinterApi: Bool?) {
        self.id = id; self.name = name; self.type = type
        self.status = status; self.hasPrinterApi = hasPrinterApi
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(name, forKey: .name)
        try c.encodeIfPresent(type, forKey: .type)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(hasPrinterApi, forKey: .hasPrinterApi)
        try c.encodeIfPresent(isOffline, forKey: .isOffline)
        try c.encodeIfPresent(retiredAt, forKey: .retiredAt)
        try c.encodeIfPresent(nozzleDiameter, forKey: .nozzleDiameter)
    }
}

/// Real-time printer telemetry from `/api/machines/live`.
struct MachineLiveStatus: Codable, Identifiable, Sendable {
    let id: String
    let name: String?
    let hasPrinterApi: Bool
    let state: String?
    let progress: Int?          // 0–100
    let filename: String?
    let timeRemaining: Int?     // seconds remaining
    let tempNozzle: Int?
    let tempBed: Int?
    let error: String?
    /// When the Mac last heard from the printer.
    ///
    /// ── TWO SPELLINGS, ONE FIELD ─────────────────────────────────────────
    ///
    /// The LAN routes send an ISO string; Khayt Cloud's printer snapshot
    /// (`docs/api-contract.md`, "Live channel & live printers") sends epoch
    /// MILLISECONDS. A strict `String?` would throw on the number — and a
    /// Codable mismatch throws for the whole array, so one field would empty
    /// every printer on the screen. It is read leniently and kept as text.
    let lastUpdated: String?
    /// When the printer last ANSWERED (the computer's `lastOkAt`), kept as
    /// text like `lastUpdated` and read just as leniently. `lastUpdated` moves
    /// on a failed poll too; this one does not. Nil from a computer that does
    /// not send it.
    var lastOkAt: String?
    let apiType: String?
    /// What the printer needs, worst first (#2612), when the Mac sends it.
    var problems: [PrinterProblem] = []
    /// Why it waits for a person, most urgent first (#2613), when the Mac sends it.
    var waiting: [WaitingReason] = []

    init(id: String, name: String?, hasPrinterApi: Bool, state: String?, progress: Int?, filename: String?,
         timeRemaining: Int?, tempNozzle: Int?, tempBed: Int?, error: String?, lastUpdated: String?,
         apiType: String?) {
        self.id = id; self.name = name; self.hasPrinterApi = hasPrinterApi; self.state = state
        self.progress = progress; self.filename = filename; self.timeRemaining = timeRemaining
        self.tempNozzle = tempNozzle; self.tempBed = tempBed; self.error = error
        self.lastUpdated = lastUpdated; self.apiType = apiType
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, hasPrinterApi, state, progress, filename, timeRemaining, tempNozzle, tempBed, error,
             lastUpdated, lastOkAt, apiType, problems, waiting
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        // "Treat a missing field as null" — the cloud contract's rule, and a
        // harmless one for the LAN routes, which always send it.
        hasPrinterApi = (try? c.decodeIfPresent(Bool.self, forKey: .hasPrinterApi)) ?? false
        state = try? c.decodeIfPresent(String.self, forKey: .state)
        func int(_ key: CodingKeys) -> Int? {
            if let i = try? c.decodeIfPresent(Int.self, forKey: key) { return i }
            if let d = try? c.decodeIfPresent(Double.self, forKey: key) { return Int(held: d.rounded()) }
            return nil
        }
        progress = int(.progress)
        filename = try? c.decodeIfPresent(String.self, forKey: .filename)
        timeRemaining = int(.timeRemaining)
        tempNozzle = int(.tempNozzle)
        tempBed = int(.tempBed)
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        if let text = try? c.decodeIfPresent(String.self, forKey: .lastUpdated) {
            lastUpdated = text
        } else if let ms = try? c.decodeIfPresent(Double.self, forKey: .lastUpdated) {
            lastUpdated = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: ms / 1000))
        } else {
            lastUpdated = nil
        }
        if let text = try? c.decodeIfPresent(String.self, forKey: .lastOkAt) {
            lastOkAt = text
        } else if let ms = try? c.decodeIfPresent(Double.self, forKey: .lastOkAt) {
            lastOkAt = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: ms / 1000))
        } else {
            lastOkAt = nil
        }
        apiType = try? c.decodeIfPresent(String.self, forKey: .apiType)
        problems = c.lossyList(PrinterProblem.self, forKey: .problems)
        waiting = c.lossyList(WaitingReason.self, forKey: .waiting)
    }

    var displayName: String { name ?? id }

    // isPrinting, isPaused, isBusy, needsPerson and saysUnlinked are in
    // Services/PrinterActivity.swift: they ask the shared rule, and this file
    // must compile on its own (scripts/ios-contract.sh decodes with it alone).
    var hasError: Bool { !(error ?? "").isEmpty }
    /// No state at all: the Mac's last poll of this printer failed (an
    /// unreachable printer comes back as `state: null` plus the poll's error).
    /// That is NOT HEARD, not "stopped printing". Read it as a print ending
    /// and one missed poll ends a Live Activity as failed, raises a false
    /// "Print failed" alert, and the next good poll starts it all over again.
    var isUnheard: Bool { state == nil }
    var isOnline: Bool { hasPrinterApi && (state != nil || hasError) }

    /// ETA formatted like the desktop: "2h 14m" / "45m".
    var etaText: String? {
        guard let secs = timeRemaining, secs > 0 else { return nil }
        let mins = Int(held: (Double(secs) / 60).rounded())
        if mins < 1 { return "<1m" }
        return mins > 60 ? "\(mins / 60)h \(mins % 60)m" : "\(mins)m"
    }

    var tempText: String? {
        guard tempNozzle != nil || tempBed != nil else { return nil }
        let n = tempNozzle.map { "\($0)°" } ?? "?"
        let b = tempBed.map { "\($0)°" } ?? "?"
        return "\(n) / \(b)"
    }
}

struct Client: Codable, Identifiable, Sendable {
    let id: String
    /// The name this reader should see, already resolved.
    ///
    /// `/api/clients` sends it — `KhaytContentLanguages.read(c, 'name', …)`
    /// against the shop's own content languages — and this app ignored it,
    /// reading `nameEn`/`nameAr` instead. The server compensated by stuffing
    /// the resolved name into `nameEn` when a shop wrote neither, which is why
    /// nobody noticed.
    ///
    /// Reading the book gets no such help: the record holds whatever the shop
    /// writes in, `nameTr` included, and neither of the two keys this app knew
    /// about. `displayName` then fell through to the customer's id, so a
    /// Turkish shop's client list read CLI-8A5045 down the page.
    var name: String?
    let nameEn: String?
    let nameAr: String?
    let phone: String?
    let email: String?

    var displayName: String {
        // The resolved name first: it is the shop's own answer to "what is this
        // customer called", in whichever language the shop keeps its books.
        if let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        let en = nameEn?.trimmingCharacters(in: .whitespacesAndNewlines)
        let ar = nameAr?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let en, !en.isEmpty { return en }
        if let ar, !ar.isEmpty { return ar }
        return id
    }

    var secondaryName: String? {
        let en = nameEn?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let ar = nameAr?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (!en.isEmpty && !ar.isEmpty) ? ar : nil
    }

    /// Digits-only phone for tel:/wa.me links (keeps a leading +).
    var dialNumber: String? {
        guard let phone, !phone.isEmpty else { return nil }
        let allowed = phone.filter { $0.isNumber || $0 == "+" }
        return allowed.isEmpty ? nil : allowed
    }

    var whatsappNumber: String? {
        dialNumber.map { $0.hasPrefix("+") ? String($0.dropFirst()) : $0 }
    }
}

/// Draft for creating an order or quote via POST /api/orders.
struct NewOrderDraft: Hashable {
    var project = ""
    var client = ""
    var material = ""
    var price = ""
    var dueDate = ""          // yyyy-MM-dd, empty = none
    var machineId: String?
    var isQuote = false
    /// The saved customer this order is for, when one was picked — so the
    /// customer's terms, prices and currency follow the order.
    var clientId: String?
}

/// Inbound job request from `/api/waiting-list` (the intake funnel).
struct WaitingListItem: Codable, Identifiable, Sendable {
    let id: String
    let project: String?
    let clientName: String?
    let notes: String?
    let email: String?
    let phone: String?
    let material: String?
    let priority: String?
    let status: String?
    let estValue: Double?
    let reminderDate: String?
    let source: String?
    let submittedAt: String?

    var displayClient: String {
        clientName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "—"
    }
    var dialNumber: String? {
        guard let phone, !phone.isEmpty else { return nil }
        let allowed = phone.filter { $0.isNumber || $0 == "+" }
        return allowed.isEmpty ? nil : allowed
    }
}

struct InventorySpool: Codable, Identifiable, Sendable {
    let id: String
    var material: String?
    var brand: String?
    var color: String?
    var weight: Double?
    var remaining: Double?
    var cost: Double?
    var purchasedAt: String?
    var addedAt: String?
    var materialType: String?
    var lot: String?
    var sku: String?
    /// The product barcode off the box, when the roll was booked in by one.
    var barcode: String?
    var printTemp: Int?
    var bedTemp: Int?
    /// What the spool held when it arrived, which is NOT `weight`.
    ///
    /// The store calls the full spool `spoolWeight` and calls what is left on it
    /// `weight` — `renderer/inventory.js` divides cost by `spoolWeight` for a
    /// price per kilo, and subtracts prints from `weight`. The wire has its own
    /// pair of names for the same two facts, `weightTotal` and
    /// `weightRemaining`, so both spellings are read here.
    var initialWeight: Double?
    /// The spool's own low mark (a number, or a numeral string in the book):
    /// `lib/inventory-units.js lowThreshold` reads it first.
    var reorderPoint: Double?
    /// `g` (default), `ml` or `sheet`: each has its own default low mark.
    var unit: String?
    /// The shop's `settings.lowStockThreshold` (grams), set by whoever read
    /// the book (`BookReader.inventory`); not stored with the spool.
    var shopLowThreshold: Double?

    enum CodingKeys: String, CodingKey {
        case id, material, brand, color, weight, remaining, cost, purchasedAt, addedAt
        case materialType, lot, sku, barcode, printTemp, bedTemp
        case weightRemaining, weightTotal, spoolWeight
        case reorderPoint, unit
    }

    /// What is left on the spool.
    ///
    /// ── THE DESKTOP'S RULE, IN ONE PLACE ─────────────────────────────────
    ///
    /// `weight` is what is left, and what every piece of the shop's arithmetic
    /// reads (`lib/order-deduction.js`, `lib/lan-rest.js inventoryPatch`). A
    /// record without `remaining` is not a spool of unknown fullness: every
    /// book written by the desktop's own form is `weight: 860, spoolWeight:
    /// 1000`. One with both is read by `weight` (see the decoder).
    ///
    /// Two screens had this fallback written out by hand. A third would have
    /// forgotten it, and the symptom is a blank where a number belongs.
    var remainingGrams: Double? { remaining ?? weight }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        material = try c.decodeIfPresent(String.self, forKey: .material)
        brand = try c.decodeIfPresent(String.self, forKey: .brand)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        cost = try c.decodeIfPresent(Double.self, forKey: .cost)
        purchasedAt = try c.decodeIfPresent(String.self, forKey: .purchasedAt)
        addedAt = try c.decodeIfPresent(String.self, forKey: .addedAt)
        materialType = try c.decodeIfPresent(String.self, forKey: .materialType)
        lot = try c.decodeIfPresent(String.self, forKey: .lot)
        sku = try c.decodeIfPresent(String.self, forKey: .sku)
        barcode = try c.decodeIfPresent(String.self, forKey: .barcode)
        printTemp = try c.decodeIfPresent(Int.self, forKey: .printTemp)
        bedTemp = try c.decodeIfPresent(Int.self, forKey: .bedTemp)
        // `weight` first: every rule that takes filament lowers `weight` and
        // only `weight`. `remaining` and `weightRemaining` are written beside
        // it by a phone, and stay at the old figure after the next print.
        remaining = try c.decodeIfPresent(Double.self, forKey: .weight)
            ?? c.decodeIfPresent(Double.self, forKey: .remaining)
            ?? c.decodeIfPresent(Double.self, forKey: .weightRemaining)
        weight = try c.decodeIfPresent(Double.self, forKey: .weight)
            ?? c.decodeIfPresent(Double.self, forKey: .weightTotal)
        initialWeight = try c.decodeIfPresent(Double.self, forKey: .weightTotal)
            ?? c.decodeIfPresent(Double.self, forKey: .spoolWeight)
        // A number, or a numeral string as an older book may hold it.
        reorderPoint = (try? c.decodeIfPresent(Double.self, forKey: .reorderPoint))
            ?? (try? c.decodeIfPresent(String.self, forKey: .reorderPoint)).flatMap {
                $0.flatMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            }
        unit = try? c.decodeIfPresent(String.self, forKey: .unit)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(material, forKey: .material)
        try c.encodeIfPresent(brand, forKey: .brand)
        try c.encodeIfPresent(color, forKey: .color)
        try c.encodeIfPresent(weight, forKey: .weight)
        try c.encodeIfPresent(remaining, forKey: .remaining)
        try c.encodeIfPresent(cost, forKey: .cost)
        try c.encodeIfPresent(purchasedAt, forKey: .purchasedAt)
        try c.encodeIfPresent(addedAt, forKey: .addedAt)
        try c.encodeIfPresent(materialType, forKey: .materialType)
        try c.encodeIfPresent(lot, forKey: .lot)
        try c.encodeIfPresent(sku, forKey: .sku)
        try c.encodeIfPresent(barcode, forKey: .barcode)
        try c.encodeIfPresent(printTemp, forKey: .printTemp)
        try c.encodeIfPresent(bedTemp, forKey: .bedTemp)
        try c.encodeIfPresent(reorderPoint, forKey: .reorderPoint)
        try c.encodeIfPresent(unit, forKey: .unit)
    }

    var displayLabel: String {
        // Drop the color when it's a raw hex code (shown as a swatch instead);
        // keep human-readable color names ("Galaxy Black").
        let trimmedColor = color?.trimmingCharacters(in: .whitespacesAndNewlines)
        let colorName = (trimmedColor?.isEmpty == false && trimmedColor?.hasPrefix("#") == false)
            ? trimmedColor : nil
        let parts = [brand, material, colorName]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? id : parts.joined(separator: " · ")
    }

    /// Hex (`#rrggbb`) color of the spool, if stored as a hex string.
    var colorHex: String? {
        guard let c = color?.trimmingCharacters(in: .whitespacesAndNewlines),
              c.hasPrefix("#"), c.count == 7 else { return nil }
        return c
    }

    var hasOptionalMeta: Bool {
        !(sku ?? "").isEmpty || !(lot ?? "").isEmpty || printTemp != nil || bedTemp != nil
    }
}

struct OrderLogEntry: Codable, Identifiable, Sendable {
    let id: String
    /// The readable half of a new job's id — see `QueueOrder.jobNumber`.
    var jobNumber: String? = nil
    /// What a person reads for the job; `id` stays the key.
    var reference: String { (jobNumber?.isEmpty == false ? jobNumber : nil) ?? id }
    let project: String?
    let client: String?
    let status: String
    let material: String?
    var price: Double?
    let dueDate: String?
    let date: String?
    let paymentStatus: String?
    /// A quote's last day, as the shop's calendar day (`lib/order-new.js`
    /// writes it from `quoteValidityDays`). Nil on everything that is not a
    /// quote, and on quotes made before the field existed.
    let quoteExpiresAt: String?
    /// The day the quote went to the customer (`lib/order-new.js`), shown on
    /// the job page's money. Nil when it was never sent, or over Wi-Fi alone.
    var quoteSentAt: String? = nil
    /// When the quote was actually shared with the customer (its link sent
    /// or copied) — the stamp the shared next-step rule counts as sent.
    /// `quoteSentAt` is written on every quote when it is made, so it is not.
    var quoteSharedAt: String? = nil
    /// The currency `price` is in: a job is converted into its client's
    /// currency when it is saved (#2148), so it is not always the shop's.
    /// Absent means the shop's.
    var currency: String? = nil
    /// Its price is still to be set: `price` is then nil, never 0. Put there by
    /// this phone's own reading of its book (`BookReader.recentOrders`).
    /// Any JSON decodes, as `voidedAt`; only a true `true` counts.
    var priceToSet: Flag? = nil
    /// What only the online store knows of its payment, and what was recorded
    /// here (`OrderLogEntry.storeFields`). A computer from before them sends none.
    var storePaidUnknown: Flag? = nil
    var storePaidReserved: Flag? = nil
    var storePaymentState: Word? = nil
    var paidAmount: Double? = nil
    /// When the job was voided. Any JSON at all, because no screen prints it
    /// and a stamp in an unexpected shape must never empty History (the way a
    /// boolean `priority` once emptied the queue). Only whether it is there
    /// counts: a voided job is finished and cannot be late. `/api/orders` does
    /// not send it, so over Wi-Fi alone it is always nil.
    var voidedAt: Stamp? = nil
    /// When a completed job was shipped or handed over — date stamps on a job
    /// that stays `completed`, read only for whether they are there (Simple's
    /// board notes them on the card). Any JSON, for the reason `voidedAt` is.
    var shippedAt: Stamp? = nil
    var deliveredAt: Stamp? = nil

    var displayTitle: String {
        (project?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? reference
    }

    var displayClient: String {
        client?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "—"
    }
}

/// A yes/no field where any JSON value decodes, so one in an unexpected shape
/// never empties a list: only a real `true` is on.
struct Flag: Codable, Equatable, Sendable {
    let on: Bool
    init(from decoder: Decoder) throws {
        on = (try? decoder.singleValueContainer().decode(Bool.self)) ?? false
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(on)
    }
}

/// A word where any JSON value decodes: nothing, `false`, 0 and "" are none,
/// and anything else that is no text is a word nobody knows.
struct Word: Codable, Equatable, Sendable {
    let text: String
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let s = try? c.decode(String.self) { text = s }
        else if c.decodeNil() || (try? c.decode(Bool.self)) == false || (try? c.decode(Double.self)) == 0 { text = "" }
        else { text = "?" }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(text)
    }
}

/// A field read only for whether it is there: any JSON value decodes, and
/// `null` counts as absent. Kept free of KhaytCore so the contract check can
/// compile this file on its own.
struct Stamp: Codable, Sendable {
    let present: Bool
    init(from decoder: Decoder) throws {
        present = !((try? decoder.singleValueContainer().decodeNil()) ?? false)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try present ? c.encode(true) : c.encodeNil()
    }
}

struct NFCFilamentTag: Sendable {
    let standard: String
    let manufacturer: String?
    let material: String?
    let colorName: String?
    let hex: String?
    let weight: Int?
    let printTemp: Int?
    let bedTemp: Int?
    let sku: String?
    let lot: String?

    var materialLabel: String {
        [manufacturer, material, colorName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " – ")
    }
}

enum OrderStatus: String, CaseIterable, Hashable, Sendable {
    // `quote` and `delivered` are written by the desktop (renderer/analytics.js)
    // and arrive here through /api/orders. They were missing, so every use site
    // fell back to `status.capitalized` — which meant an Arabic shop read
    // "Quote" and "Delivered" in English. Nothing crashed; it just quietly
    // stopped being translated.
    //
    // `shipped` joined the desktop's list later and this enum did not follow,
    // so the same thing happened a third time. The contract check that exists
    // to catch exactly this could not: it reads the desktop's list out of
    // `renderer/analytics.js`, but its workflow only ran on changes to `ios/**`,
    // `lib/lan-server.js` and `scripts/ios-contract-*` — never on the file it
    // takes its truth from. The path filter is fixed alongside this.
    case quote, pending, printing, post, qc, completed, delivered, shipped, on_hold

    var label: String {
        switch self {
        case .quote: return "Quote"
        case .pending: return "Pending"
        case .printing: return "Printing"
        case .post: return "Post-processing"
        case .qc: return "QC"
        case .completed: return "Completed"
        case .delivered: return "Delivered"
        case .shipped: return "Shipped"
        case .on_hold: return "On hold"
        }
    }

    /// Statuses the phone may assign. Deliberately not `allCases`: the companion
    /// is a shop-floor tool, and knowing how to *display* a quote is not the same
    /// as being allowed to move a live order back into one. Adding `quote`,
    /// `delivered` or `shipped` above must not silently widen what the phone
    /// can write — handing a job over is a desktop action with a date stamp
    /// behind it, not a column the phone drags a card into.
    static let assignable: [OrderStatus] = [.pending, .printing, .post, .qc, .on_hold]

    /// A job in QC leaves it by passing (Completed) or being put on hold.
    /// Back to Pending, Printing or Post-processing is a FAILED check, which
    /// records the failure and its waste: that is the Mac's (Turki, Dec 16:
    /// a job in QC is only failed, never cancelled or simply moved back).
    static let qcSendsBack: Set<OrderStatus> = [.pending, .printing, .post]

    /// Would moving a job from `from` to `to` skip recording a QC failure?
    static func qcHoldsMove(from: String, to: String) -> Bool {
        guard from == OrderStatus.qc.rawValue, let to = OrderStatus(rawValue: to) else { return false }
        return qcSendsBack.contains(to)
    }

    var nextInQueue: OrderStatus? {
        switch self {
        case .pending: return .printing
        case .printing: return .post
        case .post: return .qc
        case .qc: return .completed
        default: return nil
        }
    }
}

struct APIErrorResponse: Codable, Sendable {
    let error: String?
}

/**
 * What the desktop says a part costs, and what to charge for it.
 *
 * Every number here is computed on the desktop — `lib/calculator-cost.js`
 * for the cost, `lib/pricing.js` for the price — and none of it is recomputed on
 * the phone. That is the whole point: a quote given standing next to a customer
 * has to be the same number as the one on the desk, and the only way to
 * guarantee that is to have one implementation rather than two that agree today.
 */
struct QuoteResult: Codable, Sendable {
    struct Breakdown: Codable, Sendable {
        let material: Double
        let machine: Double
        let labor: Double
        let buffer: Double
    }
    struct Price: Codable, Sendable {
        let beforeDiscount: Double
        let discount: Double
        let subtotal: Double
        let rushFee: Double
        let shipping: Double
        let extras: Double
        let total: Double
    }
    struct Tier: Codable, Sendable {
        let minQty: Int
        let pricePerUnit: Double
    }

    let qty: Int
    let unitCost: Double
    let totalCost: Double
    let breakdown: Breakdown
    let price: Price
    /// Present only when the quantity has reached a configured tier.
    let priceTier: Tier?
    /// The shop's currency, so the phone never has to guess one.
    let currency: String?
}

/// What the phone sends to be costed. Mirrors the fields the calculator screen
/// collects; anything omitted is treated as zero by the desktop.
struct QuoteRequest: Codable, Sendable {
    var printWeight: Double
    var printTime: Double
    var qty: Int
    var margin: Double
    var spoolCost: Double
    var spoolWeight: Double
    var laborRate: Double
    var prepTime: Double
    var postTime: Double
    var rush: Bool
}

/**
 * A failed print, logged at the machine.
 *
 * No `date` field on purpose: the desktop stamps it with the shop's own calendar
 * day. A phone that has travelled, or is simply set to another timezone, would
 * otherwise file a failure under the wrong day's waste — and waste-by-day is the
 * report this record exists to feed.
 */
struct WasteEntry: Codable, Sendable {
    var material: String
    var failureType: String
    var weight: Double
    var cost: Double
    var reason: String
    var notes: String
    var machineId: String?
    /// Opt-in, mirroring the desktop form: the shop may have already deducted
    /// these grams, or be logging stock that is not theirs.
    var deduct: Bool
}

/**
 * The shop's failure categories: the same list, in the same order, as
 * `lib/qc-failure.js` FAILURE_TYPES (#2931), so a failure logged here counts
 * under the same type on every screen. `FailureTypeParityTests` reads the JS
 * and fails if the two ever drift.
 */
enum FailureType {
    static let all = [
        "bed_adhesion", "nozzle_jam", "warping", "stringing", "operator_error",
        "design_issue", "power_failure", "material_quality", "layer_shift", "other",
    ]

    /// The words older phones wrote (before Dec 3); `qc-failure.js` FAILURE_ALIASES.
    static let aliases = ["adhesion": "bed_adhesion", "clog": "nozzle_jam", "power": "power_failure"]

    /// `canonicalFailureType`: an alias mapped, anything unknown "other".
    static func canonical(_ t: String) -> String {
        let k = t.trimmingCharacters(in: .whitespaces)
        if let mapped = aliases[k] { return mapped }
        return all.contains(k) ? k : "other"
    }
}

/**
 * An expense captured on the phone, receipt and all.
 *
 * No `date`: the desktop stamps the shop's calendar day, for the same reason
 * WasteEntry carries none. The receipt travels as base64 — the desktop decides
 * what it is from its own first bytes and names the file itself, so nothing
 * here can choose what lands on that disk.
 */
struct ExpenseDraft: Codable, Sendable {
    var amount: Double
    var category: String
    var note: String
    var receiptBase64: String?
    /// From a receipt's QR (`ReceiptScan.swift`): the input VAT the shop
    /// reclaims, the invoice's day, and the receipt's identity so the same
    /// one is caught if it is scanned again. Nil when typed by hand.
    var vatAmount: Double? = nil
    var date: String? = nil
    var receiptRef: String? = nil
}

/// What it says to a person is in `KhaytAPIError+Words.swift`, not here: this
/// file is compiled ON ITS OWN by `scripts/ios-contract-decode.swift` against
/// live server responses, and anything it reaches for outside Foundation —
/// `L10n`, say — breaks that check. `LocalizationCompletenessTests` holds it.
enum KhaytAPIError: Error, Sendable {
    case notConfigured
    case invalidURL
    case unauthorized
    /// The Mac refused the owner PIN because it is too short — since the
    /// native Mac's minimum of 8 characters. The PIN is right; the Mac wants
    /// a longer one set before it opens anything.
    case pinTooShort
    /// Item 67: after its grace date the Mac lets a phone on the PIN in only
    /// once it is paired by number (`401 pair-by-number-required`). Answered
    /// before the PIN is read: it never means the PIN was wrong.
    case pairByNumberRequired
    case server(String)
    case transport(Error)
}

// MARK: - What a printer needs (#2612, #2613)
// Here, not in a file of its own: scripts/ios-contract.sh compiles this file alone.

/// What a printer needs from a person, in the shared closed sets the apps
/// translate (#2612, #2613). The Mac works them out (`lib/printer-problems.js`
/// `problemsFor`, `lib/waiting-at-machine.js` `waiting`) and, once it serves
/// them on the live printer route, the phone reads them here. Nothing here
/// decides anything: the phone never re-derives a problem from raw printer
/// words, so it can never disagree with the Mac.
///
/// Screens for these are drawn in the iPhone Figma file ("Printer states ·
/// iPhone (Nov 21)") and wait for Turki's sign-off.

/// One problem, worst first: `problem.<code>` and `problem.action.<action>`
/// are the words.
struct PrinterProblem: Codable, Equatable, Sendable {
    let code: String
    let severity: String
    /// `problem.action.<action>`. The rule always gives one; a row without it
    /// (an older or partial sender) is still a problem, shown with no action.
    let action: String?
    let source: String?
    /// The head (tool) a filament problem is on, when the printer said which.
    let head: Int?
    /// The printer's own message, control characters stripped, 200 characters at most.
    let message: String?
    /// A code to look the fault up by, when the catalogue has no meaning for it.
    let ref: String?

    static let severities = ["fatal", "serious", "common", "info"]
    var isBlocking: Bool { severity == "fatal" || severity == "serious" }
}

/// A reason the printer is waiting for a person, most urgent first.
struct WaitingReason: Codable, Equatable, Sendable {
    /// `filament-runout`, `printer-attention`, `print-to-take-off` or `bed-to-clear`.
    let reason: String
    /// Epoch milliseconds, as the rule gives it; null for a live reason
    /// (a runout) the printer did not date.
    let since: Double?
    /// The head a filament runout is on, when the printer said which (#2621).
    var head: Int? = nil

    static let reasons = ["filament-runout", "printer-attention", "print-to-take-off", "bed-to-clear"]
    var sinceDate: Date? { since.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// One row of a list from the wire, kept only when it decodes: a bad row
/// never empties the list, and never throws the whole printer away (the
/// lesson of `lastUpdated`'s two spellings).
struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

extension KeyedDecodingContainer {
    func lossyList<T: Decodable>(_ type: T.Type, forKey key: Key) -> [T] {
        ((try? decodeIfPresent([Lossy<T>].self, forKey: key)) ?? nil)?.compactMap(\.value) ?? []
    }
}

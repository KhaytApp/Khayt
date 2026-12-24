import SwiftUI
import KhaytCore

/// A printer's heads (Figma page 29, frame 3, signed Nov 28): one "Loaded"
/// card, the heads drawn as nozzles in their spool's colour, two by two
/// (tool 1 top left; top right in Arabic). Under each: the tool, the colour's
/// name, the material, the machine's nozzle size and what the head holds,
/// in the desktop's words (`mach.heads_*`). A tap on a head opens what can be
/// done with its tag (frame 7a): link the spool the Mac matched, choose
/// another, or add one from the tag. Everything shown is the Mac's reading
/// and the Mac's match; Khayt never changes a spool without a tap.
struct SpoolTagCards: View {
    let machineId: String
    let machineName: String
    /// Told whether there are heads to show, for a page that has something else to say without them.
    var onHeads: (Bool) -> Void = { _ in }

    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var health: ConnectionHealth
    @State private var trays: [PrinterTray] = []
    @State private var spools: [InventorySpool] = []
    /// The machine's nozzle size, from the book. Nil: no size line.
    @State private var nozzle: Double?
    /// False once the printer stops answering after it was read: the heads
    /// stay, each says so.
    @State private var answering = true
    @State private var working: Int?
    /// Names this screen's asks for their Idempotency-Key (`setTraySpool`).
    @State private var form = UUID().uuidString
    @State private var notes: [Int: String] = [:]
    /// The head whose actions are open.
    @State private var asking: PrinterTray?
    /// Heads where "Add spool from the tag" was sent and no answer came
    /// (keyed by head and tag). The Mac may still be adding it, and a read
    /// taken at once can come back before its write: until a read shows the
    /// head linked, Add is not offered again there, so a second tap can
    /// never add a second spool (review of #2699).
    @State private var addUnanswered: Set<String> = []
    /// Each head's colour name (`lib/colour-name.js`), by head.
    @State private var names: [Int: String] = [:]
    /// Heads with a spool linked that the printer reads as empty, as
    /// `lib/head-spools.js shown` says ("not-in-printer").
    @State private var notInPrinter: Set<Int> = []

    static func slot(_ tray: PrinterTray) -> String { "\(tray.head)|\(tray.key)" }

    /// Whether Add may be offered for this head now.
    static func mayOfferAdd(_ tray: PrinterTray, unanswered: Set<String>) -> Bool {
        tray.match.kind == "new" && tray.linked == nil && !unanswered.contains(slot(tray))
    }

    private var mayLink: Bool { PrinterTrays.mayLink(role: settings.effectiveRole) }

    /// Whether a tap on this head has anything to offer: the Mac's match (when
    /// it is not already the one linked), Add from the tag, or another spool
    /// the Mac proposed. A head that offers nothing is not a button.
    static func offers(_ tray: PrinterTray, unanswered: Set<String>, spools: [InventorySpool]) -> Bool {
        guard tray.tag != nil else { return false }
        if tray.match.kind == "link", let id = tray.match.spoolId, id != tray.linked { return true }
        return mayOfferAdd(tray, unanswered: unanswered) || !choices(tray, spools: spools).isEmpty
    }

    var body: some View {
        // Nothing for a printer with no heads to read (any but a U1).
        VStack(spacing: 0) { if !trays.isEmpty { loaded } }
            .task(id: health.macInReach) { await load() }
            .onChange(of: trays.isEmpty) { _, none in onHeads(!none) }
    }

    private var loaded: some View {
        HeadsCardContent(trays: trays, spools: spools, names: names, notInPrinter: notInPrinter, nozzle: nozzle,
                         answering: answering, working: working, notes: notes,
                         tappable: mayLink ? Set(trays.filter { Self.offers($0, unanswered: addUnanswered, spools: spools) }.map(\.head)) : []) { asking = $0 }
        .confirmationDialog(asking.map { L10n.format("loaded.tool", $0.head) } ?? "",
                            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                            titleVisibility: .visible, presenting: asking) { tray in
            actions(tray)
        } message: { tray in
            Text(Self.matchWords(tray, spools: spools))
        }
    }

    // MARK: - A head

    /// What a head says, by the desktop's rule (`_headNozzleHtml`).
    enum HeadState: Equatable { case offline, empty, notInPrinter, linked, noMatch, notLinked }

    static func state(_ tray: PrinterTray, notInPrinter: Set<Int>, answering: Bool) -> HeadState {
        if !answering { return .offline }
        if tray.tag == nil { return notInPrinter.contains(tray.head) ? .notInPrinter : .empty }
        if tray.linked != nil { return .linked }
        return tray.match.kind == "new" ? .noMatch : .notLinked
    }

    /// The material under the name: the tag's ("PLA SnapSpeed"), or, for a
    /// spool that came out, the linked spool's own.
    static func material(_ tray: PrinterTray, spools: [InventorySpool]) -> String {
        if let tag = tray.tag {
            return [tag.material, tag.sub].compactMap { $0?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
        }
        return spools.first { $0.id == tray.linked }?.material?.trimmingCharacters(in: .whitespaces) ?? ""
    }

    /// "0.4 mm": the machine's size, never invented.
    static func size(_ mm: Double?) -> String? {
        guard let mm, mm > 0, mm.isFinite else { return nil }
        return L10n.format("loaded.mm", mm.formatted(.number.precision(.fractionLength(0...2)).locale(L10n.locale)))
    }

    /// "640 g" / "1.2 kg", what is left on the linked spool.
    static func grams(_ g: Double?) -> String {
        let g = max(0, g ?? 0)
        let m = g >= 1000 ? Measurement(value: g / 1000, unit: UnitMass.kilograms) : Measurement(value: g.rounded(), unit: UnitMass.grams)
        return m.formatted(.measurement(width: .abbreviated, usage: .asProvided,
                                        numberFormatStyle: .number.precision(.fractionLength(0...1))).locale(L10n.locale))
    }

    /// The status line and its tone.
    static func status(_ state: HeadState, tray: PrinterTray, spools: [InventorySpool]) -> (String, Color)? {
        switch state {
        case .offline: return (L10n.tr("loaded.not_answering"), KhaytDesign.note)
        case .empty: return nil
        case .notInPrinter: return (L10n.tr("loaded.not_in_printer"), KhaytDesign.attention)
        case .linked: return (L10n.format("loaded.left", grams(spools.first { $0.id == tray.linked }?.remainingGrams)), KhaytDesign.done)
        case .noMatch: return (L10n.tr("loaded.link"), KhaytDesign.attention)
        case .notLinked: return (L10n.tr("loaded.not_linked"), KhaytDesign.note)
        }
    }

    private func load() async {
        guard PrinterTrays.asks(macInReach: health.macInReach, sampleShop: settings.isSampleShop) else { trays = []; return }
        nozzle = (try? await api.fetchMachines())?.first { $0.id == machineId }?.nozzleDiameter
        switch await api.printerTraysRead(machineId: machineId) {
        case .rows(let rows):
            trays = rows
            answering = true
        case .printerUnreachable:
            // The heads read last stay, each saying the printer is not answering.
            answering = false
            return
        }
        // A head that now shows its spool has been answered.
        for tray in trays where tray.linked != nil { addUnanswered.remove(Self.slot(tray)) }
        if !trays.isEmpty { spools = (try? await api.fetchInventory()) ?? [] }
        let engine = try? BookReader.appWideEngine()
        (names, notInPrinter) = await Self.describe(trays, spools: spools, engine: engine, lang: L10n.engineLanguage)
    }

    /// The colour a head shows: the tag's colours; for a head read empty, the
    /// linked spool's own colour when the shelf records it as a colour.
    static func swatches(_ tray: PrinterTray, spools: [InventorySpool]) -> [String] {
        if !tray.colourHexes.isEmpty { return tray.colourHexes }
        guard tray.tag == nil, let id = tray.linked,
              let c = spools.first(where: { $0.id == id })?.color?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
              PrinterTray.isPlainHex(c) else { return [] }
        return [c]
    }

    /// Each head's colour name and which heads are "not in the printer now",
    /// by the shared rules (`lib/colour-name.js`, `lib/head-spools.js`), so
    /// the phone says it as the Mac and the desktop do. The name is the
    /// spool's own when it has one, else the nearest everyday name, else none
    /// (the swatch stands alone). Without the engine: the spool's own name
    /// only, and an empty head with a link is still said, as the rule would.
    static func describe(_ trays: [PrinterTray], spools: [InventorySpool], engine: KhaytEngine?, lang: String) async -> ([Int: String], Set<Int>) {
        var names: [Int: String] = [:]
        var empty: Set<Int> = []
        for tray in trays {
            if tray.tag == nil, tray.linked != nil {
                let said = (try? await engine?.headSpoolsShown(linked: tray.linked, reportsEmpty: true)) ?? "not-in-printer"
                if said == "not-in-printer" { empty.insert(tray.head) }
            }
            let known = colourName(tray, spools: spools)
            if let hex = swatches(tray, spools: spools).first, let engine,
               let name = try? await engine.colourName(hex: hex, lang: lang, known: known) {
                names[tray.head] = name
            } else if let known {
                names[tray.head] = known
            }
        }
        return (names, empty)
    }

    static func spoolName(_ id: String?, in spools: [InventorySpool]) -> String? {
        guard let id, let s = spools.first(where: { $0.id == id }) else { return nil }
        let parts = [s.brand, s.material, colourWord(s.color)].compactMap { $0?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return parts.isEmpty ? id : parts.joined(separator: " ")
    }

    /// A spool's colour as words: "Galaxy Black", never a code like
    /// `#080A0D` (Turki, Nov 27: "the actual color showing, and color name
    /// if known"). The swatch shows the colour itself.
    static func colourWord(_ color: String?) -> String? {
        guard let c = color?.trimmingCharacters(in: .whitespacesAndNewlines), !c.isEmpty, !c.hasPrefix("#") else { return nil }
        return c
    }

    /// The name of the tag's colour: the spool recorded in the head first,
    /// then the one the Mac matched it to. Nil when neither names it; the
    /// swatch then stands alone.
    /// This is the `known` name the shared rule is given; `describe` adds the
    /// nearest everyday name when there is none.
    static func colourName(_ tray: PrinterTray, spools: [InventorySpool]) -> String? {
        let suggested = tray.match.kind == "link" ? tray.match.spoolId : nil
        for id in [tray.linked, suggested] {
            if let id, let name = colourWord(spools.first(where: { $0.id == id })?.color) { return name }
        }
        return nil
    }

    /// The line under "The tag says": what the Mac's match found.
    static func matchWords(_ tray: PrinterTray, spools: [InventorySpool]) -> String {
        if let linked = spoolName(tray.linked, in: spools) { return L10n.format("tray.linked", linked) }
        // Recorded on the Mac, but not in this phone's copy of the shelf yet
        // (a spool just added): say so plainly, never "several match".
        if tray.linked != nil { return L10n.tr("tray.linked.unnamed") }
        switch tray.match.kind {
        case "link": return spoolName(tray.match.spoolId, in: spools).map { L10n.format("tray.match.link", $0) } ?? L10n.tr("tray.match.ask")
        case "ask": return L10n.tr("tray.match.ask")
        default: return L10n.tr("tray.match.new")
        }
    }

    /// What a tapped head offers (frame 7a's buttons, as the dialog's).
    @ViewBuilder
    private func actions(_ tray: PrinterTray) -> some View {
        if tray.match.kind == "link", let id = tray.match.spoolId, id != tray.linked {
            Button(L10n.tr("tray.do.link")) { Task { await ask(tray, .link(spoolId: id)) } }
        }
        if Self.mayOfferAdd(tray, unanswered: addUnanswered) {
            Button(L10n.tr("tray.do.add")) { Task { await ask(tray, .create) } }
        }
        ForEach(choices(tray)) { spool in
            Button(Self.spoolName(spool.id, in: spools) ?? spool.id) { Task { await ask(tray, .link(spoolId: spool.id)) } }
        }
        Button(L10n.tr("common.cancel"), role: .cancel) {}
    }

    /// The spools "Choose another" offers: ONLY the ones the Mac itself
    /// proposed for this tag (`match.candidates`, best first), never the rest
    /// of the phone's shelf. The Mac's match already leaves out used-up,
    /// deleted and resin spools, so nothing is offered that it would refuse
    /// (Dev Hub, Nov 24). The one "Link to this spool" names is not repeated.
    private func choices(_ tray: PrinterTray) -> [InventorySpool] {
        Self.choices(tray, spools: spools)
    }

    static func choices(_ tray: PrinterTray, spools: [InventorySpool]) -> [InventorySpool] {
        let suggested = tray.match.kind == "link" ? tray.match.spoolId : nil
        var seen: Set<String> = []
        return (tray.match.candidates ?? []).compactMap { id in
            guard id != suggested, id != tray.linked, seen.insert(id).inserted else { return nil }
            return spools.first { $0.id == id }
        }
    }

    private func ask(_ tray: PrinterTray, _ what: PrinterTrays.Ask) async {
        guard working == nil else { return }
        working = tray.head
        defer { working = nil }
        let outcome = await api.setTraySpool(machineId: machineId, head: tray.head, seen: tray.key, what, form: form)
        switch outcome {
        case .linked:
            notes[tray.head] = L10n.tr("tray.done.linked")
            await load()
        case .created:
            notes[tray.head] = L10n.tr("tray.done.created")
            await load()
        case .changed(let now):
            notes[tray.head] = L10n.tr("tray.why.changed")
            if now.isEmpty { await load() } else { trays = now; answering = true }
        case .refused(let reason):
            notes[tray.head] = PrinterTrays.words(reason)
        case .noAnswer:
            // The Mac may have done it (a `create` adds a spool): read what is
            // there now, and never send the same thing again blind.
            notes[tray.head] = L10n.tr("tray.why.no_answer")
            if what == .create { addUnanswered.insert(Self.slot(tray)) }
            await load()
        }
    }
}

/// A printer head drawn as a nozzle (page 29, the Head component; the Mac's
/// `NozzleMark`): a block in the spool's colour over a tapered tip, ringed so
/// a near-black or near-white spool still has an edge. Dashed when empty,
/// grey when the printer is not answering, faded when the spool came out.
struct HeadNozzle: View {
    let hex: String?
    var empty = false
    var offline = false
    var faded = false

    var body: some View {
        let fill: Color = offline ? KhaytDesign.hairline : (hex.flatMap { Color(hex: $0) } ?? .clear)
        let dashed = empty || (hex == nil && !offline)
        VStack(spacing: -1) {
            RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous)
                .fill(fill)
                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl, style: .continuous)
                    .strokeBorder(KhaytDesign.swatchRing, style: StrokeStyle(lineWidth: 1.5, dash: dashed ? [3, 3] : [])))
                .frame(width: 34, height: 32)
            NozzleTipShape().fill(KhaytDesign.note.opacity(0.55))
                .overlay(NozzleTipShape().stroke(KhaytDesign.swatchRing, lineWidth: 1.5))
                .frame(width: 15, height: 16)
        }
        .opacity(faded ? 0.5 : 1)
        .accessibilityHidden(true)
    }
}

/// The tapered tip under the block.
struct NozzleTipShape: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY))
        p.addLine(to: CGPoint(x: r.midX + r.width * 0.18, y: r.maxY - 2))
        p.addQuadCurve(to: CGPoint(x: r.midX - r.width * 0.18, y: r.maxY - 2), control: CGPoint(x: r.midX, y: r.maxY + 1))
        p.closeSubpath()
        return p
    }
}

/// The "Loaded" card itself (page 29 frame 3), on its own so it can be
/// rendered and checked without a Mac.
struct HeadsCardContent: View {
    let trays: [PrinterTray]
    let spools: [InventorySpool]
    let names: [Int: String]
    let notInPrinter: Set<Int>
    let nozzle: Double?
    var answering = true
    var working: Int?
    var notes: [Int: String] = [:]
    /// Heads a tap does something on (the role allows it and there is a choice).
    var tappable: Set<Int> = []
    let onTap: (PrinterTray) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L10n.tr("loaded.title").uppercased(with: L10n.locale))
                .font(.khayt(11, .semibold, relativeTo: .caption2))
                .tracking(0.6)
                .foregroundStyle(KhaytDesign.note)
            // Two by two, tool 1 first in reading order (top right in Arabic).
            Grid(horizontalSpacing: 12, verticalSpacing: 16) {
                ForEach(Array(stride(from: 0, to: trays.count, by: 2)), id: \.self) { i in
                    GridRow(alignment: .top) {
                        head(trays[i])
                        if i + 1 < trays.count { head(trays[i + 1]) } else { Color.clear.gridCellUnsizedAxes([.horizontal, .vertical]) }
                    }
                }
            }
            ForEach(trays.filter { notes[$0.head] != nil }) { tray in
                Text("\(L10n.format("loaded.tool", tray.head)): \(notes[tray.head]!)")
                    .font(.khayt(12, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(L10n.tr("loaded.foot"))
                .font(.khayt(12, relativeTo: .caption))
                .foregroundStyle(KhaytDesign.note)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KhaytDesign.surface)
        .khaytCardChrome(clips: true)
    }

    private func head(_ tray: PrinterTray) -> some View {
        let state = SpoolTagCards.state(tray, notInPrinter: notInPrinter, answering: answering)
        let hex = state == .offline || state == .empty ? nil : SpoolTagCards.swatches(tray, spools: spools).first
        let material = SpoolTagCards.material(tray, spools: spools)
        let colourName = names[tray.head]
        let name: String = switch state {
        case .offline: "—"
        case .empty: L10n.tr("loaded.empty")
        default: colourName ?? (material.isEmpty ? "—" : material)
        }
        let materialLine = (state == .offline || state == .empty || colourName == nil) ? nil : (material.isEmpty ? nil : material)
        let status = SpoolTagCards.status(state, tray: tray, spools: spools)
        let canTap = working == nil && state != .offline && tappable.contains(tray.head)
        let label = [L10n.format("loaded.tool", tray.head), name, materialLine, SpoolTagCards.size(nozzle), status?.0].compactMap { $0 }.joined(separator: ", ")
        return Button { onTap(tray) } label: {
            VStack(spacing: 2) {
                HeadNozzle(hex: hex, empty: state == .empty, offline: state == .offline, faded: state == .notInPrinter)
                    .padding(.bottom, 6)
                Text(L10n.format("loaded.tool", tray.head))
                    .font(.khayt(11.5, relativeTo: .caption2)).foregroundStyle(KhaytDesign.note)
                Text(name)
                    .font(.khayt(14, .semibold, relativeTo: .subheadline)).foregroundStyle(state == .empty ? KhaytDesign.note : KhaytDesign.ink)
                if let materialLine {
                    Text(materialLine).font(.khayt(12, relativeTo: .caption)).foregroundStyle(KhaytDesign.ink)
                }
                if let size = SpoolTagCards.size(nozzle) {
                    Text(size).font(.khayt(12, relativeTo: .caption).monospacedDigit()).foregroundStyle(KhaytDesign.note)
                }
                if let status {
                    Text(status.0).font(.khayt(12, .medium, relativeTo: .caption)).foregroundStyle(status.1)
                }
                if working == tray.head { ProgressView().padding(.top, 4) }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Not `.disabled`: that greys the words, and a head with nothing to
        // choose still reads in full ink (page 29). It just is not a button.
        .allowsHitTesting(canTap)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(canTap ? .isButton : [])
    }
}

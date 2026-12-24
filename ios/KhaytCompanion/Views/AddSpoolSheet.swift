import SwiftUI

/// Presented from Inventory — pick how to add, then review optional fields.
struct AddSpoolSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var nfc: NFCReader

    enum Step {
        case chooseMethod
        case barcode
        case scanLabel
        case nfc
        case review
    }

    /// This form's key for what it creates (`KhaytAPIClient.idempotency`):
    /// Save again after a timeout is the same request, never a second one.
    @State private var form = UUID().uuidString
    @State private var step: Step = .chooseMethod
    @State private var draft = SpoolDraft()
    @State private var showCamera = false
    @State private var scannedRaw: String?
    @State private var isUploading = false
    @State private var errorMessage: String?
    @State private var showWriteNFC = false
    @State private var nfcWriteStandard: NFCFilamentStandard?
    @State private var showBarcodeScanner = false
    @State private var lookingUp = false

    var onAdded: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                switch step {
                case .chooseMethod:
                    chooseMethodView
                case .barcode:
                    barcodeView
                case .scanLabel:
                    scanLabelView
                case .nfc:
                    nfcView
                case .review:
                    SpoolReviewForm(
                        draft: $draft,
                        isUploading: isUploading,
                        errorMessage: errorMessage,
                        onWriteNFC: {
                            if draft.sourceNote.contains("OpenPrintTag") {
                                nfcWriteStandard = .openPrintTag
                            } else if draft.sourceNote.contains("OpenTag3D") {
                                nfcWriteStandard = .openTag3D
                            } else if draft.sourceNote.contains("OpenSpool") {
                                nfcWriteStandard = .openSpool
                            } else {
                                nfcWriteStandard = nil
                            }
                            showWriteNFC = true
                        }
                    ) {
                        Task { await submit() }
                    }
                }
            }
            .editsShop()
            .navigationTitle(navTitle)
            .navigationBarTitleDisplayMode(.inline)
            .guardsUnsavedChanges([draft] as [AnyHashable], cancel: "common.close")
            .toolbar {
                if step != .chooseMethod && step != .review {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(L10n.tr("pair.back")) { goBack() }
                    }
                }
            }
            .sheet(isPresented: $showCamera) {
                if BarcodeScannerView.isSupported() {
                    BarcodeScannerView(scannedText: $scannedRaw)
                } else {
                    Text(L10n.tr("spool.add.no_camera"))
                        .padding()
                }
            }
            .onChange(of: scannedRaw) { _, value in
                guard let value else { return }
                draft = SpoolDraft.from(parsed: FilamentLabelParser.parse(text: value))
                step = .review
            }
            .sheet(isPresented: $showBarcodeScanner) {
                ProductBarcodeScanner { code in
                    Task { await lookUp(code) }
                }
            }
            .onDisappear { nfc.invalidate() }
            .sheet(isPresented: $showWriteNFC) {
                WriteNFCTagSheet(draft: draft, suggestedStandard: nfcWriteStandard)
            }
        }
    }

    private var navTitle: String {
        switch step {
        case .chooseMethod: return L10n.tr("spool.add.title")
        case .barcode: return L10n.tr("spool.add.barcode_title")
        case .scanLabel: return L10n.tr("scan.title")
        case .nfc: return L10n.tr("spool.add.nfc_title")
        case .review: return L10n.tr("spool.add.confirm")
        }
    }

    /// `design/ios-v2/` add spool: one card per way in, the first — the one
    /// most shops reach for — in brand blue, the rest quiet. Barcode lookup is
    /// ours, not the design's; it earns its place because a roll's box barcode
    /// is often the only thing on it the phone can read.
    private var chooseMethodView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                methodRow(
                    title: L10n.tr("spool.method.label"),
                    subtitle: L10n.tr("spool.method.label.sub"),
                    icon: "camera", primary: true
                ) {
                    step = .scanLabel
                }
                methodRow(
                    title: L10n.tr("spool.method.nfc"),
                    subtitle: L10n.tr("spool.method.nfc.sub"),
                    icon: "wave.3.right"
                ) {
                    step = .nfc
                }
                methodRow(
                    title: L10n.tr("spool.method.barcode"),
                    subtitle: L10n.tr("spool.method.barcode.sub"),
                    icon: "barcode"
                ) {
                    step = .barcode
                    showBarcodeScanner = true
                }
                methodRow(
                    title: L10n.tr("spool.method.manual"),
                    subtitle: L10n.tr("spool.method.manual.sub"),
                    icon: "pencil"
                ) {
                    draft = SpoolDraft()
                    draft.sourceNote = L10n.tr("spool.source.manual")
                    step = .review
                }
            }
            .padding(16)
        }
        .background(KhaytDesign.ground.ignoresSafeArea())
    }

    private func methodRow(title: String, subtitle: String, icon: String, primary: Bool = false,
                           action: @escaping () -> Void) -> some View {
        let tint = primary ? KhaytDesign.brand : KhaytDesign.note
        return Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(tint)
                    .frame(width: 46, height: 46)
                    .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                VStack(alignment: .leading, spacing: 4) {
                    Text(title)
                        .font(.khayt(16.5, .semibold, relativeTo: .headline))
                        .foregroundStyle(KhaytDesign.ink)
                    Text(subtitle)
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 84, alignment: .leading)
            .card()
            .contentShape(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        }
        .buttonStyle(.plain)
    }

    private var barcodeView: some View {
        VStack(spacing: 20) {
            Spacer()
            if lookingUp {
                ProgressView()
                    .controlSize(.large)
                Text(L10n.tr("spool.lookup.busy"))
                    .font(.khayt(20, .bold, relativeTo: .title3))
                Text(L10n.tr("spool.lookup.busy.sub"))
                    .font(.khayt(15, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.note)
            } else {
                Image(systemName: "barcode")
                    .font(.system(size: 56))
                    .foregroundStyle(KhaytDesign.brand)
                Text(L10n.tr("spool.lookup.title"))
                    .font(.khayt(20, .bold, relativeTo: .title3))
                Text(L10n.tr("spool.lookup.body"))
                    .font(.khayt(15, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.note)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
                Button {
                    showBarcodeScanner = true
                } label: {
                    Label(L10n.tr("spool.lookup.open"), systemImage: "barcode.viewfinder")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .padding(.horizontal)
            }
            Spacer()
        }
    }

    private func lookUp(_ code: String) async {
        lookingUp = true
        defer { lookingUp = false }
        let shelf = (try? await api.fetchInventory()) ?? []
        let found = await BarcodeLookup().lookUp(code, shelf: shelf)
        draft = found.draft
        step = .review
    }

    private var scanLabelView: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "camera.viewfinder")
                .font(.system(size: 56))
                .foregroundStyle(KhaytDesign.brand)
            Text(L10n.tr("spool.label.title"))
                .font(.khayt(20, .bold, relativeTo: .title3))
            Text(L10n.tr("spool.label.body"))
                .font(.khayt(15, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.note)
                .multilineTextAlignment(.center)
                .padding(.horizontal)
            Button {
                showCamera = true
            } label: {
                Label(L10n.tr("spool.label.open"), systemImage: "camera.fill")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.horizontal)
            Spacer()
        }
    }

    private var nfcView: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "nfc")
                .font(.system(size: 56))
                .foregroundStyle(KhaytDesign.brand)
            Text(L10n.tr("spool.nfc.title"))
                .font(.khayt(20, .bold, relativeTo: .title3))
            if !nfc.isAvailable {
                Text(L10n.tr("spool.nfc.unavailable"))
                    .foregroundStyle(KhaytDesign.attention)
                    .font(.khayt(12, relativeTo: .caption))
            }
            Button {
                nfc.beginScan()
            } label: {
                Label(nfc.isScanning ? L10n.tr("spool.nfc.scanning") : L10n.tr("spool.nfc.scan"), systemImage: "wave.3.right")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(!nfc.isAvailable || nfc.isScanning)
            .padding(.horizontal)

            if let tag = nfc.lastTag {
                TagPreviewCard(tag: tag)
                    .padding(.horizontal)
                Button(L10n.tr("pair.continue")) {
                    draft = SpoolDraft.from(tag: tag)
                    nfc.clearLastTag()
                    step = .review
                }
                .buttonStyle(.borderedProminent)
                .padding(.horizontal)
                Button {
                    draft = SpoolDraft.from(tag: tag)
                    switch tag.standard {
                    case "OpenPrintTag": nfcWriteStandard = .openPrintTag
                    case "OpenSpool": nfcWriteStandard = .openSpool
                    default: nfcWriteStandard = .openTag3D
                    }
                    showWriteNFC = true
                } label: {
                    Label(L10n.tr("nfc.write.title"), systemImage: "square.and.pencil")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .padding(.horizontal)
            }
            Spacer()
        }
        .padding()
    }

    private func goBack() {
        switch step {
        case .scanLabel, .nfc, .barcode:
            step = .chooseMethod
        default:
            step = .chooseMethod
        }
    }

    private func submit() async {
        // One save at a time: two taps before the first Task ran both saved.
        guard !isUploading else { return }
        isUploading = true
        errorMessage = nil
        defer { isUploading = false }
        do {
            try await api.addSpools(draft: draft, form: form)
            onAdded()
            dismiss()
        } catch {
            errorMessage = ErrorWords.say(error)
        }
    }
}

// MARK: - Review form

struct SpoolReviewForm: View {
    static let materials = ["PLA", "PLA+", "PLA Matte", "PETG", "ABS", "ASA", "TPU", "Nylon", "PA-CF"]
    /// `khayt-inventory.jsx` PRESET_COLORS.
    static let colours: [(key: String, hex: String)] = [
        ("black", "#1A1A1A"), ("white", "#F5F5F0"), ("grey", "#8A8A8A"), ("red", "#D13131"), ("blue", "#2563EB"),
        ("green", "#16A34A"), ("orange", "#EA580C"), ("yellow", "#CA8A04"), ("purple", "#7C3AED"), ("cyan", "#0891B2"),
    ]

    @Binding var draft: SpoolDraft
    let isUploading: Bool
    var errorMessage: String?
    var onWriteNFC: (() -> Void)?
    let onSubmit: () -> Void

    var body: some View {
        Form {
            if let errorMessage, !errorMessage.isEmpty {
                Section {
                    Text(errorMessage)
                        .font(.khayt(15, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.danger)
                }
            }

            if !draft.sourceNote.isEmpty {
                Section {
                    Text(draft.sourceNote)
                        .font(.khayt(12, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.note)
                }
            }

            // The design's four, in its order: brand, material, colour, weight.
            Section(header: Text(L10n.tr("spool.form.required"))) {
                TextField(L10n.tr("field.brand"), text: $draft.brand, prompt: .hint(L10n.tr("field.brand")))
                TextField(L10n.tr("spool.form.material"), text: $draft.material, prompt: .hint(L10n.tr("spool.form.material")))
                // The common ones, one tap each; anything else is typed.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Self.materials, id: \.self) { m in
                            Button(m) { draft.material = m }
                                .font(.khayt(12, .semibold, relativeTo: .caption))
                                .padding(.horizontal, 10)
                                .frame(height: 30)
                                .background(draft.material == m ? KhaytDesign.brandDim : KhaytDesign.surface2,
                                            in: Capsule())
                                .foregroundStyle(draft.material == m ? KhaytDesign.brand : KhaytDesign.textDim)
                                .buttonStyle(.plain)
                                .tapTarget()
                                .accessibilityAddTraits(draft.material == m ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 2)
                }
                TextField(L10n.tr("spool.form.weight"), text: Binding(
                    get: { String(draft.weightGrams) },
                    set: { draft.weightGrams = PhoneCalculator.wholeNumber($0) ?? draft.weightGrams }
                ), prompt: .hint(L10n.tr("spool.form.weight")))
                .keyboardType(.numberPad)
            }

            // A spool typed in by hand had no colour at all — every one of them
            // went on the shelf grey. The mockup's presets, and any other.
            Section(header: Text(L10n.tr("spool.form.colour"))) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 5), spacing: 8) {
                    ForEach(Self.colours, id: \.hex) { c in
                        let picked = draft.colorHex.uppercased() == c.hex
                        Button { draft.colorHex = c.hex } label: {
                            RoundedRectangle(cornerRadius: KhaytDesign.radiusControl)
                                .fill(Color(hex: c.hex) ?? .gray)
                                .frame(height: 36)
                                .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl)
                                    .strokeBorder(picked ? KhaytDesign.brand : KhaytDesign.swatchRing,
                                                  lineWidth: picked ? 3 : 1.5))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L10n.tr("colour.\(c.key)"))
                        .accessibilityAddTraits(picked ? .isSelected : [])
                    }
                }
                .padding(.vertical, 4)
                ColorPicker(L10n.tr("spool.form.colour.other"), selection: Binding(
                    get: { Color(hex: draft.colorHex) ?? .gray },
                    set: { draft.colorHex = $0.hexString }
                ), supportsOpacity: false)
            }

            Section(footer: Text(draft.quantity > 1
                                 ? L10n.count("spool.quantity.many", draft.quantity)
                                 : L10n.tr("spool.quantity.one"))) {
                Stepper(value: $draft.quantity, in: 1...SpoolDraft.maxQuantity) {
                    HStack {
                        Text(L10n.tr("spool.quantity"))
                        Spacer()
                        Text("\(draft.quantity)")
                            .monospacedDigit()
                            .foregroundStyle(KhaytDesign.note)
                    }
                }
            }

            Section(header: Text(L10n.tr("spool.form.optional")),
                    footer: Text(L10n.tr("spool.form.cost.footer"))) {
                TextField(L10n.tr("spool.form.cost"), text: $draft.cost, prompt: .hint(L10n.tr("spool.form.cost")))
                    .keyboardType(.decimalPad)
                TextField(L10n.tr("spool.form.sku"), text: $draft.sku, prompt: .hint(L10n.tr("spool.form.sku")))
                TextField(L10n.tr("spool.form.barcode"), text: $draft.barcode, prompt: .hint(L10n.tr("spool.form.barcode")))
                    .keyboardType(.numberPad)
                TextField(L10n.tr("spool.form.lot"), text: $draft.lot, prompt: .hint(L10n.tr("spool.form.lot")))
                TextField(L10n.tr("spool.form.print_temp"), text: $draft.printTemp, prompt: .hint(L10n.tr("spool.form.print_temp")))
                    .keyboardType(.numberPad)
                TextField(L10n.tr("spool.form.bed_temp"), text: $draft.bedTemp, prompt: .hint(L10n.tr("spool.form.bed_temp")))
                    .keyboardType(.numberPad)
            }

            if let onWriteNFC {
                Section {
                    Button(action: onWriteNFC) {
                        Label(L10n.tr("nfc.write.title"), systemImage: "wave.3.right")
                            .frame(maxWidth: .infinity)
                    }
                    .disabled(missingMaterial)
                } footer: {
                    // A roll being booked in has no id yet, so a tag written
                    // here cannot carry its link (Dev Hub, Dec 3).
                    Text(L10n.tr("spool.add.nfc_after"))
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(KhaytDesign.ground.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        // The design's one big button, always in reach under the thumb rather
        // than at the bottom of a form that scrolls.
        .safeAreaInset(edge: .bottom) {
            Button(action: onSubmit) {
                Group {
                    if isUploading {
                        ProgressView().tint(KhaytDesign.onBrand)
                    } else {
                        Text(draft.quantity > 1 ? L10n.count("spool.add.n", draft.quantity) : L10n.tr("spool.add.one"))
                    }
                }
                .font(.khayt(17, .semibold, relativeTo: .headline))
                .frame(maxWidth: .infinity, minHeight: 58)
                .primaryFill(off: missingMaterial && !isUploading)
            }
            .buttonStyle(.plain)
            .disabled(isUploading || missingMaterial)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(KhaytDesign.ground)
        }
    }

    private var missingMaterial: Bool {
        draft.material.trimmingCharacters(in: .whitespaces).isEmpty
    }
}

// MARK: - Tag preview

struct TagPreviewCard: View {
    let tag: NFCFilamentTag

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                if let hex = tag.hex {
                    SpoolSwatch(hex: hex, size: 28)
                }
                VStack(alignment: .leading) {
                    Text(tag.materialLabel.isEmpty ? L10n.tr("spool.detail.filament") : tag.materialLabel)
                        .font(.khayt(17, .semibold, relativeTo: .headline))
                    Text(tag.standard)
                        .font(.khayt(12, relativeTo: .caption))
                        .foregroundStyle(KhaytDesign.note)
                }
            }
            HStack(spacing: 12) {
                if let w = tag.weight { meta(L10n.tr("spool.tag.weight"), L10n.grams(w)) }
                if let p = tag.printTemp { meta(L10n.tr("spool.tag.print"), "\(p)°C") }
                if let b = tag.bedTemp { meta(L10n.tr("spool.tag.bed"), "\(b)°C") }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
    }

    private func meta(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.khayt(11, relativeTo: .caption2)).foregroundStyle(KhaytDesign.note)
            Text(value).font(.khayt(12, .bold, relativeTo: .caption))
        }
    }
}

extension Color {
    /// `#RRGGBB`, as a spool's `color` is stored.
    var hexString: String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(self).getRed(&r, green: &g, blue: &b, alpha: &a)
        func byte(_ v: CGFloat) -> Int { Int((min(max(v, 0), 1) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", byte(r), byte(g), byte(b))
    }

    init?(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let value = UInt64(s, radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255
        )
    }
}

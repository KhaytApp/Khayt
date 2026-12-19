import SwiftUI
import KhaytCore

/// "Changes from Sara's iPhone": one phone's handed-over request, decided by
/// the owner (Figma page 37, B2 304:221 and B2-ar 304:260; design rev 4 §3,
/// with Dev Hub's Dec 5 amendment: "changed on this Mac since" is a badge).
///
/// The sheet shows exactly what Apply would do: the plan is `ImportOnce.plan`
/// on the book as it is now. Nothing is ticked but a new plain record; money is
/// marked; a payment is typed and dated by the owner; a removal is red and
/// unticked; what cannot be taken says why. Apply is one write
/// (`Shop.applyImport`); what is not taken is kept under Sync losses.
struct ImportRequestSheet: View {
    @Bindable var shop: Shop
    let ref: ImportRequests.Ref

    @State private var model = ImportSheetModel(plan: nil)
    @State private var loaded = false
    @State private var notifyApps = false
    @State private var note = ""
    @State private var working = false
    @State private var done: Shop.ImportApplied?

    private var w: Words { shop.words }
    private var device: String { shop.importDeviceName(ref.device) }

    var body: some View {
        SheetFrame(width: 640) {
            VStack(alignment: .leading, spacing: 6) {
                Text(w.callIt("import.sheet_title", ["device": .string(device)])).font(TypeScale.title())
                Text(w.callIt("import.sheet_intro"))
                    .font(TypeScale.body()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let done {
                Label(w.callIt("import.done", ["taken": .number(Double(done.taken)),
                                               "left": .number(Double(done.declined + done.stale + done.couldNotApply))]),
                      systemImage: "checkmark.circle")
                    .foregroundStyle(Khayt.done)
                if done.couldNotApply > 0 {
                    Text(w.counting(done.couldNotApply, "import.could_not_apply_n"))
                        .font(TypeScale.body()).foregroundStyle(Khayt.attention)
                }
            } else if !loaded {
                ProgressView().frame(maxWidth: .infinity)
            } else if model.rows.isEmpty {
                Text(w.callIt("import.gone")).foregroundStyle(.secondary)
            } else {
                ForEach(model.rows) { row in group(row) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(w.callIt("import.note_label", ["device": .string(device)])).font(TypeScale.body(weight: .semibold))
                    TextField(w.callIt("import.note_placeholder"), text: $note, axis: .vertical)
                        .lineLimit(2...4)
                        .onChange(of: note) { _, v in if v.count > 280 { note = String(v.prefix(280)) } }
                    Toggle(w.callIt("import.notify_apps"), isOn: $notifyApps)
                    Text(w.callIt("import.left_note")).font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
            if let problem = shop.importOnceProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
            }
        } footer: {
            HStack {
                if done == nil, loaded {
                    // `working` is set BEFORE the task, so a second click finds
                    // the buttons already off (#3052 review 2).
                    Button(w.callIt("import.dismiss_device"), role: .destructive) {
                        guard !working else { return }
                        working = true
                        Task { await shop.declineImports(fromDevice: ref.device); working = false
                               if shop.importOnceProblem == nil { shop.reviewingImport = nil } }
                    }
                    Button(w.callIt("import.decline_all")) {
                        guard !working else { return }
                        working = true
                        Task { await shop.declineImport(ref, note: note); working = false
                               if shop.importOnceProblem == nil { shop.reviewingImport = nil } }
                    }
                }
                Spacer()
                Button(w.callIt(done == nil ? "import.not_now" : "common.close")) { shop.reviewingImport = nil }
                    .keyboardShortcut(.cancelAction)
                if done == nil, loaded, !model.rows.isEmpty {
                    Button(w.counting(model.tickedCount, "import.apply_n")) {
                        guard !working else { return }
                        working = true
                        Task {
                            done = await shop.applyImport(ref, ticks: model.ticksJSON, notifyApps: notifyApps,
                                                          note: note.isEmpty ? nil : note)
                            working = false
                        }
                    }
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || !model.paymentsReady || !shop.ownerDecidesHere)
                }
            }
            .disabled(working)
        }
        .task {
            shop.importOnceProblem = nil
            model = ImportSheetModel(plan: await shop.importPlan(ref))
            loaded = true
        }
    }

    // MARK: - One record

    @ViewBuilder private func group(_ r: ImportSheetModel.Row) -> some View {
        let blocked = r.untakeable != nil
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(r.title).font(TypeScale.body(weight: .semibold))
                    .foregroundStyle(r.kind == "delete" ? Khayt.late : .primary)
                Text("·").foregroundStyle(.secondary)
                Text(w.callIt(SyncLossesSheet.kindKey(r.collection))).foregroundStyle(.secondary)
                if r.stale {
                    Text(w.callIt("import.stale_badge"))
                        .font(TypeScale.caption()).padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Capsule().fill(Khayt.attention.opacity(0.15)))
                        .foregroundStyle(Khayt.attention)
                }
            }
            if let why = r.untakeable {
                Text(Self.reason(why, words: w, kind: r.kind))
                    .font(TypeScale.body()).foregroundStyle(Khayt.attention)
            } else {
                takeable(r)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(blocked ? Color.secondary.opacity(0.08) : Color.clear))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.secondary.opacity(0.25)))
    }

    @ViewBuilder private func takeable(_ r: ImportSheetModel.Row) -> some View {
        if r.kind == "new" {
            Toggle(isOn: tick(r.key, \.create)) {
                Text(w.callIt("import.create"))
            }
            if let dup = r.maybeDuplicateOf {
                Text(w.callIt("import.may_exist", ["id": .string(dup)])).font(TypeScale.body()).foregroundStyle(Khayt.attention)
            }
        }
        if r.kind == "delete" {
            Toggle(isOn: tick(r.key, \.remove)) {
                Text(w.callIt("import.remove")).foregroundStyle(Khayt.late)
            }
        }
        ForEach(r.fields) { f in
            if f.takeable {
                Toggle(isOn: fieldTick(r.key, f.path)) { fieldLine(r, f) }
                    .padding(.horizontal, f.money ? 4 : 0)
                    .background(f.money ? RoundedRectangle(cornerRadius: 4).fill(Khayt.attention.opacity(0.12)) : nil)
            } else {
                HStack(alignment: .firstTextBaseline) {
                    fieldLine(r, f)
                    Text("— " + Self.reason(f.block ?? "not_importable", words: w, kind: r.kind))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
        }
        if let s = r.status {
            Toggle(isOn: tick(r.key, \.status)) {
                Text(w.callIt("import.status_line", [
                    "mac": .string(s.mac.map { JobPage.stageWord($0, words: w) } ?? "—"),
                    "phone": .string(JobPage.stageWord(s.phone, words: w)),
                ]))
            }
        }
        if !r.stock.isEmpty {
            Text(w.callIt("import.stock_info")).font(TypeScale.body()).foregroundStyle(.secondary)
        }
        if let p = r.payment { paymentBlock(r, p) }
        if r.fields.contains(where: { $0.takeable && !$0.money }) {
            Button(w.callIt("import.tick_plain")) { model.tickPlainFields(r.key) }
                .buttonStyle(.link)
        }
    }

    private func fieldLine(_ r: ImportSheetModel.Row, _ f: ImportSheetModel.Field) -> some View {
        Text(w.callIt(f.money ? "import.field_money" : "import.field", [
            "field": .string(f.path),
            "mac": .string(ImportSheetModel.shown(f.mac)),
            "phone": .string(f.phone == .null && !f.takeable ? w.callIt("import.hidden") : ImportSheetModel.shown(f.phone)),
        ]))
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func paymentBlock(_ r: ImportSheetModel.Row, _ p: ImportSheetModel.Payment) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(w.callIt("import.paid_both", [
                "phone": .string(Money.text(p.phonePaid, shop.currency)),
                "mac": .string(Money.text(p.macPaid, shop.currency)),
                "most": .string(Money.text(p.suggested, shop.currency)),
            ]))
            ForEach(Array(p.entries.enumerated()), id: \.offset) { _, e in
                if case .object(let o) = e {
                    Text("· " + [ImportSheetModel.str(o["at"]).map { String($0.prefix(10)) },
                                 ImportSheetModel.num(o["added"]).map { Money.text($0, shop.currency) },
                                 ImportSheetModel.str(o["method"])].compactMap { $0 }.joined(separator: " · "))
                        .font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
            Toggle(isOn: tick(r.key, \.pay)) {
                HStack(spacing: 6) {
                    Text(w.callIt("import.record_payment"))
                    // The payment sheet's own field and picker (`PaymentSheet`).
                    TextField(Money.text(p.suggested, shop.currency), value: amount(r.key),
                              format: .number.locale(Money.digits).precision(.fractionLength(0...2)))
                        .frame(width: 90)
                    Text(w.callIt("import.dated"))
                    DatePicker("", selection: day(r.key), in: ...Date(), displayedComponents: .date)
                        .labelsHidden()
                }
            }
            if !model.paymentReady(r.key) {
                Text(w.callIt("import.payment_incomplete")).font(TypeScale.caption()).foregroundStyle(Khayt.attention)
            }
            Text(w.callIt("import.paid_never")).font(TypeScale.caption()).foregroundStyle(.secondary)
        }
        .padding(6)
        .background(RoundedRectangle(cornerRadius: 6).fill(Khayt.attention.opacity(0.10)))
    }

    // MARK: - Bindings

    private func tick(_ key: String, _ path: WritableKeyPath<ImportSheetModel.Ticks, Bool>) -> Binding<Bool> {
        Binding(get: { model.ticks[key]?[keyPath: path] ?? false },
                set: { var t = model.ticks[key] ?? .init(); t[keyPath: path] = $0; model.ticks[key] = t })
    }

    private func amount(_ key: String) -> Binding<Double> {
        Binding(get: { model.ticks[key]?.amount ?? 0 },
                set: { var t = model.ticks[key] ?? .init(); t.amount = $0; model.ticks[key] = t })
    }

    private func day(_ key: String) -> Binding<Date> {
        Binding(get: { model.ticks[key]?.day ?? Date() },
                set: { var t = model.ticks[key] ?? .init(); t.day = $0; model.ticks[key] = t })
    }

    private func fieldTick(_ key: String, _ field: String) -> Binding<Bool> {
        Binding(get: { model.ticks[key]?.fields.contains(field) ?? false },
                set: { on in
                    var t = model.ticks[key] ?? .init()
                    if on { t.fields.insert(field) } else { t.fields.remove(field) }
                    model.ticks[key] = t
                })
    }

    /// Why a row or a field cannot be taken, in words; an unknown code is said plainly.
    static func reason(_ code: String, words: Words, kind: String) -> String {
        let key = "import.why_" + code
        let said = words.callIt(key, fallback: "")
        return said.isEmpty ? words.callIt("import.why_other", ["code": .string(code)]) : said
    }
}

/// What was not taken from the phones, kept until the owner dismisses it —
/// shown from the sidecar, never aged out (#3052 review 1).
struct ImportKeptBanner: View {
    let shop: Shop

    var body: some View {
        if shop.importKeptCount > 0, shop.ownerDecidesHere {
            Banner(text: shop.words.counting(shop.importKeptCount, "import.kept_n"),
                   symbol: "tray.full", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.review") + "\u{2026}") { shop.reviewingImportKept = true }
            }
        }
    }
}

/// A sidecar that could not be read was set aside: what it held (decisions a
/// phone has not collected, changes kept for the owner) is only there now.
/// Said until the owner has looked (#3052 re-review).
struct ImportAsideBanner: View {
    let shop: Shop

    var body: some View {
        ForEach(shop.importAside, id: \.self) { url in
            Banner(text: shop.words.callIt("import.aside_banner", [
                       "file": .string(url.lastPathComponent),
                       "n": .string(ImportRequests.asideCount(url).map(String.init) ?? "?"),
                   ]),
                   symbol: "exclamationmark.triangle", tint: Khayt.attention) {
                Button(shop.words.callIt("mac.losses_show_file")) {
                    NSWorkspace.shared.activateFileViewerSelecting([url])
                }
                Button(shop.words.callIt("import.kept_dismiss")) { shop.importAsideSeen(url) }
            }
        }
    }
}

/// The kept list: per request, what was not taken and why, with Dismiss.
struct ImportKeptSheet: View {
    @Bindable var shop: Shop

    var body: some View {
        SheetFrame(width: 560) {
            Text(shop.words.callIt("import.kept_title")).font(TypeScale.title())
            ForEach(shop.importKept, id: \.requestId) { e in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(shop.words.callIt("import.sheet_title", ["device": .string(shop.importDeviceName(e.device))]))
                            .font(TypeScale.body(weight: .semibold))
                        Spacer()
                        Button(shop.words.callIt("import.kept_dismiss")) {
                            shop.dismissImportLosses(ImportRequests.Ref(device: e.device, requestId: e.requestId))
                        }
                    }
                    ForEach(Array(zip(Shop.importLosses(e.keptLosses), e.keptLosses).enumerated()), id: \.offset) { _, pair in
                        let (loss, raw) = pair
                        let reason: String = { if case .object(let o) = raw, case .string(let r)? = o["reason"] { return r }; return "declined" }()
                        Text(loss.title + " · " + shop.words.callIt(SyncLossesSheet.kindKey(loss.collection)) + " · "
                             + ImportRequestSheet.reason(reason, words: shop.words, kind: ""))
                            .font(TypeScale.body()).foregroundStyle(.secondary)
                    }
                }
                Divider()
            }
        } footer: {
            HStack {
                Spacer()
                Button(shop.words.callIt("common.close")) { shop.reviewingImportKept = false }
                    .keyboardShortcut(.cancelAction)
            }
        }
    }
}

/// The notice: phones' changes waiting for the owner. Behind the operator lock
/// it names no phone and no count (design §3).
struct ImportWaitingBanner: View {
    let shop: Shop

    var body: some View {
        if let first = shop.importWaiting.first {
            Banner(text: shop.ownerDecidesHere
                       ? shop.words.counting(shop.importWaitingCount, "import.waiting_n")
                           .replacingOccurrences(of: "{device}", with: shop.importDeviceName(first.device))
                       : shop.words.callIt("import.waiting_locked"),
                   symbol: "iphone.and.arrow.forward", tint: Khayt.attention) {
                if shop.ownerDecidesHere {
                    Button(shop.words.callIt("mac.review") + "\u{2026}") {
                        shop.reviewingImport = ImportRequests.Ref(device: first.device, requestId: first.requestId)
                    }
                }
            }
        }
    }
}

import SwiftUI
import UIKit
import KhaytCore

/**
 * Photograph a receipt and file the expense on the spot.
 *
 * A receipt is a photograph, and the phone is the camera. The desktop's expense
 * form expects a file already sitting on that machine — which a receipt in
 * someone's hand at a supplier's counter never is, so it gets photographed,
 * emailed, forgotten, or filed weeks later from a shoebox.
 *
 * The photo is sent as base64 JSON rather than multipart: the desktop identifies
 * it by its own first bytes and generates the filename, so nothing this app
 * sends decides what lands on disk over there.
 */
struct ExpenseSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @Environment(\.dismiss) private var dismiss

    /// This form's key for what it creates (`KhaytAPIClient.idempotency`):
    /// Save again after a timeout is the same request, never a second one.
    @State private var form = UUID().uuidString
    @State private var amount = ""
    @State private var category = "filament"
    @State private var note = ""
    @State private var receipt: UIImage?
    /// The receipt as it is sent, encoded once per photo. Save again after a
    /// timeout must send the same bytes, or the form's Idempotency-Key is a
    /// new one and the Mac files the expense twice (release review Dec 2, M7).
    @State private var sentReceipt: SentReceipt?
    @State private var showCamera = false
    @State private var isSaving = false
    @State private var error: String?
    // Read off the receipt's ZATCA QR — see `ReceiptScan.swift`.
    @State private var fromReceipt: KhaytEngine.ReceiptDraft?
    @State private var vatAmount = ""
    @State private var receiptSays: String?
    @State private var scanningQR = false
    @State private var reclaimsTax = false
    /// The code that filled the form, read again once its seller is a supplier.
    @State private var readCode: String?
    @State private var addingSupplier = false
    /// The receipt's real date, picked when the one it carries is not a real
    /// day (`2026-02-31`). Empty until picked: never today by default (frame 345:1037).
    @State private var pickedDay: Date?
    @State private var choosingDay = false
    /// Simple's line under the sheet: this month's spending. Nil in
    /// Professional, and when the book holds no expenses.
    @State private var monthSpend: MonthSpend.Total?
    @State private var monthCurrency: String?

    // The book's own categories (`ExpenseCategory.known`, KhaytCore, held to
    // `lib/expense-book.js` by its parity tests), so the phone cannot file
    // under one that no report, budget or Mac picker knows. It once kept a
    // list of its own that said it was the desktop's and was not: resin,
    // parts, rent and power, which KhaytCore now reads as what they meant.
    static let categories = ExpenseCategory.known

    /// An amount and a category: a receipt fills the first and never the
    /// second, because it does not say what the money was for.
    private var canSave: Bool {
        PhoneCalculator.number(amount) > 0 && !category.isEmpty && (!needsDay || pickedDay != nil)
    }

    /// The receipt read carries a date that is not a real day.
    private var needsDay: Bool { fromReceipt.map { BookWriter.needsRealDay($0.draft.date) } ?? false }

    /// The QR route needs the book: the shared rule and the shop's suppliers live there.
    private var canReadReceipts: Bool { api.holdsBook && api.reader != nil }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if canReadReceipts { receiptQRCard }
                    if needsDay { receiptDateCard }
                    V2FieldCard {
                        V2Field(label: L10n.tr("exp.amount")) {
                            TextField(L10n.tr("exp.amount"), text: $amount, prompt: Text(verbatim: "0.00"))
                                .keyboardType(.decimalPad)
                                .font(.khayt(26, .semibold, relativeTo: .title).monospacedDigit())
                        }
                        if fromReceipt != nil && reclaimsTax {
                            V2Field(label: L10n.tr("exp.vat")) {
                                TextField(L10n.tr("exp.vat"), text: $vatAmount, prompt: Text(verbatim: "0.00"))
                                    .keyboardType(.decimalPad)
                                    .monospacedDigit()
                            }
                        }
                        V2Field(label: L10n.tr("exp.category")) {
                            V2Chips(options: Self.categories, selection: $category) { L10n.tr("exp.cat.\($0)") }
                                .padding(.vertical, 4)
                        }
                        V2Field(label: L10n.tr("exp.note"), last: true) {
                            TextField(L10n.tr("exp.note"), text: $note, prompt: Text(verbatim: ""), axis: .vertical)
                                .lineLimit(1...3)
                        }
                    }
                    receiptCard
                    if let error {
                        V2Note(text: error, tone: KhaytDesign.late)
                        supplierDiscard
                    }
                    V2PrimaryButton(title: L10n.tr("exp.save"), busy: isSaving, disabled: !canSave) {
                        Task { await save() }
                    }
                    .padding(.top, 4)
                    if let monthSpend { monthLine(monthSpend) }
                }
                .padding(16)
            }
            .editsShop()
            .scrollDismissesKeyboard(.interactively)
            .background(KhaytDesign.ground.ignoresSafeArea())
            .navigationTitle(L10n.tr("exp.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.close")) { dismiss() }
                }
            }
            .sheet(isPresented: $showCamera) { LabelCameraPicker(image: $receipt) }
            .sheet(isPresented: $choosingDay) {
                ReceiptDayChooser(start: pickedDay) { pickedDay = $0 }
                    .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $scanningQR) {
                LabelScanner(title: L10n.tr("exp.qr.title"), hint: L10n.tr("exp.qr.hint")) { code in
                    Task { await read([code]) }
                }
            }
            // A photographed receipt is searched for its QR, so one photo does both.
            .onChange(of: receipt) { _, picture in
                guard let picture, fromReceipt == nil, canReadReceipts else { return }
                Task {
                    let codes = await ReceiptQR.payloadsAsync(in: picture)
                    if !codes.isEmpty { await read(codes, quietIfNone: true) }
                }
            }
            .task {
                if let reader = api.reader, canReadReceipts { reclaimsTax = await reader.reclaimsTax() }
                await loadMonthSpend()
                #if DEBUG
                // `-KhaytReceipt <QR text>` on the launch line, for screenshots.
                if let code = UserDefaults.standard.string(forKey: "KhaytReceipt") { await read([code]) }
                #endif
            }
        }
    }

    // MARK: - This month (Simple)

    /// SIMPLE_MAP `expenses` is reduced: "a short list: add an expense, this
    /// month's total". The phone only adds, so Simple gets the total under the
    /// sheet; Professional's budgets and vendors live on the Mac.
    private func loadMonthSpend() async {
        guard api.shopMode.isReduced("expenses"), api.holdsBook, let reader = api.reader,
              let store = try? await reader.wholeBook() else { monthSpend = nil; return }
        let reclaims = await reader.reclaimsTax()
        monthCurrency = await api.shopCurrency()
        monthSpend = MonthSpend.total(in: store, reclaimsTax: reclaims)
    }

    private func monthLine(_ t: MonthSpend.Total) -> some View {
        Text(L10n.format("simple.expenses.month", Money.text(t.amount, monthCurrency),
                         L10n.count("simple.expenses.count", t.count)))
            .font(.khayt(14, .semibold, relativeTo: .subheadline).monospacedDigit())
            .foregroundStyle(KhaytDesign.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 4)
    }

    // MARK: - A receipt date that is not a real day (frames 345:1037, 345:1059)

    private var receiptDateCard: some View {
        let missing = pickedDay == nil
        return VStack(alignment: .leading, spacing: 6) {
            Text(L10n.tr("exp.date.label"))
                .font(.khayt(12, .semibold, relativeTo: .caption))
                .foregroundStyle(missing ? KhaytDesign.late : KhaytDesign.textDim)
            if missing {
                Text(L10n.tr(fromReceipt.flatMap { BookWriter.dayProblem($0.draft.date) } == .future
                             ? "exp.date.future" : "exp.date.not_real"))
                    .font(.khayt(14, .medium, relativeTo: .subheadline))
                    .foregroundStyle(KhaytDesign.late)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button { choosingDay = true } label: {
                // The day as the receipt line writes one (yyyy-MM-dd, Gregorian).
                Text(pickedDay.map { Self.isolated(BookWriter.localDay($0)) } ?? L10n.tr("exp.date.choose"))
                    .font(.khayt(15, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.brand)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(KhaytDesign.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(missing ? KhaytDesign.late.opacity(0.06) : .clear, in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        .card()
        .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(missing ? KhaytDesign.late : .clear, lineWidth: 1.5))
        .accessibilityElement(children: .combine)
    }

    // MARK: - The receipt's QR

    @ViewBuilder
    private var receiptQRCard: some View {
        if let draft = fromReceipt {
            VStack(alignment: .leading, spacing: 6) {
                Text(Self.isolated(draft.supplier?.name ?? draft.sellerName))
                    .font(.khayt(15.5, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.ink)
                Text(L10n.format("exp.qr.vat_number", Self.isolated(draft.vatNumber)) + " · " + Self.isolated(draft.draft.date))
                    .font(.khayt(13, relativeTo: .footnote).monospacedDigit())
                    .foregroundStyle(KhaytDesign.note)
                Text(L10n.tr(draft.supplier != nil ? "exp.qr.supplier" : "exp.qr.new_supplier"))
                    .font(.khayt(13, relativeTo: .footnote))
                    .foregroundStyle(KhaytDesign.note)
                if draft.supplier == nil, let seller = draft.newSupplier {
                    Button { Task { await addSupplier(seller) } } label: {
                        Label(L10n.tr("exp.qr.add_supplier"), systemImage: "person.crop.circle.badge.plus")
                            .font(.khayt(14, .semibold, relativeTo: .subheadline))
                            .foregroundStyle(KhaytDesign.brand)
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .disabled(addingSupplier)
                }
                V2Note(text: L10n.tr("exp.qr.filled"))
                if receipt != nil { V2Note(text: L10n.tr("exp.qr.photo_stays"), tone: KhaytDesign.attention) }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Button { scanningQR = true } label: {
                    Label(L10n.tr("exp.qr.scan"), systemImage: "qrcode.viewfinder")
                        .font(.khayt(15.5, .semibold, relativeTo: .body))
                        .foregroundStyle(KhaytDesign.brand)
                        .frame(maxWidth: .infinity, minHeight: 52)
                        .background(KhaytDesign.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.brand, lineWidth: 1))
                }
                .buttonStyle(.plain)
                V2Note(text: receiptSays ?? L10n.tr("exp.qr.why"),
                       tone: receiptSays == nil ? KhaytDesign.note : KhaytDesign.attention)
            }
        }
    }

    /// Read every code found; the first that is a receipt not already filed
    /// fills the form. A receipt already in the books is said, never offered:
    /// the same receipt filed twice is the same money counted twice.
    private func read(_ codes: [String], quietIfNone: Bool = false) async {
        guard let reader = api.reader else { return }
        var reason: String?
        var duplicate = false
        for code in codes {
            switch try? await reader.readReceipt(code) {
            case .draft(let d)?:
                if d.duplicateOf != nil { duplicate = true; continue }
                readCode = code
                apply(d)
                return
            case .refused(let why)?:
                reason = reason ?? why
            case nil:
                reason = reason ?? "not_base64"
            }
        }
        if duplicate {
            receiptSays = L10n.tr("exp.qr.duplicate")
        } else if !quietIfNone {
            receiptSays = L10n.tr("exp.qr.reason.\(reason ?? "not_base64")")
        }
    }

    /// A manager's supplier sent and never answered (#2975 second read): it
    /// may already be on the Mac, so only the same one goes again, unless the
    /// person discards it once they see it there.
    @ViewBuilder private var supplierDiscard: some View {
        if !api.mayWriteBook, api.pendingRoute(form: "supplier") != nil {
            Button(L10n.tr("route.discard")) {
                api.discardPendingRoute(form: "supplier")
                error = nil
            }
            .font(.khayt(14, .semibold, relativeTo: .subheadline))
            .foregroundStyle(KhaytDesign.brand)
            .tapTarget()
        }
    }

    /// The seller becomes a supplier, in the book, and the code is read again
    /// so the card names it as the book now does. The form keeps what the
    /// person has already changed: only the card is redrawn.
    private func addSupplier(_ seller: KhaytEngine.ReceiptDraft.NewSupplier) async {
        guard !addingSupplier else { return }
        addingSupplier = true
        defer { addingSupplier = false }
        do {
            try await api.addSupplier(name: seller.name, vatNumber: seller.vatNumber)
        } catch {
            self.error = error.localizedDescription
            return
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        if let code = readCode, let reader = api.reader,
           case .draft(let d)? = try? await reader.readReceipt(code) {
            fromReceipt = d
        }
    }

    private func apply(_ d: KhaytEngine.ReceiptDraft) {
        fromReceipt = d
        pickedDay = nil
        receiptSays = nil
        amount = Self.halala(d.draft.amount)
        vatAmount = Self.halala(d.draft.vatAmount)
        note = L10n.format("exp.qr.note", d.supplier?.name ?? d.sellerName, d.vatNumber)
        // Filled in, not filed: the category is the person's to choose.
        category = ""
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    /// To the halala, in Western digits — a QR may write six decimals.
    static func halala(_ x: Double) -> String {
        String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), (x * 100).rounded() / 100)
    }

    /// A seller's name or a number in its own direction, so an Arabic name in
    /// an English sheet (or the other way round) does not reorder what is beside it.
    static func isolated(_ s: String) -> String { "\u{2068}" + s + "\u{2069}" }

    @ViewBuilder
    private var receiptCard: some View {
        if let receipt {
            VStack(spacing: 0) {
                Image(uiImage: receipt)
                    .resizable()
                    .scaledToFit()
                    .frame(maxHeight: 220)
                    .frame(maxWidth: .infinity)
                    .padding(12)
                Button(role: .destructive) { self.receipt = nil } label: {
                    Text(L10n.tr("exp.retake"))
                        .font(.khayt(14.5, .medium, relativeTo: .subheadline))
                        .foregroundStyle(KhaytDesign.late)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .overlay(alignment: .top) { Rectangle().fill(KhaytDesign.hairline).frame(height: 1) }
                }
                .buttonStyle(.plain)
            }
            .card()
        } else if UIImagePickerController.isSourceTypeAvailable(.camera) {
            Button { showCamera = true } label: {
                Label(L10n.tr("exp.photograph"), systemImage: "camera")
                    .font(.khayt(15.5, .semibold, relativeTo: .body))
                    .foregroundStyle(KhaytDesign.brand)
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .background(KhaytDesign.brand.opacity(0.12), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: KhaytDesign.radiusControl).strokeBorder(KhaytDesign.brand, lineWidth: 1))
            }
            .buttonStyle(.plain)
        } else {
            // The simulator, and any device without a camera. An expense with
            // no receipt is still worth recording.
            V2Note(text: L10n.tr("exp.no_camera"))
        }
    }

    private func save() async {
        // One save at a time: two taps before the first Task ran both saved.
        guard !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }

        // Downscaled and re-encoded before sending. A modern phone photo is
        // several megabytes of detail nobody needs to read a total off a till
        // slip, and every one of those bytes crosses the shop's Wi-Fi and then
        // sits on the desktop's disk forever.
        var base64: String?
        if let receipt {
            sentReceipt = Self.upload(receipt, kept: sentReceipt)
            base64 = sentReceipt?.jpeg.base64EncodedString()
        }

        var payload = ExpenseDraft(
            amount: PhoneCalculator.number(amount),
            category: category,
            note: note.trimmingCharacters(in: .whitespaces),
            receiptBase64: base64
        )
        if let d = fromReceipt {
            payload.vatAmount = reclaimsTax ? PhoneCalculator.number(vatAmount) : 0
            // A date that is not a real day is replaced only by the one the
            // person picked, never by today (`BookWriter.expenseDay`).
            payload.date = needsDay ? pickedDay.map { BookWriter.localDay($0) } : d.draft.date
            payload.receiptRef = d.draft.receiptRef
        }
        do {
            try await api.addExpense(payload, form: form)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Longest edge capped, JPEG quality traded for size. Kept `static` and pure
    /// so the sizing rule is testable without a view.
    /// The photo and its bytes as sent.
    struct SentReceipt {
        let photo: UIImage
        let jpeg: Data
    }

    /// The bytes to send for `photo`: the ones already sent for this very
    /// photo, or a fresh encoding for a new one (retaken or removed and
    /// taken again). The photo is held, not its address, so a new photo
    /// at an old one's address is never taken for it.
    static func upload(_ photo: UIImage, kept: SentReceipt?) -> SentReceipt? {
        if let kept, kept.photo === photo { return kept }
        return jpegForUpload(photo).map { SentReceipt(photo: photo, jpeg: $0) }
    }

    static func jpegForUpload(_ image: UIImage, maxEdge: CGFloat = 2000, quality: CGFloat = 0.7) -> Data? {
        let longest = max(image.size.width, image.size.height)
        guard longest > maxEdge else { return image.jpegData(compressionQuality: quality) }
        let scale = maxEdge / longest
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let renderer = UIGraphicsImageRenderer(size: size)
        let shrunk = renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return shrunk.jpegData(compressionQuality: quality)
    }
}

/// Picks a receipt's real date: up to today, and only what is confirmed with
/// "Use this date" is kept, so nothing is chosen by just opening it.
struct ReceiptDayChooser: View {
    let start: Date?
    let chosen: (Date) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var day = Date()

    var body: some View {
        NavigationStack {
            DatePicker(L10n.tr("exp.date.label"), selection: $day, in: ...Date(), displayedComponents: .date)
                .environment(\.calendar, Calendar(identifier: .gregorian))
                .datePickerStyle(.graphical)
                .padding(16)
                .navigationTitle(L10n.tr("exp.date.label"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.cancel")) { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr("exp.date.use")) { chosen(day); dismiss() }
                    }
                }
                .onAppear { if let start { day = start } }
        }
    }
}

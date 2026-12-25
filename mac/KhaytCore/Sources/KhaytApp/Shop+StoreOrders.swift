import Foundation
import KhaytCore

/// Store orders as real jobs, and the linked reprint after a QC failure.
///
/// Both are shared rules this app only carries: `lib/store-order-job.js`
/// matches a Salla, Zid or cloud-queue line to a catalogue product (SKU, then
/// exact name, else unmatched — never a guess) and builds its parts;
/// `lib/reprint.js` makes the linked reprint the desktop makes. Here is only
/// the write and the screen.
@MainActor
extension Shop {

    /// The shop picked the product for a store line nothing matched.
    ///
    /// The product's parts are added for every piece the line asked for, so
    /// the job now reserves their filament like any open job, and the "Not
    /// matched to a product" note for the line goes. Through `writeToOneOrder`,
    /// so it takes the same lock, the same swap and the same undo as any edit.
    func assignStoreLine(_ id: Order.ID, index: Int, productId: String) async {
        await writeToOneOrder(id, named: words.callIt("store.pick_title"), as: .person("orders", "edit")) { order, engine, root in
            guard let product = Self.rows(root, "products").first(where: { Self.recordId($0) == productId }) else {
                throw MoveRefused(sentence: self.words.callIt("mac.move_gone"))
            }
            let book: JSONValue = .object([
                "settings": .object(Self.settings(root)),
                "inventory": .array(Self.rows(root, "inventory")),
                "consumables": .array(Self.rows(root, "consumables")),
            ])
            let placed = try await engine.storeOrderAssign(order: order, index: index, product: product, book: book)
            // Nothing to do — the line was placed already (another Mac, a
            // second click). The record is written back as it was.
            return OneOrderEdit(order: placed == .null ? order : placed)
        }
    }

    /// Whether a QC failure here offers Scrap or a linked reprint, as the
    /// desktop does with `settings.qc.enabled` on. Off, a failed job goes back
    /// to Pending, as it always has.
    var qcReprintFlow: Bool {
        guard case .object(let qc)? = settingsDict["qc"], case .bool(let on)? = qc["enabled"] else { return false }
        return on
    }

    /// What the shop chose after a QC failure, with QC switched on
    /// (`QcFailureBook.Next`: `.scrap`, or `.reprint(cost:)`).
    typealias QcNext = QcFailureBook.Next

    /// The failed job, scrapped, and — for a reprint — the linked new job, in
    /// the SAME write as the failure itself (`QcFailureBook.applyNext`, in
    /// KhaytCore). This app mints the tokens and the part id base.
    ///
    /// Returns the new job's id, if one was made, or the parts a billable one has no cost for,
    /// or the currency it has no rate for.
    static func applyQcNext(_ next: QcNext, failedId: String, root: inout [String: JSONValue],
                            engine: KhaytEngine, now: Date) async throws -> (reprintId: String?, uncosted: [String], noRate: String?) {
        try await QcFailureBook.applyNext(next, failedId: failedId, root: &root, engine: engine, now: now,
                                          tokens: (tracking: randomBytes(16), quoteApproval: randomBytes(16)),
                                          partIdBase: uid("PRT"))
    }

    /// The `qc_failed` webhook the desktop's QC sheet fires, now this app's
    /// too — `lib/webhook-bus.js statusPayload` holds its keys. `newStatus:
    /// "qc"`: the status the job failed IN. It fires after the write, and with
    /// QC off the job is Pending by then; the desk and a phone's Fail QC both
    /// report "qc" (#3460, L4).
    func qcFailedDeliveries(_ order: JSONValue) async -> [KhaytEngine.WebhookDelivery] {
        guard let engine else { return [] }
        let settings = settingsDict
        return (try? await engine.webhookDeliveries(
            order: order,
            effects: [WebhookEffect(kind: "webhook", event: "qc_failed", newStatus: "qc")],
            settings: DevConnectors.withDev(settings),
            shopName: Self.plainString(settings["bizEn"]) ?? Self.plainString(settings["bizAr"]) ?? "Khayt",
            clientName: "", 
            currency: PortalPaymentQuestion.jobCurrency(order, settings: settings, clients: clientRows),
            at: ISO8601DateFormatter().string(from: Date()),
            nowMs: Date().timeIntervalSince1970 * 1000)) ?? []
    }

    /// Put the person on another job — a reprint's original, or its reprint.
    func goToJob(_ id: Order.ID) { openJobPage(id) }
}

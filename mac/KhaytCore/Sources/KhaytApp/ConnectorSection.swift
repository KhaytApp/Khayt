import SwiftUI
import KhaytCore

/// A job's or a customer's connectors: their buttons, and the fields they
/// add, with what is in them. Draws nothing when no connector is installed
/// (or while connectors are switched off, `ConnectorsSwitch`).
struct ConnectorSection: View {
    let shop: Shop
    /// "order" for a job, "customer" for a customer.
    let attach: String
    let recordId: String
    /// A job's customer, when the press is on a job.
    var jobId: String? { attach == "order" ? recordId : nil }

    @State private var buttons: [ConnectorButton] = []
    @State private var fields: [ConnectorFieldRow] = []
    @State private var typed: [String: String] = [:]
    @State private var busy: String?
    @State private var said: (ok: Bool, text: String)?
    /// A press waiting for this Mac's first-send yes (v1.1, Figma 283:221 B).
    @State private var asking: Asking?

    struct Asking: Identifiable {
        let id = UUID()
        let entry: JSONValue
        let button: ConnectorButton
    }

    private var collection: String { attach == "order" ? "printLog" : "clients" }

    var body: some View {
        Group {
            if !buttons.isEmpty || !fields.isEmpty {
                DetailSection(shop.words.callIt("plg.title")) {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(fields) { row in
                            HStack(spacing: 8) {
                                Text(row.label).foregroundStyle(.secondary)
                                Spacer()
                                if row.editable && shop.canWrite {
                                    TextField(row.label, text: binding(row))
                                        .textFieldStyle(.roundedBorder)
                                        .frame(maxWidth: 220)
                                        .onSubmit { Task { await save(row) } }
                                } else {
                                    Text(row.value).textSelection(.enabled)
                                }
                            }
                        }
                        if !buttons.isEmpty {
                            HStack(spacing: 8) {
                                ForEach(buttons) { button in
                                    Button(button.label) { Task { await press(button) } }
                                        .disabled(busy != nil || !shop.canWrite || button.blockedWhy != nil)
                                        .help(button.blockedWhy ?? "")
                                }
                                if busy != nil { ProgressView().controlSize(.small) }
                            }
                            // Said beside the button, not only on hover: the
                            // shop has to know why it cannot press it.
                            if let why = buttons.compactMap(\.blockedWhy).first {
                                Text(why).font(TypeScale.body()).foregroundStyle(.secondary)
                            }
                        }
                        if let said, !said.text.isEmpty {
                            Text(said.text).font(TypeScale.body())
                                .foregroundStyle(said.ok ? Khayt.done : Khayt.late)
                        }
                    }
                }
            }
        }
        .task(id: recordId) { await reload() }
        .shopSheet(item: $asking) { ask in
            ConnectorFirstSendSheet(shop: shop, entry: ask.entry, name: Shop.connectorName(ask.entry, words: shop.words),
                                    send: { await send(ask.button) })
        }
    }

    private func binding(_ row: ConnectorFieldRow) -> Binding<String> {
        Binding(get: { typed[row.id] ?? row.value }, set: { typed[row.id] = $0 })
    }

    private func reload() async {
        buttons = await shop.connectorButtons(placement: attach, jobId: jobId)
        let plugins = await shop.connectorValues(collection: collection, id: recordId)
        fields = await shop.connectorFields(attach: attach, plugins: plugins)
        typed = [:]
    }

    private func save(_ row: ConnectorFieldRow) async {
        guard let value = typed[row.id], value != row.value else { return }
        let ok = await shop.saveConnectorFields(entryId: row.entryId, attach: attach, recordId: recordId,
                                                values: [row.key: value])
        said = ok ? nil : (false, shop.settingsProblem ?? shop.moveProblem ?? "")
        await reload()
    }

    private func press(_ button: ConnectorButton) async {
        // This Mac has not said yes to what this connector sends: ask first,
        // and send only after it does (v1.1, gap 3).
        if let entry = await shop.connectorNeedingConfirmation(button.entryId) {
            asking = Asking(entry: entry, button: button)
            return
        }
        await send(button)
    }

    private func send(_ button: ConnectorButton) async {
        busy = button.id
        defer { busy = nil }
        let answer = await shop.pressConnector(button, jobId: jobId, clientId: attach == "customer" ? recordId : nil)
        said = (answer.ok, answer.message)
        await reload()
    }
}

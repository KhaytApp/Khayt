import SwiftUI
import KhaytCore

/// Settings ▸ Khayt Cloud: "Your shop's data" and "Delete this shop" (Figma page 45, node 360:235,
/// signed off Dec 9: A nothing pending, C a deletion waits for the owner, D for a member).
///
/// The state is the cloud's (`GET /v1/account/delete-shop`), asked when the pane appears and after
/// every action: a deletion requested or cancelled elsewhere (the web, the emailed link) is what the
/// pane shows, never a remembered guess.
struct CloudDeletionSettings: View {
    @Bindable var shop: Shop
    @State private var status: CloudShopDeletion.Status?
    @State private var working = false
    @State private var note: String?
    @State private var problem: String?
    @State private var deleting = false
    /// Snapshots only: the status to draw instead of asking the cloud (the sample book has no sign-in).
    var preset: CloudShopDeletion.Status?

    init(shop: Shop, preset: CloudShopDeletion.Status? = nil) {
        self.shop = shop
        self.preset = preset
        _status = State(initialValue: preset)
    }

    var body: some View {
        let w = shop.words
        Section(w.callIt("mac.cdel_data_head")) {
            if let s = status, s.pending {
                // C / D: a deletion waits. The date is the GET's (it may move later while buyers are told).
                Label(w.callIt("mac.cdel_pending", ["date": .string(s.deletesOn.map(shop.deletionDay) ?? (s.deleteAfter ?? ""))]),
                      systemImage: "clock.badge.exclamationmark")
                    .foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
                if s.canCancel && shop.cloudIsOwner {
                    Button(w.callIt("mac.cdel_cancel")) { Task { await cancel() } }
                        .disabled(working)
                } else {
                    Text(w.callIt("mac.cdel_owner_cancels")).font(TypeScale.caption()).foregroundStyle(.secondary)
                }
            }
            Text(w.callIt(shop.cloudIsOwner ? "mac.cdel_export_note" : "mac.cdel_export_member"))
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button(w.callIt("mac.cdel_download")) { Task { await download() } }
                .disabled(working)
            if let note {
                Label(note, systemImage: "checkmark.circle").font(TypeScale.caption())
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle").font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        // On this Section, which is always drawn: hung on an EmptyView the task
        // never ran (#2835), so the status never loaded and the sheet never opened.
        .task { await refresh() }
        .shopSheet(isPresented: $deleting) {
            DeleteShopSheet(shop: shop) { requested in
                note = requested.deletesOn.map { w.callIt("mac.cdel_requested", ["date": .string(shop.deletionDay($0))]) }
                Task { await refresh() }
            }
        }
        // A: only the owner deletes, and not while a deletion already waits.
        if shop.cloudIsOwner, status?.pending != true {
            Section(w.callIt("mac.cdel_delete_head")) {
                Text(w.callIt("mac.cdel_delete_intro"))
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(role: .destructive) { deleting = true } label: { Text(w.callIt("mac.cdel_delete_button") + "\u{2026}") }
                    .disabled(working)
            }
        }
    }

    private func refresh() async {
        guard preset == nil else { return }
        status = await shop.cloudDeletionStatus()
        // Contract rule 2: the pane's GET is a date this Mac remembers too.
        if let status { shop.noteDeletionStatus(status) }
    }

    private func download() async {
        working = true; problem = nil; note = nil
        problem = await shop.exportCloudData()
        working = false
    }

    private func cancel() async {
        working = true; problem = nil; note = nil
        if let why = await shop.cancelCloudDeletion() { problem = why } else { note = shop.words.callIt("mac.cdel_cancelled") }
        await refresh()
        working = false
    }
}

/// B: the delete sheet. Password and the shop's name typed twice; the destructive button is off until
/// both names match each other and the password isn't empty (as the desktop's). A refusal is said in
/// place, in the cloud's own reason; a wrong password is never "sign in again".
struct DeleteShopSheet: View {
    @Bindable var shop: Shop
    let done: (CloudShopDeletion.Requested) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var again = ""
    @State private var password = ""
    @State private var sending = false
    @State private var problem: String?

    static func ready(name: String, again: String, password: String) -> Bool {
        let a = name.trimmingCharacters(in: .whitespaces)
        return !a.isEmpty && a == again.trimmingCharacters(in: .whitespaces) && !password.isEmpty
    }

    var body: some View {
        let w = shop.words
        VStack(alignment: .leading, spacing: 12) {
            Text(w.callIt("mac.cdel_delete_button")).font(TypeScale.title())
            Text(w.callIt("mac.cdel_delete_intro"))
                .font(TypeScale.body()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Form {
                TextField(w.callIt("mac.cdel_shop_name"), text: $name)
                TextField(w.callIt("mac.cdel_name_again"), text: $again)
                SecureField(w.callIt("mac.cdel_password"), text: $password)
            }
            .formStyle(.grouped)
            if let problem {
                Text(problem).font(TypeScale.body()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(w.callIt("common.cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(role: .destructive) { Task { await send() } } label: { Text(w.callIt("mac.cdel_delete_button")) }
                    .disabled(sending || !Self.ready(name: name, again: again, password: password))
            }
        }
        .padding(20)
        .frame(width: 460)
    }

    private func send() async {
        sending = true; problem = nil
        let r = await shop.requestCloudDeletion(password: password,
                                                shopName: name.trimmingCharacters(in: .whitespaces),
                                                confirmShopName: again.trimmingCharacters(in: .whitespaces))
        sending = false
        switch r {
        case .success(let requested):
            password = ""
            done(requested)
            dismiss()
        case .failure(let refused):
            problem = refused.message
        }
    }
}

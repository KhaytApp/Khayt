import SwiftUI
import KhaytCore

/// Settings › Khayt Cloud › Cameras away from the shop: "Use this Mac for cameras"
/// (Figma 386:151 A–F; approved by Dev Hub for Turki, Dec 20). Shown for a
/// connected, unlocked shop whose role may hold the place (`CloudCameraUploader.ready`).
/// The switch is the owner's; on anyone else's Mac it is shown dimmed (D).
struct CloudCameraSettings: View {
    @Bindable var shop: Shop

    private var uploader: CloudCameraUploader { shop.cloudCameras }

    var body: some View {
        if let ready = CloudCameraUploader.ready(shop) {
            let owner = CameraUpload.mayChange(role: ready.role)
            Section(shop.words.callIt("mac.cam_up_title")) {
                CloudCameraRow(words: shop.words, owner: owner, on: uploader.isOn(shop),
                               known: uploader.holder != nil, busy: uploader.changing,
                               caption: Self.caption(shop.words, owner: owner, on: uploader.isOn(shop),
                                                     holder: uploader.holder),
                               sending: Self.names(uploader.sending, shop: shop), problem: uploader.problem,
                               set: { want in Task { await uploader.setUsed(want, shop: shop) } })
            }
            .task { await uploader.readHolder(shop) }
        }
    }

    /// The line under the switch, for who is looking and who holds the place.
    static func caption(_ words: Words, owner: Bool, on: Bool, holder: CameraUpload.Holder?) -> String {
        guard owner else { return words.callIt(on ? "mac.cam_up_member_on" : "mac.cam_up_member_off") }
        switch holder {
        case .thisComputer?: return words.callIt("mac.cam_up_this")
        case .another(_, let since)?: return words.callIt("mac.cam_up_another", ["since": .string(when(since, words))])
        case .nobody?: return words.callIt(on ? "mac.cam_up_nobody_auto" : "mac.cam_up_nobody")
        case nil: return words.callIt("mac.cam_up_nobody")
        }
    }

    static func names(_ ids: [String], shop: Shop) -> [String] {
        ids.map { id in shop.machines.first(where: { $0.id == id })?.name ?? id }
    }

    /// In the book's calendar and the shop's language (`words.say`).
    static func when(_ stamp: String?, _ words: Words) -> String {
        guard let stamp, let d = CameraUpload.date(stamp) else { return "—" }
        return words.say(d, Date.FormatStyle(date: .abbreviated, time: .shortened))
    }
}

/// The row itself, from plain values, so the review pass can draw each state.
struct CloudCameraRow: View {
    let words: Words
    let owner: Bool
    let on: Bool
    /// Whether Khayt Cloud has said who holds the place yet.
    let known: Bool
    let busy: Bool
    let caption: String
    let sending: [String]
    let problem: String?
    let set: (Bool) -> Void
    /// A photograph: the offscreen renderer draws a native switch as a yellow placeholder.
    var flat = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if flat {
                    DrawnSwitch(isOn: on).opacity(owner ? 1 : 0.45)
                    Text(words.callIt("mac.cam_up_switch")).foregroundStyle(owner ? .primary : .secondary)
                } else {
                    Toggle(words.callIt("mac.cam_up_switch"), isOn: Binding(get: { on }, set: set))
                        .toggleStyle(.switch)
                        .disabled(!owner || busy || !known)
                }
                Spacer(minLength: 0)
            }
            Text(caption)
                .font(TypeScale.caption()).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if !sending.isEmpty {
                Text(words.callIt("mac.cam_up_sending", ["machines": .string(sending.joined(separator: ", "))]))
                    .font(TypeScale.caption())
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem {
                Text(words.callIt(problem))
                    .font(TypeScale.caption()).foregroundStyle(Khayt.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

import SwiftUI
import UIKit

/// "Pair again": the Mac proved it no longer knows this phone, or the person
/// moved it to an address that could not prove it is their Mac. It pairs by
/// number; only an older Mac without the number route is asked for a PIN,
/// typed here (never one the phone kept), sent to pair, and let go once the
/// phone is enrolled.
struct PairAgainSheet: View {
    @EnvironmentObject private var api: KhaytAPIClient
    @EnvironmentObject private var settings: ConnectionSettings
    @EnvironmentObject private var health: ConnectionHealth
    @Environment(\.dismiss) private var dismiss

    @State private var pin = ""
    @State private var busy = false
    @State private var problem: String?

    private var ready: Bool { pin.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 && !busy }

    /// The Mac here answered that it has no number route (an older desktop).
    @State private var noNumberRoute = false

    var body: some View {
        // The number first, always: it sends nothing secret, so it is safe at
        // an address that has not proved it is the Mac (a move nobody proved).
        // The PIN form only for a Mac with no number route, in a pairing never
        // told it pairs by number (item 48 option B), and never for a phone
        // with a device key: typing a PIN would let that key go (#3149).
        if Self.asksForPin(pairsByNumberOnly: settings.pairsByNumberOnly, noNumberRoute: noNumberRoute) {
            pinForm
        } else {
            PairingView(onDone: { dismiss() },
                        onNoNumberRoute: Self.mayFallBackToPin(hasDeviceKey: settings.device != nil)
                            ? { await offerThePin() } : nil)
        }
    }

    /// The PIN form only once the Mac here said it has no number route, and
    /// never in a pairing that was told it pairs by number.
    static func asksForPin(pairsByNumberOnly: Bool, noNumberRoute: Bool) -> Bool {
        !pairsByNumberOnly && noNumberRoute
    }

    /// "No such route" is unsigned: anything on the Wi-Fi can say it to ask
    /// for the PIN. So a phone that pinned the Mac's key before the move
    /// offers the PIN form only where that key is proved (#3149 Fable, 3).
    /// With no key pinned (an older desktop never gave one) it stays the
    /// accepted limit the Jan 4 2027 follow-up removes.
    private func offerThePin() async -> Bool {
        let key = settings.macIdentityKey
        if !key.isEmpty, !(await api.proves(host: settings.host, port: settings.port, key: key)) { return false }
        noNumberRoute = true
        return true
    }

    /// A phone with a device key never falls back to the PIN: setting a PIN
    /// lets the key go (`ConnectionSettings.pin`).
    static func mayFallBackToPin(hasDeviceKey: Bool) -> Bool { !hasDeviceKey }

    private var pinForm: some View {
        NavigationStack {
            Form {
                Section(footer: Text(L10n.tr("pair.again.body"))) {
                    Text(settings.shopLabel.isEmpty ? settings.displayURL : "\(settings.shopLabel) · \(settings.displayURL)")
                        .font(.khayt(13, relativeTo: .footnote))
                        .foregroundStyle(KhaytDesign.note)
                    SecureField(L10n.tr("pair.pin.title"), text: $pin)
                        .pinEntry()
                }
                Section(footer: Text(L10n.tr("pair.phone_name.foot"))) {
                    TextField(L10n.tr("pair.phone_name"), text: $settings.phoneName)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                }
                if let problem {
                    Section { Text(problem).font(.khayt(13, relativeTo: .footnote)).foregroundStyle(KhaytDesign.danger) }
                }
                Section {
                    Button {
                        Task { await pairAgain() }
                    } label: {
                        if busy {
                            ProgressView().frame(maxWidth: .infinity)
                        } else {
                            Text(L10n.tr("pair.again.button")).frame(maxWidth: .infinity)
                        }
                    }
                    .disabled(!ready)
                }
            }
            .khaytForm()
            .navigationTitle(L10n.tr("pair.again.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.cancel")) { dismiss() }
                }
            }
        }
    }

    private func pairAgain() async {
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let result = try await api.pairAgain(pin: pin, name: settings.nameToSend)
            // `.retired` marks the Mac, and the sheet turns to the number.
            if result == .retired { settings.pin = ""; pin = ""; CompanionHaptics.warning(); return }
            if result == .closed || result == .locked {
                problem = L10n.tr(result == .closed ? "pair.window_closed" : "pair.window_locked")
                CompanionHaptics.warning()
                return
            }
            CompanionHaptics.success()
            await health.refresh()
            dismiss()
        } catch KhaytAPIError.unauthorized {
            problem = L10n.tr("pair.pin.wrong")
            CompanionHaptics.warning()
        } catch {
            problem = error.localizedDescription
            CompanionHaptics.warning()
        }
    }
}

extension View {
    /// An owner PIN field. The Mac takes any PIN of 8 characters or more,
    /// letters included, so the keyboard is the full one — never corrected,
    /// never capitalised, and kept a secure entry by its `SecureField`.
    func pinEntry() -> some View {
        self
            .keyboardType(.asciiCapable)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .textContentType(.password)
    }
}

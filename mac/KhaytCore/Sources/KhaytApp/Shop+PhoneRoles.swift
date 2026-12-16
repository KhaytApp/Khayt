import Foundation
import KhaytCore

/// A paired phone's role, and approving a phone that asked to pair by code
/// (phone pairing design, decided Nov 22 2026: D-P1 to D-P7).
///
/// ── WHO MAY GIVE WHICH ROLE ───────────────────────────────────────────────
///
/// The shared rule decides (`lib/device-roles.js grantable`): the owner may
/// give any role, a manager up to manager, anyone else none (D-P3). The
/// person is whoever is at this Mac: with the staff lock off, the owner, as
/// everywhere; with it on, whoever is signed in, and nobody when nobody is.
/// That is about the PERSON approving. The phone's own role is a grant to
/// that device and holds whether the lock is on or off (D-P5).
///
/// APPROVING a phone is open to whoever the rule lets grant a role: an owner
/// or a manager, within what they may grant. OPENING the Pair a phone window
/// is the same people's (`mayOpenPairing`; Turki, Nov 22). CHANGING a paired
/// phone's role is the owner's alone (`security`/`edit`): a manager must not
/// be able to lift their own phone, or lower the owner's.
///
/// Both gates are asked in the writes. The screens that call these follow
/// their Figma frames; nothing here draws.
extension Shop {

    /// The role of whoever is at this Mac, for `grantable`: the owner with
    /// the lock not in force, the signed-in person's with it, nil when the
    /// lock is in force and nobody is signed in.
    var phoneApproverRole: String? {
        guard lockInForce else { return "owner" }
        guard let op = signedIn else { return nil }
        return lockRole(op.id)
    }

    /// The roles this person may give a phone, most powerful first; empty
    /// when they may give none.
    func phoneRolesGrantable() async -> [String] {
        guard let engine, let approver = phoneApproverRole else { return [] }
        return (try? await engine.deviceRolesGrantable(by: approver)) ?? []
    }

    /// What the approve sheet starts on: the rule's default (Operator, D-P2)
    /// when this person may give it, else the least they may give.
    func phoneDefaultRole() async -> String? {
        let may = await phoneRolesGrantable()
        guard !may.isEmpty, let engine else { return nil }
        let preferred = (try? await engine.deviceDefaultRole()) ?? "operator"
        return may.contains(preferred) ? preferred : may.last
    }

    /// The role a listed phone holds, as the rule reads its record: a phone
    /// paired with the owner PIN before roles is the owner (D-P1).
    func phoneRole(_ phone: LanDevices.Listed) async -> String {
        guard let engine else { return "viewer" }
        let record = KhaytEngine.deviceRecord(kind: phone.kind, role: phone.role, rolesVersion: phone.rolesVersion)
        return (try? await engine.deviceRole(record)) ?? "viewer"
    }

    /// The roles whoever is here may set on THIS paired phone, from the shared
    /// rule (`settableRoles`): none for anyone but the owner, and only Owner
    /// on a phone paired with the PIN. The picker lists these and no others.
    func phoneRolesSettable(on phone: LanDevices.Listed) async -> [String] {
        guard lockAllows("security", "edit"), let engine, let approver = phoneApproverRole else { return [] }
        let record = KhaytEngine.deviceRecord(kind: phone.kind, role: phone.role, rolesVersion: phone.rolesVersion)
        let settable = (try? await engine.deviceRolesSettable(on: record, by: approver)) ?? []
        let grantable = await phoneRolesGrantable()
        return settable.filter(grantable.contains)
    }

    /// May whoever is here remove THIS paired phone? Whoever may change
    /// settings may remove any phone, as before. While pairing by code is on,
    /// a manager may too (page 26, frame 6), but only a phone a manager could
    /// have paired: one paired by code, holding a role the rule lets them give
    /// (Manager or below). Never the owner's phone and never one paired with
    /// the PIN: a manager who could remove the owner's phone, or remove a
    /// phone the owner demoted and pair it again as Manager, would undo what
    /// only the owner may decide (security review).
    func mayRemovePhone(_ phone: LanDevices.Listed) async -> Bool {
        guard phone.kind == nil else { return false }
        if lockAllows("settings", "edit") { return true }
        guard PhonePairingUI.on, mayOpenPairing, phone.codePaired else { return false }
        return await phoneRolesGrantable().contains(await phoneRole(phone))
    }

    /// Remove a paired phone, asked of the record as the store holds it now.
    /// False, and said, when this person may not remove that phone.
    @discardableResult
    func removePhone(_ id: String) async -> Bool {
        guard let phone = lanDeviceStore.list().first(where: { $0.id == id && $0.kind == nil }) else { return false }
        // lock: `mayRemovePhone(_:)` above (lockAllows, or a manager within what they may give); refused and said otherwise.
        guard await mayRemovePhone(phone) else {
            moveProblem = words.callIt(needsSignIn ? "mac.lock_sign_in_first" : "mac.lock_not_allowed")
            return false
        }
        lanDeviceStore.remove(id)
        refreshPairedPhones()
        return true
    }

    /// The code path and the PIN path share one Pair a phone window: when
    /// either ends, both do, and the list is read again. Called on every
    /// close of either (their `closes` counters), not on a change of the
    /// ending's value: two phones of one name pairing in a row, or two
    /// timeouts, are the same value twice (correctness review).
    func pairingWindowClosed() {
        if lanPairing.deadline == nil, lanPhonePairing.isOpenNow { lanPhonePairing.close() }
        if !lanPhonePairing.isOpenNow, lanPhonePairing.lastClosed != nil, lanPairing.deadline != nil { lanPairing.close() }
        refreshPairedPhones()
    }

    /// Why an approval or a role change did not happen.
    enum PhoneRoleRefusal: Equatable {
        /// The lock, or nobody signed in.
        case notAllowed
        /// This person may not give that role (`grantable`).
        case roleNotGrantable
        /// No request is waiting with a check number, or the window shut.
        case nothingToApprove
        /// The PIN could not be read, so nothing could be enrolled.
        case pinUnreadable
        /// The request waiting is not the one the person was shown: another
        /// phone asked meanwhile, or the number changed.
        case notTheOneShown
        /// The phone was paired with the owner PIN, so it holds the PIN and
        /// cannot be held to a lesser role. Remove it and pair it by code.
        case pairedWithPin
        /// The phone could not be written to this Mac's paired devices. The
        /// request still waits; nothing was paired.
        case notEnrolled
    }

    /// Approve the phone that asked, with `role`. The numbers were compared
    /// by the person; this enrols the device with the role and no PIN tag.
    /// Returns nil when the phone was paired.
    ///
    /// `pairId` and `check` are the request the person was SHOWN and compared.
    /// The approval is for that request and no other: if something else is
    /// waiting when the button is pressed, nothing is enrolled.
    func approvePhone(role: String, pairId: String, check: String) async -> PhoneRoleRefusal? {
        // Who may approve is the shared rule's answer (`grantable`, D-P3): the
        // owner, or a manager up to manager. Under the staff lock a manager
        // cannot change settings, so asking `settings`/`edit` here would
        // refuse the manager the decision lets approve. Nobody signed in, or a
        // role that may give none, is refused and told so.
        let may = await phoneRolesGrantable()
        guard !may.isEmpty else {
            moveProblem = words.callIt(needsSignIn ? "mac.lock_sign_in_first" : "mac.lock_not_allowed")
            return .notAllowed
        }
        guard may.contains(role) else { return .roleNotGrantable }
        // Only inside the window the person opened: a Pair a phone window that
        // has shut takes the code path with it.
        guard lanPairing.isOpen() else { lanPhonePairing.close(); return .nothingToApprove }
        guard lanPhonePairing.pending?.check != nil else { return .nothingToApprove }
        // The PIN in force now: enrolment makes room among devices tagged
        // with another PIN, so it must be the real one, never "".
        let pin: String
        do { pin = try await Secrets.open(lanConfig.pin, for: source) }
        catch { lanPhonePairing.refuse(.pinUnreadable); return .pinUnreadable }
        let store = lanDeviceStore
        let now = Date()
        // Who is here is asked again after the wait for the PIN: the person
        // who pressed Approve may have signed out, or another signed in, and
        // the enrolment must stand on whoever is at this Mac now.
        guard await phoneRolesGrantable().contains(role) else { return .roleNotGrantable }
        // Asked again after the awaits above, on the request as it is now.
        guard let pending = lanPhonePairing.pending, pending.pairId == pairId, pending.check == check else {
            return .notTheOneShown
        }
        var enrolled = false
        try? lanPhonePairing.approve { asked in
            guard asked.pairId == pairId, asked.check == check,
                  let phonePublic = asked.pluginPublic else { throw CancellationError() }
            try store.admitPhone(phonePublic: phonePublic, serverKey: asked.serverKey, deviceId: asked.deviceId,
                                 name: asked.name, role: role, pin: pin, now: now)
            enrolled = true
        }
        refreshPairedPhones()
        if enrolled { lanPairing.close() }
        // The request is still waiting and the window still open: the write
        // itself failed, which is not "nobody approved in time".
        return enrolled ? nil : .notEnrolled
    }

    /// The person said the numbers do not match, or does not know the phone.
    func denyPhone() {
        lanPhonePairing.deny()
    }

    /// Change a paired phone's role. The owner's alone, and within what the
    /// rule lets the owner give. Takes effect on the phone's next request.
    func setPhoneRole(_ id: String, _ role: String) async -> PhoneRoleRefusal? {
        guard permitted("security", "edit") else { return .notAllowed }
        guard await phoneRolesGrantable().contains(role) else { return .roleNotGrantable }
        // What may be set on THIS phone is the shared rule's (`settableRoles`):
        // a phone paired with the owner PIN can only be the owner.
        if let phone = lanDeviceStore.list().first(where: { $0.id == id && $0.kind == nil }),
           let engine, let approver = phoneApproverRole {
            let record = KhaytEngine.deviceRecord(kind: phone.kind, role: phone.role, rolesVersion: phone.rolesVersion)
            let settable = (try? await engine.deviceRolesSettable(on: record, by: approver)) ?? []
            guard settable.contains(role) else { return phone.codePaired ? .roleNotGrantable : .pairedWithPin }
        }
        guard lanDeviceStore.setRole(id, role) else { return .nothingToApprove }
        refreshPairedPhones()
        return nil
    }

    // ── MAY CANCEL JOBS (J11 B2, Figma 318:310 / 318:348 / 318:388) ─────────

    /// The one grant a phone may hold (`lib/device-roles.js` GRANTS).
    static let cancelGrant = "orders:cancel"

    /// Is the "May cancel jobs" tick shown under THIS phone's row? Only to the
    /// owner (with the staff lock in force, an owner signed in), and only
    /// under a code-paired phone that holds Manager: the store refuses the
    /// grant on any other role, and a viewer's or operator's row never offers
    /// it. `role` is the role the rule read for the phone (nil until read).
    func mayGrantCancel(on phone: LanDevices.Listed, role: String?) -> Bool {
        phone.kind == nil && phone.codePaired && role == "manager"
            && phoneApproverRole == "owner" && lockAllows("security", "edit")
    }

    /// Tick or untick "May cancel jobs" for a phone. The owner's alone, asked
    /// here again (not only by the screen), and written through
    /// `LanDevices.setGrant` and nothing else: the store keeps its own rules
    /// (a code-paired manager only), and a change of role clears it there.
    @discardableResult
    func setPhoneCancel(_ id: String, on: Bool) async -> Bool {
        guard permitted("security", "edit"), phoneApproverRole == "owner" else { return false }
        guard let phone = lanDeviceStore.list().first(where: { $0.id == id && $0.kind == nil }) else { return false }
        if on, await phoneRole(phone) != "manager" { return false }
        let ok = lanDeviceStore.setGrant(id, Self.cancelGrant, on: on)
        refreshPairedPhones()
        return ok
    }
}

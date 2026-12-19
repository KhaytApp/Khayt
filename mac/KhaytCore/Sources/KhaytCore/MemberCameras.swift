import Foundation

/// Team › "Can watch cameras": the owner's per-member switch in Khayt Cloud
/// (khayt-cloud #295 + #296), ported from `lib/member-cameras.js` and held to
/// `test/fixtures/member-cameras-vectors.json`, which the desktop writes from
/// it. The Mac and the iPhone both draw their Team list with this.
///
/// The switch holds VIEWERS only and is off until the owner turns it on.
/// Owner, manager and operator may always watch, so their rows say "always"
/// and carry no switch. Only the owner may change it.
///
/// Pure: no I/O, no clock.
public enum MemberCameras {

    /// Roles the switch never holds: they may always watch.
    public static let always = ["owner", "manager", "operator"]

    /// What a member's row shows, for the person looking at the list.
    public enum Cell: Equatable, Sendable {
        /// A viewer: the switch, and whether this person may move it.
        case toggle(on: Bool, editable: Bool)
        /// Owner, manager, operator.
        case always
        /// A cloud that does not send `canWatchCameras`, or a role this app
        /// does not know: nothing is shown.
        case none
    }

    public static func cell(_ member: CloudTeam.Member?, myRole: String?) -> Cell {
        guard let member, let can = member.canWatchCameras else { return .none }
        if member.role == "viewer" { return .toggle(on: can, editable: myRole == "owner") }
        return always.contains(member.role) ? .always : .none
    }

    /// The PUT body: a JSON boolean, never a string or a number.
    public static func body(_ allowed: Bool?) -> [String: Bool]? {
        allowed.map { ["allowed": $0] }
    }

    /// Every refusal `answer` can give; the raw value is the desktop's code.
    public enum Code: String, CaseIterable, Sendable {
        case signedOut = "signed_out"
        case ownerOnly = "owner_only"
        case badValue = "bad_value"
        case isOwner = "is_owner"
        case noMember = "no_member"
        case offline
        case server
        case unexpected
        /// The desktop's i18n key for its words.
        public var say: String { "mcam.err_" + rawValue }
        /// Read GET /members again: the member is gone.
        public var reread: Bool { self == .noMember }
    }

    /// The cloud's answer to the PUT, as the row reads it.
    public enum Answer: Equatable, Sendable {
        /// The row takes these, never its own guess.
        case stored(email: String, role: String?, canWatchCameras: Bool)
        case refused(Code)
    }

    /// `status` nil or 0: no answer reached the app. `body`: the reply's bytes.
    public static func answer(status: Int?, body: Data?, sentEmail: String) -> Answer {
        let b = body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
        guard let status, status > 0 else { return .refused(.offline) }
        switch status {
        case 200:
            guard isTrue(b["ok"]), let allowed = bool(b["allowed"]) else { return .refused(.unexpected) }
            let role = b["role"] as? String
            let email = (b["email"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? sentEmail
            // Stored for any member, but it holds viewers only: anyone else may always watch.
            let can = role == "viewer" ? allowed : (role.map(always.contains) == true ? true : allowed)
            return .stored(email: email, role: role, canWatchCameras: can)
        case 401: return .refused(.signedOut)
        case 403: return .refused(.ownerOnly)
        case 400: return .refused(b["reason"] as? String == "owner" ? .isOwner : .badValue)
        case 404: return .refused(.noMember)
        case 500...: return .refused(.server)
        default: return .refused(.unexpected)
        }
    }

    /// The list after an answer: a stored answer sets that member's
    /// `canWatchCameras` (the address matched in any case, as the cloud
    /// does); a refusal changes nothing (`noMember` is followed by a fresh read).
    public static func apply(_ members: [CloudTeam.Member], _ answer: Answer) -> [CloudTeam.Member] {
        guard case .stored(let email, _, let can) = answer else { return members }
        let key = email.trimmingCharacters(in: .whitespaces).lowercased()
        guard !key.isEmpty else { return members }
        return members.map { m in
            guard m.email.trimmingCharacters(in: .whitespaces).lowercased() == key else { return m }
            var m = m; m.canWatchCameras = can; return m
        }
    }

    // MARK: - JSON booleans, strictly (1 and "true" are not)

    static func bool(_ v: Any?) -> Bool? {
        guard let n = v as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
        return n.boolValue
    }

    static func isTrue(_ v: Any?) -> Bool { bool(v) == true }
}

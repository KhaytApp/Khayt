import CryptoKit
import Foundation
import Security

/// A forgotten sync passphrase, recovered with the shop's recovery key: the
/// desktop's `recoverWithKey` (lib/sync-crypto.js, 4.14), held to the same
/// vectors (`test/fixtures/sync-recovery-vectors.json`, written by the desktop's
/// own code and only READ here).
///
/// The recovery key opens the data key from the keyset's `wrappedByRecovery`;
/// the new passphrase wraps that same key again as `wrappedByPassphrase`. The
/// data key does not change, so everything already in the cloud stays
/// readable, and the recovery slot is kept as it is, so the same recovery key
/// keeps working. Every other slot (an organisation's included) is kept too.
///
/// ── ACCEPT ONLY ───────────────────────────────────────────────────────────
///
/// This app never makes a keyset (`CloudSignIn`, `KeysetPublisher`), so it
/// never has a recovery key to show. It only takes one.
///
/// ── SECRETS ───────────────────────────────────────────────────────────────
///
/// Nothing here logs, prints or keeps. The decoded key bytes are zeroed when
/// the unwrap is done. A Swift `String` (what was typed) cannot be zeroed; the
/// caller lets it go as soon as this returns.
public enum SyncRecovery {

    /// The shortest new passphrase, as the desktop counts it (UTF-16 units).
    public static let passphraseMin = 6

    public enum Failure: Error, Equatable, CustomStringConvertible {
        /// The new passphrase is under `passphraseMin`. Said FIRST, before the key is tried.
        case tooShort
        /// The keyset has no usable recovery slot.
        case noRecovery
        /// The key does not open this keyset (or the slot was tampered with).
        case wrongKey

        /// The desktop's codes (main.js `hub:cloud-recover`), which the vectors use.
        public var code: String {
            switch self {
            case .tooShort: "too_short"
            case .noRecovery: "no_recovery"
            case .wrongKey: "wrong_key"
            }
        }

        public var description: String { code }
    }

    // MARK: - The key's format

    /// RFC 4648 base32, without padding.
    static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".utf8)

    /// 32 bytes as the key a shop is shown: base32 in groups of four,
    /// "ABCD-EFGH-…", 52 characters (`encodeRecovery`).
    public static func encode(_ bytes: Data) -> String {
        var bits = 0, value = 0
        var out: [UInt8] = []
        for byte in bytes {
            value = ((value << 8) | Int(byte)) & 0xFFFF
            bits += 8
            while bits >= 5 {
                out.append(alphabet[(value >> (bits - 5)) & 31])
                bits -= 5
            }
        }
        if bits > 0 { out.append(alphabet[(value << (5 - bits)) & 31]) }
        var grouped = ""
        for (i, c) in out.enumerated() {
            if i > 0, i % 4 == 0 { grouped.append("-") }
            grouped.append(Character(UnicodeScalar(c)))
        }
        return grouped
    }

    /// What was typed, as bytes (`decodeRecovery`): upper-cased, and every
    /// character outside the alphabet dropped, so dashes, spaces and case do
    /// not matter. A short or mistyped key decodes to the wrong bytes and is
    /// then refused as `wrongKey`, as on the desktop; it is never padded.
    public static func decode(_ typed: String) -> Data {
        var bits = 0, value = 0
        var out = Data()
        for unit in typed.uppercased().utf8 {
            guard let index = alphabet.firstIndex(of: unit) else { continue }
            value = ((value << 5) | index) & 0xFFFF
            bits += 5
            if bits >= 8 {
                out.append(UInt8((value >> (bits - 8)) & 0xFF))
                bits -= 8
            }
        }
        return out
    }

    // MARK: - Recovering

    /// The keyset with a new passphrase slot, and the data key it opens.
    ///
    /// Throws, changing nothing, when the new passphrase is too short, the
    /// keyset has no usable recovery slot, or the key does not open it — in
    /// that order, as the desktop checks them.
    public static func recover(keyset: [String: JSONValue], recoveryKey: String,
                               newPassphrase: String) throws -> (keyset: [String: JSONValue], dek: Data) {
        guard newPassphrase.utf16.count >= passphraseMin else { throw Failure.tooShort }
        guard let slot = recoverySlot(keyset) else { throw Failure.noRecovery }
        let kdf = try SyncCrypto.Kdf.from(keyset["kdf"])
        // A recovery slot never wraps directly with the key (`unwrapDek` refuses it).
        if case .object(let w)? = keyset["wrappedByRecovery"], case .string("direct")? = w["kek"] {
            throw Failure.wrongKey
        }
        var dek = try unwrap(slot, recoveryKey: recoveryKey, kdf: kdf)
        // A data key is 32 bytes; anything else is never wrapped and published.
        guard dek.count == 32 else { dek.resetBytes(in: 0..<dek.count); throw Failure.wrongKey }
        var next = keyset
        next["wrappedByPassphrase"] = try wrap(dek, passphrase: newPassphrase, kdf: kdf)
        return (next, dek)
    }

    /// `wrappedByRecovery`, when it has every part (the desktop's check: salt,
    /// iv, ct and tag, each a non-empty string).
    static func recoverySlot(_ keyset: [String: JSONValue]) -> SyncCrypto.Blob? {
        guard case .object(let w)? = keyset["wrappedByRecovery"] else { return nil }
        var parts: [String: String] = [:]
        for key in ["salt", "iv", "ct", "tag"] {
            guard case .string(let s)? = w[key], !s.isEmpty else { return nil }
            parts[key] = base64Normalised(s)
        }
        return SyncCrypto.Blob(v: nil, z: nil, iv: parts["iv"]!, ct: parts["ct"]!, tag: parts["tag"]!,
                               salt: parts["salt"]!)
    }

    /// Base64 as Node reads it (`Buffer.from(s, 'base64')`): the padding may be
    /// missing and the URL-safe `-` `_` stand for `+` `/`. Foundation is strict,
    /// so a slot the desktop opens would otherwise be refused here.
    static func base64Normalised(_ s: String) -> String {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.hasSuffix("=") { t.removeLast() }
        let rest = t.count % 4
        if rest == 2 { t += "==" } else if rest == 3 { t += "=" }
        return t
    }

    /// The data key, opened with the recovery key's BYTES as the scrypt secret
    /// (the desktop stretches the raw 32 bytes, not the text).
    static func unwrap(_ slot: SyncCrypto.Blob, recoveryKey: String, kdf: SyncCrypto.Kdf) throws -> Data {
        guard let salt64 = slot.salt, let salt = Data(base64Encoded: salt64) else { throw Failure.noRecovery }
        var secret = decode(recoveryKey)
        defer { secret.resetBytes(in: 0..<secret.count) }
        var kek = try Scrypt.key(password: secret, salt: salt, n: kdf.n, r: kdf.r, p: kdf.p, length: kdf.keyLength)
        defer { kek.resetBytes(in: 0..<kek.count) }
        do {
            return try SyncCrypto.open(slot, key: kek)
        } catch {
            throw Failure.wrongKey
        }
    }

    /// `wrapDek`: a fresh 16-byte salt, scrypt with the keyset's own cost, and
    /// AES-256-GCM with a fresh 12-byte nonce → { salt, iv, ct, tag }, base64.
    static func wrap(_ dek: Data, passphrase: String, kdf: SyncCrypto.Kdf) throws -> JSONValue {
        let salt = random(16)
        var secret = Data(passphrase.utf8)
        defer { secret.resetBytes(in: 0..<secret.count) }
        var kek = try Scrypt.key(password: secret, salt: salt,
                                 n: kdf.n, r: kdf.r, p: kdf.p, length: kdf.keyLength)
        defer { kek.resetBytes(in: 0..<kek.count) }
        guard kek.count == 32 else {
            throw SyncCrypto.Failure.malformed("the key is \(kek.count) bytes, not 32")
        }
        let box = try AES.GCM.seal(dek, using: SymmetricKey(data: kek), nonce: AES.GCM.Nonce(data: random(12)))
        return .object([
            "salt": .string(salt.base64EncodedString()),
            "iv": .string(Data(box.nonce).base64EncodedString()),
            "ct": .string(box.ciphertext.base64EncodedString()),
            "tag": .string(box.tag.base64EncodedString()),
        ])
    }

    static func random(_ count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        let status = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        precondition(status == errSecSuccess, "the system random source failed")
        return Data(bytes)
    }

    // MARK: - The keyset's version, for If-Match

    /// The version a `GET /keyset` answer carries (`keysetVersionOf`): the
    /// ETag with `W/` and quotes dropped, else the body's `version`, else
    /// `updatedAt`, else `updated_at`. nil when none: the write is then
    /// unconditional, as against a server with no conditional keyset write.
    public static func version(etag: String?, body: [String: JSONValue]) -> String? {
        if var tag = etag, !tag.isEmpty {
            if tag.hasPrefix("W/") { tag.removeFirst(2) }
            if tag.hasPrefix("\"") { tag.removeFirst() }
            if tag.hasSuffix("\"") { tag.removeLast() }
            if !tag.isEmpty { return tag }
        }
        for key in ["version", "updatedAt", "updated_at"] {
            switch body[key] {
            case .string(let s)? where !s.isEmpty: return s
            case .number(let n)? where n.isFinite: return Self.numberText(n)
            default: continue
            }
        }
        return nil
    }

    /// A number as JavaScript's `String(n)` writes it (7, not 7.0; a
    /// microsecond stamp in full, not 1.7e+15). Exact to 2^53, where every
    /// integer is a double and both print the same digits; above it JS prints
    /// the shortest round-trip digits, which Swift does not, so a version that
    /// large may not match (khayt-cloud's version is a quoted ETag string, #258).
    static func numberText(_ n: Double) -> String {
        if n == n.rounded(), abs(n) < 9_007_199_254_740_992 { return String(Int64(n)) }
        return String(n)
    }
}

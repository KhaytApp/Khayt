import CryptoKit
import Foundation

/// SIGNED AND SEALED `/api/store` ANSWERS (#3151; ~/Khayt-proposals/lan-store-seal.md). The Mac serves
/// them, the iPhone reads them, and both use this: CryptoKit only, no JavaScript. Held byte for byte to
/// test/fixtures/lan-store-seal-vectors.json, written by lib/lan-store-seal.js (the reference).
///
/// THE FLAG IS SIGNED. A phone that can open a sealed answer asks `GET /api/store?seal=1`. The request
/// MAC (`khayt-req-v1`) covers the request-target, query included, so the flag cannot be stripped or
/// changed on the Wi-Fi without the request failing (401 device-auth). The server verifies the raw
/// target as it arrived FIRST, then reads `seal` (`flag`).
///
/// THE ENVELOPE is the connector queue's: `{"v":1,"alg":"A256GCM","nonce":b64(12),"ct":b64(ct ‖ tag)}`.
/// `sealKey` = HKDF-SHA256(device key, empty salt, "khayt-seal-v1", 32), never the MAC key. The AAD binds
/// the answer to the request it answers (method, target, nonce, status), so an old sealed book cannot
/// answer a new request. `x-khayt-reply-mac` is over the envelope bytes exactly as sent.
public enum LanStoreSeal {
    public static let label = "khayt-seal-v1"
    public static let alg = "A256GCM"
    static let replyPrefix = "khayt-reply-v1"

    public enum Flag: String, Equatable, Sendable {
        case plain, sealed
        case badSeal = "bad-seal"
    }

    /// What the VERIFIED raw request-target asks. Split the raw query on "&" and take the parameters named
    /// exactly `seal`, comparing the raw value byte for byte (no decoding): none → plain; exactly one "1" →
    /// sealed; exactly one "0" → plain; more than one, or any other value ("", "true", "%31", a bare
    /// "seal") → bad-seal (400, no book). `signed`: the request's device signature verified. Any `seal` on
    /// a request without one (PIN-only, or the headers stripped) is bad-seal: there is no key to seal with,
    /// and it never gets the book in the clear.
    public static func flag(target: String, signed: Bool) -> Flag {
        guard let q = target.firstIndex(of: "?") else { return .plain }
        let seals = target[target.index(after: q)...].split(separator: "&", omittingEmptySubsequences: false)
            .filter { $0 == "seal" || $0.hasPrefix("seal=") }
        if seals.isEmpty { return .plain }
        if !signed || seals.count > 1 { return .badSeal }
        if seals[0] == "seal=1" { return .sealed }
        if seals[0] == "seal=0" { return .plain }
        return .badSeal
    }

    /// HKDF-SHA256(ikm = device key, salt = empty, info = "khayt-seal-v1", 32 bytes).
    public static func sealKey(_ deviceKey: Data) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: deviceKey), salt: Data(),
                               info: Data(label.utf8), outputByteCount: 32)
    }

    /// `"khayt-seal-v1\n" + METHOD + "\n" + target + "\n" + nonce + "\n" + status`.
    public static func aad(method: String, target: String, nonce: String, status: Int) -> Data {
        Data([label, method.uppercased(), target, nonce, String(status)].joined(separator: "\n").utf8)
    }

    /// The envelope's exact bytes, key order v, alg, nonce, ct (JSON.stringify's, which escapes nothing in
    /// base64). `iv` is given by tests only; nil draws 12 fresh random bytes.
    public static func seal(_ plaintext: Data, deviceKey: Data, method: String, target: String, nonce: String,
                            status: Int, iv: Data? = nil) -> Data? {
        let n: AES.GCM.Nonce
        if let iv {
            guard iv.count == 12, let given = try? AES.GCM.Nonce(data: iv) else { return nil }
            n = given
        } else {
            n = AES.GCM.Nonce()
        }
        guard let box = try? AES.GCM.seal(plaintext, using: sealKey(deviceKey), nonce: n,
                                          authenticating: aad(method: method, target: target, nonce: nonce, status: status))
        else { return nil }
        let nonceText = box.nonce.withUnsafeBytes { Data($0) }.base64EncodedString()
        let ctText = (box.ciphertext + box.tag).base64EncodedString()
        return Data(#"{"v":1,"alg":"\#(alg)","nonce":"\#(nonceText)","ct":"\#(ctText)"}"#.utf8)
    }

    public enum OpenFailure: String, Error, Equatable, Sendable { case notEnvelope = "not-envelope", doesNotOpen = "does-not-open" }

    /// Open an envelope under the request it answers. Standard base64 only, padded, and exactly what
    /// re-encoding the bytes gives back (Dev Hub, #3204 review 3): base64url and unpadded text are not an
    /// envelope.
    public static func open(_ body: Data, deviceKey: Data, method: String, target: String, nonce: String,
                            status: Int) -> Result<Data, OpenFailure> {
        guard case .object(let e)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .number(let v)? = e["v"], v == 1, case .string(alg)? = e["alg"],
              case .string(let nText)? = e["nonce"], case .string(let cText)? = e["ct"],
              let iv = strictBase64(nText), let box = strictBase64(cText), iv.count == 12, box.count >= 16
        else { return .failure(.notEnvelope) }
        guard let nonceValue = try? AES.GCM.Nonce(data: iv),
              let sealed = try? AES.GCM.SealedBox(nonce: nonceValue, ciphertext: box.dropLast(16), tag: box.suffix(16)),
              let plain = try? AES.GCM.open(sealed, using: sealKey(deviceKey),
                                            authenticating: aad(method: method, target: target, nonce: nonce, status: status))
        else { return .failure(.doesNotOpen) }
        return .success(plain)
    }

    /// Standard alphabet, padded, canonical: decoded, then re-encoded to the very same text.
    static func strictBase64(_ s: String) -> Data? {
        guard !s.isEmpty, s.count % 4 == 0,
              s.utf8.allSatisfy({ ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 43 || $0 == 47 || $0 == 61 }),
              let d = Data(base64Encoded: s), d.base64EncodedString() == s else { return nil }
        return d
    }

    /// `x-khayt-reply-mac`: base64 HMAC-SHA256(device key, "khayt-reply-v1\n" + nonce + "\n" + status +
    /// "\n" + hex sha256(body)), the reply MAC every signed answer carries.
    public static func replyMac(key: Data, nonce: String, status: Int, body: Data) -> String {
        let hash = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let text = [replyPrefix, nonce, String(status), hash].joined(separator: "\n")
        return Data(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: key)))
            .base64EncodedString()
    }

    public enum Verdict: Equatable, Sendable {
        case accept(sealed: Bool, book: Data)
        /// The server's own signed refusal (401/403): no book.
        case refusal
        case refuse(String)
    }

    /// The phone's verdict on the answer to a request IT signed. Whether it asked is read from its own
    /// target, never from `x-khayt-sealed` (no MAC covers that header). NO FALLBACK: a phone that asked and
    /// gets anything but a signed envelope that opens refuses it, and never asks again without seal=1.
    public static func phoneVerdict(deviceKey: Data, method: String, target: String, nonce: String,
                                    status: Int, replyMacHeader: String?, body: Data) -> Verdict {
        let flag = flag(target: target, signed: true)
        if flag == .badSeal { return .refuse("bad-request") }
        let want = Data(replyMac(key: deviceKey, nonce: nonce, status: status, body: body).utf8)
        let given = Data((replyMacHeader ?? "").utf8)
        // Byte lengths, then a compare that does not stop at the first difference.
        guard given.count == want.count, zip(given, want).reduce(UInt8(0), { $0 | ($1.0 ^ $1.1) }) == 0 else {
            return .refuse("unsigned")
        }
        if status == 401 || status == 403 { return .refusal }
        guard status == 200 else { return .refuse("status") }
        guard flag == .sealed else { return .accept(sealed: false, book: body) }
        switch open(body, deviceKey: deviceKey, method: method, target: target, nonce: nonce, status: status) {
        case .success(let plain): return .accept(sealed: true, book: plain)
        case .failure(.notEnvelope): return .refuse("not-sealed")
        case .failure(.doesNotOpen): return .refuse("does-not-open")
        }
    }
}

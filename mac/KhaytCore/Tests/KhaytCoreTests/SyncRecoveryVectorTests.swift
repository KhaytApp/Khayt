import Testing
import Foundation
@testable import KhaytCore

/// `SyncRecovery` against test/fixtures/sync-recovery-vectors.json, written by
/// the desktop's own code (scripts/gen-sync-recovery-vectors.js, lib/sync-crypto.js)
/// and re-checked against lib/ by test/sync-recovery-vectors.test.js. Read
/// here only: no JavaScript runs.
struct SyncRecoveryVectorTests {

    static let file: [String: JSONValue] = {
        guard let data = try? Data(contentsOf: InvoiceNumberOwedVectorTests.repo
            .appending(path: "test/fixtures/sync-recovery-vectors.json")),
              case .object(let root)? = try? JSONValue.decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()

    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    @Test func theFileIsTheOneLibIsHeldTo() {
        #expect(Self.section("encode").count == 4)
        #expect(Self.section("decode").count == 16)
        #expect(Self.section("recover").count == 19)
        #expect(Self.section("version").count == 10)
        #expect(Self.file["passphraseMin"] == .number(Double(SyncRecovery.passphraseMin)))
    }

    @Test func encodeAsTheDesktopShowsIt() throws {
        for c in Self.section("encode") {
            let name = Self.str(c["name"]) ?? "?"
            let bytes = try #require(Data(hexString: Self.str(c["hex"]) ?? ""), Comment(rawValue: name))
            #expect(SyncRecovery.encode(bytes) == Self.str(c["key"]), Comment(rawValue: name))
        }
    }

    @Test func decodeAsTheDesktopReadsIt() {
        for c in Self.section("decode") {
            let name = Self.str(c["name"]) ?? "?"
            #expect(Self.hex(SyncRecovery.decode(Self.str(c["key"]) ?? "")) == Self.str(c["hex"]), Comment(rawValue: name))
        }
    }

    /// The data key the desktop got, or its refusal; and the new keyset opens
    /// with the new passphrase, keeps every other slot, and is written fresh.
    @Test func recoverAsTheDesktopDoes() throws {
        var seen: Set<String> = []
        for c in Self.section("recover") {
            let name = Self.str(c["name"]) ?? "?"
            let keyset = Self.obj(c["keyset"])
            let pass = Self.str(c["newPassphrase"]) ?? ""
            let expect = Self.obj(c["expect"])
            do {
                let out = try SyncRecovery.recover(keyset: keyset, recoveryKey: Self.str(c["recoveryKey"]) ?? "",
                                                   newPassphrase: pass)
                #expect(Self.hex(out.dek) == Self.str(expect["dek"]), Comment(rawValue: name))
                seen.insert("ok")
                // Opens with the new passphrase, the way every Mac unlocks (SyncCrypto.unwrapDek).
                let slot = Self.obj(out.keyset["wrappedByPassphrase"])
                let blob = SyncCrypto.Blob(v: nil, z: nil, iv: Self.str(slot["iv"]) ?? "", ct: Self.str(slot["ct"]) ?? "",
                                           tag: Self.str(slot["tag"]) ?? "", salt: Self.str(slot["salt"]))
                let again = try SyncCrypto.unwrapDek(secret: pass, wrapped: blob, kdf: SyncCrypto.Kdf.from(keyset["kdf"]))
                #expect(again == out.dek, Comment(rawValue: name))
                // Every other slot as it was; the passphrase slot written fresh.
                for (key, value) in keyset where key != "wrappedByPassphrase" {
                    #expect(out.keyset[key] == value, Comment(rawValue: "\(name): \(key)"))
                }
                #expect(out.keyset["wrappedByPassphrase"] != keyset["wrappedByPassphrase"], Comment(rawValue: name))
                #expect(Set(slot.keys) == ["salt", "iv", "ct", "tag"], Comment(rawValue: name))
            } catch let failure as SyncRecovery.Failure {
                #expect(failure.code == Self.str(expect["error"]), Comment(rawValue: name))
                seen.insert(failure.code)
            }
        }
        #expect(seen == ["ok", "wrong_key", "too_short", "no_recovery"])
    }

    @Test func theVersionAnIfMatchCarries() {
        for c in Self.section("version") {
            let name = Self.str(c["name"]) ?? "?"
            #expect(SyncRecovery.version(etag: Self.str(c["etag"]), body: Self.obj(c["body"])) == Self.str(c["expect"]),
                    Comment(rawValue: name))
        }
    }

    /// Two wraps of one key never share a salt or a nonce.
    @Test func eachWrapIsFresh() throws {
        let dek = Data(repeating: 7, count: 32)
        let kdf = SyncCrypto.Kdf(n: 1024)
        let a = Self.objOf(try SyncRecovery.wrap(dek, passphrase: "same-pass", kdf: kdf))
        let b = Self.objOf(try SyncRecovery.wrap(dek, passphrase: "same-pass", kdf: kdf))
        #expect(a["salt"] != b["salt"])
        #expect(a["iv"] != b["iv"])
        // The desktop's sizes: a 16-byte salt, a 12-byte nonce, a 16-byte tag, the 32-byte key sealed.
        func bytes(_ key: String) -> Int {
            if case .string(let s)? = a[key] { return Data(base64Encoded: s)?.count ?? -1 }; return -1
        }
        #expect(bytes("salt") == 16)
        #expect(bytes("iv") == 12)
        #expect(bytes("tag") == 16)
        #expect(bytes("ct") == 32)
    }

    @Test("a JS integer stamp is written in full, as String(n) writes it")
    func numbersAsJS() {
        #expect(SyncRecovery.numberText(7) == "7")
        #expect(SyncRecovery.numberText(1766307600000000) == "1766307600000000")
        #expect(SyncRecovery.numberText(1.5) == "1.5")
    }

    @Test("base64 as Node reads it: no padding, URL-safe")
    func looseBase64() {
        #expect(SyncRecovery.base64Normalised("YWI") == "YWI=")
        #expect(SyncRecovery.base64Normalised("YQ") == "YQ==")
        #expect(SyncRecovery.base64Normalised("-_8=") == "+/8=")
        #expect(SyncRecovery.base64Normalised("YWJj") == "YWJj")
    }
    static func objOf(_ v: JSONValue) -> [String: JSONValue] { if case .object(let o) = v { return o }; return [:] }
}

private extension Data {
    init?(hexString: String) {
        guard hexString.count % 2 == 0 else { return nil }
        var out = Data()
        var i = hexString.startIndex
        while i < hexString.endIndex {
            let j = hexString.index(i, offsetBy: 2)
            guard let b = UInt8(hexString[i..<j], radix: 16) else { return nil }
            out.append(b)
            i = j
        }
        self = out
    }
}

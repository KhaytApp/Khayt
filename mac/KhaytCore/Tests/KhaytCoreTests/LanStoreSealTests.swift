import CryptoKit
import Foundation
import Testing
@testable import KhaytCore

/// The signed and sealed `/api/store` contract (#3151), byte for byte against
/// test/fixtures/lan-store-seal-vectors.json (lib/lan-store-seal.js, the reference).
struct LanStoreSealTests {
    static func vectors() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/lan-store-seal-vectors.json")
        return try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    static func b64(_ v: Any?) -> Data { Data(base64Encoded: v as? String ?? "") ?? Data() }

    @Test("the seal key and the AAD are the reference's bytes")
    func keyAndAad() throws {
        let v = try Self.vectors()
        let key = LanStoreSeal.sealKey(Self.b64(v["deviceKey"])).withUnsafeBytes { Data($0) }
        #expect(key == Self.b64(v["sealKey"]))
        #expect(String(decoding: LanStoreSeal.aad(method: "get", target: "/api/store?seal=1",
                                                  nonce: "0123456789abcdef0123456789abcdef", status: 200), as: UTF8.self)
                == v["aadExample"] as? String)
    }

    @Test("every row of the flag table: plain, sealed, bad-seal, read raw from the verified target")
    func flagTable() throws {
        let rows = try #require(try Self.vectors()["flag"] as? [[String: Any]])
        #expect(rows.count >= 15)
        for row in rows {
            let got = LanStoreSeal.flag(target: row["target"] as? String ?? "", signed: row["signed"] as? Bool ?? false)
            #expect(got.rawValue == row["verdict"] as? String, Comment(rawValue: row["name"] as? String ?? ""))
        }
    }

    @Test("every phone case: the verdict, and every sealed book the Mac would send is the reference's exact bytes")
    func phoneCases() throws {
        let v = try Self.vectors()
        let deviceKey = Self.b64(v["deviceKey"])
        let cases = try #require(v["phone"] as? [[String: Any]])
        #expect(cases.count >= 22)
        var reproduced = 0
        for c in cases {
            let name = c["name"] as? String ?? ""
            let method = c["method"] as? String ?? "GET", target = c["target"] as? String ?? ""
            let nonce = c["nonce"] as? String ?? "", status = c["status"] as? Int ?? 0
            let body = Data((c["body"] as? String ?? "").utf8)
            if let aad = c["aad"] as? String {
                #expect(String(decoding: LanStoreSeal.aad(method: method, target: target, nonce: nonce, status: status), as: UTF8.self) == aad,
                        Comment(rawValue: name))
            }
            let got = LanStoreSeal.phoneVerdict(deviceKey: deviceKey, method: method, target: target, nonce: nonce,
                                                status: status, replyMacHeader: c["replyMac"] as? String, body: body)
            let want = try #require(c["verdict"] as? [String: Any])
            switch want["verdict"] as? String {
            case "accept":
                let book = Data((want["book"] as? String ?? "").utf8)
                #expect(got == .accept(sealed: want["sealed"] as? Bool ?? false, book: book), Comment(rawValue: name))
                // What the Mac would send for this request: the same envelope bytes and the same reply MAC.
                if want["sealed"] as? Bool == true, let env = c["envelope"] as? [String: Any] {
                    let sealed = LanStoreSeal.seal(book, deviceKey: deviceKey, method: method, target: target, nonce: nonce,
                                                   status: status, iv: Self.b64(env["iv"]))
                    #expect(sealed == body, Comment(rawValue: name))
                    #expect(LanStoreSeal.replyMac(key: deviceKey, nonce: nonce, status: status, body: body) == c["replyMac"] as? String,
                            Comment(rawValue: name))
                    reproduced += 1
                }
            case "refusal":
                #expect(got == .refusal, Comment(rawValue: name))
            default:
                #expect(got == .refuse(want["reason"] as? String ?? "?"), Comment(rawValue: name))
            }
        }
        #expect(reproduced >= 4, "the four sealed accepts are re-made byte for byte")
    }

    @Test("a random iv opens under the right request only, and never twice the same")
    func roundTrip() throws {
        let key = Data(repeating: 9, count: 32)
        let book = Data(#"{"settings":{"shopName":"ورشة"}}"#.utf8)
        let a = try #require(LanStoreSeal.seal(book, deviceKey: key, method: "GET", target: "/api/store?seal=1", nonce: "n1", status: 200))
        let b = try #require(LanStoreSeal.seal(book, deviceKey: key, method: "GET", target: "/api/store?seal=1", nonce: "n1", status: 200))
        #expect(a != b, "a fresh iv each time")
        #expect(LanStoreSeal.open(a, deviceKey: key, method: "GET", target: "/api/store?seal=1", nonce: "n1", status: 200) == .success(book))
        #expect(LanStoreSeal.open(a, deviceKey: key, method: "GET", target: "/api/store?seal=1", nonce: "n2", status: 200) == .failure(.doesNotOpen))
        #expect(LanStoreSeal.open(a, deviceKey: key, method: "GET", target: "/api/store/settings?seal=1", nonce: "n1", status: 200) == .failure(.doesNotOpen))
        #expect(LanStoreSeal.seal(book, deviceKey: key, method: "GET", target: "/", nonce: "n", status: 200, iv: Data(count: 11)) == nil)
        #expect(LanStoreSeal.strictBase64("AAECAwQFBgcICQoL") != nil)
        #expect(LanStoreSeal.strictBase64("AAECAwQFBgcICQo") == nil, "unpadded")
        #expect(LanStoreSeal.strictBase64("_-8=") == nil, "base64url")
        #expect(LanStoreSeal.strictBase64("") == nil)
    }
}

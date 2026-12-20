import Foundation
import Testing
@testable import KhaytCore

/// `CloudTeam` against khayt-cloud's members and devices routes, through the
/// fetch seam (no credentials, no network).
struct CloudTeamTests {
    static let connection = CloudReader.Connection(url: "https://cloud.example.com", shopId: "shop_ab", storedToken: "")
    final class Log: @unchecked Sendable { var requests: [URLRequest] = [] }

    static func answering(_ code: Int, _ body: String, log: Log = Log()) -> S3.Fetch {
        { r in
            log.requests.append(r)
            return (Data(body.utf8), HTTPURLResponse(url: r.url!, statusCode: code, httpVersion: nil, headerFields: nil)!)
        }
    }

    @Test("members and devices read as the cloud sends them, with the token and the delta header")
    func reads() async throws {
        let log = Log()
        let m = try await CloudTeam.members(Self.connection, token: "tok", fetch: Self.answering(200, """
        {"members":[{"email":"o@x.com","role":"owner","verified":true},{"email":"v@x.com","role":"viewer","verified":false}]}
        """, log: log))
        #expect(m.map(\.role) == ["owner", "viewer"] && m[1].verified == false)
        let r = try #require(log.requests.first)
        #expect(r.url?.path == "/v1/shops/shop_ab/members" && r.httpMethod == "GET")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
        #expect(r.value(forHTTPHeaderField: "x-delta-capable") == "1")

        let d = try await CloudTeam.devices(Self.connection, token: "tok", fetch: Self.answering(200, """
        {"devices":[{"id":"shop","account":null,"role":"owner","createdAt":"2026-09-25T10:00:00Z","lastUsedOn":"2026-10-24","deltaCapable":true,"current":false},
                    {"id":"a1b2c3d4e5f6","account":"v@x.com","role":"viewer","createdAt":null,"lastUsedOn":null,"current":true}]}
        """))
        #expect(d[0].isShopKey && d[0].account == nil && d[0].lastUsedOn == "2026-10-24")
        #expect(!d[1].isShopKey && d[1].current == true && d[1].lastUsedOn == nil)
    }

    @Test("an invite sends the address trimmed and a role the cloud keeps; owner is never asked for")
    func invite() async throws {
        let log = Log()
        let emailed = try await CloudTeam.invite("  store@x.com ", role: "viewer", Self.connection, token: "tok",
                                                 fetch: Self.answering(200, #"{"ok":true,"emailConfigured":false}"#, log: log))
        #expect(!emailed)
        let r = try #require(log.requests.first)
        #expect(r.httpMethod == "POST" && r.url?.path == "/v1/shops/shop_ab/members/invite")
        #expect(try JSONSerialization.jsonObject(with: r.httpBody!) as? [String: String]
                == ["email": "store@x.com", "role": "viewer"])
        _ = try await CloudTeam.invite("a@x.com", role: "owner", Self.connection, token: "tok",
                                       fetch: Self.answering(200, #"{"ok":true}"#, log: log))
        #expect(try JSONSerialization.jsonObject(with: log.requests[1].httpBody!) as? [String: String]
                == ["email": "a@x.com", "role": "operator"])
    }

    @Test("remove and sign-out escape their path parts; a refusal keeps the cloud's sentence")
    func removeAndSignOut() async throws {
        let log = Log()
        try await CloudTeam.remove("a+b@x.com", Self.connection, token: "tok", fetch: Self.answering(200, "{}", log: log))
        #expect(log.requests[0].httpMethod == "DELETE")
        #expect(log.requests[0].url?.absoluteString == "https://cloud.example.com/v1/shops/shop_ab/members/a%2Bb%40x.com")
        try await CloudTeam.signOut(device: "a1b2c3d4e5f6", Self.connection, token: "tok",
                                    fetch: Self.answering(200, "{}", log: log))
        #expect(log.requests[1].url?.path == "/v1/shops/shop_ab/devices/a1b2c3d4e5f6")
        do {
            try await CloudTeam.signOut(device: "a1b2c3d4e5f6", Self.connection, token: "tok",
                                        fetch: Self.answering(403, #"{"error":"Only the owner can sign out the owner’s devices"}"#))
            Issue.record("accepted a refusal")
        } catch let e as CloudTeam.Refusal {
            #expect(e.status == 403 && e.error.hasPrefix("Only the owner"))
        }
    }

    @Test("an invite another shop already holds is a 409 with its reason kept")
    func inviteElsewhere() async throws {
        do {
            _ = try await CloudTeam.invite("a@x.com", role: "operator", Self.connection, token: "tok",
                                           fetch: Self.answering(409, #"{"error":"This email already has a pending invite from another shop","reason":"invite-pending-elsewhere"}"#))
            Issue.record("accepted a refusal")
        } catch let e as CloudTeam.Refusal {
            #expect(e.status == 409 && e.reason == "invite-pending-elsewhere")
        }
    }

    @Test("canWatchCameras reads as sent, and is nil from a cloud older than the switch")
    func camerasFlag() async throws {
        let m = try await CloudTeam.members(Self.connection, token: "tok", fetch: Self.answering(200, """
        {"members":[{"email":"o@x.com","role":"owner","verified":true,"canWatchCameras":true},
                    {"email":"v@x.com","role":"viewer","verified":true,"canWatchCameras":false},
                    {"email":"w@x.com","role":"viewer","verified":true}]}
        """))
        #expect(m.map(\.canWatchCameras) == [true, false, nil])
    }

    @Test("setCameras PUTs a JSON boolean to the member's escaped path and reads the answer; a lost connection is offline")
    func setCameras() async throws {
        let log = Log()
        let a = await CloudTeam.setCameras("a+b@x.com", allowed: true, Self.connection, token: "tok",
                                           fetch: Self.answering(200, #"{"ok":true,"email":"a+b@x.com","role":"viewer","allowed":true}"#, log: log))
        #expect(a == .stored(email: "a+b@x.com", role: "viewer", canWatchCameras: true))
        let r = try #require(log.requests.first)
        #expect(r.httpMethod == "PUT")
        #expect(r.url?.absoluteString == "https://cloud.example.com/v1/shops/shop_ab/members/a%2Bb%40x.com/cameras")
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
        #expect(String(decoding: r.httpBody!, as: UTF8.self).replacingOccurrences(of: " ", with: "") == #"{"allowed":true}"#)
        let refused = await CloudTeam.setCameras("v@x.com", allowed: false, Self.connection, token: "tok",
                                                 fetch: Self.answering(403, #"{"error":"Only the owner can do this"}"#))
        #expect(refused == .refused(.ownerOnly))
        let lost = await CloudTeam.setCameras("v@x.com", allowed: false, Self.connection, token: "tok",
                                              fetch: { _ in throw URLError(.notConnectedToInternet) })
        #expect(lost == .refused(.offline))
    }

    @Test("a canWatchCameras that is not a JSON boolean reads as absent, without losing the list")
    func lenientFlag() async throws {
        let m = try await CloudTeam.members(Self.connection, token: "tok", fetch: Self.answering(200, """
        {"members":[{"email":"v@x.com","role":"viewer","canWatchCameras":"true"},{"email":"o@x.com","role":"owner","canWatchCameras":true}]}
        """))
        #expect(m.map(\.canWatchCameras) == [nil, true])
    }

    @Test("leave posts the shop and the member's own password to /v1/account/leave, outside /v1/shops")
    func leave() async throws {
        let log = Log()
        try await CloudTeam.leave(password: "s3cret", Self.connection, token: "tok",
                                  fetch: Self.answering(200, #"{"ok":true}"#, log: log))
        let r = try #require(log.requests.first)
        #expect(r.httpMethod == "POST" && r.url?.absoluteString == "https://cloud.example.com/v1/account/leave")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
        #expect(try JSONSerialization.jsonObject(with: r.httpBody!) as? [String: String] == ["shopId": "shop_ab", "password": "s3cret"])
        for (code, reason) in [(403, "wrong-password"), (409, "owner"), (409, "not-member"), (403, "web-token")] {
            do {
                try await CloudTeam.leave(password: "x", Self.connection, token: "tok",
                                          fetch: Self.answering(code, #"{"error":"no","reason":"\#(reason)"}"#))
                Issue.record("accepted a refusal")
            } catch let e as CloudTeam.Refusal {
                #expect(e.status == code && e.reason == reason)
            }
        }
    }

    @Test("a role change is a PUT with the role alone, the address escaped; the answer and a refusal's reason kept")
    func setRole() async throws {
        let log = Log()
        let r = try await CloudTeam.setRole("a+b@x.com", role: "viewer", Self.connection, token: "tok",
                                            fetch: Self.answering(200, #"{"email":"a+b@x.com","role":"viewer","previous":"operator","changed":true}"#, log: log))
        #expect(r == CloudTeam.RoleChange(email: "a+b@x.com", role: "viewer", previous: "operator", changed: true))
        let q = try #require(log.requests.first)
        #expect(q.httpMethod == "PUT")
        #expect(q.url?.absoluteString == "https://cloud.example.com/v1/shops/shop_ab/members/a%2Bb%40x.com/role")
        #expect(try JSONSerialization.jsonObject(with: q.httpBody!) as? [String: String] == ["role": "viewer"])
        let same = try await CloudTeam.setRole("a@x.com", role: "operator", Self.connection, token: "tok",
                                               fetch: Self.answering(200, #"{"email":"a@x.com","role":"operator","previous":"operator","changed":false}"#))
        #expect(same.changed == false)
        do {
            _ = try await CloudTeam.setRole("m@x.com", role: "operator", Self.connection, token: "tok",
                                            fetch: Self.answering(403, #"{"error":"Only the owner can change a manager's role","reason":"owner-only"}"#))
            Issue.record("accepted a refusal")
        } catch let e as CloudTeam.Refusal {
            #expect(e.status == 403 && e.reason == "owner-only")
        }
    }
}

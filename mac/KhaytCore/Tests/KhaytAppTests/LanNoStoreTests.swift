import Foundation
import Testing
@testable import KhaytApp

/// The Mac's LAN JSON carries the shop's data, and a phone's URLCache wrote
/// it to disk (iPhone #3029). Every JSON answer is `no-store` unless its route
/// set a policy of its own; pictures keep theirs.
struct LanNoStoreTests {

    @Test("every JSON answer is no-store: /api/store's, a REST route's, an error's, the customer intake's")
    func jsonIsNoStore() {
        for r in [LanServer.Response.json(200, #"{"orders":[]}"#), .json(409, #"{"error":"stale"}"#),
                  .json(403, #"{"error":"forbidden"}"#), .open(200, #"{"ok":true}"#)] {
            #expect(LanServer.cachePolicy(r.headers)["Cache-Control"] == "no-store", Comment(rawValue: "\(r.status)"))
        }
        // A charset on the type is still JSON.
        #expect(LanServer.cachePolicy(["content-type": "application/json; charset=utf-8"])["Cache-Control"] == "no-store")
    }

    @Test("a route's own policy is kept, and what is not JSON is left alone")
    func othersKept() {
        #expect(LanServer.cachePolicy(["Content-Type": "image/jpeg", "Cache-Control": "private, max-age=300"])["Cache-Control"]
                == "private, max-age=300", "the library thumbnail's policy was changed")
        #expect(LanServer.cachePolicy(["Content-Type": "application/json", "cache-control": "no-cache"])["Cache-Control"] == nil,
                "a route's own policy was overwritten")
        #expect(LanServer.cachePolicy(["Content-Type": "image/png"])["Cache-Control"] == nil)
        #expect(LanServer.cachePolicy(["Content-Type": "text/html; charset=utf-8"])["Cache-Control"] == nil)
    }

    @Test("every answer leaves through the policy")
    func writerApplies() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/LanServer.swift"), encoding: .utf8)
        let write = try #require(src.range(of: "private func write(_ response: Response").map { String(src[$0.lowerBound...].prefix(600)) })
        #expect(write.contains("Self.connectionHeaders(Self.cachePolicy(response.headers)"))
    }
}

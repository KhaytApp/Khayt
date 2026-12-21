import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A forgotten sync passphrase, recovered with the recovery key (Figma 402:151,
/// the desktop's `hub:cloud-recover`). The server is a script: every GET and
/// PUT answer is chosen here, and nothing reaches a network.
///
/// The keyset and its recovery key are the shared vectors' own
/// (test/fixtures/sync-recovery-vectors.json, made by lib/sync-crypto.js).
@MainActor
struct CloudRecoverTests {

    static let connection = CloudReader.Connection(url: "https://cloud.khaytapp.com", shopId: "shop_1", storedToken: "")

    /// The vectors' first case: a keyset, its recovery key, and the data key it opens.
    static let sample: (keyset: [String: JSONValue], key: String, dek: String) = {
        let c = SyncRecoveryVectors.section("recover").first ?? [:]
        let expect = SyncRecoveryVectors.obj(c["expect"])
        return (SyncRecoveryVectors.obj(c["keyset"]), SyncRecoveryVectors.str(c["recoveryKey"]) ?? "",
                SyncRecoveryVectors.str(expect["dek"]) ?? "")
    }()

    final class Log: @unchecked Sendable { var requests: [URLRequest] = [] }

    /// One answer to a GET: its status, its body, its ETag.
    struct Read { var code = 200; var body: Data; var etag: String? }
    static func read(_ code: Int = 200, keyset: [String: JSONValue]? = sample.keyset, etag: String? = "\"v1\"") -> Read {
        Read(code: code, body: (try? JSONEncoder().encode(JSONValue.object(keyset.map { ["keyset": .object($0)] } ?? [:]))) ?? Data(),
             etag: etag)
    }

    /// GET answers `get` (with `keyset` and an ETag), then each PUT answers the next of `puts`.
    static func server(_ log: Log, get: Int = 200, keyset: [String: JSONValue]? = sample.keyset,
                       etag: String? = "\"v1\"", puts: [Int] = [200]) -> (URLRequest) async throws -> (Data, URLResponse) {
        script(log, reads: [read(get, keyset: keyset, etag: etag)], puts: puts)
    }

    /// Each GET answers the next of `reads` (the last one repeats), each PUT the next of `puts`.
    static func script(_ log: Log, reads: [Read], puts: [Int] = [200]) -> (URLRequest) async throws -> (Data, URLResponse) {
        var left = puts
        var gets = reads
        return { request in
            log.requests.append(request)
            if request.httpMethod == "GET" {
                let r = gets.count > 1 ? gets.removeFirst() : gets[0]
                return (r.body, HTTPURLResponse(url: request.url!, statusCode: r.code, httpVersion: nil,
                                                headerFields: r.etag.map { ["ETag": $0] } ?? [:])!)
            }
            let code = left.isEmpty ? 500 : left.removeFirst()
            return (Data(), HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: [:])!)
        }
    }

    static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    static func put(_ log: Log) -> [URLRequest] { log.requests.filter { $0.httpMethod == "PUT" } }

    static func putKeyset(_ request: URLRequest) -> [String: JSONValue] {
        guard let body = request.httpBody,
              case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: body),
              case .object(let k)? = root["keyset"] else { return [:] }
        return k
    }

    @Test("the right key: the server's keyset, re-wrapped, put back with If-Match; it opens with the new passphrase")
    func recovers() async throws {
        let log = Log()
        let result = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil,
                                              recoveryKey: Self.sample.key, newPassphrase: "brand-new-pass",
                                              fetch: Self.server(log))
        let next = try result.get()
        #expect(Self.hex(next.dek) == Self.sample.dek)
        #expect(next.fromServer)
        let puts = Self.put(log)
        #expect(puts.count == 1)
        #expect(puts.first?.value(forHTTPHeaderField: "If-Match") == "\"v1\"")
        #expect(puts.first?.url?.path == "/v1/shops/shop_1/keyset")
        let sent = Self.putKeyset(try #require(puts.first))
        #expect(sent == next.keyset)
        #expect(sent["wrappedByRecovery"] == Self.sample.keyset["wrappedByRecovery"], "the recovery key keeps working")
        let slot = SyncRecoveryVectors.obj(sent["wrappedByPassphrase"])
        let blob = SyncCrypto.Blob(v: nil, z: nil, iv: SyncRecoveryVectors.str(slot["iv"]) ?? "",
                                   ct: SyncRecoveryVectors.str(slot["ct"]) ?? "", tag: SyncRecoveryVectors.str(slot["tag"]) ?? "",
                                   salt: SyncRecoveryVectors.str(slot["salt"]))
        let opened = try SyncCrypto.unwrapDek(secret: "brand-new-pass", wrapped: blob,
                                              kdf: SyncCrypto.Kdf.from(Self.sample.keyset["kdf"]))
        #expect(opened == next.dek)
        // Neither secret is anywhere in what was sent.
        let wire = String(decoding: puts.first?.httpBody ?? Data(), as: UTF8.self)
        #expect(!wire.contains("brand-new-pass"))
        #expect(!wire.contains(Self.sample.key.replacingOccurrences(of: "-", with: "")))
        #expect(!wire.contains(Self.sample.key))
    }

    @Test("a 412 is read again and re-wrapped ONCE; a second 412 is `changed`, never a loop")
    func changedOnceThenSaid() async throws {
        let once = Log()
        let ok = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                          newPassphrase: "brand-new-pass", fetch: Self.server(once, puts: [412, 200]))
        #expect((try? ok.get()) != nil)
        #expect(once.requests.map(\.httpMethod) == ["GET", "PUT", "GET", "PUT"])
        let twice = Log()
        let refused = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                               newPassphrase: "brand-new-pass", fetch: Self.server(twice, puts: [412, 412, 200]))
        #expect(refused.refusal == .changed)
        #expect(twice.requests.map(\.httpMethod) == ["GET", "PUT", "GET", "PUT"], "two tries, no third")
    }

    @Test("every refusal is the desktop's, and a refused key is never PUT")
    func refusals() async throws {
        func run(_ log: Log, key: String = Self.sample.key, pass: String = "brand-new-pass",
                 fetch: ((URLRequest) async throws -> (Data, URLResponse))? = nil, book: [String: JSONValue]? = nil)
            async -> Shop.RecoverRefusal? {
            await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: book, recoveryKey: key, newPassphrase: pass,
                                     fetch: fetch ?? Self.server(log)).refusal
        }
        let wrong = Log()
        #expect(await run(wrong, key: "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH-IIII-JJJJ-KKKK-LLLL-MMMM") == .wrongKey)
        #expect(Self.put(wrong).isEmpty)
        let short = Log()
        #expect(await run(short, pass: "12345") == .tooShort)
        #expect(Self.put(short).isEmpty)
        var noSlot = Self.sample.keyset
        noSlot["wrappedByRecovery"] = nil
        let none = Log()
        #expect(await run(none, fetch: Self.server(none, keyset: noSlot)) == .noRecovery)
        #expect(Self.put(none).isEmpty)
        let viewer = Log()
        #expect(await run(viewer, fetch: Self.server(viewer, get: 403)) == .ownerOnly)
        let notOwner = Log()
        #expect(await run(notOwner, fetch: Self.server(notOwner, puts: [403])) == .ownerOnly)
        let down = Log()
        #expect(await run(down, fetch: Self.server(down, get: 502)) == .notSaved)
        let refused = Log()
        #expect(await run(refused, fetch: Self.server(refused, puts: [500])) == .notSaved)
        let offline = Log()
        #expect(await run(offline, fetch: { _ in throw URLError(.notConnectedToInternet) }) == .notSaved)
        // A 204 PUT is not a save (the desktop takes 200 only).
        let empty = Log()
        #expect(await run(empty, fetch: Self.server(empty, puts: [204])) == .notSaved)
    }

    @Test("no keyset on the server: the book's is re-wrapped; no version: the PUT is unconditional")
    func fallsBackToTheBook() async throws {
        let log = Log()
        let result = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: Self.sample.keyset,
                                              recoveryKey: Self.sample.key, newPassphrase: "brand-new-pass",
                                              fetch: Self.server(log, get: 204, keyset: nil, etag: nil))
        #expect((try? result.get()) != nil)
        #expect(Self.put(log).first?.value(forHTTPHeaderField: "If-Match") == nil)
        // Neither on the server nor in the book: no recovery slot to open.
        let bare = Log()
        let none = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                            newPassphrase: "brand-new-pass", fetch: Self.server(bare, get: 204, keyset: nil, etag: nil))
        #expect(none.refusal == .noRecovery)
    }

    @Test("the retry re-reads: the second PUT carries the second version and the slot another device added")
    func retryUsesTheNewRead() async throws {
        var added = Self.sample.keyset
        added["wrappedByDevice2"] = .object(["iv": .string("aXY="), "ct": .string("Y3Q="), "tag": .string("dGFn")])
        let log = Log()
        let result = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                              newPassphrase: "brand-new-pass",
                                              fetch: Self.script(log, reads: [Self.read(), Self.read(keyset: added, etag: "W/\"v2\"")],
                                                                 puts: [412, 200]))
        let next = try result.get()
        let puts = Self.put(log)
        #expect(puts.map { $0.value(forHTTPHeaderField: "If-Match") } == ["\"v1\"", "\"v2\""])
        #expect(Self.putKeyset(puts[1])["wrappedByDevice2"] == added["wrappedByDevice2"])
        #expect(next.keyset["wrappedByDevice2"] == added["wrappedByDevice2"])
        #expect(next.fromServer)
    }

    @Test("the server's keyset wins over the book's, whatever the book holds")
    func serverOverBook() async throws {
        var book = Self.sample.keyset
        book["wrappedByBookOnly"] = .object(["iv": .string("aXY="), "ct": .string("Y3Q="), "tag": .string("dGFn")])
        let log = Log()
        let result = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: book, recoveryKey: Self.sample.key,
                                              newPassphrase: "brand-new-pass", fetch: Self.server(log))
        let next = try result.get()
        #expect(next.keyset["wrappedByBookOnly"] == nil)
        #expect(Self.putKeyset(try #require(Self.put(log).first))["wrappedByBookOnly"] == nil)
        #expect(log.requests.map(\.httpMethod) == ["GET", "PUT"], "the server's keyset needs no second read")
    }

    @Test("the book's keyset goes up only while the cloud still has none: one published meanwhile is taken, not overwritten")
    func bookOnlyWhileStillNone() async throws {
        let log = Log()
        let result = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: Self.sample.keyset,
                                              recoveryKey: Self.sample.key, newPassphrase: "brand-new-pass",
                                              fetch: Self.script(log, reads: [Self.read(204, keyset: nil, etag: nil),
                                                                              Self.read(etag: "\"v9\"")]))
        let next = try result.get()
        #expect(log.requests.map(\.httpMethod) == ["GET", "GET", "GET", "PUT"])
        #expect(Self.put(log).first?.value(forHTTPHeaderField: "If-Match") == "\"v9\"")
        #expect(next.fromServer, "it was the server's in the end")
        // Still none at the second read: the book's goes up, and is marked as the book's.
        let quiet = Log()
        let fromBook = try await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: Self.sample.keyset,
                                                    recoveryKey: Self.sample.key, newPassphrase: "brand-new-pass",
                                                    fetch: Self.server(quiet, get: 204, keyset: nil, etag: nil)).get()
        #expect(quiet.requests.map(\.httpMethod) == ["GET", "GET", "PUT"])
        #expect(!fromBook.fromServer)
        // Appearing twice is `changed`, never a third try.
        let busy = Log()
        let twice = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: Self.sample.keyset,
                                             recoveryKey: Self.sample.key, newPassphrase: "brand-new-pass",
                                             fetch: Self.script(busy, reads: [Self.read(204, keyset: nil, etag: nil),
                                                                              Self.read(), Self.read(), Self.read()],
                                                                puts: [412]))
        #expect(twice.refusal == .changed)
        #expect(busy.requests.filter { $0.httpMethod == "PUT" }.count <= 1)
    }

    @Test("no version from the server (an older or self-hosted one): read again before the PUT, and a slot added meanwhile is kept")
    func noVersionReadsAgain() async throws {
        var added = Self.sample.keyset
        added["wrappedByDevice2"] = .object(["iv": .string("aXY="), "ct": .string("Y3Q="), "tag": .string("dGFn")])
        let log = Log()
        let next = try await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                                newPassphrase: "brand-new-pass",
                                                fetch: Self.script(log, reads: [Self.read(etag: nil), Self.read(keyset: added, etag: nil)])).get()
        // GET, GET (changed: start again), GET, GET (same), PUT: the added slot goes up with the new one.
        #expect(log.requests.map(\.httpMethod) == ["GET", "GET", "GET", "GET", "PUT"])
        #expect(Self.putKeyset(try #require(Self.put(log).first))["wrappedByDevice2"] == added["wrappedByDevice2"])
        #expect(next.fromServer)
        #expect(Self.put(log).first?.value(forHTTPHeaderField: "If-Match") == nil)
    }

    @Test("khayt-cloud's own answer (#258): a quoted 32-hex ETag beside a body version, sent back as If-Match")
    func productionETag() async throws {
        let tag = "0123456789abcdef0123456789abcdef"
        let page = try JSONEncoder().encode(JSONValue.object(["keyset": .object(Self.sample.keyset), "version": .number(3)]))
        let log = Log()
        _ = try await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                         newPassphrase: "brand-new-pass",
                                         fetch: Self.script(log, reads: [Read(code: 200, body: page, etag: "\"\(tag)\"")])).get()
        #expect(log.requests.map(\.httpMethod) == ["GET", "PUT"], "a version: no extra read")
        #expect(Self.put(log).first?.value(forHTTPHeaderField: "If-Match") == "\"\(tag)\"")
    }

    @Test("a refused recovery ends the session its login opened (POST /v1/logout, #271)")
    func revokesOnRefusal() async throws {
        let request = try Shop.revokeRequest(CloudReader.Connection(url: "https://cloud.khaytapp.com/", shopId: "shop_1",
                                                                    storedToken: ""), token: "fresh-tok")
        #expect(request.url?.absoluteString == "https://cloud.khaytapp.com/v1/logout")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer fresh-tok")
        let sent = try JSONDecoder().decode(JSONValue.self, from: try #require(request.httpBody))
        #expect(sent == .object(["shopId": .string("shop_1")]), "the shop id and nothing else")
        #expect(throws: (any Error).self) {
            try Shop.revokeRequest(CloudReader.Connection(url: "http://cloud.example", shopId: "s", storedToken: ""), token: "t")
        }
        let log = Log()
        await Shop.revokeSession(Self.connection, token: "fresh-tok", fetch: Self.server(log))
        #expect(log.requests.count == 1)
        // A refusal ends it; success and offline do not (the token is kept, or nothing can be reached).
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp/Shop+Cloud.swift").standardizedFileURL, encoding: .utf8)
        let start = try #require(src.range(of: "    func recoverCloud("))
        let end = try #require(src.range(of: "    /// What a sign-in does once the data key is open", range: start.upperBound..<src.endIndex))
        let body = String(src[start.lowerBound..<end.lowerBound])
        #expect(body.components(separatedBy: "Self.endRefusedSession(connection, token: session.token)").count == 2)
        let refused = try #require(body.range(of: "        case .failure(let refused):"))
        let ends = try #require(body.range(of: "Self.endRefusedSession("))
        let success = try #require(body.range(of: "        case .success(let next):"))
        #expect(refused.upperBound < ends.lowerBound && ends.upperBound < success.lowerBound)
    }

    @Test("odd answers from the server: junk, keyset null, a keyset that is not an object")
    func oddAnswers() async throws {
        func run(_ body: String, book: [String: JSONValue]? = nil) async -> (Shop.RecoverRefusal?, Log) {
            let log = Log()
            let reads = [Read(code: 200, body: Data(body.utf8), etag: nil)]
            let r = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: book, recoveryKey: Self.sample.key,
                                             newPassphrase: "brand-new-pass", fetch: Self.script(log, reads: reads))
            return (r.refusal, log)
        }
        #expect(await run("<html>").0 == .notSaved)
        #expect(await run("[1,2]").0 == .notSaved)
        let notObject = await run("{\"keyset\": \"abc\"}", book: Self.sample.keyset)
        #expect(notObject.0 == .noRecovery, "never the book's in its place")
        #expect(Self.put(notObject.1).isEmpty)
        // null is "none": the book's, when there is one.
        let none = await run("{\"keyset\": null}", book: Self.sample.keyset)
        #expect(none.0 == nil)
    }

    @Test("a switched-off shop is told so, not that its connection failed")
    func offline() async throws {
        let refused = await Shop.recoverKeyset(Self.connection, token: "tok", bookKeyset: nil, recoveryKey: Self.sample.key,
                                               newPassphrase: "brand-new-pass",
                                               fetch: { _ in throw OutboundBlocked(purpose: .cloud, reason: "offline") })
        #expect(refused.refusal == .offline)
    }

    @Test("the sheet refuses before anything is sent: empty key, short, two passphrases that differ")
    func typedFirst() {
        #expect(Shop.recoverTyped(key: "  ", passphrase: "abcdef", again: "abcdef") == .wrongKey)
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "abc", again: "abc") == .tooShort)
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "abcdef", again: "abcdeg") == .mismatch)
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "عبارةس", again: "عبارةس") == nil, "six, as JS counts")
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "\u{1F600}\u{1F600}\u{1F600}", again: "\u{1F600}\u{1F600}\u{1F600}") == nil)
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "abcde\u{0301}", again: "abcde\u{0301}") == nil)
        #expect(Shop.recoverTyped(key: "ABCD", passphrase: "عبا", again: "عبا") == .tooShort, "three units, six UTF-8 bytes")
        // Each refusal is said in the desktop's words, which the Mac's word bundle carries.
        for refusal in Shop.RecoverRefusal.allCases where refusal != .offline {
            #expect(refusal.wordKey.hasPrefix("cloud.recover_"), Comment(rawValue: refusal.rawValue))
        }
    }

    @Test("nothing is saved before the cloud has the new keyset, and no secret reaches what is said or counted")
    func noPartialStateNoSecrets() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp/Shop+Cloud.swift").standardizedFileURL, encoding: .utf8)
        let start = try #require(src.range(of: "    func recoverCloud("))
        let end = try #require(src.range(of: "    /// What a sign-in does once the data key is open", range: start.upperBound..<src.endIndex))
        let body = String(src[start.lowerBound..<end.lowerBound])
        // The only write is completeCloudSignIn, and it comes after recoverKeyset has succeeded.
        let recover = try #require(body.range(of: "await Self.recoverKeyset("))
        let save = try #require(body.range(of: "try await completeCloudSignIn("))
        #expect(recover.upperBound < save.lowerBound)
        #expect(body.components(separatedBy: "completeCloudSignIn(").count == 2, "one write")
        #expect(!body.contains("StoreWriter"))
        #expect(!body.contains("Telemetry"))
        // What is said is a word or the sign-in's own error, never anything typed.
        let said = body.split(separator: "\n").filter { $0.contains("cloudProblem =") || $0.contains("moveNotices =") }
        #expect(said.count >= 4)
        for line in said {
            for secret in ["recoveryKey", "newPassphrase", "again", "password"] {
                #expect(!line.contains(secret), Comment(rawValue: "\(secret) in: \(line)"))
            }
        }
        #expect(!body.contains("print(") && !body.contains("NSLog(") && !body.contains("os_log") && !body.contains("Logger"))
        #expect(!body.contains("NSPasteboard"))
    }

    @Test("the sheet: the key field is secure and marked a one-time code, and every secret is let go on close")
    func sheet() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp/CloudSignInSheet.swift").standardizedFileURL, encoding: .utf8)
        #expect(src.contains("SecureField(shop.words.callIt(\"cloud.recover_key_ph\"), text: $recoveryKey)"))
        #expect(src.contains(".textContentType(.oneTimeCode)"))
        #expect(!src.contains("TextField(shop.words.callIt(\"cloud.recover_key_ph\")"), "never a plain field")
        #expect(src.contains(".shopSheet(isPresented: $recovering, onDismiss: forgetRecovery)"))
        let forget = try #require(src.range(of: "private func forgetRecovery()"))
        let tail = src[forget.upperBound...].prefix(200)
        for name in ["recoveryKey = \"\"", "newPassphrase = \"\"", "newPassphraseAgain = \"\""] {
            #expect(tail.contains(name), Comment(rawValue: name))
        }
        #expect(src.contains("Button(shop.words.callIt(\"cloud.recover_link\")) { recovering = true }"))
        // Closed on the recovery's own answer, never on an empty cloudProblem (a second Return returns at once).
        #expect(src.contains("let done = await shop.recoverCloud("))
        #expect(src.contains(".disabled(!ready || shop.cloudBusy)"))
    }
}

extension Result where Failure == Shop.RecoverRefusal {
    var refusal: Shop.RecoverRefusal? { if case .failure(let r) = self { return r }; return nil }
}

/// The shared vectors, read for the flow tests (the vector suite itself is KhaytCoreTests).
enum SyncRecoveryVectors {
    static let file: [String: JSONValue] = {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<4 { dir.deleteLastPathComponent() }
        guard let data = try? Data(contentsOf: dir.appending(path: "test/fixtures/sync-recovery-vectors.json")),
              case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return root
    }()
    static func section(_ name: String) -> [[String: JSONValue]] {
        guard case .array(let list)? = file[name] else { return [] }
        return list.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
}

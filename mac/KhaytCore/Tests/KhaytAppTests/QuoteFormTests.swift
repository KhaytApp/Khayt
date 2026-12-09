import CryptoKit
import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The embeddable quote form (khayt-cloud #144): Settings › Online's pane,
/// against `GET/PUT /v1/shops/{id}/embed`, and the file a request carries,
/// downloaded and filed BEFORE the queue is drained.
///
/// None of this speaks to the service: every call goes through a fetch seam.
@MainActor
@Suite(.serialized)
struct QuoteFormEmbedTests {

    static let connection = CloudReader.Connection(
        url: "https://cloud.khaytapp.com", shopId: "shop_a1", storedToken: "")

    static func answer(_ json: String, status: Int = 200,
                       seen: ((URLRequest) -> Void)? = nil) -> QuoteFormEmbed.Fetch {
        { request in
            seen?(request)
            return (Data(json.utf8),
                    HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }

    static let full = """
        {"enabled":true,"origins":["https://shop.example","https://shop.example:8443"],
         "updatedAt":"2026-10-28T10:00:00.000Z","priceAvailable":false,"keepsFiles":true,
         "files":{"count":3,"bytes":4500000,"maxCount":50,"maxBytes":500000000,"maxFileBytes":50000000},
         "month":{"month":"2026-10","quotes":41,"requests":7},
         "links":{"page":"https://cloud.khaytapp.com/q/shop_a1","frame":"https://cloud.khaytapp.com/q/shop_a1/frame",
                  "script":"https://cloud.khaytapp.com/embed.js"}}
        """

    // MARK: - GET

    @Test("the whole answer is read, through CloudReader.request")
    func readsTheFullShape() async throws {
        var seen: [URLRequest] = []
        let state = try await QuoteFormEmbed.read(Self.connection, token: "t",
                                                  fetch: Self.answer(Self.full) { seen.append($0) })
        #expect(seen.count == 1)
        #expect(seen[0].httpMethod == "GET")
        #expect(seen[0].url?.path == "/v1/shops/shop_a1/embed")
        #expect(seen[0].value(forHTTPHeaderField: "x-delta-capable") == "1",
                "a request without this closes delta sync for every device this shop has")
        #expect(seen[0].value(forHTTPHeaderField: "Authorization") == "Bearer t")

        #expect(state.enabled)
        #expect(state.origins == ["https://shop.example", "https://shop.example:8443"])
        #expect(state.updatedAt == "2026-10-28T10:00:00.000Z")
        #expect(state.priceAvailable == false)
        #expect(state.keepsFiles == true)
        #expect(state.files == .init(count: 3, bytes: 4_500_000, maxCount: 50, maxBytes: 500_000_000,
                                     maxFileBytes: 50_000_000))
        #expect(state.month == .init(month: "2026-10", quotes: 41, requests: 7))
        #expect(state.links?.page == "https://cloud.khaytapp.com/q/shop_a1")
        #expect(state.links?.frame == "https://cloud.khaytapp.com/q/shop_a1/frame")
        #expect(state.links?.script == "https://cloud.khaytapp.com/embed.js")
    }

    @Test("a missing optional field is unknown, never a false the cloud did not say")
    func missingFieldsAreUnknown() async throws {
        let state = try await QuoteFormEmbed.read(Self.connection, token: "t",
                                                  fetch: Self.answer(#"{"enabled":true}"#))
        #expect(state.enabled)
        #expect(state.origins == [])
        #expect(state.priceAvailable == nil, "a missing priceAvailable would show 'cannot price' wrongly")
        #expect(state.keepsFiles == nil)
        #expect(state.files == nil && state.month == nil && state.links == nil && state.updatedAt == nil)
    }

    @Test("200 with enabled:false is the shop's form switched off, not 'not available'")
    func offIsNotUnavailable() async throws {
        let state = try await QuoteFormEmbed.read(Self.connection, token: "t", fetch: Self.answer("""
            {"enabled":false,"origins":[],"priceAvailable":true,"keepsFiles":true,
             "links":{"page":"https://cloud.khaytapp.com/q/shop_a1"}}
            """))
        #expect(state.enabled == false)
        #expect(state.links?.page != nil)
    }

    @Test("404 no-route is 'not available yet'; any other 404 is not")
    func noRouteIsNotAvailable() async {
        await #expect(throws: QuoteFormEmbed.Failure.notAvailable) {
            _ = try await QuoteFormEmbed.read(Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Not found","reason":"no-route"}"#, status: 404))
        }
        await #expect(throws: QuoteFormEmbed.Failure.notAvailable) {
            _ = try await QuoteFormEmbed.save(enabled: true, origins: ["https://a.com"], Self.connection,
                                              token: "t", fetch: Self.answer(
                                                #"{"error":"Not found","reason":"no-route"}"#, status: 404))
        }
        await #expect(throws: QuoteFormEmbed.Failure.http(404, "Unknown shop")) {
            _ = try await QuoteFormEmbed.read(Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Unknown shop"}"#, status: 404))
        }
    }

    // MARK: - PUT

    @Test("an origin is exactly https://host[:port]")
    func originRule() {
        for good in ["https://a.com", "https://a.com:8443", "https://shop.example.sa", "https://xn--mgbh0fb.sa",
                     "https://my-shop.salla.sa"] {
            #expect(QuoteFormEmbed.isOrigin(good), "\(good) should be allowed")
        }
        for bad in ["http://a.com", "https://*.a.com", "*", "https://a.com/", "https://a.com/shop",
                    "https://a.com?x=1", "https://a.com#x", "a.com", "https://", "https://a.com:0",
                    "https://a.com:70000", "https://user@a.com", "https://-a.com", "ftp://a.com",
                    " https://a.com/ "] {
            #expect(!QuoteFormEmbed.isOrigin(bad), "\(bad) should be refused")
        }
        #expect(QuoteFormEmbed.problem((0..<10).map { "https://s\($0).com" }) == nil)
        #expect(QuoteFormEmbed.problem((0..<11).map { "https://s\($0).com" }) == .tooMany)
        #expect(QuoteFormEmbed.problem(["https://a.com", "https://a.com/"]) == .badOrigin("https://a.com/"))
    }

    @Test("a bad list is refused before anything is sent")
    func refusedLocally() async {
        var calls = 0
        let spy = Self.answer(Self.full) { _ in calls += 1 }
        await #expect(throws: QuoteFormEmbed.Failure.tooMany) {
            _ = try await QuoteFormEmbed.save(enabled: true, origins: (0..<11).map { "https://s\($0).com" },
                                              Self.connection, token: "t", fetch: spy)
        }
        await #expect(throws: QuoteFormEmbed.Failure.badOrigin("http://a.com")) {
            _ = try await QuoteFormEmbed.save(enabled: true, origins: ["https://b.com", "http://a.com"],
                                              Self.connection, token: "t", fetch: spy)
        }
        #expect(calls == 0)
    }

    @Test("the PUT carries enabled and the tidied origins, and reads the answer")
    func putBody() async throws {
        var seen: [URLRequest] = []
        let state = try await QuoteFormEmbed.save(enabled: true, origins: ["  https://a.com ", "", "https://a.com:8443"],
                                                  Self.connection, token: "t",
                                                  fetch: Self.answer(Self.full) { seen.append($0) })
        #expect(state.enabled)
        let request = try #require(seen.first)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.path == "/v1/shops/shop_a1/embed")
        #expect(request.value(forHTTPHeaderField: "x-delta-capable") == "1")
        let body = try #require(request.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(sent["enabled"] as? Bool == true)
        #expect(sent["origins"] as? [String] == ["https://a.com", "https://a.com:8443"])
    }

    @Test("the cloud's bad-embed is surfaced with the value it named")
    func badEmbedFromTheCloud() async {
        await #expect(throws: QuoteFormEmbed.Failure.badOrigin("https://localhost")) {
            _ = try await QuoteFormEmbed.save(enabled: true, origins: ["https://localhost"], Self.connection,
                                              token: "t", fetch: Self.answer(
                                                #"{"error":"Bad origin","reason":"bad-embed","value":"https://localhost"}"#,
                                                status: 400))
        }
    }

    @Test("403 is 'owner or manager only'")
    func notAManager() async {
        await #expect(throws: QuoteFormEmbed.Failure.notAllowed) {
            _ = try await QuoteFormEmbed.save(enabled: true, origins: ["https://a.com"], Self.connection,
                                              token: "t", fetch: Self.answer(#"{"error":"Forbidden"}"#, status: 403))
        }
    }

    // MARK: - "Quotes by Khayt" footer

    @Test("footer: read from GET /embed; offered on canHide or hide; absent on an older cloud")
    func footerIsRead() throws {
        func state(_ json: String) throws -> QuoteFormEmbed.State {
            try JSONDecoder().decode(QuoteFormEmbed.State.self, from: Data(json.utf8))
        }
        let studio = try state(#"{"enabled":true,"origins":[],"footer":{"hide":false,"canHide":true,"shown":true}}"#)
        #expect(studio.footer == .init(hide: false, canHide: true, shown: true))
        #expect(studio.footer?.offered == true)
        // Hidden once, plan since lowered: still offered, so it can be shown again.
        #expect(try state(#"{"enabled":true,"origins":[],"footer":{"hide":true,"canHide":false,"shown":true}}"#).footer?.offered == true)
        #expect(try state(#"{"enabled":true,"origins":[],"footer":{"hide":false,"canHide":false,"shown":true}}"#).footer?.offered == false)
        #expect(try state(#"{"enabled":true,"origins":[]}"#).footer == nil)
    }

    @Test("footer: PUT /embed/footer {hideFooter}; 402 is plan-required, 400 bad-footer, 404 not offered")
    func footerSave() async throws {
        var seen: URLRequest?
        let saved = try await QuoteFormEmbed.saveFooter(hide: true, Self.connection, token: "t", fetch: Self.answer(
            #"{"enabled":true,"origins":[],"footer":{"hide":true,"canHide":true,"shown":false}}"#,
            seen: { seen = $0 }))
        #expect(saved.footer?.hide == true)
        #expect(saved.footer?.shown == false)
        let request = try #require(seen)
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.path == "/v1/shops/shop_a1/embed/footer")
        let body = try #require(request.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        #expect(body["hideFooter"] as? Bool == true)

        await #expect(throws: QuoteFormEmbed.Failure.planRequired) {
            _ = try await QuoteFormEmbed.saveFooter(hide: true, Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Payment required","reason":"plan-required"}"#, status: 402))
        }
        await #expect(throws: QuoteFormEmbed.Failure.badFooter) {
            _ = try await QuoteFormEmbed.saveFooter(hide: true, Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Bad request","reason":"bad-footer"}"#, status: 400))
        }
        await #expect(throws: QuoteFormEmbed.Failure.notAvailable) {
            _ = try await QuoteFormEmbed.saveFooter(hide: false, Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Not found"}"#, status: 404))
        }
        await #expect(throws: QuoteFormEmbed.Failure.notAllowed) {
            _ = try await QuoteFormEmbed.saveFooter(hide: false, Self.connection, token: "t", fetch: Self.answer(
                #"{"error":"Forbidden"}"#, status: 403))
        }
    }

    @Test("footer: a non-manager may not change it, and nothing is asked")
    func footerGated() async {
        let shop = Shop()
        await shop.load(.sample)
        var calls = 0
        let was = Shop.embedFetch
        Shop.embedFetch = { r in
            calls += 1
            return (Data(), HTTPURLResponse(url: r.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!)
        }
        defer { Shop.embedFetch = was }
        guard case .failure(let failure) = await shop.saveQuoteFormFooter(hide: true)
        else { Issue.record("a sign-in with no role saved the footer"); return }
        #expect(failure.sentence == shop.words.callIt("mac.qfe_managers_only"))
        #expect(shop.embedProblem(QuoteFormEmbed.Failure.planRequired) == shop.words.callIt("mac.qfe_err_plan_required"))
        #expect(calls == 0)
    }

    @Test("not connected: nothing is asked, and a non-manager may not save")
    func notConnectedAsksNothing() async {
        let shop = Shop()
        await shop.load(.sample)
        var calls = 0
        let was = Shop.embedFetch
        Shop.embedFetch = { r in
            calls += 1
            return (Data(), HTTPURLResponse(url: r.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!)
        }
        defer { Shop.embedFetch = was }
        #expect(await shop.readQuoteFormEmbed() == .needsCloud)
        #expect(shop.cloudCanManageEmbed == false, "the sample has no cloud role")
        guard case .failure(let failure) = await shop.saveQuoteFormEmbed(enabled: true, origins: ["https://a.com"])
        else { Issue.record("a sign-in with no role saved"); return }
        #expect(failure.sentence == shop.words.callIt("mac.qfe_managers_only"))
        #expect(calls == 0)
    }

    // MARK: - The snippets

    @Test("the snippets are built from the cloud's links, never a base of our own")
    func snippets() {
        #expect(QuoteFormEmbed.page("https://cloud.khaytapp.com/q/shop_a1", lang: "ar", theme: "dark")
                == "https://cloud.khaytapp.com/q/shop_a1?lang=ar&theme=dark")
        // A link that already carries a query keeps it, and a lang is replaced, not doubled.
        #expect(QuoteFormEmbed.page("https://x.example/q?s=1&lang=en", lang: "ar", theme: "light")
                == "https://x.example/q?s=1&lang=ar&theme=light")
        #expect(QuoteFormEmbed.script("https://cloud.khaytapp.com/embed.js", shopId: "shop_a1", lang: "en", theme: "light")
                == #"<script src="https://cloud.khaytapp.com/embed.js" data-shop="shop_a1" data-lang="en" data-theme="light" async></script>"#)
        #expect(QuoteFormEmbed.frame("https://x.example/f?a=1&b=2", title: "Quote \"form\"", lang: "ar", theme: "dark")
                .contains(#"src="https://x.example/f?a=1&amp;b=2&amp;lang=ar&amp;theme=dark" title="Quote &quot;form&quot;""#))
    }
}

/// The file a quote-form request carries: downloaded, checked and filed in
/// the library, the book written, and ONLY THEN the queue drained — because
/// the drain deletes the file on the cloud.
@MainActor
struct QuoteFormImportTests {

    static let connection = QuoteFormEmbedTests.connection

    struct Scratch {
        let dir: URL
        let store: URL
        let library: URL
        func read() throws -> [String: JSONValue] {
            try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: store))
        }
        func jobs() throws -> [[String: JSONValue]] {
            Shop.rows(try read(), "printLog").compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
        func libraryRecords() throws -> [[String: JSONValue]] {
            Shop.rows(try read(), "printFiles").compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
        func libraryFolders() -> [String] {
            ((try? FileManager.default.contentsOfDirectory(atPath: library.path)) ?? []).filter { !$0.hasPrefix(".") }
        }
    }

    static func scratch() throws -> Scratch {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-quote-form-test-\(UUID().uuidString)")
        let library = dir.appending(path: "library")
        try FileManager.default.createDirectory(at: library, withIntermediateDirectories: true)
        let store = dir.appending(path: "khayt-store.json")
        let book: [String: JSONValue] = [
            "printLog": .array([]), "inventory": .array([]), "machines": .array([]),
            "products": .array([]), "clients": .array([]), "printFiles": .array([]),
            "settings": .object(["currency": .string("SAR"), "invNumNext": .number(1)]),
        ]
        try JSONEncoder().encode(book).write(to: store)
        return Scratch(dir: dir, store: store, library: library)
    }

    static let model = MeshTests.binarySTL(MeshTests.boxFacets(10, 10, 10))
    static func sha(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    static func payload(_ data: Data, sha256: String? = nil, source: String = "quote-form") -> JSONValue {
        .object([
            "title": .string("Phone bracket"), "description": .string("Phone bracket, PLA, black"),
            "name": .string("Sara"), "contact": .string("sara@example.com"), "qty": .number(1),
            "source": .string(source),
            "file": .object([
                "name": .string("../../bracket.stl"), "bytes": .number(Double(data.count)),
                "sha256": .string(sha256 ?? sha(data)), "type": .string("model/stl"),
                "expiresAt": .string("2026-11-05T10:00:00.000Z"),
            ]),
        ])
    }

    static let input: [String: JSONValue] = [
        "project": .string("Phone bracket"), "source": .string("quote-form"),
        "parts": .array([.object(["name": .string("Phone bracket"), "qty": .number(1)])]),
    ]

    /// The cloud: the file route and the drain, with a log of what was asked
    /// and what the BOOK held at the moment of the drain.
    final class Cloud {
        var log: [String] = []
        var bookAtDrain: [[String: JSONValue]]?
        var libraryAtDrain: [String]?
        let file: (status: Int, body: Data, headers: [String: String])
        let scratch: Scratch
        init(scratch: Scratch, status: Int = 200, body: Data, headers: [String: String] = [:]) {
            self.scratch = scratch
            file = (status, body, headers)
        }
        @MainActor var fetch: CloudIntake.Fetch {
            { [self] request in
                let path = request.url?.path ?? ""
                log.append((request.httpMethod ?? "") + " " + path)
                #expect(request.value(forHTTPHeaderField: "x-delta-capable") == "1")
                if request.httpMethod == "DELETE" {
                    bookAtDrain = try scratch.jobs()
                    libraryAtDrain = scratch.libraryFolders()
                    return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200,
                                                              httpVersion: nil, headerFields: nil)!)
                }
                return (file.body, HTTPURLResponse(url: request.url!, statusCode: file.status,
                                                   httpVersion: nil, headerFields: file.headers)!)
            }
        }
    }

    /// The clock these runs are judged at: before the fixture's file expires
    /// (`expiresAt` 2026-11-05), so a run on a later day is not a different
    /// test (beta.40 full review).
    static let fixedNow = ISO8601DateFormatter().date(from: "2026-11-04T10:00:00Z")!

    static func run(_ payload: JSONValue, cloud: Cloud, scratch: Scratch, engine: KhaytEngine,
                    existing: @escaping (String) -> String? = { _ in nil },
                    now: Date = QuoteFormImportTests.fixedNow, withoutFile: Bool = false) async throws -> Shop.QuoteFormResult {
        let item = CloudIntake.Item(id: "21", payload: payload, createdAt: Date())
        let meta = try #require(item.file)
        let order = try await Shop.onlineOrder(item, products: [], stock: .object([:]), engine: engine)
        let fetch = cloud.fetch
        return await Shop.recordQuoteForm(
            order, meta: meta, input: input, paid: false, engine: engine, now: now,
            storeURL: scratch.store, libraryRoot: scratch.library, existingModel: existing,
            expiredNote: "FILE EXPIRED NOTE", withoutFile: withoutFile, lostNote: "FILE LOST NOTE",
            owns: { true }, whoHasIt: { nil },
            download: { try await CloudIntake.file(connection, token: "t", id: "21", maxBytes: meta.bytes, fetch: fetch) },
            drain: { try await CloudIntake.drain(connection, token: "t", id: "21", fetch: fetch) })
    }

    static let filePath = "GET /v1/shops/shop_a1/intake/21/file"
    static let drainPath = "DELETE /v1/shops/shop_a1/intake/21"

    @Test("sha ok: downloaded, filed in the library, the book written, THEN drained")
    func importsWithTheFile() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: Self.model,
                          headers: ["X-Content-SHA256": Self.sha(Self.model).uppercased(),
                                    "Content-Type": "application/octet-stream"])

        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)

        #expect(result.refusal == nil)
        #expect(result.drained)
        #expect(cloud.log == [Self.filePath, Self.drainPath], "download, then drain — in that order, once each")
        // AT THE MOMENT OF THE DRAIN the book already held the job, pointing
        // at a model whose folder was already in the library.
        let atDrain = try #require(cloud.bookAtDrain)
        #expect(atDrain.count == 1, "the drain went before the book write")
        let id = try #require(result.printFileId)
        #expect(cloud.libraryAtDrain == [LibraryLocation.itemDirName(id)])

        let job = try #require(try scratch.jobs().first)
        #expect(job["intakeId"] == .string("21"))
        guard case .object(let facts)? = job["quoteFile"] else { Issue.record("no quoteFile on the job"); return }
        #expect(facts["printFileId"] == .string(id))
        #expect(facts["expired"] == .bool(false))
        #expect(facts["sha256"] == .string(Self.sha(Self.model)))
        guard case .array(let parts)? = job["parts"], case .object(let part)? = parts.first else {
            Issue.record("the job has no parts"); return
        }
        #expect(part["printFileId"] == .string(id))

        let records = try scratch.libraryRecords()
        #expect(records.count == 1)
        #expect(records.first?["id"] == .string(id))
        #expect(records.first?["contentHash"] == .string(Self.sha(Self.model)))
        // The bytes on disk are the bytes that were uploaded, under a safe name.
        let folder = scratch.library.appending(path: LibraryLocation.itemDirName(id))
        let names = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".stl") }
        #expect(names.count == 1)
        let onDisk = try Data(contentsOf: folder.appending(path: try #require(names.first)))
        #expect(onDisk == Self.model)
    }

    @Test("a header sha that does not match: nothing written, nothing drained")
    func headerMismatchStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: Self.model,
                          headers: ["X-Content-SHA256": String(repeating: "0", count: 64)])
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == .checksum)
        #expect(cloud.log == [Self.filePath], "a file that failed its check must never be drained")
        #expect(try scratch.jobs().isEmpty)
        #expect(try scratch.libraryRecords().isEmpty)
        #expect(scratch.libraryFolders().isEmpty)
    }

    @Test("bytes that are not what the payload hashed: nothing written, nothing drained")
    func payloadMismatchStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var tampered = Self.model
        tampered[tampered.count - 1] ^= 0xff
        // The header agrees with the tampered bytes; the payload does not.
        let cloud = Cloud(scratch: scratch, body: tampered, headers: ["X-Content-SHA256": Self.sha(tampered)])
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == .checksum)
        #expect(!cloud.log.contains(Self.drainPath))
        #expect(try scratch.jobs().isEmpty)
        #expect(scratch.libraryFolders().isEmpty)
    }

    @Test("a missing checksum header still imports: the payload's hash decides")
    func missingHeaderImports() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: Self.model)
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == nil)
        #expect(cloud.log.contains(Self.drainPath))
    }

    @Test("bytes that disagree with the payload are refused even with no header")
    func noHeaderTamperedStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        var tampered = Self.model
        tampered[0] ^= 0xFF
        let cloud = Cloud(scratch: scratch, body: tampered)
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == .checksum)
        #expect(!cloud.log.contains(Self.drainPath))
    }

    @Test("a download larger than the request declared: refused, nothing written, nothing drained")
    func oversizeStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let big = Self.model + Data(repeating: 0, count: 4096)
        let cloud = Cloud(scratch: scratch, body: big, headers: ["X-Content-SHA256": Self.sha(Self.model)])
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal != nil)
        #expect(!cloud.log.contains(Self.drainPath))
    }

    @Test("a short download: nothing written, nothing drained")
    func shortDownloadStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let short = Self.model.prefix(100)
        let cloud = Cloud(scratch: scratch, body: Data(short), headers: ["X-Content-SHA256": Self.sha(Self.model)])
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == .size(expected: Self.model.count, got: 100))
        #expect(!cloud.log.contains(Self.drainPath))
        #expect(try scratch.jobs().isEmpty)
    }

    @Test("expired (404 no-file): imported without the file, labelled, THEN drained")
    func expiredImportsWithoutTheFile() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, status: 404,
                          body: Data(#"{"error":"Not found","reason":"no-file"}"#.utf8))
        // After the keep-until date the payload gives (2026-11-05).
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine,
                                        now: try #require(QuoteFormFile.instant("2026-11-06T00:00:00Z")))
        #expect(result.refusal == nil)
        #expect(result.expired)
        #expect(result.drained)
        #expect(cloud.log == [Self.filePath, Self.drainPath])
        #expect(cloud.bookAtDrain?.count == 1, "the drain went before the book write")
        let job = try #require(try scratch.jobs().first)
        guard case .object(let facts)? = job["quoteFile"] else { Issue.record("no quoteFile on the job"); return }
        #expect(facts["expired"] == .bool(true))
        #expect(facts["printFileId"] == nil)
        #expect((Shop.plainString(job["notes"]) ?? "").contains("FILE EXPIRED NOTE"))
        #expect(try scratch.libraryRecords().isEmpty)
    }

    static func renamed(_ payload: JSONValue, to name: String) -> JSONValue {
        guard case .object(var p) = payload, case .object(var f)? = p["file"] else { return payload }
        f["name"] = .string(name); p["file"] = .object(f)
        return .object(p)
    }

    @Test("a machine file from a visitor is never filed: kept beside the book, noted, then drained")
    func machineFileNotTaken() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let gcode = Data("G28\nM104 S300\nM500\n".utf8)
        let cloud = Cloud(scratch: scratch, body: gcode, headers: ["X-Content-SHA256": Self.sha(gcode)])
        let result = try await Self.run(Self.renamed(Self.payload(gcode), to: "part.gcode"),
                                        cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == nil)
        #expect(result.notTaken)
        #expect(result.drained)
        #expect(result.printFileId == nil)
        #expect(try scratch.libraryRecords().isEmpty)
        let job = try #require(try scratch.jobs().first)
        guard case .object(let facts)? = job["quoteFile"] else { Issue.record("no quoteFile"); return }
        #expect(facts["notTaken"] == .bool(true))
        #expect(facts["printFileId"] == nil)
        // The DELETE deletes the cloud's copy too (khayt-cloud #146), so the
        // G-code must already be kept, out of the library, when it goes.
        let held = try #require(result.heldAt)
        #expect(facts["heldAt"] == .string(held.path))
        #expect(try Data(contentsOf: held) == gcode)
        #expect(!held.path.hasPrefix(scratch.library.path))
        #expect(held.lastPathComponent == "part.gcode")
        #expect(cloud.log == [Self.filePath, Self.drainPath])
    }

    /// khayt-cloud takes .step/.stp on the form (never priced) and only lets a
    /// level-3 client drain one: the Mac's claim holds because a STEP goes in
    /// the library, filed unmeasured, before the DELETE.
    @Test("a STEP from the form is filed in the library (not held), then drained")
    func stepFileIsFiled() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let step = Data("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n".utf8)
        let cloud = Cloud(scratch: scratch, body: step, headers: ["X-Content-SHA256": Self.sha(step)])
        let result = try await Self.run(Self.renamed(Self.payload(step), to: "bracket.step"),
                                        cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == nil)
        #expect(!result.notTaken)
        #expect(result.heldAt == nil)
        #expect(result.printFileId != nil)
        #expect(result.drained)
        #expect(try scratch.libraryRecords().count == 1)
        #expect(cloud.log == [Self.filePath, Self.drainPath])
    }

    @Test("a machine file that cannot be kept stays in the queue: nothing written, no drain")
    func machineFileUnkeptStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        // A plain file where the held folder would go: the save fails.
        let blocker = scratch.store.deletingLastPathComponent().appending(path: "Quote form files")
        try Data("x".utf8).write(to: blocker)
        let gcode = Data("G28\n".utf8)
        let cloud = Cloud(scratch: scratch, body: gcode)
        let result = try await Self.run(Self.renamed(Self.payload(gcode), to: "part.gcode"),
                                        cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal != nil)
        #expect(!result.drained)
        #expect(cloud.log == [Self.filePath])
        #expect(try scratch.jobs().isEmpty)
    }

    @Test("the held folder name is made of the request id's safe characters")
    func heldFolderIsSafe() {
        let store = URL(fileURLWithPath: "/shop/khayt.json")
        let folder = QuoteFormFile.heldFolder(storeURL: store, requestId: "../../etc")
        #expect(folder.path == "/shop/Quote form files/etc")
        #expect(QuoteFormFile.heldFolder(storeURL: store, requestId: "..").lastPathComponent == "request")
    }

    @Test("a quote-form request is a QUOTE: no invoice number taken")
    func requestIsAQuote() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: Self.model, headers: ["X-Content-SHA256": Self.sha(Self.model)])
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == nil)
        let job = try #require(try scratch.jobs().first)
        #expect(Shop.plainString(job["status"]) == "quote")
        #expect(job["invoiceNum"] == nil || job["invoiceNum"] == .null)
        #expect(!(Shop.plainString(job["id"]) ?? "").hasPrefix("INV"))
        #expect(job["quoteSentAt"] == nil || job["quoteSentAt"] == .null, "nothing was sent to the visitor yet")
        #expect(job["quoteExpiresAt"] == nil || job["quoteExpiresAt"] == .null, "no follow-up clock on an unanswered request")
        guard case .object(let settings)? = try scratch.read()["settings"] else { Issue.record("no settings"); return }
        #expect(settings["invNumNext"] == .number(1), "the invoice counter must not move")
    }

    @Test("no file BEFORE its keep-until date is a cloud fault: kept in the queue, nothing written")
    func missingEarlyStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, status: 404,
                          body: Data(#"{"error":"Not found","reason":"no-file"}"#.utf8))
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine,
                                        now: try #require(QuoteFormFile.instant("2026-10-29T00:00:00Z")))
        #expect(result.refusal == .missingEarly)
        #expect(!result.drained)
        #expect(cloud.log == [Self.filePath])
        #expect(try scratch.jobs().isEmpty)
    }

    @Test("the shop's choice after a lost file: imported as a quote with the lost note, then drained")
    func missingEarlyImportedWithoutFile() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, status: 404,
                          body: Data(#"{"error":"Not found","reason":"no-file"}"#.utf8))
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine,
                                        now: try #require(QuoteFormFile.instant("2026-10-29T00:00:00Z")),
                                        withoutFile: true)
        #expect(result.refusal == nil)
        #expect(result.expired)
        #expect(result.drained)
        #expect(cloud.log == [Self.filePath, Self.drainPath])
        let job = try #require(try scratch.jobs().first)
        #expect(Shop.plainString(job["status"]) == "quote")
        #expect((Shop.plainString(job["notes"]) ?? "").contains("FILE LOST NOTE"))
    }

    @Test("a sliced plate in a 3MF is held like G-code, never filed")
    func slicedPlateIsHeld() async throws {
        #expect(QuoteFormFile.isSlicedPlate(name: "Benchy.gcode.3mf", data: Data()))
        #expect(!QuoteFormFile.isSlicedPlate(name: "bracket.stl", data: Self.model))
        let plate = try ArchiveImportTests.makeZip([("Metadata/plate_1.gcode", Data("G28\n".utf8)),
                                                    ("3D/3dmodel.model", Data("<model/>".utf8))])
        defer { try? FileManager.default.removeItem(at: plate.deletingLastPathComponent()) }
        let bytes = try Data(contentsOf: plate)
        #expect(QuoteFormFile.isSlicedPlate(name: "plate.3mf", data: bytes), "a renamed sliced plate is caught by content")

        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: bytes)
        let result = try await Self.run(Self.renamed(Self.payload(bytes), to: "plate.3mf"),
                                        cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.notTaken)
        #expect(result.heldAt != nil)
        #expect(try scratch.libraryRecords().isEmpty)
    }

    @Test("a quote-form request never touches the shelf, whatever its notes or lines say")
    func quoteFormNeverAShelfSale() async throws {
        let engine = try KhaytEngine()
        let item = CloudIntake.Item(id: "50", payload: .object([
            "title": .string("Quote request — stand.stl"), "source": .string("quote-form"), "qty": .number(2),
            "description": .string("- Phone stand\n- Phone stand x 3"),
            "lines": .array([.object(["name": .string("Phone stand"), "qty": .number(1), "productId": .string("P-1")])]),
        ]), createdAt: Date())
        let products: [JSONValue] = [.object(["id": .string("P-1"), "name": .string("Phone stand")])]
        let stock: JSONValue = .object(["P-1": .number(5)])
        let order = try await Shop.onlineOrder(item, products: products, stock: stock, engine: engine)
        #expect(order.lines.count == 1)
        #expect(order.lines.first?.productId == nil)
        #expect(order.lines.first?.qty == 2)
        #expect(!order.allFromShelf)
        #expect(order.fromShelf == 0)
    }

    @Test("no file, and a payload claiming payment and a reference: still an unpaid, unsent quote")
    func noFileRequestClaimsNothing() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let item = CloudIntake.Item(id: "60", payload: .object([
            "title": .string("Quote request"), "source": .string("quote-form"), "name": .string("Sara"),
            "contact": .string("sara@example.com"), "description": .string("Please print"),
            "paid": .bool(true), "paymentStatus": .string("paid"), "ref": .string("salla:SL-1"),
        ]), createdAt: Date())
        let order = try await Shop.onlineOrder(item, products: [], stock: .object([:]), engine: engine)
        var input = Self.input
        input["asQuote"] = .bool(true)
        var put: Shop.PutOnline?
        try await StoreWriter.update(storeURL: scratch.store, owns: { true }, whoHasIt: { nil }) { root in
            put = try await Shop.putOnlineOrder(order, input: input, paid: true, into: &root,
                                                engine: engine, now: Date())
        }
        #expect(put?.webhooks.isEmpty == true, "no payment webhook for a visitor's request")
        let job = try #require(try scratch.jobs().first)
        #expect(Shop.plainString(job["status"]) == "quote")
        #expect(job["quoteSentAt"] == nil || job["quoteSentAt"] == .null)
        #expect(job["quoteExpiresAt"] == nil || job["quoteExpiresAt"] == .null)
        #expect(job["payments"] == nil || job["payments"] == .array([]), "no payment recorded")
    }

    @Test("a reused queue id with a different filing time is a NEW request")
    func reusedIdIsNotAlreadyThere() async throws {
        let engine = try KhaytEngine()
        let old = Date(timeIntervalSince1970: 1_800_000_000)
        let item = CloudIntake.Item(id: "7", payload: .object(["title": .string("Q"), "source": .string("quote-form")]),
                                    createdAt: old.addingTimeInterval(86_400))
        let order = try await Shop.onlineOrder(item, products: [], stock: .object([:]), engine: engine)
        let sameId: [JSONValue] = [.object(["intakeId": .string("7"), "intakeAt": .string(StoreWriter.iso(old))])]
        #expect(!(await Shop.alreadyInBook(order, source: "quote-form", orders: sameId, engine: engine)))
        let legacy: [JSONValue] = [.object(["intakeId": .string("7")])]
        #expect(await Shop.alreadyInBook(order, source: "quote-form", orders: legacy, engine: engine),
                "a job recorded before intakeAt existed still counts")
    }

    @Test("a file object with no name is still a quote-form file")
    func namelessFileIsStillAFile() throws {
        guard case .object(var p) = Self.payload(Self.model), case .object(var f)? = p["file"] else { return }
        f["name"] = nil; p["file"] = .object(f)
        let meta = try #require(QuoteFormFile.Meta(.object(p)))
        #expect(meta.safeName == "model")
    }

    @Test("a long name is bounded in UTF-8 bytes, keeping its extension")
    func longNameBoundedInBytes() {
        let meta = QuoteFormFile.Meta(name: String(repeating: "👨‍👩‍👧", count: 120) + ".stl", bytes: 1, sha256: "")
        #expect(meta.safeName.utf8.count <= 200)
        #expect(meta.safeName.hasSuffix(".stl"))
    }

    @Test("PinWork carries the inflate budget across the Dispatch hop")
    func pinWorkCarriesBudget() async {
        let seen = await Zip.$inflateBudget.withValue(1234) { await PinWork.run { Zip.inflateBudget } }
        #expect(seen == 1234)
        let none = await PinWork.run { Zip.inflateBudget }
        #expect(none == nil)
    }

    @Test("404 no-route on the file route: the feature is off — nothing written, nothing drained")
    func noRouteStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, status: 404,
                          body: Data(#"{"error":"Not found","reason":"no-route"}"#.utf8))
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        #expect(result.refusal == .notOffered)
        #expect(cloud.log == [Self.filePath])
        #expect(try scratch.jobs().isEmpty)
    }

    @Test("a failed download: nothing written, nothing drained")
    func failedDownloadStaysQueued() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, status: 500, body: Data(#"{"error":"boom"}"#.utf8))
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine)
        guard case .download? = result.refusal else { Issue.record("not a download refusal: \(String(describing: result.refusal))"); return }
        #expect(cloud.log == [Self.filePath])
        #expect(try scratch.jobs().isEmpty)
    }

    @Test("bytes the library already holds: the job points at that model, no second copy")
    func knownBytesLinkTheExistingModel() async throws {
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let cloud = Cloud(scratch: scratch, body: Self.model, headers: ["X-Content-SHA256": Self.sha(Self.model)])
        let hash = Self.sha(Self.model)
        let result = try await Self.run(Self.payload(Self.model), cloud: cloud, scratch: scratch, engine: engine,
                                         existing: { $0 == hash ? "PF-already" : nil })
        #expect(result.printFileId == "PF-already")
        #expect(result.drained)
        #expect(scratch.libraryFolders().isEmpty)
        let job = try #require(try scratch.jobs().first)
        guard case .array(let parts)? = job["parts"], case .object(let part)? = parts.first else { return }
        #expect(part["printFileId"] == .string("PF-already"))
    }

    @Test("a request with no file — a storefront order — is not a quote-form import")
    func storefrontOrderUnaffected() async throws {
        let plain = CloudIntake.Item(id: "5", payload: .object([
            "title": .string("Salla order — SL-4"), "source": .string("salla"), "ref": .string("salla:SL-4"),
        ]), createdAt: nil)
        #expect(plain.file == nil, "a storefront order would be routed through the file step")
        #expect(!plain.isQuoteForm)

        // And the shared write, handed no file, writes no file facts.
        let engine = try KhaytEngine()
        let scratch = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: scratch.dir) }
        let order = try await Shop.onlineOrder(plain, products: [], stock: .object([:]), engine: engine)
        try await StoreWriter.update(storeURL: scratch.store, owns: { true }, whoHasIt: { nil }) { root in
            let put = try await Shop.putOnlineOrder(order, input: Self.input, paid: false, into: &root,
                                                    engine: engine, now: Date())
            #expect(put.fileFiled == false)
        }
        let job = try #require(try scratch.jobs().first)
        #expect(job["quoteFile"] == nil)
        #expect(try scratch.libraryRecords().isEmpty)
    }

    @Test("the visitor's file name is never a path")
    func safeName() {
        func name(_ n: String) -> String { QuoteFormFile.Meta(name: n, bytes: 1, sha256: "").safeName }
        #expect(name("../../etc/passwd") == "passwd")
        #expect(name("..\\..\\x.stl") == "x.stl")
        #expect(name(".hidden.stl") == "hidden.stl")
        #expect(name("a:b\u{0}.stl") == "ab.stl")
        #expect(name("/") == "model")
        #expect(name(String(repeating: "x", count: 300) + ".3mf").utf8.count <= 200)
        // Safe on Windows too: the file can end up on one.
        #expect(name("a<b>c\"d|e?f*g.stl") == "abcdefg.stl")
        #expect(name("part.stl. . .") == "part.stl")
        #expect(name("CON.gcode") == "_CON.gcode")
        #expect(name("nul") == "_nul")
        #expect(name("com1.3mf") == "_com1.3mf" && name("LPT9.stl") == "_LPT9.stl")
        #expect(name("console.gcode") == "console.gcode" && name("COM10.stl") == "COM10.stl", "only the device names themselves")
        #expect(name("???") == "model" && name(" . ") == "model")
        let long = name(String(repeating: "x", count: 180) + String(repeating: ".", count: 40) + "stl")
        #expect(long.utf8.count <= 200 && !long.hasSuffix(".") && !long.hasSuffix(" "))
        // A cut that lands on a space leaves no space at the end.
        #expect(name(String(repeating: "x", count: 179) + " " + String(repeating: "y", count: 30)) == String(repeating: "x", count: 179))
        // A cut must not UNCOVER a device name: these are not one before the cut.
        let spaces = String(repeating: " ", count: 250)
        #expect(name("CON" + spaces + "x") == "_CON")
        let cut = name("CON" + spaces + "x.gcode")
        #expect(cut.hasPrefix("_CON") && cut.hasSuffix(".gcode") && cut.utf8.count <= 200)
        #expect(name("CONa" + String(repeating: "\u{301}", count: 100) + ".stl") == "_CON.stl")
        // An "extension" of thousands of bytes is not one: the bound holds.
        #expect(name("a.x" + String(repeating: "\u{301}", count: 1000)).utf8.count <= 200)
        // The rest of Microsoft's list.
        #expect(name("COM0.stl") == "_COM0.stl" && name("lpt\u{B2}") == "_lpt\u{B2}" && name("COM\u{B9}.3mf") == "_COM\u{B9}.3mf")
    }

    @Test("the payload's file is read; an intake row shows its name, size and expiry")
    func metaFromPayload() throws {
        let meta = try #require(QuoteFormFile.Meta(Self.payload(Self.model)))
        #expect(meta.name == "../../bracket.stl")
        #expect(meta.bytes == Self.model.count)
        #expect(meta.type == "model/stl")
        #expect(meta.expiresAt != nil)
    }
}

/// The list and the DELETE say the same level (khayt-cloud #237): 3, one file
/// a request, until this app imports every file of a multi-file request.
@MainActor
struct IntakeFileCapableTests {
    static let connection = CloudReader.Connection(url: "https://cloud.example", shopId: "shop_a1", storedToken: "")

    @Test("the intake list and DELETE both say X-Intake-File-Capable: 3")
    func header() async throws {
        var seen: [URLRequest] = []
        let fetch: CloudIntake.Fetch = { r in
            seen.append(r)
            let body = r.httpMethod == "GET" ? Data(#"{"items":[]}"#.utf8) : Data("{}".utf8)
            return (body, HTTPURLResponse(url: r.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        try await CloudIntake.drain(Self.connection, token: "t", id: "21", fetch: fetch)
        _ = try await CloudIntake.list(Self.connection, token: "t", fetch: fetch)
        #expect(seen[0].value(forHTTPHeaderField: "X-Intake-File-Capable") == "3")
        #expect(seen[0].value(forHTTPHeaderField: "x-delta-capable") == "1")
        #expect(seen[1].value(forHTTPHeaderField: "X-Intake-File-Capable") == "3")
        // Not 4 until multi-file import is real: the cloud would open requests this app imports one file of.
        #expect(CloudIntake.fileCapableLevel == "3")
    }

    @Test("409 file-not-downloaded is its own failure; another 409 is a refusal")
    func conflict() async throws {
        func answer(_ json: String) -> CloudIntake.Fetch {
            { r in (Data(json.utf8), HTTPURLResponse(url: r.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!) }
        }
        await #expect(throws: CloudIntake.Failure.self) {
            try await CloudIntake.drain(Self.connection, token: "t", id: "21",
                                        fetch: answer(#"{"error":"Conflict","reason":"file-not-downloaded"}"#))
        }
        do {
            try await CloudIntake.drain(Self.connection, token: "t", id: "21",
                                        fetch: answer(#"{"error":"Conflict","reason":"file-not-downloaded"}"#))
        } catch CloudIntake.Failure.fileNotDownloaded {
        } catch { Issue.record("expected fileNotDownloaded, got \(error)") }
        do {
            try await CloudIntake.drain(Self.connection, token: "t", id: "21",
                                        fetch: answer(#"{"error":"Busy","reason":"other"}"#))
            Issue.record("expected a refusal")
        } catch CloudIntake.Failure.refused(let code, _) {
            #expect(code == 409)
        } catch { Issue.record("expected refused, got \(error)") }
    }
}

/// The streamed download: refused past the cap, before the rest is read.
@Suite(.serialized)
@MainActor
struct QuoteFormCappedFetchTests {
    final class Big: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var size = 0
        nonisolated(unsafe) static var declare = true
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            var headers = ["content-type": "application/octet-stream"]
            if Self.declare { headers["content-length"] = String(Self.size) }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                           headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(repeating: 7, count: Self.size))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Big.self]
        return URLSession(configuration: config)
    }

    func fetch(size: Int, declare: Bool, cap: Int) async throws -> Int {
        Big.size = size
        Big.declare = declare
        let (data, _) = try await CloudIntake.capped(Self.session(), maxBytes: cap)(
            URLRequest(url: URL(string: "https://cloud.test/file")!))
        return data.count
    }

    @Test("within the cap: every byte comes back")
    func withinCap() async throws {
        #expect(try await fetch(size: 1000, declare: true, cap: 1000) == 1000)
    }

    @Test("over the cap, declared or not: refused as too large")
    func overCap() async {
        for declare in [true, false] {
            do {
                _ = try await fetch(size: 5000, declare: declare, cap: 1000)
                Issue.record("expected tooLarge (declared: \(declare))")
            } catch CloudIntake.Failure.tooLarge(let most) {
                #expect(most == 1000)
            } catch { Issue.record("expected tooLarge, got \(error)") }
        }
    }
}

struct QuoteFormLinksTests {
    @Test("links that are not https are dropped, not shown or copied")
    func linksMustBeHttps() throws {
        let json = #"{"enabled":true,"origins":[],"links":{"page":"https://cloud.example/q/s","frame":"http://evil.example/f","script":"javascript:alert(1)"}}"#
        let state = try JSONDecoder().decode(QuoteFormEmbed.State.self, from: Data(json.utf8))
        #expect(state.links?.page == "https://cloud.example/q/s")
        #expect(state.links?.frame == nil)
        #expect(state.links?.script == nil)
    }
}

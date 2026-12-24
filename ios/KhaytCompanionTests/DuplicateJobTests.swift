import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Duplicate a job through the host (duplicate-job-lan.md §2, §5): the body
/// the phone may send, what each answer means, the key kept until a final
/// answer, and the menu item only after the host said so, signed.
@MainActor
final class DuplicateJobTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool, DeviceKey.Credential?, String)?
    private var savedDup: String?
    private static let key = Data(repeating: 7, count: 32)
    private static let identity = "dup-mac-identity"
    private static let path = "POST /api/orders/J-1/duplicate"
    private static let made = #"{"ok":true,"order":{"id":"J-9","project":"Arm","client":"Acme","status":"pending","price":164.04,"material":"PETG","dueDate":"2026-12-20"},"duplicateOf":"J-1"}"#

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "dup-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
        savedDup = UserDefaults.standard.string(forKey: KhaytAPIClient.duplicatesKey)
        UserDefaults.standard.removeObject(forKey: KhaytAPIClient.duplicatesKey)
        // Once per launch: each test is a launch of its own.
        KhaytAPIClient(settings: ConnectionSettings()).askedDuplicates = nil
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey) = saved
        }
        if let savedDup { UserDefaults.standard.set(savedDup, forKey: KhaytAPIClient.duplicatesKey) }
        else { UserDefaults.standard.removeObject(forKey: KhaytAPIClient.duplicatesKey) }
        try? FileManager.default.removeItem(at: dir)
        RoleMac.reset()
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    /// A phone paired by number with `role`, its requests signed, and a Mac
    /// that signs its answers back (`RoleMac.signKey`).
    private func phone(role: String = "manager", keyed: Bool = true) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil {
            saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode, s.device, s.macIdentityKey)
        }
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = role
        s.macIdentityKey = Self.identity
        s.device = keyed ? .init(deviceId: "dev_dupphone01", key: Self.key.base64EncodedString(), identityKey: Self.identity) : nil
        RoleMac.signKey = Self.key
        return KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
    }

    private func can(_ list: [String]) {
        let items = list.map { "\"\($0)\"" }.joined(separator: ",")
        RoleMac.answers["GET /api/devices/self"] = (200, #"{"deviceId":"dev_dupphone01","role":"manager","can":[\#(items)]}"#)
    }

    private var keys: [String?] { RoleMac.sent.filter { $0.name == Self.path }.map(\.key) }

    // MARK: - The body (§2)

    func testOnlyTheThreeKeysEverTravel() throws {
        XCTAssertEqual(try DuplicateAsk.body(.init(), isQuote: false), [:], "another of this job, as it was")
        let all = try DuplicateAsk.body(.init(project: "  Second batch ", dueDate: "2026-12-20", machineId: "M-1"), isQuote: false)
        XCTAssertEqual(all, ["project": .string("Second batch"), "dueDate": .string("2026-12-20"), "machineId": .string("M-1")])
    }

    func testTheSheetRefusesWhatTheHostWould() {
        XCTAssertThrowsError(try DuplicateAsk.body(.init(project: "   "), isQuote: false)) {
            XCTAssertEqual($0 as? DuplicateAsk.Problem, .badProject)
        }
        XCTAssertThrowsError(try DuplicateAsk.body(.init(project: String(repeating: "x", count: 201)), isQuote: false))
        XCTAssertNoThrow(try DuplicateAsk.body(.init(project: String(repeating: "x", count: 200)), isQuote: false))
        XCTAssertThrowsError(try DuplicateAsk.body(.init(dueDate: "2026-02-30"), isQuote: false)) {
            XCTAssertEqual($0 as? DuplicateAsk.Problem, .badDue)
        }
        XCTAssertThrowsError(try DuplicateAsk.body(.init(dueDate: "20/12/2026"), isQuote: false))
        XCTAssertThrowsError(try DuplicateAsk.body(.init(dueDate: "2026-12-20"), isQuote: true)) {
            XCTAssertEqual($0 as? DuplicateAsk.Problem, .quoteHasNoDue)
        }
    }

    // MARK: - Reading an answer (§5)

    func testOnlyASignedAnswerSaysAnything() {
        let body = Data(Self.made.utf8)
        XCTAssertEqual(DuplicateAsk.outcome(status: 201, body: body, verified: false, retryAfter: nil), .unknown,
                       "an unsigned 201 may be forged: unknown, never 'made'")
        guard case .made(let made) = DuplicateAsk.outcome(status: 201, body: body, verified: true, retryAfter: nil) else {
            return XCTFail()
        }
        XCTAssertEqual(made, DuplicateAsk.Made(id: "J-9", project: "Arm", status: "pending", price: 164.04, duplicateOf: "J-1"))
        XCTAssertEqual(DuplicateAsk.outcome(status: 403, body: Data(#"{"reason":"device-key-required"}"#.utf8), verified: false,
                                            retryAfter: nil), .unknown, "an unsigned refusal is not believed either")
    }

    func testEachSignedRefusalHasItsWords() {
        func said(_ status: Int, _ body: String) -> DuplicateAsk.Outcome {
            DuplicateAsk.outcome(status: status, body: Data(body.utf8), verified: true, retryAfter: nil)
        }
        XCTAssertEqual(said(403, #"{"ok":false,"reason":"device-key-required"}"#), .refused(L10n.tr("dup.needs_key")))
        XCTAssertEqual(said(403, #"{"reason":"role-scope","required":"quote:write"}"#), .refused(L10n.tr("dup.needs_role")))
        XCTAssertEqual(said(404, #"{"error":"Order not found","code":"gone"}"#), .refused(L10n.tr("dup.gone")))
        XCTAssertEqual(said(409, #"{"code":"voided"}"#), .refused(L10n.tr("dup.voided")))
        XCTAssertEqual(said(409, #"{"code":"no_parts"}"#), .refused(L10n.tr("dup.no_parts")))
        let uncosted = #"{"error":"These parts have no cost to price a copy from","code":"parts_uncosted","parts":["Hook","Arm"]}"#
        guard case .refused(let why) = said(409, uncosted) else { return XCTFail() }
        XCTAssertTrue(why.contains("Hook") && why.contains("Arm"), why)
        XCTAssertEqual(said(409, #"{"code":"parts_uncosted"}"#), .refused(L10n.tr("dup.refused")), "no names, no half a sentence")
        XCTAssertEqual(said(400, #"{"code":"bad_field","field":"price"}"#), .refused(L10n.tr("dup.bad_field")))
        XCTAssertEqual(said(400, #"{"code":"quote_has_no_due"}"#), .refused(L10n.tr("dup.quote_has_no_due")))
        XCTAssertEqual(said(404, #"{"error":"Machine not found"}"#), .refused(L10n.tr("dup.no_machine")))
        XCTAssertEqual(said(404, #"{"error":"Not found"}"#), .refused(L10n.tr("dup.no_route")), "an older host")
        XCTAssertEqual(said(503, #"{"ok":false,"reason":"busy"}"#), .wait(2))
        XCTAssertEqual(DuplicateAsk.outcome(status: 409, body: Data(#"{"code":"idempotency_in_flight"}"#.utf8), verified: true,
                                            retryAfter: "3"), .wait(3))
        XCTAssertEqual(said(422, #"{"code":"idempotency_key_reused"}"#), .keyReused)
        XCTAssertEqual(said(500, #"{"error":"The order rules could not be loaded"}"#), .unknown)
    }

    func testEveryWordIsInAllNineLanguages() throws {
        let keys = ["dup.menu", "dup.title", "dup.title.quote", "dup.project", "dup.footer.job", "dup.footer.quote",
                    "dup.set_due", "dup.due", "dup.machine", "dup.machine.none", "dup.save", "dup.saving", "dup.made.title",
                    "dup.made.total", "dup.made.note", "dup.made.quote_note", "dup.open_copy", "dup.bad_project", "dup.bad_due",
                    "dup.quote_has_no_due", "dup.needs_role", "dup.needs_key", "dup.gone", "dup.voided", "dup.no_parts",
                    "dup.no_machine", "dup.bad_field", "dup.no_route", "dup.refused", "dup.unknown", "dup.key_reused",
                    "dup.held.note", "dup.held.safe", "dup.held.old", "dup.held.old.quote", "dup.held.sent",
                    "dup.ask_again", "dup.asking", "dup.look", "dup.look.quote", "dup.discard",
                    "dup.discard.title", "dup.discard.body", "dup.discard.body.quote", "dup.discard.keep", "dup.discard.yes"]
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            for key in keys {
                XCTAssertNotEqual(L10n.tr(key, language: lang), key, "\(lang): \(key)")
            }
        }
    }

    // MARK: - The call

    func testASignedCopyIsMadeOnceAndItsKeyLetGo() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (201, Self.made)
        let made = try await api.duplicateJob("J-1", change: .init(project: "Arm 2"), isQuote: false)
        XCTAssertEqual(made.id, "J-9")
        XCTAssertEqual(made.price, 164.04, "the total is the host's, from its signed answer")
        XCTAssertEqual(RoleMac.sent.first { $0.name == Self.path }?.body, ["project": .string("Arm 2")])
        XCTAssertNotNil(keys.first ?? nil, "an Idempotency-Key on every copy")
        XCTAssertNil(api.pendingRoute(form: DuplicateAsk.form("J-1")), "a final answer lets the key go")
        // Another copy is another key.
        _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false)
        XCTAssertEqual(Set(keys.compactMap { $0 }).count, 2)
    }

    func testAnUnsignedAnswerIsTriedAgainWithTheSameKey() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (201, Self.made)
        RoleMac.unsigned = [Self.path]
        do {
            _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { _ in })
            XCTFail("an unsigned 201 read as made")
        } catch let p as KhaytAPIClient.DuplicateProblem {
            XCTAssertEqual(p, .unknown)
        }
        XCTAssertEqual(keys.count, KhaytAPIClient.duplicateTries)
        XCTAssertEqual(Set(keys.compactMap { $0 }).count, 1, "one key for every try")
        let nonces = RoleMac.nonces.filter { $0.name == Self.path }.map(\.nonce)
        XCTAssertEqual(Set(nonces).count, nonces.count, "a fresh nonce each try")
        XCTAssertNotNil(api.pendingRoute(form: DuplicateAsk.form("J-1")), "kept: it may have been made")
        // Save again: the SAME request, the same key; the Mac replays, signed.
        RoleMac.unsigned = []
        let made = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { _ in })
        XCTAssertEqual(made.id, "J-9")
        XCTAssertEqual(Set(keys.compactMap { $0 }).count, 1, "never a second job")
    }

    func testALostAnswerKeepsTheKeyAndADifferentRequestWaits() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (500, #"{"error":"boom"}"#)
        do { _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { _ in }) } catch {}
        do {
            _ = try await api.duplicateJob("J-1", change: .init(project: "Other"), isQuote: false, pause: { _ in })
            XCTFail("a different request went while the first is unanswered")
        } catch let p as KhaytAPIClient.DuplicateProblem {
            XCTAssertEqual(p, .refused(L10n.tr("route.pending_differs")))
        }
    }

    /// The next day the form's own due date has moved, so only the held try
    /// can be the same request: its bytes and its key, not the form's.
    func testAskAgainSendsTheHeldRequestItself() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (500, #"{"error":"boom"}"#)
        let change = DuplicateAsk.Change(project: "Arm 2", dueDate: "2026-12-29", machineId: "M-1")
        do { _ = try await api.duplicateJob("J-1", change: change, isQuote: false, pause: { _ in }) } catch {}
        let held = try XCTUnwrap(api.pendingRoute(form: DuplicateAsk.form("J-1")))
        XCTAssertEqual(DuplicateAsk.asked(held), change, "the sheet shows what was sent")
        // Asked again, still nothing: held as it was, its first time kept.
        do { _ = try await api.duplicateAgain("J-1", pause: { _ in }); XCTFail() }
        catch let p as KhaytAPIClient.DuplicateProblem { XCTAssertEqual(p, .unknown) }
        XCTAssertEqual(api.pendingRoute(form: DuplicateAsk.form("J-1")), held)
        RoleMac.answers[Self.path] = (201, Self.made)
        let made = try await api.duplicateAgain("J-1", pause: { _ in })
        XCTAssertEqual(made.id, "J-9")
        XCTAssertEqual(Set(keys.compactMap { $0 }).count, 1, "one key: the host replays")
        let bodies = RoleMac.sent.filter { $0.name == Self.path }.map(\.body)
        XCTAssertTrue(bodies.allSatisfy { $0 == bodies.first }, "exactly the same request")
        XCTAssertNil(api.pendingRoute(form: DuplicateAsk.form("J-1")))
    }

    /// The host forgets a key after 48 hours: a repeat then is a second copy.
    func testAnOldTryIsNeverSentAgain() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (201, Self.made)
        let body = Data("{}".utf8), form = DuplicateAsk.form("J-1")
        func hold(_ sentAt: Date?, _ body: Data?) {
            PendingRoutes.hold(.init(shop: api.routeShop, form: form, key: "k", digest: PendingRoutes.digest(Data("{}".utf8)),
                                     sentAt: sentAt, body: body))
        }
        let now = Date()
        for (sentAt, bytes, why) in [(now.addingTimeInterval(-25 * 3600), body, "older than a day"),
                                     (nil, nil, "held by an older app"),
                                     (now.addingTimeInterval(3600), body, "the clock was moved back")] as [(Date?, Data?, String)] {
            hold(sentAt, bytes)
            do { _ = try await api.duplicateAgain("J-1", pause: { _ in }); XCTFail(why) }
            catch let p as KhaytAPIClient.DuplicateProblem { XCTAssertEqual(p, .refused(L10n.tr("dup.held.old")), why) }
            // The form's own way in is held to it too.
            do { _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { _ in }); XCTFail(why) }
            catch let p as KhaytAPIClient.DuplicateProblem { XCTAssertEqual(p, .refused(L10n.tr("dup.held.old")), why) }
            XCTAssertNotNil(api.pendingRoute(form: form), "only the person lets it go")
        }
        XCTAssertTrue(keys.isEmpty, "nothing was sent")
        // The day's edge.
        hold(now.addingTimeInterval(-DuplicateAsk.askAgainFor), body)
        let held = try XCTUnwrap(api.pendingRoute(form: form))
        XCTAssertFalse(DuplicateAsk.mayAskAgain(held, now: now.addingTimeInterval(1)))
        XCTAssertTrue(DuplicateAsk.mayAskAgain(held, now: now.addingTimeInterval(-60)))
        // Discarded: a new request, with a key of its own.
        api.discardPendingRoute(form: form)
        _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { _ in })
        XCTAssertNotEqual(keys.compactMap { $0 }, ["k"])
        XCTAssertEqual(keys.count, 1)
    }

    /// "Look in Jobs" clears what could hide the copy.
    func testLookingForACopyAsksForTheWholeList() {
        let nav = OrdersNavigationState()
        nav.lookFor(quote: false)
        XCTAssertTrue(nav.pendingAllJobs)
        XCTAssertNil(nav.pendingStatusFilter)
        XCTAssertEqual(nav.ordersTabRequest, 1)
        nav.pendingAllJobs = false
        nav.lookFor(quote: true)
        XCTAssertFalse(nav.pendingAllJobs)
        XCTAssertEqual(nav.pendingStatusFilter, .quote)
    }

    func testABusyHostIsAskedAgainAfterItsRetryAfter() async throws {
        let api = phone()
        var tries = 0
        RoleMac.respond[Self.path] = { _ in
            tries += 1
            return tries == 1 ? (503, #"{"ok":false,"reason":"busy"}"#) : (201, Self.made)
        }
        var paused: [Double] = []
        let made = try await api.duplicateJob("J-1", change: .init(), isQuote: false, pause: { paused.append($0) })
        XCTAssertEqual(made.id, "J-9")
        XCTAssertEqual(paused, [2])
        XCTAssertEqual(Set(keys.compactMap { $0 }).count, 1)
    }

    func testASignedRefusalLetsTheKeyGoAndSaysWhy() async throws {
        let api = phone()
        RoleMac.answers[Self.path] = (409, #"{"code":"no_parts"}"#)
        do {
            _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false)
            XCTFail()
        } catch let p as KhaytAPIClient.DuplicateProblem {
            XCTAssertEqual(p, .refused(L10n.tr("dup.no_parts")))
        }
        XCTAssertNil(api.pendingRoute(form: DuplicateAsk.form("J-1")))
        XCTAssertEqual(keys.count, 1, "a refusal is final: not tried again")
    }

    func testAPhoneWithNoKeyIsToldToPairByNumber() async throws {
        let api = phone(keyed: false)
        do {
            _ = try await api.duplicateJob("J-1", change: .init(), isQuote: false)
            XCTFail()
        } catch let p as KhaytAPIClient.DuplicateProblem {
            XCTAssertEqual(p, .refused(L10n.tr("dup.needs_key")))
        }
        XCTAssertTrue(keys.isEmpty, "nothing sent with the PIN alone")
    }

    // MARK: - The menu item (§5, capability)

    func testTheMenuOffersDuplicateOnlyAfterTheHostSaidSoSigned() async throws {
        let api = phone()
        XCTAssertFalse(api.mayDuplicate(isQuote: false), "nothing said yet")
        can(["devices", DuplicateAsk.capability])
        RoleMac.unsigned = ["GET /api/devices/self"]
        await api.learnDuplicates()
        XCTAssertFalse(api.mayDuplicate(isQuote: false), "an unsigned 'can' is not believed")
        RoleMac.unsigned = []
        await api.learnDuplicates()
        XCTAssertTrue(api.mayDuplicate(isQuote: false))
        XCTAssertTrue(api.mayDuplicate(isQuote: true), "a manager may copy a quote (quote:write)")
        // Sticky: a stripped answer cannot turn it off; a verified one without it does.
        api.askedDuplicates = nil
        can(["devices"])
        RoleMac.unsigned = ["GET /api/devices/self"]
        await api.learnDuplicates()
        XCTAssertTrue(api.mayDuplicate(isQuote: false))
        RoleMac.unsigned = []
        api.askedDuplicates = nil
        await api.learnDuplicates()
        XCTAssertFalse(api.mayDuplicate(isQuote: false))
    }

    func testAnOperatorCopiesJobsButNotQuotes() async throws {
        let api = phone(role: "operator")
        can([DuplicateAsk.capability])
        await api.learnDuplicates()
        XCTAssertTrue(api.mayDuplicate(isQuote: false))
        XCTAssertFalse(api.mayDuplicate(isQuote: true), "a new quote is pricing (quote:write)")
    }

    func testAnotherHostsWordDoesNotCount() async throws {
        let api = phone()
        can([DuplicateAsk.capability])
        await api.learnDuplicates()
        XCTAssertTrue(api.mayDuplicate(isQuote: false))
        settings?.macIdentityKey = "another-mac"
        XCTAssertFalse(api.mayDuplicate(isQuote: false))
    }

    // MARK: - The sheet

    func testTheSheetSendsOnlyWhatThePersonChanged() {
        let order = QueueOrder(id: "J-1", project: "Arm", client: nil, status: "pending", machine: nil, machineId: nil,
                               dueDate: nil, priority: nil)
        let sheet = DuplicateJobSheet(order: order, isQuote: false, machines: [], currency: "SAR")
        XCTAssertEqual(sheet.change, DuplicateAsk.Change(), "the name as it was is not sent")
        XCTAssertEqual(DuplicateJobSheet.day(Date(timeIntervalSince1970: 1_797_768_000)), "2026-12-20")
    }
}

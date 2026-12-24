import AppKit
import Foundation
import JavaScriptCore
import SwiftUI
import Testing
import KhaytCore
@testable import KhaytApp

/// WHAT KHAYT READ OUT OF ITS OWN FILES IS NO LOSS (beta.49, Dec 24 2026).
///
/// The Mac marks the models it looked at and reads their figures again, without a new version. Each launch's
/// first sync took the marks off and told the shop about 2,000 "replaced" models, until the notice held
/// more than the window could draw.
extension SendMergesFirstTests {

    nonisolated static func models(_ b: Book) -> [Book] {
        guard case .array(let a)? = b["printFiles"] else { return [] }
        return a.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }
    nonisolated static func eachModel(_ b: inout Book, _ change: (Int, inout Book) -> Void) {
        b["printFiles"] = .array(models(b).enumerated().map { i, m in var m = m; change(i, &m); return .object(m) })
    }
    /// `n` models, every one read by an older build.
    nonisolated static func library(_ n: Int) -> (inout Book) -> Void {
        { book in
            book["printFiles"] = .array((0..<n).map { i in
                .object(["id": .string("PF-\(i)"), "name": .string("Model \(i)"), "rev": .number(3), "updatedAt": .string(made),
                         "contentHash": .string("hash-\(i)"), "tags": .array([]),
                         "sourceFile": .object(["name": .string("m\(i).3mf"), "ext": .string("3mf")]),
                         "parsed": .object(["printTimeMins": .number(60), "filamentGrams": .number(20), "platesRead": .number(1)])])
            })
        }
    }
    /// What a launch does: look for photos, read the figures again. No new version, as the app writes them.
    nonisolated static func launch(_ b: inout Book) {
        var figures: [String: [String: JSONValue]] = [:], ext: [String: String] = [:]
        eachModel(&b) { i, m in
            guard case .string(let id)? = m["id"] else { return }
            if m["photoLookedFor"] == nil { m["photoLookedFor"] = .string("2026-12-24T10:00:00.000Z") }
            figures[id] = ["printTimeMins": .number(60), "filamentGrams": .number(i % 2 == 0 ? 20 : 21), "slicer": .string("Orca")]
            ext[id] = "3mf"
        }
        Shop.applySlicerFigures(figures, extOf: ext, to: &b)
    }
    static func launch(_ b: Bench) async throws {
        try await StoreWriter.updateOffMain(.shipped, recordingDeletes: false) { SendMergesFirstTests.launch(&$0) }
    }
    static func marked(_ b: Book) -> Int { models(b).filter { $0["photoLookedFor"] != nil }.count }

    @Test("three launches: the marks and figures stay, nothing is told, and nothing is sent for them")
    func launches() async throws {
        try await Self.bench(Self.library(60)) { b in
            for _ in 0..<3 {
                try await Self.launch(b)
                let read = Self.models(await b.book)
                #expect(await b.sync() == nil)
                #expect(Self.models(await b.book) == read, "the sync took a reading away")
            }
            #expect(Self.marked(await b.book) == 60)
            #expect(b.kept.isEmpty, "\(b.kept.count)")
            #expect(b.shop.syncLossNotice == nil)
            #expect(!b.cloud.log.contains { $0.hasPrefix("P") }, "\(b.cloud.log)")
        }
    }

    @Test("one renamed model and one payment among thousands of readings: both told, and only they")
    func stillTold() async throws {
        try await Self.bench(Self.library(3_000)) { b in
            let a = try await b.other()
            Self.eachModel(&a.book) { i, m in
                guard i == 1_234 else { return }
                m["name"] = .string("Theirs"); m["rev"] = .number(5); m["updatedAt"] = .string(Self.late)
            }
            a.edit("INV-2026-0042", Self.early, Self.note("one")); a.edit("INV-2026-0042", Self.early, Self.note("two"))
            try await a.send()
            try await Self.launch(b)
            _ = try await StoreWriter.updateRecordOffMain(.shipped, collection: "printFiles", id: "PF-1234") { $0["name"] = .string("Ours") }
            try await b.edit { Self.pay(&$0) }
            #expect(await b.sync() == nil)
            #expect(Set(b.kept.map(\.recordId)) == ["PF-1234", "INV-2026-0042"], "\(b.kept.count)")
            #expect(b.kept.count == 2)
            #expect(b.kept.contains { $0.money?.map(\.amount) == [100] })
            #expect(Set(b.shop.syncLossNotice?.losses.map(\.recordId) ?? []) == ["PF-1234", "INV-2026-0042"])
            #expect(Self.marked(await b.book) == 3_000)
        }
    }

    @Test("models the desktop read, read again here, beside news from the cloud: nothing told")
    func readByTheDesktop() async throws {
        try await Self.bench({ book in
            Self.library(20)(&book)
            Self.eachModel(&book) { _, m in
                m["parsed"] = .object(["printTimeMins": .number(60), "filamentGrams": .number(20), "plateScan": .number(3)])
            }
        }) { b in
            let a = try await b.other()
            a.edit("INV-2026-0043", Self.early, Self.note("news")); try await a.send()
            try await StoreWriter.updateOffMain(.shipped, recordingDeletes: false) { root in
                var figures: [String: [String: JSONValue]] = [:], ext: [String: String] = [:]
                for i in 0..<20 {
                    // `platesRead` as the reader always writes it (`mark`, KhaytEngine.slicerFigures).
                    figures["PF-\(i)"] = ["printTimeMins": .number(60), "filamentGrams": .number(20), "source": .string("slicer"),
                                          "filamentCost": .number(4), "platesRead": .number(Shop.platesReadVersion)]
                    ext["PF-\(i)"] = "3mf"
                }
                Shop.applySlicerFigures(figures, extOf: ext, to: &root)
            }
            let read = Self.models(await b.book)
            #expect(await b.sync() == nil)
            #expect(b.kept.isEmpty, "\(b.kept.count)")
            #expect(Self.models(await b.book) == read)
        }
    }

    @Test("WhatsApp reports on customers, beside news from the cloud: they stay, and nothing is told; a changed phone number is")
    func whatsAppReports() async throws {
        @Sendable func customers(_ status: String) -> JSONValue {
            .array((0..<6).map { i in
                .object(["id": .string("C-\(i)"), "name": .string("Customer \(i)"), "rev": .number(2), "updatedAt": .string(SendMergesFirstTests.made),
                         "commLog": .array([.object(["messageId": .string("wamid.\(i)"), "text": .string("Ready"), "status": .string(status)])])])
            })
        }
        try await Self.bench({ $0["clients"] = customers("sent") }) { b in
            for round in 0..<2 {
                let a = try await b.other()
                a.edit("INV-2026-0043", Self.early, Self.note("news \(round)")); try await a.send()
                try await StoreWriter.updateOffMain(.shipped, recordingDeletes: false) { $0["clients"] = customers("read") }
                #expect(await b.sync() == nil)
                #expect(b.kept.isEmpty, "\(b.kept.count)")
                #expect(await b.book["clients"] == customers("read"))
            }
            let a = try await b.other()
            if case .array(var rows)? = a.book["clients"], case .object(var c) = rows[3] {
                c["phone"] = .string("+966500000000"); c["rev"] = .number(9); rows[3] = .object(c); a.book["clients"] = .array(rows)
            }
            try await a.send()
            _ = try await StoreWriter.updateRecordOffMain(.shipped, collection: "clients", id: "C-3") { $0["name"] = .string("Sara") }
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.recordId) == ["C-3"])
        }
    }

    // MARK: - A desktop, by its own files

    /// The desktop as released: its files from `lib/`, or from the folder `KHAYT_DESKTOP_LIB` names.
    @MainActor final class Desktop {
        let js: JSContext
        var failed: String?
        init(_ book: Book) throws {
            js = try #require(JSContext())
            var root = URL(fileURLWithPath: #filePath)
            for _ in 0..<5 { root.deleteLastPathComponent() }
            let lib = ProcessInfo.processInfo.environment["KHAYT_DESKTOP_LIB"].map { URL(fileURLWithPath: $0) } ?? root.appending(path: "lib")
            js.exceptionHandler = { c, e in c?.setObject(e?.toString(), forKeyedSubscript: "failed" as NSString) }
            js.evaluateScript("var window = globalThis;")
            for f in ["store-validate", "stock-ledger", "expense-book", "sync", "cloud-inbox", "cloud-outbox"] {
                js.evaluateScript(try String(contentsOf: lib.appending(path: f + ".js"), encoding: .utf8))
            }
            // Agreed on this book, as after any sync.
            js.evaluateScript("var book = \(try Self.text(book)); KhaytSync.seedIndex(book); KhaytSync.markSynced(book);")
            try check()
        }
        static func text(_ v: Book) throws -> String { String(decoding: try JSONEncoder().encode(v), as: UTF8.self) }
        func check() throws { if let e = js.objectForKeyedSubscript("failed"), !e.isUndefined { throw Failure(why: e.toString()) } }
        struct Failure: Error { let why: String }
        func run(_ script: String) throws -> String {
            let out = js.evaluateScript(script)
            try check()
            return out?.toString() ?? ""
        }
        /// Every save stamps what changed, a figure read again too.
        func save(_ change: String) throws { _ = try run("(function (book) { \(change) })(book); KhaytSync.stampChanges(book); ''") }
        /// Pulls the cloud; how many of its own edits it would report as lost.
        func pull(_ cloud: Book) throws -> Int {
            Int(try run("var got = KhaytCloudInbox.merge(book, \(try Self.text(cloud))); book = got.store; KhaytSync.seedIndex(book); String(KhaytSync.lossesFromConflicts(got.conflicts, book).length)")) ?? -1
        }
        func outgoing(_ cloud: Book) throws -> Book? {
            let json = try run("var out = KhaytCloudOutbox.changesToSend(book, \(try Self.text(cloud))); KhaytSync.markSynced(book, undefined, { changesOnly: true }); out.deltas.length ? JSON.stringify(out) : ''")
            return json.isEmpty ? nil : try JSONDecoder().decode(Book.self, from: Data(json.utf8))
        }
        var book: Book { get throws { try JSONDecoder().decode(Book.self, from: Data(try run("JSON.stringify(book)").utf8)) } }
    }

    @Test("beside the desktop, which stamps what it reads: nothing told on either side, both settle, a person's edit is told")
    func besideTheDesktop() async throws {
        try await Self.bench(Self.library(40)) { b in
            let d = try Desktop(try await b.cloud.book(b.engine))
            @MainActor func exchange() async throws -> Int {
                #expect(await b.sync() == nil)
                let lost = try d.pull(try await b.cloud.book(b.engine))
                if let wire = try d.outgoing(try await b.cloud.book(b.engine)) {
                    b.cloud.chain.append((b.cloud.head + 1, try SyncCrypto.seal(wire, dek: Self.dek)))
                }
                #expect(await b.sync() == nil)
                return lost
            }
            // Both read every file again: the desktop saves once, and all of them get a new version.
            try await Self.launch(b)
            try d.save("book.printFiles.forEach((r) => { r.parsed = Object.assign({}, r.parsed, { plateScan: 3, filamentGrams: 22 }); });")
            for round in 0..<3 {
                #expect(try await exchange() == 0, "round \(round): the desktop told of a loss")
                #expect(b.kept.isEmpty, "round \(round): \(b.kept.count) told here")
                try await Self.launch(b)
            }
            let settled = b.cloud.head
            _ = try await exchange()
            #expect(b.cloud.head == settled, "still sending: \(b.cloud.log.suffix(6))")
            let mine = Self.models(await b.book), theirs = Self.models(try d.book)
            #expect(mine.map { $0["rev"] } == theirs.map { $0["rev"] })
            #expect(mine.allSatisfy { $0["rev"] == .number(4) }, "the Mac raised a version for a reading")
            #expect(Self.marked(await b.book) == 40)

            // The same model renamed on both, the desktop's two versions ahead.
            try d.save("book.printFiles[7].name = 'Desk';"); try d.save("book.printFiles[7].name = 'Desk 2';")
            _ = try await StoreWriter.updateRecordOffMain(.shipped, collection: "printFiles", id: "PF-7") { $0["name"] = .string("Mac") }
            if let wire = try d.outgoing(try await b.cloud.book(b.engine)) {
                b.cloud.chain.append((b.cloud.head + 1, try SyncCrypto.seal(wire, dek: Self.dek)))
            }
            #expect(await b.sync() == nil)
            #expect(b.kept.map(\.recordId) == ["PF-7"])
            #expect(b.shop.syncLossNotice?.losses.map(\.recordId) == ["PF-7"], "kept on disk, and said at once")
        }
    }

    // MARK: - Copies already kept

    nonisolated static func loss(_ i: Int, only reading: Bool) -> SyncLoss {
        let mine: Book = ["id": .string("PF-\(i)"), "name": .string("Model \(i)"), "contentHash": .string("h"), "rev": .number(3),
                          "photoLookedFor": .string("x")]
        var theirs = mine
        theirs["photoLookedFor"] = nil
        if !reading { theirs["name"] = .string("Renamed \(i)") }
        return SyncLoss(kind: .replaced, collection: "printFiles", recordId: "PF-\(i)", record: .object(mine), replacedBy: .object(theirs))
    }

    @Test("10,000 kept copies of readings and three edits: the three are told, the files stay, and a reload does not read them again")
    func alreadyKept() async throws {
        try await Self.bench { b in
            let store = StoreReader.Build.shipped.storeURL
            let file = SyncLosses.fileURL(for: store)
            try SyncLosses.keep((0..<10_000).map { Self.loss($0, only: $0 % 4_000 != 0) }, at: file)
            await b.shop.load(b.shop.source)
            #expect(b.shop.syncLossNotice?.losses.map(\.recordId) == ["PF-0", "PF-4000", "PF-8000"])
            #expect(SyncLosses.read(file)?.losses.count == 10_000)
            #expect(SyncLosses.keptKeys(for: store).count == SyncLosses.read(file)?.losses.compactMap(\.key).count)
            let again = ContinuousClock().measure { _ = SyncLosses.unreviewed(for: store) }
            #expect(again < .milliseconds(100), "\(again)")
        }
    }

    @Test("10,000 real losses: the sheet opens in time, with money first and 300 rows at most")
    func sheetOpens() async throws {
        try await Self.bench { b in
            let job = SyncLoss(kind: .replaced, collection: "printLog", recordId: "INV-2026-0043", record: .object(["id": .string("INV-2026-0043")]), replacedBy: nil)
            let losses = (0..<10_000).map { Self.loss($0, only: false) } + [job]
            let shown = SyncLossesSheet.shown(losses)
            #expect(shown.count == SyncLossesSheet.most)
            #expect(shown.first?.recordId == "INV-2026-0043", "a job before the models")
            #expect(SyncLossesSheet.shown(Array(losses.prefix(5))) == Array(losses.prefix(5)), "a short list keeps its order")
            b.shop.syncLossNotice = SyncLossNotice(files: [], losses: losses)
            let took = ContinuousClock().measure {
                let view = NSHostingView(rootView: SyncLossesSheet(shop: b.shop))
                view.frame = NSRect(x: 0, y: 0, width: 620, height: 700)
                view.layoutSubtreeIfNeeded()
            }
            #expect(took < .seconds(3), "\(took)")
            for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
                await b.shop.words.load(lang, engine: b.engine)
                let line = b.shop.words.callIt("mac.losses_more", ["n": .number(9_701)])
                #expect(line != "mac.losses_more" && !line.contains("{n}"), "\(lang): \(line)")
            }
        }
    }
}

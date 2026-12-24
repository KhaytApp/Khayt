import Foundation
import KhaytCore
import os

/// PHONE JOBS NUMBERED ON THIS MAC INSTEAD (adopt; Dev Hub for Turki, Dec 20;
/// Figma 399:151, the desktop's 396:151 and #3497).
///
/// A job a phone made offline waits for the computer it names. When that
/// computer is no longer used, the shop may number its jobs here, from this
/// Mac's counter: Settings › Invoices › Invoice numbering lists them
/// (`InvoiceAdoptBlock`). The rule (which jobs, a day's wait, oldest first, the
/// computer's name) is KhaytCore `OwedAdopt`, held to the desktop's vectors.
///
/// ── FIRST SIGHT IS THIS MAC'S OWN ───────────────────────────────────────
///
/// A job is offered a day after THIS Mac first saw it waiting (Fable on #3497),
/// never a day after the phone made it. That record is `{ job id: ms }` in this
/// Mac's own file beside the book (`mac-owed-first-seen.json`, 0600, written
/// through a temporary file and a swap), never in the book: a book is the same
/// on every computer, first sight is not. Brought up to date on every load
/// (`noteOwedSeen`) and again inside the numbering write. A missing or
/// unreadable file is an empty record: every waiting job is then first seen
/// now, so nothing becomes adoptable sooner by losing it.
///
/// The file names the Mac that wrote it (`computer`, this Mac's
/// `linkedComputerId`). Beside the book it can travel with a copied folder to
/// another Mac; a file naming a different Mac, or none, is read as empty there,
/// so every job starts its day there from now (Fable on #3501).
///
/// ── THE ASK NAMES THE NUMBERS, AND THE WRITE GIVES EXACTLY THOSE ────────
///
/// `adoptPreview` runs the rule on a copy for the ask to name the numbers;
/// `adopt` runs it again inside the write, on the book as it is on disk, and
/// writes nothing unless it gives exactly those (`.changed`, and the shop is
/// asked again), as the desktop's op `adopt` with `expect`.
extension Shop {

    nonisolated static let owedSeenFileName = "mac-owed-first-seen.json"
    nonisolated static let adoptLog = Logger(subsystem: "app.khayt.mac", category: "invoice-adopt")

    nonisolated static func owedSeenURL(_ storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: owedSeenFileName)
    }

    /// The record as written (`{ computer, seen: { id: ms } }`); empty when absent, unreadable,
    /// or written by another Mac (`computer` not this one's, or missing).
    nonisolated static func readOwedSeen(_ url: URL, computer: String = linkedComputerId()) -> [String: Double] {
        guard owedSeenOwner(url) == computer, let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
        return OwedAdopt.seenRecord(o["seen"])
    }

    /// Which Mac wrote the record; nil when absent, unreadable or unnamed.
    nonisolated static func owedSeenOwner(_ url: URL) -> String? {
        guard let data = try? Data(contentsOf: url),
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data),
              case .string(let c)? = o["computer"] else { return nil }
        return c
    }

    nonisolated static func writeOwedSeen(_ seen: [String: Double], to url: URL,
                                          computer: String = linkedComputerId()) throws {
        // lock: system — this Mac's own first-sight record beside the book, never the book or the
        // shop's files; the one removal is this write's own half-written copy.
        let dir = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tmp = dir.appending(path: UUID().uuidString + "-" + owedSeenFileName)
        let body = JSONValue.object(["computer": .string(computer), "seen": .object(seen.mapValues(JSONValue.number))])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard FileManager.default.createFile(atPath: tmp.path, contents: try encoder.encode(body),
                                             attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        do {
            _ = try FileManager.default.replaceItemAt(url, withItemAt: tmp)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            throw error
        }
    }

    nonisolated static func nowMs(_ date: Date = Date()) -> Double { (date.timeIntervalSince1970 * 1000).rounded(.down) }

    /// On every load: note the jobs waiting on another computer this Mac has not
    /// seen before, and forget the ones no longer waiting. Written only when it changed.
    func noteOwedSeen(_ root: [String: JSONValue], build: StoreReader.Build?) {
        guard let build else { owedSeen = [:]; return }
        let url = Self.owedSeenURL(build.storeURL)
        let me = Self.linkedComputerId()
        let marked = OwedAdopt.markSeen(Self.readOwedSeen(url, computer: me), book: root, me: me, now: Self.nowMs())
        // Another Mac's record (a copied folder) is replaced by this Mac's own at once.
        let foreign = FileManager.default.fileExists(atPath: url.path) && Self.owedSeenOwner(url) != me
        if marked.changed || foreign {
            do { try Self.writeOwedSeen(marked.seen, to: url) } catch {
                Self.adoptLog.error("first-sight record not written: \(String(describing: error), privacy: .public)")
            }
        }
        if owedSeen != marked.seen { owedSeen = marked.seen }
    }

    /// The shop's linked-folder entries, which name each computer. Read here, by the
    /// app: the rules never see `printLibrary` (RuleSettingsGuardTests).
    var linkedEntries: [JSONValue] {
        guard case .object(let l)? = settingsDict["printLibrary"], case .array(let rows)? = l["linked"] else { return [] }
        return rows
    }

    /// The book as the rules read it: settings, jobs, customers.
    var adoptBook: [String: JSONValue] {
        ["settings": settingsValue, "printLog": .array(orderRows), "clients": .array(clientRows)]
    }

    /// The computers whose phone jobs wait here (`OwedAdopt.adoptable`).
    func adoptRows(now: Date = Date()) -> [OwedAdopt.Row] {
        OwedAdopt.adoptable(adoptBook, me: Self.linkedComputerId(), now: Self.nowMs(now), seen: owedSeen,
                            linked: linkedEntries)
    }

    /// The numbers `row`'s ready jobs would be given now: the rule run on a copy.
    func adoptPreview(_ row: OwedAdopt.Row, now: Date = Date()) async -> [String] {
        guard let engine else { return [] }
        var book = adoptBook
        let year = Calendar.book.component(.year, from: now)
        let given = try? await OwedAdopt.adopt(&book, me: Self.linkedComputerId(), computer: row.computer,
                                               ids: row.readyIds, year: year, now: Self.nowMs(now), seen: owedSeen,
                                               number: Self.adoptNumberer(engine, me: Self.linkedComputerId(), now: now))
        return given?.map(\.number) ?? []
    }

    /// `by`: this Mac, and `now`: the moment, stamped on each number given (`numberedBy`,
    /// `issuedAt`, `issueDate`), so a computer that comes back and numbers the same job too
    /// loses to this one wherever the two meet (InvoiceNumberOwed.keepNumbers, Dec 21).
    nonisolated static func adoptNumberer(_ engine: KhaytEngine, me: String, now: Date) -> InvoiceNumberOwed.Numberer {
        invoiceNumberer(engine, road: .adopted, now: now, by: me)
    }

    enum AdoptOutcome: Equatable {
        /// Numbered, in order.
        case done([OwedAdopt.Given])
        /// What the write would give is not what the shop was shown: nothing numbered.
        case changed
        /// Nothing was written.
        case failed
        /// This operator may not, in the Mac's own words.
        case refused(String)
    }

    /// Why whoever is here may not number them here; nil when they may.
    var adoptRefusal: String? {
        guard canWrite, lockAllows("settings", "edit") else {
            return words.callIt(needsSignIn ? "mac.lock_sign_in_first" : "mac.lock_not_allowed")
        }
        return nil
    }

    private struct AdoptChanged: Error {}

    /// Number `ids`, the jobs owed by `computer`, here, if and only if the write gives
    /// exactly `expect` (the numbers the shop was shown). Inside this Mac's write, on
    /// the book as it is on disk; the first-sight record is brought up to date in the
    /// same pass and written after.
    func adopt(computer: String, ids: [String], expect: [String], now: Date = Date()) async -> AdoptOutcome {
        if let refused = adoptRefusal { return .refused(refused) }
        guard permitted("settings", "edit") else { return .refused(moveProblem ?? words.callIt("mac.lock_not_allowed")) }
        guard let build = source.build, let engine else { return .failed }
        let me = Self.linkedComputerId()
        let at = Self.nowMs(now)
        let year = Calendar.book.component(.year, from: now)
        let url = Self.owedSeenURL(build.storeURL)
        let box = AdoptBox()
        let foreign = FileManager.default.fileExists(atPath: url.path) && Self.owedSeenOwner(url) != me
        do {
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) }
            ) { root in
                let marked = OwedAdopt.markSeen(Self.readOwedSeen(url, computer: me), book: root, me: me, now: at)
                box.seen = marked.changed || foreign ? marked.seen : nil
                let given = try await OwedAdopt.adopt(&root, me: me, computer: computer, ids: ids, year: year,
                                                      now: at, seen: marked.seen,
                                                      number: Self.adoptNumberer(engine, me: me, now: now))
                guard given.map(\.number) == expect, !given.isEmpty else { throw AdoptChanged() }
                box.given = given
                // The ones just numbered are no longer waiting: out of the record in the same pass.
                let after = OwedAdopt.markSeen(marked.seen, book: root, me: me, now: at)
                box.seen = marked.changed || after.changed || foreign ? after.seen : nil
            }
        } catch is AdoptChanged {
            if let seen = box.seen { try? Self.writeOwedSeen(seen, to: url, computer: me) }
            await load(source)
            return .changed
        } catch {
            Self.adoptLog.error("adopt not written: \(String(describing: error), privacy: .public)")
            return .failed
        }
        if let seen = box.seen { try? Self.writeOwedSeen(seen, to: url, computer: me) }
        await load(source)
        return .done(box.given)
    }
}

/// What the write found, carried out of its closure.
private final class AdoptBox: @unchecked Sendable {
    var given: [OwedAdopt.Given] = []
    var seen: [String: Double]?
}

import Foundation
import CryptoKit

/// Changing a shop's book — on whichever device is holding it.
///
/// Three rules, and each is a failure this app would otherwise have.
///
/// **It never decrypts.** The secrets on disk are already `__enc__` strings, so
/// an edit to some other field carries them through untouched and SafeStorage is
/// never involved. Decrypting to re-encrypt would put a working credential one
/// bad round trip away from being unreadable, for no gain. What that buys is
/// paid for by `StoreRoundTripTests`, which proves a whole store survives the
/// JSON decode and encode value for value — because if it did not, every
/// record's fingerprint would move and `stampChanges` would push the entire book
/// to the cloud as changes nobody made.
///
/// **It reads from disk, inside the write.** Never from anything this app is
/// already holding. `store-io`'s `updateStoreOnDisk` learned this the hard way:
/// a read taken outside the write means a second caller works from the state
/// before the first change and puts it back.
///
/// **It writes only while it owns the book.** Ownership is checked before the
/// read and again immediately before the swap, so the window in which Electron
/// could take over is the width of one serialisation rather than a whole edit.
public enum StoreWriter {

    /// Told after every successful write, with the store that was written.
    ///
    /// ── WHY A HOOK HERE AND NOT A CALL AT EACH WRITE ─────────────────────
    ///
    /// Twenty-one places in `Shop` change the book, each followed by its own
    /// reload. Automatic sync has to hear about all of them and about the
    /// twenty-second somebody adds next month — and a trigger a new write path
    /// can simply forget to call is the shape of bug this repo keeps finding:
    /// correct code with no caller.
    ///
    /// `atomicWrite` is the one place every write actually lands, both the
    /// synchronous `update` and the async one, so hearing about it here cannot
    /// be bypassed by adding a path. Fired only after the swap succeeds: a
    /// refused or failed write did not change the book and must not schedule a
    /// push of something that is not there.
    ///
    /// Hopped to the main actor because the synchronous `update` is not on it
    /// and the listener — `Shop` — is.
    @MainActor public static var didWrite: (@MainActor (URL) -> Void)?

    /// Matches `MAX_STORE_BYTES` in lib/store-io.js. Every safety net — the
    /// daily backup, the iCloud copy, the pre-update snapshot — is built to that
    /// number, so writing past it produces a store nothing can protect.
    public static let maxStoreBytes = 50_000_000

    public enum Refusal: Error, CustomStringConvertible {
        case notOurs(String)
        case tooLarge(Int)
        case unreadable(String)

        public var description: String {
            switch self {
            case .notOurs(let who):
                return "\(who). Nothing was changed — only the app that owns the book may write to it."
            case .tooLarge(let n):
                return "That change would make the store \(n) bytes, past the \(maxStoreBytes) "
                     + "every backup is built to hold. Nothing was written."
            case .unreadable(let why):
                return "Could not read the store to change it: \(why)"
            }
        }
    }

    /// The same, addressed by path.
    ///
    /// Not a convenience: it is the seam the tests need. Everything below runs
    /// against a copy of a real store in a temp directory, because a write path
    /// whose only trial run was on a shop's live book has not been tested, it
    /// has been risked.
    /// `settings.bookId` — which shop this book is, for each device's yes to a
    /// connector (`ConnectorOutbox.connectorShopKey`, #3020) — is written ONCE
    /// and never replaced. Whatever a write did to settings (a lib rule that
    /// rebuilt them, a phone's or the cloud's merge, a save from a window), a
    /// valid id the book had going in is the id it has coming out. A book
    /// with none, or with one that is not a UUID, may be given one. A RESTORE
    /// does not come through here: it takes the backup's id, as the desktop's
    /// does, so another shop's id is never carried into a different book.
    public static func keepBookId(before: [String: JSONValue], after: inout [String: JSONValue]) {
        guard case .object(let was)? = before["settings"], case .string(let id)? = was["bookId"],
              id.range(of: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                       options: .regularExpression) != nil,
              case .object(var now)? = after["settings"], now["bookId"] != .string(id) else { return }
        now["bookId"] = .string(id)
        after["settings"] = .object(now)
    }

    public static func update(storeURL url: URL,
                       owns: () -> Bool,
                       whoHasIt: () -> String?,
                       recordingDeletes: Bool = true,
                       mutate: (inout [String: JSONValue]) throws -> Void) throws {
        try serialised {
            try readModifyWrite(storeURL: url, owns: owns, whoHasIt: whoHasIt,
                                recordingDeletes: recordingDeletes, mutate: mutate)
        }
    }

    /// `update`, also showing `written` the book as read and as it is about to
    /// be written (after the stamping and the tombstones), inside the write,
    /// before the swap. The phone keeps its list of edits waiting to send from
    /// it (B2). Throwing from it writes nothing. A name of its own: a defaulted
    /// closure before `mutate` took the callers' trailing closures.
    public static func updateNoting(storeURL url: URL,
                       owns: () -> Bool,
                       whoHasIt: () -> String?,
                       recordingDeletes: Bool = true,
                       written: ([String: JSONValue], [String: JSONValue]) throws -> Void,
                       mutate: (inout [String: JSONValue]) throws -> Void) throws {
        try serialised {
            try readModifyWrite(storeURL: url, owns: owns, whoHasIt: whoHasIt,
                                recordingDeletes: recordingDeletes, written: written, mutate: mutate)
        }
    }

    /// Marks a thread that is inside a read-modify-write (debug check only).
    private static let insideWriteKey = "khayt.store-writer.inside-write"

    /// The read-modify-write itself. Only ever run inside `serialised`.
    private static func readModifyWrite(storeURL url: URL,
                                        owns: () -> Bool,
                                        whoHasIt: () -> String?,
                                        recordingDeletes: Bool,
                                        announce: Bool = true,
                                        written: ([String: JSONValue], [String: JSONValue]) throws -> Void = { _, _ in },
                                        mutate: (inout [String: JSONValue]) throws -> Void) throws {
        // Never a write from inside a write: the outer one would save its
        // older copy over this one's change (see `chain`).
        let thread = Thread.current.threadDictionary
        assert(thread[insideWriteKey] == nil,
               "StoreWriter: a write from inside a write — the outer write will save over it")
        thread[insideWriteKey] = true
        defer { thread.removeObject(forKey: insideWriteKey) }
        guard owns() else {
            throw Refusal.notOurs(whoHasIt() ?? "Another app owns this book")
        }

        let (_, read, fromRollback) = try readBookNoting(url)
        var root = read

        let before = root
        try mutate(&root)
        // A secret's stray copy never survives a write (`StoreScrub`).
        StoreScrub.dropStrays(&root)
        // Nor does a writer lose or change the shop's id (`keepBookId`).
        keepBookId(before: before, after: &root)
        if recordingDeletes {
            reviveUnderNewIds(before: before, after: &root)
            recordDeletions(before: before, after: &root)
            stampChanged(before: before, after: &root)
        }

        let next = try JSONValue.encode(root)
        guard next.count <= maxStoreBytes else { throw Refusal.tooLarge(next.count) }

        // Asked again, as late as it can be. Electron takes ownership on startup
        // whatever it finds, so between the read and here it may have become the
        // owner; writing then would lose whatever it has since done.
        guard owns() else {
            throw Refusal.notOurs(whoHasIt() ?? "Another app took the book")
        }
        try written(before, root)
        try atomicWrite(next, to: url, keepingRollback: fromRollback, announce: announce)
    }

    /// The same, for a change that has to ask the shared JavaScript what to do.
    ///
    /// Moving a job runs `order-status` and `order-deduction` inside the write,
    /// and the engine is an actor — so the mutation suspends. It must still
    /// happen between the read and the swap, because the whole reason the read
    /// is inside the write is that a change computed from a stale copy puts the
    /// stale copy back.
    ///
    /// The ownership check after the mutation therefore matters more here, not
    /// less: the window is now a JavaScript call wide rather than a
    /// serialisation, and it is the last thing checked before the swap.
    /// `@MainActor` because its caller is, and because everything it does is
    /// either file I/O the synchronous version already does on this thread or a
    /// hop to the engine actor. Leaving it nonisolated only means handing three
    /// closures across an isolation boundary they have no reason to cross.
    /// The book as a write starts from: the bytes on disk, and what they hold.
    ///
    /// A DAMAGED BOOK WITH A GOOD ROLLBACK CAN BE SAVED OVER. The reader opens
    /// `.prev` when the book itself will not parse, and said "the next save
    /// replaces the damaged file" — but both writers read only the book, found
    /// it was not JSON and refused, so the shop was shown a book one save old
    /// and could not save anything, indefinitely. A write now starts from the
    /// same rollback the reader showed. The damaged file is kept beside the
    /// book (`….damaged-<its fingerprint>`) before anything replaces it; the bytes
    /// returned are still the damaged file's, so the compare before the swap
    /// is against what is really on disk.
    public nonisolated static func readBook(_ url: URL) throws -> (Data, [String: JSONValue]) {
        let (data, root, _) = try readBookNoting(url)
        return (data, root)
    }

    /// `readBook`, saying also whether what it returned came from `.prev`.
    ///
    /// ── THE WRITE THAT FOLLOWS MUST LEAVE `.prev` ALONE ───────────────────
    ///
    /// `atomicWrite` rolls the current book to `.prev` before it swaps the new
    /// one in. When the book is the damaged file and `.prev` is the only good
    /// copy, that replaced the good copy with the damaged one and THEN renamed:
    /// a crash or power cut between the two left a shop with two damaged files.
    /// So a write that started from the rollback is told to keep it
    /// (`keepingRollback`): the new book is good, `.prev` stays the older good
    /// one, and the write after that rolls as usual.
    public nonisolated static func readBookNoting(_ url: URL) throws
        -> (data: Data, root: [String: JSONValue], fromRollback: Bool) {
        let data: Data
        do { data = try Data(contentsOf: url) }
        catch { throw Refusal.unreadable(error.localizedDescription) }
        if let root = try? JSONValue.decode([String: JSONValue].self, from: data) { return (data, root, false) }
        let prev = url.appendingPathExtension("prev")
        guard let older = try? Data(contentsOf: prev),
              let root = try? JSONValue.decode([String: JSONValue].self, from: older) else {
            throw Refusal.unreadable("\(url.lastPathComponent) is not JSON")
        }
        // Named by what it holds, not by the time: a write that retries, and
        // every write after it until one lands, reads the same damaged file,
        // and each must find the copy already kept rather than make another.
        var hash: UInt64 = 0xcbf29ce484222325
        for byte in data { hash = (hash ^ UInt64(byte)) &* 0x100000001b3 }
        let aside = url.deletingLastPathComponent()
            .appending(path: url.lastPathComponent + ".damaged-" + String(hash, radix: 16))
        if !FileManager.default.fileExists(atPath: aside.path) {
            try? FileManager.default.copyItem(at: url, to: aside)
        }
        return (data, root, true)
    }

    /// TESTS ONLY: run between a change being worked out and the swap, so a
    /// test can move the book under it and make the change run again — the
    /// retry every caller's closure has to survive (an undo list that kept
    /// growing on each run put stock back twice). Nothing in the app sets it.
    @MainActor public static var afterMutateForTests: ((URL) -> Void)?

    /// How many of these writes are between their start and their swap. An
    /// app about to quit waits for this to reach nothing: quitting used to give
    /// the book back at once, and a save still being encoded (a second or more
    /// on a large book) then failed its ownership check or died with the
    /// process — the last edit lost, with nothing said.
    @MainActor public private(set) static var writesInFlight = 0

    @MainActor
    public static func update(storeURL url: URL,
                       owns: @Sendable () -> Bool,
                       whoHasIt: @Sendable () -> String?,
                       recordingDeletes: Bool = true,
                       mutate: (inout [String: JSONValue]) async throws -> Void) async throws {
        guard owns() else {
            throw Refusal.notOurs(whoHasIt() ?? "Another app owns this book")
        }
        writesInFlight += 1
        defer { writesInFlight -= 1 }

        // ── A CHANGE IS NEVER WRITTEN OVER ONE IT DID NOT SEE ─────────────
        //
        // `mutate` suspends (it asks the engine), and the main actor is
        // re-entrant: while it was suspended any other write could read, change
        // and save the book, and this one then saved its older copy over it.
        // Two phones syncing at once lost one phone's changes; a customer saved
        // during a cloud pull was gone when the pull finished. Found by a bug
        // hunt.
        //
        // So the book is read again just before the swap. If it moved while the
        // change was being worked out, the change is worked out AGAIN on the
        // book as it is now. Between that second read and the swap nothing
        // suspends, so no other write on this actor can land in between, and
        // an ownership check covers the other app.
        for _ in 0..<5 {
            // The read and decode, and below the bookkeeping and encode, OFF
            // the main thread: on a 15 MB book each is a second or more, and
            // `mutate` is the only part that has to be here.
            let (data, decoded, fromRollback) = try await offMain { try readBookNoting(url) }

            var root = decoded
            try await mutate(&root)
            afterMutateForTests?(url)
            let changed = root
            let next = try await offMain { () throws -> Data in
                var root = changed
                StoreScrub.dropStrays(&root)
                keepBookId(before: decoded, after: &root)
                if recordingDeletes {
                    reviveUnderNewIds(before: decoded, after: &root)
                    recordDeletions(before: decoded, after: &root)
                    stampChanged(before: decoded, after: &root)
                }
                let next = try JSONValue.encode(root)
                guard next.count <= maxStoreBytes else { throw Refusal.tooLarge(next.count) }
                return next
            }
            // Moved while we were away: start again from what is there now.
            // The compare and the swap inside the chain, so a write running
            // off the main thread (`updateOffMain`) cannot land between them.
            // ON the chain, but never waited for ON the main thread:
            // `serialised` here held the window frozen for as long as a scan's
            // whole-book write was ahead of it on the chain. `owns` and
            // `whoHasIt` are `@Sendable` for this — they read the lock file,
            // never the caller's state — so the last ownership check still
            // sits right before the swap.
            // Not escaping in fact: this waits for the chain to finish with
            // them before it returns.
            let swapped: Bool = try await withoutActuallyEscaping(owns) { owns in
                try await withoutActuallyEscaping(whoHasIt) { whoHasIt in
                    try await onChain {
                        if (try? Data(contentsOf: url)) != data { return false }
                        guard owns() else {
                            throw Refusal.notOurs(whoHasIt() ?? "Another app took the book")
                        }
                        try atomicWrite(next, to: url, keepingRollback: fromRollback)
                        return true
                    }
                }
            }
            if !swapped { continue }
            return
        }
        throw Refusal.unreadable("the book kept changing while this change was being made; try again")
    }

    // MARK: - The write chain

    /// Every read-modify-write of a book, one at a time, on any thread.
    ///
    /// ── WHY A QUEUE AND NOT "IT RUNS ON THE MAIN ACTOR" ────────────────────
    ///
    /// The rule that kept two writes from interleaving was that they all ran
    /// on the main thread, so one finished before the next began. That is
    /// also why deleting a model froze the window: a 15 MB book is decoded,
    /// changed, encoded and fsynced inside the click, and at 10,000 models
    /// that is seconds (`LibraryEditPerfTests`). Moving a write off the main
    /// thread loses the old guarantee unless something else gives it, and
    /// this is that something: the synchronous `update`, the async one's
    /// compare-and-swap, `updateOffMain` and a restore's swap all pass
    /// through this one serial queue, so a read inside one can never be
    /// overtaken by another's swap.
    ///
    /// Re-entrant, so work already on the chain that asks for it again (a
    /// read, a counter) runs inline rather than deadlocking on itself.
    ///
    /// ── NEVER WRITE FROM INSIDE A WRITE ──────────────────────────────────
    ///
    /// Re-entrancy does NOT make a nested write safe. A `StoreWriter.update`
    /// called from inside another write's `mutate` reads the book, writes
    /// its change — and then the outer write saves the copy IT read before,
    /// over it. The nested change is lost without a word. Make the change in
    /// the outer `mutate` instead. Debug builds stop on it
    /// (`readModifyWrite`).
    static let chain = DispatchQueue(label: "khayt.store-write-chain", qos: .userInitiated)
    private static let onChainKey = DispatchSpecificKey<Bool>()
    private static let chainKeyed: Void = { chain.setSpecific(key: onChainKey, value: true) }()

    /// Blocking work off the caller's thread — a dispatch queue and a
    /// continuation, never the cooperative pool (see `updateOffMain`).
    private static func offMain<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async {
                do { done.resume(returning: try work()) } catch { done.resume(throwing: error) }
            }
        }
    }

    /// Run `work` on the write chain and wait for it. Re-entrant — but never
    /// write from inside a write (see `chain`): a nested write is lost.
    public static func serialised<T>(_ work: () throws -> T) rethrows -> T {
        _ = chainKeyed
        if DispatchQueue.getSpecific(key: onChainKey) == true { return try work() }
        guard Thread.isMainThread, let watch = MainHold.watch else { return try chain.sync(execute: work) }
        // The main thread waiting here is a frozen window: the wait for the
        // chain (a scan's write ahead of it) and the whole read-modify-write.
        let start = DispatchTime.now().uptimeNanoseconds
        defer { watch.note(since: start) }
        return try chain.sync(execute: work)
    }

    /// How long the MAIN THREAD spent inside the writer — waiting for the
    /// chain and doing a whole-book read-modify-write — while a watch is on.
    ///
    /// Timed by the writer, on its own clock, rather than by asking the main
    /// thread how soon it answers: on CI the main actor is a queue of
    /// hundreds of tests, so "how late was main" measures them, not this.
    /// What it measures is exactly the stall a synchronous `update` from the
    /// main actor causes, so a guard can say "this action held the window
    /// for no whole-book write" and be right on any machine.
    ///
    /// A task-local, so only the work started under `watching` is counted —
    /// never another test's write on the same main thread — and tasks it
    /// starts (`Task { … }`) inherit it. Off, it costs one task-local read.
    public final class MainHold: @unchecked Sendable {
        public struct Reading: Sendable, Equatable {
            /// Times the main thread entered the writer.
            public var count = 0
            /// The longest of them, and all of them, in milliseconds.
            public var worstMs = 0.0
            public var totalMs = 0.0
        }
        @TaskLocal static var watch: MainHold?

        private let lock = NSLock()
        private var held = Reading()
        public init() {}

        func note(since start: UInt64) {
            let ms = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6
            lock.withLock {
                held.count += 1
                held.worstMs = max(held.worstMs, ms)
                held.totalMs += ms
            }
        }

        /// What has been held so far.
        public var reading: Reading { lock.withLock { held } }

        /// Run `body` with this watch on.
        public func watching<T>(_ body: () async throws -> T,
                                isolation: isolated (any Actor)? = #isolation) async rethrows -> T {
            try await Self.$watch.withValue(self, operation: body, isolation: isolation)
        }
    }

    /// Run `work` on the write chain and wait for it WITHOUT holding the
    /// caller's thread: a dispatch queue and a continuation, resumed once.
    ///
    /// Not a lease the main thread holds while it runs `work` itself: the
    /// main thread can be inside `chain.sync` (any synchronous `update`)
    /// behind such a lease, waiting for a chain that waits for it.
    ///
    /// ── LET GO OF `work` BEFORE WAKING THE CALLER ────────────────────────
    ///
    /// `update` hands in closures it holds under `withoutActuallyEscaping`,
    /// and the runtime traps if one is still referenced when that block
    /// ends. A dispatch block is released only AFTER it returns — so a block
    /// that resumed its caller from inside itself could still be holding
    /// `work` (and the closures it captures) when the caller woke and left
    /// the block: "closure argument was escaped in withoutActuallyEscaping
    /// block", signal 5, now and then on a loaded CI runner (Oct 2026). The
    /// closure is taken out of a box and dropped before the resume.
    static func onChain<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
        _ = chainKeyed
        let hand = Hand(work)
        return try await withCheckedThrowingContinuation { done in
            chain.async {
                let result: Result<T, any Error> = {
                    guard let work = hand.take() else { return .failure(CancellationError()) }
                    return Result { try work() }
                }()
                done.resume(with: result)
            }
        }
    }

    /// One closure, given up exactly once (`onChain`).
    private final class Hand<T>: @unchecked Sendable {
        private let lock = NSLock()
        private var work: (@Sendable () throws -> T)?
        init(_ work: @escaping @Sendable () throws -> T) { self.work = work }
        func take() -> (@Sendable () throws -> T)? {
            lock.withLock { defer { work = nil }; return work }
        }
    }

    /// The same read-modify-write as `update`, done on the write chain WITHOUT
    /// holding the caller's thread — so a caller on the main actor keeps
    /// drawing while a whole book is decoded and written.
    ///
    /// `mutate` returns what the caller needs from inside the write (the undo
    /// snapshot, the records as written), computed from the book as read
    /// inside the chain, never from a copy the caller was holding. A dispatch
    /// queue and a continuation rather than `Task.detached`: blocking file
    /// work on the cooperative pool starves it (see `PinWork`).
    public static func updateOffMain<T: Sendable>(
        storeURL url: URL,
        owns: @escaping @Sendable () -> Bool,
        whoHasIt: @escaping @Sendable () -> String?,
        recordingDeletes: Bool = true,
        announce: Bool = true,
        mutate: @escaping @Sendable (inout [String: JSONValue]) throws -> T
    ) async throws -> T {
        _ = chainKeyed
        return try await withCheckedThrowingContinuation { done in
            chain.async {
                do {
                    var out: T?
                    try readModifyWrite(storeURL: url, owns: owns, whoHasIt: whoHasIt,
                                        recordingDeletes: recordingDeletes, announce: announce) { root in
                        out = try mutate(&root)
                    }
                    // `mutate` ran (the write would have thrown otherwise).
                    done.resume(returning: out!)
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }

    /// Temp file, fsync, then swap — the same shape as `atomicWriteStoreUnsafe`.
    ///
    /// The temp name carries our pid and a fresh UUID, so a crash can orphan a
    /// temp file but no two writers can ever be handed the same path to
    /// cross-write — the failure that once left a shop with a corrupt primary,
    /// a corrupt `.prev`, and the setup wizard. The old
    /// store rolls to `.prev` first: one generation of rollback, and the file
    /// `recoverStoreRaw` reaches for when the primary will not parse.
    ///
    /// `keepingRollback` is for the one write that started from `.prev` because
    /// the book itself was damaged (`readBookNoting`): `.prev` is then the only
    /// good copy, and it is not replaced by the damaged file on the way.
    ///
    /// `announce: false` is for a write nothing on another machine needs (a
    /// derived field read from a file, written unstamped): it does not tell
    /// `didWrite`, so it starts no sync. Every other write announces.
    /// A small file of this Mac's own beside the book — the LAN server's
    /// replay memory, its webhook signatures seen — written OWNER-ONLY and
    /// whole: a 0600 temp (O_EXCL), fsync, rename(2). `Data.write(.atomic)`
    /// made them 0644, readable by every account on the Mac, and they hold
    /// what the book holds (a job's answer: customer, phone, price). No
    /// `.prev` and no sync announcement: they are not the book.
    public static func writePrivate(_ data: Data, to url: URL) throws {
        let tmp = url.deletingLastPathComponent()
            .appending(path: ".\(url.lastPathComponent).tmp.\(ProcessInfo.processInfo.processIdentifier).\(UUID().uuidString)")
        let fd = open(tmp.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, S_IRUSR | S_IWUSR)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            try handle.synchronize()
            try handle.close()
        } catch {
            try? handle.close()
            try? FileManager.default.removeItem(at: tmp)
            throw error
        }
        if rename(tmp.path, url.path) != 0 {
            let code = POSIXErrorCode(rawValue: errno) ?? .EIO
            try? FileManager.default.removeItem(at: tmp)
            throw POSIXError(code)
        }
    }

    public static func atomicWrite(_ data: Data, to url: URL, keepingRollback: Bool = false,
                                   announce: Bool = true) throws {
        let tmp = url.deletingLastPathComponent()
            .appending(path: "\(url.lastPathComponent).tmp.\(ProcessInfo.processInfo.processIdentifier).\(UUID().uuidString)")
        let fm = FileManager.default
        // ── OWNER-ONLY, FROM THE FIRST BYTE ───────────────────────────────
        //
        // The book holds every customer's name, phone and address, the shop's
        // takings and — sealed or not — its integration keys. `createFile` made
        // it 0644 (whatever the umask allowed), so any other account on the Mac
        // could read it. Created 0600 here, with O_EXCL so the name cannot be a
        // link somebody planted, and `rename` carries the mode onto the book.
        // The desktop app writes the same file with its own mode; the next write
        // from this app puts 0600 back.
        let fd = open(tmp.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, S_IRUSR | S_IWUSR)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            // fsync, not just close: a crash between the write and the swap must
            // not leave a temp file that is shorter than it claims to be.
            try handle.synchronize()
            try handle.close()
        } catch {
            try? handle.close()
            try? fm.removeItem(at: tmp)
            throw error
        }
        let prev = url.appendingPathExtension("prev")
        // ── THE BOOK'S PATH EXISTS AT EVERY INSTANT ────────────────────────
        //
        // This MOVED the book to `.prev` and then moved the new file in, so
        // between the two moves there was no book at all: a crash or a power
        // cut there left the Mac showing the sample shop, and Electron reading
        // at that moment got ENOENT. Found by a file-safety scan.
        //
        // `.prev` is a hard link to the current book now (a copy where links
        // are not possible), and the new file replaces the book with one
        // rename(2), which POSIX makes atomic: whoever opens the path gets the
        // old book or the new one, never neither.
        if keepingRollback, fm.fileExists(atPath: prev.path) {
            // The only good copy: left exactly where it is, owner-only.
            chmod(prev.path, S_IRUSR | S_IWUSR)
        } else if fm.fileExists(atPath: url.path) {
            try? fm.removeItem(at: prev)
            if link(url.path, prev.path) != 0 { try? fm.copyItem(at: url, to: prev) }   // best-effort rollback
            // The rollback is the same book, so the same mode. A hard link
            // shares the inode, so this also narrows the book being replaced —
            // which is about to stop being the book anyway.
            chmod(prev.path, S_IRUSR | S_IWUSR)
        }
        if rename(tmp.path, url.path) != 0 {
            let code = POSIXErrorCode(rawValue: errno) ?? .EIO
            try? fm.removeItem(at: tmp)           // never leave a stray temp behind
            throw POSIXError(code)
        }
        // AFTER the swap, and only on success. See `didWrite`.
        if announce { Task { @MainActor in StoreWriter.didWrite?(url) } }
    }

    // MARK: - Deleting

    /// Leave a tombstone for every record a write took out of the book.
    ///
    /// ── WITHOUT ONE, A DELETE IS UNDONE BY THE NEXT SYNC ─────────────────
    ///
    /// The desktop's `stampChanges` (lib/sync.js) compares each save against
    /// the book as it was loaded and writes `{id, collection, rev, deletedAt}`
    /// for whatever disappeared. That tombstone is the only thing that tells
    /// another copy of the book, the cloud's included, that the record went on
    /// purpose. This app wrote none. Every sync then merged the cloud's copy
    /// in, found the record there and nothing saying it was deleted, and put it
    /// back. A shop deleting on the Mac saw its deletes come back, and could
    /// only make them stick by taking the cloud's copy. Reported by the shop.
    ///
    /// Done here, in the one place every write passes through, rather than in
    /// each delete: a delete that forgets to leave one is the bug, and there
    /// are dozens of them.
    ///
    /// The rev is the one deleted, as the desktop records it, so a stale
    /// delete cannot outrank a newer edit made on another device. A record
    /// already tombstoned is not tombstoned twice, and the list keeps the most
    /// recent 5,000, as `capTombstones` does.
    ///
    /// Writes that FOLD another copy in pass `recordingDeletes: false`. What a
    /// merge removes it removes because of a tombstone it already carries.
    /// The stock ledger's collections (item 14, rev 5 §3): append-only and never deleted. A record
    /// missing from a save is a device that dropped it, never a delete, so no tombstone is written:
    /// one would erase it everywhere. The twin of `lib/sync.js NEVER_DELETED` (Phase 0.2).
    public static let neverDeleted: Set<String> = ["stockMoves", "stockSuperseded"]

    /// Every list this version knows (`lib/store-validate.js ARRAY_COLLECTIONS`).
    static let knownLists: Set<String> = [
        "printLog", "inventory", "templates", "products", "clients", "printers", "expenses",
        "machines", "waTemplates", "wasteLog", "machMaintLog", "consumables", "suppliers", "purchaseOrders",
        "testPrints", "locations", "operators", "waitingList", "waitingListHistory", "timeEntries", "shiftLogs",
        "giftCards", "slicerProfiles", "envLogs", "tombstones", "machMaintTasks", "loyaltyLedger", "printFiles",
        "subscriptions", "auditLog", "filamentDryLog", "stockMoves", "stockSuperseded",
    ]

    /// A LIST THIS VERSION DOESN'T KNOW, a newer Khayt's (`isUnknownList`, `unknown-lists-vectors.json`): kept
    /// whole and carried along, and no row of it is ever recorded as deleted here. A deletion wins on every
    /// device, so one older computer would wipe the list for the whole shop.
    public static func isUnknownList(_ name: String) -> Bool {
        name.wholeMatch(of: /_?[A-Za-z][A-Za-z0-9_]{0,63}/) != nil && !knownLists.contains(name)
            && !["settings", "printerCompletions", "constructor", "prototype", "hasOwnProperty", "toString", "valueOf"].contains(name)
    }

    public static func recordDeletions(before: [String: JSONValue], after: inout [String: JSONValue],
                                       now: Date = Date()) {
        var gone: [(collection: String, id: String, rev: Double)] = []
        for (collection, value) in before
        where collection != "tombstones" && !neverDeleted.contains(collection) && !isUnknownList(collection) {
            guard case .array(let was) = value else { continue }
            var kept = Set<String>()
            if case .array(let now)? = after[collection] {
                for row in now {
                    if case .object(let o) = row, case .string(let id)? = o["id"] { kept.insert(id) }
                }
            }
            for row in was {
                guard case .object(let o) = row, case .string(let id)? = o["id"], !id.isEmpty,
                      !kept.contains(id) else { continue }
                var rev: Double = 0
                if case .number(let n)? = o["rev"], n > 0 { rev = n }
                gone.append((collection, id, rev))
            }
        }
        guard !gone.isEmpty else { return }
        var tombs: [JSONValue] = []
        if case .array(let held)? = after["tombstones"] { tombs = held }
        var known = Set<String>()
        for t in tombs {
            if case .object(let o) = t, case .string(let c)? = o["collection"], case .string(let i)? = o["id"] {
                known.insert(c + ":" + i)
            }
        }
        let at = iso(now)
        for g in gone.sorted(by: { ($0.collection, $0.id) < ($1.collection, $1.id) })
        where !known.contains(g.collection + ":" + g.id) {
            tombs.append(.object(["id": .string(g.id), "collection": .string(g.collection),
                                  "rev": .number(g.rev), "deletedAt": .string(at)]))
        }
        capTombstones(&tombs)
        after["tombstones"] = .array(tombs)
    }

    /// A record put back after it was deleted gets a NEW id, and everything
    /// that pointed at the old one points at the new one.
    ///
    /// ── AN ID THAT HAS BEEN DELETED STAYS DELETED ─────────────────────────
    ///
    /// The shared sync rule lets a delete win over a re-add of the same id, on
    /// every device and in the cloud, for good: `applyDeltas` skips a record
    /// whose tombstone it holds, and `changesToSend` never sends one. That is
    /// right for a stale copy coming back from another device. It also meant
    /// that Undo after a delete restored the record here and the next sync took
    /// it away again, because the tombstone written by the delete was still
    /// there (and had usually reached the cloud within minutes).
    ///
    /// So the restored record is a new record. Its content and its links are
    /// the old one's: every string in the book equal to the old id, and every
    /// object key equal to it (`settings.storefront.prices[id]` and the like),
    /// is rewritten, and each record that changed is stamped so the new links
    /// sync. Ids are long random strings, so an exact match is only ever a
    /// reference.
    ///
    /// `known` (`collection:id` → id): the id a record lives under already, where the caller found it.
    /// `alsoDead`: more deleted ids (`collection:id`) that no new id may be.
    /// Returns the new id of each, by its old `collection:id`.
    @discardableResult
    public static func reviveUnderNewIds(before: [String: JSONValue], after: inout [String: JSONValue],
                                         known: [String: String] = [:], alsoDead: Set<String> = []) -> [String: String] {
        guard case .array(let tombs)? = before["tombstones"], !tombs.isEmpty else { return [:] }
        var dead = Set<String>()
        for case .object(let t) in tombs {
            if case .string(let c)? = t["collection"], case .string(let i)? = t["id"] { dead.insert(c + ":" + i) }
        }
        var renames: [String: String] = [:], revived: [String: String] = [:]
        for (collection, value) in after where collection != "tombstones" {
            guard case .array(var rows) = value else { continue }
            var had = Set<String>()
            var present = Set(rows.compactMap { row -> String? in
                if case .object(let o) = row, case .string(let id)? = o["id"] { return id }
                return nil
            })
            if case .array(let old)? = before[collection] {
                for case .object(let o) in old { if case .string(let id)? = o["id"] { had.insert(id) } }
            }
            var changed = false
            for i in rows.indices {
                guard case .object(var o) = rows[i], case .string(let id)? = o["id"],
                      dead.contains(collection + ":" + id), !had.contains(id) else { continue }
                let key = collection + ":" + id
                let fresh = known[key].flatMap { present.contains($0) ? nil : $0 }
                    ?? revivedId(id, in: collection) {
                        dead.contains(collection + ":" + $0) || alsoDead.contains(collection + ":" + $0) || present.contains($0)
                    }
                renames[id] = fresh
                revived[key] = fresh
                present.insert(fresh)
                o["id"] = .string(fresh)
                stamp(&o)
                rows[i] = .object(o)
                changed = true
            }
            if changed { after[collection] = .array(rows) }
        }
        guard !renames.isEmpty else { return [:] }
        for (key, value) in after where key != "tombstones" {
            if case .array(let rows) = value {
                var out = rows
                var touched = false
                for i in rows.indices {
                    let next = relink(rows[i], renames)
                    guard next != rows[i] else { continue }
                    if case .object(var o) = next { stamp(&o); out[i] = .object(o) } else { out[i] = next }
                    touched = true
                }
                if touched { after[key] = .array(out) }
            } else {
                let next = relink(value, renames)
                if next != value { after[key] = next }
            }
        }
        return revived
    }

    /// The id a deleted record comes back under: always the same one for the same record, on every computer.
    ///
    /// It was random, so the same backup put back twice, or on two computers, or after an Undo, made a second
    /// copy of every job, payments included: the first copies came back from the cloud beside the new ones.
    /// Deleted again after it came back, it is the next in the row (`taken`).
    public static func revivedId(_ old: String, in collection: String, taken: (String) -> Bool) -> String {
        let prefix = old.firstIndex(of: "-").map { String(old[...$0]) } ?? ""
        let alphabet = Array("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        var id = old
        repeat {
            let digest = SHA256.hash(data: Data("khayt-revived|\(collection)|\(id)".utf8))
            id = prefix + String(digest.prefix(16).map { alphabet[Int($0) % alphabet.count] })
        } while taken(id)
        return id
    }

    /// Fields that are what a person READS, never a link to another record.
    /// A job taken before Nov 5 2026 has an id equal to its own number
    /// (`QUO-2026-0007`), so reviving one under a new id rewrote the number
    /// printed on the customer's quotation along with the links to it.
    static let neverALink: Set<String> = [
        "jobNumber", "quoteNumber", "invoiceNumber", "proformaNumber", "creditNoteNumber", "number",
        "project", "name", "nameEn", "nameAr", "title", "label", "notes", "note", "description",
    ]

    private static func relink(_ value: JSONValue, _ renames: [String: String]) -> JSONValue {
        switch value {
        case .string(let s): return renames[s].map { .string($0) } ?? value
        case .array(let a): return .array(a.map { relink($0, renames) })
        case .object(let o):
            var out: [String: JSONValue] = [:]
            for (k, v) in o {
                if neverALink.contains(k), case .string = v { out[k] = v }
                else { out[renames[k] ?? k] = relink(v, renames) }
            }
            return .object(out)
        default: return value
        }
    }

    /// The old id's prefix (`PROD-`, `SUP-`, …) and a new random tail.
    public static func freshId(like old: String) -> String {
        let prefix = old.firstIndex(of: "-").map { String(old[...$0]) } ?? ""
        let alphabet = Array("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        return prefix + String((0..<11).map { _ in alphabet.randomElement()! })
    }

    /// Bump every record whose content a write changed without bumping it.
    ///
    /// ── AN UNSTAMPED EDIT DOES NOT SYNC, AND CAN BE UNDONE ───────────────
    ///
    /// The desktop never relies on each save remembering to stamp: its
    /// `stampChanges` compares every record with the book as loaded and bumps
    /// what moved. This app relied on each write calling `stamp`, and a
    /// review found several that did not — a customer's quote approval, a
    /// survey answer, receiving a purchase order (the stock added), applying a
    /// schedule, and a message template whose edit dropped its `rev`
    /// altogether. `changesToSend` sends only a rev higher than the cloud's,
    /// so none of those left this Mac, and the next merge had an even chance
    /// of putting the old record back.
    ///
    /// So the rule is here, where every write passes. A record whose content
    /// (everything but `rev` and `updatedAt`) differs from before, and whose
    /// rev did not go up, is set above BOTH the old and the new rev. Writes
    /// that fold another copy in (`recordingDeletes: false`) are left alone:
    /// a merged record keeps the rev it arrived with.
    public static func stampChanged(before: [String: JSONValue], after: inout [String: JSONValue]) {
        // Which computer published the customer's page is no edit (NO_EDIT in lib/sync.js): it goes along
        // with the job's next change, and never makes a new version of its own.
        func content(_ o: [String: JSONValue], _ collection: String) -> [String: JSONValue] {
            var c = o; c.removeValue(forKey: "rev"); c.removeValue(forKey: "updatedAt")
            if collection == "printLog" { c.removeValue(forKey: PagePublisher.key) }
            return c
        }
        func revOf(_ o: [String: JSONValue]?) -> Double {
            if case .number(let n)? = o?["rev"], n > 0 { return n }
            return 0
        }
        for (collection, value) in after where collection != "tombstones" {
            guard case .array(var rows) = value else { continue }
            // BY ID AND OCCURRENCE. A book can hold two records with one id
            // (an old merge, a hand edit); keyed by id alone, the last one
            // stood for both, so the first was "changed" and re-stamped on
            // every write (beta.40 full review). The n-th row with an id is
            // compared with the n-th row that had it before.
            var was: [String: [[String: JSONValue]]] = [:]
            if case .array(let old)? = before[collection] {
                for case .object(let o) in old { if case .string(let id)? = o["id"] { was[id, default: []].append(o) } }
            }
            var seen: [String: Int] = [:]
            var changed = false
            for i in rows.indices {
                guard case .object(var o) = rows[i], case .string(let id)? = o["id"] else { continue }
                let nth = seen[id, default: 0]
                seen[id] = nth + 1
                let prior = was[id].flatMap { nth < $0.count ? $0[nth] : nil }
                let oldRev = revOf(prior), newRev = revOf(o)
                // NEW HERE, AND NO REV: stamped rev 1, as `lib/sync.js`
                // stampChanges stamps a created record. Left unstamped, it
                // reached the cloud and stopped there: every other device's
                // merge (`extractDeltas`) takes only records with a rev, so a
                // spool, gift card or redemption made on this Mac was missing
                // everywhere else until somebody edited it. One that arrives
                // WITH a rev (a merge, an undo) keeps the one it has.
                guard let prior else {
                    if newRev <= 0 {
                        o["rev"] = .number(1)
                        if case .string? = o["updatedAt"] {} else { o["updatedAt"] = .string(iso(Date())) }
                        rows[i] = .object(o)
                        changed = true
                    }
                    continue
                }
                guard newRev <= oldRev, content(prior, collection) != content(o, collection) else { continue }
                o["rev"] = .number(max(oldRev, newRev) + 1)
                o["updatedAt"] = .string(iso(Date()))
                rows[i] = .object(o)
                changed = true
            }
            if changed { after[collection] = .array(rows) }
        }
    }

    /// `TOMB_CAP` in lib/sync.js.
    public static let tombstoneCap = 5000

    /// `CAPPED_LOGS` in lib/sync.js: the log collections that drop their own
    /// oldest rows at a size, and the size.
    public static let cappedLogs: [String: Int] = ["auditLog": 2000]

    /// `capTombstones` in lib/sync.js: the newest `tombstoneCap`, kept in order
    /// — counted SEPARATELY for each capped log.
    ///
    /// A full activity log trims a row, and so leaves a tombstone, on every
    /// logged action. Counted in the one list, those pushed out the markers
    /// of real deletes, and an older copy syncing in brought deleted
    /// customers and jobs back. The trimmed rows still need theirs — without
    /// it a merge sends them back to the end of the log, where the next trim
    /// by position keeps them and drops the newest — so each capped log's
    /// tombstones are evicted among themselves instead.
    public static func capTombstones(_ tombs: inout [JSONValue]) {
        guard tombs.count > tombstoneCap else { return }
        var counted: [String: Int] = [:]
        var keep = [Bool](repeating: true, count: tombs.count)
        var dropping = false
        for i in tombs.indices.reversed() {
            var bucket = ""
            if case .object(let t) = tombs[i], case .string(let c)? = t["collection"],
               cappedLogs[c] != nil { bucket = c }
            let n = counted[bucket, default: 0]
            if n >= tombstoneCap { keep[i] = false; dropping = true }
            counted[bucket] = n + 1
        }
        guard dropping else { return }
        tombs = tombs.indices.filter { keep[$0] }.map { tombs[$0] }
    }

    // MARK: - Stamping

    /// Mark a record as changed, the way `renderer/sync.js` stampChanges does.
    ///
    /// The renderer's sync baseline is an in-memory index seeded from the store
    /// on load, so a change written here that did NOT bump `rev` would look, to
    /// the next Electron launch, exactly like the state it had always been in —
    /// and would never reach the cloud. Bumping it makes the edit
    /// self-describing whether or not Electron ever runs again.
    public static func stamp(_ record: inout [String: JSONValue]) {
        let rev: Double
        if case .number(let n)? = record["rev"] { rev = n + 1 } else { rev = 1 }
        record["rev"] = .number(rev)
        record["updatedAt"] = .string(iso(Date()))
    }

    /// `new Date().toISOString()` — millisecond precision, always UTC, always Z.
    ///
    /// Floored to the millisecond first, as JavaScript's time value is. DateFormatter ROUNDS to the
    /// millisecond before it splits the fields, so 23:59:59.9996 on Dec 31 was written as the next
    /// year's 00:00:00.000: a stamp after the moment it records, on another day, month and year.
    public static func iso(_ date: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"
        let ms = (date.timeIntervalSince1970 * 1000).rounded(.down)
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    /// A record put back as it was, but moving forward.
    ///
    /// An undo restores every field EXCEPT `rev`, which carries on from where
    /// the record is now and is then stamped. A revision that went backwards
    /// would look to the next sync exactly like the change never happened, and
    /// the other machine's copy would win — the undo would be undone, by a
    /// laptop, quietly.
    public static func restoring(_ wanted: [String: JSONValue],
                          over current: [String: JSONValue]) -> [String: JSONValue] {
        var out = wanted
        out["rev"] = current["rev"]
        stamp(&out)
        return out
    }

    public static func updateRecord(storeURL: URL, owns: () -> Bool, whoHasIt: () -> String?,
                             collection: String, id: String,
                             change: (inout [String: JSONValue]) -> Void) throws {
        try update(storeURL: storeURL, owns: owns, whoHasIt: whoHasIt) { root in
            guard case .array(var rows)? = root[collection] else { return }
            guard let index = rows.firstIndex(where: {
                if case .object(let o) = $0, case .string(let rowId)? = o["id"] { return rowId == id }
                return false
            }) else { return }
            guard case .object(var record) = rows[index] else { return }
            change(&record)
            stamp(&record)
            rows[index] = .object(record)
            root[collection] = .array(rows)
        }
    }
}

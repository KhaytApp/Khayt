import Foundation
import KhaytCore

/// What this Mac last saw of each linked model's file, by record id: beside
/// the book, never in it. A date says nothing to the shop's other computers,
/// and ten thousand records are not rewritten and synced for one.
///
/// The desktop app on the same Mac keeps its own, under its own name.
struct LinkedSeen: Codable, Sendable, Equatable {
    var version = 1
    var files: [String: LinkedRefresh.Seen] = [:]

    /// Named by the computer: two Macs can open a book in one shared folder,
    /// and each would drop the other's entries.
    nonisolated static func fileName(_ computer: String = Shop.linkedReaderId()) -> String {
        "mac-linked-seen-\(computer).json"
    }

    nonisolated static func url(beside store: URL) -> URL {
        store.deletingLastPathComponent().appending(path: fileName())
    }

    /// At sign-out, and when a backup replaces the book: it holds the paths of
    /// the shop's files, and what was seen was said of the book that went.
    nonisolated static func forget(beside store: URL) {
        // lock: system — this Mac's own notes beside the book, never the book or the shop's files.
        let at = url(beside: store), folder = store.deletingLastPathComponent()
        turn.withLock {
            forgotten[at.path, default: 0] += 1
            // Every one beside this book: a Mac this one was copied from left its own.
            for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
            where name.hasPrefix("mac-linked-seen-") && name.hasSuffix(".json") {
                try? FileManager.default.removeItem(at: folder.appending(path: name))
            }
        }
    }

    /// How often this memory was forgotten. A pass that was under way when it
    /// was still holds what it read before, and must not write it back.
    nonisolated static func forgets(_ url: URL) -> Int { turn.withLock { forgotten[url.path] ?? 0 } }
    nonisolated private static let turn = NSLock()
    nonisolated(unsafe) private static var forgotten: [String: Int] = [:]

    /// Absent or unreadable: nothing seen yet, and every file is judged by the
    /// size the book has.
    nonisolated static func read(_ url: URL) -> LinkedSeen {
        guard let data = try? Data(contentsOf: url),
              let seen = try? JSONDecoder().decode(LinkedSeen.self, from: data) else { return LinkedSeen() }
        return seen
    }

    /// `since`: `forgets` as it was when `seen` was read.
    nonisolated static func write(_ seen: LinkedSeen, to url: URL, since: Int) {
        // lock: system — this Mac's own notes beside the book, never the book or the shop's files.
        guard let data = try? JSONEncoder().encode(seen) else { return }
        turn.withLock {
            guard (forgotten[url.path] ?? 0) == since else { return }
            try? data.write(to: url, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        }
    }
}

/// Linked files stay right (Dec 23 2026): a file that was replaced is read
/// again, one still being copied waits, and one that was moved or renamed
/// keeps its record — so the jobs and products that print from it keep their
/// model. The rules are `LinkedRefresh` (lib/linked-refresh.js).
extension Shop {

    /// Between the two looks at a file that is new or changed.
    nonisolated(unsafe) static var linkedSettlePause: Duration = .seconds(3)
    /// Before the one more look at what was just read.
    nonisolated(unsafe) static var linkedOnceMorePause: Duration = .seconds(60)
    /// How many files are gone through before what was seen is saved.
    nonisolated static let linkedSaveEvery = 200

    struct LinkedRefreshed: Sendable {
        /// Read again; pointed at their file's new place; left for the next look.
        var changed = 0, moved = 0, busy = 0
        /// The walk's new files, less the moved and the ones still being written.
        var fresh: [LibraryImport.Incoming] = []
        /// The new files as they were at the second look (`rememberLinked`).
        var settled: [String: LinkedRefresh.Seen] = [:]
        /// The files read again, as they were.
        var read: [LinkedRefresh.Seen] = []
    }

    /// Size, date and whether reading would download it: one lstat.
    nonisolated static func linkedStat(_ path: String) -> (size: Double, mtimeMs: Double, dataless: Bool)? {
        var st = stat()
        guard lstat(path, &st) == 0 else { return nil }
        let ms = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec / 1_000_000)
        return (Double(st.st_size), ms, (st.st_flags & LinkedCloud.datalessFlag) != 0)
    }

    /// The files that did not change between two looks, a pause apart.
    nonisolated static func linkedSettled(_ paths: [String]) async -> [String: (size: Double, mtimeMs: Double)] {
        guard !paths.isEmpty else { return [:] }
        let first = await PinWork.run(qos: .utility) { paths.map { linkedStat($0) } }
        try? await Task.sleep(for: linkedSettlePause)
        return await PinWork.run(qos: .utility) {
            var out: [String: (size: Double, mtimeMs: Double)] = [:]
            for (path, was) in zip(paths, first) {
                guard let was, let now = linkedStat(path),
                      LinkedRefresh.settled((was.size, was.mtimeMs), (now.size, now.mtimeMs)) else { continue }
                out[path] = (now.size, now.mtimeMs)
            }
            return out
        }
    }

    /// The walk's answer against the book: what changed is read again, what
    /// moved is found again, and what is still being written is left out.
    /// Reads nothing online, and writes the book only when something changed.
    func refreshLinked(_ walked: [LinkedFound], storeURL: URL, engine: KhaytEngine,
                       owns: @escaping @Sendable () -> Bool, whoHasIt: @escaping @Sendable () -> String?,
                       stop: ScanStop) async -> LinkedRefreshed {
        // lock: system — keeps the records of files the owner linked true to those files; part of the linked pass, adds and removes no model.
        var out = LinkedRefreshed(fresh: walked.flatMap(\.fresh))
        guard let roots = libraryRoots, !stop.isStopped else { return out }
        let isOnline = linkedIsOnline
        let linked = linkedFolders
        let mine = files.filter { $0.isLinked && !$0.inArchive && Self.linkedHere($0.externalPath, linked: linked) }
        var several: Set<String> = [], dates: [String: Double] = [:], readBy: [String: String] = [:]
        for row in fileRows {
            guard case .object(let o) = row, let id = Self.recordId(row) else { continue }
            if case .array(let a)? = o["files"], a.count > 1 { several.insert(id) }
            if case .number(let at)? = o["contentDate"] { dates[id] = at }
            if case .string(let c)? = o["contentBy"] { readBy[id] = c }
        }
        let me = Self.linkedComputerId(), reader = Self.linkedReaderId(me), name = Self.linkedComputerLabel()
        var links: [JSONValue] = []
        if case .object(let l)? = settingsDict["printLibrary"], case .array(let rows)? = l["linked"] { links = rows }
        let records = mine.map { f in
            LinkedRefresh.Record(id: f.id, path: f.externalPath ?? "", size: f.sourceFile?.size,
                                 hash: f.contentHash, several: several.contains(f.id), date: dates[f.id],
                                 other: LinkedRefresh.elsewhere(path: f.externalPath ?? "", by: readBy[f.id], links: links, computer: me, reader: reader, label: name))
        }
        let taken = files.compactMap(\.externalPath)
        let seenAt = LinkedSeen.url(beside: storeURL), since = LinkedSeen.forgets(seenAt)

        // THE LOOK: one lstat a file, off the main actor.
        let looked = await PinWork.run(qos: .utility) { () -> (answer: LinkedRefresh.Answer, seen: LinkedSeen) in
            let seen = LinkedSeen.read(seenAt)
            let listed = walked.flatMap(\.models).compactMap { url -> LinkedRefresh.Listed? in
                let path = url.standardizedFileURL.path
                guard let s = Shop.linkedStat(path) else { return nil }
                return .init(path: path, size: s.size, mtimeMs: s.mtimeMs, online: s.dataless)
            }
            let answer = LinkedRefresh.look(records: records, files: listed,
                                            roots: walked.map { $0.root.standardizedFileURL.path },
                                            remembered: seen.files, unreadable: walked.flatMap(\.unreadable),
                                            stopped: stop.isStopped)
            return (answer, seen)
        }
        let byId = Dictionary(records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let due = await PinWork.run(qos: .utility) {
            looked.answer.reread.filter { id in byId[id].map { !isOnline(URL(fileURLWithPath: $0.path)) } ?? false }
        }

        // TWO LOOKS at everything about to be read, one pause for all of it.
        let localNew = await PinWork.run(qos: .utility) { [fresh = out.fresh] in
            Set(fresh.map { $0.url.standardizedFileURL.path }.filter { !isOnline(URL(fileURLWithPath: $0)) })
        }
        let settled = await Self.linkedSettled(due.compactMap { byId[$0]?.path } + localNew.sorted())
        guard !stop.isStopped, !Task.isCancelled else { return out }
        out.fresh.removeAll { f in
            let p = f.url.standardizedFileURL.path
            return localNew.contains(p) && settled[p] == nil
        }
        for p in localNew { if let s = settled[p] { out.settled[p] = .init(path: p, size: s.size, mtimeMs: s.mtimeMs, hash: nil) } }
        out.busy = localNew.filter { settled[$0] == nil }.count + due.filter { byId[$0].map { settled[$0.path] == nil } ?? false }.count

        // MOVED: only a new file as large as a missing one can be it, so only
        // those are read here.
        var moves: [(id: String, path: String)] = []
        let lost = looked.answer.missing.compactMap { byId[$0] }
        if !lost.isEmpty, !out.fresh.isEmpty {
            let candidates = out.fresh.map { $0.url.standardizedFileURL.path }.filter { localNew.contains($0) }
            moves = await PinWork.run(qos: .utility) {
                // Truly not there: "no permission" or a sleeping share is not gone.
                let gone = lost.filter { r in
                    var st = stat()
                    return lstat(r.path, &st) != 0 && errno == ENOENT
                }
                let sizes = Set(gone.compactMap(\.size)), anySize = gone.contains { $0.size == nil }
                let hashed = candidates.compactMap { path -> (path: String, hash: String?)? in
                    guard !stop.isStopped, let s = settled[path], anySize || sizes.contains(s.size) else { return nil }
                    return (path, try? LibraryImport.contentHash(of: URL(fileURLWithPath: path)))
                }
                return LinkedRefresh.moved(missing: gone.map { ($0.id, $0.path, $0.hash) }, fresh: hashed, taken: taken)
            }
        }

        // READ AGAIN. The same content is only remembered: another computer on
        // the same folder read it, or only its date was touched.
        var reads: [String: [String: JSONValue]] = [:]
        var seen = looked.seen
        seen.files = seen.files.filter { byId[$0.key] != nil }
        let asBooked = await PinWork.run(qos: .utility) {
            looked.answer.remember.compactMap { id -> (String, LinkedRefresh.Seen)? in
                guard let r = byId[id], let s = Shop.linkedStat(r.path) else { return nil }
                return (id, .init(path: r.path, size: s.size, mtimeMs: s.mtimeMs, hash: r.hash))
            }
        }
        for (id, s) in asBooked { seen.files[id] = s }
        let thumbs = Dictionary(mine.map { ($0.id, $0.thumbSource) }, uniquingKeysWith: { a, _ in a })
        // Pictures wait here until the book has their figures (`placePictures`).
        let waiting = FileManager.default.temporaryDirectory.appending(path: "khayt-reread-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: waiting) }
        var readSeen: [String: LinkedRefresh.Seen] = [:]
        let progress = ScanProgress(), checking = words.callIt("mac.linked_checking")
        defer { libraryMoveProgress = nil }
        for (n, id) in due.enumerated() {
            if stop.isStopped || Task.isCancelled { break }
            if progress.due(n, of: due.count) { libraryMoveProgress = (n, due.count, checking) }
            // Hours on a share when every date changed: kept as it goes, so
            // quitting in the middle does not start it all again.
            if n > 0, n % Self.linkedSaveEvery == 0, seen != looked.seen {
                let sofar = seen
                await PinWork.run(qos: .utility) { LinkedSeen.write(sofar, to: seenAt, since: since) }
            }
            guard let r = byId[id], let s = settled[r.path] else { continue }
            let url = URL(fileURLWithPath: r.path)
            guard let hash = await PinWork.run(qos: .utility, { try? LibraryImport.contentHash(of: url) }) ?? nil else { continue }
            if hash == r.hash, r.size == s.size {
                seen.files[id] = .init(path: r.path, size: s.size, mtimeMs: s.mtimeMs, hash: hash)
                continue
            }
            // Another computer read what the book says, and its copy has not
            // reached here yet: write nothing, wait for the file to change.
            let here = LinkedRefresh.Seen(path: r.path, size: s.size, mtimeMs: s.mtimeMs, hash: hash)
            if LinkedRefresh.behind(r, was: looked.seen.files[id], now: here) {
                seen.files[id] = here
                continue
            }
            // The picture is written over only where it came from the file.
            let own = [nil, "", "embedded", "mesh"].contains(thumbs[id] ?? nil)
            let pictures = waiting.appending(path: LibraryLocation.itemDirName(id))
            try? FileManager.default.createDirectory(at: pictures, withIntermediateDirectories: true)
            guard let read = try? await Self.readDownloaded(file: url, pictures: pictures, engine: engine),
                  // Written while it was being read: the next look has it.
                  let after = Self.linkedStat(r.path), after.size == s.size, after.mtimeMs == s.mtimeMs else { continue }
            reads[id] = Self.linkedRead(read, picture: own)
            readSeen[id] = .init(path: r.path, size: s.size, mtimeMs: s.mtimeMs, hash: read.hash)
        }

        // ONE WRITE, judged again on the book as it is by then: a record
        // changed or pointed elsewhere since keeps what it has.
        if !reads.isEmpty || !moves.isEmpty {
            let changes = reads, moving = moves
            do {
                let done = try await StoreWriter.updateOffMain(storeURL: storeURL, owns: owns, whoHasIt: whoHasIt) { book in
                    Shop.applyLinkedRefresh(changes, moving, was: byId, to: &book)
                }
                out.changed = done.changed.count
                out.read = Array(readSeen.values)
                for (id, s) in readSeen { seen.files[id] = s }
                // Only now: a write that was refused left the new file's
                // picture beside the old one's figures.
                let places = done.changed.compactMap { id -> (from: URL, to: URL)? in
                    guard case .string(let name)? = changes[id]?["thumbFile"] else { return nil }
                    return (waiting.appending(path: LibraryLocation.itemDirName(id)).appending(path: name), Self.vaultFolder(id, roots: roots).appending(path: name))
                }
                await PinWork.run(qos: .utility) { Shop.placePictures(places) }
                // A new picture under the old name: a new key for the picture cache.
                for id in done.changed {
                    libraryMemo.thumbGeneration[id, default: 0] += 1
                    libraryMemo.thumbs[id] = nil
                }
                if !done.changed.isEmpty { libraryDiskEpoch &+= 1 }
                out.moved = done.moved.count
                out.fresh.removeAll { done.moved.contains($0.url.standardizedFileURL.path) }
            } catch {
                // Nothing written, so nothing seen: looked at again next time.
                Self.scanLog.error("linked files not refreshed: \(String(describing: error), privacy: .public)")
                // Not indexed as new either: their record is still in the book.
                let unmoved = Set(moves.map(\.path))
                out.fresh.removeAll { unmoved.contains($0.url.standardizedFileURL.path) }
            }
        }
        if seen != looked.seen {
            let next = seen
            await PinWork.run(qos: .utility) { LinkedSeen.write(next, to: seenAt, since: since) }
        }
        return out
    }

    /// What was just indexed, remembered as it was read, so a file replaced
    /// before the next look is noticed even at the same size.
    func rememberLinked(_ indexed: [LibraryFile.ID], _ settled: [String: LinkedRefresh.Seen],
                        storeURL: URL) async -> [LinkedRefresh.Seen] {
        // lock: system — this Mac's own notes beside the book.
        guard !indexed.isEmpty else { return [] }
        let ids = Set(indexed)
        let new = files.filter { ids.contains($0.id) }.compactMap { f -> (String, LinkedRefresh.Seen)? in
            guard let p = f.externalPath, var s = settled[p] else { return nil }
            s.hash = f.contentHash
            return (f.id, s)
        }
        let url = LinkedSeen.url(beside: storeURL)
        await PinWork.run(qos: .utility) {
            let since = LinkedSeen.forgets(url)
            var seen = LinkedSeen.read(url)
            for (id, s) in new { seen.files[id] = s }
            LinkedSeen.write(seen, to: url, since: since)
        }
        return new.map(\.1)
    }

    /// ONE MORE LOOK, about a minute after files were read: a copier can give
    /// a file its full size at once, and a share its date only when the file
    /// is closed, so half a file can look finished for three seconds. One
    /// lstat a file; when one is not as it was read, the pass runs once more.
    func lookOnceMore(_ read: [LinkedRefresh.Seen], storeURL: URL) {
        // lock: system — part of the linked pass, over folders the owner linked.
        guard !read.isEmpty else { return }
        for s in read { linkedReadLately[s.path] = s }
        linkedOnceMore = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.linkedOnceMorePause)
            guard !Task.isCancelled, let still = self?.linkedStillLast(read) else { return }
            let changed = await PinWork.run(qos: .utility) {
                still.contains { was in
                    guard let now = Shop.linkedStat(was.path), !now.dataless else { return false }
                    return now.size != was.size || now.mtimeMs != was.mtimeMs
                }
            }
            guard changed else { return }
            while self?.libraryMoveBusy == true, !Task.isCancelled { try? await Task.sleep(for: .seconds(2)) }
            guard let self, !Task.isCancelled, self.source.build?.storeURL == storeURL else { return }
            await self.rescanLinkedFolders(byPerson: false, again: false)
        }
    }

    /// The ones no later pass read again: those are its own look's.
    private func linkedStillLast(_ read: [LinkedRefresh.Seen]) -> [LinkedRefresh.Seen] {
        let still = read.filter { linkedReadLately[$0.path] == $0 }
        for s in still { linkedReadLately[s.path] = nil }
        return still
    }

    /// The pictures of the records just written, each into its own folder.
    nonisolated static func placePictures(_ places: [(from: URL, to: URL)]) {
        // lock: system — a model's own picture, beside the figures just written with it.
        for p in places {
            do {
                try FileManager.default.createDirectory(at: p.to.deletingLastPathComponent(), withIntermediateDirectories: true)
                try Data(contentsOf: p.from).write(to: p.to, options: .atomic)
            } catch { scanLog.error("linked picture not placed: \(String(describing: error), privacy: .public)") }
        }
    }

    /// What the file itself said of who made it, and the date of the file the
    /// figures were read from and the computer that did: how a later pass tells the old file's designer
    /// from one a person typed, and which of two computers' copies is newer.
    nonisolated static func saidByFile(_ record: inout [String: JSONValue], designer: String?, licence: String?, mtimeMs: Double?) {
        record["fromFile"] = .object(["source": .string(designer ?? ""), "licence": .string(licence ?? "")])
        record["contentDate"] = mtimeMs.map(JSONValue.number)
        record["contentBy"] = mtimeMs.map { _ in .string(linkedReaderId()) }
    }

    /// A reading, by the record's own field names.
    nonisolated static func linkedRead(_ r: DownloadedRead, picture: Bool) -> [String: JSONValue] {
        var o: [String: JSONValue] = [
            "hash": .string(r.hash), "size": .number(Double(r.size)), "parsed": .object(r.parsed),
            "colors": .array(r.colours), "swapCount": .number(Double(r.swapCount)),
            "meshTried": .number(Double(Mesh.readerGeneration)),
        ]
        if let key = r.key { o["geometryKey"] = .string(key) }
        if let reader = r.reader { o["geometryReader"] = .number(Double(reader)) }
        if let c = r.coloursReader { o["coloursReader"] = .number(Double(c)) }
        if let k = r.swapsKnown { o["swapsKnown"] = .bool(k) }
        if picture { o["thumbFile"] = r.thumbFile.map(JSONValue.string) ?? .null }
        if let d = r.designer { o["source"] = .string(d) }
        if let l = r.licence { o["licence"] = .string(l) }
        if let at = r.mtimeMs { o["mtimeMs"] = .number(at); o["by"] = .string(linkedReaderId()) }
        return o
    }

    nonisolated static func applyLinkedRefresh(_ reads: [String: [String: JSONValue]], _ moves: [(id: String, path: String)],
                                               was: [String: LinkedRefresh.Record],
                                               to book: inout [String: JSONValue]) -> (changed: Set<String>, moved: Set<String>) {
        var rows = Shop.rows(book, "printFiles")
        let paths = Set(rows.compactMap { row -> String? in
            if case .object(let o) = row, case .string(let p)? = o["externalPath"] { p } else { nil }
        })
        let to = Dictionary(moves.map { ($0.id, $0.path) }, uniquingKeysWith: { a, _ in a })
        var changed: Set<String> = [], moved: Set<String> = []
        for (i, row) in rows.enumerated() {
            guard case .object(let o) = row, let id = Shop.recordId(row), let before = was[id],
                  o["externalPath"] == .string(before.path) else { continue }
            let hash: String? = if case .string(let h)? = o["contentHash"] { h } else { nil }
            guard hash == before.hash else { continue }
            if let read = reads[id], let next = LinkedRefresh.refreshed(o, read: read) {
                rows[i] = .object(next); changed.insert(id)
            } else if let path = to[id], !paths.contains(path) {
                rows[i] = .object(LinkedRefresh.relocated(o, path: path)); moved.insert(path)
            }
        }
        if !changed.isEmpty || !moved.isEmpty { book["printFiles"] = .array(rows) }
        return (changed, moved)
    }
}

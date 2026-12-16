import Foundation
import KhaytCore

/// The linked folders THIS Mac trusts: picked in this Mac's own dialog, kept
/// in this Mac's own file, never in the book (#3394's rule, Mac port Dec 16
/// 2026, Dev Hub for Turki).
///
/// ── WHY THE BOOK'S LIST IS NOT ENOUGH ───────────────────────────────────
///
/// `settings.printLibrary.linked` syncs and comes back in a restored backup,
/// so a path in it was written by whoever wrote that book. A plain string is
/// the Mac's own old shape, and the Mac used to walk, index and open every
/// one: a crafted book naming `~/.ssh` or a home folder made this Mac read
/// it without anyone picking it here. Now a folder is read only when it is
/// BOTH this Mac's entry in the book AND in this file, and still passes the
/// refusals (`LinkedFolderGuard`). An own entry this Mac has not confirmed is
/// shown on the card with "Confirm on this Mac", which runs the picker again.
///
/// ── THE ONE ADOPTION ────────────────────────────────────────────────────
///
/// Before this file existed, every own entry was this Mac's own doing, so
/// the first load of a book adopts them once: each that passes the refusals
/// is trusted, a refused one is not (its card says why). `adopted` records
/// that it ran, so a later book with new plain strings adopts nothing.
///
/// The file sits beside the book, 0600, written through a temporary file and
/// a rename. Its name is the Mac's own (`mac-linked-trust.json`): the
/// desktop keeps ITS list as `linked-confirmed.json` in the same folder, and
/// sharing that name let a desktop write read here as "never adopted"
/// (#3416 review).
///
/// ── IT FAILS CLOSED ─────────────────────────────────────────────────────
///
/// Only a file that is ABSENT is "never adopted". One that is there but
/// cannot be read, or reads without `adopted`, is adopted with what it
/// lists, or nothing: the adoption never runs twice, so a book that gained a
/// synced folder later is never trusted by it.
struct LinkedTrust: Codable, Equatable {
    var version = 1
    var folders: [String] = []
    var adopted = false

    init(version: Int = 1, folders: [String] = [], adopted: Bool = false) {
        self.version = version
        self.folders = folders
        self.adopted = adopted
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        folders = try c.decodeIfPresent([String].self, forKey: .folders) ?? []
        // Absent here means written by something that did not run the adoption.
        adopted = try c.decodeIfPresent(Bool.self, forKey: .adopted) ?? true
    }

    nonisolated static let fileName = "mac-linked-trust.json"

    nonisolated static func url(for build: StoreReader.Build) -> URL {
        build.storeURL.deletingLastPathComponent().appending(path: fileName)
    }

    /// The file as it is. Absent: empty and never adopted. There but
    /// unreadable or not this shape: empty and ADOPTED (fails closed).
    nonisolated static func read(_ url: URL) -> LinkedTrust {
        guard FileManager.default.fileExists(atPath: url.path) || isLink(url) else { return LinkedTrust() }
        guard let data = try? Data(contentsOf: url),
              let t = try? JSONDecoder().decode(LinkedTrust.self, from: data) else { return LinkedTrust(adopted: true) }
        return LinkedTrust(version: 1, folders: t.folders.filter { !$0.isEmpty }, adopted: t.adopted)
    }

    /// A dangling link still counts as there (`fileExists` follows links).
    nonisolated private static func isLink(_ url: URL) -> Bool {
        (try? FileManager.default.attributesOfItem(atPath: url.path))?[.type] as? FileAttributeType == .typeSymbolicLink
    }

    nonisolated static func write(_ trust: LinkedTrust, to url: URL) throws {
        // lock: system — this Mac's own trust file beside the book, never the book or the
        // shop's files; the one removal is this write's own half-written copy. A person's
        // change reaches it through linkFolder and unlinkFolder, which ask the lock.
        let dir = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tmp = dir.appending(path: UUID().uuidString + "-" + fileName)
        let data = try JSONEncoder().encode(trust)
        guard FileManager.default.createFile(atPath: tmp.path, contents: data,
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

    /// The same folder, as `LinkedFolderList.under` both ways.
    nonisolated static func same(_ a: String, _ b: String) -> Bool {
        LinkedFolderList.under(a, b) && LinkedFolderList.under(b, a)
    }
    func holds(_ path: String) -> Bool { folders.contains { Self.same($0, path) } }
}

/// A path's real path, `realpath(3)`: every link resolved, `/private` kept
/// (Foundation's `resolvingSymlinksInPath` drops it, which would hide
/// `/private/var` from the system list). Nil when it does not exist.
nonisolated func linkedRealPath(_ path: String) -> String? {
    guard !path.isEmpty, let r = realpath(path, nil) else { return nil }
    defer { free(r) }
    return String(cString: r)
}

extension Shop {

    /// A path and its real path, when it exists and differs: both must pass.
    nonisolated static func linkedForms(_ path: String) -> [String] {
        guard let r = linkedRealPath(path), r != path else { return [path] }
        return [path, r]
    }

    /// Why this Mac will not link (or keep reading) a folder, or nil.
    /// `LinkedFolderGuard.linkRefusal` with this Mac's library, its system and
    /// private folders, and Khayt's own data folder, each by its path and its
    /// real path.
    nonisolated static func linkedRefusal(_ path: String, roots: [String], system: LinkedFolderGuard.Folders,
                                          appData: String?) -> LinkedFolderGuard.Refusal? {
        guard LinkedFolderList.absolute(path) else { return .system }
        let both = { (ps: [String]) in ps.filter { !$0.isEmpty }.flatMap(linkedForms) }
        let guarding = LinkedFolderGuard.Folders(exact: system.exact,
                                                 tree: both(system.tree + (appData.map { [$0] } ?? [])),
                                                 around: both(system.around))
        return LinkedFolderGuard.linkRefusal(linkedForms(path), library: both(roots), guarding: guarding)
    }

    func linkedRefusal(_ path: String) -> LinkedFolderGuard.Refusal? {
        Self.linkedRefusal(path, roots: libraryRoots.map { $0.roots + [$0.primary] } ?? [],
                           system: linkedSystemFolders,
                           appData: source.build.map { $0.storeURL.deletingLastPathComponent().path })
    }

    /// This Mac's system and private folders, for the user it runs as.
    nonisolated static func macSystemFolders() -> LinkedFolderGuard.Folders {
        LinkedFolderGuard.systemFolders(.mac, home: FileManager.default.homeDirectoryForCurrentUser.path)
    }

    /// The sentence for a refused folder (the desktop says the same, plib.linked_*).
    static func linkedRefusalText(_ why: LinkedFolderGuard.Refusal, words: Words) -> String {
        switch why {
        case .inside: words.callIt("mac.linked_not_vault")
        case .around: words.callIt("mac.linked_holds_library")
        case .system: words.callIt("mac.linked_system")
        }
    }

    /// Where a book with no file (the sample) keeps a trust a scene set in
    /// memory (`Snapshot.linkForScene`). Never read from or written to disk.
    static let linkedTrustInMemory = "in-memory"

    /// This Mac's trust file for the open book, read once per book and kept.
    var linkedTrust: LinkedTrust {
        _ = linkedTrustRevision
        guard let build = source.build else {
            guard let cached = linkedTrustCache, cached.book == Self.linkedTrustInMemory else { return LinkedTrust() }
            return cached.trust
        }
        if linkedTrustCache?.book != build.rawValue {
            linkedTrustCache = (build.rawValue, LinkedTrust.read(LinkedTrust.url(for: build)))
        }
        return linkedTrustCache?.trust ?? LinkedTrust()
    }

    private func saveLinkedTrust(_ trust: LinkedTrust) throws {
        guard let build = source.build else { return }
        try LinkedTrust.write(trust, to: LinkedTrust.url(for: build))
        linkedTrustCache = (build.rawValue, trust)
        linkedTrustRevision &+= 1
    }

    /// Trust a folder the shop picked here (after the refusals passed).
    func confirmLinked(_ path: String) throws {
        var t = linkedTrust
        guard !t.holds(path) else { return }
        t.folders.append(path)
        try saveLinkedTrust(t)
    }

    /// Unlinked here: no longer read, even if an entry for it comes back in the book.
    func forgetLinked(_ path: String) throws {
        var t = linkedTrust
        let kept = t.folders.filter { !LinkedTrust.same($0, path) }
        guard kept.count != t.folders.count else { return }
        t.folders = kept
        try saveLinkedTrust(t)
    }

    /// The one adoption, on the first load of a book after this change:
    /// every own entry already in the book that passes the refusals.
    func adoptLinkedTrustIfDue() {
        guard source.build != nil else { return }
        var t = linkedTrust
        guard !t.adopted else { return }
        for path in linkedInBook where !t.holds(path) && linkedRefusal(path) == nil { t.folders.append(path) }
        t.adopted = true
        do { try saveLinkedTrust(t) }
        catch { FileHandle.standardError.write(Data("khayt: could not keep the linked folders this Mac trusts — \(RedactedError.describe(error))\n".utf8)) }
    }

    /// What the card says about one of this Mac's entries in the book.
    enum LinkedStanding: Equatable {
        /// Read and walked here.
        case trusted
        /// Never picked on this Mac: shown, not read, until confirmed here.
        case unconfirmed
        /// Refused here, and why.
        case refused(LinkedFolderGuard.Refusal)
    }

    func linkedStanding(_ path: String) -> LinkedStanding {
        if let why = linkedRefusal(path) { return .refused(why) }
        return linkedTrust.holds(path) ? .trusted : .unconfirmed
    }

    /// May this file, from a linked record, be handed to a slicer, the system
    /// or Quick Look: a regular file (not a symlink, folder or bundle), a model
    /// by its name and its real name, inside a folder this Mac trusts by its
    /// path AND its real path (#3394 H1). Asked afresh each time.
    ///
    /// A model is what the Mac files as one (`LibraryImport.kinds`: meshes,
    /// CAD, machine and resin files), wider than the desktop's five
    /// (`LinkedFolderGuard.openableName`) because the Mac's linked walk
    /// indexes all of them. None is an app, a script or a shortcut.
    nonisolated static func linkedModelName(_ path: String) -> Bool {
        let ext = (path as NSString).pathExtension.lowercased()
        return !ext.isEmpty && LibraryImport.kinds.contains(ext)
    }

    nonisolated static func linkedOpenable(_ path: String, trusted: [String]) -> Bool {
        linkedOpenURL(path, trusted: trusted) != nil
    }

    /// The file to open for a linked record, BY ITS REAL PATH, or nil. Every
    /// check of `linkedOpenable`, and the plain-file check
    /// (`LibraryImport.isRegularFile`: no symlink, no Finder alias, nothing
    /// the system runs) on the path and on its real path. What is opened,
    /// read or handed on is the real path that was checked, so a link swapped
    /// in under the name after the check is not followed (#3416 review).
    nonisolated static func linkedOpenURL(_ path: String, trusted: [String]) -> URL? {
        guard linkedModelName(path), LinkedFolderList.linkedHere(path, linked: trusted),
              let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              attrs[.type] as? FileAttributeType == .typeRegular,
              LibraryImport.isRegularFile(URL(fileURLWithPath: path)),
              let real = linkedRealPath(path), linkedModelName(real),
              LibraryImport.isRegularFile(URL(fileURLWithPath: real)) else { return nil }
        let inside = trusted.contains { folder in
            guard let rf = linkedRealPath(folder) else { return false }
            return LinkedFolderList.under(real, rf)
        }
        return inside ? URL(fileURLWithPath: real) : nil
    }
}

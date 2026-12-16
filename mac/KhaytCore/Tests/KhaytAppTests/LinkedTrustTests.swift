import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// #3394 on the Mac (Dec 16 2026, Dev Hub for Turki): a linked folder is read
/// only when this Mac picked it, and never a system or private folder; a
/// linked file is opened only when it is a regular model file inside one.
struct LinkedTrustTests {

    /// A temp folder, as the app writes paths (standardised), removed by the caller.
    static func temp() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "lt-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.standardizedFileURL   // as the app writes it: /var/…, its real path /private/var/…
    }

    @Test("the real list: the home folder and the private ones are refused, Documents and a NAS are not")
    func realSystemList() {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let sys = Shop.macSystemFolders()
        func why(_ p: String) -> LinkedFolderGuard.Refusal? {
            Shop.linkedRefusal(p, roots: [], system: sys, appData: nil)
        }
        #expect(why("/") == .system)
        #expect(why(home) == .system, "a home holds ~/Library and ~/.ssh")
        #expect(why(home + "/.ssh") == .system)
        #expect(why(home + "/Library/Mobile Documents") == .system)
        #expect(why("/Applications") == .system)
        #expect(why(home + "/Documents") == nil)
        #expect(why(home + "/Documents/Prints") == nil)
        #expect(why("/Volumes/NAS/Prints") == nil)
        #expect(why("relative/path") == .system, "only an absolute path is ever linked")
    }

    @Test("a refusal is asked of the real path: a link that leads into a guarded folder is refused")
    func realPathAsked() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let secret = base.appending(path: "secret"), lib = base.appending(path: "Library")
        try FileManager.default.createDirectory(at: secret, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: lib, withIntermediateDirectories: true)
        let toSecret = base.appending(path: "innocent"), toLib = base.appending(path: "prints")
        try FileManager.default.createSymbolicLink(at: toSecret, withDestinationURL: secret)
        try FileManager.default.createSymbolicLink(at: toLib, withDestinationURL: lib)
        let sys = LinkedFolderGuard.Folders(exact: ["/"], tree: [secret.path], around: [])
        #expect(Shop.linkedRefusal(toSecret.path, roots: [], system: sys, appData: nil) == .system)
        #expect(Shop.linkedRefusal(toLib.path, roots: [lib.path], system: sys, appData: nil) == .inside)
        #expect(Shop.linkedRefusal(base.appending(path: "x").path, roots: [], system: sys,
                                   appData: base.appending(path: "x/Khayt").path) == .system,
                "around Khayt's own data folder")
        #expect(Shop.linkedRefusal(base.appending(path: "ok").path, roots: [lib.path], system: sys, appData: nil) == nil)
    }

    @Test("open: a regular model file inside a trusted folder, by its path and its real path; nothing else")
    func openable() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let linked = base.appending(path: "Drive"), outside = base.appending(path: "elsewhere")
        for d in [linked, outside] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        func file(_ u: URL) throws -> String { try Data("solid".utf8).write(to: u); return u.path }
        let model = try file(linked.appending(path: "boat.stl"))
        let step = try file(linked.appending(path: "bracket.step"))
        let script = try file(linked.appending(path: "run.command"))
        let away = try file(outside.appending(path: "away.stl"))
        let pointer = linked.appending(path: "pointer.stl")
        try FileManager.default.createSymbolicLink(atPath: pointer.path, withDestinationPath: away)
        let bundle = linked.appending(path: "Tool.stl")
        try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
        let tunnel = linked.appending(path: "tunnel")
        try FileManager.default.createSymbolicLink(at: tunnel, withDestinationURL: outside)
        let trusted = [linked.path]

        #expect(Shop.linkedOpenable(model, trusted: trusted))
        #expect(Shop.linkedOpenable(step, trusted: trusted), "a CAD file the Mac files is a model")
        #expect(!Shop.linkedOpenable(model, trusted: []), "the book's path alone opens nothing")
        #expect(!Shop.linkedOpenable(script, trusted: trusted), "a planted script")
        #expect(!Shop.linkedOpenable(away, trusted: trusted), "outside every trusted folder")
        #expect(!Shop.linkedOpenable(pointer.path, trusted: trusted), "a symlink named like a model")
        #expect(!Shop.linkedOpenable(bundle.path, trusted: trusted), "a folder named like a model")
        #expect(!Shop.linkedOpenable(tunnel.appending(path: "away.stl").path, trusted: trusted),
                "a linked directory that leads outside: inside by its path, not by its real path")
        #expect(!Shop.linkedOpenable(linked.appending(path: "gone.stl").path, trusted: trusted))
    }

    @Test("the walk does not follow a symlinked folder out of the linked folder")
    func walkStaysInside() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let linked = base.appending(path: "Drive"), outside = base.appending(path: "elsewhere")
        for d in [linked, outside] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        try Data("solid".utf8).write(to: linked.appending(path: "inside.stl"))
        try Data("solid".utf8).write(to: outside.appending(path: "away.stl"))
        try FileManager.default.createSymbolicLink(at: linked.appending(path: "tunnel"), withDestinationURL: outside)
        try FileManager.default.createSymbolicLink(atPath: linked.appending(path: "pointer.stl").path,
                                                   withDestinationPath: outside.appending(path: "away.stl").path)
        let found = Shop.linkedWalk([linked], skippingAll: [], known: [], stop: nil)
        let names = found.flatMap(\.models).map(\.lastPathComponent)
        #expect(names == ["inside.stl"], "\(names)")
    }

    @MainActor @Test("a kind whose app runs the file on open is only ever shown in Finder; every other kind is a model")
    func revealOnly() {
        #expect(FileActions.revealOnly == ["scad", "ipt"])
        #expect(FileActions.revealOnly.isSubset(of: LibraryImport.kinds), "each is a kind the library files")
        for name in ["thing.scad", "PART.IPT"] { #expect(FileActions.isRevealOnly(URL(fileURLWithPath: "/x/" + name)), "\(name)") }
        for name in ["a.stl", "a.3mf", "a.step", "a.f3d", "a.ctb", "a.bgcode"] {
            #expect(!FileActions.isRevealOnly(URL(fileURLWithPath: "/x/" + name)), "\(name)")
        }
        let src = (try? LockRound3Tests.source("FileActions.swift")) ?? ""
        #expect(src.contains("guard !isRevealOnly(url), !runsOnOpen(url) else { reveal(url); return }"), "open")
        #expect(src.contains("guard !isRevealOnly(url) else { reveal(url); return nil }") && src.contains("guard !runsOnOpen(url) else { reveal(url); return nil }"), "the slicer")
        let lib = (try? LockRound3Tests.source("Shop+Library.swift")) ?? ""
        #expect(lib.contains("guard !FileActions.isRevealOnly(url), !FileActions.runsOnOpen(url) else { FileActions.reveal(url); return }"), "Quick Look")
    }

    @MainActor @Test("a model's papers are regular PDFs: a link named like one is not offered")
    func guidesRegularOnly() async throws {
        let src = try LockRound3Tests.source("Shop+Customers.swift")
        #expect(src.contains(".filter { LibraryImport.isRegularFile($0) }"))
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let real = base.appending(path: "guide.pdf")
        try Data("%PDF".utf8).write(to: real)
        let link = base.appending(path: "trap.pdf")
        try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "/System/Applications/Calculator.app")
        #expect(LibraryImport.isRegularFile(real) && !LibraryImport.isRegularFile(link))
    }

    @Test("the trust file: 0600, beside the book, never adopted until it says so")
    func trustFile() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let url = base.appending(path: LinkedTrust.fileName)
        #expect(LinkedTrust.read(url) == LinkedTrust(), "absent: empty, not adopted")
        try LinkedTrust.write(LinkedTrust(folders: ["/Volumes/NAS"], adopted: true), to: url)
        let perms = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
        #expect(perms == 0o600)
        #expect(LinkedTrust.read(url) == LinkedTrust(folders: ["/Volumes/NAS"], adopted: true))
        // FAILS CLOSED (#3416 review): there but not readable is adopted with
        // nothing, so the adoption never runs again from the book.
        try Data("not json".utf8).write(to: url)
        #expect(LinkedTrust.read(url) == LinkedTrust(adopted: true), "unreadable: trusts nothing, never adopts again")
        try Data(#"{"version":1,"folders":["/Volumes/NAS"]}"#.utf8).write(to: url)
        #expect(LinkedTrust.read(url) == LinkedTrust(folders: ["/Volumes/NAS"], adopted: true),
                "the desktop's shape, no `adopted`: read as adopted")
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createSymbolicLink(atPath: url.path, withDestinationPath: base.appending(path: "gone").path)
        #expect(LinkedTrust.read(url) == LinkedTrust(adopted: true), "a dangling link is there, not absent")
        #expect(LinkedTrust.url(for: .shipped).deletingLastPathComponent() == StoreReader.Build.shipped.storeURL.deletingLastPathComponent())
    }

    @Test("the Mac's trust file is its own: never the desktop's linked-confirmed.json in the same folder")
    func trustFileName() throws {
        #expect(LinkedTrust.fileName == "mac-linked-trust.json")
        let desktop = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "lib/main/linked-folders.js"), encoding: .utf8)
        #expect(desktop.contains("linked-confirmed.json"), "the desktop's own name, which the Mac must not share")
        #expect(!desktop.contains(LinkedTrust.fileName))
    }

    /// A Finder alias at `alias` to `target`, as Finder's Make Alias writes it.
    static func alias(_ alias: URL, to target: URL) throws {
        let data = try target.bookmarkData(options: .suitableForBookmarkFile, includingResourceValuesForKeys: nil, relativeTo: nil)
        try URL.writeBookmarkData(data, to: alias)
    }

    @MainActor @Test("a Finder alias named like a model is not a model: refused to open, to walk, to list, as a paper (#3416 review)")
    func aliasRefused() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let linked = base.appending(path: "Drive")
        try FileManager.default.createDirectory(at: linked, withIntermediateDirectories: true)
        let target = linked.appending(path: "target.command")
        try Data("#!/bin/sh\necho hi\n".utf8).write(to: target)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: target.path)
        let model = linked.appending(path: "boat.stl")
        try Data("solid".utf8).write(to: model)
        let trap = linked.appending(path: "alias.stl")
        try Self.alias(trap, to: target)

        // What made it dangerous: lstat and realpath both call it a plain file.
        let attrs = try FileManager.default.attributesOfItem(atPath: trap.path)
        #expect(attrs[.type] as? FileAttributeType == .typeRegular, "the probe's finding, reproduced")
        #expect(linkedRealPath(trap.path).map { URL(fileURLWithPath: $0).lastPathComponent } == "alias.stl",
                "realpath answers itself, not the target")
        #expect((try? trap.resourceValues(forKeys: [.isAliasFileKey]))?.isAliasFile == true)

        #expect(!LibraryImport.isRegularFile(trap))
        #expect(LibraryImport.isRegularFile(model))
        #expect(!Shop.linkedOpenable(trap.path, trusted: [linked.path]))
        #expect(Shop.linkedOpenURL(trap.path, trusted: [linked.path]) == nil)
        #expect(Shop.linkedOpenURL(model.path, trusted: [linked.path]) != nil)
        let walked = Shop.linkedWalk([linked], skippingAll: [], known: [], stop: nil).flatMap(\.models).map(\.lastPathComponent)
        #expect(walked == ["boat.stl"], "the walk never indexes it: \(walked)")
        #expect(try LockRound3Tests.source("Shop+Customers.swift").contains("Self.soleModel(in: contents.filter(LibraryImport.isRegularFile))"), "nor as the one model in a record's folder")
        let paper = linked.appending(path: "guide.pdf")
        try Self.alias(paper, to: target)
        #expect(!LibraryImport.isRegularFile(paper), "nor as a model's paper")
        #expect(PrinterSend.slicedFiles(in: linked).isEmpty, "nor as G-code")
        let gcode = linked.appending(path: "boat.gcode")
        try Self.alias(gcode, to: target)
        #expect(PrinterSend.slicedFiles(in: linked).isEmpty, "an alias named .gcode is not sent")
    }

    @Test("a per-file Open With binding is refused like an alias: boat.stl bound to Terminal is not a model (#3417)")
    func openWithRefused() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let model = base.appending(path: "boat.stl")
        try Data("solid".utf8).write(to: model)
        #expect(LibraryImport.isRegularFile(model) && !FileActions.runsOnOpen(model))
        // The binding as Finder's Get Info writes it (a fixture: nothing is opened).
        let binding = Data(#"{"bundleidentifier":"com.apple.Terminal","path":"/System/Applications/Utilities/Terminal.app"}"#.utf8)
        let set = model.withUnsafeFileSystemRepresentation { p in
            binding.withUnsafeBytes { setxattr(p!, LibraryImport.openWithAttribute, $0.baseAddress, binding.count, 0, XATTR_NOFOLLOW) }
        }
        #expect(set == 0, "the fixture's binding was written")
        #expect(LibraryImport.hasOpenWith(model))
        #expect(!LibraryImport.isRegularFile(model))
        #expect(FileActions.runsOnOpen(model), "shown in Finder, never opened")
        #expect(Shop.linkedOpenURL(model.path, trusted: [base.path]) == nil)
    }

    @MainActor @Test("every file Khayt opens, not only a linked one, goes through the same refusal (#3417 b)")
    func everyOpenGuarded() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let folder = base.appending(path: "Plain folder")
        let app = base.appending(path: "Tool.app")
        for d in [folder, app] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        let target = base.appending(path: "run.command")
        try Data("#!/bin/sh\n".utf8).write(to: target)
        let alias = base.appending(path: "receipt.pdf")
        try Self.alias(alias, to: target)
        let pdf = base.appending(path: "invoice.pdf")
        try Data("%PDF".utf8).write(to: pdf)
        #expect(!FileActions.runsOnOpen(folder), "a plain folder opens in Finder")
        #expect(FileActions.runsOnOpen(app), "an app bundle is not opened")
        #expect(FileActions.runsOnOpen(alias), "an alias named like a paper is not opened")
        #expect(!FileActions.runsOnOpen(pdf))
        #expect(!FileActions.runsOnOpen(URL(string: "https://khaytapp.com")!), "a web page is not a file")
        #expect(!FileActions.runsOnOpen(base.appending(path: "gone.stl")), "nothing there runs nothing")
        let dangling = base.appending(path: "dangling.stl")
        try FileManager.default.createSymbolicLink(atPath: dangling.path, withDestinationPath: base.appending(path: "nowhere").path)
        #expect(FileActions.runsOnOpen(dangling), "a dangling link is there, and is not a plain file")

        // The places that open a file hand it to the guard, never straight to NSWorkspace.
        for (file, line) in [("LibraryInspector.swift", "FileActions.open(paper)"),
                             ("TimelapseProofCard.swift", "FileActions.open(file)"),
                             ("ProductDocs.swift", "FileActions.open(at)"),
                             ("OrcaFilaments.swift", "FileActions.open(f.filamentDir)"),
                             ("Shop+PhoneExpense.swift", "!FileActions.runsOnOpen(url), NSWorkspace.shared.open(url)"),
                             ("Shop+Library.swift", "FileActions.open(url)")] {
            #expect(try LockRound3Tests.source(file).contains(line), "\(file)")
        }
        for file in ["LibraryInspector.swift", "TimelapseProofCard.swift", "ProductDocs.swift", "OrcaFilaments.swift"] {
            #expect(!(try LockRound3Tests.source(file)).contains("NSWorkspace.shared.open("), "\(file) opens nothing directly")
        }
    }

    @Test("what the system runs is never a plain file, whatever it is called")
    func runnableRefused() throws {
        let base = try Self.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        for name in ["run.command", "run.sh", "Tool.app"] {
            let u = base.appending(path: name)
            try Data("x".utf8).write(to: u)
            #expect(!LibraryImport.isRegularFile(u), "\(name)")
        }
        for name in ["a.stl", "a.3mf", "a.step", "a.gcode", "a.pdf"] {
            let u = base.appending(path: name)
            try Data("x".utf8).write(to: u)
            #expect(LibraryImport.isRegularFile(u), "\(name)")
        }
    }

    @Test("what is opened is the real path that was checked, not the book's")
    func opensTheRealPath() throws {
        let base = try Self.temp()   // /var/…, whose real path is /private/var/…
        defer { try? FileManager.default.removeItem(at: base) }
        let model = base.appending(path: "boat.stl")
        try Data("solid".utf8).write(to: model)
        let url = try #require(Shop.linkedOpenURL(model.path, trusted: [base.path]))
        #expect(url.path == linkedRealPath(model.path))
        #expect(url.path.hasPrefix("/private/"), "\(url.path)")
    }

    @MainActor @Test("the reads beside opening go through the same gate: the phone's file, the G-code beside a model, Bring Back")
    func readsGated() throws {
        let phone = try LockRound3Tests.source("Shop+PhoneLibrary.swift")
        #expect(phone.contains("return Self.linkedOpenURL(path, trusted: places)"))
        #expect(!phone.contains("LibraryMove.under(path, $0) }) else { return nil }"), "the prefix check alone is gone")
        let printers = try LockRound3Tests.source("Shop+Printers.swift")
        #expect(printers.contains("let model = Self.linkedOpenURL(path, trusted: linkedFolders)"))
        let back = try LockRound3Tests.source("LinkedFolders.swift")
        #expect(back.contains("let model = Self.linkedOpenURL(path, trusted: linkedFolders) else { return }"))
        #expect(back.contains("Self.fillDownloaded(id: file.id, file: model,"))
    }

    @MainActor @Test("each refusal says its own sentence, in both languages")
    func sentences() async {
        for lang in ["en", "ar"] {
            let w = Words(); await w.load(lang, engine: nil)
            #expect(Shop.linkedRefusalText(.inside, words: w) == w.callIt("mac.linked_not_vault"))
            #expect(Shop.linkedRefusalText(.around, words: w) == w.callIt("mac.linked_holds_library"))
            #expect(Shop.linkedRefusalText(.system, words: w) == w.callIt("mac.linked_system"))
            #expect(w.callIt("mac.linked_system") != "mac.linked_system", "\(lang)")
        }
    }
}

/// Through the app, on a temp book (the serialised suite's one global seam).
extension LibraryEditPerfTests {

    @Test("the one adoption: the book's own entries are trusted once, a refused one is not, and it never runs again")
    func linkedAdoption() async throws {
        let base = try LinkedTrustTests.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let drive = base.appending(path: "Drive"), secret = base.appending(path: "Secret")
        for d in [drive, secret] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        let sys = LinkedFolderGuard.Folders(exact: ["/"], tree: [secret.path], around: [])
        try await Self.withLinkedBook([drive, secret], system: sys) { shop, _ async throws in
            #expect(shop.linkedInBook == [drive.path, secret.path])
            #expect(shop.linkedFolders == [drive.path], "the guarded one is not adopted")
            #expect(shop.linkedStanding(secret.path) == .refused(.system))
            let kept = LinkedTrust.read(LinkedTrust.url(for: .shipped))
            #expect(kept.adopted && kept.folders == [drive.path])
        }
    }

    @Test("after the adoption, a new plain string in the book is shown, not read, until it is confirmed here")
    func linkedNewEntryWaits() async throws {
        let base = try LinkedTrustTests.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let drive = base.appending(path: "Drive")
        try FileManager.default.createDirectory(at: drive, withIntermediateDirectories: true)
        try Data("solid".utf8).write(to: drive.appending(path: "a.stl"))
        let row = Self.linkedRow("PF-a", drive.appending(path: "a.stl"))
        try await Self.withLinkedBook([drive], rows: [row], trust: LinkedTrust(folders: [], adopted: true)) { shop, url async throws in
            #expect(shop.linkedFolders.isEmpty, "written into the book after the adoption: not trusted")
            #expect(shop.linkedStanding(drive.path) == .unconfirmed)
            let file = try #require(shop.files.first { $0.id == "PF-a" })
            #expect(shop.modelFile(for: file) == nil, "nothing under it opens")
            await shop.rescanLinkedFolders()
            #expect(shop.files.count == 1, "nothing under it is walked")

            await shop.linkFolder(drive)   // what the picker hands back on "Confirm on this Mac"
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(shop.linkedFolders == [drive.path])
            #expect(Self.strings(try Self.library(url)["linked"]) == [drive.path], "the book is not written twice")
            #expect(shop.modelFile(for: try #require(shop.files.first { $0.id == "PF-a" })) != nil)

            await shop.unlinkFolder(drive.path)
            #expect(!LinkedTrust.read(LinkedTrust.url(for: .shipped)).holds(drive.path), "unlinked: forgotten here")
        }
    }

    @Test("a system folder is refused at link time with its sentence, and nothing is written")
    func linkedSystemRefused() async throws {
        let base = try LinkedTrustTests.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let secret = base.appending(path: "Secret/.ssh")
        try FileManager.default.createDirectory(at: secret, withIntermediateDirectories: true)
        let sys = LinkedFolderGuard.Folders(exact: ["/"], tree: [secret.path], around: [])
        try await Self.withLinkedBook([], system: sys) { shop, url async throws in
            await shop.linkFolder(base.appending(path: "Secret"))
            #expect(shop.libraryMoveProblem == shop.words.callIt("mac.linked_system"))
            #expect(Self.strings(try Self.library(url)["linked"]).isEmpty)
            #expect(shop.linkedTrust.folders.isEmpty)
        }
    }

    @Test("unlinking one folder keeps another entry this Mac has not confirmed, in the book")
    func linkedUnlinkKeepsUnconfirmed() async throws {
        let base = try LinkedTrustTests.temp()
        defer { try? FileManager.default.removeItem(at: base) }
        let a = base.appending(path: "A"), b = base.appending(path: "B")
        for d in [a, b] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
        try await Self.withLinkedBook([a, b], trust: LinkedTrust(folders: [a.path], adopted: true)) { shop, url async throws in
            #expect(shop.linkedFolders == [a.path])
            await shop.unlinkFolder(a.path)
            #expect(shop.libraryMoveProblem == nil, "\(shop.libraryMoveProblem ?? "")")
            #expect(Self.strings(try Self.library(url)["linked"]) == [b.path])
        }
    }
}

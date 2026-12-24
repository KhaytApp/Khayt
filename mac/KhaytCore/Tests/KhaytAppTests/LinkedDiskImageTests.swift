import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Linked files on a REAL volume: a disk image this test makes, mounts on a
/// folder of its own, and unmounts while the shop is open. Off by default —
/// it runs `hdiutil` — and turned on with `KHAYT_DISK_IMAGE=1`.
///
/// It only ever detaches its own mount point, a folder in the temporary
/// directory it has just made.
extension LibraryEditPerfTests {

    nonisolated static var usesDiskImage: Bool { ProcessInfo.processInfo.environment["KHAYT_DISK_IMAGE"] == "1" }

    struct DiskImage {
        let home: URL
        var file: URL { home.appending(path: "drive.dmg") }
        var mount: URL { home.appending(path: "Drive") }

        /// A volume is on `mount`: another device than the folder around it.
        var mounted: Bool {
            var a = stat(), b = stat()
            return lstat(mount.path, &a) == 0 && lstat(home.path, &b) == 0 && a.st_dev != b.st_dev
        }

        @concurrent static func hdiutil(_ arguments: [String]) async throws {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
            p.arguments = arguments
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            try p.run()
            p.waitUntilExit()
            guard p.terminationStatus == 0 else {
                throw CocoaError(.fileWriteUnknown, userInfo: [NSLocalizedDescriptionKey: "hdiutil \(arguments.first ?? "") gave \(p.terminationStatus)"])
            }
        }

        init(format: String) async throws {
            home = FileManager.default.temporaryDirectory
                .appending(path: "khayt-disk-" + UUID().uuidString)
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
            try await Self.hdiutil(["create", "-size", "40m", "-fs", format, "-volname", "KHAYTTEST", file.path])
        }

        func attach() async throws {
            try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
            try await Self.hdiutil(["attach", "-nobrowse", "-noautoopen", "-mountpoint", mount.path, file.path])
            #expect(mounted)
        }

        func detach(force: Bool = false) async throws {
            guard mounted else { return }
            try await Self.hdiutil(["detach", mount.path] + (force ? ["-force"] : []))
            #expect(!mounted)
        }

        func remove() async {
            try? await detach(force: true)
            guard !mounted else { return }   // never delete through a volume still mounted
            try? FileManager.default.removeItem(at: home)
        }
    }

    @Test("a linked drive that is really unmounted, and what happens to its files meanwhile",
          .enabled(if: usesDiskImage), arguments: ["APFS", "ExFAT"])
    func realDrive(format: String) async throws {
        let disk = try await DiskImage(format: format)
        let pause = Shop.linkedSettlePause
        Self.linkedWaits(settle: .milliseconds(200))
        do { try await Self.onRealDrive(disk) } catch { Issue.record(error, "\(format)") }
        Self.linkedWaits(settle: pause)
        await disk.remove()
        #expect(!disk.mounted)
    }

    static func onRealDrive(_ disk: DiskImage) async throws {
        try await disk.attach()
        let dragon = disk.mount.appending(path: "Dragons/dragon.stl"), egg = disk.mount.appending(path: "Eggs/egg.stl")
        try LinkedScanTests.model(dragon, size: 10)
        try LinkedScanTests.model(egg, size: 12)
        try dated(dragon, 1_700_000_000)
        try await withLinkedBook([disk.mount]) { shop, url in
            shop.linkedIsOnline = { LinkedCloud.isOnlineOnly($0) }
            await shop.rescanLinkedFolders()
            #expect(shop.files.count == 2, "\(shop.libraryMoveProblem ?? "")")
            let first = try linkedRows(url)
            func id(_ file: URL) throws -> JSONValue {
                try #require(first.first { $0["externalPath"] == .string(file.standardizedFileURL.path) }?["id"])
            }
            let dragonId = try id(dragon), eggId = try id(egg)
            @MainActor func row(_ id: JSONValue) throws -> [String: JSONValue] {
                try #require(try linkedRows(url).first { $0["id"] == id })
            }

            // UNMOUNTED: first an empty mount point, then none at all.
            var at = Shop.bookStamp(url)
            try await disk.detach()
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "an empty mount point changed the book")
            try FileManager.default.removeItem(at: disk.mount)
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "a drive that is away changed the book")

            // BACK, with nothing changed: nothing written.
            try await disk.attach()
            await shop.rescanLinkedFolders()
            #expect(Shop.bookStamp(url) == at, "the same drive again was written")

            // PULLED OUT between the two looks at a replaced file.
            let was = try row(dragonId)
            try LinkedScanTests.model(dragon, size: 30)
            try dated(dragon, 1_700_009_000)
            at = Shop.bookStamp(url)
            Self.linkedWaits(settle: .seconds(4))
            let scan = Task { await shop.rescanLinkedFolders() }
            try await Task.sleep(for: .milliseconds(1000))
            try await disk.detach(force: true)
            await scan.value
            #expect(Shop.bookStamp(url) == at, "a drive pulled out mid-look changed the book")
            Self.linkedWaits(settle: .milliseconds(200))

            // Back again: now it is read, on the same record.
            try await disk.attach()
            await shop.rescanLinkedFolders()
            let now = try row(dragonId)
            let hash = try #require(try LibraryImport.contentHash(of: dragon))
            #expect(now["contentHash"] == .string(hash) && now["contentHash"] != was["contentHash"])
            #expect(now["geometryKey"] != was["geometryKey"])

            // RENAMED and moved while the shop was not looking.
            let blue = disk.mount.appending(path: "Sold/blue egg.stl")
            try FileManager.default.createDirectory(at: blue.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: egg, to: blue)
            await shop.rescanLinkedFolders()
            #expect(try row(eggId)["externalPath"] == .string(blue.standardizedFileURL.path))
            #expect(try linkedRows(url).count == 2, "the moved file came in twice")

            // COPIED SLOWLY: added to through both looks.
            let slow = disk.mount.appending(path: "Slow/slow.stl")
            let whole = MeshTests.binarySTL(MeshTests.boxFacets(17, 17, 17))
            try FileManager.default.createDirectory(at: slow.deletingLastPathComponent(), withIntermediateDirectories: true)
            try whole.prefix(200).write(to: slow)
            Self.linkedWaits(settle: .milliseconds(600))
            let looking = Task { await shop.rescanLinkedFolders() }
            let pen = try FileHandle(forWritingTo: slow)
            try pen.seekToEnd()
            for n in 0..<40 {
                try pen.write(contentsOf: whole.dropFirst(200 + n * 10).prefix(10))
                try await Task.sleep(for: .milliseconds(50))
            }
            await looking.value
            #expect(try linkedRows(url).count == 2, "half a file was indexed")
            try pen.write(contentsOf: whole.dropFirst(600))
            try pen.close()
            await shop.rescanLinkedFolders()
            let added = try #require(try linkedRows(url).first { $0["externalPath"] == .string(slow.standardizedFileURL.path) })
            #expect(added["contentHash"] == .string(try #require(try LibraryImport.contentHash(of: slow))))
        }
    }
}

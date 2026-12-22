import Foundation
import Testing

/// A PROGRAM RUN BLOCKS ITS THREAD, so it never runs on Swift's cooperative pool (Dev Hub, Dec 10).
///
/// `BoundedProcess.run` waits on semaphores for as long as the program runs: a slice can take three
/// minutes. On the cooperative pool (a `Task`, `Task.detached`, an `async` function's own thread), a few
/// of those at once hold every pool thread, and every `await` in the app stops: the deadlock CI hit
/// before. So each call that ends in a program run is made from its own DispatchQueue behind a
/// continuation, or through `PinWork.run` (Dispatch).
///
/// This pins every such call site. A NEW one fails here until it is checked and added, with the hop it
/// sits behind (`hop`, found within the lines above it) or, for a wrapper that only runs a program for
/// its caller, the reason its callers are already off the pool.
struct BlockingOffThePoolTests {
    struct Site { let file: String; let call: String; let count: Int; let hop: String? }

    static let blocking = ["SlicerRun.slice(", "BoundedProcess.run(", "ArchiveMembers.list(",
                           "ArchiveMembers.extract(", "ModelInfo."]

    static let sites: [Site] = [
        // The two slicer runs: each on its own queue.
        Site(file: "Shop+PrintPrep.swift", call: "SlicerRun.slice(", count: 1, hop: "SlicerRun.queue.async {"),
        Site(file: "LanServer.swift", call: "SlicerRun.slice(", count: 1, hop: "LanServer.measureQueue.async {"),
        // tar for an archive import, on its own queue.
        Site(file: "ArchiveImport.swift", call: "BoundedProcess.run(", count: 1, hop: "Self.tarQueue.async {"),
        // Archive listings for the library's folders and health checks: PinWork.
        Site(file: "Shop+ArchiveFolders.swift", call: "ArchiveMembers.list(", count: 1, hop: "PinWork.run {"),
        Site(file: "Shop+LibraryHealth.swift", call: "ArchiveMembers.list(", count: 1, hop: "PinWork.run {"),
        // Wrappers: they run the program FOR their caller, and are checked through their callers.
        Site(file: "SlicerRun.swift", call: "BoundedProcess.run(", count: 1, hop: nil),       // inside `slice`
        Site(file: "ModelInfo.swift", call: "BoundedProcess.run(", count: 1, hop: nil),       // no caller outside
        Site(file: "ArchiveMembers.swift", call: "BoundedProcess.run(", count: 2, hop: nil),  // `runTar`
        Site(file: "WebSaveAttach.swift", call: "ArchiveMembers.list(", count: 1, hop: nil),  // `modelOut`
        Site(file: "WebSaveAttach.swift", call: "ArchiveMembers.extract(", count: 1, hop: nil),
    ]

    /// The app's sources, comment lines and declarations left out.
    static func sources() throws -> [String: [String]] {
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        var out: [String: [String]] = [:]
        for name in try FileManager.default.contentsOfDirectory(atPath: dir.path) where name.hasSuffix(".swift") {
            out[name] = try String(contentsOf: dir.appending(path: name), encoding: .utf8).components(separatedBy: "\n")
        }
        return out
    }

    static func isCode(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        return !t.hasPrefix("//") && !t.hasPrefix("*") && !t.contains("func ")
    }

    @Test("every call that runs a program is a known site, and each sits behind its own queue")
    func everySiteKnown() throws {
        let src = try Self.sources()
        // Found: (file, call) → line numbers.
        var found: [String: [Int]] = [:]
        for (file, lines) in src {
            for (i, line) in lines.enumerated() where Self.isCode(line) {
                for call in Self.blocking where line.contains(call) {
                    // ModelInfo inside its own file is the wrapper itself.
                    if call == "ModelInfo.", file == "ModelInfo.swift" { continue }
                    found["\(file)|\(call)", default: []].append(i)
                }
            }
        }
        let known = Dictionary(uniqueKeysWithValues: Self.sites.map { ("\($0.file)|\($0.call)", $0) })
        let unknown = found.keys.filter { known[$0] == nil }.sorted()
        #expect(unknown.isEmpty, "a new call that runs a program: put it on its own DispatchQueue or PinWork, then add it here: \(unknown)")
        for site in Self.sites {
            let key = "\(site.file)|\(site.call)"
            let at = found[key] ?? []
            #expect(at.count == site.count, "\(key): \(at.count) calls, \(site.count) listed")
            guard let hop = site.hop, let lines = src[site.file] else { continue }
            for i in at {
                let above = lines[max(0, i - 6)...i].joined(separator: "\n")
                #expect(above.contains(hop), "\(key) line \(i + 1) is not right inside `\(hop)`")
            }
        }
    }

    @Test("the wrappers are reached only from off the pool")
    func wrappersCalledOffThePool() throws {
        let src = try Self.sources()
        // `modelOut` (WebSaveAttach's listing and extraction) runs only inside PinWork.
        let web = try #require(src["WebSaveAttach.swift"]).joined(separator: "\n")
        let modelOutCalls = web.components(separatedBy: "Self.modelOut(").count - 1
        let viaPinWork = web.components(separatedBy: "PinWork.run { Result { try Self.modelOut(").count - 1
        #expect(modelOutCalls >= 1 && modelOutCalls == viaPinWork, "modelOut called outside PinWork")
        // `SlicerRun.slice` is checked at its two callers above; `ModelInfo` has none outside its file.
        let modelInfoUsers = src.filter { $0.key != "ModelInfo.swift" && $0.value.contains { Self.isCode($0) && $0.contains("ModelInfo.") } }
        #expect(modelInfoUsers.isEmpty, "ModelInfo is called from \(modelInfoUsers.keys.sorted()): check its thread and add it")
    }
}

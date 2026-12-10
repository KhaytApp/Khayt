import Foundation
import Testing
@testable import KhaytApp

/// The Mac security audit of Dec 9 (beta.45 → main, #3199/#2952/#3200 heads): M1, M2 and the LOWs.
@Suite(.serialized)
struct MacAuditDec9Tests {
    static func scratch() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-audit-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func mode(_ url: URL) throws -> Int {
        try #require(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int)
    }

    static func source(_ name: String) throws -> String {
        try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp/\(name)"), encoding: .utf8)
    }

    @Test("M1: the export is 0600 from its first byte, replaces what was picked whole, and leaves no part behind")
    func exportPrivate() throws {
        let dir = try Self.scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appending(path: "khayt-cloud-export.json")
        let data = Data(#"{"buyers":[{"email":"a@example.com"}]}"#.utf8)
        try Shop.writePrivately(data, to: url)
        #expect(try Data(contentsOf: url) == data)
        #expect(try Self.mode(url) & 0o777 == 0o600)
        // A file already there (Replace in the save panel), world-readable: replaced by a private one.
        try Data("old".utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
        try Shop.writePrivately(data, to: url)
        #expect(try Data(contentsOf: url) == data && Self.mode(url) & 0o777 == 0o600)
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path) == ["khayt-cloud-export.json"], "no .part left")
        // A folder that does not exist: refused, nothing written anywhere.
        let missing = dir.appending(path: "gone/export.json")
        #expect(throws: (any Error).self) { try Shop.writePrivately(data, to: missing) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path) == ["khayt-cloud-export.json"])
    }

    @Test("M2: export, delete and cancel ask the staff lock; the export writer names its one caller")
    func lockAsked() throws {
        let src = try Self.source("Shop+CloudDeletion.swift")
        for f in ["func exportCloudData()", "func requestCloudDeletion(", "func cancelCloudDeletion()"] {
            let start = try #require(src.range(of: f), Comment(rawValue: f))
            let body = String(src[start.lowerBound...].prefix(900))
            #expect(body.contains("permitted(\"cloud\", \"edit\")"), Comment(rawValue: f))
        }
        let writer = try #require(src.range(of: "static func writePrivately("))
        let writerBody = String(src[writer.lowerBound...].prefix(600))
        #expect(!writerBody.contains("// lock: system"), "the export writer's opt-out is gone")
        #expect(writerBody.contains("// lock: callers — exportCloudData"))
    }

    @Test("LOW: every request body a client sends is decoded under the depth guard")
    func bodiesGuarded() throws {
        for file in ["LanServer.swift", "LanServer+Connector.swift"] {
            let src = try Self.source(file)
            for bad in ["from: request.body)", "from: sealed)", "from: plain)"] {
                let raw = src.components(separatedBy: "\n").filter { $0.contains("JSONDecoder().decode(") && $0.contains(bad) }
                #expect(raw.isEmpty, Comment(rawValue: "\(file): \(raw)"))
            }
        }
        // And the guard holds: 40 levels is refused, a real body is read.
        #expect(LanServer.body(Data((String(repeating: "[", count: 40) + String(repeating: "]", count: 40)).utf8)) == nil)
        #expect(LanServer.body(Data(#"{"a":[1,{"b":2}]}"#.utf8)) != nil)
    }

    @Test("LOW: a declined camera is kept as a hash, and an entry stored in the clear still counts")
    func cameraHashed() {
        let entry = Shop.cameraNotNowEntry("MACH-U1", "http://admin:secret@192.168.1.40/webcam")
        #expect(entry.count == 64 && !entry.contains("192.168") && !entry.contains("secret"))
        #expect(entry == Shop.cameraNotNowEntry("MACH-U1", "http://admin:secret@192.168.1.40/webcam"))
        #expect(entry != Shop.cameraNotNowEntry("MACH-U2", "http://admin:secret@192.168.1.40/webcam"))
        // What an earlier build wrote is read as the same hash, so nothing declined is asked again.
        #expect(Shop.hashed("MACH-U1|http://admin:secret@192.168.1.40/webcam") == entry)
    }

    @Test("LOW: an address that is not Khayt Cloud is named before the password goes to it")
    @MainActor func foreignServer() {
        for official in ["https://cloud.khaytapp.com", "https://cloud.khaytapp.com/", " HTTPS://CLOUD.KHAYTAPP.COM ", ""] {
            #expect(CloudSignInSheet.foreignHost(official) == nil, Comment(rawValue: official))
        }
        #expect(CloudSignInSheet.foreignHost("https://cloud.khaytapp.com.evil.example") == "cloud.khaytapp.com.evil.example")
        #expect(CloudSignInSheet.foreignHost("https://khayt.myshop.sa:8443/") == "khayt.myshop.sa")
        #expect(CloudSignInSheet.foreignHost("not a url") == "not a url")
    }
}

import Foundation
import Testing
@testable import KhaytCore

/// The most members one zip may list (`Zip.maxEntries`), held to the same
/// cases as `lib/zip-read.js` MAX_ENTRIES: `test/fixtures/zip-entry-cap-vectors.json`.
/// Each case is a recipe, built here exactly as `test/zip-entry-cap.test.js`
/// builds it: `entries` empty stored members, an end record that DECLARES
/// `declared` (zip64 records past 65,534).
@Suite struct ZipEntryCapTests {

    static let repo = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()

    struct Case { let name: String; let entries: Int; let declared: Int; let listed: Int; let refused: Bool }

    static let fixture: (max: Int, cases: [Case]) = {
        guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/zip-entry-cap-vectors.json")),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let max = root["maxEntries"] as? Int,
              let list = root["cases"] as? [[String: Any]] else { return (0, []) }
        let cases = list.compactMap { o -> Case? in
            guard let n = o["name"] as? String, let e = o["entries"] as? Int, let d = o["declared"] as? Int,
                  let l = o["listed"] as? Int, let r = o["refused"] as? Bool else { return nil }
            return Case(name: n, entries: e, declared: d, listed: l, refused: r)
        }
        return (max, cases)
    }()

    static func build(entries: Int, declared: Int) -> Data {
        var out = [UInt8]()
        out.reserveCapacity(entries * 100 + 128)
        func u16(_ v: Int) { out.append(UInt8(v & 0xFF)); out.append(UInt8((v >> 8) & 0xFF)) }
        func u32(_ v: Int) { for i in 0..<4 { out.append(UInt8((v >> (8 * i)) & 0xFF)) } }
        func u64(_ v: Int) { for i in 0..<8 { out.append(UInt8((v >> (8 * i)) & 0xFF)) } }
        var offsets: [Int] = []
        for i in 0..<entries {
            let name = Array("f\(i).txt".utf8)
            offsets.append(out.count)
            u32(0x0403_4b50); u16(20); u16(0); u16(0); u16(0); u16(0); u32(0); u32(0); u32(0)
            u16(name.count); u16(0); out.append(contentsOf: name)
        }
        let directoryAt = out.count
        for i in 0..<entries {
            let name = Array("f\(i).txt".utf8)
            u32(0x0201_4b50); u16(20); u16(20); u16(0); u16(0); u16(0); u16(0); u32(0); u32(0); u32(0)
            u16(name.count); u16(0); u16(0); u16(0); u16(0); u32(0); u32(offsets[i])
            out.append(contentsOf: name)
        }
        let directorySize = out.count - directoryAt
        let big = declared > 0xFFFE
        if big {
            let recordAt = out.count
            u32(0x0606_4b50); u64(44); u16(45); u16(45); u32(0); u32(0)
            u64(declared); u64(declared); u64(directorySize); u64(directoryAt)
            u32(0x0706_4b50); u32(0); u64(recordAt); u32(1)
        }
        u32(0x0605_4b50); u16(0); u16(0)
        u16(big ? 0xFFFF : declared); u16(big ? 0xFFFF : declared)
        u32(big ? 0xFFFF_FFFF : directorySize); u32(big ? 0xFFFF_FFFF : directoryAt); u16(0)
        return Data(out)
    }

    @Test("the cap is the vectors' cap")
    func cap() {
        #expect(Zip.maxEntries == Self.fixture.max)
        #expect(Self.fixture.cases.count >= 5)
    }

    @Test("each case lists what the desktop lists, or is refused")
    func cases() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-zipcap-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        for c in Self.fixture.cases {
            let url = dir.appending(path: "case.zip")
            try Self.build(entries: c.entries, declared: c.declared).write(to: url)
            if c.refused {
                #expect(throws: Zip.Failure.self, "\(c.name)") { try Zip.entries(of: url) }
            } else {
                let listed = try Zip.entries(of: url)
                #expect(listed.count == c.listed, "\(c.name)")
                #expect(listed.last?.name == "f\(c.listed - 1).txt", "\(c.name)")
            }
        }
    }
}

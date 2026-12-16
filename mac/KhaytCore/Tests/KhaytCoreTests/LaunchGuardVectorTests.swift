import Foundation
import Testing
@testable import KhaytCore

/// `LaunchGuard` against the desktop's `lib/launch-guard.js`: the same file of
/// cases, every one (`test/fixtures/launch-guard-vectors.json`, #3417).
struct LaunchGuardVectorTests {

    struct Vectors: Decodable {
        struct Kind: Decodable { let name: String; let head: String; let kind: String? }
        struct Alias: Decodable { let name: String; let hex: String; let alias: Bool }
        let headBytes: Int
        let launcherKind: [Kind]
        let finderInfoIsAlias: [Alias]
    }

    static func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/launch-guard-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    static func bytes(_ hex: String) -> [UInt8] {
        let digits = Array(hex.filter(\.isHexDigit))
        return stride(from: 0, to: digits.count - 1, by: 2).map { UInt8(String(digits[$0...$0 + 1]), radix: 16)! }
    }

    @Test("the head the rule reads is the desktop's")
    func headBytes() throws {
        #expect(LaunchGuard.headBytes == (try Self.vectors().headBytes))
    }

    @Test("every launcherKind case: a document is nil, each kind of launcher is named")
    func launcherKind() throws {
        let v = try Self.vectors()
        #expect(v.launcherKind.count >= 30, "the shared file holds its cases")
        for c in v.launcherKind {
            #expect(LaunchGuard.launcherKind(Self.bytes(c.head)) == c.kind, "\(c.name)")
        }
    }

    @Test("every finderInfoIsAlias case, from the hex and from the bytes")
    func finderInfo() throws {
        let v = try Self.vectors()
        #expect(v.finderInfoIsAlias.count >= 7)
        for c in v.finderInfoIsAlias {
            #expect(LaunchGuard.finderInfoIsAlias(hex: c.hex) == c.alias, "\(c.name) (hex)")
            #expect(LaunchGuard.finderInfoIsAlias(Self.bytes(c.hex)) == c.alias, "\(c.name) (bytes)")
        }
    }
}

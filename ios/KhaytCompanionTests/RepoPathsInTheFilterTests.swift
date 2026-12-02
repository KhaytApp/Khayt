import XCTest

/// The iOS job only runs when a PR touches a path in `ios-contract.yml`'s
/// filter. Several tests read repo files outside `ios/` straight from the
/// checkout (`lib/plugin-manifest.js`, `plugins/samples/*.json`, …). A test
/// reading a path the filter misses would let a PR change that file without
/// the iOS job running at all. Every such path must match the filter.
final class RepoPathsInTheFilterTests: XCTestCase {

    private var root: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    private func filter() throws -> NSRegularExpression { try RepoFile.filter() }

    func testEveryRepoPathATestReadsIsInTheFilter() throws {
        let re = try filter()
        func inFilter(_ path: String) -> Bool {
            re.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil
        }
        XCTAssertTrue(inFilter("ios/KhaytCompanion/App.swift"), "the scan read the real pattern")
        XCTAssertFalse(inFilter("README.md"))

        // The repo's tracked top-level directories, NAMED, not listed from the
        // checkout at run time: a directory a CI step leaves behind (a build
        // folder, a cache) must not change what this test counts as a repo
        // path (#2546 went red on a words-only change). A new top-level
        // directory a test reads from goes here and in the workflow's pattern.
        let fm = FileManager.default
        let topDirs: Set<String> = Self.repoTopDirs
        for dir in topDirs.sorted() {
            var isDir: ObjCBool = false
            XCTAssertTrue(fm.fileExists(atPath: root.appending(path: dir).path, isDirectory: &isDir) && isDir.boolValue,
                          "RepoPathsInTheFilterTests.repoTopDirs names \(dir), which is not a directory in the checkout")
        }

        let tests = root.appending(path: "ios/KhaytCompanionTests")
        // A whole literal with no spaces (a message that names a path is not a read);
        // an interpolated one ends at its `\(`, and its prefix is checked.
        let literal = try NSRegularExpression(pattern: #""([A-Za-z0-9_.-]+/[^"\\\s]*)["\\]"#)
        var missed: [String] = []
        for name in try fm.contentsOfDirectory(atPath: tests.path) where name.hasSuffix(".swift") {
            let text = try String(contentsOf: tests.appending(path: name), encoding: .utf8)
            for m in literal.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let r = Range(m.range(at: 1), in: text) else { continue }
                let path = String(text[r])
                guard let top = path.split(separator: "/").first, topDirs.contains(String(top)) else { continue }
                if !inFilter(path) { missed.append("\(name): \(path)") }
            }
        }
        // One line per path, so the job log names it ("Which assertions failed").
        for miss in missed {
            XCTFail("repo path not in ios-contract.yml's pattern (the iOS job would skip PRs that change it): \(miss)")
        }
    }

    /// The phone links the KhaytCore product: the KhaytCore target and what
    /// it depends on. Each one's sources must be in the pattern, or a change
    /// there could stop the phone compiling with the iOS job skipped.
    func testEveryTargetThePhoneLinksIsInTheFilter() throws {
        let re = try filter()
        func inFilter(_ path: String) -> Bool { re.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil }
        let package = try String(contentsOf: root.appending(path: "mac/KhaytCore/Package.swift"), encoding: .utf8)
        let decl = try XCTUnwrap(package.range(of: #"\.target\(name: "KhaytCore", dependencies: \[([^\]]*)\]"#, options: .regularExpression),
                                 "KhaytCore's target line changed shape: read the new one here")
        let deps = try NSRegularExpression(pattern: #""([A-Za-z]+)""#)
        let line = String(package[decl])
        var targets = ["KhaytCore"]
        for m in deps.matches(in: line, range: NSRange(line.startIndex..., in: line)).dropFirst() {
            targets.append(String(line[Range(m.range(at: 1), in: line)!]))
        }
        XCTAssertTrue(targets.contains("KhaytWebSave"), "the scan read the dependencies")
        // Built, not literal: these are examples, and the scan above reads
        // every literal path in these files as one a test reads.
        let core = "mac" + "/KhaytCore/"
        for t in targets {
            XCTAssertTrue(inFilter(core + "Sources/\(t)/Any.swift"), "the phone links \(t), which the pattern misses")
        }
        XCTAssertTrue(inFilter(core + "Package.swift"))
        XCTAssertTrue(inFilter(core + "Sources/KhaytCore/JS/order-money.js"), "the synced lib copies")
        XCTAssertFalse(inFilter(core + "Sources/KhaytApp/AppDelegate.swift"), "the Mac app is not the phone's")
        XCTAssertFalse(inFilter(core + "Tests/KhaytCoreTests/X.swift"), "nor the Mac's tests")
    }

    /// Every tracked top-level directory but `ios/` and the dot-directories (`git ls-files | cut -d/ -f1 | sort -u`, Nov 17 2026).
    static let repoTopDirs: Set<String> = [
        "assets", "contracts", "design", "design-system", "docs", "export", "extension-khayt",
        "lib", "mac", "plugins", "renderer", "scripts", "site-shots", "store", "test",
    ]
}

/// A repo file a test reads by a name built at run time (`lib/\(name).js`),
/// which the static scan above cannot see: checked against the iOS job's path
/// pattern as it is read, so a name the pattern misses fails the test that
/// reads it.
enum RepoFile {
    static var root: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    static func filter() throws -> NSRegularExpression {
        let yml = try String(contentsOf: root.appending(path: ".github/workflows/ios-contract.yml"), encoding: .utf8)
        let line = try XCTUnwrap(yml.split(separator: "\n").first { $0.contains("pattern='") }, "no pattern in the workflow")
        let start = try XCTUnwrap(line.range(of: "pattern='"))
        let rest = line[start.upperBound...]
        let end = try XCTUnwrap(rest.firstIndex(of: "'"))
        return try NSRegularExpression(pattern: String(rest[..<end]))
    }

    /// `lib/<name>.js`'s text, failing the calling test if the iOS job's
    /// pattern does not name it.
    static func lib(_ name: String, file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let path = "lib" + "/" + name + ".js"   // built: the scan reads literals
        let re = try filter()
        XCTAssertNotNil(re.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)),
                        "\(path) is read by this test but not named in ios-contract.yml's pattern", file: file, line: line)
        return try String(contentsOf: root.appending(path: path), encoding: .utf8)
    }
}

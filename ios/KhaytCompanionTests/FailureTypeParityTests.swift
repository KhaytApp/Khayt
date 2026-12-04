import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The phone's failure types are the shop's own (`lib/qc-failure.js`, #2931):
/// the same list, the same aliases for what older phones wrote, and the same
/// words in every language, so a failure logged at the machine counts under
/// the same type on the Mac, the desktop and the reports.
final class FailureTypeParityTests: XCTestCase {
    private static let engine = Result { try KhaytEngine() }

    func testThePhonesListIsTheSharedOne() async throws {
        let engine = try Self.engine.get()
        let shared = try await engine.raw("KhaytQcFailure.FAILURE_TYPES", as: [String].self)
        XCTAssertEqual(FailureType.all, shared)
    }

    func testTheOlderWordsMapAsTheSharedRuleMapsThem() async throws {
        let engine = try Self.engine.get()
        let aliases = try await engine.raw("KhaytQcFailure.FAILURE_ALIASES", as: [String: String].self)
        XCTAssertEqual(FailureType.aliases, aliases)
        for word in ["adhesion", "clog", "power", "layer_shift", "warping", "spaghetti", "", " clog "] {
            let canonical = try await engine.raw(
                "KhaytQcFailure.canonicalFailureType(\(String(data: try JSONEncoder().encode(word), encoding: .utf8)!))",
                as: String.self)
            XCTAssertEqual(FailureType.canonical(word), canonical, "'\(word)'")
        }
    }

    /// The owner's phone writing its own book files the canonical key, as the
    /// Mac's `/api/waste` does for a manager's.
    func testTheOwnersOwnBookGetsTheCanonicalKey() throws {
        // A KhaytAPIClient made by another class leaves this static set.
        CompanionBook.editsRefused = nil
        let dir = FileManager.default.temporaryDirectory.appending(path: "ft-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object([:])], scope: nil)
        let writer = BookWriter(book: book)
        for (sent, kept) in [("clog", "nozzle_jam"), ("stringing", "stringing"), ("spaghetti", "other"), ("  ", "other")] {
            let made = try writer.logWaste(WasteEntry(material: "PLA", failureType: sent, weight: 5, cost: 0,
                                                      reason: "", notes: "", machineId: nil, deduct: false))
            XCTAssertEqual(made.entry["failureType"], .string(kept), sent)
        }
    }

    /// Every type has a label in every language, and it is the Mac's word.
    func testEveryTypeHasTheSharedWordInEveryLanguage() throws {
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let langs = ["en": "en", "ar": "ar", "de": "de", "es": "es", "fr": "fr", "ja": "ja",
                     "pt-BR": "pt-BR", "tr": "tr", "zh-Hans": "zh"]
        for (lproj, js) in langs {
            let shared = try String(contentsOf: repo.appending(path: "mac/KhaytCore/Sources/KhaytCore/JS/locale-\(js).js"), encoding: .utf8)
            let table = try XCTUnwrap(NSDictionary(contentsOf: repo.appending(
                path: "ios/KhaytCompanion/Resources/\(lproj).lproj/Localizable.strings")) as? [String: String], lproj)
            for type in FailureType.all {
                let key = "waste.ft.\(type)"
                let pattern = "\"" + NSRegularExpression.escapedPattern(for: key) + "\":\\s*(\"(?:[^\"\\\\]|\\\\.)*\")"
                let re = try NSRegularExpression(pattern: pattern)
                let m = try XCTUnwrap(re.firstMatch(in: shared, range: NSRange(shared.startIndex..., in: shared)), "\(js) \(key)")
                let literal = String(shared[Range(m.range(at: 1), in: shared)!])
                let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(literal.utf8), options: .fragmentsAllowed) as? String)
                XCTAssertEqual(table[key], value, "\(lproj) \(key)")
            }
            for gone in ["waste.ft.adhesion", "waste.ft.clog", "waste.ft.power"] {
                XCTAssertNil(table[gone], "\(lproj) \(gone)")
            }
        }
    }
}

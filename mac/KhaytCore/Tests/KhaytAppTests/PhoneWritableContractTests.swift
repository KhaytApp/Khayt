import Foundation
import Testing
@testable import KhaytApp

/// Every collection the phone writes is one the Mac accepts from it.
///
/// `LanServer.foldFromPhone` drops a delta for a collection outside
/// `phoneWritable` and still answers 200 — on purpose, so one undeliverable
/// edit cannot jam the queue behind it. The price is that a collection missing
/// from the list is lost SILENTLY: the phone marks it synced and never sends it
/// again. It happened twice — `clients` (Oct 2026), then printer care
/// (`machMaintTasks`/`machMaintLog`, Nov 2026) — because nothing compared the
/// list with what the phone actually writes. This reads the phone's writer.
struct PhoneWritableContractTests {

    /// The phone's two writers: `BookWriter`, and `KhaytAPIClient`, which
    /// holds the store too and writes it through `writeLocally` — so a write
    /// added there directly is read as well (#2925 read).
    static func phoneWriter() throws -> String {
        // …/mac/KhaytCore/Tests/KhaytAppTests/<this file> → repository root.
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try ["ios/KhaytCompanion/Services/BookWriter.swift", "ios/KhaytCompanion/Services/KhaytAPIClient.swift"]
            .map { try String(contentsOf: root.appending(path: $0), encoding: .utf8) }
            .joined(separator: "\n")
    }

    /// The collections a write names through a MAP rather than a literal —
    /// `connectorCollections` ("order" → printLog, "customer" → clients), whose
    /// `updateRecord(collection: collection…)` no literal pattern can see.
    static func mapped(_ source: String) -> Set<String> {
        guard let m = try? NSRegularExpression(pattern: #"connectorCollections:\s*\[String:\s*String\]\s*=\s*\[([^\]]*)\]"#)
                .firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              let r = Range(m.range(at: 1), in: source) else { return [] }
        let body = String(source[r])
        var out = Set<String>()
        for v in try! NSRegularExpression(pattern: #":\s*"([A-Za-z]+)""#)
                .matches(in: body, range: NSRange(body.startIndex..., in: body)) {
            if let vr = Range(v.range(at: 1), in: body) { out.insert(String(body[vr])) }
        }
        return out
    }

    /// The collections the phone's writer changes, in all three forms it
    /// writes them: `root["x"] = …`, `putBack(&…, "x"` (a status move's
    /// rows, stamped one by one) and `collection: "x"`. Reading only the
    /// first missed `consumables`, which a finished job writes through
    /// `putBack` (iPhone sync audit H2, Dec 2).
    static func written(_ source: String) -> Set<String> {
        let patterns = [#"root\["([A-Za-z]+)"\]\s*="#, #"putBack\(&[A-Za-z]+,\s*"([A-Za-z]+)""#,
                        #"collection:\s*"([A-Za-z]+)""#]
        let range = NSRange(source.startIndex..., in: source)
        var out = Set<String>()
        for p in patterns {
            for m in try! NSRegularExpression(pattern: p).matches(in: source, range: range) {
                if let r = Range(m.range(at: 1), in: source) { out.insert(String(source[r])) }
            }
        }
        // Bookkeeping the fold handles itself, not a collection.
        out.remove("tombstones")
        return out
    }

    @Test("the connector write's map is read, and names the job and the customer collections")
    func connectorMapIsRead() throws {
        // Pinned: if the map moves or changes shape, the reader must follow.
        #expect(Self.mapped(try Self.phoneWriter()) == ["printLog", "clients"])
    }

    @Test("the Mac accepts every collection the phone's writer changes")
    func everyWriteIsAccepted() throws {
        let source = try Self.phoneWriter()
        let written = Self.written(source).union(Self.mapped(source))
        #expect(written.count >= 4, "the reader found almost nothing — has BookWriter changed shape?")
        let refused = written.subtracting(LanServer.phoneWritable)
        #expect(refused.isEmpty, Comment(rawValue:
            "the phone writes \(refused.sorted()) but LanServer.phoneWritable drops them with a 200 — the edit is lost"))
    }

    @Test("printer care, declined enquiries and a finished job's consumables are among them")
    func careIsAccepted() {
        for c in ["machMaintTasks", "machMaintLog", "waitingListHistory", "consumables"] {
            #expect(LanServer.phoneWritable.contains(c), Comment(rawValue: c))
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// What the launch scan of the linked folders costs, phase by phase (hang
/// samples, Nov 29: one launch scan held a full core for four minutes).
///
/// Only `linkedWalk`: the walk, the dates, the sort plan and the picture
/// matching, which read METADATA only (no file is opened: on a Google Drive
/// an opened online-only file downloads). Nothing is written, nothing after
/// the walk runs. Off unless asked:
///   KHAYT_SCAN_ROOTS=/path/one:/path/two   the linked folders, as the book lists them
///   KHAYT_PERF_BOOK=/copy/khayt-store.json  for what is already indexed (optional)
/// The per-root phases go to the log (`app.khayt.mac` / `linked-scan`) and stderr.
struct LinkedScanCostTests {
    static let env = ProcessInfo.processInfo.environment

    @Test(.enabled(if: env["KHAYT_SCAN_ROOTS"] != nil))
    func launchScanPhases() throws {
        let roots = (Self.env["KHAYT_SCAN_ROOTS"] ?? "").split(separator: ":").map { URL(fileURLWithPath: String($0)) }
        var known = Set<String>()
        var nameSizes = Set<String>()
        if let book = Self.env["KHAYT_PERF_BOOK"],
           case .object(let root) = try JSONValue.decode(JSONValue.self, from: Data(contentsOf: URL(fileURLWithPath: book))),
           case .array(let rows)? = root["printFiles"] {
            for case .object(let r) in rows {
                if case .string(let p)? = r["externalPath"], !p.isEmpty {
                    known.insert(URL(fileURLWithPath: p).standardizedFileURL.path)
                }
            }
            // The import's name-and-size set, as the scan builds it.
            let decoded = Shop.decodeFiles(root).items
            nameSizes = LibraryImport.nameSizes(of: decoded)
            // As the scan does: deleted linked models are known too (`notAdopted`).
            if case .object(let s)? = root["settings"] {
                for p in Shop.StorageLedger.read(s).notAdopted {
                    known.insert(URL(fileURLWithPath: p).standardizedFileURL.path)
                }
            }
        }
        let start = ContinuousClock.now
        let found = Shop.linkedWalk(roots, skippingAll: [], known: known,
                                    knownNameSizes: Self.env["KHAYT_SCAN_OLD"] == nil ? nameSizes : [],
                                    isOnline: { LinkedCloud.isOnlineOnly($0) }, stop: nil)
        let total = Shop.scanMs(start)
        let models = found.reduce(0) { $0 + $1.models.count }, fresh = found.reduce(0) { $0 + $1.fresh.count }
        FileHandle.standardError.write(Data("scancost: \(found.count) roots, \(models) models, \(fresh) new, \(known.count) known; linkedWalk \(total) ms (phases per root: log stream --predicate 'category == \"linked-scan\"')\n".utf8))
        #expect(found.count == roots.count)
    }
}

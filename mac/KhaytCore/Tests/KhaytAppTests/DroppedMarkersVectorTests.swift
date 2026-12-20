import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A `numberOwed` marker an edit ADDED to a job the book held unmarked is dropped,
/// and the job STAMPED, so the cleared copy reaches the cloud and the phone (#3482,
/// Fable on #3481). The `dropMarkers` vectors in
/// test/fixtures/invoice-number-owed-vectors.json, through both of the Mac's ways in:
/// the cloud pull (`mergeFromCloud`, then `numberArrivals` with what the merge
/// dropped) and the LAN fold (`foldDeltas`, then `numberArrivals` against the book
/// held). JavaScript runs the same cases (test/invoice-number-owed.test.js).
@Suite struct DroppedMarkersVectorTests {

    /// The file's reader (the KhaytCore test target has its own; test targets don't share).
    enum V {
        static let repo = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        static let file: [String: JSONValue] = {
            guard let data = try? Data(contentsOf: repo.appending(path: "test/fixtures/invoice-number-owed-vectors.json")),
                  case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return [:] }
            return root
        }()
        static func section(_ name: String) -> [[String: JSONValue]] {
            arr(file[name]).compactMap { if case .object(let o) = $0 { return o }; return nil }
        }
        static func str(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
        static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
        static func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
        static func byId(_ log: [JSONValue], _ id: String) -> [String: JSONValue]? {
            for case .object(let o) in log where o["id"] == .string(id) { return o }
            return nil
        }
    }

    /// Marked for another computer in every case, so nothing is numbered here.
    static let me = "mac-0000000000000001"

    static func ids(_ v: JSONValue?) -> [String] { V.arr(v).compactMap(V.str) }

    static func rows(_ v: JSONValue?) -> [JSONValue] { V.arr(v) }

    /// Each expected field, as JavaScript reads a missing one (null).
    static func check(_ log: [JSONValue], _ v: [String: JSONValue], _ label: String) {
        for (id, want) in V.obj(v["expect"]) {
            guard let o = V.byId(log, id) else { Issue.record("\(label): \(id) is not in the book"); continue }
            for (k, x) in V.obj(want) {
                #expect((o[k] ?? .null) == x, "\(label): \(id).\(k)")
            }
        }
    }

    static func rev(_ log: [JSONValue], _ id: String) -> Double? {
        if case .number(let n)? = V.byId(log, id)?["rev"] { return n }
        return nil
    }

    /// What `numberArrivals` stamped is exactly the vector's `stamp`, each one rev up.
    static func stamped(_ before: [JSONValue], _ after: [String: JSONValue], _ out: Shop.Arrivals,
                        _ v: [String: JSONValue], _ label: String) {
        let stamp = ids(v["stamp"])
        #expect(out.stamped == stamp, "\(label): stamped")
        let log = Shop.rows(after, "printLog")
        for id in stamp {
            #expect(rev(log, id) == (rev(before, id) ?? 0) + 1, "\(label): \(id) raised one rev")
        }
        for case .object(let o) in before {
            guard let id = V.str(o["id"]), !stamp.contains(id) else { continue }
            #expect(rev(log, id) == rev(before, id), "\(label): \(id) left alone")
        }
    }

    @Test func theVectorsAreThere() {
        #expect(V.section("dropMarkers").count >= 7)
    }

    @Test("dropMarkers, the cloud pull: the merge names them, and they are stamped")
    func cloudPull() async throws {
        let engine = try KhaytEngine()
        for v in V.section("dropMarkers") {
            let label = "cloud: " + (V.str(v["name"]) ?? "?")
            let merged = try await engine.mergeFromCloud(local: ["printLog": .array(Self.rows(v["book"]))],
                                                         server: ["printLog": .array(Self.rows(v["incoming"]))])
            #expect(merged.droppedMarkerIds == Self.ids(v["droppedMarkers"]), "\(label): droppedMarkers")
            #expect(merged.keptNumberIds == Self.ids(v["keptNumbers"]), "\(label): keptNumbers")
            Self.check(Shop.rows(merged.store, "printLog"), v, label)
            var store = merged.store
            store["settings"] = .object(["invNumNext": .number(9), "invNumYear": .number(2026)])
            let out = try await Shop.numberArrivals(&store, held: [], computer: Self.me, engine: engine, year: 2026,
                                                    alreadyKept: merged.keptNumberIds,
                                                    alreadyDropped: merged.droppedMarkerIds)
            #expect(out.given.isEmpty, "\(label): nothing numbered")
            Self.stamped(Shop.rows(merged.store, "printLog"), store, out, v, label)
        }
    }

    @Test("dropMarkers, the LAN fold: dropped against the book held, and stamped")
    func lanFold() async throws {
        let engine = try KhaytEngine()
        for v in V.section("dropMarkers") {
            let label = "fold: " + (V.str(v["name"]) ?? "?")
            let held = Self.rows(v["book"])
            let base: [String: JSONValue] = ["settings": .object(["invNumNext": .number(9), "invNumYear": .number(2026)]),
                                             "printLog": .array(held)]
            let payload: [String: JSONValue] = [
                "deltas": .array(Self.rows(v["incoming"]).map {
                    .object(["collection": .string("printLog"), "record": $0])
                }),
                "tombstones": .array([]),
            ]
            let folded = try await engine.foldDeltas(base: base, deltas: [payload])
            var store = folded.store
            let out = try await Shop.numberArrivals(&store, held: held, computer: Self.me, engine: engine, year: 2026)
            #expect(out.unmarked == Self.ids(v["droppedMarkers"]), "\(label): droppedMarkers")
            #expect(out.given.isEmpty, "\(label): nothing numbered")
            // The fields as the fold left them, before the stamp (the vectors' revs are pre-stamp).
            var unstamped = Shop.rows(store, "printLog")
            for i in unstamped.indices {
                guard case .object(var o) = unstamped[i], let id = V.str(o["id"]), out.stamped.contains(id),
                      case .number(let n)? = o["rev"] else { continue }
                o["rev"] = .number(n - 1)
                unstamped[i] = .object(o)
            }
            Self.check(unstamped, v, label)
            Self.stamped(unstamped, store, out, v, label)
        }
    }
}

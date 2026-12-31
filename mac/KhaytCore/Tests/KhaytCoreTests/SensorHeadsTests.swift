import Foundation
import Testing
@testable import KhaytCore

/// A parked head without filament is not a runout, whatever its sensor is
/// called: the desktop's cases, on the Mac's reading and through the poll.
struct SensorHeadsTests {
    struct Vectors: Decodable {
        struct Heads: Decodable { let name: String; let config: JSONValue?; let sensors: [String]; let want: [String: String] }
        struct Needs: Decodable { let sensors: Int; let heads: Int?; let want: Bool }
        struct Out: Decodable {
            let name: String, status: [String: JSONValue], sensors: [String], active: String
            let sensorHeads: [String: String]?, heads: Int?, out: Bool?
        }
        let sensorHeads: [Heads], needsHeads: [Needs], runout: [Out]
    }

    static func vectors() throws -> Vectors {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/runout-head-vectors.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }

    @Test("which head each sensor watches, as the printer's configuration says")
    func read() throws {
        let v = try Self.vectors()
        #expect(v.sensorHeads.count == 7 && v.needsHeads.count == 7)
        for c in v.sensorHeads {
            var reply: [String: JSONValue] = [:]
            if case .object(let o)? = c.config { reply = o }
            #expect(SensorHeads.read(reply, sensors: c.sensors) == c.want, Comment(rawValue: c.name))
        }
        for c in v.needsHeads {
            #expect(SensorHeads.worthAsking(sensors: c.sensors, heads: c.heads) == c.want, "\(c.sensors) sensors, \(String(describing: c.heads)) heads")
        }
    }

    @Test("what the poll then says")
    func throughThePoll() async throws {
        let engine = try KhaytEngine()
        let v = try Self.vectors()
        #expect(v.runout.count == 15)
        for c in v.runout {
            var watch = KhaytEngine.MoonrakerWatch(sensors: c.sensors, heads: c.heads)
            watch.sensorHeads = c.sensorHeads
            let status = c.status.merging(["toolhead": .object(["extruder": .string(c.active)])]) { $1 }
            let reply: [String: JSONValue] = ["result": .object(["status": .object(status)])]
            let said = try await engine.moonrakerStatus(reply, hot: nil, hotName: nil, watching: watch)
            #expect(said.filamentOut == c.out, Comment(rawValue: c.name))
        }
    }
}

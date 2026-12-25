import Foundation
import Testing
@testable import KhaytCore

/// Which filament preset a slice gets: the desktop's own cases, through the engine as the app asks.
struct SliceMaterialTests {
    typealias V = SendRuleVectorTests
    static func rows(_ key: String) throws -> [[String: JSONValue]] {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/filament-for-head-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let a)? = root[key] else { return [] }
        return a.compactMap { V.object($0) }
    }

    /// `files` on disk, asked for `heads` on `machine`; the presets' names or the refusal.
    static func answer(_ files: [String: JSONValue], machine: String, last: JSONValue?, heads: JSONValue?) async throws -> JSONValue {
        let root = FileManager.default.temporaryDirectory.appending(path: "khayt-material-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        for (path, json) in files {
            let f = root.appending(path: path)
            try FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(json).write(to: f)
        }
        var presets: [String: JSONValue] = ["machine": .string(machine)]
        if case .array? = last { presets["filaments"] = last }
        let conf = String(decoding: try JSONEncoder().encode(JSONValue.object(["presets": .object(presets)])), as: UTF8.self)
        var want: JSONValue?
        if case .array? = heads { want = .object(["filaments": heads!]) }
        let r = try await KhaytEngine().choosePresets(conf: conf, user: "", system: "", bundled: root.appending(path: "app/profiles").path, want: want)
        guard r.ok else { return .object(["key": r.key.map { .string($0) } ?? .null, "params": .object(r.params ?? [:])]) }
        return .array((r.filaments ?? [r.filament].compactMap { $0 }).map { V.object($0)?["name"] ?? .null })
    }

    @Test("each head, or the one filament, gets its own material's preset or none: the shared cases")
    func presets() async throws {
        let rows = try Self.rows("cases")
        #expect(rows.count >= 26)
        let u1 = "Snapmaker U1 (0.4 nozzle)", at = "app/profiles/Snapmaker/"
        for row in rows {
            var files: [String: JSONValue] = [
                at + "machine/\(u1).json": .object(["name": .string(u1), "default_filament_profile": .array([row["byDefault"] ?? .null])]),
                at + "process/p.json": .object(["compatible_printers": .array([.string(u1)])])]
            if case .array(let list)? = row["filaments"] {
                for f in list { files[at + "filament/\(V.text(V.object(f)?["name"]) ?? "").json"] = f }
            }
            let got = try await Self.answer(files, machine: u1, last: row["last"], heads: row["heads"])
            #expect(got == row["want"], "\(V.text(row["why"]) ?? "")")
        }
    }

    @Test("a parent is looked for with the preset's own maker: the shared trees")
    func trees() async throws {
        let rows = try Self.rows("trees")
        #expect(rows.count >= 5)
        for row in rows {
            let got = try await Self.answer(V.object(row["files"]) ?? [:], machine: V.text(row["machine"]) ?? "", last: row["last"], heads: row["heads"])
            #expect(got == row["want"], "\(V.text(row["why"]) ?? "")")
        }
    }

    @Test("a printer that reports no heads: the project's own material, else the job's")
    func without() async throws {
        let rows = try Self.rows("without"), engine = try KhaytEngine()
        #expect(rows.count >= 7)
        for row in rows {
            let q = V.object(row["in"]) ?? [:]
            var own: [KhaytEngine.ProjectFilament] = []
            if let config = q["projectConfig"] { own = try await engine.projectFilaments(config) }
            let used = try await engine.usedFilaments(modelSettings: V.text(q["settingsXml"]) ?? "")
            let need = SliceMaterial.withoutHeads(plan: V.text(q["plan"]) ?? "", filaments: own, used: used,
                                                  painted: q["painted"] == .bool(true), job: V.text(q["material"]))
            let got: JSONValue = need.map { .array([.object(["type": .string($0.type), "preset": .string($0.preset)])]) } ?? .null
            #expect(got == row["want"], "\(V.text(row["why"]) ?? "")")
        }
    }

    @Test("the material a name asks for: the shared names")
    func kinds() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/filament-for-head-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), let kinds = V.object(root["kinds"]) else {
            Issue.record("no names"); return
        }
        #expect(kinds.count >= 32)
        for (name, want) in kinds { #expect(.string(SliceMaterial.kind(name)) == want, "\(name)") }
    }

    @Test("a job goes on a head of its own material only: the shared pairs")
    func agree() async throws {
        let rows = try Self.rows("agree"), engine = try KhaytEngine()
        #expect(rows.count >= 8)
        for row in rows {
            let map = try await engine.mapToHeads([.init(index: 0, type: V.text(row["job"]) ?? "", colour: "", preset: "")],
                                                  loaded: [.init(slot: 2, hex: "#FFFFFF", material: V.text(row["head"]) ?? "", runout: false)])
            #expect(map.ok == (row["ok"] == .bool(true)), "\(V.text(row["job"]) ?? "") on \(V.text(row["head"]) ?? "")")
        }
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The P0 chain against a REAL Snapmaker U1, end to end through the app's own
/// slice code: its heads read live (GETs only), the head check, one preset per
/// head, the objects moved, the slice, the picture. Nothing is sent from here:
/// the G-code is left at `KHAYT_P0_OUT` for an upload-only check by hand.
///
/// Off unless asked: `KHAYT_P0_U1=<ip>` and `KHAYT_P0_MODEL=<a COPY of a 3MF>`
/// (never a shop's file in place). `KHAYT_P0_BLACK=<the same copy recoloured>`.
struct U1HeadsLiveTests {
    static let env = ProcessInfo.processInfo.environment

    static func heads(_ ip: String, engine: KhaytEngine) async throws -> [KhaytEngine.LoadedHead] {
        let objects = ["print_task_config"] + (0..<4).map { "filament_motion_sensor e\($0)_filament" }
        let q = objects.map { $0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0 }.joined(separator: "&")
        // The test runner is refused the local network by macOS, so the status
        // can be fetched (GET) by the shell into `KHAYT_P0_STATUS` instead.
        let data: Data
        if let file = env["KHAYT_P0_STATUS"] {
            data = try Data(contentsOf: URL(fileURLWithPath: file))
        } else {
            let url = try #require(URL(string: "http://\(ip):7125/printer/objects/query?\(q)"))
            (data, _) = try await URLSession.shared.data(from: url)   // GET
        }
        let root = try JSONValue.decode(JSONValue.self, from: data)
        guard case .object(let r)? = Shop.asObject(root)?["result"], case .object(let status)? = r["status"] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return try await engine.u1Heads(printTaskConfig: status["print_task_config"] ?? .null, sensors: .object(status))
    }

    static func target(_ loaded: [KhaytEngine.LoadedHead]) -> SlicerProject.HeadTarget {
        .init(loaded: loaded, count: 4, printer: "Lava", material: nil, lang: "en", templates: [
            "slicer.head_colour_far": "This job is {wanted}, and {printer} has {heads}. Load {wanted} in a head, then send again.",
            "slicer.head_no_type": "This job needs {wanted}, and no head on {printer} holds that material ({heads}).",
            "slicer.head_spool": "{colour} {material}", "slicer.head_in": "{spool} in head {n}",
        ])
    }

    @Test(.enabled(if: env["KHAYT_P0_U1"] != nil && env["KHAYT_P0_MODEL"] != nil))
    func bigU1OnTheRealPrinter() async throws {
        let engine = try KhaytEngine()
        let ip = try #require(Self.env["KHAYT_P0_U1"])
        let loaded = try await Self.heads(ip, engine: engine)
        FileHandle.standardError.write(Data("p0: heads \(loaded)\n".utf8))
        let slicer = KhaytEngine.Slicer(id: "snapmaker", name: "Snapmaker Orca",
                                        path: "/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca")

        // The job as it is: blue PLA, which no head holds. Refused, nothing sliced.
        let blue = URL(fileURLWithPath: try #require(Self.env["KHAYT_P0_MODEL"]))
        let dirA = try SlicerRun.scratch()
        defer { try? FileManager.default.removeItem(at: dirA) }
        let refused = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: "", model: blue,
                                                 outDir: dirA, heads: Self.target(loaded))
        FileHandle.standardError.write(Data("p0: blue -> stops \(refused.stops) said: \(refused.said ?? "-")\n".utf8))
        #expect(refused.stops)
        #expect(refused.said?.isEmpty == false)

        // The same project in black, which head 2 holds: sliced for T1, with its picture.
        guard let blackPath = Self.env["KHAYT_P0_BLACK"] else { return }
        let dirB = try SlicerRun.scratch()
        let input = await SlicerRun.sliceInput(engine: engine, slicer: slicer, template: "",
                                               model: URL(fileURLWithPath: blackPath), outDir: dirB,
                                               heads: Self.target(loaded))
        #expect(input.said == nil, "black PLA is loaded: \(input.said ?? "")")
        let output = dirB.appending(path: "out.gcode")
        let argv = try await engine.sliceArgv(template: "", model: input.model.path, output: output.path,
                                              outdir: dirB.path, slicer: slicer.path, presets: .null)
        try SlicerRun.slice(input.model, with: slicer, argv: argv, allowed: true)
        let gcode = try #require(SlicerRun.gcode(in: dirB, expected: output))
        #expect(await SlicerPicture.add(to: gcode, from: input.model, engine: engine))
        let text = try String(contentsOf: gcode, encoding: .utf8)
        let tools = Set(text.split(separator: "\n").filter { $0.hasPrefix("T") && $0.count <= 3 }.map(String.init))
        FileHandle.standardError.write(Data("p0: black -> tools \(tools.sorted()) picture \(text.contains("; thumbnail begin 300x300"))\n".utf8))
        #expect(tools == ["T1"])
        #expect(text.contains("; thumbnail begin 300x300"))
        if let out = Self.env["KHAYT_P0_OUT"] {
            try? FileManager.default.removeItem(atPath: out)
            try FileManager.default.copyItem(at: gcode, to: URL(fileURLWithPath: out))
        }
        try? FileManager.default.removeItem(at: dirB)
    }
}

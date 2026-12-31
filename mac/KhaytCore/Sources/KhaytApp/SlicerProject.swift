import Foundation
import KhaytCore

/// A model with no settings of its own, made into a project 3MF before an Orca
/// fork slices it (`lib/slicer-project.js`).
///
/// ── WHY ─────────────────────────────────────────────────────────────────────
///
/// Snapmaker Orca 2.4.1's command line segfaults whenever presets are handed to
/// it by flag (`--load-settings`, with or without `--load-filaments`), its own
/// bundled presets included: exit 139 in under a second, no G-code. That was
/// every U1 slice of an STL from Khayt (a shop saw "signal 11", Nov 27 2026),
/// and it was ours: the same slicer slices a project 3MF that carries its own
/// settings. So a model that needs presets is never sliced with preset flags.
/// It becomes a project here, and the slice runs with the plain `--slice 0`.
///
/// The rule decides what to do and builds the settings (`plan`,
/// `projectSettingsJson`, `bedCentre`/`offsetFor`). The MESH is written here,
/// streamed, because a binary STL can be hundreds of megabytes and must not be
/// carried into JavaScript to be rewritten. `SlicerProjectParityTests` holds
/// this writer's XML to the rule's `modelXml`, character for character.
enum SlicerProject {

    /// What the slice runs on, and why not, when it cannot.
    struct Prepared: Equatable {
        /// The file to slice: the model itself, or the project made from it.
        var model: URL
        /// Said to the shop when no project could be made (the slice is still
        /// attempted on the model, as before).
        var problem: String?
        /// Do not slice at all: the model needs the slicer's settings for the
        /// printer and none went in (none fits, or they cannot be read).
        /// Slicing the bare model anyway would use the slicer's own defaults:
        /// G-code for no printer the shop has. `key` or `problem` says why.
        var stops = false
        /// The shared catalogue's sentence for it, when it isn't the packed profiles'.
        var key: String? = nil
        var params: [String: JSONValue] = [:]
        /// Already in the shop's language: why the slice did not run (a
        /// printer's heads that cannot take this job — `KhaytEngine.headCheck`).
        var said: String? = nil
        /// Which printer it was sliced for (`printerFor`'s source): "job",
        /// "project" or "last-used". Carried for the choice sheet.
        var printerSource: String? = nil
        /// Khayt can't see which settings the slicer uses (`SlicerOwnSettings.unseen`): said with the result.
        var unseenSettings = false
    }

    /// Which printer, and what its heads hold, for a slice that has to land on
    /// the right head (P0, Nov 29: the Big U1 job went to an empty T0).
    struct HeadTarget: Sendable {
        let loaded: [KhaytEngine.LoadedHead]
        /// How many heads the printer has.
        let count: Int
        let printer: String
        /// The job's material, for a model that names none of its own.
        let material: String?
        let lang: String
        /// The shop's words for `KhaytEngine.headCheckKeys`.
        let templates: [String: String]
    }

    // MARK: - The mesh, as the rule writes it

    /// The rule's `num`: JavaScript's `Math.round` (half up), four decimals,
    /// no trailing zeros, no "-0".
    nonisolated static func num(_ v: Double) -> String {
        let r = (v * 10000 + 0.5).rounded(.down) / 10000
        var s = String(format: "%.4f", r)
        while s.hasSuffix("0") { s.removeLast() }
        if s.hasSuffix(".") { s.removeLast() }
        return s == "-0" ? "0" : s
    }

    /// The rule's `meshWriter`: fed one triangle at a time, shared vertices
    /// written once, a triangle that collapses after rounding dropped (adding
    /// no vertex).
    final class MeshWriter {
        private let d: (Double, Double, Double)
        private var index: [String: Int32] = [:]
        private var verts: [String] = []
        private var faces: [Int32] = []

        init(offset: [Double]) {
            d = (offset.count > 0 ? offset[0] : 0, offset.count > 1 ? offset[1] : 0, offset.count > 2 ? offset[2] : 0)
        }

        var vertexCount: Int { verts.count }
        var triangleCount: Int { faces.count / 3 }

        private func key(_ x: Double, _ y: Double, _ z: Double) -> String {
            SlicerProject.num(x + d.0) + " " + SlicerProject.num(y + d.1) + " " + SlicerProject.num(z + d.2)
        }

        @discardableResult
        func add(_ ax: Double, _ ay: Double, _ az: Double, _ bx: Double, _ by: Double, _ bz: Double,
                 _ cx: Double, _ cy: Double, _ cz: Double) -> Bool {
            let k = [key(ax, ay, az), key(bx, by, bz), key(cx, cy, cz)]
            if k[0] == k[1] || k[1] == k[2] || k[0] == k[2] { return false }
            for s in k {
                if let i = index[s] { faces.append(i); continue }
                let i = Int32(verts.count)
                index[s] = i
                verts.append(s)
                faces.append(i)
            }
            return true
        }

        /// The whole model member. `head` and `tail` are the rule's own.
        func xml(head: String, tail: String) -> Data {
            var out = Data()
            out.reserveCapacity(verts.count * 48 + faces.count * 14 + 1024)
            out.append(Data(head.utf8))
            out.append(Data("<vertices>\n".utf8))
            for s in verts {
                let p = s.split(separator: " ")
                out.append(Data("<vertex x=\"\(p[0])\" y=\"\(p[1])\" z=\"\(p[2])\"/>\n".utf8))
            }
            out.append(Data("</vertices>\n<triangles>\n".utf8))
            var i = 0
            while i + 2 < faces.count {
                out.append(Data("<triangle v1=\"\(faces[i])\" v2=\"\(faces[i + 1])\" v3=\"\(faces[i + 2])\"/>\n".utf8))
                i += 3
            }
            out.append(Data("</triangles>\n".utf8))
            out.append(Data(tail.utf8))
            return out
        }
    }

    // MARK: - The project

    /// The biggest STL made into a project, like the other print-file budgets
    /// (a mesh this size takes minutes to slice in any case).
    nonisolated static let stlLimit = 150 << 20

    /// The settings with the plate that is on the printer (`PlateOnPrinter`).
    nonisolated static func naming(_ plate: String, in settings: String) throws -> String {
        var all = try JSONDecoder().decode([String: JSONValue].self, from: Data(settings.utf8))
        all["curr_bed_type"] = .string(plate)
        let out = JSONEncoder()
        out.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try out.encode(all), as: UTF8.self)
    }

    /// The maker's file of a printer model, beside its presets.
    nonisolated static func printerModel(of machine: [String: JSONValue], user: String, system: String, bundled: String) -> [String: JSONValue]? {
        guard case .string(let raw)? = machine["printer_model"] else { return nil }
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !name.contains("/"), !name.contains("\\") else { return nil }
        for root in [user, system, bundled] where !root.isEmpty {
            for maker in (try? FileManager.default.contentsOfDirectory(atPath: root)) ?? [] {
                guard var data = try? Data(contentsOf: URL(fileURLWithPath: root).appending(path: "\(maker)/machine/\(name).json")) else { continue }
                if data.starts(with: [0xEF, 0xBB, 0xBF]) { data = Data(data.dropFirst(3)) }
                if let o = try? JSONDecoder().decode([String: JSONValue].self, from: data), o["type"] == .string("machine_model") { return o }
            }
        }
        return nil
    }

    /// A model that needs presets, as a project 3MF in `outDir` with the
    /// shop's chosen presets inside; or the model as it is, with the reason
    /// when nothing could be done. `presets` is the rule's choice
    /// (`choosePresets`: machine, process, filament).
    /// `filament` may be an array, one preset per head (`colours` with it), and
    /// `modelSettings` the project's `Metadata/model_settings.config` with
    /// its objects moved onto their heads (`KhaytEngine.remapExtruders`).
    static func prepare(_ model: URL, plan: String, machine: JSONValue, process: JSONValue, filament: JSONValue,
                        colours: [String]? = nil, modelSettings: String? = nil, plate: String,
                        engine: KhaytEngine, outDir: URL) async -> Prepared {
        let settings: String
        do { settings = try naming(plate, in: await engine.projectSettingsJson(machine: machine, process: process,
                                                                              filament: filament, colours: colours)) }
        catch { return Prepared(model: model, problem: ErrorText.plain(error), stops: true) }
        let out = outDir.appending(path: "khayt-project.3mf")
        do {
            switch plan {
            // A foreign project's settings are REPLACED the same way: `addConfig`
            // drops the old member and writes the slicer's own.
            case "add-config", "replace-config":
                try addConfig(to: model, settings: settings, modelSettings: modelSettings, writing: out)
            case "stl":
                guard let size = (try? FileManager.default.attributesOfItem(atPath: model.path))?[.size] as? Int,
                      size <= stlLimit else {
                    return Prepared(model: model, problem: "This STL is too large to slice from Khayt. Open it in the slicer itself.", stops: true)
                }
                try await stlProject(model, settings: settings, modelSettings: modelSettings,
                                     machine: machine, engine: engine, writing: out)
            default:
                return Prepared(model: model, problem: plan == "unsupported"
                                ? "Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself." : nil, stops: true)
            }
        } catch {
            return Prepared(model: model, problem: "Khayt could not prepare this model for the slicer: \(ErrorText.plain(error))", stops: true)
        }
        return Prepared(model: out, problem: nil)
    }

    /// A 3MF with no project settings: the same members, byte for byte, and the settings added.
    static func addConfig(to model: URL, settings: String, modelSettings: String? = nil,
                          writing out: URL, limit: Int = 512 << 20) throws {
        var members: [ZipWrite.Member] = []
        var total = 0
        for entry in try Zip.entries(of: model) {
            let name = entry.name
            guard !name.contains(".."), !name.hasPrefix("/") else { continue }
            guard name.caseInsensitiveCompare(configMember) != .orderedSame else { continue }
            if modelSettings != nil, name.caseInsensitiveCompare(modelSettingsMember) == .orderedSame { continue }
            total += entry.size
            guard total <= limit else { throw SlicerRun.Failure.missingModel }
            members.append(ZipWrite.Member(name, try Zip.data(of: entry, in: model, limit: limit)))
        }
        members.append(ZipWrite.Member(configMember, Data(settings.utf8)))
        if let modelSettings { members.append(ZipWrite.Member(modelSettingsMember, Data(modelSettings.utf8))) }
        try ZipWrite.archive(members).write(to: out, options: .atomic)
    }

    /// An STL as a project: measured, then streamed into the writer, standing on the bed.
    static func stlProject(_ model: URL, settings: String, modelSettings: String? = nil, machine: JSONValue,
                           engine: KhaytEngine, writing out: URL) async throws {
        guard let m = try Mesh.measureSTL(model), m.triangleCount > 0 else { throw SlicerRun.Failure.missingModel }
        let offset = try await engine.slicerProjectOffset(min: [m.minX, m.minY, m.minZ], max: [m.maxX, m.maxY, m.maxZ],
                                                         machine: machine)
        let writer = MeshWriter(offset: offset)
        let add: (Double, Double, Double, Double, Double, Double, Double, Double, Double) -> Void = { ax, ay, az, bx, by, bz, cx, cy, cz in
            writer.add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        if try !Mesh.eachSTLTriangle(model, add) {
            var reader = Mesh.AsciiSTLReader()
            guard Mesh.eachLine(of: model, { line in reader.line(line, add) }) else { throw SlicerRun.Failure.missingModel }
        }
        guard writer.triangleCount > 0 else { throw SlicerRun.Failure.missingModel }
        let members = [
            ZipWrite.Member("[Content_Types].xml", Data(contentTypes.utf8)),
            ZipWrite.Member("_rels/.rels", Data(rels.utf8)),
            ZipWrite.Member("3D/3dmodel.model", writer.xml(head: modelHead, tail: modelTail)),
            ZipWrite.Member(configMember, Data(settings.utf8)),
        ] + (modelSettings.map { [ZipWrite.Member(modelSettingsMember, Data($0.utf8))] } ?? [])
        try ZipWrite.archive(members).write(to: out, options: .atomic)
    }

    // The rule's fixed texts (`lib/slicer-project.js`). `SlicerProjectParityTests`
    // reads the rule's values and fails when these drift.
    nonisolated static let configMember = "Metadata/project_settings.config"
    /// Which head each object prints from (`key="extruder"`, numbered from 1).
    nonisolated static let modelSettingsMember = "Metadata/model_settings.config"

    /// The objects of a project with no `model_settings.config`, each on head 1
    /// (as the slicer reads it), for `remapExtruders` to move: the STL
    /// project's one object, or a 3MF's build items. Proved with the CLI: an
    /// object given extruder 3 here prints on T2 (P0, Nov 29).
    nonisolated static func modelSettings(objectIds: [String]) -> String {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<config>\n"
            + objectIds.map { "  <object id=\"\($0)\">\n    <metadata key=\"extruder\" value=\"1\"/>\n  </object>\n" }.joined()
            + "</config>\n"
    }
    nonisolated static let contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
        + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
        + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
        + "<Default Extension=\"model\" ContentType=\"application/vnd.ms-package.3dmanufacturing-3dmodel+xml\"/>"
        + "</Types>"
    nonisolated static let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
        + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
        + "<Relationship Target=\"/3D/3dmodel.model\" Id=\"rel0\" Type=\"http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel\"/>"
        + "</Relationships>"
    nonisolated static let modelHead = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        + "<model unit=\"millimeter\" xml:lang=\"en-US\" xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\">\n"
        + "<resources>\n<object id=\"1\" type=\"model\">\n<mesh>\n"
    nonisolated static let modelTail = "</mesh>\n</object>\n</resources>\n<build>\n<item objectid=\"1\"/>\n</build>\n</model>\n"
}

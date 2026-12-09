import Foundation
import Testing
@testable import KhaytApp
import KhaytCore

/// A slicer project's size is one plate's, not every plate's at once.
///
/// Reported from the running app: *"in library it is calculating the print
/// plate size as all the plates combined if there is more than one"*.
@MainActor
struct PlateBoundsTests {

    /// THE SHOP'S REAL FILES ARE READ ONLY WHEN ASKED (Dec 4). This suite
    /// walked `~/Library/Application Support/khayt/print-files-vault` on any
    /// Mac that had one — the owner's own library, read by a test run nobody
    /// pointed at it. `KHAYT_REAL_VAULT=1` turns it on for a deliberate
    /// measurement; the synthetic project below runs everywhere, CI included.
    static var readsRealVault: Bool { ProcessInfo.processInfo.environment["KHAYT_REAL_VAULT"] == "1" }

    /// The shop's own file, when it is on this Mac (and asked for).
    ///
    /// Skipped rather than failed when it is not: this is a measurement of a
    /// real two-plate project and there is no point inventing a fake one — the
    /// bug was in reading a slicer's own layout, so a hand-built fixture would
    /// be testing the fixture. `plateMembershipReadsBothOrders` below is the
    /// part that needs no file.
    static let sample: URL? = {
        guard readsRealVault else { return nil }
        let vault = FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/Application Support/khayt/print-files-vault")
        guard let walk = FileManager.default.enumerator(at: vault,
                                                        includingPropertiesForKeys: nil) else { return nil }
        for case let url as URL in walk where url.pathExtension.lowercased() == "3mf" {
            guard let entries = try? Zip.entries(of: url) else { continue }
            let plates = entries.filter {
                let n = $0.name.lowercased()
                return n.hasPrefix("metadata/plate_") && n.hasSuffix(".png")
                    && !n.contains("_small") && !n.contains("no_light")
            }
            if plates.count > 1 { return url }
        }
        return nil
    }()

    /// The project's own bed width (`printable_area` in its settings), mm.
    static func bedWidth(_ url: URL) -> Double? {
        guard let entry = try? Zip.entries(of: url).first(where: { $0.name.lowercased() == "metadata/project_settings.config" }),
              let data = try? Zip.data(of: entry, in: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let area = json["printable_area"] as? [String] else { return nil }
        let xs = area.compactMap { Double($0.split(separator: "x").first.map(String.init) ?? "") }
        guard let lo = xs.min(), let hi = xs.max(), hi > lo else { return nil }
        return hi - lo
    }

    @Test("a two-plate project measures one plate, not the gap between them")
    func platesAreMeasuredApart() throws {
        guard let url = Self.sample else { return }
        let measured = try #require(try Mesh.measure3MF(url))
        #expect(measured.plates > 1, "the plates were not told apart")
        // The failure this exists for: plate 1 is 77 x 170 x 9 and plate 2 is
        // 80 x 80 x 26, and the combined box was 295 x 170 x 26. The 295 is the
        // distance between the plates — a figure no part of the file has.
        // ONE PLATE FITS ON ONE BED. The first version said `x < 200`, true of
        // the file it was written on; the vault later held 259 multi-plate
        // projects, and the one this picked had a real 229.7 × 215.5 plate on
        // a 270 mm U1 bed — a wide model, measured right, failing a constant.
        // A box round two plates is wider than a bed plus the gap between
        // them; one plate's contents never are.
        let bed = Self.bedWidth(url) ?? 400
        #expect(measured.x <= bed + 1, """
            the model measures \(Int(measured.x)) mm across \(measured.plates) \
            plates on a \(Int(bed)) mm bed. That is the layout, not the model: a \
            slicer sets plates side by side in one coordinate space, and a box \
            drawn round all of them is a number the file does not contain.
            """)
        // And the totals stay totals — every plate's material is printed.
        #expect(measured.triangleCount > 0)
        #expect(measured.volumeMm3 > 0)
    }

    /// A slicer project laid out the way the reported one was: plate 1 a
    /// 77 × 170 × 9 part, plate 2 an 80 × 80 × 26 part set 215 mm to its
    /// right, both in one coordinate space, and `model_settings.config`
    /// saying which object is on which plate.
    static func twoPlateProject(in dir: URL) throws -> URL {
        func box(_ id: Int, x0: Double, w: Double, d: Double, h: Double) -> String {
            let v = [(x0, 0.0, 0.0), (x0 + w, 0, 0), (x0 + w, d, 0), (x0, d, 0),
                     (x0, 0, h), (x0 + w, 0, h), (x0 + w, d, h), (x0, d, h)]
            let f = [(0,3,2),(0,2,1),(4,5,6),(4,6,7),(0,1,5),(0,5,4),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,0,4),(3,4,7)]
            return "<object id=\"\(id)\" type=\"model\"><mesh><vertices>"
                + v.map { "<vertex x=\"\($0.0)\" y=\"\($0.1)\" z=\"\($0.2)\"/>" }.joined()
                + "</vertices><triangles>"
                + f.map { "<triangle v1=\"\($0.0)\" v2=\"\($0.1)\" v3=\"\($0.2)\"/>" }.joined()
                + "</triangles></mesh></object>"
        }
        let model = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
            + "<model unit=\"millimeter\" xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\"><resources>"
            + box(1, x0: 0, w: 77, d: 170, h: 9) + box(2, x0: 215, w: 80, d: 80, h: 26)
            + "</resources><build><item objectid=\"1\"/><item objectid=\"2\"/></build></model>"
        let settings = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><config>"
            + "<plate><metadata key=\"plater_id\" value=\"1\"/><model_instance><metadata key=\"object_id\" value=\"1\"/></model_instance></plate>"
            + "<plate><metadata key=\"plater_id\" value=\"2\"/><model_instance><metadata key=\"object_id\" value=\"2\"/></model_instance></plate>"
            + "</config>"
        let staging = dir.appending(path: "staging-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: staging.appending(path: "3D"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: staging.appending(path: "Metadata"), withIntermediateDirectories: true)
        try Data(model.utf8).write(to: staging.appending(path: "3D/3dmodel.model"))
        try Data(settings.utf8).write(to: staging.appending(path: "Metadata/model_settings.config"))
        let archive = dir.appending(path: "two-plates.3mf")
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
        zip.arguments = ["-q", "-r", archive.path, "."]
        zip.currentDirectoryURL = staging
        zip.standardOutput = Pipe(); zip.standardError = Pipe()
        try zip.run(); zip.waitUntilExit()
        return archive
    }

    @Test("a synthetic two-plate project measures its widest plate, not the layout")
    func syntheticTwoPlates() throws {
        let dir = try Mesh3MFTests.tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let measured = try #require(try Mesh.measure3MF(try Self.twoPlateProject(in: dir)))
        #expect(measured.plates == 2)
        // Plate 1 has the larger footprint (77 × 170 against 80 × 80).
        #expect(abs(measured.x - 77) < 0.01 && abs(measured.y - 170) < 0.01, "\(measured.x) × \(measured.y)")
        #expect(measured.x < 200, "\(measured.x): the distance between the plates, not a part")
        #expect(measured.triangleCount == 24)
    }

    @Test("a file with one plate is unchanged")
    func onePlateIsOnePlate() throws {
        let dir = try Mesh3MFTests.tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let one = try #require(try Mesh.measure3MF(try Mesh3MFTests.make3MF(in: dir, named: "one.3mf", w: 40, d: 30, h: 20)))
        #expect(one.plates == 1 && abs(one.x - 40) < 0.01 && abs(one.y - 30) < 0.01 && abs(one.z - 20) < 0.01)
        guard Self.readsRealVault else { return }
        let vault = FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/Application Support/khayt/print-files-vault")
        guard let walk = FileManager.default.enumerator(at: vault,
                                                        includingPropertiesForKeys: nil) else { return }
        // Smallest first: the walk's order is the filesystem's, and the first
        // file it offered was a 128 MB root that took most of a minute to
        // measure before this found out it had two plates.
        var files: [(URL, Int)] = []
        for case let url as URL in walk where url.pathExtension.lowercased() == "3mf" {
            let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? Int.max
            files.append((url, size))
        }
        for (url, _) in files.sorted(by: { $0.1 < $1.1 }) {
            guard let m = try? Mesh.measure3MF(url), m.plates == 1 else { continue }
            #expect(m.x > 0 && m.y > 0 && m.z > 0, "a single-plate file measured as nothing")
            return
        }
    }
}

import Foundation
import KhaytCore

/// Measuring a mesh: how many triangles, what volume, what box.
///
/// ── WHY THIS IS OURS AND NOT A SLICER'S ──────────────────────────────────
///
/// Every slicer computes exactly this on load and will print it with `--info`,
/// and `ModelInfo.swift` uses that. But PrusaSlicer, OrcaSlicer, Snapmaker Orca
/// and Bambu Studio all descend from Slic3r and are **AGPL-3.0**: linking any
/// of their code in would put Khayt under the same licence, network clause and
/// all. Spawning one is arm's length and fine; carrying one is not.
///
/// So this is written here. It is worth being clear that the arithmetic was
/// never the hard part — it is one cross product per triangle — and that what
/// made the mesh unreachable was the CONTAINER: `lib/mf-convert.js` reads it
/// with Node's `Buffer`, which JavaScriptCore does not have.
///
/// ── THE VOLUME ───────────────────────────────────────────────────────────
///
/// Signed tetrahedron sum: every triangle makes a tetrahedron with the origin,
/// `a · (b × c) / 6` is its signed volume, and on a closed consistently-wound
/// mesh the outside faces cancel and what is left is what the mesh encloses.
/// The origin need not be inside; that is the point of the sign.
///
/// It is `abs`'d at the end because a mesh wound inside-out — which happens, and
/// which a slicer will still print — gives the right magnitude with the wrong
/// sign, and a negative volume in a library record is worse than a mesh nobody
/// noticed was inverted.
///
/// Checked against PrusaSlicer, which does the same thing: a 10 mm cube is
/// 1000.000061 mm³ to it and 1000.0 here, the difference being that it
/// accumulates in Float and this in Double.
enum Mesh {

    /// What a measurement adds up to. The same three things `geometryKey` wants.
    struct Measurement: Equatable, Sendable {
        var triangleCount = 0
        /// Signed while accumulating; made positive by `finished`.
        var volumeMm3 = 0.0
        var minX = Double.infinity, minY = Double.infinity, minZ = Double.infinity
        var maxX = -Double.infinity, maxY = -Double.infinity, maxZ = -Double.infinity

        /// How many plates the file lays out. One for anything that is not a
        /// slicer project, and for a project with a single plate.
        var plates = 1

        var x: Double { minX.isFinite && maxX.isFinite ? max(0, maxX - minX) : 0 }
        var y: Double { minY.isFinite && maxY.isFinite ? max(0, maxY - minY) : 0 }
        var z: Double { minZ.isFinite && maxZ.isFinite ? max(0, maxZ - minZ) : 0 }

        /// One triangle.
        ///
        /// Inlined and taking scalars rather than a vector type: this runs six
        /// million times for one of this shop's files, and the cost of it is
        /// the cost of the whole measurement.
        @inline(__always)
        mutating func add(_ ax: Double, _ ay: Double, _ az: Double,
                          _ bx: Double, _ by: Double, _ bz: Double,
                          _ cx: Double, _ cy: Double, _ cz: Double) {
            // A corner that is not a number is a corrupt file, and it is
            // skipped rather than counted: `min(inf, nan)` is inf in Swift, so
            // the box stays finite and hides it, and the preview then traps
            // turning that NaN into a pixel — on every launch, for a file in a
            // linked folder.
            guard Mesh.allFinite(ax, ay, az, bx, by, bz, cx, cy, cz) else { return }
            triangleCount += 1
            volumeMm3 += (ax * (by * cz - bz * cy)
                        + ay * (bz * cx - bx * cz)
                        + az * (bx * cy - by * cx)) / 6
            minX = min(minX, ax, bx, cx); maxX = max(maxX, ax, bx, cx)
            minY = min(minY, ay, by, cy); maxY = max(maxY, ay, by, cy)
            minZ = min(minZ, az, bz, cz); maxZ = max(maxZ, az, bz, cz)
        }

        /// The measurement as a caller should read it, or nil when nothing was
        /// measured — an empty file, or one this could not understand. Nil
        /// rather than zeros, so an unmeasured model never gets an identity
        /// another unmeasured one would share.
        func finished() -> Measurement? {
            guard triangleCount > 0 else { return nil }
            var out = self
            out.volumeMm3 = abs(volumeMm3)
            return out
        }
    }

    /// Whether all nine coordinates of a triangle are real numbers.
    @inline(__always)
    static func allFinite(_ ax: Double, _ ay: Double, _ az: Double,
                          _ bx: Double, _ by: Double, _ bz: Double,
                          _ cx: Double, _ cy: Double, _ cz: Double) -> Bool {
        // A sum is finite only when every term is, and it is one test where
        // nine would sit in the hottest loop of a measurement.
        (ax + ay + az + bx + by + bz + cx + cy + cz).isFinite
            || (ax.isFinite && ay.isFinite && az.isFinite && bx.isFinite && by.isFinite
                && bz.isFinite && cx.isFinite && cy.isFinite && cz.isFinite)
    }

    // MARK: - Which way the surfaces face

    /// The overhang histogram `lib/print-risk.js` judges a model from.
    ///
    /// ── WHY THIS IS HERE AND NOT IN THE SHARED RULE ────────────────────────
    ///
    /// `analyzeTriangles` takes the triangle list, and this shop's files are
    /// eight to sixteen million facets — there is no crossing them into
    /// JavaScriptCore. What DOES cross is this summary: ninety-one buckets and
    /// a handful of scalars. So the counting is here and the JUDGEMENT stays in
    /// `assessModel`, which is the part with the thresholds in it and the part
    /// two implementations could disagree about.
    ///
    /// `PrintRiskParityTests` runs both on the same triangles and fails if they
    /// differ, because this is a transcription and transcriptions drift.
    ///
    /// ── IT IS NOT FREE, WHICH IS WHY IT IS A SECOND PASS ───────────────────
    ///
    /// `Measurement.add` computes the scalar triple product for volume. That is
    /// NOT the facet normal — this needs `(b-a)×(c-a)` and its length, which is
    /// six more multiplies and a square root per triangle. On six million
    /// facets that is real work, so it is not folded into the import: the shop
    /// asks for it.
    ///
    /// Two passes, because the bed is the model's lowest point and no triangle
    /// can be judged against it until every triangle has been seen. `minZ`
    /// comes from the measurement that already happened.
    struct Overhangs {
        /// Downward area by angle from vertical, 0…90°, one bucket per degree.
        /// Both windings are accumulated because the correct one is not known
        /// until the volume's sign settles.
        private var negHist = [Double](repeating: 0, count: 91)
        private var posHist = [Double](repeating: 0, count: 91)
        private var negArea = 0.0, posArea = 0.0
        private var negBed = 0.0, posBed = 0.0
        private var vol6 = 0.0
        private(set) var totalAreaMm2 = 0.0
        private(set) var degenerate = 0
        private(set) var triangleCount = 0

        /// The model's floor, and a first layer's worth above it.
        let minZ: Double
        let bedEps: Double

        init(minZ: Double, layerHeight: Double = 0.2) {
            self.minZ = minZ
            // A first layer's worth. Anything within it is sitting on the
            // plate, which is the one downward surface that is never a problem
            // — and usually the largest, so counting it would drown every real
            // overhang.
            self.bedEps = max(layerHeight, 0.05)
        }

        /// A face this close to vertical belongs to neither side. A box's four
        /// walls have nz of exactly 0, and putting them on the positive side
        /// would make a reversed box report all four as downward-facing.
        private static let verticalEps = 1e-9

        @inline(__always)
        mutating func add(_ ax: Double, _ ay: Double, _ az: Double,
                          _ bx: Double, _ by: Double, _ bz: Double,
                          _ cx: Double, _ cy: Double, _ cz: Double) {
            // Skipped as `Measurement.add` skips it, so a corrupt corner is
            // neither counted nor a NaN in every total of the report.
            guard Mesh.allFinite(ax, ay, az, bx, by, bz, cx, cy, cz) else { return }
            triangleCount += 1
            vol6 += ax * (by * cz - bz * cy)
                  - ay * (bx * cz - bz * cx)
                  + az * (bx * cy - by * cx)

            let ux = bx - ax, uy = by - ay, uz = bz - az
            let vx = cx - ax, vy = cy - ay, vz = cz - az
            let nx = uy * vz - uz * vy
            let ny = uz * vx - ux * vz
            let nz = ux * vy - uy * vx
            let len = (nx * nx + ny * ny + nz * nz).squareRoot()
            // A zero-area sliver has no normal to speak of.
            guard len > 0 else { degenerate += 1; return }

            let area = len / 2
            totalAreaMm2 += area
            let unit = nz / len
            guard unit <= -Self.verticalEps || unit >= Self.verticalEps else { return }

            let down = unit < 0
            let topZ = max(az, bz, cz)
            if topZ <= minZ + bedEps {
                if down { negArea += area; negBed += area } else { posArea += area; posBed += area }
                return
            }
            if down { negArea += area } else { posArea += area }

            // `-n.z` is the sine of the angle the SURFACE makes with vertical:
            // a wall is 0°, a 45° underside is 45°, a flat ceiling is 90°.
            let sine = min(1, down ? -unit : unit)
            let deg = Int((asin(sine) * 180 / .pi).rounded())
            let bucket = min(90, max(0, deg))
            if down { negHist[bucket] += area } else { posHist[bucket] += area }
        }

        /// The summary, in the shape `assessModel` reads.
        ///
        /// Which orientation is "down" is decided by the volume's sign where
        /// there is one, and by which side has more bed contact where there is
        /// not — a mesh wound inside out is still a mesh a slicer will print.
        func analysis() -> [String: JSONValue] {
            let volume = abs(vol6) / 6
            let trustworthy = volume > 1e-6
            let flipped = trustworthy ? vol6 < 0 : posBed > negBed
            let hist = flipped ? posHist : negHist
            let area = flipped ? posArea : negArea
            let bed = flipped ? posBed : negBed
            // The field names are `analyzeTriangles`' own. `assessModel` and
            // `overhangAreaAbove` read them by name, so a near-miss here —
            // `hist` for `histogram` — is a risk report of zero overhang on a
            // model covered in them, with nothing to say anything was wrong.
            return [
                "triangleCount": .number(Double(triangleCount)),
                "degenerateTriangles": .number(Double(degenerate)),
                "totalAreaMm2": .number(totalAreaMm2),
                "downwardAreaMm2": .number(area),
                "bedContactAreaMm2": .number(bed),
                "histogram": .array(hist.map { JSONValue.number($0) }),
                "bedZ": .number(minZ),
                "windingFlipped": .bool(flipped),
                "windingFromVolume": .bool(trustworthy),
                "volumeMm3": .number(volume),
            ]
        }
    }

    /// English, like `Zip.Failure` and `StoreWriter.Refusal` beside it.
    ///
    /// These describe a FILE — a header that does not add up, an archive with no
    /// model in it — and they are read by whoever is working out why an import
    /// refused, not by a shop going about its day. The wording a shop sees when
    /// an import fails belongs in `Words`, at the point it is shown, and this is
    /// deliberately not that. Same gap the cloud readers carry, and named in
    /// `AssembledSentenceTests` so it stays a decision.
    enum Failure: Error, CustomStringConvertible, Equatable {
        case unreadable(String)
        case notAMesh(String)
        case tooManyTriangles(Int)

        var description: String {
            switch self {
            case .unreadable(let why): return "Could not read the model: \(why)"
            case .notAMesh(let what): return "That does not look like a mesh: \(what)"
            case .tooManyTriangles(let n):
                return "The model claims \(n) triangles, more than this reads."
            }
        }
    }

    /// A ceiling on what will be counted.
    ///
    /// Not a memory bound — nothing here holds the mesh — but a bound on a
    /// header that claims something absurd. This shop's largest real model is
    /// 6.3 million triangles; two hundred million is far past any real part and
    /// still finishes.
    static let mostTriangles = 200_000_000

    // MARK: - 3MF

    /// Measure every mesh in a 3MF.
    ///
    /// The model lives as XML inside the zip — `<vertex x= y= z=/>` then
    /// `<triangle v1= v2= v3=/>` indexing into them — and on this shop's files
    /// that XML is 436 MB uncompressed. It is therefore STREAMED: inflated a
    /// megabyte at a time and scanned as it arrives, so what is resident is the
    /// vertex table and nothing else.
    ///
    /// TRANSFORMS ARE NOT APPLIED, and that is a compatibility decision rather
    /// than a shortcut. A 3MF's `<build>` places each object with a matrix, and
    /// a slicer reports the placed result — which is why PrusaSlicer measures
    /// this shop's Hulk helmet as 229 × 231 mm and Khayt records it as 1141 ×
    /// 757. Khayt measures the raw mesh envelope, the key is compared against
    /// records Khayt wrote, so this measures the raw mesh envelope too. The
    /// slicer's answer is the more useful one about a plate; Khayt's is the one
    /// that has to match.
    /// A 3MF's placement matrix: 3×3 then a translation, row-vector convention.
    struct Placement: Equatable {
        var m = [1.0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

        /// `"1 0 0 0 1 0 0 0 1 781.8 -184.4 8.1"` — twelve numbers or nothing.
        init?(_ text: String) {
            let parts = text.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" })
                .compactMap { Double($0) }
            guard parts.count == 12 else { return nil }
            m = parts
        }
        init() {}

        /// `self` applied after `inner` — the item's placement on top of the
        /// component's.
        func composed(with inner: Placement) -> Placement {
            var out = Placement()
            for row in 0..<3 {
                for col in 0..<3 {
                    out.m[row * 3 + col] = inner.m[row * 3 + 0] * m[col]
                                         + inner.m[row * 3 + 1] * m[3 + col]
                                         + inner.m[row * 3 + 2] * m[6 + col]
                }
            }
            for col in 0..<3 {
                out.m[9 + col] = inner.m[9] * m[col] + inner.m[10] * m[3 + col]
                               + inner.m[11] * m[6 + col] + m[9 + col]
            }
            return out
        }

        @inline(__always)
        func apply(_ x: Double, _ y: Double, _ z: Double) -> (Double, Double, Double) {
            (x * m[0] + y * m[3] + z * m[6] + m[9],
             x * m[1] + y * m[4] + z * m[7] + m[10],
             x * m[2] + y * m[5] + z * m[8] + m[11])
        }

        var isIdentity: Bool { self == Placement() }
    }

    /// ── A BOX PER PLATE, NOT ONE BOX ROUND THE LOT ───────────────────────
    ///
    /// Reported from the running app: *"in library it is calculating the print
    /// plate size as all the plates combined if there is more than one"*.
    ///
    /// Measured on the shop's own two-plate file: plate 1 is 77 × 170 × 9,
    /// plate 2 is 80 × 80 × 26, and this returned **295 × 170 × 26**. The 295
    /// is not the model — it is the distance between the two plates, because a
    /// slicer lays them out side by side in one coordinate space and the walk
    /// below faithfully measured all of it.
    ///
    /// That is wrong twice over. The Library shows a size no part of the file
    /// has, and `lib/print-fit.js` is handed a 295 mm footprint for a model
    /// whose widest plate is 80 — so a file that prints on a 256 mm bed two
    /// plates at a time reports as too big for it.
    ///
    /// So the box is the LARGEST PLATE'S: the one that decides whether this
    /// file can be printed at all. The triangle count and the volume stay
    /// totals — every plate's material does get printed — which is why those
    /// two were right all along and the box was not.
    static func measure3MF(_ url: URL) throws -> Measurement? {
        var perPlate: [Int: Measurement] = [:]
        var total = Measurement()
        try each3MFTriangle(url) { plate, ax, ay, az, bx, by, bz, cx, cy, cz in
            total.add(ax, ay, az, bx, by, bz, cx, cy, cz)
            perPlate[plate, default: Measurement()]
                .add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        guard var out = total.finished() else { return nil }
        out.plates = max(1, perPlate.count)
        // The plate with the largest footprint — area, not a single axis, so a
        // long thin plate does not beat a big square one on width alone. Ties
        // go to the LOWEST plate number, and that is not tidiness: a
        // dictionary's `max(by:)` picks whichever equal plate it visits last,
        // and `lib/mf-convert.js measureMesh` picks the first. Two readers of
        // one file must pick the same plate or they write two keys.
        let biggest = perPlate.max { a, b in
            let (x, y) = (a.value.x * a.value.y, b.value.x * b.value.y)
            return x != y ? x < y : a.key > b.key
        }
        if let biggest = biggest?.value {
            out.minX = biggest.minX; out.maxX = biggest.maxX
            out.minY = biggest.minY; out.maxY = biggest.maxY
            out.minZ = biggest.minZ; out.maxZ = biggest.maxZ
        }
        return out
    }

    /// Every triangle of a 3MF, placed where the build puts it.
    ///
    /// Factored out of `measure3MF` rather than written beside it. The overhang
    /// pass needs the same triangles at the same coordinates, and a second
    /// traversal that read `<build>` even slightly differently would report
    /// overhangs for a model in a position Khayt never measured — the quiet
    /// kind of wrong, since both answers would look plausible.
    ///
    /// Returns how many triangles it emitted.
    /// The body is handed the PLATE each triangle belongs to, first. Callers
    /// that do not care take `_` for it — the overhang pass judges a surface
    /// the same whichever plate it is laid out on.
    ///
    /// `sharingParts: false` streams the part once per component, the way it
    /// was read before Oct 2026 — kept only so a test can hold the two ways to
    /// the same triangles, in the same order, to the bit. `inflated` is told
    /// each time a part file in the plan is read, for the same test.
    @discardableResult
    static func each3MFTriangle(_ url: URL, sharingParts: Bool = true,
                                inflated: ((String) -> Void)? = nil,
                                _ body: (Int, Double, Double, Double, Double, Double,
                                         Double, Double, Double, Double) -> Void) throws -> Int {
        let entries = try Zip.entries(of: url)
        let models = entries.filter { $0.name.lowercased().hasSuffix(".model") }
        guard !models.isEmpty else { throw Failure.notAMesh("no model part in the archive") }

        var emitted = 0
        var plate = 1
        func sink(_ ax: Double, _ ay: Double, _ az: Double,
                  _ bx: Double, _ by: Double, _ bz: Double,
                  _ cx: Double, _ cy: Double, _ cz: Double) {
            emitted += 1
            body(plate, ax, ay, az, bx, by, bz, cx, cy, cz)
        }

        // THE BUILD PLACES THE OBJECTS, and where they are placed is part of
        // what Khayt measures.
        //
        // A Bambu/Orca 3MF keeps each object in its own `3D/Objects/*.model`
        // part and the root lists them as `<item objectid= transform=>` under
        // `<build>`. Measuring the parts where they lie in their own files
        // gives a box that is right about the meshes and wrong about the model:
        // on this shop's Hulk helmet — twenty parts — that is 229 × 221 × 244
        // against the 1141 × 757 × 207 Khayt recorded, because the items are
        // placed hundreds of millimetres apart.
        //
        // The triangle count and the volume are the same either way, which is
        // why they matched before this existed and why the box did not.
        if let plan = try buildPlan(entries, in: url), !plan.isEmpty {
            // ── ONE INFLATE PER PART FILE, NOT ONE PER COMPONENT ───────────
            //
            // A slicer puts every object of an assembly into one part file,
            // and the plan names that file once per component — so a part of
            // K components was inflated and walked K times over, each time
            // keeping one object (and again for the overhang pass). A part
            // named more than once is read ONCE, keeping just the objects the
            // plan asks for, and each component is then served from that.
            // A part named once is streamed as before, holding nothing.
            try eachPlanned(plan, entries, in: url, sharingParts: sharingParts, inflated: inflated,
                            starting: { plate = plan[$0].2 }, body: sink)
            if emitted > 0 { return emitted }
            // A build that named nothing this could find. Fall through and
            // read the parts rather than report an empty model.
        }

        for entry in models.sorted(by: { $0.name < $1.name }) {
            try streamModelPart(entry, in: url, placement: Placement(), body: sink)
        }
        return emitted
    }

    /// The plan's triangles, step by step; `starting` is told which step's come next.
    private static func eachPlanned(_ plan: [PlanStep], _ entries: [Zip.Entry], in url: URL,
                                    sharingParts: Bool = true, inflated: ((String) -> Void)? = nil,
                                    starting: (Int) -> Void, skipped: () -> Void = {},
                                    body: (Double, Double, Double, Double, Double,
                                           Double, Double, Double, Double) -> Void) throws {
        let resolved = plan.map { step in
            (step, entries.first(where: { equalPath($0.name, step.0) }))
        }
        var objectsIn: [String: Set<String>] = [:]
        var uses: [String: Int] = [:]
        for (step, entry) in resolved {
            guard let entry else { continue }
            objectsIn[entry.name, default: []].insert(step.3)
            uses[entry.name, default: 0] += 1
        }
        var read: [String: [String: PartObject]] = [:]
        for (at, ((_, placement, _, object, _), entry)) in resolved.enumerated() {
            guard let entry else { continue }
            starting(at)
            if sharingParts, uses[entry.name, default: 0] > 1 {
                if read[entry.name] == nil {
                    inflated?(entry.name)
                    read[entry.name] = try readPartObjects(entry, in: url,
                                                           wanted: objectsIn[entry.name] ?? [])
                }
                if read[entry.name]?[object]?.torn == true { skipped() }
                read[entry.name]?[object]?.emit(placement: placement, body: body)
            } else {
                inflated?(entry.name)
                try streamModelPart(entry, in: url, placement: placement, only: object, skipped: skipped, body: body)
            }
        }
    }

    /// What the centring rule asks of an app that keeps a big mesh to itself
    /// (`lib/mf-convert.js` `centrePlates`, `root.boxes` and `root.unit`).
    struct BuildLayout: Equatable, Sendable {
        /// One `[x0, y0, x1, y1]` in mm per `<item>`, in the build's order, as placed in the file.
        /// Nil for an item that can't be measured WHOLE: a box round half a model would centre it wrong.
        var boxes: [[Double]?]
        /// The `<model>` tag's own word; nil when it has none, which is millimetre.
        var unit: String?
    }

    /// The units a 3MF may name, in mm (`UNIT_MM`).
    private static let unitMM: [String: Double] = [
        "micron": 0.001, "micrometer": 0.001, "millimeter": 1, "centimeter": 10,
        "meter": 1000, "inch": 25.4, "foot": 304.8,
    ]

    /// The `<item>`s of the build block, as the shared rule counts them (`/<item\b/` in `<build>`): an
    /// element that only begins with the word would shift every box after it.
    private static func buildItems(_ all: [String]) -> [String] {
        func named(_ tag: String, _ name: String) -> Bool {
            guard tag.hasPrefix("<" + name) else { return false }
            guard let next = tag.dropFirst(name.count + 1).unicodeScalars.first else { return true }
            return next.properties.isWhitespace || next == "/"
        }
        guard let open = all.firstIndex(where: { named($0, "build") }) else { return [] }
        return all[(open + 1)...].prefix { !$0.hasPrefix("</build") }.filter { named($0, "item") }
    }

    /// Where every build item stands. Nil when the file has no build to read.
    /// Streams the meshes, like the measurement: blocking, off the main thread.
    static func buildLayout(_ url: URL) throws -> BuildLayout? {
        let entries = try Zip.entries(of: url)
        guard let root = entries.first(where: { equalPath($0.name, "3D/3dmodel.model") }),
              let xml = try? structuralTags(of: root, in: url) else { return nil }
        let all = tags(in: xml)
        let items = buildItems(all).count
        guard items > 0, let plan = try buildPlan(entries, in: url, itemPaths: true) else { return nil }
        let unit = all.first { $0.hasPrefix("<model") }.flatMap { value(of: "unit", in: $0) }
        guard let mm = unitMM[(unit ?? "millimeter").lowercased()] else {
            return BuildLayout(boxes: Array(repeating: nil, count: items), unit: unit)
        }

        var found = Array(repeating: Measurement(), count: plan.count)
        var at = 0
        var torn = Set<Int>()
        // A corner or a triangle nobody could read: the box would be smaller than the model.
        try eachPlanned(plan, entries, in: url, starting: { at = $0 }, skipped: { torn.insert(plan[at].4) }) { ax, ay, az, bx, by, bz, cx, cy, cz in
            found[at].add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        var boxes = [[Double]?](repeating: nil, count: items)
        for (step, box) in zip(plan, found) {
            // A component that gave nothing (a part that isn't there, a group in a group).
            guard box.triangleCount > 0 else { torn.insert(step.4); continue }
            let new = [box.minX * mm, box.minY * mm, box.maxX * mm, box.maxY * mm]
            if let old = boxes[step.4] {
                boxes[step.4] = [min(old[0], new[0]), min(old[1], new[1]), max(old[2], new[2]), max(old[3], new[3])]
            } else { boxes[step.4] = new }
        }
        for item in torn { boxes[item] = nil }
        return BuildLayout(boxes: boxes, unit: unit)
    }

    // MARK: - The second pass

    /// The overhang summary for a file on disk, in the four formats Khayt reads.
    ///
    /// TWO PASSES OVER THE SAME FILE, and the second cannot be folded into the
    /// first: the bed is the model's own lowest point, so no triangle can be
    /// judged against it until every triangle has been seen. `minZ` therefore
    /// has to come from a measurement that already finished.
    ///
    /// Reusing the same `each*Triangle` readers the measurement uses, rather
    /// than its own parsers, is the point — a file measured one way and judged
    /// another is the bug this shop already had when the preview renderer knew
    /// only binary STL and sixteen CAD exports came back as grey cubes.
    ///
    /// Returns nil when nothing could be read, which is the same answer
    /// `measure*` gives for the same file.
    ///
    /// There is no facet ceiling here, and the Electron path has two. `main.js`
    /// caps the analysis at 150 MB and `lib/model-intake.js` at four million
    /// facets, because that one has to BUILD the triangle list — about 810
    /// bytes a facet, so four million is already some three gigabytes.
    ///
    /// Measured against this shop's library: 83 readable meshes, of which two
    /// are past that ceiling — a 6.6M-facet multi-colour poster and a 4.3M-facet
    /// model — and get no report at all from the other app. This streams and
    /// holds ninety-one buckets, so the size of the file stops being the
    /// question.
    static func overhangs(of url: URL, layerHeight: Double = 0.2) throws -> [String: JSONValue]? {
        let ext = url.pathExtension.lowercased()
        guard let measured = try readGeometry(url, ext: ext) else { return nil }

        var acc = Overhangs(minZ: measured.minZ, layerHeight: layerHeight)
        let walked = try eachTriangle(url, ext: ext) { ax, ay, az, bx, by, bz, cx, cy, cz in
            acc.add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        guard walked else { return nil }
        return acc.analysis()
    }

    /// The measurement for a file, dispatched by extension. Nil for a format
    /// that carries no mesh — a gcode is a list of moves, not a model.
    static func readGeometry(_ url: URL, ext: String? = nil) throws -> Measurement? {
        switch ext ?? url.pathExtension.lowercased() {
        case "3mf": return try measure3MF(url)
        case "stl": return try measureSTL(url)
        case "obj": return try measureOBJ(url)
        default: return nil
        }
    }

    /// Every triangle of a file, whichever of the four readers understands it.
    /// False when none of them does, so a caller can tell "no triangles" from
    /// "not a mesh".
    static func eachTriangle(_ url: URL, ext: String? = nil,
                             _ body: (Double, Double, Double, Double, Double,
                                      Double, Double, Double, Double) -> Void) throws -> Bool {
        switch ext ?? url.pathExtension.lowercased() {
        case "3mf":
            // The plate is dropped here on purpose: a surface overhangs by the
            // same angle whichever plate it is laid out on, and this reader is
            // shared with the formats that have no plates at all.
            return try each3MFTriangle(url) { _, ax, ay, az, bx, by, bz, cx, cy, cz in
                body(ax, ay, az, bx, by, bz, cx, cy, cz)
            } > 0
        case "obj":
            return eachOBJTriangle(url, body)
        case "stl":
            // Binary first, then the text form — the same order and the same
            // arithmetic test `measureSTL` uses, because a file it measures as
            // binary and this reads as text would be judged on nothing.
            if try eachSTLTriangle(url, body) { return true }
            return eachAsciiSTLTriangle(url, body)
        default:
            return false
        }
    }

    /// One object to read: its part's path, where it goes, its plate, its id in the part, and
    /// which `<item>` of the build (from 0) it belongs to.
    private typealias PlanStep = (String, Placement, Int, String, Int)

    /// The steps of the root part's `<build>`, or nil when there is no root or
    /// no build in it. `itemPaths`: an `<item>` that names a part of its own is
    /// looked up there, as the converter does.
    private static func buildPlan(_ entries: [Zip.Entry], in url: URL, itemPaths: Bool = false)
        throws -> [PlanStep]? {
        guard let root = entries.first(where: { equalPath($0.name, "3D/3dmodel.model") })
        else { return nil }
        // ── STREAMED, NOT READ WHOLE ────────────────────────────────────────
        //
        // This read the root with `Zip.data`, on the note that "the root is
        // small — ten kilobytes on the file above". It is ten kilobytes when a
        // slicer has split the meshes into `3D/Objects/*.model`; it is the
        // whole model when it has not. The shop's scanned figures keep their
        // mesh inline and their roots run 8–9 MB, just over `Zip.defaultLimit`
        // — so `try?` turned the size refusal into nil, the plan came back nil,
        // and the fallback measured every part at IDENTITY. On `jambe g.3mf`
        // that is the raw mesh's box, 77 × 88 × 97, where the build item
        // rotates it to 78 × 83 × 91. Same triangle count, same volume,
        // plausible box: the quiet kind of wrong, and the geometryKey Khayt
        // wrote for every such file.
        //
        // The plan needs the structural tags and nothing else, so the root is
        // streamed the way the parts are and the vertex and triangle tags —
        // all but a few kilobytes of it — are dropped on the way past.
        guard let xml = try? structuralTags(of: root, in: url) else { return nil }

        // ── EVERY COMPONENT, NOT THE LAST ONE ──────────────────────────────
        //
        // This was a dictionary of one component per root object, and a root
        // object can have several: the shop's own AlQadsiah nameplate is one
        // object made of two components into the same part file, objectid 3
        // at +4.86 y / +4.5 z and objectid 4 at −1.5 z. The dictionary kept
        // the second, and the part was then streamed WHOLE under that one
        // placement — every object in it, at the wrong height. The triangle
        // count came out right, which is what made it quiet: 75,472 either
        // way, a volume of 42,772 against Electron's 127,445, and a box
        // 149 mm across where the file says 170.
        //
        // So the plan is one entry per component, each naming the object it
        // points at inside the part, and `streamModelPart` streams that object
        // alone. `lib/mf-convert.js` resolves `path#objectid` the same way.
        var componentsOf: [String: [(String, String, Placement)]] = [:]
        var inlineMesh = Set<String>()
        var currentObject: String?
        for tag in tags(in: xml) {
            if tag.hasPrefix("<object") {
                currentObject = value(of: "id", in: tag)
            } else if tag.hasPrefix("<mesh"), let object = currentObject {
                // A root object carrying its own mesh, referenced by an item:
                // planned like a component into the root, or the whole item
                // was skipped and the file fell to "stream every part".
                inlineMesh.insert(object)
            } else if tag.hasPrefix("<component"), let object = currentObject,
                      let target = value(of: "objectid", in: tag) {
                let path = value(of: "p:path", in: tag) ?? value(of: "path", in: tag)
                    ?? "3D/3dmodel.model"
                let placement = value(of: "transform", in: tag).flatMap(Placement.init) ?? Placement()
                componentsOf[object, default: []].append((path, target, placement))
            }
        }

        let plateOf = plateMembership(entries, in: url)

        var plan: [PlanStep] = []
        for (nth, tag) in buildItems(tags(in: xml)).enumerated() {
            guard let object = value(of: "objectid", in: tag) else { continue }
            let item = value(of: "transform", in: tag).flatMap(Placement.init) ?? Placement()
            let plate = plateOf[object] ?? 1
            if itemPaths, let path = value(of: "p:path", in: tag) ?? value(of: "path", in: tag),
               !equalPath(path, "3D/3dmodel.model") {
                plan.append((path, item, plate, object, nth))
            } else if let comps = componentsOf[object] {
                for (path, target, inner) in comps {
                    plan.append((path, item.composed(with: inner), plate, target, nth))
                }
            } else if inlineMesh.contains(object) {
                plan.append(("3D/3dmodel.model", item, plate, object, nth))
            }
        }
        return plan
    }

    /// Which plate each object sits on, from the slicer's own note of it.
    ///
    /// `Metadata/model_settings.config` carries one `<plate>` block per plate,
    /// each listing the `object_id`s laid out on it. That file is a slicer
    /// project's, so a plain 3MF has none and everything is plate one — which
    /// is the truth for a plain 3MF.
    ///
    /// Numbered by BLOCK ORDER, deliberately ignoring the `plater_id` value
    /// inside the block: `lib/mf-convert.js plateOf` numbers them that way,
    /// and the two apps write one geometryKey for one file. Which plate is
    /// called "2" never matters; which objects share a plate does. The first
    /// block that names an object wins, as it does there.
    ///
    /// Read with the same tag scanner as the root part rather than a second
    /// parser, for the reason `each3MFTriangle` gives about the overhang pass:
    /// two readers of one file disagree quietly.
    private static func plateMembership(_ entries: [Zip.Entry], in url: URL) -> [String: Int] {
        guard let config = entries.first(where: {
            $0.name.lowercased().hasSuffix("metadata/model_settings.config")
        }), let data = try? Zip.data(of: config, in: url) else { return [:] }
        let xml = String(decoding: data, as: UTF8.self)

        var out: [String: Int] = [:]
        var plate = 0
        var inPlate = false
        for tag in tags(in: xml) {
            if tag.hasPrefix("</plate") {
                inPlate = false
            } else if tag.hasPrefix("<plate") {
                plate += 1
                inPlate = true
            } else if inPlate, tag.hasPrefix("<metadata"),
                      value(of: "key", in: tag) == "object_id",
                      let v = value(of: "value", in: tag), out[v] == nil {
                out[v] = plate
            }
        }
        return out
    }

    /// The root part with its geometry left out: every tag that is not a
    /// `<vertex`, `<triangle`, `<vertices` or `<triangles`, joined back into
    /// text `tags(in:)` can read. Chunked with a carried tail, as
    /// `streamModelPart` is, so a tag split across two chunks is not lost.
    private static func structuralTags(of entry: Zip.Entry, in url: URL) throws -> String {
        var kept = [UInt8]()
        var carry = [UInt8]()
        var tagTooLong = false
        let skip = ["<vertex", "<triangle", "<vertices", "<triangles",
                    "</vertex", "</triangle", "</vertices", "</triangles"]
        func consume(_ bytes: UnsafeRawBufferPointer) -> Bool {
            var buffer = carry
            buffer.append(contentsOf: bytes.bindMemory(to: UInt8.self))
            carry.removeAll(keepingCapacity: true)
            var i = 0
            var lastComplete = 0
            while i < buffer.count {
                guard buffer[i] == UInt8(ascii: "<") else { i += 1; continue }
                guard let close = index(of: UInt8(ascii: ">"), in: buffer, from: i) else { break }
                let tag = buffer[i..<close]
                if !skip.contains(where: { startsLoosely(tag, with: $0) }) {
                    kept.append(contentsOf: tag)
                    kept.append(UInt8(ascii: ">"))
                }
                i = close + 1
                lastComplete = i
            }
            if let open = Self.unterminated(buffer, from: lastComplete) {
                guard buffer.count - open <= Self.longestTag else { tagTooLong = true; return false }
                carry = Array(buffer[open...])
            }
            return true
        }
        try Zip.stream(entry, in: url, onChunk: consume)
        if tagTooLong { throw Zip.Failure.corrupt("\(entry.name) has a tag longer than \(Self.longestTag / 1024) KB") }
        return String(decoding: kept, as: UTF8.self)
    }

    /// `starts(_:with:)` insists the name ends after the prefix, which is right
    /// for telling `<triangle` from `<trianglesets`. Here the point is to drop
    /// a whole family, so a bare prefix match is what is wanted.
    private static func startsLoosely(_ tag: ArraySlice<UInt8>, with text: String) -> Bool {
        let want = Array(text.utf8)
        guard tag.count >= want.count else { return false }
        var i = tag.startIndex
        for w in want {
            if tag[i] != w { return false }
            i = tag.index(after: i)
        }
        return true
    }

    /// `/3D/Objects/x.model` and `3D/Objects/x.model` are the same member: the
    /// root writes package paths with a leading slash and the zip does not.
    private static func equalPath(_ a: String, _ b: String) -> Bool {
        func strip(_ s: String) -> String {
            var out = s
            while out.hasPrefix("/") || out.hasPrefix("./") {
                out = out.hasPrefix("./") ? String(out.dropFirst(2)) : String(out.dropFirst())
            }
            return out.lowercased()
        }
        return strip(a) == strip(b)
    }

    private static func tags(in xml: String) -> [String] {
        var out: [String] = []
        var current: String?
        for ch in xml {
            if ch == "<" { current = "<" }
            else if ch == ">" { if let c = current { out.append(c) }; current = nil }
            else if current != nil { current?.append(ch) }
        }
        return out
    }

    private static func value(of name: String, in tag: String) -> String? {
        guard let at = tag.range(of: "\(name)=\"") else { return nil }
        let rest = tag[at.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else { return nil }
        return String(rest[..<end])
    }

    /// One `.model` part, streamed.
    /// `only` is the id of the one `<object>` to read, or nil for all of them.
    /// A part file holds every object a slicer split into it, and a component
    /// names ONE — streaming the whole part for each component is how a
    /// two-component object came out placed at one height (see `buildPlan`).
    private static func streamModelPart(_ entry: Zip.Entry, in url: URL,
                                        placement: Placement,
                                        only: String? = nil,
                                        skipped: () -> Void = {},
                                        body: (Double, Double, Double, Double, Double,
                                               Double, Double, Double, Double) -> Void) throws {
        // Vertices, flat: x,y,z,x,y,z… Reserved generously because growing a
        // 30-million-element array by doubling is most of the cost otherwise.
        var vertices: [Double] = []
        vertices.reserveCapacity(min(entry.size / 40, 30_000_000))
        // A tag can land across a chunk boundary, so the tail after the last
        // complete `>` is carried into the next chunk.
        var carry = [UInt8]()
        var tagTooLong = false
        // Whether the object being read is the one asked for. True throughout
        // when nothing was asked for.
        var wanted = only == nil

        func consume(_ bytes: UnsafeRawBufferPointer) -> Bool {
            var buffer = carry
            buffer.append(contentsOf: bytes.bindMemory(to: UInt8.self))
            carry.removeAll(keepingCapacity: true)

            var i = 0
            var lastComplete = 0
            while i < buffer.count {
                guard buffer[i] == UInt8(ascii: "<") else { i += 1; continue }
                guard let close = index(of: UInt8(ascii: ">"), in: buffer, from: i) else { break }
                let tag = buffer[i..<close]
                if let only, starts(tag, with: "<object") {
                    wanted = rawAttribute("id", in: tag) == only
                } else if !wanted {
                    // Not the object asked for: skip its vertices and its
                    // triangles, but keep walking so the next `<object` is seen.
                } else if starts(tag, with: "<mesh") {
                    // A `.model` part holds one object per model, and every
                    // one of them numbers its vertices FROM ZERO. Accumulating
                    // them into a single table makes each object after the
                    // first index into the previous object's vertices: some
                    // triangles land on the wrong points and the ones whose
                    // indices run past the end are dropped.
                    //
                    // Measured on this shop's Hulk helmet, which holds twenty
                    // objects: 4,200,865 triangles against a true 4,295,525,
                    // and a volume 16% low. Both wrong in the quiet direction —
                    // a plausible number, not an error.
                    vertices.removeAll(keepingCapacity: true)
                } else if starts(tag, with: "<vertex") {
                    if let x = attribute("x", in: tag), let y = attribute("y", in: tag),
                       let z = attribute("z", in: tag) {
                        vertices.append(contentsOf: [x, y, z])
                    } else { skipped() }
                } else if starts(tag, with: "<triangle") {
                    if let a = attribute("v1", in: tag), let b = attribute("v2", in: tag),
                       let c = attribute("v3", in: tag),
                       let ia = vertexOffset(a), let ib = vertexOffset(b),
                       let ic = vertexOffset(c) {
                        // An index past the table is a malformed part, not a
                        // crash: the triangle is dropped and the rest is read.
                        if ia >= 0, ic >= 0, ib >= 0,
                           ia + 2 < vertices.count, ib + 2 < vertices.count, ic + 2 < vertices.count {
                            if placement.isIdentity {
                                body(vertices[ia], vertices[ia + 1], vertices[ia + 2],
                                     vertices[ib], vertices[ib + 1], vertices[ib + 2],
                                     vertices[ic], vertices[ic + 1], vertices[ic + 2])
                            } else {
                                let p = placement.apply(vertices[ia], vertices[ia + 1], vertices[ia + 2])
                                let q = placement.apply(vertices[ib], vertices[ib + 1], vertices[ib + 2])
                                let r = placement.apply(vertices[ic], vertices[ic + 1], vertices[ic + 2])
                                body(p.0, p.1, p.2, q.0, q.1, q.2, r.0, r.1, r.2)
                            }
                        } else { skipped() }
                    } else { skipped() }
                }
                i = close + 1
                lastComplete = i
            }
            if let open = Self.unterminated(buffer, from: lastComplete) {
                guard buffer.count - open <= Self.longestTag else { tagTooLong = true; return false }
                carry = Array(buffer[open...])
            }
            return true
        }

        try Zip.stream(entry, in: url, onChunk: consume)
        if tagTooLong { throw Zip.Failure.corrupt("\(entry.name) has a tag longer than \(Self.longestTag / 1024) KB") }
    }

    /// One object's mesh out of a part file, held so several components can
    /// be served from one read: its vertices, flat, and its triangles as
    /// vertex numbers — only the triangles `streamModelPart` would have
    /// emitted, checked against the table exactly as it checks them.
    struct PartObject {
        var vertices: [Double] = []
        var triangles: [UInt32] = []
        /// Where the current `<mesh>` starts in `vertices`: a mesh numbers
        /// its vertices from zero, as `streamModelPart`'s reset says.
        var base = 0
        /// A corner or a triangle of it couldn't be read.
        var torn = false

        func emit(placement: Placement,
                  body: (Double, Double, Double, Double, Double,
                         Double, Double, Double, Double) -> Void) {
            var t = 0
            while t + 2 < triangles.count {
                let ia = Int(triangles[t]) * 3, ib = Int(triangles[t + 1]) * 3,
                    ic = Int(triangles[t + 2]) * 3
                // The same arithmetic, in the same order, as `streamModelPart`,
                // so a component served from here is the same doubles.
                if placement.isIdentity {
                    body(vertices[ia], vertices[ia + 1], vertices[ia + 2],
                         vertices[ib], vertices[ib + 1], vertices[ib + 2],
                         vertices[ic], vertices[ic + 1], vertices[ic + 2])
                } else {
                    let p = placement.apply(vertices[ia], vertices[ia + 1], vertices[ia + 2])
                    let q = placement.apply(vertices[ib], vertices[ib + 1], vertices[ib + 2])
                    let r = placement.apply(vertices[ic], vertices[ic + 1], vertices[ic + 2])
                    body(p.0, p.1, p.2, q.0, q.1, q.2, r.0, r.1, r.2)
                }
                t += 3
            }
        }
    }

    /// Every object in `wanted` out of one part file, in one streamed read.
    ///
    /// The tag walk is `streamModelPart`'s with `only` widened to a set: an
    /// `<object` decides whether what follows is kept and under which id, and
    /// `<mesh` restarts that object's numbering. What `streamModelPart` would
    /// have handed its body for any one id is what `emit` hands back for it.
    private static func readPartObjects(_ entry: Zip.Entry, in url: URL,
                                        wanted: Set<String>) throws -> [String: PartObject] {
        var out: [String: PartObject] = [:]
        var carry = [UInt8]()
        var tagTooLong = false
        // The object being read, held out of the dictionary while it grows
        // so an append never copies it.
        var currentId: String?
        var current = PartObject()

        func consume(_ bytes: UnsafeRawBufferPointer) -> Bool {
            var buffer = carry
            buffer.append(contentsOf: bytes.bindMemory(to: UInt8.self))
            carry.removeAll(keepingCapacity: true)

            var i = 0
            var lastComplete = 0
            while i < buffer.count {
                guard buffer[i] == UInt8(ascii: "<") else { i += 1; continue }
                guard let close = index(of: UInt8(ascii: ">"), in: buffer, from: i) else { break }
                let tag = buffer[i..<close]
                if starts(tag, with: "<object") {
                    if let id = currentId { out[id] = current }
                    currentId = rawAttribute("id", in: tag).flatMap { wanted.contains($0) ? $0 : nil }
                    current = currentId.flatMap { out.removeValue(forKey: $0) } ?? PartObject()
                } else if currentId == nil {
                    // Not an object asked for: skipped, as `streamModelPart` skips it.
                } else if starts(tag, with: "<mesh") {
                    current.base = current.vertices.count
                } else if starts(tag, with: "<vertex") {
                    if let x = attribute("x", in: tag), let y = attribute("y", in: tag),
                       let z = attribute("z", in: tag) {
                        current.vertices.append(contentsOf: [x, y, z])
                    } else { current.torn = true }
                } else if starts(tag, with: "<triangle") {
                    if let a = attribute("v1", in: tag), let b = attribute("v2", in: tag),
                       let c = attribute("v3", in: tag),
                       let ia = vertexOffset(a), let ib = vertexOffset(b),
                       let ic = vertexOffset(c) {
                        let count = current.vertices.count - current.base
                        if ia >= 0, ic >= 0, ib >= 0,
                           ia + 2 < count, ib + 2 < count, ic + 2 < count {
                            let first = current.base / 3
                            current.triangles.append(contentsOf: [
                                UInt32(first + ia / 3), UInt32(first + ib / 3),
                                UInt32(first + ic / 3)])
                        } else { current.torn = true }
                    } else { current.torn = true }
                }
                i = close + 1
                lastComplete = i
            }
            if let open = Self.unterminated(buffer, from: lastComplete) {
                guard buffer.count - open <= Self.longestTag else { tagTooLong = true; return false }
                carry = Array(buffer[open...])
            }
            return true
        }

        try Zip.stream(entry, in: url, onChunk: consume)
        if tagTooLong { throw Zip.Failure.corrupt("\(entry.name) has a tag longer than \(Self.longestTag / 1024) KB") }
        if let id = currentId { out[id] = current }
        return out
    }

    // MARK: - Reading a tag

    /// The longest tag a model part may hold. A real 3MF's longest is a
    /// painted triangle's `paint_color`, at most a few kilobytes.
    ///
    /// The readers carry the tail after the last complete tag into the next
    /// chunk. They carried EVERYTHING after it, text between tags included,
    /// and copied and rescanned it whole each chunk: a member of `<` and a
    /// gigabyte of `a` held a gigabyte and did about half a terabyte of work,
    /// from a 4 MB file a customer can send through intake (beta.40 full
    /// review). Now only an unterminated tag is carried, and past this size
    /// the part is refused as corrupt.
    nonisolated static let longestTag = 64 << 10

    /// Where the tag `bytes` ends inside began, if it does: the last `<` at or
    /// after `from` with no `>` after it. Text between tags is not carried.
    nonisolated static func unterminated(_ bytes: [UInt8], from: Int) -> Int? {
        var i = bytes.count - 1
        while i >= from {
            if bytes[i] == UInt8(ascii: ">") { return nil }
            if bytes[i] == UInt8(ascii: "<") { return i }
            i -= 1
        }
        return nil
    }

    private static func index(of byte: UInt8, in bytes: [UInt8], from: Int) -> Int? {
        var i = from
        while i < bytes.count { if bytes[i] == byte { return i }; i += 1 }
        return nil
    }

    private static func isSpace(_ b: UInt8) -> Bool {
        b == UInt8(ascii: " ") || b == UInt8(ascii: "\t")
            || b == UInt8(ascii: "\n") || b == UInt8(ascii: "\r")
    }

    private static func starts(_ tag: ArraySlice<UInt8>, with text: StaticString) -> Bool {
        // A StaticString's bytes, read in place. This used to build an Array
        // from a String for every tag it was asked about (several per tag,
        // millions of tags in a large 3MF), and that allocation was most of
        // the time an import spent measuring — sampled on the shop's Mac.
        let want = UnsafeBufferPointer(start: text.utf8Start, count: text.utf8CodeUnitCount)
        guard tag.count > want.count else { return false }
        var i = tag.startIndex
        for w in want {
            if tag[i] != w { return false }
            i = tag.index(after: i)
        }
        // `<triangle` must not match `<trianglesets`, and `<vertex` must not
        // match a longer name either: the next byte has to end the name.
        //
        // ANY whitespace, not just a space. A slicer that wraps a long element
        // onto several lines puts a newline there, which is legal XML and was
        // read as "this is not a vertex" — so the whole part measured as
        // nothing at all.
        //
        // And `>`, for a tag with no attributes at all. `<mesh>` is one, and
        // leaving it out meant the per-mesh reset below never fired: the
        // numbers came back byte-identical to the run before it was added,
        // which is what gave it away.
        //
        // `<triangle` still does not match `<triangles>`: the byte after
        // "triangle" there is "s".
        let next = tag[i]
        return next == UInt8(ascii: "/") || next == UInt8(ascii: ">") || isSpace(next)
    }

    /// `name="value"` inside a tag, as a number.
    ///
    /// Hand-rolled rather than an XML parser because this runs tens of millions
    /// of times: `XMLParser` on 436 MB of `<vertex>` elements is minutes, and
    /// the shape here is fixed by the 3MF spec.
    /// A `<triangle>` index, as an offset into the flat vertex table.
    ///
    /// `Int(someDouble)` TRAPS — "Double value cannot be converted to Int
    /// because it is either infinite or NaN" — and `attribute` hands back
    /// whatever `Double(String)` made of the file, which for `v1="nan"` is a
    /// NaN and for `v1="1e400"` is an infinity. Three characters in a 3MF
    /// crashed the app outright; measured, not reasoned about.
    ///
    /// Nil rather than a clamp: an index this cannot read means that triangle
    /// is not a triangle, and the branch below already drops one whose index
    /// runs past the table. A clamped index would quietly attach the facet to
    /// the wrong point and change the measurement.
    private static func vertexOffset(_ v: Double) -> Int? {
        guard v.isFinite, v >= 0, v <= 1_000_000_000 else { return nil }
        return Int(v) * 3
    }

    /// The attribute as written, for an id rather than a number.
    private static func rawAttribute(_ name: String, in tag: ArraySlice<UInt8>) -> String? {
        let want = Array((name + "=\"").utf8)
        var i = tag.startIndex
        let end = tag.endIndex
        outer: while i < end {
            guard tag[i] == want[0] else { i = tag.index(after: i); continue }
            if i > tag.startIndex {
                let before = tag[tag.index(before: i)]
                if !isSpace(before) && before != UInt8(ascii: "<") {
                    i = tag.index(after: i); continue
                }
            }
            var j = i
            for w in want {
                guard j < end, tag[j] == w else { i = tag.index(after: i); continue outer }
                j = tag.index(after: j)
            }
            var chars = [UInt8]()
            while j < end, tag[j] != UInt8(ascii: "\"") {
                chars.append(tag[j])
                j = tag.index(after: j)
            }
            return String(decoding: chars, as: UTF8.self)
        }
        return nil
    }

    private static func attribute(_ name: String, in tag: ArraySlice<UInt8>) -> Double? {
        let want = Array((name + "=\"").utf8)
        var i = tag.startIndex
        let end = tag.endIndex
        outer: while i < end {
            guard tag[i] == want[0] else { i = tag.index(after: i); continue }
            // The character before must not be a name character, or `y=` would
            // match inside `vy=`.
            if i > tag.startIndex {
                let before = tag[tag.index(before: i)]
                if !isSpace(before) && before != UInt8(ascii: "<") {
                    i = tag.index(after: i); continue
                }
            }
            var j = i
            for w in want {
                guard j < end, tag[j] == w else { i = tag.index(after: i); continue outer }
                j = tag.index(after: j)
            }
            var digits = [UInt8]()
            while j < end, tag[j] != UInt8(ascii: "\"") {
                digits.append(tag[j])
                j = tag.index(after: j)
            }
            return Double(String(decoding: digits, as: UTF8.self))
        }
        return nil
    }

    // MARK: - STL

    /// Measure an STL, binary or ASCII, without loading it.
    ///
    /// Read in chunks. A binary STL of six million facets is 300 MB and there is
    /// no reason for any of it to be resident: each facet is fifty bytes, read,
    /// added, and forgotten.
    static func measureSTL(_ url: URL) throws -> Measurement? {
        let handle: FileHandle
        do { handle = try FileHandle(forReadingFrom: url) }
        catch { throw Failure.unreadable(error.localizedDescription) }
        defer { try? handle.close() }

        let size = Int(try handle.seekToEnd())
        guard size >= 84 else { return try measureAsciiSTL(url) }
        try handle.seek(toOffset: 80)
        guard let header = try handle.read(upToCount: 4), header.count == 4 else { return nil }
        let claimed = Int(UInt32(header[header.startIndex])
                        | UInt32(header[header.startIndex + 1]) << 8
                        | UInt32(header[header.startIndex + 2]) << 16
                        | UInt32(header[header.startIndex + 3]) << 24)

        // A binary STL that says it holds nothing, and is exactly the size of
        // saying so. Empty is a real answer and not a failure — nil, because
        // `finished()` would give nil anyway and an exception here would make
        // an empty export look like a broken one.
        if claimed == 0, size == 84 { return nil }

        // THE FORMATS ARE TOLD APART BY ARITHMETIC, not by the word "solid".
        // An ASCII STL starts with "solid" and so do plenty of binary ones,
        // because the exporter wrote a name into the 80-byte header. The length
        // is the honest test: a binary file is 84 + 50n bytes (`binaryEnd`).
        guard let end = binaryEnd(handle, size: size, claimed: claimed) else {
            return try measureAsciiSTL(url)
        }

        var m = Measurement()
        try streamBinarySTL(handle, size: end) { ax, ay, az, bx, by, bz, cx, cy, cz in
            m.add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        return m.finished()
    }

    /// Every facet of a binary STL, one at a time, in file order.
    ///
    /// SHARED, because there are two readers now — the measurement above, and
    /// the preview renderer, which needs the same triangles to draw. Two copies
    /// of a parser that reads a shop's geometry is two ways to read it wrong.
    ///
    /// Generic over the body and non-escaping, so the optimiser can specialise
    /// and inline it: this runs six million times for one of this shop's files
    /// and the cost of the call IS the cost of the read.
    @inline(__always)
    static func streamBinarySTL(_ handle: FileHandle, size: Int,
                                _ body: (Double, Double, Double, Double, Double,
                                         Double, Double, Double, Double) -> Void) throws {
        // A multiple of 50 so a facet is never split across two reads.
        let chunkFacets = 20_000
        var offset = 84
        while offset < size {
            let want = min(chunkFacets * 50, size - offset)
            try handle.seek(toOffset: UInt64(offset))
            guard let chunk = try handle.read(upToCount: want), !chunk.isEmpty else { break }
            chunk.withUnsafeBytes { raw in
                let base = raw.baseAddress!
                var at = 0
                while at + 50 <= chunk.count {
                    // Little-endian Float32, and `loadUnaligned` because a facet
                    // starts every 50 bytes and 50 is not a multiple of 4.
                    func f(_ o: Int) -> Double {
                        Double(Float(bitPattern: UInt32(littleEndian:
                            base.loadUnaligned(fromByteOffset: at + o, as: UInt32.self))))
                    }
                    // Bytes 0–11 are the normal, which is ignored: it is
                    // derivable, frequently zero, and frequently wrong.
                    body(f(12), f(16), f(20), f(24), f(28), f(32), f(36), f(40), f(44))
                    at += 50
                }
            }
            offset += (chunk.count / 50) * 50
            if chunk.count < 50 { break }
        }
    }

    /// The same file, opened and streamed for a caller that has no handle.
    /// Returns false when it is not a binary STL, so a caller can fall back.
    static func eachSTLTriangle(_ url: URL,
                                _ body: (Double, Double, Double, Double, Double,
                                         Double, Double, Double, Double) -> Void) throws -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        let size = Int(try handle.seekToEnd())
        guard size >= 84 else { return false }
        try handle.seek(toOffset: 80)
        guard let header = try handle.read(upToCount: 4), header.count == 4 else { return false }
        let claimed = Int(UInt32(header[header.startIndex])
                        | UInt32(header[header.startIndex + 1]) << 8
                        | UInt32(header[header.startIndex + 2]) << 16
                        | UInt32(header[header.startIndex + 3]) << 24)
        guard let end = binaryEnd(handle, size: size, claimed: claimed) else { return false }
        try streamBinarySTL(handle, size: end, body)
        return true
    }

    /// Where a binary STL's facets end, or nil when the file is not one.
    ///
    /// Exactly 84 + 50n bytes is binary. LONGER than that is binary too
    /// unless it reads as text: Materialise Magics writes a "COLOR=… MATERIAL=…"
    /// header and then more bytes than its count says. A shop's Drive held two
    /// such models (Oct 2026), and both read as "not a mesh" here, so they
    /// were downloaded and never priced. The desktop app's reader
    /// (`lib/stl-parse.js parseStl`, "best-effort binary read") reads the
    /// facets the header counts when the file is not text, and so does this.
    /// Shorter than the count is never binary: facets would be missing.
    /// The Mac's mesh readers, numbered: raised when a fix lets them measure
    /// a file they could not before, so a model read and left unmeasured is
    /// read once more (`LibraryFile.meshTried`). 2: binary STLs with bytes
    /// after their facets (`binaryEnd`).
    nonisolated static let readerGeneration = 2

    static func binaryEnd(_ handle: FileHandle, size: Int, claimed: Int) -> Int? {
        guard claimed > 0, claimed <= mostTriangles else { return nil }
        let end = 84 + claimed * 50
        if size == end { return end }
        guard size > end else { return nil }
        // An ASCII STL is UTF-8 with facets in its first lines; binary facets
        // are floats, which are almost never valid UTF-8 for long.
        guard (try? handle.seek(toOffset: 0)) != nil,
              let head = try? handle.read(upToCount: 4096) else { return nil }
        if String(decoding: head, as: UTF8.self).contains("facet") { return nil }
        return end
    }

    /// An OBJ's triangle count and the box it sits in.
    static func measureOBJ(_ url: URL) throws -> Measurement? {
        var m = Measurement()
        let read = eachOBJTriangle(url) { ax, ay, az, bx, by, bz, cx, cy, cz in
            m.add(ax, ay, az, bx, by, bz, cx, cy, cz)
        }
        guard read else { throw Failure.notAMesh("it is not UTF-8 text") }
        return m.finished()
    }

    /// The text form. Rare from a slicer, common out of a CAD package.
    static func measureAsciiSTL(_ url: URL) throws -> Measurement? {
        var m = Measurement()
        var reader = AsciiSTLReader()
        var named = false
        let read = eachLine(of: url) { line in
            if !named, line.contains("facet") || line.contains("solid") { named = true }
            reader.line(line) { ax, ay, az, bx, by, bz, cx, cy, cz in
                m.add(ax, ay, az, bx, by, bz, cx, cy, cz)
            }
        }
        guard read else { throw Failure.notAMesh("it is neither binary STL nor UTF-8 text") }
        guard named else { throw Failure.notAMesh("no facets in it") }
        return m.finished()
    }

    /// Every line of a text file, read a megabyte at a time.
    ///
    /// ── WHY NOT `String(contentsOf:)` ─────────────────────────────────────
    ///
    /// The text readers used to read the whole file and then split it, which
    /// holds the file, the String and every line at once: a 227 MB OBJ peaked
    /// at 919 MB resident, from the import, the linked-folder scans and the
    /// phone's price alike. A line is all a text mesh ever needs at a time,
    /// and the binary reader already streams for the same reason.
    ///
    /// Lines end at LF or CR, so CR-LF (a Windows export) and a lone CR both
    /// split where a person would say; the empty line between CR and LF is
    /// dropped. False when the file cannot be read, is not UTF-8, or has a
    /// "line" longer than any text mesh writes — a binary file read as text,
    /// which would otherwise be gathered whole into one line.
    static func eachLine(of url: URL, _ body: (Substring) -> Void) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        let longestLine = 1 << 20
        var carry: [UInt8] = []
        var valid = true
        // A UTF-8 byte-order mark is not part of the first line. Kept, an OBJ
        // whose first line is a vertex read "\u{FEFF}v …", lost that vertex,
        // and every face after it pointed one corner off (`String(contentsOf:)`
        // used to strip it).
        var first = true

        func emit(_ bytes: UnsafeBufferPointer<UInt8>) {
            guard valid, !bytes.isEmpty else { return }
            guard let line = String(validating: bytes, as: UTF8.self) else { valid = false; return }
            body(line[...])
        }

        while valid {
            let chunk: Data
            do {
                guard let read = try handle.read(upToCount: 1 << 20), !read.isEmpty else { break }
                chunk = read
            } catch { return false }
            chunk.withUnsafeBytes { raw in
                let bytes = raw.bindMemory(to: UInt8.self)
                var start = 0
                if first {
                    first = false
                    if bytes.count >= 3, bytes[0] == 0xEF, bytes[1] == 0xBB, bytes[2] == 0xBF { start = 3 }
                }
                for i in start..<bytes.count where bytes[i] == 0x0A || bytes[i] == 0x0D {
                    if carry.isEmpty {
                        emit(UnsafeBufferPointer(rebasing: bytes[start..<i]))
                    } else {
                        carry.append(contentsOf: bytes[start..<i])
                        carry.withUnsafeBufferPointer { emit($0) }
                        carry.removeAll(keepingCapacity: true)
                    }
                    start = i + 1
                }
                carry.append(contentsOf: bytes[start...])
            }
            if carry.count > longestLine { return false }
        }
        if !carry.isEmpty { carry.withUnsafeBufferPointer { emit($0) } }
        return valid
    }

    /// Every triangle of an OBJ, from text already read.
    ///
    /// ── WHY OBJ AT ALL ────────────────────────────────────────────────────
    ///
    /// It is the third format a shop's library holds, and the one the mesh
    /// reader knew nothing about — so an OBJ was never measured and, once the
    /// renderer arrived, never drawn. Twenty-seven of one shop's models were
    /// OBJ and every one of them stayed a grey cube while four hundred others
    /// gained a picture.
    ///
    /// ── WHAT IT READS, AND WHAT IT IGNORES ────────────────────────────────
    ///
    /// `v` and `f`, and nothing else. An OBJ can carry normals, texture
    /// coordinates, materials, smoothing groups and named objects; none of them
    /// change where a triangle is, which is the only question here.
    ///
    /// A face index is 1-BASED and may be NEGATIVE, meaning "counting back from
    /// the vertices seen so far" — a relative form that several exporters use
    /// and that reads as a wild index if taken literally. A face may also be a
    /// quad or larger, and is fanned into triangles from its first corner,
    /// which is correct for the convex faces an exporter writes.
    ///
    /// `f 1/2/3` carries the vertex index before the first slash; the rest is
    /// texture and normal and is dropped.
    static func eachOBJTriangle(_ text: String,
                                _ body: (Double, Double, Double, Double, Double,
                                         Double, Double, Double, Double) -> Void) {
        var reader = OBJReader()
        for line in text.split(whereSeparator: \.isNewline) { reader.line(line, body) }
    }

    /// The same, streamed from the file a line at a time (`eachLine`). False
    /// when the file is not text.
    static func eachOBJTriangle(_ url: URL,
                                _ body: (Double, Double, Double, Double, Double,
                                         Double, Double, Double, Double) -> Void) -> Bool {
        var reader = OBJReader()
        return eachLine(of: url) { reader.line($0, body) }
    }

    /// What an OBJ reader has to remember between lines: the vertices so far,
    /// which a face refers back to.
    struct OBJReader {
        var xs: [Double] = [], ys: [Double] = [], zs: [Double] = []

        mutating func line(_ line: Substring,
                           _ body: (Double, Double, Double, Double, Double,
                                    Double, Double, Double, Double) -> Void) {
            let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.hasPrefix("v ") {
                let parts = t.dropFirst(2).split(separator: " ", omittingEmptySubsequences: true)
                guard parts.count >= 3,
                      let x = Double(parts[0]), let y = Double(parts[1]), let z = Double(parts[2])
                else { return }
                xs.append(x); ys.append(y); zs.append(z)
            } else if t.hasPrefix("f ") {
                let corners = t.dropFirst(2).split(separator: " ", omittingEmptySubsequences: true)
                    .compactMap { field -> Int? in
                        guard let first = field.split(separator: "/", omittingEmptySubsequences: false).first,
                              let n = Int(first), n != 0 else { return nil }
                        // Negative is relative to the end, and 1-based either way.
                        let at = n > 0 ? n - 1 : xs.count + n
                        return (at >= 0 && at < xs.count) ? at : nil
                    }
                guard corners.count >= 3 else { return }
                for i in 1..<(corners.count - 1) {
                    let a = corners[0], b = corners[i], c = corners[i + 1]
                    body(xs[a], ys[a], zs[a], xs[b], ys[b], zs[b], xs[c], ys[c], zs[c])
                }
            }
        }
    }

    /// Every facet of a text STL, from text already read.
    ///
    /// Shared with the preview renderer for the same reason the binary one is:
    /// one parser, so a model cannot be measured one way and drawn another.
    /// Sixteen of this shop's models are this format — a CAD package's default
    /// — and they were the ones that came back as grey cubes after the
    /// renderer only learned to read the binary form.
    static func eachAsciiSTLTriangle(_ text: String,
                                     _ body: (Double, Double, Double, Double, Double,
                                              Double, Double, Double, Double) -> Void) {
        var reader = AsciiSTLReader()
        // SPLIT ON NEWLINES, not on "\n" — and the difference is not pedantry.
        //
        // In Swift a String is a sequence of grapheme clusters, and CR-LF is
        // ONE of them. So `split(separator: "\n")` finds no separator at all in
        // a file written on Windows: the whole mesh comes back as a single
        // line, no line starts with "vertex", and the reader returns nothing at
        // all. Not a truncated model — nothing.
        //
        // Fifteen of this shop's models were exactly that, measured as nothing
        // and drawn as nothing, and every one of them opens perfectly in any
        // editor. CATIA and several CAD exporters write CR-LF as a matter of
        // course. `isNewline` is true for the cluster, so this splits where a
        // person would say the lines are. (`eachLine`, which the file readers
        // use, splits bytes on CR and LF and so meets the same files the same
        // way.)
        for line in text.split(whereSeparator: \.isNewline) { reader.line(line, body) }
    }

    /// The same, streamed from the file a line at a time (`eachLine`). False
    /// when the file is not text.
    static func eachAsciiSTLTriangle(_ url: URL,
                                     _ body: (Double, Double, Double, Double, Double,
                                              Double, Double, Double, Double) -> Void) -> Bool {
        var reader = AsciiSTLReader()
        return eachLine(of: url) { reader.line($0, body) }
    }

    /// The corners of the facet being read, which a text STL spreads over
    /// three `vertex` lines.
    struct AsciiSTLReader {
        var corner: [Double] = []

        mutating func line(_ line: Substring,
                           _ body: (Double, Double, Double, Double, Double,
                                    Double, Double, Double, Double) -> Void) {
            // Trimmed of a lone CR as well as spaces, which still ends a line
            // on some very old exports.
            let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
            guard t.hasPrefix("vertex") else { return }
            let parts = t.dropFirst(6).split(separator: " ", omittingEmptySubsequences: true)
            guard parts.count >= 3,
                  let x = Double(parts[0].trimmingCharacters(in: .whitespacesAndNewlines)),
                  let y = Double(parts[1].trimmingCharacters(in: .whitespacesAndNewlines)),
                  let z = Double(parts[2].trimmingCharacters(in: .whitespacesAndNewlines))
            else { return }
            corner.append(contentsOf: [x, y, z])
            if corner.count == 9 {
                body(corner[0], corner[1], corner[2], corner[3], corner[4],
                     corner[5], corner[6], corner[7], corner[8])
                corner.removeAll(keepingCapacity: true)
            }
        }
    }
}

// MARK: - Where a model came from

extension Mesh {

    /// What a 3MF says about itself: who made it, and under what licence.
    ///
    /// ── THE RULE EXISTED AND HAD NO DATA ──────────────────────────────────
    ///
    /// `ModelLicence` answers the one question a print shop's library has that
    /// a hobbyist's does not — may a print of this be SOLD — and `Khayt`
    /// recorded a licence only when somebody opened a menu and chose one. So
    /// on a real book the provenance panel was blank on every model and
    /// `sellable` was nil everywhere, which the rule is careful to say is not
    /// the same as "no".
    ///
    /// Measured on this shop's own vault, ninety 3MF files: EVERY ONE carries
    /// `<metadata>`, and twenty-one carry a designer or a licence that somebody
    /// typed at the other end. Three of those are **BY-NC-SA** — the exact
    /// licence `lib/model-licence.js` was written about, sitting unmarked in a
    /// library the shop sells prints from.
    ///
    /// So the answer was never a browser extension. It is in the file.
    ///
    /// ── AND IT IS NOT `structuralTags`, WHICH WAS THE FIRST TRY ──────────
    ///
    /// That one looked right — it streams the root part with the geometry
    /// taken out — and it keeps only the TAGS, dropping every character
    /// between them. `<metadata name="Designer">enr</metadata>` comes back as
    /// `<metadata name="Designer"></metadata>`: the name survives and the
    /// answer does not. The first test written against a fixture said so
    /// before any of this reached a shop.
    ///
    /// So this reads the HEAD of the part instead, and stops at the first
    /// `<resources` or `<object`. The spec puts model metadata before the
    /// resources, which is what makes a bounded read correct rather than
    /// merely cheap — and it is cheap too: a part file runs to hundreds of
    /// megabytes and none of it after that point can say anything here. It
    /// is not a second reader of the geometry, which is what the warning two
    /// hundred lines up is about.
    public struct Provenance: Sendable, Equatable {
        /// The name the designer gave it, which is often better than the
        /// filename a download produced.
        public var title = ""
        /// Who made it. Goes in `source`, which is documented as "a URL, a
        /// designer, or my own design".
        public var designer = ""
        /// VERBATIM, as the file spells it — `BY-NC-SA`, `Standard Digital
        /// File License`. Translating it is `licenceId`'s business, and it
        /// refuses far more often than it agrees.
        public var licence = ""
        /// What wrote the file. `BambuStudio-…`, `BedReady-HueForge`.
        public var application = ""

        public var isEmpty: Bool {
            title.isEmpty && designer.isEmpty && licence.isEmpty
        }
    }

    /// The `<metadata>` block of a 3MF, or nil for a file that is not one.
    public static func provenance(of url: URL) -> Provenance? {
        guard url.pathExtension.lowercased() == "3mf",
              let entries = try? Zip.entries(of: url),
              let root = entries.first(where: { equalPath($0.name, "3D/3dmodel.model") }),
              let xml = try? declaredHead(of: root, in: url) else { return nil }

        var out = Provenance()
        // `<metadata name="Designer">enr</metadata>` — the value is the TEXT
        // between the tags, not an attribute, so `tags(in:)` alone cannot see
        // it. Scanned as pairs instead, and bounded by the first `<object`:
        // everything this reads is declared before the resources by the spec,
        // and a model part can be hundreds of megabytes.
        var name: String?
        var text = ""
        var reading = false
        var i = xml.startIndex
        while i < xml.endIndex {
            let ch = xml[i]
            if ch == "<" {
                if reading, let key = name { out.take(key, of: unescape(text)) }
                reading = false
                name = nil
                var tag = "<"
                var j = xml.index(after: i)
                while j < xml.endIndex, xml[j] != ">" { tag.append(xml[j]); j = xml.index(after: j) }
                if tag.hasPrefix("<object") || tag.hasPrefix("<resources") { break }
                if tag.hasPrefix("<metadata"), let key = value(of: "name", in: tag) {
                    name = key
                    text = ""
                    reading = true
                }
                i = j < xml.endIndex ? xml.index(after: j) : j
                continue
            }
            if reading { text.append(ch) }
            i = xml.index(after: i)
        }
        return out.isEmpty ? nil : out
    }

    /// The part up to its resources: everything a 3MF declares about itself.
    ///
    /// Capped as well as bounded. A malformed part with no `<resources` at all
    /// would otherwise stream the whole file into a string to find out there
    /// was nothing in it — and this runs over every file a shop drags in.
    private static let headLimit = 512 * 1024

    private static func declaredHead(of entry: Zip.Entry, in url: URL) throws -> String {
        var kept = [UInt8]()
        var done = false
        func consume(_ bytes: UnsafeRawBufferPointer) -> Bool {
            guard !done else { return false }
            kept.append(contentsOf: bytes.bindMemory(to: UInt8.self))
            // The marker can straddle two chunks, so this looks at everything
            // kept so far rather than at the chunk.
            let text = String(decoding: kept, as: UTF8.self)
            if let stop = text.range(of: "<resources") ?? text.range(of: "<object") {
                kept = Array(text[text.startIndex..<stop.lowerBound].utf8)
                done = true
                return false
            }
            if kept.count >= headLimit { done = true; return false }
            return true
        }
        try Zip.stream(entry, in: url, onChunk: consume)
        return String(decoding: kept, as: UTF8.self)
    }

    /// The five entities XML guarantees. A designer called `Tom & Jerry` comes
    /// out of the file as `Tom &amp; Jerry`, and writing that into the book
    /// would put the escape on the screen.
    private static func unescape(_ s: String) -> String {
        var out = s
        for (from, to) in [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""),
                           ("&apos;", "'"), ("&#39;", "'"), ("&amp;", "&")] {
            out = out.replacingOccurrences(of: from, with: to)
        }
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

extension Mesh.Provenance {
    /// The four keys worth keeping, and only when they say something. A
    /// `Copyright` of `[]` — which is what sixty-eight of this shop's files
    /// carry — is an exporter's empty array, not a claim about anything.
    mutating func take(_ key: String, of said: String) {
        guard !said.isEmpty, said != "[]" else { return }
        switch key {
        case "Title":       if title.isEmpty { title = said }
        case "Designer":    if designer.isEmpty { designer = said }
        case "License", "LicenseTerms":
                            if licence.isEmpty { licence = said }
        case "Application": if application.isEmpty { application = said }
        default: break
        }
    }
}

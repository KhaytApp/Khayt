import Foundation
import Testing
@testable import KhaytCore

/// `lib/head-map.js` and `lib/gcode-thumbnail.js` through the engine (P0,
/// Nov 29 2026): the same U1 that paused at 0.1% on "e0 filament runout".
@Suite struct HeadMapTests {
    static let ptc: JSONValue = .object([
        "filament_color_rgba": .array(["0078BFFF", "080A0DFF", "6F4C2FFF", "FFFFFFFF"].map(JSONValue.string)),
        "filament_type": .array(["PLA", "PLA", "PLA", "PLA"].map(JSONValue.string)),
        "filament_sub_type": .array(["", "SnapSpeed", "", ""].map(JSONValue.string)),
    ])
    static let sensors: JSONValue = .object([
        "filament_motion_sensor e0_filament": .object(["filament_detected": .bool(false)]),
        "filament_motion_sensor e1_filament": .object(["filament_detected": .bool(true)]),
        "filament_motion_sensor e2_filament": .object(["filament_detected": .bool(true)]),
        "filament_motion_sensor e3_filament": .object(["filament_detected": .bool(false)]),
    ])

    @Test("the Big U1 job's one PLA goes to a loaded head, never the run-out T0")
    func bigU1() async throws {
        let engine = try KhaytEngine()
        let heads = try await engine.u1Heads(printTaskConfig: Self.ptc, sensors: Self.sensors)
        #expect(heads.filter { $0.runout == true }.map(\.slot) == [0, 3])
        let config: JSONValue = .object(["filament_type": .array([.string("PLA")]),
                                         "filament_colour": .array([.string("#080A0D")]),
                                         "filament_settings_id": .array([.string("Generic PLA")])])
        let fils = try await engine.projectFilaments(config)
        let used = try await engine.usedFilaments(modelSettings: #"<metadata key="extruder" value="1"/>"#)
        #expect(used == [0])
        let map = try await engine.mapToHeads(fils, loaded: heads)
        #expect(map.ok)
        #expect(map.assign.map(\.head) == [1])
        let slots = try await engine.headSlots(map.assign, count: 4)
        #expect(slots == [nil, 0, nil, nil])
        let moved = try await engine.remapExtruders(modelSettings: #"<metadata key="extruder" value="1"/>"#,
                                              assign: map.assign, painted: false)
        #expect(moved.xml == #"<metadata key="extruder" value="2"/>"#)
        let painted = try await engine.remapExtruders(modelSettings: "", assign: map.assign, painted: true)
        #expect(painted.code == "painted")
    }

    @Test("headCheck stops a far colour with the shared sentence, filled from the shop's own words")
    func headCheckSays() async throws {
        let engine = try KhaytEngine()
        let heads = try await engine.u1Heads(printTaskConfig: Self.ptc, sensors: Self.sensors)
        let templates = [
            "slicer.head_colour_far": "This job is {wanted}, and {printer} has {heads}. Load {wanted} in a head, then send again.",
            "slicer.head_spool": "{colour} {material}", "slicer.head_in": "{spool} in head {n}",
        ]
        let blue = KhaytEngine.ProjectFilament(index: 0, type: "PLA", colour: "#0078BF", preset: "Generic PLA")
        let check = try await engine.headCheck(filaments: [blue], loaded: heads, painted: false,
                                               templates: templates, lang: "en", printer: "Lava")
        #expect(!check.ok)
        #expect(check.said == "This job is Blue PLA, and Lava has Black PLA SnapSpeed in head 2, Brown PLA in head 3. "
                + "Load Blue PLA in a head, then send again.")
        let black = KhaytEngine.ProjectFilament(index: 0, type: "PLA", colour: "#080A0D", preset: "Generic PLA")
        let ok = try await engine.headCheck(filaments: [black], loaded: heads, painted: true,
                                            templates: templates, lang: "en", printer: "Lava")
        #expect(!ok.ok, "a painted model that would have to move to head 2 is refused")
        let stays = try await engine.headCheck(filaments: [KhaytEngine.ProjectFilament(index: 1, type: "PLA",
                                                                                       colour: "#080A0D", preset: "")],
                                               loaded: heads, painted: true, templates: templates, lang: "en", printer: "Lava")
        #expect(stays.ok, "a painted model already on its head goes")
    }

    @Test("PETG with only PLA loaded is refused, not sent to some head")
    func noType() async throws {
        let engine = try KhaytEngine()
        let heads = try await engine.u1Heads(printTaskConfig: Self.ptc, sensors: Self.sensors)
        let map = try await engine.mapToHeads([.init(index: 0, type: "PETG", colour: "#FFFFFF", preset: "")], loaded: heads)
        #expect(!map.ok)
        #expect(map.problems.map(\.code) == ["no-type"])
    }

    @Test("the picture block goes after the header, at the sizes the G-code asks for")
    func thumbnail() async throws {
        let engine = try KhaytEngine()
        let head = "; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n\nG28\n; thumbnails = 48x48/PNG, 300x300/PNG\n"
        let sizes = try await engine.thumbnailSizes(gcodeText: head)
        #expect(sizes == [.init(w: 48, h: 48), .init(w: 300, h: 300)])
        let bare = try await engine.gcodeHasThumbnail(head: head)
        #expect(!bare)
        let made = try await engine.thumbnailBlock([(48, 48, Data([0x89, 0x50, 0x4E, 0x47]))], head: head)
        #expect(made.at == 40)
        #expect(made.block.contains("; thumbnail begin 48x48 8\n; iVBORw==\n; thumbnail end"))
        let carries = try await engine.gcodeHasThumbnail(head: made.block)
        #expect(carries)
    }
}

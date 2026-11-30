import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The choice sheet's decisions (`SliceChoiceState`, the desktop's
/// `sheetState`), on the frames' own data (Figma 143:151, the Big U1 on Nov 29:
/// head 1 White PLA, head 2 Black PLA SnapSpeed, head 3 Brown PLA, head 4 empty).
@MainActor
struct SliceChoiceTests {

    static let heads: [JSONValue] = [
        .object(["slot": .number(0), "hex": .string("#FFFFFF"), "material": .string("PLA")]),
        .object(["slot": .number(1), "hex": .string("#000000"), "material": .string("PLA")]),
        .object(["slot": .number(2), "hex": .string("#6B4226"), "material": .string("PLA")]),
    ]

    static func plan(filaments: [(Int, String)], assign: [(Int, Int)], problems: [(Int, String)] = [],
                     problem: String? = nil) throws -> SlicerRun.SlicePlan {
        let json: JSONValue = .object([
            "filaments": .array(filaments.map { .object(["index": .number(Double($0.0)), "type": .string("PLA"),
                                                         "colour": .string($0.1), "preset": .string("")]) }),
            "heads": .array(heads),
            "assign": .array(assign.map { .object(["index": .number(Double($0.0)), "head": .number(Double($0.1))]) }),
            "problems": .array(problems.map { .object(["index": .number(Double($0.0)), "code": .string($0.1)]) }),
            "ok": .bool(problems.isEmpty),
        ])
        let proposal = try JSONDecoder().decode(KhaytEngine.HeadProposal.self, from: JSONEncoder().encode(json))
        return SlicerRun.SlicePlan(proposal: proposal, machine: "Snapmaker U1 (0.4 nozzle)",
                                   process: "0.20mm Standard @Snapmaker U1", printerFrom: "job", problem: problem)
    }

    @Test("M1: every filament on a head that holds it — same colour, and Slice & check is on")
    func m1() throws {
        let st = SliceChoiceState.of(try Self.plan(filaments: [(0, "#000000"), (1, "#6B4226")], assign: [(0, 1), (1, 2)]),
                                     chosen: [:])
        #expect(st.rows.map(\.status) == [.same, .same])
        #expect(st.rows.map(\.head) == [1, 2])
        #expect(st.canSlice && !st.blocked && st.substitutes.isEmpty)
    }

    @Test("M2: a colour no head holds stops the send; another filament's head is offered as taken")
    func m2() throws {
        let st = SliceChoiceState.of(try Self.plan(filaments: [(0, "#1E5FD6"), (1, "#6B4226")],
                                                   assign: [(1, 2)], problems: [(0, "colour_far")]), chosen: [:])
        #expect(st.rows.first?.status == SliceChoiceState.Status.none)
        #expect(st.blocked && !st.canSlice)
        let options = try #require(st.rows.first?.options)
        #expect(options.first { $0.head == 2 }?.taken == true, "Brown PLA's head was offered to Blue PLA")
        #expect(options.first { $0.head == 1 }?.taken == false)
    }

    @Test("M3: a loaded head chosen for it is a substitute, for this send; Slice & check is on")
    func m3() throws {
        let st = SliceChoiceState.of(try Self.plan(filaments: [(0, "#1E5FD6"), (1, "#6B4226")],
                                                   assign: [(1, 2)], problems: [(0, "colour_far")]), chosen: [0: 1])
        #expect(st.rows.map(\.status) == [.substitute, .same])
        #expect(st.canSlice && !st.blocked)
        #expect(st.substitutes == [.init(index: 0, fromType: "PLA", fromColour: "#1E5FD6", type: "PLA", colour: "#000000")])
    }

    @Test("a taken head cannot be the answer: choosing it leaves both blocked")
    func takenHead() throws {
        let st = SliceChoiceState.of(try Self.plan(filaments: [(0, "#1E5FD6"), (1, "#6B4226")],
                                                   assign: [(1, 2)], problems: [(0, "colour_far")]), chosen: [0: 2])
        #expect(st.blocked && !st.canSlice)
        #expect(st.substitutes.isEmpty)
    }

    @Test("a project sliced as it is has no rows and slices; one with no presets does not")
    func asIsAndProblem() throws {
        #expect(SliceChoiceState.of(SlicerRun.SlicePlan(asIs: true), chosen: [:]).canSlice)
        #expect(!SliceChoiceState.of(SlicerRun.SlicePlan(problem: "Open the slicer once"), chosen: [:]).canSlice)
        let blocked = try Self.plan(filaments: [(0, "#000000")], assign: [(0, 1)], problem: "packed")
        #expect(!SliceChoiceState.of(blocked, chosen: [:]).canSlice)
    }

    @Test("Use for this job too: a swap replaces any earlier one for the same filament, and keeps the rest")
    func merged() {
        let old: JSONValue = .array([
            .object(["index": .number(0), "from": .object(["type": .string("PLA"), "colour": .string("#1E5FD6")]),
                     "type": .string("PLA"), "colour": .string("#FFFFFF")]),
            .object(["index": .number(3), "from": .object(["type": .string("PETG"), "colour": .string("#FF0000")]),
                     "type": .string("PETG"), "colour": .string("#00FF00")]),
        ])
        let now = Shop.mergedSubstitutes(old, [.init(index: 0, fromType: "PLA", fromColour: "#1E5FD6",
                                                     type: "PLA", colour: "#000000")])
        guard case .array(let list) = now else { Issue.record("not a list"); return }
        #expect(list.count == 2)
        #expect(list.contains { if case .object(let o) = $0 { return o["index"] == .number(3) }; return false })
        #expect(list.contains { if case .object(let o) = $0 { return o["colour"] == .string("#000000") }; return false })
        #expect(!list.contains { if case .object(let o) = $0 { return o["colour"] == .string("#FFFFFF") }; return false })
    }

    @Test("through the engine: a chosen head is sliced as IT holds it — a PLA part on a PETG head prints as PETG")
    func chosenHeadsMaterial() async throws {
        let engine = try KhaytEngine()
        let input: JSONValue = .object([
            "plan": .string("stl"), "settingsXml": .null, "painted": .bool(false), "count": .number(2),
            "material": .string("PLA"), "substitutes": .array([]),
            "baseSettings": .string(SlicerProject.modelSettings(objectIds: ["1"])),
            "loaded": .array([.object(["slot": .number(0), "hex": .string("#FFFFFF"), "material": .string("PLA")]),
                              .object(["slot": .number(1), "hex": .string("#000000"), "material": .string("PETG")])]),
            "chosen": .object(["0": .number(1)]),
        ])
        let slice = try #require(try await engine.headForSlice(input))
        #expect(slice.ok, Comment(rawValue: "\(String(describing: slice.verdict))"))
        #expect(slice.substituted?.first?.head == 1 && slice.substituted?.first?.to.material == "PETG")
        guard case .object(let want)? = slice.want, case .array(let per)? = want["filaments"],
              per.count == 2, case .object(let one) = per[1] else { Issue.record("no filament on head 2"); return }
        #expect(one["type"] == .string("PETG"))
        #expect(per[0] == .null, "head 1 was given a filament nobody chose")
    }
}

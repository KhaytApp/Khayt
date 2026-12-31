import Foundation
import Testing
@testable import KhaytCore

/// `NozzleSize` against the cases it shares with the desktop.
struct NozzleSizeTests {
    @Test("which nozzle size a profile may be chosen by: the shared cases")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/nozzle-size-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 20)
        func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
        func numbers(_ v: JSONValue?) -> [Double?] { if case .array(let a)? = v { return a.map { number($0) } }; return [] }
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), let q = SendRuleVectorTests.object(row["in"]) else {
                Issue.record("a case without its question"); continue
            }
            let want: NozzleSize = switch SendRuleVectorTests.text(row["stop"]) {
            case "unknown": .unknown
            case "disagree": .disagree(numbers(row["sizes"]).compactMap { $0 })
            default: .known(number(row["size"]) ?? -1)
            }
            let answer = NozzleSize.of(reported: numbers(q["reported"]), name: SendRuleVectorTests.text(q["name"]) ?? "", stored: number(q["stored"]),
                                       stated: q["stated"] == .bool(true))
            #expect(answer == want, "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }

    @Test("a printer of the book, and a slicer's profile for another nozzle")
    func machineAndProfile() {
        func machine(_ more: [String: JSONValue]) -> NozzleSize {
            .of(machine: ["printerModelName": .string("Snapmaker U1"), "nozzleDiameter": .number(0.4)].merging(more) { _, new in new })
        }
        #expect(machine([:]) == .unknown, "what picking the model filled in")
        #expect(machine(["nozzleSaidFor": .string("Snapmaker U1")]) == .known(0.4))
        #expect(machine(["nozzleSaidFor": .string("Prusa MK4S")]) == .unknown, "said for the model before")
        #expect(machine(["nozzleDiameter": .number(0.6)]) == .known(0.6))
        let list: JSONValue = .array([.string("0.4"), .string("0.4")])
        #expect(NozzleSize.known(0.6).against(profile: list) == [0.4, 0.6])
        #expect(NozzleSize.known(0.4).against(profile: list) == nil)
        #expect(NozzleSize.unknown.against(profile: list) == nil)
        #expect(NozzleSize.unknown.against(profile: .array([.string("0.4"), .string("0.6")])) == nil, "a machine with two sizes")
        #expect(NozzleSize.known(0.6).against(profile: .array([.string("0.4"), .string("0.6")])) == nil)
        #expect(NozzleSize.known(0.8).against(profile: .array([.string("0.4"), .string("0.6")])) == [0.4, 0.8])
        #expect(NozzleSize.known(0.25).against(profile: .array([.string("0.4"), .string("0.6")])) == [0.25, 0.4])
        #expect(NozzleSize.of(reported: [], name: "Ender 3, 0,6 nozzle", stored: nil) == .known(0.6), "a decimal comma")
        #expect(NozzleSize.of(reported: [], name: "Voron 2.4 nozzle kit", stored: nil) == .unknown, "no nozzle is that wide")
        #expect(NozzleSize.disagree([0.4, 0.8]).against(profile: nil) == [0.4, 0.8])
        #expect(NozzleSize.known(0.6).against(profile: nil) == nil)
    }

    @Test("whose settings a slicer would use")
    func ownSettings() {
        for args in ["--export-gcode --load /a/b.ini -o {output} {model}", "--load-settings \"m.json;p.json\" {model}",
                     "--printer-profile=\"Mine\" {model}", "slice -j def.json -l {model}", "--config x.ini {model}"] {
            #expect(SlicerOwnSettings.named(in: args), Comment(rawValue: args))
        }
        for args in ["", "--export-gcode -o {output} {model}", "--slice 0 --outputdir {outdir} {model}", "--loadless {model}",
                     "--load-filaments f.json {model}", "--center 100,100 {model}"] {
            #expect(!SlicerOwnSettings.named(in: args), Comment(rawValue: args))
        }
        func missing(_ family: String, _ entries: [String]?, project: Bool = false, own: Bool = false) -> Bool {
            SlicerOwnSettings.missing(family: family, args: "--export-gcode -o {output} {model}", own: own, entries: entries, projectHasSettings: project)
        }
        #expect(missing("prusa", nil))
        #expect(!missing("prusa", ["3D/3dmodel.model", "Metadata/Slic3r_PE.config"]))
        #expect(missing("prusa", ["Metadata/project_settings.config"], project: true), "PrusaSlicer passes over it")
        for name in ["PrusaSlicer", "Prusa_Slicer"] { #expect(!missing("prusa", ["Metadata/\(name).config"])) }
        #expect(missing("other", nil))
        #expect(missing("orca", nil))
        for family in ["orca", "prusa"] {
            #expect(missing(family, nil, own: true))
            #expect(!SlicerOwnSettings.unseen(family: family, args: "{model}", own: true))
        }
        #expect(!missing("other", nil, own: true), "a slicer Khayt doesn't know, on the shop's own arguments")
        #expect(SlicerOwnSettings.unseen(family: "other", args: "slice -l {model}", own: true))
        #expect(!SlicerOwnSettings.unseen(family: "other", args: "slice -j def.json -l {model}", own: true))
        #expect(!SlicerOwnSettings.unseen(family: "other", args: "", own: false))
        #expect(!missing("orca", ["Metadata/project_settings.config"], project: true))
    }
}

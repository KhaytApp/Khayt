import AppKit
import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A band swap on the layer of a stop the file came with: the shared converter
/// asks before it leaves the stop out (`stop_lost_ask`, `stops_unread_ask`),
/// and the Mac has to be able to answer. The file is the desktop's own test
/// file (`test/own-stops.test.js`).
@Suite("A conversion that would leave out one of the file's own stops")
@MainActor
struct BandSwapQuestionTests {

    /// The box is built and never shown.
    @Test("Leave this out? Return and Escape both cancel; only a click drops the stop")
    func cancelIsTheDefault() throws {
        let box = Shop.leaveOutStopsBox("40.2 mm", Words())
        box.layout()
        try #require(box.buttons.count == 2)
        #expect(box.buttons.map(\.keyEquivalent) == ["", "\r"])
        let escape = try #require(box.accessoryView as? NSButton)
        #expect(escape.keyEquivalent == "\u{1b}" && escape.target === box.buttons[1])
        #expect(!box.window.isVisible)
    }

    static let swap = 40.2
    static let band: [String: JSONValue] = ["targetId": .string("snapmaker-u1"), "bandSwap": .bool(true)]

    static func typed(_ z: Double) -> String {
        "<layer top_z=\"\(z)\" type=\"4\" extruder=\"1\" color=\"\" extra=\"M106 S0\" gcode=\"M106 S0\"/>"
    }
    static let pause = "<layer top_z=\"5\" type=\"1\" extruder=\"1\" color=\"\" extra=\"Magnet\" gcode=\"M601\"/>"

    /// Five colours stacked 10 mm each: one manual swap on four heads, at 40.2 mm.
    static func banded(at url: URL, own: String = "", profile: String? = nil, colours: Int = 5,
                       support: Bool = false) throws {
        var verts = "", tris = ""
        for (i, paint) in ["4", "8", "0C", "1C", "2C"].prefix(colours).enumerated() {
            let z = i * 10, b = i * 3
            verts += "<vertex x=\"0\" y=\"0\" z=\"\(z)\"/><vertex x=\"10\" y=\"0\" z=\"\(z)\"/><vertex x=\"0\" y=\"0\" z=\"\(z + 10)\"/>"
            tris += "<triangle v1=\"\(b)\" v2=\"\(b + 1)\" v3=\"\(b + 2)\" paint_color=\"\(paint)\"/>"
        }
        let names = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"].prefix(colours).map { "\"\($0)\"" }.joined(separator: ",")
        let own1 = support ? "\"enable_support\":\"1\",\"support_filament\":\"1\"," : ""
        var members: [ZipWrite.Member] = [
            .init("3D/3dmodel.model", Data("<?xml version=\"1.0\"?><model unit=\"millimeter\"><resources><object id=\"1\" type=\"model\"><mesh><vertices>\(verts)</vertices><triangles>\(tris)</triangles></mesh></object></resources><build><item objectid=\"1\"/></build></model>".utf8)),
            .init("Metadata/project_settings.config", Data("{\(own1)\"printer_model\":\"Snapmaker U1\",\"layer_height\":0.2,\"filament_colour\":[\(names)]}".utf8)),
        ]
        if !own.isEmpty {
            members.append(.init("Metadata/custom_gcode_per_layer.xml", Data("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id=\"1\"/>\n\(own)\n<mode value=\"MultiExtruder\"/>\n</plate>\n</custom_gcodes_per_layer>\n".utf8)))
        }
        if let profile { members.append(.init("Metadata/layer_heights_profile.txt", Data(profile.utf8))) }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try ZipWrite.archive(members).write(to: url)
    }

    static func stops(_ url: URL) throws -> [String] {
        let entry = try #require(try Zip.entries(of: url).first { $0.name == "Metadata/custom_gcode_per_layer.xml" })
        let text = String(decoding: try Zip.data(of: entry, in: url), as: UTF8.self)
        return Array(text.components(separatedBy: "<layer ")[1...])
    }

    private func bench(_ own: String, profile: String? = nil, colours: Int = 5, support: Bool = false) throws -> (dir: URL, source: URL, out: URL) {
        let dir = ConverterTests.temp()
        let source = dir.appending(path: "in.3mf")
        try Self.banded(at: source, own: own, profile: profile, colours: colours, support: support)
        return (dir, source, dir.appending(path: "out.3mf"))
    }

    @Test("yes: asked once, with the height, in the shop's language; the swap stays and the stop left out is named")
    func yes() async throws {
        let (dir, source, out) = try bench(Self.typed(Self.swap))
        defer { try? FileManager.default.removeItem(at: dir) }
        let engine = try ConverterTests.engine(), shop = Shop()
        await shop.words.load("de", engine: engine)
        var asked: [String] = []
        shop.askLeaveOutStops = { said, _ in asked.append(said); return true }
        try await shop.runConversion(source, into: out, options: Self.band, engine: engine, asks: true)
        #expect(asked == [shop.words.callIt("conv.stop_lost_ask", ["z": .string("40.2")])])
        #expect(asked.first?.contains("40.2") == true && asked.first?.contains("Schicht") == true)
        let stops = try Self.stops(out)
        #expect(stops.count == 1 && stops.first?.contains("type=\"1\"") == true, "the filament change is the one that must stay")
        #expect(shop.convertWarnings.contains { $0.text == shop.words.callIt("conv.stop_lost", ["z": .string("40.2")]) })
    }

    @Test("no: nothing is written, a file already there is not touched, and nothing is said")
    func no() async throws {
        let (dir, source, out) = try bench(Self.typed(Self.swap))
        defer { try? FileManager.default.removeItem(at: dir) }
        try Data("mine".utf8).write(to: out)
        let engine = try ConverterTests.engine(), shop = Shop()
        shop.askLeaveOutStops = { _, _ in false }
        await #expect(throws: CancellationError.self) {
            try await shop.runConversion(source, into: out, options: Self.band, engine: engine, asks: true)
        }
        #expect(try Data(contentsOf: out) == Data("mine".utf8))
        #expect(shop.convertWarnings.isEmpty && shop.convertProblem == nil)
    }

    @Test("nothing to swap, and layer heights nobody can read: asked too, and a yes leaves the file's stops out and says so")
    func unread() async throws {
        let (dir, source, out) = try bench(Self.pause, profile: "object_id=1|x\n", colours: 4)
        defer { try? FileManager.default.removeItem(at: dir) }
        let engine = try ConverterTests.engine(), shop = Shop()
        await shop.words.load("en", engine: engine)
        var asked: [String] = []
        shop.askLeaveOutStops = { said, _ in asked.append(said); return true }
        try await shop.runConversion(source, into: out, options: Self.band, engine: engine, asks: true)
        #expect(asked == [shop.words.callIt("conv.stops_unread_ask")])
        #expect(try Self.stops(out).isEmpty)
        #expect(shop.convertWarnings.contains { $0.text == shop.words.callIt("conv.stops_left_out") })
    }

    @Test("nothing would be lost, or another refusal: no question")
    func notAsked() async throws {
        let engine = try ConverterTests.engine(), shop = Shop()
        await shop.words.load("en", engine: engine)
        shop.askLeaveOutStops = { said, _ in Issue.record("asked: \(said)"); return true }
        let far = try bench(Self.pause)
        defer { try? FileManager.default.removeItem(at: far.dir) }
        try await shop.runConversion(far.source, into: far.out, options: Self.band, engine: engine, asks: true)
        #expect(try Self.stops(far.out).count == 2, "the file's own pause and the swap")

        // Whose heights they are can't be told: a refusal, in the shop's language.
        let unclear = try bench("", profile: "layer_heights_profile_format_version=3\nobject_id=1|0;0.2;50;0.2\n")
        defer { try? FileManager.default.removeItem(at: unclear.dir) }
        do {
            try await shop.runConversion(unclear.source, into: unclear.out, options: ["targetId": .string("snapmaker-u1")],
                                         engine: engine, asks: true)
            Issue.record("converted")
        } catch let refusal as Converter.Failure {
            #expect(!refusal.isQuestion)
            #expect(refusal.said(shop.words) == shop.words.callIt("conv.unclear_heights"))
            #expect(refusal.said(shop.words) != "conv.unclear_heights")
        }
        #expect(!FileManager.default.fileExists(atPath: unclear.out.path))
    }

    @Test("colour by height that this file can't have: not offered, the sheet says why, and a conversion asked for it is refused with the same words",
          arguments: ["band_own_filament", "band_heights_unread"])
    func saysWhy(code: String) async throws {
        let support = code == "band_own_filament"
        let (dir, source, out) = try bench("", profile: support ? nil : "object_id=1|x\n", support: support)
        defer { try? FileManager.default.removeItem(at: dir) }
        let engine = try ConverterTests.engine(), shop = Shop()
        await shop.words.load("ar", engine: engine)
        shop.askLeaveOutStops = { said, _ in Issue.record("asked: \(said)"); return true }
        let plans = try await Converter.preview(source, target: ["targetId": .string("snapmaker-u1")], bounds: nil, plans: true, engine: engine)
        #expect(plans.bandSwapEligible == false)
        #expect(plans.bandSwapBlocked == code)
        let why = shop.words.callIt("conv." + code)
        #expect(why != "conv." + code)
        #expect(ConvertSheet.bandBlocked(plans, words: shop.words) == why)
        do {
            try await shop.runConversion(source, into: out, options: Self.band, engine: engine, asks: true)
            Issue.record("converted")
        } catch let refusal as Converter.Failure {
            #expect(!refusal.isQuestion)
            #expect(refusal.said(shop.words) == why)
        }
        #expect(!FileManager.default.fileExists(atPath: out.path))
        // Said only where the option would have been: not for a printer that never has it.
        let other = try await Converter.preview(source, target: ["targetId": .string("bambu-x1c")], bounds: nil, plans: true, engine: engine)
        #expect(other.bandSwapBlocked == nil)
        #expect(ConvertSheet.bandBlocked(other, words: shop.words) == nil)
    }

    @Test("a file that can have it: offered, and no reason")
    func offered() async throws {
        let (dir, source, _) = try bench("")
        defer { try? FileManager.default.removeItem(at: dir) }
        let plans = try await Converter.preview(source, target: ["targetId": .string("snapmaker-u1")], bounds: nil, plans: true,
                                                engine: try ConverterTests.engine())
        #expect(plans.bandSwapEligible == true)
        #expect(plans.bandSwapBlocked == nil)
    }

    @Test("every code has its sentence in every language, with no key and no blank left in it")
    func everyLanguage() async throws {
        let engine = try ConverterTests.engine()
        for language in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"] {
            let words = Words()
            await words.load(language, engine: engine)
            for code in ["stop_lost_ask", "stops_unread_ask", "unclear_heights"] + Converter.Failure.bandReasons.sorted() {
                let said = Converter.Failure(code: code, error: "ENGLISH", vars: ["z": .string("40.2")]).said(words)
                #expect(said != "ENGLISH" && !said.hasPrefix("conv.") && !said.contains("{"), "\(language) \(code)")
            }
            for key in ["conv.swaps_uneven", "conv.swap_colour_off", "conv.stop_lost_title", "conv.stop_lost_go", "mac.cv_batch_alone"] { #expect(words.callIt(key) != key, "\(language) \(key)") }
        }
    }

    @Test("every reason the shared rule gives is one the Mac has words for")
    func noReasonMissed() throws {
        let repo = (0..<5).reduce(URL(filePath: #filePath)) { u, _ in u.deletingLastPathComponent() }
        let rule = try String(contentsOf: repo.appending(path: "lib/mf-convert.js"), encoding: .utf8)
        let found = Set(rule.matches(of: /'(band_[a-z_]+)'/).map { String($0.1) })
        #expect(found == Converter.Failure.bandReasons)
    }

    @Test("a batch names each file it left, up to five, then how many more")
    func batchSentence() {
        #expect(Shop.batchProblem([]) == nil)
        let said = Shop.batchProblem((1...7).map { ("F\($0)", "why \($0)") }) ?? ""
        #expect(said.split(separator: "\n").count == 6)
        #expect(said.contains("F1") && said.contains("why 5") && !said.contains("F6") && said.hasSuffix("+2"))
    }
}

/// The batch writes the library, so it runs in the suite that may hold a book.
extension LibraryEditPerfTests {

    @Test("several files at once: nobody is asked; the one that would lose a stop is left, with its own reason")
    func batchIsNotAsked() async throws {
        let drive = Self.tempDrive()
        defer { try? FileManager.default.removeItem(at: drive.deletingLastPathComponent()) }
        try BandSwapQuestionTests.banded(at: drive.appending(path: "asks.3mf"), own: BandSwapQuestionTests.typed(40.2))
        try BandSwapQuestionTests.banded(at: drive.appending(path: "fine.3mf"), own: BandSwapQuestionTests.pause)
        try await Self.withLinkedBook([drive]) { shop, _ in
            shop.linkedIsOnline = { _ in false }
            await shop.rescanLinkedFolders()
            let files = shop.files.sorted { ($0.externalPath ?? "") < ($1.externalPath ?? "") }
            try #require(files.count == 2)
            shop.askLeaveOutStops = { said, _ in Issue.record("asked: \(said)"); return true }
            let out = drive.deletingLastPathComponent().appending(path: "out")
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            var heard: [String: String?] = [:]
            let ok = await shop.convertBatch(files, targetId: "snapmaker-u1", colourMode: "band", into: out) { heard[$0] = $1 }
            #expect(ok == 1)
            let why = (heard[files[0].id] ?? nil) ?? ""
            #expect(why.contains("40.2") && why.hasSuffix(shop.words.callIt("mac.cv_batch_alone")), "\(why)")
            #expect(heard.keys.contains(files[1].id) && (heard[files[1].id] ?? nil) == nil)
            #expect(try FileManager.default.contentsOfDirectory(atPath: out.path).count == 1)
            #expect(shop.convertProblem?.contains(why) == true && shop.convertProblem?.contains(files[0].title) == true)
        }
    }
}

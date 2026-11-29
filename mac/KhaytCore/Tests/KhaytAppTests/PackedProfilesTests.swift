import Foundation
import Testing
@testable import KhaytApp

/// OrcaSlicer 2.5 keeps a printer's settings in packed `.opc` profiles that
/// Khayt cannot read yet; `lib/slicer-presets.js choosePresets` says so with
/// `code: 'packed-profiles'` (#2749). Slicing the bare model anyway would use
/// the slicer's defaults: G-code that looks fine, for the wrong printer. The
/// desktop stops there (main.js); so does the Mac, on Send and on a quote.
struct PackedProfilesTests {

    @Test("packed profiles stop the slice; other refusals still try the model as before")
    func stops() {
        #expect(SlicerRun.stops("packed-profiles"))
        #expect(!SlicerRun.stops(nil))
        #expect(!SlicerRun.stops("missing"))
        #expect(!SlicerRun.stops(""))
    }

    @Test("Send and the LAN quote check it BEFORE the slicer's arguments are built")
    @MainActor func checkedFirst() throws {
        for (file, after) in [("Shop+PrintPrep.swift", "if input.stops {"), ("LanServer.swift", "if input.stops { return nil }")] {
            let source = MenuCoverageTests.source(file)
            let stop = try #require(source.range(of: after), "\(file) does not stop on packed profiles")
            let argv = try #require(source.range(of: "engine.sliceArgv(template: slicer.args", range: stop.upperBound..<source.endIndex),
                                    "\(file): the stop must come before the slice")
            #expect(stop.upperBound <= argv.lowerBound)
        }
        // Said in the shop's language, not the lib's English.
        #expect(MenuCoverageTests.source("Shop+PrintPrep.swift").contains(#"words.callIt("slicer.packed_profiles")"#))
        // The refusal carries its code through to `stops`.
        #expect(MenuCoverageTests.source("SlicerRun.swift").contains("stops: Self.stops(choice.code)"))
    }
}

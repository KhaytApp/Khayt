import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A failed slice was English on every Mac (after-run item 17): Khayt's own
/// sentences now come from the shared catalogue (`slicer.*`), and the
/// slicer's own `[error]` line is kept as the slicer said it.
@MainActor
struct SlicerWordsTests {

    @Test("Khayt's own slicer sentences are said in the shop's language")
    func arabic() async throws {
        let engine = try KhaytEngine()
        let ar = Words(); await ar.load("ar", engine: engine)
        let en = Words(); await en.load("en", engine: engine)
        #expect(SlicerRun.Failure.noSlicer.said(en) == "No slicer is set up.")
        #expect(SlicerRun.Failure.noSlicer.said(ar) == "لم يُضبط أي برنامج تقطيع.")
        #expect(SlicerRun.Failure.tookTooLong("OrcaSlicer").said(ar).contains("OrcaSlicer"))
        // The slicer's own reason is kept verbatim after Khayt's own words.
        let nothing = SlicerRun.Failure.producedNothing("File Version 2.3 not supported").said(ar)
        #expect(nothing.hasPrefix("لم يُنتج برنامج التقطيع"))
        #expect(nothing.hasSuffix("File Version 2.3 not supported"))
        // `description` stays English: logs and tests read it.
        #expect(SlicerRun.Failure.noSlicer.description == "No slicer is set up.")

        // A crash: the lib names the key, the shop's words say it.
        let crash = try await engine.sliceFailure(stderr: "", stdout: "", code: 0, signal: "signal 11")
        #expect(crash.key == "slicer.crashed")
        let said = ar.callIt(try #require(crash.key), (crash.params ?? [:]).mapValues(JSONValue.string))
        #expect(said.hasPrefix("تعطّل برنامج التقطيع"))
        #expect(said.contains("signal 11"))
        // The slicer's own line: no key, the text as it was.
        let own = try await engine.sliceFailure(stderr: "", stdout: "[x][error] bad plate", code: 1)
        #expect(own.key == nil && own.text == "bad plate")
    }
}

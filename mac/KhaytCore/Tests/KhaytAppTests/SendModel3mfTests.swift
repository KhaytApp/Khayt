import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Turki's U1 test (Nov 29): a job's .3mf on Send to printer → Big U1 said
/// "This printer cannot run a .3mf file", with Send disabled and no slice
/// offered. A plain .3mf is a model to a Klipper printer, and the sheet slices
/// what the shared rule calls `not_sliced` (`lib/printer-upload.js`).
struct SendModel3mfTests {

    @Test("a plain .3mf to a Klipper printer is a model to slice; a sliced Bambu project is not")
    @MainActor func rule() async throws {
        let engine = OperatorLockTests.sharedEngine
        let mine = try await engine.printerUploadCheck(type: "moonraker",
                                                       fileName: "Projekt - Standard - Size S - V4 Snapmaker U1.3mf")
        #expect(mine.ok == false && mine.code == "not_sliced")
        let project = try await engine.printerUploadCheck(type: "moonraker", fileName: "plate.gcode.3mf")
        #expect(project.code == "wrong_kind" && project.kind == "3mf")
        let bambu = try await engine.printerUploadCheck(type: "bambu", fileName: "plate.3mf")
        #expect(bambu.ok == true)
    }

    @Test("the Send sheet offers to slice whatever the rule calls not_sliced")
    @MainActor func sheetSlices() {
        let sheet = MenuCoverageTests.source("SendToPrinterSheet.swift")
        #expect(sheet.contains(#"answer?.code == "not_sliced", type != "bambu", shop.defaultSlicer != nil"#))
        #expect(sheet.contains("slicesFirst = true"))
    }
}

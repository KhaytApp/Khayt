import XCTest
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/// "Printing on" (Mac #2745, Figma page 29 frame 5 and its iPhone
/// counterpart): a print started on the printer itself has no `machineId`, so
/// `print-finish-photo.jobFor` cannot find its job and the finish photo and
/// time-lapse are lost. A printing job's page lets the printer be chosen.
final class PrintingOnTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!
    private var writer: BookWriter!
    private var reader: BookReader!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "printing-on-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        writer = BookWriter(book: book)
        reader = BookReader(book: book)
        try book.replace(with: [
            "settings": .object([:]),
            "printLog": .array([
                // Started on the U1's own screen: printing, no printer in Khayt.
                .object(["id": .string("J-1"), "status": .string("printing"), "project": .string("Bracket"), "rev": .number(2)]),
                .object(["id": .string("J-2"), "status": .string("post"), "project": .string("Hinge"), "rev": .number(5)]),
            ]),
            "machines": .array([
                .object(["id": .string("u1"), "name": .string("Baby U1")]),
                .object(["id": .string("x1"), "name": .string("Bambu X1C"), "isOffline": .bool(true)]),
            ]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        L10n.setLanguage(.system)
        try? FileManager.default.removeItem(at: dir)
    }

    private func record(_ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    func testChoosingThePrinterSetsTheMachineAndNothingElse() async throws {
        let machines = try await reader.machines()
        let before = try record("J-1")
        try writer.assignMachine(orderId: "J-1", machineId: "u1", machines: machines, onlyWhilePrinting: true)

        let after = try record("J-1")
        XCTAssertEqual(after["machineId"], .string("u1"))
        XCTAssertEqual(after["machine"], .string("Baby U1"))
        XCTAssertEqual(after["status"], .string("printing"), "choosing a printer is not a move")
        XCTAssertNil(after["printRuns"], "nor a send: no print run is written")
        XCTAssertEqual(after["rev"], .number(3), "stamped, so it reaches the Mac")
        let changed = Set(after.keys).subtracting(["machineId", "machine", "rev", "updatedAt"])
        XCTAssertEqual(changed, Set(before.keys).subtracting(["rev"]), "no other field touched")
    }

    func testAJobThatStoppedPrintingIsLeftAloneAndSaysSo() async throws {
        let machines = try await reader.machines()
        let before = try record("J-2")
        XCTAssertThrowsError(try writer.assignMachine(orderId: "J-2", machineId: "u1", machines: machines,
                                                      onlyWhilePrinting: true)) { error in
            // Not a `Refusal`: that would fall through to the desktop's PATCH,
            // which does not look at the status and would write it anyway.
            XCTAssertTrue(error is BookWriter.NotPrinting)
            XCTAssertFalse(error is BookWriter.Refusal)
            XCTAssertEqual(error.localizedDescription, L10n.tr("order.detail.no_longer_printing"))
        }
        XCTAssertEqual(try record("J-2"), before)
        // Choosing nothing is not a printer either.
        XCTAssertThrowsError(try writer.setPrintingOn(orderId: "J-1", machineId: nil, machines: machines)) {
            XCTAssertTrue($0 is BookWriter.NotPrinting)
        }
        XCTAssertThrowsError(try writer.setPrintingOn(orderId: "J-1", machineId: "nope", machines: machines)) {
            XCTAssertEqual($0 as? BookWriter.Refusal, .noSuchMachine)
        }
        XCTAssertNil(try record("J-1")["machineId"])
    }

    func testTheWordsAreInAllNineLanguages() throws {
        let keys = ["order.detail.printing_on", "order.detail.choose_printer", "order.detail.printing_on_unknown",
                    "order.detail.printing_on_kept", "order.detail.no_longer_printing"]
        let bundle = Bundle(for: KhaytAPIClient.self)
        for lang in ["en", "ar", "de", "fr", "es", "pt-BR", "ja", "zh-Hans", "tr"] {
            let path = try XCTUnwrap(bundle.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: lang), lang)
            let table = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String], lang)
            for k in keys { XCTAssertFalse((table[k] ?? "").isEmpty, "\(k) in \(lang)") }
            XCTAssertTrue(table["order.detail.printing_on_kept"]!.contains("%@"), "the printer is named in \(lang)")
        }
    }

    // ── The looks, beside the frame ───────────────────────────────────

    private func content(machineId: String?, machine: String?) -> OrderDetailContent {
        let machines = [
            MachineInfo(id: "u1", name: "Baby U1", type: nil, status: nil, hasPrinterApi: true),
            MachineInfo(id: "x1", name: "Bambu X1C", type: nil, status: "offline", hasPrinterApi: true),
        ]
        let order = QueueOrder(id: "J-1", project: "Bracket", client: "Noura", status: "printing",
                               machine: machine, machineId: machineId, dueDate: nil, priority: nil, jobNumber: "S-1041")
        // No `onAssignMachine`: the same row without its `Menu`, which
        // `ImageRenderer` draws as a placeholder.
        return OrderDetailContent(order: order, isUpdating: false, machines: machines, onSetStatus: { _ in })
    }

    /// With `TEST_RUNNER_KHAYT_SHOTS=<dir>`, each look is written there as a PNG.
    @MainActor
    func testThePrintingOnLooksDraw() throws {
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        let looks: [(String, OrderDetailContent)] = [
            ("unknown", content(machineId: nil, machine: nil)),
            // Under service is not a printer Khayt can keep it with.
            ("out-of-service", content(machineId: "x1", machine: "Bambu X1C")),
            ("kept", content(machineId: "u1", machine: "Baby U1")),
        ]
        for lang in [AppLanguage.en, .ar] {
            L10n.setLanguage(lang)
            for dark in [false, true] {
                for (name, view) in looks {
                    let framed = view.padding(16).frame(width: 393).background(KhaytDesign.ground)
                        .environment(\.layoutDirection, lang == .ar ? .rightToLeft : .leftToRight)
                        .environment(\.colorScheme, dark ? .dark : .light)
                    let r = ImageRenderer(content: framed)
                    r.scale = 3
                    let image = try XCTUnwrap(r.uiImage, name)
                    XCTAssertGreaterThan(image.size.height, 100, "\(name) \(lang) drew")
                    if let out, let png = image.pngData() {
                        try png.write(to: out.appending(path: "printing-on-\(name)-\(lang.rawValue)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
        }
    }

    /// The page offers the picker only on a printing job; every other stage
    /// keeps the plain Printer row.
    func testOnlyAPrintingJobIsOfferedPrintingOn() throws {
        let src = try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "KhaytCompanion/Views/OrderDetailPage.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains("order.status == OrderStatus.printing.rawValue && printingOnOffered"))
        XCTAssertTrue(src.contains("onlyWhilePrinting: printingOn"), "the write re-checks the status")
    }
}

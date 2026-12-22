import XCTest
@testable import KhaytCompanion

/// A Send-to-printer file list relayed over Khayt Cloud is cut to fit the
/// cloud's 3 KB, and the Mac and the desktop say how many files they left
/// out (`filesLeftOut`, #3529 and #3533). The phone reads it and says so in
/// a quiet line under the list.
final class PrinterSendLeftOutTests: XCTestCase {

    private func answer(_ json: String) throws -> PrinterSend.FilesAnswer {
        try JSONDecoder().decode(PrinterSend.FilesAnswer.self, from: Data(json.utf8))
    }

    private let row = #"{"id":"f1","name":"a.gcode","kind":"gcode","slicedAt":null,"sendable":true}"#

    func testACutListSaysHowManyAreLeftOut() throws {
        L10n.setLanguage(.en)
        let a = try answer(#"{"ok":true,"files":[\#(row)],"filesLeftOut":37}"#)
        XCTAssertEqual(a.files?.count, 1)
        XCTAssertEqual(a.leftOut, 37)
        XCTAssertEqual(PrinterSend.leftOutNote(a), "Not shown: 37 more. Open Khayt on the shop's Wi-Fi to see every file.")
    }

    func testAWholeListHasNoLine() throws {
        let a = try answer(#"{"ok":true,"files":[\#(row)]}"#)
        XCTAssertEqual(a.leftOut, 0)
        XCTAssertNil(PrinterSend.leftOutNote(a))
        XCTAssertNil(PrinterSend.leftOutNote(try answer(#"{"ok":true,"files":[],"filesLeftOut":0}"#)))
        XCTAssertNil(PrinterSend.leftOutNote(nil))
        // A refusal never says files were left out.
        XCTAssertNil(PrinterSend.leftOutNote(try answer(#"{"ok":false,"reason":"no-job","filesLeftOut":4}"#)))
    }

    /// An odd number never makes the whole list unreadable, and never shows
    /// a fraction or a negative count.
    func testAnOddCountIsReadSafely() throws {
        XCTAssertEqual(try answer(#"{"ok":true,"files":[],"filesLeftOut":2.7}"#).leftOut, 2)
        XCTAssertEqual(try answer(#"{"ok":true,"files":[],"filesLeftOut":-3}"#).leftOut, 0)
        XCTAssertEqual(try answer(#"{"ok":true,"files":[],"filesLeftOut":0.5}"#).leftOut, 0)
        XCTAssertNotNil(PrinterSend.leftOutNote(try answer(#"{"ok":true,"files":[],"filesLeftOut":80}"#)))
    }

    func testEveryLanguageHasTheLineWithOneCount() throws {
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: "Localizable", ofType: "strings",
                                                      inDirectory: nil, forLocalization: lang), lang)
            let table = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String], lang)
            let value = try XCTUnwrap(table["send.file.left_out"], lang)
            XCTAssertEqual(value.components(separatedBy: "%@").count, 2, lang)
        }
    }
}

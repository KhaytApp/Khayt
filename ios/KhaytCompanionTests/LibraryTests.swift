import KhaytCore
import XCTest
@testable import KhaytCompanion

/// The phone's half of `GET /api/library` and `POST /api/library/{id}/estimate`:
/// reading the Mac's answer, and the sample shop's library, which follows the
/// same search rules so the screen is drawn the same way for both.
@MainActor
final class LibraryTests: XCTestCase {
    func testAPageReadsAndOneBadModelDoesNotSinkIt() throws {
        let json = #"""
        {"total":3,"offset":0,
         "folders":[{"path":"Kings/Large","count":12},{"nope":1}],
         "items":[
           {"id":"PF-1","name":"Lantern","folder":"Home","tags":["gift"],"ext":"3MF","favorite":true,"thumb":true,
            "estimable":true,"printTimeMins":318,"grams":154,"plates":[{"index":1,"name":"Body","grams":112},{"bad":true}]},
           {"name":"no id"},
           {"id":"PF-2","name":"  ","grams":0,"printTimeMins":null}
         ]}
        """#
        let page = try JSONDecoder().decode(LibraryPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.total, 3)
        XCTAssertEqual(page.folders, [LibraryFolder(path: "Kings/Large", name: "Large", count: 12)], "the name falls back to the last level")
        XCTAssertEqual(page.items.map(\.id), ["PF-1", "PF-2"])
        let lantern = page.items[0]
        XCTAssertEqual(lantern.ext, "3mf")
        XCTAssertEqual(lantern.plates.map(\.index), [1])
        XCTAssertTrue(lantern.favorite && lantern.thumb && lantern.estimable)
        let blank = page.items[1]
        XCTAssertEqual(blank.name, "PF-2", "an untitled model shows its id rather than nothing")
        XCTAssertNil(blank.grams, "a recorded 0 g is a slicer that measured nothing")
        XCTAssertFalse(blank.estimable, "unsaid means the Mac did not offer to measure it")
    }

    func testSearchNeedsEveryWordIgnoringCaseAndDiacritics() {
        let (folders, hits) = LibraryIndex(SampleLibrary.items).search(query: "abdulaziz RELIEF", folder: "")
        XCTAssertEqual(hits.map(\.id), ["PF-sample-king-1"])
        XCTAssertTrue(folders.isEmpty, "a search spans the whole library")
        XCTAssertEqual(Set(LibraryIndex(SampleLibrary.items).search(query: "gift", folder: "Parts").1.map(\.id)),
                       ["PF-sample-lantern", "PF-sample-dallah", "PF-sample-falcon"],
                       "tags and folder names both count, and the open folder does not narrow a search")
        XCTAssertTrue(LibraryIndex(SampleLibrary.items).search(query: "lantern zebra", folder: "").1.isEmpty)
        let accented = LibraryIndex(SampleLibrary.items).search(query: "SPÏRAL", folder: "").1
        XCTAssertEqual(accented.map(\.id), ["PF-sample-vase"])
    }

    func testAFolderListsItsOwnModelsAndCountsEverythingUnderASubFolder() {
        let (top, here) = LibraryIndex(SampleLibrary.items).search(query: "", folder: "")
        XCTAssertEqual(here.count, 7, "the models filed at the top are listed beside its folders")
        XCTAssertTrue(here.allSatisfy { $0.folder == nil })
        XCTAssertEqual(top.map(\.name), ["Gifts", "Home", "Parts", "Saudi Kings"])
        XCTAssertEqual(top.first { $0.path == "Home" }?.count, 2, "Home's own model and the one under Home/Lighting")

        let (sub, homeItems) = LibraryIndex(SampleLibrary.items).search(query: "", folder: "Home")
        XCTAssertEqual(homeItems.map(\.id), ["PF-sample-vase"], "only what is filed directly here")
        XCTAssertEqual(sub, [LibraryFolder(path: "Home/Lighting", name: "Lighting", count: 1)])
        XCTAssertTrue(LibraryIndex(SampleLibrary.items).search(query: "", folder: "Hom").0.isEmpty,
                      "a folder is a path, not a prefix")
    }

    func testFavouritesComeFirst() {
        let gifts = LibraryIndex(SampleLibrary.items).search(query: "", folder: "Gifts").1
        XCTAssertEqual(gifts.map(\.name), ["Dallah coffee pot", "Falcon hood"])
        XCTAssertTrue(gifts[0].favorite)
    }

    func testPagingSlicesTheSameOrder() {
        let all = SampleLibrary.page(query: "a", folder: "", limit: 50)
        let first = SampleLibrary.page(query: "a", folder: "", offset: 0, limit: 2)
        let rest = SampleLibrary.page(query: "a", folder: "", offset: 2, limit: 50)
        XCTAssertEqual(first.total, all.total)
        XCTAssertEqual((first.items + rest.items).map(\.id), all.items.map(\.id))
    }

    func testTheRowLineShowsRecordedFiguresOnly() throws {
        let lantern = try XCTUnwrap(SampleLibrary.items.first { $0.id == "PF-sample-lantern" })
        let line = try XCTUnwrap(LibraryItemPage.figures(lantern))
        XCTAssertTrue(line.contains("154"), line)
        XCTAssertTrue(line.contains("PLA Silk"), line)
        let falcon = try XCTUnwrap(SampleLibrary.items.first { $0.id == "PF-sample-falcon" })
        XCTAssertNil(LibraryItemPage.figures(falcon), "a material alone is not figures; the row shows the folder")
    }

    func testTheCalculatorStartsFromTheModel() {
        let calc = PhoneCalculator()
        calc.shelf.spools = [
            .init(costing: .init(id: "S-PETG", material: "PETG", cost: 25, spoolWeight: 1000, color: nil), label: "PETG", hex: nil),
            .init(costing: .init(id: "S-PLA", material: "PLA", cost: 20, spoolWeight: 1000, color: nil), label: "PLA", hex: nil),
        ]
        calc.apply(CalculatorSeed(grams: 154, hours: 5.3, qty: 3, material: "PLA Silk"))
        XCTAssertEqual(calc.lines[0].grams, "154")
        XCTAssertEqual(calc.hours, "5.3")
        XCTAssertEqual(calc.qty, 3)
        XCTAssertEqual(calc.lines[0].spoolId, "S-PLA", "PLA Silk is printed from a PLA spool")

        let other = PhoneCalculator()
        other.apply(CalculatorSeed(grams: nil, hours: nil, qty: 0, material: "Nylon"))
        XCTAssertEqual(other.lines[0].grams, "")
        XCTAssertEqual(other.qty, 1)
        XCTAssertNil(other.lines[0].spoolId)
    }

    /// A quote for five was saved as "Lantern" at the price of five.
    func testAQuoteForSeveralPiecesSaysHowMany() throws {
        let item = try JSONDecoder().decode(LibraryItem.self, from: Data(#"{"id":"PF-1","name":"Lantern"}"#.utf8))
        let five = try JSONDecoder().decode(KhaytAPIClient.ModelEstimate.self,
                                            from: Data(#"{"ok":true,"price":150,"currency":"SAR","qty":5}"#.utf8))
        let quote = LibraryItemPage.draft(item, qty: 5, answer: five)
        XCTAssertEqual(quote.project, "Lantern × 5")
        XCTAssertEqual(quote.price, "150.00")
        XCTAssertTrue(quote.isQuote)
        XCTAssertEqual(LibraryItemPage.draft(item, qty: 7, answer: five).project, "Lantern × 5",
                       "the count the price is for, not a newer one still being asked")
        XCTAssertEqual(LibraryItemPage.draft(item, qty: 1, answer: nil).project, "Lantern")

        XCTAssertEqual(NewOrderDraft.project("فانوس", pieces: 12), "فانوس × 12")
        let long = NewOrderDraft.project(String(repeating: "a", count: 300), pieces: 1000)
        XCTAssertTrue(long.hasSuffix(" × 1000"), "a long name is cut, never the count")
        XCTAssertEqual(InputLimits.clamp(long, max: InputLimits.maxMaterial), long)
    }

    func testTheCustomerGetsTheModelAndThePriceNotTheFigures() throws {
        let item = try JSONDecoder().decode(LibraryItem.self, from: Data(#"""
        {"id":"PF-1","name":"Lantern","grams":154,"printTimeMins":318,"plates":[{"index":2,"name":"Lid"},{"index":3}]}
        """#.utf8))
        func answer(_ json: String) throws -> KhaytAPIClient.ModelEstimate {
            try JSONDecoder().decode(KhaytAPIClient.ModelEstimate.self, from: Data(json.utf8))
        }
        let three = try answer(#"{"ok":true,"price":90,"currency":"SAR","qty":3,"grams":154,"hours":5.3,"exact":true}"#)
        let text = try XCTUnwrap(LibraryItemPage.shareText(item, plate: nil, qty: 3, answer: three))
        XCTAssertEqual(text.components(separatedBy: "\n"), [
            "Lantern",
            L10n.format("calc.share.price", Money.text(90, "SAR")),
            L10n.format("calc.share.each", 3, Money.text(30, "SAR")),
        ])
        XCTAssertFalse(text.contains("154"), "grams and hours stay with the shop")

        let one = try answer(#"{"ok":true,"price":12.5,"currency":"SAR","qty":1}"#)
        XCTAssertEqual(LibraryItemPage.shareText(item, plate: 2, qty: 1, answer: one)?.components(separatedBy: "\n").first,
                       "Lantern — Lid")
        XCTAssertEqual(LibraryItemPage.shareText(item, plate: 3, qty: 1, answer: one)?.components(separatedBy: "\n").first,
                       "Lantern — " + L10n.format("library.plate.n", 3))
        XCTAssertEqual(LibraryItemPage.shareText(item, plate: nil, qty: 1, answer: one)?.components(separatedBy: "\n").count, 2,
                       "one piece needs no each-line")

        XCTAssertNil(LibraryItemPage.shareText(item, plate: nil, qty: 1, answer: try answer(#"{"ok":false,"reason":"busy"}"#)))
        XCTAssertNil(LibraryItemPage.shareText(item, plate: nil, qty: 1, answer: try answer(#"{"ok":true,"price":0}"#)))
    }

    // MARK: - Colours and swaps (iPhone Figma 235:49 / 235:109 / 235:134)

    private func item(_ json: String) throws -> KhaytCompanion.LibraryItem {
        try JSONDecoder().decode(KhaytCompanion.LibraryItem.self, from: Data(json.utf8))
    }

    func testARowShowsThreeDotsThenHowManyMore() throws {
        let five = try item(##"{"id":"d","name":"Dragon","colors":[{"hex":"#1B1B1F"},{"hex":"#C8102E"},"#F2C200",{"hex":"#2E6DB4"},{"hex":"#FFFFFF"}]}"##)
        XCTAssertEqual(LibraryColours.dots(five), ["#1B1B1F", "#C8102E", "#F2C200"])
        XCTAssertEqual(LibraryColours.more(five), "+2")
        let three = try item(##"{"id":"t","name":"T","colors":["#111111","#222222","#333333"]}"##)
        XCTAssertNil(LibraryColours.more(three), "three fit: no +0")
        XCTAssertEqual(LibraryColours.dots(three).count, 3)
    }

    func testTheSwapNumberIsTheSlicersAndOnlyAboveZero() throws {
        L10n.setLanguage(.en)
        defer { L10n.setLanguage(.system) }
        let sliced = try item(##"{"id":"s","name":"S","colors":["#111111","#C8102E"],"swapCount":4,"swapsKnown":true}"##)
        XCTAssertEqual(sliced.swapCount, 4)
        XCTAssertTrue(sliced.swapsKnown)
        XCTAssertEqual(LibraryColours.colours(sliced), "Colours: 2. The filaments this print uses.")
        XCTAssertEqual(LibraryColours.swaps(sliced), "4 swaps")
        XCTAssertEqual(LibraryColours.swapsMeaning(sliced),
                       "Filament swaps: about 4. How many times the printer changes filament during this print, from the sliced file.")
        XCTAssertNil(LibraryColours.swapsUnknown(sliced))
        // Never sliced: a 0 is not a count, and it says swaps come with a slice.
        let raw = try item(##"{"id":"r","name":"R","colors":["#111111","#C8102E"],"swapCount":0,"swapsKnown":false}"##)
        XCTAssertNil(LibraryColours.swaps(raw))
        XCTAssertEqual(LibraryColours.swapsUnknown(raw), "Filament swaps are known once the file is sliced.")
        XCTAssertEqual(LibraryColours.spoken(raw),
                       "Colours: 2. The filaments this print uses. Filament swaps are known once the file is sliced.")
        // Sliced in one colour: known, nothing to say about swaps.
        let one = try item(##"{"id":"o","name":"O","colors":["#111111"],"swapCount":0,"swapsKnown":true}"##)
        XCTAssertNil(LibraryColours.swaps(one))
        XCTAssertNil(LibraryColours.swapsUnknown(one))
        // A slicer did not count a fraction or a negative.
        let junk = try item(##"{"id":"j","name":"J","colors":["#111111"],"swapCount":-2,"swapsKnown":"yes"}"##)
        XCTAssertNil(junk.swapCount)
        XCTAssertNil(junk.swapsKnownSaid)
    }

    /// An older Mac, or a record from before swapsKnown, sends neither field:
    /// the print time decides, as on the Mac and desktop cards.
    func testWithoutTheFieldsThePrintTimeDecides() throws {
        let slicedOld = try item(##"{"id":"a","name":"A","colors":["#111111","#C8102E"],"printTimeMins":96}"##)
        XCTAssertNil(slicedOld.swapsKnownSaid)
        XCTAssertTrue(slicedOld.swapsKnown)
        XCTAssertNil(LibraryColours.swaps(slicedOld), "no number it was not given")
        XCTAssertNil(LibraryColours.swapsUnknown(slicedOld))
        let rawOld = try item(##"{"id":"b","name":"B","colors":["#111111","#C8102E"],"printTimeMins":null}"##)
        XCTAssertFalse(rawOld.swapsKnown)
        XCTAssertNotNil(LibraryColours.swapsUnknown(rawOld))
    }

    /// The phone's own copy passes the record's swaps on, as the server does
    /// (`lib/lan-library.js` itemOf).
    func testThePhonesCopyKeepsTheRecordsSwaps() throws {
        let rec: JSONValue = .object(["id": .string("PF-x"), "name": .string("X"),
                                      "colors": .array([.object(["hex": .string("#111111")]), .object(["hex": .string("#C8102E")])]),
                                      "swapCount": .number(3), "swapsKnown": .bool(true)])
        let copy = try XCTUnwrap(LibraryCopy.item(rec))
        XCTAssertEqual(copy.swapCount, 3)
        XCTAssertEqual(copy.swapsKnownSaid, true)
        let bare: JSONValue = .object(["id": .string("PF-y"), "name": .string("Y"), "swapCount": .number(1.5)])
        let none = try XCTUnwrap(LibraryCopy.item(bare))
        XCTAssertNil(none.swapCount)
        XCTAssertNil(none.swapsKnownSaid)
    }

    func testTheColourWordsAreInEveryLanguageWithOneNumber() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("KhaytCompanion/Resources")
        let langs = ["en", "ar", "de", "fr", "es", "pt-BR", "tr", "ja", "zh-Hans"]
        for lang in langs {
            let url = root.appendingPathComponent("\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            XCTAssertFalse((table["library.colours"] ?? "").isEmpty, "\(lang): library.colours")
            XCTAssertFalse((table["library.swaps_unknown"] ?? "").isEmpty, "\(lang): library.swaps_unknown")
            for key in ["library.colours_tip", "library.swaps", "library.swaps_tip", "library.colours_more"] {
                let value = try XCTUnwrap(table[key], "\(lang): \(key)")
                XCTAssertEqual(value.components(separatedBy: "%d").count - 1, 1, "\(lang): \(key) takes one number")
            }
        }
    }
}

import XCTest
@testable import KhaytCompanion

/// The library's list on the phone: the place is kept on coming back, and
/// pages of two different answers are never joined.
final class LibraryPagesTests: XCTestCase {
    private func page(_ ids: ClosedRange<Int>, copy: Bool = false, sort: LibrarySort? = .newest, deep: Bool = true) throws -> LibraryPage {
        let items = try ids.map { try JSONDecoder().decode(LibraryItem.self, from: Data(#"{"id":"PF-\#($0)","name":"M\#($0)"}"#.utf8)) }
        var p = LibraryPage(total: 500, offset: ids.lowerBound, folders: [], items: items, sort: sort, deep: deep)
        p.fromCopy = copy
        return p
    }

    private func opened() throws -> LibraryPages {
        var list = LibraryPages()
        let round = list.begin()
        XCTAssertTrue(list.take(try page(0...49), key: "a", round: round))
        return list
    }

    func testComingBackKeepsThePlaceOnlyOnceLaterPagesAreIn() throws {
        XCTAssertFalse(LibraryPages().keeps("a"))
        var list = try opened()
        XCTAssertFalse(list.keeps("a"), "one page is asked again, for what was added meanwhile")
        XCTAssertEqual(list.join(try page(50...99), key: "a", round: list.asking), .added)
        XCTAssertTrue(list.keeps("a"))
        XCTAssertFalse(list.keeps("b"), "another search, order or filter")
        let refresh = list.begin()
        XCTAssertTrue(list.take(try page(0...49), key: "a", round: refresh))
        XCTAssertEqual(list.items.count, 50, "a refresh starts again")
    }

    func testAModelThatMovedAPageDownIsListedOnce() throws {
        var list = try opened()
        XCTAssertEqual(list.join(try page(49...98), key: "a", round: list.asking), .added)
        XCTAssertEqual(list.items.map(\.id), (0...98).map { "PF-\($0)" })
    }

    func testAPageFromAnotherSourceOrOrderStartsTheListAgain() throws {
        for other in [try page(50...99, copy: true), try page(50...99, sort: .name), try page(50...99, sort: nil), try page(50...99, deep: false)] {
            var list = try opened()
            XCTAssertEqual(list.join(other, key: "a", round: list.asking), .startAgain)
            XCTAssertEqual(list.items.count, 50, "nothing of it is shown")
        }
    }

    /// Pulled to refresh while a later page is on its way, in either order.
    func testALaterPageOfAnOlderListIsDropped() throws {
        var list = try opened()
        let late = list.asking
        let refresh = list.begin()
        XCTAssertEqual(list.join(try page(50...99), key: "a", round: late), .dropped)
        XCTAssertTrue(list.take(try page(0...49), key: "a", round: refresh))
        XCTAssertEqual(list.join(try page(50...99), key: "a", round: late), .dropped)
        XCTAssertEqual(list.join(try page(50...99), key: "a", round: refresh), .dropped, "asked before the new list was in")
        XCTAssertEqual(list.join(try page(50...99), key: "b", round: list.asking), .dropped, "the search changed")
        XCTAssertEqual(list.items.count, 50)
    }

    func testTheLastQuestionWinsWhicheverAnswerComesLast() throws {
        var list = LibraryPages()
        let old = list.begin(), new = list.begin()
        XCTAssertTrue(list.take(try page(0...9), key: "b", round: new))
        XCTAssertFalse(list.take(try page(0...49), key: "a", round: old))
        XCTAssertFalse(list.fail(round: old), "an old refusal hides nothing")
        XCTAssertEqual(list.items.count, 10)
        let next = list.begin()
        XCTAssertTrue(list.fail(round: next))
        XCTAssertNil(list.first)
    }
}

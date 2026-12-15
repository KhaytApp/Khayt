import AppKit
import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The exchange-rate rows' "1 XXX =" column (Figma 467:223, Turki, Dec 15):
/// one width, so every rate box starts at one x. A fixed column cuts a label
/// wider than it, so every code the shop can choose is measured against it at
/// the caption role, the font the row draws it in.
@MainActor
struct ExchangeRateColumnTests {

    @Test("every currency's \"1 XXX =\" fits the column at the caption role")
    func everyCodeFits() async {
        let shop = Shop()
        await shop.load(.sample)
        let codes = Set(shop.currencies.keys)
        #expect(codes.count > 10, "the sample knows \(codes.count) currencies")
        let font = NSFont.systemFont(ofSize: TypeRole.caption.size, weight: .regular)
        var over: [String] = []
        for code in codes.sorted() {
            let label = ExchangeRatesSection.codeLabel(code)
            let width = (label as NSString).size(withAttributes: [.font: font]).width
            if width > ExchangeRatesSection.codeColumn { over.append("\(label) \(Int(width.rounded(.up))) pt") }
        }
        #expect(over.isEmpty, "wider than the \(Int(ExchangeRatesSection.codeColumn)) pt column: \(over)")
    }

    @Test("the column is fixed and aligned to the box, in the row the section draws")
    func columnIsFixed() throws {
        let src = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources/KhaytApp/MoneySettingsSections.swift")
        let text = try String(contentsOf: src, encoding: .utf8)
        #expect(text.contains(".frame(width: Self.codeColumn, alignment: .trailing)"))
        // The row stays left to right in Arabic too, so trailing is the box's side.
        #expect(text.contains(".environment(\\.layoutDirection, .leftToRight)"))
    }

    @Test("a folder around the library's is told to link one inside it; one in it, that it is indexed")
    func linkedRefusalSentences() {
        let words = Words()
        #expect(Shop.vaultRefusalText(.inside, words: words) == words.callIt("mac.linked_not_vault"))
        #expect(Shop.vaultRefusalText(.holds, words: words) == words.callIt("mac.linked_holds_library"))
        #expect(words.callIt("mac.linked_holds_library").hasPrefix("That folder holds"))
    }
}

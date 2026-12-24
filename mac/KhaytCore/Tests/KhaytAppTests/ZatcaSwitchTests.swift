import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// An older book without the ZATCA switch: said at load and written once.
extension LibraryEditPerfTests {
    @Test("a book without the ZATCA switch gets it at its first load, and only a book that charges VAT")
    @MainActor func zatcaSwitchWrittenOnce() async throws {
        for (vat, wanted) in [(true, JSONValue?.some(.bool(true))), (false, nil)] {
            var root = PerfBook.synthesize(models: 1)
            var settings = Shop.settings(root)
            settings["enableZatca"] = nil
            settings["tax"] = nil
            settings["enableVat"] = .bool(vat)
            settings["vatRate"] = .number(15)
            root["settings"] = .object(settings)
            try await withPerfBook(root) { shop, url in
                #expect(shop.settingsDict["enableZatca"] == wanted, "what the screens read")
                try await shop.writeZatcaSwitch(#require(shop.source.build))
                let onDisk = Shop.settings(await Shop.readBookOffMain(url))
                #expect(onDisk["enableZatca"] == wanted, "what a write and a phone read")
                #expect(onDisk[ZatcaPaper.assumed] == wanted)
            }
        }
    }
}

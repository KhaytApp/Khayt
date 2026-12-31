import Foundation
import Testing
@testable import KhaytCore

/// A job waiting for a price, edited on a computer still on 4.0.0-beta.49,
/// which does not know `priceToSet`.
///
/// The records are what beta.49's own `lib/order-edit.js` (252d39693) made of
/// one such job when each edit was run through it: it keeps the mark it does
/// not know, every time. What matters here is what this version then says.
struct PriceToSetAfterAnOldVersionTests {

    static func job(_ over: String) throws -> JSONValue {
        let base = #"{"id":"J1","status":"pending","project":"Lamp","rev":2,"priceToSet":true,"#
        return try JSONDecoder().decode(JSONValue.self, from: Data((base + over + "}").utf8))
    }

    @Test("a note, or a 0 beta.49 could not tell from the old 0: the price is still asked for")
    func stillAsked() throws {
        let note = try Self.job(#""notes":"x","price":0,"parts":[{"id":"p1","name":"Shade","qty":1,"uncosted":true}]"#)
        #expect(PartFigures.priceNeeded(note) == ["Shade"])
    }

    @Test("a price typed there is a price here")
    func typed() throws {
        let priced = try Self.job(#""price":500,"priceSource":"override","parts":[{"id":"p1","name":"Shade","qty":1,"uncosted":true}]"#)
        #expect(PartFigures.priceNeeded(priced) == nil)
    }

    /// beta.49 worked 40 out from the parts, wrote both in one line of the edit history, and left the
    /// mark on. Somebody saw that price when they saved the parts: it isn't asked for again.
    @Test("a price beta.49 worked out from the parts is a price here")
    func workedOut() throws {
        let parts = try Self.job(#""price":40,"parts":[{"id":"p1","name":"Shade","qty":1,"printTime":2,"printWeight":50,"baseCost":40}],"editHistory":[{"id":"e1","fields":{"parts":{"from":"Shade ×1","to":"Shade ×1"},"price":{"from":0,"to":40}}}]"#)
        #expect(PartFigures.priceNeeded(parts) == nil)
    }
}

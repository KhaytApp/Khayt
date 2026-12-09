import Foundation

/// What a converted model keeps of the model it was converted from
/// (`lib/conversion-carry.js`, shared with the desktop).
extension KhaytEngine {

    public struct ConversionCarry: Codable, Sendable, Equatable {
        /// The converted record with the original's model details filled in.
        public let record: JSONValue
        /// The fields that were filled, in the module's order.
        public let carried: [String]
    }

    /// `carryOver(original, converted, { retargeted })`. Both are raw
    /// `printFiles` records; the converted one's own values win, tags are
    /// merged. `retargeted`: converted for another printer, so the tested
    /// notes (about the old slice) stay behind.
    public func conversionCarry(original: JSONValue, converted: JSONValue,
                                retargeted: Bool) throws -> ConversionCarry {
        try runtime.call2("globalThis.KhaytConversionCarry.carryOver(ARG0, ARG1, ARG2)",
                          [original, converted, .object(["retargeted": .bool(retargeted)])],
                          as: ConversionCarry.self)
    }

    /// Every field the carry may write (`CARRIED`).
    public func conversionCarriedFields() throws -> [String] {
        try runtime.call2("globalThis.KhaytConversionCarry.CARRIED", [], as: [String].self)
    }
}

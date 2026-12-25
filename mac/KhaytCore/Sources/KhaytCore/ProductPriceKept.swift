import Foundation

/// May a product's typed price still be the whole job's? (`lib/product-price.js` `stillProducts`.)
/// Only while the job holds exactly what the product put there: a part added by hand, one taken out
/// or another quantity ends it, and the calculated price takes over. A product at 50 made ten times
/// stayed at 50.
public enum ProductPriceKept {
    public struct Piece: Equatable, Sendable {
        public let id: String?
        public let qty: Double?
        public init(id: String?, qty: Double?) { self.id = id; self.qty = qty }
        var pieces: Double {
            let n = (qty ?? 1).rounded(.down)
            return n >= 1 ? n : 1
        }
    }

    public static func stillProducts(taken: [Piece], parts: [Piece]) -> Bool {
        guard !taken.isEmpty, taken.count == parts.count else { return false }
        return taken.allSatisfy { was in
            let hit = parts.filter { $0.id != nil && $0.id == was.id }
            return hit.count == 1 && hit[0].pieces == was.pieces
        }
    }
}

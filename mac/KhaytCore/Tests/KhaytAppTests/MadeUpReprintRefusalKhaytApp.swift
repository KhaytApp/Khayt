@testable import KhaytCore

extension KhaytEngine {
    /// The refusal the shared `lib/reprint.js` is getting, made up on this engine alone: a
    /// billable reprint without a typed price is refused for the part "Hook".
    func madeUpReprintRefusal() throws -> Bool {
        try runtime.call2("""
            (function () {
              var real = KhaytReprint.create;
              KhaytReprint.refusal = function (made, cost, price) {
                return cost === 'shop' || typeof price === 'number' ? null : { reason: 'parts_uncosted', parts: ['Hook'] };
              };
              KhaytReprint.create = function (id, log, ctx) {
                var refused = KhaytReprint.refusal(null, ctx.cost, ctx.price);
                return refused ? { refused: refused } : real(id, log, ctx);
              };
              return true;
            })()
            """, [], as: Bool.self)
    }
}

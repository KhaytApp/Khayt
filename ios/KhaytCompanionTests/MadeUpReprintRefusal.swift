@testable import KhaytCore

extension KhaytEngine {
    /// The refusal the shared `lib/reprint.js` is getting, made up here: a
    /// billable reprint without a typed price is refused for the part "Hook".
    /// KhaytCoreTests has the same one. The app has ONE engine, so a test that
    /// turns it on turns it off again.
    func madeUpReprintRefusal(_ on: Bool) throws {
        _ = try runtime.call2("""
            (function (on) {
              var R = KhaytReprint, real = globalThis.madeUpReal;
              if (!on) {
                if (real) { R.create = real.create; R.refusal = real.refusal; delete globalThis.madeUpReal; }
                return true;
              }
              if (!real) real = globalThis.madeUpReal = { create: R.create, refusal: R.refusal };
              R.refusal = function (made, cost, price) {
                return cost === 'shop' || typeof price === 'number' ? null : { reason: 'parts_uncosted', parts: ['Hook'] };
              };
              R.create = function (id, log, ctx) {
                var refused = R.refusal(null, ctx.cost, ctx.price);
                return refused ? { refused: refused } : real.create(id, log, ctx);
              };
              return true;
            })(ARG0)
            """, [.bool(on)], as: Bool.self)
    }
}

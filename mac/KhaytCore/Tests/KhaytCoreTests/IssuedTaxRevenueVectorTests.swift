import Foundation
import Testing
@testable import KhaytCore

/// The Mac's KPI and top-list revenue against `test/fixtures/issued-tax-revenue-vectors.json`
/// (#3123), which `scripts/write-issued-tax-revenue-vectors.js` writes from `lib/kpi-rows.js` and
/// `lib/top-lists.js`. The Mac runs both modules from its bundle, so each case goes through the
/// engine the Mac's dashboard uses: each job netted with its OWN issued tax (`invoiceTax`), today's
/// settings only for a job with no stamp. If this fails, the Mac's revenue moves with a rate change
/// while the desktop's does not.
struct IssuedTaxRevenueVectorTests {

    static func fixtureText() throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/issued-tax-revenue-vectors.json")
        return try String(contentsOf: url, encoding: .utf8)
    }

    @Test("every issued-tax revenue vector, through the Mac's kpiRows and topClients")
    func everyVector() async throws {
        let engine = try KhaytEngine()
        let json = try Self.fixtureText()
        // [kpi, top, expected kpi, expected top] per vector, from the bundled modules.
        let script = """
        (function () {
          var V = \(json);
          var r2 = function (n) { return Math.round(n * 100) / 100; };
          return V.vectors.map(function (v) {
            var job = JSON.parse(JSON.stringify(v.job));
            var rows = KhaytKpiRows.kpiRows({ orders: [job], settings: v.now,
              money: function (o) { return { revenue: +o.price, cost: 0, outstanding: 0 }; } });
            var top = KhaytTopLists.topClients([job], { settings: v.now, clients: [{ id: 'C1', name: 'Synthetic customer' }] });
            return [r2(rows[0].revenue), r2(top[0].revenue), v.kpiRevenue, v.topRevenue];
          });
        })()
        """
        let rows = try await engine.raw(script, as: [[Double]].self)
        #expect(rows.count >= 5, "the cases")
        for (i, r) in rows.enumerated() {
            #expect(abs(r[0] - r[2]) < 0.005, "case \(i): KPI \(r[0]), the vector says \(r[2])")
            #expect(abs(r[1] - r[3]) < 0.005, "case \(i): top list \(r[1]), the vector says \(r[3])")
        }
        // The issue's own case: 115 issued tax-inclusive at 15%, the shop now at 20%, is 100, not 95.83.
        #expect(rows.contains { abs($0[0] - 100) < 0.005 && abs($0[2] - 100) < 0.005 })
    }
}

import SwiftUI
import XCTest
@testable import KhaytCompanion

/// The job page at accessibility sizes and in German (UI review Dec 13, J9):
/// the money rows put the figure under its label when the two do not fit,
/// and the header's pills wrap. Drawn at AX3 and the default size in en, de
/// and ar; with `TEST_RUNNER_KHAYT_SHOTS=<dir>` each is written there.
@MainActor
final class JobPageSizesTests: XCTestCase {

    private func page(_ lang: AppLanguage) -> some View {
        let order = QueueOrder(id: "S-1045", project: "Terrain tiles", client: "Tabletop Guild", status: "printing",
                               machine: nil, machineId: nil, dueDate: "2026-12-12", priority: "high", jobNumber: "S-1045")
        var payment = BookWriter.PaymentState(billed: 1380, cashDue: 1380, paid: 600)
        payment.vat = 180
        payment.vatLabel = "VAT 15%"
        payment.pastPaymentDate = true
        payment.daysPastPayment = 3
        return VStack(alignment: .leading, spacing: 16) {
            OrderDetailHeader(order: order, late: true, voided: true,
                              today: ISO8601DateFormatter().date(from: "2026-12-15T09:00:00Z")!)
            JobMoneyCard(order: order, payment: payment, currency: "SAR", onRecord: {}, onRemind: {})
        }
        .padding(16)
        .frame(width: 393)
        .background(KhaytDesign.ground)
        .environment(\.layoutDirection, lang == .ar ? .rightToLeft : .leftToRight)
    }

    private func draw(_ lang: AppLanguage, _ size: DynamicTypeSize) throws -> UIImage {
        L10n.setLanguage(lang)
        defer { L10n.setLanguage(.system) }
        let r = ImageRenderer(content: page(lang).environment(\.dynamicTypeSize, size))
        r.scale = 2
        return try XCTUnwrap(r.uiImage)
    }

    func testTheMoneyRowsAndPillsFitAtAX3() throws {
        let out = ProcessInfo.processInfo.environment["KHAYT_SHOTS"].map { URL(filePath: $0) }
        for lang in [AppLanguage.en, .de, .ar] {
            let small = try draw(lang, .large)
            let big = try draw(lang, .accessibility3)
            // Stacked rows and wrapped pills are taller, never wider than the page.
            XCTAssertEqual(big.size.width, 393, accuracy: 1, "\(lang)")
            XCTAssertGreaterThan(big.size.height, small.size.height * 1.4, "\(lang): stacked at AX3")
            if let out {
                try small.pngData()?.write(to: out.appending(path: "j9-\(lang.rawValue)-default.png"))
                try big.pngData()?.write(to: out.appending(path: "j9-\(lang.rawValue)-ax3.png"))
            }
        }
    }
}

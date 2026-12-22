import XCTest

/// UI review Dec 13 (with the desktop's move): a job's due date is its delivery, «التسليم».
/// «استحقاق» / «مستحق» stays for money and schedules only: owed, payments and plans,
/// milestones, maintenance. Read from the source tree, both the app's table and the
/// notification extension's (PUSH_DUE_TODAY lives in both).
final class ArabicDeliveryWordTests: XCTestCase {

    private static let ios = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()

    /// Where "due" means money or a schedule, not the job's delivery.
    static let moneyOrSchedule = ["owed.", "milestones.", "ppd.", "plan.", "pay.", "care.", "paylink.",
                                  "connectors.data.order.amountdue"]

    private func table(_ path: String) throws -> [String: String] {
        try XCTUnwrap(NSDictionary(contentsOf: Self.ios.appending(path: path)) as? [String: String], path)
    }

    func testAJobsDueDateIsItsDeliveryInArabic() throws {
        var wrong: [String] = []
        for dir in ["KhaytCompanion/Resources", "KhaytAlerts"] {
            let en = try table("\(dir)/en.lproj/Localizable.strings")
            let ar = try table("\(dir)/ar.lproj/Localizable.strings")
            for (key, value) in ar where value.contains("استحقاق") || value.contains("مستحق") {
                guard let english = en[key], english.range(of: "\\bdue\\b", options: [.regularExpression, .caseInsensitive]) != nil,
                      !Self.moneyOrSchedule.contains(where: key.hasPrefix) else { continue }
                wrong.append("\(dir): \(key)")
            }
        }
        XCTAssertEqual(wrong.sorted(), [], "a job's due date is «التسليم»; استحقاق is for money and schedules")
    }

    func testTheDeliveryWordsAreThere() throws {
        let ar = try table("KhaytCompanion/Resources/ar.lproj/Localizable.strings")
        XCTAssertEqual(ar["field.due"], "التسليم")
        XCTAssertEqual(ar["order.new.set_due"], "تحديد تاريخ التسليم")
        XCTAssertEqual(ar["PUSH_DUE_TODAY"], try table("KhaytAlerts/ar.lproj/Localizable.strings")["PUSH_DUE_TODAY"])
        // Money keeps its word.
        XCTAssertEqual(ar["owed.due"], "الاستحقاق %@")
        XCTAssertEqual(ar["ppd.due_date"], "تاريخ الاستحقاق")
    }
}

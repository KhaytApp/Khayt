import XCTest
import SwiftUI
@testable import KhaytCompanion

/// The job page's next-step bar keeps "More" on one line at every text size.
///
/// At the accessibility sizes the step's button takes the rest of the row and
/// had layout priority, so "More" was pressed into one letter a line, in
/// English and Arabic alike (found shooting J11, Dec 16). Measured hosted at
/// an iPhone's width: More is never narrower than it is at the default size,
/// where it sits on one line.
@MainActor
final class NextBarMoreTests: XCTestCase {
    private var window: UIWindow?

    override func tearDown() {
        window?.isHidden = true
        window = nil
    }

    private func moreWidth(_ size: DynamicTypeSize, verb: String?, language: String) async throws -> CGFloat {
        var width: CGFloat = 0
        let bar = JobNextBar(verb: verb, stageDone: false, isUpdating: false, canWrite: true,
                             onPrimary: {}, onMoreWidth: { width = $0 }) { Button("x") {} }
            .dynamicTypeSize(size)
            .environment(\.layoutDirection, language == "ar" ? .rightToLeft : .leftToRight)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let w = UIWindow(windowScene: scene)
        w.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        w.rootViewController = UIHostingController(rootView: VStack { Spacer(); bar })
        w.makeKeyAndVisible()
        window = w
        for _ in 0..<40 where width == 0 { try await Task.sleep(for: .milliseconds(50)) }
        w.isHidden = true
        window = nil
        return width
    }

    func testMoreKeepsItsLineAtEverySize() async throws {
        for verb in ["Mark printed", "Send to quality check", nil] as [String?] {
            let normal = try await moreWidth(.large, verb: verb, language: "en")
            XCTAssertGreaterThan(normal, 44, "More was not laid out")
            for size in [DynamicTypeSize.accessibility1, .accessibility3, .accessibility5] {
                let big = try await moreWidth(size, verb: verb, language: "en")
                XCTAssertGreaterThanOrEqual(big, normal, "More squeezed at \(size) beside \(verb ?? "no step"): \(big) < \(normal)")
            }
        }
    }

    func testTheSameRightToLeft() async throws {
        let normal = try await moreWidth(.large, verb: "تمت الطباعة", language: "ar")
        let big = try await moreWidth(.accessibility3, verb: "تمت الطباعة", language: "ar")
        XCTAssertGreaterThanOrEqual(big, normal)
    }
}

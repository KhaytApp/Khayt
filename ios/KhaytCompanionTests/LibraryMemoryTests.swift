import SwiftUI
import XCTest
@testable import KhaytCompanion

/// The library's pictures while someone scrolls to the end of a large one.
/// One picture is 320 × 320 at most, 0.4 MB drawn: a grid that kept them all
/// would hold 2 GB at 5,000 models.
@MainActor
final class LibraryMemoryTests: XCTestCase {
    private var dir: URL!

    override func setUp() {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("memory-\(UUID().uuidString)")
        ThumbMac.reset()
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: dir)
        ThumbMac.reset()
    }

    /// 1,500 models: 614 MB if every picture stayed. (5,000 by hand, for the figure.)
    func testScrollingThroughALargeLibraryDoesNotKeepEveryPicture() async throws {
        let count = 1_500
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.isPaired, s.isSampleShop)
        defer { s.host = saved.0; s.port = saved.1; s.isPaired = saved.2; s.isSampleShop = saved.3 }
        s.host = "khayt-thumbs.invalid"; s.port = 3219; s.isPaired = true; s.isSampleShop = false
        ThumbMac.library = (0..<count).map { "PF-\($0)" }
        ThumbMac.withPicture = Set(ThumbMac.library)
        ThumbMac.image = Self.picture(320)
        let api = KhaytAPIClient(settings: s, protocols: [ThumbMac.self], withBook: false)
        api.thumbShelf = LibraryThumbs(directory: dir)
        let json = "[" + ThumbMac.library.map { #"{"id":"\#($0)","name":"Model \#($0)","thumb":true}"# }.joined(separator: ",") + "]"
        let items = try JSONDecoder().decode([LibraryItem].self, from: Data(json.utf8))
        XCTAssertEqual(items.count, count)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 800)
        // The page's own shape: the grid inside a lazy column.
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ScrollView { LazyVStack { LibraryGrid(items: items) } }
        }.environmentObject(api))
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        try await Task.sleep(for: .seconds(1))
        let scroll = try XCTUnwrap(Self.scrollView(in: window))

        let before = Self.footprint()
        var most = before
        var steps = 0
        while steps < 2_000 {
            await picturesSettle()
            most = max(most, Self.footprint())
            let end = scroll.contentSize.height - scroll.bounds.height
            guard scroll.contentOffset.y < end - 1 else { break }
            scroll.setContentOffset(CGPoint(x: 0, y: min(end, scroll.contentOffset.y + 600)), animated: false)
            steps += 1
        }
        let seen = Set(ThumbMac.picturesAsked).count
        let grew = Double(most) - Double(before)
        print("LIBRARY MEMORY: \(seen) of \(count) pictures, \(steps) steps, \(Int(Double(before) / 1e6)) MB before, \(Int(Double(most) / 1e6)) MB at most, \(Int(Double(Self.footprint()) / 1e6)) MB at the end")
        // Without this a page that never scrolled would pass.
        XCTAssertGreaterThan(seen, count * 9 / 10, "the end was reached, and the pictures on the way were drawn")
        XCTAssertLessThan(grew, 250_000_000, "scrolling keeps the pictures it has passed")
    }

    /// Until no picture has been asked for in a tenth of a second.
    private func picturesSettle() async {
        var last = -1, turns = 0
        while turns < 30, last != ThumbMac.picturesAsked.count || turns < 2 {
            last = ThumbMac.picturesAsked.count
            turns += 1
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func picture(_ side: Int) -> Data {
        let f = UIGraphicsImageRendererFormat(); f.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: f).pngData { ctx in
            for i in 0..<16 {
                UIColor(hue: Double(i) / 16, saturation: 0.7, brightness: 0.8, alpha: 1).setFill()
                ctx.fill(CGRect(x: i * side / 16, y: 0, width: side / 16, height: side))
            }
        }
    }

    private static func scrollView(in view: UIView) -> UIScrollView? {
        if let v = view as? UIScrollView { return v }
        for v in view.subviews { if let found = scrollView(in: v) { return found } }
        return nil
    }

    /// What iOS counts against the app.
    private static func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var n = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let r = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &n) }
        }
        return r == KERN_SUCCESS ? info.phys_footprint : 0
    }
}

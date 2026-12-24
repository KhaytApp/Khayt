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

    /// The two thirds of the way after the first may add this much, however
    /// long the library is. A ceiling would not do: 250 MB at 1,500 models can
    /// still be 1.6 GB at 10,000.
    private static let flat = 40_000_000.0

    /// `TEST_RUNNER_KHAYT_LIBRARY_MODELS=5000 xcodebuild test …` for a longer one.
    func testScrollingOnDoesNotKeepThePicturesPassed() async throws {
        let count = ProcessInfo.processInfo.environment["KHAYT_LIBRARY_MODELS"].flatMap { Int($0) } ?? 1_500
        let run = try await scrolled(count, "grid") { LibraryGrid(items: $0) }
        XCTAssertLessThan(run.end - run.third, Self.flat, "the grid keeps the pictures it has passed")
    }

    /// The same scroll over tiles that do keep every decoded picture. Were
    /// this flat too, the figure above would say nothing.
    func testTheMeasureSeesPicturesThatAreKept() async throws {
        let keeper = Keeper(decodes: true)
        let run = try await scrolled(1_500, "control") { KeepingGrid(items: $0, keeper: keeper) }
        XCTAssertGreaterThan(keeper.images.count, 1_350, "the control kept its pictures")
        XCTAssertGreaterThan(run.end - run.third, 300_000_000, "about 1,000 pictures of 0.4 MB are not seen by the measure")
    }

    /// The pictures kept as the library's own tile makes them, decoded by
    /// nobody but iOS when it draws them. Either answer is good to know, so
    /// only the printed figure counts: growth means the measure sees the real
    /// tile's pictures too, a flat line that iOS lets go of them by itself.
    func testWhatPicturesKeptUndecodedCost() async throws {
        let keeper = Keeper(decodes: false)
        let run = try await scrolled(1_500, "undecoded") { KeepingGrid(items: $0, keeper: keeper) }
        XCTAssertGreaterThan(keeper.images.count, 1_350, "the control kept its pictures")
        print("LIBRARY MEMORY undecoded: \(Int((run.end - run.third) / 1e6)) MB more over the last two thirds")
    }

    /// Scrolls `grid` to its end in a window in front, and gives the app's
    /// memory after a third of the pictures and at the end.
    private func scrolled(_ count: Int, _ name: String, _ grid: ([LibraryItem]) -> some View) async throws -> (third: Double, end: Double) {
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

        // Behind another app nothing is drawn, and the memory is flat for that
        // reason alone: no result then, which is a failure here.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for _ in 0..<100 where scene.activationState != .foregroundActive { try await Task.sleep(for: .milliseconds(100)) }
        try inFront(scene)
        let old = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 800)
        // The page's own shape: the grid inside a lazy column.
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ScrollView { LazyVStack { grid(items) } }
        }.environmentObject(api))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil; old?.makeKey() }
        try await Task.sleep(for: .seconds(1))
        XCTAssertTrue(window.isKeyWindow, "the window is not in front")
        let scroll = try XCTUnwrap(Self.scrollView(in: window))

        let before = Self.footprint()
        var third: Double?
        for _ in 0..<(count + 100) {
            await picturesSettle()
            if third == nil, Set(ThumbMac.picturesAsked).count >= count / 3 { third = await rested() }
            let end = scroll.contentSize.height - scroll.bounds.height
            guard scroll.contentOffset.y < end - 1 else { break }
            scroll.setContentOffset(CGPoint(x: 0, y: min(end, scroll.contentOffset.y + 600)), animated: false)
        }
        let atEnd = await rested()
        try inFront(scene)
        let seen = Set(ThumbMac.picturesAsked).count
        let atThird = try XCTUnwrap(third, "never got a third of the way")
        func mb(_ x: Double) -> Int { Int(x / 1e6) }
        print("LIBRARY MEMORY \(name): \(seen) of \(count) pictures; \(mb(before)) MB before, \(mb(atThird)) MB after a third, \(mb(atEnd)) MB at the end")
        XCTAssertGreaterThan(seen, count * 9 / 10, "the end was not reached with its pictures")
        return (atThird, atEnd)
    }

    private struct NotInFront: Error {}
    private func inFront(_ scene: UIWindowScene) throws {
        guard scene.activationState == .foregroundActive else {
            XCTFail("the app is not in front: nothing is drawn, so nothing is measured")
            throw NotInFront()
        }
    }

    /// The memory once it has had a second to come down.
    private func rested() async -> Double {
        try? await Task.sleep(for: .seconds(1))
        return Self.footprint()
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
    private static func footprint() -> Double {
        var info = task_vm_info_data_t()
        var n = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let r = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &n) }
        }
        return r == KERN_SUCCESS ? Double(info.phys_footprint) : 0
    }
}

/// What the control keeps.
@MainActor
private final class Keeper {
    /// Decoded here, or left to iOS as the library's tile does.
    let decodes: Bool
    var images: [String: UIImage] = [:]
    init(decodes: Bool) { self.decodes = decodes }
}

/// The library's grid with tiles that never let go of a picture.
private struct KeepingGrid: View {
    let items: [LibraryItem]
    let keeper: Keeper

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 10, alignment: .top)], spacing: 14) {
            ForEach(items) { KeepingTile(item: $0, keeper: keeper) }
        }
    }
}

private struct KeepingTile: View {
    let item: LibraryItem
    let keeper: Keeper
    @EnvironmentObject private var api: KhaytAPIClient
    @State private var image: UIImage?

    var body: some View {
        VStack {
            Color.clear.aspectRatio(1, contentMode: .fit)
                .overlay { if let image { Image(uiImage: image).resizable().aspectRatio(contentMode: .fill) } }
            Text(item.name).lineLimit(2)
        }
        .task(id: item.id) {
            guard let data = await api.libraryThumb(id: item.id), let plain = UIImage(data: data) else { return }
            let kept = keeper.decodes ? plain.preparingForDisplay() : plain
            keeper.images[item.id] = kept
            image = kept
        }
    }
}

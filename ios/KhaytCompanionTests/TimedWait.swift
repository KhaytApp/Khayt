import Foundation
import XCTest

/// A wait on a callback that fails the test instead of hanging it: a
/// `withCheckedContinuation` nobody resumes waits forever, and one such test
/// held the whole "Companion unit tests" step for hours with no result (Dec 17).
enum TimedWait {
    /// Starts `start`, which calls its argument once with the answer. Waits at
    /// most `seconds`; past that, fails the test naming `what` (unless
    /// `failing` is false) and returns nil.
    static func value<T: Sendable>(_ what: String, within seconds: Double = 10, failing: Bool = true,
                                   file: StaticString = #filePath, line: UInt = #line,
                                   _ start: @escaping @Sendable (@escaping @Sendable (T) -> Void) -> Void) async -> T? {
        let once = ResumeOnce<T>()
        let got: T? = await withCheckedContinuation { (c: CheckedContinuation<T?, Never>) in
            once.hold(c)
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { once.resume(nil) }
            start { once.resume($0) }
        }
        if got == nil, failing { XCTFail("\(what) did not answer in \(String(format: "%g", seconds)) s", file: file, line: line) }
        return got
    }
}

/// Resumes its continuation the first time only: the answer or the timeout.
private final class ResumeOnce<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T?, Never>?

    func hold(_ c: CheckedContinuation<T?, Never>) {
        lock.lock(); continuation = c; lock.unlock()
    }

    func resume(_ value: T?) {
        lock.lock()
        let c = continuation; continuation = nil
        lock.unlock()
        c?.resume(returning: value)
    }
}

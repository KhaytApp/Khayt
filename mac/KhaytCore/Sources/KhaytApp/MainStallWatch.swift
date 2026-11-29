import Foundation
import os

/// Logs each time the main thread went more than a quarter second without
/// servicing its queue: a window that did not answer.
///
/// Mac hang plan, Nov 29 2026: "the app hangs a lot" was a feeling, and a
/// sampler waiting for a live stall may never catch one. This turns it into
/// numbers that can be compared from one beta to the next. Durations and a
/// running count only: nothing about the book or what was on screen.
///
/// Off unless asked for: on in a debug build, or with
///
///     defaults write app.khayt.mac KhaytLogMainStalls -bool true
///
/// and read with
///
///     log stream --predicate 'subsystem == "app.khayt.mac" AND category == "main-stall"'
///
/// How: a timer on the main queue every 50 ms. A gap between two firings is
/// time the main thread spent on something else. It costs one wake-up per
/// 50 ms, which is why it is not on for everyone.
@MainActor
enum MainStallWatch {
    nonisolated static let defaultsKey = "KhaytLogMainStalls"
    nonisolated static let log = Logger(subsystem: "app.khayt.mac", category: "main-stall")
    /// A gap longer than this is logged.
    nonisolated static let threshold: Double = 250

    private static var timer: DispatchSourceTimer?
    private static var last: UInt64 = 0
    private(set) static var stalls = 0
    private(set) static var worstMs: Double = 0

    static var wanted: Bool {
        #if DEBUG
        return true
        #else
        return UserDefaults.standard.bool(forKey: defaultsKey)
        #endif
    }

    /// Start, if asked for and not already running.
    static func startIfWanted() {
        guard wanted, timer == nil else { return }
        last = DispatchTime.now().uptimeNanoseconds
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + .milliseconds(50), repeating: .milliseconds(50), leeway: .milliseconds(10))
        t.setEventHandler { MainActor.assumeIsolated { tick() } }
        t.resume()
        timer = t
        log.notice("watching the main thread for stalls over \(Int(threshold)) ms")
    }

    static func stop() {
        timer?.cancel()
        timer = nil
    }

    private static func tick() {
        let now = DispatchTime.now().uptimeNanoseconds
        // The gap, less the 50 ms the timer is meant to wait.
        let held = Double(now &- last) / 1e6 - 50
        last = now
        guard let ms = noted(held) else { return }
        log.notice("main thread held \(Int(ms)) ms (stall \(stalls), worst \(Int(worstMs)) ms)")
    }

    /// Count `held` if it is a stall; the duration when it is.
    static func noted(_ held: Double) -> Double? {
        guard held > threshold else { return nil }
        stalls += 1
        worstMs = max(worstMs, held)
        return held
    }
}

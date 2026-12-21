import Foundation

/// AN MJPEG STREAM, PLAYED: one long `multipart/x-mixed-replace` response
/// whose parts are JPEGs, cut out as they arrive and handed on one by one.
///
/// Only where `CameraFeed.feed` says so (the live view, or a card when the
/// camera has no still), at the address `PrinterWatch.pinned` checked, with no
/// credential (the rule never picks a keyed printer's own host, and a separate
/// camera is never sent the printer's key). Redirects are REFUSED, not
/// followed: the shared vectors require a player to fail closed.
///
/// A frame is found by its markers, start of image (FF D8) to end of image
/// (FF D9), so it does not matter what boundary string or headers a camera
/// writes between parts. What is held is capped: a stream that never closes a
/// frame is ended rather than buffered until memory runs out.
final class MjpegStream: NSObject, URLSessionDataDelegate, @unchecked Sendable {

    /// The most bytes held while waiting for a frame to end (the still's own cap).
    static let maxHeld = 8 * 1024 * 1024
    /// The fewest seconds between two frames handed on: about ten a second, and
    /// only the newest of a burst. Each one handed on is a hop to the main actor
    /// and a redraw, so a camera (or a device on the Wi-Fi) writing frames as
    /// fast as it can must not set the pace (beta.48 review, M1).
    static let minGap: TimeInterval = 0.1
    /// Fewer bytes than this is not a picture: `FFD8FFD9` repeated is not a stream.
    static let minFrame = 100

    private let request: URLRequest
    private let onFrame: @Sendable (Data) -> Void
    private let onEnd: @Sendable (String) -> Void
    private let lock = NSLock()
    private var held = Data()
    private var ended = false
    private var session: URLSession?
    private var lastHanded: Date?

    init(request: URLRequest, onFrame: @escaping @Sendable (Data) -> Void, onEnd: @escaping @Sendable (String) -> Void) {
        self.request = request
        self.onFrame = onFrame
        self.onEnd = onEnd
    }

    func start() {
        // Ephemeral: no cache, no cookies, nothing of the stream kept on disk.
        let s = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        lock.lock()
        if ended { lock.unlock(); s.invalidateAndCancel(); return }
        session = s
        lock.unlock()
        s.dataTask(with: request).resume()
    }

    /// Stop playing. No `onEnd` after this: the caller chose it.
    func stop() {
        lock.lock()
        ended = true
        held = Data()
        let s = session
        session = nil
        lock.unlock()
        s?.invalidateAndCancel()
    }

    private func end(_ reason: String) {
        lock.lock()
        let first = !ended
        ended = true
        held = Data()
        let s = session
        session = nil
        lock.unlock()
        s?.invalidateAndCancel()
        if first { onEnd(reason) }
    }

    // MARK: URLSession

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        guard Self.playable(response) else {
            completionHandler(.cancel)
            end(Self.refusal(response))
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        if ended { lock.unlock(); return }
        held.append(data)
        let frames = Self.frames(&held)
        let tooMuch = held.count > Self.maxHeld
        let handed = Self.newest(frames, last: lastHanded, now: Date())
        if handed != nil { lastHanded = Date() }
        lock.unlock()
        if let handed { onFrame(handed) }
        if tooMuch { end("too_big") }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        end(error == nil ? "ended" : "unreachable")
    }

    // MARK: The pure parts, for the tests

    /// What to hand on of the frames one read cut out: the newest that is a
    /// picture at all, and nothing within `minGap` of the last one handed on.
    static func newest(_ frames: [Data], last: Date?, now: Date) -> Data? {
        if let last, now.timeIntervalSince(last) < minGap { return nil }
        return frames.last(where: { $0.count >= minFrame })
    }

    /// A 200 that is a stream of pictures: `multipart/x-mixed-replace`, or a
    /// camera that sends `image/jpeg` parts with no multipart header. A 3xx (a
    /// refused redirect arrives as its own response) is never one.
    static func playable(_ response: URLResponse) -> Bool {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return false }
        let type = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
        return type.hasPrefix("multipart/x-mixed-replace") || type.hasPrefix("image/jpeg")
    }

    static func refusal(_ response: URLResponse) -> String {
        guard let http = response as? HTTPURLResponse else { return "unreachable" }
        if (300...399).contains(http.statusCode) { return "redirect_refused" }
        return http.statusCode == 200 ? "not_a_stream" : "unreachable"
    }

    /// Every whole JPEG in `held`, in order, removed from it; what is left is
    /// the start of the next one (or nothing worth keeping).
    static func frames(_ held: inout Data) -> [Data] {
        var out: [Data] = []
        var cursor = held.startIndex
        var keepFrom: Data.Index? = nil
        while let soi = marker(0xD8, in: held, from: cursor) {
            guard let eoi = marker(0xD9, in: held, from: soi + 2) else { keepFrom = soi; break }
            out.append(Data(held[soi..<(eoi + 2)]))
            cursor = eoi + 2
        }
        if let keepFrom {
            held = Data(held[keepFrom...])
        } else {
            // No frame started: keep a trailing FF, which may be half a marker.
            let last = held.last
            held = last == 0xFF ? Data([0xFF]) : Data()
        }
        return out
    }

    /// The index of `FF <code>` at or after `from`.
    static func marker(_ code: UInt8, in data: Data, from: Data.Index) -> Data.Index? {
        var i = from
        while i + 1 < data.endIndex {
            if data[i] == 0xFF, data[i + 1] == code { return i }
            i += 1
        }
        return nil
    }
}

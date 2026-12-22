import Foundation

/// Running a program this app does not control — a slicer, `bsdtar` — and
/// getting control back whatever it does.
///
/// ── WHY ONE PLACE ─────────────────────────────────────────────────────────
///
/// Three callers each wrote their own and each got a different part wrong.
/// `SlicerRun` read stderr to the end BEFORE its deadline loop, so a slicer
/// that hung hung the caller with it, and nobody drained stdout at all — a
/// slicer that printed more than a pipe holds (64 KB) blocked on the write and
/// never exited. `ModelInfo` drained stdout but not stderr, the mirror image.
/// `ArchiveImport` read `bsdtar`'s complaints only after it had exited, so an
/// archive with ten thousand bad members filled that pipe the same way.
///
/// Here: BOTH pipes are drained as the program writes (by dispatch, not by a
/// blocking read), the deadline is enforced on the program rather than on our
/// own read, and a program that ignores SIGTERM gets SIGKILL. What it wrote is
/// kept up to a cap — the head of stdout, the tail of stderr — and the rest is
/// read and thrown away so the program never stalls on a full pipe.
///
/// BLOCKING. It waits on the calling thread, so it must never be called on
/// the main thread: a caller on the main actor goes through `Task.detached`.
enum BoundedProcess {

    struct Outcome: Sendable {
        var status: Int32
        var stdout: Data
        var stderr: Data
        /// The deadline passed and the program was stopped.
        var timedOut: Bool
        /// The caller's `watch` asked for it to be stopped.
        var stopped: Bool
        /// The signal that ended it, when one did (`status` is then that
        /// signal's number, not an exit code) — a crash, or our own stop.
        var signal: Int32? = nil
    }

    /// How long a program gets between SIGTERM and SIGKILL, and how long its
    /// pipes get to reach end-of-file once it has gone (a grandchild can hold
    /// them open; we do not wait for that).
    static let grace: TimeInterval = 2

    /// Run `path` with `arguments`, no shell, stdin closed.
    ///
    /// `watch` is asked every `every` seconds while the program runs; `true`
    /// stops it (an archive that has unpacked past its budget).
    static func run(_ path: String, _ arguments: [String], timeout: TimeInterval,
                    keepOut: Int = 4 << 20, keepErr: Int = 64 << 10,
                    tailOut: Bool = false,
                    every: TimeInterval = 0.25,
                    stdoutTo file: FileHandle? = nil,
                    watch: (@Sendable () -> Bool)? = nil,
                    endGrace: TimeInterval = grace) throws -> Outcome {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        let outPipe = Pipe(), errPipe = Pipe()
        // `stdoutTo`: the program's answer IS bytes to keep — a member
        // `bsdtar -O` extracts — written straight to a file the caller made,
        // which `watch` can measure as it grows. Nothing is held here.
        process.standardOutput = file ?? outPipe
        process.standardError = errPipe

        // The head by default (a program's answer is at the top); the TAIL
        // for a caller reading why it failed — an Orca fork logs its `[error]`
        // on stdout, last.
        let out = Sink(keep: keepOut, tail: tailOut)
        let err = Sink(keep: keepErr, tail: true)
        if file == nil { out.attach(outPipe.fileHandleForReading) } else { out.ended.signal() }
        err.attach(errPipe.fileHandleForReading)

        let exited = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in exited.signal() }
        do { try process.run() } catch {
            out.detach(); err.detach()
            throw error
        }
        // `Process` closes our copies of the write ends once the program is
        // launched, so end-of-file arrives when the program (and anything it
        // spawned) lets go of theirs. Closing them again here could close an
        // unrelated descriptor that has since reused the number.

        let deadline = Date().addingTimeInterval(timeout)
        var timedOut = false, stopped = false
        while true {
            let left = deadline.timeIntervalSinceNow
            if left <= 0 { timedOut = true; break }
            if exited.wait(timeout: .now() + min(left, every)) == .success { break }
            if let watch, watch() { stopped = true; break }
        }
        if timedOut || stopped {
            process.terminate()
            if exited.wait(timeout: .now() + grace) == .timedOut {
                kill(process.processIdentifier, SIGKILL)
                _ = exited.wait(timeout: .now() + grace)
            }
        }

        out.waitForEnd(endGrace)
        err.waitForEnd(endGrace)
        // ── WHAT THE PROGRAM SAID, EVEN ON A BUSY MAC ──────────────────────
        //
        // The end-of-file is awaited for `grace`, then the reading stops: a
        // grandchild still holding the pipe must not hold us. On a loaded
        // machine the reader can be late past that, and what the program had
        // already written — all of it, it has exited — was thrown away: CI saw
        // bsdtar refuse a locked zip with an EMPTY stderr (run 46277413874),
        // and the app reads that very text to know an archive is locked. So
        // what is already in the pipe is read too, without waiting for more.
        out.finish(); err.finish()
        let signalled = !process.isRunning && process.terminationReason == .uncaughtSignal
        return Outcome(status: process.isRunning ? -1 : process.terminationStatus,
                       stdout: out.data, stderr: err.data,
                       timedOut: timedOut, stopped: stopped,
                       signal: signalled ? process.terminationStatus : nil)
    }

    /// One pipe's reader. Appends what arrives, up to `keep`; past that keeps
    /// the head (stdout, where a program's answer starts) or the tail (stderr,
    /// where its last complaint is) and drops the rest — still reading it.
    /// TESTS ONLY: run between a pipe read taking bytes and keeping them, to
    /// widen the window `Sink.finish` must close (`BoundedProcessDrainTests`).
    nonisolated(unsafe) static var afterChunkForTests: (@Sendable () -> Void)?

    private final class Sink: @unchecked Sendable {
        private let lock = NSLock()
        private var bytes = Data()
        private let keep: Int
        private let tail: Bool
        let ended = DispatchSemaphore(value: 0)
        private var handle: FileHandle?

        init(keep: Int, tail: Bool) { self.keep = keep; self.tail = tail }

        private var sawEnd = false

        /// Held for the whole of one read: from taking bytes out of the pipe to
        /// keeping them. `finish` takes it too, so it never reads `bytes`
        /// while a read it raced has the bytes in hand and not yet kept.
        private let reading = NSLock()

        /// Set by `finish`, under `reading`: from then on only `finish` reads the pipe.
        private var finished = false

        func attach(_ h: FileHandle) {
            handle = h
            // NEVER A BLOCKING READ (Dec 10): `finish` holds `reading` for its whole drain, so a
            // handler must not be able to sit in a read that waits for more. `availableData` can
            // block on a pipe that woke with nothing (a spurious wake), so the descriptor is
            // non-blocking and the handler reads with read(2) until the pipe is empty for now.
            let fd = h.fileDescriptor
            let flags = fcntl(fd, F_GETFL)
            if flags >= 0 { _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK) }
            h.readabilityHandler = { [self] h in
                reading.lock(); defer { reading.unlock() }
                // A handler that was already on its way when `finish` cleared it must not take bytes
                // out of the pipe after `finish` drained it: they would be read and never kept.
                if finished { return }
                var buffer = [UInt8](repeating: 0, count: 64 << 10)
                while true {
                    let n = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
                    if n > 0 {
                        BoundedProcess.afterChunkForTests?()
                        keepChunk(Data(buffer[0..<n]))
                        continue
                    }
                    if n == 0 {
                        // End of file: every writer has let go.
                        h.readabilityHandler = nil
                        lock.lock(); sawEnd = true; lock.unlock()
                        ended.signal()
                    } else if errno == EINTR {
                        continue
                    }
                    // EAGAIN: nothing more for now; the next wake reads it.
                    return
                }
            }
        }

        private func keepChunk(_ chunk: Data) {
            lock.lock(); defer { lock.unlock() }
            if tail {
                bytes.append(chunk)
                if bytes.count > keep { bytes.removeFirst(bytes.count - keep) }
            } else if bytes.count < keep {
                bytes.append(chunk.prefix(keep - bytes.count))
            }
        }

        /// Stop reading, and keep what is already in the pipe when the end
        /// was never seen: read without blocking, so a writer that never lets
        /// go (a grandchild) cannot hold this up.
        ///
        /// ── A READ ALREADY UNDER WAY FINISHES FIRST ─────────────────────────
        ///
        /// A handler that had taken the program's last words out of the pipe
        /// (`availableData`) but not yet kept them lost them: this cleared the
        /// handler, found the pipe empty, and `data` was read before the
        /// handler appended. CI saw bsdtar's "Incorrect passphrase" arrive
        /// EMPTY with no grace to wait in (run 46396353675). So the read under
        /// way is waited for — never long: it reads bytes that are already
        /// there — and only then is the rest drained without blocking. No
        /// time-based give-up, and a grandchild still holding the pipe still
        /// cannot hold this up.
        ///
        /// ── AND NO READ STARTS AFTER IT (Dec 10, merge-group run 48442229976) ──
        ///
        /// Waiting for the read under way was not enough: a handler invocation
        /// already scheduled when the handler was cleared could START after that
        /// wait, take the last words out of the pipe while the drain below found
        /// it empty, and keep them only after `data` was read — stderr EMPTY
        /// again, under load, with no grace. So the drain runs holding `reading`
        /// and marks the sink `finished`: a handler that runs later reads nothing,
        /// and every byte goes through exactly one reader. The program has exited,
        /// so all it wrote is already in the pipe for the drain to take.
        func finish() {
            guard let h = handle else { return }
            h.readabilityHandler = nil
            reading.lock(); defer { reading.unlock() }
            finished = true
            lock.lock(); let done = sawEnd; lock.unlock()
            if !done {
                let fd = h.fileDescriptor
                let flags = fcntl(fd, F_GETFL)
                if flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 {
                    var buffer = [UInt8](repeating: 0, count: 64 << 10)
                    while true {
                        let n = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
                        if n <= 0 { break }
                        keepChunk(Data(buffer[0..<n]))
                    }
                }
            }
            handle = nil
        }

        func waitForEnd(_ seconds: TimeInterval) { _ = ended.wait(timeout: .now() + seconds) }

        /// Stop reading. Not closed by hand: a handler already running holds
        /// the handle, and it closes when the last reference goes — closing it
        /// under that handler would have `availableData` raise.
        func detach() {
            handle?.readabilityHandler = nil
            handle = nil
        }

        var data: Data { lock.lock(); defer { lock.unlock() }; return bytes }
    }
}

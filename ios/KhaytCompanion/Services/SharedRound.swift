import Foundation
import Synchronization

/// A round several callers wait on together (a delivery, a cloud round).
///
/// Cancelling one caller used to cancel the round for all of them: a screen's
/// `.task` torn down, or a debounce replaced, aborted the send a save was
/// waiting on (#2942 read, N5). Now the round is cancelled only when EVERY
/// caller waiting on it has been — iOS ending the background time, with no
/// one else waiting — and a caller cancelled while others still wait just
/// stops counting.
final class SharedRound<Value: Sendable>: Sendable {
    let task: Task<Value, Never>
    private let state = Mutex((waiting: 0, cancelled: 0))

    init(_ work: @escaping @Sendable @MainActor () async -> Value) {
        task = Task { @MainActor in await work() }
    }

    #if DEBUG
    /// Callers waiting now: a test's explicit "everyone has joined" signal.
    var waitingForTesting: Int { state.withLock { $0.waiting } }
    #endif

    /// Wait for the round as one of its callers.
    func join() async -> Value {
        state.withLock { $0.waiting += 1 }
        return await withTaskCancellationHandler {
            let value = await task.value
            state.withLock { $0.waiting -= 1 }
            return value
        } onCancel: {
            let last = state.withLock { s -> Bool in
                s.cancelled += 1
                return s.cancelled >= s.waiting
            }
            if last { task.cancel() }
        }
    }
}

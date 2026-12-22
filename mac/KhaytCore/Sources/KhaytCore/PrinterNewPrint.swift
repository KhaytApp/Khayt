import Foundation

/// Whether a NEW PRINT was seen to begin between two readings of one printer (Dev Hub,
/// Dec 22): the only thing, with its age, that refuses a relayed Stop. In doubt the
/// answer is no, and the Stop goes through: a refused Stop in an emergency is worse
/// than a late one. The desktop's `newPrint` (lib/cloud-printer-commands.js); the
/// vectors are cloud-printer-commands-vectors.json `newPrint`.
public enum PrinterNewPrint {
    public struct Reading: Sendable, Equatable {
        public var state: String
        public var filename: String
        public var progress: Double
        public init(state: String, filename: String, progress: Double) {
            self.state = state; self.filename = filename; self.progress = progress
        }
    }

    /// Two readings further apart than this are not two in a row (seconds).
    public static let furthestApart: TimeInterval = 90

    /// `printer-activity` WORDS: the busy class, and the two in which nothing prints.
    static let busyWords: Set<String> = [
        "printing", "printing from sd", "sending file to sd", "running", "preparing", "slicing", "starting",
        "resuming", "busy", "processing", "simulating", "changingtool", "cancelling", "canceling", "finishing",
        "homing", "dropping", "exposing", "lifting", "stopping", "file checking", "transferring",
        "exposure testing", "self testing", "updating",
    ]
    static let finishedWords: Set<String> = [
        "complete", "completed", "finished", "finish", "cancelled", "canceled", "stopped",
    ]

    public static func began(before: Reading, after: Reading, gap: TimeInterval) -> Bool {
        guard gap >= 0, gap <= furthestApart, busyWords.contains(PhonePrinterSend.word(after.state)) else { return false }
        let was = stem(before.filename), now = stem(after.filename)
        if !was.isEmpty, !now.isEmpty, was != now { return true }
        // Back at the start: a second print of the same file, or of one with no name.
        if before.progress >= 10, after.progress < 5 { return true }
        let word = PhonePrinterSend.word(before.state)
        guard PhonePrinterSend.idleWords.contains(word) || finishedWords.contains(word) else { return false }
        // One stray "idle" in the middle of a print that plainly went on.
        let wentOn = !was.isEmpty && was == now && after.progress >= 10 && after.progress >= before.progress
        return !wentOn
    }

    /// A file's name without its folder or its slicer's extensions, so
    /// "/usb/Bracket.gcode.3mf" and "bracket.3mf" are one print.
    static func stem(_ name: String) -> String {
        var s = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let slash = s.lastIndex(where: { $0 == "/" || $0 == "\\" }) { s = String(s[s.index(after: slash)...]) }
        while let dot = s.lastIndex(of: "."), dot != s.startIndex, extensions.contains(String(s[s.index(after: dot)...])) {
            s = String(s[..<dot])
        }
        return s
    }
    private static let extensions: Set<String> = ["gcode", "gco", "g", "bgcode", "3mf", "ufp", "stl", "ctb", "goo"]
}

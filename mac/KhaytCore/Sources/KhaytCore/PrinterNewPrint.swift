import Foundation

/// Whether a NEW PRINT was seen to begin on one printer (Dev Hub, Dec 22): the only
/// thing, with its age, that refuses a relayed Stop. In doubt the answer is no, and the
/// Stop goes through: a refused Stop in an emergency is worse than a late one. The
/// desktop's `newPrint` (lib/cloud-printer-commands.js); the vectors are
/// cloud-printer-commands-vectors.json `newPrint`.
///
/// One is kept for each printer, and told every reading that arrived.
public struct PrinterNewPrint: Sendable, Equatable {
    public struct Reading: Sendable, Equatable {
        public var state: String
        public var filename: String
        /// Nil when the printer did not say.
        public var progress: Double?
        /// What the progress was counted from (`PrinterStatus.progressSource`).
        public var progressSource: String?
        /// The protocol (`PrinterStatus.type`).
        public var type: String
        public init(state: String, filename: String, progress: Double?, progressSource: String? = nil, type: String = "") {
            self.state = state; self.filename = filename; self.progress = progress
            self.progressSource = progressSource; self.type = type
        }
    }

    /// After a silence longer than this, what the printer did before is forgotten (seconds).
    public static let furthestApart: TimeInterval = 90

    /// The words that say a print is running. Not the whole busy class of
    /// `printer-activity`: "updating" or "homing" is no print. "processing" is a Duet's.
    static let printingWords: Set<String> = [
        "printing", "printing from sd", "running", "processing", "dropping", "exposing", "lifting",
    ]
    static let pausedWords: Set<String> = ["paused", "pausing", "pause"]
    static let finishedWords: Set<String> = [
        "complete", "completed", "finished", "finish", "cancelled", "canceled", "stopped",
    ]
    /// A print getting ready. One seen on the way dates the new print, so a Stop
    /// tapped while the phone shows "Preparing" is for that print.
    static let startingWords: Set<String> = [
        "preparing", "starting", "slicing", "sending file to sd", "transferring", "file checking", "homing",
    ]
    static let endingWords: Set<String> = ["cancelling", "canceling", "finishing", "stopping"]

    /// The last reading in which the printer was printing, paused, idle or finished.
    /// Every other word is passed over.
    private var rested: Reading?
    private var startingAt: Date?
    private var heardAt: Date?

    public init() {}

    /// One reading. The time a new print began when this reading shows one, else nil.
    /// `talkEnded`: when this computer's own last upload or command to the printer ended.
    /// Its length is not a silence, and a print it started is dated from its end.
    public mutating func hear(_ now: Reading, at: Date, talkEnded: Date? = nil) -> Date? {
        let talked = heardAt.flatMap { heard in talkEnded.flatMap { $0 >= heard && $0 <= at ? $0 : nil } }
        if let last = talked ?? heardAt {
            let gap = at.timeIntervalSince(last)
            if gap < 0 || gap > Self.furthestApart { rested = nil; startingAt = nil }
        }
        heardAt = at
        let word = PhonePrinterSend.word(now.state)
        let printing = Self.printingWords.contains(word)
        guard printing || Self.pausedWords.contains(word) || PhonePrinterSend.idleWords.contains(word)
                || Self.finishedWords.contains(word) else {
            // Kept from the first word of the start, or from the end of our own send.
            if Self.startingWords.contains(word) { startingAt = startingAt ?? talked ?? at }
            if Self.endingWords.contains(word) { startingAt = nil }
            return nil
        }
        defer { rested = now; startingAt = nil }
        guard printing, let rested, Self.began(rested, now) else { return nil }
        return startingAt ?? talked ?? at
    }

    private static func began(_ before: Reading, _ after: Reading) -> Bool {
        let was = stem(before.filename), now = stem(after.filename)
        if !was.isEmpty, !now.isEmpty, was != now { return true }
        // Back at the start: a second print of the same file, or of one with no name. Not
        // when it is counted another way now (Moonraker: layers or bytes), and not for
        // SDCP, whose number is a layer.
        if after.type != "sdcp", before.progressSource == after.progressSource, let from = before.progress, let to = after.progress,
           from >= 10, to < 5 { return true }
        let word = PhonePrinterSend.word(before.state)
        guard PhonePrinterSend.idleWords.contains(word) || finishedWords.contains(word) else { return false }
        // One stray "idle" in the middle of a print that plainly went on.
        guard !was.isEmpty, was == now, let from = before.progress, let to = after.progress else { return true }
        return !(to >= 10 && to >= from)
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
    private static let extensions: Set<String> = [
        "gcode", "gco", "g", "bgcode", "3mf", "stl", "obj", "ufp", "ctb", "goo", "pwmx",
    ]
}

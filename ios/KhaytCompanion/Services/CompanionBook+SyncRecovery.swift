import CryptoKit
import Foundation
import KhaytCore

// MARK: - A corrupt notes file (Dev Hub review of #3089, 1)
//
// Failing closed on unreadable base-rev notes (P2-3) closed the stale win, but
// a CORRUPT file never becomes readable: every send, pull and fold then threw
// for good, and a LAN-only phone was never told. The way out keeps the rule
// P2-3 protects (no pending edit is ever sent as fresh) without losing work:
// the bad file is moved aside, every pending edit is handed to the owner
// (`ImportHold`, `BookReader.healSyncNotes`), and the shop is told how many
// (`syncNotesRecovered`).

extension CompanionBook {
    var syncNotesRecoveredURL: URL { directory.appending(path: "book-base-revs.recovered.json") }

    /// How many edits the last recoveries handed to the Mac to check, until
    /// the shop dismisses the strip.
    var syncNotesRecovered: Int {
        guard let data = try? Data(contentsOf: syncNotesRecoveredURL),
              let n = try? JSONDecoder().decode(Int.self, from: data) else { return 0 }
        return n
    }

    func dismissSyncNotesRecovered() {
        try? FileManager.default.removeItem(at: syncNotesRecoveredURL)
    }

    /// Put a corrupt notes file right: moved aside (kept, for a look later),
    /// `notes` written in its place, and the edits `handedOver` to the owner
    /// added to what the strip says. Nil, changing nothing, when the file is
    /// not corrupt (any more).
    @discardableResult
    func replaceCorruptBaseRevs(with notes: [String: Double], handedOver: Int, now: Date = Date()) throws -> Int? {
        try ShopGate.write(requiring: url) {
            guard baseRevsState == .corrupt else { return nil }
            let aside = directory.appending(path: "book-base-revs.unreadable-\(Int(now.timeIntervalSince1970)).json")
            try? FileManager.default.removeItem(at: aside)
            try FileManager.default.moveItem(at: baseRevsURL, to: aside)
            try writeBaseRevs(notes)
            let total = syncNotesRecovered + handedOver
            if total > 0 {
                let data = try JSONEncoder().encode(total)
                try data.write(to: syncNotesRecoveredURL, options: [.atomic, Self.baselineProtection])
            }
            return handedOver
        }
    }
}

// MARK: - A pull killed half way (Dev Hub review of #3089, 2 and 3)
//
// The notes and the baseline go first, then the book (P2-4). A process kill
// between the two left the new baseline over the OLD book: the Mac's copies
// it holds then read as this phone's own reverts, and are sent back. So the
// previous notes and baseline are kept in a marker folder, with a hash of the
// book the swap writes, until the swap lands. At the next sync a marker still
// there is settled: the book is the one swapped in (the kill came after) and
// the marker goes; or it is not, and the previous files are put back.

extension CompanionBook {
    var adoptMarkerURL: URL { directory.appending(path: "adopt-in-progress", directoryHint: .isDirectory) }
    private var markerBaseline: URL { adoptMarkerURL.appending(path: "baseline.prev") }
    private var markerRevs: URL { adoptMarkerURL.appending(path: "revs.prev") }
    /// Written last: a marker folder without it was never armed.
    private var markerExpected: URL { adoptMarkerURL.appending(path: "expected.sha256") }

    nonisolated static func digest(_ store: [String: JSONValue]) throws -> String {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        return SHA256.hash(data: try enc.encode(store)).map { String(format: "%02x", $0) }.joined()
    }

    /// Notes and baseline first, then the book, kill-safe. `baseline` nil
    /// leaves the baseline as it is. True when the swap landed; false (with
    /// the previous notes and baseline back) when the book moved meanwhile.
    func swapWithBaseline(from local: [String: JSONValue], to merged: [String: JSONValue],
                          baseline next: [String: JSONValue]?, notes: [String: Double]) throws -> Bool {
        // NOT one gate around it all: `swap` tells the main actor the book
        // changed and waits for it, and a main actor waiting on the gate
        // would then never answer (a hang the full suite found). Each write
        // is gated on its own, as every other write here is.
        try ShopGate.write(requiring: url) {
            let fm = FileManager.default
            try? fm.removeItem(at: adoptMarkerURL)
            try fm.createDirectory(at: adoptMarkerURL, withIntermediateDirectories: true)
            if fm.fileExists(atPath: baselineURL.path) {
                try Data(contentsOf: baselineURL).write(to: markerBaseline, options: [.atomic, Self.baselineProtection])
            }
            if fm.fileExists(atPath: baseRevsURL.path) {
                try Data(contentsOf: baseRevsURL).write(to: markerRevs, options: [.atomic, Self.baselineProtection])
            }
            try Data(try Self.digest(merged).utf8).write(to: markerExpected, options: [.atomic, Self.baselineProtection])
        }
        do {
            try writeBaseRevs(notes)
            if let next { try replaceBaseline(with: next) }
            if try swap(from: local, to: merged) {
                try? FileManager.default.removeItem(at: adoptMarkerURL)
                // Another shop's book adopted: none of this journal is its.
                if BookReader.bookId(local) != BookReader.bookId(merged) {
                    _ = try? ShopGate.write { try? FileManager.default.removeItem(at: EditJournal.url(self)) }
                }
                pruneJournal()
                return true
            }
        } catch {
            try? ShopGate.write { try restoreFromMarker() }
            throw error
        }
        try ShopGate.write { try restoreFromMarker() }
        return false
    }

    /// The previous notes and baseline back from the marker; the marker gone.
    private func restoreFromMarker() throws {
        let fm = FileManager.default
        if fm.fileExists(atPath: markerBaseline.path) {
            try Data(contentsOf: markerBaseline).write(to: baselineURL, options: [.atomic, Self.baselineProtection])
        } else if fm.fileExists(atPath: baselineURL.path) {
            try fm.removeItem(at: baselineURL)
        }
        if fm.fileExists(atPath: markerRevs.path) {
            try Data(contentsOf: markerRevs).write(to: baseRevsURL, options: [.atomic, Self.baselineProtection])
        } else if fm.fileExists(atPath: baseRevsURL.path) {
            try fm.removeItem(at: baseRevsURL)
        }
        try? fm.removeItem(at: adoptMarkerURL)
    }

    /// Settle a marker a killed pull left. Run before any sync reads the
    /// notes or the baseline. True when the previous files were put back.
    @discardableResult
    func settleInterruptedSwap() throws -> Bool {
        guard FileManager.default.fileExists(atPath: adoptMarkerURL.path) else { return false }
        return try ShopGate.write(requiring: url) {
            let fm = FileManager.default
            guard fm.fileExists(atPath: adoptMarkerURL.path) else { return false }
            guard let expected = try? String(contentsOf: markerExpected, encoding: .utf8) else {
                // Never armed: nothing past it was written.
                try? fm.removeItem(at: adoptMarkerURL)
                return false
            }
            if try Self.digest(read()) == expected {
                try? fm.removeItem(at: adoptMarkerURL)
                return false
            }
            try restoreFromMarker()
            return true
        }
    }
}

import XCTest
@testable import KhaytCompanion

/// B2 part a: every edit to the phone's book comes through `CompanionBook`'s
/// edit calls and says what it is (`BookEdit`). Part b keeps the journal the
/// Sync sheet's Undo reads from those calls, so an edit written another way
/// would be an edit nobody can see waiting, or undo. The compiler holds the
/// edit calls to a `BookEdit`; this holds the other ways into the book.
final class BookEditDoorTests: XCTestCase {

    /// The files that may hand the book a whole new copy, or move what this
    /// phone agrees with upstream about: the pull and its fold, the send, the
    /// heal, the cloud's sync. Not a person's edit, never journalled.
    static let syncFiles: Set<String> = [
        "CompanionBook.swift", "CompanionBook+SyncRecovery.swift",
        "BookReader.swift", "CloudSync.swift", "KhaytAPIClient.swift", "KhaytAPIClient+ImportOnce.swift",
        // A finish drawn again inside a sync: it rewrites its own journal entry.
        "DeductAgain.swift",
    ]

    /// Every app, widget and extension source file, with its comment lines left out.
    static func sources() throws -> [(name: String, lines: [(Int, String)])] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        var out: [(String, [(Int, String)])] = []
        for dir in ["KhaytCompanion", "KhaytWidget", "KhaytAlerts"] {
            let base = root.appending(path: dir)
            guard let walk = FileManager.default.enumerator(at: base, includingPropertiesForKeys: nil) else { continue }
            for case let url as URL in walk where url.pathExtension == "swift" {
                let lines = try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n")
                let code = lines.enumerated().compactMap { i, line -> (Int, String)? in
                    let t = line.trimmingCharacters(in: .whitespaces)
                    return t.hasPrefix("//") || t.hasPrefix("*") || t.hasPrefix("/*") ? nil : (i + 1, line)
                }
                out.append((url.lastPathComponent, code))
            }
        }
        return out
    }

    func testOnlyCompanionBookWritesTheStoreFile() throws {
        let files = try Self.sources()
        XCTAssertGreaterThan(files.count, 100)
        let ways = ["StoreWriter.update(", "StoreWriter.updateOffMain(", "StoreWriter.updateRecord(",
                    "StoreWriter.atomicWrite(", "StoreWriter.writePrivate(", "storeUpdate("]
        var found: [String] = []
        for file in files where file.name != "CompanionBook.swift" {
            for (n, line) in file.lines where ways.contains(where: line.contains) {
                found.append("\(file.name):\(n)")
            }
        }
        XCTAssertEqual(found, [], "write the book through CompanionBook's edit calls, with a BookEdit")
    }

    func testOnlyTheSyncPathsReplaceTheBookWithoutSayingWhy() throws {
        let ways = [".replace(with:", ".adoptSettings(", ".markSynced(", ".replaceBaseline(", ".replaceLibrary("]
        var found: [String] = []
        for file in try Self.sources() where !Self.syncFiles.contains(file.name) {
            for (n, line) in file.lines {
                // A person's swap says what it is: `swap(from:to:as:)`.
                let bareSwap = line.contains(".swap(from:") && !line.contains(", as: ")
                if bareSwap || ways.contains(where: line.contains) { found.append("\(file.name):\(n)") }
            }
        }
        XCTAssertEqual(found, [], "a person's edit is not a sync: use edit/updateRecord/insertRecord, or swap(from:to:as:)")
    }

    /// Every kind is one some edit says, so part b's words and its money rule
    /// are written for edits that exist.
    func testEveryKindIsUsed() throws {
        let code = try Self.sources().filter { $0.name != "BookEdit.swift" }
            .flatMap { $0.lines.map(\.1) }.joined(separator: "\n")
        let unused = BookEdit.Kind.allCases.filter { $0 != .test && !code.contains("BookEdit(.\($0.rawValue)") }
        XCTAssertEqual(unused, [])
    }

    func testMoneyAndWhoseAreSaidByKind() {
        for kind in [BookEdit.Kind.payment, .aboveBill, .refund, .paymentPlan, .voidInvoice, .voidUndone,
                     .creditNote, .creditNoteNumber, .creditNoteSent, .expense] {
            XCTAssertTrue(kind.isMoney, kind.rawValue)
        }
        for kind in [BookEdit.Kind.moveJob, .editJob, .newJob, .spoolRemaining, .deleteSpool, .logWaste] {
            XCTAssertFalse(kind.isMoney, kind.rawValue)
        }
        XCTAssertFalse(BookEdit.Kind.settle.isPersons)
        XCTAssertFalse(BookEdit.Kind.invoiceQr.isPersons)
        XCTAssertFalse(BookEdit.Kind.sampleShop.isPersons)
        XCTAssertTrue(BookEdit.Kind.moveJob.isPersons)
    }
}

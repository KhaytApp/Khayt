import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Fail QC sheet's Major or Minor (Figma 324:151, approved Dec 16), as the
/// desktop asks it. `QcFailureBookRecordTests.records` holds the shared write
/// to carrying it onto the defect; these hold the Mac to asking for it.
struct QcSeverityTests {

    @Test("the Mac's severities are the shared rule's, in its order, and major comes first")
    func sameList() throws {
        let js = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "lib/qc-failure.js"), encoding: .utf8)
        let line = try #require(js.split(separator: "\n").first { $0.contains("const SEVERITIES = [") })
        let listed = line.split(separator: "'").enumerated().filter { $0.offset % 2 == 1 }.map { String($0.element) }
        #expect(Shop.qcSeverities == listed)
        #expect(Shop.qcSeverities.first == "major")
    }

    @MainActor @Test("the desktop's words name it in every language; EN and AR are the frames'")
    func words() async throws {
        let engine = OperatorLockTests.sharedEngine
        for lang in Words.supported.sorted() {
            let w = Words()
            await w.load(lang, engine: engine)
            for key in ["qc.severity"] + Shop.qcSeverities.map({ "qc.sev." + $0 }) {
                #expect(w.callIt(key) != key, "\(lang) \(key)")
            }
        }
        for (lang, said) in [("en", ["Severity", "Major", "Minor"]), ("ar", ["الخطورة", "جسيم", "طفيف"])] {
            let w = Words()
            await w.load(lang, engine: engine)
            #expect([w.callIt("qc.severity"), w.callIt("qc.sev.major"), w.callIt("qc.sev.minor")] == said, "\(lang)")
        }
    }

    @MainActor @Test("the sheet asks it under what went wrong, starts unpicked, holds Fail QC until one is picked, and hands it to the write")
    func wiring() throws {
        let sheet = try LockRound3Tests.source("QcFailSheet.swift")
        let wrong = try #require(sheet.range(of: #"callIt("mac.what_went_wrong")"#))
        let asked = try #require(sheet.range(of: #"callIt("qc.severity")"#))
        let reason = try #require(sheet.range(of: #"callIt("waste.reason")"#))
        #expect(wrong.upperBound < asked.lowerBound && asked.upperBound < reason.lowerBound)
        // Unpicked, the same on every app (Fable on #3433): never major because nobody looked.
        #expect(sheet.contains("@State private var severity: String? = nil"))
        #expect(!sheet.contains("Shop.qcSeverities[0]"))
        #expect(sheet.contains("private var cannotRecord: Bool { severity == nil || inspectorMissing }"))
        #expect(!sheet.contains(".disabled(inspectorMissing)"), "every record button waits for the severity too")
        #expect(sheet.components(separatedBy: ".disabled(cannotRecord)").count - 1 == 3, "Scrap, Reprint and Fail QC")
        #expect(sheet.contains("guard let level = severity, !inspectorMissing else { return }"), "Return in the reason field is held as well")
        #expect(sheet.contains("severity: level"))

        let shop = try LockRound3Tests.source("Shop+Jobs.swift")
        #expect(!shop.contains(#"severity: String = "major""#), "a caller that does not say is refused, not recorded as major")
        #expect(shop.contains("failureType: String, severity: String, reason: String"))
        #expect(shop.contains("QcFailureBook.Failure(failureType: failureType, severity: severity,"))
        #expect(!shop.contains(#"severity: "major", reason"#), "no hard-coded severity left in the write")
    }
}

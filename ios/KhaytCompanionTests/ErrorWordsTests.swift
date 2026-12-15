import XCTest
@testable import KhaytCompanion

/// A request with no answer says so in plain words (UI review Dec 13, J7),
/// and Views never show an error's raw system text.
final class ErrorWordsTests: XCTestCase {

    private func url(_ code: URLError.Code, _ host: String = "192.168.1.42") -> URLError {
        URLError(code, userInfo: [NSURLErrorFailingURLErrorKey: URL(string: "https://\(host):3219/api/orders")!])
    }

    func testNeverLeftSaysNothingWasSaved() {
        for code in [URLError.Code.cannotConnectToHost, .cannotFindHost, .notConnectedToInternet, .secureConnectionFailed,
                     .serverCertificateUntrusted] {
            XCTAssertEqual(ErrorWords.say(url(code)), L10n.tr("error.mac_no_answer"), "\(code)")
            XCTAssertEqual(ErrorWords.say(KhaytAPIError.transport(url(code))), L10n.tr("error.mac_no_answer"), "wrapped \(code)")
        }
    }

    /// A timeout may have arrived (the lost-reply case): never "nothing was saved".
    func testNoAnswerInTimeDoesNotClaimNothingWasSaved() {
        for code in [URLError.Code.timedOut, .networkConnectionLost] {
            XCTAssertEqual(ErrorWords.say(url(code)), L10n.tr("error.mac_no_answer_maybe"), "\(code)")
        }
    }

    func testTheCloudIsNamedWhenTheRequestWentThere() {
        XCTAssertEqual(ErrorWords.transport(url(.cannotConnectToHost, "cloud.khayt.example"), cloudHost: "cloud.khayt.example"),
                       L10n.tr("error.cloud_no_answer"))
        XCTAssertEqual(ErrorWords.transport(url(.timedOut, "cloud.khayt.example"), cloudHost: "cloud.khayt.example"),
                       L10n.tr("error.cloud_no_answer_maybe"))
        XCTAssertEqual(ErrorWords.transport(url(.timedOut), cloudHost: "cloud.khayt.example"),
                       L10n.tr("error.mac_no_answer_maybe"), "the Mac's address: the Mac")
    }

    func testARefusalIsSaidAsToday() {
        XCTAssertEqual(ErrorWords.say(KhaytAPIError.server("This job was voided.")), "This job was voided.")
        XCTAssertEqual(ErrorWords.say(KhaytAPIError.unauthorized), L10n.tr("error.unauthorized"))
        XCTAssertEqual(ErrorWords.say(URLError(.userAuthenticationRequired)), L10n.tr("error.unauthorized"))
    }

    func testEveryWordIsInAllNineLanguages() {
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            for key in ["error.mac_no_answer", "error.mac_no_answer_maybe", "error.cloud_no_answer", "error.cloud_no_answer_maybe"] {
                XCTAssertNotEqual(L10n.tr(key, language: lang), key, "\(lang): \(key)")
            }
        }
    }

    /// Views say an error through `ErrorWords.say`, never its raw text.
    static let allowed: [String: String] = [:]

    func testViewsNeverShowRawErrorText() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 20)
        var found: [String] = []
        for file in files {
            let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
            for (i, line) in lines.enumerated() where line.contains(".localizedDescription") {
                let at = "\(file.lastPathComponent):\(i + 1)"
                if Self.allowed[at] == nil { found.append(at) }
            }
        }
        XCTAssertEqual(found, [], "say it through ErrorWords.say(error)")
    }
}

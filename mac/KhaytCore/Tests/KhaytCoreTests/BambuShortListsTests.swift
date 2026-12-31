import Foundation
import Testing
@testable import KhaytCore

/// `BambuShortLists` against the desktop's own cases (`lib/slicer-project.js studioListsShort`).
struct BambuShortListsTests {
    @Test("a project Bambu Studio's command line can't be trusted with: the shared cases")
    func vectors() throws {
        let data = try Data(contentsOf: InvoiceNumberOwedVectorTests.repo.appending(path: "test/fixtures/studio-lists-vectors.json"))
        guard case .object(let root) = try JSONValue.decode(JSONValue.self, from: data), case .array(let cases)? = root["cases"] else {
            Issue.record("no cases"); return
        }
        #expect(cases.count >= 44)
        for item in cases {
            guard let row = SendRuleVectorTests.object(item), case .bool(let refused)? = row["refused"] else {
                Issue.record("a case without its answer"); continue
            }
            let short = BambuShortLists.isShort(row["projectConfig"], slicer: SendRuleVectorTests.text(row["slicerPath"]) ?? "")
            #expect(short == refused, "\(SendRuleVectorTests.text(row["why"]) ?? "")")
        }
    }

    @Test("settings nobody can read are a reason too; none at all, or another file or slicer, are not")
    func unread() {
        let studio = "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio", member = "Metadata/project_settings.config"
        func why(_ project: JSONValue?, _ members: [String]?, _ slicer: String? = nil) -> BambuShortLists? {
            BambuShortLists.reason(project, members: members, slicer: slicer ?? studio)
        }
        #expect(why(nil, ["3D/3dmodel.model", member]) == .unread)
        #expect(why(.array([.number(1)]), [member.uppercased()]) == .unread)
        #expect(why(nil, []) == .unread, "not a 3MF inside")
        #expect(why(nil, ["3D/3dmodel.model"]) == nil)
        #expect(why(nil, nil) == nil, "an STL")
        #expect(why(nil, [member], "/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer") == nil)
    }
}

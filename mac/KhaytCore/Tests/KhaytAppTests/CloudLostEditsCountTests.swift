import Testing
import KhaytCore
@testable import KhaytApp

/// The cloud check's "changes made here were discarded" counts only those.
@MainActor
struct CloudLostEditsCountTests {
    @Test("another device's change that this Mac's copy replaced is not one lost here")
    func counted() {
        func lost(_ kind: JSONValue) -> Bool {
            CloudCheckSheet.isLostHere(.object(["collection": .string("printLog"), "id": .string("J1"), "kind": kind]))
        }
        #expect(!lost(.string("ours_over_incoming")))
        #expect(!lost(.string("id_collision")))
        #expect(lost(.string("remote_over_local_edit")))
        #expect(lost(.string("tie_over_local_edit")))
        #expect(lost(.string("delete_over_edit")))
        #expect(lost(.null))
    }
}

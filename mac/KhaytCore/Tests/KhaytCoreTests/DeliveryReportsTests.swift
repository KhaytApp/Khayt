import Foundation
import Testing
@testable import KhaytCore

/// Meta's report on a message is nobody's edit (`DeliveryReports`).
struct DeliveryReportsTests {
    typealias Record = DeliveryReports.Record

    static func client(_ status: String, message: String? = "wamid.1", _ change: (inout Record) -> Void = { _ in }) -> Record {
        var line: Record = ["text": .string("Your order is ready"), "status": .string(status), "statusAt": .string("2026-12-24T08:00:00.000Z")]
        if let message { line["messageId"] = .string(message) }
        if status == "failed" { line["errorCode"] = .number(131_026); line["errorTitle"] = .string("Undeliverable") }
        var r: Record = ["id": .string("C-1"), "name": .string("Sara"), "rev": .number(3), "commLog": .array([.object(line)])]
        change(&r)
        return r
    }

    @Test("the four fields and their order are the shared rule's")
    func theList() throws {
        #expect(DeliveryReports.fields == ["status", "statusAt", "errorCode", "errorTitle"])
        #expect(DeliveryReports.rank == ["sent": 1, "delivered": 2, "read": 3, "failed": 4])
    }

    @Test("a report alone is no edit; anything else on the customer is, a line Meta knows nothing of too")
    func whose() {
        for s in ["delivered", "read", "failed"] {
            #expect(DeliveryReports.only(Self.client(s), Self.client("sent") { $0["rev"] = .number(4) }))
        }
        #expect(!DeliveryReports.only(Self.client("read"), Self.client("sent") { $0["phone"] = .string("+966500000000") }))
        #expect(!DeliveryReports.only(Self.client("read"), Self.client("sent") { $0["commLog"] = .array([]) }))
        #expect(!DeliveryReports.only(Self.client("read", message: nil), Self.client("sent", message: nil)))
        #expect(!ModelReadings.only(Self.client("read"), Self.client("sent"), in: "printLog"))
    }

    @Test("after a merge the later report stays, and everything else is the merge's")
    func kept() {
        #expect(DeliveryReports.kept(Self.client("read"), on: Self.client("sent")) == Self.client("read"))
        #expect(DeliveryReports.kept(Self.client("delivered"), on: Self.client("failed")) == Self.client("failed"))
        #expect(DeliveryReports.kept(Self.client("failed"), on: Self.client("read")) == Self.client("failed"))
        let phoned = Self.client("sent") { $0["phone"] = .string("+966500000000"); $0["rev"] = .number(4) }
        #expect(DeliveryReports.kept(Self.client("read"), on: phoned) == Self.client("read") { $0["phone"] = .string("+966500000000"); $0["rev"] = .number(4) })
        #expect(DeliveryReports.kept(Self.client("read"), on: Self.client("sent", message: "wamid.2")) == Self.client("sent", message: "wamid.2"))
    }
}

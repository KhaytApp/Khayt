import XCTest
@testable import KhaytCompanion

/// C4 (Figma 455:249): the Jobs list's system search. Every word must be
/// found in the reference, the title or, when the phone shows customers,
/// who the job is for.
final class JobsSearchTests: XCTestCase {
    private func job(_ id: String, _ project: String?, _ client: String?, number: String? = nil) -> QueueOrder {
        var o = QueueOrder(id: id, project: project, client: client, status: "pending",
                           machine: nil, machineId: nil, dueDate: nil, priority: nil)
        o.jobNumber = number
        return o
    }

    func testAnEmptySearchKeepsEveryJob() {
        XCTAssertTrue(OrdersView.found(job("1", "Drone arm set", "Acme"), "", hidesClients: false))
        XCTAssertTrue(OrdersView.found(job("1", "Drone arm set", "Acme"), "   ", hidesClients: false))
    }

    func testEveryWordMustBeFoundAcrossTheFields() {
        let drone = job("1", "Drone arm set", "Acme Robotics", number: "S-1041")
        XCTAssertTrue(OrdersView.found(drone, "acme drone", hidesClients: false))
        XCTAssertTrue(OrdersView.found(drone, "s-1041", hidesClients: false))
        XCTAssertFalse(OrdersView.found(drone, "acme clips", hidesClients: false))
    }

    func testAccentsAndCaseAreIgnored() {
        let cafe = job("2", "Menu stands", "Noor Café")
        XCTAssertTrue(OrdersView.found(cafe, "CAFE", hidesClients: false))
    }

    func testArabicMarksAreIgnored() {
        let order = job("3", "مُجَسَّم", "ورشة")
        XCTAssertTrue(OrdersView.found(order, "مجسم", hidesClients: false))
    }

    /// A floor phone shows no customers, so a customer's name must not find
    /// their job there either.
    func testAFloorPhoneDoesNotSearchCustomers() {
        let drone = job("1", "Drone arm set", "Acme Robotics")
        XCTAssertFalse(OrdersView.found(drone, "acme", hidesClients: true))
        XCTAssertTrue(OrdersView.found(drone, "drone", hidesClients: true))
    }
}

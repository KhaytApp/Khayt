import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A sync, or the phone, changes the book while a sheet is open with something typed in it.
/// What was typed goes onto the record as the book holds it NOW, or the person is told:
/// never a record brought back, never a list quietly written over.
extension LibraryEditPerfTests {

    static func openSheetBook() -> [String: JSONValue] {
        var root = OrderToolsTests.book()
        root["printFiles"] = .array([])
        root["clients"] = .array([.object([
            "id": .string("C1"), "nameEn": .string("Sara"), "phone": .string("+9665"), "rev": .number(1),
            "addresses": .array([.object(["id": .string("A1"), "label": .string("Home"), "address": .string("Olaya 1")])]),
        ])])
        root["suppliers"] = .array([.object(["id": .string("S1"), "name": .string("Filament Co"), "phone": .string("0500"),
                                             "purchases": .array([]), "rev": .number(1)])])
        root["products"] = .array([.object([
            "id": .string("P1"), "nameEn": .string("Dragon"), "category": .string("Toys"), "rev": .number(1),
            "parts": .array([.object(["id": .string("PP1"), "name": .string("Body"), "printWeight": .number(100),
                                      "printTime": .number(2), "qty": .number(1)])]),
            "priceTiers": .array([.object(["label": .string("Wholesale"), "margin": .number(20)])]),
            "docs": .array([]), "priceOverride": .number(50), "defaultPrice": .number(50),
        ])])
        root[MessageTemplate.collection] = .array([.object(["id": .string("T1"), "name": .string("Ready"),
                                                            "body": .string("It is ready"), "rev": .number(1)])])
        root[MaintenanceTaskEdit.collection] = .array([.object([
            "id": .string("K1"), "machineId": .string("M1"), "name": .string("Oil"), "intervalHours": .number(100),
            "intervalDays": .null, "lastDoneHours": .number(0), "lastDoneAt": .string("2026-11-01T00:00:00.000Z")])])
        root["inventory"] = .array([.object(["id": .string("SP1"), "material": .string("PLA"), "weight": .number(1000),
                                             "cost": .number(90), "rev": .number(1)])])
        root["settings"] = .object(["currency": .string("SAR"), "lang": .string("en"), "locations": .array([
            .object(["id": .string("L1"), "name": .string("Main"), "address": .string("Olaya")])])])
        return root
    }

    /// Another device deletes a record, and this Mac has read the book again.
    @MainActor static func deletedElsewhere(_ shop: Shop, _ url: URL, _ collection: String, _ id: String) async throws {
        try elsewhere(url) { root in
            root[collection] = .array(Shop.rows(root, collection).filter { Shop.recordId($0) != id })
        }
        await shop.load(shop.source)
    }

    @MainActor static func changedElsewhere(_ shop: Shop, _ url: URL, _ collection: String, _ id: String,
                                            _ change: (inout [String: JSONValue]) -> Void) async throws {
        try elsewhere(url) { root in setField(&root, collection, id, change) }
        await shop.load(shop.source)
    }

    @MainActor static func gone(_ shop: Shop) -> String { shop.words.callIt("mac.record_gone") }

    // MARK: - Deleted elsewhere

    @Test("a customer erased elsewhere does not come back through an open sheet")
    @MainActor func erasedCustomerStaysErased() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(shop.clients.first { $0.id == "C1" })
            try await Self.deletedElsewhere(shop, url, "clients", "C1")
            shop.editingCustomer = opened
            var edit = CustomerSheet.opening(opened)
            edit.draft = edit.draft.with(\.email, "sara@example.com")
            await shop.saveCustomer(CustomerSheet.saving(edit), opened: opened)
            #expect(shop.moveProblem == Self.gone(shop))
            #expect(shop.editingCustomer != nil, "the sheet closed and took what was typed with it")
            let text = try String(contentsOf: url, encoding: .utf8)
            #expect(!text.contains("+9665") && !text.contains("sara@example.com"), "an erased customer is back in the book")
        }
    }

    @Test("a supplier deleted elsewhere is not added again by an open sheet")
    @MainActor func deletedSupplierStaysDeleted() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(shop.suppliers.first { $0.id == "S1" })
            try await Self.deletedElsewhere(shop, url, "suppliers", "S1")
            var edited = opened
            edited.notes = "Ships Sundays"
            await shop.saveSupplier(SupplierSheet.saving(edited, lead: SupplierSheet.leadText(edited)), opened: opened)
            #expect(shop.moveProblem == Self.gone(shop))
            let (_, root) = try StoreWriter.readBook(url)
            #expect(Shop.rows(root, "suppliers").isEmpty)
        }
    }

    @Test("a product deleted elsewhere is not added again by an open sheet")
    @MainActor func deletedProductStaysDeleted() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(await shop.productForEditing("P1"))
            try await Self.deletedElsewhere(shop, url, "products", "P1")
            var edited = opened
            edited.names["en"] = "Red dragon"
            await shop.saveProduct(edited, opened: opened)
            #expect(shop.moveProblem == Self.gone(shop))
            let (_, root) = try StoreWriter.readBook(url)
            #expect(Shop.rows(root, "products").isEmpty)
        }
    }

    @Test("a message template deleted elsewhere is not added again by an open sheet")
    @MainActor func deletedTemplateStaysDeleted() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            try await Self.deletedElsewhere(shop, url, MessageTemplate.collection, "T1")
            await shop.saveTemplate(id: "T1", name: "Ready", body: "Come and get it", opened: nil)
            #expect(shop.writeProblem == Self.gone(shop))
            let (_, root) = try StoreWriter.readBook(url)
            #expect(Shop.rows(root, MessageTemplate.collection).isEmpty)
        }
    }

    @Test("a maintenance task deleted elsewhere: the save says so")
    @MainActor func deletedTaskIsSaid() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            try await Self.deletedElsewhere(shop, url, MaintenanceTaskEdit.collection, "K1")
            await shop.editMaintenanceTask("K1", name: "Oil the rods", intervalHours: 80, intervalDays: 0, opened: nil)
            #expect(shop.writeProblem == Self.gone(shop))
        }
    }

    @Test("a spool deleted elsewhere: refused in words about the record, not about a job")
    @MainActor func deletedSpoolIsSaid() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            try await Self.deletedElsewhere(shop, url, "inventory", "SP1")
            await shop.saveSpool(["weight": .number(800)], id: "SP1", opened: ["weight": .number(1000)])
            #expect(shop.moveProblem == Self.gone(shop))
        }
    }

    // MARK: - Only what was typed

    @Test("a spool's weight taken off by a finished job stands when the sheet's weight was not touched; a typed one stands")
    @MainActor func spoolWeight() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened: [String: JSONValue] = ["material": .string("PLA"), "weight": .number(1000), "cost": .number(90)]
            try await Self.changedElsewhere(shop, url, "inventory", "SP1") { $0["weight"] = .number(760) }
            var input = opened
            input["cost"] = .number(95)
            await shop.saveSpool(input, id: "SP1", opened: opened)
            var now = try Self.diskRecord(url, "inventory", "SP1")
            #expect(now?["weight"] == .number(760), "the sheet put the old weight back")
            #expect(now?["cost"] == .number(95))
            input["weight"] = .number(700)
            await shop.saveSpool(input, id: "SP1", opened: opened)
            now = try Self.diskRecord(url, "inventory", "SP1")
            #expect(now?["weight"] == .number(700), "a weight a person typed is what they weighed")
        }
    }

    @Test("a location keeps the field another device changed, when it was not touched here")
    @MainActor func locationKeepsUntouched() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = ShopLocation(id: "L1", name: "Main", address: "Olaya")
            try Self.elsewhere(url) { root in
                guard case .object(var s)? = root["settings"] else { return }
                s["locations"] = .array([.object(["id": .string("L1"), "name": .string("Main"), "address": .string("Malaz")])])
                root["settings"] = .object(s)
            }
            await shop.load(shop.source)
            await shop.saveLocation(id: "L1", name: "Head office", address: "Olaya", opened: opened)
            #expect(shop.moveProblem == nil)
            let (_, root) = try StoreWriter.readBook(url)
            let place = Shop.rows(Shop.settings(root), "locations").first.flatMap(Shop.asObject)
            #expect(place?["name"] == .string("Head office"))
            #expect(place?["address"] == .string("Malaz"), "the sheet put the old address back")
        }
    }

    @Test("a request keeps the fields another device changed, and a request gone elsewhere is said")
    @MainActor func requestKeepsUntouched() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let stored = try #require(try Self.diskRecord(url, "waitingList", "W1"))
            let opened = IntakeSheet.fields(stored)
            try await Self.changedElsewhere(shop, url, "waitingList", "W1") { $0["priority"] = .string("urgent") }
            var typed = opened
            typed.notes = "Tall and green"
            #expect(await shop.saveIntake("W1", fields: typed.record, opened: opened.record) == nil)
            let now = try Self.diskRecord(url, "waitingList", "W1")
            #expect(now?["notes"] == .string("Tall and green"))
            #expect(now?["priority"] == .string("urgent"), "the form put the old priority back")
            try await Self.deletedElsewhere(shop, url, "waitingList", "W1")
            #expect(await shop.saveIntake("W1", fields: typed.record, opened: opened.record) == Self.gone(shop))
        }
    }

    // MARK: - The same list on both sides

    static func part(_ id: String, _ name: String, grams: Double = 120) -> JSONValue {
        .object(["id": .string(id), "name": .string(name), "printWeight": .number(grams), "qty": .number(1)])
    }

    @Test("a job's parts changed here and elsewhere: refused, nothing of the save is written")
    @MainActor func jobPartsClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(try Self.diskRecord(url, "printLog", "ORD-1"))["parts"]
            try await Self.changedElsewhere(shop, url, "printLog", "ORD-1") {
                $0["parts"] = .array([Self.part("P1", "Shade"), Self.part("P2", "Base")])
            }
            var save = Shop.JobSave()
            save.fields = ["project": .string("Lamp 2")]
            save.parts = [Self.part("P1", "Shade, tall")]
            save.openedParts = opened
            #expect(await shop.saveJob("ORD-1", save) == false)
            #expect(shop.moveProblem == ListClash.sentence(.parts, shop.words))
            let now = try #require(try Self.diskRecord(url, "printLog", "ORD-1"))
            #expect(ListClash.rows(now["parts"]).count == 2, "a part added on another device was dropped")
            #expect(now["project"] == .string("Lamp"), "half of the sheet was saved")
        }
    }

    @Test("a print's own progress on a part is not a change of the list")
    @MainActor func jobPartProgressIsNoClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(try Self.diskRecord(url, "printLog", "ORD-1"))["parts"]
            try await Self.changedElsewhere(shop, url, "printLog", "ORD-1") {
                guard case .array(var rows)? = $0["parts"], case .object(var p) = rows[0] else { return }
                p["printedQty"] = .number(1)
                rows[0] = .object(p)
                $0["parts"] = .array(rows)
            }
            var save = Shop.JobSave()
            save.parts = [Self.part("P1", "Shade, tall")]
            save.openedParts = opened
            #expect(await shop.saveJob("ORD-1", save), Comment(rawValue: shop.moveProblem ?? "-"))
        }
    }

    @Test("a job's extra lines and tags changed here and elsewhere: refused; changed only here: saved")
    @MainActor func orderListsClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = OrderDetailsSheet.lists(OrderDetailsSheet.opening(
                try #require(try Self.diskRecord(url, "printLog", "ORD-1"))))
            let mine: JSONValue = .array([.object(["id": .string("EL1"), "label": .string("Paint"), "amount": .number(10)])])
            try await Self.changedElsewhere(shop, url, "printLog", "ORD-1") {
                $0["extraLines"] = .array([.object(["id": .string("EL9"), "label": .string("Rush"), "amount": .number(30)])])
                $0["tags"] = .array([.string("gift")])
            }
            #expect(await shop.editOrderDetails("ORD-1", fields: ["extraLines": mine], opened: opened) == false)
            #expect(shop.moveProblem == ListClash.sentence(.lines, shop.words))
            #expect(await shop.editOrderDetails("ORD-1", fields: ["tags": .string("blue")], opened: opened) == false)
            #expect(shop.moveProblem == ListClash.sentence(.tags, shop.words))
            #expect(await shop.editOrderDetails("ORD-1", fields: ["notes": .string("Ring first")], opened: opened))
            let now = try #require(try Self.diskRecord(url, "printLog", "ORD-1"))
            #expect(now["tags"] == .array([.string("gift")]))
            #expect(now["notes"] == .string("Ring first"))
        }
    }

    @Test("a payment plan changed elsewhere: not written over, and no payment goes onto a row it no longer shows")
    @MainActor func planClash() async throws {
        func row(_ id: String, _ amount: Double, _ due: String) -> JSONValue {
            .object(["id": .string(id), "amount": .number(amount), "dueDate": .string(due), "paid": .bool(false)])
        }
        var root = Self.openSheetBook()
        root["printLog"] = .array([.object([
            "id": .string("I"), "status": .string("pending"), "price": .number(1000), "paidAmount": .number(0),
            "paymentStatus": .string("unpaid"), "instalmentBase": .number(0),
            "instalments": .array([row("A", 400, "2027-01-01"), row("B", 600, "2027-02-01")])])])
        try await withPerfBook(root) { shop, url in
            let context = try #require(await shop.planContext("I"))
            let opened = PaymentPlanRules.rows(context.before)
            var rows = PlanDraftRow.rows(of: context.before)
            let theirs: JSONValue = .array([row("A", 500, "2027-01-01"), row("B", 500, "2027-02-01")])
            try await Self.changedElsewhere(shop, url, "printLog", "I") { $0["instalments"] = theirs }
            let said = ListClash.sentence(.plan, shop.words)
            let announced = shop.paymentsAnnounced

            #expect(await shop.recordPlanRow("I", rows: rows, rowId: .string("A"), method: "cash",
                                             paidAt: "2026-12-25", opened: opened) == false)
            #expect(shop.moveProblem == said)
            #expect(await shop.coverPlanRow("I", rows: rows, rowId: .string("A"), opened: opened) == false)
            #expect(shop.moveProblem == said)
            #expect(await shop.savePlan("I", rows: rows, opened: opened), "nothing was typed, so nothing is refused")
            var now = try #require(try Self.diskRecord(url, "printLog", "I"))
            #expect(now["instalments"] == theirs, "an untouched sheet put the old plan back")

            rows[0].dueDate = "2027-01-15"
            #expect(await shop.savePlan("I", rows: rows, opened: opened) == false)
            #expect(shop.moveProblem == said)
            now = try #require(try Self.diskRecord(url, "printLog", "I"))
            #expect(now["instalments"] == theirs)
            #expect(now["paidAmount"] == .number(0))
            #expect(ListClash.rows(now["payments"]).isEmpty && now["invoiceNumber"] == nil,
                    "a refused payment left something behind")
            #expect(shop.paymentsAnnounced == announced)

            // Closed and opened again: the payment is taken at once, on the row as it is now.
            let again = try #require(await shop.planContext("I"))
            #expect(await shop.recordPlanRow("I", rows: PlanDraftRow.rows(of: again.before), rowId: .string("A"),
                                             method: "cash", paidAt: "2026-12-25",
                                             opened: PaymentPlanRules.rows(again.before)),
                    Comment(rawValue: shop.moveProblem ?? "-"))
            now = try #require(try Self.diskRecord(url, "printLog", "I"))
            #expect(now["paidAmount"] == .number(500))
        }
    }

    @Test("a customer's addresses changed here and elsewhere: refused; untouched here, theirs stay")
    @MainActor func addressesClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(shop.clients.first { $0.id == "C1" })
            try await Self.changedElsewhere(shop, url, "clients", "C1") {
                $0["addresses"] = .array(ListClash.rows($0["addresses"])
                    + [.object(["id": .string("A2"), "label": .string("Work"), "address": .string("Malaz 2")])])
            }
            var edit = CustomerSheet.opening(opened)
            edit.addresses[0].address = "Olaya 7"
            await shop.saveCustomer(CustomerSheet.saving(edit), opened: opened)
            #expect(shop.moveProblem == ListClash.sentence(.addresses, shop.words))
            var other = CustomerSheet.opening(opened)
            other.draft = other.draft.with(\.email, "sara@example.com")
            await shop.saveCustomer(CustomerSheet.saving(other), opened: opened)
            #expect(shop.moveProblem == nil)
            let now = try #require(try Self.diskRecord(url, "clients", "C1"))
            #expect(ListClash.rows(now["addresses"]).count == 2)
            #expect(now["email"] == .string("sara@example.com"))
        }
    }

    @Test("a product's parts or tiers changed here and elsewhere: refused; untouched here, theirs stay")
    @MainActor func productListsClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(await shop.productForEditing("P1"))
            try await Self.changedElsewhere(shop, url, "products", "P1") {
                $0["parts"] = .array(ListClash.rows($0["parts"]) + [Self.part("PP2", "Wing", grams: 30)])
                $0["priceTiers"] = .array([.object(["label": .string("Wholesale"), "margin": .number(15)])])
            }
            @MainActor func save(_ change: (inout ProductSheet.Opened) -> Void) async {
                var sheet = ProductSheet.opening(opened)
                change(&sheet)
                let sent = ProductSheet.payload(sheet, spools: shop.spools)
                await shop.saveProduct(sent.product, parts: sent.parts, tiers: sent.tiers, docs: sent.docs, opened: opened)
            }
            await save { $0.parts[0].grams = "140" }
            #expect(shop.moveProblem == ListClash.sentence(.parts, shop.words))
            await save { $0.tiers[0].margin = 30 }
            #expect(shop.moveProblem == ListClash.sentence(.tiers, shop.words))
            await save { $0.draft.names["en"] = "Red dragon" }
            #expect(shop.moveProblem == nil, Comment(rawValue: shop.moveProblem ?? "-"))
            let now = try #require(try Self.diskRecord(url, "products", "P1"))
            #expect(now["nameEn"] == .string("Red dragon"))
            #expect(ListClash.rows(now["parts"]).count == 2, "a part added on another device was dropped")
        }
    }

    @Test("a printer's loaded colours changed here and elsewhere: refused; untouched here, theirs stay")
    @MainActor func loadedColoursClash() async throws {
        let engine = try KhaytEngine()
        func machine(_ hex: String) -> JSONValue {
            .object(["id": .string("M1"), "name": .string("Bench"), "type": .string("fdm"), "maxColors": .number(4),
                     "loaded": .array([.object(["slot": .number(0), "hex": .string(hex), "material": .string("PLA")])])])
        }
        func loaded(_ hex: String) throws -> JSONValue { try #require(LoadedRow.input(of: machine(hex))) }
        let red = try loaded("#FF0000"), blue = try loaded("#0000FF"), green = try loaded("#00FF00")
        #expect(red != blue)
        var root: [String: JSONValue] = ["machines": .array([machine("#0000FF")]), "settings": .object([:])]
        let before = root
        var refused = false
        do {
            try await Shop.writeMachine(into: &root, input: ["name": .string("Bench"), "loaded": green], id: "M1",
                                        catalogId: nil, opened: ["name": .string("Bench"), "loaded": red],
                                        engine: engine, newId: "X")
        } catch Shop.MachineRefused.coloursChanged { refused = true }
        #expect(refused)
        #expect(root == before)
        try await Shop.writeMachine(into: &root, input: ["name": .string("Bench 2"), "loaded": red], id: "M1",
                                    catalogId: nil, opened: ["name": .string("Bench"), "loaded": red],
                                    engine: engine, newId: "X")
        let now = try #require(Shop.rows(root, "machines").first)
        #expect(Shop.asObject(now)?["name"] == .string("Bench 2"))
        #expect(LoadedRow.input(of: now) == blue, "the sheet put the old colour back")
    }

    @Test("a product's pictures: one added elsewhere stays when none was touched here, and both touched is refused")
    @MainActor func productPicturesClash() async throws {
        try await withPerfBook(Self.openSheetBook()) { shop, url in
            let opened = try #require(await shop.productForEditing("P1"))
            let read = await shop.pictures(of: "P1")
            try await Self.changedElsewhere(shop, url, "products", "P1") {
                $0["images"] = .array([.object(["id": .string("IMG1"), "path": .string("p1.jpg"),
                                                "thumbnail": .string("data:image/png;base64,AA==")])])
            }
            await shop.saveProduct(opened, pictures: read, opened: opened, openedPictures: read)
            #expect(shop.moveProblem == nil, Comment(rawValue: shop.moveProblem ?? "-"))
            var now = try #require(try Self.diskRecord(url, "products", "P1"))
            #expect(ListClash.rows(now["images"]).count == 1, "a picture added on another device was dropped")
            let mine = StagedPicture(id: "IMG2", kind: "", caption: "", thumbnail: "data:image/png;base64,AQ==",
                                     path: "p2.jpg", bytes: nil)
            await shop.saveProduct(opened, pictures: read + [mine], opened: opened, openedPictures: read)
            #expect(shop.moveProblem == ListClash.sentence(.pictures, shop.words))
            now = try #require(try Self.diskRecord(url, "products", "P1"))
            #expect(ListClash.rows(now["images"]).count == 1)
        }
    }
}

/// The rule itself, and that every sheet hands over what it opened with.
struct ListClashTests {

    @Test("changed on both sides to different things, and only then")
    func rule() {
        let a: JSONValue = .array([.string("a")]), b: JSONValue = .array([.string("b")]), c: JSONValue = .array([.string("c")])
        #expect(ListClash.clashes(opened: a, typed: b, stored: c))
        #expect(!ListClash.clashes(opened: a, typed: b, stored: a))
        #expect(!ListClash.clashes(opened: a, typed: a, stored: c))
        #expect(!ListClash.clashes(opened: a, typed: b, stored: b))
        #expect(!ListClash.clashes(opened: nil, typed: .array([]), stored: .null))
    }

    @Test("each sheet passes what it opened with")
    @MainActor func wired() throws {
        let app = PrinterFinderTests.repoRoot.appending(path: "mac/KhaytCore/Sources/KhaytApp")
        func has(_ file: String, _ text: String) throws {
            let source = try String(contentsOf: app.appending(path: file), encoding: .utf8)
            #expect(source.contains(text), "\(file) no longer passes what it opened with")
        }
        try has("JobSheet.swift", "save.openedParts = openedRawParts")
        try has("OrderDetailsSheet.swift", "opened: openedLists)")
        try has("PaymentPlanSheet.swift", "await shop.savePlan(job.id, rows: rows, opened: openedRows)")
        try has("PaymentPlanSheet.swift", "opened: openedRows) }")
        try has("ProductSheet.swift", "openedPictures: isNew ? nil : openedPictures)")
        try has("IntakeSheet.swift", "shop.saveIntake(id, fields: fields, opened: opened)")
        try has("LocationsSection.swift", "opened: location.id.isEmpty ? nil : location)")
    }
}

import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// Two copies that say the same but for `rev` and `updatedAt`: nothing of a person's is lost, nothing is kept.
/// Everything else on a customer or a library model still is, and a job's copy is kept as it always was
/// (Dev Hub, Dec 24 2026).
struct OnlyTheVersionTests {
    typealias Record = [String: JSONValue]

    static let customer: Record = [
        "id": .string("C1"), "name": .string("Huda"), "rev": .number(8), "updatedAt": .string("2026-12-24T10:00:00.000Z"),
        "address": .object(["city": .string("Riyadh"), "street": .object(["name": .string("Olaya"), "no": .number(4)])]),
        "tags": .array([.string("vip")]),
        "commLog": .array([.object(["messageId": .string("wamid.1"), "text": .string("Ready"), "status": .string("sent")]),
                           .object(["text": .string("Called her"), "status": .string("done")])])]
    static let model: Record = [
        "id": .string("PF-1"), "name": .string("Lantern"), "rev": .number(8), "updatedAt": .string("2026-12-24T10:00:00.000Z"),
        "contentHash": .string("aa"), "sourceFile": .object(["name": .string("m.3mf"), "ext": .string("3mf")]),
        "parsed": .object(["printTimeMins": .number(60), "platesRead": .number(2), "myNote": .string("by hand")]),
        "versions": .array([.object(["id": .string("v1"), "label": .string("First"), "parsed": .object(["platesRead": .number(2)])])])]
    static let job: Record = [
        "id": .string("J1"), "project": .string("Sign"), "rev": .number(8), "updatedAt": .string("2026-12-24T10:00:00.000Z")]
    static let copies: [(String, Record)] = [("clients", customer), ("printFiles", model)]

    static func newer(_ r: Record, _ change: (inout Record) -> Void = { _ in }) -> Record {
        var r = r
        r["rev"] = .number(9); r["updatedAt"] = .string("2026-12-24T11:00:00.000Z")
        change(&r)
        return r
    }
    static func nested(_ r: inout Record, _ path: [String], _ v: JSONValue?) {
        guard let k = path.first else { return }
        guard path.count > 1 else { r[k] = v; return }
        guard case .object(var inner)? = r[k] else { Issue.record("no \(k)"); return }
        nested(&inner, Array(path.dropFirst()), v)
        r[k] = .object(inner)
    }
    static func book(_ c: String, _ rows: [Record]) -> Record { [c: .array(rows.map(JSONValue.object))] }

    /// What each road keeps when `theirs` takes the place of `mine`: a phone's stale write (sent twice), a merge's
    /// own conflict, and a tie.
    static func kept(_ c: String, _ mine: Record, _ theirs: Record?) -> [String: [SyncLoss]] {
        let before = book(c, [mine]), after = book(c, theirs.map { [$0] } ?? [])
        let delta = JSONValue.object(["collection": .string(c), "record": .object(theirs ?? mine), "baseRev": .number(6)])
        func conflict(_ kind: String) -> JSONValue {
            .object(["collection": .string(c), "id": mine["id"] ?? .null, "kind": .string(kind), "discarded": .object(mine)])
        }
        return ["phone": SyncLosses.staleReplacements(before: before, after: after, payload: ["deltas": .array([delta, delta])], already: []),
                "merge": SyncLosses.compute(before: before, after: after, conflicts: [conflict("remote_over_local_edit")]),
                "tie": SyncLosses.compute(before: before, after: after, conflicts: [conflict("tie_over_local_edit")])]
    }
    static func keptOnce(_ c: String, _ mine: Record, _ theirs: Record, _ what: String) {
        for (road, losses) in kept(c, mine, theirs) {
            #expect(losses.count == 1, "\(c), \(what), \(road)")
            #expect(losses.first?.kind == .replaced, "\(c), \(what), \(road)")
            #expect(losses.first?.record == .object(mine), "\(c), \(what), \(road)")
            #expect(losses.first?.replacedBy == .object(theirs), "\(c), \(what), \(road)")
        }
    }

    @Test("a customer or a model whose copies differ in rev and updatedAt alone: nothing kept")
    func versionAlone() {
        for (c, r) in Self.copies {
            for (road, losses) in Self.kept(c, r, Self.newer(r)) { #expect(losses.isEmpty, "\(c), \(road)") }
            let bare: Record = ["id": .string("X"), "rev": .number(8)]
            for (road, losses) in Self.kept(c, bare, Self.newer(bare)) { #expect(losses.isEmpty, "\(c), bare, \(road)") }
        }
    }

    @Test("one real field differs, at the top, inside, added or taken away: kept once, with both copies")
    func realField() {
        for (c, r) in Self.copies {
            Self.keptOnce(c, r, Self.newer(r) { $0["name"] = .string("Another") }, "name")
            Self.keptOnce(c, r, Self.newer(r) { $0["name"] = nil }, "name gone")
            Self.keptOnce(c, r, Self.newer(r) { $0["fieldFromNextYear"] = .string("x") }, "unknown field")
            Self.keptOnce(c, r, Self.newer(r) { $0["deleted"] = .bool(true) }, "a mark on the record")
        }
        let me = Self.customer, file = Self.model
        Self.keptOnce("clients", me, Self.newer(me) { Self.nested(&$0, ["address", "street", "no"], .number(5)) }, "address.street.no")
        Self.keptOnce("clients", me, Self.newer(me) { $0["tags"] = .array([]) }, "tags")
        Self.keptOnce("clients", me, Self.newer(me) {
            $0["commLog"] = .array([.object(["messageId": .string("wamid.1"), "text": .string("Ready"), "status": .string("sent")]),
                                    .object(["text": .string("Called her"), "status": .string("open")])])
        }, "a log line of the shop's own")
        Self.keptOnce("printFiles", file, Self.newer(file) { Self.nested(&$0, ["parsed", "myNote"], .string("other")) }, "parsed.myNote")
        Self.keptOnce("printFiles", file, Self.newer(file) { Self.nested(&$0, ["sourceFile", "name"], .string("n.3mf")) }, "sourceFile.name")
        Self.keptOnce("printFiles", file, Self.newer(file) {
            $0["versions"] = .array([.object(["id": .string("v1"), "label": .string("Second"), "parsed": .object(["platesRead": .number(2)])])])
        }, "versions[0].label")
    }

    @Test("deleted on one side: a copy taken off is kept, an edit a delete kept out too, whatever the versions")
    func deletion() {
        for (c, r) in Self.copies {
            var after = Self.book(c, [])
            after["tombstones"] = .array([.object(["collection": .string(c), "id": r["id"] ?? .null, "rev": .number(9)])])
            let gone = SyncLosses.compute(before: Self.book(c, [r]), after: after, conflicts: [])
            #expect(gone.map(\.kind) == [.removed], "\(c)")
            #expect(gone.first?.record == .object(r), "\(c)")

            var before = Self.book(c, [])
            before["tombstones"] = after["tombstones"]
            let over = JSONValue.object(["collection": .string(c), "id": r["id"] ?? .null, "kind": .string("delete_over_edit"),
                                         "discarded": .object(Self.newer(r))])
            let out = SyncLosses.compute(before: before, after: before, conflicts: [over])
            #expect(out.map(\.kind) == [.keptDeleted], "\(c)")
            #expect(out.first?.record == .object(Self.newer(r)), "\(c)")
        }
    }

    @Test("a job's copy is kept as before: with a payment or a refund the money is named, and one that differs in its version alone is still kept")
    func jobs() {
        var paid = Self.job
        paid["paidAmount"] = .number(100)
        paid["paymentLog"] = .array([.object(["amount": .number(100), "at": .string("2026-12-24"), "method": .string("cash")])])
        var refunded = paid
        refunded["overpaid"] = .object(["amount": .number(0), "refunds": .array([
            .object(["amount": .number(40), "at": .string("2026-12-24"), "method": .string("cash")])])])
        for (what, mine, theirs) in [("payment", paid, Self.newer(Self.job)), ("refund", refunded, Self.newer(paid))] {
            Self.keptOnce("printLog", mine, theirs, what)
            let before = Self.book("printLog", [mine]), after = Self.book("printLog", [theirs])
            let quiet = SyncLosses.ownMoney([], before: before, after: after)
            #expect(quiet.count == 1, "\(what): found without any conflict")
            #expect(quiet.first?.money?.isEmpty == false, "\(what)")
            for (road, losses) in Self.kept("printLog", mine, theirs) {
                let told = SyncLosses.ownMoney(losses, before: before, after: after)
                #expect(told.count == 1, "\(what), \(road)")
                #expect(told.first?.money == quiet.first?.money, "\(what), \(road)")
                #expect(told.first?.record == .object(mine), "\(what), \(road)")
            }
        }
        #expect(SyncLosses.ownMoney([], before: Self.book("printLog", [paid]), after: Self.book("printLog", [Self.newer(Self.job)]))
            .first?.money?.map(\.amount) == [100])
        let back = SyncLosses.ownMoney([], before: Self.book("printLog", [refunded]), after: Self.book("printLog", [Self.newer(paid)]))
        #expect(back.first?.money?.map(\.amount) == [40])
        #expect(back.first?.money?.map(\.type) == ["refund"])
        Self.keptOnce("printLog", paid, Self.newer(paid), "version alone")
        let bare: Record = ["id": .string("X"), "rev": .number(8)]
        Self.keptOnce("printLog", bare, Self.newer(bare), "bare, version alone")
    }
}

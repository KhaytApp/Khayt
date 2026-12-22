import Foundation

/// A phone's purchase orders: checked, or not taken (Fable, #3500).
///
/// A batch that writes a purchase order is a Receive (or a raise, or a
/// delete): the order, the stock it lands on and its expense, together. Folded
/// in part it is wrong in a way nobody sees: the spool topped up and the
/// expense booked while the order, skipped as stale or deleted here, still
/// says nothing arrived. So it is taken only from a phone that reads the
/// answers that keep it whole:
///
/// - `handlesStale` AND `handlesRefused`, else 409
///   `{error:'po_unchecked', reason:'no_handles'}`;
/// - a `baseRev` on every record the book holds or has deleted (a tombstone),
///   and on every purchase-order delete, else 409
///   `{error:'po_unchecked', reason:'no_base_rev', records:[{collection,id}]}`.
///   A record the phone minted carries none.
///
/// Then the stale and refused checks every phone batch gets
/// (`Shop.refuseIfRefusedOrStale`) do the rest. And an unsafe id anywhere in
/// such a batch refuses it whole (`unsafeIdBody`), where another batch has the
/// record left out and named.
///
/// `lib/lan-store-deltas.js purchaseOrderRefusal` / `touchesPurchaseOrders`, in
/// Swift; both are held to `test/fixtures/po-phone-write-vectors.json`. In
/// KhaytCore so the phone can ask the same question before it sends. Pure.
public enum PurchaseOrderBatch {

    static let collection = "purchaseOrders"
    /// Judged by their own door (`LedgerDoor`), never here.
    static let ledger: Set<String> = ["stockMoves", "stockSuperseded"]

    /// Does the batch write a purchase order (a record or a delete)?
    public static func touches(_ payload: [String: JSONValue]) -> Bool {
        func named(_ v: JSONValue) -> Bool {
            if case .object(let o) = v, case .string(let c)? = o["collection"] { return c == collection }
            return false
        }
        if case .array(let d)? = payload["deltas"], d.contains(where: named) { return true }
        if case .array(let t)? = payload["tombstones"], t.contains(where: named) { return true }
        return false
    }

    /// The 409 body for a purchase-order batch that cannot be checked, or nil.
    public static func refusal(_ payload: [String: JSONValue], root: [String: JSONValue]) -> JSONValue? {
        guard touches(payload) else { return nil }
        guard payload["handlesStale"] == .bool(true), payload["handlesRefused"] == .bool(true) else {
            return .object(["error": .string("po_unchecked"), "reason": .string("no_handles")])
        }
        var maps: [String: Set<String>] = [:]
        func held(_ c: String, _ id: String) -> Bool {
            if maps[c] == nil {
                var ids = Set<String>()
                if case .array(let rows)? = root[c] {
                    for row in rows { if case .object(let o) = row, case .string(let rid)? = o["id"] { ids.insert(rid) } }
                }
                maps[c] = ids
            }
            return maps[c]!.contains(id)
        }
        var gone = Set<String>()
        if case .array(let tombs)? = root["tombstones"] {
            for t in tombs {
                if case .object(let o) = t, case .string(let c)? = o["collection"], case .string(let id)? = o["id"] {
                    gone.insert(c + ":" + id)
                }
            }
        }
        func noBase(_ o: [String: JSONValue]) -> Bool { o["baseRev"] == nil || o["baseRev"] == .null }
        var records: [JSONValue] = []
        func name(_ c: String, _ id: String) -> JSONValue { .object(["collection": .string(c), "id": .string(id)]) }
        if case .array(let deltas)? = payload["deltas"] {
            for d in deltas {
                guard case .object(let o) = d, case .string(let c)? = o["collection"], !ledger.contains(c),
                      case .object(let rec)? = o["record"], case .string(let id)? = rec["id"], noBase(o) else { continue }
                if held(c, id) || gone.contains(c + ":" + id) { records.append(name(c, id)) }
            }
        }
        if case .array(let tombs)? = payload["tombstones"] {
            for t in tombs {
                guard case .object(let o) = t, o["collection"] == .string(collection),
                      case .string(let id)? = o["id"], noBase(o) else { continue }
                records.append(name(collection, id))
            }
        }
        guard !records.isEmpty else { return nil }
        return .object(["error": .string("po_unchecked"), "reason": .string("no_base_rev"), "records": .array(records)])
    }

    /// `409 {error:'unsafe_id', idRefused}`: what the route answers when a
    /// purchase-order batch carries an id that cannot be carried safely.
    public static func unsafeIdBody(_ idRefused: [JSONValue]) -> JSONValue {
        .object(["error": .string("unsafe_id"), "idRefused": .array(idRefused)])
    }
}

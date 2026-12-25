import Foundation

/// What Khayt works out by itself for a library model: its own notes, not a person's work.
///
/// They are written without raising the record's version, so they never go up. At the next merge both
/// copies have one version and different content, the tie rule takes the cloud's, and the note is gone,
/// told to the shop as "replaced", and worked out again at the next launch: about 2,000 models each time
/// (beta.49, Dec 24 2026). So after a merge a record keeps its own newer readings, still without a new
/// version, and a difference in nothing else is no loss.
///
/// Everything not named here is a person's, a field nobody has heard of too.
///
/// The same for what Meta reports about a WhatsApp message on a customer's log (`DeliveryReports`).
public enum ModelReadings {
    public typealias Record = [String: JSONValue]

    /// This Mac looked for the model's photo. It says nothing about the file, so any file will do.
    static let looked = "photoLookedFor"
    /// Read out of the model's file by the colour and shape readers (`DERIVED`, lib/sync.js).
    static let colours: Set<String> = ["colors", "swapCount", "swapsKnown", "coloursReader",
                                       "coloursUnreadBudget", "coloursUnreadFile"]
    static let shape = "geometryReader"
    /// In `parsed`. Neither app has a field that writes there: every value comes from reading the file
    /// (the desktop's readers, renderer/printfiles.js; `SlicerFigures` here). Choosing another version or
    /// another main file changes them too, and then `files`, `sourceFile` or `activeVersionId` say so.
    static let figures: Set<String> = ["printTimeMins", "filamentGrams", "filamentType"]
    static let inParsed: Set<String> = figures.union(["platesRead", "plateScan", "plates", "filaments", "slicer",
                                                      "triangleCount", "volumeMm3", "bbox",
                                                      // Where the figures came from, and the slicer's own price
                                                      // for the filament, all out of the file (lib/model-intake.js).
                                                      "source", "exact", "filamentCost"])
    /// Which file the readings are of, besides its content: the desktop keeps `contentHash` when another file
    /// or version becomes the main one, and clears the readings.
    static let which = ["files", "sourceFile", "activeVersionId"]

    /// Do two copies of a record differ in nothing but what Khayt or Meta noted on it?
    public static func only(_ a: Record, _ b: Record, in collection: String) -> Bool {
        switch collection {
        case "printFiles": only(a, b)
        case "clients": DeliveryReports.only(a, b)
        default: false
        }
    }

    /// Do two copies of a library model differ in nothing but these?
    public static func only(_ a: Record, _ b: Record) -> Bool {
        let same = sameFile(a, b)
        for k in Set(a.keys).union(b.keys) where k != "rev" && k != "updatedAt" && value(a[k]) != value(b[k]) {
            if k == looked { continue }
            guard same else { return false }
            if k == "parsed" {
                guard let x = rest(a[k]), let y = rest(b[k]), x == y else { return false }
            } else if k == "versions" {
                guard versions(a[k]) == versions(b[k]) else { return false }
            } else if !colours.contains(k), k != shape { return false }
        }
        return true
    }

    /// The copy a merge left, with this book's own readings where they are newer.
    public static func kept(_ mine: Record, on merged: Record) -> Record {
        var out = merged
        if value(merged[looked]) == nil, let at = value(mine[looked]) { out[looked] = at }
        guard sameFile(mine, merged) else { return out }

        var tookFigures = false
        let had = object(mine["parsed"]) ?? [:], got = object(merged["parsed"]) ?? [:]
        if number(had["platesRead"]) > number(got["platesRead"]),
           sameEdit(mine, merged) || figures.allSatisfy({ value(had[$0]) == value(got[$0]) }) {
            var parsed = got
            for k in inParsed { if let v = had[k] { parsed[k] = v } }
            out["parsed"] = .object(parsed)
            tookFigures = true
        }
        // The later reader; of two alike, the one that could read the paint. The colours' grams come from the
        // figures, and go with them.
        let a = number(mine["coloursReader"]), b = number(merged["coloursReader"])
        if a > b || (a == b && (better(mine, than: merged) || (tookFigures && sameEdit(mine, merged)))) {
            for k in colours { out[k] = mine[k] }
        }
        if value(mine["geometryKey"]) == value(merged["geometryKey"]), number(mine[shape]) > number(merged[shape]) {
            out[shape] = mine[shape]
        }
        return out
    }

    /// The same for a whole book after a merge.
    public static func keep(from before: Record, in after: inout Record) {
        keep("printFiles", from: before, in: &after) { kept($0, on: $1) }
        keep("clients", from: before, in: &after) { DeliveryReports.kept($0, on: $1) }
    }

    private static func keep(_ collection: String, from before: Record, in after: inout Record, _ kept: (Record, Record) -> Record) {
        guard case .array(let was)? = before[collection], case .array(var rows)? = after[collection], was != rows else { return }
        var mine: [String: Record] = [:]
        for case .object(let r) in was { if case .string(let id)? = r["id"], mine[id] == nil { mine[id] = r } }
        for (i, row) in rows.enumerated() {
            guard case .object(let r) = row, case .string(let id)? = r["id"], let m = mine[id], m != r else { continue }
            let next = kept(m, r)
            if next != r { rows[i] = .object(next) }
        }
        after[collection] = .array(rows)
    }

    // MARK: -

    /// What `parsed` holds beside the readings; nil when it is not an object at all.
    private static func rest(_ v: JSONValue?) -> Record? {
        object(v)?.filter { !inParsed.contains($0.key) && $0.value != .null }
    }

    /// Each version repeats its file's figures.
    private static func versions(_ v: JSONValue?) -> JSONValue? {
        guard case .array(let all)? = v else { return value(v) }
        return .array(all.map { one in
            guard case .object(var o) = one, let left = rest(o["parsed"]) else { return one }
            o["parsed"] = left.isEmpty ? nil : .object(left)
            return .object(o)
        })
    }

    /// By content, never by name or place; not known is not the same.
    private static func sameFile(_ a: Record, _ b: Record) -> Bool {
        guard case .string(let x)? = a["contentHash"], !x.isEmpty else { return false }
        return b["contentHash"] == .string(x) && which.allSatisfy { value(a[$0]) == value(b[$0]) }
    }

    private static func sameEdit(_ a: Record, _ b: Record) -> Bool {
        guard ReplacedByOurs.rev(a) == ReplacedByOurs.rev(b), case .string(let at)? = a["updatedAt"], !at.isEmpty else { return false }
        return b["updatedAt"] == .string(at)
    }

    /// Read alike: a full read before one that ran out of room, then the one with more room (`derivedWins`).
    private static func better(_ a: Record, than b: Record) -> Bool {
        func unread(_ r: Record) -> Bool { value(r["coloursUnreadBudget"]) != nil || value(r["coloursUnreadFile"]) != nil }
        if unread(a) != unread(b) { return !unread(a) && number(a["coloursReader"]) > 0 }
        return unread(a) && number(a["coloursUnreadBudget"]) > number(b["coloursUnreadBudget"])
    }

    /// Missing and null say the same.
    private static func value(_ v: JSONValue?) -> JSONValue? { v == .null ? nil : v }
    private static func object(_ v: JSONValue?) -> Record? {
        switch v { case .object(let o)?: o; case nil, .null?: [:]; default: nil }
    }
    /// `platesRead` was `true` before it was a number.
    private static func number(_ v: JSONValue?) -> Double {
        switch v { case .number(let n)?: n; case .bool(true)?: 1; default: 0 }
    }
}

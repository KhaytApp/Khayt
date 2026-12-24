import Foundation
import Testing
@testable import KhaytCore

/// What Khayt reads out of a model's file is not a person's work (`ModelReadings`).
struct ModelReadingsTests {
    typealias Record = ModelReadings.Record

    static func model(_ change: (inout Record) -> Void = { _ in }) -> Record {
        var r: Record = [
            "id": .string("PF-1"), "name": .string("Lantern"), "rev": .number(3),
            "updatedAt": .string("2026-12-01T08:00:00.000Z"), "contentHash": .string("aa"),
            "geometryKey": .string("g1"), "coloursReader": .number(2), "colors": .array([.string("#FF0000")]),
            "parsed": .object(["printTimeMins": .number(60), "filamentGrams": .number(20)]),
        ]
        change(&r)
        return r
    }
    static func parsed(_ r: inout Record, _ change: (inout Record) -> Void) {
        guard case .object(var p)? = r["parsed"] else { return }
        change(&p); r["parsed"] = .object(p)
    }

    @Test("every reading, by name; a new one is added here on purpose")
    func theList() {
        #expect(ModelReadings.looked == "photoLookedFor")
        #expect(ModelReadings.shape == "geometryReader")
        #expect(ModelReadings.colours == ["colors", "swapCount", "swapsKnown", "coloursReader", "coloursUnreadBudget", "coloursUnreadFile"])
        #expect(ModelReadings.inParsed == ["platesRead", "plateScan", "plates", "filaments", "slicer", "printTimeMins",
                                           "filamentGrams", "filamentType", "triangleCount", "volumeMm3", "bbox",
                                           "source", "exact", "filamentCost"])
        #expect(ModelReadings.which == ["files", "sourceFile", "activeVersionId"])
    }

    @Test("a difference in readings alone is nobody's; whatever a person sets is theirs, and so is a field nobody knows",
          arguments: ["name", "tags", "notes", "testedNotes", "group", "folder", "material", "price", "userPhoto", "favorite",
                      "source", "licence", "slicerProfileId", "activeVersionId", "files", "sourceFile", "aFieldFromNextYear"])
    func whose(field: String) {
        let mine = Self.model { r in
            r["photoLookedFor"] = .string("x"); r["coloursReader"] = .number(3); r["colors"] = .array([]); r["swapsKnown"] = .bool(true)
            Self.parsed(&r) { $0["platesRead"] = .number(2); $0["filamentGrams"] = .number(21); $0["slicer"] = .string("Orca") }
        }
        // The desktop stamps its own reading; the version says nothing about whose it is.
        for theirs in [Self.model(), Self.model { $0["rev"] = .number(4); $0["updatedAt"] = .string("2026-12-02T08:00:00.000Z") }] {
            #expect(ModelReadings.only(mine, theirs))
            var changed = theirs
            changed[field] = .string("set by a person")
            #expect(!ModelReadings.only(mine, changed))
            #expect(!ModelReadings.only(changed, mine))
        }
    }

    @Test("an unknown figure inside parsed is a person's; the figures repeated in a version are not")
    func inside() {
        #expect(!ModelReadings.only(Self.model(), Self.model { Self.parsed(&$0) { $0["cost"] = .number(5) } }))
        func versions(_ grams: Double, _ name: String) -> JSONValue {
            .array([.object(["id": .string("v1"), "name": .string(name), "parsed": .object(["filamentGrams": .number(grams)])])])
        }
        let a = Self.model { $0["versions"] = versions(20, "A") }
        #expect(ModelReadings.only(a, Self.model { $0["versions"] = versions(21, "A") }))
        #expect(!ModelReadings.only(a, Self.model { $0["versions"] = versions(20, "B") }))
    }

    @Test("another file, or a file nobody can tell: judged as any record; the photo mark never matters")
    func file() {
        let read: (inout Record) -> Void = { $0["coloursReader"] = .number(3) }
        for hash in [JSONValue.null, .string(""), .string("bb")] {
            #expect(!ModelReadings.only(Self.model { read(&$0); $0["contentHash"] = hash }, Self.model { $0["contentHash"] = hash == .string("bb") ? .string("aa") : hash }))
        }
        let unknown = Self.model { $0["contentHash"] = .null }
        var looked = unknown
        looked["photoLookedFor"] = .string("x")
        #expect(ModelReadings.only(looked, unknown))
        #expect(ModelReadings.kept(looked, on: unknown) == looked)
    }

    @Test("after a merge the newer readings stay, with the version the merge gave, and everything else is the merge's")
    func kept() {
        let mine = Self.model { r in
            r["photoLookedFor"] = .string("x"); r["coloursReader"] = .number(3); r["colors"] = .array([]); r["swapsKnown"] = .bool(true)
            Self.parsed(&r) { $0["platesRead"] = .number(2); $0["filamentGrams"] = .number(21) }
        }
        #expect(ModelReadings.kept(mine, on: Self.model()) == mine)
        // Theirs, renamed: the name and version are theirs, the readings ours.
        let renamed = Self.model { $0["name"] = .string("Lamp"); $0["rev"] = .number(4); $0["updatedAt"] = .string("2026-12-02T08:00:00.000Z") }
        let out = ModelReadings.kept(mine, on: renamed)
        #expect(out["name"] == .string("Lamp") && out["rev"] == .number(4) && out["updatedAt"] == renamed["updatedAt"])
        #expect(out["photoLookedFor"] == .string("x") && out["coloursReader"] == .number(3) && out["colors"] == .array([]))
        // The other device read and stamped its own figures: those are taken, as before.
        let stamped = Self.model { r in
            r["rev"] = .number(4); r["updatedAt"] = .string("2026-12-02T08:00:00.000Z")
            Self.parsed(&r) { $0["plateScan"] = .number(3); $0["filamentGrams"] = .number(22) }
        }
        #expect(ModelReadings.kept(mine, on: stamped)["parsed"] == stamped["parsed"])
        // A newer reader there wins, and another file's readings are never put on.
        let newer = Self.model { $0["coloursReader"] = .number(4); $0["colors"] = .array([.string("a")]) }
        #expect(ModelReadings.kept(mine, on: newer)["colors"] == newer["colors"])
        let other = Self.model { $0["contentHash"] = .string("bb") }
        #expect(ModelReadings.kept(mine, on: other) == other.merging(["photoLookedFor": .string("x")]) { $1 })
    }

    @Test("a 3MF the desktop read, read again here: the reader's own marks are no edit and stay")
    func desktopRead() {
        let desktop = Self.model { Self.parsed(&$0) { $0["plateScan"] = .number(3) } }
        let mine = Self.model { r in
            Self.parsed(&r) { $0["plateScan"] = .number(3); $0["platesRead"] = .number(2); $0["source"] = .string("slicer")
                              $0["exact"] = .bool(true); $0["filamentCost"] = .number(4) }
        }
        #expect(ModelReadings.only(mine, desktop))
        #expect(ModelReadings.kept(mine, on: desktop) == mine)
    }

    @Test("another main file or version under the same content mark: the old file's readings are never put back",
          arguments: ["files", "sourceFile", "activeVersionId"])
    func anotherMainFile(field: String) {
        let mine = Self.model { $0[field] = .string("the 3MF"); $0["coloursReader"] = .number(3)
                                $0["colors"] = .array([.string("a"), .string("b")]) }
        let now = Self.model { $0[field] = .string("the STL"); $0["colors"] = .array([]); $0["parsed"] = .object([:])
                               $0["rev"] = .number(4) }
        #expect(ModelReadings.kept(mine, on: now) == now)
        #expect(!ModelReadings.only(mine, now))
    }

    @Test("two Macs with different readers settle, whichever goes first")
    func settles() {
        let old = Self.model(), new = Self.model { r in
            r["coloursReader"] = .number(3); r["colors"] = .array([]); Self.parsed(&r) { $0["platesRead"] = .number(2) }
        }
        #expect(ModelReadings.kept(new, on: old) == new)
        #expect(ModelReadings.kept(old, on: new) == new)
    }
}

import Foundation
import KhaytCore

/// The order models are listed in (`lib/lan-library.js` `sort`).
enum LibrarySort: String, CaseIterable, Identifiable, Sendable {
    case newest, name
    var id: String { rawValue }
    var title: String { L10n.tr(self == .newest ? "library.sort.newest" : "library.sort.name") }

    /// When a model was added, in milliseconds, or nil when its record does not
    /// say: `lib/lan-library.js` addedAt. A real book holds numbers from the
    /// apps' own imports and texts from older ones. Read strictly: a time
    /// without a zone is no date, and 31 February is not 3 March.
    static func addedAt(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite && n > 0 ? (n > 1e11 ? n : n * 1000) : nil
        case .string(let s)?: return addedAt(Array(s.trimmingCharacters(in: .whitespacesAndNewlines).utf8))
        default: return nil
        }
    }

    /// `YYYY-MM-DD`, or that and `THH:MM:SS`, a fraction, and `Z` or `±HH:MM`.
    /// By hand: a formatter for each of eighteen thousand models is seconds.
    private static func addedAt(_ t: [UInt8]) -> Double? {
        func number(_ from: Int, _ count: Int) -> Int? {
            guard from + count <= t.count else { return nil }
            var n = 0
            for c in t[from..<(from + count)] { guard c >= 48, c <= 57 else { return nil }; n = n * 10 + Int(c - 48) }
            return n
        }
        func at(_ i: Int, _ c: Character) -> Bool { i < t.count && t[i] == c.asciiValue }
        guard let y = number(0, 4), at(4, "-"), let m = number(5, 2), at(7, "-"), let d = number(8, 2),
              (1...12).contains(m), d >= 1 else { return nil }
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        guard d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] else { return nil }
        // Days since 1970 in the Gregorian calendar.
        let yy = m <= 2 ? y - 1 : y, era = (yy >= 0 ? yy : yy - 399) / 400, yoe = yy - era * 400
        let doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1
        let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
        var ms = Double(days) * 86_400_000
        if t.count > 10 {
            guard at(10, "T"), let h = number(11, 2), at(13, ":"), let min = number(14, 2), at(16, ":"), let sec = number(17, 2),
                  h < 24, min < 60, sec < 60 else { return nil }
            var i = 19, fraction = 0, digits = 0
            if at(i, ".") {
                i += 1
                let from = i
                while i < t.count, t[i] >= 48, t[i] <= 57 { if digits < 3 { fraction = fraction * 10 + Int(t[i] - 48); digits += 1 }; i += 1 }
                guard i > from else { return nil }
                while digits < 3 { fraction *= 10; digits += 1 }
            }
            ms += Double(((h * 60 + min) * 60 + sec) * 1000 + fraction)
            if at(i, "Z") { guard i + 1 == t.count else { return nil } } else {
                guard at(i, "+") || at(i, "-"), let zh = number(i + 1, 2), at(i + 3, ":"), let zm = number(i + 4, 2),
                      zh < 24, zm < 60, i + 6 == t.count else { return nil }
                ms -= Double((zh * 60 + zm) * 60_000) * (at(i, "-") ? -1 : 1)
            }
        }
        return ms > 0 ? ms : nil
    }
}

/// The pages of one list as they come in, and which answers belong together.
struct LibraryPages: Equatable, Sendable {
    private(set) var first: LibraryPage?
    private(set) var more: [LibraryItem] = []
    /// What the first page was asked for.
    private var key: String?
    /// Goes up when a list is asked for from the start and when it arrives, so
    /// an answer to an older question is known.
    private var round = 0
    /// When the first page came in.
    private var came = Date.distantPast
    /// How long a place is kept without asking the shop again.
    static let keptFor: TimeInterval = 600

    enum Joined: Equatable { case added, dropped, startAgain }

    var items: [LibraryItem] { (first?.items ?? []) + more }

    /// Nothing to load when the page comes back with later pages in it: from
    /// the start, someone three hundred models down would be among the first
    /// again. One page alone is asked again: the place stays, and what was
    /// added meanwhile shows. Not after ten minutes: what is shown is old by then.
    func keeps(_ key: String, now: Date = Date()) -> Bool {
        first != nil && self.key == key && !more.isEmpty && (0..<Self.keptFor).contains(now.timeIntervalSince(came))
    }

    /// A list from the start is asked for. Its answer brings this number back.
    mutating func begin() -> Int { round += 1; return round }

    /// False for the answer to a question that another one replaced, or that is
    /// no longer the one on screen (`shown`): a letter typed and deleted again
    /// must not leave its results under an empty search.
    mutating func take(_ page: LibraryPage, key: String, shown: String, round asked: Int, now: Date = Date()) -> Bool {
        guard asked == round, key == shown else { return false }
        first = page; more = []; self.key = key; came = now
        round += 1
        return true
    }

    /// No list, and why is said elsewhere. False as in `take`.
    mutating func fail(round asked: Int) -> Bool {
        guard asked == round else { return false }
        first = nil; more = []; key = nil
        return true
    }

    /// What a later page is asked with.
    var asking: Int { round }

    /// A later page. Dropped when the list was asked again meanwhile. From
    /// another source or in another order (the Wi-Fi went, and the phone's own
    /// copy answered) it can't stand under the first: the list starts again.
    mutating func join(_ next: LibraryPage, key: String, round asked: Int) -> Joined {
        guard let first, asked == round, key == self.key else { return .dropped }
        guard next.fromCopy == first.fromCopy, next.sort == first.sort, next.deep == first.deep else { return .startAgain }
        let seen = Set(items.map(\.id))
        more += next.items.filter { !seen.contains($0.id) }
        return .added
    }
}

/// One page of the shop's library, as `GET /api/library` answers it.
struct LibraryPage: Decodable, Equatable, Sendable {
    let total: Int
    let offset: Int
    let folders: [LibraryFolder]
    var items: [LibraryItem]
    /// How many models each Colour and File type row would find
    /// (`LibraryFilter`). Nil from a Mac that cannot filter yet: the phone
    /// then hides both menus rather than guess from its version.
    var facets: LibraryFacets?
    /// The REACH of the two menus: without `q`, this folder and everything
    /// under it; with `q`, the search results. `unfilteredTotal` is every
    /// model in the reach (M of "N of M"), `matchedTotal` those that pass both
    /// menus (N). `total` only pages `items` — in a folder, the models filed
    /// directly in it — so it can be 0 while `matchedTotal` is not, and the
    /// page is then sub-folders only. Both come with `facets`.
    var unfilteredTotal: Int?
    var matchedTotal: Int?
    /// N of "N of M": `matchedTotal`, or `total` from a Mac that sent facets
    /// without it.
    var shownTotal: Int { matchedTotal ?? total }
    /// What the computer DID, not what was asked: an older one sends neither,
    /// and the phone then offers no "Newest first" and lists folder by folder.
    var sort: LibrarySort?
    var deep = false
    /// Read from the phone's copy because the Mac could not be reached.
    var fromCopy = false

    private enum CodingKeys: String, CodingKey { case total, offset, folders, items, facets, unfilteredTotal, matchedTotal, sort, deep }

    init(total: Int, offset: Int, folders: [LibraryFolder], items: [LibraryItem],
         facets: LibraryFacets? = nil, unfilteredTotal: Int? = nil, matchedTotal: Int? = nil,
         sort: LibrarySort? = nil, deep: Bool = false) {
        self.sort = sort; self.deep = deep
        self.total = total; self.offset = offset; self.folders = folders; self.items = items
        self.facets = facets; self.unfilteredTotal = unfilteredTotal; self.matchedTotal = matchedTotal
    }

    /// Lenient per record: one model the phone cannot read is left out, not
    /// the whole page.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let items = (try? c.decode([Lenient<LibraryItem>].self, forKey: .items))?.compactMap(\.value) ?? []
        self.items = items
        folders = (try? c.decode([Lenient<LibraryFolder>].self, forKey: .folders))?.compactMap(\.value) ?? []
        total = (try? c.decode(Int.self, forKey: .total)) ?? items.count
        offset = (try? c.decode(Int.self, forKey: .offset)) ?? 0
        facets = try? c.decodeIfPresent(LibraryFacets.self, forKey: .facets)
        unfilteredTotal = (try? c.decodeIfPresent(Int.self, forKey: .unfilteredTotal)).flatMap { $0 }
        matchedTotal = (try? c.decodeIfPresent(Int.self, forKey: .matchedTotal)).flatMap { $0 }
        sort = (try? c.decode(String.self, forKey: .sort)).flatMap(LibrarySort.init)
        deep = (try? c.decode(Bool.self, forKey: .deep)) ?? false
    }
}

struct Lenient<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

struct LibraryFolder: Decodable, Equatable, Hashable, Sendable, Identifiable {
    let path: String
    let name: String
    let count: Int
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, name, count }

    init(path: String, name: String, count: Int) { self.path = path; self.name = name; self.count = count }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        name = (try? c.decode(String.self, forKey: .name)) ?? path.split(separator: "/").last.map(String.init) ?? path
        count = (try? c.decode(Int.self, forKey: .count)) ?? 0
    }
}

struct LibraryItem: Decodable, Equatable, Hashable, Sendable, Identifiable {
    struct Plate: Decodable, Equatable, Hashable, Sendable, Identifiable {
        let index: Int
        let name: String?
        let printTimeMins: Double?
        let grams: Double?
        var id: Int { index }
    }

    let id: String
    let name: String
    let folder: String?
    let category: String?
    let tags: [String]
    let material: String?
    let ext: String?
    let favorite: Bool
    let timesPrinted: Int?
    let lastPrinted: String?
    var thumb: Bool
    let estimable: Bool
    let printTimeMins: Double?
    let grams: Double?
    let plates: [Plate]
    let testedNotes: String?
    /// A new version the Mac has not measured yet (`figuresStaleFor`), as
    /// the phone's copy reads it.
    let figuresStale: Bool
    /// How many files the print is made of, when there are several: its
    /// weight and time are then not known (`lib/lan-library.js` itemOf).
    let files: Int?
    /// The colours it was sliced with, as hex (`colors: [{hex, grams}]`).
    let colors: [String]
    /// How many times the printer changes filament during the print, and
    /// whether a slicer counted it (`lib/thumbnail-extract.js` applyColours).
    /// Nil when the record or the computer sends none: an older Mac, or a
    /// record written before the fields (`swapsKnown` then follows the print
    /// time, the Mac and desktop cards' rule).
    let swapCount: Int?
    let swapsKnownSaid: Bool?
    /// Its File type row (`ModelFileType`). The Mac's answer says only `ext`,
    /// so a model there without one reads as `nofile`; the phone's copy
    /// works it out from the whole record and sends `fileType`.
    let fileType: String

    /// When it was added, in milliseconds (`LibrarySort.addedAt`). Only the
    /// phone's copy says; the computer sorts its own answers.
    let addedAt: Double?

    /// Its Colour rows (`ColourFamily.tokens`): each family, `multi` for two
    /// or more, `none` for no colour on the record.
    /// Worked out once: a filter asks every model for them.
    let colourKeys: [String]

    /// Whether the swap count is a slicer's: the record's `swapsKnown` when it
    /// has one, else whether a slicer recorded a print time (desktop
    /// `renderer/printfiles.js` swapsKnown, Mac `LibraryFile.swapsKnownGuess`).
    var swapsKnown: Bool { swapsKnownSaid ?? (printTimeMins != nil) }

    private enum CodingKeys: String, CodingKey {
        case id, name, folder, category, tags, material, ext, favorite, timesPrinted, lastPrinted, thumb,
             estimable, printTimeMins, grams, plates, testedNotes, figuresStale, files, colors, fileType, swapCount, swapsKnown, addedAt
    }

    private struct Swatch: Decodable {
        let hex: String?
        init(from decoder: Decoder) throws {
            if let s = try? decoder.singleValueContainer().decode(String.self) { hex = s; return }
            enum K: String, CodingKey { case hex }
            hex = try? decoder.container(keyedBy: K.self).decode(String.self, forKey: .hex)
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        let title = (try? c.decode(String.self, forKey: .name))?.trimmingCharacters(in: .whitespaces) ?? ""
        name = title.isEmpty ? id : title
        func text(_ k: CodingKeys) -> String? {
            guard let v = try? c.decode(String.self, forKey: k), !v.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
            return v
        }
        folder = text(.folder); category = text(.category); material = text(.material)
        ext = text(.ext)?.lowercased(); lastPrinted = text(.lastPrinted); testedNotes = text(.testedNotes)
        tags = (try? c.decode([String].self, forKey: .tags)) ?? []
        favorite = (try? c.decode(Bool.self, forKey: .favorite)) ?? false
        timesPrinted = try? c.decode(Int.self, forKey: .timesPrinted)
        thumb = (try? c.decode(Bool.self, forKey: .thumb)) ?? false
        estimable = (try? c.decode(Bool.self, forKey: .estimable)) ?? false
        figuresStale = (try? c.decode(Bool.self, forKey: .figuresStale)) ?? false
        files = (try? c.decode(Int.self, forKey: .files)).flatMap { $0 > 1 ? $0 : nil }
        // A recorded 0 is a slicer that measured nothing, not a free print.
        func positive(_ k: CodingKeys) -> Double? { (try? c.decode(Double.self, forKey: k)).flatMap { $0 > 0 ? $0 : nil } }
        printTimeMins = positive(.printTimeMins)
        grams = positive(.grams)
        plates = ((try? c.decode([Lenient<Plate>].self, forKey: .plates)) ?? []).compactMap(\.value)
        colors = ((try? c.decode([Lenient<Swatch>].self, forKey: .colors)) ?? []).compactMap { $0.value?.hex }
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        colourKeys = ColourFamily.tokens(ofHexes: colors)
        swapCount = (try? c.decode(Int.self, forKey: .swapCount)).flatMap { $0 >= 0 ? $0 : nil }
        swapsKnownSaid = try? c.decode(Bool.self, forKey: .swapsKnown)
        addedAt = try? c.decode(Double.self, forKey: .addedAt)
        if let said = text(.fileType)?.lowercased(), ModelFileType(rawValue: said) != nil {
            fileType = said
        } else {
            fileType = ModelFileType.type(hasSourceFile: ext != nil, ext: ext, kind: nil, names: []).rawValue
        }
    }
}

/// `facets` in `GET /api/library`: for each Colour and each File type key, how
/// many models that row would find. Every key is meant to be there; one left
/// out reads as 0, an unknown one is dropped.
struct LibraryFacets: Decodable, Equatable, Sendable {
    var colour: [String: Int]
    var type: [String: Int]

    init(colour: [String: Int], type: [String: Int]) { self.colour = colour; self.type = type }

    private enum CodingKeys: String, CodingKey { case colour, type }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func counts(_ k: CodingKeys, _ keys: [String]) throws -> [String: Int] {
            let raw = try c.decode([String: Lenient<Double>].self, forKey: k)
            var out: [String: Int] = [:]
            for key in keys { out[key] = raw[key]?.value.map { max(0, Int($0)) } ?? 0 }
            return out
        }
        colour = try counts(.colour, LibraryFilter.colourKeys)
        type = try counts(.type, LibraryFilter.typeKeys)
    }
}

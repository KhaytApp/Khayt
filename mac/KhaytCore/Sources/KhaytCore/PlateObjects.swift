import Foundation

/// Which objects of a plate are not in its finished slice: `lib/slicer-project.js
/// objectsLeftOut` (Dec 22 2026). Snapmaker Orca's command line leaves an object that lies
/// outside the bed out of the G-code and still reports success. Switched-off objects do not
/// count, nor do modifiers and support blockers, which are parts of an object. The slicer's
/// own labels are read: Bambu Studio's ids (`identify_id`), or a name and a number. Two
/// objects of one name can share a label, so fewer labels than objects is then no proof.
/// `test/fixtures/objects-left-out-vectors.json` holds both.
public enum PlateObjects {
    public struct Answer: Sendable, Equatable {
        /// How many are certainly missing.
        public let left: Int
        public let names: [String]
        /// It can't be told: labels switched off, or fewer than expected with nothing to say which.
        public let unsure: Bool
        public init(left: Int = 0, names: [String] = [], unsure: Bool = false) {
            self.left = left; self.names = names; self.unsure = unsure
        }
    }

    private struct Want { let id: String, name: String, tag: String }

    /// `settings`: the project's `model_settings.config`. `build`: the `<build>` of its
    /// `3dmodel.model`. `plate`: the plate that was sliced, from 1.
    public static func leftOut(gcode: Data, settings xml: String, build: String, plate which: Int) -> Answer {
        let none = Answer()
        var off = Set<String>(), nth: [String: Int] = [:], items = 0
        for tag in all(#"<item\b[^>]*>"#, in: build).map({ $0[0] }) {
            guard let id = all(#"\bobjectid="(\d+)""#, in: tag).first?[1] else { continue }
            let at = nth[id, default: 0]
            nth[id] = at + 1
            if all(#"\bprintable="0""#, in: tag).isEmpty { items += 1 } else { off.insert("\(id)#\(at)") }
        }
        let plates = blocks(xml, "<plate>", "</plate>")
        if plates.isEmpty, items < 2 { return none }
        let plate = plates.first { meta($0, "plater_id").flatMap(Double.init) == Double(max(which, 1)) }
        if !plates.isEmpty, plate == nil { return none }
        var names: [String: String] = [:]
        let whole = xml as NSString
        for m in regex(#"<object\s+id="(\d+)"[^>]*>"#).matches(in: xml, range: NSRange(location: 0, length: whole.length)) {
            // Up to its first part: a part has a name of its own.
            let from = NSMaxRange(m.range), rest = NSRange(location: from, length: whole.length - from)
            let ends = ["<part", "</object>"].map { whole.range(of: $0, options: .literal, range: rest).location }.filter { $0 != NSNotFound }
            guard let end = ends.min() else { continue }
            names[whole.substring(with: m.range(at: 1))] = plain(meta(whole.substring(with: NSRange(location: from, length: end - from)), "name") ?? "")
        }
        var want: [Want] = [], seen = Set<String>()
        for one in blocks(plate ?? "", "<model_instance>", "</model_instance>") {
            guard let id = meta(one, "object_id"), !id.isEmpty else { continue }
            let nth = meta(one, "instance_id") ?? "", key = "\(id)#\(nth.isEmpty ? "0" : nth)"
            guard !off.contains(key), seen.insert(key).inserted else { continue }
            want.append(Want(id: id, name: names[id] ?? "", tag: meta(one, "identify_id") ?? ""))
        }
        // One alone is never dropped quietly: with nothing to print the slicer stops.
        let expected = plate == nil ? items : want.count
        if expected < 2 { return none }

        // Bambu Studio's header: every object at once.
        if let ids = labels(gcode, "; model label id: ").first, !ids.isEmpty {
            let have = ids.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            if have.count >= expected { return none }
            let tags = Set(want.map(\.tag))
            let known = !want.isEmpty && !tags.contains("") && have.allSatisfy(tags.contains)
            let gone = known ? want.filter { !have.contains($0.tag) } : []
            return Answer(left: gone.isEmpty ? expected - have.count : gone.count, names: unique(gone.map(\.name).filter { !$0.isEmpty }))
        }
        var said = labels(gcode, "EXCLUDE_OBJECT_DEFINE NAME=").map { String($0.prefix { !$0.isWhitespace }) }
        if said.isEmpty { said = labels(gcode, "\n; printing object ") }
        said = unique(said)
        let unsure = Answer(unsure: true)
        if said.isEmpty { return unsure }
        if said.count >= expected { return none }
        if want.isEmpty || want.contains(where: { bare($0.name).isEmpty }) { return unsure }
        var got: [String: Int] = [:]
        let copy = regex(#"[\s_]id[:_]\d+[\s_]copy[\s_]\d+$"#)
        for label in said {
            let name = copy.stringByReplacingMatches(in: label, range: NSRange(location: 0, length: (label as NSString).length), withTemplate: "")
            got[bare(name), default: 0] += 1
        }
        var asked: [String: (name: String, n: Int, of: Set<String>)] = [:], order: [String] = []
        for w in want {
            let k = bare(w.name)
            if asked[k] == nil { asked[k] = (w.name, 0, []); order.append(k) }
            asked[k]?.n += 1
            asked[k]?.of.insert(w.id)
        }
        if got.keys.contains(where: { asked[$0] == nil }) { return unsure }
        var left = 0, gone: [String] = [], open = false
        for k in order {
            guard let w = asked[k] else { continue }
            let have = got[k] ?? 0, short = w.n - have
            if short <= 0 { continue }
            if have > 0, w.of.count > 1 { open = true; continue }
            left += short
            gone.append(w.name)
        }
        return Answer(left: left, names: gone, unsure: open)
    }

    /// What follows `mark` on its line, once each, in the order met.
    private static func labels(_ gcode: Data, _ mark: String) -> [String] {
        let mark = Array(mark.utf8)
        var found = Set<Data>(), out: [String] = []
        gcode.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            guard let base = raw.baseAddress else { return }
            var at = 0
            while at < raw.count, let hit = memmem(base + at, raw.count - at, mark, mark.count) {
                let from = base.distance(to: UnsafeRawPointer(hit)) + mark.count
                let end = memchr(base + from, 10, raw.count - from).map { base.distance(to: UnsafeRawPointer($0)) } ?? raw.count
                let line = Data(raw[from..<end])
                if found.insert(line).inserted { out.append(String(decoding: line, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) }
                at = from
            }
        }
        return unique(out)
    }

    /// Letters and figures only: the slicer writes "Lid (2).stl" as "Lid__2__stl" in one of the two.
    private static func bare(_ s: String) -> String {
        String(decoding: s.utf8.filter { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) }, as: UTF8.self).lowercased()
    }
    private static func unique(_ list: [String]) -> [String] {
        var seen = Set<String>()
        return list.filter { seen.insert($0).inserted }
    }
    private static func plain(_ s: String) -> String {
        [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&apos;", "'"), ("&amp;", "&")].reduce(s) { $0.replacingOccurrences(of: $1.0, with: $1.1) }
    }
    private static func meta(_ text: String, _ key: String) -> String? {
        all("key=\"\(key)\"\\s+value=\"([^\"]*)\"", in: text).first?[1]
    }
    /// What stands between each `open` and the `close` after it.
    private static func blocks(_ text: String, _ open: String, _ close: String) -> [String] {
        let s = text as NSString
        var out: [String] = [], at = 0
        while true {
            let from = s.range(of: open, options: .literal, range: NSRange(location: at, length: s.length - at))
            guard from.location != NSNotFound else { return out }
            let start = NSMaxRange(from), to = s.range(of: close, options: .literal, range: NSRange(location: start, length: s.length - start))
            guard to.location != NSNotFound else { return out }
            out.append(s.substring(with: NSRange(location: start, length: to.location - start)))
            at = NSMaxRange(to)
        }
    }
    /// The patterns are this file's own, and compile.
    private static func regex(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern) }
    /// Every match with its groups, by UTF-16 as JavaScript reads it: in Swift's own matching a
    /// quote and an Arabic mark after it are one character.
    private static func all(_ pattern: String, in text: String) -> [[String]] {
        let s = text as NSString
        return regex(pattern).matches(in: text, range: NSRange(location: 0, length: s.length)).map { m in
            (0..<m.numberOfRanges).map { m.range(at: $0).location == NSNotFound ? "" : s.substring(with: m.range(at: $0)) }
        }
    }
}

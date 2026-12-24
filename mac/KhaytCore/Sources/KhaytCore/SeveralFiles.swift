import Foundation

/// How many files a print is made of, when its figures can't be used: 0 for one
/// file or none, else the number of files. `severalFiles` in
/// `lib/part-from-print-file.js`, held to `test/fixtures/several-files-vectors.json`.
///
/// `parsed`, `colors[].grams` and the measured mesh are the FIRST file's alone. A
/// figure in twelve pieces was priced, weighed and timed as its head, so until
/// every file has figures of its own the whole is NOT KNOWN: no estimate either.
public enum SeveralFiles {

    /// The word the phone's price route answers with (`lib/lan-library.js`).
    public static let reason = "several-files"

    /// From the names in `files` (broken rows left out) and `sourceFile`'s. A
    /// chosen file that is not in the list counts too.
    public static func count(names: [String], source: String?) -> Int {
        let files = names.filter { !$0.isEmpty }
        let first = !(source ?? "").isEmpty && !files.contains(source ?? "")
        let n = files.count + (first ? 1 : 0)
        return n > 1 ? n : 0
    }

    public static func count(_ record: JSONValue) -> Int {
        guard case .object(let r) = record else { return 0 }
        var names: [String] = []
        if case .array(let rows)? = r["files"] { names = rows.compactMap(name) }
        return count(names: names, source: name(r["sourceFile"]))
    }

    public static func name(_ file: JSONValue?) -> String? {
        guard case .object(let o)? = file, case .string(let s)? = o["filename"], !s.isEmpty else { return nil }
        return s
    }
}

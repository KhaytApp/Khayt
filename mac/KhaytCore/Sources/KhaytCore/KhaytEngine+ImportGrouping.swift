import Foundation

/// Which files of an import are one print (`lib/import-grouping.js`, shared
/// with the desktop). Names and sizes only — the caller walks the disk.
extension KhaytEngine {

    /// One file the walk found: its path relative to the chosen folder's
    /// PARENT ("/"-separated, the chosen folder's name first), and its size.
    public struct ImportFile: Codable, Sendable, Equatable {
        public let path: String
        public let size: Double
        public init(path: String, size: Double) { self.path = path; self.size = size }
    }

    public struct ImportGroup: Codable, Sendable, Equatable {
        public let key: String
        public let name: String
        public let unit: String
        public let groupPath: String?
        /// `single`, `parts` (one record with its files) or `variants` (one stack).
        public let kind: String
        public let files: [String]
        public let whole: [String]
        public let pictures: [String]
        public let notes: [String]
        public let leftInFolder: [String]
        /// `sure` or `unsure`; unsure defaults to Keep separate.
        public let confidence: String
        /// A reason code, worded by the app.
        public let why: String
    }

    public struct ImportPlan: Codable, Sendable, Equatable {
        public let groups: [ImportGroup]
        public let leftInFolder: [String]
        public let needsReview: Bool
        public let modelCount: Int
    }

    public func importPlan(_ files: [ImportFile]) throws -> ImportPlan {
        let rows = try JSONValue.decode([JSONValue].self, from: JSONEncoder().encode(files))
        return try runtime.call2("globalThis.KhaytImportGrouping.plan(ARG0)", [.array(rows)], as: ImportPlan.self)
    }

    /// The models the import makes with these choices (group key → `combine`
    /// | `separate`) — the live count on the review sheet.
    public func importModelCount(_ plan: ImportPlan, choices: [String: String]) throws -> Int {
        let p = try JSONValue.decode(JSONValue.self, from: JSONEncoder().encode(plan))
        return try runtime.call2("globalThis.KhaytImportGrouping.modelCount(ARG0, ARG1)",
                                 [p, .object(choices.mapValues(JSONValue.string))], as: Int.self)
    }

    /// The key a remembered answer is stored under: the folder and its file set.
    public func importChoiceKey(root: String, names: [String]) throws -> String {
        try runtime.call2("globalThis.KhaytImportGrouping.choiceKey(ARG0, ARG1)",
                          [.string(root), .array(names.map(JSONValue.string))], as: String.self)
    }
}

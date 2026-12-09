import Foundation

/// The Mac's own lines on the connector sheets ("What it sends"), merged into
/// `Words.own`. A table of its own so branches adding words never collide on
/// one dictionary literal. The other seven languages are in
/// `mac-words-<code>.json`.
enum ConnectorWords {
    nonisolated static let table: [String: [String: String]] = [
        // One of the shop's keys that goes to this address. Its NAME only:
        // the value is never shown (#3010 review).
        "mac.plg_sends_key": ["en": "Your {name} (the key itself is never shown)",
                              "ar": "{name} الخاص بك (لا يُعرض المفتاح نفسه)"],
        "mac.plg_what_unavailable": ["en": "This connector's details aren't available right now.",
                                     "ar": "تفاصيل هذا الموصل غير متاحة الآن."],
    ]
}

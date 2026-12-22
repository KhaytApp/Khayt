import Foundation

/// A FILE HANDED TO THE SYSTEM TO OPEN IS A DOCUMENT, NEVER A PROGRAM IN
/// DISGUISE. The desktop's `lib/launch-guard.js`, in Swift, held to the same
/// cases (`test/fixtures/launch-guard-vectors.json`).
///
/// The Mac already refuses by name (`FileActions.openable`, an allow-list) and
/// by what macOS says a file is (an alias, an executable or app type, an Open
/// With binding). This reads what the file's first bytes say: a model named
/// `x.stl` that is really a script, a program, a shortcut or a Finder bookmark
/// is not opened, whatever its name and whatever Launch Services makes of it.
/// Nothing a shop prints or keeps starts like one of those.
public enum LaunchGuard {

    /// How many leading bytes the rule reads.
    public static let headBytes = 4096

    /// What a file's first bytes say it really is, when that is something that
    /// runs or points elsewhere: "elf", "mach-o", "pe", "shebang",
    /// "desktop-entry", "windows-shortcut", "internet-shortcut" or
    /// "mac-bookmark". Nil for anything else (a document).
    public static func launcherKind(_ head: [UInt8]) -> String? {
        func starts(_ bytes: [UInt8], at: Int = 0) -> Bool {
            head.count >= at + bytes.count && bytes.enumerated().allSatisfy { head[at + $0.offset] == $0.element }
        }
        func starts(_ text: String, at: Int = 0) -> Bool { starts(Array(text.utf8), at: at) }

        if starts([0x7f, 0x45, 0x4c, 0x46]) { return "elf" }
        // Mach-O, both byte orders, and universal ("fat") binaries, 32 and 64, both byte orders.
        let machO: [[UInt8]] = [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe],
                                [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf],
                                [0xbe, 0xba, 0xfe, 0xca], [0xbf, 0xba, 0xfe, 0xca]]
        if machO.contains(where: { starts($0) }) { return "mach-o" }
        // A Windows program: "MZ", and "PE\0\0" where e_lfanew (offset 0x3C)
        // points. "MZ" alone is two letters a text or a CSV may start with.
        if starts("MZ"), head.count >= 0x40 {
            let at = Int(head[0x3c]) | Int(head[0x3d]) << 8 | Int(head[0x3e]) << 16 | Int(head[0x3f]) << 24
            if at >= 0x40, starts([0x50, 0x45, 0x00, 0x00], at: at) { return "pe" }
        }
        if starts("#!") || starts([0xef, 0xbb, 0xbf, 0x23, 0x21]) { return "shebang" }
        // A Windows shell link: header size 0x4C and the ShellLink CLSID.
        if starts([0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
                   0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]) { return "windows-shortcut" }
        // A macOS bookmark (what a Finder alias holds today): "book", four zero bytes, "mark".
        if starts("book"), starts([0, 0, 0, 0], at: 4), starts("mark", at: 8) { return "mac-bookmark" }
        switch firstLine(head).lowercased() {
        case "[desktop entry]": return "desktop-entry"
        case "[internetshortcut]": return "internet-shortcut"
        default: return nil
        }
    }

    /// The first non-blank, non-comment line of a text head: a UTF-8 BOM,
    /// blank lines and `#` / `;` comment lines skipped, as a .desktop or .url
    /// reader skips them. Bytes that are not UTF-8 read as replacement
    /// characters, as Node's `Buffer.toString` reads them.
    static func firstLine(_ head: [UInt8]) -> String {
        var text = String(decoding: head.prefix(headBytes), as: UTF8.self)
        if text.unicodeScalars.first == "\u{FEFF}" { text.unicodeScalars.removeFirst() }
        // Split on the scalar, not the Character: "\r\n" is ONE Character in
        // Swift, so splitting the String on "\n" never breaks a Windows line.
        for raw in text.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(String.UnicodeScalarView(raw)).trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line.hasPrefix("#") || line.hasPrefix(";") { continue }
            return line
        }
        return ""
    }

    /// Is a macOS FinderInfo (32 bytes) marked as an alias: finderFlags is the
    /// big-endian 16 bits at offset 8, and kIsAlias is 0x8000.
    public static func finderInfoIsAlias(_ info: [UInt8]) -> Bool {
        info.count >= 10 && info[8] & 0x80 != 0
    }

    /// The same, from FinderInfo written as hex (spaces and newlines allowed),
    /// as the shared vectors and `xattr -px` write it.
    public static func finderInfoIsAlias(hex: String) -> Bool {
        let digits = hex.unicodeScalars.filter { CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0) }
        guard digits.count >= 20 else { return false }
        let pair = String(String.UnicodeScalarView(digits.dropFirst(16).prefix(2)))
        return (UInt8(pair, radix: 16) ?? 0) & 0x80 != 0
    }
}

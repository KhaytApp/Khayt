import Foundation

/// Whether an archive is locked, read from its OWN HEADERS — never from what
/// libarchive says when it fails.
///
/// libarchive's wording is not a contract: a ZipCrypto zip opened with a wrong
/// passphrase says "ZIP decompression failed" about one time in 256 (#2807),
/// and a 7-Zip AES archive has no password check at all, so a wrong one fails
/// as damaged data. A locked archive then read as BROKEN, not locked. The
/// formats say it themselves (Dev Hub, Nov 30):
///
///   RAR 4   the main header's flag 0x0080 (headers encrypted), and each file
///           header's flag 0x0004 (that file encrypted);
///   RAR 5   an archive encryption header (type 4: headers encrypted), and a
///           file header's extra record of type 0x01 (that file encrypted);
///   7-Zip   a folder whose coders include AES-256 + SHA-256 (06 F1 07 01) —
///           in the header itself, or in the EncodedHeader that packs it.
///
/// What cannot be read here is UNKNOWN, never "not locked": a 7-Zip archive
/// whose header is only compressed (7-Zip's default) keeps its folders' coders
/// inside the LZMA stream, and the caller falls back to libarchive's words.
public enum ArchiveLocks {

    public enum Verdict: Equatable, Sendable {
        /// Its names cannot even be listed without the password.
        case headersLocked
        /// These members are encrypted (`nil`: every member, the format does
        /// not say which).
        case membersLocked(Set<String>?)
        /// Nothing in the headers is encrypted.
        case open
        /// The headers do not say (or could not be read).
        case unknown
    }

    /// The verdict for `data`, an archive of `kind` ("rar" or "7z"); `.unknown`
    /// for anything else.
    public static func verdict(kind: String, data: Data) -> Verdict {
        let b = [UInt8](data)
        switch kind {
        case "rar":
            if b.starts(with: rar5Signature) { return rar5(b) }
            if b.starts(with: rar4Signature) { return rar4(b) }
            return .unknown
        case "7z": return sevenZip(b)
        default: return .unknown
        }
    }

    /// A file's verdict, reading at most `limit` bytes of it — the headers of
    /// RAR come first; a 7-Zip header is at the end, so a 7z is read whole up
    /// to the limit and `.unknown` past it.
    public static func verdict(kind: String, url: URL, limit: Int = 64 << 20) -> Verdict {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return .unknown }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: limit) else { return .unknown }
        return verdict(kind: kind, data: data)
    }

    // MARK: - RAR 4

    static let rar4Signature: [UInt8] = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00]

    static func rar4(_ b: [UInt8]) -> Verdict {
        var pos = rar4Signature.count
        var locked: Set<String> = []
        var sawFile = false
        // A block: CRC (2), type (1), flags (2), header size (2), then for a
        // file header (0x74) or any block with flag 0x8000, a 4-byte data size.
        var guardSteps = 0
        while pos + 7 <= b.count, guardSteps < 1_000_000 {
            guardSteps += 1
            let type = b[pos + 2]
            let flags = Int(b[pos + 3]) | Int(b[pos + 4]) << 8
            let size = Int(b[pos + 5]) | Int(b[pos + 6]) << 8
            guard size >= 7, pos + size <= b.count else { break }
            var add = 0
            if type == 0x74 || flags & 0x8000 != 0, pos + 11 <= b.count {
                add = Int(b[pos + 7]) | Int(b[pos + 8]) << 8 | Int(b[pos + 9]) << 16 | Int(b[pos + 10]) << 24
            }
            if type == 0x73, flags & 0x0080 != 0 { return .headersLocked }
            if type == 0x74 {
                sawFile = true
                // PACK_SIZE 4, UNP_SIZE 4, HOST_OS 1, FILE_CRC 4, FTIME 4,
                // UNP_VER 1, METHOD 1, NAME_SIZE 2, ATTR 4 — the name after.
                let nameAt = pos + 32
                if flags & 0x0004 != 0, nameAt <= b.count, pos + 28 <= b.count {
                    let nameSize = Int(b[pos + 26]) | Int(b[pos + 27]) << 8
                    let at = flags & 0x0100 != 0 ? nameAt + 8 : nameAt   // HIGH_PACK/UNP sizes first
                    if at + nameSize <= b.count {
                        locked.insert(Self.name(b[at..<(at + nameSize)]))
                    }
                }
            }
            if type == 0x7B { break }   // end of archive
            pos += size + add
        }
        if !locked.isEmpty { return .membersLocked(locked) }
        return sawFile ? .open : .unknown
    }

    // MARK: - RAR 5

    static let rar5Signature: [UInt8] = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00]

    /// A RAR 5 variable-length integer at `pos`, and where it ends.
    static func vint(_ b: [UInt8], _ pos: Int) -> (value: Int, end: Int)? {
        var value = 0, shift = 0, i = pos
        while i < b.count, shift < 63 {
            let byte = b[i]
            value |= Int(byte & 0x7F) << shift
            i += 1
            if byte & 0x80 == 0 { return (value, i) }
            shift += 7
        }
        return nil
    }

    static func rar5(_ b: [UInt8]) -> Verdict {
        var pos = rar5Signature.count
        var locked: Set<String> = []
        var sawFile = false
        var steps = 0
        while pos + 5 <= b.count, steps < 1_000_000 {
            steps += 1
            // CRC32 (4), header size (vint), then the header itself.
            guard let size = vint(b, pos + 4) else { break }
            let start = size.end, end = start + size.value
            guard size.value > 0, end <= b.count,
                  let type = vint(b, start), let flags = vint(b, type.end) else { break }
            var at = flags.end
            var extra = 0, dataSize = 0
            if flags.value & 0x01 != 0 { guard let e = vint(b, at) else { break }; extra = e.value; at = e.end }
            if flags.value & 0x02 != 0 { guard let d = vint(b, at) else { break }; dataSize = d.value; at = d.end }
            switch type.value {
            case 4:
                return .headersLocked
            case 2:
                sawFile = true
                // File flags, unpacked size, attributes, [mtime 4], [CRC 4],
                // compression info, host OS, name length, name; then the extra area.
                guard let ff = vint(b, at), let unp = vint(b, ff.end), let attr = vint(b, unp.end) else { break }
                var p = attr.end
                if ff.value & 0x02 != 0 { p += 4 }
                if ff.value & 0x04 != 0 { p += 4 }
                guard let comp = vint(b, p), let host = vint(b, comp.end), let nameLen = vint(b, host.end),
                      nameLen.end + nameLen.value <= end else { break }
                let name = Self.name(b[nameLen.end..<(nameLen.end + nameLen.value)])
                if extra > 0 {
                    var r = end - extra
                    while r < end {
                        guard let recSize = vint(b, r), recSize.value > 0, let recType = vint(b, recSize.end) else { break }
                        if recType.value == 0x01 { locked.insert(name) }
                        r = recSize.end + recSize.value
                    }
                }
            case 5:   // end of archive
                return locked.isEmpty ? (sawFile ? .open : .unknown) : .membersLocked(locked)
            default:
                break
            }
            pos = end + dataSize
        }
        if !locked.isEmpty { return .membersLocked(locked) }
        return sawFile ? .open : .unknown
    }

    // MARK: - 7-Zip

    static let sevenZipSignature: [UInt8] = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]
    /// AES-256 + SHA-256, 7-Zip's only encryption coder.
    static let aesCoder: [UInt8] = [0x06, 0xF1, 0x07, 0x01]

    static func sevenZip(_ b: [UInt8]) -> Verdict {
        guard b.starts(with: sevenZipSignature), b.count >= 32 else { return .unknown }
        func le64(_ at: Int) -> Int {
            var v = 0
            for i in 0..<8 { v |= Int(b[at + i]) << (8 * i) }
            return v
        }
        let offset = le64(12), size = le64(20)
        let start = 32 + offset
        guard offset >= 0, size > 0, size < 64 << 20, start >= 32, start + size <= b.count else { return .unknown }
        var r = Reader(bytes: Array(b[start..<(start + size)]))
        guard let id = r.byte() else { return .unknown }
        switch id {
        case 0x17:
            // EncodedHeader: a StreamsInfo describing how the real header is
            // packed. AES among its coders means the names themselves are locked.
            guard let coders = r.streamsInfoCoders() else { return .unknown }
            return coders.contains(aesCoder) ? .headersLocked : .unknown
        case 0x01:
            // A plain header: ArchiveProperties?, AdditionalStreams?, MainStreamsInfo.
            guard let next = r.byte() else { return .unknown }
            var property = next
            if property == 0x02 { guard r.skipProperties() else { return .unknown }; property = r.byte() ?? 0 }
            if property == 0x03 { return .unknown }   // additional streams: rare, not read
            guard property == 0x04, let coders = r.streamsInfoCoders() else { return .unknown }
            return coders.contains(aesCoder) ? .membersLocked(nil) : .open
        default:
            return .unknown
        }
    }

    /// 7-Zip's header reader: just enough of it to reach the folders' coders.
    struct Reader {
        let bytes: [UInt8]
        var at = 0

        mutating func byte() -> UInt8? {
            guard at < bytes.count else { return nil }
            defer { at += 1 }
            return bytes[at]
        }

        /// 7-Zip's NUMBER: the first byte's leading ones say how many more bytes follow.
        mutating func number() -> Int? {
            guard let first = byte() else { return nil }
            var mask: UInt8 = 0x80, value = 0
            for i in 0..<8 {
                if first & mask == 0 {
                    let high = Int(first & (mask &- 1))
                    return value | (high << (8 * i))
                }
                guard let next = byte() else { return nil }
                value |= Int(next) << (8 * i)
                mask >>= 1
            }
            return value
        }

        mutating func skip(_ n: Int) -> Bool {
            guard n >= 0, at + n <= bytes.count else { return false }
            at += n
            return true
        }

        mutating func skipProperties() -> Bool {
            while let type = byte() {
                if type == 0x00 { return true }
                guard let size = number(), skip(size) else { return false }
            }
            return false
        }

        /// The digests vector: an "all defined" byte, or a bit vector, then a CRC each.
        mutating func skipDigests(_ count: Int) -> Bool {
            guard let all = byte() else { return false }
            var defined = count
            if all == 0 {
                defined = 0
                var mask: UInt8 = 0, current: UInt8 = 0
                for _ in 0..<count {
                    if mask == 0 { guard let c = byte() else { return false }; current = c; mask = 0x80 }
                    if current & mask != 0 { defined += 1 }
                    mask >>= 1
                }
            }
            return skip(4 * defined)
        }

        /// Every coder id in a StreamsInfo's folders, or nil when it cannot be read.
        mutating func streamsInfoCoders() -> [[UInt8]]? {
            var coders: [[UInt8]] = []
            while let id = byte() {
                switch id {
                case 0x00:
                    return coders
                case 0x06:   // PackInfo: PackPos, NumPackStreams, then Size/CRC lists
                    guard number() != nil, let n = number() else { return nil }
                    while let sub = byte(), sub != 0x00 {
                        if sub == 0x09 { for _ in 0..<n { guard number() != nil else { return nil } } }
                        else if sub == 0x0A { guard skipDigests(n) else { return nil } }
                        else { return nil }
                    }
                case 0x07:   // UnpackInfo: Folder, NumFolders, External, Folders…
                    guard byte() == 0x0B, let folders = number(), byte() == 0x00 else { return nil }
                    var outs = 0
                    for _ in 0..<folders {
                        guard let numCoders = number() else { return nil }
                        var inTotal = 0, outTotal = 0
                        for _ in 0..<numCoders {
                            guard let flag = byte() else { return nil }
                            let idSize = Int(flag & 0x0F)
                            guard at + idSize <= bytes.count else { return nil }
                            coders.append(Array(bytes[at..<(at + idSize)]))
                            at += idSize
                            if flag & 0x10 != 0 {
                                guard let i = number(), let o = number() else { return nil }
                                inTotal += i; outTotal += o
                            } else {
                                inTotal += 1; outTotal += 1
                            }
                            if flag & 0x20 != 0 { guard let p = number(), skip(p) else { return nil } }
                        }
                        // Bind pairs, then the packed streams' indices.
                        for _ in 0..<max(0, outTotal - 1) { guard number() != nil, number() != nil else { return nil } }
                        let packed = inTotal - max(0, outTotal - 1)
                        if packed > 1 { for _ in 0..<packed { guard number() != nil else { return nil } } }
                        outs += outTotal
                    }
                    // CodersUnpackSize, then an optional CRC list, then End.
                    guard byte() == 0x0C else { return nil }
                    for _ in 0..<outs { guard number() != nil else { return nil } }
                    while let sub = byte(), sub != 0x00 {
                        if sub == 0x0A { guard skipDigests(folders) else { return nil } } else { return nil }
                    }
                case 0x08:   // SubStreamsInfo: the coders are already read
                    return coders
                default:
                    return nil
                }
            }
            return coders
        }
    }

    static func name(_ slice: ArraySlice<UInt8>) -> String {
        String(decoding: slice, as: UTF8.self).replacingOccurrences(of: "\\", with: "/")
    }
}

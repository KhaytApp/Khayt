import Foundation
import Testing
@testable import KhaytCore

/// A RAR or 7-Zip archive's lock, read from its own headers (`ArchiveLocks`),
/// against HAND-BUILT headers — the bytes each format's specification lays
/// down, no tool needed — and their unlocked twins, so the check never fires
/// on an open archive.
struct ArchiveLocksTests {

    // MARK: - RAR 4

    /// Signature, a main header with `mainFlags`, one file header with
    /// `fileFlags` naming `a.stl`, and the end block. CRCs are not read.
    static func rar4(mainFlags: UInt16 = 0, fileFlags: UInt16 = 0x8000) -> Data {
        var b: [UInt8] = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00]
        b += [0, 0, 0x73] + le16(mainFlags) + le16(13) + [0, 0, 0, 0, 0, 0]
        let name = Array("a.stl".utf8)
        b += [0, 0, 0x74] + le16(fileFlags) + le16(UInt16(32 + name.count))
        b += le32(0) + le32(684) + [2] + le32(0) + le32(0) + [29, 0x30] + le16(UInt16(name.count)) + le32(0x20) + name
        b += [0, 0, 0x7B] + le16(0x4000) + le16(7)
        return Data(b)
    }

    @Test("RAR 4: a file header's flag 0x04 locks that member; without it the archive is open")
    func rar4Members() {
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar4(fileFlags: 0x8004)) == .membersLocked(["a.stl"]))
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar4()) == .open)
    }

    @Test("RAR 4: the main header's flag 0x80 means the names themselves are locked")
    func rar4Headers() {
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar4(mainFlags: 0x0080)) == .headersLocked)
    }

    // MARK: - RAR 5

    /// One RAR 5 block: CRC32 (not read), the header's size, the header.
    static func block(_ header: [UInt8]) -> [UInt8] { [0, 0, 0, 0, UInt8(header.count)] + header }

    static func rar5(encryptedFile: Bool = false, archiveEncrypted: Bool = false) -> Data {
        var b: [UInt8] = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00]
        if archiveEncrypted { b += block([4, 0, 0, 0]) }
        b += block([1, 0, 0])                                     // main archive header
        let name = Array("a.stl".utf8)
        let extra: [UInt8] = encryptedFile ? [2, 0x01, 0] : []     // record: size 2, type 1 (encryption), version 0
        var file: [UInt8] = [2, encryptedFile ? 0x03 : 0x02]       // type 2, flags: extra? + data
        if encryptedFile { file += [UInt8(extra.count)] }
        file += [0]                                               // data size
        file += [0, 0, 0, 0, 0, UInt8(name.count)] + name         // file flags, size, attr, comp, host, name
        file += extra
        b += block(file)
        b += block([5, 0, 0])                                     // end of archive
        return Data(b)
    }

    @Test("RAR 5: a file header's encryption record locks that member; without it the archive is open")
    func rar5Members() {
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar5(encryptedFile: true)) == .membersLocked(["a.stl"]))
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar5()) == .open)
    }

    @Test("RAR 5: an archive encryption header means the names themselves are locked")
    func rar5Headers() {
        #expect(ArchiveLocks.verdict(kind: "rar", data: Self.rar5(archiveEncrypted: true)) == .headersLocked)
    }

    // MARK: - 7-Zip

    /// The 32-byte start header pointing at `header`, which follows it.
    static func sevenZip(_ header: [UInt8]) -> Data {
        var b: [UInt8] = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0x00, 0x04] + le32(0)
        b += le64(0) + le64(UInt64(header.count)) + le32(0)
        return Data(b + header)
    }

    static let aes: [UInt8] = [0x24, 0x06, 0xF1, 0x07, 0x01, 0x01, 0x00]      // flag (4-byte id, props), id, 1 prop byte
    static let lzma: [UInt8] = [0x23, 0x03, 0x01, 0x01, 0x05, 0x5D, 0, 0, 0x10, 0]

    /// StreamsInfo with one folder of `coders` (each one in, one out, chained).
    static func streams(_ coders: [[UInt8]]) -> [UInt8] {
        var s: [UInt8] = [0x06, 0x00, 0x01, 0x09, 0x10, 0x00]      // PackInfo: pos 0, 1 stream, size 16
        s += [0x07, 0x0B, 0x01, 0x00, UInt8(coders.count)]        // UnpackInfo: 1 folder, not external
        for c in coders { s += c }
        for i in 0..<max(0, coders.count - 1) { s += [UInt8(i + 1), UInt8(i)] }   // bind pairs
        s += [0x0C] + Array(repeating: 0x20, count: coders.count) + [0x00]      // unpack sizes, end
        return s + [0x00]
    }

    @Test("7-Zip: an AES-coded EncodedHeader means the names are locked; an LZMA-only one does not say")
    func sevenZipHeader() {
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x17] + Self.streams([Self.aes, Self.lzma]))) == .headersLocked)
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x17] + Self.streams([Self.lzma]))) == .unknown,
                "a header only compressed hides its folders: unknown, never open")
    }

    @Test("7-Zip: a plain header with an AES folder locks the members; with LZMA only it is open")
    func sevenZipPlain() {
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x01, 0x04] + Self.streams([Self.aes, Self.lzma]) + [0x00]))
                == .membersLocked(nil))
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x01, 0x04] + Self.streams([Self.lzma]) + [0x00])) == .open)
    }

    @Test("bytes that are not the format, or cut short, are unknown — never a lock and never 'open'")
    func garbage() {
        #expect(ArchiveLocks.verdict(kind: "rar", data: Data([1, 2, 3])) == .unknown)
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x01]).prefix(20)) == .unknown)
        #expect(ArchiveLocks.verdict(kind: "7z", data: Self.sevenZip([0x55, 0x00])) == .unknown)
        #expect(ArchiveLocks.verdict(kind: "zip", data: Self.rar4(fileFlags: 0x8004)) == .unknown)
    }

    static func le16(_ v: UInt16) -> [UInt8] { [UInt8(v & 0xFF), UInt8(v >> 8)] }
    static func le32(_ v: UInt32) -> [UInt8] { (0..<4).map { UInt8((v >> (8 * $0)) & 0xFF) } }
    static func le64(_ v: UInt64) -> [UInt8] { (0..<8).map { UInt8((v >> (8 * $0)) & 0xFF) } }
}

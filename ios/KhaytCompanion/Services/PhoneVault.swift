import Foundation
import KhaytCore

// ── KHAYT VAULT ON THE PHONE (iPhone parity phase 7a) ─────────────────────
//
// The phone-sized form of the Mac's Vault, signed off by Turki in Figma
// (frame 290:117): browse the shop's sealed files, see their versions, save
// one to this phone, and make, copy or turn off private share links. All of
// it is the shared KhaytCore code (`VaultClient`, `VaultMeta`, `VaultDownload`,
// `VaultLinks`, `VaultLinkKeychain`) under the phone's own Khayt Cloud
// sign-in, whose session already holds the shop's data key (`CloudSession.dek`).
// Nothing is asked of the Mac. Uploading and sync stay on the Mac.
//
// ── SECRETS ───────────────────────────────────────────────────────────────
//
// The session token and the shop key never leave `CloudSession`. A share
// link's secret is the part after `#`: it is kept in this phone's Keychain
// (`VaultLinkKeychain`) and spelt out only by Copy link and Send on WhatsApp,
// as on the Mac. `VaultLink`'s description withholds it, so a log line or an
// error cannot carry it. Nothing here prints.
//
// ── NO ROLLBACK MEMORY ────────────────────────────────────────────────────
//
// The Mac remembers the newest `seq` it has seen for each file and refuses an
// older sealed record (`lastSeenSeq`). The phone browses and keeps no sync
// state, so it opens records with `lastSeenSeq: nil`: a server replaying an
// older name or version is not caught here. Every byte downloaded is still
// checked against its sealed record (`VaultDownload`), so content cannot be
// swapped; only a stale listing could be shown.

/// One file in the vault, as the list and the file page show it.
struct PhoneVaultFile: Identifiable, Hashable {
    struct Version: Equatable, Identifiable {
        let version: Int
        let createdAt: String?
        let deviceId: String?
        let size: Int
        var id: Int { version }
    }
    let fileId: String
    let name: String
    /// The folder it sits in, from its sealed `path` ("Parts/drone.3mf" → "Parts").
    let folder: String
    let size: Int
    let head: Int?
    let versions: [Version]
    let updatedAt: String?
    /// The feed row, for a download or a link. Nil for the sample vault.
    let row: VaultClient.FeedFile?
    var id: String { fileId }

    func hash(into hasher: inout Hasher) { hasher.combine(fileId) }
    static func == (a: PhoneVaultFile, b: PhoneVaultFile) -> Bool {
        a.fileId == b.fileId && a.name == b.name && a.head == b.head && a.versions == b.versions
    }
}

/// One share link, as the Links list shows it.
struct PhoneVaultLink: Identifiable, Equatable {
    let grantId: String
    let names: [String]
    let state: String
    let used: Int
    let maxDownloads: Int?
    let expiresAt: String?
    let password: Bool
    /// This phone holds the secret, so Copy link works.
    let madeHere: Bool
    /// Made here but not finished (not every file was added, and the clean-up
    /// did not reach the cloud): it may be live, so it is shown to be turned off.
    var halfMade = false
    var id: String { grantId }
}

enum PhoneVaultState: Equatable {
    case signedOut
    /// The cloud answers 404 to the vault: it is not switched on for the shop.
    case off
    case ready(used: Int, limit: Int, files: [PhoneVaultFile])
    case problem(String)
}

extension KhaytAPIClient {

    /// The vault, opened with this phone's cloud session, or nil signed out.
    private func vaultParts() -> (client: VaultClient, keys: VaultKeys)? {
        guard let cloud = cloudShop, let keys = try? VaultKeys(shopDek: cloud.dek) else { return nil }
        let connection = CloudReader.Connection(url: cloud.url, shopId: cloud.shopId, storedToken: "")
        let client = VaultClient(connection: connection, token: cloud.token,
                                 fetch: { try await CloudReader.session.data(for: $0) })
        return (client, keys)
    }

    private func vaultLinks() -> VaultLinks? {
        guard let parts = vaultParts() else { return nil }
        return VaultLinks(client: parts.client, keys: parts.keys, secrets: VaultLinkKeychain())
    }

    func vaultState() async -> PhoneVaultState {
        if isSampleShop { return SampleVault.state }
        guard let parts = vaultParts() else { return cloud == nil ? .signedOut : .problem(cloudShopWords) }
        do {
            let usage = try await parts.client.usage()
            var rows: [VaultClient.FeedFile] = []
            var since = 0
            for _ in 0..<50 {
                let feed = try await parts.client.files(since: since)
                rows.append(contentsOf: feed.files)
                since = feed.rev
                if !feed.more { break }
            }
            return .ready(used: usage.used.total, limit: usage.limits.maxVaultBytes,
                          files: Self.vaultFiles(rows, vaultKey: parts.keys.vaultKey))
        } catch VaultClient.Failure.vaultOff {
            return .off
        } catch {
            return .problem(Self.vaultWords(error))
        }
    }

    /// The feed's rows, opened: live (not purged or trashed) files with a
    /// head and a record this shop's key opens, newest first. A row whose
    /// record will not open is left out, never shown under a made-up name.
    nonisolated static func vaultFiles(_ rows: [VaultClient.FeedFile], vaultKey: Data) -> [PhoneVaultFile] {
        var latest: [String: VaultClient.FeedFile] = [:]
        for row in rows { latest[row.fileId] = row }   // the feed's later row wins
        return latest.values.compactMap { row -> PhoneVaultFile? in
            guard !row.purged, !row.trashed, row.head != nil,
                  let opened = try? VaultMeta.open(row, vaultKey: vaultKey, lastSeenSeq: nil) else { return nil }
            let meta = opened.meta
            let folder = meta.path.split(separator: "/").dropLast().joined(separator: "/")
            let versions = row.versions.sorted { $0.version > $1.version }.map {
                PhoneVaultFile.Version(version: $0.version, createdAt: $0.createdAt, deviceId: $0.deviceId, size: $0.plaintextSize)
            }
            return PhoneVaultFile(fileId: row.fileId, name: meta.name.isEmpty ? meta.path : meta.name, folder: folder,
                                  size: meta.size, head: row.head, versions: versions,
                                  updatedAt: row.headVersion?.createdAt, row: row)
        }
        .sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
    }

    /// Download one version to a folder of its own, under its own name, for
    /// the share sheet. Checked chunk by chunk against its sealed record.
    func vaultDownload(_ file: PhoneVaultFile, version: Int?) async throws -> URL {
        guard let row = file.row, let parts = vaultParts() else { throw KhaytAPIError.server(L10n.tr("vault.download.failed")) }
        let dir = FileManager.default.temporaryDirectory.appending(path: "vault-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = Self.safeFilename(file.name)
        do {
            _ = try await VaultDownload.run(row, version: version, client: parts.client, keys: parts.keys,
                                            lastSeenSeq: nil, to: dir.appending(path: name))
        } catch {
            try? FileManager.default.removeItem(at: dir)
            throw KhaytAPIError.server(Self.vaultWords(error))
        }
        return dir.appending(path: name)
    }

    /// A file name the Files app takes: no path separators, never empty.
    nonisolated static func safeFilename(_ name: String) -> String {
        let cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty || cleaned == "." || cleaned == ".." ? "vault-file" : cleaned
    }

    // MARK: - Links

    func vaultLinkList(names: [String: String]) async throws -> [PhoneVaultLink] {
        if isSampleShop { return SampleVault.links }
        guard let links = vaultLinks() else { return [] }
        var out: [PhoneVaultLink] = []
        // `tidy`, as the Mac's Links sheet: a dead link's secret is forgotten,
        // a half-made one past its grace is revoked, and each says what it is here.
        let (grants, local) = await links.tidy(try await links.list())
        for g in grants {
            out.append(PhoneVaultLink(grantId: g.grantId, names: g.items.map { names[$0.fileId] ?? "—" },
                                      state: g.state.rawValue, used: g.used, maxDownloads: g.limits.maxDownloads,
                                      expiresAt: g.expiresAt, password: g.password,
                                      madeHere: local[g.grantId] == .copyable, halfMade: local[g.grantId] == .incomplete))
        }
        return out.sorted { $0.grantId > $1.grantId }
    }

    /// Make a link to one file's head. The secret goes to this phone's Keychain.
    func makeVaultLink(_ file: PhoneVaultFile, options: VaultLinks.Options) async throws -> VaultLink {
        guard let row = file.row, let links = vaultLinks() else { throw KhaytAPIError.server(L10n.tr("vault.link.failed")) }
        do {
            return try await links.create([VaultLinks.Source(row: row, lastSeenSeq: nil)], options: options).link
        } catch {
            throw KhaytAPIError.server(Self.vaultWords(error))
        }
    }

    /// The link again, when this phone made it.
    func vaultLink(_ grantId: String) async -> VaultLink? { await vaultLinks()?.link(grantId) }

    func turnOffVaultLink(_ grantId: String) async throws {
        guard let links = vaultLinks() else { return }
        do { _ = try await links.revoke(grantId) } catch { throw KhaytAPIError.server(Self.vaultWords(error)) }
    }

    /// The vault's refusals in the phone's words; anything else one plain line.
    nonisolated static func vaultWords(_ error: Error) -> String {
        switch error {
        case VaultClient.Failure.noVault, VaultClient.Failure.vaultOff: return L10n.tr("vault.err.off")
        case VaultClient.Failure.readOnly: return L10n.tr("vault.err.read_only")
        case VaultClient.Failure.vaultOver: return L10n.tr("vault.err.over")
        case VaultLinks.Failure.weakPassword: return L10n.format("vault.err.weak_password", VaultCrypto.linkPasswordMinimum)
        case VaultLinks.Failure.secretNotHere: return L10n.tr("vault.err.other_device")
        // A clean-up that failed is not "nothing was shared": the half-made
        // link is live until it is turned off (the Mac's `linkProblem`).
        case VaultLinks.Failure.incomplete(_, _, _, let revoked, _):
            return L10n.tr(revoked ? "vault.err.incomplete" : "vault.err.incomplete_live")
        default: return L10n.tr("vault.err.other")
        }
    }

    /// The link's options from the sheet's three choices.
    nonisolated static func vaultLinkOptions(expiresInDays: Int?, maxDownloads: Int?, password: String?,
                                            now: Date = Date()) -> VaultLinks.Options {
        var o = VaultLinks.Options()
        o.maxDownloads = maxDownloads
        o.expiresAt = expiresInDays.map { now.addingTimeInterval(Double($0) * 86_400) }
        let p = password?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        o.password = p.isEmpty ? nil : p
        return o
    }
}

/// The sample shop's vault: a few files and links, so the screens can be seen
/// with no cloud account (as `SampleLibrary` does for the library). Nothing in
/// it opens, downloads or makes a real link.
enum SampleVault {
    static let files: [PhoneVaultFile] = [
        file("sv-1", "Drone arm v4.3mf", "Parts", 42_000_000, versions: 3, day: "2026-12-01"),
        file("sv-2", "Cable clip set.stl", "Parts", 3_100_000, versions: 1, day: "2026-11-28"),
        file("sv-3", "Crown models — batch 12.zip", "Dental", 188_000_000, versions: 2, day: "2026-11-17"),
        file("sv-4", "Trophy base.3mf", "Trophies", 12_400_000, versions: 1, day: "2026-11-09"),
    ]
    static var state: PhoneVaultState { .ready(used: 8_400_000_000, limit: 20_000_000_000, files: files) }
    static let links: [PhoneVaultLink] = [
        PhoneVaultLink(grantId: "sample-2", names: ["Drone arm v4.3mf"], state: "ok", used: 2, maxDownloads: 5,
                       expiresAt: "2026-12-08T12:00:00.000Z", password: false, madeHere: true),
        PhoneVaultLink(grantId: "sample-1", names: ["Crown models — batch 12.zip"], state: "used-up", used: 1, maxDownloads: 1,
                       expiresAt: nil, password: true, madeHere: false),
    ]

    private static func file(_ id: String, _ name: String, _ folder: String, _ size: Int, versions: Int, day: String) -> PhoneVaultFile {
        PhoneVaultFile(fileId: id, name: name, folder: folder, size: size, head: versions,
                       versions: (1...versions).reversed().map { .init(version: $0, createdAt: $0 == versions ? day : nil, deviceId: nil, size: size) },
                       updatedAt: day, row: nil)
    }
}

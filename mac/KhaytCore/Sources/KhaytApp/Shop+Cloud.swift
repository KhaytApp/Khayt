import Foundation
import UniformTypeIdentifiers
import AppKit
import Observation
import KhaytCore

extension Shop {

    // MARK: - Keeping the shop's data

    /// Take the day's backup, once, when a real book is opened.
    ///
    /// A shop running only this app had no backup at all — one disk failure
    /// from losing its book. Khayt writes one a day into the same folder, so
    /// between them the two apps keep one set of backups rather than two that
    /// each know half the days.
    ///
    /// Failure is recorded and not raised: a backup that could not be written
    /// is worth saying out loud, and is not a reason to refuse to open the
    /// book it was protecting.
    func keepTheDaysBackup() async {
        guard let build = source.build else { lastBackup = nil; return }
        // Only the app holding the book. Two apps writing the same folder in
        // the same second is a race for no gain, and the one that does not own
        // the store is the one reading a copy.
        guard StoreLock.weOwnIt(build) else {
            lastBackup = Backups.lastBackupDay(in: Backups.directory(for: build))
            return
        }
        do {
            _ = try await Backups.writeDaily(for: build, engine: engine)
            backupProblem = nil
        } catch {
            backupProblem = self.said(error)
        }
        lastBackup = Backups.lastBackupDay(in: Backups.directory(for: build))
        lastCrash = LastWords.read(for: build)
    }

    // MARK: - What the cloud held, last time this app looked

    /// The cloud's own store as this app last saw it, and the revision it was.
    ///
    /// ── WHY THIS HAS TO EXIST FOR `?since=` TO ────────────────────────────
    ///
    /// khayt-cloud sends the base blob ONLY to a caller that is behind it. A
    /// device that is already current asks `?since=N` and gets the deltas
    /// after N and nothing else — which is the entire saving, and which leaves
    /// nothing to fold those deltas onto unless the device kept the store it
    /// had at N. So the two changes are one change.
    ///
    /// IN MEMORY, NOT ON DISK, deliberately. A relaunch pulls cold exactly as
    /// this app always has, which is the behaviour every failure falls back to
    /// — and nothing here has to be reconciled with a book on disk that is the
    /// SHOP's copy, not the cloud's. The two are different stores and confusing
    /// them is how a sync writes somebody else's records over yours.
    struct CloudSeen {
        /// The shop it belongs to. A book that switches clouds must not fold a
        /// new shop's chain onto an old shop's store.
        let shopId: String
        let rev: Int
        let store: [String: JSONValue]
    }

    /// The highest revision this book has seen of its cloud, per shop — the
    /// client-side rollback check (`CloudReader.RevisionMemory`). Kept in user
    /// defaults for a book on disk; a book with no file behind it (the sample,
    /// and tests) keeps it in memory only.
    var cloudRevisions: CloudReader.RevisionMemory {
        source.build == nil ? ephemeralCloudRevisions : .standard
    }

    /// The revision a pull was refused at for going backwards, while it still is.
    var cloudRollbackRefused: Int? {
        guard let connection = try? CloudReader.connection(settingsDict) else { return nil }
        return cloudRevisions.refusal(connection)
    }

    /// The shop reset or restored its cloud on purpose: carry on from the
    /// older copy. The next check pulls it cold, as after any reset.
    func acceptCloudRollback() {
        guard permitted("cloud", "edit") else { return }
        guard let connection = try? CloudReader.connection(settingsDict) else { return }
        if cloudRevisions.accept(connection) {
            forgetCloud()
            cloudProblem = nil
        }
    }

    /// Pull the cloud's store, asking only for what this app has not seen.
    ///
    /// Falls back to a cold pull — no `since`, base included — whenever the
    /// cache cannot be trusted, and that list is the whole safety argument:
    ///
    ///   * no cache at all (first pull of the run, or after a whole-book push);
    ///   * a cache belonging to a different shop;
    ///   * a reply whose head is BEHIND the cache, which means the cloud went
    ///     backwards — a reset, or a restore from a backup. Folding a shorter
    ///     chain onto a store from the future would report this device's own
    ///     records as the cloud's, and then push them.
    ///
    /// A cold pull is what this app did on every save until now, so every one
    /// of those is a return to the old cost, never to a wrong answer.
    func pullCloudStore(_ connection: CloudReader.Connection, token: String,
                        dek: Data, engine: KhaytEngine,
                        fetch: (URLRequest) async throws -> (Data, URLResponse))
    async throws -> (reply: CloudReader.Reply, folded: CloudReader.Folded) {
        let warm = cloudSeen.flatMap { $0.shopId == connection.shopId ? $0 : nil }
        if let warm {
            let reply = try await CloudReader.pull(connection, token: token,
                                                   since: warm.rev, memory: cloudRevisions,
                                                   fetch: fetch)
            if reply.rev >= warm.rev {
                let folded = try await CloudReader.store(reply, dek: dek, engine: engine,
                                                         onto: warm.store)
                cloudSeen = CloudSeen(shopId: connection.shopId, rev: reply.rev,
                                      store: folded.store)
                return (reply, folded)
            }
            // The cloud is behind what this app remembers. Distrust the memory.
            forgetCloud()
        }
        let reply = try await CloudReader.pull(connection, token: token,
                                               memory: cloudRevisions, fetch: fetch)
        let folded = try await CloudReader.store(reply, dek: dek, engine: engine)
        cloudSeen = CloudSeen(shopId: connection.shopId, rev: reply.rev, store: folded.store)
        return (reply, folded)
    }

    /// Remember what the cloud holds now that this device has changed it.
    ///
    /// After a delta push the cloud's store is the one just pulled with this
    /// payload folded on — which `sendToCloud` computes anyway, to say what is
    /// true now rather than what was true before the send.
    func rememberCloud(shopId: String, rev: Int, store: [String: JSONValue]) {
        cloudSeen = CloudSeen(shopId: shopId, rev: rev, store: store)
    }

    /// Forget it. Used after a whole-book push, where what the service ended up
    /// holding is worth one cold pull rather than an argument.
    /// What was merged goes with it: a cloud that went back and climbed to the same revision holds
    /// something else, and must be merged before anything is sent over it.
    func forgetCloud() {
        cloudSeen = nil
        cloudMerged = nil
    }

    /// What this sign-in may do to the shop, as the cloud recorded it.
    ///
    /// `settings.cloud.role` is written by `CloudSignIn`. The service refuses
    /// a WRITE from `viewer` and allows every other role — `owner` for the
    /// shop's own token, and a member account's role otherwise — so the rule
    /// is stated the way the server states it: only a viewer is stopped.
    ///
    /// UNKNOWN IS ALLOWED, deliberately, and it is the opposite of the usual
    /// rule here. A book that predates this field, or one that arrived by
    /// restore, has no role at all — and refusing to sync it would break
    /// syncing for every existing install to guard against a case the server
    /// already refuses properly. The server is the authority; this only saves
    /// a viewer from being told its token is broken.
    var cloudRoleCanWrite: Bool { Self.cloudRoleCanWrite(settingsDict) }

    static func cloudRoleCanWrite(_ settings: [String: JSONValue]) -> Bool {
        guard case .object(let cloud)? = settings["cloud"],
              case .string(let role)? = cloud["role"] else { return true }
        return role.lowercased() != "viewer"
    }

    /// The same, as a function of the settings alone — `settingsValue` is only
    /// the model's to set, and a rule about a shop's data should be testable
    /// without building one.
    static func cloudConnected(_ settings: [String: JSONValue]) -> Bool {
        guard case .object(let cloud)? = settings["cloud"] else { return false }
        if case .bool(let on)? = cloud["enabled"], on == false { return false }
        guard case .string(let shop)? = cloud["shopId"], !shop.isEmpty else { return false }
        // A shop that started connecting and never finished is not connected,
        // and telling it its changes are stranded would be a false alarm.
        if case .bool(let verified)? = cloud["verified"] { return verified }
        return false
    }

    // MARK: - What the cloud holds

    // MARK: - Orders a storefront has already sent

    func publishLivePrinters() async {
        guard case .store(let build) = source else { return }
        let connection = try? CloudReader.connection(settingsDict), turn = cloudTurn
        await livePublisher.publishIfDue(
            rows: machinesLive(), engine: engine, connection: connection, dek: cloudDek, canWrite: cloudRoleCanWrite,
            still: { self.cloudTurn == turn },
            token: { [weak self] in
                guard let self, let c = connection else { return nil }
                _ = self
                return try? await Secrets.open(c.storedToken, for: build)
            })
    }

    /// Has somebody unlocked the cloud this session?
    var cloudUnlocked: Bool { cloudDek != nil }

    /// The key the off-site backup seals the book with — the cloud's own data
    /// key, so a backup opens on a new Mac with the passphrase. Nil while the
    /// cloud is locked or not set up, and then nothing is uploaded.
    var offsiteKey: Data? { cloudDek }

    /// "Remember me on this Mac", from the sign-in sheet. On unless the shop
    /// turned it off: keeping the key is what stops the passphrase being asked
    /// at every launch, and a shared Mac is the case to opt out for.
    static let rememberCloudKeyDefault = "cloud.rememberOnThisMac"
    static var rememberCloudKey: Bool {
        UserDefaults.standard.object(forKey: rememberCloudKeyDefault) as? Bool ?? true
    }

    /// Keep the unwrapped key on this Mac, or make sure none is kept, as the
    /// shop chose.
    private func keepCloudKey(_ dek: Data, keyset: [String: JSONValue], shopId: String) async {
        if Self.rememberCloudKey {
            await CloudKeyMemory.remember(dek, fingerprint: CloudKeyMemory.fingerprint(of: .object(keyset)) ?? "",
                                          shopId: shopId)
        } else {
            await CloudKeyMemory.forget(shopId: shopId)
        }
    }

    /// The book's side of signing out: `settings.cloud.enabled = false`, and
    /// everything else in `settings.cloud` left as it was — the other app's
    /// Disconnect writes exactly this.
    nonisolated static func markSignedOut(_ root: inout [String: JSONValue]) {
        var settings = Self.settings(root)
        guard case .object(var cloud)? = settings["cloud"] else { return }
        cloud["enabled"] = .bool(false)
        settings["cloud"] = .object(cloud)
        root["settings"] = .object(settings)
    }

    /// Sign this Mac out of Khayt Cloud.
    ///
    /// What the other app's Disconnect does, and nothing more: stop syncing,
    /// drop the key (here, and the copy kept in the Keychain), and write
    /// `settings.cloud.enabled = false`. The book and the cloud copy both stay,
    /// and the address and email are kept so signing in again is two fields.
    ///
    /// `notice` is what the shop is told after: "Signed out" by default, or why
    /// (leaving the shop's team, `TeamSettings`).
    func signOutOfCloud(notice: String? = nil) async {
        guard permitted("cloud", "edit") else { return }
        // What this Mac remembered about the shop's deletion goes with the sign-in.
        forgetDeletionMemo()
        forgetCloudKey()
        if let shopId = cloudShopId { WhatsAppReports.forget(shopId) }
        guard let build = source.build else { return }
        do {
            try await StoreWriter.updateOffMain(build) { root in Self.markSignedOut(&root) }
            // It holds the paths of the shop's files.
            LinkedSeen.forget(beside: build.storeURL)
            await load(source)
            moveNotices = [notice ?? words.callIt("mac.cloud_signed_out")]
        } catch {
            cloudProblem = self.said(error)
        }
    }

    var cloudShopId: String? {
        guard case .object(let cloud)? = settingsDict["cloud"],
              case .string(let shopId)? = cloud["shopId"], !shopId.isEmpty else { return nil }
        return shopId
    }

    /// Unlock with the key this Mac kept at the last unlock, so opening the
    /// app does not ask for the passphrase again. Only while the book's keyset
    /// is the one that key came from; see `CloudKeyMemory`.
    func restoreCloudKey() async {
        guard permitted("cloud", "edit") else { return }
        guard Self.rememberCloudKey,
              cloudDek == nil, !cloudLockedByShop, Self.cloudConnected(settingsDict), let shopId = cloudShopId,
              let print = CloudKeyMemory.fingerprint(of: cloudKeyset()) else { return }
        guard let dek = await CloudKeyMemory.recall(shopId: shopId, fingerprint: print),
              cloudDek == nil else { return }
        cloudDek = dek
        // What was changed while the cloud was locked goes up now. It used to
        // wait for the next edit, hours later sometimes, and the phone heard
        // about the change only then (push review M3).
        bookChanged()
        flushPendingEvents(force: true)
    }

    /// Lock the cloud again: drop the data key and stop syncing until somebody
    /// unlocks it. The shop's own choice, from the menu bar.
    func forgetCloudKey() {
        // The cloud is the owner's (lib/rbac.js `cloud`).
        guard permitted("cloud", "edit") else { return }
        // Off this Mac as well: "Lock" means the next launch asks again.
        if let shopId = cloudShopId { Task { [forgetKeptCloudKey] in await forgetKeptCloudKey(shopId) } }
        // And no restore this session: the Keychain delete runs off the main
        // actor, and a reload in between would read the old key straight back.
        cloudLockedByShop = true
        cloudDek = nil
        cloudSent = nil
        // And what the cloud held, which is a decrypted copy of the shop's
        // book: locking the cloud and keeping its contents in memory would
        // be the opposite of what the menu item says.
        forgetCloud()
        cancelPendingSync()
        cloudTooLarge = nil
        syncStatus = Self.cloudConnected(settingsDict) ? .locked : .off
    }

    /// Is there anything this Mac could send, and the key to send it with?
    var canSendToCloud: Bool {
        cloudDek != nil && !cloudBusy && (cloudCheck?.sendable ?? 0) > 0
    }

    /// Ask Khayt Cloud what it holds and say how far apart the two books are.
    ///
    /// READ ONLY. Nothing is pushed, nothing is merged and nothing is written
    /// on either side — this counts. `cloud-backend.js` §7 is why: a push with
    /// a baseRev the server accepts replaces its newer copy and every device
    /// pulls the older store down, with nothing said. Counting cannot do that.
    ///
    /// The passphrase is asked for, used, and not kept. It is the one thing
    /// Khayt deliberately stores nowhere — that is what makes the cloud copy
    /// end-to-end encrypted — so this app must ask each time and hold it no
    /// longer than the unwrap.
    /// Sign this Mac in to the shop's cloud, and unlock it in the same breath.
    ///
    /// THE TOKEN IS A SESSION, NOT A SETTING. The server issues it at login and
    /// it is sealed against the Keychain of the machine that asked — so a book
    /// carried to another Mac arrives with a token nothing here can read, and
    /// until this existed the only cure was to open the other app. That is the
    /// one thing this app is for not needing.
    ///
    /// Four things happen, in this order and for these reasons:
    ///
    ///   1. **Log in**, which is the only part that was missing.
    ///   2. **Unwrap the keyset with the passphrase, BEFORE anything is
    ///      written.** A token saved beside a passphrase that does not fit
    ///      leaves the shop connected and unable to read a word of its own
    ///      cloud data, which looks like the server losing it.
    ///   3. **Seal the token.** A token written in plaintext would sit in a
    ///      file that syncs, backs up and exports. `Secrets.seal` refuses
    ///      rather than downgrading, so a Mac with no Keychain is told.
    ///   4. **Write `settings.cloud` whole**, inside the write chain — the
    ///      same shape `renderer/settings.js` writes, so the other app reads
    ///      this Mac's sign-in as its own.
    ///
    /// The passphrase is used and not kept, the way `checkCloud` uses it: it is
    /// the one thing Khayt stores nowhere, which is what makes the cloud copy
    /// end-to-end encrypted.
    func signInToCloud(url: String, email: String, password: String,
                       passphrase: String) async {
        guard permitted("cloud", "edit") else { return }
        // Not while a sync for the shop before is still on its way.
        guard !cloudBusy else { return }
        cloudProblem = nil
        cloudBusy = true
        defer { cloudBusy = false }
        guard let build = source.build, let engine else {
            cloudProblem = words.callIt("mac.move_sample"); return
        }
        do {
            let session = try await CloudSignIn.logIn(url: url, email: email,
                                                      password: password, engine: engine)
            // ── WHERE THE KEYSET COMES FROM, AND WHY BOTH PLACES COUNT ────
            //
            // The server returns `keyset: null` from login quite legitimately —
            // it is stored and fetched separately (`PUT /v1/shops/{id}/keyset`),
            // and login does not always carry it. The book has its own copy,
            // which is what `checkCloud` has always unlocked with.
            //
            // So: the server's when it sends one, because another device may
            // have rotated it; otherwise the book's. Demanding it from the
            // login response refused a shop whose book HAS a key — which is
            // precisely the restored-book case this whole path exists for, and
            // it is how this was found.
            var fromServer = true
            var keysetValue = session.keyset
            if keysetValue == nil {
                keysetValue = cloudKeyset()
                fromServer = false
            }
            guard case .object(let keyset)? = keysetValue else {
                throw CloudSignIn.Failure.noKeyset
            }
            guard case .object(let wrappedFields)? = keyset["wrappedByPassphrase"],
                  let wrapped = try? JSONDecoder().decode(
                      SyncCrypto.Blob.self,
                      from: JSONEncoder().encode(JSONValue.object(wrappedFields)))
            else {
                throw CloudReader.Failure.malformed("the keyset has no passphrase-wrapped key")
            }
            // Before the write, so a wrong passphrase changes nothing.
            // The keyset says how its key was stretched — `lib/sync-crypto.js`
            // writes `kdf` when it creates one and reads it back to unlock.
            // Built-in defaults would refuse a keyset made with anything else,
            // with a decryption error that says nothing about why.
            let dek = try SyncCrypto.unwrapDek(secret: passphrase, wrapped: wrapped,
                                               kdf: SyncCrypto.Kdf.from(keyset["kdf"]))
            let published = try await completeCloudSignIn(build: build, url: url, email: email, session: session,
                                                          keyset: keyset, dek: dek, fromServer: fromServer)
            moveNotices = fromServer || published
                ? [words.callIt("mac.cloud_signed_in")] + (published ? [words.callIt("mac.cloud_key_published")] : [])
                : [words.callIt("mac.cloud_signed_in"), words.callIt("mac.cloud_key_local")]
        } catch let failure as CloudSignIn.Failure {
            cloudProblem = failure.errorDescription ?? String(describing: failure)
        } catch let locked as Secrets.Failure {
            cloudProblem = words.callIt("mac.cloud_signin_failed") + " " + locked.description
        } catch let crypto as SyncCrypto.Failure {
            // The overwhelmingly common one, and worth its own sentence: the
            // login succeeded and the passphrase did not fit.
            cloudProblem = words.callIt("mac.cloud_wrong_passphrase")
                + " (" + String(describing: crypto) + ")"
        } catch {
            cloudProblem = words.callIt("mac.cloud_signin_failed") + " "
                + ((error as? LocalizedError)?.errorDescription ?? self.said(error))
        }
    }

    // MARK: - A forgotten sync passphrase: the recovery key (Figma 402:151)

    /// Why a recovery was refused: the desktop's codes (main.js `hub:cloud-recover`)
    /// plus the sheet's own `mismatch`. Each is said with the desktop's words.
    enum RecoverRefusal: String, Error, Equatable, CaseIterable {
        case wrongKey = "wrong_key", tooShort = "too_short", noRecovery = "no_recovery"
        case ownerOnly = "owner_only", changed, notSaved = "not_saved", mismatch
        /// The shop is switched off the internet: said as the switch says it, not as a network error.
        case offline

        var wordKey: String {
            switch self {
            case .wrongKey: "cloud.recover_wrong"
            case .tooShort: "cloud.recover_short"
            case .noRecovery: "cloud.recover_none"
            case .ownerOnly: "cloud.recover_owner_only"
            case .changed: "cloud.recover_changed"
            case .notSaved: "cloud.recover_not_saved"
            case .mismatch: "cloud.recover_mismatch"
            case .offline: "cloud.recover_not_saved"  // recoverCloud says the switch's own sentence
            }
        }
    }

    /// What the sheet refuses before anything is sent: an empty key, a new
    /// passphrase under six characters, two passphrases that differ (the
    /// desktop's order, renderer/settings.js).
    nonisolated static func recoverTyped(key: String, passphrase: String, again: String) -> RecoverRefusal? {
        if key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .wrongKey }
        if passphrase.utf16.count < SyncRecovery.passphraseMin { return .tooShort }
        if passphrase != again { return .mismatch }
        return nil
    }

    /// The new keyset, the data key it opens, and whether the keyset was the
    /// server's (false: the book's, put up because the cloud had none).
    typealias Recovered = (keyset: [String: JSONValue], dek: Data, fromServer: Bool)

    /// The server's keyset, re-wrapped and put back: `GET /keyset` (with its
    /// version), `SyncRecovery.recover`, `PUT /keyset` with If-Match. A 412
    /// (changed since it was read: another computer added a slot) is read
    /// again and re-wrapped ONCE, then said as `changed`; never a loop.
    ///
    /// Re-wrapped from the SERVER's keyset, not the book's (another computer
    /// may have added a slot), and the book's only when the server has none.
    /// Then the cloud is read once more just before the PUT: a keyset another
    /// device published meanwhile is never overwritten (the cloud's PUT has no
    /// condition for "still none"), and is taken as a 412 would be.
    ///
    /// Nothing is written here but the one PUT; the book is untouched.
    static func recoverKeyset(_ connection: CloudReader.Connection, token: String,
                              bookKeyset: [String: JSONValue]?, recoveryKey: String,
                              newPassphrase: String,
                              fetch: (URLRequest) async throws -> (Data, URLResponse)) async
        -> Result<Recovered, RecoverRefusal> {
        for attempt in 0..<2 {
            let read: (keyset: [String: JSONValue]?, version: String?)
            switch await readKeyset(connection, token: token, fetch: fetch) {
            case .failure(let refused): return .failure(refused)
            case .success(let r): read = r
            }
            var next: (keyset: [String: JSONValue], dek: Data)
            switch await recoverOffMain(keyset: read.keyset ?? bookKeyset ?? [:], recoveryKey: recoveryKey,
                                        newPassphrase: newPassphrase) {
            case .failure(let refused): return .failure(refused)
            case .success(let r): next = r
            }
            // khayt-cloud sends a version (an ETag, #258) and honours If-Match,
            // so this is for a server that does not (an older or self-hosted
            // one): with no version to send, the keyset is read once more right
            // before the write: one that changed meanwhile (a slot another
            // device added, or a keyset where there was none) is taken as a
            // 412 would be, never overwritten.
            if read.version == nil {
                switch await readKeyset(connection, token: token, fetch: fetch) {
                case .failure(let refused):
                    next.dek.resetBytes(in: 0..<next.dek.count); return .failure(refused)
                case .success(let now) where now.keyset != read.keyset:
                    next.dek.resetBytes(in: 0..<next.dek.count)
                    if attempt == 0 { continue }
                    return .failure(.changed)
                case .success: break
                }
            }
            do {
                var put = try CloudReader.request(connection, token: token, method: "PUT", tail: "/keyset")
                put.setValue("application/json", forHTTPHeaderField: "Content-Type")
                if let version = read.version { put.setValue("\"\(version)\"", forHTTPHeaderField: "If-Match") }
                put.httpBody = try JSONEncoder().encode(JSONValue.object(["keyset": .object(next.keyset)]))
                let (_, response) = try await fetch(put)
                switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
                case 200: return .success((next.keyset, next.dek, read.keyset != nil))
                case 412 where attempt == 0:
                    next.dek.resetBytes(in: 0..<next.dek.count); continue
                case 412: next.dek.resetBytes(in: 0..<next.dek.count); return .failure(.changed)
                case 403: next.dek.resetBytes(in: 0..<next.dek.count); return .failure(.ownerOnly)
                default: next.dek.resetBytes(in: 0..<next.dek.count); return .failure(.notSaved)
                }
            } catch {
                next.dek.resetBytes(in: 0..<next.dek.count)
                return .failure(error is OutboundBlocked ? .offline : .notSaved)
            }
        }
        return .failure(.changed)
    }

    /// `GET /keyset`: the server's keyset (nil when it has none) and its version.
    /// A `keyset` that is there but not an object is no recovery slot at all
    /// (the desktop takes any truthy value and refuses it), never the book's.
    static func readKeyset(_ connection: CloudReader.Connection, token: String,
                           fetch: (URLRequest) async throws -> (Data, URLResponse)) async
        -> Result<(keyset: [String: JSONValue]?, version: String?), RecoverRefusal> {
        do {
            let ask = try CloudReader.request(connection, token: token, method: "GET", tail: "/keyset")
            let (data, response) = try await fetch(ask)
            let http = response as? HTTPURLResponse
            switch http?.statusCode ?? 0 {
            case 200:
                guard case .object(let body)? = try? JSONDecoder().decode(JSONValue.self, from: data) else {
                    return .failure(.notSaved)
                }
                let version = SyncRecovery.version(etag: http?.value(forHTTPHeaderField: "ETag"), body: body)
                switch body["keyset"] {
                case .object(let k)?: return .success((k, version))
                case nil, .null?, .bool(false)?, .number(0)?, .string("")?: return .success((nil, version))
                default: return .failure(.noRecovery)
                }
            case 204: return .success((nil, nil))
            case 403: return .failure(.ownerOnly)
            default: return .failure(.notSaved)
            }
        } catch {
            return .failure(error is OutboundBlocked ? .offline : .notSaved)
        }
    }

    /// `POST /v1/logout` (khayt-cloud #271): the request that ends the
    /// session a refused recovery opened. `{ shopId }` and the fresh token.
    /// The gate is asked here, as for every signed request.
    nonisolated static func revokeRequest(_ connection: CloudReader.Connection, token: String) throws -> URLRequest {
        var base = connection.url
        while base.hasSuffix("/") { base.removeLast() }
        guard let url = URL(string: base + "/v1/logout"), url.scheme == "https" else {
            throw CloudReader.Failure.badAddress(connection.url)
        }
        try OutboundGate.shared.require(.cloud)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(JSONValue.object(["shopId": .string(connection.shopId)]))
        return request
    }

    /// Ends the session, once and quietly: what was refused is already said,
    /// and a session the cloud could not end still expires on its own. The
    /// token goes nowhere else and is not kept.
    static func revokeSession(_ connection: CloudReader.Connection, token: String,
                              fetch: (URLRequest) async throws -> (Data, URLResponse)) async {
        guard let request = try? revokeRequest(connection, token: token) else { return }
        _ = try? await fetch(request)
    }

    /// `revokeSession` without holding up the refusal on the sheet.
    static func endRefusedSession(_ connection: CloudReader.Connection, token: String) {
        let web = CloudReader.session
        Task(priority: .utility) {
            await revokeSession(connection, token: token) { try await web.data(for: $0) }
        }
    }

    /// `SyncRecovery.recover` off the main actor: it runs scrypt twice, and a
    /// server may set its cost up to `Kdf`'s ceiling, so the sheet would freeze.
    nonisolated static func recoverOffMain(keyset: [String: JSONValue], recoveryKey: String,
                                           newPassphrase: String) async
        -> Result<(keyset: [String: JSONValue], dek: Data), RecoverRefusal> {
        await Task.detached(priority: .userInitiated) {
            do {
                return .success(try SyncRecovery.recover(keyset: keyset, recoveryKey: recoveryKey,
                                                         newPassphrase: newPassphrase))
            } catch SyncRecovery.Failure.tooShort {
                return .failure(.tooShort)
            } catch SyncRecovery.Failure.noRecovery {
                return .failure(.noRecovery)
            } catch {
                return .failure(.wrongKey)
            }
        }.value
    }

    /// Sign in with the recovery key and a new sync passphrase (Figma 402:151,
    /// the desktop's `hub:cloud-recover`). The account signs in; the recovery
    /// key opens the data key; the new passphrase wraps it; the cloud takes
    /// the new keyset FIRST; and only then is this Mac signed in, exactly as
    /// `signInToCloud` would be. Any refusal changes nothing on this Mac.
    ///
    /// The key and the passphrases are used and not kept, logged or counted:
    /// they are never put in `cloudProblem`, `moveNotices` or telemetry.
    ///
    /// A refusal after the login ends the session it opened (`revokeSession`,
    /// POST /v1/logout, khayt-cloud #271): its token was never stored, and is
    /// not left live on the server either.
    ///
    /// → true only when this Mac is signed in with the new passphrase: the
    /// sheet closes on that, never on `cloudProblem` being empty.
    @discardableResult
    func recoverCloud(url: String, email: String, password: String, recoveryKey: String,
                      newPassphrase: String, again: String) async -> Bool {
        guard permitted("cloud", "edit") else { return false }
        // A second Return while the first is still at the cloud: one recovery, not two.
        guard !cloudBusy else { return false }
        cloudProblem = nil
        if let refused = Self.recoverTyped(key: recoveryKey, passphrase: newPassphrase, again: again) {
            cloudProblem = words.callIt(refused.wordKey); return false
        }
        cloudBusy = true
        defer { cloudBusy = false }
        guard let build = source.build, let engine else {
            cloudProblem = words.callIt("mac.move_sample"); return false
        }
        let session: CloudSignIn.Session
        do {
            session = try await CloudSignIn.logIn(url: url, email: email, password: password, engine: engine)
        } catch let blocked as OutboundBlocked {
            cloudProblem = outboundSentence(blocked); return false
        } catch let failure as CloudSignIn.Failure {
            cloudProblem = failure.errorDescription ?? String(describing: failure); return false
        } catch {
            cloudProblem = words.callIt("mac.cloud_signin_failed") + " " + ErrorText.plain(error); return false
        }
        var book: [String: JSONValue]?
        if case .object(let k)? = cloudKeyset() { book = k }
        // No stored token is needed to build the two requests: the fresh one signs them.
        let connection = CloudReader.Connection(url: url, shopId: session.shopId, storedToken: "")
        let web = CloudReader.session
        switch await Self.recoverKeyset(connection, token: session.token, bookKeyset: book, recoveryKey: recoveryKey,
                                        newPassphrase: newPassphrase, fetch: { try await web.data(for: $0) }) {
        case .failure(.offline):
            // Offline: nothing can reach the cloud, so there is no session to end from here.
            // Asked again for the switch's own reason (off here, opted out, still starting).
            do {
                try OutboundGate.shared.require(.cloud)
                cloudProblem = words.callIt(RecoverRefusal.notSaved.wordKey)
            } catch let blocked as OutboundBlocked {
                cloudProblem = outboundSentence(blocked)
            } catch {
                cloudProblem = words.callIt(RecoverRefusal.notSaved.wordKey)
            }
            return false
        case .failure(let refused):
            cloudProblem = words.callIt(refused.wordKey)
            Self.endRefusedSession(connection, token: session.token)
            return false
        case .success(let next):
            do {
                // The cloud has this keyset now, so there is nothing to publish.
                _ = try await completeCloudSignIn(build: build, url: url, email: email, session: session,
                                                  keyset: next.keyset, dek: next.dek, fromServer: true)
                moveNotices = [words.callIt("cloud.recover_done")]
                // The book's keyset went up because the cloud had none: the
                // book goes with it, or the cloud holds a key to nothing.
                // A send that fails says so in the main window; the recovery is done.
                if !next.fromServer { await sendToCloud() }
                return true
            } catch {
                // The cloud took the new passphrase, but this Mac could not save
                // its sign-in: signing in with the NEW passphrase finishes it.
                cloudProblem = words.callIt("mac.cloud_recover_saved_not_here")
                return false
            }
        }
    }

    /// What a sign-in does once the data key is open: the token sealed, the
    /// book's `settings.cloud` written, the key kept on this Mac, the book
    /// read again, and the book's keyset published when the cloud has none.
    /// Shared by the passphrase (`signInToCloud`) and the recovery key
    /// (`recoverCloud`), so the two write the same thing. Called only after
    /// everything that can refuse has passed: NOTHING before it is saved.
    /// → whether the book's keyset was published here.
    private func completeCloudSignIn(build: StoreReader.Build, url: String, email: String,
                                     session: CloudSignIn.Session, keyset: [String: JSONValue],
                                     dek: Data, fromServer: Bool) async throws -> Bool {
        // Both callers ask permitted("cloud", "edit") before anything else.
        // lock: callers — signInToCloud, recoverCloud
        let sealed = try await Secrets.seal(session.token, for: build)

        try await StoreWriter.updateOffMain(build) { root in
            var settings = Self.settings(root)
            // `lastServerRev: 0` on purpose, exactly as the other app writes
            // it: this machine has seen nothing from the server yet, and a
            // carried-over rev would let a push claim a base it never read.
            settings["cloud"] = .object([
                "enabled": .bool(true),
                "url": .string(url),
                "email": .string(email),
                "shopId": .string(session.shopId),
                "token": .string(sealed),
                "keyset": .object(keyset),
                "lastServerRev": .number(0),
                "verified": .bool(session.verified),
                "role": .string(session.role),
            ])
            root["settings"] = .object(settings)
            // A refusal may have been the sign-in that just ran out: every
            // page the cloud refused is owed one fresh try (republishAfterSignIn).
            for r in Self.rows(root, "printLog") {
                guard case .object(let o) = r, let id = Self.recordId(r),
                      let fields = PortalRepublish.afterSignIn(o) else { continue }
                StoreWriter.changeRecord(&root, collection: "printLog", id: id) { fields.apply(to: &$0) }
            }
        }

        cloudDek = dek
        cloudLockedByShop = false
        // A new token: a refused sign-in is over, and sync starts again.
        let wasRefused = cloudNeedsSignIn
        cloudNeedsSignIn = false
        // Another shop's book, or another plan: asked afresh.
        cloudTooLarge = nil
        // Kept on this Mac, so the next launch does not ask again.
        await keepCloudKey(dek, keyset: keyset, shopId: session.shopId)
        if case .locked = syncStatus { syncStatus = .idle }
        if case .needsSignIn = syncStatus { syncStatus = .idle }
        // What was kept while the sign-in was refused goes up now.
        if wasRefused { bookChanged() }
        Telemetry.feature(.cloudSignedIn, in: self)
        await load(source)
        // ── A KEY ONLY THIS BOOK HOLDS GOES TO THE CLOUD ──────────────
        //
        // The server sent none, and the book's has just been proven with
        // the passphrase. A server with no keyset cannot hand the key to
        // the NEXT device — a phone stops at "no keyset" and never syncs —
        // so it is published now, only if the cloud truly has none
        // (`KeysetPublisher`), and then the book is sent: a keyset with
        // nothing behind it is a shop that restores to empty.
        var published = false
        if !fromServer, session.role != "viewer" {
            do {
                let connection = CloudReader.Connection(url: url, shopId: session.shopId, storedToken: sealed)
                let web = CloudReader.session
                published = try await KeysetPublisher.publishIfAbsent(
                    connection, token: session.token, keyset: keyset) { try await web.data(for: $0) } == .published
            } catch {
                cloudProblem = words.callIt("mac.cloud_key_not_published") + " "
                    // Every error is CustomStringConvertible, so the old cast
                    // always took `description`: NSError's debug dump for a
                    // failed request. `ErrorText.plain` keeps a Khayt error's
                    // own description and gives Foundation's its sentence.
                    + ErrorText.plain(error)
            }
            if published { await sendToCloud() }
        }
        // An "off" that was waiting for exactly this (frame H) goes now,
        // not at the next quarter-hour check: the person has just done
        // what the banner asked, and the other computers are still offline.
        if networkSwitchUnsentOff != nil { Task { await self.checkNetworkSwitch() } }
        return published
    }

    /// Ask the cloud to email a reset code.
    ///
    /// Nothing is written and nothing changes until the code comes back with a
    /// new password. What this reports is whether the SERVER can send mail at
    /// all — a server with none configured accepts the request and delivers
    /// nothing, which from a shop's side looks exactly like an email that has
    /// not arrived yet, and it would wait for it.
    func requestPasswordReset(url: String, email: String) async {
        cloudProblem = nil
        cloudBusy = true
        defer { cloudBusy = false }
        guard let engine else { cloudProblem = words.callIt("mac.move_no_engine"); return }
        do {
            let sent = try await CloudSignIn.requestReset(url: url, email: email, engine: engine)
            if !sent.configured {
                cloudProblem = words.callIt("mac.cloud_reset_no_mail")
            } else if sent.failed {
                cloudProblem = words.callIt("mac.cloud_reset_send_failed")
            } else {
                moveNotices = [words.callIt("mac.cloud_reset_sent", ["email": .string(email)])]
            }
        } catch {
            cloudProblem = words.callIt("mac.cloud_signin_failed") + " "
                + ((error as? LocalizedError)?.errorDescription ?? self.said(error))
        }
    }

    /// Set a new account password with the emailed code.
    ///
    /// THE ACCOUNT PASSWORD ONLY. The shop's data stays encrypted under the key
    /// the sync passphrase wraps, which this cannot read and does not touch —
    /// so a shop that has lost its PASSPHRASE is not helped by this, and needs
    /// its recovery key. The sheet says so where it can be read before typing.
    ///
    /// No sign-in follows automatically: the new password is a thing the person
    /// just chose and may have mistyped into a password manager, and signing in
    /// with it is the proof that it is what they think it is.
    func resetCloudPassword(url: String, email: String, code: String,
                            newPassword: String) async {
        cloudProblem = nil
        cloudBusy = true
        defer { cloudBusy = false }
        guard let engine else { cloudProblem = words.callIt("mac.move_no_engine"); return }
        do {
            try await CloudSignIn.resetPassword(url: url, email: email, code: code,
                                                newPassword: newPassword, engine: engine)
            moveNotices = [words.callIt("mac.cloud_reset_done")]
        } catch {
            cloudProblem = words.callIt("mac.cloud_reset_failed") + " "
                + ((error as? LocalizedError)?.errorDescription ?? self.said(error))
        }
    }

    func checkCloud(passphrase: String) async {
        guard permitted("cloud", "edit") else { cloudProblem = moveProblem; return }
        cloudProblem = nil
        cloudCheck = nil
        cloudBusy = true
        defer { cloudBusy = false }
        guard let build = source.build, let engine else {
            cloudProblem = words.callIt("mac.move_sample"); return
        }
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { throw CloudReader.Failure.unauthorised }

            let reply = try await CloudReader.pull(connection, token: token,
                                                   memory: cloudRevisions) { request in
                try await CloudReader.session.data(for: request)
            }
            guard case .object(let keyset)? = cloudKeyset() else {
                throw CloudReader.Failure.malformed("this book has no keyset to unlock")
            }
            guard case .object(let wrappedFields)? = keyset["wrappedByPassphrase"],
                  let wrapped = try? JSONDecoder().decode(
                      SyncCrypto.Blob.self, from: JSONEncoder().encode(JSONValue.object(wrappedFields)))
            else {
                throw CloudReader.Failure.malformed("the keyset has no passphrase-wrapped key")
            }
            // The keyset says how its key was stretched — `lib/sync-crypto.js`
            // writes `kdf` when it creates one and reads it back to unlock.
            // Built-in defaults would refuse a keyset made with anything else,
            // with a decryption error that says nothing about why.
            let dek = try SyncCrypto.unwrapDek(secret: passphrase, wrapped: wrapped,
                                               kdf: SyncCrypto.Kdf.from(keyset["kdf"]))
            cloudDek = dek
            cloudLockedByShop = false
            await keepCloudKey(dek, keyset: keyset, shopId: connection.shopId)
            // Unlocked. From here on this app pushes on its own, and the first
            // push carries whatever was changed while it was locked — sent
            // now rather than at the next edit (push review M3).
            if case .locked = syncStatus { syncStatus = .idle }
            bookChanged()
            flushPendingEvents(force: true)
            let folded = try await CloudReader.store(reply, dek: dek, engine: engine)

            // Read from disk rather than from what this app is holding: the
            // screens decode two collections out of thirty-three, and a
            // comparison built from those would report thirty-one as missing.
            let mine = await Shop.readBookOffMain(build.storeURL)
            let collections = (try? await engine.storeCollections()) ?? []
            let cloudBook = await LedgerDoor.quarantined(folded.store).book
            cloudCheck = CloudCompare.compare(here: mine, there: cloudBook,
                                              collections: collections, cloudRev: reply.rev,
                                              chain: folded.chain, applied: folded.applied)
            // Asked here rather than on the send, so a shop is told about a
            // setting this app cannot carry BEFORE it presses a button that
            // will not carry it.
            cloudSettingsStay = (try? await engine.changesToSend(local: mine, server: folded.store))?
                .settingsDiffer ?? false
            noteCloudReadAccepted()
        } catch let failure as CloudReader.Failure {
            if case .unauthorised = failure { await noteCloudRefused() }
            else { cloudProblem = words.cloudFailure(failure) }
        } catch let failure as SyncCrypto.Failure {
            cloudProblem = failure.description
        } catch let locked as Secrets.Failure {
            cloudProblem = locked.description
        } catch {
            cloudProblem = self.said(error)
        }
    }

    /// Send the half of the difference that is only on this Mac.
    ///
    /// It **pulls again first**, and that is not politeness — it is the whole
    /// safety property. The payload has to be measured against the store the
    /// cloud holds at the moment of sending, and `baseRev` has to be that same
    /// pull's revision, or the service's optimistic guard is guarding nothing.
    /// Anything that arrived between the check and the button then shows up as
    /// a 409 and this refuses, instead of appending a change computed against
    /// a store that no longer exists.
    ///
    /// It appends and never replaces. See `CloudWriter` for why that line is
    /// where the danger lives.
    /// `byPerson: false` is auto-sync, which runs whoever is signed in — the
    /// owner switched it on, and a lock must not stop a shop's book reaching
    /// its own cloud. A person pressing Send asks the lock (`cloud`).
    /// The engine cloud sync runs its whole-book work on: one of its own, on a
    /// thread of its own (`KhaytEngine(dedicated:)`), made once, off the main
    /// thread, the first time a sync needs it. A merge of the whole book no
    /// longer holds the engine the window asks for its figures (hang samples,
    /// Nov 29). The shared engine stands in if this one cannot be made.
    func engineForSync() async -> KhaytEngine? {
        if let syncEngine { return syncEngine }
        if let making = syncEngineMaking { return await making.value ?? engine }
        let task = Task<KhaytEngine?, Never> {
            await PinWork.run(qos: .utility) { try? KhaytEngine(dedicated: "khayt.sync") }
        }
        syncEngineMaking = task
        let made = await task.value
        syncEngine = made
        syncEngineMaking = nil
        return made ?? engine
    }

    /// How often one sync merges and tries again when other devices keep sending; then the backoff.
    static let sendRounds = 3

    /// What talks to Khayt Cloud: the session that never follows a redirect elsewhere, or a test's stand-in.
    var cloudFetch: (URLRequest) async throws -> (Data, URLResponse) {
        #if DEBUG
        if let cloudFetchForTests { return cloudFetchForTests }
        #endif
        return { try await CloudReader.session.data(for: $0) }
    }

    /// `look`: nothing changed here since the last sync, and this only asks whether another computer sent
    /// something. No news ends it before the book is read.
    func sendToCloud(byPerson: Bool = true, look: Bool = false) async {
        if byPerson { guard permitted("cloud", "edit") else { cloudProblem = moveProblem; return } }
        cloudProblem = nil
        // Asked afresh: a 401 below sets it again, anything that goes through
        // leaves it off (cloud #256).
        cloudNeedsSignIn = false
        cloudSent = nil
        guard !restoreInProgress else { cloudProblem = words.callIt("mac.restore_wait_sync"); return }
        cloudBusy = true
        defer { cloudBusy = false }
        // What is in the book now is in the cloud once this goes through (`numbersSynced`).
        let startedAt = Date()
        // Sync's own engine (`engineForSync`): its whole-book merges must not
        // hold the engine the window draws with.
        let turn = cloudTurn
        guard let build = source.build, let dek = cloudDek, let engine = await engineForSync() else {
            cloudProblem = words.callIt("mac.move_sample"); return
        }
        // ── A SHOP WAITING TO BE DELETED IS READ-ONLY (cloud #268) ────────
        //
        // Every write answers 423 while it waits. Asking anyway, every tick, put
        // "Khayt Cloud answered 423" on screen every few seconds. Paused here
        // instead, by the shared rule: nothing is sent, the edits stay in the
        // book, and the deletion is re-asked every 30 minutes so a cancel
        // elsewhere resumes the sync.
        if await cloudPushesPaused() { return }
        if !byPerson, await lastSyncedWithAnotherShop(build) {
            cloudProblem = words.callIt("mac.sync_other_shop"); return
        }
        // What this round tried to send, for a refusal to remember.
        var sending: KhaytEngine.Outbox?, sendingOn: Int?
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { throw CloudReader.Failure.unauthorised }
            // ── A VIEWER IS TOLD ONCE, BEFORE ANYTHING IS SENT ────────────
            //
            // The service answers 403 to every write from a viewer's account,
            // and this app said "the token may have been reset" and retried —
            // forever, on a backoff, about a sign-in that is working exactly
            // as intended. Sign-in already saves the role; reading it here
            // means the shop is told the truth without a request at all.
            guard cloudRoleCanWrite else { throw CloudWriter.Failure.readOnly }

            let reach = cloudFetch
            let fetch: (URLRequest) async throws -> (Data, URLResponse) = { request in
                try self.stays(build, connection, turn)
                let answer: (Data, URLResponse)
                // A lock also cancels the request on its way: that is leaving, not a failure to tell.
                do { answer = try await reach(request) } catch { try self.stays(build, connection, turn); throw error }
                try self.stays(build, connection, turn)
                return answer
            }
            // A 409 GOES ROUND AGAIN FROM THE TOP, merge included. It used to be the backoff's: a fresh
            // read, then the same copies sent over whatever had just arrived.
            for round in 1...Self.sendRounds {
            // ASKS ONLY FOR WHAT IT HAS NOT SEEN. This runs before every push,
            // and every push used to re-download the base and the whole chain.
            let (reply, folded) = try await pullCloudStore(
                connection, token: token, dek: dek, engine: engine) { request in
                try await fetch(request)
            }
            try stays(build, connection, turn)
            // A restore wins before anything is measured. See `RestoreGuard`.
            let restorePending = try await holdRestore(build: build, cloud: folded.store, engine: engine)
            if look, !restorePending, let last = cloudMerged, last.shopId == connection.shopId, last.rev == reply.rev,
               cloudTooLarge?.mayTryAgain(rev: reply.rev) != true {
                noteCloudReadAccepted()
                cloudTakenInAt = Date()
                await numbersSynced(startedAt: startedAt, cloud: last.store)
                return
            }
            // THE CLOUD COMES IN FIRST (Shop+CloudTakeIn.swift). What is sent below is every record newer
            // here, so it must be a book that already holds what the other devices wrote.
            try await takeInCloud(build: build, connection: connection, turn: turn, engine: engine,
                                  server: folded.store, rev: reply.rev, restored: restorePending)
            try stays(build, connection, turn)
            // From disk, for the same reason the comparison reads from disk:
            // the screens hold two collections out of thirty-three, and a
            // payload built from those would claim the other thirty-one are
            // gone.
            let mine = await Shop.readBookOffMain(build.storeURL)
            // MASKED FIRST, like the whole-book push. `machines` is an array
            // collection, so deltas carry it, and its printer access codes and
            // smart-plug passwords are sealed on disk with THIS Mac's key. Sent
            // as they were, another computer took the higher-rev copy, replaced
            // its own sealed value with one it cannot open, and lost its
            // printer — and the ciphertext sat in the cloud. A mask is what
            // `keepSecrets` knows to leave alone on the other side.
            let outbox = try await engine.changesToSend(local: try await engine.storeForCloud(mine),
                                                        server: folded.store)
            cloudSettingsStay = outbox.settingsDiffer

            let collections = (try? await engine.storeCollections()) ?? []
            guard !outbox.isEmpty else {
                noteCloudReadAccepted()
                noteBookFits()
                let cloudBook = await LedgerDoor.quarantined(folded.store).book
                try stays(build, connection, turn)
                // The merge above noted what both hold; a restore the cloud already carries is done.
                await cloudAgrees(build: build, shopId: connection.shopId, engine: engine,
                                  book: mine, cloud: cloudBook, restored: restorePending)
                // Nothing to do is not a failure. Show the fresh comparison so
                // the screen stops offering a button that would do nothing.
                cloudCheck = CloudCompare.compare(here: mine, there: cloudBook,
                                                  collections: collections, cloudRev: reply.rev,
                                                  chain: folded.chain, applied: folded.applied)
                try stays(build, connection, turn)
                await numbersSynced(startedAt: startedAt, cloud: cloudBook)
                return
            }

            // REFUSED FOR ITS SIZE: what the others sent is in the book by now, and nothing goes up until
            // the wait is over and something here is different.
            if !byPerson, let held = cloudTooLarge {
                if held.wait() > .zero { return }
                if !held.mayTryAgain(rev: reply.rev), await Self.tooLargeMark(outbox) == held.refused { return }
            }
            sending = outbox
            sendingOn = reply.rev
            try stays(build, connection, turn)
            await noteSending(outbox, build: build, shopId: connection.shopId)
            do {
            do {
                cloudSent = try await CloudWriter.send(connection, token: token, payload: outbox,
                                                       dek: dek, baseRev: reply.rev,
                                                       memory: cloudRevisions) { request in
                    try await fetch(request)
                }
            } catch CloudWriter.Failure.notAccepted {
                // THE SHOP'S CHAIN IS CLOSED, and this is not rare: khayt-cloud
                // shuts it for a shop with any device it believes cannot fold a
                // chain, or any live token nobody has been seen using. This
                // shop's is shut, which is how the case was found — a live
                // POST /deltas answers 404 today.
                //
                // Both causes end by opening Khayt on the machine. A device on
                // a build older than v3.6.0 sends no `x-delta-capable` header
                // and is recorded as unable; its next sync after an update
                // overwrites that with a yes. A token that has been issued and
                // never used has no capability row at all, and unknown fails
                // closed — one sync gives it one. (An abandoned login also ages
                // out on its own: tokens carry a 90-day sliding expiry, and the
                // migration that added the column backfilled the rows that
                // predated it, so none of them is immortal. An earlier note
                // here said they never expire. They do.)
                //
                // The desktop falls back to sending the whole store. That is
                // only safe from a book that already holds everything the cloud
                // has, so the merge below is not a courtesy — it is the thing
                // that makes the push legal. Anything arriving in between comes
                // back as a 409 from `baseRev`.
                cloudSent = try await sendWholeBookAfterMerging(
                    connection: connection, token: token, dek: dek, turn: turn, engine: engine,
                    build: build, server: folded.store, baseRev: reply.rev, fetch: fetch)
            } catch CloudWriter.Failure.chainFull(let head) {
                // ── THE CHAIN IS FULL, WHICH IS NOT A RACE ────────────────
                //
                // Over 1,000 deltas, or four times the base, or the plan's
                // size. The `rev` in that 409 is this device's OWN baseRev —
                // nobody moved — so read as a race it produced a pull, the
                // same 409, and a retry on a five-minute backoff FOREVER,
                // while the shop's cloud copy quietly stopped updating.
                //
                // A whole `PUT /store` is the only thing that compacts the
                // chain, and it is the same path a closed chain already takes:
                // merge the cloud into this book first, then push, guarded by
                // the rev the merge was folded from.
                _ = head
                cloudSent = try await sendWholeBookAfterMerging(
                    connection: connection, token: token, dek: dek, turn: turn, engine: engine,
                    build: build, server: folded.store, baseRev: reply.rev, fetch: fetch)
            }
            } catch CloudWriter.Failure.moved where round < Self.sendRounds {
                // Another device sent in between: read it, merge it, and choose again.
                continue
            }
            // Say what is true NOW, not what was true before the send: fold the
            // payload onto the store that was just pulled, which is exactly
            // what every other device will do when it next pulls the chain.
            let after = try await engine.foldDeltas(base: folded.store, deltas: [outbox.wire], asSent: true)
            // And that IS what the cloud holds now, at the revision it just
            // gave back — so the next pull can ask for nothing but what
            // arrives after it. A whole-book push is not worth reasoning
            // about: it replaced the base and compacted the chain, so the
            // memory is dropped and the next pull is cold.
            if let sent = cloudSent, sent.wholeStore {
                forgetCloud()
            }
            // Compared as the pull compares (#3237 review LOW): the cloud's book through the door, so
            // a skipped row reads the same after a send as after a pull. The memory keeps it whole.
            let afterBook = await LedgerDoor.quarantined(after.store).book
            try stays(build, connection, turn)
            if let sent = cloudSent, !sent.wholeStore {
                rememberCloud(shopId: connection.shopId, rev: sent.rev, store: after.store)
                cloudMerged = CloudMerged(shopId: connection.shopId, rev: sent.rev, store: after.store)
                await noteSyncAgreement(build: build, shopId: connection.shopId, engine: engine,
                                        book: mine, cloud: afterBook)
            }
            // Carried up: the restored book is the cloud's now, and from here
            // the ordinary rule applies to it again.
            if restorePending, cloudSent != nil { RestoreGuard.clear(for: build.storeURL) }
            if cloudSent != nil { noteCloudAccepted(); noteBookFits() }
            cloudCheck = CloudCompare.compare(here: mine, there: afterBook,
                                              collections: collections,
                                              cloudRev: cloudSent?.rev ?? reply.rev,
                                              chain: folded.chain + 1,
                                              applied: folded.applied + after.applied)
            try stays(build, connection, turn)
            if cloudSent != nil { await numbersSynced(startedAt: startedAt, cloud: afterBook) }
            return
            }
        } catch is LeftTheShop {
            leaveSync()
        } catch let failure as CloudWriter.Failure {
            if case .shopDeleting(let deleteAfter) = failure {
                await noteShopDeleting(deleteAfter: deleteAfter)
            } else if failure == .unauthorised {
                // Sign in again, unless the shop's remembered deletion date has passed and the
                // deletion check is refused too (CloudShopDeletionRule).
                await noteCloudRefused()
            } else if case .tooLarge(let size) = failure {
                cloudTooLarge = AutoSync.TooLargeHold(size: size, at: .now, refused: await Self.tooLargeMark(sending),
                                                      cloudRev: sendingOn, plan: cloudTooLarge?.plan)
                cloudProblem = cloudTooLargeText
                if !syncInFlight { syncStatus = .tooLarge }
            } else {
                cloudProblem = failure.description
            }
            // A 409 means the comparison on screen is stale. Take it away
            // rather than leave a table that no longer describes anything.
            if case .moved = failure { cloudCheck = nil }
        } catch let failure as CloudReader.Failure {
            if case .unauthorised = failure { await noteCloudRefused() }
            else { cloudProblem = words.cloudFailure(failure) }
        } catch let failure as SyncCrypto.Failure {
            cloudProblem = failure.description
        } catch let locked as Secrets.Failure {
            cloudProblem = locked.description
        } catch let notKept as NotKept {
            cloudProblem = said(notKept)
        } catch {
            cloudProblem = self.said(error)
        }
    }

    /// Is there anything in the cloud this Mac does not have, and may we write?
    var canPullFromCloud: Bool {
        cloudDek != nil && !cloudBusy && canMoveJobs
            && ((cloudCheck?.lines.reduce(0) { $0 + $1.onlyThere + $1.newerThere } ?? 0) > 0)
    }

    /// Bring the cloud's copy down and merge it into this Mac's book.
    ///
    /// THE MOST DANGEROUS THING THIS APP DOES, and the arrangement is what makes
    /// it safe rather than the intention:
    ///
    /// * **A backup first.** Not because the merge is expected to go wrong, but
    ///   because this is the one operation that changes records a shop did not
    ///   touch, and the app already knows how to take one.
    /// * **The read is inside the write.** `StoreWriter.update` reads the book,
    ///   hands it to the merge, re-checks ownership and swaps — so a merge
    ///   computed from a copy that went stale cannot put the stale copy back.
    ///   The engine is an actor, so this is the async form of that chain, and
    ///   the window is a JavaScript call wide.
    /// * **Nothing is stamped.** A merged record keeps the cloud's `rev`.
    ///   Bumping it would make this Mac look like it had edited every record it
    ///   received, and it would push them all straight back.
    /// * **`settings.cloud` is left exactly as it is.** The desktop's own
    ///   `viewSafeForLocal` decides whether its cached server view still holds,
    ///   and after a merge the book has only moved FORWARD — so the view stays
    ///   valid and nothing here has to reach into another app's bookkeeping.
    func pullFromCloud() async {
        guard permitted("cloud", "edit") else { return }
        // Beside each sync: the shop's switch as Khayt Cloud holds it.
        await checkNetworkSwitch()
        cloudProblem = nil
        cloudNeedsSignIn = false
        cloudSent = nil
        cloudPulled = nil
        guard !restoreInProgress else { cloudProblem = words.callIt("mac.restore_wait_sync"); return }
        cloudBusy = true
        defer { cloudBusy = false }
        // Sync's own engine (`engineForSync`): its whole-book merges must not
        // hold the engine the window draws with.
        let turn = cloudTurn
        guard let build = source.build, let dek = cloudDek, let engine = await engineForSync() else {
            cloudProblem = words.callIt("mac.move_sample"); return
        }
        guard canMoveJobs else {
            cloudProblem = words.callIt("mac.read_only"); return
        }
        do {
            let connection = try CloudReader.connection(settingsDict)
            let token = try await Secrets.open(connection.storedToken, for: build)
            guard !token.isEmpty else { throw CloudReader.Failure.unauthorised }

            let reach = cloudFetch
            let fetch: (URLRequest) async throws -> (Data, URLResponse) = { request in
                try self.stays(build, connection, turn)
                let answer: (Data, URLResponse)
                // A lock also cancels the request on its way: that is leaving, not a failure to tell.
                do { answer = try await reach(request) } catch { try self.stays(build, connection, turn); throw error }
                try self.stays(build, connection, turn)
                return answer
            }
            let (reply, folded) = try await pullCloudStore(
                connection, token: token, dek: dek, engine: engine) { request in
                try await fetch(request)
            }

            try stays(build, connection, turn)
            // Before anything is written. A shop that does not like what came
            // down has this morning's book to go back to, and no copy means no
            // merge.
            try await safetyBackup(build)

            // A restore not yet carried up wins over the cloud's copy, and the
            // shared rule is told what this Mac last agreed on, so an edit
            // made here and overwritten is reported rather than lost quietly.
            var marker = liveRestoreMarker(build)
            // THE DOOR (Mac audit M3): the cloud's ledger rows judged in quarantine before they are
            // merged: an invalid or oversized row is left out and named, the round never refused.
            let pulledDoor = await LedgerDoor.quarantined(folded.store)
            await installSyncBaseline(build: build, shopId: connection.shopId, engine: engine)
            let ask = await replacedAsk(build: build, shopId: connection.shopId)
            let keepAt = SyncLosses.fileURL(for: build.storeURL)
            var report: KhaytEngine.Merged?
            var losses: [SyncLoss] = []
            // A job reversed elsewhere gives its gift-card money back here, in the merge's write (#3243);
            // the first pull for this shop also passes over the whole book's unsettled jobs, once.
            let giftSweep = !giftSweepDone(settingsDict)
            let shopToday = Self.localDay()
            var giftSaid: [GiftCardHostRestore.Said] = []
            var pagesGone: [[String: JSONValue]] = []
            var giftBook: [String: JSONValue] = [:]
            try await StoreWriter.update(
                storeURL: build.storeURL,
                owns: { StoreLock.weOwnIt(build) },
                whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
                recordingDeletes: false
            ) { root in
                // What the hold overrides is a loss like any other: before,
                // `before` was taken AFTER it, so the cloud copies it replaced
                // never reached sync-conflicts/.
                var overridden: [SyncLoss] = []
                if var held = marker {
                    try await RestoreErased.heard(from: folded.store, into: &root, engine: engine)
                    let out = RestoreGuard.hold(root, over: folded.store, pending: &held)
                    root = out.book
                    overridden = out.overridden
                    marker = held
                }
                let out = try await Self.mergeFromCloud(into: &root, server: pulledDoor.book, ask: ask, engine: engine,
                                                        overridden: overridden, giftSweep: giftSweep,
                                                        today: shopToday, keepAt: keepAt)
                try await staysWithMerge(build, connection, turn, keptAt: keepAt)
                losses = out.losses
                giftSaid = out.giftSaid
                pagesGone = out.pagesGone
                giftBook = root
                report = out.merged
            }
            if giftSweep { markGiftSweepDone(settingsDict) }
            if let marker { try? RestoreGuard.save(marker, for: build.storeURL) }
            // A viewer can never push, so it can never carry the restore up:
            // held once, and then the ordinary rule.
            if marker != nil, RestoreGuard.afterPull(canWrite: cloudRoleCanWrite, storeURL: build.storeURL) {
                restoreHoldNote = words.callIt("mac.restore_hold_read_only")
            }
            cloudPulled = report
            // Before the reload, which waits: an edit made on top of what was merged replaces nothing.
            await noteSyncAgreement(build: build, shopId: connection.shopId, engine: engine,
                                    book: giftBook, cloud: pulledDoor.book)
            cloudMerged = CloudMerged(shopId: connection.shopId, rev: reply.rev, store: folded.store)
            cloudTakenInAt = Date()
            noteCloudReadAccepted()
            announceSyncLosses(losses, file: keepAt)
            noteLedgerSkipped(pulledDoor.refused, idRefused: report?.idRefused, shop: connection.shopId)
            keepPagesGone(pagesGone)
            await load(source)
            sayGiftHostRestores(giftSaid, book: giftBook)
            announceVoidedNumbers(report?.settledNumberIds ?? [])
            sendOwedPagesAfterMerge()
            // What was merged is in the book and on screen; the cloud's copy is not kept after a lock.
            try stays(build, connection, turn)

            // Say what is true now rather than what was true before: compare
            // the book as it stands against the store that was just folded in.
            let mine = await Shop.readBookOffMain(build.storeURL)
            let collections = (try? await engine.storeCollections()) ?? []
            await noteSyncAgreement(build: build, shopId: connection.shopId, engine: engine,
                                    book: mine, cloud: pulledDoor.book)
            cloudCheck = CloudCompare.compare(here: mine, there: pulledDoor.book,
                                              collections: collections, cloudRev: reply.rev,
                                              chain: folded.chain, applied: folded.applied)
        } catch is LeftTheShop {
            leaveSync()
        } catch let refusal as StoreWriter.Refusal {
            cloudProblem = refusal.description
        } catch let failure as CloudReader.Failure {
            if case .unauthorised = failure { await noteCloudRefused() }
            else { cloudProblem = words.cloudFailure(failure) }
        } catch let failure as SyncCrypto.Failure {
            cloudProblem = failure.description
        } catch let locked as Secrets.Failure {
            cloudProblem = locked.description
        } catch let notKept as NotKept {
            cloudProblem = said(notKept)
        } catch {
            cloudProblem = self.said(error)
        }
    }

    /// Merge the cloud into this book, then replace the cloud with this book.
    ///
    /// Only for a shop whose delta chain the service refuses. The order is the
    /// whole safety argument and it is written as one function so the two
    /// halves cannot drift apart: after the merge this book is a superset of
    /// what the cloud held at `baseRev`, so replacing the cloud with it loses
    /// nothing — and if the cloud moved while we were doing it, `baseRev` earns
    /// a 409 and nothing is written at all.
    private func sendWholeBookAfterMerging(
        connection: CloudReader.Connection, token: String, dek: Data, turn: Int, engine: KhaytEngine,
        build: StoreReader.Build, server: [String: JSONValue], baseRev: Int,
        fetch: (URLRequest) async throws -> (Data, URLResponse)
    ) async throws -> CloudWriter.Sent {
        // A backup first: this writes to the book.
        try await mergeBackup(build)

        // ── NOTHING THIS MERGE TAKES GOES IN SILENCE ──────────────────────
        //
        // This runs on its own every quarter of an hour, and it used to apply
        // the cloud's deletes and overwrites with nothing on screen: the
        // conflicts reached `cloudPulled`, which only a sheet nobody had open
        // read, and an overwritten local edit was never even detected because
        // the shared rule was never told what this Mac last agreed on. Now the
        // baseline is installed first, a copy of everything taken is written
        // to `sync-conflicts/` before the book is replaced, and the window
        // says so. (A pending restore was already made to win by `sendToCloud`.)
        // THE DOOR (Mac audit M3), as on the pull: quarantine, never a refusal.
        let door = await LedgerDoor.quarantined(server)
        await installSyncBaseline(build: build, shopId: connection.shopId, engine: engine)
        let ask = await replacedAsk(build: build, shopId: connection.shopId)
        let keepAt = SyncLosses.fileURL(for: build.storeURL)
        var merged: KhaytEngine.Merged?
        var losses: [SyncLoss] = []
        var book: [String: JSONValue] = [:]
        let giftSweep = !giftSweepDone(settingsDict)
        let shopToday = Self.localDay()
        var giftSaid: [GiftCardHostRestore.Said] = []
        var pagesGone: [[String: JSONValue]] = []
        // lock: system — cloud sync, after a merge the person (or auto-sync) started; the push sends what is already in the book.
        try await StoreWriter.update(
            storeURL: build.storeURL,
            owns: { StoreLock.weOwnIt(build) },
            whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) },
            recordingDeletes: false
        ) { root in
            let out = try await Self.mergeFromCloud(into: &root, server: door.book, ask: ask, engine: engine,
                                                    giftSweep: giftSweep, today: shopToday, keepAt: keepAt)
            try await staysWithMerge(build, connection, turn, keptAt: keepAt)
            losses = out.losses
            giftSaid = out.giftSaid
            pagesGone = out.pagesGone
            merged = out.merged
            book = root
        }
        if giftSweep { markGiftSweepDone(settingsDict) }
        guard let report = merged else {
            throw CloudWriter.Failure.malformed("the merge produced nothing to send")
        }
        cloudPulled = report
        announceSyncLosses(losses, file: keepAt)
        noteLedgerSkipped(door.refused, idRefused: report.idRefused, shop: connection.shopId)
        keepPagesGone(pagesGone)
        await load(source)
        sayGiftHostRestores(giftSaid, book: book)
        announceVoidedNumbers(report.settledNumberIds)

        // MASKED, and this is the last thing before it is sealed. The desktop's
        // renderer is handed a store whose secrets are already masks; this app
        // reads the book from disk and holds the real ones, so it has to take
        // them out itself or the shop's API key, sync token and S3 secret go up
        // with everything else.
        let forCloud = PagePublisher.asServerHas(try await engine.storeForCloud(book), server: server)
        let sent = try await CloudWriter.sendWholeStore(
            connection, token: token, store: forCloud, dek: dek, baseRev: baseRev,
            mergedFrom: report, memory: cloudRevisions) { request in
            try await fetch(request)
        }
        // The cloud now holds this book, record for record.
        await noteSyncAgreement(build: build, shopId: connection.shopId, engine: engine,
                                book: book, cloud: book)
        return sent
    }

    private func cloudKeyset() -> JSONValue? {
        guard case .object(let cloud)? = settingsDict["cloud"] else { return nil }
        return cloud["keyset"]
    }

    // MARK: - Syncing without being asked

    /// Stop automatic sync for a restore, and wait for one already running to
    /// finish. False when it did not finish in time — the restore must not go
    /// ahead under a merge.
    func pauseSyncForRestore() async -> Bool {
        restoreInProgress = true
        cancelPendingSync()
        for _ in 0..<600 where syncInFlight || cloudBusy {
            try? await Task.sleep(for: .milliseconds(100))
        }
        if syncInFlight || cloudBusy {
            restoreInProgress = false
            return false
        }
        return true
    }

    /// The restore is in place (or refused). Sync again, soon: a restored book
    /// is held against the cloud on the next push, and sooner is better than
    /// another device editing what was just put back.
    func resumeSyncAfterRestore() {
        restoreInProgress = false
        bookChanged()
    }

    /// Start listening for this app's own writes.
    ///
    /// Called once, from the app's entry point. Every path that changes the
    /// book lands in `StoreWriter.atomicWrite`, so this hears about all of them
    /// — including the ones written after this comment.
    func listenForOwnWrites() {
        StoreWriter.didWrite = { [weak self] url in
            guard let self, self.source.build?.storeURL == url else { return }
            self.bookChanged()
        }
    }

    /// This app just changed the book. Push it, shortly.
    func bookChanged() {
        if restoreInProgress { return }
        guard AutoSync.shouldSyncOnWrite(unlocked: cloudUnlocked,
                                         connected: Self.cloudConnected(settingsDict),
                                         canWrite: canMoveJobs) else {
            noteSync("a change was not sent — "
                   + (!Self.cloudConnected(settingsDict) ? "no cloud on this book"
                      : !cloudUnlocked ? "the cloud is locked"
                      : "another app owns this book"))
            return
        }
        if syncInFlight { syncAgainAfter = true; return }
        // Refused sign-in: an edit does not knock on the door again. It is
        // kept in the book and goes up after the shop signs in.
        if cloudNeedsSignIn { syncStatus = .needsSignIn; return }
        // Too large: this edit is a reason to try again, and the wait still holds.
        if let held = cloudTooLarge { scheduleSync(after: held.delay()); return }
        // A fresh edit supersedes a pending backoff and resets it — the same
        // rule `scheduleSync` applies, and for the same reason: the shop has
        // just told us the situation changed.
        syncFailures = 0
        scheduleSync(after: AutoSync.debounce)
    }

    /// Settings › Khayt Cloud, where Sign in is: what a refused sign-in
    /// (a 401) asks the shop to open.
    func openCloudSettings() {
        settingsPane = .cloud
        SettingsOpener.open?()
    }

    private func scheduleSync(after delay: Duration) {
        syncTask?.cancel()
        syncIdleTask?.cancel()
        // A book that is too large is said until it goes up, not hidden behind a wait.
        syncStatus = cloudTooLarge == nil ? .waiting : .tooLarge
        syncTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.autoSyncNow()
        }
    }

    /// Nothing changed here, but another computer may have sent something: look again in a while, so its
    /// changes come in without an edit on this Mac.
    private func lookAgainLater() {
        syncIdleTask?.cancel()
        syncIdleTask = Task { [weak self] in
            // The clock that stops while the Mac sleeps.
            try? await Task.sleep(for: AutoSync.idle, clock: .suspending)
            guard !Task.isCancelled else { return }
            await self?.autoSyncNow(look: true)
        }
    }

    private func cancelPendingSync() {
        syncIdleTask?.cancel()
        syncIdleTask = nil
        syncTask?.cancel()
        syncTask = nil
        syncAgainAfter = false
    }

    /// One automatic push.
    ///
    /// It reuses `sendToCloud()` rather than having its own opinion about how
    /// to send. That matters more than the duplication it saves: `sendToCloud`
    /// is where the whole-book fallback is made legal by merging the cloud in
    /// first, and a second, quieter path to `PUT /store` is precisely the thing
    /// `CloudWriter`'s own comment says must not exist.
    ///
    /// A 409 needs no special handling here. `sendToCloud` begins with a fresh
    /// pull, so the retry below measures against the head the cloud actually
    /// has — which is what Khayt's pull-merge-repush achieves by a longer road.
    ///
    /// ── IT PUSHES A BOOK IT IS ABOUT TO WRITE TO, AND THAT TERMINATES ─────
    ///
    /// The whole-book path merges the cloud into this book before it uploads,
    /// which is a write, which the listener hears — so a push schedules a push.
    /// It settles rather than spinning: `bookChanged` sees the sync in flight
    /// and only sets `syncAgainAfter`, and the one follow-up finds an empty
    /// outbox and returns before sending anything. A gated shop pays one extra
    /// GET a quarter of an hour later, which is the floor doing its job.
    func autoSyncNow(look: Bool = false) async {
        guard cloudDek != nil, Self.cloudConnected(settingsDict), canMoveJobs else {
            syncStatus = Self.cloudConnected(settingsDict) ? .locked : .off
            return
        }
        guard !syncInFlight else { syncAgainAfter = true; return }
        // A pull somebody pressed, or a restore: neither starts this again when it ends.
        guard !cloudBusy, !restoreInProgress else {
            syncAgainAfter = !look || syncAgainAfter
            if look { lookAgainLater() } else { scheduleSync(after: AutoSync.debounce) }
            return
        }

        // Refused for its size a moment ago: a try waits its turn. A look still goes, for the others' changes.
        if !look, let held = cloudTooLarge, held.wait() > .zero { scheduleSync(after: held.delay()); return }

        // The expensive path has a floor. Checked BEFORE the pull, so a gated
        // shop inside its floor costs nothing at all rather than a request.
        if chainIsClosed, !AutoSync.mayPushWholeBook(lastAt: lastWholeBookPush) {
            let wait = AutoSync.wholeBookFloor
                - Date().timeIntervalSince(lastWholeBookPush ?? .distantPast)
            scheduleSync(after: .seconds(Int(saturating: max(1, wait.rounded(.up)))))
            return
        }

        syncInFlight = true
        syncStatus = .syncing
        syncWasLeft = false
        #if DEBUG
        if let send = sendToCloudForTests { await send(self) } else { await sendToCloud(byPerson: false, look: look) }
        #else
        await sendToCloud(byPerson: false, look: look)
        #endif
        syncInFlight = false

        // The gate's state is what the LAST send found, not what any send ever
        // found. Set on a whole-book push and never cleared, this outlived the
        // gate reopening: Khayt Cloud reported the shop's deltas open and every
        // append accepted since 25 Sep, while this Mac kept waiting out the
        // whole-book floor between syncs until it was relaunched.
        if cloudSent?.wholeStore == true {
            chainIsClosed = true
            lastWholeBookPush = Date()
        } else if cloudSent != nil {
            chainIsClosed = false
        }

        // Locked, signed out or another book meanwhile: that is what it says, not "synced".
        guard cloudDek != nil, Self.cloudConnected(settingsDict) else {
            syncAgainAfter = false
            syncStatus = Self.cloudConnected(settingsDict) ? .locked : .off
            return
        }
        // Locked and unlocked again meanwhile: this one ended early, and a new one starts.
        if syncWasLeft {
            syncAgainAfter = false
            syncStatus = .idle
            scheduleSync(after: AutoSync.debounce)
            return
        }

        // REFUSED SIGN-IN (a 401): said, and NOT tried again on a backoff
        // (cloud #256). Every try would be refused the same way; the shop's
        // changes stay in the book and go up once it signs in again.
        if cloudNeedsSignIn {
            syncTask?.cancel()
            syncStatus = .needsSignIn
            noteSync("refused: sign in again; not retrying")
            return
        }
        // WAITING TO BE DELETED (a 423): not a failure, and no backoff. Asked
        // again at the 30-minute re-check, or at its date if that comes first
        // (CloudShopDeletionRule.resumeIn); the edits stay in the book.
        let resume = CloudShopDeletionRule.resumeIn(cloudDeletionMemo, now: Date())
        if resume > 0, let problem = cloudProblem {
            syncStatus = .failing(problem)
            noteSync("paused: shop waiting to be deleted")
            syncFailures = 0
            scheduleSync(after: .seconds(Int(min(resume, CloudShopDeletionRule.recheck).rounded(.up)) + 1))
            return
        }
        // TOO LARGE (a 413 on the whole book): said, and no backoff. An edit made meanwhile gets its try
        // when the wait is over; without one, only the looks go on.
        if let held = cloudTooLarge, cloudProblem == nil || cloudProblem == cloudTooLargeText {
            syncStatus = .tooLarge
            noteSync("stopped: the book is too large for the cloud")
            syncFailures = 0
            if syncAgainAfter {
                syncAgainAfter = false
                scheduleSync(after: held.delay())
            } else { lookAgainLater() }
            return
        }
        if let problem = cloudProblem {
            syncStatus = .failing(problem)
            noteSync("failed — \(problem)")
            let delay = AutoSync.retryDelay(attempt: syncFailures)
            syncFailures += 1
            scheduleSync(after: delay)
            return
        }

        syncFailures = 0
        cloudNeedsSignIn = false
        syncStatus = .synced(Date())
        noteSync(cloudSent.map { $0.wholeStore ? "sent the whole book" : "sent \($0.count)" }
                 ?? "nothing to send")
        if syncAgainAfter {
            syncAgainAfter = false
            scheduleSync(after: AutoSync.debounce)
        } else { lookAgainLater() }
    }

    /// The only trace this leaves, for the same reason `note` exists beside the
    /// lead-time publisher: it runs on a timer with nothing on screen, and when
    /// it silently does nothing there is otherwise no way to tell whether it
    /// never ran, declined, or was refused.
    private func noteSync(_ what: String) {
        FileHandle.standardError.write(Data("khayt: sync — \(what)\n".utf8))
    }

    /// Say where sync stands, without pushing anything.
    ///
    /// Called when the book is loaded: a shop that has not unlocked the cloud
    /// this session should read "Locked", not "Not synced automatically", and
    /// certainly not silence.
    func refreshSyncStatus() {
        // A push reloads the book when it merges, and this runs on every load.
        // Without this line a whole-book push would overwrite its own
        // "Sending…" with "Syncing automatically" halfway through.
        guard !syncInFlight else { return }
        guard Self.cloudConnected(settingsDict) else { syncStatus = .off; return }
        if cloudDek == nil { syncStatus = .locked; return }
        if cloudTooLarge != nil, !cloudNeedsSignIn { syncStatus = .tooLarge; return }
        if case .synced = syncStatus { return }
        if case .failing = syncStatus { return }
        if cloudNeedsSignIn { syncStatus = .needsSignIn; return }
        syncStatus = .idle
    }

    // MARK: - The shop's published delivery dates

    /// Electron's cadence, and for its reasons: once shortly after launch so a
    /// shop that has just opened the app is answering, then every six hours —
    /// comfortably inside the 24-hour default staleness window, so a storefront
    /// keeps quoting even if one publish fails.
    static let leadTimeFirst: Duration = .seconds(90)
    static let leadTimeEvery: Duration = .seconds(6 * 60 * 60)

    /// ALREADY RUNNING IS LEFT ALONE, and that is the whole point.
    ///
    /// `load` runs again every time the book changes on disk — a backup, a sync,
    /// the shop typing into a sheet — and the first version of this restarted
    /// the task each time. The task opens with a ninety-second wait, so a book
    /// touched more often than that reset the clock before it ever expired and
    /// this published NOTHING, for ever, on a machine where everything else
    /// worked. It was watched doing exactly that for two minutes with a trace
    /// attached and not one line came out.
    ///
    /// The task holds no snapshot of the shop; it reads the current state on
    /// each tick. So the right lifetime is the book's, not the load's.

    // MARK: - Putting a backup back

    /// Every backup on the shelf, newest first — empty for the sample shop.
    var restorable: [Restore.Candidate] {
        guard let build = source.build else { return [] }
        return Restore.list(in: Backups.directory(for: build))
    }

    /// Replace the book with a backup.
    ///
    /// Destructive, and the only write in this app that is. Everything that
    /// makes it safe is in `Restore`: it refuses a file that is not a Khayt
    /// store, refuses a damaged one, copies the book before replacing it, and
    /// carries forward the credentials and the completion history a backup
    /// cannot contain. What is left here is saying which of those happened.
    ///
    /// Returns what the shop has to know before it goes on, and then nothing was restored: it is asked again
    /// with `goOn`. Empty: it is done, or refused (`spendProblem`).
    @discardableResult
    func restore(_ candidate: Restore.Candidate, goOn: Bool = false, owner: OwnerProof? = nil) async -> RestoreQuestion {
        guard permitted("destructive", "create") else { return .none }
        spendProblem = nil
        spendNote = nil
        guard let build = source.build else {
            spendProblem = words.callIt("mac.move_sample"); return .none
        }
        if !goOn {
            let file = Restore.backupURL(named: candidate.filename, in: Backups.directory(for: build))
            // A file that is gone, or is no book, is refused here, before a question or a sync.
            let holds: [String: JSONValue]
            do { holds = try await Restore.opened(file, engine: engine) } catch {
                spendProblem = words.callIt("mac.restore_failed") + " " + self.said(error)
                return .none
            }
            let ask = await beforeRestore(holds, build: build)
            if !ask.isEmpty { return ask }
        }
        guard await pauseSyncForRestore() else {
            spendProblem = words.callIt("mac.restore_wait_sync"); return .none
        }
        defer { resumeSyncAfterRestore() }
        do {
            var kept = false
            let wasLocked = lockSwitchedOn
            try await Restore.restore(candidate.filename, for: build, engine: engine, owner: owner) { kept = $0 }
            importPruneDue = true   // a restore may have lost a phone's taken changes
            lastBackup = Backups.lastBackupDay(in: Backups.directory(for: build))
            spendNote = words.callIt("mac.restored") + " " + candidate.filename
                + (kept ? "\n" + words.callIt("mac.restore_people_kept") : "")
            await load(source)
            lockAfterRestore(wasLocked: wasLocked)
        } catch {
            spendProblem = words.callIt("mac.restore_failed") + " " + self.said(error)
        }
        return .none
    }

    /// The backup brought the lock on: it starts at the PIN screen, whoever had signed in here before it went off.
    func lockAfterRestore(wasLocked: Bool) {
        if !wasLocked, lockSwitchedOn { lockNow() }
    }

    /// A RESTORE WINS ONLY OVER WHAT THIS MAC HAS HEARD OF (Dec 25 2026). A delete made on another computer and
    /// not here yet found nothing to put back, and took the jobs away at the next sync. So a linked shop syncs
    /// first: what is new there comes here, and what is new here goes there and comes back after the restore.
    ///
    /// Says what the shop has to decide on: the cloud could not be asked, or takes nothing from here, or customers
    /// deleted since come back and nothing in the book says whether they had asked to be erased (they are named).
    /// `owner`: the backup would change the people, and that takes an owner's PIN (`PeopleOwner`).
    func beforeRestore(_ backup: [String: JSONValue], build: StoreReader.Build) async -> RestoreQuestion {
        var ask: [String] = []
        if Self.cloudConnected(settingsDict), let why = await cloudBeforeRestore().word { ask.append(words.callIt(why)) }
        let book = await Shop.readBookOffMain(build.storeURL)
        if let engine, let found = try? await RestoreErased.look(backup: backup, book: book, engine: engine),
           !found.unmarked.isEmpty {
            ask.append(words.counting(found.unmarked.count, "mac.restore_deleted_customers")
                .replacingOccurrences(of: "{names}", with: RestoreErased.names(found.unmarked, in: backup, words: words)))
        }
        let twice = RestoreGuard.maybeTwice(backup: backup, book: book)
        if twice > 0 { ask.append(words.counting(twice, "mac.restore_maybe_twice")) }
        return RestoreQuestion(lines: ask, owner: PeopleOwner.restore(backup, over: book, proven: false).asks)
    }

    /// How it stands with the cloud before a restore.
    enum CloudBeforeRestore {
        /// One whole sync, both ways, that really went through.
        case synced
        /// Read, but nothing goes up from here: a view-only account, or a shop waiting to be deleted.
        case viewer, deleting
        /// Not reached, locked, or refused.
        case away

        var word: String? {
            switch self {
            case .synced: nil
            case .viewer: "mac.restore_viewer"
            case .deleting: "mac.restore_shop_deleting"
            case .away: "mac.restore_no_cloud"
            }
        }
    }

    private func cloudBeforeRestore() async -> CloudBeforeRestore {
        guard cloudUnlocked else { return .away }
        for _ in 0..<600 where syncInFlight || cloudBusy { try? await Task.sleep(for: .milliseconds(100)) }
        guard !syncInFlight, !cloudBusy else { return .away }
        let from = Date()
        syncWasLeft = false
        // Locked or left on the way, it took the cloud in and sent nothing: not a whole sync.
        func went() -> Bool { cloudUnlocked && !syncWasLeft && cloudProblem == nil && (cloudTakenInAt.map { $0 >= from } ?? false) }
        let viewer = !cloudRoleCanWrite
        if !viewer {
            await sendToCloud(byPerson: false)
            if went(), cloudTooLarge == nil { return .synced }
            guard cloudShopReadOnly else { return .away }
        }
        // Reading still works for both, so the restore has heard of what the others did.
        await pullFromCloud()
        guard went() else { return .away }
        return viewer ? .viewer : .deleting
    }

    /// The restore sheets' first sentence: in a linked shop it reaches every device, unless nothing goes up
    /// from here (a view-only account, a shop waiting to be deleted).
    func restoreWhat(_ day: String) -> String {
        guard Self.cloudConnected(settingsDict) else { return words.callIt("mac.restore_what") }
        let sends = cloudRoleCanWrite && !CloudShopDeletionRule.pushesPaused(cloudDeletionMemo, now: Date())
        return words.callIt(sends ? "mac.restore_what_synced" : "mac.restore_what_here", ["date": .string(day)])
    }
}


extension Shop {
    /// The whole book, read and decoded on `BookWork`'s queue — never on the
    /// main thread. Every sync read it here three times (compare, push, pull),
    /// and auto-sync runs 2.5 s after every write: on a 15 MB book that was a
    /// second or more of a frozen window each time (Mac review, Nov 2026). An
    /// unreadable book is empty, as before.
    nonisolated static func readBookOffMain(_ url: URL) async -> [String: JSONValue] {
        await BookWork.run {
            (try? Data(contentsOf: url))
                .flatMap { try? JSONValue.decode([String: JSONValue].self, from: $0) } ?? [:]
        }
    }
}

// Preload — bridges a tiny, safe API to the renderer.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * EVERY lan-* event main sends the window (#3078 review: five were held and nine still dropped an
 * event sent before the window listened). test/lan-boot-restore-safety.test.js fails when main
 * sends a lan-* channel that is not here.
 */
const LAN_EVENTS = {
  onLanSpoolAdded: 'lan-spool-added',
  onLanSpoolUpdated: 'lan-spool-updated',
  onLanSpoolDeleted: 'lan-spool-deleted',
  onLanWasteLogged: 'lan-waste-logged',
  onLanMachineBedCleared: 'lan-machine-bed-cleared',
  onLanExpenseAdded: 'lan-expense-added',
  onLanOrderPhotoAdded: 'lan-order-photo-added',
  onLanOrderUpdated: 'lan-order-updated',
  onLanOrderCreated: 'lan-order-created',
  onLanWaitingUpdated: 'lan-waiting-updated',
  onLanSurveySubmitted: 'lan-survey-submitted',
  onLanStartFailed: 'lan-start-failed',
  onLanKanbanAdvanced: 'lan-kanban-advanced',
  onLanIntakeSubmitted: 'lan-intake-submitted',
  onLanBookUpdated: 'lan-book-updated',
};
let lanEventsOverflowed = false;

// Tag the document with the host platform so themes can adapt their chrome —
// e.g. only macOS (hiddenInset, traffic lights at 16,16) needs a drag strip;
// Windows/Linux have a native frame and shouldn't reserve that space.
try {
  const tag = () => { document.documentElement?.classList.add('platform-' + process.platform); };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', tag, { once: true });
  else tag();
} catch { /* non-DOM context; ignore */ }

const hubAPI = {
  // QR + meta
  generateQR: (text, options) => ipcRenderer.invoke('hub:generate-qr', text, options),
  appVersion: () => ipcRenderer.invoke('hub:app-version'),
  systemHourCycle: () => ipcRenderer.invoke('hub:system-hour-cycle'),

  // MakerRun library sync (site ↔ app): pull the user's saved designs and download them locally.
  // The hub:bedready-* channel names are the pre-rename wire names, kept as-is: they are internal to
  // this build and renaming them buys nothing.
  bedreadyLinked:       () => ipcRenderer.invoke('hub:bedready-linked'),
  bedreadyLibrary:      () => ipcRenderer.invoke('hub:bedready-library'),
  bedreadyDownloadAll:  (items) => ipcRenderer.invoke('hub:bedready-download-all', { items }),
  bedreadyImportToLib:  (item, vaultId) => ipcRenderer.invoke('hub:bedready-download-into-vault', { item, vaultId }),
  bedreadyCover:        (url) => ipcRenderer.invoke('hub:bedready-cover', { url }),
  bedreadyOpenSignIn:   () => ipcRenderer.invoke('hub:bedready-open-signin'),
  bedreadyUnlink:       () => ipcRenderer.invoke('hub:bedready-unlink'),
  // The menu bar's commands (main.js sendMenuCommand): 'open-settings', 'check-updates'.
  onMenuCommand:        (cb) => { ipcRenderer.on('hub:menu-command', (_e, cmd) => { try { cb(String(cmd || '')); } catch { /* noop */ } }); },
  onBedreadyLinked:     (cb) => { ipcRenderer.on('bedready-linked', () => { try { cb(); } catch { /* noop */ } }); },
  // A USB printer's port (item 103): main sends the ports Web Serial found with a nonce; the window's
  // sheet answers that nonce with the picked portId, or '' for Cancel (lib/main/serial-permission.js).
  onSerialChoose:       (cb) => { ipcRenderer.on('serial:choose', (_e, ports, nonce) => { try { cb(Array.isArray(ports) ? ports : [], String(nonce || '')); } catch { /* noop */ } }); },
  serialChosen:         (nonce, portId) => ipcRenderer.send('serial:chosen', String(nonce || ''), String(portId || '')),
  // MakerRun catalogue (Bed Ready only; main registers these only in that flavor). Browse the public
  // catalogue, download a design into a print-file record, publish a record as a new listing. The
  // renderer names records and filenames, never paths — main resolves them inside the vault.
  makerrunBrowse:        (opts) => ipcRenderer.invoke('hub:makerrun-browse', opts || {}),
  makerrunDesign:        (slug) => ipcRenderer.invoke('hub:makerrun-design', { slug }),
  makerrunDownloadToLib: (slug, filename, vaultId, title) => ipcRenderer.invoke('hub:makerrun-download-into-vault', { slug, filename, vaultId, title }),
  makerrunPublishCreate: (input) => ipcRenderer.invoke('hub:makerrun-publish-create', input || {}),
  makerrunPublishFile:   (slug, vaultId, filename) => ipcRenderer.invoke('hub:makerrun-publish-file', { slug, vaultId, filename }),
  makerrunPublishImages: (opts) => ipcRenderer.invoke('hub:makerrun-publish-images', opts || {}),
  makerrunStatus:        (slug) => ipcRenderer.invoke('hub:makerrun-status', { slug }),
  makerrunFindRecent:    (title) => ipcRenderer.invoke('hub:makerrun-find-recent', { title }),
  makerrunDelete:        (slug) => ipcRenderer.invoke('hub:makerrun-delete', { slug }),
  makerrunOpenAge:       () => ipcRenderer.invoke('hub:makerrun-open-age'),
  makerrunOpenPage:      (slug) => ipcRenderer.invoke('hub:makerrun-open-page', { slug }),

  // Orca filament installer (Bed Ready): install OrcaSlicer profiles into any Orca-family slicer.
  orcaFilaSlicers:      () => ipcRenderer.invoke('hub:orca-fila-slicers'),
  orcaFilaManifest:     () => ipcRenderer.invoke('hub:orca-fila-manifest'),
  orcaFilaInstall:      (item, slicerId, printerLabel) => ipcRenderer.invoke('hub:orca-fila-install', { item, slicerId, printerLabel }),
  orcaFilaReveal:       (slicerId) => ipcRenderer.invoke('hub:orca-fila-reveal', { slicerId }),
  orcaFilaInstalled:    (slicerId) => ipcRenderer.invoke('hub:orca-fila-installed', { slicerId }),
  calibTargets:         () => ipcRenderer.invoke('hub:calib-targets'),
  calibSaveProfile:     (opts) => ipcRenderer.invoke('hub:calib-save-profile', opts),

  // Product images (full-resolution on disk in userData/products/)
  saveProductImage:   (productId, dataUrl, imageId) => ipcRenderer.invoke('hub:save-product-image', productId, dataUrl, imageId),
  loadProductImage:   (filename) => ipcRenderer.invoke('hub:load-product-image', filename),
  deleteProductImage: (filename) => ipcRenderer.invoke('hub:delete-product-image', filename),
  revealProductsFolder: () => ipcRenderer.invoke('hub:reveal-products-folder'),

  // Order print photos (userData/order-photos/)
  saveOrderPhoto:   (orderId, idx, dataUrl) => ipcRenderer.invoke('hub:save-order-photo', orderId, idx, dataUrl),
  /* Fit an image under an upload's size limit. Returns the image AND a sentence
     saying what was done to it — a photo silently recompressed is one somebody
     later notices looks worse than the file on their disk. */
  fitImage:         (opts) => ipcRenderer.invoke('hub:fit-image', opts),
  loadOrderPhoto:   (filename) => ipcRenderer.invoke('hub:load-order-photo', filename),
  deleteOrderPhoto: (filename) => ipcRenderer.invoke('hub:delete-order-photo', filename),

  // PDF + sharing
  exportPDF:        (opts) => ipcRenderer.invoke('hub:export-pdf', opts),
  revealInFinder:   (path) => ipcRenderer.invoke('hub:reveal-in-finder', path),
  openPath:         (path) => ipcRenderer.invoke('hub:open-path', path),
  shareWhatsApp:    (opts) => ipcRenderer.invoke('hub:share-whatsapp', opts),

  revealOrderPhotosFolder: () => ipcRenderer.invoke('hub:reveal-order-photos-folder'),

  // Order file attachments (STL, 3MF, G-code, etc.)
  pickAndSaveOrderFile:   (orderId) => ipcRenderer.invoke('hub:pick-and-save-order-file', orderId),
  openOrderFile:          (filename) => ipcRenderer.invoke('hub:open-order-file', filename),
  deleteOrderFile:        (filename) => ipcRenderer.invoke('hub:delete-order-file', filename),
  // The job page's Remove: to the system Trash ('photo' | 'file' | 'vault'); { ok, gone?, error? }.
  trashJobFile:           (kind, name) => ipcRenderer.invoke('hub:trash-job-file', kind, name),
  pickAndSaveProductDoc:  (productId) => ipcRenderer.invoke('hub:pick-and-save-product-doc', productId),
  openProductDoc:         (filename) => ipcRenderer.invoke('hub:open-product-doc', filename),
  deleteProductDoc:       (filename) => ipcRenderer.invoke('hub:delete-product-doc', filename),
  revealOrderFilesFolder: () => ipcRenderer.invoke('hub:reveal-order-files-folder'),

  // Backups (local)
  // opts.kind: 'daily' (default; keeps the day's first good copy) or 'manual' (always a new file).
  writeBackup:        (json, opts) => ipcRenderer.invoke('hub:write-backup', json, opts && typeof opts === 'object' ? { kind: String(opts.kind || 'daily'), ...(Number.isInteger(opts.jobs) ? { jobs: opts.jobs } : {}) } : undefined),
  lastBackupDate:     () => ipcRenderer.invoke('hub:last-backup-date'),
  revealBackupsFolder:() => ipcRenderer.invoke('hub:reveal-backups-folder'),
  listBackups:        () => ipcRenderer.invoke('hub:list-backups'),
  restoreBackup:      (backupPath, people) => ipcRenderer.invoke('hub:restore-backup', backupPath, people),
  backupSummary:      (backupPath, unsent) => ipcRenderer.invoke('hub:backup-summary', backupPath, unsent),
  restorePointSummary: (filename, unsent) => ipcRenderer.invoke('hub:restore-point-summary', filename, unsent),
  restoreSnapshot:    (snapshot, people) => ipcRenderer.invoke('hub:restore-snapshot', snapshot, people),
  vaultLinksStatus:    () => ipcRenderer.invoke('hub:vault-links-status'),
  vaultShare:          (o) => ipcRenderer.invoke('hub:vault-share', o || {}),
  vaultBackup:         (recordIds) => ipcRenderer.invoke('hub:vault-backup', { recordIds }),
  vaultLinks:          () => ipcRenderer.invoke('hub:vault-links'),
  vaultLinkUrl:        (grantId) => ipcRenderer.invoke('hub:vault-link-url', { grantId }),
  vaultLinkChange:     (o) => ipcRenderer.invoke('hub:vault-link-change', o || {}),
  offsiteGet:          () => ipcRenderer.invoke('hub:offsite-get'),
  offsiteSet:          (s) => ipcRenderer.invoke('hub:offsite-set', s || {}),
  offsiteRun:          () => ipcRenderer.invoke('hub:offsite-run'),
  offsitePickFolder:   () => ipcRenderer.invoke('hub:offsite-pick-folder'),
  offsiteList:         () => ipcRenderer.invoke('hub:offsite-list'),
  offsiteRestore:      (name, people) => ipcRenderer.invoke('hub:offsite-restore', name, people),
  offsiteSummary:      (name, unsent) => ipcRenderer.invoke('hub:offsite-summary', name, unsent),
  exportCsvBundle:    (files) => ipcRenderer.invoke('hub:export-csv-bundle', files),
  createRestorePoint: (opts) => ipcRenderer.invoke('hub:create-restore-point', opts),
  listRestorePoints:  () => ipcRenderer.invoke('hub:list-restore-points'),
  readRestorePoint:   (filename, people) => ipcRenderer.invoke('hub:read-restore-point', filename, people),
  deleteRestorePoint: (filename) => ipcRenderer.invoke('hub:delete-restore-point', filename),

  // iCloud backup (macOS)
  icloudAvailable:    () => ipcRenderer.invoke('hub:icloud-available'),
  writeIcloudBackup:  (json) => ipcRenderer.invoke('hub:write-icloud-backup', json),

  // Safe external URL opener (mailto:, https://)
  openExternal: (url) => ipcRenderer.invoke('hub:open-external', url),

  // Feature 5: Receipt file picker + open file
  pickFile:  (opts) => ipcRenderer.invoke('hub:pick-file', opts),
  readReceiptQr: () => ipcRenderer.invoke('hub:read-receipt-qr'),
  pickReceipt: () => ipcRenderer.invoke('hub:pick-receipt'),
  openFile:  (filePath) => ipcRenderer.invoke('hub:open-file', filePath),
  reportError: (info) => ipcRenderer.invoke('hub:report-error', info),
  slice:     (opts) => ipcRenderer.invoke('hub:slice', opts),
  printerSendGcode: (opts) => ipcRenderer.invoke('hub:printer-send-gcode', opts),
  // Send checks (Figma 129): facts about a file just picked, before it goes.
  printerSendFacts: (opts) => ipcRenderer.invoke('hub:printer-send-facts', opts),
  printOrderFile: (opts) => ipcRenderer.invoke('hub:print-order-file', opts),
  // The choice sheet's question: what would be sliced, on which heads (Figma 143:151).
  slicePlan:         (opts) => ipcRenderer.invoke('hub:slice-plan', opts),
  sliceForSend:      (opts) => ipcRenderer.invoke('hub:slice-for-send', opts),
  printerSendSliced: (opts) => ipcRenderer.invoke('hub:printer-send-sliced', opts),
  sliceDiscard:      (opts) => ipcRenderer.invoke('hub:slice-discard', opts),
  sliceTest: (opts) => ipcRenderer.invoke('hub:slice-test', opts),
  detectSlicers: () => ipcRenderer.invoke('hub:detect-slicers'),

  // Feature 7: Save HTML to temp file and open
  saveHtml:  (html, filename, opts) => ipcRenderer.invoke('hub:save-html', html, filename, opts),
  encryptionAvailable: () => ipcRenderer.invoke('hub:encryption-available'),

  // Feature 2 (new): File vault
  copyFileToVault: (srcPath, orderId) => ipcRenderer.invoke('hub:copy-file-to-vault', { srcPath, orderId }),
  listVaultFiles:  (orderId) => ipcRenderer.invoke('hub:list-vault-files', orderId),
  deleteVaultFile: (fullPath) => ipcRenderer.invoke('hub:delete-vault-file', fullPath),

  // 3.1: Print-file library (standalone, order-independent)
  printLibPick:       (id)                => ipcRenderer.invoke('hub:printlib-pick-and-copy', id),
  printLibStatus:     ()                  => ipcRenderer.invoke('hub:printlib-status'),
  printLibPickFolder: ()                  => ipcRenderer.invoke('hub:printlib-pick-folder'),
  // Linked folders (parity item 7): who this computer is, pick and check a folder, look through them.
  linkedComputer:     ()                  => ipcRenderer.invoke('hub:linked-computer'),
  linkedPick:         ()                  => ipcRenderer.invoke('hub:linked-pick'),
  linkedScan:         (opts)              => ipcRenderer.invoke('hub:linked-scan', opts),
  linkedScanStop:     ()                  => ipcRenderer.invoke('hub:linked-scan-stop'),
  linkedSortWalk:     ()                  => ipcRenderer.invoke('hub:linked-sort-walk'),
  linkedForget:       (folder)            => ipcRenderer.invoke('hub:linked-forget', folder),
  linkedForgetAll:    ()                  => ipcRenderer.invoke('hub:linked-forget-all'),
  linkedLocated:      ()                  => ipcRenderer.invoke('hub:linked-located'),
  linkedState:        ()                  => ipcRenderer.invoke('hub:linked-state'),
  onLinkedScanProgress: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('hub:linked-scan-progress', h); return () => ipcRenderer.removeListener('hub:linked-scan-progress', h); },
  printLibS3Test:     ()                  => ipcRenderer.invoke('hub:printlib-s3-test'),
  printLibRememberRoot:(next)             => ipcRenderer.invoke('hub:printlib-remember-root', next),
  printLibMigrateScan:()                  => ipcRenderer.invoke('hub:printlib-migrate-scan'),
  printLibMigrateRun: ()                  => ipcRenderer.invoke('hub:printlib-migrate-run'),
  onPrintLibMigrateProgress: (() => { let _cb=null; ipcRenderer.on('hub:printlib-migrate-progress', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  // Cloud tiering: move cold models into the bucket and off the disk. Restore is
  // exposed alongside the sweep on purpose — a one-way door here deletes models.
  printLibTierScan:   ()                  => ipcRenderer.invoke('hub:printlib-tier-scan'),
  printLibTierRun:    ()                  => ipcRenderer.invoke('hub:printlib-tier-run'),
  printLibTierRestoreAll: ()              => ipcRenderer.invoke('hub:printlib-tier-restore-all'),
  onPrintLibTierProgress: (() => { let _cb=null; ipcRenderer.on('hub:printlib-tier-progress', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onPrintLibBroughtDown: (() => { let _cb=null; ipcRenderer.on('hub:printlib-brought-down', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  storageProviders:   ()                  => ipcRenderer.invoke('hub:storage-providers'),
  storageResolveEndpoint: (provider, vars) => ipcRenderer.invoke('hub:storage-resolve-endpoint', { provider, vars }),
  // Google Drive. connect() opens the consent screen in the real browser and
  // resolves with a refresh token for the renderer to save the ordinary way.
  gdriveConnect:      ()                  => ipcRenderer.invoke('hub:gdrive-connect'),
  gdriveStatus:       ()                  => ipcRenderer.invoke('hub:gdrive-status'),
  printLibPickMulti:  ()                  => ipcRenderer.invoke('hub:printlib-pick-multi'),
  // Where a dropped or picked File is on this computer, or '' (dragged out of a web page). Electron 32
  // removed File.path. The converter may then read it, as if it had been picked.
  droppedFilePath:    async (file)        => {
    let p = '';
    try { p = webUtils.getPathForFile(file) || ''; } catch (_) { p = ''; }
    if (p) await ipcRenderer.invoke('hub:dropped-file', p);
    return p;
  },
  printLibCopyPath:   (id, srcPath)       => ipcRenderer.invoke('hub:printlib-copy-path', { id, srcPath }),
  printLibUnpackZip:  (srcPath)           => ipcRenderer.invoke('hub:printlib-unpack-zip', { srcPath }),
  printLibUnpackCleanup: (dir)            => ipcRenderer.invoke('hub:printlib-unpack-cleanup', dir),
  printLibList:       (id)                => ipcRenderer.invoke('hub:printlib-list', id),
  printLibHash:       (id, filename)      => ipcRenderer.invoke('hub:printlib-hash', id, filename),
  printLibHashStop:   ()                  => ipcRenderer.invoke('hub:printlib-hash-stop'),
  printLibDelete:     (fullPath)          => ipcRenderer.invoke('hub:printlib-delete', fullPath),
  printLibDeletePlan:   (ids)             => ipcRenderer.invoke('hub:printlib-delete-plan', ids),
  printLibRemoveLocal:  (id)              => ipcRenderer.invoke('hub:printlib-remove-local', id),
  printLibDeleteRemote: (id)              => ipcRenderer.invoke('hub:printlib-delete-remote', id),
  printLibSaveImage:  (id, name, dataUrl) => ipcRenderer.invoke('hub:printlib-save-image', { id, name, dataUrl }),
  printLibLoadImage:  (fullPath)          => ipcRenderer.invoke('hub:printlib-load-image', fullPath),
  // Thumbnails live in each record's vault folder, not in the store — the
  // picture was 94% of a record and the store has a 50 MB ceiling.
  printLibSaveThumb:  (id, dataUrl)       => ipcRenderer.invoke('hub:printlib-save-thumb', { id, dataUrl }),
  printLibLoadThumbs: (wanted)            => ipcRenderer.invoke('hub:printlib-load-thumbs', wanted),
  printLibGroupPictures: (rels)           => ipcRenderer.invoke('hub:printlib-group-pictures', rels),
  printLibGroupPictureWrite: (req)        => ipcRenderer.invoke('hub:printlib-group-picture-write', req),
  printLibOpenSlicer: (filePath, slicerPath) => ipcRenderer.invoke('hub:printlib-open-in-slicer', { filePath, slicerPath }),
  // A print made of several files opens as one command with several arguments,
  // so the slicer holds the whole model rather than one window per limb.
  printLibOpenSlicerAll: (filePaths, slicerPath) => ipcRenderer.invoke('hub:printlib-open-in-slicer', { filePaths, slicerPath }),
  printLibReadBytes:  (fullPath)          => ipcRenderer.invoke('hub:printlib-read-bytes', fullPath),
  printLibMesh:       (fullPath)          => ipcRenderer.invoke('hub:printlib-mesh', fullPath),
  printLibFacts:      (fullPath)          => ipcRenderer.invoke('hub:printlib-facts', fullPath),
  convertMesh:        (opts)              => ipcRenderer.invoke('hub:convert-mesh', opts),
  extractThumbnail:   (filePath)          => ipcRenderer.invoke('hub:extract-thumbnail', filePath),
  printColours:       (filePath)          => ipcRenderer.invoke('hub:print-colours', filePath),

  // 3MF converter (multi-printer)
  mfPick:      ()     => ipcRenderer.invoke('hub:mf-pick'),
  mfPickMulti: ()     => ipcRenderer.invoke('hub:mf-pick-multi'),
  mfPickOutdir:()     => ipcRenderer.invoke('hub:mf-pick-outdir'),
  mfAnalyze:  (p)     => ipcRenderer.invoke('hub:mf-analyze', { path: p }),
  mfConvert:  (opts)  => ipcRenderer.invoke('hub:mf-convert', opts),
  fsPlan:     (opts)  => ipcRenderer.invoke('hub:fs-plan', opts),
  // One plate of a multi-plate project: list them, split one out to convert, or save one.
  mfPlates:      (p)        => ipcRenderer.invoke('hub:mf-plates', { path: p }),
  mfPlateExtract:(p, plate) => ipcRenderer.invoke('hub:mf-plate-extract', { path: p, plate }),
  mfPlateSave:   (p, plate) => ipcRenderer.invoke('hub:mf-plate-extract', { path: p, plate, save: true }),
  // Every plate converted into a file of its own, in a folder the maker picks (lib/plate-split.js).
  mfSplitPlates: (opts)     => ipcRenderer.invoke('hub:mf-split-plates', opts),
  prusaPlan:  (opts)  => ipcRenderer.invoke('hub:prusa-plan', opts),
  mfBands:    (p, opts) => ipcRenderer.invoke('hub:mf-bands', { path: p, heads: opts && opts.heads, pauseGcode: opts && opts.pauseGcode }),
  orcaFilaments: ()   => ipcRenderer.invoke('hub:orca-filaments'),
  orcaPrinters:  ()   => ipcRenderer.invoke('hub:orca-printers'),
  orcaMachineInfo: (name) => ipcRenderer.invoke('hub:orca-machine-info', { name }),
  stlPick:    ()      => ipcRenderer.invoke('hub:stl-pick'),
  stlTo3mf:   (opts)  => ipcRenderer.invoke('hub:stl-to-3mf', opts),
  mfToStl:    (opts)  => ipcRenderer.invoke('hub:mf-to-stl', opts),
  hfExport3mf:(opts)  => ipcRenderer.invoke('hub:hf-export-3mf', opts),
  hfExportFlat3mf:(opts) => ipcRenderer.invoke('hub:hf-export-flat-3mf', opts),
  hfExportCard3mf:(opts) => ipcRenderer.invoke('hub:hf-export-card-3mf', opts),

  // Feature 8 (new): Status page auto-export
  writeStatusPage: (html, orderId) => ipcRenderer.invoke('hub:write-status-page', { html, orderId }),

  // Task 0: File-based data store (replaces localStorage)
  loadStore:     ()       => ipcRenderer.invoke('hub:load-store'),
  saveStore:     (data)   => ipcRenderer.invoke('hub:save-store', data),
  storeOwned:    ()       => ipcRenderer.invoke('hub:store-owned'),
  fetchExchangeRates: (base) => ipcRenderer.invoke('hub:fetch-exchange-rates', base),
  hashPin: (pin) => ipcRenderer.invoke('hub:hash-pin', pin),
  // forOperatorId: whose PIN this is, when it is an operator's (main notes that
  // person verified, for the sign-in save; P5).
  verifyPin: (plain, stored, forOperatorId) => ipcRenderer.invoke('hub:verify-pin', plain, stored, forOperatorId),
  storeSize:     ()       => ipcRenderer.invoke('hub:store-size'),
  revealStoreFile: ()     => ipcRenderer.invoke('hub:reveal-store-file'),
  clipboardWrite: (text)  => ipcRenderer.invoke('hub:clipboard-write', text),
  saveTextFile: (opts)    => ipcRenderer.invoke('hub:save-text-file', opts),
  mintApiToken: (opts)    => ipcRenderer.invoke('hub:mint-api-token', opts),
  webcamSnapshot: (o)     => ipcRenderer.invoke('hub:webcam-snapshot', o),
  webcamDetect:   (o)     => ipcRenderer.invoke('hub:webcam-detect', o),
  discoverPrinters: (o)   => ipcRenderer.invoke('hub:discover-printers', o),
  relocatePrinters: (o)   => ipcRenderer.invoke('hub:relocate-printers', o),
  foundPrinters: ()       => ipcRenderer.invoke('hub:found-printers'),
  forgetFoundPrinters: () => ipcRenderer.invoke('hub:found-printers-forget'),
  // Installed themes live in userData, not beside the app — see lib/theme-store.js.
  themesList:      ()     => ipcRenderer.invoke('hub:themes-list'),
  themesInstall:   (o)    => ipcRenderer.invoke('hub:themes-install', o),
  themesInstallFile: ()   => ipcRenderer.invoke('hub:themes-install-file'),
  themesRead:      (o)    => ipcRenderer.invoke('hub:themes-read', o),
  themesRemove:    (o)    => ipcRenderer.invoke('hub:themes-remove', o),
  webcamProbe: (o)        => ipcRenderer.invoke('hub:webcam-probe', o),
  webcamDiscover: (o)     => ipcRenderer.invoke('hub:webcam-discover', o),
  // Quit handshake: main asks the renderer to flush its debounced save before exiting.
  launchGate:           (lang) => ipcRenderer.invoke('hub:launch-gate', String(lang || '')),
  launchGateAccept:     () => ipcRenderer.invoke('hub:launch-gate-accept'),
  launchGateAcceptedInUpdate: (version, items) => ipcRenderer.invoke('hub:launch-gate-accepted-in-update',
    { version: String(version || ''), items: Array.isArray(items) ? items.map((x) => String(x)) : [] }),
  onFlushSaveRequest:   (cb) => { ipcRenderer.on('hub:flush-save-request', () => { try { cb(); } catch { /* noop */ } }); },
  onRestoreRefused:     (cb) => { ipcRenderer.on('hub:restore-refused', (_e, refused) => { try { cb(Array.isArray(refused) ? refused.map(String) : []); } catch { /* noop */ } }); },
  flushSaveDone:        ()   => ipcRenderer.send('hub:flush-save-done'),
  telemetryPurge: ()      => ipcRenderer.invoke('hub:telemetry-purge'),
  telemetryRecord: (o)    => ipcRenderer.invoke('hub:telemetry-record', o),
  activeCountGet: ()      => ipcRenderer.invoke('hub:active-count-get'),
  outboundDescribe: ()    => ipcRenderer.invoke('hub:outbound-describe'),
  outboundSetLocal: (p)   => ipcRenderer.invoke('hub:outbound-set-local', p),
  // The switch through Khayt Cloud (lib/main/network-switch-sync.js).
  networkSwitchState: ()       => ipcRenderer.invoke('hub:network-switch-state'),
  networkSwitchShare: (on)     => ipcRenderer.invoke('hub:network-switch-share', on === true),
  networkSwitchAnswer: (apply) => ipcRenderer.invoke('hub:network-switch-answer', apply === true),
  networkSwitchConflict: (choice) => ipcRenderer.invoke('hub:network-switch-conflict', choice === 'keep' ? 'keep' : 'adopt'),
  networkSwitchPublish: (o)    => ipcRenderer.invoke('hub:network-switch-publish', o),
  onNetworkSwitchChanged: (cb) => { ipcRenderer.on('hub:network-switch-changed', () => { try { cb(); } catch { /* noop */ } }); },
  // "Use this computer for cameras" (lib/main/cloud-camera-uploader.js).
  cloudCamerasState: ()        => ipcRenderer.invoke('hub:cloud-cameras-state'),
  cloudCamerasRefresh: ()      => ipcRenderer.invoke('hub:cloud-cameras-refresh'),
  cloudCamerasSet: (on)        => ipcRenderer.invoke('hub:cloud-cameras-set', on === true),
  onCloudCamerasChanged: (cb)  => { ipcRenderer.on('hub:cloud-cameras-changed', () => { try { cb(); } catch { /* noop */ } }); },
  onNetworkApplied: (cb) => { ipcRenderer.on('hub:network-applied', (_e, n) => { try { cb(n && typeof n === 'object' ? n : null); } catch { /* noop */ } }); },
  activeCountSet: (on)    => ipcRenderer.invoke('hub:active-count-set', !!on),
  requestFullWipe: ()     => ipcRenderer.invoke('hub:request-full-wipe'),
  verifyOperatorPin: (opts) => ipcRenderer.invoke('hub:verify-operator-pin', opts),

  // Feature 1 (new batch): G-code / 3MF metadata extraction
  parsePrintFile: (filePath, opts) => ipcRenderer.invoke('hub:parse-print-file',
    opts ? { filePath, ...opts } : filePath),
  // A DROPPED file has no path we are willing to trust — the allowlist on
  // hub:parse-print-file exists precisely so a renderer cannot name arbitrary
  // paths to read. So a drop sends the bytes the OS already handed us instead,
  // which grants no new filesystem reach. Callers slice G-code to head+tail
  // first; the parser only reads those and a spooled job can be hundreds of MB.
  intakeModelBytes: (filename, bytes, opts) => ipcRenderer.invoke('hub:intake-model-bytes', { filename, bytes, ...(opts || {}) }),
  aiExtract: (opts) => ipcRenderer.invoke('hub:ai-extract', opts),
  cloudHealthDetail: (url) => ipcRenderer.invoke('hub:cloud-health-detail', url),
  cloudCreateKeyset: (passphrase) => ipcRenderer.invoke('hub:cloud-create-keyset', passphrase),
  cloudSignup: (opts) => ipcRenderer.invoke('hub:cloud-signup', opts),
  cloudLogin: (opts) => ipcRenderer.invoke('hub:cloud-login', opts),
  cloudAcceptInvite: (opts) => ipcRenderer.invoke('hub:cloud-accept-invite', opts),
  cloudMemberInvite: (opts) => ipcRenderer.invoke('hub:cloud-member-invite', opts),
  cloudMembersList: (opts) => ipcRenderer.invoke('hub:cloud-members-list', opts),
  cloudGetSlug:    (opts) => ipcRenderer.invoke('hub:cloud-get-slug', opts),
  cloudSetSlug:    (opts) => ipcRenderer.invoke('hub:cloud-set-slug', opts),
  cloudPortalSettings: (opts) => ipcRenderer.invoke('hub:cloud-portal-settings', opts),
  quoteSheetStatus:    () => ipcRenderer.invoke('hub:quote-sheet-status'),
  quoteSheetPublish:   () => ipcRenderer.invoke('hub:quote-sheet-publish'),
  cloudEmbed: (opts) => ipcRenderer.invoke('hub:cloud-embed', opts),
  cloudCustomers: (opts) => ipcRenderer.invoke('hub:cloud-customers', opts),
  cloudPayLink:    (opts) => ipcRenderer.invoke('hub:cloud-paylink', opts),
  cloudMemberRemove: (opts) => ipcRenderer.invoke('hub:cloud-member-remove', opts),
  cloudMemberCameras: (opts) => ipcRenderer.invoke('hub:cloud-member-cameras', opts),
  cloudExport: (opts) => ipcRenderer.invoke('hub:cloud-export', opts),
  cloudDeleteShop: (opts) => ipcRenderer.invoke('hub:cloud-delete-shop', opts),
  cloudDeleteShopStatus: (opts) => ipcRenderer.invoke('hub:cloud-delete-shop-status', opts),
  cloudDeleteShopCancel: (opts) => ipcRenderer.invoke('hub:cloud-delete-shop-cancel', opts),
  cloudCatalogPublish: (opts) => ipcRenderer.invoke('hub:cloud-catalog-publish', opts),
  cloudReviewSummary: (opts) => ipcRenderer.invoke('hub:cloud-review-summary', opts),
  cloudListReviews:   (opts) => ipcRenderer.invoke('hub:cloud-list-reviews', opts),
  cloudWhatsappHook:  (opts) => ipcRenderer.invoke('hub:cloud-whatsapp-hook', opts),
  cloudWhatsappStatuses: (opts) => ipcRenderer.invoke('hub:cloud-whatsapp-statuses', opts),
  cloudDeleteReview:  (opts) => ipcRenderer.invoke('hub:cloud-delete-review', opts),
  cloudRequestReset: (opts) => ipcRenderer.invoke('hub:cloud-request-reset', opts),
  cloudResetPassword: (opts) => ipcRenderer.invoke('hub:cloud-reset-password', opts),
  cloudRequestVerify: (opts) => ipcRenderer.invoke('hub:cloud-request-verify', opts),
  cloudVerifyEmail: (opts) => ipcRenderer.invoke('hub:cloud-verify-email', opts),
  cloudPublish: (opts) => ipcRenderer.invoke('hub:cloud-publish', opts),
  cloudUnpublish: (opts) => ipcRenderer.invoke('hub:cloud-unpublish', opts),
  cloudPublishedList: (opts) => ipcRenderer.invoke('hub:cloud-published-list', opts),
  cloudIntakeList: (opts) => ipcRenderer.invoke('hub:cloud-intake-list', opts),
  cloudIntakeDelete: (opts) => ipcRenderer.invoke('hub:cloud-intake-delete', opts),
  cloudIntakeClaim: (opts) => ipcRenderer.invoke('hub:cloud-intake-claim', opts),
  cloudIntakeRelease: (opts) => ipcRenderer.invoke('hub:cloud-intake-release', opts),
  cloudIntakeTakeFile: (opts) => ipcRenderer.invoke('hub:cloud-intake-take-file', opts),
  cloudStorefrontStats: (opts) => ipcRenderer.invoke('hub:cloud-storefront-stats', opts),
  cloudPortalMessages: (opts) => ipcRenderer.invoke('hub:cloud-portal-messages', opts),
  cloudPortalReply: (opts) => ipcRenderer.invoke('hub:cloud-portal-reply', opts),
  webhookPost: (opts) => ipcRenderer.invoke('hub:webhook-post', opts),
  cloudBillingMe: (opts) => ipcRenderer.invoke('hub:cloud-billing-me', opts),
  betaThanksMe: (opts) => ipcRenderer.invoke('hub:beta-thanks-me', opts),
  betaThanksReport: (opts) => ipcRenderer.invoke('hub:beta-thanks-report', opts),
  betaThanksCapture: () => ipcRenderer.invoke('hub:beta-thanks-capture'),
  cloudDigest: (opts) => ipcRenderer.invoke('hub:cloud-digest', opts),
  cloudPlans: (opts) => ipcRenderer.invoke('hub:cloud-plans', opts),
  cloudSetPlan: (opts) => ipcRenderer.invoke('hub:cloud-set-plan', opts),
  cloudPutKeyset: (opts) => ipcRenderer.invoke('hub:cloud-put-keyset', opts),
  cloudUnlock: (opts) => ipcRenderer.invoke('hub:cloud-unlock', opts),
  cloudRetoken: (opts) => ipcRenderer.invoke('hub:cloud-retoken', opts),
  cloudRecover: (opts) => ipcRenderer.invoke('hub:cloud-recover', opts),

  // ── Organisations (multi-shop). docs/KHAYT-3.0-ORG-DATA-KEY.md ──────────────
  // The org key never crosses this bridge: it is created and held in the main
  // process, and only wrapped keysets and branch results come back.
  orgCreateKeyset: (passphrase) => ipcRenderer.invoke('hub:org-create-keyset', passphrase),
  orgUnlock: (opts) => ipcRenderer.invoke('hub:org-unlock', opts),
  orgStatus: () => ipcRenderer.invoke('hub:org-status'),
  orgLock: () => ipcRenderer.invoke('hub:org-lock'),
  orgEnrolShop: (opts) => ipcRenderer.invoke('hub:org-enrol-shop', opts),
  orgRemoveShop: (opts) => ipcRenderer.invoke('hub:org-remove-shop', opts),
  orgChangePassphrase: (opts) => ipcRenderer.invoke('hub:org-change-passphrase', opts),
  // opts carries `today` — the reader's local calendar day, which decides what
  // counts as late. See renderOrgOverview.
  orgOverview: (opts) => ipcRenderer.invoke('hub:org-overview', opts),
  orgGet: (opts) => ipcRenderer.invoke('hub:org-get', opts),
  orgPut: (opts) => ipcRenderer.invoke('hub:org-put', opts),
  orgLeave: (opts) => ipcRenderer.invoke('hub:org-leave', opts),
  orgInvite: (opts) => ipcRenderer.invoke('hub:org-invite', opts),
  orgJoin: (opts) => ipcRenderer.invoke('hub:org-join', opts),
  orgMembers: (opts) => ipcRenderer.invoke('hub:org-members', opts),
  customerCode: (q) => ipcRenderer.sendSync('hub:customer-code', q),
  cloudLock: () => ipcRenderer.invoke('hub:cloud-lock'),
  cloudPush: (snapshot) => ipcRenderer.invoke('hub:cloud-push', snapshot),
  cloudPull: () => ipcRenderer.invoke('hub:cloud-pull'),
  syncKeepLosses: (losses) => ipcRenderer.invoke('hub:sync-keep-losses', losses),
  cloudCommitView: (pullId) => ipcRenderer.invoke('hub:cloud-commit-view', pullId),
  cloudDiscardPull: (pullId) => ipcRenderer.invoke('hub:cloud-discard-pull', pullId),
  cloudAcceptRollback: () => ipcRenderer.invoke('hub:cloud-accept-rollback'),
  // Call after a restore or import replaces local state, so the next sync is a
  // cold pull + merge instead of a push of rolled-back records.
  cloudForgetView: () => ipcRenderer.invoke('hub:cloud-forget-view'),
  cloudSnapshotsList: () => ipcRenderer.invoke('hub:cloud-snapshots-list'),
  cloudSnapshotGet: (opts) => ipcRenderer.invoke('hub:cloud-snapshot-get', opts),

  // Feature 2 (new batch): Live printer API polling
  startPrinterPolling: (machines) => ipcRenderer.invoke('hub:start-printer-polling', machines),
  stopPrinterPolling:  ()         => ipcRenderer.invoke('hub:stop-printer-polling'),
  getPrinterStatus:    ()         => ipcRenderer.invoke('hub:get-printer-status'),
  printerNeeds:        ()         => ipcRenderer.invoke('hub:printer-needs'),
  probePrinter:        (machine)  => ipcRenderer.invoke('hub:probe-printer', machine),
  // Pause / resume / cancel the running job. Main validates the host and the
  // command name; nothing here is trusted.
  printerCommand:      (machine, command) => ipcRenderer.invoke('hub:printer-command', { machine, command }),
  printerControl:      (machine, control, value) => ipcRenderer.invoke('hub:printer-control', { machine, control, value }),
  // What is on the plate, and dropping one of it. Klipper only, and the drop
  // cannot be undone — see lib/exclude-object.js.
  printerPlate:        (machine) => ipcRenderer.invoke('hub:printer-plate', { machine }),
  printerSpoolTags:    (machine) => ipcRenderer.invoke('hub:printer-spool-tags', { machine }),
  printerExcludeObject: (machine, name) => ipcRenderer.invoke('hub:printer-exclude-object', { machine, name }),
  printerHistory: (payload) => ipcRenderer.invoke('hub:printer-history', payload),
  printedOutsideList: (payload) => ipcRenderer.invoke('hub:printed-outside-list', payload),
  printedOutsideRecord: (payload) => ipcRenderer.invoke('hub:printed-outside-record', payload),
  spoolmanFetch: (payload) => ipcRenderer.invoke('hub:spoolman-fetch', payload),
  setAppLanguage: (lang, menuStrings) => ipcRenderer.invoke('hub:set-app-language', lang, menuStrings),
  smartPlug:           (machine, action) => ipcRenderer.invoke('hub:smart-plug', { machine, action }),
  onSmartPlugAutoOff: (() => {
    let _cb = null;
    ipcRenderer.on('smart-plug-auto-off', (_e, data) => { if (_cb) _cb(data); });
    return (cb) => { _cb = cb; };
  })(),
  onPrinterStatusUpdate: (() => {
    // Single persistent listener — swaps the callback instead of stacking listeners
    let _cb = null;
    ipcRenderer.on('printer-status-update', (_e, data) => { if (_cb) _cb(data); });
    return (cb) => { _cb = cb; };
  })(),

  // Feature 5 (new batch): Outbound email notifications
  sendEmail: (opts) => ipcRenderer.invoke('hub:send-email', opts),
  sendSms: (opts) => ipcRenderer.invoke('hub:send-sms', opts),
  sendWhatsappTemplate: (opts) => ipcRenderer.invoke('hub:send-whatsapp-template', opts),
  checkWhatsapp: (opts) => ipcRenderer.invoke('hub:check-whatsapp', opts),
  accountingPush: (opts) => ipcRenderer.invoke('hub:accounting-push', opts),

  // Round 12: Outbound webhooks
  fireWebhook: (url, event, payload, secret) => ipcRenderer.invoke('hub:fire-webhook', { url, event, payload, secret }),
  // Connectors (plugins v1): check a manifest before installing it, which
  // installed ones are reviewed, and run one (an action press or an event).
  pluginsEnabled: () => ipcRenderer.invoke('hub:plugins-enabled'),
  pluginCheck: (manifest) => ipcRenderer.invoke('hub:plugin-check', manifest),
  pluginReviewed: (manifests) => ipcRenderer.invoke('hub:plugin-reviewed', manifests),
  pluginSend: (req) => ipcRenderer.invoke('hub:plugin-send', req),
  // This computer's confirmation before a connector's first send: read and confirm only, never the file.
  connectorConfirmed: () => ipcRenderer.invoke('hub:connector-confirmed'),
  // { id, grant }: the grant the first-send sheet SHOWED; main confirms only if the disk's is within it.
  connectorConfirm: (id, grant) => ipcRenderer.invoke('hub:connector-confirm', { id: String(id || ''), grant: grant && typeof grant === 'object' ? grant : null }),
  // The window replaced the book (import, restore, reset): main writes that book's id, or a fresh one.
  replaceBookId: (candidate) => ipcRenderer.invoke('hub:replace-book-id', typeof candidate === 'string' ? candidate : null),
  // Connector updates: the check (off unless KHAYT_CONNECTOR_UPDATES=1) and the shop's answers.
  connectorUpdatesCheck: () => ipcRenderer.invoke('hub:connector-updates-check'),
  connectorUpdate: (req) => ipcRenderer.invoke('hub:connector-update', req),
  // khayt://plugin/install?id=…&version=…: main says a link arrived; the window
  // takes it once its book is loaded, as a manifest for the consent sheet or a refusal.
  pluginInstallLinkTake: () => ipcRenderer.invoke('hub:plugin-install-link-take'),
  onPluginInstallLink: (cb) => { ipcRenderer.on('plugin-install-link', () => { try { cb(); } catch { /* noop */ } }); },

  // Round 12: Embedded LAN REST API
  startLanServer: (config) => ipcRenderer.invoke('hub:start-lan-server', config),
  stopLanServer:  ()       => ipcRenderer.invoke('hub:stop-lan-server'),
  getLanUrl:      ()       => ipcRenderer.invoke('hub:get-lan-url'),
  // Phones still on the PIN, and the date they must pair by number by (item 67; lib/lan-server.js).
  lanPinPhones:   ()       => ipcRenderer.invoke('hub:lan-pin-phones'),
  // { set, short, min } for the saved printer webhook token; never the token (lib/lan-server.js).
  lanWebhookTokenState: () => ipcRenderer.invoke('hub:lan-webhook-token-state'),
  // 32 random characters made in main (crypto.randomBytes), never in the window.
  lanWebhookTokenGenerate: () => ipcRenderer.invoke('hub:lan-webhook-token-generate'),
  // Phone can't connect? (renderer/connect-help.js): which OS this is, and Windows' own firewall panel.
  platform: process.platform,
  openFirewallSettings: () => ipcRenderer.invoke('hub:open-firewall-settings'),
  listLanDevices: ()       => ipcRenderer.invoke('hub:lan-devices-list'),
  removeLanDevice: (id)    => ipcRenderer.invoke('hub:lan-device-remove', id),
  // The list of sends from phones: { damaged }, and starting a new one in place of a damaged one.
  phoneSendsState: ()      => ipcRenderer.invoke('hub:phone-sends-state'),
  phoneSendsClear: ()      => ipcRenderer.invoke('hub:phone-sends-clear'),
  // Pairing a phone by a code, with a role (lib/main/phone-pairing.js). No
  // screen calls these yet; main decides who may, and the switch is main's.
  phonePairState: ()       => ipcRenderer.invoke('hub:phone-pair-state'),
  phonePairOpen: ()        => ipcRenderer.invoke('hub:phone-pair-open'),
  phonePairClose: ()       => ipcRenderer.invoke('hub:phone-pair-close'),
  phonePairApprove: (arg)  => ipcRenderer.invoke('hub:phone-pair-approve', arg),
  phonePairDeny: ()        => ipcRenderer.invoke('hub:phone-pair-deny'),
  setLanDeviceRole: (arg)  => ipcRenderer.invoke('hub:lan-device-role', arg),
  setLanDeviceGrant: (arg) => ipcRenderer.invoke('hub:lan-device-grant', arg),
  // A paired slicer plugin, its prices, the "From slicer" inbox and the
  // OctoPrint upload (lib/main/connector-*.js, slicer-*.js). No screen calls
  // these yet; main decides who may, and the switches are main's.
  connectorPairState: ()       => ipcRenderer.invoke('hub:connector-pair-state'),
  connectorPairOpen: ()        => ipcRenderer.invoke('hub:connector-pair-open'),
  connectorPairClose: ()       => ipcRenderer.invoke('hub:connector-pair-close'),
  connectorPairApprove: (arg)  => ipcRenderer.invoke('hub:connector-pair-approve', arg),
  connectorPairDeny: ()        => ipcRenderer.invoke('hub:connector-pair-deny'),
  connectorPricesState: ()     => ipcRenderer.invoke('hub:connector-prices-state'),
  setConnectorPrices: (arg)    => ipcRenderer.invoke('hub:connector-prices-set', arg),
  setConnectorGrant: (arg)     => ipcRenderer.invoke('hub:connector-grant-set', arg),
  slicerInboxList: ()          => ipcRenderer.invoke('hub:slicer-inbox-list'),
  slicerInboxRead: (id)        => ipcRenderer.invoke('hub:slicer-inbox-read', id),
  slicerInboxDiscard: (id)     => ipcRenderer.invoke('hub:slicer-inbox-discard', id),
  slicerUploadState: ()        => ipcRenderer.invoke('hub:slicer-upload-state'),
  setSlicerUpload: (arg)       => ipcRenderer.invoke('hub:slicer-upload-set', arg),
  regenerateSlicerKey: ()      => ipcRenderer.invoke('hub:slicer-upload-regenerate'),

  // Main noted filament used per head on a job after a U1 print (lib/main/head-actuals.js).
  onPrinterHeadActuals: (() => { let _cb=null; ipcRenderer.on('printer-head-actuals', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onPrinterTimelapse:   (() => { let _cb=null; ipcRenderer.on('printer-timelapse', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onTimelapseProgress:  (() => { let _cb=null; ipcRenderer.on('timelapse-progress', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  timelapseKeep:        (jobId) => ipcRenderer.invoke('hub:timelapse-keep', { jobId }),
  timelapseCancel:      (jobId) => ipcRenderer.invoke('hub:timelapse-cancel', { jobId }),
  timelapseOpen:        (jobId) => ipcRenderer.invoke('hub:timelapse-open', { jobId }),
  // What LAN moves still owe (lib/lan-owed.js): the window drains them.
  lanOwedList: () => ipcRenderer.invoke('hub:lan-owed-list'),
  lanOwedDone: (ids) => ipcRenderer.invoke('hub:lan-owed-done', { ids }),
  // Every invoice and quote number is given by main, in its write chain (lib/main/invoice-numbers.js).
  numbers: (req) => ipcRenderer.invoke('hub:numbers', req),
  owedSeen: () => ipcRenderer.invoke('hub:owed-seen'),
  lanOwedClaim: (id) => ipcRenderer.invoke('hub:lan-owed-claim', { id }),
  lanOwedFailed: (id, outcome) => ipcRenderer.invoke('hub:lan-owed-failed', { id, outcome }),
  lanOwedSendAgain: (id) => ipcRenderer.invoke('hub:lan-owed-send-again', { id }),
  // EVERY lan-* event main sends the window, held until it listens (LAN_EVENTS, below).
  ...lanEventSubscribers(),
  // True when more arrived before the window listened than are held: the window then reads the
  // whole book from disk before it saves (renderer/app-boot.js).
  lanEventsOverflowed: () => lanEventsOverflowed,

  // Printer webhook → Kanban auto-advance

  // LAN Tunnel
  startTunnel:  (port, opts = {}) => ipcRenderer.invoke('hub:start-tunnel', { port, acknowledgedRisk: !!opts.acknowledgedRisk }),
  stopTunnel:   ()     => ipcRenderer.invoke('hub:stop-tunnel'),
  getTunnelUrl: ()     => ipcRenderer.invoke('hub:get-tunnel-url'),
  onTunnelStatusChanged: (() => { let _cb=null; ipcRenderer.on('tunnel-status-changed', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),

  // ZATCA Phase 2
  zatcaGenKeypair:    (opts)  => ipcRenderer.invoke('hub:zatca-gen-keypair', opts),
  zatcaGetPubkey:     ()      => ipcRenderer.invoke('hub:zatca-get-pubkey'),
  zatcaGenCsr:        (opts)  => ipcRenderer.invoke('hub:zatca-gen-csr', opts),
  zatcaSignInvoice:   (opts)  => ipcRenderer.invoke('hub:zatca-sign-invoice', opts),
  zatcaCompliance:    (opts)  => ipcRenderer.invoke('hub:zatca-compliance', opts),
  zatcaProductionCsid:(opts)  => ipcRenderer.invoke('hub:zatca-production-csid', opts),
  zatcaSubmit:        (opts)  => ipcRenderer.invoke('hub:zatca-submit', opts),
  // BNPL Payment Links
  bnplTabby:  (opts) => ipcRenderer.invoke('hub:bnpl-tabby',  opts),
  bnplTamara: (opts) => ipcRenderer.invoke('hub:bnpl-tamara', opts),
  bnplCheck:  (opts) => ipcRenderer.invoke('hub:bnpl-check', opts),
  bnplCapture: (opts) => ipcRenderer.invoke('hub:bnpl-capture', opts),
  bnplStripe: (opts) => ipcRenderer.invoke('hub:bnpl-stripe', opts),
  // Quote pay link (lib/main/quote-pay-link-sign.js). The secret goes in once
  // and never comes back: main signs, the window gets the link.
  quotePayLinkSetSecret: (secret) => ipcRenderer.invoke('hub:quote-pay-link-set-secret', secret),
  quotePayLinkRemoveSecret: () => ipcRenderer.invoke('hub:quote-pay-link-remove-secret'),
  quotePayLinkSign: (opts) => ipcRenderer.invoke('hub:quote-pay-link-sign', opts),
  // Pay link v2 keys (off unless KHAYT_PAYLINK_V2=1): status and the owner/manager actions.
  qlkStatus: () => ipcRenderer.invoke('hub:qlk-status'),
  qlkSetup: () => ipcRenderer.invoke('hub:qlk-setup'),
  qlkCancel: () => ipcRenderer.invoke('hub:qlk-cancel'),
  qlkApprove: (kid) => ipcRenderer.invoke('hub:qlk-approve', { kid }),
  qlkDecline: (kid) => ipcRenderer.invoke('hub:qlk-decline', { kid }),
  qlkRotate: () => ipcRenderer.invoke('hub:qlk-rotate'),
  qlkRevoke: (kid, code) => ipcRenderer.invoke('hub:qlk-revoke', { kid, code }),
  qlkReset: (code) => ipcRenderer.invoke('hub:qlk-reset', { code }),

  // Telegram notifications
  sendTelegram: (opts) => ipcRenderer.invoke('hub:send-telegram', opts),
  sendNtfy:            (alert) => ipcRenderer.invoke('hub:send-ntfy', alert || {}),

  // Auto-updater
  setUpdateOptions:     (opts)           => ipcRenderer.invoke('hub:set-update-options', opts),
  checkForUpdates:      ()               => ipcRenderer.invoke('hub:check-for-updates'),
  formatReleaseNotes:   (notes, opts)    => ipcRenderer.invoke('hub:format-release-notes', notes, opts),
  updateGateText:       (req) => ipcRenderer.invoke('hub:update-gate-text', req),
  startUpdateDownload:  ()               => ipcRenderer.invoke('hub:start-update-download'),
  // Quit and install; pass null after flushSave() (avoid duplicate encrypt+write on large stores).
  installUpdate:        (storeSnapshot)  => ipcRenderer.invoke('hub:install-update', storeSnapshot),
  // Pre-update backup: pass '__COPY_STORE__' to copy the on-disk store file (fast).
  writeUpdateBackup:    (json, version)  => ipcRenderer.invoke('hub:write-update-backup', json, version),
  onUpdateAvailable:        (() => { let _cb=null; ipcRenderer.on('update-available',         (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onUpdateDownloadProgress: (() => { let _cb=null; ipcRenderer.on('update-download-progress', (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onUpdateDownloaded:       (() => { let _cb=null; ipcRenderer.on('update-downloaded',        (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
  onUpdateError:            (() => { let _cb=null; ipcRenderer.on('update-error',             (_e,d)=>{ if(_cb) _cb(d); }); return cb=>{ _cb=cb; }; })(),
};

/* ── "Make no internet calls": every refused reply is reported (P8 PR 5) ──
 *
 * Main refuses a call the switch blocks in one of a few shapes: a reply with
 * `blocked: {purpose, reason}` (most handlers, the updater's status
 * 'blocked'), or an error whose text is OutboundBlocked's "outbound blocked:
 * <purpose> (<reason>)" (a library that throws, or a handler that passes
 * e.message on). Rather than teach every screen each shape, every hubAPI reply
 * is looked at here, and a refusal is handed to the window as one event
 * (renderer/internet-use.js), which says it only when a person acted a moment
 * before: automatic calls are counted on their row, never toasted. The reply
 * itself is returned unchanged. */
// Anchored: only OutboundBlocked's own message (as main passed it on, or as
// Electron wraps a rejected invoke), never the same words inside some other
// text a remote server sent back (review of #2633).
const BLOCKED_TEXT = /^(?:Error invoking remote method '[^']{1,80}': (?:[A-Za-z]*Error: )?)?outbound blocked: ([a-z-]{1,40}) \(([a-z-]{1,40})\)/;
function blockedOf(v) {
  try {
    if (!v) return null;
    if (typeof v === 'object' && v.blocked && typeof v.blocked === 'object' && typeof v.blocked.purpose === 'string') {
      return { purpose: String(v.blocked.purpose), reason: String(v.blocked.reason || 'offline'), host: v.blocked.host ? String(v.blocked.host) : undefined };
    }
    const text = typeof v === 'string' ? v : (typeof v === 'object' ? String(v.error || v.message || '') : '');
    const m = text.slice(0, 400).match(BLOCKED_TEXT);
    return m ? { purpose: m[1], reason: m[2] } : null;
  } catch (_) { return null; }
}
function reportBlocked(b, method) {
  b = Object.assign({}, b, { method: String(method) });
  try { window.dispatchEvent(new CustomEvent('khayt:outbound-blocked', { detail: JSON.stringify(b) })); } catch (_) { /* no window */ }
}
for (const k of Object.keys(hubAPI)) {
  const fn = hubAPI[k];
  if (typeof fn !== 'function' || /^on[A-Z]/.test(k)) continue;
  hubAPI[k] = function (...args) {
    const r = fn.apply(this, args);
    if (!r || typeof r.then !== 'function') return r;
    // The method's name goes with it: the window toasts only a person's call.
    return r.then((v) => { const b = blockedOf(v); if (b) reportBlocked(b, k); return v; },
      (e) => { const b = blockedOf(e); if (b) reportBlocked(b, k); throw e; });
  };
}

/**
 * A LAN write the window must hear (a phone's order, a waiting-list entry, a survey, a kanban move).
 * The server can answer 201 before the window has registered its callback at boot, and an event
 * sent then used to be dropped, so the window's next whole-book save erased the record (desktop audit
 * item 3). Held here instead, at most 200, and handed over in order the moment the callback arrives.
 */
function heldUntilHeard(channel) {
  let cb = null;
  const held = [];
  ipcRenderer.on(channel, (_e, d) => {
    if (cb) cb(d);
    else if (held.length < 200) held.push(d);
    else lanEventsOverflowed = true;   // said, not silent (#3078 review)
  });
  return (fn) => {
    cb = fn;
    while (cb && held.length) cb(held.shift());
  };
}

function lanEventSubscribers() {
  const out = {};
  for (const [name, channel] of Object.entries(LAN_EVENTS)) out[name] = heldUntilHeard(channel);
  return out;
}

contextBridge.exposeInMainWorld('hubAPI', hubAPI);

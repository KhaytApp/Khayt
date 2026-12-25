'use strict';
/**
 * What the send checks read from a file, before it goes to a printer (lib/send-checks.js sendRule):
 * the desktop's one reader, for a file the shop picked, a job's file, a phone's, and one main has
 * just sliced (P0, Nov 29), and again for the very bytes an upload sends (Dec 22). The Mac's
 * ForeignPrinter.facts and projectNames.
 *
 *   read          its CONTENTS were read. A .bgcode, or a file that could not be opened, is false.
 *   printerNames  what it calls its printer. In a .3mf: the project, then the plates inside.
 *   carries       whose machine code it holds when that is certainly not the printer it names
 *   sliced        there is G-code in it
 *   startCode     what is wrong with how it starts (lib/slicer-project.js fileStart), or null
 *   mark          the same for the same facts, so a send can tell that what it is sending is
 *                 what was on screen
 */
const crypto = require('crypto');
const nodeFs = require('fs');
const path = require('path');
const zlib = require('zlib');
const GP = require('../gcode-parse');
const Zip = require('../zip-read');
const SlicerProject = require('../slicer-project');
const SendChecks = require('../send-checks');
const { readProjectConfig } = require('./orca-project');

// Past this, only the head and the tail are read, and the moves are not walked (no toolpath
// bounds): a 100 MB file read whole and walked on the main thread stalled the window, the LAN
// server and the polls (review).
const WHOLE_MAX = 16 * 1024 * 1024;
const EDGE = 8 * 1024 * 1024;
/** Each end of a plate's G-code inside a .3mf. */
const PLATE_EDGE = 1024 * 1024;
const MAX_SMALL_MEMBER = 8 * 1024 * 1024;
const GCODE = /\.(gcode|gco|g)$/i;
const PROJECT = /\.3mf$/i;
const PLATE = /^\/?Metadata\/plate_\d+\.gcode$/i;
const SLICE_INFO = /^\/?Metadata\/slice_info\.config$/i;
const PROJECT_CONFIG = /^\/?Metadata\/project_settings\.config$/i;
const PRUSA_CONFIG = /^\/?Metadata\/(?:Slic3r_PE|PrusaSlicer|Prusa_Slicer)\.config$/i;

const addTo = (list, more) => { for (const n of more) if (n && !list.includes(n)) list.push(n); return list; };
const clean = (v) => String(typeof v === 'string' ? v : '').replace(/^"|"$/g, '').trim().slice(0, 200);

/** A small text member, or null when it is too big or cannot be read. */
function member(buf, entry) {
  if (!entry || !(entry.size >= 0) || entry.size > MAX_SMALL_MEMBER) return null;
  const data = Zip.readEntry(buf, entry);
  return data ? data.toString('utf8') : null;
}

/** The printer names a project's own settings carry; null when it has no slicer settings at all. */
function namesInProject(buf, entries) {
  const names = [];
  let found = false;
  if (entries.some((e) => PROJECT_CONFIG.test(e.name))) {
    found = true;
    const c = readProjectConfig(buf, entries);
    if (c) addTo(names, [clean(c.printer_model), clean(c.printer_settings_id)]);
  }
  for (const e of entries.filter((x) => PRUSA_CONFIG.test(x.name))) {
    found = true;
    addTo(names, GP.parsePrinterNames(member(buf, e) || ''));
  }
  return found ? names : null;
}

/**
 * What a model calls its printer, before Khayt slices it (send-checks beforeSlice): null for one
 * with no slicer settings (an STL, a plain 3MF), sliced with this printer's own; empty for a
 * project that does not say or could not be read.
 */
async function projectNames(file, { fs = nodeFs } = {}) {
  if (!PROJECT.test(String(file || ''))) return null;
  try {
    const buf = await fs.promises.readFile(file);
    const entries = Zip.listEntries(buf);
    return entries.length ? namesInProject(buf, entries) : [];
  } catch (_) { return []; }
}

/** Both ends of a member, inflated as a stream: a plate's G-code can be hundreds of MB. Null: unreadable. */
function endsOf(buf, entry) {
  return new Promise((resolve) => {
    const raw = Zip.readEntryRaw(buf, entry);
    if (!raw) return resolve(null);
    const heads = [];
    let head = 0, out = 0, tail = Buffer.alloc(0);
    const take = (chunk) => {
      out += chunk.length;
      if (head < PLATE_EDGE) {
        const part = Buffer.from(chunk.subarray(0, PLATE_EDGE - head));
        heads.push(part); head += part.length; chunk = chunk.subarray(part.length);
      }
      if (chunk.length) tail = Buffer.concat([tail, chunk]).subarray(-PLATE_EDGE);
    };
    const text = () => Buffer.concat(heads).toString('utf8') + (out > PLATE_EDGE * 2 ? '\n' : '') + tail.toString('utf8');
    if (raw.method === 0) { take(raw.comp); return resolve(text()); }
    const cap = entry.size > 0 ? Math.min(entry.size + 1024, Zip.MAX_SEARCHED) : Zip.MAX_SEARCHED;
    let done = false;
    const inf = zlib.createInflateRaw({ chunkSize: 1 << 20 });
    const end = (v) => { if (done) return; done = true; inf.destroy(); resolve(v); };
    inf.on('data', (p) => { if (done) return; if (out + p.length > cap) return end(null); take(p); });
    inf.on('error', () => end(null));
    inf.on('end', () => end(text()));
    inf.end(raw.comp);
  });
}

/** The printer MODEL a G-code names, never its preset, which a shop may rename. */
const modelIn = (text) => { const h = GP.parsePrinterHeader(text); return clean(h && h.printerModel); };

/**
 * A .3mf sent as it is. Bambu's slicer keeps the G-code it made as `Metadata/plate_1.gcode`, and
 * the printer it was made for in `slice_info.config` (an id: "N2S" is an A1), beside the project's
 * own settings. The G-code itself is asked too: a project converted AFTER it was sliced says the
 * new printer and still holds the old one's finished plates.
 */
async function projectFacts(buf) {
  const entries = Zip.listEntries(buf);
  if (!entries.length) return { read: false, sliced: false };
  const plates = entries.filter((e) => PLATE.test(e.name) && e.size > 0);
  const names = namesInProject(buf, entries) || [];
  const project = names[0] || '';
  let carries = null, startCode = null;
  if (plates.length) {
    const info = member(buf, entries.find((e) => SLICE_INFO.test(e.name))) || '';
    addTo(names, [...info.matchAll(/key="printer_model_id"\s+value="([^"]+)"/g)].map((m) => clean(m[1])));
  }
  for (const plate of plates) {
    const text = await endsOf(buf, plate);
    if (text === null) return { read: false, sliced: false };
    addTo(names, GP.parsePrinterNames(text));
    carries = carries || SlicerProject.codeOwner(text, project || modelIn(text));
    startCode = startCode || SlicerProject.fileStart(text.slice(0, PLATE_EDGE), text);
  }
  return { read: true, sliced: plates.length > 0, printerNames: names, carries, startCode };
}

/** What a plain G-code says: `text`, or both ends of one too long to read whole (`head`: its beginning). */
function gcodeFacts(text, whole, head = text) {
  const parsed = GP.parseGcodeText(text);
  const bounds = require('../gcode-placed-extents').placedExtents(text, { moves: whole });
  return {
    read: true,
    sliced: true,
    printerNames: GP.parsePrinterNames(text),
    carries: SlicerProject.codeOwner(text, modelIn(text)),
    startCode: SlicerProject.fileStart(head, text),
    printTimeMins: parsed.printTimeMins,
    filamentGrams: parsed.filamentGrams,
    filaments: parsed.filaments,
    header: GP.parsePrinterHeader(text),
    bounds: bounds ? { x: bounds.x, y: bounds.y, z: bounds.z, source: bounds.source } : null,
  };
}

const longFacts = (head, tail) => { const h = head.toString('utf8'); return gcodeFacts(h + '\n' + tail.toString('utf8'), false, h); };

function finish(name, size, facts) {
  const out = Object.assign({ ok: true, name }, facts);
  out.mark = crypto.createHash('sha256').update(JSON.stringify([size, facts])).digest('hex').slice(0, 32);
  return out;
}

/** The facts of a file's BYTES, as an upload is about to send them. */
async function factsOfBytes(name, bytes) {
  if (GCODE.test(name)) {
    const whole = bytes.length <= WHOLE_MAX;
    return finish(name, bytes.length, whole ? gcodeFacts(bytes.toString('utf8'), true) : longFacts(bytes.subarray(0, EDGE), bytes.subarray(-EDGE)));
  }
  return finish(name, bytes.length, PROJECT.test(name) ? await projectFacts(bytes) : { read: false, sliced: false });
}

/** The same facts, from the file on disk. A long G-code's middle is not read. */
async function readFacts(file, { fs = nodeFs } = {}) {
  const name = path.basename(file);
  try {
    const { size } = await fs.promises.stat(file);
    if (!GCODE.test(name) && !PROJECT.test(name)) return finish(name, size, { read: false, sliced: false });
    if (PROJECT.test(name) || size <= WHOLE_MAX) return await factsOfBytes(name, await fs.promises.readFile(file));
    const fh = await fs.promises.open(file, 'r');
    try {
      const head = Buffer.alloc(EDGE), tail = Buffer.alloc(EDGE);
      await fh.read(head, 0, EDGE, 0);
      await fh.read(tail, 0, EDGE, size - EDGE);
      return finish(name, size, longFacts(head, tail));
    } finally { await fh.close(); }
  } catch (e) { return { ok: false, name, read: false, sliced: false, error: String(e && e.message || e) }; }
}

/**
 * THE RULE, ASKED AGAIN OF THE VERY BYTES an upload is about to send (Dec 22): a file sliced again
 * under the same name while the checks were open is not the file they were about. `q` is sendRule's
 * `{ route, sure?, seen? }` and, from the window, `checked`: the `mark` of the facts it had on
 * screen. Answers uploadGcodeToPrinter: `refuse` (nothing goes) or `noStart` (it may go, and is
 * not started). The heads and the bed are the checks' and the start gate's own questions.
 */
function sendJudge(machine, name, q) {
  return async (bytes, start) => {
    let facts = null, r = null;
    if (machine) try {
      facts = await factsOfBytes(name, bytes);
      r = SendChecks.sendRule(Object.assign({}, q, { file: SendChecks.fileOf(facts), machine }));
    } catch (_) { r = null; }
    // No record of the printer, or a check that could not be made: nothing goes where nobody is looking, and nothing starts anywhere.
    if (!r) return q.route === 'window' ? { noStart: true } : { refuse: [] };
    // Off the window a start that may not be made is no send either: nobody would see that it was not started.
    if (!r.send || (start && !r.start && q.route !== 'window')) return { refuse: r.send ? r.findings || [] : r.blocked };
    return { noStart: !r.start || (q.route === 'window' && q.checked !== facts.mark) };
  };
}

module.exports = { readFacts, factsOfBytes, projectNames, sendJudge, WHOLE_MAX };

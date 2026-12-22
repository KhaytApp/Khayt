'use strict';
/**
 * A printer's camera for a phone away from the shop, through Khayt Cloud
 * (khayt-cloud docs/api-contract.md, "Remote camera"): the desktop's copy of the
 * Mac's KhaytCore `CameraUpload` (#3484), rule for rule, held to the same
 * test/fixtures/camera-upload-vectors.json.
 *
 * The phone holds a watch lease; the shop's registered uploader, one computer,
 * sends a sealed still of that machine while a lease is live; the phone reads the
 * newest. Khayt Cloud holds only the newest frame, in memory, and cannot open it:
 * it is sealed with the shop's key in the printer snapshot's envelope.
 *
 * Pure: no I/O, no clock (the caller hands in `now`), no key (the caller hands in
 * the sealing function).
 */

/** The server's 413 line on `JSON.stringify(ciphertext)`. */
const MAX_CIPHERTEXT = 65536;
/** One frame per machine every 2 s at most (the server's 429): 0.5 fps. */
const MIN_INTERVAL_MS = 2000;
/** The reader's "live" window on the sealed `at`, and how far ahead of its clock a sender's may be. */
const LIVE_FOR_MS = 30000;
const CLOCK_AHEAD_MS = 5000;
/** The longest a 429 is waited out, whatever it says. */
const MAX_WAIT_MS = 60000;
/** The longest lease end believed from the cloud: a lease is 75 s, renewed every 30 s. */
const MAX_LEASE_MS = 120000;
/** What the sealed JSON says it is, so the printer snapshot (same key) never opens as a frame. */
const KIND = 'cam';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : null);

/** `{machine}` in the URL: 1–80 of `A-Z a-z 0-9 . _ : ~ -` (else the server's 400). Never sent otherwise. */
function machineIdOK(id) {
  return typeof id === 'string' && /^[A-Za-z0-9._:~-]{1,80}$/.test(id);
}

/** What is sealed: `{ v: 1, kind: "cam", machine, at, w, h, jpeg }`, the JPEG in base64. */
function plaintext({ machine, at, w, h, jpegBase64 }) {
  return { v: 1, kind: KIND, machine, at, w, h, jpeg: jpegBase64 };
}

/**
 * The upload body `{ ciphertext, at }`, or null when the sealed frame is over the
 * server's line (the caller tries a smaller picture). `seal(plain)` seals with the
 * shop's key (lib/sync-crypto.js encryptStore).
 */
function body(plain, at, seal) {
  const ciphertext = seal(plain);
  if (JSON.stringify(ciphertext).length > MAX_CIPHERTEXT) return null;
  return { ciphertext, at };
}

/**
 * What an upload's reply means:
 *   sent {until, roles} · notWatched · notUploader {registered} · refused {reason}
 *   · signIn · slowDown {ms} · tooLarge · later
 */
function answer(status, replyBody) {
  const o = isObj(replyBody) ? replyBody : {};
  if (status >= 200 && status < 300) {
    if (o.watching === false) return { kind: 'notWatched' };
    const roles = Array.isArray(o.roles) ? o.roles.filter((r) => typeof r === 'string') : [];
    return { kind: 'sent', until: str(o.until), roles };
  }
  if (status === 401) return { kind: 'signIn' };
  if (status === 403) {
    const reason = str(o.reason) || '';
    if (reason === 'not-uploader') return { kind: 'notUploader', registered: o.registered === true };
    return { kind: 'refused', reason };
  }
  if (status === 413) return { kind: 'tooLarge' };
  if (status === 429) {
    let wait = MIN_INTERVAL_MS;
    if (typeof o.retryAfter === 'number' && Number.isFinite(o.retryAfter) && o.retryAfter >= 0) wait = o.retryAfter * 1000;
    return { kind: 'slowDown', ms: Math.min(wait, MAX_WAIT_MS) };
  }
  return { kind: 'later' };
}

/**
 * `GET …/camera-uploader`: `{ uploader: null | { device, since, you } }`.
 * `{kind:'nobody'}` · `{kind:'this', since}` · `{kind:'another', device, since}`, or null: unreadable.
 */
function holder(replyBody) {
  if (!isObj(replyBody) || !('uploader' in replyBody)) return null;
  const u = replyBody.uploader;
  if (u === null) return { kind: 'nobody' };
  if (!isObj(u) || typeof u.device !== 'string') return null;
  if (u.you === true) return { kind: 'this', since: str(u.since) };
  return { kind: 'another', device: u.device, since: str(u.since) };
}

/**
 * May this computer send now? The registered uploader may. A free place is taken by
 * the first OWNER's computer that sends (the server's rule), so an owner's computer
 * sends into a free place unless the owner switched it off HERE (`declined`). A viewer
 * never uploads; an unknown holder is not guessed at. Declined wins even over the
 * place itself: a frame already on its way when the owner switched off can land after
 * the DELETE and take the place back; held while declined, this computer sends
 * nothing and gives it up again (`mustGiveUp`). (Fable, #3484.)
 */
function maySend(h, role, declined) {
  if (role === 'viewer' || !h) return false;
  if (h.kind === 'this') return !declined;
  if (h.kind === 'nobody') return role === 'owner' && !declined;
  return false;
}

/** The Settings switch says what this computer will do: the same rule. */
function switchOn(h, role, declined) { return maySend(h, role, declined); }

/** Only the owner registers or clears the uploader (`owner-only` otherwise). */
function mayChange(role) { return role === 'owner'; }

/** Holding the place though switched off here: give it up (DELETE …/camera-uploader). */
function mustGiveUp(h, role, declined) {
  return declined === true && mayChange(role) && !!h && h.kind === 'this';
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
/** An ISO 8601 date-time, with or without fractional seconds, as ms; null otherwise. */
function instant(s) {
  if (typeof s !== 'string' || !ISO.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** `until` as this computer acts on it (ms), never past `now + 2 min`; null when none. */
function leaseEnd(until, now) {
  const t = instant(until);
  if (t == null) return null;
  return Math.min(t, now + MAX_LEASE_MS);
}

/**
 * Server-sent events, a line at a time: `event:` and `data:` gathered, sent on a
 * blank line; a `:` line is a comment (the server's ping). Only what this app reads.
 */
/** What one event's `data:` lines may hold together; past it the event is dropped whole. */
const EVENT_DATA_MAX = 65536;

function eventLines() {
  let name = null;
  let data = [];
  let size = 0;
  let over = false;
  return {
    /** One line (without its `\n`): an event `{name, data}` when a blank line ends one, else null. */
    feed(raw) {
      const line = String(raw).endsWith('\r') ? String(raw).slice(0, -1) : String(raw);
      if (line === '') {
        const had = (name !== null || data.length > 0) && !over;
        const out = had ? { name: name === null ? 'message' : name, data: data.join('\n') } : null;
        name = null;
        data = [];
        size = 0;
        over = false;
        return out;
      }
      if (line.startsWith(':')) return null;
      const at = line.indexOf(':');
      const field = at < 0 ? line : line.slice(0, at);
      let value = at < 0 ? '' : line.slice(at + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') name = value;
      else if (field === 'data' && !over) {
        size += value.length + 1;
        if (size > EVENT_DATA_MAX) { over = true; data = []; } else data.push(value);
      }
      return null;
    },
  };
}

/** A `camera` event: `{ machine, watching, until, role }`, or null. */
function watch(event) {
  if (!event || event.name !== 'camera') return null;
  let v;
  try { v = JSON.parse(event.data); } catch (_) { return null; }
  const o = isObj(v) ? v : {};
  if (!machineIdOK(o.machine)) return null;
  return { machine: o.machine, watching: o.watching === true, until: str(o.until), role: str(o.role) };
}

/** `GET …/camera` on (re)connect: machine → until, for every machine watched now. */
function watched(replyBody) {
  const out = {};
  const rows = isObj(replyBody) && Array.isArray(replyBody.machines) ? replyBody.machines : [];
  for (const row of rows) {
    if (!isObj(row) || !machineIdOK(row.machine) || typeof row.until !== 'string') continue;
    out[row.machine] = row.until;
  }
  return out;
}

/** The picture is base64 of a JPEG: strict base64, decoding to bytes starting FF D8 FF. */
function isJPEG(b64) {
  if (typeof b64 !== 'string' || !b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return false;
  const bytes = Buffer.from(b64, 'base64');
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/**
 * The phone's side, kept here so both ends are held to one file: an opened frame,
 * judged at the reader's own clock. 'live' · 'stale' · 'refused'.
 */
function read(plain, urlMachine, bodyAt, now) {
  const o = isObj(plain) ? plain : {};
  if (o.v !== 1 || o.kind !== KIND || o.machine !== urlMachine) return 'refused';
  if (typeof o.at !== 'string' || o.at !== bodyAt || !isJPEG(o.jpeg)) return 'refused';
  const when = instant(o.at);
  if (when == null) return 'refused';
  const age = now - when;
  return age <= LIVE_FOR_MS && age >= -CLOCK_AHEAD_MS ? 'live' : 'stale';
}

module.exports = {
  MAX_CIPHERTEXT, MIN_INTERVAL_MS, LIVE_FOR_MS, CLOCK_AHEAD_MS, MAX_WAIT_MS, MAX_LEASE_MS, KIND, EVENT_DATA_MAX,
  machineIdOK, plaintext, body, answer, holder, maySend, switchOn, mayChange, mustGiveUp,
  instant, leaseEnd, eventLines, watch, watched, isJPEG, read,
};

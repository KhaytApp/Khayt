'use strict';
/**
 * Send to printer from a phone: test/fixtures/phone-printer-send-vectors.json
 * through lib/phone-printer-send.js. The native Mac and the iPhone run the
 * same file, so a rule changed here is a rule changed for both ends.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['printer-upload', 'printer-activity', 'auto-dispatch', 'phone-printer-send']) require('../lib/' + f + '.js');
const P = globalThis.KhaytPhonePrinterSend;
const V = require('./fixtures/phone-printer-send-vectors.json');

test('the files list: sliced first, newest first, models last, each judged for this printer', () => {
  for (const c of V.files) assert.deepEqual(P.fileRows(c.printerType, c.files), c.expect, c.why);
});

test('a send body is read strictly, and start is true only when it says JSON true', () => {
  for (const c of V.body) assert.deepEqual(P.readBody(c.body), c.expect, c.why);
});

test('a phone may start a print only on an idle printer whose bed was said clear after its last print', () => {
  for (const c of V.start) assert.equal(P.startGate(c.machine, c.live, c.opts), c.expect, c.why);
});

for (const c of V.refusedKept) test(`refused: ${c.name}`, () => assert.equal(P.keepsRefusal(c.start, c.reason), c.kept));

test('R1: when something may last have reached the bed', () => {
  const PC = require('../lib/printer-poll-cache.js');
  for (const c of V.bedChanged) {
    const T = 1797759000000;
    let e = null;
    c.readings.forEach((r, i) => { e = PC.mergePollSuccess(e, r, T + i * c.everyMs); });
    assert.equal(T + (c.readings.length - 1) * c.everyMs - PC.bedTouchedAt(e), c.changedAgo, c.name);
  }
});

test('M12: a start refused at the last look says why in our own code, not as the printer\'s words', () => {
  for (const c of V.lastLook) assert.deepEqual(P.refusedAtLastLook(c.why), c.expect);
});

test('H1: a printer that changed what it was doing after the bed was said clear, or nobody knows when, takes no start', () => {
  for (const c of V.startActivity) assert.equal(P.startGate(c.machine, c.live, c.opts), c.expect, c.why);
});

test('every answer has the phone\u2019s words, and one it does not know is unreadable, not success', () => {
  for (const c of V.replies) assert.equal(P.replyKey(c.answer), c.expect, JSON.stringify(c.answer));
});

test('when a print was last started on each machine: started runs only, the latest', () => {
  for (const c of V.lastStarted) assert.deepEqual(P.lastStartedByMachine(c.orders), c.expect, c.why);
});

test('a start is remembered for 30 days, a file alone for 24 hours', () => {
  for (const c of V.kept) assert.equal(P.remembers(c.entry, c.now), c.expect, c.why);
});

test('a send the log cannot save is refused in words the phone has', () => {
  for (const c of V.notSaved) {
    assert.deepEqual(P.NOT_SAVED, { status: c.status, body: c.answer }, c.why);
    assert.equal(P.replyKey(c.answer), c.expect, c.why);
  }
});

test('the vectors cover every start-gate answer and every send state', () => {
  const gates = new Set(V.start.map((c) => c.expect));
  for (const g of [null, 'not-idle', 'bed-not-clear', 'bed-unknown']) assert.ok(gates.has(g), String(g));
  const states = new Set(V.replies.filter((c) => c.answer.ok).map((c) => c.answer.state));
  for (const s of P.STATES) assert.ok(states.has(s), s);
});

test('no file a path could name is ever listed', () => {
  const rows = P.fileRows('bambu', [{ id: '../../etc/passwd', name: 'a.gcode' }, { id: 'a/b', name: 'b.gcode' }, { id: 'ok', name: 'c.gcode' }]);
  assert.deepEqual(rows.map((r) => r.id), ['ok']);
});

'use strict';
/**
 * Delivery audit (Dec 2), H1: an SMTP server that went quiet, or closed cleanly, left
 * sendCustomSmtp pending for ever (readReply listened for `data` and `error` only), and with it
 * the window's owed drain, which awaits the send. Now a reply waits at most its timeout and stops
 * on close or end, and the whole send has one deadline. A local fake server; nothing is sent
 * anywhere. The client refuses a loopback HOST, so net.connect is pointed at the fake server
 * while the client is given an ordinary name.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const Smtp = require('../lib/custom-smtp');

function fakeServer(onLine) {
  const conns = new Set();
  const server = net.createServer((c) => {
    conns.add(c);
    c.on('close', () => conns.delete(c));
    c.write('220 fake ESMTP\r\n');
    let buf = '';
    c.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); onLine(c, line); }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    close: () => { for (const c of conns) c.destroy(); server.close(); },
  })));
}

async function send(port, extra) {
  const real = net.connect;
  net.connect = (opts, cb) => real.call(net, { host: '127.0.0.1', port }, cb);
  try {
    return await Smtp.sendCustomSmtp(Object.assign({ host: 'smtp.example.invalid', port, from: 'a@example.invalid', to: 'b@example.invalid', subject: 's', html: 'h' }, extra));
  } finally { net.connect = real; }
}

test('a server that closes cleanly after EHLO: the send answers (not pending for ever)', async () => {
  const srv = await fakeServer((c, line) => { if (/^EHLO/.test(line)) c.end(); });
  try {
    const t0 = Date.now();
    const r = await send(srv.port, { replyTimeoutMs: 5000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /closed/);
    assert.ok(Date.now() - t0 < 4000, 'answered on the close, not on a timer');
  } finally { srv.close(); }
});

test('a server that goes silent after EHLO: the reply times out, and the send answers', async () => {
  const srv = await fakeServer(() => { /* says nothing */ });
  try {
    const r = await send(srv.port, { replyTimeoutMs: 300 });
    assert.deepEqual(r, { ok: false, error: 'SMTP timeout' });
  } finally { srv.close(); }
});

test('a server that answers every reply just in time, for ever: the whole send stops at its deadline', async () => {
  // A tarpit: every reply arrives, slowly, so no single reply times out.
  const srv = await fakeServer((c, line) => {
    if (/^EHLO/.test(line)) setTimeout(() => c.write('250-fake\r\n'), 50);   // never completes the multi-line reply
  });
  try {
    const t0 = Date.now();
    const r = await send(srv.port, { replyTimeoutMs: 10000, deadlineMs: 400 });
    assert.deepEqual(r, { ok: false, error: 'SMTP timeout' });
    assert.ok(Date.now() - t0 < 3000);
  } finally { srv.close(); }
});

test('readReply: a complete reply resolves, and stops listening (no leak of close/end handlers)', async () => {
  const { EventEmitter } = require('node:events');
  const s = new EventEmitter();
  const p = Smtp.readReply(s, 1000);
  s.emit('data', Buffer.from('250 ok\r\n'));
  assert.match(await p, /^250 ok/);
  assert.equal(s.listenerCount('close') + s.listenerCount('end') + s.listenerCount('data') + s.listenerCount('error'), 0);
});

// ── #2922 read (Dec 3): past DATA, the deadline, and a send answered before it connected ──
const tls = require('node:tls');
const OutboundHook = require('../lib/outbound-hook');

/** A relay that speaks the whole dialog; `onDot` and `onQuit` decide how it answers the end. */
function relay({ onDot = (c) => c.write('250 queued\r\n'), onQuit = (c) => c.write('221 bye\r\n') } = {}) {
  const got = { connections: 0, messages: 0 };
  let inData = false;
  return fakeServer((c, line) => {
    if (inData) { if (line === '.') { inData = false; got.messages++; onDot(c); } return; }
    if (/^EHLO/.test(line)) c.write('250 fake\r\n');
    else if (/^(MAIL|RCPT)/.test(line)) c.write('250 ok\r\n');
    else if (line === 'DATA') { inData = true; c.write('354 go\r\n'); }
    else if (line === 'QUIT') onQuit(c);
  }).then((srv) => Object.assign(srv, { got }));
}

/** secure:true with tls.connect pointed at the plain fake relay (no certificate needed). */
async function sendSecure(port, extra) {
  const real = tls.connect;
  tls.connect = (opts, cb) => net.connect({ host: '127.0.0.1', port }, cb);
  try {
    return await Smtp.sendCustomSmtp(Object.assign({ host: 'smtp.example.invalid', port, secure: true, from: 'a@example.invalid', to: 'b@example.invalid', subject: 's', html: 'h' }, extra));
  } finally { tls.connect = real; }
}

test('the relay ACCEPTS the message and then never answers QUIT: it was sent (ok), so it is never retried into a second email', async () => {
  const srv = await relay({ onQuit: () => { /* never */ } });
  try {
    const r = await sendSecure(srv.port, { deadlineMs: 400 });
    assert.deepEqual(r, { ok: true });
    assert.equal(srv.got.messages, 1);
  } finally { srv.close(); }
});

test('the relay takes longer than the deadline to answer the message: it is waited for (its own allowance), not called a timeout', async () => {
  const srv = await relay({ onDot: (c) => setTimeout(() => c.write('250 queued\r\n'), 900) });
  try {
    const t0 = Date.now();
    const r = await sendSecure(srv.port, { deadlineMs: 300, dataReplyMs: 3000 });
    assert.deepEqual(r, { ok: true });
    assert.ok(Date.now() - t0 >= 800, 'it waited past the 300 ms deadline for the reply to the message');
  } finally { srv.close(); }
});

test('the relay never answers the message at all: a timeout, once its allowance is spent', async () => {
  const srv = await relay({ onDot: () => { /* never */ } });
  try {
    const r = await sendSecure(srv.port, { deadlineMs: 200, dataReplyMs: 400, replyTimeoutMs: 5000 });
    assert.deepEqual(r, { ok: false, error: 'SMTP timeout' });
  } finally { srv.close(); }
});

test('the deadline passes before the socket exists (a slow gate): answered as a timeout, and it NEVER connects afterwards', async () => {
  const srv = await relay();
  let connections = 0;
  const realNet = net.connect;
  net.connect = (opts, cb) => { connections++; return realNet.call(net, { host: '127.0.0.1', port: srv.port }, cb); };
  OutboundHook.setOutboundGate(() => new Promise((res) => setTimeout(res, 500)));
  try {
    const r = await Smtp.sendCustomSmtp({ host: 'smtp.example.invalid', port: srv.port, from: 'a@example.invalid', to: 'b@example.invalid', subject: 's', html: 'h', deadlineMs: 100 });
    assert.deepEqual(r, { ok: false, error: 'SMTP timeout' });
    await new Promise((res) => setTimeout(res, 800));
    assert.equal(connections, 0, 'the orphaned send did not connect after the caller was told it failed');
    assert.equal(srv.got.messages, 0);
  } finally { OutboundHook.setOutboundGate(null); net.connect = realNet; srv.close(); }
});

// ── #2922 second read, LOWs (Dec 3) ─────────────────────────────────────

test('the relay refuses the message (5xx after the dot): not sent, and its own line is what the shop is shown', async () => {
  const srv = await relay({ onDot: (c) => c.write('550 5.7.1 message refused\r\n') });
  try {
    const r = await sendSecure(srv.port, { deadlineMs: 2000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /^550 /);
  } finally { srv.close(); }
});

test('a stray 3xx after the dot is NOT "accepted": only a 2xx takes the message', async () => {
  const srv = await relay({ onDot: (c) => c.write('354 go on\r\n'), onQuit: () => { /* never */ } });
  try {
    const r = await sendSecure(srv.port, { deadlineMs: 400 });
    assert.equal(r.ok, false, 'not reported as sent');
  } finally { srv.close(); }
});

test('never answered: it waited the reply\'s own allowance before saying so', async () => {
  const srv = await relay({ onDot: () => { /* never */ } });
  try {
    const t0 = Date.now();
    const r = await sendSecure(srv.port, { deadlineMs: 200, dataReplyMs: 500, replyTimeoutMs: 5000 });
    assert.deepEqual(r, { ok: false, error: 'SMTP timeout' });
    assert.ok(Date.now() - t0 >= 480, `waited ${Date.now() - t0} ms, at least the 500 ms allowance`);
  } finally { srv.close(); }
});

test('the owed drain: an email server\'s 5xx is permanent (not retried for 48 h); its 4xx is a try-again', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const box = { console, globalThis: null };
  box.globalThis = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'lan-owed-drain.js'), 'utf8'), box);
  const outcome = (x) => JSON.parse(JSON.stringify(box.KhaytLanOwedDrain.outcomeOfSend(x)));   // out of the vm's realm
  assert.deepEqual(outcome({ ok: false, error: '550 5.1.1 no such user' }), { kind: 'status', status: 400 });
  assert.deepEqual(outcome({ ok: false, error: '535 5.7.8 authentication failed' }), { kind: 'status', status: 400 });
  assert.deepEqual(outcome({ ok: false, error: '421 4.7.0 try again later' }), { kind: 'network' });
  assert.deepEqual(outcome({ ok: false, error: 'SMTP timeout' }), { kind: 'network' });
});

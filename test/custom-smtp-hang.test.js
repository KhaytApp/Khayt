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

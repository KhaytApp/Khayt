'use strict';
const OutboundHook = require('./outbound-hook.js');

// outbound: messaging (sendCustomSmtp asks OutboundHook first; a relay on the LAN is lan)
const net = require('net');
// outbound: messaging
const tls = require('tls');
const { isBlockedLoopbackOrMetadata } = require('./host-guard');
// The rules — reply boundaries, header sanitising, dot-stuffing, the message
// itself — live in a module with no Node imports, because the Mac app speaks
// this protocol too and cannot require('net'). See lib/smtp-format.js.
const {
  EHLO_NAME, sanitizeHeader, dotStuff, offersStartTls, replyIsComplete, buildMessage,
} = require('./smtp-format');

/** How long one reply may take, and the whole send (delivery audit Dec 2, H1). */
const REPLY_TIMEOUT_MS = 30000;
const SEND_DEADLINE_MS = 90000;

/**
 * The server's next reply. Rejects on an error, and ALSO when the server closes or ends the
 * connection or says nothing for REPLY_TIMEOUT_MS: listening for `data` and `error` only, a
 * server that went quiet (a tarpit, a dropped Wi-Fi) or closed cleanly left the send pending
 * for ever, and with it the owed drain (delivery audit Dec 2, H1).
 */
function readReply(socket, timeoutMs = REPLY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let buf = '';
    let timer = null;
    const done = () => {
      socket.off('data', onData);
      socket.off('error', onErr);
      socket.off('close', onClose);
      socket.off('end', onClose);
      if (timer) { clearTimeout(timer); timer = null; }
    };
    const onData = (chunk) => {
      buf += chunk.toString();
      const reply = replyIsComplete(buf);
      if (!reply) return;
      done();
      if (!reply.ok) reject(new Error(reply.text.split('\r\n').pop().trim()));
      else resolve(reply.text);
    };
    const onErr = (e) => { done(); reject(e); };
    const onClose = () => { done(); reject(new Error('SMTP server closed the connection')); };
    socket.on('data', onData);
    socket.on('error', onErr);
    socket.on('close', onClose);
    socket.on('end', onClose);
    timer = setTimeout(() => { done(); reject(new Error('SMTP timeout')); }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

function writeCmd(socket, cmd) {
  socket.write(`${cmd}\r\n`);
}

async function smtpDialog(sock, { user, pass, from, fromName, to, subject, html }, reply = (x) => readReply(x)) {
  const safeFrom = sanitizeHeader(from);
  const safeTo = sanitizeHeader(to);
  if (user && pass) {
    writeCmd(sock, 'AUTH LOGIN');
    await reply(sock);
    writeCmd(sock, Buffer.from(String(user)).toString('base64'));
    await reply(sock);
    writeCmd(sock, Buffer.from(String(pass)).toString('base64'));
    await reply(sock);
  }
  writeCmd(sock, `MAIL FROM:<${safeFrom}>`);
  await reply(sock);
  writeCmd(sock, `RCPT TO:<${safeTo}>`);
  await reply(sock);
  writeCmd(sock, 'DATA');
  await reply(sock);
  // Headers, body, dot-stuffing and the terminating dot, all from the shared
  // rule; the trailing CRLF is writeCmd's.
  writeCmd(sock, buildMessage({ from, fromName, to, subject, html }));
  await reply(sock);
  writeCmd(sock, 'QUIT');
  try { await reply(sock); } catch { /* ignore */ }
  sock.end();
}

/**
 * Minimal SMTP send for custom relay (STARTTLS + AUTH LOGIN). Always answers, within
 * SEND_DEADLINE_MS at most: past it the connection is dropped and the send reports a timeout.
 */
async function sendCustomSmtp(opts) {
  const sockets = [];
  let timer = null;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      for (const s of sockets) { try { s.destroy(); } catch { /* gone */ } }
      resolve({ ok: false, error: 'SMTP timeout' });
    }, (opts && opts.deadlineMs) || SEND_DEADLINE_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  try {
    return await Promise.race([sendOnce(opts || {}, sockets), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendOnce({ host, port = 587, user, pass, secure = false, from, fromName, to, subject, html, replyTimeoutMs }, sockets) {
  if (!host || !from || !to) return { ok: false, error: 'Missing host, from, or to' };
  const smtpHost = String(host).trim().toLowerCase();
  try { await OutboundHook.ask('messaging', 'smtp://' + (smtpHost.indexOf(':') !== -1 && smtpHost[0] !== '[' ? '[' + smtpHost + ']' : smtpHost)); } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    throw e;
  }

  if (isBlockedLoopbackOrMetadata(smtpHost)) {
    return { ok: false, error: 'SMTP host not allowed (loopback or metadata address)' };
  }

  const socket = await new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true }, () => resolve(s))
      : net.connect({ host, port }, () => resolve(s));
    sockets.push(s);
    s.setTimeout(20000, () => { s.destroy(); reject(new Error('SMTP timeout')); });
    s.on('error', reject);
  }).catch((e) => ({ failed: e }));
  if (socket && socket.failed) return { ok: false, error: String((socket.failed && socket.failed.message) || socket.failed) };
  const reply = (sock) => readReply(sock, replyTimeoutMs);

  try {
    await reply(socket);
    writeCmd(socket, `EHLO ${EHLO_NAME}`);
    const ehlo = await reply(socket);

    if (!secure) {
      // Never send AUTH credentials over a plaintext socket. If the server
      // doesn't advertise STARTTLS (or an active MITM stripped it from EHLO),
      // refuse rather than leak the password in cleartext.
      if (!offersStartTls(ehlo)) {
        throw new Error('SMTP server did not offer STARTTLS — refusing to send credentials over an unencrypted connection. Use a TLS port (465) or a server that supports STARTTLS.');
      }
      writeCmd(socket, 'STARTTLS');
      await reply(socket);
      const tlsSocket = await new Promise((resolve, reject) => {
        const ts = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(ts));
        sockets.push(ts);
        ts.on('error', reject);
      });
      writeCmd(tlsSocket, `EHLO ${EHLO_NAME}`);
      await reply(tlsSocket);
      await smtpDialog(tlsSocket, { user, pass, from, fromName, to, subject, html }, reply);
      return { ok: true };
    }

    await smtpDialog(socket, { user, pass, from, fromName, to, subject, html }, reply);
    return { ok: true };
  } catch (e) {
    try { socket.destroy(); } catch { /* ignore */ }
    return { ok: false, error: String(e.message || e) };
  }
}

module.exports = { sendCustomSmtp, sanitizeHeader, dotStuff, readReply, REPLY_TIMEOUT_MS, SEND_DEADLINE_MS };

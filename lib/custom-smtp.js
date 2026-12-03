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
 * The reply to the message itself (after the final "."): a relay that scans what it is given may
 * take minutes (RFC 5321 suggests ten). Given up on too soon, a message the relay then delivers is
 * retried and the customer gets it twice, so this one stage may run past SEND_DEADLINE_MS, to this.
 */
const DATA_REPLY_MS = 5 * 60000;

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

async function smtpDialog(sock, { user, pass, from, fromName, to, subject, html }, reply = (x) => readReply(x), state = {}) {
  const safeFrom = sanitizeHeader(from);
  const safeTo = sanitizeHeader(to);
  if (user && pass) {
    state.stage = 'auth';
    writeCmd(sock, 'AUTH LOGIN');
    await reply(sock);
    writeCmd(sock, Buffer.from(String(user)).toString('base64'));
    await reply(sock);
    writeCmd(sock, Buffer.from(String(pass)).toString('base64'));
    await reply(sock);
  }
  state.stage = 'mail';
  writeCmd(sock, `MAIL FROM:<${safeFrom}>`);
  await reply(sock);
  state.stage = 'rcpt';
  writeCmd(sock, `RCPT TO:<${safeTo}>`);
  await reply(sock);
  state.stage = 'data';
  writeCmd(sock, 'DATA');
  await reply(sock);
  // Headers, body, dot-stuffing and the terminating dot, all from the shared
  // rule; the trailing CRLF is writeCmd's.
  state.stage = 'message';
  writeCmd(sock, buildMessage({ from, fromName, to, subject, html }));
  state.sentData = true;
  const done = await reply(sock, DATA_REPLY_MS);
  // Only a 2xx takes the message. A 3xx here is no answer to a finished message (the shared rule
  // lets 3xx through because DATA itself answers 354 and AUTH 334), so it is not "accepted"
  // (#2922 read, LOW 1).
  const last = String(done || '').split('\r\n').filter(Boolean).pop() || '';
  if (!/^2\d\d[ -]/.test(last)) throw new Error(last.trim() || 'SMTP server did not accept the message');
  // ACCEPTED: the relay has the message. Whatever happens after (a QUIT that never answers, the
  // deadline), the answer is that it was sent; told otherwise, the drain sends it again.
  state.accepted = true;
  writeCmd(sock, 'QUIT');
  try { await reply(sock); } catch { /* ignore */ }
  sock.end();
}

/**
 * The stages at which a refusal is about the shop's SETTINGS, not this message (#2937 read): the
 * server's greeting, EHLO, STARTTLS, AUTH (a wrong or expired password: 535) and MAIL FROM (a
 * sender the account may not use). A 5xx there refuses every message alike until the settings are
 * fixed; a 5xx at RCPT, DATA or after the message is about that message.
 */
const CONFIG_STAGES = Object.freeze(['greeting', 'ehlo', 'starttls', 'auth', 'mail']);

/**
 * Minimal SMTP send for custom relay (STARTTLS + AUTH LOGIN). Always answers: within
 * SEND_DEADLINE_MS, or, once the message itself has gone, within that plus DATA_REPLY_MS for the
 * relay's answer to it. Past that the connection is dropped and the send reports a timeout,
 * unless the relay had ACCEPTED the message, which is a send (it is never retried into a twin).
 */
async function sendCustomSmtp(opts) {
  const sockets = [];
  // aborted: the caller has been answered; sendOnce must not connect or say another word.
  // sentData / accepted: how far the message got (smtpDialog sets them).
  const state = { aborted: false, sentData: false, accepted: false };
  const started = Date.now();
  const limit = (opts && opts.deadlineMs) || SEND_DEADLINE_MS;
  const dataLimit = (opts && opts.dataReplyMs) || DATA_REPLY_MS;
  let timer = null;
  const deadline = new Promise((resolve) => {
    const fire = () => {
      // The message is out and its reply is still within its own allowance: wait for it.
      if (state.sentData && !state.accepted && Date.now() - started < limit + dataLimit) {
        timer = setTimeout(fire, Math.max(1, started + limit + dataLimit - Date.now()));
        if (timer && typeof timer.unref === 'function') timer.unref();
        return;
      }
      state.aborted = true;
      for (const s of sockets) { try { s.destroy(); } catch { /* gone */ } }
      resolve(state.accepted ? { ok: true } : { ok: false, error: 'SMTP timeout' });
    };
    timer = setTimeout(fire, limit);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  try {
    return await Promise.race([sendOnce(opts || {}, sockets, state), deadline]);
  } finally {
    state.aborted = true;
    clearTimeout(timer);
  }
}

async function sendOnce({ host, port = 587, user, pass, secure = false, from, fromName, to, subject, html, replyTimeoutMs, dataReplyMs }, sockets, state = {}) {
  if (!host || !from || !to) return { ok: false, error: 'Missing host, from, or to' };
  const smtpHost = String(host).trim().toLowerCase();
  try { await OutboundHook.ask('messaging', 'smtp://' + (smtpHost.indexOf(':') !== -1 && smtpHost[0] !== '[' ? '[' + smtpHost + ']' : smtpHost)); } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    throw e;
  }

  if (isBlockedLoopbackOrMetadata(smtpHost)) {
    return { ok: false, error: 'SMTP host not allowed (loopback or metadata address)' };
  }
  // Answered already (the deadline passed during a slow gate or name lookup): never connect.
  if (state.aborted) return { ok: false, error: 'SMTP timeout' };

  const socket = await new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true }, () => { s.setTimeout(0); resolve(s); })
      : net.connect({ host, port }, () => { s.setTimeout(0); resolve(s); });
    sockets.push(s);
    if (state.aborted) { s.destroy(); reject(new Error('SMTP timeout')); return; }
    // Connecting only: once connected, each reply has its own timeout (readReply). Left on, this
    // killed the socket on any reply idle for 20 s, before the reply timeout ever applied.
    s.setTimeout(20000, () => { s.destroy(); reject(new Error('SMTP timeout')); });
    s.on('error', reject);
  }).catch((e) => ({ failed: e }));
  if (socket && socket.failed) return { ok: false, error: String((socket.failed && socket.failed.message) || socket.failed) };
  // Every reply, then: stop if the caller has been answered (so nothing more is said).
  const reply = async (sock, ms) => {
    const r = await readReply(sock, ms === DATA_REPLY_MS ? (dataReplyMs || DATA_REPLY_MS) : replyTimeoutMs);
    if (state.aborted) throw new Error('SMTP timeout');
    return r;
  };

  try {
    state.stage = 'greeting';
    await reply(socket);
    state.stage = 'ehlo';
    writeCmd(socket, `EHLO ${EHLO_NAME}`);
    const ehlo = await reply(socket);

    if (!secure) {
      // Never send AUTH credentials over a plaintext socket. If the server
      // doesn't advertise STARTTLS (or an active MITM stripped it from EHLO),
      // refuse rather than leak the password in cleartext.
      state.stage = 'starttls';
      if (!offersStartTls(ehlo)) {
        state.configError = true;
        throw new Error('SMTP server did not offer STARTTLS — refusing to send credentials over an unencrypted connection. Use a TLS port (465) or a server that supports STARTTLS.');
      }
      writeCmd(socket, 'STARTTLS');
      await reply(socket);
      const tlsSocket = await new Promise((resolve, reject) => {
        const ts = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(ts));
        sockets.push(ts);
        ts.on('error', reject);
      });
      state.stage = 'ehlo';
      writeCmd(tlsSocket, `EHLO ${EHLO_NAME}`);
      await reply(tlsSocket);
      await smtpDialog(tlsSocket, { user, pass, from, fromName, to, subject, html }, reply, state);
      return { ok: true };
    }

    await smtpDialog(socket, { user, pass, from, fromName, to, subject, html }, reply, state);
    return { ok: true };
  } catch (e) {
    try { socket.destroy(); } catch { /* ignore */ }
    // Accepted, then the QUIT (or anything after) failed: it was sent.
    if (state.accepted) return { ok: true };
    // `stage`: where it failed, so the drain can tell the shop's settings (a refusal at the
    // greeting, EHLO, STARTTLS, AUTH or MAIL FROM) from this message (RCPT, DATA, the message
    // itself) (#2937 read). `configError`: refused locally for the settings (no STARTTLS).
    // Only a server's own refusal (a reply line) or a local refusal for the settings carries one.
    const error = String(e.message || e);
    if (state.configError) return { ok: false, error, stage: state.stage || null, configError: true };
    if (/^\d\d\d[ -]/.test(error)) return { ok: false, error, stage: state.stage || null };
    return { ok: false, error };
  }
}

module.exports = { sendCustomSmtp, sanitizeHeader, dotStuff, readReply, REPLY_TIMEOUT_MS, SEND_DEADLINE_MS, DATA_REPLY_MS, CONFIG_STAGES };

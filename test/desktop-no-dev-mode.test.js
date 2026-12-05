'use strict';
/**
 * The desktop has NO developer mode (Turki's item 25, Dec 5: the Mac hides its switch behind
 * KhaytShowDeveloperOptions / KHAYT_DEVELOPER=1; the desktop never had one). An unreviewed
 * connector is refused at install and again at every send, whatever the environment says. Pinned
 * so a KHAYT_DEVELOPER switch cannot arrive on the desktop without this test being changed on
 * purpose.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SAMPLE = require('../plugins/samples/slack-notifier.json');

function freshSend() {
  const p = require.resolve('../lib/main/plugin-send.js');
  delete require.cache[p];
  return require(p);
}

test('with KHAYT_DEVELOPER=1 set, checkInstall still refuses an unreviewed manifest', () => {
  const was = process.env.KHAYT_DEVELOPER;
  process.env.KHAYT_DEVELOPER = '1';
  try {
    const S = freshSend();
    const unsigned = Object.assign({}, SAMPLE);
    delete unsigned.signature;
    const r = S.checkInstall(unsigned);
    assert.equal(r.ok, false);
    assert.equal(r.error, 'unreviewed');
    assert.equal(S.reviewedBy(unsigned), null);
  } finally {
    if (was === undefined) delete process.env.KHAYT_DEVELOPER; else process.env.KHAYT_DEVELOPER = was;
  }
});

test('with KHAYT_DEVELOPER=1 set, send still refuses an unreviewed entry, before any request is made', async () => {
  const was = process.env.KHAYT_DEVELOPER;
  process.env.KHAYT_DEVELOPER = '1';
  try {
    const S = freshSend();
    const H = require('../lib/plugin-host.js');
    const unsigned = Object.assign({}, SAMPLE);
    delete unsigned.signature;
    const entry = H.consentedEntry(null, unsigned);
    let posted = 0;
    const r = await S.send({ entry, trigger: { event: (unsigned.events && unsigned.events[0] && unsigned.events[0].event) || 'order_shipped' }, records: {}, delivery: 'dlv_0b9a7c5e-1f2d-4c3b-9a8e-7d6c5b4a3f21', settings: { plugins: [entry] } },
      { postPinned: async () => { posted++; return { status: 200, body: '{}' }; } });
    assert.equal(r.ok, false);
    assert.equal(r.refused, 'unreviewed');
    assert.equal(posted, 0, 'nothing was sent');
  } finally {
    if (was === undefined) delete process.env.KHAYT_DEVELOPER; else process.env.KHAYT_DEVELOPER = was;
  }
});

test('no desktop code reads a developer switch for connectors', () => {
  const files = ['main.js', 'preload.js', 'lib/main/plugin-send.js', 'lib/plugin-host.js', 'renderer/plugins.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(src, /KHAYT_DEVELOPER|KhaytShowDeveloperOptions/, f + ' reads a developer switch');
    assert.doesNotMatch(src, /t\(['"]plg\.dev_mode['"]\)/, f + ' draws the Mac\'s developer-mode switch');
  }
});

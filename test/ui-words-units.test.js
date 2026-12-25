'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
const words = (lang) => {
  const out = {};
  for (const m of read(`renderer/locales/${lang}.js`).matchAll(/^\s*"([^"]+)": ("(?:[^"\\]|\\.)*"),?\s*$/gm)) out[m[1]] = JSON.parse(m[2]);
  return out;
};

test('a care task past its interval is called overdue; its level is untouched', () => {
  const M = require('../lib/maintenance.js');
  const v = require('./fixtures/maintenance-word-vectors.json');
  assert.ok(v.cases.length >= 15);
  for (const c of v.cases) {
    const st = M.taskStatus(c.task, c.meter, v.now);
    assert.equal(st.status, c.status, c.name);
    assert.equal(M.statusWord(st), c.word, c.name);
  }
  assert.ok(v.cases.some((c) => c.status === 'due' && c.word === 'overdue'));
  assert.ok(v.cases.some((c) => c.status === 'due' && c.word === 'due'));
});

function phrases(lang) {
  const L = words(lang);
  const src = read('renderer/app-helpers.js');
  const cut = (name) => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  const box = {
    Intl, String,
    localeTag: () => (lang === 'ar' ? 'ar-SA' : lang === 'zh' ? 'zh-CN' : lang),
    t: (k, p) => { let s = L[k]; if (s === undefined) return k; for (const x of Object.keys(p || {})) s = s.split(`{${x}}`).join(p[x]); return s; },
    escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
  };
  vm.runInNewContext(`${cut('countPhrase')}${cut('countPhraseHtml')}this.plain = countPhrase; this.html = countPhraseHtml;`, box);
  return box;
}

test('a status bar counts in the language\'s own plural', () => {
  const en = phrases('en');
  assert.equal(en.html('workbench.status.orders_n', 1), '<b>1</b> job');
  assert.equal(en.html('workbench.status.orders_n', 0), '<b>0</b> jobs');
  assert.equal(en.html('workbench.status.printing_n', 2, 'color:red'), '<b style="color:red">2</b> jobs printing');
  const ar = phrases('ar');
  assert.equal(ar.html('workbench.status.orders_n', 1), '<b>1</b> طلب');
  assert.equal(ar.html('workbench.status.orders_n', 2), 'طلبان');
  assert.equal(ar.html('workbench.status.orders_n', 5), '<b>5</b> طلبات');
  assert.equal(ar.html('workbench.status.orders_n', 11), '<b>11</b> طلبًا');
  assert.equal(ar.html('workbench.status.orders_n', 100), '<b>100</b> طلب');
  assert.equal(ar.plain('maint.days_n', 30), '30 يومًا');
  assert.deepEqual([1, 2, 5, 30].map((n) => ar.plain('maint.every_days_n', n)), ['كل يوم', 'كل يومين', 'كل 5 أيام', 'كل 30 يومًا']);
  assert.equal(phrases('de').html('workbench.status.orders_n', 1), '<b>1</b> Auftrag');
  for (const lang of LANGS) {
    for (const key of ['workbench.status.orders_n', 'workbench.status.printing_n', 'dash.pstat_jobs_n', 'maint.days_n', 'maint.every_days_n']) {
      for (const n of [0, 1, 2, 3, 11, 100]) assert.ok(!phrases(lang).html(key, n).includes(key), `${lang} ${key} ${n}`);
    }
  }
});

test('Arabic calls a job طلب everywhere but in printer care', () => {
  const L = words('ar');
  const left = Object.keys(L).filter((k) => !k.startsWith('maint.') && /(^|[\sاول])مهم(ة|ات)(?![\u0600-\u06ff])|المهمة|للمهمة/.test(L[k]));
  assert.deepEqual(left, []);
});

test('the dashboard, the queue and the printer card take their units from the translations', () => {
  for (const f of ['renderer/dashboard.js', 'renderer/machines.js', 'renderer/kanban.js', 'renderer/job-page.js', 'renderer/themes/meridian/screens.js', 'renderer/themes/command/screens.js']) {
    const bad = read(f).split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l) && !/\|\| `/.test(l)
      && /\$\{[^{}]+\}(h|g|kg|d|m)(?=[\s<)\/`·])/.test(l));
    assert.deepEqual(bad.map((l) => l.trim().slice(0, 160)), [], f);
  }
});

test('the key hint is as strong as the label it stands on', () => {
  const css = read('renderer/styles.css');
  const rule = css.slice(css.indexOf('.tab-btn .kbd-hint {'));
  const body = rule.slice(0, rule.indexOf('}'));
  assert.match(body, /color: inherit;/);
  assert.doesNotMatch(body, /opacity/);
  assert.doesNotMatch(css, /\.active \.kbd-hint \{ opacity/);
});

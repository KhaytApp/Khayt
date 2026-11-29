/**
 * E2E: forgot your PIN, the recovery code on the PIN pad (#2782; Figma
 * 7Iqw0GcrLLRW7CLDEhTa1P page 139:151, signed off), with real clicks.
 * Sample data only.
 *
 * A secured shop: an owner, and Sara with her own PIN. Sara forgets it: the
 * pad's "Forgot your PIN?" takes the recovery code, which signs in the OWNER;
 * a new PIN for Sara is then required. After: the owner is signed in, Sara's
 * new PIN works and her old one does not, and nothing else in the book has
 * changed. The code is never written to the console. Wrong tries count
 * towards the pad's attempt limit, which says when it opens again.
 *
 * Run: npm run test:e2e:pinrecovery
 */
import { launchApp, dismissWizard, makeUserDataDir } from './e2e/helpers.mjs';

const ok = (c, m) => { if (!c) throw new Error('ASSERT FAILED: ' + m); console.log('  ✓ ' + m); };
// A loaded CI runner is slow, not wrong: every wait has a realistic limit, and
// one that runs out says WHERE the pad was (#2780's queue run timed out at 5 s
// with nothing to go on).
const LIMIT = Number(process.env.PIN_E2E_LIMIT_MS) || 20_000;   // the override proves the timeout message
const CODE = 'KHAYT-K7QM-2XPA-9RTD';
const { electronApp, window } = await launchApp(makeUserDataDir());
const logged = [];
window.on('console', (m) => logged.push(m.text()));
let failed = false;
const padState = () => window.evaluate(() => {
  const q = (sel) => document.querySelector(sel);
  const txt = (sel) => (q(sel) ? q(sel).textContent.trim() : null);
  return {
    overlay: !!q('#pinPadOverlay'), heading: txt('#pinPadOverlay h3'),
    step: q('#pinNewA') ? 'new-pin' : q('#pinRecoveryInput') ? 'recovery' : q('#pinOpSelect') ? 'pad' : 'none',
    pinError: txt('#pinError'), recoveryError: txt('#pinRecoveryError'), newPinError: txt('#pinNewError'),
    activeOperatorId: typeof settings !== 'undefined' ? settings.activeOperatorId : '(no settings)',
    unlocked: window.__unlocked,
    // What Save will read (sample test PINs, not secrets), and whether a second
    // pad or a second set of fields is on the page (#2787's first CI run said
    // "not the same" after 12 / 12 had been typed).
    newA: q('#pinNewA') ? q('#pinNewA').value : null, newB: q('#pinNewB') ? q('#pinNewB').value : null,
    pads: document.querySelectorAll('#pinPadOverlay').length, newAFields: document.querySelectorAll('#pinNewA').length,
    focused: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : null,
  };
}).catch((e) => ({ unreadable: String(e && e.message || e) }));
// Both new-PIN fields filled, and SEEN to hold what was typed, before Save.
const fillNewPin = async (pin, again) => {
  await window.fill('#pinNewA', ''); await window.fill('#pinNewB', '');
  await window.fill('#pinNewA', pin); await window.fill('#pinNewB', again);
  await waitUntil(`the new-PIN fields to hold ${pin} / ${again}`, ([x, y]) => {
    const a = document.querySelectorAll('#pinNewA'), b = document.querySelectorAll('#pinNewB');
    return a.length === 1 && b.length === 1 && a[0].value === x && b[0].value === y;
  }, [pin, again]);
  // Each Save is then judged by ITS answer, not a line left from the one before.
  await window.evaluate(() => { const e = document.querySelector('#pinNewError'); if (e) e.textContent = ''; });
};
const waitUntil = async (what, fn, arg) => {
  try { await window.waitForFunction(fn, arg, { timeout: LIMIT }); }
  catch (e) { throw new Error(`timed out after ${LIMIT} ms waiting for ${what}; the pad: ${JSON.stringify(await padState())}`); }
};
const waitFor = async (what, sel) => {
  try { await window.waitForSelector(sel, { timeout: LIMIT }); }
  catch (e) { throw new Error(`timed out after ${LIMIT} ms waiting for ${what} (${sel}); the pad: ${JSON.stringify(await padState())}`); }
};

// The parts of the book a PIN change must not touch.
const bookOf = () => window.evaluate(() => JSON.stringify({
  printLog: printLog.map((o) => [o.id, o.status, o.price]),
  clients: (typeof clients !== 'undefined' ? clients : []).map((c) => c.id),
  inventory: (typeof inventory !== 'undefined' ? inventory : []).map((i) => [i.id, i.weight]),
  machines: (typeof machines !== 'undefined' ? machines : []).map((m) => m.id),
}));

try {
  await dismissWizard(window);
  const ids = await window.evaluate(async (code) => {
    printLog.unshift({ id: 'PR-1', jobNumber: 'PR-1', status: 'pending', currency: 'SAR', date: '2026-11-29', project: 'Bracket', price: 40, paidAmount: 0, parts: [] });
    await setupAdminSecurity({ pin: '4242', recoveryCodePlain: code });
    const owner = operators[0];
    operators.push({ id: 'OP-SARA', name: 'Sara', role: 'Operator', roleKey: 'operator', active: true, hourlyRate: 0, pinHash: await hashPin('1357') });
    saveAll();
    await flushSave();
    // Signed out: the start lock screen.
    settings.activeOperatorId = null;
    saveAll();
    await flushSave();
    return { owner: owner.id };
  }, CODE);
  const before = await bookOf();

  await window.evaluate(() => { window.__unlocked = false; openPinPadModal(() => { window.__unlocked = true; }); });
  await waitFor('the PIN pad', '#pinPadOverlay #pinOpSelect');
  ok(/Who is signing in/.test(await window.textContent('#pinPadOverlay')), 'the picker says "Who is signing in"');
  await window.selectOption('#pinPadOverlay #pinOpSelect', 'OP-SARA');
  const link = await window.$('#pinPadOverlay [data-act="pin-forgot"]');
  ok(!!link && /Forgot your PIN\? Use the recovery code/.test(await link.innerText()), 'the pad offers the recovery code');
  await link.click();
  await waitFor('the recovery step', '#pinRecoveryInput');
  ok(/new PIN for Sara/.test(await window.textContent('#pinPadOverlay')), 'it says it signs in the owner, then a new PIN for Sara');

  // A wrong code: told it did not work, nothing about how close.
  await window.fill('#pinRecoveryInput', 'KHAYT-K7QM-2XPA-9RTX');
  await window.click('[data-act="pin-recover"]');
  await waitUntil('the wrong code\'s answer', () => /didn’t work/.test(document.querySelector('#pinRecoveryError')?.textContent || ''));
  ok((await window.textContent('#pinRecoveryError')).trim() === 'That code didn’t work. Check it and try again.', 'a wrong code: only that it did not work');
  ok(await window.inputValue('#pinRecoveryInput') === '', 'the tried code is not left on screen');

  // The right code: the required new PIN.
  await window.fill('#pinRecoveryInput', CODE.toLowerCase().replace(/-/g, ' '));
  await window.click('[data-act="pin-recover"]');
  await waitFor('the new-PIN step', '#pinNewA');
  ok(/Choose a new PIN for Sara/.test(await window.textContent('#pinPadOverlay')), 'the right code (any case or spacing): a new PIN for Sara');
  ok(!(await window.$('#pinPadOverlay [data-act="cancel-pin"]')) && (await window.$$('#pinPadOverlay .modal-footer button')).length === 1, 'required: Save PIN only, no Cancel');
  await window.mouse.click(5, 5);   // the backdrop
  ok(!!(await window.$('#pinNewA')), 'the backdrop does not close it');
  ok(await window.evaluate((o) => settings.activeOperatorId !== o, ids.owner), 'nobody is signed in until the new PIN is saved');
  await fillNewPin('12', '12');
  await window.click('[data-act="pin-new-save"]');
  await waitUntil('"too short"', () => /4 to 8 digits/.test(document.querySelector('#pinNewError')?.textContent || ''));
  ok(true, 'too short: refused');
  await fillNewPin('2468', '2469');
  await window.click('[data-act="pin-new-save"]');
  await waitUntil('"not the same"', () => /not the same/.test(document.querySelector('#pinNewError')?.textContent || ''));
  ok(true, 'not the same twice: refused');
  await fillNewPin('2468', '2468');
  await window.click('[data-act="pin-new-save"]');
  // Save PIN is two ordered writes (the owner's sign-in, then the new PIN as
  // the owner); the pad closes and afterUnlock runs only after both.
  await waitUntil('Save PIN (both writes, the pad closed, unlocked)', () => !document.querySelector('#pinPadOverlay') && window.__unlocked === true);
  ok(await window.evaluate((o) => settings.activeOperatorId === o, ids.owner), 'the OWNER is signed in');

  // Sara's PINs, checked by main (the same check the pad makes).
  const newOk = await window.evaluate(() => window.hubAPI.verifyOperatorPin({ operatorId: 'OP-SARA', pin: '2468' }));
  ok(newOk && newOk.ok === true, 'Sara\'s new PIN works');
  const oldOk = await window.evaluate(() => window.hubAPI.verifyOperatorPin({ operatorId: 'OP-SARA', pin: '1357' }));
  ok(oldOk && oldOk.ok === false, 'Sara\'s old PIN does not');
  ok(await bookOf() === before, 'nothing else in the book changed');
  ok(!logged.some((l) => /K7QM|2XPA|9RTD/i.test(l)), 'the recovery code was never written to the console');

  // The attempt limit: wrong codes count with the PINs; the pad says when it opens.
  await window.evaluate(() => { settings.activeOperatorId = null; openPinPadModal(() => {}); });
  await waitFor('the PIN pad again', '#pinPadOverlay [data-act="pin-forgot"]');
  await window.click('#pinPadOverlay [data-act="pin-forgot"]');
  let cooling = '';
  for (let i = 0; i < 12 && !cooling; i++) {
    // The answer line is cleared first, so each try is waited for by its OWN
    // answer: the same "didn't work" twice is otherwise indistinguishable.
    await window.evaluate(() => { const e = document.querySelector('#pinRecoveryError'); if (e) e.textContent = ''; });
    await window.fill('#pinRecoveryInput', 'KHAYT-AAAA-AAAA-AAAA');
    await window.click('[data-act="pin-recover"]');
    await waitUntil(`the answer to wrong code ${i + 1}`, () => (document.querySelector('#pinRecoveryError')?.textContent || '').trim().length > 0);
    const said = (await window.textContent('#pinRecoveryError')) || '';
    if (/Too many tries/.test(said)) cooling = said;
  }
  ok(/Too many tries\. Try again in \d+:\d\d\./.test(cooling), `wrong codes reach the limit; it says when the pad opens (${cooling.trim()})`);
  const refused = await window.evaluate(() => window.hubAPI.verifyOperatorPin({ operatorId: 'OP-SARA', pin: '2468' }));
  ok(refused && refused.error === 'cooling_down' && refused.until > Date.now(), 'while it cools down even the right PIN waits (one lock, enforced in main)');
  ok(refused.until - Date.now() <= 15 * 60 * 1000, 'and the wait never passes fifteen minutes');

  console.log('e2e-pin-recovery: ok');
} catch (err) {
  failed = true;
  console.error('e2e-pin-recovery FAILED:', err && err.message);
} finally {
  await electronApp.close();
  process.exit(failed ? 1 : 0);
}

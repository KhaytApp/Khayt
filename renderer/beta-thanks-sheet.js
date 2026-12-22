/* ============================================================
   HELP ▸ "REPORT A PROBLEM OR IDEA…" — the beta thank-you report
   (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 356:278, approved Dec 17).

   Signed in to Khayt Cloud: a sheet (frames B, B2) that sends the report to
   Cloud (POST /v1/beta-thanks/report, through main's hub:beta-thanks-report).
   The helpers list is asked once: a name, needed on the first report, and an
   optional GitHub username. Not signed in, or Cloud not taking reports from the
   app (401, 403 no-account, 404, 503): the web form opens in the browser, with
   the typed text copied first so it can be pasted there (frame E).

   The rules — what may be sent, and what each answer means — are
   lib/beta-thanks.js, shared with the Mac and the iPhone; this file only draws.
   ============================================================ */
(function () {
  const BT = () => window.KhaytBetaThanks;
  const tr = (k, fb, p) => { const s = (typeof t === 'function') ? t(k, p) : ''; return s && s !== k ? s : fb; };
  const OS = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };

  function cloudCfg() {
    const c = (typeof settings !== 'undefined' && settings && settings.cloud) || {};
    return c;
  }
  /** The report goes as the shop's Cloud account, so under the staff lock only a
   *  role with cloud/edit (the owner) sends it from here; anyone else is treated as
   *  signed out and uses the web form. main checks the same rule. */
  function mayUseCloud() { return typeof operatorCan !== 'function' || operatorCan('cloud', 'edit'); }
  function signedIn(c) { return !!(c && c.enabled && c.shopId && c.token) && mayUseCloud(); }

  async function appVersion() {
    try { return String(await window.hubAPI.appVersion() || ''); } catch (e) { return ''; }
  }

  /** The web form for this build, in the person's browser (main's window-open handler). */
  function openWeb(version) {
    window.open(BT().webUrl('desktop', version), '_blank');
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(String(text || '')); return true; } catch (e) { return false; }
  }

  /** The closing line: a date, or open until the beta ends (closesAt null). */
  function closesLine(closesAt) {
    if (!closesAt) return tr('report.open_until', 'Open until Khayt Cloud leaves beta');
    const d = new Date(closesAt);
    if (Number.isNaN(d.getTime())) return tr('report.open_until', 'Open until Khayt Cloud leaves beta');
    const tag = typeof localeTag === 'function' ? localeTag() : undefined;
    const date = d.toLocaleDateString(tag);
    return tr('report.closes', `Closes ${date}`, { date });
  }

  /** The GitHub line: linked, or the proof code to post (githubPending + githubCode). */
  function githubHtml(me) {
    const m = me || {};
    if (m.github) return `<div class="rp-muted">${escapeHtml(tr('report.gh_linked', `GitHub @${m.github}, linked.`, { github: m.github }))}</div>`;
    if (m.githubPending && m.githubCode) {
      const code = 'khayt-helper: ' + m.githubCode;
      return `<div class="rp-gh">
        <div>${escapeHtml(tr('report.gh_code', `To link GitHub @${m.githubPending}, post this in any KhaytApp/Khayt issue or comment:`, { github: m.githubPending }))}</div>
        <div class="rp-code"><code>${escapeHtml(code)}</code><button type="button" class="btn ghost small" data-rp-copy="${escapeHtml(code)}">${escapeHtml(tr('report.copy', 'Copy'))}</button></div>
        <div class="rp-muted rp-small">${escapeHtml(tr('report.gh_pending', 'Not linked yet: it shows on the list once we have seen the code.'))}</div>
      </div>`;
    }
    return '';
  }

  function helpersHtml(me, needHandle) {
    if (needHandle) {
      return `<div class="rp-helpers">
        <div class="rp-strong">${escapeHtml(tr('report.helpers', 'The helpers list'))}</div>
        <div class="rp-muted rp-small">${escapeHtml(tr('report.helpers_why', 'Asked once. The top five helpers of the beta get Khayt Cloud Creator for life.'))}</div>
        <label for="rpHandle">${escapeHtml(tr('report.handle', 'Your name on the list'))} <span class="rp-muted rp-small">${escapeHtml(tr('report.handle_hint', 'needed for your first report'))}</span></label>
        <input type="text" id="rpHandle" maxlength="24" autocomplete="off">
        <div class="rp-err" data-rp-err="handle" hidden></div>
        <div class="rp-muted rp-small">${escapeHtml(tr('report.handle_help', '2–24 letters, digits, spaces, _ - . Shown publicly.'))}</div>
        <label for="rpGithub">${escapeHtml(tr('report.github', 'GitHub username'))} <span class="rp-muted rp-small">${escapeHtml(tr('report.optional', 'optional'))}</span></label>
        <input type="text" id="rpGithub" maxlength="40" autocomplete="off" spellcheck="false">
        <div class="rp-err" data-rp-err="github" hidden></div>
        <label class="rp-check"><input type="checkbox" id="rpShowGithub"> ${escapeHtml(tr('report.show_github', 'Show my GitHub on the list'))}</label>
      </div>`;
    }
    if (!me || !me.handle) return '';
    const m = me;
    const bits = [];
    if (Number.isFinite(+m.points) && m.points !== null) bits.push(tr('report.points', `${m.points} points`, { points: m.points }));
    if (Number.isFinite(+m.rank) && m.rank !== null) bits.push('#' + m.rank);
    return `<div class="rp-helpers">
      <div class="rp-row"><span class="rp-strong">${escapeHtml(tr('report.on_list', `On the helpers list as ${m.handle}`, { handle: m.handle }))}</span>
        ${bits.length ? `<span class="rp-muted">${escapeHtml(bits.join(' · '))}</span>` : ''}</div>
      <div class="rp-muted rp-small">${escapeHtml(closesLine(m.closesAt))}</div>
      ${githubHtml(m)}
    </div>`;
  }

  const KIND_LABEL = {
    bug: () => [tr('report.kind.bug', 'Problem'), tr('report.text.bug', 'What happened?'), tr('report.ph.bug', 'What you did, what you expected, and what happened instead.')],
    idea: () => [tr('report.kind.idea', 'Idea'), tr('report.text.idea', 'What would help?'), tr('report.ph.idea', 'Describe the idea, and what you do today instead.')],
    wording: () => [tr('report.kind.wording', 'Wording'), tr('report.text.wording', 'Which words, and where?'), tr('report.ph.wording', 'Copy the words as they are, and say what they should be.')],
  };

  function errText(code, ctx) {
    const c = ctx || {};
    const map = {
      text_short: tr('report.err.text_short', 'Write at least 10 characters.'),
      text_long: tr('report.err.text_long', 'Up to 4000 characters.'),
      handle_required: tr('report.err.handle_required', 'Pick a name for the helpers list.'),
      handle_bad: tr('report.err.handle_bad', 'Use 2–24 letters, digits, spaces, _ - .'),
      handle_taken: tr('report.err.handle_taken', `Someone on the list already uses “${c.handle}”. Pick another name.`, { handle: c.handle || '' }),
      github_bad: tr('report.err.github_bad', 'A GitHub username: letters, digits and -, up to 39.'),
      github_taken: tr('report.err.github_taken', 'That GitHub username is already on the list.'),
      shot_too_large: tr('report.err.shot', 'Up to 2 MB, JPEG or PNG.'),
      shot_type: tr('report.err.shot', 'Up to 2 MB, JPEG or PNG.'),
      bad_kind: tr('report.err.bad_kind', 'Pick what it is.'),
    };
    return map[code] || tr('report.err.invalid', 'Check this field.');
  }

  /** The thank-you (frame C), and the proof code when GitHub waits to be linked. */
  function showSent(o, me, email) {
    const gh = githubHtml(me);
    openFormModal({
      title: tr('report.sent_title', 'Thank you, it reached us'),
      sizeLg: false,
      noSave: true,
      bodyHtml: `<div class="rp-sheet">
        <div class="rp-banner rp-ok">${escapeHtml(tr('report.sent_body', `Report received. We read every one; a reply, if one is needed, goes to ${email}.`, { email }))}</div>
        ${gh ? `<div class="rp-helpers">${gh}</div>` : ''}
      </div>`,
      onMount(modal) { wireCopy(modal); },
    });
  }

  function wireCopy(modal) {
    modal.querySelectorAll('[data-rp-copy]').forEach((b) => b.addEventListener('click', async () => {
      if (await copyText(b.dataset.rpCopy)) b.textContent = tr('report.copied', 'Copied');
    }));
  }

  /**
   * Help ▸ "Report a problem or idea…". Not signed in: the web form. Signed in:
   * the helpers line first (GET /me), then the sheet; a /me that says Cloud will
   * not take reports from the app sends the person to the web form instead.
   */
  async function openReportSheet() {
    if (!BT()) return;
    const c = cloudCfg();
    const version = await appVersion();
    if (!signedIn(c)) {
      openWeb(version);
      if (typeof toast === 'function') toast(tr('report.web_opened', 'The report form opened in your browser.'), 'info');
      return;
    }
    const meRes = await window.hubAPI.betaThanksMe({ url: c.url, shopId: c.shopId, token: c.token });
    const pre = meRes && meRes.status && meRes.status !== 200 ? BT().outcome(meRes.status, meRes.body) : null;
    if (pre && pre.do === 'web') {
      openWeb(version);
      if (typeof toast === 'function') toast(tr('report.web_opened', 'The report form opened in your browser.'), 'info');
      return;
    }
    let me = meRes && meRes.status === 200 && meRes.body ? meRes.body : null;
    // No answer from /me (offline, 429 — GET and PATCH /me share 60 an hour — or a 500): the sheet
    // still opens, without the helpers line, and does not ask for a name it may already have. If it
    // is the first report after all, Cloud answers handle-required and the name field appears.
    let needHandle = me ? !me.handle : false;
    let kind = 'bug';
    let shot = null;          // { bytes: Uint8Array, type, size, url }
    const os = OS[window.hubAPI && window.hubAPI.platform] || '';

    openFormModal({
      title: tr('report.title', 'Report a problem or idea'),
      sizeLg: false,
      saveLabel: tr('report.send', 'Send report'),
      bodyHtml: `<div class="rp-sheet">
        <div class="rp-muted">${escapeHtml(tr('report.app_line', `Khayt ${version} · ${os}. Sent with your report, so we know which build.`, { app: 'Khayt', version, os }))}</div>
        <div class="rp-banner" id="rpBanner" hidden></div>
        <div>
          <div class="rp-label" id="rpKindLabel">${escapeHtml(tr('report.kind', 'What is it?'))}</div>
          <div class="rp-seg" role="radiogroup" aria-labelledby="rpKindLabel">
            ${['bug', 'idea', 'wording'].map((k) => `<button type="button" role="radio" data-rp-kind="${k}" aria-checked="${k === kind}">${escapeHtml(KIND_LABEL[k]()[0])}</button>`).join('')}
          </div>
        </div>
        <div>
          <label for="rpText" id="rpTextLabel">${escapeHtml(KIND_LABEL[kind]()[1])}</label>
          <textarea id="rpText" rows="5" maxlength="4000" placeholder="${escapeHtml(KIND_LABEL[kind]()[2])}"></textarea>
          <div class="rp-err" data-rp-err="text" hidden></div>
        </div>
        <div>
          <label class="rp-check"><input type="checkbox" id="rpShotOn"> ${escapeHtml(tr('report.shot', 'Add a picture of this window'))}</label>
          <div class="rp-shot" id="rpShot" hidden>
            <img id="rpShotImg" alt="">
            <div>
              <div class="rp-warn">${escapeHtml(tr('report.shot_check', 'Check it has no private customer details.'))}</div>
              <div class="rp-muted rp-small" id="rpShotMeta"></div>
              <button type="button" class="btn ghost small" id="rpShotOther">${escapeHtml(tr('report.shot_other', 'Choose another picture…'))}</button>
              <input type="file" id="rpShotFile" accept="image/png,image/jpeg" hidden>
            </div>
          </div>
          <div class="rp-err" data-rp-err="screenshot" hidden></div>
        </div>
        <div id="rpHelpers">${helpersHtml(me, needHandle)}</div>
        ${needHandle ? '' : `<div id="rpHelpersFirst" hidden>${helpersHtml(null, true)}</div>`}
        <div class="rp-muted rp-small">${escapeHtml(tr('report.note', `Sent with your Khayt Cloud account (${c.email || ''}). Nothing from your shop’s book is sent, only what you type here and the picture you add.`, { email: c.email || '' }))}</div>
      </div>`,
      onMount(modal) {
        const $m = (s) => modal.querySelector(s);
        const save = modal.querySelector('[data-act="save"]');
        const text = $m('#rpText');
        const syncSave = () => { if (save && save.getAttribute('aria-busy') !== 'true') save.disabled = Array.from(text.value.trim()).length < BT().TEXT_MIN; };
        text.addEventListener('input', syncSave);
        syncSave();
        modal.querySelectorAll('[data-rp-kind]').forEach((b) => b.addEventListener('click', () => {
          kind = b.dataset.rpKind;
          modal.querySelectorAll('[data-rp-kind]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
          const [, label, ph] = KIND_LABEL[kind]();
          $m('#rpTextLabel').textContent = label;
          text.placeholder = ph;
        }));
        const setShot = (bytes, type) => {
          if (shot && shot.url) URL.revokeObjectURL(shot.url);
          const url = URL.createObjectURL(new Blob([bytes], { type }));
          shot = { bytes, type, size: bytes.length, url };
          $m('#rpShotImg').src = url;
          $m('#rpShotMeta').textContent = (type === 'image/jpeg' ? 'JPEG' : 'PNG') + ' · ' + Math.max(1, Math.round(bytes.length / 1024)) + ' KB';
          $m('#rpShot').hidden = false;
          showErr(modal, 'screenshot', null);
        };
        const clearShot = () => { if (shot && shot.url) URL.revokeObjectURL(shot.url); shot = null; $m('#rpShot').hidden = true; };
        $m('#rpShotOn').addEventListener('change', async (e) => {
          if (!e.target.checked) { clearShot(); return; }
          // The window as it is behind the sheet: the sheet steps aside for the picture.
          const mount = document.getElementById('modalMount');
          if (mount) mount.style.visibility = 'hidden';
          let r = null;
          try {
            await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
            r = await window.hubAPI.betaThanksCapture();
          } finally { if (mount) mount.style.visibility = ''; }
          if (r && r.ok && r.bytes) setShot(new Uint8Array(r.bytes), r.type);
          else { e.target.checked = false; showErr(modal, 'screenshot', r && r.code ? errText(r.code) : tr('report.shot_failed', 'The picture could not be taken.')); }
        });
        $m('#rpShotOther').addEventListener('click', () => $m('#rpShotFile').click());
        $m('#rpShotFile').addEventListener('change', async (e) => {
          const f = e.target.files && e.target.files[0];
          e.target.value = '';
          if (!f) return;
          if (BT().SHOT_TYPES.indexOf(f.type) === -1 || f.size > BT().SHOT_MAX) { showErr(modal, 'screenshot', errText(f.size > BT().SHOT_MAX ? 'shot_too_large' : 'shot_type')); return; }
          setShot(new Uint8Array(await f.arrayBuffer()), f.type);
        });
        wireCopy(modal);
      },
      onClose() { if (shot && shot.url) URL.revokeObjectURL(shot.url); },
      async onSave(modal) {
        const $m = (s) => modal.querySelector(s);
        ['text', 'handle', 'github', 'screenshot'].forEach((f) => showErr(modal, f, null));
        banner(modal, null);
        const form = {
          kind,
          text: $m('#rpText').value,
          handle: needHandle ? ($m('#rpHandle') || {}).value : '',
          github: needHandle ? ($m('#rpGithub') || {}).value : '',
          showGithub: needHandle ? !!($m('#rpShowGithub') || {}).checked : false,
        };
        const checked = BT().check(Object.assign({}, form, { shot: shot ? { type: shot.type, size: shot.size } : null }), { needHandle });
        if (!checked.ok) { showErr(modal, checked.field, errText(checked.code, form)); return false; }
        const lang = (typeof settings !== 'undefined' && settings && settings.language) === 'ar' ? 'ar' : 'en';
        const r = await window.hubAPI.betaThanksReport({
          url: c.url, shopId: c.shopId, token: c.token, form, needHandle, lang,
          shot: shot ? { bytes: shot.bytes, type: shot.type } : null,
        });
        if (r && r.status === -1 && r.body) { showErr(modal, r.body.field, errText(r.body.code, form)); return false; }
        const o = BT().outcome(r && r.status, r && r.body, r && r.retryAfter);
        if (o.do === 'sent') {
          showSentLater(o, r.body, c.email || '');
          return true;
        }
        if (o.do === 'field') {
          if (o.field === 'handle' && o.code === 'handle_required' && !needHandle) {
            // Cloud has no name for this account after all: ask for it now.
            needHandle = true;
            $m('#rpHelpers').remove();
            $m('#rpHelpersFirst').hidden = false;
          }
          showErr(modal, o.field, errText(o.code, { handle: String(form.handle || '').trim() }));
          return false;
        }
        if (o.do === 'web') {
          await copyText(form.text);
          openWeb(version);
          banner(modal, 'warn', tr('report.web_banner', 'Khayt Cloud can’t take this report from the app right now, so the report form opened in your browser. What you wrote is copied: paste it there.'), [
            [tr('report.web_open_again', 'Open the form again'), () => openWeb(version)],
            [tr('report.copy_again', 'Copy my text again'), () => copyText($m('#rpText').value)],
          ]);
          return false;
        }
        if (o.do === 'unverified') {
          banner(modal, 'error', tr('report.unverified', 'Your Khayt Cloud email isn’t verified yet, so reports from the app can’t be counted. Verify it, or send this report on the web.'), [
            [tr('report.verify', 'Verify my email'), () => verifyEmail(c)],
            [tr('report.send_web', 'Send it on the web'), async () => { await copyText($m('#rpText').value); openWeb(version); }],
          ]);
          return false;
        }
        if (o.do === 'wait') {
          banner(modal, 'error', tr('report.wait', `Too many reports this hour. Try again in ${o.minutes} min.`, { minutes: o.minutes }));
          return false;
        }
        banner(modal, 'error', tr('report.error', 'Couldn’t send. Check the connection and try again; nothing you typed is lost.'));
        return false;
      },
    });
  }

  // The thank-you opens once the sheet has closed (the modal mount holds one at a time).
  function showSentLater(o, body, email) { setTimeout(() => showSent(o, body, email), 0); }

  /** Settings ▸ Khayt Cloud's own verify step: a code to the account's address, then the code box. */
  async function verifyEmail(c) {
    if (!mayUseCloud()) { if (typeof toast === 'function') toast(tr('report.verify_owner', 'Only the owner can verify the shop’s Khayt Cloud email.'), 'error'); return; }
    try {
      const rv = await window.hubAPI.cloudRequestVerify({ url: c.url, email: c.email });
      if (rv && rv.ok && rv.alreadyVerified) { if (typeof toast === 'function') toast(tr('cloud.verify_done', 'Email verified.'), 'success'); return; }
      if (!rv || !rv.ok || !rv.emailConfigured || rv.emailFailed) { if (typeof toast === 'function') toast(t('cloud.email_refused') || 'The server could not send the email — contact the admin', 'error', 6000); return; }
      if (typeof showVerifyEmailModal === 'function') showVerifyEmailModal(c.url, c.email, rv.sender);
    } catch (e) { console.error('report: verify email', e); }
  }

  function showErr(modal, field, msg) {
    const el = modal.querySelector(`[data-rp-err="${field}"]`) || modal.querySelector('[data-rp-err="text"]');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    const input = { text: '#rpText', handle: '#rpHandle', github: '#rpGithub' }[field];
    const inp = input && modal.querySelector(input);
    if (inp) { inp.classList.toggle('rp-invalid', !!msg); if (msg) inp.focus(); }
  }

  function banner(modal, kind, msg, links) {
    const el = modal.querySelector('#rpBanner');
    if (!el) return;
    if (!kind) { el.hidden = true; el.textContent = ''; el.className = 'rp-banner'; return; }
    el.className = 'rp-banner rp-' + kind;
    el.textContent = '';
    const p = document.createElement('div');
    p.textContent = msg;
    el.appendChild(p);
    if (links && links.length) {
      const row = document.createElement('div');
      row.className = 'rp-links';
      for (const [label, fn] of links) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn ghost small'; b.textContent = label;
        b.addEventListener('click', fn);
        row.appendChild(b);
      }
      el.appendChild(row);
    }
    el.hidden = false;
  }

  window.KhaytReportSheet = { open: openReportSheet };
})();
